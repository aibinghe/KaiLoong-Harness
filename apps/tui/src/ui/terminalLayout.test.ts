import type { AgentEventType } from '@fluxos/agent-runtime/agentEngine'
import type { AgentTurn, ToolCall, ToolResult } from '@fluxos/contracts/agentTypes'
import { EventEmitter } from 'node:events'
import stripAnsi from 'strip-ansi'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLocale } from '../i18n'
import type { HostEvent, HostStatus, QueuedDraft, TaskItem, TerminalHost } from '../host/terminalHost'
import type { TerminalSettings } from '../host/terminalSettings'
import { displayWidth, NativeTerminalRenderer, type TerminalFrame } from '../terminal/index.js'
import { TerminalApp } from './terminalApp.js'

class LayoutHost {
  readonly config = { model: 'layout-model', apiKey: 'test-only', baseUrl: 'https://test.invalid' }
  readonly workspacePath = '/test/workspace'
  readonly conversationId = 'layout-conversation'
  readonly submitted: string[] = []
  readonly copied: string[] = []
  readonly responses: Array<{ id: string; answer: string }> = []
  readonly denials: Array<{ id: string; reason?: string }> = []
  nextRequest?: Extract<AgentEventType, { type: 'ask:user' }>
  reasoning?: HostStatus['reasoning']
  private busy = false
  private listeners = new Set<(event: HostEvent) => void>()
  readonly settings: TerminalSettings = {}
  queued?: QueuedDraft

