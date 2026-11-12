import { execFileSync } from 'node:child_process'

export type Locale = 'zh-CN' | 'en'

const zh = {
  'identity.approval.ask': '逐项确认',
  'identity.approval.agent': '智能确认',
  'identity.approval.full': '完全放行',
  'identity.access.readOnly': '只读',
  'identity.access.workspace': '工作区写入',
  'identity.access.full': '完整访问',
  'identity.provider.custom': '自定义服务',
  'identity.reasoning.off': '推理关闭',
  'identity.reasoning.on': '推理已开启',
  'identity.reasoning.effort': '推理 {effort}',
  'identity.effort.minimal': '极低',
  'identity.effort.low': '低',
  'identity.effort.medium': '中',
  'identity.effort.high': '高',
  'identity.effort.xhigh': '很高',
  'identity.effort.max': '最高',
  'app.help': `命令
/new              新建会话
/resume           打开历史会话列表
/rename <标题>    重命名当前会话
/plan  /vibe      切换规划 / 执行模式
/help             显示帮助
/exit             退出

按键
Enter 发送 · Ctrl+J 或行尾 \\ 换行 · ↑↓ 输入历史
Esc 停止当前任务 · Ctrl+C 停止 / 清空 / 连按两次退出 · Ctrl+D 退出
Ctrl+O 展开 / 收起工具输出 · Ctrl+T 展开 / 收起思考内容
PageUp / PageDown 或鼠标滚轮浏览 · Ctrl+End 回到最新
Alt+↑↓ 选择工具 / 思考 · 点击标题展开 / 收起
Ctrl+PageUp / PageDown 浏览审批详情 · Shift+拖动选择文本`,
  'status.help': '/help',
  'status.mode.vibe': '执行',
  'status.mode.plan': '规划',
  'status.noModel': '未配置模型',
  'status.ctx': 'ctx {percent}%',
  'run.working': '处理中…',
  'run.waiting': '等待你的回复',
  'run.stopHint': 'Esc 停止',
  'run.queued': '已加入队列，当前任务结束后发送',
  'run.steered': '已发送给正在进行的任务',
  'run.stopped': '已停止',
  'run.failed': '任务失败：{message}',
  'thinking.active': '思考中… ({seconds}s · Ctrl+T 展开)',
  'thinking.done': '已思考 {seconds}s',
  'thinking.none': '本次会话还没有思考内容',
  'tool.expandHint': 'Ctrl+O 展开输出',
  'tool.noOutput': '还没有可展开的工具输出',
  'tool.outputTitle': '{tool} 的完整输出',
  'approval.title': '需要你的批准',
  'approval.expired': '这个请求已结束，请等待当前任务更新',
  'approval.resize': '窗口太小，请放大后查看并确认请求',
  'approval.more': '… 还有 {count} 行详情 · Ctrl+PageUp / PageDown 浏览',
  'approval.detailsKeys': '↑↓ 选择 · Enter 确认 · Ctrl+PageUp / PageDown 查看命令',
  'approval.detailsKeysCompact': '↑↓ · Enter · Ctrl+PgDn 详情',
  'approval.allowOnce': '允许一次',
  'approval.allowRun': '本轮任务内允许',
  'approval.allowSession': '本会话始终允许',
  'approval.deny': '拒绝，并告诉 FluxAgent…',
  'approval.denyReason': '告诉 FluxAgent 原因（Enter 发送，Esc 返回）',
  'approval.queued': '还有 {count} 个请求等待处理',
  'approval.hint': '↑↓ 选择 · Enter 确认 · 数字键直接选择',
  'approval.hintCompact': '↑↓ 选择 · Enter 确认 · Esc 返回',
  'approval.cwd': '目录',
  'question.title': 'FluxAgent 想问你',
  'question.inputHint': '输入回答后按 Enter',
  'input.placeholder': '输入问题开始…',
  'input.locked': '请先处理上面的请求',
  'input.exitAgain': '再按一次 Ctrl+C 退出',
  'input.sendKeys': 'Enter 发送',
  'input.answerKeys': 'Enter 确认 · Esc 返回',
  'approval.reasonPlaceholder': '输入原因（可留空）',
  'input.keys': 'Enter 发送 · Ctrl+J 换行 · Ctrl+O 展开 / 收起 · /help',
  'viewport.follow': '↓ 还有 {count} 行 · Ctrl+End 回到最新 · Esc 返回',
  'viewport.followCompact': '↓ {count} 行 · Ctrl+End 回到最新',
  'resume.title': '历史会话',
  'resume.empty': '这个目录还没有历史会话',
  'resume.hint': '↑↓ 选择 · Enter 打开 · r 重命名 · d 删除 · / 搜索 · Esc 关闭',
  'resume.search': '搜索：',
  'resume.rename': '新标题（Enter 保存，Esc 取消）：',
  'resume.deleteConfirm': '删除「{title}」？按 y 确认，其他键取消',
  'resume.deleteKeys': 'y 删除 · Esc 返回',
  'resume.turns': '{count} 条',
  'resume.untitled': '未命名会话',
  'conversation.new': '已新建会话',
  'conversation.switched': '已打开：{title}',
  'conversation.renamed': '已重命名为：{title}',
  'conversation.deleted': '已删除：{title}',
  'conversation.busy': '当前任务还在进行，先按 Esc 停止再切换会话',
  'conversation.current': '不能删除正在使用的会话',
  'conversation.renameUsage': '用法：/rename <标题>',
  'conversation.notFound': '没有找到上一次的会话，已新建会话',
  'command.unknown': '未知命令：{name}，输入 /help 查看命令',
  'command.new': '新建会话',
  'command.resume': '打开历史会话',
  'command.rename': '重命名当前会话',
  'command.plan': '切换到规划模式',
  'command.vibe': '切换到执行模式',
  'command.help': '显示帮助',
  'command.exit': '退出',
  'mode.changed': '已切换到{mode}模式',
  'setup.title': '配置模型服务',
  'setup.intro': 'FluxAgent 社区版使用你自己的 API。密钥只保存在本机，只发送到你填写的服务地址。',
  'setup.provider': '选择服务商',
  'setup.baseUrl': '服务地址（含版本路径，例如 https://api.example.com/v1）',
  'setup.apiKey': 'API Key',
  'setup.model': '模型',
  'setup.modelManual': '手动输入模型 ID…',
  'setup.modelInput': '输入服务商提供的准确模型 ID',
  'setup.discovering': '正在获取可用模型…',
  'setup.discoverFailed': '获取模型列表失败：{message}',
  'setup.saving': '正在保存…',
  'setup.hint': 'Enter 下一步 · Esc 上一步 · Ctrl+C 退出',
  'setup.required': '这一项不能为空',
  'setup.invalidUrl': '请输入不含账号、查询参数或片段的 HTTP/HTTPS 地址',
  'error.prefix': '错误：{message}',
  'error.persistence': '会话暂时无法保存：{message}',
  'error.notTty': 'FluxAgent 终端版需要在交互式终端中运行。',
  'cli.usage': `用法：fluxagent [选项]

选项
  -c, --continue    接着当前目录最近的会话
  -r, --resume      打开历史会话列表
  -h, --help        显示帮助
  -v, --version     显示版本`,
  'cli.unknownOption': '未知选项：{option}',
} as const

