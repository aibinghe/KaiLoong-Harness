import { getLocale, t, type MessageKey } from '@fluxagent/i18n'

export const SETTINGS_SECTIONS = [
  { id: 'account', label: t('settings.section.account'), group: t('settings.group.personal'), icon: 'user' },
  { id: 'general', label: t('settings.section.general'), group: t('settings.group.personal'), icon: 'settings' },
  { id: 'appearance', label: t('settings.section.appearance'), group: t('settings.group.personal'), icon: 'appearance' },
  { id: 'personalization', label: t('settings.section.personalization'), group: t('settings.group.personal'), icon: 'personalization' },
  { id: 'models', label: t('settings.section.models'), group: t('settings.group.agent'), icon: 'model' },
  { id: 'permissions', label: t('settings.section.permissions'), group: t('settings.group.agent'), icon: 'shield' },
  { id: 'memory', label: t('settings.section.memory'), group: t('settings.group.agent'), icon: 'memory' },
  { id: 'extensions', label: t('settings.section.extensions'), group: t('settings.group.connections'), icon: 'plugin' },
  { id: 'computer', label: t('settings.section.computer'), group: t('settings.group.connections'), icon: 'computer' },
  { id: 'remote', label: t('settings.section.remote'), group: t('settings.group.connections'), icon: 'phone' },
  { id: 'shortcuts', label: t('settings.section.shortcuts'), group: t('settings.group.application'), icon: 'keyboard' },
  { id: 'about', label: t('settings.section.about'), group: t('settings.group.application'), icon: 'info' },
] as const
export type SettingsSection = typeof SETTINGS_SECTIONS[number]['id']

export const SETTINGS_DESCRIPTIONS: Record<SettingsSection, string> = {
  account: t('settings.description.account'),
  general: t('settings.description.general'),
  appearance: t('settings.description.appearance'),
  personalization: t('settings.description.personalization'),
  models: t('settings.description.models'),
  permissions: t('settings.description.permissions'),
  memory: t('settings.description.memory'),
  extensions: t('settings.description.extensions'),
  computer: t('settings.description.computer'),
  remote: t('settings.description.remote'),
  shortcuts: t('settings.description.shortcuts'),
  about: t('settings.description.about'),
}


const items: [SettingsSection, string, string, string][] = [
  ['account', 'identity', 'settings.item.identity', '个人资料 邮箱 登录方式 GitHub 账号 profile name email sign in'],
  ['account', 'security', 'settings.item.security', '重置密码 退出登录 退出所有设备 security password sign out devices'],
  ['account', 'activity', 'settings.item.activity', '活跃 热力图 年份 用量 activity history usage'],
  ['general', 'closeWindowBehavior', 'settings.item.closeWindow', '后台 保持运行 退出应用 close window background quit'],
  ['general', 'completionSound', 'settings.item.completionSound', '声音 通知 提醒 sound notification alert'],
  ['general', 'interfaceLanguage', 'language.interface', '界面语言 中文 简体中文 英文 English system language'],
  ['appearance', 'theme', 'settings.theme', '浅色 深色 跟随系统 theme light dark system'],
  ['appearance', 'accent', 'settings.accent', '颜色 主题色 石墨 暖石 钴蓝 翠绿 color accent graphite stone cobalt emerald'],
  ['appearance', 'cornerStyle', 'settings.cornerStyle', '紧凑 标准 圆角 弧度 全局 面板 按钮 shape compact standard rounded panels buttons'],
  ['appearance', 'font', 'settings.font', '系统无衬线 人文衬线 开发者等宽 苹方 宋体 等宽 SF Pro JetBrains Mono serif sans mono font'],
  ['appearance', 'textSize', 'settings.textSize', '字体 阅读 大 小 text size font small large'],
  ['appearance', 'contentWidth', 'settings.contentWidth', '宽 标准 阅读 输入框 width wide standard'],
  ['personalization', 'aiOutputLanguage', 'settings.outputLanguage', '中文 英文 日语 韩语 自定义 response language Chinese English Japanese Korean custom'],
  ['personalization', 'instructions', 'settings.globalInstructions', '偏好 习惯 风格 提示词 instructions preferences style'],
  ['models', 'model', 'settings.defaultModel', '默认模型 模型选择 推理 default model selection reasoning'],
  ['models', 'apiConnections', 'apiConnections.title', '自定义 API 连接 供应商 接口地址 密钥 API Key Base URL OpenAI Anthropic Responses custom provider connection'],
  ['permissions', 'approvalPolicy', 'settings.approvalMode', '每次批准 自主模式 完全访问 权限 approval autonomous full access'],
  ['permissions', 'capabilityProfile', 'settings.executionEnvironment', '工作区 主机 沙箱 隔离 workspace host sandbox isolated'],
  ['permissions', 'sandboxEnabled', 'settings.sandboxSection', '系统沙盒 内核沙盒 Seatbelt bwrap 网络隔离 域名白名单 OS kernel sandbox network allowlist'],
  ['permissions', 'gitEnabled', 'settings.gitIntegration', '分支 差异 提交 branch diff commit'],
  ['memory', 'memories', 'settings.item.memories', '搜索 添加 置顶 移除 项目 全局 search add pin remove project global'],
  ['extensions', 'skills', 'settings.item.skills', '扩展 插件 本地 导入 extension plugin local import'],
  ['extensions', 'mcp', 'settings.item.mcp', '工具 服务器 重新连接 状态 tools server reconnect status'],
  ['computer', 'computerPermissions', 'settings.item.computerPermissions', '屏幕录制 辅助功能 输入控制 授权 screen capture accessibility input control permission'],
  ['remote', 'remoteEnabled', 'settings.section.remote', '手机 远程 二维码 配对 设备 phone remote QR pair device'],
  ['shortcuts', 'keys', 'settings.item.shortcuts', '键盘 设置 命令面板 终端 keyboard commands terminal'],
  ['about', 'version', 'settings.item.version', '关于 官网 反馈 更新 about website feedback update'],
]

export function searchSettings(query: string, hasAccount = true) {
  const normalize = (value: string) => value.toLocaleLowerCase(getLocale())
  const terms = normalize(query.trim()).split(/\s+/).filter(Boolean)
  if (!terms.length) return []
  return items.filter(([section, , titleKey, keywords]) => {
    if (section === 'account' && !hasAccount) return false
    const title = t(titleKey as MessageKey)
    const label = SETTINGS_SECTIONS.find(item => item.id === section)!.label
    const haystack = normalize(`${title} ${keywords} ${label}`)
    return terms.every(term => haystack.includes(term))
  }).map(([section, target, titleKey]) => ({ section, target, title: t(titleKey as MessageKey), label: SETTINGS_SECTIONS.find(item => item.id === section)!.label }))
}
