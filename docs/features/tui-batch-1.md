# TUI 第一批：日常使用核心

2026-11-12 定稿并完成。保留固定屏幕布局。六项功能都只接 KaiLoongOs 已有能力；内核不动。

## 接口约定（`TerminalHost`）

| 方法 | 行为 |
| --- | --- |
| `setApprovalPolicy(policy, persist)` | 立即作用于当前会话，`/new`、`/resume` 后沿用；`persist` 时写入配置 |
| `cyclePermissionMode()` | 逐项确认 → 智能确认 → 规划 → 逐项确认；不进入完全放行，不写配置 |
| `compact()` | 空闲时手动压缩上下文；开始/结束发 `compaction` 事件；压缩期间提交的输入进队列，结束后发送 |
| `modelChoices()` | 当前连接的可用模型（可用缓存）+ 已保存的其他连接 |
| `selectModel(model, preset?)` / `switchConnection(id)` | 保存配置并应用到当前会话；任务运行中拒绝 |
| `tasks()` | 当前工作运行的任务，按树展平为 `{ id, title, status, depth }` |
| `listFiles()` | 工作区文件（经 ripgrep，遵守 ignore 规则），相对路径，短时缓存 |
| `submit(prompt)` | 提示里的 `@路径` 若指向工作区内已存在的文件，作为 `file` 附件随用户轮发送；图片按 `image` 附件 |

## 界面

- **Shift+Tab**：循环权限模式，状态行和一条提示同步。输入解码已把 `CSI Z` 识别为 `tab + shift`，只需在主界面处理。
- **`/permissions [ask|agent|full]`**：无参数显示当前策略；有参数时切换并写入配置。`full` 给出警告。
- **`/compact`**：活动行显示“正在压缩上下文”，结束后提示 ctx 前后占用；Esc 可停止。
- **`/model [ID]`**：无参数打开选择表单（当前连接的模型在前，其他已保存连接在后，最后是“配置新连接”）；带参数直接切换。
- **待办面板**：任务运行中且内核任务树非空时，常驻在输入区上方；最多 6 行，优先保留进行中和下一项。`/todos` 随时把完整列表写入对话。
- **`@` 引用文件**：光标处在 `@` 开头的词上时弹出模糊匹配菜单（与斜杠命令菜单同位置、同按键），Tab/Enter 插入 `@路径 `。

## 无交互模式（`cli.ts`）

```
fluxagent -p "问题"                      # 只输出最终回答
cat log | fluxagent -p "解释这段日志"      # stdin 拼在提示后
fluxagent -p "..." --output-format json  # { type, outcome, result, conversationId, model, usage, durationMs, error? }
fluxagent -c -p "继续"                    # 接着本目录最近会话
fluxagent -p "..." --approval agent|full   # 本次运行的审批策略
```

默认策略下需要批准的操作一律拒绝，并把原因写到 stderr；模型提问同样回答“无交互模式，无法回答”。退出码：完成 0，失败或中断 1，参数错误 2。未配置模型时直接报错。

## 验收

每项在 `terminalApp.test.ts` / `terminalHost` 测试里用 FakeProvider 覆盖一条端到端用例；`-p` 用构建产物实跑。全部通过 `test:tui`、`type-check:tui`、`knip`、`lint` 后单独提交。
