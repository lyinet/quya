# 参与贡献

感谢你愿意帮助「曲芽音乐 · Quya」成长。无论是提问题、补文档、做设计还是写代码，都一样重要。

## 开始之前

- 先读 [README.md](README.md) 与 [docs/product-vision.md](docs/product-vision.md)，了解产品方向。
- 请遵守 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。
- 涉及安全漏洞请按 [SECURITY.md](SECURITY.md) 私下报告，不要公开提 Issue。
- 提交代码即表示你同意以 [Apache License 2.0](LICENSE) 授权你的贡献。

## 开发流程

1. 在 Issue 里讨论并认领任务（或先开 Issue 描述你要解决的问题）。
2. Fork 本仓库，从 `main` 切出分支：`feat/<简述>`、`fix/<简述>`、`docs/<简述>`。
3. 小步提交，提交信息建议遵循 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/)。
4. 推送分支并开 Pull Request，说明「改了什么、为什么、怎么验证」。
5. 至少一位维护者 Review 通过后合并。

## 提交规范

- 代码格式、lint、测试必须在本地通过（具体命令随各模块落地后补充）。
- 不提交任何真实 API Key、Token、密码、私有数据（`.env` 已在 `.gitignore` 中）。
- 新增依赖请说明理由；涉及模型/渠道配置请只提交示例配置。
- 文档与注释以中文为主，代码标识符使用英文。

## 报告问题

请使用 Issue 模板（随仓库完善逐步补充），尽量包含：复现步骤、期望结果、实际结果、环境信息与日志。

## 行为准则

请保持尊重、具体、对事不对人。详见 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。
