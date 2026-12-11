# Changelog

<!-- semifold:release version=0.1.1 -->
## v0.1.1

### New Features

- [`ac42ad4`](https://github.com/noctisynth/agy-llm-approver/commit/ac42ad46cd31e1594b4c27ba34b2e5c7793b3025): 将默认评审总超时预算从 18s 提升至 30s，单模型缺省超时同步提升至 30s（示例与初始配置中的云端/CLI 模型调整为 20s、本地 Ollama 调整为 15s），并将 `plugin/hooks.json` 宿主 Hook 超时放宽至 40s，保留充足余量以保证超时仍走 fail-safe 兜底而非触发宿主 fail-open。
- [`8ec7258`](https://github.com/noctisynth/agy-llm-approver/commit/8ec7258560d20411fe30c473bbea0ff0bddbddb3): 支持通过 npm 包与 GitHub Release 压缩包分发预构建的 AGY 插件，并将线上 CI 发布迁移为基于 npm OIDC Trusted Publishing（`--provenance`）的 Semifold 自动化流程。

    npm 包现内置 `agy-llm-approver` CLI 可执行入口（兼容全局软链解析）与自包含的 `plugin/` 产物，并同步提供面向发布后用户的完整 `README.md` 使用文档。
<!-- semifold:release:end -->
