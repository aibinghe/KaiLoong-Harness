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
/new  /resume  /rename <标题>      会话
/model [模型]  /plan  /vibe        模型与模式
/permissions [ask|agent|full]      审批策略
/compact  /todos  /bashes  /cost   上下文 / 任务 / 后台 / 用量
/memory [内容]  /init  /mcp        项目说明 / MCP
/help  /exit                       帮助 / 退出

按键
Enter 发送 · Ctrl+J 换行 · ↑↓ 历史 · @ 文件 · ! 命令 · Ctrl+V 粘贴图片
Shift+Tab 切换审批模式 · Esc 停止 · Ctrl+C 停止 / 清空 / 连按两次退出
Ctrl+O 工具输出 · Ctrl+T 思考内容 · Alt+↑↓ 选择 · 点击标题展开 / 收起
PageUp / PageDown 或滚轮浏览 · Ctrl+End 回到最新 · Ctrl+D 退出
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
  'command.model': '切换模型或连接',
  'command.permissions': '查看或设置审批策略',
  'command.compact': '压缩较早的对话',
  'command.todos': '显示当前任务列表',
  'mode.changed': '已切换到{mode}模式',
  'command.bashes': '查看或停止后台命令',
  'command.memory': '查看项目说明，或追加一条',
  'command.init': '分析项目并生成 FLUXAGENT.md',
  'command.mcp': '查看 MCP 服务状态',
  'command.cost': '查看本会话用量',
  'help.skills': '技能命令：{commands}',
  'skill.use': '使用 {name} 技能。',
  'shell.running': '正在执行：{command}',
  'shell.busy': '任务或命令运行中，先按 Esc 停止',
  'shell.title': '! {command} · 退出码 {code}',
  'shell.killed': '! {command} · 已终止',
  'shell.hint': '! 模式 · Enter 在工作区执行，输出会附在下一条消息里',
  'shell.empty': '（无输出）',
  'memory.title': '已加载的项目说明',
  'memory.row': '{label} · {source} · {count} 条',
  'memory.none': '这个目录还没有项目说明。用 /memory <内容> 追加一条，或用 /init 生成 FLUXAGENT.md',
  'memory.saved': '已写入 {path}，下一轮生效',
  'init.prompt': '分析这个仓库，在工作区根目录创建 FLUXAGENT.md（已有就更新）。写清楚：项目用途、目录结构、构建 / 测试 / 运行命令、代码规范和容易踩的坑。只写从代码和配置里确认过的内容，保持简洁。',
  'bashes.title': '后台命令',
  'bashes.empty': '没有后台命令',
  'bashes.hint': '↑↓ 选择 · Enter 查看输出 · k 停止 · Esc 关闭',
  'bashes.output': '{command} 的输出',
  'bashes.stopped': '已停止：{command}',
  'bashes.running': '运行中',
  'bashes.finished': '已结束',
  'status.background': '{count} 个后台',
  'mcp.title': 'MCP 服务',
  'mcp.row': '{name} · {status} · {tools} 个工具',
  'mcp.none': '没有配置 MCP 服务。配置文件：{path}',
  'cost.title': '本会话用量',
  'cost.body': '模型：{model}\n输入：{input} tokens · 输出：{output} tokens\n当前上下文：{context}\n金额取决于服务商定价，FluxAgent 不估算。',
  'image.none': '剪贴板里没有图片',
  'subagent.turn': '第 {turn} 轮',
  'permission.current': '当前审批策略：{policy}。用法：/permissions ask | agent | full',
  'permission.saved': '审批策略已改为：{policy}，并保存为默认',
  'permission.fullWarning': '完全放行后，命令和文件修改都不再询问。只在可信的目录里使用。',
  'permission.invalid': '未知策略：{value}。可选 ask、agent、full',
  'compact.running': '正在压缩上下文…',
  'compact.busy': '任务运行中不能压缩，先按 Esc 停止',
  'compact.done': '已压缩上下文：ctx {before}% → {after}%',
  'compact.doneUnknown': '已压缩上下文',
  'compact.unchanged': '对话还很短，没有可压缩的内容',
  'compact.interrupted': '已停止压缩',
  'compact.failed': '压缩失败：{message}',
  'model.title': '选择模型',
  'model.filter': '筛选模型：',
  'model.connection': '连接：{name} · {model}',
  'model.newConnection': '配置新连接…',
  'model.loading': '正在获取可用模型…',
  'model.empty': '没有匹配的模型',
  'model.hint': '↑↓ 选择 · Enter 切换 · 输入文字筛选 · Esc 关闭',
  'model.current': '当前',
  'model.changed': '已切换到 {model}',
  'model.connectionChanged': '已切换到连接 {name}（{model}）',
  'model.busy': '任务运行中不能切换模型，先按 Esc 停止',
  'todos.title': '任务 {done}/{total}',
  'todos.more': '… 还有 {count} 项',
  'todos.empty': '当前没有任务列表',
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
      fluxagent -p "问题" [--output-format text|json] [--approval ask|agent|full]

