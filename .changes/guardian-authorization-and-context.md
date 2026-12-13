---
agy-llm-approver: "patch:feat"
---

参考 Codex Guardian 设计重构评审协议、上下文与授权策略：将固有风险（`risk`）与用户授权程度（`userAuthorization`）拆分为独立正交维度，重写评审系统提示词并显式声明 AGY 沙箱边界（禁网、禁写 `.git/`）与 Prompt Injection 信任边界；策略映射层支持在 `balanced` / `nonblocking` 下放行经用户充分授权且范围受控的高风险操作（如明确要求推送时的普通非 `--force` `git push`），同时在慢路径按固定字节窗口从 `transcriptPath` 尾部轻量提取并脱敏近期可信用户指令与不可信证据摘要。
