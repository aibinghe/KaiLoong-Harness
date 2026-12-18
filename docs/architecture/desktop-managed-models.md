# 桌面产品模型提供方式

社区版直接进入工作台，可在模型设置中添加自定义 API。官方版登录后支持 FluxAgent 托管模型与自定义 API。设置中心管理连接、默认模型和模型参数；输入框中的模型选择器标明连接来源，使用连接 ID 与模型 ID 共同识别选择，允许不同连接使用相同模型 ID。

自定义连接复用内核现有提供商协议，填写连接名称、提供商、API 地址、API Key 与模型 ID。模型列表可通过当前连接获取，也可手动配置模型与容量。连接预览通过 `WorkbenchRuntime.previewSettingsModels` 获取模型，不落盘、不切换当前连接。已保存的 Key 只向界面返回是否存在与掩码；编辑时保留空白 Key 代表沿用，传入新 Key 才替换。

模型连接在 Apache-2.0 产品层实现。KaiLoongOs 的配置接口、模型提供商协议适配及执行逻辑保持不变。产品 workbench 增加配置持久化注入点，供桌面端保存模型选择与权限，避免持久化运行时传输地址和临时凭证。

## 个性化与产品身份

设置中心只提供回复语言与全局指令，通过本地 profile 数据传入运行时；不提供内置人设、默认人设或自定义角色名称与提示词。产品 workbench 层通过 `productPersonalization` 固定产品身份，在新建会话、更新模型配置和保存设置时应用，设置快照不下发人设目录。KaiLoongOs 的 profile 协议中 custom 槽位只承载 FluxAgent 产品身份，`enabledPersonaIds` 仅为协议允许的最小占位，桌面不执行其提示词。

## 后台接口契约

官方版主进程通过账号客户端连接账号服务，使用以下路径。

- `GET /v1/inference/models`：产品可用模型目录。
- `POST /v1/inference/chat/completions`：Chat Completions 请求，可返回 SSE。
- `POST /v1/inference/responses`：Responses 请求，可返回 SSE。

正式地址使用 `https://app.starwardcn.com/fluxagent-account` 前缀。开发使用既有 `FLUXAGENT_ACCOUNT_URL` 的 loopback 地址；该值不是用户设置入口。目录和推理请求使用当前设备会话的 Bearer token。刷新会话和系统密文存储仍由账号客户端管理；设备 token 不进入 renderer、模型配置文件或资料导出。

目录示例：

```json
{
  "data": [{
    "id": "product-model-id",
    "name": "模型名称",
    "contextWindow": 200000,
    "maxTokens": 16384,
    "description": "适用任务说明",
    "capabilities": {
      "tools": true,
      "vision": true,
      "reasoning": true,
      "reasoningEfforts": ["low", "medium", "high"],
      "reasoningDefaultEffort": "medium",
      "structuredOutput": true,
      "supportedEndpoints": ["chat/completions", "responses"]
    }
  }]
}
```

托管目录限制为 100 个模型，不允许重复或非法 ID；容量和能力必须合法。未声明的工具、视觉、推理、结构化输出能力为关闭，默认协议为 Chat Completions。后台应明确提供各模型实际支持的能力、端点及推理档位。桌面保存托管模型选择时使用目录中的容量和能力，拒绝篡改托管连接的地址、密钥或指定目录外模型。自定义连接的模型、地址与凭据由用户配置，并通过现有配置校验与协议适配。

## 运行路径与数据

桌面内存中启动 loopback 传输服务，使用随机临时凭证；内核通过现有接口消费这项传输服务。传输服务仅接收固定模型请求路径，验证模型属于当前目录，将请求交给账号客户端转发，并保留 SSE、HTTP 错误状态、Retry-After 和取消信号。后台负责最终鉴权、模型准入、限额与费用；桌面校验不构成后台安全边界。

启动时读取当前已保存的连接与产品偏好。托管连接运行时使用临时 loopback 地址与凭据；保存时清除这项传输的临时地址和密钥，同时保留自定义连接及其当前选择。自定义 API Key 随模型配置保存在本机私有目录，复用目录 `0700`、文件 `0600`、事务日志及崩溃恢复；不写入产品后台。连接协议不引入旧名称别名、双写或运行时迁移。

托管后台不可用时明确显示目录错误，托管任务仍受最新目录和后台鉴权约束；用户可主动切换到已保存的自定义连接。自定义连接按自己的地址和凭据直接调用上游，不依赖产品后台目录。模型选择器只为当前连接展示实时发现的更多模型，其他连接展示各自保存的模型；切换连接保留该连接的容量、能力与推理设置，避免把同名托管模型的元数据套用到自定义模型。

## 积分与拒绝提示

计费由账号服务决定。桌面只展示服务端数据，不在本地计算或预扣积分；积分基准不下发，桌面也不显示单个任务的积分消耗。

- 账号快照：`GET /v1/account` 的 `credits` 经 `accountClient.ts` 逐字段校验，只复制已校验字段（余额、可用、预留、即将到期、`plan` 与 `modelRates`）进入 renderer，任一字段不合法则拒绝该响应；`session.json` 中的旧快照不作为余额来源。
- 展示：个人资料「套餐与积分」行显示余额、套餐、到期日、即将到期积分与 5 小时窗口用量，「管理套餐」打开网页账号中心订阅页；个人菜单和侧栏显示「套餐 · 余额」；模型选择器为托管模型显示倍率与闲时倍率（倍率 0 显示为免费）。网页账号中心页面经主进程 IPC `desktop:account-page` 打开，只接受 `subscription`、`credits`、`usage`、`rates`。
- 刷新：托管任务结束后服务端结算，renderer 在任务从运行态转为结束态后刷新账号快照，最短间隔 15 秒。
- 拒绝转发：loopback 对后台的非成功响应保留状态码与 `Retry-After`，并把后台的 `error.message`（最多 300 字）原样交给内核。402，以及带 `Retry-After` 的 429（5 小时窗口），标记为 `type: fluxagent_billing`；其他拒绝（未开放计费的模型 403、无 `Retry-After` 的并发 429 等）标记为 `fluxagent_service`。401 显示登录过期，无法解析的响应显示通用的服务不可用。任务失败卡片显示该消息，计费拒绝额外提供「查看套餐与积分」按钮。
- 重试：内核对 429 / 5xx 的瞬时重试在 `Retry-After` 不小于剩余重试预算时立即报告失败，不等待到预算耗尽（`KaiLoongOs/packages/agent-runtime/src/agentEngine.ts` 的 `shouldRetryModelTransient`）。这条规则对所有提供商生效，不依赖托管连接。

## 后台实现

目录、推理转发、鉴权、计价与限额由私有 FluxAgent Cloud 后端实现，不在本仓库。客户端回归使用本地模拟目录和推理服务，不将模拟请求说成线上验收。

模型目录暂时获取失败时保留已保存的模型标识、容量与推理设置供界面展示，内存中已验证的目录标记为 stale。任务提交与本地转发均拒绝目录不可用时的调用；不将展示中的模型当作已可执行模型。选择器展示目录错误并提供“重新获取”，恢复后重新使用后台目录元数据。
