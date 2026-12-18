# KaiLoong Harness

[English](README.md)

KaiLoong Harness 是采用 [Apache-2.0](LICENSE) 协议的开源桌面生产力产品，基于独立维护、采用 MIT 协议的 [KaiLoongOs](https://github.com/aibinghe/KaiLoongOs) 内核，提供项目、会话、工具执行、审批、浏览器/电脑/终端适配和插件能力。

## 开发启动

需要 Node.js 22.13+、npm 和 ripgrep。两个仓库以同级目录保存，并使用 FluxAgent 声明的内核提交：

```sh
git clone https://github.com/aibinghe/KaiLoongOs.git
git clone https://github.com/aibinghe/KaiLoong-Harness.git
cd FluxAgent
git -C ../KaiLoongOs checkout "$(node -p 'require("./package.json").kaiLoongOsRevision')"
npm ci
npm run dev:desktop
```

`npm ci` 会安装独立内核的依赖；内核源码只维护在 KaiLoongOs 中，产品通过 `@kailoongos/*` 的声明入口消费它。产品包使用 `@fluxagent/*`；manifest 中的 `private: true` 仅用于防止意外发布到 npm，不限制 Apache-2.0 赋予的源码使用权。

上面的 checkout 用于全新克隆；已有工作区先检查并保留未提交改动。`package.json` 的 `kaiLoongOsRevision` 是 CI 固定提交，`kaiLoongOsVersion` 是包版本，两者职责不同。本地 file 依赖会构建相邻内核当前工作树，包括 dirty 改动，不能把本地通过写成固定提交的干净构建通过。验收记录须区分两仓 HEAD、dirty 状态和源码/构建摘要。

## 桌面版本

两版共用桌面客户端源码。构建将版本写入应用，打包时据此校验版本与应用标识。

| | 社区版（默认） | 官方版 |
| --- | --- | --- |
| 开发启动 | `npm run dev:desktop` | `npm run dev:desktop:official` |
| 构建 | `npm run build:desktop` | `npm run build:desktop:official` |
| 本机应用包 | `npm run package:dir --workspace @fluxagent/desktop` | `npm run package:dir:official --workspace @fluxagent/desktop` |
| 应用名与 ID | KaiLoong Harness Community · `dev.fluxagent.desktop.community` | KaiLoong Harness · `dev.fluxagent.desktop` |
| 配置根 | `~/.fluxagent-community` | `~/.fluxagent` |
| Electron 数据根（macOS） | `~/Library/Application Support/KaiLoong Harness Community` | `~/Library/Application Support/KaiLoong Harness` |

Windows 和 Linux 使用系统应用数据目录下对应的应用名。两版使用各自的配置、会话和 Electron 数据。使用开发或测试路径覆盖时，为两版分别指定目录。

社区版制品输出到 `release/community/`，官方版输出到 `release/`。原生安装包使用桌面 workspace 的 `package:mac`、`package:win`、`package:linux`，官方版命令加 `:official`。用 `npm run verify:desktop:package` 校验社区版，官方版追加 `-- --edition=official`。同一 checkout 中，两版打包依次执行，以便共享中间构建目录。

## VPS 工作区

在输入框下方点「本机执行 → 添加 VPS」，填写 SSH 主机、用户、端口和服务器上的绝对目录。保存会验证连接和目录。之后用同一个菜单切换本机与 VPS，或在「管理 VPS 工作区」移除连接。切回本机会打开本次运行中最近使用的本地目录。

也可以在当前对话中让 Agent 列出、添加、移除或切换 VPS 工作区，例如「添加 staging，SSH 用户 deploy，主机 staging.example.com，目录 /srv/project」。操作遵循当前审批模式。切换后，新任务使用所选位置，当前任务继续在原工作区执行。移除连接前，请结束该主机上的任务并关闭终端。

桌面使用系统 OpenSSH、现有密钥和 `known_hosts`。首次连接请先在终端核对服务器主机密钥指纹并完成一次 SSH 登录。使用 SSH 配置别名时，表单里的用户和端口以填写值为准。服务器需有 Python 3 和 POSIX shell。

选中 VPS 后，输入框旁的目录入口支持浏览和编辑 UTF‑8 文本，内置终端也连接该主机。代理的文件工具限定在工作目录，代理执行 Shell 命令需要「完全访问」，命令以登录的 SSH 用户权限运行。Git 可在 SSH 终端使用。任务记录和模型设置保存在本机，移除连接后可查看历史任务。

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
```

签名和公证发布需要相应平台及开发者凭据。电脑操控当前要求 macOS 原生授权。产品 CI 固定内核提交，并与开源内核 CI 分开；CI 结果不替代真实前台和原生体验验收。

## 界面字体

在「设置 → 外观 → 布局与阅读」选择界面字体：系统默认、Arial、Helvetica Neue、Avenir Next、Georgia、Times New Roman、黑体（苹方 / 微软雅黑）、宋体、楷体、圆体或等宽（Menlo / Consolas）。选择立即应用于界面与对话，并保存在本机，重启后恢复。字体使用系统现有字库，具体字形取决于本机安装情况；西文字体的中文部分使用匹配的系统中文字体，代码、编辑器和终端仍使用各自的等宽字体。

## 模型连接与账号

社区版启动后直接进入工作台。点侧栏「设置」，在「模型 → 自定义 API 连接」添加服务地址、API Key 和 Model ID，再从输入框的模型选择器切换连接。两版的自定义连接支持 OpenAI Chat Completions、OpenAI Responses 和 Anthropic Messages 格式，推理直接发送给配置的服务商。

官方版登录后进入工作台，可选择 KaiLoong Harness 托管模型或自定义 API。邮箱、GitHub OAuth 和设备会话由独立的私有 FluxAgent Cloud 服务提供。官方版默认连接 `https://app.starwardcn.com/fluxagent-account`，本地开发可将 `FLUXAGENT_ACCOUNT_URL` 指向提供账号接口的回环地址。托管模型使用账号服务提供的目录和授权。详见[产品账号](docs/architecture/product-accounts.md)和[桌面模型提供方式](docs/architecture/desktop-managed-models.md)。

开源许可覆盖仓库源码，不包含托管服务、模型调用额度、API 凭据和平台签名凭据。自定义模型连接不依赖 KaiLoong Harness 托管模型权限或额度；使用托管模型时需要配置可用的账号与模型后台。

## 当前开发格式与许可

界面、菜单、应用制品及原生辅助程序使用 KaiLoong Harness 名称。产品尚未正式上线，接口、配置、数据结构和本地开发样本直接更新，不维护旧名别名、回退读取、双写、兼容门面或运行时迁移器。模型提供商协议适配、当前崩溃恢复、事务完整性和安全校验仍按真实职责维护。详见[当前开发格式](docs/architecture/fluxagent-current-format.md)。

KaiLoong Harness 使用 [Apache License 2.0](LICENSE)；KaiLoongOs 保留独立 MIT 开源许可。历史 MIT 源码的许可声明保留在 [LICENSE.legacy-MIT](LICENSE.legacy-MIT)，第三方组件继续遵守各自的许可与署名要求，详见 [NOTICE](NOTICE)。

欢迎提交问题与 Pull Request，参与开发前请阅读[贡献指南](CONTRIBUTING.zh.md)。安全漏洞请按[安全政策](SECURITY.md)私下报告。

详见[包架构](docs/architecture/packages.md)、[仓库边界](docs/architecture/repository-boundary.md)和[迁移记录](docs/architecture/fluxagent-migration.md)。
