# FluxAgent TUI 渲染重构与源码研究

日期：2026-11-05。本文记录独立实现的设计依据和验收约束；源码研究完成不代表 FluxAgent 实现、PTY 验证或桌面安装已经完成。实际验证结果单独记录在文末。

## 来源与边界

- **Codex CLI**：官方仓库 `openai/codex`，研究提交 [`ede589336e9ecc64cb05045c2961fb1277858f1d`](https://github.com/openai/codex/tree/ede589336e9ecc64cb05045c2961fb1277858f1d)。仓库根目录 `LICENSE` 为 Apache-2.0。本次阅读的是 Rust TUI 的真实布局、视口、流式控制与终端输出实现，而非截图推断。
- **用户指定的 Claude Code 仓库**：`pengchengneo/Claude-Code`，研究提交 [`b78dd22a091b717c8938ab98c736bc04825a8ee8`](https://github.com/pengchengneo/Claude-Code/tree/b78dd22a091b717c8938ab98c736bc04825a8ee8)。其 [README](https://github.com/pengchengneo/Claude-Code/blob/b78dd22a091b717c8938ab98c736bc04825a8ee8/README.md) 明确声明是非官方、由公开 npm 包 source map 还原，版权归 Anthropic；GitHub 元数据无开源许可证。不能将它称为 Anthropic 官方开源项目，也不能把其实现复制、移植或加入 FluxAgent 的 Apache-2.0 发布源码。这里只观察可描述的布局和交互规则，再在 FluxAgent 内独立实现。
- 参考仓库只读检出位于 `/tmp/fluxagent-ui-references/`，不进入产品依赖与发布包。未执行第三方仓库程序，未使用其中原生二进制。

## 阅读到的具体机制

### 1. 固定框架与可读视口

Codex 的 [`transcript_view.rs`](https://github.com/openai/codex/blob/ede589336e9ecc64cb05045c2961fb1277858f1d/codex-rs/tui/src/transcript_view.rs) 保留历史 cells 与当前 live tail，将 `Latest` 和 `Reading(anchor)` 作为不同阅读意图。锚点含稳定条目标识、源文本偏移和视觉行偏差。窗口重排后从源定位回相同阅读内容，而不是把旧 `scrollTop` 当作内容身份。`bottom_start` 由当帧视口高度与各 cell 的实际布局求出。底部提示占用布局保留区，不写入可选择文本。

Claude 参考的 [`FullscreenLayout.tsx`](https://github.com/pengchengneo/Claude-Code/blob/b78dd22a091b717c8938ab98c736bc04825a8ee8/src/components/FullscreenLayout.tsx) 将 `scrollable` 与 `bottom` 分为不同插槽：上方视口可伸缩，底部输入/许可区不收缩并限制占用高度；输入增长挤压的是视口可用高度，不是把整个应用根节点向上写出屏幕。sticky prompt 的盒子固定一行，避免不同提示换行时整片消息上下跳动。补全层覆盖在输入区上方，不用反复插入布局撑高内容。

其 [`ScrollBox.tsx`](https://github.com/pengchengneo/Claude-Code/blob/b78dd22a091b717c8938ab98c736bc04825a8ee8/src/ink/components/ScrollBox.tsx) 把 bottom-follow 保存为显式 sticky 状态。手动滚动解除跟随；回到底部重新跟随。基于元素的定位延迟到同一次布局求值，避免先读旧高度再滚动。滚动累计 delta 与已提交位置分离，快速滚动时可见范围覆盖两者，避免只挂载目标位置而中间帧变空。

**FluxAgent 约束**：根高度始终等于终端行数；标题、消息视口、输入区、状态行各有唯一矩形。消息发送、结果完成、展开、收起不改变根高度；输入短文本时发送前后输入行位置相同。保留逻辑条目身份，主动阅读时新输出不得抢走视口。

### 2. 帧调度、差分与终端所有权

Codex 的 [`tui/frame_requester.rs`](https://github.com/openai/codex/blob/ede589336e9ecc64cb05045c2961fb1277858f1d/codex-rs/tui/src/tui/frame_requester.rs) 将多个绘制请求合并至最早待执行帧，并限速。不是每个 token、状态变化或动画 tick 各写一次终端。其 [`custom_terminal.rs`](https://github.com/openai/codex/blob/ede589336e9ecc64cb05045c2961fb1277858f1d/codex-rs/tui/src/custom_terminal.rs) 比较前后缓冲，只发变化，绘制后恢复输入光标；发生有效尺寸变化时重置差分基线。

Claude 参考的 [`ink/renderer.ts`](https://github.com/pengchengneo/Claude-Code/blob/b78dd22a091b717c8938ab98c736bc04825a8ee8/src/ink/renderer.ts)、`frame.ts`、`log-update.ts` 同样把布局、屏幕缓冲、差分、patch 序列化分层。前帧被选择高亮或浮层移除污染时不盲目复用；固定屏幕下严格裁切越界内容。

**FluxAgent 约束**：独立的保留帧模型、统一调度器、唯一终端 writer；正常 token 更新不清屏，不让 stdout/stderr 的随意打印破坏框架。缩短行必须擦掉旧尾部；宽字符被窄字符替代不能残留半格；尺寸变化必须全帧重算。退出时还原 raw mode、光标、粘贴/鼠标协议及屏幕模式，失败路径也执行清理。

### 3. 流式 Markdown：稳定前缀与可变尾部

Codex 的 [`markdown_stream.rs`](https://github.com/openai/codex/blob/ede589336e9ecc64cb05045c2961fb1277858f1d/codex-rs/tui/src/markdown_stream.rs) 仅在完整换行处推进已提交源边界。未结束的行仍保留原始源文本，不把半个结构当成最终 Markdown。

[`streaming/render.rs`](https://github.com/openai/codex/blob/ede589336e9ecc64cb05045c2961fb1277858f1d/codex-rs/tui/src/streaming/render.rs) 保留已结束的顶层块，只重排最后一个顶层块。最后一段即使收到换行也不一定稳定：后续行可能把它变为 setext 标题、表格、松散列表或代码块。引用式链接定义可以改变更早的块，因此这类源级状态触发完整源重算。

[`streaming/controller.rs`](https://github.com/openai/codex/blob/ede589336e9ecc64cb05045c2961fb1277858f1d/codex-rs/tui/src/streaming/controller.rs) 区分已入绘制队列与已显示的稳定行。live tail 从**已入队边界**开始；若从已显示边界开始，尚在队列里的文本会同时出现在 tail，造成重复。结束时从完整原始源重新渲染并重置流状态，避免最后一行丢失或下一轮重放。

[`streaming/table_holdback.rs`](https://github.com/openai/codex/blob/ede589336e9ecc64cb05045c2961fb1277858f1d/codex-rs/tui/src/streaming/table_holdback.rs) 使用候选表头和已确认表格两种保留状态。表格新行可能改变全表列宽，因此从表头起仍可变；普通代码 fence 内的 `|` 不应触发表格。未结束的表格行不做不完整列预览。

[`streaming/prose_preview.rs`](https://github.com/openai/codex/blob/ede589336e9ecc64cb05045c2961fb1277858f1d/codex-rs/tui/src/streaming/prose_preview.rs) 为未结束的普通文字提供有界、可抛弃预览；不推进稳定计数。尚未闭合的链接目的地址被暂缓，引用/缩进/表格/栅栏候选保守处理。其上限是性能约束，不能据此删掉最终原始内容。

**FluxAgent 约束**：以原始消息为事实来源，以稳定块/可变尾部为渲染缓存。最终画面必须等价于相同完整文本一次性渲染；分块边界不能改变内容。若采用更简化的 Markdown 子集，必须保持原文可读与最终一致，不声称已实现 Codex 的全部富文本功能。

### 4. 工具调用、输出和空行

Codex 的 [`history_cell/activity_group.rs`](https://github.com/openai/codex/blob/ede589336e9ecc64cb05045c2961fb1277858f1d/codex-rs/tui/src/history_cell/activity_group.rs) 保持调用发出顺序。并行工具即使反序完成，也更新对应调用位置。`activity_details.rs` 把额外内容附着在调用计数位置，展开后保持真实时序。

[`transcript_view/disclosure.rs`](https://github.com/openai/codex/blob/ede589336e9ecc64cb05045c2961fb1277858f1d/codex-rs/tui/src/transcript_view/disclosure.rs) 按工具身份保存展开状态；live 工具进入历史后展开仍属于同一工具，不跟随到下个 live 尾部。展开控件与文本选择是独立状态。只有实际存在隐藏内容才显示展开入口。

[`transcript_view/layout.rs`](https://github.com/openai/codex/blob/ede589336e9ecc64cb05045c2961fb1277858f1d/codex-rs/tui/src/transcript_view/layout.rs) 集中决定分隔：非首块、非 stream continuation、且非连续用户提示背景时才插块间分隔；查找前一个可见 cell 时跳过空内容。`history_cell/base.rs` 的 CompositeHistoryCell 只在两个非空片段之间插一空行。框架留白与可复制源内容分离。

[`exec_cell/render.rs`](https://github.com/openai/codex/blob/ede589336e9ecc64cb05045c2961fb1277858f1d/codex-rs/tui/src/exec_cell/render.rs) 先折行再按视觉行预算裁剪，省略提示自身也计入预算；逻辑行省略数量与视觉行数不是同一指标。输出保留首尾信息，失败退出在简洁摘要里仍可见。原始命令/输出保留源身份，不把显示缩进或提示文案混入可复制内容。无输出结果显示明确的一行状态。

Claude 参考的 [`MessageResponse.tsx`](https://github.com/pengchengneo/Claude-Code/blob/b78dd22a091b717c8938ab98c736bc04825a8ee8/src/components/MessageResponse.tsx) 统一工具结果的引导列和缩进，结果与工具标题之间不额外加一个消息级 margin；嵌套结果通过上下文避免重复引导符。`AssistantToolUseMessage.tsx` 的块前间距由显式 `addMargin` 决定。`shell/OutputLine.tsx` 以终端宽度处理折叠，完整输出状态和截断输出状态分开。

**FluxAgent 行级规则**：

| 邻接关系 | 布局规则 |
| --- | --- |
| 同一工具标题 → 自身结果 | 紧接下一行，结果进入统一输出列 |
| 工具结果内部 | 保留原始空行、缩进和错误内容；不能全局 `trim()` 每一行 |
| 工具块 → 下一个独立消息 | 一行呼吸区，由外层决定一次；连续工具保持紧凑活动组 |
| 同一助手流的 continuation | 不重复头像/标题，不重复插消息级空行 |
| 隐藏/空工具 → 可见消息 | 隐藏项不产生空白占位 |
| 展开/收起控件 → 输出 | 属于原工具；不复制为新消息，不重排其他调用 |
| 无输出完成 | 明确一行完成状态；失败必须保留错误和退出状态 |
| 最后内容 → 输入区 | 有固定留白；跳转/提示复用保留区，不忽隐忽现改变框架 |

### 5. Unicode、输入和尺寸

Codex 的 [`live_wrap.rs`](https://github.com/openai/codex/blob/ede589336e9ecc64cb05045c2961fb1277858f1d/codex-rs/tui/src/live_wrap.rs) 用 grapheme 分段和终端 cell width 折行，区分显式换行与自动折行。中日韩字符、组合重音、emoji 序列不按 JavaScript 字符串长度处理；一个不可分割字素宽于极窄预算时必须有前进策略，避免死循环。宽度变更从源重排，不对已折行文本再次折行。

Codex `tui.rs` 包含启动失败清理 guard、panic 还原、raw mode、粘贴/焦点/鼠标协议和外部程序交接。终端状态不能只在正常退出恢复。输入粘贴与按键必须先解码，粘贴内容中的换行不能误触发多次提交。

## 最终实现

- `apps/tui/src/terminal/`：独立 TypeScript 引擎，固定行帧、前后帧差量、常规 30fps 调度、单待绘帧背压、字素宽度与样式隔离、终端模式所有权。常规帧不输出换行，不清空终端回滚区。
- `ui/terminalApp.ts`：固定布局、独立阅读视口、三至六行输入、短窗口压缩、原位 disclosure、请求焦点与命令控制。新审批主题先实际提交给终端 writer，输出阻塞或动作未显示时不接受授权。重复请求保留正在输入的拒绝理由，连续请求不会被上一条应答清掉。
- `ui/transcript.ts` / `screenPresentation.ts`：稳定消息与工具 ID、调用顺序、结果原位更新、完整源保留、稳定 Markdown 块与可变尾部、按视觉行限制折叠输出。长命令优先保留退出/失败状态，完整证据保留 stdout、stderr 与独有错误说明；没有隐藏内容时不显示无效展开入口。
- `ui/input.ts` / `editorModel.ts`：碎片化 escape、Kitty/传统按键、原子粘贴、中文/emoji 字素编辑与硬件光标。满宽插入点和上下移动使用同一套折行几何。
- `ui/forms.ts`：原生设置、模型发现、历史搜索/重命名/删除确认与异步失效保护。旧 Ink/React 界面已移除；TUI 不再依赖它们。
- `host/terminalHost.ts`：会话切换期间阻止提交或重复切换；准备失败保留旧会话，提交后清理失败仍发布真实当前会话；关闭等待切换完成，准备中/退休会话事件不串入当前界面。

历史排版缓存按不可变 block 使用弱引用，每个块最多保留四种布局，650 块历史动画刷新不重新解析 Markdown；视口索引验证到 50,000 行，同几何复用，追加增量扩展。当前每帧仍遍历消息并生成行数组，不宣称仅与可见行数有关的复杂度。源锚点来自渲染源位置，不能宣称与 Codex 原始 Markdown 字节定位完全相同。

## 已验证证据

最终执行 `npm run type-check:tui`、`npm run test:tui`、`npm run smoke:pty --workspace @fluxagent/tui`；测试结果与构建指纹见 `apps/tui/generated/pty/`。

| 验证 | 结果与范围 |
| --- | --- |
| 类型检查、构建 | 通过；构建 `apps/tui/dist/cli.mjs`，本机 `~/.local/bin/fluxagent` 指向该产物 |
| 100 项测试 | 原生引擎、真实 controller 帧、Unicode 编辑、输入协议、配置表单、内核/本地模型、流式/恢复/中断、并发与切换失败 |
| 55 项真实 PTY 检查 | 构建产物在 node-pty 中运行；实际 ANSI 输出经 xterm 重放，验证可见内容与硬件光标 |
| 固定框架 | 发送/思考/流式/审批/工具完成/连续三轮展开收起的输入框几何不变；长粘贴按六行预算显示，180 行粘贴不自动提交 |
| 阅读、尺寸与边界 | PageUp 阅读冻结、Ctrl+End 追尾、90→60→120→90 列双向缩放；6 行窗口禁盲授权、10 行窗口当前审批动作可见；页脚点击不命中隐藏工具 |
| 内容与审批完整性 | 反序结果不重排、流式最终等价、完整错误/退出码、重复请求保留理由、重入连续请求不丢失；粘贴数字/组合键不授权，阻塞输出不授权 |
| 终端还原 | 双 Ctrl+C 正常退出，前后 `stty -g` 完全一致；光标、paste、mouse、alternate-screen 协议恢复；正常流式无全屏清除 |
| 视觉检查 | 19 帧实际 xterm 单元格导出 SVG/JSON/文本；已目视审批、折叠/展开、长草稿，检查缩进与语义空行。图库 `generated/pty/index.html` |

SVG 使用终端收到的真实单元格与 ANSI 属性，默认色以黑底浅灰映射展示；它不是 Terminal.app 原生窗口像素截图。本次验证使用本地测试模型，不包含付费外网模型、SSH/多路复用器矩阵或桌面 `.app` 安装验证。TUI 命令构建与桌面安装包状态分开记录。
