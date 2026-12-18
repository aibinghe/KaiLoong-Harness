# FluxAgent 产品账号

official 版本的云身份由独立的私有 FluxAgent Cloud 账号服务维护，本仓库只包含桌面客户端一侧。community 版本直接进入工作台，提供自定义 API 连接。邮箱注册需要验证邮件；邮箱密码登录和 GitHub OAuth 登录由独立账号服务处理。桌面账号页面保留名称、头像和本机工作足迹，增加注册、重置密码、关联 GitHub、退出本机和退出所有设备。原安装级昵称身份存储及对应 IPC 已移除，不读取或迁移旧身份文件。

## 职责

| 层 | 所有权 |
| --- | --- |
| FluxAgent Cloud（私有后端，不在本仓库） | 云用户、邮箱验证、密码哈希、GitHub 身份、会话撤销、积分和模型倍率数据 |
| `apps/desktop/accountClient.ts` | HTTPS、刷新轮换、本地权限受限文件保存、桌面浏览器登录证明与 GitHub 关联证明 |
| Electron main / preload | 受信任 IPC、系统浏览器授权、头像选择和裁剪 |
| `renderer/userProfile.ts` | 欢迎页、账号资料、错误提示、浏览器授权等待和取消；不接触密码或会话密钥 |
| KaiLoongOs profiles / desktop activity | 本地资料隔离与本机活动记录，不作为云身份或计费依据 |

登录不会上传项目、会话、附件或模型提供商密钥。切换账号不会删除本地工作资料。本机工作足迹按云用户 UUID 保存；未登录的本机足迹独立保存，不作为服务端积分账本。

## 桌面未登录入口

官方版启动时读取云账号状态。欢迎页与工作台使用同一个窗口（默认 1480 × 940，最小 1120 × 720，可缩放、最大化和全屏）；未登录时欢迎页铺满窗口并隐藏、禁用工作台。启动、个人资料页或个人菜单退出登录进入欢迎页时都不改变窗口尺寸，只把原生窗口背景色同步为当前主题（`desktop:window-theme`）。登录和注册打开 `https://app.starwardcn.com/fluxagent-account/login` 与 `/register`；邮箱和 GitHub 均在浏览器中完成。等待期间可重新打开页面；Escape 或「取消」结束等待，仍保留欢迎页。登录成功或读取到有效会话后进入工作台，退出登录后回到欢迎页。本地资料仍保留。

这是一层桌面交互入口，不代替服务端鉴权，也不声称阻止所有本地运行时 IPC。欢迎页是静止的模糊色场（深色主题为深蓝，浅色主题为浅蓝灰）上居中的一张卡片：应用图标方块、「欢迎来到 FluxAgent」、一句说明，以及上下排列、等宽的「在浏览器中登录」（主按钮）与「创建账号」两个按钮；窗口底部用小字说明工作区、会话与任务记录保存在本机。色场不动画，也没有插画或吉祥物。等待浏览器时两个按钮换成状态行与「重新打开页面 · 取消」，错误提示行始终预留高度，卡片在各状态下位置和尺寸不变。卡片与按钮圆角跟随外观中的直角 / 圆角设置，文字与按钮颜色使用工作台主题令牌。macOS 保留系统窗口按钮，顶部条带可拖动窗口。

## 安全规则

以下服务端规则是桌面客户端依赖的接口行为，由私有后端实现与测试；客户端规则由本仓库实现。

