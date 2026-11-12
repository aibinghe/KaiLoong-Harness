import type { AgentEventType } from '@fluxos/agent-runtime/agentEngine'
import chalk from 'chalk'
import stripAnsi from 'strip-ansi'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostEvent, TaskItem, HostStatus, TerminalHost } from '../host/terminalHost'
import { setLocale, t } from '../i18n'
import { displayWidth, type TerminalFrame } from '../terminal'
import { FLUX_MARK_COMPACT } from './brandMark'
import { permissionBadge, reasoningLabel, startupHeader, workspaceLabel } from './startup'
import { TerminalApp } from './terminalApp'

const baseStatus: HostStatus = {
  model: 'runtime-model', provider: 'openai', mode: 'vibe', approvalPolicy: 'ask', capabilityProfile: 'workspace-write',
  busy: false, contextTokens: 0, contextWindow: 100000,
  git: { enabled: false, phase: 'disabled', snapshot: null, updatedAt: 0 },
}
const originalColorLevel = chalk.level
const mounted: TerminalApp[] = []
const plain = (frame: TerminalFrame) => frame.lines.map(stripAnsi)
const text = (frame: TerminalFrame) => plain(frame).join('\n')
const tick = () => vi.advanceTimersByTime(35)

class StartupHost {
  readonly config = { model: 'runtime-model', apiKey: 'test-only', baseUrl: 'https://test.invalid' }
  readonly workspacePath = '/Users/example/work/FluxAgent'
  private busy = false
  private readonly listeners = new Set<(event: HostEvent) => void>()
  constructor(private readonly identity: HostStatus) {}
  status(): HostStatus { return { ...this.identity, busy: this.busy } }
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
  submit(content: string) {
    this.emit({ type: 'run', status: 'started' })
    this.agent({ type: 'turn:start', turn: { id: 'first-user', role: 'user', content, timestamp: Date.now() } })
    this.agent({ type: 'stream:start' })
    return 'started' as const
  }
}

function mount(columns: number, rows: number, overrides: Partial<HostStatus> = {}) {
  const host = new StartupHost({ ...baseStatus, ...overrides }), frames: TerminalFrame[] = []
  const app = new TerminalApp({ host: host as unknown as TerminalHost, startup: 'new', version: '1.2.3-test', columns, rows, onExit() {}, onFrame(frame) {
    expect(frame.lines).toHaveLength(rows)
    expect(frame.lines.every(line => !line.includes('\n') && displayWidth(line) <= columns - 1)).toBe(true)
    frames.push(frame)
  } })
  mounted.push(app); app.start()
  return { app, host, frame: () => frames.at(-1)!, frames }
}

beforeEach(() => { vi.useFakeTimers(); setLocale('en'); chalk.level = 1 })
afterEach(() => { mounted.splice(0).forEach(app => app.dispose()); chalk.level = originalColorLevel; vi.useRealTimers() })

