# 本机 macOS 开发签名

首次在这台 Mac 上执行 `node scripts/setup-local-signing.mjs`。脚本建立固定的
`FluxAgent Local Development` 代码签名身份；私钥导入当前用户的默认钥匙串，
仅授权 `/usr/bin/codesign` 使用，临时私钥与 PKCS#12 文件随即删除。
证书仅设置用户级代码签名信任，不设置 SSL 信任。

公开证书与证书指纹保存在 `~/.config/fluxagent/signing/`，不进入仓库。
重复执行脚本复用同一张证书，不重新生成签名身份。
`package:dir` 自动读取该配置，并用同一身份签署应用、嵌套代码和原生 helper。
本地身份不存在时打包失败，不再默认使用随每次构建变化的 ad-hoc 签名。
正式发布仍要求显式提供 Apple Developer ID 与公证凭据。

模型配置与远控状态使用明文本地 JSON，不再调用 Electron Safe Storage 或系统钥匙串。
稳定签名用于维持应用与系统权限身份，不作为模型凭据存取的前提。

本机自签证书用于保持本地开发身份稳定，不提供 Developer ID 分发或公证能力。
机器上首次信任证书时，macOS 可能要求一次用户认证。

macOS SDK 26 或更新版本会为两版构建原生浅色和深色 Dock 图标。使用较旧的 SDK 打包时会包含静态 `.icns` 图标。应用运行时由 macOS 根据系统图标外观选择资源。
