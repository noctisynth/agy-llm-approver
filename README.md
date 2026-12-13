# agy-llm-approver

Google Antigravity (`agy`) 全局 `PreToolUse` 自动审批插件：通过**本地快路径过滤器 + 独立评审模型**，在不干扰常规低风险开发操作的前提下，自动审批原本会阻塞人工确认的高权限工具调用。

## 核心特性

- **快慢双路径，零多余开销**：仅订阅 `run_command`、`write_file`、`edit_file`、`call_mcp_tool`；沙箱内命令、工作区内文件编辑、静态白名单与会话缓存均在本地毫秒级放行，不加载模型 SDK、不发网络请求。
- **独立模型评审与 Fallback 链**：绕过沙箱执行命令（`BypassSandbox: true`）、越界写入工作区外文件、调用未放行 MCP 工具等高权限操作交由独立评审模型评估，支持按顺序配置多模型自动降级。
- **三档审批姿态**：内置 `balanced`（日常折中）、`nonblocking`（全自动无阻塞，高风险自动拒绝并给替代建议让主 Agent 自修正）、`strict`（高敏仓库保守把关），支持全局、项目级与单次会话环境变量覆盖。
- **安全默认**：内置高危毁灭性命令硬拦截、符号链接越界校验、外部 CLI 评审防递归注入、敏感凭据自动脱敏与 JSONL 审计日志；Hook 异常严格 fail-safe，不会静默放行。

## 环境要求

- 已安装 Google Antigravity CLI（`agy`）
- **Node.js >= 20** 或 **Bun**（插件产物已自包含打包，运行时无需额外依赖）

## 安装与启用

### 方式一：通过 npm / Bun / pnpm 全局安装（推荐）

安装全局包（同时获得 `agy-llm-approver` 管理命令与预构建插件目录）：

```bash
npm install -g agy-llm-approver
```

也可使用 Bun 或 pnpm：

```bash
bun add -g agy-llm-approver
# 或
pnpm add -g agy-llm-approver
```

将安装好的 `plugin/` 目录软链到 AGY 全局插件目录并确认已加载：

```bash
mkdir -p ~/.gemini/config/plugins
ln -s "$(npm root -g)/agy-llm-approver/plugin" ~/.gemini/config/plugins/agy-llm-approver
agy plugin list
```

> 使用 Bun 全局安装时，软链源路径为 `"$HOME/.bun/install/global/node_modules/agy-llm-approver/plugin"`；使用 pnpm 时为 `"$(pnpm root -g)/agy-llm-approver/plugin"`。

### 方式二：从 GitHub Release 下载预构建包

