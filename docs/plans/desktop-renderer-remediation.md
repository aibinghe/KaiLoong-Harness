# 桌面渲染层整改计划

状态：待确认。版本：2026-10-27。范围：`apps/desktop/renderer`、`packages/renderer`，不改 KaiLoongOs 内核与主进程协议。

## 起点（2026-10-27 源码核验）

| 项 | 现状 |
| --- | --- |
| 类型检查 | `apps/desktop` 的 `tsc --noEmit` 通过 |
| 渲染器测试 | 418 个中 417 个通过；`workbenchPanels.test.ts > keeps task surfaces independent from the work drawer` 失败，原因是断言了源码里的一段 JSX 字符串 |
| 未提交改动 | FluxAgent 有 160 项未提交改动，KaiLoongOs 有 39 项（React 迁移进行中） |
| 输入区缺陷 | `styles.css` 1132 行：容器宽度 420–560px 时 `.approval-pill` 被限成 62px 宽，但 `#approval-name` 只在 `.inspector-open` 下才不换行，文字被挤成竖排 |
| 渲染结构 | React `Timeline` → `DomIsland` → `createMessageElement`（命令式拼 DOM）→ 每条正文单独 `createRoot` 并 `flushSync` |
| `workbench.ts` | 5175 行，`mountWorkbench` 一个闭包里约 100 个可变变量、约 200 个内部函数；事件处理直接修改 `currentSnapshot` |
| 无入口代码 | `profileCenter`、`profileSwitcher`、`profileImportWizard`、`profileExportWizard` 没有运行时引用；`createMessageElement` 的 `includeTools=true` 分支、`createToolCard`、`createTaskThinkingBlock`、`createToolActivity`、`createThinkingBlock` 走不到 |
| 未使用检查 | `knip.json` 设置了 `ignoreWorkspaces: ["apps/desktop"]`，最大的包不检查 |
| 深色主题 | `styles.css` 有 325 条 `html[data-theme="dark"]` 覆盖规则，基础规则里写死浅色十六进制值 |
| i18n 漏网 | CSS `content:` 里写了中文：`styles.css` 419 行、1114 行 |
| CSP | `img-src` 和 `connect-src` 允许 `http:`、`ws:`；渲染器源码里没有 `fetch`、`WebSocket`、`EventSource`，Markdown 也只放行 https 图片 |
| 测试方式 | 94 个桌面测试文件中有 18 个读源码做文本断言；vitest 环境是 `node`，没有 DOM |

## 原则

- 每个阶段单独提交，可以单独回退；一次提交只做一件可归因的事。
- 不添加兼容层、别名或双路径（`AGENTS.md`）。旧路径确认无入口后直接删除。
- 视觉验收以真实 Electron 渲染的截图和元素实际尺寸为准，"没有溢出"不算验收。
- 每个阶段结束时打包，替换 `/Applications/FluxAgent.app`，保留账号、工作区、任务记录和用户数据，并核验签名、安装内容和实际启动界面。

## 固定验收矩阵

除非某阶段另有说明，每个阶段都要跑：

- `npm run type-check:all`、`npm run lint`、`npm run test:desktop`、`npm run knip`（P2 起覆盖 `apps/desktop`）
- 主区宽度 420、480、560、760、1040、1440px × 浅色/深色 × 默认强调色和一个非默认强调色，分别截图；同时检查输入区控件的文字行数、控件边界和滚动容器层数
- 场景：空工作台、流式回答、展开的终端阶段（25 条命令）、审批卡、长会话（虚拟列表开启）、设置模型页
- `npm run qa:desktop:settings`、`npm run qa:contrast`；需要账号服务的渲染冒烟在 FluxAgent Cloud 运行 `npm run qa:renderer`
- P5、P6 额外在 FluxAgent Cloud 运行 `npm run qa:renderer:performance`，和 P0 基线比较

## 阶段

### P0 基线与检查点

1. 把现有的未提交改动按主题分别提交为检查点（需用户确认，见"待决定"第 1 条）。
2. 修复 `workbenchPanels.test.ts` 那个失败的测试：改成断言渲染结果，不再匹配源码字符串。
3. 用固定验收矩阵生成基线截图、尺寸报告和性能报告，存到 `apps/desktop/generated/renderer-remediation/baseline/`（未跟踪目录）。

退出条件：测试全部通过；基线报告能用一条命令重新生成。

### P1 窄宽布局

1. 输入区：把 `#approval-name`、`#model-name`、`reasoning` 标签的 `white-space: nowrap` 和省略号规则移到基础样式；控件按固定优先级收起（审批文字 → 推理文字 → 模型名 → 上下文环），不再整行 `flex-wrap`。
2. 终端阶段展开后，检查对话区和阶段内部是否各有一层滚动。按 `renderer/AGENTS.md`"滚动容器只有一层"的要求，阶段内容改为跟随对话区滚动，用分页限制高度；首尾行不得被裁切。
3. 补一个 UI 检查：在每个宽度下，输入区里每个按钮的文字只能占一行，控件不能互相重叠。

退出条件：矩阵里所有宽度都没有竖排文字、被截断的行和双滚动条。

### P2 删除无入口代码

