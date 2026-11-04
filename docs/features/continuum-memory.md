# Continuum 分层记忆

Continuum 是 FluxAgent 的长期记忆基础设施：把对话历史整理成**用户可直接阅读的本地 markdown**，每一条重要信息都带消息级引用坐标，代理可以逐层下潜回溯到原始消息。口号只有一句：**不止记得，皆有出处**。

## 分层模型

| 层 | 内容 | 载体 | 生成方式 |
| --- | --- | --- | --- |
| L1 连续性摘要 | 每个会话的目标、决策、未完成事项 | `synthesis.json`（内部） | 模型整理（既有 `LongTermMemory.consolidate`） |
| L2 实体档案 | 人物 / 项目 / 主题的当前状态与时间线 | `continuum/entities/<slug>.md` | 模型提取（预算门控），时间线只追加 |
| L3 每日回顾 | 当天每个会话的小节 + 关键细节 + 引用 | `continuum/daily/<YYYY-MM-DD>.md` | 机械组装（零模型调用）+ 可选叙述 |
| L4 原始对话 | 完整事件日志 | `conversations-v2/`（既有） | 会话本身 |

读取路径是单一工具 `recall`，按深度路由：`recent`（接续上下文）→ `topic`（一个人物/项目/主题）→ `deep`（模糊旧事，跨层检索）。消息块级直接检索走 `search_history`。每档返回带引用坐标的小节，用 `read_history(conversation_id, message_id, offset)` 验证原文。

## 磁盘格式（记忆所有权）

所有 Continuum 文件位于资料目录的 `<globalMemoryRoot>/continuum/`，**按工作区结构性隔离**：

```
continuum/
├── budget.json              # profile 级模型调用预算（内部）
├── persons/                 # 跨工作区共享的人物档案
│   ├── achen.md
│   └── index.json
└── <workspaceId>/
    ├── daily/2026-10-24.md  # 本工作区的每日回顾
    ├── entities/            # 本工作区的项目/主题档案
    ├── index.json
    └── state.json           # checkpoint（内部）
```

隐私边界：每日报与项目/主题实体严格工作区隔离（工作区 B 的 recall 读不到工作区 A 的内容）；人物档案是唯一跨工作区共享层——因为"人"天然跨项目。预算在 profile 级共享。

**每日回顾**格式：

```markdown
---
continuum: daily
date: 2026-10-24
generatedAt: 1761234567890
workspaces: unscoped
---

# Daily rollup 2026-10-24

<!-- narrative -->
（可选的当日叙述）

## 完善官网定价页 (conv:abc123)

（连续性摘要文本）

- 补全了年付说明 (ref: conv=abc123 msg=m_7 off=0 dg=<sha256>)

## Corrections

- [2026-10-25T06:02:11.000Z] 实际为月付 (ref: ...)
```

**实体档案**格式：

```markdown
---
continuum: entity
slug: achen
name: 阿澄
kind: person
aliases: 澄
updatedAt: 1761234567890
---

# 阿澄

## Summary

（当前状态，随纠正更新）

## Timeline

- [2026-10-21] 确定展示会分工与预算 (ref: ...)
```

规则：

- **markdown 是唯一事实源**。解析缓存可随时重建；用户手工编辑文件后，下一次读取即生效。
- **每日回顾只追加**。机械组装永不改写已有内容；纠错通过 `## Corrections` 小节追加，不抹历史。
- **实体时间线只追加**；Summary 代表"当前状态"，可被纠正覆盖。
- 引用坐标 `(ref: conv=… msg=… off=… dg=…)` 的 `dg` 是原始消息文本的 sha256；`read_history` 读取时会校验，消息被改动或删除即失效。

## 隐私与预算

- 默认只检索当前工作区的历史（沿用 `crossProjectHistory` 策略，默认关闭）。
- `forget` 抑制的消息会从后续生成中排除，实体时间线中引用被抑制证据的事件会被移除（forget 传播）。
- 模型调用受 `maxContinuumCallsPerDay` 限制（默认 10）：实体提取 + 每日叙述共用预算；每日报的机械组装不花预算。设置位于 设置 → 记忆。

## 维护时机

`WorkbenchRuntime.scheduleMemoryMaintenance`（60 秒空闲循环）先跑 `engine.maintainContinuum`（机械日报 + 预算内实体提取/叙述），再跑既有 `maintainMemory`。前台任务开始时自动中断。补齐逻辑自愈：checkpoint 断档时按预算分批回填历史日报。

## 治理属性

- 检索与存储原语在开源内核（`@fluxos/tools` 的 `memory/continuum*`），格式即公共承诺。
- 提取提示词、预算与触发策略同样位于内核维护循环，桌面产品负责装配与设置面。
- 质量由 `npm run continuum:bench` 度量：事件召回率（deep/exact）、溯源有效率（100% 硬门槛）、时间线一致性、错误记忆率（0 硬门槛）。报告写入 `apps/desktop/generated/continuum-bench/`。

## 明确边界

- 不使用向量库（词法检索，与工作区治理一致）。
- Eonarc 跨产品互通：格式已就绪（明文 markdown + 引用坐标），实现未开始。
- 云同步 / 记忆浏览器 UI：不在当前范围。
