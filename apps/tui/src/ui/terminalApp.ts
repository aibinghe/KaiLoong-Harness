import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AgentAttachment, ApprovalPolicy, ToolCall } from '@fluxos/contracts/agentTypes'
import { t } from '../i18n'
import { isModelConfigured, type HostEvent, type SubmitOptions, type TaskItem, type TerminalHost } from '../host/terminalHost'
import { createFrame, displayWidth, sanitizeText, TranscriptViewportModel, truncateAnsi, wrapAnsi, type TerminalFrame } from '../terminal'
import { matchCommands, parseCommand } from './commands'
import { boxRows, fittingHint, fitWidth, pairedLine, screenGeometry } from './chrome'
import { editInput } from './editorInput'
import { backspace, cursorPosition, emptyEditor, insert, layout, moveVertical, type EditorState } from './editorModel'
import { insertMention, mentionAt, rankFiles } from './fileMentions'
import { BashesForm, ModelForm, ResumeForm, RewindForm, SetupForm, type NativeForm } from './forms'
import { InputDecoder, type InputKey } from './input'
import { theme } from './markdown'
import { startupHeader } from './startup'
import { createTranscriptPresentation, type TranscriptRow } from './screenPresentation'
import { appendBlock, blocksFromTurns, createTranscript, reduceAgentEvent, settleTranscript, shellBlock, type Block } from './transcript'
import { proposedDiff, toolTitle } from './toolPresentation'
import { initialVim, vimKey } from './vim'

export type StartupAction = 'new' | 'continue' | 'resume'
type Tone = Extract<Block, { kind: 'notice' }>['tone']
interface PendingRequest {
  requestId: string
  question: string
  options: string[]
  reason?: string
  command?: string
  path?: string
  toolName?: string
  queuedCount?: number
}
interface RequestState {
  value: PendingRequest
  selected: number
  mode: 'select' | 'deny' | 'answer'
  editor: EditorState
  scroll: number
}
const SPINNER = ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢']
const compactCount = (value: number) => value >= 1000 ? `${(value / 1000).toFixed(value >= 10_000 ? 0 : 1)}k` : String(value)
const permissionKeys = { 'allow-once': 'approval.allowOnce', 'allow-run': 'approval.allowRun', 'allow-session': 'approval.allowSession', deny: 'approval.deny' } as const
const isPermission = (request: PendingRequest) => request.options.includes('allow-once') && request.options.includes('deny')
const clean = (text: string) => sanitizeText(text)
const POLICIES: Record<string, ApprovalPolicy> = { ask: 'ask', agent: 'agent', full: 'full' }
const policyLabel = (policy: ApprovalPolicy) => t(policy === 'full' ? 'identity.approval.full' : policy === 'agent' ? 'identity.approval.agent' : 'identity.approval.ask')
const FILE_REFRESH_MS = 10_000
const ACTIVE_BACKGROUND = new Set(['starting', 'running', 'stopping'])
const DOUBLE_ESCAPE_MS = 600
const STATUS_REFRESH_MS = 10_000

interface SubagentView {
  label: string
  turn: number
  activity: string
  done: boolean
  ok: boolean
}

function todoLine(item: TaskItem, width: number): string {
  const indent = '  '.repeat(Math.min(item.depth, 4))
  const title = clean(item.title).replace(/\s+/g, ' ')
  const line = (icon: string) => truncateAnsi(`${indent}${icon} ${title}`, width, '…')
  if (item.status === 'completed') return theme.muted(line('✓'))
  if (item.status === 'in_progress') return theme.accent(line('◼'))
  if (item.status === 'failed') return theme.error(line('✗'))
  return line('☐')
}

export interface TerminalAppOptions {
  host: TerminalHost
  startup: StartupAction
  version?: string
  columns: number
  rows: number
  /** False means an approval frame has not reached the terminal writer yet. */
  onFrame: (frame: TerminalFrame, approvalSignature?: string) => boolean | void
  onExit: () => void
  onInvalidate?: () => void
}

/**
 * Retained transcript + one bounded screen. The composer never participates in
 * transcript flow. Source identities, disclosure and reading intent outlive a frame.
 */
export class TerminalApp {
  private transcript = createTranscript()
  private readonly viewport = new TranscriptViewportModel()
  private readonly expanded = new Set<string>()
  private readonly presentation = createTranscriptPresentation()
  private selectedBlockId?: string
  private editor = emptyEditor()
  private history: string[] = []
  private historyIndex: number | null = null
  private historyDraft = ''
  private commandSelection = 0
  private commandMenuClosed = false
  private commandMenuRows = new Map<number, number>()
  private hiddenRequestDetails = 0
  private request: RequestState | null = null
  private visibleRequestActions = new Set<number>()
  private form: NativeForm | null = null
  private busy = false
  private compacting = false
  private tasks: TaskItem[] = []
  private shellCommand: string | null = null
  private readonly subagents = new Map<string, SubagentView>()
  private backgroundRunning = 0
  private readonly images = new Map<string, AgentAttachment>()
  private imageCount = 0
  private vim = initialVim()
  private lastEscapeAt = 0
  private customStatus = ''
  private statusRunning = false
  private statusQueued = false
  private statusTimer?: ReturnType<typeof setInterval>
  private files: string[] | null = null
  private filesAt = 0
  private filesLoading = false
  private runStartedAt = 0
  private runStartOutput = 0
  private columns: number
  private rows: number
  private title = ''
  private exitArmed = false
  private exitTimer?: ReturnType<typeof setTimeout>
  private drawTimer?: ReturnType<typeof setTimeout>
  private animation?: ReturnType<typeof setInterval>
  private unsubscribe?: () => void
  private destroyed = false
  private transition = false
  private renderedRows: TranscriptRow[] = []
  private contentTop = 2
  private current?: TerminalFrame
  private readonly decoder: InputDecoder
  private get inputWidth(): number { return Math.max(1, this.columns - 9) }

  constructor(private readonly options: TerminalAppOptions) {
    this.columns = options.columns
    this.rows = options.rows
    this.decoder = new InputDecoder(key => this.handle(key))
  }

  start(): void {
    this.unsubscribe = this.options.host.subscribe(event => this.onHostEvent(event))
    this.refreshStatus()
    const project = this.options.host.projectMcp()
    if (project.untrusted.length) this.notice('warning', t('mcp.untrustedNotice', { count: project.untrusted.length }))
    this.statusTimer = setInterval(() => { if (!this.busy) this.refreshStatus() }, STATUS_REFRESH_MS)
    if (!isModelConfigured(this.options.host.config)) this.openForm('setup')
    else if (this.options.startup === 'resume') this.openForm('resume')
    else if (this.options.startup === 'continue') {
      this.options.host.continueLatest().then(found => { if (!found) this.notice('info', t('conversation.notFound')) }, error => this.report(error))
    }
    this.draw()
  }

