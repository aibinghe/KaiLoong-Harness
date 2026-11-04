# 会话日志与 Agent 基准指标

FluxAgent 当前会话以 V2 JSONL 事件为事实源，投影与快照用于恢复、搜索和 UI。模型请求以逻辑 requestId 和物理 attempt id 分开记账，累计 usage 按 attempt 合并，重复投递不重复计费。新测量直接进入当前请求记录；没有历史数据迁移或假造历史延迟。

## 本次新增的测量

| 字段 | 起止边界 | 缺失的含义 |
| --- | --- | --- |
| outputTiming.firstOutputChunkMs | 每次物理请求开始 → 首个非空推理、正文或工具调用片段 | 未观测到有效输出或这次请求未采集该指标 |
| firstReasoningChunkMs | 每次物理请求开始 → 首个非空推理片段 | 提供商未暴露推理，或没有推理输出 |
| firstAnswerChunkMs | 每次物理请求开始 → 首个非空正文片段 | 可能只调用了工具，不能按零延迟处理 |
| firstToolCallChunkMs | 每次物理请求开始 → 首个非空工具名／参数片段 | 没有观测到工具调用输出 |
| durationMs | 每次物理请求开始 → 完成、失败或中断 | 未记录结束测量 |
| requestSettings | 实际发出的 max output tokens、temperature、reasoning effort／budget、thinking type | 请求没有发送对应字段或格式未覆盖 |

请求延迟使用单调时钟，系统时间调整不影响该请求的耗时。客户端通常接收的是片段，不是单个 Token，故本项目不把片段延迟冒充服务端 TTFT。SSE 心跳、响应 ID、usage、空 delta 不算首输出。非流式压缩请求只记录总耗时，不推断首 Token 延迟。

每个通道只保存第一个时间点；后续片段不产生额外指标事件。测量随已有 usage 或 terminal 请求事件持久化。传输层自动重试在失败时结束该 attempt，并在下一次发送时开启新 attempt；退避不计入成功 attempt 的首输出延迟，但计入整个任务总耗时。取消期间未完成的请求保留其已知用量。

requestSettings 只说明客户端发出了哪些参数，不能证明上游使用了该模型或遵守了推理档位。自动降档后的尝试会有自己的实际参数，比较时应检查所有尝试。

## 汇总出口

```sh
npm run metrics:export -- \
  --journal /absolute/path/to/conversations-v2/events/CONVERSATION_ID.jsonl \
  --output /absolute/path/to/metrics.json
```

导出器只读指定日志，不调用模型、不修改用户数据，不覆盖已有输出。损坏行、混合会话、事件重复和序号缺口会报错，不能静默挑选好看的样本。报告保留源日志 SHA-256、事件数量与来源；改写过历史会被标出。导出的指标报告排除会话标题、用户提示、推理正文、工具参数／结果、API 密钥和本机路径。

单次 run 的 `wallDurationMs` 从 runtime 开始该 run 到完成（未结束时到最后记录的更新时间），不包括提交前的排队和 UI 绘制。`activeDurationMs` 按 executionSegments 的区间并集合计，累计活动区间；没有区间时保持未知。inactiveDurationMs 表示总耗时中未覆盖的间隔，可能包含启动／收尾；pausedDurationMs 只计算明确暂停或停止后的恢复间隔，不把启动耗时误算成暂停。等待用户批准仍可在活动区间内，正式测试应固定审批政策，不能将该值宣称为纯计算耗时。任务首输出按首次模型片段的墙钟到达时间估算，与单次请求的单调时钟延迟边界不同。

模型累计耗时包含失败、压缩与成功尝试；并发时可大于任务总耗时。工具累计耗时与工具忙碌区间并集分开记录，避免把并行执行误算为串行耗时。工具数量包含普通、浏览器和电脑工具；子代理生命周期活动不冒充工具调用。

Token 总数只合并供应商已报告的字段，unknownUsageAttempts 与 incompleteUsageAttempts 单独显示。`reasoning` 是 output 子集，cached／cacheWrite 是 input 子集，不能再次相加。缓存比例只对同时报告 input 和 cached 的请求计算。`monetaryCost` 暂为 null：接入固定版本的价目表后才能估价，不把未知用量算成零美元，也不把估价当到账单实付金额。

## 将来网站的控制条件

可选 `--manifest /path/to/benchmark-manifest.json` 附带声明的测试条件；它只是元数据，不是预算执行器。字段白名单是 benchmarkId、taskId、agentName、agentRevision、model、provider、reasoningEffort、environmentDigest、toolsetDigest、maxOutputTokens、tokenBudget、maxDurationMs、repetition、seed。不能在 manifest 放凭据或完整提示。

同模型、同总预算、同推理档位只是基础。还应固定模型服务路由、工具及权限、机器／容器、初始仓库与数据、网络与检索资料、缓存冷热政策、超时和并发限制。Agent 内部的提示、检索、压缩、调度策略可以成为被比较的变量。对同一任务做重复运行，展示成功率、耗时分布、已成功任务成本，同时保留失败成本和不确定样本。

目前报告只覆盖一个会话。单独存储的子代理会话尚未统一归入整棵执行树成本；正式比较之前必须关联这些会话，否则多 Agent 产品的成本会被低估。缺少旧样本的首输出测量就是未知，不回填估算。运行完成状态也不是质量评分：编码使用独立测试／补丁验收，检索使用有来源支持的正确性评估，评分与 runtime 日志分开保存。

基准网站应有可复现任务清单、不可被 Agent 修改的独立验收器、预算执行器、子代理全量账本、版本化价格表与报告签名。此次交付是可验证的日志与指标底座，不宣称这些网站能力已经完成。

## 参考

- OpenTelemetry GenAI metrics：https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/gen-ai-metrics.md （客户端 operation 与服务端 token 时间应区分；规范仍在演进）
- SWE-bench CLI／evaluation：https://www.swebench.com/SWE-bench/reference/cli/ （执行轨迹与独立评测的证据分离）
