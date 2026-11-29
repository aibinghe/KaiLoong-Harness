# @fluxagent/tui

FluxAgent 终端版（community）。直接装配 FluxOs 开源内核；模型配置、审批、任务与会话数据继续由内核维护。终端界面使用独立的 TypeScript 渲染引擎，不依赖 Ink 或 React。

```bash
npm run dev:tui
npm run build:tui          # apps/tui/dist/cli.mjs；可执行命令 fluxagent
npm run type-check:tui
npm run test:tui           # 单元、内核集成、固定屏幕界面测试
npm run smoke:pty --workspace @fluxagent/tui  # 构建产物 → PTY → xterm 实际呈现
```

## 启动身份与无侧墙双横线布局

空会话首部展示基于 Unicode 象限几何块重绘的 FluxAgent 徽标、真实版本、模型与推理强度、服务接入、工作目录及权限边界；宽屏右侧并列快捷指引，窄屏自动收敛为纯文本事实，并随对话流自然向上滚动。具体设计见 [视觉与动效设计规范](../../docs/features/tui-visual-language.md)。

## 固定屏幕与流光状态栏

消息视口、任务停靠栏、流光活动行、通栏双横线输入区（`─`）和底部状态栏各自拥有确定几何。用户提问采用全宽底色条配 `❯ ` 前缀；工具输出采用 `5` 列 `'  ⎿  '` 引导轨与智能 4 行预览，连续的只读检索动作（读取、搜索、列目录）自动聚拢为单条「已探索」折叠摘要，编辑变更呈现带行号、词法语法着色与词级内联高亮的结构化 diff；Markdown 代码块采用 `▎` 导轨与多语言词法高亮，宽屏表格采用按内容自适应列宽的方框线 `┌─┬─┐`、窄屏自动切换字段卡片；在支持 `OSC 8` 的现代终端中，工具文件目标与链接支持点击直达；向上翻阅长对话时顶部固定当前提问面包屑并浮现可点击的回到底部胶囊。`/resume`、`/model`、`/bashes`、`/rewind` 采用全视口沉浸式面板（无顶部残余消息遮挡），其中 `/rewind`（或双击 `Esc`）支持正序对话时间线、逐轮文件变更统计与代码+对话双步安全回退。

渲染器比较前后帧，仅更新发生变化的行；当动画微光或计数器仅改变等宽行局部字素时，自动切换为行内字素跨度差分更新（避免整行擦写），缩短的内容仍按整行安全擦除旧尾部。常规刷新按 30fps 预算合并，新审批先呈现再接收确认；输出阻塞时只保留最新待绘帧。启动阶段支持非阻塞 `OSC 11` 终端背景亮度探测，自动适配浅色与深色终端。中文、组合字符和 emoji 按终端显示宽度折行，保留末列以避免终端自动换行。每个物理行隔离样式与超链接状态。退出、挂断和恢复包含终端模式清理。

历史消息保留原始源内容和稳定 ID。流式正文更新同一消息；思考、工具调用与其结果按真实顺序显示，并行结果更新原调用的位置。展开和收起属于原工具或思考块，不会追加副本。读取/搜索/目录工具默认显示人类可读摘要，命令结果按视觉行限制预览；完整输出通过原位展开和视口滚动查看。正文与工具标题使用默认前景；工具前的 ● 按结果着色（成功绿、失败红、拒绝或中断 dim），成功不再写退出码；编辑结果默认显示带行号的小 diff。

Markdown 保留稳定块的排版缓存，只更新可变尾部；表格按可用宽度确定稳定列轨，窄窗口切换为字段记录；代码自动折行保留代码块和原始行的缩进。中断保留已收到的源内容。650 条历史的回归检查覆盖动画刷新时的缓存复用；这不代表已经实现 Codex 的全部富文本或分页能力。

