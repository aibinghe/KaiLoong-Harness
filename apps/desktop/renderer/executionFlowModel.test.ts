import { describe, expect, it } from 'vitest'
import type { TaskFlowNode, TaskFlowProjectionState } from '@fluxagent/presentation'
import { executionFamily, executionFlowItems } from '../../../packages/renderer/src/executionFlowModel'

function node(id: string, kind: TaskFlowNode['kind'], content: string, overrides: Partial<TaskFlowNode> = {}): TaskFlowNode {
  return { id, kind, content, runId: 'run-1', ordinal: 1, phase: 'execution', status: 'completed', settled: true,
    createdAt: 1, updatedAt: 2, ...overrides }
}
function state(nodes: TaskFlowNode[], overrides: Partial<TaskFlowProjectionState> = {}): TaskFlowProjectionState {
  return { conversationId: 'flow-test', source: 'work', revision: 1, lastSeq: nodes.length, sequenceGaps: [],
    nodes: Object.fromEntries(nodes.map(item => [item.id, item])), order: nodes.map(item => item.id), ...overrides }
}
const tool = (id: string, name: string, overrides: Partial<TaskFlowNode> = {}) => node(id, 'tool', name, overrides)

describe('executionFlowItems', () => {
  it('summarizes consecutive exploration and terminal work while preserving event order', () => {
    const items = executionFlowItems(state([
      tool('read', 'read_file'), tool('search', 'search_content'), tool('web', 'web_fetch'),
      tool('command', 'run_command'), tool('output', 'read_terminal'),
    ]))
    expect(items.map(item => item.kind === 'work' ? [item.family, item.nodes.map(n => n.id)] : item.node.id))
      .toEqual([['explore', ['read', 'search', 'web']], ['execute', ['command', 'output']]])
  })

  it.each(['thinking', 'answer', 'input', 'approval', 'runtime'] as const)('does not group across a %s event', kind => {
    const items = executionFlowItems(state([tool('before', 'read_file'), node('boundary', kind, 'Visible boundary'), tool('after', 'read_file')]))
    expect(items.map(item => item.key)).toEqual(['work:before', 'node:boundary', 'work:after'])
  })

  it('keeps every file modification as an independent event between exploration stages', () => {
    const items = executionFlowItems(state([
      tool('read-a', 'read_file'), tool('edit', 'edit_file'), tool('read-b', 'read_file'),
      tool('patch', 'apply_patch'), tool('read-c', 'read_file'), tool('write', 'write_file'),
    ]))
    expect(items.map(item => item.key)).toEqual(['work:read-a', 'node:edit', 'work:read-b', 'node:patch', 'work:read-c', 'node:write'])
  })

  it('does not merge calls from separate runs even if their family matches', () => {
    const items = executionFlowItems(state([tool('a', 'run_command'), tool('b', 'run_command', { runId: 'run-2' })], { activeRunId: 'run-2' }))
    expect(items.map(item => ({ key: item.key, tail: item.kind === 'work' && item.tail })))
      .toEqual([{ key: 'work:a', tail: false }, { key: 'work:b', tail: true }])
  })

  it('anchors stage identity to its first event through growth, deltas and settlement', () => {
    const first = tool('a', 'run_command', { status: 'running', settled: false })
    const initial = executionFlowItems(state([first], { activeRunId: 'run-1' }))
    const grown = executionFlowItems(state([{ ...first, status: 'completed', settled: true }, tool('b', 'read_terminal', { status: 'running', settled: false })], { activeRunId: 'run-1' }))
    const completed = executionFlowItems(state([first, tool('b', 'read_terminal')]))
    expect([initial[0].key, grown[0].key, completed[0].key]).toEqual(['work:a', 'work:a', 'work:a'])
    expect(grown[0]).toMatchObject({ kind: 'work', tail: true, nodes: [{ id: 'a' }, { id: 'b' }] })
    expect(completed[0]).toMatchObject({ tail: false })
    expect(first).toMatchObject({ status: 'running', settled: false })
  })

  it('ignores transport phases and response mode calls while retaining an empty live thought boundary', () => {
    const items = executionFlowItems(state([
      tool('a', 'read_file'), node('phase:run-1', 'phase', 'requesting'), tool('mode', 'set_response_mode'),
      tool('b', 'search_files'),
      node('live-thought', 'thinking', '', { status: 'running', settled: false }), tool('c', 'read_file'),
    ]))
    expect(items.map(item => item.key)).toEqual(['work:a', 'node:live-thought', 'work:c'])
    expect(items[0]).toMatchObject({ kind: 'work', nodes: [{ id: 'a' }, { id: 'b' }] })
  })

  it.each(['thinking', 'answer'] as const)('keeps stages separate when a settled %s is cleared to empty', kind => {
    const boundary = node('boundary', kind, 'Visible text')
    const before = executionFlowItems(state([tool('a', 'read_file'), boundary, tool('b', 'search_files')]))
    const after = executionFlowItems(state([tool('a', 'read_file'), { ...boundary, content: '  ' }, tool('b', 'search_files')]))
    expect(before.map(item => item.key)).toEqual(['work:a', 'node:boundary', 'work:b'])
    expect(after.map(item => item.key)).toEqual(['work:a', 'work:b'])
    expect(after.filter(item => item.kind === 'work').map(item => item.nodes.map(n => n.id))).toEqual([['a'], ['b']])
  })

  it('uses the authoritative tool name and never reorders calls by timestamps or ordinals', () => {
    const first = tool('a', 'display text', { toolName: 'read_file', ordinal: 80, createdAt: 90 })
    const second = tool('b', 'display text', { toolName: 'search_files', ordinal: 2, createdAt: 1 })
    const unknown = tool('custom', 'run_command', { toolName: 'custom_tool' })
    expect(executionFamily(first)).toBe('explore')
    expect(executionFamily(unknown)).toBeUndefined()
    const projection = state([first, second, unknown])
    const before = JSON.stringify(projection)
    expect(executionFlowItems(projection)).toMatchObject([
      { key: 'work:a', nodes: [{ id: 'a' }, { id: 'b' }] }, { key: 'node:custom' },
    ])
    expect(JSON.stringify(projection)).toBe(before)
  })

  it('marks only the final work stage of the active run as its live tail', () => {
    const items = executionFlowItems(state([tool('a', 'read_file'), tool('b', 'run_command'), node('thought', 'thinking', 'Thinking')], { activeRunId: 'run-1' }))
    expect(items.filter(item => item.kind === 'work').map(item => item.tail)).toEqual([false, false])
    expect(executionFlowItems(state([tool('a', 'read_file')], { activeRunId: 'run-1' }))[0]).toMatchObject({ tail: true })
  })
})
