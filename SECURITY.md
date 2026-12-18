# Security policy

## Reporting a vulnerability

Report vulnerabilities through [GitHub private vulnerability reporting](https://github.com/aibinghe/KaiLoong-Harness/security/advisories/new). Do not include exploit details, credentials, personal data or private conversations in public issues or pull requests.

Include the affected commit or version, operating system, reproduction steps using synthetic data, impact and any proposed fix. Remove tokens, account identifiers and private filesystem paths from logs. A minimal reproduction is more useful than a full user profile or database.

The maintainer will assess the report and coordinate a fix and disclosure with the reporter. Response and release timing depend on severity and maintainer availability; there is no guaranteed service-level agreement.

## Supported versions

FluxAgent is in active development before its first formal release. Security fixes target the current `main` branch. Historical development snapshots do not receive separate backports. Source fixes, platform packages and hosted services can have different deployment times; each must be verified separately.

KaiLoongOs is an independent MIT-licensed kernel. If the issue is in the kernel, identify the KaiLoongOs revision as well as the FluxAgent revision so the maintainers can coordinate across repositories.

## 安全漏洞报告

请通过 [GitHub 私密漏洞报告](https://github.com/aibinghe/KaiLoong-Harness/security/advisories/new) 提交漏洞，不要在公开 Issue 或 PR 中披露利用细节、凭据、个人资料或私密会话。

请提供受影响的提交或版本、操作系统、使用合成数据的复现步骤、影响与修复建议。日志应移除 token、账号标识和私有文件路径，不要上传完整用户资料或数据库。当前安全修复面向 `main`，历史开发快照不单独回补；源码、各平台安装包与托管服务分别核验。