  subscribe(listener: (event: HostEvent) => void) { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  tasks(): TaskItem[] { return [] }
  listFiles(): Promise<string[]> { return Promise.resolve([]) }
  takeQueuedDraft() {
    const draft = this.queued
    this.queued = undefined
    if (draft) this.emit({ type: 'queue', count: 0 })
    return draft
  }
  updateSettings(patch: TerminalSettings) { Object.assign(this.settings, patch); this.emit({ type: 'config' }) }
  usage() { return { input: 2_400, output: 680 } }
  compactedSegmentsCount() { return 1 }
  copyText(value: string) { this.copied.push(value); return Promise.resolve(true) }
  setReasoningEffort(effort: string) {
    this.reasoning = effort === 'off' ? { enabled: false, effort: 'none' } : { enabled: true, effort: effort as 'high' }
    this.emit({ type: 'config' })
    return this.reasoning
  }
  memoryFiles() { return [{ label: 'FLUXAGENT.md', source: 'workspace', items: 3 }] }
  mcpServers() { return [] }
  workspaceDiff() {
    return Promise.resolve({
      gitAvailable: true,
      branch: 'main',
      totalAdded: 2,
      totalRemoved: 1,
      files: [{
        path: 'src/demo.ts',
        status: 'M' as const,
        added: 2,
        removed: 1,
        lines: [
          { kind: 'remove' as const, text: 'const oldVal = 1;', line: 4 },
          { kind: 'add' as const, text: 'const newVal = 2;', line: 4 },
          { kind: 'add' as const, text: 'export { newVal };', line: 5 },
        ],
      }],
    })
  }
  projectMcp() { return { untrusted: [], digest: null, errors: [] } }
  skills(): [] { return [] }
  backgroundTasks(): [] { return [] }
  emit(event: HostEvent) {
    if (event.type === 'run') this.busy = event.status === 'started'
    for (const listener of this.listeners) listener(event)
  }
  agent(event: AgentEventType) { this.emit({ type: 'agent', event }) }
  status(): HostStatus {
    return {
      model: 'layout-model',
      provider: 'custom',
      mode: 'vibe',
      approvalPolicy: 'ask',
      capabilityProfile: 'danger-full-access',
      ...(this.reasoning ? { reasoning: this.reasoning } : {}),
      busy: this.busy,
      contextTokens: 28_000,
      contextWindow: 100_000,
      git: { enabled: false, phase: 'disabled', snapshot: null, updatedAt: 0 },
    }
  }
  submit(text: string) {
    this.submitted.push(text)
    this.emit({ type: 'run', status: 'started' })
    this.agent({ type: 'turn:start', turn: { id: `user-${this.submitted.length}`, role: 'user', content: text, timestamp: Date.now() } })
    this.agent({ type: 'stream:start' })
    return 'started' as const
  }
  respond(id: string, answer: string) {
    this.responses.push({ id, answer })
    this.agent({ type: 'approval:state', requestId: id, requestKind: 'permission', state: 'resolved', question: 'Run?' })
    if (this.nextRequest) {
      const request = this.nextRequest
      this.nextRequest = undefined
      this.agent(request)
    }
    return true
  }
  deny(id: string, reason?: string) { this.denials.push({ id, reason }); return this.respond(id, 'deny') }
  stop() { this.emit({ type: 'run', status: 'settled', settlement: { outcome: 'interrupted' } }) }
  restore(turns: AgentTurn[]) {
    this.emit({ type: 'conversation', reason: 'switched', conversationId: this.conversationId, title: 'Layout history', turns })
  }
}

const mounted: TerminalApp[] = []
const plain = (frame: TerminalFrame) => frame.lines.map(stripAnsi)
const text = (frame: TerminalFrame) => plain(frame).join('\n')

/** Locate open dual-rule composer (`─+` above `❯ `/`! ` and matching `─+` below). */
const composerRules = (frame: TerminalFrame) => {
  const rows = plain(frame).map(line => line.trim())
  const top = rows.findIndex((line, index) => /^─{8,}$/.test(line) && /^(?:❯|!) /.test(rows[index + 1] ?? ''))
  if (top < 0) return []
  const bottom = rows.findIndex((line, index) => index > top && /^─{8,}$/.test(line))
  return bottom < 0 ? [top] : [top, bottom]
}

const tick = () => vi.advanceTimersByTime(35)
const paste = (app: TerminalApp, value: string) => { app.write(`\x1b[200~${value}\x1b[201~`); tick() }

function mount(columns = 80, rows = 32, present?: (frame: TerminalFrame) => boolean) {
  const host = new LayoutHost()
  const frames: TerminalFrame[] = []
  const invalidated = vi.fn()
  const app = new TerminalApp({
    host: host as unknown as TerminalHost,
    startup: 'new',
    columns,
    rows,
    onFrame(frame) {
      expect(frame.lines).toHaveLength(frame.rows)
      expect(frame.lines.every(line => !line.includes('\n') && displayWidth(line) <= frame.columns - 1)).toBe(true)
      if (frame.cursor) {
        expect(frame.cursor.row).toBeGreaterThanOrEqual(0)
        expect(frame.cursor.row).toBeLessThan(frame.rows)
        expect(frame.cursor.column).toBeGreaterThanOrEqual(0)
        expect(frame.cursor.column).toBeLessThan(frame.columns)
      }
      frames.push(frame)
      return present?.(frame)
    },
    onExit() {},
    onInvalidate: invalidated,
  })
  mounted.push(app)
  app.start()
  return { host, app, frame: () => frames.at(-1)!, frames, invalidated }
}

const command: ToolCall = { id: 'layout-command', name: 'run_command', arguments: { command: 'printf layout-marker' } }
const commandResult = (output: string): ToolResult => ({
  toolCallId: command.id,
  name: command.name,
  output,
  isError: false,
  data: { kind: 'command', command: 'printf layout-marker', stdout: output, stderr: '', process: { state: 'exited', exitCode: 0 }, expectedExitCodes: [0] },
})

beforeEach(() => { vi.useFakeTimers(); setLocale('en') })
afterEach(() => { mounted.splice(0).forEach(app => app.dispose()); vi.useRealTimers() })

describe('open dual-rule composer, glimmer activity, trays & approval safety', () => {
  it('animates only the activity row at 20fps and holds glyph static in reduced motion', () => {
    const { app, host, frame } = mount()
    paste(app, 'review timing'); app.write('\r'); tick()
    host.agent({ type: 'stream:delta', text: 'The body stays put.' }); tick()
    const original = plain(frame())
    vi.advanceTimersByTime(150)
    const changed = plain(frame())
    const alteredRows = changed.filter((line, index) => line !== original[index])
    expect(alteredRows).toHaveLength(1)
    expect(alteredRows[0]).toContain('Responding…')

    host.updateSettings({ reducedMotion: true }); tick()
    const staticIndicator = text(frame()).split('\n').find(line => line.includes('Responding…'))
    vi.advanceTimersByTime(500)
    expect(text(frame()).split('\n').find(line => line.includes('Responding…'))).toBe(staticIndicator)
    vi.advanceTimersByTime(600)
    expect(text(frame())).toContain('Responding… (1s')
  })

  it('preserves draft & cursor across `?` shortcuts, `Ctrl+S` stash, `Ctrl+R` search, and `Alt+O` reader', () => {
    const { app, host, frame } = mount(76, 22)
    host.restore([
      { id: 'prior', role: 'user', content: 'A historical request', timestamp: 1 },
      { id: 'answer', role: 'assistant', content: 'A searchable interrupted answer', timestamp: 2, metadata: { interrupted: true } },
    ]); tick()
    app.write('?'); tick()
    expect(text(frame())).toContain('Keyboard shortcuts')
    app.write('?'); tick()

    paste(app, 'draft'); app.write('?'); app.write('\x1b[D'); tick()
    const draftCursor = frame().cursor
    app.write('\x13'); tick()
    expect(text(frame())).toContain('Draft stashed')
    app.write('\x13'); tick()
    expect(frame().cursor).toEqual(draftCursor)

    app.write('\x12'); tick()
    expect(text(frame())).toContain('Find earlier input')
    paste(app, 'historical')
    app.write('\x1b'); vi.advanceTimersByTime(65)
    expect(text(frame())).toContain('❯ draft?')

    app.write('\x1bo'); tick()
    expect(text(frame())).toContain('Conversation transcript')
    app.write('/'); paste(app, 'searchable'); app.write('\r'); tick()
    expect(text(frame())).toContain('1/1')
    expect(text(frame())).toContain('Interrupted')
    app.write('\x1b'); vi.advanceTimersByTime(65)
    expect(text(frame())).toContain('❯ draft?')
    expect(host.submitted).toEqual([])

    app.write('\x12'); paste(app, 'historical'); app.write('\r'); tick()
    expect(text(frame())).toContain('❯ A historical request')
    expect(host.submitted).toEqual([])
  })

  it('keeps composer rules fixed through streaming, approval, tool expansion, and multiline paste', () => {
    const { app, host, frame } = mount(80, 32)
    const initialRules = composerRules(frame())
    const initialCursor = frame().cursor!
    expect(initialRules).toHaveLength(2)
    expect(initialRules[1]! - initialRules[0]! - 1).toBe(1)

    paste(app, 'PROMPT_ONCE'); app.write('\r'); tick()
    host.agent({ type: 'stream:thinking_delta', text: 'THOUGHT_DETAIL' }); tick()
    host.agent({ type: 'stream:delta', text: 'PROGRESS_ONCE' }); tick()
    host.agent({ type: 'stream:end' })
    host.agent({ type: 'tool:call', toolCall: command })
    host.agent({
      type: 'ask:user',
      requestId: command.id,
      question: 'Run command?',
      toolName: command.name,
      command: 'printf layout-marker',
      options: ['allow-once', 'allow-run', 'allow-session', 'deny'],
    }); tick()

    expect(frame().cursor).toBeNull()
    expect(composerRules(frame())).toEqual([])
    expect(text(frame())).toContain('printf layout-marker')
    paste(app, '1') // Pasted digit never approves
    expect(host.responses).toEqual([])

    app.write('1'); tick()
    expect(host.responses).toEqual([{ id: command.id, answer: 'allow-once' }])
    host.agent({ type: 'tool:result', toolResult: commandResult(Array.from({ length: 20 }, (_, i) => `OUT_${i}`).join('\n')) })
    host.emit({ type: 'run', status: 'settled', settlement: { outcome: 'completed' } }); tick()

    expect(composerRules(frame())).toEqual(initialRules)
    expect(frame().cursor).toEqual(initialCursor)
    expect(text(frame())).not.toContain('OUT_19')
    app.write('\x0f'); tick()
    expect(text(frame())).toContain('OUT_19')
    expect(composerRules(frame())).toEqual(initialRules)

    // 12-line paste collapses into a 1-row chip first, then caps at 6 visible rows when expanded via Ctrl+G
    const twelve = Array.from({ length: 12 }, (_, idx) => `LINE_${idx} 中文👩‍💻`).join('\n')
    paste(app, twelve)
    expect(composerRules(frame())).toEqual(initialRules)
    app.write('\x07'); tick()
    const [top, bottom] = composerRules(frame())
    expect(bottom! - top! - 1).toBe(6)
    expect(text(frame())).toContain('LINE_11 中文👩‍💻')
  })

  it('requires unblocked physical output before accepting approval and guards reentrant requests', () => {
    class BlockedOutput extends EventEmitter {
      accepted = false
      writes: string[] = []
      write(value: string) { this.writes.push(value); return this.accepted }
    }
    const output = new BlockedOutput()
    const renderer = new NativeTerminalRenderer({ output })
    try {
      const { app, host, frame } = mount(80, 30, next => { renderer.render(next); renderer.flush(); return renderer.isPresented(next) })
      app.write('go\r'); tick()
      const firstReq = {
        type: 'ask:user' as const,
        requestId: 'req-1',
        question: 'Run?',
        toolName: command.name,
        command: 'printf FIRST_CMD',
        options: ['allow-once', 'allow-run', 'allow-session', 'deny'],
      }
      host.agent(firstReq); tick()
      expect(renderer.isPresented(frame())).toBe(false)
      app.write('1'); tick()
      expect(host.responses).toEqual([])

      output.accepted = true
      output.emit('drain')
      vi.advanceTimersByTime(120)
      expect(renderer.isPresented(frame())).toBe(true)

      host.nextRequest = { ...firstReq, requestId: 'req-2', command: 'printf SECOND_CMD' }
      app.write('1')
      app.write('1') // Second key before next frame cannot blindly approve req-2
      expect(host.responses).toEqual([{ id: 'req-1', answer: 'allow-once' }])
      tick()
      expect(text(frame())).toContain('SECOND_CMD')
      app.write('2'); tick()
      expect(host.responses).toEqual([{ id: 'req-1', answer: 'allow-once' }, { id: 'req-2', answer: 'allow-run' }])
    } finally {
      renderer.dispose()
    }
  })

  it('shows sticky prompt header and floating scroll pill when scrolled up into history', () => {
    const { app, host, frame } = mount(80, 26)
    app.write('Anchor question for sticky header\r'); tick()
    const longReply = Array.from({ length: 80 }, (_, idx) => `BODY_LINE_${String(idx).padStart(3, '0')}`).join('\n')
    host.agent({ type: 'stream:delta', text: longReply }); tick()
    app.write('\x1b[5~'); tick() // PageUp
    expect(plain(frame())[0]).toContain('❯ Anchor question for sticky header')
    expect(text(frame())).toContain('Ctrl+End')
    const anchorLine = plain(frame())[2]
    host.agent({ type: 'stream:delta', text: '\nNEW_STREAM_TAIL' }); tick()
    expect(plain(frame())[2]).toBe(anchorLine)
    app.write('\x1b[1;5F'); tick() // Ctrl+End
    expect(text(frame())).toContain('NEW_STREAM_TAIL')
  })

  it('docks running subagents above the composer and recalls queued drafts with Up', () => {
    const { host, app, frame } = mount(100, 30)
    app.write('go\r'); tick()
    host.agent({ type: 'subagent:start', agentId: 'a1', agentType: 'explorer', label: 'scan-repo', objective: 'Scan' })
    host.agent({ type: 'subagent:progress', agentId: 'a1', agentType: 'explorer', label: 'scan-repo', event: { type: 'turn_start', turn: 2, maxTurns: 8 } })
    host.agent({ type: 'subagent:progress', agentId: 'a1', agentType: 'explorer', label: 'scan-repo', event: { type: 'tool_call', toolCallId: 't1', tool: 'search_files', args: {}, turn: 2 } }); tick()
    expect(text(frame())).toMatch(/◇ \S+ scan-repo · turn 2 · search_files/)

    host.queued = { text: 'Queued draft item', options: {} }
    host.emit({ type: 'queue', count: 1, latest: host.queued.text }); tick()
    expect(text(frame())).toContain('Queued 1 · Queued draft item')
    app.write('\x1b[A'); tick()
    expect(text(frame())).toContain('❯ Queued draft item')
  })

  it('collapses large multi-line pastes into atomic chips, supports Ctrl+G inline expand, and submits full payload', () => {
    const { host, app, frame } = mount(84, 24)
    const idleRules = composerRules(frame())
    const bigSnippet = Array.from({ length: 12 }, (_, idx) => `const line_${idx} = ${idx};`).join('\n')

    paste(app, bigSnippet)
    expect(text(frame())).toContain('[Pasted text #1 · 12 lines]')
    // Composer remains a compact single row instead of ballooning to 6 rows!
    expect(composerRules(frame())).toEqual(idleRules)

    // Atomic backspace deletes the whole chip in a single keystroke
    app.write('\x7f'); tick()
    expect(text(frame())).not.toContain('[Pasted text #1')

    // Re-paste, type prefix, and submit -> host receives full 12-line expanded text
    app.write('Review: '); tick()
    paste(app, bigSnippet)
    app.write('\r'); tick()
    expect(host.submitted).toHaveLength(1)
    expect(host.submitted[0]!).toContain('Review: const line_0 = 0;')
    expect(host.submitted[0]!).toContain('const line_11 = 11;')

    // Ctrl+G expands a pasted chip inline for direct editing
    paste(app, bigSnippet)
    expect(text(frame())).toContain('[Pasted text #3 · 12 lines]')
    app.write('\x07'); tick() // Ctrl+G
    expect(text(frame())).toContain('const line_11 = 11;')
  })

  it('handles mouse clicks on folded previews, scroll pills, shortcuts, and OSC 11 background replies', () => {
    const { host, app, frame } = mount(84, 24)
    // OSC 11 background reply must never leak raw bytes into composer
    app.write('\x1b]11;rgb:f8f8/f9f9/fafa\x07'); tick()
    expect(text(frame())).toContain('Ask anything…')
    expect(text(frame())).not.toContain('rgb:')
    app.write('\x1b]11;rgb:1212/1414/1818\x07'); tick()

    // Click `? for shortcuts` on status row (bottom row, left side)
    app.write(`\x1b[<0;4;24M`); tick()
    expect(text(frame())).toContain('Keyboard shortcuts')
    app.write(`\x1b[<0;4;24M`); tick()
    expect(text(frame())).not.toContain('Keyboard shortcuts')

    // Click `… +5 more lines` preview row to expand tool output
    app.write('run tool\r'); tick()
    host.agent({ type: 'tool:call', toolCall: command })
    host.agent({ type: 'tool:result', toolResult: commandResult('l1\nl2\nl3\nl4\nl5\nl6\nl7') }); tick()
    const moreRowIdx = plain(frame()).findIndex(line => line.includes('more lines'))
    expect(moreRowIdx).toBeGreaterThan(0)
    app.write(`\x1b[<0;10;${moreRowIdx + 1}M`); tick()
    expect(text(frame())).toContain('l7')
  })

  it('supports /copy + OSC 52, /context, /effort, /doctor, /diff, fuzzy commands, inline ghost & Ctrl+X Ctrl+E', async () => {
    const host = new LayoutHost()
    const frames: TerminalFrame[] = []
    const osc52Payloads: string[] = []
    const app = new TerminalApp({
      host: host as unknown as TerminalHost,
      startup: 'new',
      columns: 92,
      rows: 28,
      onFrame: f => { frames.push(f) },
      onExit() {},
      onOsc52: seq => osc52Payloads.push(seq),
      onExternalEditor: async initial => `${initial}\nEdited in $EDITOR`,
    })
    mounted.push(app)
    app.start()
    const latest = () => text(frames.at(-1)!)

    // Send a prompt and receive fenced code block
    app.write('Write helper function\r'); tick()
    host.agent({ type: 'stream:delta', text: 'Here is code:\n\n```ts\nexport const answer = 42;\nreturn answer;\n```' })
    host.agent({ type: 'stream:end' })
    host.emit({ type: 'run', status: 'settled', settlement: { outcome: 'completed' } }); tick()

    // Ctrl+Y copies lossless code without `▎` rail and emits OSC 52
    app.write('\x19'); await Promise.resolve(); tick()
    expect(host.copied).toEqual(['export const answer = 42;\nreturn answer;'])
    expect(osc52Payloads[0]).toContain('\x1b]52;c;')
    expect(latest()).toContain('Copied code block #1 · ts (2 lines)')

    // Fuzzy command match `/rsm` -> `/resume` and inline ghost on `/eff`
    app.write('/rsm'); tick()
    expect(latest()).toContain('/resume')
    app.write('\x15/eff'); tick()
    expect(latest()).toContain('/effort [low|medium|high|max|off]')

    // History inline ghost + Tab completion
    app.write('\x15Write help'); tick()
    expect(latest()).toContain('Write helper function')
    app.write('\t'); tick()
    expect(latest()).toContain('❯ Write helper function')

    // Ctrl+X Ctrl+E launches external editor and loads multi-line draft
    app.write('\x18'); app.write('\x05')
    await Promise.resolve(); await Promise.resolve(); tick()
    expect(latest()).toContain('Edited in $EDITOR')
    app.write('\x03'); tick() // clear draft

    // /effort high updates status bar badge
    app.write('/effort high\r'); tick()
    expect(latest()).toContain('layout-model ●')

    // /context renders visual block matrix
    app.write('/context\r'); tick()
    expect(latest()).toContain('Context window composition')
    expect(latest()).toContain('■')
    expect(latest()).toContain('System & Memory')

    // /doctor renders diagnostics
    app.write('/doctor\r'); tick()
    expect(latest()).toContain('FluxAgent diagnostics')
    expect(latest()).toContain('Terminal Engine')

    // /diff opens interactive workspace diff viewer pane
    app.write('/diff\r')
    await Promise.resolve(); await Promise.resolve(); tick()
    expect(latest()).toContain('Workspace diff')
    expect(latest()).toContain('src/demo.ts')
    expect(latest()).toContain('const newVal = 2;')
    app.write('\x1b'); tick()
  })
})
