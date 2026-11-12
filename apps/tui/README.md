# @fluxagent/tui

FluxAgent 终端版（community）。直接装配 FluxOs 开源内核；模型配置、审批、任务与会话数据继续由内核维护。终端界面使用独立的 TypeScript 渲染引擎，不依赖 Ink 或 React。

```bash
npm run dev:tui
npm run build:tui          # apps/tui/dist/cli.mjs；可执行命令 fluxagent
npm run type-check:tui
npm run test:tui           # 单元、内核集成、固定屏幕界面测试
npm run smoke:pty --workspace @fluxagent/tui  # 构建产物 → PTY → xterm 实际呈现
```

## 启动身份

空会话显示 FluxAgent 自有品牌标识、实际版本、当前模型与有效推理设置、服务方/API 接入、工作目录，以及当前审批策略和执行范围。模型、目录与权限都来自实际会话配置；不添加欢迎口号或虚构账户、订阅信息。窄窗口保留信息层级，目录中间截断；审批策略与执行范围需要时分行显示，空间不足时优先保留权限边界。

启动时是一张贴合内容的 dim 圆角卡片：宽屏左侧是自有点阵标识，右侧是产品版本和对齐的「模型 / 服务 / 目录 / 权限」；窄窗口退回无边框的纯文字身份。没有欢迎文案、中央大图或水印。对话开始后不再有常驻顶栏。视觉规则见 [视觉语言](../../docs/features/tui-visual-language.md)。

## 固定屏幕

消息视口、运行提示、圆角边框的输入区和状态行分别拥有固定区域。消息发送、工具完成、展开收起都只更新消息视口，空闲和单行输入只显示一行正文；多行输入按实际内容扩展，最多显示六行，光标附近的草稿内容可以滚动。普通窗口底部占五行（状态空隙、上横线、正文、下横线、一条元信息），小窗口按可用高度压缩。窗口极短时按可用空间压缩，不写出屏幕边界。

渲染器比较前后帧，仅更新发生变化的行。常规刷新按 30fps 预算合并，新审批先呈现再接收确认；输出阻塞时只保留最新待绘帧。中文、组合字符和 emoji 按终端显示宽度折行，保留末列以避免终端自动换行。每个物理行隔离样式，缩短的内容会擦除旧尾部。退出、挂断和恢复包含终端模式清理。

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
| 粘贴图片 | Ctrl+V 读取剪贴板图片，拖入图片文件同样可以；输入框里显示 `[Image #n]`，删掉即取消 |
| 审批 / 查看完整审批详情 | ↑↓ 或数字选择，Enter 确认 / Ctrl+PageUp/PageDown |
| 复制文本 | Shift+拖动，使用终端自身复制功能 |
| 停止 / 清空 / 退出 | Esc 停止；Ctrl+C 停止、清空、连按两次退出；Ctrl+D 退出 |
| 恢复被外部输出破坏的画面 | Ctrl+L |

粘贴是一笔草稿编辑；其中的换行不会自动发送，粘贴数字也不会批准工具。硬件光标始终跟随实际插入点，便于输入法候选窗定位。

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

数据目录默认是 `~/.fluxagent/terminal`，可用 `FLUXAGENT_TUI_DATA_DIR` 覆盖。终端偏好（vim、状态行命令）保存在该目录的 `terminal-settings.json`。它使用独立的 FluxOs 资料注册表，不与桌面版共用资料。多个终端可共用目录，但同一个会话同一时间只能被一个终端打开；没有其他终端运行时才执行中断恢复。

首次配置模型设置 `approvalPolicy: ask` 与 `capabilityProfile: danger-full-access`，shell 和文件修改经审批执行。密钥只保存在本机，仅发送到配置的服务地址。

## 研究依据

已阅读官方 Codex CLI 的保留视口、工具 disclosure、稳定前缀/可变尾部与前后帧实现，以及用户指定的非官方 Claude Code 还原仓库中的固定布局、ScrollBox 与输出规则。所有 FluxAgent 实现独立编写；不引入参考仓库源码或二进制。固定提交、具体文件与验收证据见 [源码研究记录](../../docs/reviews/2026-11-05-tui-rendering-rebuild.md)。

本轮按参考源码逐格校正的依据与实际明暗终端前后对照，见 [视觉修订记录](../../docs/reviews/2026-11-06-tui-visual-refinement.md)。
