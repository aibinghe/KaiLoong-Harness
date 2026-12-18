# KaiLoongOs / FluxAgent 迁移交付记录

仓库拆分实施日期：2026-10-03。Apache-2.0 开源转换日期：2026-10-30。本页描述当前结构；历史评审和验收证据中的提交不改写。

## 已落地结构

| 范围 | 独立目录 | 仓库 | 发布政策 |
| --- | --- | --- | --- |
| 内核 | 工作区下 `KaiLoongOs/` | https://github.com/aibinghe/KaiLoongOs | PUBLIC，MIT，`@kailoongos/*` |
| 终端智能体 | 同级 `FluxAgent-TUI/` | https://github.com/aibinghe/KaiLoong-Harness-TUI | PUBLIC，Apache-2.0，独立 TUI/CLI 仓库 |
| 桌面产品 | 同级 `FluxAgent/` | https://github.com/aibinghe/KaiLoong-Harness | PRIVATE，Apache-2.0，产品 npm workspace 保留防误发布标记 |

源码入口为 `FluxAgent/`。产品保留原 Git 历史和既有未提交改动；内核建立全新的独立 Git 仓库，未携带产品历史、应用源码或用户资料。

内核包含 contracts、platform、models、tools、extensions、agent-runtime、conversations、profiles、presentation 九个包。产品包含 workbench、renderer、remote-protocol、i18n 和应用层。产品中已删除重复内核源码，统一消费相邻 KaiLoongOs 的声明导出。

产品根 `package.json` 的 `kaiLoongOsVersion` 当前为 `1.0.1`；`kaiLoongOsRevision` 当前固定为 `42b9a9eca75bc8e2cc155ee563577ff8ff08ee57`。CI 从同一份 manifest 读取内核提交。桌面交互合同和任务流投影由产品的 `@fluxagent/presentation` 维护，资料包由产品工作台维护。两套依赖锁文件独立维护。发布边界检查阻止内核依赖产品、内核重复维护或产品包意外发布到 npm。产品 manifest 的 `private: true` 是 npm 防误发布设置，不表示仓库或源码许可为私有。

本地 file 依赖构建的是当前相邻工作树；双仓工作树干净时，开发构建与上述固定 revision 一致。后续发布需要独立保存源码摘要与产物对应关系。

## 当前开发模式

产品尚未正式上线，品牌与数据格式直接升级。旧路径别名、agent-core 门面、环境变量翻译、旧桌面 bridge、旧媒体协议、旧资料包导入、资料与工作区迁移器和旧子代理执行回退已删除。应用内部启动身份与 Electron Helper 都使用 FluxAgent。当前契约见 [开发格式](fluxagent-current-format.md)。

FluxAgent 采用 Apache-2.0 协议，KaiLoongOs 保持独立 MIT 协议；原有 MIT 声明与第三方许可证继续遵守，参见根目录 `LICENSE`、`LICENSE.legacy-MIT` 与 `NOTICE`。开源后仍保留内核与产品的职责边界。此前兼容迁移验收记录属于历史版本，不代表当前变更的验证结果。
