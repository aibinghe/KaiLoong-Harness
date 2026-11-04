# 长任务桌面渲染

持续任务的成本必须由本次变化和当前展开内容决定，不能让每个 token 重做整个任务历史。

## 已处理的增长路径

- 主时间线改由 React 管理行结构、disclosure、分页和生命周期，历史超过 60 项时由 TanStack Virtual 按视口挂载；当前运行的 live tail 保持正常文档流。焦点与主动导航目标可保留在窗口内，展开选择在离屏卸载后回挂恢复。原生消息、工具和宿主资源仍通过明确的适配岛接入，语义投影继续独立于 UI 框架。
- 内核工具投影维护 invocation、run 和 response 的索引，避免每次工具增量遍历全部历史；同一提供商重复 call ID 仍按主机 operation identity 隔离。
- 桌面将同一会话、代际、连续序号的 stream.delta / tool.delta 在前台按 30ms 窗口批处理，最多积累 256 条；批内只复制一次投影节点表。审批、生命周期事件与快照先刷新队列，继续使用原事件顺序、终态和缺口校验。代际切换与卸载不保留旧队列。隐藏时以 150ms 窗口接收事件，暂停时间线绘制，重新可见后补绘。
- 执行流比较节点字段快照和工具内容版本，只更新变化行。大型探索/终端阶段每页最多 20 条，默认最新页；翻页替换正文，收起后释放正文和处理器。读取旧页或详情获得焦点时停止追随新增记录。
- 目录列举只显示“列出目录”和目录名，不创建二级展开、目录结果正文或资源分页；单文件读取也只显示可直接打开的文件名，批量读取直接分页文件行，均不创建二级展开或原始输出正文；搜索仍按需展开其证据。操作回执的持久化状态不再叠加泛化黄色提示，真实错误与补丁的未知结果仍保留。
- Markdown 连续追加时复用稳定的语义前缀，保留末尾两个语义块及未结束 HTML 尾部参与解析；修正、引用定义变化和完成边界进行完整解析，确保未闭合代码围栏、表格和迟到引用正确。React 复用相同块，流式代码保持纯文本，停止逐字 span 包装与滤镜字效。完成后代码高亮在空闲时执行，限制为 32768 字符和 800 行以内；超限代码保留完整纯文本和复制。差异计算也设置字符、行数和行数乘积上限。
- TranscriptIndex 用值快照识别内容修正，避免将完整工具输出重复序列化成版本字符串；仍识别原地修改。
- 自研 RenderScheduler 与 KeyedList 已从产品移除。React 负责组件协调，事件批处理负责传输更新节奏，两者分别承担职责。导航目录从完整投影生成，使用可挂载离屏目标的定位接口，不从当前 DOM 推导全部历史。前台快照只生成一份完整内容，后台工作区只提供导航摘要。

## 可重复验证

`npm run perf:renderer` 运行离线 Electron 组件压测。修改前用 `node scripts/renderer-performance.mjs --label=baseline --freeze-only` 冻结 bundle；修改后使用不同 label，随后 `--compare=baseline,final` 对比。已冻结 bundle 的 SHA 和源输入清单随证据保存，不能用修改后的源码重建“优化前”。

`node scripts/renderer-react-ui-qa.mjs` 使用当前源码挂载真正的 React root，并重放 100／500／1000 个历史工具和独立 live run，校验历史 DOM 上界、滚动卸载与回挂、展开选择、完整导航、编辑器/输入区焦点选区、最后增量与终态同批收口，以及代码复制、高亮、净化和资源释放。`FLUXAGENT_RENDERER_REACT_QA_DIR` 可指定证据目录。

需要账号服务，因此该验收在私有 FluxAgent Cloud 中运行（先在本仓库 `npm run build:desktop`，再在 Cloud 运行 `npm run qa:renderer:performance`）。它构建并启动隔离 Desktop，以真实 preload/IPC 和工作台重放 100 个历史任务、2000 条工具记录、240 次正文增量、突发增量及新增工具，检查输入焦点、阅读位置、历史节点稳定性、分页、完整末尾和错误。它不调用付费模型，不改变用户任务。

2026-10-26 React 迁移使用修改前冻结的 bundle 与最终源码 bundle，在同一 Electron 41.10.6 / Chromium 146 中重放相同输入，每组 180 次增量：

| 场景 | 修改前 | React 迁移后 |
| --- | ---: | ---: |
| 100KB Markdown 更新 p95 | 33.3ms | 17.3ms |
| 100KB Markdown 帧间隔 p95 | 587.4ms | 24.2ms |
| 100KB Markdown 完成收口 | 70.2ms | 31.9ms |
| 100KB Markdown long task 数 | 163 | 2 |
| 500 条工具首次展开 | 112.1ms | 40.1ms |
| 上述详情展开后的 DOM 节点 | 17829 | 2196 |
| 同一 active run 内 2000 工具更新 p95 | 10.4ms | 11.6ms |
| 同一 active run 内 2000 工具帧间隔 p95 | 91.8ms | 24.9ms |

