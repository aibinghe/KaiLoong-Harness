import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isRedConversationId } from '@fluxos/geek'
import type { AgentAttachment, AgentRunPhase, ApprovalPolicy, ToolCall } from '@fluxos/contracts/agentTypes'
import { getLocale, t, type MessageKey } from '../i18n'
import { isModelConfigured, type HostEvent, type RewindMode, type SubmitOptions, type TaskItem, type TerminalHost } from '../host/terminalHost'
import {
  createFrame,
  displayWidth,
  padEndAnsi,
  sanitizeText,
  splitGraphemes,
  stripAnsi,
  TranscriptViewportModel,
  truncateAnsi,
  wrapAnsi,
  type TerminalFrame,
} from '../terminal/index.js'
import { matchCommands, parseCommand, type TerminalCommand } from './commands.js'
import { buildOsc52Sequence, exportSessionToFile, extractCopyTarget } from './clipboardExport.js'
import { EFFORT_CHOICES, parseEffortArg, renderContextVisualization, renderDoctorReport } from './diagnostics.js'
import { editInput } from './editorInput.js'
import { backspace, cursorPosition, emptyEditor, insert, layout, moveVertical, type EditorState } from './editorModel.js'
import { insertMention, mentionAt, rankFiles } from './fileMentions.js'
import { describeFileEntry, formatByteSize } from './format.js'
import { BashesForm, DiffForm, EffortForm, ModelForm, ResumeForm, RewindForm, SetupForm, type NativeForm } from './forms.js'
import { InputDecoder, type InputKey } from './input.js'
import {
  computeScreenGeometry,
  dashedRule,
  fittingHint,
  horizontalRule,
  indentRow,
  pairedLine,
} from './layout.js'
import {
  activityGlyph,
  ANIMATION_TICK_MS,
  formatElapsed,
  formatTokenCount,
  shimmerLabel,
  stepDisplayedTokens,
  type ActivityPhase,
} from './motion.js'
import {
  atomicBackspaceChip,
  atomicDeleteChip,
  expandChipAtCursor,
  expandPastedChips,
  formatPasteChip,
  shouldCollapsePaste,
  styleComposerChips,
} from './pastedChips.js'
import { GEEK_BOOT_DURATION_MS, GEEK_BOOT_MIN_VISIBLE_MS, renderGeekArsenalManifest, renderGeekBootOverlay, type GeekBootPhase } from './geekBoot.js'
import { createTranscriptPresentation, renderDiffLine, type TranscriptRow } from './screenPresentation.js'
import { startupHeader } from './startup.js'
import { highlightCodeLine, inferLanguageFromPath } from './syntax.js'
import { pathToFileURL } from 'node:url'
import { glyphs, isGeekTheme, osc8Link, setThemeFlavor, theme } from './theme.js'
import { proposedDiff, sanitizeTerminalText, toolTitle } from './toolPresentation.js'
import { appendBlock, blocksFromTurns, createTranscript, reduceAgentEvent, settleTranscript, shellBlock, type Block } from './transcript.js'
import { TranscriptReader } from './transcriptReader.js'
import { initialVim, vimKey } from './vim.js'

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

interface SubagentView {
  label: string
  turn: number
  activity: string
  startedAt: number
  endedAt?: number
  done: boolean
  ok: boolean
}

const RUN_PHASE_LABEL: Partial<Record<AgentRunPhase, MessageKey>> = {
  thinking: 'run.thinking',
  compacting: 'compact.running',
  tool_running: 'run.tool',
  awaiting_approval: 'run.waiting',
  awaiting_input: 'run.waiting',
  paused: 'run.paused',
  aborting: 'run.stopping',
}

const TASK_MARKS = {
  completed: '✓',
  in_progress: '■',
  failed: '✗',
  pending: '☐',
} satisfies Record<TaskItem['status'], string>

const PERMISSION_KEYS = {
  'allow-once': 'approval.allowOnce',
  'allow-run': 'approval.allowRun',
  'allow-session': 'approval.allowSession',
  deny: 'approval.deny',
} as const

const POLICIES: Record<string, ApprovalPolicy> = { ask: 'ask', agent: 'agent', full: 'full' }
const DIRECT_COMMAND_NAMES = new Set([
  'new', 'clear', 'red', 'geek', 'redmode', 'geekmode', 'arsenal', 'resume', 'rename',
  'plan', 'vibe', 'model', 'effort', 'permissions', 'context', 'compact', 'diff', 'copy',
  'export', 'editor', 'todos', 'bashes', 'memory', 'init', 'mcp', 'cost', 'doctor', 'status',
  'rewind', 'vim', 'statusline', 'motion', 'transcript', 'help', 'exit', 'quit',
])
const ACTIVE_BACKGROUND = new Set(['starting', 'running', 'stopping'])
const FILE_REFRESH_MS = 10_000
const DOUBLE_ESCAPE_MS = 600
const STATUS_REFRESH_MS = 10_000

const isPermission = (request: PendingRequest) =>
  request.options.includes('allow-once') && request.options.includes('deny')

const clean = (text: string) => sanitizeText(text)
const policyLabel = (policy: ApprovalPolicy) =>
  t(policy === 'full' ? 'identity.approval.full' : policy === 'agent' ? 'identity.approval.agent' : 'identity.approval.ask')

function todoLine(item: TaskItem, width: number): string {
  const indent = '  '.repeat(Math.min(item.depth, 4))
  const title = clean(item.title).replace(/\s+/g, ' ')
  const raw = (icon: string) => truncateAnsi(`  ${indent}${icon} ${title}`, width, '…')
  if (item.status === 'completed') return theme.muted(raw(TASK_MARKS.completed))
  if (item.status === 'in_progress') return theme.brand(raw(TASK_MARKS.in_progress))
  if (item.status === 'failed') return theme.error(raw(TASK_MARKS.failed))
  return raw(TASK_MARKS.pending)
}

function mapActivityPhase(key: MessageKey, compacting: boolean, shell: boolean): ActivityPhase {
  if (compacting) return 'compacting'
  if (shell) return 'tool'
  switch (key) {
    case 'run.preparing':
    case 'run.awaitModel':
      return 'requesting'
    case 'run.thinking':
      return 'thinking'
    case 'run.answering':
      return 'responding'
    case 'run.tool':
      return 'tool'
    case 'run.waiting':
      return 'waiting'
    case 'run.paused':
      return 'paused'
    case 'run.stopping':
      return 'stopping'
    default:
      return 'responding'
  }
}

export interface TerminalAppOptions {
  host: TerminalHost
  startup: StartupAction
  version?: string
  columns: number
  rows: number
  onFrame: (frame: TerminalFrame, approvalSignature?: string) => boolean | void
  onExit: () => void
  onInvalidate?: () => void
  onOsc52?: (sequence: string) => void
  onExternalEditor?: (initialDraft: string) => Promise<string | null>
}

