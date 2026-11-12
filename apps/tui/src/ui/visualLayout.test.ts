import type { AgentEventType } from '@fluxos/agent-runtime/agentEngine'
import type { ToolCall, ToolResult } from '@fluxos/contracts/agentTypes'
import { createRequire } from 'node:module'
import chalk from 'chalk'
import stripAnsi from 'strip-ansi'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostEvent, TaskItem, HostStatus, TerminalHost } from '../host/terminalHost'
import { setLocale } from '../i18n'
import { displayWidth, NativeTerminalRenderer, type TerminalFrame } from '../terminal'
import { TerminalApp } from './terminalApp'

class VisualHost {
  readonly config = { model: 'layout-model', apiKey: 'test-only', baseUrl: 'https://test.invalid' }
  readonly workspacePath = '/test/FluxAgent'
  readonly conversationId = 'visual-conversation'
  private readonly listeners = new Set<(event: HostEvent) => void>()
  private busy = false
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
    this.listeners.forEach(listener => listener(event))
  }
  agent(event: AgentEventType) { this.emit({ type: 'agent', event }) }
  status(): HostStatus { return { model: 'layout-model', provider: 'custom', mode: 'vibe', approvalPolicy: 'ask', capabilityProfile: 'danger-full-access', busy: this.busy, contextTokens: 1000, contextWindow: 100000,
    git: { enabled: false, phase: 'disabled', snapshot: null, updatedAt: 0 } } }
  submit(text: string) {
    this.emit({ type: 'run', status: 'started' })
    this.agent({ type: 'turn:start', turn: { id: 'visual-user', role: 'user', content: text, timestamp: Date.now() } })
    this.agent({ type: 'stream:start' })
    return 'started' as const
  }
  respond(requestId: string) {
    this.agent({ type: 'approval:state', requestId, requestKind: 'permission', state: 'resolved', question: 'Review command' })
    return true
  }
}

const scenes: TerminalApp[] = []
const originalColorLevel = chalk.level
const tick = () => vi.advanceTimersByTime(35)
const lines = (frame: TerminalFrame) => frame.lines.map(stripAnsi)
const text = (frame: TerminalFrame) => lines(frame).join('\n')
/** The composer frame: a rounded top whose next row holds the `›` prompt, and its matching bottom. */
const rules = (frame: TerminalFrame) => {
  const rows = lines(frame).map(line => line.trim())
  const top = rows.findIndex((line, index) => /^╭─+╮$/.test(line) && /^│ › /.test(rows[index + 1] ?? ''))
  if (top < 0) return []
  const bottom = rows.findIndex((line, index) => index > top && /^╰─+╯$/.test(line))
  return bottom < 0 ? [top] : [top, bottom]
}
const tool: ToolCall = { id: 'visual-command', name: 'run_command', arguments: { command: 'printf APPROVAL_REVIEW_ONLY' } }
const result: ToolResult = { toolCallId: tool.id, name: tool.name, output: 'STDOUT_PLAIN\nnext line', isError: false,
  data: { kind: 'command', command: 'printf APPROVAL_REVIEW_ONLY', stdout: 'STDOUT_PLAIN\nnext line', stderr: '', process: { state: 'exited', exitCode: 0 }, expectedExitCodes: [0] } }

function scene(columns: number, rows: number) {
  const host = new VisualHost(), frames: TerminalFrame[] = []
  const app = new TerminalApp({ host: host as unknown as TerminalHost, startup: 'new', columns, rows, onExit() {}, onFrame(frame) {
    expect(frame.lines).toHaveLength(rows)
    expect(frame.lines.every(line => !line.includes('\n') && displayWidth(line) <= columns - 1)).toBe(true)
    frames.push(frame)
  } })
  scenes.push(app); app.start()
  return { app, host, frame: () => frames.at(-1)!, frames }
}

beforeEach(() => { vi.useFakeTimers(); setLocale('en'); chalk.level = 1 })
afterEach(() => { scenes.splice(0).forEach(app => app.dispose()); chalk.level = originalColorLevel; vi.useRealTimers() })

