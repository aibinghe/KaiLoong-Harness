import { getLocalePreference, setLocalePreference } from '@fluxagent/i18n'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolCall, ToolResult } from '@fluxos/presentation'
import { cleanResultText, createToolResultView, type ToolResultViewOptions } from '../../../packages/renderer/src/toolResultView'

// A small DOM records exactly what a result renders before any disclosure opens.
class ElementStub {
  className = ''
  dataset: Record<string, string> = {}
  children: ElementStub[] = []
  attributes: Record<string, string> = {}
  listeners = new Map<string, () => void>()
  ownText = ''
  open = false
  title = ''
  tabIndex = -1
  onclick?: () => void
  constructor(readonly tagName: string) {}
  get textContent(): string { return this.ownText + this.children.map(child => child.textContent).join('') }
  set textContent(value: string) { this.ownText = value; this.children = [] }
  get childElementCount(): number { return this.children.length }
  get classList() { return { add: (...names: string[]) => { this.className = [this.className, ...names].filter(Boolean).join(' ') } } }
  append(...children: Array<ElementStub | string>): void {
    this.children.push(...children.map(child => typeof child === 'string' ? Object.assign(new ElementStub('#text'), { ownText: child }) : child))
  }
  prepend(child: ElementStub): void { this.children.unshift(child) }
  setAttribute(key: string, value: string): void { this.attributes[key] = value }
  addEventListener(key: string, callback: () => void): void { this.listeners.set(key, callback) }
}

function descendants(root: ElementStub, predicate: (element: ElementStub) => boolean): ElementStub[] {
  return root.children.flatMap(child => [...(predicate(child) ? [child] : []), ...descendants(child, predicate)])
}
function byClass(root: ElementStub, name: string): ElementStub[] {
  return descendants(root, element => element.className.split(' ').includes(name))
}
function disclose(detail: ElementStub): void { detail.open = true; detail.listeners.get('toggle')?.() }
const call: ToolCall = { id: 'call-1', name: 'run_command', arguments: { command: 'npm test' } }
function result(value: Partial<ToolResult> = {}): ToolResult {
  return { toolCallId: call.id, name: call.name, output: '', isError: false, ...value }
}
function options(value: Partial<ToolResultViewOptions> = {}): ToolResultViewOptions {
  return { renderMarkdown: (host, source) => { host.textContent = source }, renderDiffPreview: vi.fn(), ...value }
}
function view(value: Partial<ToolResult>, opts = options(), tool = call): ElementStub {
  return createToolResultView(tool, result(value), opts) as unknown as ElementStub
}

beforeEach(() => {
  vi.stubGlobal('document', { createElement: (tag: string) => new ElementStub(tag), createElementNS: (_namespace: string, tag: string) => new ElementStub(tag), createTextNode: (text: string) => Object.assign(new ElementStub('#text'), { ownText: text }) })
})
afterEach(() => { vi.unstubAllGlobals() })

// These presentation fixtures assert the Chinese catalog explicitly.
const previousLocale = getLocalePreference()
beforeAll(() => { setLocalePreference('zh-CN') })
afterAll(() => { setLocalePreference(previousLocale) })