改进主要体现在浏览器帧间隔、流式尾部工作和隐藏正文挂载量；并非每项指标都降低。100KB 初次挂载从 24.7ms 增至 51.0ms，2000 工具的同步更新略慢，部分场景的瞬时 JS 堆也更高。组件重放中 React 使用开发构建，这些数据不能推导正式包的持续内存、实际 IPC 开销或真实模型速度。

本次原始证据在 `apps/desktop/generated/renderer-react-migration-20261026/`：`baseline/manifest.json` 与 `react-optimized/manifest.json` 包含冻结输入和 bundle SHA，`comparison.json` 包含全部场景及回归项。两份不可变 bundle 可用 `--run-only` 重放。多轮历史窗口化另由 React 长历史 QA 验证；单 active run 的工具用例不能代替该验证。

同目录 `react-ui/result.json` 与截图记录真正 React root 的界面回归：100／500／1000 个历史工具分别形成 400／2000／4000 个历史视图项，初次均只挂载 20 项、145 个 DOM 节点；流式阶段最多 123 个 DOM 节点。离屏历史回挂、展开状态、输入焦点选区、最后增量收口、工作流外部节点所有权，以及任务列表、菜单键盘、完整导航目录均通过；控制台错误为零。这些是隔离源码界面证据。

完整生产构建的 Desktop preload/IPC 回放也已通过：100 个历史任务、2000 条历史工具、240 次正文增量、100 条突发增量和 25 条新增工具；400 个历史视图项只挂载 9 个，完整导航仍有 101 项。该次采样帧间隔 p95 为 9.5ms，long task 为 0，完成历史 DOM mutation、输入焦点丢失、选区改变、阅读位置漂移均为 0。窗口隐藏后注入 24 个增量，正文 DOM mutation 为 0；恢复显示后 24 个标记完整且无重复。测试使用真实 BrowserWindow 可见性和正式节流配置，不以 mock document.hidden 绕过生产逻辑。原始结果及资产 SHA 在同目录 `desktop-ipc/result.json`。这次数据仍属于隔离模型回放，安装包与真实远端模型使用分别验证。

以下 2026-10-24 记录是先前手工 DOM 实现的历史优化证据，不代表当前 React 版本（p95 为采样更新耗时的第 95 百分位）：

| 场景 | 优化前 | 优化后 |
| --- | ---: | ---: |
| 100KB Markdown 更新 p95 | 28.9ms | 6.5ms |
| 100KB Markdown 帧间隔 p95 | 75.1ms | 16.6ms |
| 2000 条历史工具更新 p95 | 12.6ms | 3.0ms |
| 500 条工具首次展开 | 2004ms | 64ms |
| 上述详情收起后 DOM 节点 | 415713 | 2214 |
| 上述详情收起后最大帧间隔 | 1332.6ms | 25.6ms |

原始证据：`apps/desktop/generated/renderer-performance/comparison.json`、`baseline/manifest.json`、`final/result.json`、`regression/result.json`。真实工作台重放证据单列在 `apps/desktop/generated/desktop-renderer-performance/`。生成文件属于本机证据，不替代 CI 或发布证据。

纯投影 CPU 规模重放中，6000 条工具、18000 个事件从 27495.8ms 降至 69.1ms；6000 条工具历史后的 256 个正文增量从 408.8ms 降至 8.9ms。方法、冻结输入与原始结果位于 `apps/desktop/generated/renderer-performance/runtime-projection/`。这些不是浏览器帧率数字。

## 边界

这些结果证明特定负载下的改进。历史窗口化限制 DOM，并不消除完整投影和首次恢复的计算量；当前 live run、单份超大工具正文也未全面虚拟化，首次打开 20 条复杂结果仍可能产生超过 50ms 的工作。完整快照 IPC 的传输量、持久化与模型执行不能由组件数据推导。实际安装包的签名、来源、启动和模拟模型验收单独报告；真实远端模型的多小时持续任务尚需真实使用验证。

工程依据：[Electron 性能指南](https://www.electronjs.org/docs/latest/tutorial/performance) 提醒避免阻塞主进程与 UI 线程；[Chromium 的 content-visibility 说明](https://web.dev/articles/content-visibility) 解释跳过离屏渲染的作用与限制。本次优先消除多余计算和隐藏 DOM 的持有，而非仅依赖 CSS 跳过绘制。
