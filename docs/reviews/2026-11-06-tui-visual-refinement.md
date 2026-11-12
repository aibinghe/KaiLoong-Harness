# FluxAgent TUI 逐格视觉审查

日期：2026-11-06。此轮明确审查视觉质量；前一轮功能测试通过不能证明布局好看、层级正确或足够接近参考。以下坐标全部以终端 cell 为单位，列、行均从 0 开始。

## 研究对象与证据

- 官方 Codex CLI：`openai/codex@ede589336e9ecc64cb05045c2961fb1277858f1d`。
- 用户指定的 Claude 参考：`pengchengneo/Claude-Code@b78dd22a091b717c8938ab98c736bc04825a8ee8`。README 声明为非官方 source map 还原且无开源许可证；这里只研究具体布局规律，FluxAgent 独立实现，不复制源码。
- 当前产品：`apps/tui/src/ui/terminalApp.ts`、`screenPresentation.ts`，以及上轮真实 PTY 的 `apps/tui/generated/pty/{03-ready,04-cjk-input,05-approval-allow,06-result-collapsed,07-tool-expanded,12-paste-clipped}.{json,txt,svg}`。JSON 包含真实 xterm cell、样式、尺寸、硬件光标；SVG 是这些 cell 的可视化，非原生终端窗口像素截图。

## 参考实际采用的列与颜色

| 元素 | Codex 实际实现 | Claude 参考实际实现 | 当前 FluxAgent 90×30 实帧 |
| --- | --- | --- | --- |
| 用户提示 | `›` 在 x0，正文 x2，续行 x2，右保留 1 cell；源文本不整段加粗 | pointer+space 在正文前；用户消息独立背景、右 padding1；普通用户正文正常字重 | 全局左 padding1：`›` 在 x1，正文 x3；整条用户消息 bold |
| 助手正文 | 普通消息采用 2-cell prefix，默认前景；语义强弱由正文样式决定 | dot 容器 minWidth2：dot x0，Markdown x2；dot 是普通 text 色，非品牌色 | `●` x1 用 cyan，正文 x3；所有消息都有强调圆点 |
| 工具标题 | dot x0、动词 x2；执行摘要与输出分区；compact explorer 只显示紧凑动作 | dot minWidth2，工具名 bold，参数正常字重，结果独立下一行 | 成功工具的 dot 全绿，正文前 cyan、用户 cyan；多个不同语义的点争夺视觉关注 |
| 工具结果首行 | 前缀 `  └ `，结果正文 x4；后续为 4 个空格，正文继续 x4 | 前缀为 2 空格 + `⎿` + 空格 + NBSP，实际 5 cells；正文 x5；内部嵌套不重复画前缀 | 外部1空格 + `  │ `：树干 x3、正文 x5；每行都画竖线，最后一行又换 `└` |
| 输入区正文 | `LIVE_PREFIX_COLS=2`；输入起点 x2，左侧 marker x0；右至少1 cell | mode indicator pointer+NBSP 两格，输入实际宽度 columns−3 | marker x1、正文/光标 x3；内容宽度 columns−5（外框与body计算再减2） |
| 底部提示 | `FOOTER_INDENT_COLS=2`，与正文 x2 对齐；状态/提示按优先级占行 | footer paddingX2；默认快捷提示，已有自定义 statusLine 时隐藏默认提示 | status 和长快捷键行 x1，与正文 x3 不在同一条轨道 |

