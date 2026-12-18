# FluxAgent 项目介绍

FluxAgent 是采用 Apache-2.0 协议的开源桌面生产力产品，基于独立 MIT 开源内核 KaiLoongOs。用户选择托管模型或自定义 API 连接与本地工作区，通过任务、会话和审批界面控制执行过程。桌面设置支持自定义服务地址、API Key 和 Model ID，自定义推理请求直接发送到所配置的服务商，不经过 FluxAgent 托管模型后台。两种连接的接入契约见[桌面模型提供方式](architecture/desktop-managed-models.md)。

当前桌面欢迎页仍要求登录账号才能进入工作台，包括使用自定义 API 的情况；可配置自托管账号服务替换默认地址。源码许可不包含托管服务、模型调用额度或供应商凭据。自定义连接使用自己的服务权限和凭据，不依赖 FluxAgent 托管模型额度；托管模型则需要可用的账号与模型后台。

## Agent Core

内核维护在独立的同级 `KaiLoongOs/` 仓库，负责模型请求、Agent 循环、工具执行、上下文管理、会话持久化、任务编排以及本地资料服务。Skills、MCP、Plugins 和 Work Packs 提供本地扩展能力。公共导出将执行逻辑与 Desktop 界面和原生驱动分开。

## Desktop

桌面端位于 `apps/desktop`，使用 Electron、Vite 和 TypeScript。Renderer 展示任务、会话、检索结果、工具活动、设置和资料中心；主进程负责应用生命周期、系统权限、浏览器、电脑和终端适配，并通过运行时宿主调用内核。

Desktop 的远控功能由 `apps/remote-mobile` 和 `packages/remote-protocol` 配套实现。浏览器客户端需要与桌面主机配对，执行和模型凭据保留在主机。

## 开发

使用 Node.js 22.13+、npm 和 ripgrep，按项目 README 克隆同级 KaiLoongOs 并检出 `kaiLoongOsRevision`，在 FluxAgent 仓库根目录运行 `npm ci`，再运行 `npm run dev:desktop`。完整检查命令为 `npm run ci`，包括静态检查、类型检查、测试、构建和仓库边界验证。

源码和问题反馈位于 [aibinghe/KaiLoong-Harness](https://github.com/aibinghe/KaiLoong-Harness)。欢迎按[贡献指南](../CONTRIBUTING.zh.md)提交 PR；漏洞请按[安全政策](../SECURITY.md)私下报告。更多说明见[项目 README](../README.zh.md)、[架构总览](architecture/project-overview.md)和[文档目录](README.md)。