describe('tool result content', () => {
  it('shows the full multiline command and cleaned output without another disclosure', () => {
    const command = 'node << EOF\nconsole.log("done")\nEOF'
    const stdout = `\u001b[32m${Array.from({ length: 20 }, (_, index) => `line ${index}`).join('\n')}\u001b[0m\n<runtime_context>private instructions</runtime_context>`
    const host = view({ data: { kind: 'command', command, cwd: '/project', stdout, process: { state: 'exited', exitCode: 0 }, expectedExitCodes: [0] } })
    expect(byClass(host, 'tool-command-source')[0].textContent).toBe(`$ ${command}`)
    expect(byClass(host, 'tool-command-log')[0].textContent).toContain('line 19')
    expect(host.textContent).not.toContain('private instructions')
    expect(host.textContent).not.toContain('\u001b')
    expect(host.textContent).not.toContain('/project')
    expect(descendants(host, element => element.tagName === 'details')).toHaveLength(0)
    expect(byClass(host, 'tool-result-scroll')).toHaveLength(0)
    expect(byClass(host, 'tool-command-panel')).toHaveLength(1)
    expect(byClass(host, 'tool-command-panel')[0].attributes['aria-label']).toBe('命令详情')
    expect(byClass(host, 'tool-command-heading').map(header => header.textContent)).toEqual(['执行的命令', '命令输出退出码 0'])
    expect(host.textContent).not.toContain('终端')
  })

  it('labels stdout and stderr separately while keeping process status and command copying', () => {
    const host = view({ data: { kind: 'command', command: 'check', stdout: 'passed checks', stderr: 'warning detail', process: { state: 'exited', exitCode: 0 }, expectedExitCodes: [0] } })
    const sections = byClass(host, 'tool-command-section')
    expect(sections).toHaveLength(2)
    expect(sections[0].textContent).toContain('执行的命令')
    expect(sections[0].textContent).not.toContain('passed checks')
    expect(sections[1].textContent).not.toContain('$ check')
    expect(byClass(host, 'tool-command-log').map(log => log.textContent)).toEqual(['passed checks', 'warning detail'])
    expect(byClass(host, 'tool-command-stream-label')[0].textContent).toBe('错误输出')
    expect(descendants(sections[0], element => element.tagName === 'button')[0].attributes['aria-label']).toBe('复制命令')
  })

  it('keeps command and output labels while waiting or paused, and marks an empty result', () => {
    for (const status of ['running', 'paused'] as const) {
      const host = createToolResultView(call, undefined, { ...options(), status }) as unknown as ElementStub
      expect(byClass(host, 'tool-command-heading').map(header => header.textContent)).toEqual(['执行的命令', '命令输出'])
      expect(host.textContent).toContain(status === 'paused' ? '操作已暂停' : '正在执行')
    }
    const host = view({ data: { kind: 'command', command: 'check', stdout: '', process: { state: 'exited', exitCode: 0 }, expectedExitCodes: [0] } })
    expect(byClass(host, 'tool-command-empty')[0].textContent).toBe('无输出')
  })

  it('keeps a command rejected before launch separate from its error without inventing an exit code', () => {
    const host = view({ isError: true, output: 'permission denied' })
    const sections = byClass(host, 'tool-command-section')
    expect(sections[0].textContent).toContain(call.arguments.command)
    expect(sections[0].textContent).not.toContain('permission denied')
    expect(sections[1].textContent).toContain('permission denied')
    expect(host.textContent).not.toContain('退出码')
  })

  it('keeps error output and unconfirmed process termination visible', () => {
    const host = view({ data: { kind: 'command', command: 'run', stdout: '', stderr: 'permission denied', process: { state: 'aborted', exitCode: null, termination: { status: 'unknown', error: 'still running' } }, expectedExitCodes: [0] } })
    expect(host.textContent).toContain('permission denied')
    expect(host.textContent).toContain('进程终止尚未确认')
    expect(host.textContent).toContain('still running')
    expect(host.textContent).toContain('重试前需核验副作用')
  })

  it('renders pytest collection errors separately from individual test counts', () => {
    const host = view({ data: { kind: 'command', command: 'python3 -m pytest', stdout: '', process: { state: 'exited', exitCode: 2 },
      expectedExitCodes: [0], verification: { runner: 'pytest', status: 'failed',
        counts: { total: 0, passed: 0, failed: 0, notRun: 0, failedSuites: 1 },
        failures: [{ path: 'test_labels.py', message: 'ImportError' }],
      },
    } })
    expect(host.textContent).toContain('1 处收集错误')
    expect(host.textContent).toContain('test_labels.py')
    expect(host.textContent).toContain('ImportError')
  })

  it('renders diff directly once and keeps the full-diff action', () => {
    const change = { path: 'src/main.ts', operation: 'edit' as const, addedLines: 2, removedLines: 1, before: 'old', after: 'new' }
    const preview = vi.fn((host: HTMLElement) => { host.textContent = 'src/main.ts +2 −1\n-old\n+new' })
    const open = vi.fn()
    const host = view({ changeSummary: change }, options({ renderDiffPreview: preview, onPreviewDiff: open }))
    expect(preview).toHaveBeenCalledOnce()
    expect(host.textContent.match(/src\/main.ts/g)).toHaveLength(1)
    expect(host.textContent).toContain('-old\n+new')
    expect(descendants(host, element => element.tagName === 'details')).toHaveLength(0)
    byClass(host, 'tool-result-open')[0].onclick?.()
    expect(open).toHaveBeenCalledWith(change)
  })

  it('shows readable text while leaving complex fields in one safe raw-result disclosure', () => {
    const host = view({ output: JSON.stringify({ message: 'Found the report', internal_schema: { request_id: 'request-123', api_key: 'sensitive', token: 'credential', content: '<recent_files>hidden path</recent_files>safe' } }) }, options(), { ...call, name: 'vendor__query' })
    expect(host.textContent).toContain('Found the report')
    expect(host.textContent).not.toContain('internal_schema')
    const details = descendants(host, element => element.tagName === 'details')
    expect(details).toHaveLength(1)
    expect(details[0].textContent).toBe('原始结果')
    disclose(details[0])
    expect(details[0].textContent).toContain('request-123')
    expect(details[0].textContent).not.toContain('sensitive')
    expect(details[0].textContent).not.toContain('credential')
    expect(details[0].textContent).not.toContain('hidden path')
    expect(details[0].textContent).toContain('[已隐藏]')
  })

  it('keeps ordinary successful receipt and snapshot bookkeeping out of the default content', () => {
    const host = view({ output: 'done', operation: { id: 'receipt', state: 'settled', replay: 'not_replayed', persistence: 'persisted', coordination: 'host_process', effects: 'none' }, outputSource: { id: 'snapshot', toolName: 'run_command', totalChars: 100, expiresAt: 1000, unit: 'utf16', offset: 0, endOffset: 100 } })
    expect(host.textContent).not.toContain('操作收据已保存')
    expect(host.textContent).not.toContain('UTF-16')
    const details = descendants(host, element => element.tagName === 'details')
    expect(details[0].textContent).toBe('原始记录')
    disclose(details[0])
    expect(details[0].textContent).toContain('UTF-16')
  })

  it('shows command evidence without adding generic receipt and recovery warnings', () => {
    const operation = { id: 'receipt', state: 'unsettled', replay: 'blocked', persistence: 'unconfirmed', coordination: 'host_process', effects: 'unknown' } as const
    const recovery = { effects: 'unknown', retry: 'after_inspection' } as const
    const value = result({ operation, recovery, data: { kind: 'command', command: 'git status', stdout: '## main', stderr: '', process: { state: 'exited', exitCode: 0 }, expectedExitCodes: [0] } })
    const host = createToolResultView(call, value, options()) as unknown as ElementStub
    expect(host.textContent).toContain('退出码 0')
    expect(host.textContent).toContain('## main')
    expect(byClass(host, 'tool-result-note')).toHaveLength(0)
    expect(host.dataset).toMatchObject({ operationState: 'unsettled', operationReplay: 'blocked', toolEffects: 'unknown' })
    expect(value.operation).toBe(operation)
    expect(value.recovery).toBe(recovery)
  })

  it('keeps real command errors visible without generic retry advice', () => {
    const host = view({ isError: true, recovery: { effects: 'none', retry: 'after_permission' }, data: { kind: 'command', command: 'run', stdout: 'partial output', stderr: 'permission denied', process: { state: 'exited', exitCode: 7 }, expectedExitCodes: [0] } })
    expect(host.textContent).toContain('退出码 7')
    expect(host.textContent).toContain('partial output')
    expect(host.textContent).toContain('permission denied')
    expect(byClass(host, 'tool-result-note')).toHaveLength(0)
  })
})

describe('result text cleaning', () => {
  it('removes internal instruction envelopes and terminal control sequences', () => {
    expect(cleanResultText('visible\n<tool_retry_hint>retry secret</tool_retry_hint>\n<additional_instructions role="system">hidden</additional_instructions>\n\u001b]0;terminal title\u0007\u001b[31merror\u001b[0m')).toBe('visible\n\n\nerror')
    expect(cleanResultText('done\n<runtime_context>unterminated internal text')).toBe('done')
  })
})
