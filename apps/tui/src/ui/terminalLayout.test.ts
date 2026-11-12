import type { AgentEventType } from '@fluxos/agent-runtime/agentEngine'
import type { AgentTurn, ToolCall, ToolResult } from '@fluxos/contracts/agentTypes'
import { EventEmitter } from 'node:events'
import stripAnsi from 'strip-ansi'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLocale } from '../i18n'
import type { HostEvent, TaskItem, HostStatus, TerminalHost } from '../host/terminalHost'
import { displayWidth, NativeTerminalRenderer, type TerminalFrame } from '../terminal'
import { TerminalApp } from './terminalApp'

/** Deterministic public host events exercise the real controller, decoder and layout. */
class LayoutHost {
  readonly config = { model: 'layout-model', apiKey: 'test-only', baseUrl: 'https://test.invalid' }
  readonly workspacePath = '/test/workspace'
  readonly conversationId = 'layout-conversation'
  readonly submitted: string[] = []
  readonly responses: Array<{ id: string; answer: string }> = []
  readonly denials: Array<{ id: string; reason?: string }> = []
  nextRequest?: Extract<AgentEventType, { type: 'ask:user' }>
  private busy = false
  private listeners = new Set<(event: HostEvent) => void>()

  subscribe(listener: (event: HostEvent) => void) { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  tasks(): TaskItem[] { return [] }
  listFiles(): Promise<string[]> { return Promise.resolve([]) }
  readonly settings = {}
  usage() { return { input: 0, output: 0 } }
  projectMcp() { return { untrusted: [], digest: null, errors: [] } }
  skills(): [] { return [] }
  backgroundTasks(): [] { return [] }
  emit(event: HostEvent) {
    if (event.type === 'run') this.busy = event.status === 'started'
    for (const listener of this.listeners) listener(event)
  }
  agent(event: AgentEventType) { this.emit({ type: 'agent', event }) }
  status(): HostStatus { return { model: 'layout-model', provider: 'custom', mode: 'vibe', approvalPolicy: 'ask', capabilityProfile: 'danger-full-access', busy: this.busy, contextTokens: 0, contextWindow: 100000, git: { enabled: false, phase: 'disabled', snapshot: null, updatedAt: 0 } } }
  submit(text: string) {
    this.submitted.push(text)
    this.emit({ type: 'run', status: 'started' })
    this.agent({ type: 'turn:start', turn: { id: `user-${this.submitted.length}`, role: 'user', content: text, timestamp: Date.now() } })
    this.agent({ type: 'stream:start' })
    return 'started' as const
  }
  respond(id: string, answer: string) {
    this.responses.push({ id, answer })
    this.agent({ type: 'approval:state', requestId: id, requestKind: 'permission', state: 'resolved', question: 'Run the command?' })
    if (this.nextRequest) { const request = this.nextRequest; this.nextRequest = undefined; this.agent(request) }
    return true
  }
  deny(id: string, reason?: string) { this.denials.push({ id, reason }); return this.respond(id, 'deny') }
  stop() { this.emit({ type: 'run', status: 'settled', settlement: { outcome: 'interrupted' } }) }
  restore(turns: AgentTurn[]) { this.emit({ type: 'conversation', reason: 'switched', conversationId: this.conversationId, title: 'Layout history', turns }) }
}

const mounted: TerminalApp[] = []
const plain = (frame: TerminalFrame) => frame.lines.map(stripAnsi)
const text = (frame: TerminalFrame) => plain(frame).join('\n')
/** The composer frame: a rounded top whose next row holds the `›` prompt, and its matching bottom. */
const rules = (frame: TerminalFrame) => {
  const rows = plain(frame).map(line => line.trim())
  const top = rows.findIndex((line, index) => /^╭─+╮$/.test(line) && /^│ › /.test(rows[index + 1] ?? ''))
  if (top < 0) return []
  const bottom = rows.findIndex((line, index) => index > top && /^╰─+╯$/.test(line))
  return bottom < 0 ? [top] : [top, bottom]
}
const tick = () => vi.advanceTimersByTime(35)
const paste = (app: TerminalApp, value: string) => { app.write(`\x1b[200~${value}\x1b[201~`); tick() }

function mount(columns = 80, rows = 32, present?: (frame: TerminalFrame) => boolean) {
  const host = new LayoutHost(), frames: TerminalFrame[] = [], invalidated = vi.fn()
  const app = new TerminalApp({ host: host as unknown as TerminalHost, startup: 'new', columns, rows,
    onFrame(frame) {
      expect(frame.lines).toHaveLength(frame.rows)
      expect(frame.lines.every(line => !line.includes('\n') && displayWidth(line) <= frame.columns - 1)).toBe(true)
      if (frame.cursor) {
        expect(frame.cursor.row).toBeGreaterThanOrEqual(0); expect(frame.cursor.row).toBeLessThan(frame.rows)
        expect(frame.cursor.column).toBeGreaterThanOrEqual(0); expect(frame.cursor.column).toBeLessThan(frame.columns)
      }
      frames.push(frame)
      return present?.(frame)
    }, onExit() {}, onInvalidate: invalidated })
  mounted.push(app)
  app.start()
  const frame = () => frames.at(-1)!
  return { host, app, frame, frames, invalidated }
}

const command: ToolCall = { id: 'layout-command', name: 'run_command', arguments: { command: 'printf layout-marker' } }
const commandResult = (output: string): ToolResult => ({ toolCallId: command.id, name: command.name, output, isError: false,
  data: { kind: 'command', command: 'printf layout-marker', stdout: output, stderr: '', process: { state: 'exited', exitCode: 0 }, expectedExitCodes: [0] } })

beforeEach(() => { vi.useFakeTimers(); setLocale('en') })
afterEach(() => { mounted.splice(0).forEach(app => app.dispose()); vi.useRealTimers() })

describe('native screen layout through user input and host events', () => {
  it('keeps the composer fixed through send, stream, approval, result and disclosure toggles', () => {
    const { app, host, frame, frames } = mount(80, 36)
    const initialRules = rules(frame()), initialCursor = frame().cursor!
    expect(initialRules).toHaveLength(2)
    paste(app, 'PROMPT_ONCE')
    app.write('\r'); tick()
    expect(host.submitted).toEqual(['PROMPT_ONCE'])
    host.agent({ type: 'stream:thinking_delta', text: 'THOUGHT_SOURCE_VISIBLE_ONLY_WHEN_OPEN' }); tick()
    host.agent({ type: 'stream:delta', text: 'PROGRESS_ONCE' }); tick()
    host.agent({ type: 'stream:end' })
    host.agent({ type: 'tool:call', toolCall: command })
    host.agent({ type: 'ask:user', requestId: command.id, question: 'Run the command?', toolName: command.name, command: 'printf layout-marker', options: ['allow-once', 'allow-run', 'allow-session', 'deny'] }); tick()
    expect(frame().cursor).toBeNull()
    expect(text(frame())).toContain('printf layout-marker')
    expect(rules(frame())).toEqual([])
    expect(text(frame())).not.toContain('Answer the request above first')
    paste(app, '1')
    expect(host.responses).toEqual([])
    expect(frame().cursor).toBeNull()
    app.write('1'); tick()
    expect(host.responses).toEqual([{ id: command.id, answer: 'allow-once' }])
    host.agent({ type: 'tool:result', toolResult: commandResult(Array.from({ length: 20 }, (_, index) => `OUTPUT_${index}`).join('\n')) })
    host.agent({ type: 'stream:start' }); host.agent({ type: 'stream:delta', text: 'DELIVERY_ONCE' }); tick()
    host.agent({ type: 'stream:end' })
    host.agent({ type: 'turn:complete', turn: { id: 'final-answer', role: 'assistant', content: 'DELIVERY_ONCE', timestamp: Date.now() } })
    host.emit({ type: 'run', status: 'settled', settlement: { outcome: 'completed' } }); tick()
    expect(text(frame()).match(/DELIVERY_ONCE/g)).toHaveLength(1)
    expect(text(frame())).not.toContain('OUTPUT_19')
    app.write('\x0f'); tick()
    expect(text(frame())).toContain('OUTPUT_19')
    app.write('\x0f'); tick()
    expect(text(frame())).not.toContain('OUTPUT_19')
    app.write('\x14'); tick()
    expect(text(frame())).toContain('THOUGHT_SOURCE_VISIBLE_ONLY_WHEN_OPEN')
    app.write('\x14'); tick()
    expect(text(frame())).not.toContain('THOUGHT_SOURCE_VISIBLE_ONLY_WHEN_OPEN')
    for (const captured of frames) {
      if (captured.cursor) {
        expect(rules(captured)).toEqual(initialRules)
        expect(captured.cursor.row).toBe(initialCursor.row)
      } else expect(rules(captured)).toEqual([])
      expect((text(captured).match(/PROMPT_ONCE/g) ?? []).length).toBeLessThanOrEqual(1)
      expect((text(captured).match(/DELIVERY_ONCE/g) ?? []).length).toBeLessThanOrEqual(1)
    }
  })

  it('bounds a long multiline paste to six editable rows and keeps its real insertion cursor', () => {
    const { app, host, frame } = mount(40, 28)
    const value = Array.from({ length: 12 }, (_, index) => `ROW_${index} 中文👩‍💻`).join('\n')
    paste(app, value)
    const [upper, lower] = rules(frame())
    expect(lower! - upper! - 1).toBe(6)
    expect(text(frame())).toContain('ROW_11 中文👩‍💻')
    expect(text(frame())).not.toContain('ROW_0 ')
    expect(frame().cursor).toMatchObject({ row: lower! - 1, column: 5 + displayWidth('ROW_11 中文👩‍💻') })
    app.write('\r'); tick()
    expect(host.submitted).toEqual([value])
    expect(rules(frame())[1]! - rules(frame())[0]! - 1).toBe(1)
  })

  it('requires deliberate consent and preserves a typed denial reason across queue updates', () => {
    const { app, host, frame } = mount(80, 28)
    const request = { type: 'ask:user' as const, requestId: command.id, question: 'Run the command?', toolName: command.name, command: 'printf layout-marker', options: ['allow-once', 'allow-run', 'allow-session', 'deny'] }
    app.write('permission\r'); tick(); host.agent(request); tick()
    paste(app, '1')
    app.write('\x1b1'); tick() // Alt+1
    app.write('\x1b[13;2u'); tick() // Shift+Enter
    app.write('\x1b[13;5u'); tick() // Ctrl+Enter
    expect(host.responses).toEqual([])
    app.write('4'); tick()
    paste(app, 'RETAIN_THIS_DENIAL_REASON')
    host.agent({ ...request, queuedCount: 3 }); tick()
    expect(frame().cursor).not.toBeNull()
    expect(text(frame())).toContain('RETAIN_THIS_DENIAL_REASON')
    expect(host.responses).toEqual([])
    app.write('\r'); tick()
    expect(host.denials).toEqual([{ id: command.id, reason: 'RETAIN_THIS_DENIAL_REASON' }])
    expect(host.responses).toEqual([{ id: command.id, answer: 'deny' }])
  })

  it('keeps the selected approval action visible in a short terminal', () => {
    const { app, host, frame } = mount(60, 10)
    app.write('permission\r'); tick()
    host.agent({ type: 'ask:user', requestId: command.id, question: 'Run the command?', toolName: command.name, command: 'printf layout-marker', options: ['allow-once', 'allow-run', 'allow-session', 'deny'] }); tick()
    expect(text(frame())).toContain('Allow once')
    app.write('\x1b[B'); app.write('\x1b[B'); app.write('\x1b[B'); tick()
    expect(text(frame())).toContain('Deny')
    expect(host.responses).toEqual([])
  })

  it('retains a reentrant next request and requires it to be drawn before accepting its answer', () => {
    const { app, host, frame } = mount(80, 32)
    const request = { type: 'ask:user' as const, requestId: 'first-request', question: 'Run the command?', toolName: command.name, command: 'printf FIRST_REVIEW', options: ['allow-once', 'allow-run', 'allow-session', 'deny'] }
    app.write('permission\r'); tick(); host.agent(request); tick()
    host.nextRequest = { ...request, requestId: 'second-request', command: 'printf SECOND_REQUIRES_REVIEW' }
    app.write('1')
    app.write('1') // A second key before the next frame must not grant an unseen command.
    expect(host.responses).toEqual([{ id: 'first-request', answer: 'allow-once' }])
    tick()
    expect(text(frame())).toContain('SECOND_REQUIRES_REVIEW')
    expect(text(frame())).not.toContain('This request has ended')
    app.write('2'); tick()
    expect(host.responses).toEqual([{ id: 'first-request', answer: 'allow-once' }, { id: 'second-request', answer: 'allow-run' }])
  })

  it('blocks approval when too small to review it and reveals hidden choices before acting', () => {
    const { app, host, frame } = mount(60, 6)
    app.write('permission\r'); tick()
    host.agent({ type: 'ask:user', requestId: command.id, question: 'Run the command?', toolName: command.name, command: 'printf layout-marker', options: ['allow-once', 'allow-run', 'allow-session', 'deny'] }); tick()
    expect(text(frame())).toContain('Enlarge the terminal')
    app.write('1'); app.write('\r'); tick()
    expect(host.responses).toEqual([])
    app.resize(60, 7); tick()
    expect(text(frame())).toContain('Allow once')
    expect(text(frame())).not.toContain('Deny')
    app.write('4'); tick()
    expect(host.responses).toEqual([])
    expect(frame().cursor).toBeNull() // Reveal-only: the denial editor is not entered invisibly.
    expect(text(frame())).toContain('Deny')
  })

  it('keeps approval disabled until its native frame reaches an unblocked physical output', () => {
    class BlockedOutput extends EventEmitter {
      accepted = false
      writes: string[] = []
      write(value: string) { this.writes.push(value); return this.accepted }
    }
    const output = new BlockedOutput(), renderer = new NativeTerminalRenderer({ output })
    try {
      const { app, host, frame } = mount(80, 32, next => { renderer.render(next); renderer.flush(); return renderer.isPresented(next) })
      app.write('permission\r'); tick()
      host.agent({ type: 'ask:user', requestId: command.id, question: 'Run the command?', toolName: command.name, command: 'printf PHYSICAL_REVIEW', options: ['allow-once', 'allow-run', 'allow-session', 'deny'] }); tick()
      expect(renderer.isPresented(frame())).toBe(false)
      app.write('1'); tick()
      expect(host.responses).toEqual([])
      output.accepted = true; output.emit('drain')
      vi.advanceTimersByTime(120)
      expect(renderer.isPresented(frame())).toBe(true)
      expect(output.writes.join('')).toContain('PHYSICAL_REVIEW')
      app.write('1'); tick()
      expect(host.responses).toEqual([{ id: command.id, answer: 'allow-once' }])
    } finally { renderer.dispose() }
  })

  it('uses the drawn Unicode wrap boundary for up and down editing, including the final insertion row', () => {
    const { app, host, frame } = mount(20, 20)
    // Eleven cells exactly fill the editable rail inside the composer frame at this terminal width.
    paste(app, '中文👩‍💻abcde')
    expect(frame().cursor?.column).toBe(5)
    const wrappedRow = frame().cursor!.row
    app.write('\x1b[A'); tick()
    expect(frame().cursor).toMatchObject({ row: wrappedRow - 1, column: 5 })
    app.write('X'); tick()
    app.write('\r'); tick()
    expect(host.submitted).toEqual(['X中文👩‍💻abcde'])
    app.resize(13, 10); tick()
    expect(frame().columns).toBe(13); expect(frame().rows).toBe(10)
    paste(app, '中👩‍💻文界面精确')
    expect(frame().cursor?.row).toBeLessThan(10)
    expect(frame().lines.every(line => displayWidth(line) <= 12)).toBe(true)
  })

  it('retains the visible source while reading during streaming and rewrap, then resumes the latest output', () => {
    const { app, host, frame } = mount(80, 30)
    app.write('history\r'); tick()
    const source = Array.from({ length: 100 }, (_, index) => `ROW_${String(index).padStart(3, '0')} ${'中文精确布局'.repeat(3)}`).join('\n')
    host.agent({ type: 'stream:delta', text: source }); tick()
    app.write('\x1b[5~'); tick()
    const anchor = plain(frame())[1]!.match(/ROW_\d+/)?.[0]
    expect(anchor).toBeTruthy()
    host.agent({ type: 'stream:delta', text: '\nLATEST_AFTER_READING' }); tick()
    expect(plain(frame())[1]).toContain(anchor!)
    expect(text(frame())).not.toContain('LATEST_AFTER_READING')
    app.resize(46, 30); tick()
    expect(plain(frame())[1]).toContain(anchor!)
    host.agent({ type: 'stream:delta', text: '\nLATEST_AFTER_RESIZE' }); tick()
    expect(plain(frame())[1]).toContain(anchor!)
    app.write('\x1b[1;5F'); tick()
    expect(text(frame())).toContain('LATEST_AFTER_RESIZE')
    host.agent({ type: 'stream:delta', text: '\nLATEST_FOLLOWING' }); tick()
    expect(text(frame())).toContain('LATEST_FOLLOWING')
  })

  it('ignores a footer mouse click even when a hidden tool header is underneath that screen coordinate', () => {
    const { app, host, frame } = mount(80, 24)
    const paragraphs = (prefix: string) => Array.from({ length: 30 }, (_, index) => `${prefix}_${index}`).join('\n')
    host.restore([
      { id: 'before', role: 'assistant', content: paragraphs('BEFORE'), timestamp: 1, toolCalls: [command] },
      { id: 'result', role: 'tool_result', content: '', timestamp: 2, toolResults: [commandResult(Array.from({ length: 20 }, (_, index) => `hidden output ${index}`).join('\n'))] },
      { id: 'after', role: 'assistant', content: paragraphs('AFTER'), timestamp: 3 },
    ]); tick()
    app.write('\x1b[1;3A'); tick() // Reveal the tool header at the transcript's first row.
    expect(plain(frame())[1]).toContain('▸')
    app.write('\x1b[5~'); tick()
    app.write('\x1b[<64;2;3M'); tick() // Three more rows puts that header at the upper footer rule.
    const upperRule = rules(frame())[0]!
    app.write(`\x1b[<0;2;${upperRule + 1}M`); tick()
    app.write('\x1b[1;3A'); tick()
    expect(plain(frame())[1]).toContain('▸')
    expect(plain(frame())[1]).not.toContain('▾')
  })

  it('invalidates the physical screen on Ctrl+L and keeps all geometry stable', () => {
    const { app, frame, invalidated } = mount(60, 24)
    paste(app, 'retained draft')
    const before = frame()
    app.write('\x0c'); tick()
    expect(invalidated).toHaveBeenCalledTimes(1)
    expect(plain(frame())).toEqual(plain(before))
    expect(frame().cursor).toEqual(before.cursor)
  })

  it('docks running sub-agents above the composer and marks finished ones', () => {
    const { host, app, frame } = mount(100, 30)
    app.write('go\r'); tick()
    host.agent({ type: 'subagent:start', agentId: 'a1', agentType: 'explorer', label: 'scan-repo', objective: 'Scan the repository' })
    host.agent({ type: 'subagent:progress', agentId: 'a1', agentType: 'explorer', label: 'scan-repo', event: { type: 'turn_start', turn: 2, maxTurns: 8 } })
    host.agent({ type: 'subagent:progress', agentId: 'a1', agentType: 'explorer', label: 'scan-repo', event: { type: 'tool_call', toolCallId: 't1', tool: 'search_files', args: {}, turn: 2 } }); tick()
    expect(text(frame())).toMatch(/◇ \S scan-repo · (turn 2|第 2 轮) · search_files/)
    host.agent({ type: 'subagent:end', agentId: 'a1', agentType: 'explorer', ok: true, elapsedMs: 900 }); tick()
    expect(text(frame())).toContain('◇ ✓ scan-repo')
    host.emit({ type: 'run', status: 'settled', settlement: { outcome: 'completed' } }); tick()
    expect(text(frame())).not.toContain('scan-repo')
  })
})
