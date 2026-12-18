# 一切可视化

调研与首版实现：2026-10-24。

## 官方资料与产品取舍

| 产品 | 已核对的能力 | FluxAgent 借鉴点 |
| --- | --- | --- |
| [ChatGPT Visualizations](https://learn.chatgpt.com/docs/visualizations) | 对话内图表、地图、计算器、模拟器和交互解释；可继续要求修改；结果通常是生成时的数据快照 | 根据问题主动选择表达形式，只有交互有意义时提供控件 |
| [Claude Artifacts](https://support.claude.com/en/articles/17153992-what-are-artifacts-and-how-do-i-use-them) | 独立成果视图，文档、设计、图表、仪表盘和小工具，可继续编辑与复用 | 预览、源码、导出与持续迭代 |
| [Gemini](https://blog.google/innovation-and-ai/products/gemini-app/3d-models-charts/) | 对话内交互图表与 3D 可视化 | 调节参数观察结果；3D 另行实现，首版不声称覆盖 |
| [NotebookLM](https://blog.google/innovation-and-ai/models-and-research/google-labs/notebooklm-studying-help/) | 根据资料生成交互思维导图，呈现概念联系 | 图示必须有资料依据 |
| [Perplexity](https://www.perplexity.ai/en-GB/hub/use-cases/personal-finance-dashboard) | 图表、筛选、指标面板和数据来源 | 数据来源与假设随图展示；首版是离线快照 |
| [Copilot](https://learn.microsoft.com/en-us/dynamics365/project-operations/pro/ai-capabilities/visualize-data-in-copilot) | 当前表格数据的交互图表、自然语言探索 | 数据与图表应能对应 |

以上为官方页面核对，功能开放条件以各产品页面为准。这些能力不代表 FluxAgent 首版已全部实现。

## 首版行为

通过自然语言要求“可视化解释这个原理”“把这些数据画成图”“画出调用链”“做一个可调参数的模拟器”。产品身份指令告知模型何时主动生成，保留简短回答与纯文本请求的选择权。

模型输出 `visualization` fenced block，内容为完整的、自包含的 HTML/CSS/原生 JavaScript；静态图也可使用 `svg` fenced block。回答完成后直接呈现预览，流式期间保留原文。支持源码切换、重置交互状态、放大（Escape 收起）和导出 HTML/SVG。放大使用原生顶层 modal dialog，避开对话折叠容器的 transform 与滚动遮罩；切换时不搬移 iframe，保留交互状态并维持原位置占位。重开会话时从原回答重新渲染；后续修改输出完整新版本，旧版本保留在对话记录中。无需新增历史数据格式。

用 SVG、Canvas 和 HTML 可表达图表、流程、架构、时间线、关系图、地图示意与参数模拟；每份具体内容与控件由模型按问题生成。这里不是内置的专业 GIS、3D 引擎或通用 React 项目运行器。

## 边界

- 生成内容在 专用离线协议页面的 sandbox opaque origin 中运行，仅允许脚本；不给 same-origin、桌面桥接、弹窗、表单提交、子框架或下载权限。
- CSP 在生成内容前生效，禁止网络、外部依赖和本地资源；桌面主进程额外拦截生成页面发起的子框架导航。
- 导出由宿主执行。HTML 在外部浏览器中仍保留离线 CSP；直接导出的 SVG 是原始文件。
- 单个源码上限 300000 字符；超过后保留源码与导出，引导拆分，避免启动超大视图。
- 来源、单位、假设、演示数据标注和可访问性由产品指令约束，具体模型输出仍需核对；不能把本地模拟数据说成实时业务数据。
- 不支持 CDN、npm 依赖、跨会话交互状态、自动刷新数据源或托管分享。自包含页面可能包含耗时脚本，sandbox 不是 CPU/内存配额；不能宣称资源级隔离。
- 首版尚未覆盖独立成果库/跨对话版本管理、专门的 Mermaid 编辑器、图形编辑、3D、在线地图或截图导出。后续能力继续复用预览边界，按真实需要增加。

## 职责与验证

产品输出策略位于 workbench 的 `visualizationInstructions.ts`，渲染边界位于 renderer 的 `visualization.ts`，桌面主进程负责导航隔离。KaiLoongOs 不依赖 UI。

运行 `node scripts/visualization-ui-qa.mjs` 构建真实渲染 fixture，再用 Electron 运行 `scripts/visualization-electron-qa.mjs` 验证交互、隔离、流式完成、源码切换与尺寸并生成截图。放大回归使用真实工作台层级（含 transformed 折叠区与 transcript 遮罩），检查滚动后连续开合、预览内 Escape、HTML/SVG 尺寸、窄窗口、移除消息后的弹窗清理及截图。源码、安装包与真实模型端到端验证分别报告。