  get frame(): TerminalFrame | undefined { return this.current }
  write(data: string): void { if (!this.destroyed) this.decoder.write(data) }
  resize(columns: number, rows: number): void { this.columns = columns; this.rows = rows; this.invalidate() }

  dispose(): void {
    this.destroyed = true
    this.unsubscribe?.()
    this.form?.dispose()
    this.presentation.clear()
    this.decoder.dispose()
    clearTimeout(this.drawTimer)
    clearTimeout(this.exitTimer)
    clearInterval(this.animation)
    clearInterval(this.statusTimer)
  }

  private invalidate(): void {
    if (this.destroyed || this.drawTimer) return
    // Like the references' frame requesters, burst deltas request one layout pass.
    this.drawTimer = setTimeout(() => { this.drawTimer = undefined; if (!this.destroyed) this.draw() }, 16)
  }

  private notice(tone: Tone, text: string): void {
    this.transcript = appendBlock(this.transcript, { kind: 'notice', tone, text })
    this.invalidate()
  }
  private report(error: unknown): void { this.notice('error', t('error.prefix', { message: error instanceof Error ? error.message : String(error) })) }

  private onHostEvent(event: HostEvent): void {
    switch (event.type) {
      case 'agent': {
        const agent = event.event
        if (agent.type === 'ask:user' && agent.requestId) {
          this.visibleRequestActions.clear()
          const value = { ...agent, requestId: agent.requestId, options: agent.options ?? [] }
          this.request = this.request?.value.requestId === value.requestId
            ? { ...this.request, value, mode: !value.options.length && this.request.mode === 'select' ? 'answer' : this.request.mode, selected: Math.min(this.request.selected, Math.max(0, value.options.length - 1)) }
            : { value, selected: 0, mode: value.options.length ? 'select' : 'answer', editor: emptyEditor(), scroll: 0 }
        } else if (agent.type === 'approval:state' && agent.state !== 'requested' && this.request?.value.requestId === agent.requestId) this.request = null
        if (agent.type.startsWith('task:') || agent.type === 'work:execution') this.tasks = this.options.host.tasks()
        if (agent.type.startsWith('runtime-task:')) this.countBackground()
        if (agent.type === 'subagent:start') this.subagents.set(agent.agentId, { label: agent.label || agent.agentType, turn: 0, activity: agent.objective, done: false, ok: true })
        else if (agent.type === 'subagent:progress') this.onSubagentProgress(agent.agentId, agent.event)
        else if (agent.type === 'subagent:end') {
          const view = this.subagents.get(agent.agentId)
          if (view) { view.done = true; view.ok = agent.ok }
        }
        this.transcript = reduceAgentEvent(this.transcript, agent)
        break
      }
      case 'run':
        this.busy = event.status === 'started'
        if (this.busy) {
          this.tasks = this.options.host.tasks()
          this.subagents.clear()
          this.startActivity()
        } else {
          clearInterval(this.animation)
          this.request = null
          const outcome = event.settlement?.outcome ?? 'completed'
          this.transcript = settleTranscript(this.transcript, outcome)
          if (outcome === 'interrupted' || outcome === 'cancelled') this.notice('warning', t('run.stopped'))
          if (outcome === 'failed') this.notice('error', t('run.failed', { message: event.settlement?.error ?? '' }))
        }
        break
      case 'input': this.notice('info', t(event.status === 'queued' ? 'run.queued' : 'run.steered')); break
      case 'conversation':
        // A session switch replaces the view. It never appends another session's history.
        this.transcript = blocksFromTurns(event.turns)
        if (event.reason !== 'rewound') this.title = event.title ?? ''
        this.tasks = this.options.host.tasks()
        this.countBackground()
        this.request = null
        this.expanded.clear()
        this.selectedBlockId = undefined
        this.viewport.followTail()
        this.notice(event.reason === 'rewound' ? 'warning' : 'info', event.reason === 'new' ? t('conversation.new')
          : event.reason === 'rewound' ? t('rewind.done') : t('conversation.switched', { title: event.title || t('resume.untitled') }))
        break
      case 'persistence': if (event.error) this.notice('error', t('error.persistence', { message: event.error })); break
      case 'config': break
      case 'compaction': this.onCompaction(event); break
    }
    if (event.type !== 'agent' && event.type !== 'input' && event.type !== 'persistence') this.refreshStatus()
    this.invalidate()
  }

  /** One status-line command at a time; a request made meanwhile reruns it once afterwards. */
  private refreshStatus(): void {
    const host = this.options.host
    if (!host.settings.statusLine?.command) { this.customStatus = ''; return }
    if (this.statusRunning) { this.statusQueued = true; return }
    this.statusRunning = true
    const status = host.status()
    const percent = status.contextWindow > 0 ? Math.min(100, Math.round(status.contextTokens / status.contextWindow * 100)) : null
    host.statusLine({
      model: status.model, provider: status.provider, mode: status.mode, approvalPolicy: status.approvalPolicy,
      workspace: host.workspacePath, conversationId: host.conversationId, title: this.title, busy: this.busy,
      context: { tokens: status.contextTokens, window: status.contextWindow, percent },
      usage: host.usage(),
      git: status.git.enabled && status.git.snapshot ? { branch: status.git.snapshot.branch, clean: status.git.snapshot.clean } : null,
    }).then(text => { if (!this.destroyed) { this.customStatus = text; this.invalidate() } }).finally(() => {
      this.statusRunning = false
      if (this.statusQueued && !this.destroyed) { this.statusQueued = false; this.refreshStatus() }
    })
  }

  private onSubagentProgress(id: string, event: Extract<Extract<HostEvent, { type: 'agent' }>['event'], { type: 'subagent:progress' }>['event']): void {
    const view = this.subagents.get(id)
    if (!view) return
    if (event.type === 'turn_start') view.turn = event.turn
    else if (event.type === 'tool_call') view.activity = event.tool
    else if (event.type === 'tool_result') view.activity = event.summary || event.tool
    else if (event.type === 'error') view.activity = event.message
  }

  private countBackground(): void {
    this.backgroundRunning = this.options.host.backgroundTasks().filter(task => ACTIVE_BACKGROUND.has(task.status)).length
  }

  private detail(title: string, text: string): void {
    this.transcript = appendBlock(this.transcript, { kind: 'detail', title, text })
    this.viewport.followTail()
  }

  private startActivity(): void {
    this.runStartedAt = Date.now()
    this.runStartOutput = this.options.host.usage().output
    clearInterval(this.animation)
    this.animation = setInterval(() => this.invalidate(), 100)
  }