describe('terminal visual structure', () => {
  it.each([[80, 24, 17], [120, 40, 33], [40, 14, 8]])('uses one real input row at %ix%i and retains at least %i content rows', (columns, rows, minimumContentRows) => {
    const { app, host, frame } = scene(columns, rows)
    const startupText = text(frame())
    const [upper, lower] = rules(frame())
    expect(rules(frame())).toHaveLength(2)
    expect(lower! - upper! - 1).toBe(1)
    expect(frame().cursor).toMatchObject({ row: lower! - 1, column: 5 })
    expect(lower).toBe(rows - 2)
    expect(lines(frame()).at(-1)).toContain('layout-model')
    expect(lines(frame()).at(-1)?.startsWith('   ')).toBe(true)
    app.write('Measure content capacity\r'); tick()
    host.agent({ type: 'stream:delta', text: Array.from({ length: 100 }, (_, index) => `CAP_ROW_${String(index).padStart(3, '0')}`).join('\n') }); tick()
    expect(lines(frame()).filter(line => line.includes('CAP_ROW_')).length).toBeGreaterThanOrEqual(minimumContentRows)
    expect(rules(frame())).toEqual([upper, lower])
    expect(startupText).not.toContain('Turn an idea into a result')
    expect(startupText).not.toContain('History stays above; input stays here')
  })

  it.each([[80, 24], [120, 40], [40, 14]])('preserves its baseline across actual content states at %ix%i', (columns, rows) => {
    const { app, host, frame } = scene(columns, rows)
    const cursor = frame().cursor, baseline = rules(frame())
    app.write('Review rendering\r'); tick()
    host.agent({ type: 'stream:delta', text: 'NORMAL_FOREGROUND is the answer.' }); tick()
    expect(frame().cursor).toEqual(cursor); expect(rules(frame())).toEqual(baseline)
    host.agent({ type: 'stream:end' }); host.agent({ type: 'tool:call', toolCall: tool }); tick()
    host.agent({ type: 'tool:result', toolResult: result }); tick()
    host.emit({ type: 'run', status: 'settled', settlement: { outcome: 'completed' } }); tick()
    expect(frame().cursor).toEqual(cursor); expect(rules(frame())).toEqual(baseline)
    app.write('\x0f'); tick(); expect(frame().cursor).toEqual(cursor); expect(rules(frame())).toEqual(baseline)
    app.write('\x0f'); tick(); expect(frame().cursor).toEqual(cursor); expect(rules(frame())).toEqual(baseline)
    expect(text(frame()).match(/STDOUT_PLAIN/g)).toHaveLength(1)
  })

  it('keeps no persistent header once a conversation is open', () => {
    const { host, frame } = scene(40, 14)
    host.emit({ type: 'conversation', reason: 'switched', conversationId: 'long-title', title: 'CONTEXT_TITLE '.repeat(8), turns: [] }); tick()
    expect(lines(frame())[0]!.trim()).toBe('')
    expect(text(frame())).not.toContain('FluxAgent v')
    // The title appears once, in the transcript notice that reports the switch.
    expect(lines(frame()).find(line => line.includes('CONTEXT_TITLE'))?.trim().startsWith('Opened:')).toBe(true)
  })

  it('opens matching slash commands above a fixed composer and executes the selected help action', () => {
    const { app, frame } = scene(80, 24)
    const baseline = rules(frame()), inputRow = frame().cursor!.row
    app.write('/he'); tick()
    expect(text(frame())).toContain('/help')
    expect(text(frame())).toContain('Show help')
    expect(frame().cursor?.row).toBe(inputRow)
    expect(rules(frame())).toEqual(baseline)
    app.write('\r'); tick()
    expect(text(frame())).toContain('Commands')
    expect(text(frame())).toContain('/new')
    expect(frame().cursor).toMatchObject({ row: inputRow, column: 5 })
    expect(rules(frame())).toEqual(baseline)
  })

  it('selects and fills a slash argument command, while Escape only closes its popup', () => {
    const { app, frame } = scene(80, 24)
    app.write('/r'); tick()
    expect(text(frame())).toContain('Open conversation history')
    expect(text(frame())).toContain('Rename the current conversation')
    app.write('\x1b[B\t'); tick()
    expect(lines(frame())[frame().cursor!.row]).toMatch(/^ │ › \/rename +│$/)
    expect(frame().cursor?.column).toBe(13)
    expect(text(frame())).not.toContain('Rename the current conversation')
    app.write('\x15/r'); tick()
    expect(text(frame())).toContain('Rename the current conversation')
    app.write('\x1b'); vi.advanceTimersByTime(65)
    expect(lines(frame())[frame().cursor!.row]).toMatch(/^ │ › \/r +│$/)
    expect(text(frame())).not.toContain('Rename the current conversation')
  })

  it('gives a slash popup its own mouse target without toggling the tool underneath it', () => {
    const { app, host, frame } = scene(80, 24)
    app.write('Review rendering\r'); tick()
    host.agent({ type: 'stream:delta', text: Array.from({ length: 35 }, (_, index) => `Earlier source ${index}`).join('\n') })
    host.agent({ type: 'stream:end' }); host.agent({ type: 'tool:call', toolCall: tool })
    const output = Array.from({ length: 20 }, (_, index) => `HIDDEN_OUTPUT_${index}`).join('\n')
    host.agent({ type: 'tool:result', toolResult: { ...result, output, data: { ...result.data as Extract<NonNullable<ToolResult['data']>, { kind: 'command' }>, stdout: output } } }); tick()
    host.emit({ type: 'run', status: 'settled', settlement: { outcome: 'completed' } }); tick()
    app.write('\x1b[1;3A'); tick() // Focus its disclosure; it remains at the natural tail.
    const toolY = lines(frame()).findIndex(line => line.includes('APPROVAL_REVIEW_ONLY'))
    expect(toolY).toBeGreaterThan(2)
    expect(lines(frame())[toolY]).toContain('▸')
    app.write('/'); tick()
    const commandUnderPointer = lines(frame())[toolY]!.match(/\/(new|resume|rename|plan|vibe|help|exit)\b/)?.[1]
    expect(commandUnderPointer).toBeTruthy()
    app.write(`\x1b[<0;3;${toolY + 1}M`); tick()
    expect(lines(frame())[frame().cursor!.row]).toMatch(new RegExp(`^ │ › /${commandUnderPointer} +│$`))
    expect(lines(frame()).find(line => line.includes('APPROVAL_REVIEW_ONLY'))).toContain('▸')
    expect(text(frame())).not.toContain('HIDDEN_OUTPUT_19')
  })

  it.each([[80, 24], [120, 40], [40, 14]])('uses the approval itself as the input surface at %ix%i', (columns, rows) => {
    const { app, host, frame } = scene(columns, rows)
    const normalCursor = frame().cursor, normalRules = rules(frame())
    app.write('Review command\r'); tick()
    host.agent({ type: 'tool:call', toolCall: tool })
    host.agent({ type: 'ask:user', requestId: tool.id, toolName: tool.name, command: 'printf APPROVAL_REVIEW_ONLY', question: 'Review command', options: ['allow-once', 'allow-run', 'allow-session', 'deny'] }); tick()
    expect(frame().cursor).toBeNull()
    expect(text(frame()).match(/APPROVAL_REVIEW_ONLY/g)).toHaveLength(1)
    expect(text(frame())).toContain('Allow once')
    expect(text(frame())).not.toContain('Answer the request above first')
    // The normal two-rule composer must disappear instead of becoming an empty locked box.
    expect(rules(frame()).length).toBeLessThan(2)
    app.write('1'); tick()
    expect(frame().cursor).toEqual(normalCursor)
    expect(rules(frame())).toEqual(normalRules)
    expect(text(frame())).not.toContain('Needs your approval')
  })

  it.each([
    ['dark', '#151515', '#e5e5e5'],
    ['light', '#ffffff', '#202124'],
  ])('keeps ordinary source readable in the %s terminal palette', async (_name, background, foreground) => {
    const { app, host, frame } = scene(80, 24)
    app.write('Review rendering\r'); tick()
    host.agent({ type: 'stream:delta', text: 'NORMAL_FOREGROUND' }); host.agent({ type: 'stream:end' })
    host.agent({ type: 'tool:call', toolCall: tool }); host.agent({ type: 'tool:result', toolResult: result }); tick()
    host.emit({ type: 'run', status: 'settled', settlement: { outcome: 'completed' } }); tick()
    const { Terminal } = createRequire(import.meta.url)('@xterm/headless')
    const terminal = new Terminal({ cols: 80, rows: 24, allowProposedApi: true, theme: { background, foreground } })
    const patches: string[] = [], renderer = new NativeTerminalRenderer({ output: { write(value) { patches.push(value) } } })
    try {
      renderer.render(frame()); renderer.flush()
      const written = new Promise<void>(resolve => terminal.write(patches.join(''), resolve))
      await vi.advanceTimersByTimeAsync(5)
      await written
      for (const marker of ['NORMAL_FOREGROUND', 'STDOUT_PLAIN']) {
        const y = lines(frame()).findIndex(line => line.includes(marker))
        expect(y).toBeGreaterThanOrEqual(0)
        const line = lines(frame())[y]!, x = displayWidth(line.slice(0, line.indexOf(marker)))
        const cell = terminal.buffer.active.getLine(y).getCell(x)
        expect(cell.isFgDefault()).toBe(true)
        expect(cell.isBgDefault()).toBe(true)
        expect(Boolean(cell.isDim())).toBe(false)
        expect(Boolean(cell.isBold())).toBe(false)
      }
    } finally { renderer.dispose(); terminal.dispose() }
  })
})
