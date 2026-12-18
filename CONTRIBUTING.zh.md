# 贡献指南

[English](CONTRIBUTING.md) | 中文

欢迎提交问题、功能建议、文档改进和 Pull Request。可复现的问题与方案讨论请提交到 [Issues](https://github.com/aibinghe/KaiLoong-Harness/issues)。较大的改动请先说明问题和范围，再开始实现。安全漏洞请按 [SECURITY.md](SECURITY.md) 私下报告。

## 开发环境

先按 [README.zh.md](README.zh.md) 克隆同级 KaiLoongOs 仓库并检出固定内核提交。使用 Node.js 22.13 或更新版本、npm 和 ripgrep，在 FluxAgent 仓库根目录执行：

```sh
npm ci
npm run ci
```

完整检查覆盖 lint、领域包与应用构建、所有 workspace 类型检查、领域包测试、Desktop 测试、远控测试，以及仓库和架构边界。开发过程中按改动范围运行相应检查，在 PR 中列明命令与结果。Lefthook 在提交前执行暂存文件 lint 和空白检查，在推送前执行源码检查；如果安装依赖时跳过了生命周期脚本，可运行 `npx lefthook install` 安装钩子。

## 修改与 Pull Request

在自己的 fork 中创建聚焦的开发分支，向 `main` 提交 PR。说明用户遇到的问题、修改后的行为以及验证结果，拆开无关改动。调整当前接口和数据结构时同步更新文档与测试样本。产品仍处于开发阶段，不为已废弃的开发格式添加别名、兼容门面或运行时迁移器。

KaiLoongOs 与 FluxAgent 是独立仓库。内核修改提交到 [KaiLoongOs](https://github.com/aibinghe/KaiLoongOs)；产品界面、原生驱动、应用装配和账号服务的修改提交到本仓库。跨仓修改必须明确所需的内核提交，同步 `kaiLoongOsRevision` 与 CI checkout。使用已有本地工作区测试时，保留两仓原有的未提交改动。

维护者保持 `main` 的线性历史。直接推送前检查准确的提交范围并运行 `npm run check:push`，按改动风险补充 `npm test` 或 `npm run ci`。已发布检查失败时，以正常后续提交修复，不重写历史。平台签名、安装包与真实前台原生行为需要单独验收，源码检查不能替代这些结果。

请勿提交凭据、本地资料、生成的验收证据、构建产物或研究归档。测试样本使用合成数据，分享日志前移除敏感信息。

## 贡献许可

除非明确另有声明，主动提交并希望纳入 FluxAgent 的贡献按 [Apache License 2.0](LICENSE) 的贡献条款提供。仅提交你有权贡献的内容；使用第三方材料时，保留其版权、许可和署名，并注明来源。本项目不要求另行签署 CLA。

KaiLoongOs 保持 MIT 协议，提交到其仓库的贡献遵循该仓库的贡献政策。
