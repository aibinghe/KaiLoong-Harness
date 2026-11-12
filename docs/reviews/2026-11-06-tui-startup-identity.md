# FluxAgent TUI 启动身份层级

日期：2026-11-06。本轮只处理空会话的启动身份与真实状态信息，不重新铺欢迎口号，也不扩大工具流视觉改动。

当前用户要求已进一步修订：中央大图和品牌水印移除，保留左上紧凑品牌与真实状态；帮助、命令和通知统一左对齐。下文的大水印设计与90项验证属于此前记录，最新实现与验证见文末修订。

## 先冻结实际基线

用户提供的213×51终端截图中，FluxAgent只有左上产品名、右侧工作区名和底部模型/模式，中间缺乏可辨识的产品身份与会话信息。

为避免拿更早、尚含欢迎文案的工件冒充当前版本，研究期间另外启动了**当时实际已构建的CLI**，用全新本地测试配置完成设置后，保存213×51、80×24、40×14、90×30的真实PTY cell。保存位置：`apps/tui/generated/startup-identity/2026-11-06/before/startup-*`。JSON内保存构建二进制SHA-256：`73659d6291c6a25bef18b155b53fbcb0b7f6037e92ae87816f714f7cb85d39f3`。

213×51实际基线确认中间为空，未补写或模拟参考截图。临时工作区和测试资料随后清理。

## Codex：信息在左上，淡品牌留给确有余量的空白

