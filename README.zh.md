# FluxAgent

[English](README.md)

FluxAgent 是采用 [Apache-2.0](LICENSE) 协议的开源桌面生产力产品，基于独立维护、采用 MIT 协议的 [FluxOs](https://github.com/StarWardAI/FluxOs) 内核，提供项目、会话、工具执行、审批、浏览器/电脑/终端适配和插件能力。

## 开发启动

需要 Node.js 22.13+、npm 和 ripgrep。两个仓库以同级目录保存，并使用 FluxAgent 声明的内核提交：

```sh
git clone https://github.com/StarWardAI/FluxOs.git
git clone https://github.com/StarWardAI/FluxAgent.git
cd FluxAgent
git -C ../FluxOs checkout "$(node -p 'require("./package.json").fluxOsRevision')"
npm ci
npm run dev:desktop
```

`npm ci` 会安装独立内核的依赖；内核源码只维护在 FluxOs 中，产品通过 `@fluxos/*` 的声明入口消费它。产品包使用 `@fluxagent/*`；manifest 中的 `private: true` 仅用于防止意外发布到 npm，不限制 Apache-2.0 赋予的源码使用权。

上面的 checkout 用于全新克隆；已有工作区先检查并保留未提交改动。`package.json` 的 `fluxOsRevision` 是 CI 固定提交，`fluxOsVersion` 是包版本，两者职责不同。本地 file 依赖会构建相邻内核当前工作树，包括 dirty 改动，不能把本地通过写成固定提交的干净构建通过。验收记录须区分两仓 HEAD、dirty 状态和源码/构建摘要。

## 构建与验证

macOS 本地签名初始化需要 Homebrew OpenSSL 3（`brew install openssl@3`）。打包前先运行一次 `node scripts/setup-local-signing.mjs` 创建本地开发签名证书。正式签名和公证发布仍需相应的 Apple 开发者凭据。

```sh
npm run build:packages
npm run type-check:all
npm test
npm run test:core
npm run test:desktop
npm run test:remote
npm run verify:boundary
npm run verify:architecture
npm run verify:workspace
npm run package:dir --workspace @fluxagent/desktop
```

签名和公证发布需要相应平台及开发者凭据。电脑操控当前要求 macOS 原生授权。产品 CI 固定内核提交，并与开源内核 CI 分开；CI 结果不替代真实前台和原生体验验收。

## 界面字体

在「设置 → 外观 → 布局与阅读」选择界面字体：系统默认、Arial、Helvetica Neue、Avenir Next、Georgia、Times New Roman、黑体（苹方 / 微软雅黑）、宋体、楷体、圆体或等宽（Menlo / Consolas）。选择立即应用于界面与对话，并保存在本机，重启后恢复。字体使用系统现有字库，具体字形取决于本机安装情况；西文字体的中文部分使用匹配的系统中文字体，代码、编辑器和终端仍使用各自的等宽字体。

## 模型连接与账号

桌面支持 FluxAgent 托管模型和自定义 API 连接。可在模型设置中添加自己的服务地址、API Key 与 Model ID，再从输入框的模型选择器切换连接。自定义连接支持 OpenAI Chat Completions、OpenAI Responses 与 Anthropic Messages 格式，推理请求直接发送到配置的服务商，不经过 FluxAgent 托管模型后台；服务访问权限和凭据由使用者自行提供。

官方账号（邮箱验证注册、密码登录、GitHub OAuth 和设备会话）由独立的私有 FluxAgent Cloud 服务提供，本仓库只包含桌面客户端一侧。桌面默认连接 `https://app.starwardcn.com/fluxagent-account`，客户端契约见[产品账号](docs/architecture/product-accounts.md)。本地开发时，在启动桌面前将 `FLUXAGENT_ACCOUNT_URL` 设为提供兼容账号接口的 loopback 地址。

托管模型使用账号服务提供的模型目录与认证，两种连接路径与后台接口见[桌面模型提供方式](docs/architecture/desktop-managed-models.md)。当前桌面欢迎页仍要求登录账号才能进入工作台，自定义 API 连接也受这一界面入口限制；应用登录与自定义服务商认证是两个独立环节，可通过 `FLUXAGENT_ACCOUNT_URL` 指向兼容的账号服务。

开源许可覆盖仓库源码，不包含托管服务、模型调用额度、API 凭据和平台签名凭据。自定义模型连接不依赖 FluxAgent 托管模型权限或额度；使用托管模型时需要配置可用的账号与模型后台。

## 当前开发格式与许可

界面、菜单、应用制品及原生辅助程序使用 FluxAgent 名称。产品尚未正式上线，接口、配置、数据结构和本地开发样本直接更新，不维护旧名别名、回退读取、双写、兼容门面或运行时迁移器。模型提供商协议适配、当前崩溃恢复、事务完整性和安全校验仍按真实职责维护。详见[当前开发格式](docs/architecture/fluxagent-current-format.md)。

FluxAgent 使用 [Apache License 2.0](LICENSE)；FluxOs 保留独立 MIT 开源许可。历史 MIT 源码的许可声明保留在 [LICENSE.legacy-MIT](LICENSE.legacy-MIT)，第三方组件继续遵守各自的许可与署名要求，详见 [NOTICE](NOTICE)。

欢迎提交问题与 Pull Request，参与开发前请阅读[贡献指南](CONTRIBUTING.zh.md)。安全漏洞请按[安全政策](SECURITY.md)私下报告。

详见[包架构](docs/architecture/packages.md)、[仓库边界](docs/architecture/repository-boundary.md)和[迁移记录](docs/architecture/fluxagent-migration.md)。