  private onCompaction(event: Extract<HostEvent, { type: 'compaction' }>): void {
    if (event.status === 'started') {
      this.busy = this.compacting = true
      this.startActivity()
      return
    }
    this.busy = this.compacting = false
    clearInterval(this.animation)
    const percent = (tokens?: number) => event.window && tokens ? Math.min(100, Math.round(tokens / event.window * 100)) : null
    const before = percent(event.before), after = percent(event.after)
    if (event.status === 'completed') {
      this.notice('success', before !== null && after !== null && after < before ? t('compact.done', { before, after }) : t('compact.doneUnknown'))
    } else if (event.status === 'unchanged') this.notice('info', t('compact.unchanged'))
    else if (event.status === 'interrupted') this.notice('warning', t('compact.interrupted'))
    else this.notice('error', t('compact.failed', { message: event.error ?? '' }))
  }

  private openForm(kind: 'setup' | 'resume' | 'model' | 'bashes' | 'rewind'): void {
    this.form?.dispose()
    const callbacks = {
      onChange: () => this.invalidate(),
      onClose: () => { this.form?.dispose(); this.form = null; this.invalidate() },
      onNotice: (text: string) => this.notice('success', text),
      onSetup: () => this.openForm('setup'),
      onDetail: (title: string, text: string) => this.detail(title, text),
      onRewind: (turnId: string) => this.rewind(turnId),
    }
    this.form = kind === 'setup' ? new SetupForm(this.options.host, callbacks)
      : kind === 'resume' ? new ResumeForm(this.options.host, callbacks)
        : kind === 'model' ? new ModelForm(this.options.host, callbacks)
          : kind === 'bashes' ? new BashesForm(this.options.host, callbacks) : new RewindForm(this.options.host, callbacks)
    this.invalidate()
  }

  private submit(): void {
    if (this.transition) return
    const value = this.editor.value.trim()
    if (!value) return
    let accepted = true
    try {
      if (value.startsWith('/') && !value.startsWith('//')) accepted = this.command(value)
      else if (value === '?') this.command('/help')
      else if (value.startsWith('!') && value.slice(1).trim()) accepted = this.runShell(value.slice(1).trim())
      else {
        const images = [...this.images].filter(([label]) => value.includes(label)).map(([, image]) => image)
        this.send(value.startsWith('//') ? value.slice(1) : value, images.length ? { images } : {})
        this.images.clear()
      }
    } catch (error) { accepted = false; this.report(error) }
    if (accepted) {
      if (this.history.at(-1) !== this.editor.value) this.history = [...this.history, this.editor.value].slice(-200)
      this.historyIndex = null
      this.editor = emptyEditor()
      this.vim = initialVim()
    }
  }

  private rewind(turnId: string): void {
    try {
      this.editor = emptyEditor(this.options.host.rewindTo(turnId))
      this.vim = initialVim()
      this.images.clear()
    } catch (error) { this.report(error) }
  }

  private send(prompt: string, options: SubmitOptions = {}): void {
    this.options.host.submit(prompt, options)
    this.selectedBlockId = undefined
    this.viewport.followTail()
  }

  private runShell(command: string): boolean {
    if (this.busy || this.shellCommand) { this.notice('warning', t('shell.busy')); return false }
    this.shellCommand = command
    this.startActivity()
    this.options.host.runShell(command).then(result => {
      this.transcript = appendBlock(this.transcript, shellBlock(result))
    }, error => this.report(error)).finally(() => {
      this.shellCommand = null
      clearInterval(this.animation)
      this.viewport.followTail()
      this.invalidate()
    })
    this.viewport.followTail()
    return true
  }

  private attachImage(image: AgentAttachment): void {
    const label = `[Image #${++this.imageCount}]`
    this.images.set(label, image)
    this.editor = insert(this.editor, `${label} `)
  }

