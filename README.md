# agy-llm-approver

Google Antigravity (`agy`) 全局插件：通过前置本地快路径过滤器 + 独立评审模型（支持 OpenAI、OpenAI 兼容网关、Anthropic、Gemini、Ollama 与自定义 CLI），在 `PreToolUse` 阶段自动审批原本会阻塞人工确认的高权限工具调用。

## 快速开始

### 1. 构建产物

插件 Hook 与 CLI 运行 `plugin/dist/` 下的构建产物，每次拉取或修改源码后执行：

```bash
bun install
bun run build
```

### 2. 链接为全局插件

```bash
mkdir -p ~/.gemini/config/plugins
ln -s "$(pwd)/plugin" ~/.gemini/config/plugins/agy-llm-approver
agy plugin list
```

### 3. 初始化并配置评审模型

```bash
./plugin/bin/agy-llm-approver init
```

这会生成 `~/.gemini/config/agy-llm-approver/config.json`。按需保留并填写你使用的评审模型（支持按顺序配置 Fallback 链；也可参考 [config.example.json](config.example.json)）：

- **OpenAI**：`provider: "openai"`，支持 `apiMode: "chat" | "responses"`、`reasoningEffort`、`baseUrl`、`apiKey`
- **OpenAI 兼容网关（OpenRouter / DeepSeek / Groq / 中转站 / vLLM）**：`provider: "openai-compatible"`，必填 `baseUrl`、`model`（可选 `supportsStructuredOutputs`、`reasoningEffort`）
- **Anthropic**：`provider: "anthropic"`
- **Google Gemini**：`provider: "gemini"`（或 `"google"`）
- **本地 Ollama**：`provider: "ollama"`，`baseUrl` 默认 `http://127.0.0.1:11434`
- **外部 CLI**：`provider: "cli"`，`command: [...]`（自动注入防递归变量 `AGY_LLM_APPROVER_ACTIVE=1`）

字符串字段支持 `${ENV_VAR}` 占位符引用环境变量，无需把明文 API Key 写进配置文件。

## 审批姿态与模式切换

| 模式 | 适用场景 | 高风险 / 不确定动作 | 评审全部失败兜底 |
| --- | --- | --- | --- |
| `balanced`（默认） | 日常开发 | 升级为 `ask` / `force_ask` 弹窗 | `ask` |
| `nonblocking` | 无人值守长任务（绝不弹窗） | 转为 `deny` 并附安全替代建议，让主 Agent 自修正 | `deny`（可通过 `onReviewerError` 覆盖） |
| `strict` | 高敏仓库 | 仅低风险 `allow`，其余一律 `ask` / `force_ask` | `force_ask` |

按优先级覆盖：`AGY_APPROVER_MODE` 环境变量 > 项目级 `.agents/llm-approver.json` > 全局 `config.json`。

常用命令：

```bash
# 一键切换全局或当前项目模式
./plugin/bin/agy-llm-approver mode nonblocking
./plugin/bin/agy-llm-approver mode nonblocking --project .

# 单次任务临时开启全自动无阻塞
AGY_APPROVER_MODE=nonblocking agy

# 查看当前生效配置、插件挂载状态与日志路径
./plugin/bin/agy-llm-approver status

# 干跑 / 实测一条工具调用
./plugin/bin/agy-llm-approver test --tool run_command --cmd "curl -I https://example.com" --bypass-sandbox --dry-run

# 查看审计日志 / 清理会话缓存
./plugin/bin/agy-llm-approver logs --tail 20
./plugin/bin/agy-llm-approver cache clear
```
