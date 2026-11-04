# FluxAgent 当前开发格式

产品尚未正式上线，只维护当前接口和数据结构。开发阶段直接更新数据和测试样本，不提供旧版迁移器、别名、回退或双写。

- 应用、Electron Helper 与 Keychain 启动身份：FluxAgent。
- 桌面 bundle ID：dev.fluxagent.desktop。
- 配置根：~/.fluxagent；Electron 数据根：系统 Application Support/FluxAgent。
- 环境变量：FLUXAGENT_*；桌面 bridge：window.fluxAgentDesktop。
- 媒体协议：fluxagent-media；资料扩展名：.fluxagent-profile。
- 资料仅导入导出当前会话事实事件；凭据单独保存于当前受保护容器。
- 代理对外身份为 FluxAgent；FluxOs 仅作为内核名称。
- 子代理仅使用命名子代理会话与当前消息收件箱格式，不保留 runSubAgent 旧执行器。
- 插件宿主版本声明：engines.fluxagent。

模型接口适配、当前事务恢复和第三方许可证不属于旧数据兼容机制。正式上线后，依据用户要求另行制定版本策略。
