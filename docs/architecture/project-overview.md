# FluxAgent 架构总览

FluxAgent 是 Apache-2.0 开源桌面产品，消费独立 MIT 内核 KaiLoongOs。项目按领域包组织，详细职责、依赖和验收命令见 [包架构](packages.md)。当前 worktree 是独立 npm workspace；顶层工作区容器不是安装根目录。

Desktop Renderer 使用 `@fluxagent/renderer`，通过 preload / IPC 连接 DesktopRuntimeHost。宿主以 `@fluxagent/workbench` 的 WorkbenchRuntime 组织应用服务，再由 `@kailoongos/agent-runtime` 执行 Agent。浏览器、电脑与终端驱动由 Electron 宿主注入，运行时包不依赖 Electron。

数据协议位于内核 `contracts`，平台适配位于内核 `platform`，模型、工具、扩展、会话、资料各自归属独立包。内核 `presentation` 维护纯界面投影，产品 `renderer` 负责节点渲染与资源生命周期。当前只消费领域包声明入口，没有 agent-core 兼容门面。

| 阅读目标 | 源码入口 |
| --- | --- |
| 桌面装配、状态和 IPC | `apps/desktop/renderer/workbench.ts`、`apps/desktop/preload.cjs` |
| 帧调度、节点复用与资源清理 | `packages/renderer/src/scheduler.ts`、`keyedList.ts`、`lifetime.ts` |
| 会话与任务视图 | `../KaiLoongOs/packages/presentation/src/conversationViewProjection.ts`、同目录 `transcriptIndex.ts` |
| Electron 与运行时宿主 | `apps/desktop/main.mjs`、`runtimeHost.ts` |
| 应用编排 | `packages/workbench/src/workbench/workbenchRuntime.ts` |
| Agent 装配与执行 | `../KaiLoongOs/packages/agent-runtime/src/runtime/agentRuntime.ts`、该包 `src/agentEngine.ts` |
| 会话持久化 | `../KaiLoongOs/packages/conversations/src/conversations/conversationRepositoryV2.ts` |
| 远控 | `packages/remote-protocol`、`apps/remote-mobile` |