来源：Codex [`ui_consts.rs`](https://github.com/openai/codex/blob/ede589336e9ecc64cb05045c2961fb1277858f1d/codex-rs/tui/src/ui_consts.rs)、[`history_cell/messages.rs`](https://github.com/openai/codex/blob/ede589336e9ecc64cb05045c2961fb1277858f1d/codex-rs/tui/src/history_cell/messages.rs)、[`exec_cell/render.rs`](https://github.com/openai/codex/blob/ede589336e9ecc64cb05045c2961fb1277858f1d/codex-rs/tui/src/exec_cell/render.rs)；Claude [`UserPromptMessage.tsx`](https://github.com/pengchengneo/Claude-Code/blob/b78dd22a091b717c8938ab98c736bc04825a8ee8/src/components/messages/UserPromptMessage.tsx)、[`AssistantTextMessage.tsx`](https://github.com/pengchengneo/Claude-Code/blob/b78dd22a091b717c8938ab98c736bc04825a8ee8/src/components/messages/AssistantTextMessage.tsx)、[`MessageResponse.tsx`](https://github.com/pengchengneo/Claude-Code/blob/b78dd22a091b717c8938ab98c736bc04825a8ee8/src/components/MessageResponse.tsx)。

重要区别：Codex 的“4格结果缩进”和 Claude 的“5格结果缩进”不是同一个实现。FluxAgent 可以独立设计 4 格或 5 格，但必须选定一套，不能同时使用 Codex 的树枝、Claude 的列宽和额外的竖线，最后声称是参考的原版布局。

## 改前空输入框的高度误读

当前 90×30 实帧：

| 行 | 实际内容 |
| --- | --- |
| 22 | 空闲 activity 保留行 |
| 23 | 87格长横线，起点 x1 |
| 24 | `›` + placeholder；硬件光标 x3/y24 |
| 25–26 | 两行常驻空输入区 |
| 27 | 第二条长横线 |
| 28 | model / mode / context |
| 29 | Enter / Ctrl+J / Ctrl+O / help 长串说明 |

整块 footer 常驻 8 行，占 30 行终端的 26.7%。不仅输入框高，常驻提示也重复说明 placeholder 已表达的操作。空界面正文只有两句文案，输入框却占了高度重心。

**Claude 源码中的 3 不是空输入最小高度。** `PromptInput.tsx` 的 `MIN_INPUT_VIEWPORT_LINES=3` 用来限制 `maxVisibleLines=max(3,floor(rows/2)-5)`：这是输入滚动视口的最大可见行上限的下限，不是把一行输入撑成三行。`TextInput` 按实际输入高度绘制。外层横线来自 borderTop / borderBottom，left/right 均关闭，不额外添加两行正文 padding。

**Codex 的 3 是另一种含义。** `composer_layout.rs` 使用 top1、bottom1 的背景 padding 加上实际 textarea1 行构成最小 3 行 composer body，不画上下横线。`snapshot_tests__draft_composer.snap` 的内容为：空行、`› Explore the night sky`、空行，随后一行右对齐 context。不能把 Codex 的上下 padding、Claude 的双横线和“至少三行 textarea”叠在一起。

来源：Claude [`PromptInput.tsx`](https://github.com/pengchengneo/Claude-Code/blob/b78dd22a091b717c8938ab98c736bc04825a8ee8/src/components/PromptInput/PromptInput.tsx) 第191–194、1991–1999、2244–2275行；Codex [`composer_layout.rs`](https://github.com/openai/codex/blob/ede589336e9ecc64cb05045c2961fb1277858f1d/codex-rs/tui/src/bottom_pane/chat_composer/composer_layout.rs)、[`draft_composer.snap`](https://github.com/openai/codex/blob/ede589336e9ecc64cb05045c2961fb1277858f1d/codex-rs/tui/src/bottom_pane/chat_composer/snapshots/codex_tui__bottom_pane__chat_composer__snapshot_tests__draft_composer.snap)。

建议这一轮选定明确的表面语言：若采用 Claude 双横线，空输入正文1行，扩展到实际行数，超出预算后内部滚动；保留一个稳定 activity 插槽，底部状态与帮助合并为一行并与正文起点对齐。普通消息、工具流和输入共用唯一 marker/body 轨道。所有尺寸必须由一个几何模型同时驱动绘制、裁切和硬件光标。

## 工具流的具体信息噪声

`06-result-collapsed` 第6行已有“读取 notes.txt · 2 行”，第7、8行又显示带行号的 `1→alpha` / `2→beta`。这不是参考的简洁文件读取呈现。Claude `FileReadTool/UI.tsx` 对 text 结果只返回一行“Read N lines”，原文件内容不铺在普通视图；Codex explorer 同样用 `Read path` 动作项概括。读/列目录/搜索在折叠状态应显示摘要，原始结果留给展开；命令的 stdout/stderr 则可保留小段预览。

`07-tool-expanded` 第2行已有完整命令和成功信息，随后第3行再放 `$ command`、第4–5行放临时绝对 cwd、第6行放“标准输出:”后才开始实际输出。八行输出前花了四行重复元信息；一打开就挤走上方语境。展开区域应优先结果证据，命令/目录可以在需要核对时展示，不把所有元数据默认重复铺一次。

当前每个输出物理行左侧都画 `│`，末行换 `└`；这是自创树形表格，与两个参考的“首行引导、后续同列空格”不同。竖线还会与 Markdown 代码栏、diff gutter 混淆，形成多重包裹。应选一个结果 rail；保留实际输出中的空行与空白，但不要给每一行添加独立视觉结构。

来源：Claude [`FileReadTool/UI.tsx`](https://github.com/pengchengneo/Claude-Code/blob/b78dd22a091b717c8938ab98c736bc04825a8ee8/src/tools/FileReadTool/UI.tsx)、Codex [`activity_preview.rs`](https://github.com/openai/codex/blob/ede589336e9ecc64cb05045c2961fb1277858f1d/codex-rs/tui/src/history_cell/activity_preview.rs)、[`compact_exploration_with_failures.snap`](https://github.com/openai/codex/blob/ede589336e9ecc64cb05045c2961fb1277858f1d/codex-rs/tui/src/chatwidget/tests/snapshots/codex_tui__chatwidget__tests__exec_flow__compact_exploration_with_failures.snap)。

## 空行不是统一双换行

目前实帧第14行“结果”、16行正文、18行列表，每个顶层 Markdown token 之间机械地空一行；长流的70个短段落也保持逐段一空行。合理性要依据源结构和邻接语义，而不能仅看 token 数量。列表项之间不应被 Markdown token flush 再加一层空行；工具标题与自身结果不空一行；两个无关自然语言段落应有一行；连续工具动作应形成紧凑组；空/隐藏块不生成留白。

Codex `transcript_view/layout.rs` 在非首块、非 continuation、非共享提示背景时才加 cell separator；用户消息本身已有上下背景 padding，不再双倍加空白。Claude 的 `addMargin` 是受上层控制的一行 margin，并非每一组件都自带 margin。`MessageResponse` 自身没有消息级 margin，直接贴着工具标题下方。

## 颜色、符号与状态层级

- Claude 正常助手 dot 使用 `text` 色，正常 tool label 也用正常前景；`ToolUseLoader` 只有已完成成功/失败的状态 dot 分别变 success/error，运行中 dim 且可闪烁。不是所有角色 marker 都带品牌色。
- Codex `exec_cell` 的普通 header dot 在 snapshot 中是中性 dim 或 bold；错误文本为 red，命令高亮可用语法色。不能根据它推断所有成功都需要绿色 dot。
- 当前用户 marker cyan、助手 dot cyan、运行 spinner cyan、全部成功 tool dot green，强度接近；正文层级主要靠字符颜色而非结构，画面像彩色日志。
- Claude collapsed thinking 是 dim+italic 的 `∴ Thinking`，展开标题与正文 gap1，正文 paddingLeft2。当前 `∴ 已思考 0s ▸` 既无 italic，又在极短思考中用0s制造元信息噪声。是否保留耗时是产品选择，但不该覆盖原有层级。
- Codex 工作状态把动词、紧凑时钟、Esc提示保留在一行；长可选上下文在尾部截断，不让核心动作跳列。Claude footer 默认简短提示，已有自定义状态时 suppress hint。当前常驻长快捷键说明应该收进帮助，正常底部保持一条可扫描状态轨。

来源：Claude [`ToolUseLoader.tsx`](https://github.com/pengchengneo/Claude-Code/blob/b78dd22a091b717c8938ab98c736bc04825a8ee8/src/components/ToolUseLoader.tsx)、[`AssistantThinkingMessage.tsx`](https://github.com/pengchengneo/Claude-Code/blob/b78dd22a091b717c8938ab98c736bc04825a8ee8/src/components/messages/AssistantThinkingMessage.tsx)、[`PromptInputFooter.tsx`](https://github.com/pengchengneo/Claude-Code/blob/b78dd22a091b717c8938ab98c736bc04825a8ee8/src/components/PromptInput/PromptInputFooter.tsx)；Codex [`status_indicator_widget.rs`](https://github.com/openai/codex/blob/ede589336e9ecc64cb05045c2961fb1277858f1d/codex-rs/tui/src/status_indicator_widget.rs)。

## 本轮需真实重新验收

1. 空输入、短中文输入、三行草稿、超长粘贴各保存实收 cell 帧；明确空输入正文高度与 footer 总高度，不接受仅将规则测试改成新数字。
2. 检查用户/助手/工具的 marker/body 列轨，以及工具结果首行/续行的实际起点；文字换行必须仍对齐正文列。
3. 将同一段“读文件→执行命令→正文→列表”按展开前后并排目视：简洁文件读取无原文噪声，命令输出可核查，展开不铺重复元数据，所有块边界只产生预期空行。
4. 用90、60、120列复查同一源文本，含表格、代码块、长路径和中日韩宽字符；不能用截掉表格来冒充适配。
5. 在功能回归保持通过的前提下，单独判断颜色克制、留白比例、默认信息密度。功能测试与视觉结论分别报告。

## 2026-11-06 独立复验记录

本节是新实现完成后的独立验证；前文“当前实帧”指已冻结的改前基线，保存在 `apps/tui/generated/visual-refinement/before/`，未用新截图替换旧证据。

`node build.mjs && npx tsx scripts/pty-smoke.ts` 第二轮 **77 项通过**。证据为 `apps/tui/generated/visual-refinement/report.json`、`index.html`，以及 `after/` 中的36个实际 PTY cell 帧。每个帧有文本、含原始颜色状态的 JSON、暗/亮默认颜色映射 SVG；代表帧自动栅格化为对应 PNG，保持终端本身尺寸，没有 QuickLook 的方形白边。

新常态几何已实际观测：

| 尺寸 | 实际输入正文 | 上横线 / 正文 / 下横线 / 状态行 | 常态 footer 总行数 |
| --- | --- | --- | --- |
| 90×30 | 1 行 | y26 / y27 / y28 / y29 | 5 |
| 80×24 | 1 行 | y20 / y21 / y22 / y23 | 5 |
| 120×40 | 1 行 | y36 / y37 / y38 / y39 | 5 |
| 40×14 | 1 行 | y10 / y11 / y12 / y13 | 5 |

多行草稿按实际高度扩展：三行草稿实测恰好三行；180行 bracketed paste 仅编辑草稿，不触发请求，输入视口内滚动。清空后返回原常态坐标。普通正文、输入正文、左侧状态信息采用同一 x3 轨道，marker x1；工具首个结果用 `⎿`，结果正文 x5，后续无重复树干。正常角色/成功记录不再普遍使用强调色，失败 stderr 与退出状态单独可见。

审批采用明确的另一种布局：请求菜单替换输入区，pending 工具摘要在审批时隐藏，命令主题仅出现一份；回答后常态输入回原位置。80×24、120×40、40×14 均有真实审批帧。40×14 中将选择移动到第四项，第四项完整可见，长命令折为两行；没有把“不存在的输入框”算作坐标稳定通过。

独立目视复查了以下实际图像：

- `06-result-collapsed.{dark,light}.png`：读取只显示行数摘要；命令预览两行加隐藏数量；正文段落/列表不再逐 token 机械双换行；常态输入单行、底部状态与短帮助一行。
- `07-tool-expanded.light.png`：原位展开，没有再复制完整命令标题和“标准输出”标签；完整输出仍可核查，目录保留在展开详情。
- `matrix-idle-{80x24,120x40,40x14}.{dark,light}.png`：窗口比例、常态输入高度、提示简洁度。
- `matrix-error-result`、`matrix-diff-approval`：错误状态和标准错误、变更前后行与许可选项分层。
- `matrix-table-120x40.dark.png`：长路径、长标识符在固定列宽内折行，完整末格与代码均保留；`matrix-table-40x14{,-reading}.{dark,light}.png` 观察窄屏分页和源内容保留。
- `matrix-approval-40x14-selected-last.{dark,light}.png`：窄屏选中最后一项、命令自动折行、审批替换输入。

复验还覆盖三轮工具展开/收起不复制记录、阅读期间新 token 不抢视口、Ctrl+End 追尾、90→60→120→90 双向重排、源端终端控制字符隔离、允许/拒绝的真实工具结果、精确文件修改、会话新建/恢复，以及退出前后 termios 完全相同和光标/粘贴/鼠标/alternate-screen 协议还原。

目视复查后另外向实现 owner 提出了窄屏提示截断和代码块自动折行缩进的具体修正建议。最终是否完成应以之后重新生成的实际帧为准，不能从这轮77项通过推断它们已解决。

边界：这些验证运行本地测试模型与真实 PTY，暗/亮图像是同一组实际 cell 的明确颜色映射，不是原生 Terminal.app 窗口截图；没有因此声明外部付费模型、SSH/tmux 或桌面安装包通过验证。


## 收尾的实帧问题与最终修正

这轮的判断基于对照图中实际可见的问题逐项修改：

- 修正先前将 `MIN_INPUT_VIEWPORT_LINES` 当作常驻正文高度的错误。常态实际输入一行，五行底座；真实多行草稿才扩展。
- 固定普通正文/用户正文/状态文字的默认前景和字重；普通工具完成不泛绿，焦点、差异、失败按真实含义使用颜色。
- 工具输出首行 `⎿`、后续四格缩进；读取/搜索折叠为摘要，展开保留原文。完整命令仅在标题确实裁短时补进详情，focused hint 的宽度也参与实际计算。
- 标题、段落、列表、代码按内容关系分隔；表格状态列八格，其余列分配剩余宽度；不足以容纳十二格内容列时使用字段记录。
- 修复实帧中 `const` 自动折行的续行退回正文列：续行保留代码基座、源缩进，列表保留挂起缩进；原始内容不丢失。
- 读历史、审批和运行提示按完整动作单元选用长/短版本，不把 `Esc` 或数字键说明截成半句。帮助入口显示真实可执行的 `/help`。
- 输入 `/` 显示有描述的命令菜单；方向键、Tab、Enter、Esc 与鼠标命中均由菜单自己处理，不误触下方工具。
- 主动拒绝属于正常用户决定，摘要显示“已拒绝”，原始权限错误仍在展开证据中；精确已知的指导通知只在显示层本地化，原始源记录不变。

最终验证结果和本机命令构建哈希另存 `apps/tui/generated/visual-refinement/build-evidence.json`。最终图库由同一次构建产物重新生成，仍明确区分终端实收单元格图像与原生应用窗口截图。该终端 TUI 交付没有改动桌面 `.app`，也没有用付费外网模型进行视觉验收。

最终收尾复验：125 项测试、类型检查、77 项实际 PTY 检查全部通过。使用收尾后同一构建重新生成36帧暗亮图库，并再次目视混合输出、40列代码折行与阅读提示、40列选中最后审批项、120列表格及主动拒绝场景。代码续行缩进、完整动作提示、拒绝的中性摘要及本地化通知均已在最终帧中确认；本机命令与新构建的 SHA-256 相同。
