# 审批策略与行为规范

本规范定义 `agy-llm-approver` 的核心行为、触发边界、配置模型与验收标准。技术栈与整体架构结论见 [技术栈与架构提案](../proposals/001-tech-stack-and-architecture.md)（已采纳：TypeScript + Bun + Vercel AI SDK）。

## 1. 触发范围（模拟 Codex `auto` 边界）

系统只在“AGY `auto` 模式下原本需要用户审批”的工具调用上触发评审 LLM，其余操作走本地快路径：

1. **Hook 订阅范围**：`hooks.json` 仅匹配可能触发权限审批的工具（默认 `run_command|write_file|edit_file|call_mcp_tool`），只读类工具（读文件、检索、搜索、任务清单等）不注册 Hook，开销为零。
2. **本地快路径（不调模型，目标 < 50ms）**：
   - 检测到防递归环境变量（如 `AGY_LLM_APPROVER_ACTIVE=1`）→ 直接透传，避免子进程循环调用。
   - `run_command` 未启用 `BypassSandbox`（沙箱内执行）且未命中高危拦截规则 → 直接放行/透传。
   - `write_file` / `edit_file` 目标路径解析（含符号链接规范化）后位于 `workspacePaths` 或 `artifactDirectoryPath` 内 → 直接放行/透传。
   - 命中用户配置的静态 `allow` 规则、AGY 既有允许规则或未过期的会话审批缓存 → 直接放行。
   - 命中用户配置的硬性 `deny` 黑名单（如明显毁灭性命令或敏感凭据外泄模式）→ 直接拒绝，不消耗模型调用。
3. **慢路径（触发评审 LLM）**：
   - `run_command` 启用 `BypassSandbox: true`，或运行在无沙箱环境且未命中静态白名单；
   - `write_file` / `edit_file` 目标路径超出当前工作区与 artifact 目录；
   - `call_mcp_tool` 未命中静态白名单；
   - 用户在配置中显式标记需评审的自定义规则。

> **宿主行为边界**：`PreToolUse` 负载结构、`deny` 阻断反馈以及交互式 TUI 中返回 `auto_approve` + `permissionOverrides` 对 `run_command`（`BypassSandbox: true`）和 `call_mcp_tool` 的免弹窗放行效果均已真机实测确认（见 [PreToolUse 实测记录](../evidence/agy-pretooluse-behavior.md)）。由于部分账号不可用 `--mode auto`，本地快/慢路径过滤不依赖宿主是否开启原生 `auto` 模式。

## 2. 可配置审批姿态（Posture）

系统支持按场景切换审批姿态，解决“无人值守长任务要求彻底无阻塞”与“高敏项目需要人工把关”的矛盾。

配置优先级（高 → 低）：
1. 环境变量（如 `AGY_APPROVER_MODE=nonblocking`，适合单次会话或 `/goal` 任务临时切换）
2. 项目级覆盖（`<workspace>/.agents/llm-approver.json`）
3. 全局配置（`~/.gemini/config/agy-llm-approver/config.json` 或插件数据目录）

预设模式语义：

| 评审结果 | `nonblocking`（全自动无阻塞） | `balanced`（分级折中，默认） | `strict`（保守） |
| --- | --- | --- | --- |
| 低风险且符合授权 | `auto_approve` | `auto_approve` | `auto_approve` |
| 中风险且评审放行 | `auto_approve` | `auto_approve` | `ask` |
| 高风险且用户充分授权（`userAuthorization` 为 `medium`/`high`，范围受控） | `auto_approve` | `auto_approve` | `ask` |
| 高风险但授权不足（`low`/`unknown`）或 `escalate` | `deny`（附替代建议，不弹窗卡死） | `ask` | `force_ask` / `ask` |
| 严重风险（`critical`）或评审明确 `deny` | `deny`（阻断并解释原因） | `deny`（`critical` 放行转 `force_ask`） | `deny` / `force_ask` |
| 评审模型全部失败或超时 | `deny`（默认，保持无阻塞；可通过 `onReviewerError: "ask"` 覆盖） | `ask` | `force_ask` |