阅读固定提交 [`openai/codex@ede589336e9ecc64cb05045c2961fb1277858f1d`](https://github.com/openai/codex/tree/ede589336e9ecc64cb05045c2961fb1277858f1d)。

[`history_cell/session.rs`](https://github.com/openai/codex/blob/ede589336e9ecc64cb05045c2961fb1277858f1d/codex-rs/tui/src/history_cell/session.rs) 的会话头部把产品名设为bold、版本设为dim，并用小型accent终端标记引导。下一行是真实目录，使用home相对路径与中间截断。特别权限状态只在实际满足条件时显示；不能根据截图给所有会话加一个紫色权限标签，也不能伪造当前模型、推理设置或认证形态。

[`empty_state_animation.rs`](https://github.com/openai/codex/blob/ede589336e9ecc64cb05045c2961fb1277858f1d/codex-rs/tui/src/empty_state_animation.rs) 的空会话品牌图不是任意尺寸都出现：

- 画布宽度为终端宽减4、再最多60列；画布高度按宽度乘21/60计算。
- 最少需要14行；因此终端宽至少44列只是第一条件。
- 图形以整屏中心定位，且整个画布必须完全落入调用方已清空、拥有的可用区域；不能覆盖头部、输入、菜单或已有内容。
- 213×51通常可容纳60×21的中心舞台；80×24即使列数足够，中心舞台也常与头部/底部重叠，因此不画；40×14本身达不到高度门槛。
- 草稿非空、系统减少动态效果或可用空间不满足时不绘制这条大图路径；有真实消息后装饰退出。

[`empty_state_animation/policy.rs`](https://github.com/openai/codex/blob/ede589336e9ecc64cb05045c2961fb1277858f1d/codex-rs/tui/src/empty_state_animation/policy.rs) 对启动元数据采用明确白名单；未知条目即使没有可见文字也视为活动，默认关闭装饰。不能仅以“当前有没有非空字符串”决定继续画水印。

[`sequence.rs`](https://github.com/openai/codex/blob/ede589336e9ecc64cb05045c2961fb1277858f1d/codex-rs/tui/src/empty_state_animation/sequence.rs) 的静态不透明度为0.18。渲染色适配终端前景/背景和色彩级别；ANSI16/未知色能力时用dim作为强度退让，不假定所有终端都支持正确的RGB混色。

上述尺寸、图案和时序仅为研究证据，不是让FluxAgent复制Codex的品牌图或动画。

## Claude：标识旁边是三行会话事实

阅读用户指定的固定提交 [`pengchengneo/Claude-Code@b78dd22a091b717c8938ab98c736bc04825a8ee8`](https://github.com/pengchengneo/Claude-Code/tree/b78dd22a091b717c8938ab98c736bc04825a8ee8)。该仓库声明为非官方source map还原且没有开源许可证；只研究布局机制，不复制其Clawd或源代码。

[`LogoV2.tsx`](https://github.com/pengchengneo/Claude-Code/blob/b78dd22a091b717c8938ab98c736bc04825a8ee8/src/components/LogoV2/LogoV2.tsx) 在无更新介绍/引导的正常情况下走CondensedLogo；并非每次启动都铺大欢迎面板。

[`CondensedLogo.tsx`](https://github.com/pengchengneo/Claude-Code/blob/b78dd22a091b717c8938ab98c736bc04825a8ee8/src/components/LogoV2/CondensedLogo.tsx) 用自有图形与两格横向间距，旁边形成三层：

1. 产品名bold，版本dim。
2. 真实模型加有效effort，随后是认证/计费来源；这行是次要信息。
3. 当前目录；有代理身份时在目录前加身份。

文字可用宽度约为终端列数减15；模型和计费部分根据实际宽度决定同一行或分两行，目录中间截断。全版LogoV2另有宽度70列的水平/紧凑分界；不能误认为这个分界适用于所有常态CondensedLogo，也不能把计费账户字段无条件搬到FluxAgent的API模式。

## FluxAgent采用的独立原则

- 使用已有FluxAgent品牌图形，不引入Codex花结或Claude角色，不给功能标识添加眼睛、表情或角色装饰。
- 空会话首先说明“正在用什么”：产品及真实版本、当前模型/服务方/API接入形态、真实工作目录、当前有效权限。
- 元数据按重要性分层；产品主体保持正常前景和明确字重，次要字段用dim。权限颜色只编码真实策略，不能为了画面丰富捏造账号、额度、付费方案或权限。
- 此前方案曾在213×51宽屏加入淡品牌背景；这部分已按文末用户要求移除。中小尺寸继续优先信息可读和输入可用，不压缩工作区来硬塞图形。
- 启动身份装饰属于空会话；第一条真实消息后退出。后续工作视口保持已验证的消息、工具与输入规则。
- 不恢复“把想法变成结果”“开始一个新任务”等用户已经删除的欢迎文字；视觉身份由自有图形、层级和真实事实提供。

## 验证方式

`scripts/pty-smoke.ts`保留独立启动画面矩阵：213×51、80×24、40×14的实际帧，验证真实模型、版本、无已删除欢迎文案。初版“宽屏中心品牌可见”的断言已替换为“只有左上紧凑品牌，正文没有中央图标背景”，并增加帮助和模式通知的实际左侧列坐标。其余工具/流式/审批/恢复/终端清理正确性检查继续保留。

生成工件位于 `apps/tui/generated/startup-identity/2026-11-06/`，含冻结before、实际after、报告、并排HTML。每个帧有原始文本、带颜色状态和光标的JSON、暗/亮默认颜色映射SVG及精确尺寸PNG。颜色映射有明确标签；这些是实际终端cell可视化，不冒称Terminal.app原生窗口像素截图。

## 此前启动身份集成记录（包含后来移除的水印）

`node build.mjs && npx tsx scripts/pty-smoke.ts` 在最终布局修正后重新完成，**90/90项通过**。最终实际构建二进制SHA-256为：`bd4ec80f664e57e7ae01d0ea6b56bd95aeca6dacf9246294fb3b7ea55fafe8cf`，已再次读取磁盘文件并确认与报告一致。全套记录40个cell帧，其中本轮独立启动身份记录4帧；旧有77项消息、工具、视口、审批、恢复与退出正确性检查继续通过。

最终源码与入口检查结果：

- 13个测试文件，**146/146项测试通过**。
- `type-check:tui` 通过。
- 本轮6个源码文件的定向 `oxlint` 检查通过。
- 工作区拓扑检查通过。
- `apps/tui/dist/cli.mjs` 与实际 `~/.local/bin/fluxagent` 入口的SHA-256均与上面的最终构建摘要一致；CLI `--version` 返回 `FluxAgent 1.0.1`。

实际图像位于 `apps/tui/generated/startup-identity/2026-11-06/after/`：

| 帧 | 实际观测 |
| --- | --- |
| `startup-213x51` | 左上自有紧凑图形，旁边产品与真实v1.0.1、fake-model、实际API接入来源、完整工作目录、逐项确认及完整访问能力；空白区域有40×17的淡轮廓品牌图 |
| `startup-80x24` | 紧凑侧图与5行事实，目录中间截断但保留根与workspace；不显示中心水印 |
| `startup-40x14` | 不塞侧图，按行保留产品版本、模型、来源、目录和权限；输入正文1行，状态区无碰撞 |
| `startup-first-message-213x51` | 首条真实用户消息、读取摘要与审批内容；原中心品牌图完全消失，产品/版本/路径回到正常会话头部 |

独立目视打开了213×51暗色、80×24亮色、40×14暗色的精确尺寸PNG。产品与模型正常前景、字重明确；提供方/API和目录次要；权限确认用有含义的绿色；品牌图与事实没有遮挡或挤占输入。没有恢复用户删除的口号，也未使用参考仓库的图案。暗亮图仍明确属于实际cell的默认颜色映射，不是原生终端窗口像素截图。

FluxAgent自有水印的最终门槛是独立适配：至少100列和34行，并且可用区域至少比图形高6行；170列且45行以上用40×17版本，其他满足空间条件的宽屏用26×11。位置在真实空闲区域中居中，不照搬Codex的60×21舞台尺寸。

最终收尾还保持三条布局约束：消息视口高度扣除实际启动身份块的行数，不能沿用正常两行会话头部的预算而藏掉长通知尾部；长模型名先给完整的有效推理设置预留宽度；英文窄屏的审批策略和执行范围需要时分两行，极短窗口由服务方行让位，避免截掉权限边界。相关单元回归由主任务统一验证；下述PTY报告与构建摘要以最终刷新后的工件为准。

本地测试模型不包含外部账户计费信息，界面因此只显示真实API接入，没有伪造订阅方案。90项验证不代表付费服务、SSH/tmux、原生Terminal.app窗口或桌面安装包已经验证。

## 后续修订：左对齐与移除中央背景图

用户明确要求移除中央图标背景。实现删除中央水印及其大图数据，左上compact/tight品牌标识与窄屏文字身份继续保留。此前带水印的真实帧按原目录冻结，不覆盖成新设计。

帮助大标题、章节、`/new`等命令、Enter/Esc/Ctrl等按键说明，以及模式切换通知，全部从物理列1开始（外层统一保留1格gutter）；不再给帮助/通知容器或帮助源文字额外叠加2格缩进。命令与描述之间用于表内排版的空格保留。

本次独立工件目录改为 `apps/tui/generated/visual-refinement/2026-11-06-alignment/` 与 `apps/tui/generated/startup-identity/2026-11-06-alignment/`，包含冻结before与新after。PTY脚本改为断言宽屏正文没有中央大图，并增加`/help`、`/vibe`的实际cell列坐标和90×30、80×24、40×14图像；其余行为验证继续保留。

本次最终验证：

- 主任务13个测试文件，**142/142项通过**；删除的水印专用用例不再计数。
- `type-check:tui`通过。
- 定向`oxlint`退出0；`screenPresentation.ts:32`原有ANSI控制字符正则仍有1条warning，本轮未修改该行，不将结果写成“零警告”。
- 实际构建后运行PTY，**105/105项通过**；帮助标题、章节、命令和Enter/Esc/Ctrl等说明，以及三种尺寸下的模式通知，实收cell都从物理列1开始。
- `dist/cli.mjs`、实际本机`~/.local/bin/fluxagent`入口与新报告的SHA-256一致：`5c247495cbaa5c79f0023e8df80fa878fd90a31d233f7bfa665e5e592c43e31b`。

已独立打开并目视`matrix-help-left-90x30.light.png`、`matrix-notice-vibe-left-90x30.dark.png`及`startup-213x51.dark.png`：帮助与通知起点统一，描述列内部间距保留，213列正文中心完全没有图标或水印；左上紧凑标识和真实会话信息仍存在。新图集只写入`2026-11-06-alignment`目录，原日期的before/after证据没有覆盖。
