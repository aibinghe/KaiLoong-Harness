# TUI 第二批：进阶能力

2026-11-12 定稿并完成。仍保留固定屏幕布局，不改 KaiLoongOs 内核。

## 接口约定（`TerminalHost`）

| 方法 | 行为 |
| --- | --- |
| `skills()` | 内核技能运行时里带 `command` 的技能：`{ id, name, command, description }` |
| `submit(prompt, { skill?, images? })` | `skill` 作为本轮 `capabilities` 点名发送；`images` 是已保存的粘贴图片附件 |
| `runShell(command)` | 在工作区用 `$SHELL -c` 执行，输出上限 64 KB、超时 10 分钟；结果进入下一条提示的 `<shell_commands>` 前缀 |
| `memoryFiles()` / `remember(note)` | 列出内核实际加载的项目说明（`loadAllMemoryGroups`）；把一条说明追加到工作区 `FLUXAGENT.md`，下一轮生效 |
| `backgroundTasks()` / `taskOutput(id)` / `stopTask(id)` | 内核 `RuntimeTaskManager` 的 `terminal` 任务（智能体后台命令）；前台命令和内核探测是 `shell` 任务，不列出 |
| `mcpServers()` | `McpClient` 连接：`{ name, status, tools, error }` |
| `pasteImage()` | 从系统剪贴板读 PNG（macOS osascript；Linux wl-paste / xclip），存入工作区覆盖目录，返回 `image` 附件；没有图片时返回 null |

## 界面

- **技能命令**：技能的 `command` 出现在 `/` 菜单（内置命令之后）；`/命令 参数` 发送参数并点名该技能，无参数时发送“使用 <名称> 技能”。
- **`!` 模式**：输入以 `!` 开头时提示符 `›` 变为警示色，状态行提示 “! 模式”；Enter 执行命令，对话里显示命令与输出，Esc 终止。用户消息里的 `<shell_commands>` 前缀不显示；恢复历史时还原成独立的命令块。
- **`/memory [内容]`**：无参数列出已加载的说明文件和条目数；有参数追加到 `FLUXAGENT.md`。
- **`/init`**：发送内置提示，让代理分析项目并创建或更新 `FLUXAGENT.md`（写文件仍走审批）。
- **子代理**（界面状态，由 `subagent:*` 事件维护）：任务运行中与待办共用输入区上方的停靠区，每个子代理一行：`◇ 名称 · 第 n 轮 · 最近活动`。
- **`/bashes`**：后台任务列表（状态、命令、运行时长）；Enter 把最近输出写入对话，`k` 停止。有运行中的后台任务时状态行显示数量。
- **`/mcp`**：列出服务、状态、工具数和错误。
- **`/cost`**：本会话输入/输出 token、当前上下文占用。不估算金额（内核没有价格数据）。
- **粘贴图片**：Ctrl+V 读取剪贴板图片，在光标处插入 `[Image #n]`（与内核附件清单里的名字一致），发送时作为附件；删掉占位符即取消。拖入的图片文件路径同样转为附件。模型不支持视觉时由内核省略图片内容。

## 验收

每项在 FakeProvider 端到端测试里至少一条用例；剪贴板读取用可注入的读取函数测试。全部通过 `test:tui`、`type-check:tui`、`knip`、`lint`、`smoke:pty` 后提交。
