---
agy-llm-approver: "patch:feat"
---

支持通过 npm 包与 GitHub Release 压缩包分发预构建的 AGY 插件，并将线上 CI 发布迁移为基于 npm OIDC Trusted Publishing（`--provenance`）的 Semifold 自动化流程。

npm 包现内置 `agy-llm-approver` CLI 可执行入口（兼容全局软链解析）与自包含的 `plugin/` 产物，并同步提供面向发布后用户的完整 `README.md` 使用文档。
