import type { ToolCall } from '@fluxos/contracts/agentTypes'
import { t } from '../i18n'
import { isModelConfigured, type HostEvent, type TerminalHost } from '../host/terminalHost'
import { createFrame, displayWidth, sanitizeText, TranscriptViewportModel, truncateAnsi, wrapAnsi, type TerminalFrame } from '../terminal'
import { matchCommands, parseCommand } from './commands'
import { fittingHint, pairedLine, screenGeometry } from './chrome'
import { editInput } from './editorInput'
import { backspace, cursorPosition, emptyEditor, insert, layout, moveVertical, type EditorState } from './editorModel'
import { ResumeForm, SetupForm, type NativeForm } from './forms'
import { InputDecoder, type InputKey } from './input'
import { theme } from './markdown'
import { permissionBadge, reasoningLabel, startupHeader, workspaceLabel } from './startup'
import { createTranscriptPresentation, type TranscriptRow } from './screenPresentation'
import { appendBlock, blocksFromTurns, createTranscript, reduceAgentEvent, settleTranscript, type Block } from './transcript'
import { proposedDiff, toolTitle } from './toolPresentation'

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
const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
const permissionKeys = { 'allow-once': 'approval.allowOnce', 'allow-run': 'approval.allowRun', 'allow-session': 'approval.allowSession', deny: 'approval.deny' } as const
const isPermission = (request: PendingRequest) => request.options.includes('allow-once') && request.options.includes('deny')
const clean = (text: string) => sanitizeText(text)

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
  private runStartedAt = 0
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
  private get inputWidth(): number { return Math.max(1, this.columns - 5) }

  constructor(private readonly options: TerminalAppOptions) {
    this.columns = options.columns
    this.rows = options.rows
    this.decoder = new InputDecoder(key => this.handle(key))
  }

  start(): void {
    this.unsubscribe = this.options.host.subscribe(event => this.onHostEvent(event))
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
        this.transcript = reduceAgentEvent(this.transcript, agent)
        break
      }
      case 'run':
        this.busy = event.status === 'started'
        if (this.busy) {
          this.runStartedAt = Date.now()
          clearInterval(this.animation)
          this.animation = setInterval(() => this.invalidate(), 100)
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
        this.title = event.title ?? ''
        this.request = null
        this.expanded.clear()
        this.selectedBlockId = undefined
        this.viewport.followTail()
        this.notice('info', event.reason === 'new' ? t('conversation.new') : t('conversation.switched', { title: event.title || t('resume.untitled') }))
        break
      case 'persistence': if (event.error) this.notice('error', t('error.persistence', { message: event.error })); break
      case 'config': break
    }
    this.invalidate()
  }

  private openForm(kind: 'setup' | 'resume'): void {
    this.form?.dispose()
    const callbacks = { onChange: () => this.invalidate(), onClose: () => { this.form?.dispose(); this.form = null; this.invalidate() } }
    this.form = kind === 'setup' ? new SetupForm(this.options.host, callbacks) : new ResumeForm(this.options.host, callbacks)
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
      else {
        this.options.host.submit(value.startsWith('//') ? value.slice(1) : value)
        this.selectedBlockId = undefined
        this.viewport.followTail()
      }
    } catch (error) { accepted = false; this.report(error) }
    if (accepted) {
      if (this.history.at(-1) !== this.editor.value) this.history = [...this.history, this.editor.value].slice(-200)
      this.historyIndex = null
      this.editor = emptyEditor()
    }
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
      case 'help':
        this.transcript = appendBlock(this.transcript, { kind: 'detail', title: 'FluxAgent', text: t('app.help') })
        this.viewport.followTail()
        return true
      case 'exit': case 'quit': this.options.onExit(); return true
      default: this.notice('warning', t('command.unknown', { name: `/${name}` })); return false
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
    else if (key.name === 'escape') {
      if (!this.viewport.following) { this.viewport.followTail(); this.selectedBlockId = undefined }
      else if (this.busy) this.options.host.stop()
    } else if (key.name === 'enter' && !key.alt && !key.shift) {
      if (this.editor.value.slice(0, this.editor.cursor).endsWith('\\')) this.editor = insert(backspace(this.editor), '\n')
      else this.submit()
    } else if ((key.name === 'up' || key.name === 'down') && !key.ctrl && !key.alt) this.browseHistory(key.name === 'up' ? -1 : 1)
    else if (key.name === 'tab' && this.editor.value.startsWith('/')) {
      const matches = matchCommands(this.editor.value.slice(1))
      if (matches.length === 1) this.editor = emptyEditor(`/${matches[0]!.name} `)
    } else this.editor = editInput(this.editor, key, this.inputWidth, true)
    if (previousInput !== this.editor.value) { this.commandSelection = 0; this.commandMenuClosed = false }
    this.invalidate()
  }

  private commandSuggestions() {
    return !this.form && !this.request && !this.commandMenuClosed && /^\/[^\s]*$/.test(this.editor.value)
      ? matchCommands(this.editor.value.slice(1)) : []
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
      ? this.requestOptions(request).map((item, index) => (index === state.selected ? theme.accent : (text: string) => text)(`${index === state.selected ? '›' : ' '} ${index + 1}. ${clean(item.label)}`))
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

  private statusLine(width: number, hint = ''): string {
    if (this.exitArmed) return theme.warning(t('input.exitAgain'))
    const status = this.options.host.status()
    const percent = status.contextWindow > 0 && status.contextTokens > 0 ? Math.min(100, Math.round(status.contextTokens / status.contextWindow * 100)) : null
    const mode = t(status.mode === 'plan' ? 'status.mode.plan' : 'status.mode.vibe')
    const parts = [status.mode === 'plan' ? theme.accent(mode) : theme.muted(mode)]
    if (width >= 60) parts.push(permissionBadge(status, true))
    const reasoning = reasoningLabel(status)
    if (width >= 100 && reasoning) parts.push(theme.accent(reasoning))
    const git = status.git
    if (git.enabled && git.snapshot?.branch) parts.push(theme.muted(clean(`${git.snapshot.branch}${git.snapshot.clean ? '' : '*'}`)))
    if (percent !== null) parts.push((percent >= 80 ? theme.warning : theme.muted)(t('status.ctx', { percent })))
    const suffix = parts.join(theme.muted(' · '))
    const modelWidth = Math.max(6, width - displayWidth(suffix) - 3)
    const model = theme.heading(truncateAnsi(clean(status.model || t('status.noModel')), modelWidth, '…'))
    const left = model + theme.muted(' · ') + suffix
    return pairedLine(left, theme.muted(hint), width)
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
    const inputLines = layout(shown, Math.max(1, width - 2))
    const position = cursorPosition(inputLines, shownCursor)
    const geometry = screenGeometry(rows, inputLines.length)
    const panel = Boolean(this.request?.mode === 'select' || this.form && !activeEditor)
    const showIdentity = !this.form && !this.request && !this.busy && !this.title
      && !this.transcript.blocks.some(block => !['notice', 'divider'].includes(block.kind))
    const identityRows = showIdentity ? startupHeader({ width, maxRows: Math.max(0, geometry.footerTop - 1),
      workspacePath: this.options.host.workspacePath, status: this.options.host.status(), version: this.options.version }) : []
    const headerHeight = identityRows.length || geometry.headerHeight
    const lines = Array<string>(rows).fill('')
    const brand = theme.accent('FluxAgent') + (this.options.version ? theme.muted(` v${this.options.version}`) : '')
    if (identityRows.length) identityRows.forEach((line, index) => { lines[index] = ` ${line}` })
    else if (headerHeight) lines[0] = ` ${pairedLine(brand, theme.muted(this.title
      ? truncateAnsi(clean(this.title), Math.max(0, width - displayWidth(brand) - 3), '…')
      : workspaceLabel(this.options.host.workspacePath, Math.max(0, width - displayWidth(brand) - 3))), width)}`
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
    const requestRows = this.request ? this.requestRows(width, Math.min(14, baseBodyHeight)) : []
    const requestStart = (panel ? rows - 1 : geometry.footerTop) - requestRows.length
    const transcriptHeight = this.request ? Math.max(0, requestStart - headerHeight - Number(requestStart > headerHeight)) : baseBodyHeight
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
      } else if (this.busy && !this.request) {
        const suffix = `${Math.floor((now - this.runStartedAt) / 1000)}s  ${t('run.stopHint')}`
        const label = truncateAnsi(`${SPINNER[spinnerFrame % SPINNER.length]!} ${this.transcript.runState?.detail || t('run.working')}`, Math.max(1, width - displayWidth(suffix) - 2), '…')
        activity = theme.muted(`${label}  ${suffix}`)
      }
      else if (this.form?.editorLabel) activity = theme.muted(this.form.editorLabel)
      else if (this.request) activity = theme.muted(t(this.request.mode === 'deny' ? 'approval.denyReason' : 'question.inputHint'))
      if (geometry.activityRow !== null) lines[geometry.activityRow] = ` ${truncateAnsi(clean(activity), width)}`
      const put = (row: number, text: string) => { if (row >= 0 && row < rows - 1) lines[row] = text }
      put(geometry.topRule, ` ${theme.muted('─'.repeat(width))}`)
      const editorStart = Math.max(0, position.row - geometry.editorHeight + 1)
      for (let index = 0; index < geometry.editorHeight; index++) {
        const line = inputLines[editorStart + index]
        const placeholder = this.form ? geometry.activityRow === null ? this.form.editorLabel : '' : t(this.request?.mode === 'deny' ? 'approval.reasonPlaceholder' : this.request ? 'question.inputHint' : 'input.placeholder')
        const content = !shown && index === 0 ? theme.muted(placeholder) : clean(line?.text ?? '')
        put(geometry.editorTop + index, ` ${index === 0 ? theme.accent('› ') : '  '}${content}`)
      }
      put(geometry.bottomRule, ` ${theme.muted('─'.repeat(width))}`)
      const hint = this.form ? t('setup.hint') : this.request ? t('input.answerKeys') : !shown ? t('status.help') : t('input.sendKeys')
      const metadata = this.form || this.request ? theme.muted(truncateAnsi(hint, width - 2, '…')) : this.statusLine(Math.max(1, width - 2), hint)
      lines[geometry.metadataRow] = `   ${metadata}`
      if (activeEditor) cursor = { row: Math.max(0, Math.min(rows - 2, geometry.editorTop + position.row - editorStart)), column: Math.min(columns - 2, 3 + position.column), visible: true }
    }
    const commands = this.commandSuggestions()
    this.commandMenuRows.clear()
    if (commands.length && geometry.bodyHeight >= 2) {
      const count = Math.min(7, commands.length, geometry.bodyHeight - 1)
      const selected = Math.min(this.commandSelection, commands.length - 1)
      const start = Math.max(0, selected - count + 1)
      const top = geometry.footerTop - count - 1
      lines[top] = ''
      commands.slice(start, start + count).forEach((command, offset) => {
        const name = `/${command.name}`
        const description = width >= 30 ? `  ${theme.muted(t(command.description))}` : ''
        const label = name + ' '.repeat(Math.max(0, 10 - displayWidth(name))) + description
        lines[top + offset + 1] = ` ${start + offset === selected ? theme.accent('› ' + label) : '  ' + label}`
        this.commandMenuRows.set(top + offset + 1, start + offset)
      })
    }
    this.current = createFrame({ columns, rows, lines, cursor })
    const request = this.request?.value
    const signature = request ? JSON.stringify([request.requestId, request.question, request.options, request.command, request.path, request.reason]) : undefined
    if (this.options.onFrame(this.current, signature) === false) this.visibleRequestActions.clear()
  }
}
