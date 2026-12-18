# TUI 第三批：撤回、vim 模式、自定义状态行

2026-11-13 定稿并完成。不改 KaiLoongOs 内核。钩子需要内核在工具执行路径上调用（`PluginHooks` 目前只有类型，没有执行方），不在本批。

## 撤回对话

- `ConversationSession.rewind(turnId)`：空闲时把该用户消息及之后的所有轮次删掉。做法与桌面端 `resendFromTurn` 一致：用保留的轮次重建规范事件日志，`engine.restoreFromTurns`，清空上下文分段 / 蓄水池 / 压缩状态，重写快照；任一步失败则整体回滚。
- `TerminalHost.rewindTo(turnId)`：清空待发队列和 `!` 结果，发出 `conversation` 事件（`reason: 'rewound'`），返回被撤回消息的原文。
- 界面：空闲、输入框为空时连按两次 Esc（600 ms 内）或 `/rewind` 打开用户消息列表（最近的在前）；Enter 回到该消息之前，原文放回输入框。列表和完成提示都写明：**只撤回对话，不撤回文件改动**。

## 终端设置

`<数据目录>/terminal-settings.json`（默认 `~/.fluxagent/terminal/terminal-settings.json`）：`{ "vim": boolean, "statusLine": { "command": string } }`。只属于终端版，不进内核配置。

## vim 模式

`/vim` 切换并保存。输入框默认插入模式；Esc 进入普通模式（普通模式下 Esc 保持原有含义：停止任务 / 回到最新 / 连按撤回）。普通模式支持：`h l 0 ^ $ w b e`、`j k`（到边界后浏览历史）、`x X D C`、`dd dw d$ cc cw c$`、`i a I A o O`、Enter 发送。状态行右侧显示 `-- 普通 --` / `-- 插入 --`。

## 自定义状态行

`/statusline <命令>` 设置、`/statusline off` 关闭、`/statusline` 查看。命令在工作区用 `$SHELL -c` 执行，stdin 收到一行 JSON：

```json
{ "model": "…", "provider": "…", "mode": "vibe|plan", "approvalPolicy": "ask|agent|full", "workspace": "…", "conversationId": "…", "title": "…",
  "busy": false, "context": { "tokens": 0, "window": 0, "percent": 0 }, "usage": { "input": 0, "output": 0 },
  "git": { "branch": "main", "clean": true } }
```

stdout 第一行（可带 SGR 颜色，其他控制序列丢弃）替换默认状态行左侧。超时 2 秒；失败或空输出时用默认状态行。在启动、任务开始 / 结束、配置或会话变化时刷新，空闲时每 10 秒刷新；同一时间只跑一个。

## 验收

撤回走真实宿主（FakeProvider）并验证重开会话后仍是撤回后的历史；vim 按键做纯函数单元测试 + 一条界面用例；状态行用真实 shell 命令。全部通过 `test:tui`、`type-check:tui`、`knip`、`lint`、`smoke:pty` 后提交。