1. 删掉 `createMessageElement` 的 `includeTools`、`includeThinking` 参数和对应分支，以及 `createToolCard`、`createTaskThinkingBlock`；删除 `richContent.ts` 里的 `createToolActivity`、`createThinkingBlock`、`setThinkingBlockExpanded`、`settleThinkingBlock`、`updateThinkingBlock`，以及 `.thinking-block`、`.tool-activity` 的样式。
2. 资料管理模块（`profileCenter*`、`profileSwitcher`、`profileImportWizard`、`profileExportWizard`、`profileCenter.css`、`styles.css` 2192–2581 行的 `profile-manager-*`）：按"待决定"第 2 条处理。
3. `knip.json` 去掉 `ignoreWorkspaces`，为 `apps/desktop` 配置渲染器、主进程和 preload 的入口；清掉 knip 报出的其余未使用导出。

退出条件：knip 覆盖桌面包且结果为空；打包体积和 CSS 行数下降。

### P3 文案与 CSP

1. CSS 的 `content:` 文案改为由 TS 写入 `data-*` 属性，或直接写成元素文本，统一走 `t()`；排查 TS 里剩下的 28 处中文字面量，界面文案移进 i18n。
2. 拖放状态的颜色改用令牌，补上深色主题的值。
3. CSP：生产包的 `img-src` 去掉 `http:`；`connect-src` 收紧到 `'self'`。如果开发环境热更新需要 `ws://localhost`，只在开发模式下注入。上线前核对打包后的应用没有被 CSP 拦截的请求。

退出条件：英文界面没有中文残留；打包后的应用控制台没有 CSP 报错。

### P4 主题改为令牌驱动

1. 在 `ui/tokens.css` 里补齐语义令牌，按区域补：输入区、侧栏、对话区、右侧面板、菜单、设置、编辑器和终端。基础规则只引用令牌；深色主题只在 `html[data-theme="dark"]` 下改令牌的值。
2. 按区域逐批删除 `styles.css` 里对应的深色覆盖规则，每个区域一次提交，每批都截图比对。
3. 加一个检查脚本，接入 `npm run lint`：除 `ui/tokens.css` 外，CSS 不得出现十六进制颜色、`rgb()` 字面量、令牌之外的 `font-size` 和零散的 `z-index`（z-index 改为令牌化的层级表）。

退出条件：深色覆盖规则只剩令牌定义；检查脚本结果为 0；矩阵截图和 P0 基线相比，只允许预期内的差异，逐张列出。

### P5 消息行改为纯 React

1. 新建 `UserMessage`、`AssistantMessage` 组件，包含正文（直接用 `ReactMarkdown`）、图片和文件附件、能力标签、消息元信息和操作、编辑器（取代 `startEditingTurn`）。`Timeline` 的 `MessageRow` 直接渲染这些组件。
2. 删除消息路径上的 `DomIsland`、`createMessageElement`、`renderMarkdown`/`mountRichContent` 的每条消息单独建根，以及延后卸载的逻辑。
3. 工具内容（`createExecutionToolContent`、`toolResultView.ts`、`executionToolContent.ts`）同样改成 React 组件，最后删除 `DomIsland`。
4. 焦点、展开状态和滚动锚点改由 React 状态和 `TranscriptViewport` 管理，删除 `restoreToolResultViewState` 等手工搬运。

退出条件：渲染树中只剩一个 React 根；流式输出、编辑重发、审批、长会话的 QA 全部通过；性能报告中长会话的帧耗时和内存不差于 P0 基线。

### P6 拆分 `workbench.ts`

1. 引入一个不可变的工作台状态容器（快照加派生视图）。事件处理只产生新状态，不再修改 `currentSnapshot`。
2. 按面板拆出 React 组件，各自订阅需要的状态：输入区（附件托盘、能力托盘、菜单、审批、模型和推理选择）、右侧面板（`renderInspector`、浏览器、产物、文件编辑器）、审批卡和工作流面板、顶栏和侧栏。
3. `workbenchShellMarkup` 的字符串模板改为 React 外壳；`main.ts` 只保留一个根。
4. `paintSnapshot` 的整体重绘改为按订阅更新，去掉每次重绘都对全部会话做的 `JSON.stringify`。

退出条件：`workbench.ts` 只负责装配，控制在 800 行以内；每个面板都能单独挂载测试；性能不差于基线。

### P7 测试改造

1. vitest 增加 `happy-dom` 环境，仅用于渲染器测试。
2. 18 个源码文本断言测试改成渲染后检查 DOM 的行为测试。只有真正约束依赖方向和导入边界的检查才保留文本检查，并移入 `verify:architecture`。

退出条件：渲染器测试不再读取源码文件。

### P8 收尾

1. 更新 `docs/architecture/renderer-ui-foundation.md`（令牌位置、层级、设置页 API 连接的现状）、`renderer/AGENTS.md` 和本计划的状态。
2. 最终打包替换，分别报告源码、安装包和真实使用三个层面的验证结论。

## 依赖与顺序

P0 → P1 → P2 → P3 → P4 → P5 → P6 → P7 → P8。P1 到 P4 改动小、风险低，可以先交付。P5 和 P6 改动面大，开始前确认范围；P7 依赖 P5、P6 之后组件能单独挂载。

## 待决定

1. **现有未提交改动**：开始前是否按主题分别提交为检查点？不提交的话，整改和进行中的 React 迁移会混在同一批 diff 里，无法单独回退。
2. **资料管理模块**：`renderer-ui-foundation.md` 写着"对应内核与已有模块并未因为去掉入口而删除"。这次是删除渲染层的这些模块（主进程和内核不动），还是保留并加入 knip 白名单？
3. **范围**：是否全部执行到 P8，还是先交付 P1–P4，再决定 P5–P7？
4. **设置页的自定义 API**：源码里有"自定义 API / 添加连接"，文档说"设置不提供用户 API 地址、密钥"。以源码为准、更新文档，对吗？