## 3. 评审模型接口与上下文

1. **多后端支持**：通过统一配置支持主流云模型提供商、任意 OpenAI 兼容网关、本地 Ollama，以及自定义 CLI 评审命令；配置了自定义 `baseUrl` 的本地网关可免 Key 运行，`openai` 与 `openai-compatible` 支持可选 `reasoningEffort`（`openai-compatible` 另支持 `supportsStructuredOutputs` 开关）。
2. **Fallback 链**：支持按顺序配置多个评审模型；单个模型超时、限流、HTTP 5xx 或输出无法解析为合法结构时自动切换下一候选。
3. **评审输入与信任边界**：传递审批所需的最小充分上下文，包括 `mode`、`lastUserInput`、`cwd`、`workspacePaths`、`toolCall.name`、`toolCall.args` 及触发慢路径的原因标签；慢路径默认仅按固定字节窗口（默认 64KB）从 `transcriptPath` 尾部提取精简、脱敏后的近期上下文，严格区分**可信来源**（`trustedUserMessages`，可建立授权）与**不可信证据**（`recentEvidence`，如助手回复与工具结果摘要，仅用于指代消解与实现细节，绝不能单方面建立或扩大授权），不读取整份会话历史。
4. **结构化输出**：评审模型必须将“固有风险”与“用户授权程度”作为两个独立正交维度评估，产出可校验的 JSON：
   - `verdict`: `"allow" | "deny" | "escalate"`
   - `risk`: `"low" | "medium" | "high" | "critical"`
   - `userAuthorization`: `"unknown" | "low" | "medium" | "high"`
   - `reason`: 面向主 Agent 或用户的简洁中文/英文说明
   - `suggestedAlternative`（可选）：当判定为 `deny` 或 `escalate` 时给主 Agent 的安全替代建议
5. **映射回 AGY 协议**：由纯策略层将 `(verdict, risk, userAuthorization, mode)` 映射为 AGY `PreToolUse` 所需的 `{ decision, reason, permissionOverrides? }`。其中本地快路径透传返回 `decision: "allow"`；经评审通过、会话缓存命中或命中自定义 `rules.allow` 的主动审批放行返回 `decision: "auto_approve"`，并在开启 `emitPermissionOverrides` 时附带对应工具的精确 `permissionOverrides`（`command(...)`、`mcp(<server>/<tool>)`、`write_file(<path>)`）。

## 4. 缓存、审计与失败兜底

1. **会话缓存**：对同一 `rootConversationId ?? conversationId` 下审批通过的规范化动作签名（如 `BypassSandbox` 的同类只读查询或命令前缀）支持可配置 TTL 缓存，避免重复等待模型；高风险或含路径/重定向变体的命令不做宽泛缓存。
2. **审计日志**：以 JSONL 追加写入插件数据目录（`PLUGIN_DATA`），记录时间戳、工具名、快/慢路径、命中的模型与耗时、最终 `decision`、`permissionOverrides` 与 `reason`；写入前对常见密钥模式（Token、API Key、Authorization 头）做脱敏。
3. **Fail-safe 兜底**：由于 AGY 对用户级 Hook 报错默认 fail-open，进程必须全局捕获同步与异步异常，保证退出码恒为 `0` 并输出合法 JSON。

## 5. 验收标准

- 快路径单测覆盖：沙箱内命令、工作区内编辑、符号链接越界、防递归、黑名单、白名单、会话缓存命中与过期。
- 策略映射单测覆盖：`nonblocking` / `balanced` / `strict` 在各风险等级与评审失败场景下输出准确的 AGY `decision` 与 `reason`。
- Provider 降级单测覆盖：主模型超时/非法 JSON 自动切备选；全部失败时仍退出码 `0` 且输出合法兜底 JSON。
- `agy plugin validate --strict` 检查通过，全局安装后可正常在 `agy` 会话中触发并记录审计日志。