| 操作 | 按键 |
| --- | --- |
| 发送 / 换行 | Enter / Ctrl+J、Shift+Enter 或行尾 `\` |
| 光标、删除与输入历史 | 方向键、Home/End、Ctrl+A/E/U/K/W；↑↓ 到草稿边界后浏览历史 |
| 浏览消息 / 回到最新 | PageUp/PageDown、鼠标滚轮 / Ctrl+End、Esc |
| 工具展开收起 / 思考展开收起 | Ctrl+O / Ctrl+T；也可点击标题 |
| 选择较早的工具或思考 | Alt+↑↓ |
| 命令菜单 | 输入 `/`，↑↓ 选择、Tab 补全、Enter 执行，Esc 关闭 |
| 引用文件 | 输入 `@` 和文件名片段，↑↓ 选择、Tab/Enter 插入；发送时工作区内的文件作为附件 |
| 切换审批模式 | Shift+Tab：逐项确认 → 智能确认 → 规划；只对本次运行生效，不进入完全放行 |
| 执行命令 | 以 `!` 开头：Enter 在工作区执行，输出显示在对话里并附在下一条消息；Esc 终止 |
| 撤回对话 | 空闲且输入框为空时连按两次 Esc，或 `/rewind`：选一条用户消息，回到它之前，原文放回输入框。只撤回对话，不撤销文件改动 |
| vim 模式 | `/vim` 开关；Esc 进入普通模式，支持 `h l 0 ^ $ w b e j k x X D C dd dw d$ cc cw c$ i a I A o O`，Enter 发送 |
| 粘贴图片与大段文本 | Ctrl+V 读取剪贴板图片（`[Image #n]`）；大段多行粘贴自动收拢为 `[粘贴文本 #n · m 行]` 原子胶囊，退格整块删除，`Ctrl+G` 原地展开编辑，发送时自动还原全文 |
| 无损复制与会话导出 | `Ctrl+Y` 或 `/copy [n\|reply]` 无损提取最新代码块或整条回复（本机剪贴板 + 远程 SSH `OSC 52` 双通道，不含 `▎` 导轨与软折行）；`/export [文件.md]` 导出完整 Markdown 会话 |
| 外部编辑器编写提示词 | `Ctrl+X Ctrl+E` 或 `/editor` 安全挂起全屏模式，调用 `$VISUAL` / `$EDITOR` 编辑长提示词，保存退出后无缝填回输入框 |
| 上下文矩阵 / 推理调档 / 工作区变更 / 自检 | `/context` 查看彩色块状上下文构成矩阵；`/effort [low\|medium\|high\|max\|off]` 切换推理思考强度；`/diff` 交互式审阅工作区 Git 改动；`/doctor` 一屏诊断模型、规则、MCP 与终端能力 |
| 审批 / 查看完整审批详情 | ↑↓ 或数字选择，Enter 确认 / Ctrl+PageUp/PageDown |
| 复制文本 | Shift+拖动，使用终端自身复制功能 |
| 停止 / 清空 / 退出 | Esc 停止；Ctrl+C 停止、清空、连按两次退出；Ctrl+D 退出 |
| 恢复被外部输出破坏的画面 | Ctrl+L |
| 查看快捷键 | 空输入 `?`，Esc 关闭 |
| 暂存和取回草稿 | Ctrl+S，保留光标和图片 |
| 搜索已输入内容 | Ctrl+R 打开，Enter 填入，Esc 返回原草稿 |
| 阅读会话全文 | Alt+O 或 `/transcript`，`/` 查找，`n` / `N` 跳匹配，`{` / `}` 跳用户提示，Esc 返回 |
| 取回待发输入 | 输入区为空、视口跟随尾部时按 Up，取回最新一条本地待发提示 |

粘贴是一笔草稿编辑；其中的换行不会自动发送，粘贴数字也不会批准工具。硬件光标始终跟随实际插入点，便于输入法候选窗定位。

`/motion` 查看终端动效设置，`/motion off` 减少动效，`/motion on` 恢复动效。两种模式都有实时状态提示。设置保存在终端偏好中。交互对照和验收范围见 [交互与动效规格](../../docs/features/tui-interaction-roadmap.md)。

命令：`fluxagent` 新建，`fluxagent -c` 继续当前目录最近会话，`fluxagent -r` 浏览历史；会话内 `/new`、`/resume`、`/rename`、`/plan`、`/vibe`、`/model`、`/permissions`、`/compact`、`/todos`、`/bashes`、`/memory`、`/init`、`/mcp`、`/cost`、`/rewind`、`/vim`、`/statusline`、`/help`、`/exit`，以及每个技能的同名命令（`/技能名 参数` 发送参数并点名该技能）。`/model` 无参数时打开可筛选的模型与连接列表；`/permissions ask|agent|full` 切换并保存默认审批策略；`/compact` 压缩较早的对话，期间输入的内容在压缩结束后发送。任务运行中，内核任务列表停靠在输入区上方；`/todos` 随时查看完整列表；子代理的轮次和最近活动也停靠在那里。`/bashes` 列出智能体的后台命令，可查看输出或按 k 停止；`/memory` 列出内核实际加载的项目说明，`/memory 内容` 追加到 `FLUXAGENT.md`；`/cost` 只报 token 用量，不估算金额。历史列表支持搜索、重命名和删除确认。审批菜单替换停用输入区，命令只显示一次；回答后输入区返回原位置。

## 自定义状态行

`/statusline <命令>` 设置，`/statusline off` 关闭。命令在工作区执行，stdin 收到一行 JSON（model、provider、mode、approvalPolicy、workspace、conversationId、title、busy、context、usage、git）；stdout 第一行替换默认状态行左侧，可带颜色。超时 2 秒或失败时用默认状态行。详见 [第三批规格](../../docs/features/tui-batch-3.md)。

## 无交互模式

```bash
fluxagent -p "问题"                          # 只输出最终回答
cat build.log | fluxagent -p "解释报错"      # stdin 拼在问题后
fluxagent -p "..." --output-format json      # 一行 JSON：outcome、result、conversationId、model、usage、durationMs
fluxagent -c -p "继续"                        # 接着本目录最近会话
fluxagent -p "..." --approval agent|full     # 本次运行的审批策略
```

默认拒绝所有需要批准的操作并把原因写到 stderr；`--approval` 不修改已保存的配置。退出码：完成 0，失败、中断或未配置模型 1，参数错误 2。

## 数据

数据目录默认是 `~/.fluxagent/terminal`，可用 `FLUXAGENT_TUI_DATA_DIR` 覆盖。终端偏好（vim、状态行命令）保存在该目录的 `terminal-settings.json`。它使用独立的 FluxOs 资料注册表，不与桌面版共用资料。多个终端可共用目录，同一个会话同一时间只能被一个终端打开。单个终端启动时可以批量检查历史会话。

流式正文先提交到会话日志，再显示在终端。强制退出后，用 `fluxagent -c` 或 `/resume` 打开原会话，已显示的正文保留在原消息内，末尾显示「已中断」，可以直接输入后续问题。打开会话时只恢复已经取得独占使用权的会话。

首次配置模型设置 `approvalPolicy: ask` 与 `capabilityProfile: danger-full-access`，shell 和文件修改经审批执行。密钥只保存在本机，仅发送到配置的服务地址。

## 研究依据

已阅读官方 Codex CLI 的保留视口、工具 disclosure、稳定前缀/可变尾部与前后帧实现，以及用户指定的非官方 Claude Code 还原仓库中的固定布局、ScrollBox 与输出规则。所有 FluxAgent 实现独立编写；不引入参考仓库源码或二进制。固定提交、具体文件与验收证据见 [源码研究记录](../../docs/reviews/2026-11-05-tui-rendering-rebuild.md)。

本轮按参考源码逐格校正的依据与实际明暗终端前后对照，见 [视觉修订记录](../../docs/reviews/2026-11-06-tui-visual-refinement.md)。