前往 [GitHub Releases](https://github.com/noctisynth/agy-llm-approver/releases) 下载 `agy-llm-approver.tar.gz`，直接解压到 AGY 全局插件目录：

```bash
mkdir -p ~/.gemini/config/plugins/agy-llm-approver
tar -xzf agy-llm-approver.tar.gz --strip-components=1 -C ~/.gemini/config/plugins/agy-llm-approver
agy plugin list
```

该方式下管理 CLI 位于 `~/.gemini/config/plugins/agy-llm-approver/bin/agy-llm-approver`，可按需软链到 `PATH`（例如 `~/.local/bin/agy-llm-approver`）。

## 快速配置

### 1. 生成初始配置文件

```bash
agy-llm-approver init
```

这会在 `~/.gemini/config/agy-llm-approver/config.json` 生成默认配置（传入 `--force` 可覆盖已有文件，`--path <file>` 可指定路径）。

### 2. 配置评审模型

编辑 `~/.gemini/config/agy-llm-approver/config.json` 中的 `reviewers` 数组。按数组顺序依次尝试，单个模型超时、限流、报错或返回非法结构时自动降级到下一个候选。

```json
{
  "mode": "balanced",
  "reviewers": [
    {
      "id": "openai-primary",
      "provider": "openai",
      "model": "gpt-4.1-mini",
      "apiKey": "${OPENAI_API_KEY}",
      "apiMode": "chat",
      "timeoutMs": 20000
    },
    {
      "id": "local-ollama",
      "provider": "ollama",
      "baseUrl": "http://127.0.0.1:11434",
      "model": "qwen2.5-coder:7b",
      "think": false,
      "timeoutMs": 15000
    }
  ]
}
```

字符串字段（`apiKey`、`baseUrl`、`headers`）均支持 `${ENV_VAR}` 占位符引用环境变量，避免把明文密钥写入配置文件。完整多模型示例见 [config.example.json](config.example.json)。

支持的评审 Provider：

| `provider` | 适用后端 | 关键配置字段 |
| --- | --- | --- |
| `openai` | OpenAI 官方或兼容端点 | `model`、`apiKey`（默认读取 `OPENAI_API_KEY`）、`apiMode`（`"chat"` \| `"responses"`）、可选 `baseUrl` / `reasoningEffort` |
| `openai-compatible` | OpenRouter / DeepSeek / Groq / 中转站 / vLLM | `baseUrl`（必填）、`model`（必填）、可选 `apiKey`（本地免鉴权网关可省略）、`supportsStructuredOutputs`（默认 `false`）、`reasoningEffort` |
| `anthropic` | Anthropic Claude | `model`、`apiKey`（默认读取 `ANTHROPIC_API_KEY`）、可选 `baseUrl` |
| `gemini` / `google` | Google Gemini | `model`、`apiKey`（默认读取 `GOOGLE_GENERATIVE_AI_API_KEY` 或 `GEMINI_API_KEY`）、可选 `baseUrl` |
| `ollama` | 本地 Ollama | `model`、`baseUrl`（默认 `http://127.0.0.1:11434`）、`think`（默认 `false`） |
| `cli` | 自定义外部评审命令 | `command`（字符串数组，stdin 接收评审请求，stdout 返回 JSON）、可选 `env`（自动注入防递归变量 `AGY_LLM_APPROVER_ACTIVE=1`） |

### 3. 验证状态与干跑测试

```bash
# 检查生效配置、插件挂载状态、缓存与审计日志路径
agy-llm-approver status

# 干跑测试一次绕过沙箱的命令评估（--dry-run 不调用远端模型）
agy-llm-approver test --tool run_command --cmd "curl -I https://example.com" --bypass-sandbox --dry-run

# 实测完整模型评审链路
agy-llm-approver test --tool run_command --cmd "curl -I https://example.com" --bypass-sandbox
```

## 审批姿态与配置优先级

| 模式 | 适用场景 | 放行边界 | 高风险 / 需升级动作 | 评审全部失败兜底 |
| --- | --- | --- | --- | --- |
| `balanced`（默认） | 日常开发 | 低 / 中风险，及用户充分授权（`userAuthorization` 为 `medium`/`high`）的受控高风险自动 `auto_approve` | 授权不足的高风险或 `escalate` 转为 `ask` / `force_ask` 人工确认 | `ask` |
| `nonblocking` | 无人值守长任务（绝不弹窗） | 低 / 中风险，及用户充分授权的受控高风险自动 `auto_approve` | 授权不足的高风险、`critical` 或 `escalate` 转为 `deny` 并附替代建议，由主 Agent 自修正 | `deny`（可用 `onReviewerError` 覆盖） |
| `strict` | 高敏仓库 | 仅低风险自动 `auto_approve` | 其余一律 `ask` / `force_ask` | `force_ask` |

配置按以下优先级从高到低合并覆盖：

1. **环境变量**：`AGY_APPROVER_MODE`（`balanced` \| `nonblocking` \| `strict`）、`AGY_APPROVER_ON_ERROR`（`ask` \| `deny` \| `force_ask`）
2. **项目级配置**：`<workspace>/.agents/llm-approver.json`
3. **全局配置**：`~/.gemini/config/agy-llm-approver/config.json`（可通过 `AGY_APPROVER_CONFIG` 自定义路径）

单次会话临时开启全自动无阻塞模式：

```bash
AGY_APPROVER_MODE=nonblocking agy
```

## 规则、缓存与审计

- **静态规则（`rules`）**：可在全局或项目级配置中定义正则列表 `rules.allow`、`rules.deny`、`rules.review`（`enableDefaultDenyRules` 默认开启，自动拦截 `rm -rf /`、`mkfs`、`dd of=/dev/...`、管道执行远程脚本、敏感凭据外泄等高危命令）。插件同时读取 AGY 原生全局与工作区权限配置（`permissions.allow` / `ask` / `deny`）。
- **会话缓存（`cache`）**：同一会话且同一用户请求（`lastUserInput`）下已审批通过的低风险规范化动作默认缓存 10 分钟（`ttlMs: 600000`，`maxEntries: 500`）；当用户发出新指令（如撤回授权）时自动失效重评，高风险动作不写入缓存。
- **慢路径有界上下文（`context`）**：默认仅在进入慢路径评审时从 `transcriptPath` 尾部读取最多 `64KB`（`maxTailBytes: 65536`），拆分为可信用户指令（仅 `USER_EXPLICIT`）与不可信近期证据（助手回复/工具输出摘要，最多 4 条、每条先脱敏再截断至 600 字符），用于消解“推送到远端吧 / 没意见”等短指令指代。如对外部评审模型的隐私边界有更严格要求，可在配置中设置 `"context": { "enabled": false }` 关闭。
- **审计日志（`audit`）**：默认脱敏后追加写入 `~/.gemini/config/agy-llm-approver/audit.jsonl`（记录 `decision`、`permissionOverrides`、`risk`、`userAuthorization` 等字段，可通过 `audit.filePath` 或 `PLUGIN_DATA` 调整位置）。发往评审模型的参数与上下文默认均经过脱敏（`redactForReviewer: true`）。

## CLI 命令速查

```bash
# 初始化全局配置文件
agy-llm-approver init [--force] [--path <file>]

# 查看当前生效配置、插件链接状态与数据文件路径
agy-llm-approver status [--json]

# 切换全局或指定项目的审批姿态
agy-llm-approver mode <nonblocking|balanced|strict> [--project <dir>]

# 模拟一次 PreToolUse 评估（支持 run_command / write_file / edit_file / call_mcp_tool）
agy-llm-approver test --tool <name> [--cmd <cmd>] [--bypass-sandbox] \
  [--path <file>] [--server <srv>] [--mcp-tool <t>] \
  [--user-input <text>] [--mode <mode>] [--dry-run] [--json]

# 查看最近审计记录
agy-llm-approver logs [--tail 20] [--json]

# 清理会话审批缓存
agy-llm-approver cache clear
```

## 升级与卸载

**升级**（npm 安装方式；软链指向全局包目录，升级后立即生效）：

```bash
npm update -g agy-llm-approver
```

**卸载**：

```bash
rm -rf ~/.gemini/config/plugins/agy-llm-approver
npm uninstall -g agy-llm-approver
```

如需一并清理本地配置、缓存与审计日志，可删除 `~/.gemini/config/agy-llm-approver`。

## 从源码构建（开发用）

```bash
bun install
bun run check
```

`bun run check` 会依次执行 lint、类型检查、构建 `plugin/dist/` 与单元测试。