选项
  -c, --continue          接着当前目录最近的会话
  -r, --resume            打开历史会话列表
  -p, --print [问题]      无交互运行一次，只输出最终回答；stdin 内容会拼在问题后
  --output-format <格式>  text（默认）或 json，仅用于 -p
  --approval <策略>       本次运行的审批策略，仅用于 -p；默认拒绝所有需要批准的操作
  -h, --help              显示帮助
  -v, --version           显示版本`,
  'cli.unknownOption': '未知选项：{option}',
  'cli.invalidValue': '{option} 的取值无效：{value}',
  'cli.printOnly': '{option} 只能和 -p 一起使用',
  'print.noPrompt': '没有提示内容：用 -p "问题" 或通过 stdin 传入',
  'print.notConfigured': '还没有配置模型。先运行 fluxagent 完成配置。',
  'print.denied': '已拒绝：{subject}（无交互模式；可用 --approval agent 或 full 放行）',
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
/new  /resume  /rename <title>     Conversations
/model [model]  /plan  /vibe       Model and mode
/permissions [ask|agent|full]      Approval policy
/compact  /todos  /bashes  /cost   Context / tasks / background / usage
/memory [note]  /init  /mcp        Project instructions / MCP
/help  /exit                       Help / quit

Keys
Enter send · Ctrl+J new line · ↑↓ history · @ file · ! shell · Ctrl+V image
Shift+Tab approval mode · Esc stop · Ctrl+C stop / clear / twice to quit
Ctrl+O tool output · Ctrl+T thinking · Alt+↑↓ select · click a heading
PageUp / PageDown or wheel to browse · Ctrl+End follow latest · Ctrl+D quit
Ctrl+PageUp / PageDown approval details · Shift+drag select text`,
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
  'command.model': 'Switch model or connection',
  'command.permissions': 'Show or set the approval policy',
  'command.compact': 'Summarize older turns',
  'command.todos': 'Show the current task list',
  'mode.changed': 'Switched to {mode} mode',
  'command.bashes': 'View or stop background commands',
  'command.memory': 'Show project instructions or add one',
  'command.init': 'Analyze the project and write FLUXAGENT.md',
  'command.mcp': 'Show MCP server status',
  'command.cost': 'Show usage for this conversation',
  'help.skills': 'Skill commands: {commands}',
  'skill.use': 'Use the {name} skill.',
  'shell.running': 'Running: {command}',
  'shell.busy': 'A task or command is running. Press Esc to stop it first',
  'shell.title': '! {command} · exit {code}',
  'shell.killed': '! {command} · terminated',
  'shell.hint': '! mode · Enter runs in the workspace; output is attached to your next message',
  'shell.empty': '(no output)',
  'memory.title': 'Loaded project instructions',
  'memory.row': '{label} · {source} · {count} entries',
  'memory.none': 'No project instructions yet. Add one with /memory <note> or generate FLUXAGENT.md with /init',
  'memory.saved': 'Saved to {path}; it applies from the next turn',
  'init.prompt': 'Analyze this repository and create FLUXAGENT.md at the workspace root (update it if it exists). Cover the purpose, layout, build / test / run commands, conventions and pitfalls. Only state what the code and configuration confirm, and keep it concise.',
  'bashes.title': 'Background commands',
  'bashes.empty': 'No background commands',
  'bashes.hint': '↑↓ select · Enter view output · k stop · Esc close',
  'bashes.output': 'Output of {command}',
  'bashes.stopped': 'Stopped: {command}',
  'bashes.running': 'running',
  'bashes.finished': 'finished',
  'status.background': '{count} background',
  'mcp.title': 'MCP servers',
  'mcp.row': '{name} · {status} · {tools} tools',
  'mcp.none': 'No MCP servers configured. Settings file: {path}',
  'cost.title': 'Usage in this conversation',
  'cost.body': 'Model: {model}\nInput: {input} tokens · Output: {output} tokens\nCurrent context: {context}\nCost depends on your provider\'s pricing; FluxAgent does not estimate it.',
  'image.none': 'No image on the clipboard',
  'subagent.turn': 'turn {turn}',
  'permission.current': 'Approval policy: {policy}. Usage: /permissions ask | agent | full',
  'permission.saved': 'Approval policy set to {policy} and saved as the default',
  'permission.fullWarning': 'Full auto runs commands and edits files without asking. Use it only in trusted directories.',
  'permission.invalid': 'Unknown policy: {value}. Choose ask, agent or full',
  'compact.running': 'Compacting context…',
  'compact.busy': 'A task is running. Press Esc to stop it before compacting',
  'compact.done': 'Context compacted: ctx {before}% → {after}%',
  'compact.doneUnknown': 'Context compacted',
  'compact.unchanged': 'The conversation is still short; nothing to compact',
  'compact.interrupted': 'Compaction stopped',
  'compact.failed': 'Compaction failed: {message}',
  'model.title': 'Choose a model',
  'model.filter': 'Filter models: ',
  'model.connection': 'Connection: {name} · {model}',
  'model.newConnection': 'Configure a new connection…',
  'model.loading': 'Fetching available models…',
  'model.empty': 'No matching models',
  'model.hint': '↑↓ select · Enter switch · type to filter · Esc close',
  'model.current': 'current',
  'model.changed': 'Switched to {model}',
  'model.connectionChanged': 'Switched to connection {name} ({model})',
  'model.busy': 'A task is running. Press Esc to stop it before switching models',
  'todos.title': 'Tasks {done}/{total}',
  'todos.more': '… {count} more',
  'todos.empty': 'No task list yet',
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
       fluxagent -p "prompt" [--output-format text|json] [--approval ask|agent|full]

Options
  -c, --continue            Continue the latest conversation in this directory
  -r, --resume              Open conversation history
  -p, --print [prompt]      Run once without interaction and print only the final answer; stdin is appended
  --output-format <format>  text (default) or json; -p only
  --approval <policy>       Approval policy for this run; -p only. By default every approval request is denied
  -h, --help                Show help
  -v, --version             Show version`,
  'cli.unknownOption': 'Unknown option: {option}',
  'cli.invalidValue': 'Invalid value for {option}: {value}',
  'cli.printOnly': '{option} can only be used with -p',
  'print.noPrompt': 'No prompt: pass -p "prompt" or pipe it through stdin',
  'print.notConfigured': 'No model is configured. Run fluxagent once to set one up.',
  'print.denied': 'Denied: {subject} (non-interactive; allow with --approval agent or full)',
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
