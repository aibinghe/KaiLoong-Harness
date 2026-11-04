# 长任务响应性

## 本次定位

Agent 与会话持久化运行在 Electron 主进程。之前的流式事件会先复制整段会话与 canonical 历史，再读取、复制 V2 投影，即便该事件不会写入 V2。执行状态更新又会反复复制所有已完成工具的完整输出。主进程同时为每次更新同步写入多个可重建缓存，因此 Renderer 仍能更新画面，但主进程无法及时处理点击对应的请求。

## 当前约束

- 产品 UI 使用 React 管理主时间线、富文本、任务侧栏与消息导航；自研领域投影继续负责事件顺序、工具身份和运行状态，原生宿主接口通过资源适配器接入，不将运行时职责交给 UI 框架。
- 历史时间线默认超过 60 项启用 TanStack Virtual 窗口，当前 live run 保持普通流。导航目录从完整投影读取，用定位接口挂载离屏目标；离屏节点的 DOM 身份不作为持久契约，展开选择、内容、焦点和阅读意图才是契约。投影仍可能遍历完整节点集合，窗口化不是任意规模常数成本保证。
- 流式正文和工具增量采用前台 30ms、隐藏 150ms 的有序批处理，每批最多 256 条；审批、快照与终态先排空。隐藏文档不绘制主时间线，重新可见后更新到当前状态。完整快照和运行事实不由 React 渲染状态倒推。
- Markdown 追加优先只解析可变语义尾部，引用定义变化、内容修正与完成进行完整解析；React 复用稳定块。逐字包装和滤镜字效已移除，代码高亮与差异计算延后且设单任务上限。大型纯文本和原始工具证据仍保全。
- `stream.delta` 等展示事件不读取会话历史或磁盘投影；提交的正文、工具结果和模型请求记录保留完整记录。
- `execution.updated` 使用 `WorkExecutionUpdate`：运行元数据与步骤为当前值，activities 只包含变化项，并明确携带移除项和保留的 run IDs。接收端合并活动，不能把活动补丁当完整快照。
- `active:task`、`task:system`、`task:update` 的原始引擎事件继续存在；canonical 通道使用执行更新表达这些信息，避免再次携带整个任务的工具输出。
- V2 工具输出只进入对应工具记录；执行投影不重复生成包含同一输出的通知。执行元数据和计划内容未变时不追加重复记录。
- canonical 持久化与元数据同步只读取必要上下文；投影选择器在锁内计算，只复制选出的结果。不要在选择器内修改投影或保存其内部引用。
- 普通思考／工具执行阶段通过 canonical 事件更新 UI；需要用户操作及完成边界仍发送完整快照。运行中的补充快照拉取至少间隔 1 秒。
- 主日志仍由 `ConversationEventStoreV2` 同步写入并 fsync 后确认。目录、搜索、快照、delta、watermark 都是可重建缓存；使用原子替换与 journal version / checksum 校验，不逐个 fsync。
- watermark 当前格式为 2，记录目录与搜索的校验和。缓存缺失、损坏、旧格式或部分提交时从当前日志重建；不存在旧数据兼容或双写入口。

## 回归方式

先构建内核，再构建 workbench；不要边重建依赖边跑性能测试。

```
npm run build:packages
FLUXAGENT_BENCH_DELTAS=2000 FLUXAGENT_BENCH_TOOLS=100 node --expose-gc --import tsx scripts/workbench-long-session-benchmark.ts
FLUXAGENT_STRESS_ROUNDS=24 FLUXAGENT_STRESS_RUNS=3 node --expose-gc --import tsx scripts/workbench-sustained-task-benchmark.ts
node scripts/renderer-react-ui-qa.mjs
```

持续任务测试使用本机模拟 SSE 提供商、隔离资料与真实 read_file 工具；测量事件循环延迟、完整事件序列化、任务耗时、内存和关闭后日志还原。它不测模型能力，也不代替具体用户任务的安装版前台验收。Renderer 测试使用原生 Electron 和当前源码的 React root，分别保存 100／500／1000 条工具记录，每条输出约 56 KB，检查历史 DOM 挂载上界、离屏卸载与带状态回挂、完整节点/消息导航、live shell 身份、输入区焦点选区及末尾增量与完成状态的收口。

同输入性能回归使用 `scripts/renderer-performance.mjs`：修改前先冻结 bundle 与源输入哈希，再运行不可变的 baseline，修改后用独立 label 采样并比较。它包含长 Markdown 和单个 active run 内的 500／2000 工具，后者不能单独证明多轮历史窗口化；这部分由上面的 React 长历史 QA 覆盖。真实 Desktop IPC 回放必须验证 `document.visibilityState === 'visible'`，不能让隐藏策略跳过渲染后报告低耗时。

缓存恢复测试覆盖“新 watermark 配旧但合法的目录／搜索缓存”，确保恢复后内容正确且源日志不变；另有快照损坏、并发写入、工具恢复、暂停与请求用量测试。

后续出现沙滩球时，保存当时主进程与 Renderer 的采样、任务规模和事件循环延迟。不能用短会话成功或隐藏测试替代长任务复现，也不能把同步模型上下文组装、日志锁竞争或大快照传输一律归为 Markdown 渲染问题。