  /** A single pasted path to an image file, as terminals produce for drag and drop. */
  private droppedImage(text: string): AgentAttachment | null {
    const raw = text.trim()
    if (!raw || raw.includes('\n')) return null
    let path = raw.replace(/^(['"])(.*)\1$/, '$2').replace(/\\(.)/g, '$1')
    if (path.startsWith('file://')) {
      try { path = fileURLToPath(path) } catch { return null }
    }
    return isAbsolute(path) ? this.options.host.imageAttachment(path) : null
  }

  private command(raw: string): boolean {
    const { name, args } = parseCommand(raw)
    switch (name) {
      case 'new':
        if (this.busy) { this.notice('warning', t('conversation.busy')); return false }
        this.transition = true
        this.options.host.newConversation().catch(error => this.report(error)).finally(() => { this.transition = false; this.invalidate() })
        return true
      case 'resume':
        if (this.busy) { this.notice('warning', t('conversation.busy')); return false }
        this.openForm('resume')
        return true
      case 'rename': {
        if (!args) { this.notice('info', t('conversation.renameUsage')); return false }
        const id = this.options.host.conversationId
        this.options.host.renameConversation(id, args).then(ok => {
          if (ok && !this.destroyed && this.options.host.conversationId === id) { this.title = args; this.notice('success', t('conversation.renamed', { title: args })) }
        }, error => this.report(error))
        return true
      }
      case 'plan': case 'vibe':
        this.options.host.setMode(name)
        this.notice('info', t('mode.changed', { mode: t(name === 'plan' ? 'status.mode.plan' : 'status.mode.vibe') }))
        return true
      case 'model': {
        if (!args) { this.openForm('model'); return true }
        if (this.busy) { this.notice('warning', t('model.busy')); return false }
        const host = this.options.host
        host.modelChoices().then(choices => {
          host.selectModel(args, choices.models.find(model => model.model === args))
          this.notice('success', t('model.changed', { model: clean(args) }))
        }).catch(error => this.report(error))
        return true
      }
      case 'permissions': {
        if (!args) { this.notice('info', t('permission.current', { policy: policyLabel(this.options.host.status().approvalPolicy) })); return true }
        const policy = POLICIES[args.toLowerCase()]
        if (!policy) { this.notice('warning', t('permission.invalid', { value: clean(args) })); return false }
        this.options.host.setApprovalPolicy(policy, true)
        this.notice(policy === 'full' ? 'warning' : 'success', t('permission.saved', { policy: policyLabel(policy) }) + (policy === 'full' ? ` ${t('permission.fullWarning')}` : ''))
        return true
      }
      case 'compact':
        if (this.busy) { this.notice('warning', t('compact.busy')); return false }
        this.options.host.compact()
        return true
      case 'todos': {
        const tasks = this.options.host.tasks()
        if (!tasks.length) { this.notice('info', t('todos.empty')); return true }
        const done = tasks.filter(task => task.status === 'completed').length
        const icon = { completed: '✓', in_progress: '◼', failed: '✗', pending: '☐' } as const
        const text = tasks.map(task => `${'  '.repeat(task.depth)}${icon[task.status]} ${clean(task.title)}`).join('\n')
        this.transcript = appendBlock(this.transcript, { kind: 'detail', title: t('todos.title', { done, total: tasks.length }), text })
        this.viewport.followTail()
        return true
      }
      case 'bashes': this.openForm('bashes'); return true
      case 'rewind':
        if (this.busy || this.shellCommand) { this.notice('warning', t('shell.busy')); return false }
        this.openForm('rewind')
        return true
      case 'vim': {
        const enabled = !this.options.host.settings.vim
        this.options.host.updateSettings({ vim: enabled })
        this.vim = initialVim()
        this.notice('info', t(enabled ? 'vim.on' : 'vim.off'))
        return true
      }
      case 'statusline': {
        const host = this.options.host
        if (!args) {
          const current = host.settings.statusLine?.command
          this.notice('info', current ? t('statusline.current', { command: clean(current) }) : t('statusline.none'))
        } else if (args.toLowerCase() === 'off') {
          host.updateSettings({ statusLine: null })
          this.notice('success', t('statusline.off'))
        } else {
          host.updateSettings({ statusLine: { command: args } })
          this.notice('success', t('statusline.saved'))
        }
        return true
      }
      case 'memory': {
        if (args) { this.notice('success', t('memory.saved', { path: this.options.host.remember(args) })); return true }
        const files = this.options.host.memoryFiles()
        if (!files.length) { this.notice('info', t('memory.none')); return true }
        this.detail(t('memory.title'), files.map(file => t('memory.row', { label: file.label, source: file.source, count: file.items })).join('\n'))
        return true
      }
      case 'init':
        this.send(t('init.prompt'))
        return true
      case 'mcp': {
        const host = this.options.host
        if (/^trust(\s|$)/i.test(args)) {
          this.notice('success', t('mcp.trusted', { names: host.trustProjectMcp(args.slice(5).trim()).join(', ') }))
          return true
        }
        const project = host.projectMcp()
        const lines = host.mcpServers().map(server => t('mcp.row', { name: server.name, status: server.status, tools: server.tools }) + (server.error ? `\n  ${server.error}` : ''))
        if (project.digest) {
          lines.push('', t('mcp.untrustedTitle'))
          for (const server of project.untrusted) lines.push(`  ${server.name} \u00b7 ${server.url || [server.command, ...(server.args ?? [])].filter(Boolean).join(' ')}`)
          lines.push(t('mcp.trustHint', { digest: project.digest.slice(0, 12) }))
        }
        for (const error of project.errors) lines.push(t('mcp.settingsError', { error }))
        if (!lines.length) { this.notice('info', t('mcp.none', { path: host.mcpSettingsPath })); return true }
        this.detail(t('mcp.title'), lines.join('\n').replace(/^\n+/, ''))
        return true
      }
      case 'cost': {
        const usage = this.options.host.usage()
        const status = this.options.host.status()
        const context = status.contextWindow > 0 ? `${status.contextTokens.toLocaleString()} / ${status.contextWindow.toLocaleString()} tokens` : '—'
        this.detail(t('cost.title'), t('cost.body', { model: status.model, input: usage.input.toLocaleString(), output: usage.output.toLocaleString(), context }))
        return true
      }
      case 'help': {
        const skills = this.options.host.skills()
        this.detail('FluxAgent', t('app.help') + (skills.length ? `\n\n${t('help.skills', { commands: skills.map(skill => `/${skill.command}`).join('  ') })}` : ''))
        return true
      }
      case 'exit': case 'quit': this.options.onExit(); return true
      default: {
        const skill = this.options.host.skills().find(item => item.command.toLowerCase() === name)
        if (skill) { this.send(args || t('skill.use', { name: skill.name }), { skill: skill.id }); return true }
        this.notice('warning', t('command.unknown', { name: `/${name}` }))
        return false
      }
    }
  }

  private toggle(kind: 'tool' | 'thinking'): void {
    const available = new Set(this.renderedRows.filter(row => row.kind === kind && row.toggleable).map(row => row.blockId))
    const block = this.transcript.blocks.find(block => block.id === this.selectedBlockId && available.has(block.id) && block.kind === kind)
      ?? this.transcript.blocks.findLast(block => block.kind === kind && available.has(block.id))
    if (!block) { this.notice('info', t(kind === 'tool' ? 'tool.noOutput' : 'thinking.none')); return }
    if (this.expanded.has(block.id)) this.expanded.delete(block.id)
    else this.expanded.add(block.id)
    this.selectedBlockId = block.id
    // Reveal the header, including the start of long output, instead of jumping past it.
    this.draw()
    this.reveal(block.id)
  }

  private reveal(id: string): void {
    const index = this.renderedRows.findIndex(row => row.blockId === id && row.kind !== 'gap')
    if (index < 0) return
    this.viewport.scroll(index - this.viewport.offset)
    this.invalidate()
  }

  private selectTool(direction: -1 | 1): void {
    const available = new Set(this.renderedRows.filter(row => row.toggleable).map(row => row.blockId))
    const blocks = this.transcript.blocks.filter(block => available.has(block.id) && (block.kind === 'tool' || block.kind === 'thinking'))
    if (!blocks.length) return
    const previous = blocks.findIndex(block => block.id === this.selectedBlockId)
    const index = previous < 0 ? blocks.length - 1 : Math.max(0, Math.min(blocks.length - 1, previous + direction))
    this.selectedBlockId = blocks[index]!.id
    this.reveal(this.selectedBlockId)
  }

  private handle(key: InputKey): void {
    if (key.ctrl && key.name === 'c') {
      if (this.busy) { this.options.host.stop(); return }
      if (this.shellCommand) { this.options.host.stopShell(); return }
      if (this.form) { this.options.onExit(); return }
      if (this.editor.value) this.editor = emptyEditor()
      else if (this.exitArmed) { this.options.onExit(); return }
      else {
        this.exitArmed = true
        this.exitTimer = setTimeout(() => { this.exitArmed = false; this.invalidate() }, 1500)
      }
      this.invalidate()
      return
    }
    if (key.ctrl && key.name === 'd' && !this.editor.value) { this.options.onExit(); return }
    if (key.ctrl && key.name === 'l') { this.options.onInvalidate?.(); this.draw(); return }
    if (this.form) { this.form.handle(key); this.invalidate(); return }
    if (!this.request && key.ctrl && key.name === 'v') {
      this.options.host.pasteImage().then(image => {
        if (this.destroyed) return
        if (image) this.attachImage(image)
        else this.notice('info', t('image.none'))
        this.invalidate()
      }, error => this.report(error))
      return
    }
    if (!this.request && key.paste && key.text) {
      const image = this.droppedImage(key.text)
      if (image) { this.attachImage(image); this.invalidate(); return }
    }
    const commands = this.commandSuggestions()
    if (commands.length && !key.ctrl && !key.alt && !key.shift && !key.paste) {
      if (key.name === 'click' && key.row !== undefined && this.commandMenuRows.has(key.row)) {
        this.commandSelection = this.commandMenuRows.get(key.row)!
        const selected = commands[this.commandSelection]
        if (selected) this.editor = emptyEditor(`/${selected.name} `)
        this.commandMenuClosed = true
        this.invalidate()
        return
      }
      if (key.name === 'up' || key.name === 'down') {
        this.commandSelection = (this.commandSelection + commands.length + (key.name === 'up' ? -1 : 1)) % commands.length
        this.invalidate()
        return
      }
      if (key.name === 'tab' || key.name === 'enter') {
        const selected = commands[Math.min(this.commandSelection, commands.length - 1)]!
        this.editor = emptyEditor(`/${selected.name}${key.name === 'tab' || selected.name === 'rename' ? ' ' : ''}`)
        this.commandMenuClosed = true
        if (key.name === 'enter' && selected.name !== 'rename') this.submit()
        this.invalidate()
        return
      }
      if (key.name === 'escape') { this.commandMenuClosed = true; this.invalidate(); return }
    }
    if (this.options.host.settings.vim && !this.request) {
      const result = vimKey(this.editor, this.vim, key, this.inputWidth)
      this.vim = result.vim
      if (!result.passthrough) {
        if (result.history) this.browseHistory(result.history)
        else this.editor = result.editor
        if (result.submit) this.submit()
        this.invalidate()
        return
      }
    }
    const files = commands.length ? [] : this.fileSuggestions()
    if (files.length && !key.ctrl && !key.alt && !key.shift && !key.paste) {
      const clicked = key.name === 'click' && key.row !== undefined ? this.commandMenuRows.get(key.row) : undefined
      if (clicked !== undefined) { this.applyMention(files[clicked]!); this.invalidate(); return }
      if (key.name === 'up' || key.name === 'down') {
        this.commandSelection = (this.commandSelection + files.length + (key.name === 'up' ? -1 : 1)) % files.length
        this.invalidate()
        return
      }
      if (key.name === 'tab' || key.name === 'enter') {
        this.applyMention(files[Math.min(this.commandSelection, files.length - 1)]!)
        this.invalidate()
        return
      }
      if (key.name === 'escape') { this.commandMenuClosed = true; this.invalidate(); return }
    }
    const previousInput = this.editor.value
    if (key.name === 'pageup' || key.name === 'pagedown' || key.name === 'wheelup' || key.name === 'wheeldown') {
      const direction = key.name === 'pageup' || key.name === 'wheelup' ? -1 : 1
      const delta = direction * (key.name.startsWith('wheel') ? 3 : Math.max(1, this.viewport.height - 2))
      if (this.request && key.ctrl) this.request.scroll = Math.max(0, this.request.scroll + delta)
      else this.viewport.scroll(delta)
    } else if (key.ctrl && key.name === 'home') this.viewport.scroll(-this.viewport.total)
    else if (key.ctrl && key.name === 'end') { this.viewport.followTail(); this.selectedBlockId = undefined }
    else if (key.ctrl && key.name === 'o') this.toggle('tool')
    else if (key.ctrl && key.name === 't') this.toggle('thinking')
    else if (key.alt && (key.name === 'up' || key.name === 'down')) this.selectTool(key.name === 'up' ? -1 : 1)
    else if (key.name === 'click' && key.row !== undefined && key.row >= this.contentTop && key.row < this.contentTop + this.viewport.height) {
      const row = this.renderedRows[this.viewport.offset + key.row - this.contentTop]
      if (row?.toggleable) { this.selectedBlockId = row.blockId; this.toggle(row.kind === 'thinking' ? 'thinking' : 'tool') }
    } else if (this.request) this.handleRequest(key)
    else if (key.name === 'tab' && key.shift) {
      try { this.options.host.cyclePermissionMode() } catch (error) { this.report(error) }
    } else if (key.name === 'escape') {
      if (!this.viewport.following) { this.viewport.followTail(); this.selectedBlockId = undefined }
      else if (this.busy) this.options.host.stop()
      else if (this.shellCommand) this.options.host.stopShell()
      else if (!this.editor.value) {
        const now = Date.now()
        if (now - this.lastEscapeAt < DOUBLE_ESCAPE_MS) { this.lastEscapeAt = 0; this.openForm('rewind') }
        else this.lastEscapeAt = now
      }
    } else if (key.name === 'enter' && !key.alt && !key.shift) {
      if (this.editor.value.slice(0, this.editor.cursor).endsWith('\\')) this.editor = insert(backspace(this.editor), '\n')
      else this.submit()
    } else if ((key.name === 'up' || key.name === 'down') && !key.ctrl && !key.alt) this.browseHistory(key.name === 'up' ? -1 : 1)
    else if (key.name === 'tab' && this.editor.value.startsWith('/')) {
      const matches = matchCommands(this.editor.value.slice(1), this.options.host.skills())
      if (matches.length === 1) this.editor = emptyEditor(`/${matches[0]!.name} `)
    } else this.editor = editInput(this.editor, key, this.inputWidth, true)
    if (previousInput !== this.editor.value) { this.commandSelection = 0; this.commandMenuClosed = false }
    this.invalidate()
  }

  private commandSuggestions() {
    return !this.form && !this.request && !this.commandMenuClosed && /^\/[^\s]*$/.test(this.editor.value)
      ? matchCommands(this.editor.value.slice(1), this.options.host.skills()) : []
  }

  /** Workspace files for the `@` word under the cursor; the index loads on first use. */
  private fileSuggestions(): string[] {
    if (this.form || this.request || this.commandMenuClosed) return []
    const token = mentionAt(this.editor.value, this.editor.cursor)
    if (!token) return []
    if (!this.files || Date.now() - this.filesAt > FILE_REFRESH_MS) this.loadFiles()
    return this.files ? rankFiles(this.files, token.query) : []
  }

  private loadFiles(): void {
    if (this.filesLoading) return
    this.filesLoading = true
    this.options.host.listFiles().then(
      files => { this.files = files; this.filesAt = Date.now() },
      () => { this.files ??= []; this.filesAt = Date.now() },
    ).finally(() => { this.filesLoading = false; this.invalidate() })
  }

  private applyMention(path: string): void {
    const token = mentionAt(this.editor.value, this.editor.cursor)
    if (!token) return
    this.editor = insertMention(this.editor.value, token, path)
    this.commandSelection = 0
  }

  private browseHistory(direction: -1 | 1): void {
    const moved = moveVertical(this.editor, this.inputWidth, direction)
    if (moved) { this.editor = moved; return }
    if (!this.history.length) return
    if (this.historyIndex === null) {
      if (direction === 1) return
      this.historyDraft = this.editor.value
      this.historyIndex = this.history.length - 1
    } else {
      const next = this.historyIndex + direction
      if (next < 0) return
      if (next >= this.history.length) { this.historyIndex = null; this.editor = emptyEditor(this.historyDraft); return }
      this.historyIndex = next
    }
    this.editor = emptyEditor(this.history[this.historyIndex])
  }

  private handleRequest(key: InputKey): void {
    const request = this.request!
    // A pasted digit is data, never consent to execute a command.
    if (key.paste && request.mode === 'select') return
    if (request.mode !== 'select') {
      if (key.name === 'escape') {
        if (request.value.options.length) { request.mode = 'select'; request.editor = emptyEditor() }
        else this.options.host.stop()
      } else if (key.name === 'enter' && !key.alt && !key.shift) {
        if (request.mode === 'deny') this.answerRequest('deny', request.editor.value.trim())
        else if (request.editor.value.trim()) this.answerRequest(request.editor.value.trim())
      } else request.editor = editInput(request.editor, key, this.inputWidth)
      return
    }
    const options = this.requestOptions(request.value)
    if (key.name === 'escape') { this.options.host.stop(); return }
    if (key.name === 'up') request.selected = (request.selected + options.length - 1) % options.length
    else if (key.name === 'down') request.selected = (request.selected + 1) % options.length
    else if (key.name === 'tab' && !isPermission(request.value)) request.mode = 'answer'
    else if (!key.ctrl && !key.alt && !key.shift && (key.name === 'enter' || key.name === 'text' && /^[1-9]$/.test(key.text ?? ''))) {
      const index = key.name === 'enter' ? request.selected : Number(key.text) - 1
      const option = options[index]
      if (!option) return
      if (!this.visibleRequestActions.has(index)) {
        request.selected = index
        return
      }
      if (option.value === 'deny') { request.mode = 'deny'; request.editor = emptyEditor() }
      else this.answerRequest(option.value)
    }
  }

  private answerRequest(answer: string, reason?: string): void {
    const id = this.request?.value.requestId
    if (!id) return
    const accepted = answer === 'deny' ? this.options.host.deny(id, reason) : this.options.host.respond(id, answer)
    if (!accepted) this.notice('warning', t('approval.expired'))
    else if (this.request?.value.requestId === id) this.request = null
  }

  private requestOptions(request: PendingRequest): Array<{ value: string; label: string }> {
    return request.options.map(value => {
      const label = isPermission(request) && value in permissionKeys ? t(permissionKeys[value as keyof typeof permissionKeys]) : value
      return { value, label }
    })
  }

  private requestRows(width: number, height: number): string[] {
    const state = this.request!
    const request = state.value
    const call: ToolCall | undefined = this.transcript.calls[request.requestId]
    const title = call ? toolTitle(call) : { verb: request.toolName ?? t('question.title'), target: '' }
    const head = theme.heading(isPermission(request) ? t('approval.title') : t('question.title'))
    const subject = request.command ? `$ ${request.command}` : request.path || title.target || request.question
    const body = wrapAnsi(clean(subject), Math.max(1, width - 2)).map(line => `  ${line}`)
    for (const line of proposedDiff(call)) body.push('  ' + (line.kind === 'add' ? theme.add : line.kind === 'remove' ? theme.remove : theme.muted)(`${line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' '} ${clean(line.text)}`))
    if (request.reason && !['Operation requires approval', 'Request approval mode:'].some(prefix => request.reason!.startsWith(prefix))) body.push(...wrapAnsi(theme.muted(clean(request.reason)), width - 2).map(line => `  ${line}`))
    if (request.queuedCount) body.push(theme.muted(`  ${t('approval.queued', { count: request.queuedCount })}`))
    const choices = state.mode === 'select'
      ? this.requestOptions(request).map((item, index) => (index === state.selected ? theme.accent : (text: string) => text)(`${index === state.selected ? '❯' : ' '} ${index + 1}. ${clean(item.label)}`))
      : []
    this.visibleRequestActions.clear()
    if (height < (isPermission(request) ? 5 : 3) || width < 24) return height ? [theme.warning(t('approval.resize'))] : []
    const roomy = height >= 8
    const maxChoices = Math.max(1, height - 2 - (roomy ? 2 : 0))
    const choiceStart = Math.max(0, Math.min(state.selected - maxChoices + 1, choices.length - maxChoices))
    const visibleChoices = choices.slice(choiceStart, choiceStart + maxChoices)
    const bodyHeight = Math.max(1, height - visibleChoices.length - 1 - (roomy ? 2 : 0))
    this.hiddenRequestDetails = Math.max(0, body.length - bodyHeight)
    const scroll = Math.min(state.scroll, Math.max(0, body.length - bodyHeight))
    const visibleBody = body.slice(scroll, scroll + bodyHeight)
    const result = [head, ...(roomy ? [''] : []), ...visibleBody, ...(roomy && visibleChoices.length ? [''] : []), ...visibleChoices]
    const shown = result.slice(0, height)
    if (state.mode === 'select') visibleChoices.forEach((line, index) => { if (shown.includes(line)) this.visibleRequestActions.add(choiceStart + index) })
    return shown
  }

  /** Running sub-agents keep up to three rows; the task list takes the rest. */
  private dockRows(width: number, max: number): string[] {
    if (!this.busy || this.compacting) return []
    const frame = SPINNER[Math.floor(Date.now() / 100) % SPINNER.length]!
    const agents = [...this.subagents.values()].slice(-3).slice(0, Math.max(0, max - 2)).map(view => {
      const icon = view.done ? (view.ok ? '✓' : '✗') : frame
      const parts = [clean(view.label), ...(view.turn ? [t('subagent.turn', { turn: view.turn })] : []), ...(view.activity ? [clean(view.activity).replace(/\s+/g, ' ')] : [])]
      const line = truncateAnsi(`◇ ${icon} ${parts.join(' · ')}`, width, '…')
      return view.done ? theme.muted(line) : line
    })
    return [...this.todoRows(width, max - agents.length), ...agents]
  }

  private todoRows(width: number, max: number): string[] {
    if (!this.busy || this.compacting || max < 2 || !this.tasks.length) return []
    const items = this.tasks
    const done = items.filter(item => item.status === 'completed').length
    const header = theme.muted(t('todos.title', { done, total: items.length }))
    const budget = max - 1
    if (items.length <= budget) return [header, ...items.map(item => todoLine(item, width))]
    const active = items.findIndex(item => item.status === 'in_progress')
    const focus = active >= 0 ? active : Math.max(0, items.findIndex(item => item.status === 'pending'))
    const shown = budget - 1
    const start = Math.max(0, Math.min(focus - 1, items.length - shown))
    const visible = items.slice(start, start + shown)
    return [header, ...visible.map(item => todoLine(item, width)), theme.muted(t('todos.more', { count: items.length - visible.length }))]
  }

  /** Left: the non-default mode or a quiet hint. Right: model, branch and context, shortened before they vanish. */
  private statusLine(width: number, hint = ''): string {
    if (this.exitArmed) return theme.warning(t('input.exitAgain'))
    const status = this.options.host.status()
    const cycle = theme.muted(` · ${t('status.cycle')}`)
    const mode = status.mode === 'plan' ? theme.accent(`⏸ ${t('status.planOn')}`) + cycle
      : status.approvalPolicy === 'full' ? theme.error(`⏵⏵⏵ ${t('identity.approval.full')}`) + cycle
        : status.approvalPolicy === 'agent' ? theme.accent(`⏵⏵ ${t('identity.approval.agent')}`) + cycle : ''
    const extras = [
      ...(this.options.host.settings.vim ? [t(this.vim.mode === 'normal' ? 'vim.normal' : 'vim.insert')] : []),
      ...(this.backgroundRunning ? [theme.accent(t('status.background', { count: this.backgroundRunning }))] : []),
    ]
    const left = [mode || theme.muted(hint), ...extras.map(item => theme.muted(item))].filter(Boolean).join(theme.muted('  '))
    if (this.customStatus) return pairedLine(left, this.customStatus, width)
    const percent = status.contextWindow > 0 && status.contextTokens > 0 ? Math.min(100, Math.round(status.contextTokens / status.contextWindow * 100)) : null
    const model = clean(status.model || t('status.noModel'))
    const git = status.git.enabled && status.git.snapshot?.branch ? clean(`${status.git.snapshot.branch}${status.git.snapshot.clean ? '' : '*'}`) : ''
    const context = percent === null ? '' : (percent >= 80 ? theme.warning : theme.muted)(t('status.ctx', { percent }))
    const join = (parts: string[]) => parts.filter(Boolean).join(theme.muted(' · '))
    const candidates = [join([theme.muted(model), theme.muted(git), context]), join([theme.muted(model), context])]
    const fits = (start: string, candidate: string) => width - displayWidth(start) - displayWidth(candidate) >= 3
    const right = candidates.find(candidate => fits(left, candidate))
    if (right) return pairedLine(left, right, width)
    // The model outranks the quiet shortcut hint; a mode indicator outranks both.
    if (!mode && !extras.length) return pairedLine('', candidates.find(candidate => fits('', candidate)) ?? context, width)
    return pairedLine(left, fits(left, context) ? context : '', width)
  }

  private draw(): void {
    const columns = Math.max(2, this.columns || 80)
    const rows = Math.max(1, this.rows || 24)
    const width = Math.max(1, columns - 3)
    const activeEditor = this.form ? this.form.editor : this.request ? this.request.mode === 'select' ? null : this.request.editor : this.editor
    const masked = this.form?.masked ?? false
    const value = activeEditor?.value ?? ''
    const shown = masked ? [...new Intl.Segmenter().segment(value)].map(() => '•').join('') : value
    const shownCursor = masked ? [...new Intl.Segmenter().segment(value.slice(0, activeEditor?.cursor ?? 0))].length : activeEditor?.cursor ?? 0
    const inputLines = layout(shown, Math.max(1, width - 6))
    const position = cursorPosition(inputLines, shownCursor)
    const geometry = screenGeometry(rows, inputLines.length)
    const panel = Boolean(this.request?.mode === 'select' || this.form && !activeEditor)
    const showIdentity = !this.form && !this.request && !this.busy && !this.title
      && !this.transcript.blocks.some(block => !['notice', 'divider'].includes(block.kind))
    const identityRows = showIdentity ? startupHeader({ width, maxRows: Math.max(0, geometry.footerTop - 1),
      workspacePath: this.options.host.workspacePath, status: this.options.host.status(), version: this.options.version }) : []
    // No persistent header: the conversation owns the screen, with one quiet row of margin when there is room.
    const headerHeight = identityRows.length || Math.min(1, geometry.headerHeight)
    const lines = Array<string>(rows).fill('')
    identityRows.forEach((line, index) => { lines[index] = ` ${line}` })
    const now = Date.now()
    const spinnerFrame = Math.floor(now / 100)
    const anchor = !this.viewport.following ? this.renderedRows[this.viewport.offset] : undefined
    const pendingToolId = this.request ? this.transcript.blocks.find(block => block.kind === 'tool' && block.call.id === this.request!.value.requestId)?.id : undefined
    // The approval panel owns this call until it resolves. Showing its running
    // transcript row as well would repeat the same command immediately above it.
    const transcriptRows = this.presentation.render(this.transcript, { width, expanded: this.expanded, selectedBlockId: this.selectedBlockId, now, spinnerFrame })
      .filter(row => row.blockId !== pendingToolId)
    this.renderedRows = transcriptRows.filter((row, index) => row.kind !== 'gap' || index > 0 && transcriptRows[index - 1]?.kind !== 'gap' && index < transcriptRows.length - 1)
    this.visibleRequestActions.clear()
    this.hiddenRequestDetails = 0
    const baseBodyHeight = Math.max(0, (panel ? rows - 1 : geometry.footerTop) - headerHeight)
    const requestBudget = Math.min(16, baseBodyHeight)
    // The approval reads as one framed decision; tiny windows keep the bare layout so the actions stay visible.
    const framedRequest = Boolean(this.request) && requestBudget >= 8 && width >= 30
    const requestRows = !this.request ? []
      : framedRequest ? boxRows(this.requestRows(width - 4, requestBudget - 2), width, theme.accent)
        : this.requestRows(width, requestBudget)
    const requestStart = (panel ? rows - 1 : geometry.footerTop) - requestRows.length
    // The task list docks above the composer while work runs; approvals take that place.
    const todoRows = this.request || this.form ? [] : this.dockRows(width, Math.min(7, Math.floor(baseBodyHeight / 3)))
    const todoStart = geometry.footerTop - todoRows.length
    const transcriptHeight = this.request ? Math.max(0, requestStart - headerHeight - Number(requestStart > headerHeight))
      : todoRows.length ? Math.max(0, todoStart - headerHeight - 1) : baseBodyHeight
    this.contentTop = headerHeight
    this.viewport.resize(transcriptHeight)
    this.viewport.setRows(this.renderedRows.map(row => ({ key: row.id })))
    if (anchor && !this.renderedRows.some(row => row.id === anchor.id)) {
      const candidates = this.renderedRows.map((row, index) => ({ row, index })).filter(item => item.row.blockId === anchor.blockId)
      const target = candidates.findLast(item => item.row.sourceLine <= anchor.sourceLine && item.row.sourceOffset <= anchor.sourceOffset) ?? candidates.at(0)
      if (target) this.viewport.scroll(target.index - this.viewport.offset)
    }
    if (this.form) {
      this.form.rows(width, baseBodyHeight).slice(0, baseBodyHeight).forEach((line, index) => { lines[headerHeight + index] = ` ${line}` })
    } else {
      this.renderedRows.slice(this.viewport.range.start, this.viewport.range.end).forEach((row, index) => {
        if (index < transcriptHeight) lines[headerHeight + index] = ` ${row.text}`
      })
      requestRows.forEach((line, index) => { if (requestStart + index >= headerHeight) lines[requestStart + index] = ` ${line}` })
      todoRows.forEach((line, index) => { if (todoStart + index >= headerHeight) lines[todoStart + index] = ` ${line}` })
    }
    let cursor: { row: number; column: number; visible: boolean } | null = null
    if (panel) {
      const hint = this.form ? this.form.footerHint : this.request && requestRows.length < 2 ? t('approval.resize') : t(this.hiddenRequestDetails ? 'approval.detailsKeys' : 'approval.hint')
      const concise = this.hiddenRequestDetails ? t('approval.detailsKeysCompact') : t('approval.hintCompact')
      lines[rows - 1] = `   ${theme.muted(fittingHint([hint, concise, 'Enter / Esc'], Math.max(1, columns - 5)))}`
    } else {
      let activity = ''
      if (!this.form && !this.viewport.following) {
        const values = { count: Math.max(0, this.viewport.total - this.viewport.offset - this.viewport.height) }
        activity = theme.muted(fittingHint([t('viewport.follow', values), t('viewport.followCompact', values), '↓ Ctrl+End', '↓'], width))
      } else if (this.shellCommand || this.busy && !this.request) {
        const glyph = SPINNER[Math.floor(now / 120) % SPINNER.length]!
        const produced = this.shellCommand ? 0 : this.options.host.usage().output - this.runStartOutput
        const meta = [`${Math.floor((now - this.runStartedAt) / 1000)}s`, ...(produced > 0 ? [`↓ ${compactCount(produced)} tokens`] : []), t('run.stopHint')]
        const suffix = ` (${meta.join(' · ')})`
        const detail = this.shellCommand ? t('shell.running', { command: clean(this.shellCommand) })
          : this.compacting ? t('compact.running') : this.transcript.runState?.detail || t('run.working')
        activity = theme.accent(truncateAnsi(`${glyph} ${clean(detail)}`, Math.max(1, width - displayWidth(suffix)), '…')) + theme.muted(suffix)
      }
      else if (this.form?.editorLabel) activity = theme.muted(this.form.editorLabel)
      else if (this.request) activity = theme.muted(t(this.request.mode === 'deny' ? 'approval.denyReason' : 'question.inputHint'))
      if (geometry.activityRow !== null) lines[geometry.activityRow] = ` ${truncateAnsi(activity, width)}`
      const put = (row: number, text: string) => { if (row >= 0 && row < rows - 1) lines[row] = text }
      const rule = '─'.repeat(Math.max(0, width - 2))
      put(geometry.topRule, ` ${theme.muted(`╭${rule}╮`)}`)
      const editorStart = Math.max(0, position.row - geometry.editorHeight + 1)
      for (let index = 0; index < geometry.editorHeight; index++) {
        const line = inputLines[editorStart + index]
        const placeholder = this.form ? geometry.activityRow === null ? this.form.editorLabel : '' : t(this.request?.mode === 'deny' ? 'approval.reasonPlaceholder' : this.request ? 'question.inputHint' : 'input.placeholder')
        const content = !shown && index === 0 ? theme.muted(placeholder) : clean(line?.text ?? '')
        const marker = !this.form && !this.request && value.startsWith('!') ? theme.warning('› ') : theme.accent('› ')
        put(geometry.editorTop + index, ` ${theme.muted('│')} ${index === 0 ? marker : '  '}${fitWidth(content, Math.max(0, width - 6))} ${theme.muted('│')}`)
      }
      put(geometry.bottomRule, ` ${theme.muted(`╰${rule}╯`)}`)
      const hint = this.form ? t('setup.hint') : this.request ? t('input.answerKeys') : !shown ? t('status.help') : shown.startsWith('!') ? t('shell.hint') : t('input.sendKeys')
      const metadata = this.form || this.request ? theme.muted(truncateAnsi(hint, width - 2, '…')) : this.statusLine(Math.max(1, width - 2), hint)
      lines[geometry.metadataRow] = `   ${metadata}`
      if (activeEditor) cursor = { row: Math.max(0, Math.min(rows - 2, geometry.editorTop + position.row - editorStart)), column: Math.min(columns - 2, 5 + position.column), visible: true }
    }
    const commands = this.commandSuggestions()
    const menu = commands.length
      ? commands.map(command => ({ name: `/${command.name}`, description: command.description }))
      : this.fileSuggestions().map(path => ({ name: clean(`@${path}`), description: '' }))
    this.commandMenuRows.clear()
    if (menu.length && geometry.bodyHeight >= 2) {
      const count = Math.min(7, menu.length, geometry.bodyHeight - 1)
      const selected = Math.min(this.commandSelection, menu.length - 1)
      const start = Math.max(0, selected - count + 1)
      const top = geometry.footerTop - count - 1
      lines[top] = ''
      menu.slice(start, start + count).forEach((item, offset) => {
        const description = item.description && width >= 30 ? `  ${theme.muted(item.description)}` : ''
        const label = truncateAnsi(item.name + ' '.repeat(Math.max(0, (description ? 14 : 0) - displayWidth(item.name))) + description, Math.max(1, width - 2), '…')
        lines[top + offset + 1] = ` ${start + offset === selected ? theme.accent('❯ ' + label) : '  ' + label}`
        this.commandMenuRows.set(top + offset + 1, start + offset)
      })
    }
    this.current = createFrame({ columns, rows, lines, cursor })
    const request = this.request?.value
    const signature = request ? JSON.stringify([request.requestId, request.question, request.options, request.command, request.path, request.reason]) : undefined
    if (this.options.onFrame(this.current, signature) === false) this.visibleRequestActions.clear()
  }
}