export type MessageKey = keyof typeof zh

const en: Record<MessageKey, string> = {
  'identity.approval.ask': 'Confirm each action',
  'identity.approval.agent': 'Agent approval',
  'identity.approval.full': 'Full auto',
  'identity.access.readOnly': 'read-only',
  'identity.access.workspace': 'workspace write',
  'identity.access.full': 'full access',
  'identity.provider.custom': 'Custom service',
  'identity.reasoning.off': 'Reasoning off',
  'identity.reasoning.on': 'Reasoning on',
  'identity.reasoning.effort': 'Reasoning {effort}',
  'identity.effort.minimal': 'minimal',
  'identity.effort.low': 'low',
  'identity.effort.medium': 'medium',
  'identity.effort.high': 'high',
  'identity.effort.xhigh': 'xhigh',
  'identity.effort.max': 'max',
  'app.help': `Commands
/new              Start a new conversation
/resume           Open conversation history
/rename <title>   Rename the current conversation
/plan  /vibe      Switch to planning / execution mode
/help             Show help
/exit             Quit

Keys
Enter send · Ctrl+J or a trailing \\ for a new line · ↑↓ input history
Esc stop the task · Ctrl+C stop / clear / press twice to quit · Ctrl+D quit
Ctrl+O toggle tool output · Ctrl+T toggle thinking
PageUp / PageDown or mouse wheel to browse · Ctrl+End follow latest
Alt+↑↓ select tool / thinking · click a heading to toggle
Ctrl+PageUp / PageDown browse approval details · Shift+drag select text`,
  'status.help': '/help',
  'status.mode.vibe': 'execute',
  'status.mode.plan': 'plan',
  'status.noModel': 'no model',
  'status.ctx': 'ctx {percent}%',
  'run.working': 'Working…',
  'run.waiting': 'Waiting for your answer',
  'run.stopHint': 'Esc to stop',
  'run.queued': 'Queued; it will be sent when the current task finishes',
  'run.steered': 'Sent to the running task',
  'run.stopped': 'Stopped',
  'run.failed': 'Task failed: {message}',
  'thinking.active': 'Thinking… ({seconds}s · Ctrl+T to expand)',
  'thinking.done': 'Thought for {seconds}s',
  'thinking.none': 'No thinking content in this conversation yet',
  'tool.expandHint': 'Ctrl+O to expand output',
  'tool.noOutput': 'No tool output to expand yet',
  'tool.outputTitle': 'Full output of {tool}',
  'approval.title': 'Needs your approval',
  'approval.expired': 'This request has ended. Wait for the current task to update',
  'approval.resize': 'Enlarge the terminal to review and confirm this request',
  'approval.more': '… {count} more detail lines · Ctrl+PageUp / PageDown to browse',
  'approval.detailsKeys': '↑↓ select · Enter confirm · Ctrl+PageUp / PageDown view command',
  'approval.detailsKeysCompact': '↑↓ · Enter · Ctrl+PgDn details',
  'approval.allowOnce': 'Allow once',
  'approval.allowRun': 'Allow for this task',
  'approval.allowSession': 'Always allow in this conversation',
  'approval.deny': 'Deny and tell FluxAgent…',
  'approval.denyReason': 'Tell FluxAgent why (Enter to send, Esc to go back)',
  'approval.queued': '{count} more requests waiting',
  'approval.hint': '↑↓ select · Enter confirm · number keys select directly',
  'approval.hintCompact': '↑↓ select · Enter confirm · Esc back',
  'approval.cwd': 'directory',
  'question.title': 'FluxAgent asks',
  'question.inputHint': 'Type an answer and press Enter',
  'input.placeholder': 'Ask anything…',
  'input.locked': 'Answer the request above first',
  'input.exitAgain': 'Press Ctrl+C again to quit',
  'input.sendKeys': 'Enter send',
  'input.answerKeys': 'Enter confirm · Esc back',
  'approval.reasonPlaceholder': 'Reason (optional)',
  'input.keys': 'Enter send · Ctrl+J new line · Ctrl+O expand / collapse · /help',
  'viewport.follow': '↓ {count} more lines · Ctrl+End follow latest · Esc return',
  'viewport.followCompact': '↓ {count} lines · Ctrl+End latest',
  'resume.title': 'Conversations',
  'resume.empty': 'No conversations in this directory yet',
  'resume.hint': '↑↓ select · Enter open · r rename · d delete · / search · Esc close',
  'resume.search': 'Search: ',
  'resume.rename': 'New title (Enter save, Esc cancel): ',
  'resume.deleteConfirm': 'Delete “{title}”? Press y to confirm, any other key to cancel',
  'resume.deleteKeys': 'y delete · Esc back',
  'resume.turns': '{count} msgs',
  'resume.untitled': 'Untitled conversation',
  'conversation.new': 'Started a new conversation',
  'conversation.switched': 'Opened: {title}',
  'conversation.renamed': 'Renamed to: {title}',
  'conversation.deleted': 'Deleted: {title}',
  'conversation.busy': 'A task is still running. Press Esc to stop it before switching',
  'conversation.current': 'The active conversation cannot be deleted',
  'conversation.renameUsage': 'Usage: /rename <title>',
  'conversation.notFound': 'No previous conversation found; started a new one',
  'command.unknown': 'Unknown command: {name}. Type /help for commands',
  'command.new': 'Start a new conversation',
  'command.resume': 'Open conversation history',
  'command.rename': 'Rename the current conversation',
  'command.plan': 'Switch to planning mode',
  'command.vibe': 'Switch to execution mode',
  'command.help': 'Show help',
  'command.exit': 'Quit',
  'mode.changed': 'Switched to {mode} mode',
  'setup.title': 'Configure a model service',
  'setup.intro': 'FluxAgent Community uses your own API. The key stays on this machine and is only sent to the address you enter.',
  'setup.provider': 'Choose a provider',
  'setup.baseUrl': 'Base URL including the version path, e.g. https://api.example.com/v1',
  'setup.apiKey': 'API key',
  'setup.model': 'Model',
  'setup.modelManual': 'Enter a model ID manually…',
  'setup.modelInput': 'Enter the exact model ID from your provider',
  'setup.discovering': 'Fetching available models…',
  'setup.discoverFailed': 'Could not fetch models: {message}',
  'setup.saving': 'Saving…',
  'setup.hint': 'Enter next · Esc back · Ctrl+C quit',
  'setup.required': 'This field is required',
  'setup.invalidUrl': 'Enter an HTTP or HTTPS URL without credentials, query parameters, or fragments',
  'error.prefix': 'Error: {message}',
  'error.persistence': 'The conversation cannot be saved right now: {message}',
  'error.notTty': 'The FluxAgent terminal client must run in an interactive terminal.',
  'cli.usage': `Usage: fluxagent [options]

Options
  -c, --continue    Continue the latest conversation in this directory
  -r, --resume      Open conversation history
  -h, --help        Show help
  -v, --version     Show version`,
  'cli.unknownOption': 'Unknown option: {option}',
}

