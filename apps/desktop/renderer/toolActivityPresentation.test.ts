import { getLocalePreference, setLocalePreference } from '@fluxagent/i18n'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getAllTools } from '@kailoongos/tools/toolRegistry'
import { TOOL_ACTIVITIES, toolActivityDefinition, toolActivityStatus, toolActivitySummary } from '@fluxagent/renderer/toolActivityPresentation'
import type { TaskFlowNode } from '@fluxagent/presentation'
import type { ToolResult } from '@kailoongos/contracts/agentTypes'

// These presentation fixtures assert the Chinese catalog explicitly.
const previousLocale = getLocalePreference()
beforeAll(() => { setLocalePreference('zh-CN') })
afterAll(() => { setLocalePreference(previousLocale) })

describe('tool activities', () => {
  it('shows committed task nodes separately from a failed dependency', () => {
    const call = { id: 'task', name: 'create_tasks', arguments: {} }
    const result: ToolResult = { toolCallId: call.id, name: call.name, output: 'partial', isError: true, errorKind: 'validation',
      recovery: { effects: 'partial', retry: 'after_inspection' }, data: { kind: 'tasks', status: 'partial', tasks: [{ id: 'kept', title: 'Keep node', description: 'fixture', priority: 'major', status: 'pending', parentId: null, children: [], dependencies: [], order: 0, progress: 0, createdAt: 1, updatedAt: 1 }],
        failures: [{ index: 0, stage: 'dependency', errorKind: 'validation', message: 'Missing dependency' }] } }
    expect(toolActivitySummary(call, result)).toBe('部分任务更新已提交 · 1 项已记录 · 1 项问题')
    expect(toolActivityStatus({ status: 'running', settled: false }, result)).toBe('failed')
  })

  it.each([
    ['partial', '部分修改已提交'], ['unknown', '修改结果未确认'], ['failed', '修改未提交'],
  ] as const)('shows %s patch facts even when the call failed', (status, label) => {
    const call = { id: 'patch', name: 'apply_patch', arguments: {} }
    const effect = { operationIndex: 0, path: '/fixture/one', displayPath: 'one', action: 'write' as const }
    const result: ToolResult = { toolCallId: call.id, name: call.name, output: 'arbitrary text', isError: true, errorKind: 'execution',
      data: { kind: 'patch', status, committed: status === 'partial' ? [effect] : [], unknown: status === 'failed' ? [] : [effect], pending: [effect] } }
    expect(toolActivitySummary(call, result)).toContain(label)
    expect(toolActivitySummary(call, result)).toContain('未提交 1 项')
    expect(toolActivityStatus({ status: 'running', settled: false }, result)).toBe('failed')
    expect(toolActivitySummary(call, { ...result, interruption: { kind: 'stop', resumable: false }, errorKind: 'abort' })).toContain(label)
  })
  it.each([
    [7, [0], 'failed', '退出码 7'],
    [1, [0, 1], 'completed', '退出码 1（符合预期）'],
  ] as const)('shows captured exit %s independently of transport success', (exitCode, expected, status, label) => {
    const call = { id: 'command', name: 'run_command', arguments: { command: 'fixture' } }
    const result: ToolResult = { toolCallId: call.id, name: call.name, output: '', isError: false,
      data: { kind: 'command', stdout: '', process: { state: 'exited', exitCode }, expectedExitCodes: [...expected] } }
    expect(toolActivityStatus({ status: 'running', settled: false }, result)).toBe(status)
    expect(toolActivitySummary(call, result)).toBe(`fixture · ${label}`)
  })
  it('provides an explicit title and semantic icon for every built-in tool', () => {
    for (const tool of getAllTools()) {
      expect(TOOL_ACTIVITIES[tool.name], tool.name).toBeDefined()
      expect(TOOL_ACTIVITIES[tool.name]?.icon).not.toBe('tool')
    }
    expect(toolActivityDefinition('list_tasks').icon).toBe('tasks')
    expect(toolActivityDefinition('add_task_dependency').icon).toBe('tasks')
    expect(toolActivityDefinition('vendor__unfamiliar').icon).toBe('tool')
    expect(toolActivityDefinition('git_status').title).not.toContain('版本')
  })

  it('shows byte counts and saved-output facts without retrieval notices', () => {
    const call = { id: 'bytes', name: 'read_file', arguments: { path: 'large.txt' } }
    const result: ToolResult = { toolCallId: call.id, name: call.name, output: 'text', isError: false,
      retrieval: { operation: 'read_file', scope: 'large.txt', resources: [], totalIsExact: true, truncated: true,
        byteRange: { version: 'version', offset: 4096, endOffset: 8192, totalBytes: 100000, nextOffset: 8192 } } }
    expect(toolActivitySummary(call, result)).toBe('large.txt · 4096 字节')
    expect(toolActivitySummary(call, { ...result, retrieval: { ...result.retrieval!, byteRange: { ...result.retrieval!.byteRange!, nextOffset: undefined } } })).toBe('large.txt · 4096 字节')
    const source: ToolResult = { toolCallId: 'source', name: 'read_tool_result', output: 'literal', isError: false,
      outputSource: { id: 'id', toolName: 'run_command', unit: 'utf16', totalChars: 100000, offset: 0, endOffset: 12000, nextOffset: 12000, expiresAt: 1 } }
    expect(toolActivitySummary({ id: 'source', name: source.name, arguments: {} }, source)).toBe('已读取输出片段')
  })

  it('shows the query before an uninformative root path', () => {
    const call = { id: '1', name: 'search_content', arguments: { path: '.', pattern: 'startRuntime' } }
    expect(toolActivitySummary(call)).toBe('startRuntime')
    const result: ToolResult = {
      toolCallId: '1', name: call.name, output: 'model text', isError: false,
      retrieval: { operation: 'search_content', scope: '.', query: 'startRuntime', outputMode: 'content',
        resources: [{ path: 'src/main.ts', kind: 'file', state: 'matched', line: 4 }], totalIsExact: false, truncated: true },
    }
    expect(toolActivitySummary(call, result)).toBe('“startRuntime”')
    expect(toolActivitySummary(call, { ...result, retrieval: { ...result.retrieval!, truncated: false } })).toBe('“startRuntime”')
    expect(toolActivitySummary(call, { ...result, retrieval: { ...result.retrieval!, resources: [], totalIsExact: true, nextOffset: 10 } })).toBe('“startRuntime”')
  })

  it('does not claim recovery or successful completion after failure', () => {
    const call = { id: '1', name: 'read_file', arguments: { path: 'missing.ts' } }
    const result: ToolResult = { toolCallId: '1', name: call.name, output: 'Error: missing', isError: true }
    expect(toolActivitySummary(call, result)).toBe('执行失败')
    expect(toolActivitySummary(call, { ...result, errorKind: 'abort' })).toBe('已停止')
  })

  it.each(['read_file', 'run_command', 'browser__press', 'computer__click', 'vendor__operation', 'create_tasks'])(
    'settles %s from its returned result even before the projection catches up', name => {
      const call = { id: '1', name, arguments: {} }
      const node = { status: 'running' as const, settled: false }
      const result: ToolResult = { toolCallId: call.id, name, output: 'failed', isError: true }
      expect(toolActivityStatus(node, result, 'running')).toBe('failed')
      expect(toolActivitySummary(call, result, toolActivityStatus(node, result))).toBe('执行失败')
      expect(toolActivityStatus(node, { ...result, errorKind: 'timeout' })).toBe('failed')
      expect(toolActivitySummary(call, { ...result, errorKind: 'timeout' })).toBe('执行超时')
      expect(toolActivityStatus(node, { ...result, errorKind: 'abort' })).toBe('cancelled')
      expect(toolActivityStatus(node, { ...result, errorKind: 'abort', interruption: { kind: 'pause', resumable: true } })).toBe('interrupted')
      expect(toolActivityStatus(node, { ...result, isError: false })).toBe('completed')
    },
  )

  it.each(['completed', 'partial', 'failed', 'cancelled'] as const)(
    'stops orphaned tool activity after a %s run while preserving known outcomes', runStatus => {
      const status = toolActivityStatus({ status: 'running', settled: false }, undefined, runStatus)
      expect(status).toBe(runStatus === 'failed' ? 'failed' : runStatus === 'cancelled' ? 'cancelled' : 'interrupted')
      expect(toolActivityStatus({ status: 'failed', settled: true }, undefined, runStatus)).toBe('failed')
      expect(toolActivityStatus({ status: 'completed', settled: true }, undefined, runStatus)).toBe('completed')
    },
  )

  it('keeps unfinished tools live and separates a background process from its completed launch call', () => {
    for (const status of ['running', 'waiting', 'paused'] as const) {
      expect(toolActivityStatus({ status, settled: false }, undefined, 'running')).toBe(status)
    }
    expect(toolActivityStatus({ status: 'running', settled: true })).toBe('interrupted')
    expect(toolActivityStatus({ status: 'running', settled: false }, {
      toolCallId: '1', name: 'run_command', output: 'started', isError: false,
      data: { kind: 'command', process: { state: 'running' }, expectedExitCodes: [0], stdout: '' },
    })).toBe('completed')
  })

  it.each<[TaskFlowNode['status'], string]>([
    ['failed', '执行失败'], ['completed', '已完成'], ['cancelled', '已停止'],
    ['interrupted', '已停止'], ['paused', '已暂停'], ['waiting', '等待中'],
  ])('does not invent running text when a %s call has no result details', (status, summary) => {
    expect(toolActivitySummary({ id: '1', name: 'vendor__operation', arguments: {} }, undefined, status)).toBe(summary)
  })
})
