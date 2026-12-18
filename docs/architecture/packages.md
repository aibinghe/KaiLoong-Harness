# FluxAgent 包架构

当前工作区容器下有两个独立 Git/npm 根目录：`FluxAgent/` 是 Apache-2.0 开源桌面产品，`KaiLoongOs/` 是 MIT 开源内核。内核九个领域包使用 `@kailoongos/*`；产品的 workbench、renderer、remote-protocol、i18n 四个包和四个 apps 使用 `@fluxagent/*`。工作区容器不是安装根目录。当前拓扑没有 agent-core 门面或 desktop 兼容符号链接，内核源码只有一份。

## 职责与数据所有权

| 包 | 负责 | 公共数据与入口 |
| --- | --- | --- |
| `contracts` | 浏览器与宿主共享的协议、类型及纯规则 | AgentTurn、ToolCall、ToolResult、ConversationEvent、模型配置、状态、Git 与工具执行接口 |
| `platform` | Node 文件、进程、网络、用户目录与宿主配置存储 | 原子文件操作、锁、ActiveProfilePaths、ModelConfigurationStorage |
| `models` | 模型发现、配置规则及提供商协议转换 | ModelPreset、配置服务、流解析、当前提供商参数适配 |
| `tools` | 实际工具执行、权限、搜索、记忆和后台进程 | NodeToolExecutor、RuntimeTaskManager、PermissionPipeline |
| `extensions` | MCP、Skills、本地插件与 Work Pack | McpClient、SkillRuntime、PluginService；Skills 通过 SkillPromptTarget 注入指令 |
| `agent-runtime` | Agent 执行与生命周期、上下文、子任务协调 | AgentEngine、createAgentRuntime、运行控制与事件 |
| `conversations` | 会话事件、存储、恢复与隐私处理 | ConversationRepositoryV2、事件日志、会话管理 |
| `profiles` | 用户资料隔离、工作区绑定、归档与导入导出 | ProfileStorageLayout、Archive 服务 |
| `presentation` | 无 DOM 的确定性界面投影 | ConversationViewState、TaskFlowProjectionState、TranscriptIndex |
| `i18n` | 产品界面的语言资源与浏览器安全的格式化辅助 | 类型化文案键、locale 选择、Intl 格式化及显式标记元素的翻译 |
| `renderer` | React 界面与原生内容适配 | React 时间线、TanStack 历史窗口、Markdown/代码/差异、工具结果；RenderLifetime 只管理宿主资源 |
| `workbench` | 应用层装配和服务 | WorkbenchRuntime、设置、项目、产物、命令及任务会话 |
| `remote-protocol` | 远控配对、授权、加密与同步 | 保留独立的宿主和浏览器入口 |

`apps/desktop` 拥有 Electron、IPC、原生浏览器/电脑/终端驱动、界面装配与产品样式。`apps/remote-mobile` 消费远控协议。产品账号服务与模型代理属于私有 FluxAgent Cloud 后端，不在本仓库；桌面通过 HTTPS 访问账号服务，邮件与 OAuth 密钥不进入客户端。详见[产品账号](product-accounts.md)。

## 依赖规则

以下为各 manifest 的直接领域包依赖，不包含第三方 npm 库。Core 列不允许指向产品包；桌面原生能力通过契约注入。

| 包 | 直接领域包依赖 |
| --- | --- |
| `@kailoongos/contracts` | 无 |
| `@kailoongos/platform` | 无 |
| `@kailoongos/models` | `@kailoongos/contracts`, `@kailoongos/platform` |
| `@kailoongos/tools` | `@kailoongos/contracts`, `@kailoongos/platform` |
| `@kailoongos/extensions` | `@kailoongos/contracts`, `@kailoongos/platform` |
| `@kailoongos/presentation` | `@kailoongos/contracts` |
| `@kailoongos/agent-runtime` | `@kailoongos/contracts`, `@kailoongos/extensions`, `@kailoongos/models`, `@kailoongos/platform`, `@kailoongos/presentation`, `@kailoongos/tools` |
| `@kailoongos/conversations` | `@kailoongos/agent-runtime`, `@kailoongos/contracts`, `@kailoongos/models`, `@kailoongos/platform`, `@kailoongos/presentation` |
| `@kailoongos/profiles` | `@kailoongos/conversations`, `@kailoongos/platform` |
| `@fluxagent/i18n` | 无 |
| `@fluxagent/renderer` | `@kailoongos/presentation`, `@fluxagent/i18n` |
| `@fluxagent/remote-protocol` | 无 |

所有跨包引用使用声明过的包入口，禁止 `../另一个包/src`、`dist` 深导入和循环依赖，包括类型依赖。内核自己的 [独立架构说明](../../../KaiLoongOs/docs/architecture/packages.md) 可在公开仓库单独阅读。