/**
 * Rebuilt FluxAgent CLI UI Controller & Compositor.
 * Combines Claude Code's open horizontal-rule composer, condensed scrollable startup lockup,
 * directional glimmer activity bar, and single-rule permission dialog with Codex CLI's
 * semantic reading anchors and Antigravity CLI's crisp statusline & overlay panes.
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
  private stashedDraft?: {
    editor: EditorState
    images: Map<string, AgentAttachment>
    pastedSnippets: Map<string, string>
    vim: ReturnType<typeof initialVim>
    submitOptions?: SubmitOptions
  }
  private draftSubmitOptions?: SubmitOptions
  private historySearch?: { editor: EditorState; matches: string[]; selected: number }
  private showShortcuts = false
  private reader?: TranscriptReader
  private queue: { count: number; latest?: string } = { count: 0 }
  private queueWasPresented = false
  private commandSelection = 0
  private commandMenuMoved = false
  private commandMenuClosed = false
  private commandMenuRows = new Map<number, number>()
  private approvalActionRows = new Map<number, number>()
  private lastActivityRow: number | null = null
  private lastStatusRow: number | null = null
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
  private readonly pastedSnippets = new Map<string, string>()
  private pasteCount = 0
  private vim = initialVim()
  private lastEscapeAt = 0
  private ctrlXArmedAt = 0
  private pendingStreamBuffer = ''
  private streamDrainTimer?: ReturnType<typeof setTimeout>
  private customStatus = ''
  private statusRunning = false
  private statusQueued = false
  private statusTimer?: ReturnType<typeof setInterval>
  private files: string[] | null = null
  private filesAt = 0
  private filesLoading = false
  private runStartedAt = 0
  private lastActivityAt = 0
  private runStartOutput = 0
  private displayedTokens = 0
  private activityLabel: MessageKey = 'run.preparing'
  private columns: number
  private rows: number
  private title = ''
  private exitArmed = false
  private exitTimer?: ReturnType<typeof setTimeout>
  private drawTimer?: ReturnType<typeof setTimeout>
  private approvalRetry?: ReturnType<typeof setTimeout>
  private animation?: ReturnType<typeof setInterval>
  private geekBootStartedAt = 0
  private geekBootTimer?: ReturnType<typeof setInterval>
  private geekBootPhase: GeekBootPhase | null = null
  private geekBootReply: string | undefined
  private geekBootError: string | undefined
  /** The user dismissed the boot frame; do not reopen it when the host reports in. */
  private geekBootDismissed = false
  private suppressRewindEventNotice = false
  private unsubscribe?: () => void
  private destroyed = false
  private transition = false
  private renderedRows: TranscriptRow[] = []
  private sourceRows?: TranscriptRow[]
  private hiddenToolId?: string
  private lastHeaderSig?: string
  private contentTop = 0
  private current?: TerminalFrame
  private readonly decoder: InputDecoder

  private get inputWidth(): number {
    return computeScreenGeometry(this.columns, this.rows, 1).inputWidth
  }

  constructor(private readonly options: TerminalAppOptions) {
    this.columns = options.columns
    this.rows = options.rows
    this.decoder = new InputDecoder(key => this.handle(key))
  }

  start(): void {
    this.syncThemeFlavor()
    this.unsubscribe = this.options.host.subscribe(event => this.onHostEvent(event))
    this.refreshStatus()
    const project = this.options.host.projectMcp()
    if (project.untrusted.length) this.notice('warning', t('mcp.untrustedNotice', { count: project.untrusted.length }))
    this.statusTimer = setInterval(() => { if (!this.busy) this.refreshStatus() }, STATUS_REFRESH_MS)
    if (!isModelConfigured(this.options.host.config)) this.openForm('setup')
    else if (this.options.startup === 'resume') this.openForm('resume')
    else if (this.options.startup === 'continue') {
      this.options.host.continueLatest().then(found => {
        if (!found) this.notice('info', t('conversation.notFound'))
      }, error => this.report(error))
    }
    this.draw()
  }

  get frame(): TerminalFrame | undefined { return this.current }
  write(data: string): void { if (!this.destroyed) this.decoder.write(data) }
  resize(columns: number, rows: number): void { this.columns = columns; this.rows = rows; this.invalidate() }

  dispose(): void {
    this.destroyed = true
    this.stopGeekBoot()
    setThemeFlavor('standard')
    this.unsubscribe?.()
    this.form?.dispose()
    this.presentation.clear()
    this.decoder.dispose()
    clearTimeout(this.drawTimer)
    clearTimeout(this.approvalRetry)
    clearTimeout(this.exitTimer)
    clearTimeout(this.streamDrainTimer)
    clearInterval(this.animation)
    clearInterval(this.statusTimer)
  }

  private flushStreamBuffer(): void {
    clearTimeout(this.streamDrainTimer)
    this.streamDrainTimer = undefined
    if (!this.pendingStreamBuffer) return
    const chunk = this.pendingStreamBuffer
    this.pendingStreamBuffer = ''
    this.transcript = reduceAgentEvent(this.transcript, { type: 'stream:delta', text: chunk }, Date.now())
  }

  private scheduleStreamDrain(): void {
    if (this.streamDrainTimer || !this.pendingStreamBuffer || this.destroyed) return
    this.streamDrainTimer = setTimeout(() => {
      this.streamDrainTimer = undefined
      if (this.destroyed || !this.pendingStreamBuffer) return
      const step = Math.max(24, Math.ceil(this.pendingStreamBuffer.length * 0.55))
      const points = splitGraphemes(this.pendingStreamBuffer)
      const slice = points.slice(0, step).join('')
      this.pendingStreamBuffer = points.slice(step).join('')
      if (slice) {
        this.transcript = reduceAgentEvent(this.transcript, { type: 'stream:delta', text: slice }, Date.now())
        this.invalidate()
      }
      if (this.pendingStreamBuffer) this.scheduleStreamDrain()
    }, 14)
  }

  private isRedSession(): boolean {
    const status = this.options.host.status()
    if (status.flavor) return status.flavor === 'red'
    return isRedConversationId((this.options.host as { conversationId?: string }).conversationId)
  }

  private syncThemeFlavor(): void {
    if (setThemeFlavor(this.isRedSession() ? 'red' : 'standard')) {
      this.presentation.clear()
      this.lastHeaderSig = undefined
      this.options.onInvalidate?.()
    }
  }

  private startGeekBoot(): void {
    this.stopGeekBoot()
    if (this.options.host.settings.reducedMotion) return
    this.geekBootStartedAt = Date.now()
    this.geekBootPhase = null
    this.geekBootReply = undefined
    this.geekBootError = undefined
    this.geekBootDismissed = false
    this.geekBootTimer = setInterval(() => {
      if (this.destroyed) { this.stopGeekBoot(); return }
      // The animation now follows the real host handshake, so a live phase keeps it running
      // past the nominal duration until the kernel reports in.
      const settled = this.geekBootPhase === 'acknowledged'
        || this.geekBootPhase === 'degraded'
        || this.geekBootPhase === 'failed'
      const visibleLongEnough = Date.now() - this.geekBootStartedAt >= GEEK_BOOT_MIN_VISIBLE_MS
      if (settled && visibleLongEnough) {
        this.stopGeekBoot()
      } else if (!settled && Date.now() - this.geekBootStartedAt >= GEEK_BOOT_DURATION_MS * 3) {
        // Safety valve: never hold the full screen hostage if the host stays silent.
        this.stopGeekBoot()
      }
      this.invalidate()
    }, ANIMATION_TICK_MS)
  }

  private stopGeekBoot(): void {
    this.geekBootStartedAt = 0
    this.geekBootPhase = null
    clearInterval(this.geekBootTimer)
    this.geekBootTimer = undefined
  }

  /** Host-reported load phase for the RED CHAT boot handshake. */
  private onGeekBoot(event: Extract<HostEvent, { type: 'geek:boot' }>): void {
    if (event.conversationId !== (this.options.host as { conversationId?: string }).conversationId && this.geekBootStartedAt === 0) return
    this.geekBootPhase = event.status
    if (event.status === 'acknowledged') {
      this.geekBootReply = event.reply
      this.geekBootError = undefined
    } else if (event.status === 'degraded') {
      this.geekBootError = event.error
      this.notice('warning', t('geek.bootHandshakeDegraded', { message: event.error ?? '' }))
    } else if (event.status === 'failed') {
      this.geekBootError = event.error
      this.notice('error', t('geek.bootHandshakeFailed', { message: event.error ?? '' }))
    }
    if (event.title !== undefined) this.title = event.title
    if (event.turns) {
      // The handshake turns are gone from the journal. Keep the banners/details the transcript
      // already carries (session notice, /arsenal, /help) and swap only the conversation turns.
      const preserved = this.transcript.blocks.filter(block => block.kind === 'notice' || block.kind === 'detail')
      this.transcript = preserved.reduce(
        (state, block) => appendBlock(state, block as never),
        blocksFromTurns(event.turns),
      )
      this.viewport.followTail()
    }
    if (this.geekBootStartedAt === 0 && !this.geekBootDismissed) this.startGeekBoot()
    // Repaint from the settled state: the boot frame may have been dismissed before the host
    // reported in, and the HUD layout only stabilises once the handshake result is known.
    this.presentation.clear()
    this.lastHeaderSig = undefined
    this.invalidate()
    this.draw()
  }

  private invalidate(): void {
    if (this.destroyed || this.drawTimer) return
    this.drawTimer = setTimeout(() => {
      this.drawTimer = undefined
      if (!this.destroyed) this.draw()
    }, 16)
  }

  private notice(tone: Tone, text: string): void {
    this.transcript = appendBlock(this.transcript, { kind: 'notice', tone, text })
    this.invalidate()
  }

  private report(error: unknown): void {
    this.notice('error', t('error.prefix', { message: error instanceof Error ? error.message : String(error) }))
  }

  private onHostEvent(event: HostEvent): void {
    const now = Date.now()
    switch (event.type) {
      case 'agent': {
        const agent = event.event
        this.lastActivityAt = now
        if (agent.type === 'ask:user' && agent.requestId) {
          if (this.reader || this.historySearch || this.showShortcuts || this.form) this.decoder.discardPendingEscape()
          this.closeReadingPanels()
          this.form?.dispose()
          this.form = null
          this.visibleRequestActions.clear()
          const value = { ...agent, requestId: agent.requestId, options: agent.options ?? [] }
          this.request = this.request?.value.requestId === value.requestId
            ? {
                ...this.request,
                value,
                mode: !value.options.length && this.request.mode === 'select' ? 'answer' : this.request.mode,
                selected: Math.min(this.request.selected, Math.max(0, value.options.length - 1)),
              }
            : { value, selected: 0, mode: value.options.length ? 'select' : 'answer', editor: emptyEditor(), scroll: 0 }
        } else if (agent.type === 'approval:state' && agent.state !== 'requested' && this.request?.value.requestId === agent.requestId) {
          this.request = null
        }

        if (agent.type === 'run:state') this.activityLabel = RUN_PHASE_LABEL[agent.state.phase] ?? this.activityLabel
        else if (agent.type === 'stream:start') this.activityLabel = 'run.awaitModel'
        else if (agent.type === 'stream:thinking_delta') this.activityLabel = 'run.thinking'
        else if (agent.type === 'stream:delta') this.activityLabel = 'run.answering'
        else if (agent.type === 'tool:call') this.activityLabel = 'run.tool'

        if (agent.type.startsWith('task:') || agent.type === 'work:execution') this.tasks = this.options.host.tasks()
        if (agent.type.startsWith('runtime-task:')) this.countBackground()
        if (agent.type === 'subagent:start') {
          this.subagents.set(agent.agentId, {
            label: agent.label || agent.agentType,
            turn: 0,
            activity: agent.objective,
            startedAt: now,
            done: false,
            ok: true,
          })
        } else if (agent.type === 'subagent:progress') {
          this.onSubagentProgress(agent.agentId, agent.event)
        } else if (agent.type === 'subagent:end') {
          const view = this.subagents.get(agent.agentId)
          if (view) { view.done = true; view.ok = agent.ok; view.endedAt = now }
        }
        if (agent.type === 'stream:delta') {
          if (!this.options.host.settings.reducedMotion && agent.text.length > 36) {
            const graphemes = splitGraphemes(agent.text)
            const immediateCount = Math.max(16, Math.ceil(graphemes.length * 0.45))
            const immediate = graphemes.slice(0, immediateCount).join('')
            this.pendingStreamBuffer += graphemes.slice(immediateCount).join('')
            this.transcript = reduceAgentEvent(this.transcript, { type: 'stream:delta', text: immediate }, now)
            this.scheduleStreamDrain()
          } else {
            this.flushStreamBuffer()
            this.transcript = reduceAgentEvent(this.transcript, agent, now)
          }
        } else {
          this.flushStreamBuffer()
          this.transcript = reduceAgentEvent(this.transcript, agent, now)
        }
        break
      }
      case 'run':
        this.flushStreamBuffer()
        this.busy = event.status === 'started'
        if (this.busy) {
          this.tasks = this.options.host.tasks()
          this.subagents.clear()
          this.startActivity()
        } else {
          clearInterval(this.animation)
          this.request = null
          const outcome = event.settlement?.outcome ?? 'completed'
          this.transcript = settleTranscript(this.transcript, outcome, now)
          if (outcome === 'interrupted' || outcome === 'cancelled') this.notice('warning', t('run.stopped'))
          if (outcome === 'failed') this.notice('error', t('run.failed', { message: event.settlement?.error ?? '' }))
        }
        break
      case 'input':
        this.notice('info', t('run.steered'))
        break
      case 'queue':
        this.queue = event
        break
      case 'conversation': {
        this.closeReadingPanels()
        this.syncThemeFlavor()
        const isRed = event.flavor === 'red' || this.isRedSession()
        if (event.reason === 'new' && isRed) this.startGeekBoot()
        else if (event.reason !== 'new') this.stopGeekBoot()
        this.queue = { count: 0 }
        if (event.reason !== 'rewound') {
          this.stashedDraft = undefined
          this.draftSubmitOptions = undefined
          this.pastedSnippets.clear()
        }
        this.transcript = blocksFromTurns(event.turns)
        if (event.reason !== 'rewound') this.title = event.title ?? ''
        this.tasks = this.options.host.tasks()
        this.countBackground()
        this.request = null
        this.expanded.clear()
        this.selectedBlockId = undefined
        this.viewport.followTail()
        if (event.reason !== 'rewound') {
          this.notice(
            event.reason === 'new' && isRed ? 'success' : 'info',
            event.reason === 'new'
              ? t(isRed ? 'conversation.newRed' : 'conversation.new')
              : t('conversation.switched', { title: event.title || t('resume.untitled') }),
          )
        } else if (!this.suppressRewindEventNotice) {
          this.notice('warning', t('rewind.done'))
        }
        break
      }
      case 'persistence':
        if (event.error) this.notice('error', t('error.persistence', { message: event.error }))
        break
      case 'config':
        this.scheduleActivity()
        break
      case 'compaction':
        this.onCompaction(event)
        break
      case 'geek:boot':
        this.onGeekBoot(event)
        break
    }
    if (event.type !== 'agent' && event.type !== 'input' && event.type !== 'queue' && event.type !== 'persistence') {
      this.refreshStatus()
    }
    this.invalidate()
  }

  private refreshStatus(): void {
    const host = this.options.host
    if (!host.settings.statusLine?.command) { this.customStatus = ''; return }
    if (this.statusRunning) { this.statusQueued = true; return }
    this.statusRunning = true
    const status = host.status()
    const percent = status.contextWindow > 0 ? Math.min(100, Math.round((status.contextTokens / status.contextWindow) * 100)) : null
    host.statusLine({
      model: status.model,
      provider: status.provider,
      mode: status.mode,
      approvalPolicy: status.approvalPolicy,
      workspace: host.workspacePath,
      conversationId: host.conversationId,
      title: this.title,
      busy: this.busy,
      context: { tokens: status.contextTokens, window: status.contextWindow, percent },
      usage: host.usage(),
      git: status.git.enabled && status.git.snapshot ? { branch: status.git.snapshot.branch, clean: status.git.snapshot.clean } : null,
    }).then(text => {
      if (!this.destroyed) {
        this.customStatus = text
        this.invalidate()
      }
    }).finally(() => {
      this.statusRunning = false
      if (this.statusQueued && !this.destroyed) {
        this.statusQueued = false
        this.refreshStatus()
      }
    })
  }

  private onSubagentProgress(
    id: string,
    event: Extract<Extract<HostEvent, { type: 'agent' }>['event'], { type: 'subagent:progress' }>['event'],
  ): void {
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
    const now = Date.now()
    this.runStartedAt = now
    this.lastActivityAt = now
    this.runStartOutput = this.options.host.usage().output
    this.displayedTokens = 0
    this.activityLabel = 'run.preparing'
    this.scheduleActivity()
  }

  private scheduleActivity(): void {
    clearInterval(this.animation)
    if (!this.busy && !this.shellCommand) return
    const reduced = Boolean(this.options.host.settings.reducedMotion)
    this.animation = setInterval(() => {
      if (!this.form && !this.request && !this.reader && !this.historySearch && !this.showShortcuts && this.viewport.following) {
        if (!this.shellCommand) {
          const actual = Math.max(0, this.options.host.usage().output - this.runStartOutput)
          this.displayedTokens = reduced ? actual : stepDisplayedTokens(this.displayedTokens, actual)
        }
        this.invalidate()
      }
    }, reduced ? 1_000 : ANIMATION_TICK_MS)
  }

  private onCompaction(event: Extract<HostEvent, { type: 'compaction' }>): void {
    if (event.status === 'started') {
      this.busy = this.compacting = true
      this.startActivity()
      return
    }
    this.busy = this.compacting = false
    clearInterval(this.animation)
    const percent = (tokens?: number) => event.window && tokens ? Math.min(100, Math.round((tokens / event.window) * 100)) : null
    const before = percent(event.before), after = percent(event.after)
    if (event.status === 'completed') {
      this.notice('success', before !== null && after !== null && after < before ? t('compact.done', { before, after }) : t('compact.doneUnknown'))
    } else if (event.status === 'unchanged') this.notice('info', t('compact.unchanged'))
    else if (event.status === 'interrupted') this.notice('warning', t('compact.interrupted'))
    else this.notice('error', t('compact.failed', { message: event.error ?? '' }))
  }

  private openForm(kind: 'setup' | 'resume' | 'model' | 'bashes' | 'rewind' | 'effort' | 'diff'): void {
    this.closeReadingPanels()
    this.form?.dispose()
    const callbacks = {
      onChange: () => this.invalidate(),
      onClose: () => { this.form?.dispose(); this.form = null; this.invalidate() },
      onNotice: (text: string) => this.notice('success', text),
      onSetup: () => this.openForm('setup'),
      onDetail: (title: string, text: string) => this.detail(title, text),
      onRewind: (turnId: string, mode?: RewindMode) => this.rewind(turnId, mode),
    }
    this.form = kind === 'setup' ? new SetupForm(this.options.host, callbacks)
      : kind === 'resume' ? new ResumeForm(this.options.host, callbacks)
      : kind === 'model' ? new ModelForm(this.options.host, callbacks)
      : kind === 'bashes' ? new BashesForm(this.options.host, callbacks)
      : kind === 'effort' ? new EffortForm(this.options.host, callbacks)
      : kind === 'diff' ? new DiffForm(this.options.host, callbacks)
      : new RewindForm(this.options.host, callbacks)
    this.invalidate()
  }

  private copyFromTranscript(rawArg = ''): void {
    const extracted = extractCopyTarget(this.transcript, rawArg)
    if (!extracted) {
      this.notice('info', t('copy.empty'))
      return
    }
    const osc52 = buildOsc52Sequence(extracted.text)
    if (osc52) this.options.onOsc52?.(osc52)
    const reportSuccess = () => {
      if (extracted.kind === 'code') {
        const lang = extracted.language ? ` · ${extracted.language}` : ''
        this.notice('success', t('copy.codeOk', { index: extracted.index ?? 1, lang, lines: extracted.lineCount }))
      } else {
        this.notice('success', t('copy.replyOk', { lines: extracted.lineCount }))
      }
    }
    this.options.host.copyText(extracted.text).then(ok => {
      if (this.destroyed) return
      if (ok || osc52) reportSuccess()
      else this.notice('warning', t('copy.failed'))
    }, () => {
      if (this.destroyed) return
      if (osc52) reportSuccess()
      else this.notice('warning', t('copy.failed'))
    })
  }

  private launchExternalEditor(): boolean {
    if (!this.options.onExternalEditor) {
      this.notice('warning', t('editor.unavailable'))
      return false
    }
    const initial = expandPastedChips(this.editor.value, this.pastedSnippets)
    this.options.onExternalEditor(initial).then(result => {
      if (this.destroyed || result === null) return
      const cleaned = sanitizeTerminalText(result).replace(/\r\n?/g, '\n').replace(/\n$/, '')
      this.pastedSnippets.clear()
      this.editor = emptyEditor(cleaned)
      this.vim = initialVim()
      const lineCount = cleaned ? cleaned.split('\n').length : 0
      if (cleaned) this.notice('info', t('editor.updated', { lines: lineCount }))
      this.invalidate()
    }, error => this.report(error))
    return true
  }

  private knownChips(): Set<string> {
    return new Set([...this.images.keys(), ...this.pastedSnippets.keys()])
  }

  private hasActivePasteChip(text = this.editor.value): boolean {
    if (!this.pastedSnippets.size || !text.includes('[')) return false
    for (const label of this.pastedSnippets.keys()) {
      if (text.includes(label)) return true
    }
    return false
  }

  private submit(): void {
    if (this.transition) return
    const rawValue = this.editor.value.trim()
    if (!rawValue) return
    const value = expandPastedChips(rawValue, this.pastedSnippets)
    let accepted = true
    try {
      if (!this.draftSubmitOptions && value.startsWith('/') && !value.startsWith('//')) accepted = this.command(value)
      else if (!this.draftSubmitOptions && value.startsWith('!') && value.slice(1).trim()) accepted = this.runShell(value.slice(1).trim())
      else {
        const images = [...this.images].filter(([label]) => value.includes(label))
        const prompt = !this.draftSubmitOptions && value.startsWith('//') ? value.slice(1) : value
        this.send(prompt, { ...this.draftSubmitOptions, images: images.map(([, image]) => image), imageLabels: images.map(([label]) => label) })
        this.images.clear()
        this.pastedSnippets.clear()
        this.draftSubmitOptions = undefined
      }
    } catch (error) {
      accepted = false
      this.report(error)
    }
    if (accepted) {
      if (this.history.at(-1) !== value) this.history = [...this.history, value].slice(-200)
      this.historyIndex = null
      this.editor = emptyEditor()
      this.pastedSnippets.clear()
      this.vim = initialVim()
    }
  }

  private rewind(turnId: string, mode: RewindMode = 'conversation'): void {
    try {
      const host = this.options.host
      this.suppressRewindEventNotice = true
      const result = typeof host.rewindWithOptions === 'function'
        ? host.rewindWithOptions(turnId, mode)
        : { mode: 'conversation' as const, prompt: host.rewindTo(turnId), restoredFiles: [], skippedFiles: [] }
      if (result.mode === 'both' || result.mode === 'conversation') {
        this.editor = emptyEditor(result.prompt ?? '')
        this.vim = initialVim()
        this.images.clear()
        this.pastedSnippets.clear()
        this.draftSubmitOptions = undefined
      }
      if (result.mode === 'both') {
        this.notice('success', t('rewind.doneBoth', { count: result.restoredFiles.length }))
      } else if (result.mode === 'code') {
        this.notice('success', t('rewind.doneCode', { count: result.restoredFiles.length }))
      } else {
        this.notice('info', t('rewind.done'))
      }
      if (result.skippedFiles.length > 0) {
        this.notice('warning', t('rewind.skippedFiles', { count: result.skippedFiles.length }))
      }
    } catch (error) {
      this.report(error)
    } finally {
      this.suppressRewindEventNotice = false
    }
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
      case 'clear': {
        if (this.busy) { this.notice('warning', t('conversation.busy')); return false }
        const normalizedArgs = args.replace(/\s+/g, ' ').trim().toLowerCase()
        if (normalizedArgs && normalizedArgs !== 'red chat') {
          this.notice('warning', t('conversation.newUsage'))
          return false
        }
        const targetFlavor = normalizedArgs === 'red chat' ? 'red' : 'standard'
        this.transition = true
        this.options.host.newConversation(targetFlavor).catch(error => this.report(error)).finally(() => {
          this.transition = false
          this.invalidate()
        })
        return true
      }
      case 'red':
      case 'geek':
      case 'redmode':
      case 'geekmode':
        this.notice('warning', t('geek.cannotSwitch'))
        return true
      case 'arsenal': {
        if (!this.isRedSession()) {
          this.notice('warning', t('geek.onlyInRed'))
          return false
        }
        const arsenal = this.options.host.geekArsenal()
        const sessionId = (this.options.host as { conversationId?: string }).conversationId ?? 'red-session'
        const manifest = renderGeekArsenalManifest(arsenal, sessionId, Math.max(60, this.columns - 6))
        this.detail(t('geek.arsenalTitle'), manifest)
        return true
      }
      case 'resume':
        if (this.busy) { this.notice('warning', t('conversation.busy')); return false }
        this.openForm('resume')
        return true
      case 'rename': {
        if (!args) { this.notice('info', t('conversation.renameUsage')); return false }
        const id = this.options.host.conversationId
        this.options.host.renameConversation(id, args).then(ok => {
          if (ok && !this.destroyed && this.options.host.conversationId === id) {
            this.title = args
            this.notice('success', t('conversation.renamed', { title: args }))
          }
        }, error => this.report(error))
        return true
      }
      case 'plan':
      case 'vibe':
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
        const text = tasks.map(task => `${'  '.repeat(task.depth)}${TASK_MARKS[task.status]} ${clean(task.title)}`).join('\n')
        this.transcript = appendBlock(this.transcript, { kind: 'detail', title: t('todos.title', { done, total: tasks.length }), text })
        this.viewport.followTail()
        return true
      }
      case 'bashes':
        this.openForm('bashes')
        return true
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
        } else if (args.toLowerCase() === 'off' || args.toLowerCase() === 'reset' || args.toLowerCase() === 'delete') {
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
        const rows = files.map(file => {
          const base = t('memory.row', { label: file.label, source: file.source, count: file.items })
          return file.sizeBytes !== undefined ? `${base} · ${formatByteSize(file.sizeBytes)}` : base
        })
        this.detail(t('memory.title'), rows.join('\n'))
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
        const lines = host.mcpServers().map(server => {
          const base = t('mcp.row', { name: server.name, status: server.status, tools: server.tools })
          const endpoint = server.endpoint ? ` (${truncateAnsi(clean(server.endpoint), 52, '…')})` : ''
          const transportInfo = server.transport ? ` · ${server.transport}${endpoint}` : ''
          return base + transportInfo + (server.error ? `\n  ${server.error}` : '')
        })
        if (project.digest) {
          lines.push('', t('mcp.untrustedTitle'))
          for (const server of project.untrusted) lines.push(`  ${server.name} · ${server.url || [server.command, ...(server.args ?? [])].filter(Boolean).join(' ')}`)
          lines.push(t('mcp.trustHint', { digest: project.digest.slice(0, 12) }))
        }
        for (const error of project.errors) lines.push(t('mcp.settingsError', { error }))
        if (!lines.length) { this.notice('info', t('mcp.none', { path: host.mcpSettingsPath })); return true }
        this.detail(t('mcp.title'), lines.join('\n').replace(/^\n+/, ''))
        return true
      }
      case 'cost': {
        const zh = getLocale() === 'zh-CN'
        const usage = this.options.host.usage()
        const status = this.options.host.status()
        const pct = status.contextWindow > 0 && status.contextTokens > 0
          ? ` (${Math.min(100, Math.round((status.contextTokens / status.contextWindow) * 100))}%)`
          : ''
        const context = status.contextWindow > 0
          ? `${status.contextTokens.toLocaleString()} / ${status.contextWindow.toLocaleString()} tokens${pct}`
          : '—'
        const userTurns = this.transcript.blocks.filter(b => b.kind === 'user').length
        const toolCalls = this.transcript.blocks.filter(b => b.kind === 'tool').length
        const sizeBytes = this.options.host.sessionSizeBytes?.() ?? 0
        const statsLine = zh
          ? `会话统计：${userTurns} 轮提问 · ${toolCalls} 次工具${sizeBytes > 0 ? ` · 存储 ${formatByteSize(sizeBytes)}` : ''}`
          : `Session: ${userTurns} turn(s) · ${toolCalls} tool call(s)${sizeBytes > 0 ? ` · ${formatByteSize(sizeBytes)} on disk` : ''}`
        const body = t('cost.body', {
          model: status.provider ? `${status.provider} / ${status.model}` : status.model,
          input: usage.input.toLocaleString(),
          output: usage.output.toLocaleString(),
          context,
        })
        this.detail(t('cost.title'), `${body}\n${statsLine}`)
        return true
      }
      case 'context': {
        const host = this.options.host
        this.detail(t('context.title'), renderContextVisualization({
          status: host.status(),
          usage: host.usage(),
          memoryFiles: host.memoryFiles(),
          transcript: this.transcript,
          compactedSegments: host.compactedSegmentsCount(),
          width: Math.max(40, this.columns - 6),
        }))
        return true
      }
      case 'effort': {
        if (!args) {
          if (this.busy) { this.notice('warning', t('effort.busy')); return false }
          this.openForm('effort')
          return true
        }
        if (this.busy) { this.notice('warning', t('effort.busy')); return false }
        const parsed = parseEffortArg(args)
        if (!parsed) { this.notice('warning', t('effort.invalid', { value: clean(args) })); return false }
        this.options.host.setReasoningEffort(parsed)
        const choice = EFFORT_CHOICES.find(item => item.value === parsed)
        const zh = getLocale() === 'zh-CN'
        const label = choice ? (zh ? choice.labelZh : choice.labelEn) : parsed
        this.notice('success', t('effort.saved', { effort: label }))
        return true
      }
      case 'diff':
        this.openForm('diff')
        return true
      case 'copy':
        this.copyFromTranscript(args)
        return true
      case 'export': {
        if (!this.transcript.blocks.length) {
          this.notice('info', t('export.empty'))
          return true
        }
        const exported = exportSessionToFile({
          workspacePath: this.options.host.workspacePath,
          rawTarget: args,
          title: this.title,
          model: this.options.host.status().model,
          transcript: this.transcript,
        })
        let linkedPath = exported.displayPath
        try { linkedPath = osc8Link(exported.displayPath, pathToFileURL(exported.fullPath).href) } catch {}
        this.notice('success', t('export.saved', { path: linkedPath, count: exported.blockCount }))
        return true
      }
      case 'doctor':
      case 'status': {
        const host = this.options.host
        this.detail(t('doctor.title'), renderDoctorReport({
          version: this.options.version,
          workspacePath: host.workspacePath,
          status: host.status(),
          baseUrl: host.config.baseUrl ?? '',
          configured: isModelConfigured(host.config),
          memoryFiles: host.memoryFiles(),
          skillsCount: host.skills().length,
          mcpServers: host.mcpServers(),
          projectMcp: host.projectMcp(),
          columns: this.columns,
          rows: this.rows,
          reducedMotion: Boolean(host.settings.reducedMotion),
          vimMode: Boolean(host.settings.vim),
        }))
        return true
      }
      case 'editor':
        return this.launchExternalEditor()
      case 'motion': {
        const host = this.options.host
        if (args && args !== 'on' && args !== 'off') { this.notice('warning', t('motion.usage')); return false }
        if (args) host.updateSettings({ reducedMotion: args === 'off' })
        this.notice('info', t(host.settings.reducedMotion ? 'motion.off' : 'motion.on'))
        return true
      }
      case 'transcript':
        this.openReader()
        return true
      case 'help': {
        const skills = this.options.host.skills()
        this.detail('FluxAgent', t('app.help') + (skills.length ? `\n\n${t('help.skills', { commands: skills.map(skill => `/${skill.command}`).join('  ') })}` : ''))
        return true
      }
      case 'exit':
      case 'quit':
        this.options.onExit()
        return true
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
    const block = this.transcript.blocks.find(item => item.id === this.selectedBlockId && available.has(item.id) && item.kind === kind)
      ?? this.transcript.blocks.findLast(item => item.kind === kind && available.has(item.id))
    if (!block) { this.notice('info', t(kind === 'tool' ? 'tool.noOutput' : 'thinking.none')); return }
    if (this.expanded.has(block.id)) this.expanded.delete(block.id)
    else this.expanded.add(block.id)
    this.selectedBlockId = block.id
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

  private closeReadingPanels(): void {
    this.reader = undefined
    this.historySearch = undefined
    this.showShortcuts = false
  }

  private openReader(): void {
    this.closeReadingPanels()
    this.reader = new TranscriptReader()
  }

  private stashDraft(): void {
    if (this.editor.value) {
      if (this.stashedDraft) { this.notice('info', t('input.stashOccupied')); return }
      this.stashedDraft = {
        editor: this.editor,
        images: new Map(this.images),
        pastedSnippets: new Map(this.pastedSnippets),
        vim: this.vim,
        submitOptions: this.draftSubmitOptions,
      }
      this.editor = emptyEditor()
      this.images.clear()
      this.pastedSnippets.clear()
      this.draftSubmitOptions = undefined
      this.vim = initialVim()
    } else if (this.stashedDraft) {
      this.editor = this.stashedDraft.editor
      this.vim = this.stashedDraft.vim
      this.draftSubmitOptions = this.stashedDraft.submitOptions
      for (const [label, image] of this.stashedDraft.images) this.images.set(label, image)
      for (const [label, snippet] of this.stashedDraft.pastedSnippets) this.pastedSnippets.set(label, snippet)
      this.stashedDraft = undefined
    }
    this.historyIndex = null
    this.commandMenuClosed = false
  }

  private searchHistory(editor: EditorState) {
    const needle = editor.value.trim().toLocaleLowerCase()
    const earlier = this.transcript.blocks.flatMap(block => block.kind === 'user' ? [block.text] : [])
    return [...new Set([...earlier, ...this.history].reverse())].filter(value => value.toLocaleLowerCase().includes(needle))
  }

  private handleHistorySearch(key: InputKey): void {
    const search = this.historySearch!
    if (key.name === 'escape' || (key.ctrl && key.name === 'c')) this.historySearch = undefined
    else if (key.name === 'enter' && !key.shift && !key.alt) {
      const match = search.matches[search.selected]
      if (match !== undefined) {
        this.editor = emptyEditor(match)
        this.historyIndex = null
        this.images.clear()
        this.draftSubmitOptions = undefined
        this.vim = initialVim()
        this.historySearch = undefined
      }
    } else if (key.name === 'up' || key.name === 'down' || (key.ctrl && key.name === 'r')) {
      const delta = key.name === 'down' ? -1 : 1
      if (search.matches.length) search.selected = (search.selected + delta + search.matches.length) % search.matches.length
    } else {
      search.editor = editInput(search.editor, key, this.inputWidth)
      search.matches = this.searchHistory(search.editor)
      search.selected = 0
    }
  }

  private recallQueue(): boolean {
    const draft = this.options.host.takeQueuedDraft()
    if (!draft) return false
    this.editor = emptyEditor(draft.text)
    this.vim = initialVim()
    this.historyIndex = null
    this.images.clear()
    this.draftSubmitOptions = { skill: draft.options.skill, shellResults: draft.options.shellResults }
    draft.options.images?.forEach((image, index) => {
      const label = draft.options.imageLabels?.[index]
      if (label) this.images.set(label, image)
      else this.attachImage(image)
    })
    return true
  }

  private handle(key: InputKey): void {
    this.flushStreamBuffer()
    if (key.name === 'themechange') {
      this.presentation.clear()
      this.options.onInvalidate?.()
      this.draw()
      return
    }
    if (this.geekBootStartedAt > 0) {
      // Any key dismisses the boot frame; the load itself keeps running in the host.
      this.geekBootDismissed = true
      this.stopGeekBoot()
      if (key.name === 'escape' || key.name === 'click' || (key.name === 'text' && key.text === ' ')) {
        this.invalidate()
        return
      }
    }
    if (key.ctrl && key.name === 'l') { this.options.onInvalidate?.(); this.draw(); return }
    if (this.reader) {
      if (this.reader.handle(key) === 'close') this.reader = undefined
      this.invalidate()
      return
    }
    if (this.historySearch) { this.handleHistorySearch(key); this.invalidate(); return }
    if (this.showShortcuts) {
      if (!key.paste && (key.name === 'escape' || key.name === 'click' || (key.ctrl && key.name === 'c') || key.text === '?')) {
        this.showShortcuts = false
      }
      this.invalidate()
      return
    }
    if (key.ctrl && key.name === 'c') {
      if (this.busy) { this.options.host.stop(); return }
      if (this.shellCommand) { this.options.host.stopShell(); return }
      if (this.form) { this.options.onExit(); return }
      if (this.editor.value) {
        this.editor = emptyEditor()
        this.images.clear()
        this.pastedSnippets.clear()
        this.draftSubmitOptions = undefined
      } else if (this.exitArmed) {
        this.options.onExit()
        return
      } else {
        this.exitArmed = true
        this.exitTimer = setTimeout(() => { this.exitArmed = false; this.invalidate() }, 1_500)
      }
      this.invalidate()
      return
    }
    if (key.ctrl && key.name === 'd' && !this.editor.value) { this.options.onExit(); return }
    if (this.form) { this.form.handle(key); this.invalidate(); return }

    if (!this.request && !key.paste) {
      if (this.ctrlXArmedAt > 0) {
        const armed = Date.now() - this.ctrlXArmedAt <= 1_500
        this.ctrlXArmedAt = 0
        if (armed && ((key.ctrl && key.name === 'e') || (!key.ctrl && !key.alt && key.text === 'e'))) {
          this.launchExternalEditor()
          this.invalidate()
          return
        }
      }
      if (key.ctrl && key.name === 'x') {
        this.ctrlXArmedAt = Date.now()
        return
      }
      if (key.ctrl && key.name === 'y') {
        this.copyFromTranscript('')
        this.invalidate()
        return
      }
      if (key.alt && key.text === 'o') { this.openReader(); this.invalidate(); return }
      if (key.ctrl && key.name === 's') { this.stashDraft(); this.invalidate(); return }
      if (key.ctrl && key.name === 'g') {
        const expanded = expandChipAtCursor(this.editor, this.pastedSnippets)
        if (expanded) {
          this.editor = expanded
          this.invalidate()
          return
        }
      }
      if (key.ctrl && key.name === 'r') {
        const editor = emptyEditor()
        this.historySearch = { editor, matches: this.searchHistory(editor), selected: 0 }
        this.invalidate()
        return
      }
      if (!this.editor.value && !key.ctrl && !key.alt && key.text === '?') {
        this.showShortcuts = true
        this.invalidate()
        return
      }
      if (!this.editor.value && this.viewport.following && (this.queue.count || this.queueWasPresented) && !key.ctrl && !key.alt && key.name === 'up') {
        if (!this.recallQueue()) this.notice('info', t('input.queueGone'))
        this.invalidate()
        return
      }
    }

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
      const cleanPaste = sanitizeTerminalText(key.text)
      if (shouldCollapsePaste(cleanPaste)) {
        const chip = formatPasteChip(++this.pasteCount, cleanPaste, getLocale())
        this.pastedSnippets.set(chip, cleanPaste)
        this.editor = insert(this.editor, `${chip} `)
        this.commandSelection = 0
        this.commandMenuClosed = false
        this.invalidate()
        return
      }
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
        this.commandMenuMoved = true
        this.invalidate()
        return
      }
      if (key.name === 'tab' || key.name === 'enter') {
        const typedCmd = this.editor.value.slice(1).trim().toLowerCase()
        if (key.name === 'enter' && !this.commandMenuMoved && DIRECT_COMMAND_NAMES.has(typedCmd)) {
          this.commandMenuClosed = true
          this.submit()
          this.invalidate()
          return
        }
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
    } else if (key.ctrl && key.name === 'home') {
      this.viewport.scroll(-this.viewport.total)
    } else if (key.ctrl && key.name === 'end') {
      this.viewport.followTail()
      this.selectedBlockId = undefined
    } else if (key.ctrl && key.name === 'o') {
      this.toggle('tool')
    } else if (key.ctrl && key.name === 't') {
      this.toggle('thinking')
    } else if (key.alt && (key.name === 'up' || key.name === 'down')) {
      this.selectTool(key.name === 'up' ? -1 : 1)
    } else if (key.name === 'click' && key.row !== undefined && !this.viewport.following && key.row === this.lastActivityRow) {
      this.viewport.followTail()
      this.selectedBlockId = undefined
    } else if (key.name === 'click' && key.row !== undefined && !this.request && !this.editor.value && key.row === this.lastStatusRow && (key.column ?? 99) <= 16) {
      this.showShortcuts = true
    } else if (key.name === 'click' && key.row !== undefined && this.request?.mode === 'select' && this.approvalActionRows.has(key.row)) {
      const idx = this.approvalActionRows.get(key.row)!
      const options = this.requestOptions(this.request.value)
      const option = options[idx]
      if (option) {
        if (this.request.selected !== idx || !this.visibleRequestActions.has(idx)) {
          this.request.selected = idx
        } else if (option.value === 'deny') {
          this.request.mode = 'deny'
          this.request.editor = emptyEditor()
        } else {
          this.answerRequest(option.value)
        }
      }
    } else if (key.name === 'click' && key.row !== undefined && key.row >= this.contentTop && key.row < this.contentTop + this.viewport.height) {
      const row = this.renderedRows[this.viewport.offset + key.row - this.contentTop]
      if (row?.toggleable) {
        if (row.kind === 'user') {
          if (this.expanded.has(row.blockId)) this.expanded.delete(row.blockId)
          else this.expanded.add(row.blockId)
          this.draw()
        } else {
          this.selectedBlockId = row.blockId
          this.toggle(row.kind === 'thinking' ? 'thinking' : 'tool')
        }
      }
    } else if (this.request) {
      this.handleRequest(key)
    } else if (key.name === 'tab' && key.shift) {
      try { this.options.host.cyclePermissionMode() } catch (error) { this.report(error) }
    } else if (key.name === 'escape') {
      if (!this.viewport.following) {
        this.viewport.followTail()
        this.selectedBlockId = undefined
      } else if (this.busy) {
        this.options.host.stop()
      } else if (this.shellCommand) {
        this.options.host.stopShell()
      } else if (!this.editor.value) {
        const now = Date.now()
        if (now - this.lastEscapeAt < DOUBLE_ESCAPE_MS) {
          this.lastEscapeAt = 0
          this.openForm('rewind')
        } else {
          this.lastEscapeAt = now
        }
      }
    } else if (key.name === 'enter' && !key.alt && !key.shift) {
      if (this.editor.value.slice(0, this.editor.cursor).endsWith('\\')) this.editor = insert(backspace(this.editor), '\n')
      else this.submit()
    } else if ((key.name === 'up' || key.name === 'down') && !key.ctrl && !key.alt) {
      this.browseHistory(key.name === 'up' ? -1 : 1)
    } else if (key.name === 'tab' && !key.ctrl && !key.alt && !key.shift && !key.paste) {
      if (this.editor.value.startsWith('/')) {
        const matches = matchCommands(this.editor.value.slice(1), this.options.host.skills(), this.isRedSession())
        if (matches.length === 1) this.editor = emptyEditor(`/${matches[0]!.name} `)
      } else {
        const ghost = this.computeInlineGhost(this.editor.value, this.editor.cursor, [])
        if (ghost) this.editor = emptyEditor(this.editor.value + ghost)
      }
    } else if (key.name === 'backspace' && !key.ctrl && !key.alt && !key.paste) {
      this.editor = atomicBackspaceChip(this.editor, this.knownChips()) ?? editInput(this.editor, key, this.inputWidth, true)
    } else if (key.name === 'delete' && !key.ctrl && !key.alt && !key.paste) {
      this.editor = atomicDeleteChip(this.editor, this.knownChips()) ?? editInput(this.editor, key, this.inputWidth, true)
    } else {
      this.editor = editInput(this.editor, key, this.inputWidth, true)
    }

    if (previousInput !== this.editor.value) {
      this.commandSelection = 0
      this.commandMenuMoved = false
      this.commandMenuClosed = false
      if (!this.editor.value) {
        this.images.clear()
        this.pastedSnippets.clear()
        this.draftSubmitOptions = undefined
      }
    }
    this.invalidate()
  }

  private commandSuggestions() {
    if (this.form || this.request || this.historySearch || this.showShortcuts || this.draftSubmitOptions || this.commandMenuClosed) {
      return []
    }
    const raw = this.editor.value
    if (!/^\/(?:[^\s]*|new\s+[a-z\s]*)$/i.test(raw)) return []
    return matchCommands(raw.slice(1), this.options.host.skills(), this.isRedSession())
  }

  private fileSuggestions(): string[] {
    if (this.form || this.request || this.historySearch || this.showShortcuts || this.commandMenuClosed) return []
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
      if (next >= this.history.length) {
        this.historyIndex = null
        this.editor = emptyEditor(this.historyDraft)
        return
      }
      this.historyIndex = next
    }
    this.editor = emptyEditor(this.history[this.historyIndex])
  }

  private handleRequest(key: InputKey): void {
    const request = this.request!
    if (key.paste && request.mode === 'select') return
    if (request.mode !== 'select') {
      if (key.name === 'escape') {
        if (request.value.options.length) { request.mode = 'select'; request.editor = emptyEditor() }
        else this.options.host.stop()
      } else if (key.name === 'enter' && !key.alt && !key.shift) {
        if (request.mode === 'deny') this.answerRequest('deny', request.editor.value.trim())
        else if (request.editor.value.trim()) this.answerRequest(request.editor.value.trim())
      } else {
        request.editor = editInput(request.editor, key, this.inputWidth)
      }
      return
    }
    const options = this.requestOptions(request.value)
    if (key.name === 'escape') { this.options.host.stop(); return }
    if (key.name === 'up') request.selected = (request.selected + options.length - 1) % options.length
    else if (key.name === 'down') request.selected = (request.selected + 1) % options.length
    else if (key.name === 'tab' && !isPermission(request.value)) request.mode = 'answer'
    else if (!key.ctrl && !key.alt && !key.shift && (key.name === 'enter' || (key.name === 'text' && /^[1-9]$/.test(key.text ?? '')))) {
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
      const label = isPermission(request) && value in PERMISSION_KEYS
        ? t(PERMISSION_KEYS[value as keyof typeof PERMISSION_KEYS])
        : value
      return { value, label }
    })
  }

  /**
   * Permission & Question Dialog modelled on Claude Code `PermissionDialog.tsx`:
   * single top horizontal rule in `focus` accent, bold header + action subtitle,
   * indented command or dashed-frame diff preview, numbered choices (`❯ 1. ...`).
   */
  private renderApprovalDialog(width: number, height: number): string[] {
    const state = this.request!
    const request = state.value
    const call: ToolCall | undefined = this.transcript.calls[request.requestId]
    const title = call ? toolTitle(call) : { verb: request.toolName ?? t('question.title'), target: '' }
    const permission = isPermission(request)

    this.visibleRequestActions.clear()
    if (height < (permission ? 5 : 3) || width < 22) {
      return height ? [theme.warning(t('approval.resize'))] : []
    }

    const hasTopRule = height >= 6
    const innerBudget = hasTopRule ? height - 1 : height
    const headingLine = permission
      ? `${theme.focusBold(t('approval.title'))}${title.verb ? theme.muted(` · ${clean(title.verb)}`) : ''}`
      : theme.focusBold(t('question.title'))

    const subject = request.command ? `$ ${request.command}` : request.path || title.target || request.question
    const diff = proposedDiff(call)
    const approvalLang = inferLanguageFromPath(
      request.path ?? (typeof call?.arguments.path === 'string' ? call.arguments.path : undefined),
    )
    const body: string[] = []
    for (const line of wrapAnsi(clean(subject), Math.max(1, width - 3))) {
      body.push(`  ${request.command ? theme.heading(highlightCodeLine(line, 'sh')) : line}`)
    }
    if (diff.length) {
      const useDashed = innerBudget >= 10
      if (useDashed) body.push(dashedRule(width))
      for (const diffLine of diff) {
        body.push('  ' + renderDiffLine(diffLine, Math.max(1, width - 2), approvalLang))
      }
      if (useDashed) body.push(dashedRule(width))
    }
    if (request.reason && !['Operation requires approval', 'Request approval mode:'].some(prefix => request.reason!.startsWith(prefix))) {
      for (const line of wrapAnsi(theme.muted(clean(request.reason)), Math.max(1, width - 3))) body.push(`  ${line}`)
    }
    if (request.queuedCount) body.push(theme.muted(`  ${t('approval.queued', { count: request.queuedCount })}`))

    const choices = state.mode === 'select'
      ? this.requestOptions(request).map((item, index) => {
          const active = index === state.selected
          const pointer = active ? theme.focus(glyphs.prompt) : ' '
          const num = active ? theme.focus(`${index + 1}.`) : theme.muted(`${index + 1}.`)
          const label = active ? theme.focusBold(clean(item.label)) : clean(item.label)
          return `${pointer} ${num} ${label}`
        })
      : []

    const roomy = innerBudget >= 8
    const maxChoices = Math.max(1, innerBudget - 2 - (roomy ? 2 : 0))
    const choiceStart = Math.max(0, Math.min(state.selected - maxChoices + 1, choices.length - maxChoices))
    const visibleChoices = choices.slice(choiceStart, choiceStart + maxChoices)
    const bodyHeight = Math.max(1, innerBudget - visibleChoices.length - 1 - (roomy ? 2 : 0))
    this.hiddenRequestDetails = Math.max(0, body.length - bodyHeight)
    const scroll = Math.min(state.scroll, Math.max(0, body.length - bodyHeight))
    const visibleBody = body.slice(scroll, scroll + bodyHeight)

    const content = [
      headingLine,
      ...(roomy ? [''] : []),
      ...visibleBody,
      ...(roomy && visibleChoices.length ? [''] : []),
      ...visibleChoices,
    ].slice(0, innerBudget)

    if (state.mode === 'select') {
      visibleChoices.forEach((line, index) => {
        if (content.includes(line)) this.visibleRequestActions.add(choiceStart + index)
      })
    }

    return hasTopRule ? [horizontalRule(width, theme.focus), ...content] : content
  }

  private dockRows(width: number, max: number, elapsedMs: number, reducedMotion: boolean): string[] {
    if (!this.busy || this.compacting || max < 1) return []
    const spinGlyph = activityGlyph('tool', elapsedMs, { reducedMotion })
    const allAgents = [...this.subagents.values()]
    const visibleAgents = allAgents.slice(-3)
    const now = Date.now()

    let agentLines: string[] = []
    if (visibleAgents.length) {
      const runningCount = allAgents.filter(a => !a.done).length
      const includeTreeHeader = max >= visibleAgents.length + 1
      const maxBranches = Math.max(1, Math.min(visibleAgents.length, max - Number(includeTreeHeader)))
      const slice = visibleAgents.slice(-maxBranches)
      const branches = slice.map((view, idx) => {
        const branch = idx === slice.length - 1 ? '└─' : '├─'
        const icon = view.done ? (view.ok ? theme.ok(glyphs.tick) : theme.error(glyphs.cross)) : spinGlyph
        const secs = Math.max(0, Math.round(((view.endedAt ?? now) - view.startedAt) / 1_000))
        const parts = [
          clean(view.label),
          ...(view.turn ? [t('subagent.turn', { turn: view.turn })] : []),
          ...(view.activity ? [clean(view.activity).replace(/\s+/g, ' ')] : []),
        ]
        const elapsedBadge = secs > 0 ? theme.muted(` (${secs}s)`) : ''
        const line = truncateAnsi(`${theme.muted(branch)} ◇ ${icon} ${parts.join(' · ')}${elapsedBadge}`, width, '…')
        return view.done ? theme.muted(stripAnsi(line)) : line
      })
      if (includeTreeHeader) {
        const headerText = runningCount > 0
          ? t('subagent.header', { running: runningCount, total: allAgents.length })
          : t('subagent.allDone', { total: allAgents.length })
        agentLines = [theme.muted(`◈ ${headerText}`), ...branches]
      } else {
        agentLines = branches
      }
    }

    return [...this.todoRows(width, max - agentLines.length), ...agentLines]
  }

  private todoRows(width: number, max: number): string[] {
    if (!this.busy || this.compacting || max < 2 || !this.tasks.length) return []
    const items = this.tasks
    const done = items.filter(item => item.status === 'completed').length
    const header = theme.muted(`▫ ${t('todos.title', { done, total: items.length })}`)
    const budget = max - 1
    if (items.length <= budget) return [header, ...items.map(item => todoLine(item, width))]
    const active = items.findIndex(item => item.status === 'in_progress')
    const focus = active >= 0 ? active : Math.max(0, items.findIndex(item => item.status === 'pending'))
    const shown = Math.max(1, budget - 1)
    const start = Math.max(0, Math.min(focus - 1, items.length - shown))
    const visible = items.slice(start, start + shown)
    return [header, ...visible.map(item => todoLine(item, width)), theme.muted(`  ${t('todos.more', { count: items.length - visible.length })}`)]
  }

  /** Status bar aligned at `textColumn` (`margin + 2`): mode & state on left, model/git/ctx on right. */
  private renderStatusLine(width: number, fallbackHint = ''): string {
    if (this.exitArmed) return theme.warning(t('input.exitAgain'))
    const status = this.options.host.status()
    const isRed = status.flavor === 'red' || isGeekTheme()
    const redBadge = isRed ? theme.brandBold('◈ RED') : ''
    const cycle = theme.muted(` (${t('status.cycle')})`)
    const mode = status.mode === 'plan'
      ? theme.plan(`${glyphs.plan} ${t('status.planOn')}`) + cycle
      : status.approvalPolicy === 'full'
        ? theme.error(`${glyphs.bypass} ${t('identity.approval.full')}`) + cycle
        : status.approvalPolicy === 'agent'
          ? theme.agent(`${glyphs.fastForward} ${t('identity.approval.agent')}`) + cycle
          : ''

    const extras = [
      ...(this.options.host.settings.vim ? [theme.muted(t(this.vim.mode === 'normal' ? 'vim.normal' : 'vim.insert'))] : []),
      ...(this.backgroundRunning ? [theme.brand(t('status.background', { count: this.backgroundRunning }))] : []),
    ]
    const left = [redBadge, mode || theme.muted(fallbackHint), ...extras].filter(Boolean).join(theme.muted(' · '))
    if (this.customStatus) return pairedLine(left, this.customStatus, width)

    const percent = status.contextWindow > 0 && status.contextTokens > 0
      ? Math.min(100, Math.round((status.contextTokens / status.contextWindow) * 100))
      : null
    const model = clean(status.model || t('status.noModel'))
    const effortKey = status.reasoning?.enabled !== false && status.reasoning?.effort && status.reasoning.effort !== 'none'
      ? status.reasoning.effort
      : undefined
    const effortGlyph = effortKey ? (glyphs.effort[effortKey as keyof typeof glyphs.effort] ?? '◐') : ''
    const modelLabel = effortGlyph ? `${theme.muted(model)} ${theme.brand(effortGlyph)}` : theme.muted(model)
    const git = status.git.enabled && status.git.snapshot?.branch
      ? clean(`${status.git.snapshot.branch}${status.git.snapshot.clean ? '' : '*'}`)
      : ''
    const contextPaint = percent !== null && percent >= 90 ? theme.error : percent !== null && percent >= 75 ? theme.warning : theme.muted
    const context = percent === null ? '' : contextPaint(t('status.ctx', { percent }))
    const join = (parts: string[]) => parts.filter(Boolean).join(theme.muted(' · '))

    const candidates = [
      join([modelLabel, theme.muted(git), context]),
      join([modelLabel, context]),
    ]
    const fits = (start: string, candidate: string) => width - displayWidth(start) - displayWidth(candidate) >= 3
    const right = candidates.find(candidate => fits(left, candidate))
    if (right) return pairedLine(left, right, width)
    if (!mode && !extras.length) return pairedLine('', candidates.find(candidate => fits('', candidate)) ?? context, width)
    return pairedLine(left, fits(left, context) ? context : '', width)
  }

  private renderActivityRow(width: number, now: number, elapsedMs: number, reducedMotion: boolean): string {
    if (this.historySearch) return theme.muted(t('input.historyKeys'))
    if (!this.form && !this.viewport.following) {
      const count = Math.max(0, this.viewport.total - this.viewport.offset - this.viewport.height)
      const label = fittingHint([t('viewport.follow', { count }), t('viewport.followCompact', { count }), '↓ Ctrl+End', '↓'], Math.max(1, width - 2))
      return label ? theme.pill(` ${theme.muted(label)} `) : ''
    }
    if (this.shellCommand || (this.busy && !this.request)) {
      const actualTokens = this.shellCommand ? 0 : Math.max(0, this.options.host.usage().output - this.runStartOutput)
      const shownTokens = Math.max(this.displayedTokens, reducedMotion ? actualTokens : Math.min(actualTokens, this.displayedTokens || actualTokens))
      const phase = mapActivityPhase(this.activityLabel, this.compacting, Boolean(this.shellCommand))
      const hasRunningTools = this.transcript.running.length > 0
      const stallMs = !this.shellCommand && !hasRunningTools ? Math.max(0, now - this.lastActivityAt) : 0
      const stalled = stallMs >= 3_500

      const glyph = activityGlyph(phase, elapsedMs, { reducedMotion, stalled })
      const verbRaw = this.shellCommand
        ? t('shell.running', { command: clean(this.shellCommand) })
        : `${t(this.compacting ? 'compact.running' : this.activityLabel).replace(/…$/, '')}…`
      const verbStyled = shimmerLabel(clean(verbRaw), phase, elapsedMs, { reducedMotion, stallMs })

      const metaParts = [
        formatElapsed(elapsedMs),
        ...(shownTokens > 0 ? [`↓ ${formatTokenCount(shownTokens)} tokens`] : []),
        t('run.stopHint'),
      ]
      const suffix = theme.muted(` (${metaParts.join(' · ')})`)

      if (this.queue.count) {
        const { count, latest } = this.queue
        const leftState = `${glyph} ${verbStyled}${theme.muted(` (${formatElapsed(elapsedMs)})`)}`
        const available = Math.max(0, width - displayWidth(leftState) - 3)
        const preview = `${glyphs.smallPointer} ${t('input.queuePreview', { count, text: clean(latest ?? '').replace(/\s+/g, ' ') })}`
        const queueText = fittingHint([preview, t('input.queueCount', { count }), t('input.queueLabel', { count })], available)
        return queueText ? pairedLine(leftState, theme.muted(queueText), width) : theme.muted(t('input.queueCount', { count }))
      }

      const maxVerbWidth = Math.max(4, width - displayWidth(suffix) - 2)
      return truncateAnsi(`${glyph} ${verbStyled}`, maxVerbWidth + 2, '…') + suffix
    }
    if (this.queue.count && !this.form && !this.request) {
      const { count, latest } = this.queue
      return theme.muted(truncateAnsi(`${glyphs.smallPointer} ${t('input.queuePreview', { count, text: clean(latest ?? '').replace(/\s+/g, ' ') })}`, width, '…'))
    }
    if (this.stashedDraft) return theme.muted(`${glyphs.smallPointer} ${t('input.stashed')}`)
    if (this.form?.editorLabel) return theme.focus(this.form.editorLabel)
    if (this.request) return theme.focus(t(this.request.mode === 'deny' ? 'approval.denyReason' : 'question.inputHint'))
    return ''
  }

  private drawContextualTray(lines: string[], footerTop: number, minTop: number, margin: number, width: number, usable: number): void {
    const search = this.historySearch
    if (!search && !this.showShortcuts) return
    const budget = Math.min(8, Math.max(0, footerTop - minTop))
    if (budget < 2) return

    const trayRows: string[] = []
    if (search) {
      const trayMeasure = width
      const zh = getLocale() === 'zh-CN'
      const countText = search.matches.length
        ? (zh ? `${search.matches.length} 条匹配` : `${search.matches.length} matches`)
        : ''
      const titlePart = `${theme.muted('── ')}${theme.focusBold(t('input.historySearch'))}${countText ? theme.muted(` (${countText})`) : ''}`
      const ruleWidth = Math.max(2, trayMeasure - displayWidth(titlePart) - 1)
      trayRows.push(`${titlePart} ${theme.muted(glyphs.rule.repeat(ruleWidth))}`)
      if (search.matches.length) {
        const itemBudget = Math.max(1, budget - 1)
        const start = Math.max(0, Math.min(search.selected - Math.floor(itemBudget / 2), search.matches.length - itemBudget))
        const needle = search.editor.value.trim().toLocaleLowerCase()
        search.matches.slice(start, start + itemBudget).forEach((match, index) => {
          const lineCount = match.split(/\r?\n/).length
          const bytes = Buffer.byteLength(match, 'utf8')
          const metaParts = [
            ...(lineCount > 1 ? [zh ? `${lineCount} 行` : `${lineCount}L`] : []),
            ...(bytes >= 256 ? [formatByteSize(bytes)] : []),
          ]
          const meta = trayMeasure >= 48 && metaParts.length ? theme.muted(metaParts.join(' · ')) : ''
          const active = start + index === search.selected
          const flat = clean(match).replace(/\s+/g, ' ')
          const labelBudget = Math.max(6, trayMeasure - 3 - (meta ? displayWidth(meta) + 3 : 0))
          const fitted = truncateAnsi(flat, labelBudget, '…')
          let styled = active ? theme.focusBold(fitted) : fitted
          if (needle && !active) {
            const hitIdx = fitted.toLocaleLowerCase().indexOf(needle)
            if (hitIdx >= 0) {
              styled = fitted.slice(0, hitIdx) + theme.brandBold(fitted.slice(hitIdx, hitIdx + needle.length)) + fitted.slice(hitIdx + needle.length)
            }
          }
          const left = active ? `${theme.focus(glyphs.prompt)} ${styled}` : `  ${styled}`
          trayRows.push(meta ? pairedLine(left, meta, trayMeasure) : left)
        })
      } else {
        trayRows.push(`  ${theme.muted(t('input.noHistoryMatch'))}`)
      }
    } else {
      const titleText = t('input.shortcuts')
      const header = `${theme.muted('── ')}${theme.focusBold(titleText)} ${theme.muted(glyphs.rule.repeat(Math.max(2, width - displayWidth(titleText) - 4)))}`
      trayRows.push(header)
      const zh = getLocale() === 'zh-CN'
      if (width >= 68 && budget >= 6) {
        const colWidth = Math.floor((width - 4) / 2)
        const leftItems = [
          `Alt+O    ${t('command.transcript')}`,
          `Ctrl+R   ${t('input.historySearch')}`,
          `Ctrl+S   ${t('input.stashAction')}`,
          `/motion  ${t('command.motion')}`,
        ]
        const rightItems = zh
          ? [
              'Shift+Tab  切换审批 / 规划模式',
              'Ctrl+O/T   展开工具输出 / 思考',
              'Esc Esc    撤回到历史提问',
              '! / @      终端命令 / 引用文件',
            ]
          : [
              'Shift+Tab  Cycle approval / plan',
              'Ctrl+O/T   Toggle tool / thinking',
              'Esc Esc    Rewind to earlier turn',
              '! / @      Shell mode / @file mention',
            ]
        for (let idx = 0; idx < leftItems.length; idx++) {
          trayRows.push(`  ${padEndAnsi(theme.muted(leftItems[idx]!), colWidth)}  ${theme.muted(rightItems[idx] ?? '')}`)
        }
      } else {
        trayRows.push(
          `  Alt+O   ${t('command.transcript')}`,
          `  Ctrl+R  ${t('input.historySearch')}`,
          `  Ctrl+S  ${t('input.stashAction')}`,
          `  /motion ${t('command.motion')}`,
        )
      }
      trayRows.push(`  ${theme.mutedItalic(t('input.shortcutsClose'))}`)
    }

    const visible = trayRows.slice(0, budget)
    const startRow = Math.max(minTop, footerTop - visible.length)
    visible.forEach((line, index) => {
      lines[startRow + index] = indentRow(margin, padEndAnsi(truncateAnsi(line, width, '…'), width), usable)
    })
  }

  private computeInlineGhost(value: string, cursor: number, commands: readonly TerminalCommand[]): string {
    if (!value || cursor !== value.length || value.includes('\n')) return ''
    if (value.startsWith('/')) {
      const typed = value.slice(1)
      const top = commands[0]
      if (!top) return ''
      if (top.name.toLowerCase().startsWith(typed.toLowerCase())) {
        const restName = top.name.slice(typed.length)
        const argSuffix = top.argHint ? ` ${top.argHint}` : ''
        return restName + argSuffix
      }
      return ''
    }
    if (value.startsWith('!') || value.length < 2 || mentionAt(value, cursor)) return ''
    for (let idx = this.history.length - 1; idx >= 0; idx--) {
      const entry = this.history[idx]!
      if (!entry.includes('\n') && entry.length > value.length && entry.startsWith(value)) {
        return entry.slice(value.length)
      }
    }
    return ''
  }

  private drawSuggestionsMenu(lines: string[], footerTop: number, minTop: number, margin: number, width: number, usable: number): void {
    const commands = this.commandSuggestions()
    const files = commands.length ? [] : this.fileSuggestions()
    const totalCount = commands.length || files.length

    this.commandMenuRows.clear()
    const availableHeight = Math.max(0, footerTop - minTop)
    if (!totalCount || availableHeight < 2) return

    const hasTopDivider = availableHeight >= 3
    const count = Math.min(6, totalCount, availableHeight - Number(hasTopDivider))
    const selected = Math.min(this.commandSelection, totalCount - 1)
    const start = Math.max(0, Math.min(selected - Math.floor(count / 2), totalCount - count))
    const top = footerTop - count - Number(hasTopDivider)

    const visibleSlice = commands.length
      ? commands.slice(start, start + count).map(cmd => ({
          name: `/${cmd.name}`,
          rawName: cmd.name,
          matched: new Set(cmd.matchedIndices ?? []),
          arg: cmd.argHint ?? '',
          description: cmd.description,
        }))
      : files.slice(start, start + count).map(path => ({
          name: clean(`@${path}`),
          rawName: '',
          matched: new Set<number>(),
          arg: '',
          description: describeFileEntry(path, this.options.host.fileSize?.(path)),
        }))

    if (hasTopDivider && top >= minTop) {
      lines[top] = indentRow(margin, dashedRule(width, theme.muted), usable)
    }

    const nameColWidth = commands.length
      ? Math.min(24, Math.max(14, ...visibleSlice.map(item => displayWidth(item.name) + (item.arg ? displayWidth(item.arg) + 1 : 0) + 2)))
      : Math.min(36, Math.max(16, ...visibleSlice.map(item => displayWidth(item.name) + 2)))

    const formatHighlightedName = (item: typeof visibleSlice[number], active: boolean) => {
      if (!item.rawName || !item.matched.size) {
        return active ? theme.focusBold(stripAnsi(item.name)) : item.name
      }
      let out = active ? theme.focusBold('/') : '/'
      for (let i = 0; i < item.rawName.length; i++) {
        const ch = item.rawName[i]!
        if (item.matched.has(i)) out += active ? theme.brandBold(ch) : theme.focusBold(ch)
        else out += active ? theme.focus(ch) : ch
      }
      return out
    }

    visibleSlice.forEach((item, offset) => {
      const rowIndex = top + Number(hasTopDivider) + offset
      const isSelected = start + offset === selected
      const highlightedName = formatHighlightedName(item, isSelected)
      const fullName = item.arg && width >= 48
        ? `${highlightedName} ${isSelected ? theme.focus(item.arg) : theme.muted(item.arg)}`
        : highlightedName
      const plainNameWidth = displayWidth(item.name) + (item.arg && width >= 48 ? displayWidth(item.arg) + 1 : 0)
      const padSpaces = nameColWidth ? ' '.repeat(Math.max(0, nameColWidth - plainNameWidth)) : ''
      const desc = item.description && width >= 38
        ? `  ${isSelected && commands.length ? item.description : theme.muted(item.description)}`
        : ''
      const rowContent = isSelected
        ? `${theme.focus(glyphs.prompt)} ${fullName}${padSpaces}${desc}`
        : `  ${fullName}${padSpaces}${desc}`
      lines[rowIndex] = indentRow(margin, padEndAnsi(truncateAnsi(rowContent, width, '…'), width), usable)
      this.commandMenuRows.set(rowIndex, start + offset)
    })
  }

  private draw(): void {
    clearTimeout(this.approvalRetry)
    this.syncThemeFlavor()
    const columns = Math.max(2, this.columns || 80)
    const rows = Math.max(1, this.rows || 24)

    if (this.reader) {
      this.queueWasPresented = false
      this.current = this.reader.draw(this.transcript, columns, rows)
      this.options.onFrame(this.current)
      return
    }

    const activeEditor = this.form
      ? this.form.editor
      : this.request
        ? (this.request.mode === 'select' ? null : this.request.editor)
        : (this.historySearch?.editor ?? this.editor)

    const masked = this.form?.masked ?? false
    const value = activeEditor?.value ?? ''
    const shown = masked ? splitGraphemes(value).map(() => '•').join('') : value
    const shownCursor = masked ? splitGraphemes(value.slice(0, activeEditor?.cursor ?? 0)).length : (activeEditor?.cursor ?? 0)

    const baseGeo = computeScreenGeometry(columns, rows, 1)
    const inputLines = layout(shown, baseGeo.inputWidth)
    const position = cursorPosition(inputLines, shownCursor)
    const geometry = computeScreenGeometry(columns, rows, inputLines.length)
    const { margin, contentWidth, usableColumns } = geometry

    const selectPanelMode = Boolean(this.request?.mode === 'select' || (this.form && !activeEditor))
    const lines = Array<string>(rows).fill('')

    const now = Date.now()
    const reducedMotion = Boolean(this.options.host.settings.reducedMotion)
    const animated = !reducedMotion && !this.request && !this.form && !this.historySearch && !this.showShortcuts && this.viewport.following
    const elapsedMs = this.busy || this.shellCommand ? Math.max(0, now - this.runStartedAt) : 0
    const spinnerTick = animated ? Math.floor(elapsedMs / ANIMATION_TICK_MS) : 0

    this.queueWasPresented = Boolean(
      this.queue.count && !this.form && !this.request && !this.historySearch && !this.showShortcuts && this.viewport.following,
    )

    // Lead Startup Identity lives at the top of the scrollable stream on a fresh session,
    // scrolling naturally with messages so sending message #1 never causes a jarring jump.
    const includeIdentityInStream = !this.form && !this.title
    const statusSnapshot = this.options.host.status()
    const identityMaxRows = Math.max(0, (selectPanelMode ? rows - 1 : geometry.footerTop) - 1)
    const identityLines = includeIdentityInStream
      ? startupHeader({
          width: contentWidth,
          maxRows: Math.min(5, identityMaxRows),
          workspacePath: this.options.host.workspacePath,
          status: statusSnapshot,
          version: this.options.version,
        })
      : []
    const headerSig = includeIdentityInStream ? `${contentWidth}:${identityLines.join('\n')}` : ''

    const anchor = !this.viewport.following ? this.renderedRows[this.viewport.offset] : undefined
    const pendingToolId = this.request
      ? this.transcript.blocks.find(block => block.kind === 'tool' && block.call.id === this.request!.value.requestId)?.id
      : undefined

    const transcriptRows = this.presentation.render(this.transcript, {
      width: contentWidth,
      expanded: this.expanded,
      selectedBlockId: this.selectedBlockId,
      now,
      spinnerFrame: spinnerTick,
      reducedMotion,
      workspacePath: this.options.host.workspacePath,
      pendingToolCallId: this.request?.value.requestId,
    })

    const transcriptChanged = transcriptRows !== this.sourceRows || pendingToolId !== this.hiddenToolId || headerSig !== this.lastHeaderSig
    if (transcriptChanged) {
      this.sourceRows = transcriptRows
      this.hiddenToolId = pendingToolId
      this.lastHeaderSig = headerSig
      const visible = pendingToolId ? transcriptRows.filter(row => row.blockId !== pendingToolId) : transcriptRows
      const filteredBody = visible.filter(
        (row, index) => row.kind !== 'gap' || (index > 0 && visible[index - 1]?.kind !== 'gap' && index < visible.length - 1),
      )
      const identityTranscriptRows: TranscriptRow[] = identityLines.map((text, idx) => ({
        id: `startup-identity:${idx}`,
        blockId: 'startup-identity',
        kind: 'divider',
        text,
        sourceOffset: -10,
        sourceLine: idx,
      }))
      if (identityTranscriptRows.length && filteredBody.length) {
        identityTranscriptRows.push({
          id: 'startup-identity:gap',
          blockId: 'startup-identity',
          kind: 'gap',
          text: '',
          sourceOffset: -10,
          sourceLine: identityLines.length,
        })
      }
      this.renderedRows = [...identityTranscriptRows, ...filteredBody]
    }

    this.visibleRequestActions.clear()
    this.approvalActionRows.clear()
    this.hiddenRequestDetails = 0
    this.lastActivityRow = selectPanelMode ? null : geometry.activityRow
    this.lastStatusRow = selectPanelMode ? null : geometry.statusRow

    const availableAboveFooter = selectPanelMode ? Math.max(0, rows - 1) : geometry.footerTop
    const topBreathingRow = availableAboveFooter >= 8 && (!this.form || this.form.kind !== 'setup') ? 1 : 0
    const baseBodyHeight = Math.max(0, availableAboveFooter - topBreathingRow)

    const requestBudget = Math.min(18, availableAboveFooter)
    const requestRows = this.request ? this.renderApprovalDialog(contentWidth, requestBudget) : []
    const requestStart = availableAboveFooter - requestRows.length

    const dockRows = this.request || this.form || this.historySearch || this.showShortcuts
      ? []
      : this.dockRows(contentWidth, Math.min(7, Math.floor(baseBodyHeight / 3)), elapsedMs, reducedMotion)
    const dockStart = geometry.footerTop - dockRows.length

    let transcriptHeight = baseBodyHeight
    if (this.request) {
      transcriptHeight = Math.max(0, requestStart - topBreathingRow - Number(requestStart > topBreathingRow))
    } else if (dockRows.length) {
      transcriptHeight = Math.max(0, dockStart - topBreathingRow - 1)
    }

    this.contentTop = topBreathingRow
    this.viewport.resize(transcriptHeight)
    if (transcriptChanged) this.viewport.setRows(this.renderedRows.map(row => ({ key: row.id })))
    if (transcriptChanged && anchor && !this.renderedRows.some(row => row.id === anchor.id)) {
      const candidates = this.renderedRows.map((row, index) => ({ row, index })).filter(item => item.row.blockId === anchor.blockId)
      const target = candidates.findLast(item => item.row.sourceLine <= anchor.sourceLine && item.row.sourceOffset <= anchor.sourceOffset) ?? candidates.at(0)
      if (target) this.viewport.scroll(target.index - this.viewport.offset)
    }

    if (this.form) {
      const topPad = availableAboveFooter >= 10 && this.form.kind !== 'setup' ? 1 : 0
      const formBudget = Math.max(0, availableAboveFooter - topPad)
      this.form.rows(contentWidth, formBudget).slice(0, formBudget).forEach((line, index) => {
        lines[topPad + index] = indentRow(margin, line, usableColumns)
      })
    } else if (this.geekBootStartedAt > 0) {
      const bootLines = renderGeekBootOverlay({
        width: contentWidth,
        height: availableAboveFooter,
        elapsedMs: now - this.geekBootStartedAt,
        conversationId: (this.options.host as { conversationId?: string }).conversationId ?? 'red-session',
        model: statusSnapshot.model,
        phase: this.geekBootPhase,
        bootReply: this.geekBootReply,
        bootError: this.geekBootError,
      })
      bootLines.slice(0, availableAboveFooter).forEach((line, idx) => {
        lines[idx] = indentRow(margin, line, usableColumns)
      })
    } else {
      // Sticky user-prompt breadcrumb at row 0 when scrolled up into a long turn!
      if (!this.viewport.following && topBreathingRow === 1 && !this.request && this.viewport.offset > 0) {
        const stickyUser = this.findStickyPromptAbove(this.viewport.range.start)
        if (stickyUser) {
          const crumb = truncateAnsi(`${theme.muted(`${glyphs.prompt} `)}${theme.muted(stickyUser)}`, contentWidth, '…')
          lines[0] = indentRow(margin, theme.userSurface(crumb, contentWidth), usableColumns)
        }
      }

      this.renderedRows.slice(this.viewport.range.start, this.viewport.range.end).forEach((row, index) => {
        if (index < transcriptHeight) {
          lines[topBreathingRow + index] = indentRow(margin, row.text, usableColumns)
        }
      })
      requestRows.forEach((line, index) => {
        if (requestStart + index >= 0 && requestStart + index < availableAboveFooter) {
          lines[requestStart + index] = indentRow(margin, line, usableColumns)
          const plainChoice = stripAnsi(line).trimStart()
          const choiceMatch = /^(?:❯\s+)?([1-9])\.\s/.exec(plainChoice)
          if (choiceMatch) this.approvalActionRows.set(requestStart + index, Number(choiceMatch[1]) - 1)
        }
      })
      dockRows.forEach((line, index) => {
        if (dockStart + index >= topBreathingRow && dockStart + index < geometry.footerTop) {
          lines[dockStart + index] = indentRow(margin, line, usableColumns)
        }
      })
    }

    let cursor: { row: number; column: number; visible: boolean } | null = null
    if (selectPanelMode) {
      const fullHint = this.form
        ? this.form.footerHint
        : this.request && requestRows.length < 2
          ? t('approval.resize')
          : t(this.hiddenRequestDetails ? 'approval.detailsKeys' : 'approval.hint')
      const compactHint = this.hiddenRequestDetails ? t('approval.detailsKeysCompact') : t('approval.hintCompact')
      const chosenHint = fittingHint([fullHint, compactHint, 'Enter / Esc'], Math.max(1, contentWidth - 2))
      lines[rows - 1] = indentRow(margin, `  ${theme.mutedItalic(chosenHint)}`, usableColumns)
    } else {
      const activity = this.renderActivityRow(contentWidth, now, elapsedMs, reducedMotion)
      if (geometry.activityRow !== null) {
        lines[geometry.activityRow] = indentRow(margin, truncateAnsi(activity, contentWidth), usableColumns)
      }

      const isRed = statusSnapshot.flavor === 'red' || isGeekTheme()
      const isShellInput = !this.form && !this.request && !this.historySearch && !this.draftSubmitOptions && value.startsWith('!')
      const rulePainter = isShellInput ? theme.shell : isRed ? theme.brandDeep : theme.muted
      const shortRedId = ((this.options.host as { conversationId?: string }).conversationId ?? '').slice(0, 12)
      const topRuleBadge = !isShellInput && isRed
        ? (contentWidth >= 76 && shortRedId
            ? ` ${theme.brandBold('◈ RED // GEEK')} ${theme.muted(`· ${shortRedId}`)} `
            : ` ${theme.brandBold('◈ RED // GEEK')} `)
        : undefined
      const putRow = (row: number, content: string) => {
        if (row >= 0 && row < rows - 1) lines[row] = indentRow(margin, content, usableColumns)
      }

      putRow(geometry.topRule, horizontalRule(contentWidth, rulePainter, topRuleBadge))

      const activeCommands = !this.form && !this.request && !this.historySearch ? this.commandSuggestions() : []
      const inlineGhost = !this.form && !this.request && !this.historySearch && !masked && inputLines.length === 1
        ? this.computeInlineGhost(shown, shownCursor, activeCommands)
        : ''

      const editorStart = Math.max(0, position.row - geometry.editorHeight + 1)
      for (let index = 0; index < geometry.editorHeight; index++) {
        const line = inputLines[editorStart + index]
        const placeholder = this.form
          ? (geometry.activityRow === null ? this.form.editorLabel : '')
          : t(
              this.request?.mode === 'deny'
                ? 'approval.reasonPlaceholder'
                : this.request
                  ? 'question.inputHint'
                  : this.historySearch
                    ? 'input.historySearch'
                    : isRed
                      ? 'geek.placeholder'
                      : 'input.placeholder',
            )
        const rawEditorLine = clean(line?.text ?? '')
        const styledEditorLine = !this.form && !this.request && !this.historySearch
          ? styleComposerChips(rawEditorLine, this.knownChips())
          : rawEditorLine
        const ghostSuffix = index === 0 && inlineGhost ? theme.muted(clean(inlineGhost)) : ''
        const content = !shown && index === 0 ? theme.muted(placeholder) : `${styledEditorLine}${ghostSuffix}`
        const promptMark = isRed ? '⫸ ' : `${glyphs.prompt} `
        const marker = index === 0
          ? (isShellInput ? theme.shell('! ') : this.busy ? theme.muted(promptMark) : isRed ? theme.brandBold(promptMark) : theme.brand(promptMark))
          : '  '
        putRow(geometry.editorTop + index, `${marker}${padEndAnsi(content, geometry.inputWidth)}`)
      }

      putRow(geometry.bottomRule, horizontalRule(contentWidth, rulePainter))

      const fallbackHint = this.form
        ? this.form.footerHint
        : this.request
          ? t('input.answerKeys')
          : this.historySearch
            ? t('input.historyKeys')
            : geometry.activityRow === null && this.queue.count
              ? t('input.queueCount', { count: this.queue.count })
              : isShellInput
                ? t('shell.hint')
                : this.busy
                  ? t('run.stopHint')
                  : !shown
                    ? t('status.help')
                    : this.hasActivePasteChip(shown)
                      ? t('input.pasteChipKeys')
                      : t('input.sendKeys')

      const statusWidth = Math.max(1, contentWidth - 2)
      const metadata = this.form || this.request
        ? theme.mutedItalic(truncateAnsi(fallbackHint, statusWidth, '…'))
        : this.renderStatusLine(statusWidth, fallbackHint)
      lines[geometry.statusRow] = indentRow(margin, `  ${metadata}`, usableColumns)

      if (activeEditor && !this.showShortcuts) {
        cursor = {
          row: Math.max(0, Math.min(rows - 2, geometry.editorTop + position.row - editorStart)),
          column: Math.min(columns - 2, geometry.textColumn + position.column),
          visible: true,
        }
      }
    }

    this.drawContextualTray(lines, geometry.footerTop, topBreathingRow, margin, contentWidth, usableColumns)
    this.drawSuggestionsMenu(lines, geometry.footerTop, topBreathingRow, margin, contentWidth, usableColumns)

    this.current = createFrame({ columns, rows, lines, cursor })
    const request = this.request?.value
    const signature = request
      ? JSON.stringify([request.requestId, request.question, request.options, request.command, request.path, request.reason])
      : undefined
    if (this.options.onFrame(this.current, signature) === false && signature) {
      this.visibleRequestActions.clear()
      this.approvalRetry = setTimeout(() => this.invalidate(), 70)
    }
  }

  private findStickyPromptAbove(startRow: number): string | null {
    for (let idx = Math.min(startRow, this.renderedRows.length - 1); idx >= 0; idx--) {
      const row = this.renderedRows[idx]
      if (row?.kind === 'user') {
        const block = this.transcript.blocks.find(b => b.id === row.blockId && b.kind === 'user')
        if (block && block.kind === 'user') return block.text.replace(/\s+/g, ' ').trim()
      }
    }
    return null
  }
}