function macOSLanguage(): string {
  if (process.platform !== 'darwin') return ''
  try {
    const output = execFileSync('defaults', ['read', '-g', 'AppleLanguages'], { encoding: 'utf8', timeout: 500, stdio: ['ignore', 'pipe', 'ignore'] })
    return /"?([A-Za-z]{2,3}(?:[-_][A-Za-z0-9]+)*)"?/.exec(output.replace(/[()\s,]/g, ' '))?.[1] ?? ''
  } catch {
    return ''
  }
}

/** FLUXAGENT_LANG, then a real POSIX locale, then the macOS interface language. `C`/`POSIX` carry no language. */
export function detectLocale(env: NodeJS.ProcessEnv = process.env, systemLanguage: () => string = macOSLanguage): Locale {
  const posix = [env.LC_ALL, env.LC_MESSAGES, env.LANG].find(value => value && !/^(?:C|POSIX)(?:[.@]|$)/i.test(value))
  const value = env.FLUXAGENT_LANG || posix || systemLanguage()
  if (!value) return 'zh-CN'
  return /^zh/i.test(value) ? 'zh-CN' : 'en'
}

let activeLocale: Locale = detectLocale()

export function getLocale(): Locale {
  return activeLocale
}

export function setLocale(locale: Locale): void {
  activeLocale = locale
}

export function t(key: MessageKey, values: Record<string, string | number> = {}): string {
  const template: string = activeLocale === 'zh-CN' ? zh[key] : en[key]
  return template.replace(/\{(\w+)\}/g, (match, name: string) => (name in values ? String(values[name]) : match))
}
