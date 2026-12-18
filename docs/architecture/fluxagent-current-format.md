# FluxAgent 当前开发格式

产品尚未正式上线，只维护当前接口和数据结构。开发阶段直接更新数据和测试样本，不提供旧版迁移器、别名、回退或双写。

- 官方版应用名为 FluxAgent，ID 为 `dev.fluxagent.desktop`，配置根为 `~/.fluxagent`，Electron 数据根为系统应用数据目录下的 `FluxAgent`。
- 社区版应用名为 FluxAgent Community，ID 为 `dev.fluxagent.desktop.community`，配置根为 `~/.fluxagent-community`，Electron 数据根为系统应用数据目录下的 `FluxAgent Community`。
- 桌面主进程读取构建写入的 `generated/edition.json`。应用标识、打包参数与功能装配由同一版本定义控制。
- 环境变量：FLUXAGENT_*；桌面 bridge：window.fluxAgentDesktop。
- 媒体协议：fluxagent-media；资料扩展名：.fluxagent-profile。
- 资料仅导入导出当前会话事实事件；凭据单独保存于当前受保护容器。
- 会话 V2 通过 `turn.context_updated` 保存用户轮次准备后的运行时上下文，重开时从同一轮次恢复。模型请求前先提交该事件，工作台消息展示使用用户正文。
- 会话 V2 的 `model.surface_updated` 保存动态上下文快照的内容、修订版、插入位置和已准备文件证据的压缩检查点 ID。压缩通过 `context.compaction_committed` 同步写入交接和快照位置，确认后切换活动窗口。改写历史时清除旧快照和准备标记。
- 代理对外身份为 FluxAgent；KaiLoongOs 仅作为内核名称。
- 子代理仅使用命名子代理会话与当前消息收件箱格式，不保留 runSubAgent 旧执行器。
- 插件宿主版本声明：engines.fluxagent。

模型接口适配、当前事务恢复和第三方许可证不属于旧数据兼容机制。正式上线后，依据用户要求另行制定版本策略。
