# 提案：技术栈与整体架构选型

**状态**：已采纳

## 背景与问题

我们需要在独立仓库中实现一个 AGY 插件（通过 `~/.gemini/config/plugins/` 全局生效），核心目标有三条：

1. **精准触发**：对标 Codex 的 auto 模式体验，仅对原本会触发用户审批的操作调用评审 LLM；常规安全操作几乎零额外延迟。
2. **任意评审模型**：支持几乎所有主流云端模型、OpenAI 兼容网关、本地 Ollama 以及自定义 CLI，不绑定单一厂商。
3. **Agent 无阻塞**：审批姿态可配置（支持全自动无阻塞模式与分级人工兜底模式），让长任务可以无人值守持续推进。

AGY 当前已核实的生命周期约束（见 AGY 内置文档 `hooks.md` 与 `plugins.md`）：
- 支持 `PreToolUse` Hook，仅支持 `type: "command"`，以同步子进程方式阻塞执行。
- 没有独立的 `PermissionRequest` 事件，`PreToolUse` 负载也不直接告知“宿主是否打算弹窗”。
- 用户级 `PreToolUse` Hook 出错或超时默认 fail-open。
- `PreToolUse` 支持输出 `decision`（`allow` / `deny` / `ask` / `force_ask`）、`reason`、`permissionOverrides` 与 `overwrite`。

**尚未核实的关键宿主事实**：`run_command` 携带 `BypassSandbox: true` 或写工作区外路径时，`PreToolUse` 返回 `decision: "allow"`（及/或 `permissionOverrides`）能否 100% 免弹窗跳过宿主审批。该项列入启动首步实测，不先假设结论。

## 技术栈候选对比

结合 `engineering-defaults` 的选型原则（同等收益优先 Rust；若额外研发与维护成本明显大于收益，则按生态适配度选择 TypeScript 或 Python）：

| 维度 | 方案 A：TypeScript (Bun + Vercel AI SDK) | 方案 B：Rust (`reqwest` + `genai`/自研适配) | 方案 C：Python (`uv` + `litellm`) |
| --- | --- | --- | --- |
| **“任意模型”生态** | **强**。Vercel AI SDK (`ai` + `@ai-sdk/*`) 原生统一结构化输出，覆盖 OpenAI / OpenAI-compatible / Anthropic / Gemini / Ollama / Bedrock / Vertex / Azure 等 | **弱**。社区 SDK 覆盖面与跟进速度弱于 TS/Python，新模型参数、reasoning 字段与结构化输出差异需自行长期维护 | **强**。`litellm` 覆盖 100+ 提供商，一行模型名切换 |
| **快路径启动延迟**（同步 Hook 关键指标） | **优**（~15–30ms）。Bun 运行时启动快，配合按需动态加载（fast-path 不加载 AI SDK），对高频工具调用几乎无感 | **最优**（~2–5ms）。原生静态二进制，冷启动极低 | **差**（~800ms–2s+）。`uv run` + `import litellm` 冷启动过重；要压低延迟必须引入常驻后台 daemon，显著增加复杂度 |
| **长期开发与分发** | **优**。与 AGY JSON 协议、`hooks.json` 天然贴合；`bun build` 可产单文件产物甚至单二进制；工程工具链（Biome + `tsrs`）简洁 | **中**。部署最干净，但多厂商 LLM 协议适配与持续跟进成本高 | **中**。依赖本地虚拟环境，作为同步短生命周期 Hook 进程不够轻快 |
| **本地工具链现状**（已核实） | 本机已装 `bun`、`node`；Biome / `tsrs` 可通过项目 devDependencies 引入 | 本机已装 `cargo`、`rustc` | 本机已装 `uv`、`ruff`、`ty` |

## 采纳结论

### 1. 技术栈：方案 A（TypeScript + Bun + Vercel AI SDK）

理由：
- **最贴合核心诉求**：用户明确要求“评审模型什么都能用”且“Agent 无阻塞”。方案 A 同时满足**全生态多模型覆盖**和**低冷启动同步 Hook**，避免方案 B 的多厂商协议维护泥潭，也避免方案 C 为解决冷启动被迫引入后台 daemon 的运维复杂度。
- **快慢路径分离消除 SDK 启动开销**：入口进程在快路径阶段只加载纯逻辑过滤与配置读取；只有命中慢路径（真正需要 LLM 评审）时才 `await import(...)` 对应 Provider 模块。
- **构建产物轻量可控**：`hooks.json` 直接指向打包后的入口脚本，遵循 `engineering-defaults` 的 TypeScript 约定（Bun 管理依赖、Biome 格式化与 Lint、`tsrs` 类型检查、kebab-case 文件命名）。

### 2. 架构与兜底策略

- **本地前置过滤器模拟 Codex `auto` 边界**：
  - `hooks.json` 仅订阅可能触发审批的工具（如 `run_command|write_file|edit_file|call_mcp_tool`），只读工具零触发。
  - 快路径依次检查：防递归标记 → 沙箱内 `run_command` / 工作区内文件写操作 → AGY 既有 allow 规则与插件静态规则 → 会话级短期审批缓存。命中即毫秒级退出，不调用 LLM。
- **可配置审批姿态（Posture）**：
  - 支持全局默认配置 + 项目级 `.agents/llm-approver.json` 覆盖 + 环境变量临时覆盖。
  - 提供三种预设：`nonblocking`（无阻塞全自动）、`balanced`（分级折中）、`strict`（保守审计）。
  - `nonblocking` 模式下若所有评审模型均超时或不可用，默认返回 `deny` 并提示主 Agent 改用沙箱安全方式（仍支持通过 `onReviewerError` 覆盖为 `ask`）。
- **多后端与 Fallback 链**：
  - 支持按优先级配置多个评审模型，超时/限流/非法 JSON 自动回退备选模型或 CLI。
- **两阶段实施**：
  - **阶段 0（实测验证）**：先用最小 `PreToolUse` Hook 在真实 `agy` `auto` 模式下验证 `BypassSandbox: true` 与工作区外写入的实际拦截与放行行为，记录到 `.agents/evidence/agy-pretooluse-behavior.md`。
  - **阶段 1（核心实现与安装）**：按规范实现完整插件、单测、CLI 工具，并链接至 `~/.gemini/config/plugins/` 完成端到端验证。
