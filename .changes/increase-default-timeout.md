---
agy-llm-approver: "patch:feat"
---

将默认评审总超时预算从 18s 提升至 30s，单模型缺省超时同步提升至 30s（示例与初始配置中的云端/CLI 模型调整为 20s、本地 Ollama 调整为 15s），并将 `plugin/hooks.json` 宿主 Hook 超时放宽至 40s，保留充足余量以保证超时仍走 fail-safe 兜底而非触发宿主 fail-open。
