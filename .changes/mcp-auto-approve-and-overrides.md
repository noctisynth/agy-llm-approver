---
agy-llm-approver: "patch:fix"
---

修复 `call_mcp_tool` 在 AGY 交互式 TUI 中评审放行后仍弹出人工确认框的问题：将慢路径评审通过、会话缓存命中与自定义 `rules.allow` 白名单的主动审批放行统一改为输出 AGY `PreToolUse` 协议的 `decision: "auto_approve"`，并补全 `call_mcp_tool`（`mcp(<ServerName>/<ToolName>)`）与 `write_file`/`edit_file`（`write_file(<path>)`）的 `permissionOverrides` 生成及审计日志脱敏记录。