`scripts/verify-architecture.mjs` 明确列出允许依赖并解析 TypeScript import/export/dynamic import。它检查跨目录访问、未声明依赖、未公开入口、循环依赖和浏览器代码引入 Node/Electron。修改依赖图必须同时更新架构决策与检查。

`contracts` 不从实现层获取类型：模型配置、Git 快照和 ToolExecutor 接口已下沉。Skills 接收最小的 `SkillPromptTarget`，不依赖 AgentEngine。`presentation` 使用事件和快照类型，不导入会话存储或运行时。

`i18n` 是产品的浏览器安全叶子包，不依赖 Node、Electron 或宿主领域包。桌面 renderer、共享 renderer、远控界面与主进程可消费同一份文案资源；读取宿主配置和触发应用重启仍由桌面应用负责。内核不导入产品语言资源。

## 桌面渲染流程

1. IPC 事件经过 `applyConversationViewEvent`，按 conversation、generation 和 sequence 接受，避免旧快照覆盖新事件。连续正文/工具增量在前台用 30ms 窗口批量应用，最多 256 条；控制与终态事件先排空增量，保留每个事件的顺序和内容。
2. `TranscriptIndex` 在接收数据时维护消息、调用、结果和内容版本；绘制时按 ID 获取，避免每个工具节点扫描整个历史。
3. React 管理时间线的行结构、disclosure、局部状态与释放；TanStack Virtual 根据滚动视口挂载历史窗口，当前运行的 live tail 保持正常文档流。消息与工具以实际内容版本失效，同长度修正也刷新；已确认的产品内容通过有限的原生 DOM 适配岛接入。
4. `streamingMarkdown` 复用稳定语义前缀并重新解析可变尾部；完成边界进行完整语义解析，迟到的引用定义也会使前文失效。代码高亮和可计算的差异在空闲时处理，并设置单任务规模上限。
5. React 的桌面会话 effect 管理 `mountWorkbench` 的创建与释放；`RenderLifetime` 继续管理原生监听器、帧任务、定时器、IPC 订阅和观察器。隐藏文档继续接受有序事件，跳过时间线绘制，重新可见后补绘最新状态。

页面骨架与图标在 `workbenchShell.ts`、`workbenchIcons.ts`；宿主动作和页面状态在 `workbench.ts`。样式保持在应用端，运行状态的事实来源仍是运行时及持久化事件。

历史行默认超过 60 项启用窗口化；展开选择保存于 React 状态，离屏卸载再回挂恢复该选择。导航目录从完整投影生成，并通过 `revealNode`/`revealTurn` 挂载未在 DOM 中的目标。窗口化限制浏览器持有的历史 DOM，不代表投影、IPC、持久化或单份超大正文已经变成常数成本。

## 构建与验证

从产品仓库根目录运行 `npm ci`。产品根 manifest 声明开发工具及九个内核 file 依赖，各 workspace 声明实际运行依赖；产品和内核各自维护锁文件。CI checkout 必须与根 manifest 的 `kaiLoongOsRevision` 一致；`kaiLoongOsVersion` 与九个内核包版本一致。产品 workspace 可以使用各自的开发版本，不把全部包强行统一成相同版本。`private: true` 用于防止 npm 误发布，源码仍按 Apache-2.0 开源。

本地构建消费当前两仓工作树。HEAD 相同也可能包含 dirty 改动；构建和验收记录须保留两仓 HEAD、dirty 状态与文件摘要，不能以版本号或固定 revision 替代产物来源证据。源码测试、编译产物、隔离 Electron、实际安装包和真实服务分别报告。

- `npm run build:packages`：先构建独立 KaiLoongOs，再解析产品 manifest 的依赖图，按拓扑顺序构建产品包，生成 JS、声明和插件子进程资源。`build:core` 只构建独立内核。
- `npm run type-check:all`：检查包和应用。各包也可独立检查；上游声明需要先构建。
- `npm test`：先构建包，再运行当前源码测试；多进程测试使用本次构建产物。
- `npm run test:desktop`、`npm run test:remote`：桌面与远控回归。
- `npm run verify:architecture`、`verify:boundary`、`verify:workspace`：持续执行结构约束。
- 渲染冒烟（真实 Electron、独立临时 Profile 与本地测试模型，检查流式消息节点、完成、新建/切换会话、历史回放和订阅释放）需要账号服务，在私有 FluxAgent Cloud 中运行 `npm run qa:renderer`。

开发启动监听所有包的源目录。Electron 打包通过应用 manifest 收集传递依赖；打包检查要求声明的内核与产品包实际存在。未上线阶段只维护当前 API、配置与数据结构，不增加旧门面或运行时迁移；当前事务恢复、安全检查和模型协议适配继续保留。