- 用户 UUID、唯一归一化邮箱；名称和头像由服务端校验。密码至少 12 字符，使用随机盐和 scrypt。
- 服务端仅保存会话 token 和验证码的摘要。验证码 10 分钟有效、一次使用、最多 5 次错误尝试。
- Access token 30 分钟，设备会话固定 30 天到期。Refresh token 单次轮换；重放撤销整个设备会话。重置密码与退出所有设备撤销全部会话。
- 密码重置期间正在执行的旧密码验证不能再发放会话。GitHub 外部请求返回后重新检查有效期。
- GitHub 使用 S256 PKCE、随机 state，桌面另有独立 verifier 绑定单次领取；GitHub access token 不持久化。
- 仅接受 GitHub 已验证邮箱；同邮箱不会自动合并。先邮箱登录，再明确关联 GitHub，发起关联的设备会话必须仍有效。
- 登录会话直接保存到 `userData/account/session.json`，目录权限 0700，文件权限 0600，原子替换写入。不调用系统钥匙串，也不读取旧的 `session.enc`；旧开发登录状态需要重新登录。IPC 不返回 token、密码或 OAuth secret。
- 资料页先显示本地身份、头像、登录方式和上次余额，后台刷新服务端身份与余额；当前进程保留活动数据。打开页面不清空缓存，不等待网络验证，不显示整页读取占位框。服务器余额与授权仍以实际服务端请求为准。
- 桌面仅连接 HTTPS，测试可用 loopback HTTP。设备 API 拒绝浏览器 Origin。正式网页使用同源 `/web/*` 操作、HttpOnly / Secure / SameSite=Lax cookie、Origin 精确校验与 CSRF token，不开放 CORS；仅监听 loopback 并通过既有 HTTPS 代理暴露。
- 验证码、登录、全局请求有进程内限流；重启会重置计数。多实例扩展前需提供共享限流和会话协调。

浏览器会话保存在服务端，网页不领取设备 access / refresh token。桌面发起 10 分钟有效的一次性请求，独立 verifier 只留在主进程；网页登录后需确认“登录桌面客户端”，桌面凭 verifier 单次领取并保存到本地会话文件。取消等待中的领取会撤销已发出的孤立设备会话。密码重置、退出所有设备同时清除网页会话和已批准未领取的请求。

## 接口

官方账号服务地址为 `https://app.starwardcn.com/fluxagent-account`。开发时可设置 `FLUXAGENT_ACCOUNT_URL` 指向 loopback 地址上的兼容服务。

| 方法与路径 | 用途 |
| --- | --- |
| `GET /login`、`/register`、`/reset` | 正式账号网页 |
| `GET /web/state`、`POST /web/*` | 同源浏览器状态、认证、确认及退出 |
| `POST /v1/auth/desktop/start`、`/v1/auth/desktop/poll` | 创建浏览器登录请求 / PKCE 单次领取 |
| `GET /health`、`GET /v1/auth/options` | 服务检查、配置的登录方式；不代表邮件送达 |
| `POST /v1/auth/email/code` | 注册 / 重置验证码；响应不暴露邮箱是否存在 |
| `POST /v1/auth/email/register`、`/v1/auth/email/login` | 验证注册 / 密码登录 |
| `POST /v1/auth/email/reset` | 新密码与全部会话撤销 |
| `POST /v1/auth/refresh`、`/v1/auth/logout` | 单次刷新轮换 / 设备退出 |
| `POST /v1/auth/github/start`、`/v1/auth/github/poll` | 桌面授权 / 单次完成领取 |
| `GET /v1/auth/github/callback` | GitHub 服务端回调 |
| `GET /v1/account`、`PATCH /v1/account` | 账号积分读取、名称 / 头像修改 |
| `POST /v1/account/signout-all` | 撤销所有设备 |

## 积分显示

积分、套餐、计价和限额由账号服务决定，桌面只展示 `GET /v1/account` 返回并通过校验的 `credits` 字段，不在本地计算或预扣积分。字段与拒绝提示见[桌面模型提供方式](desktop-managed-models.md)。网页账号中心（概览、资料、会话、用量、安全、订阅）由账号服务提供，桌面通过 `desktop:account-page` 在系统浏览器打开。

## 测试

客户端账号契约测试、隐藏资料验收与渲染冒烟脚本需要真实账号服务，因此随私有后端维护，在 FluxAgent Cloud 的 `integration/` 中针对同级的本仓库客户端源码运行。本仓库的公开测试不导入后端实现。
