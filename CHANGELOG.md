# Changelog

<!-- semifold:release version=0.1.2 -->
## v0.1.2

### Bug Fixes

- [`6035a03`](https://github.com/noctisynth/agy-llm-approver/commit/6035a03692ecd3801491cc7b6c868e678e3de2d0): 修复 `call_mcp_tool` 在 AGY 交互式 TUI 中评审放行后仍弹出人工确认框的问题：将慢路径评审通过、会话缓存命中与自定义 `rules.allow` 白名单的主动审批放行统一改为输出 AGY `PreToolUse` 协议的 `decision: "auto_approve"`，并补全 `call_mcp_tool`（`mcp(<ServerName>/<ToolName>)`）与 `write_file`/`edit_file`（`write_file(<path>)`）的 `permissionOverrides` 生成及审计日志脱敏记录。

### New Features

- [`4fe49ff`](https://github.com/noctisynth/agy-llm-approver/commit/4fe49ffd6484b44e4280cae3e2bcd110093c4ed6): 参考 Codex Guardian 设计重构评审协议、上下文与授权策略：将固有风险（`risk`）与用户授权程度（`userAuthorization`）拆分为独立正交维度，重写评审系统提示词并显式声明 AGY 沙箱边界（禁网、禁写 `.git/`）与 Prompt Injection 信任边界；策略映射层支持在 `balanced` / `nonblocking` 下放行经用户充分授权且范围受控的高风险操作（如明确要求推送时的普通非 `--force` `git push`），同时在慢路径按固定字节窗口从 `transcriptPath` 尾部轻量提取并脱敏近期可信用户指令与不可信证据摘要。
<!-- semifold:release:end -->

<!-- semifold:release version=0.1.1 -->
## v0.1.1

### New Features

- [`ac42ad4`](https://github.com/noctisynth/agy-llm-approver/commit/ac42ad46cd31e1594b4c27ba34b2e5c7793b3025): 将默认评审总超时预算从 18s 提升至 30s，单模型缺省超时同步提升至 30s（示例与初始配置中的云端/CLI 模型调整为 20s、本地 Ollama 调整为 15s），并将 `plugin/hooks.json` 宿主 Hook 超时放宽至 40s，保留充足余量以保证超时仍走 fail-safe 兜底而非触发宿主 fail-open。
- [`8ec7258`](https://github.com/noctisynth/agy-llm-approver/commit/8ec7258560d20411fe30c473bbea0ff0bddbddb3): 支持通过 npm 包与 GitHub Release 压缩包分发预构建的 AGY 插件，并将线上 CI 发布迁移为基于 npm OIDC Trusted Publishing（`--provenance`）的 Semifold 自动化流程。

    npm 包现内置 `agy-llm-approver` CLI 可执行入口（兼容全局软链解析）与自包含的 `plugin/` 产物，并同步提供面向发布后用户的完整 `README.md` 使用文档。
<!-- semifold:release:end -->
