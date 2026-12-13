# AGY `PreToolUse` 真机实测证据

本文档记录通过本地 `agy -p` 无头测试与交互式 `agy` TUI 真机联调验证的宿主运行时行为（离线单测无法覆盖）。所有路径、账号与会话标识均已脱敏。

## 测试环境与适用条件

- 无头基线：`agy -p ... --sandbox --output-format json`（工作区 `.agents/hooks.json` 挂载最小 `PreToolUse` 测试 Hook）
- 交互式联调：交互式 `agy` TUI 会话（全局插件软链接至 `~/.gemini/config/plugins/agy-llm-approver`）
- 结论适用于当前本机安装的 `agy` CLI 版本；升级 `agy` 或切换至 Antigravity 2.0 桌面端后，若权限引擎行为变化需重验。

## 已核实事实

### 1. `PreToolUse` 实际输入负载字段（stdin JSON）

实测收到的顶层键为以下 11 个字段（均为 camelCase）：
- `artifactDirectoryPath`
- `conversationId`
- `rootConversationId`（文档未列出，子代理场景下可用于关联主会话缓存）
- `cwd`
- `hookEventName`（固定为 `"PreToolUse"`）
- `lastUserInput`
- `modelName`
- `stepIdx`
- `toolCall`（包含 `id`、`name`、`args`）
- `transcriptPath`
- `workspacePaths`

**关键缺口**：负载中**不包含**当前执行模式（`default` / `auto` / `accept-edits`），也**不包含**“宿主是否打算弹出人工确认”的标志位。插件必须继续依靠本地前置过滤器判定是否进入慢路径评审。

### 2. `decision: "deny"` 阻断与反馈格式

- 当 Hook 对 `run_command` 返回 `{"decision": "deny", "reason": "<说明>"}`（退出码 `0`）时，宿主确实拦截执行，不会运行命令。
- 宿主向主 Agent 返回的错误文本格式为：`tool call denied by pre-tool hook: <reason>`。
- 验证结果支持规范中的 `nonblocking` 自修正闭环（评审拒绝并给替代建议，主 Agent 可直接据此改写命令）。

### 3. `decision: "allow"` 与 `permissionOverrides` 契约兼容性

- 返回 `{"decision": "allow", "reason": "..."}` 或额外携带 `"permissionOverrides": ["command(<cmd>)"]` 均被宿主正常解析，无协议报错或警告。

### 4. `--mode auto` 账号限制

- 在测试账号下传入 `--mode auto` 时，CLI 在 stderr 输出：
  `warning: --mode auto is not available for this account; continuing in the default mode.`
- 这说明插件不能假设宿主一定运行在原生 `auto` 模式下，前置过滤与审批逻辑需在 `default` / `accept-edits` / `auto` 下均独立工作。

### 5. `write_file` 对其他会话 artifact 目录的硬校验

- 当 `write_file` 目标路径落在其他会话的 `brain/<other-conversation-id>/` 目录时，即使 `PreToolUse` 返回 `{"decision": "allow"}`，工具本身仍报错 `files must be written to the correct artifact directory: ...`。这是工具层硬约束，而非权限审批拦截。

### 6. 交互式 TUI 免弹窗放行实测边界（`allow` vs `auto_approve`）

- **`allow` 与 `auto_approve` 语义差异**：AGY 线上 `PreToolUse` 协议区分 `allow`（Hook 层无异议透传，仍交回宿主默认策略决定）与 `auto_approve`（当宿主默认策略本应弹窗确认时主动抑制弹窗放行，仍尊重显式 `deny`/`ask` 规则）。离线内置 `hooks.md` 仅列举了 `allow`/`deny`/`ask`/`force_ask`，遗漏了 `auto_approve`。
- **`call_mcp_tool` 对照实测结论**：
  - 仅返回 `{"decision": "allow"}` 或 `{"decision": "allow", "permissionOverrides": ["mcp(<ServerName>/<ToolName>)"]}` 时，AGY 交互式 TUI 仍会弹出人工确认框（手动拒绝时宿主报错 `user denied permission for mcp(<ServerName>/<ToolName>)`）。
  - 改为返回 `{"decision": "auto_approve", "permissionOverrides": ["mcp(<ServerName>/<ToolName>)"]}` 后，交互式 TUI 直接跳过人工确认框并执行 MCP 工具调用（已实测确认零弹窗）。
- **`run_command`（`BypassSandbox: true`）免弹窗成立**：返回 `permissionOverrides: ["command(<cmd>)"]` 时，交互式 TUI 会跳过人工确认框直接执行命令（慢路径评审与会话缓存命中均已实测成立）。
- **无头模式差异**：无头 `agy -p` 模式自身不会弹出确认框（即使 Hook 显式返回 `{"decision": "ask"}` 也会直接放行），因此免弹窗行为须以交互式 TUI 实测为准。
- **插件侧实现**：本地快路径透传（沙箱内命令、工作区内写文件、AGY 原生白名单、防递归）保持 `decision: "allow"`；主动审批放行（慢路径评审通过、会话缓存命中、自定义 `static-allow-rule`）统一返回 `decision: "auto_approve"` 并在默认开启 `emitPermissionOverrides: true` 时附带精确 `permissionOverrides`（`command(...)`、`mcp(<server>/<tool>)`、`write_file(<path>)`），同时将脱敏后的 `permissionOverrides` 写入审计日志。

### 7. 插件校验与宿主路径保护边界

- `agy plugin validate --strict` 会对插件根目录下的 `AGENTS.md` 发出警告（提示规则文件须放在 `rules/AGENTS.md`）。因此项目将 `plugin/` 作为专用运行插件根目录，与仓库开发文档（`AGENTS.md`、`.agents/`）及源码隔离，防止全局误注入。
- 宿主对 `~/.gemini/` 目录有内置系统保护边界，Agent 内置读写工具无法直接读写全局 `config.json`；用户需自行编辑全局配置或通过 CLI `init` 初始化。