describe('actual startup identity', () => {
  it('shows version, runtime model, provider, workspace and both permission dimensions', () => {
    const { frame } = mount(120, 40)
    const content = text(frame())
    for (const value of ['FluxAgent v1.2.3-test', 'runtime-model', 'OpenAI', '/Users/example/work/FluxAgent', 'Confirm each action', 'workspace write']) expect(content).toContain(value)
    for (const old of ['Start a new task', 'Turn an idea into a result', 'History stays above', '/resume to continue a conversation']) expect(content).not.toContain(old)
    expect(content).not.toMatch(/Reasoning high|YOLO|bypass/i)
  })

  it('keeps approval policy distinct from a full-access boundary and does not fabricate reasoning', () => {
    const ask = permissionBadge({ approvalPolicy: 'ask', capabilityProfile: 'danger-full-access' })
    const full = permissionBadge({ approvalPolicy: 'full', capabilityProfile: 'danger-full-access' })
    expect(stripAnsi(ask)).toBe('✓ Confirm each action · full access')
    expect(stripAnsi(full)).toBe('! Full auto · full access')
    expect(ask).not.toContain('\x1b[31m')
    expect(full).toContain('\x1b[31m')
    expect(reasoningLabel({})).toBe('')
    expect(reasoningLabel({ reasoning: { enabled: false, effort: 'high' } })).toBe('Reasoning off')
    expect(reasoningLabel({ reasoning: { enabled: true, effort: 'low' } })).toBe('Reasoning low')
    expect(reasoningLabel({ reasoning: { enabled: true } })).toBe('Reasoning on')
    const without = startupHeader({ width: 100, maxRows: 8, workspacePath: '/test/work', status: { ...baseStatus, model: 'a-model-named-high' } }).map(stripAnsi).join('\n')
    const withReasoning = startupHeader({ width: 100, maxRows: 8, workspacePath: '/test/work', status: { ...baseStatus, reasoning: { enabled: true, effort: 'xhigh' } } }).map(stripAnsi).join('\n')
    expect(without).not.toContain('Reasoning')
    expect(withReasoning).toContain('Reasoning xhigh')
  })

  it.each(['en', 'zh-CN'] as const)('keeps identity and permissions readable at 40x14 in %s', locale => {
    setLocale(locale)
    const { frame } = mount(40, 14)
    expect(text(frame())).toContain('FluxAgent v1.2.3-test')
    expect(text(frame())).toContain('runtime-model')
    expect(text(frame())).toContain(t('identity.approval.ask'))
    expect(text(frame())).toContain(t('identity.access.workspace'))
    expect(frame().cursor).toMatchObject({ row: 11, column: 5 })
  })

  it('abbreviates only the home prefix and retains the active directory when clipping paths', () => {
    expect(workspaceLabel('/Users/example/work/FluxAgent', 80, '/Users/example')).toBe('~/work/FluxAgent')
    expect(workspaceLabel('/Users/example-other/work', 80, '/Users/example')).toBe('/Users/example-other/work')
    const clipped = workspaceLabel('/Users/example/a-very-long-path/项目/FluxAgent', 22, '/Users/example')
    expect(clipped).toContain('~')
    expect(clipped).toContain('…')
    expect(clipped.endsWith('FluxAgent')).toBe(true)
    expect(displayWidth(clipped)).toBeLessThanOrEqual(22)
  })

  it('keeps complete reasoning and permission settings within a five-row narrow identity', () => {
    const rows = startupHeader({ width: 37, maxRows: 5, version: '9.8.7', workspacePath: '/work/项目目录', status: {
      ...baseStatus, model: 'raw-configured-model-id-that-is-very-long', reasoning: { enabled: true, effort: 'xhigh' },
    } })
    const content = rows.map(stripAnsi).join('\n')
    expect(rows).toHaveLength(5)
    expect(rows.every(row => displayWidth(row) <= 37)).toBe(true)
    for (const value of ['FluxAgent v9.8.7', 'raw-configured', 'Reasoning xhigh', '/work/项目目录', 'Confirm each action', 'workspace write']) expect(content).toContain(value)
    expect(content).toContain('…')
    expect(startupHeader({ width: 37, maxRows: 4, workspacePath: '/work', status: baseStatus })).toEqual([])
  })

  it.each([[80, 24], [120, 40], [213, 51]])('keeps the body blank below its compact identity at %ix%i', (columns, rows) => {
    const { app, host, frame } = mount(columns, rows)
    const baseline = frame().cursor
    const initial = plain(frame())
    const identity = startupHeader({ width: columns - 3, maxRows: rows - 6, version: '1.2.3-test', workspacePath: host.workspacePath, status: host.status() })
    const upperRule = initial.findLastIndex(line => /^╭─+╮$/.test(line.trim()))
    expect(identity.length).toBeGreaterThan(0)
    expect(initial.slice(identity.length, upperRule).every(line => !line.trim())).toBe(true)
    expect(initial.slice(0, identity.length).some(line => line.includes(FLUX_MARK_COMPACT.rows[0]!.trim()))).toBe(true)
    app.write('draft'); tick()
    expect(frame().cursor?.row).toBe(baseline?.row)
    app.write('\x15'); tick()
    expect(plain(frame()).slice(identity.length, upperRule).every(line => !line.trim())).toBe(true)
    app.write('FIRST_REAL_MESSAGE\r'); tick()
    expect(text(frame())).toContain('FIRST_REAL_MESSAGE')
    expect(frame().cursor).toEqual(baseline)
    host.agent({ type: 'stream:delta', text: 'FIRST_REAL_ANSWER' }); tick()
    host.emit({ type: 'run', status: 'settled', settlement: { outcome: 'completed' } }); tick()
    expect(text(frame())).toContain('FIRST_REAL_ANSWER')
    expect(frame().cursor).toEqual(baseline)
  })

  it('keeps startup notices above the composer instead of hiding their tail underneath it', () => {
    const { host, frame } = mount(120, 40)
    host.agent({ type: 'notification', level: 'error', message: Array.from({ length: 50 }, (_, index) => `STARTUP_NOTICE_${index}`).join('\n') }); tick()
    expect(text(frame())).toContain('STARTUP_NOTICE_49')
    const lastNotice = plain(frame()).findIndex(line => line.includes('STARTUP_NOTICE_49'))
    const upperRule = plain(frame()).findLastIndex(line => /^╭─+╮$/.test(line.trim()))
    expect(lastNotice).toBeLessThan(upperRule)
    expect(frame().cursor?.row).toBe(37)
  })
})
