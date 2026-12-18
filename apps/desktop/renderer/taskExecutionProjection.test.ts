import { describe, expect, it } from 'vitest'
import type { AgentTurn } from '@kailoongos/contracts/agentTypes'
import type { TaskFlowNode, TaskFlowProjectionState } from '@fluxagent/presentation'
import type { WorkRun } from '@kailoongos/contracts/workExecutionTypes'
import { TaskExecutionProjection, type ExecutionViewItem } from '../../../packages/renderer/src/taskExecutionProjection'

function node(id: string, kind: TaskFlowNode['kind'], overrides: Partial<TaskFlowNode> = {}): TaskFlowNode {
  return { id, kind, runId: 'run-1', content: id, phase: kind === 'thinking' ? 'reasoning' : 'execution',
    ordinal: 1, status: 'running', settled: false, createdAt: 100, updatedAt: 200, lastSeq: 2, ...overrides }
}
function setup() {
  let run = { id: 'run-1', conversationId: 'projection-test', responseMode: 'task', status: 'running',
    startedAt: 100, updatedAt: 200, phase: 'thinking' } as WorkRun
  let revision = 0
  const turns = new Map<string, AgentTurn>()
  const projection = new TaskExecutionProjection({ createInput: () => null, createAnswer: () => null,
    resolveTurn: id => turns.get(id),
    resolveRun: id => id === run.id ? run : undefined,
    resolveTool: source => ({ call: { id: source.callId || source.id, name: source.toolName || 'run_command', arguments: {} } }),
  })
  return {
    prepareForInput() { projection.prepareForInput() },
    turn(turn: AgentTurn) { turns.set(turn.id, turn) },
    run(status: WorkRun['status']) { run = { ...run, status } },
    project(nodes: TaskFlowNode[]) {
      const state: TaskFlowProjectionState = { conversationId: 'projection-test', source: 'work', revision: ++revision,
        lastSeq: revision, sequenceGaps: [], activeRunId: run.status === 'running' ? run.id : undefined,
        order: nodes.map(item => item.id), nodes: Object.fromEntries(nodes.map(item => [item.id, item])) }
      return projection.project(state).snapshot
    },
  }
}
function flatten(items: ExecutionViewItem[]): ExecutionViewItem[] {
  return items.flatMap(item => item.kind === 'process' ? [item, ...flatten(item.children)] : [item])
}
function message(items: ExecutionViewItem[], id: string) {
  const found = flatten(items).find(item => item.kind === 'node' && item.node.id === id)
  if (!found || found.kind !== 'node') throw new Error(`Missing node ${id}`)
  return found
}

describe('task execution reasoning and footer presentation', () => {
  it('ends preceding reasoning when a later same-run answer begins, without mutating canonical facts', () => {
    const fixture = setup(), thought = node('thought', 'thinking')
    const before = fixture.project([thought])
    expect(message(before.items, 'thought').node).toMatchObject({ status: 'running', settled: false })
    const after = fixture.project([thought, node('answer', 'answer', { createdAt: 400, lastSeq: 4 })])
    expect(message(after.items, 'thought').node).toMatchObject({ status: 'completed', settled: true, updatedAt: 400 })
    expect(thought).toMatchObject({ status: 'running', settled: false, updatedAt: 200 })
  })

  it.each([4, 12, 11, 11, 24])('preserves %s seconds of recorded reasoning when the answer shares its step start', seconds => {
    const fixture = setup(), createdAt = 10_000
    const thought = node('thought', 'thinking', { createdAt, updatedAt: createdAt + seconds * 1_000 })
    const answer = node('answer', 'answer', { createdAt, updatedAt: thought.updatedAt + 1_000, lastSeq: 4 })
    const inferred = message(fixture.project([thought, answer]).items, 'thought').node
    expect(inferred).toMatchObject({ status: 'completed', settled: true, createdAt, updatedAt: thought.updatedAt })
    expect(Math.round((inferred.updatedAt - inferred.createdAt) / 1_000)).toBe(seconds)
    fixture.run('completed')
    expect(message(fixture.project([thought, answer]).items, 'thought').node.updatedAt).toBe(thought.updatedAt)
    expect(thought).toMatchObject({ status: 'running', settled: false, updatedAt: createdAt + seconds * 1_000 })
  })

  it('keeps a later recorded reasoning duration when the same boundary is replayed', () => {
    const fixture = setup(), thought = node('thought', 'thinking', { createdAt: 10_000, updatedAt: 14_000 })
    const answer = node('answer', 'answer', { createdAt: thought.createdAt, lastSeq: 4 })
    expect(message(fixture.project([thought, answer]).items, 'thought').node.updatedAt).toBe(14_000)
    const updated = { ...thought, updatedAt: 22_000, lastSeq: 5 }
    expect(message(fixture.project([updated, answer]).items, 'thought').node.updatedAt).toBe(22_000)
  })

  it.each(['completed', 'partial', 'failed', 'cancelled', 'paused'] as const)('preserves recorded reasoning duration when run %s settles it without a later node', status => {
    const fixture = setup(), thought = node('thought', 'thinking', { createdAt: 10_000, updatedAt: 34_000 })
    fixture.run(status)
    expect(message(fixture.project([thought]).items, 'thought').node).toMatchObject({
      settled: true, createdAt: thought.createdAt, updatedAt: thought.updatedAt,
    })
  })

  it('keeps timing unknown for an actual V2 committed history item with one timestamp and no thinking metadata', () => {
    const fixture = setup(), at = 1_792_975_397_038
    const thought = node('turn:8a1fccb4-9de2-53dd-9205-6ef8d0c640f6:response:reasoning', 'thinking', {
      turnId: '8a1fccb4-9de2-53dd-9205-6ef8d0c640f6', status: 'completed', settled: true, createdAt: at, updatedAt: at,
    })
    fixture.turn({ id: thought.turnId!, role: 'assistant', content: '你好', timestamp: at, metadata: { duration: 2_984 } })
    fixture.run('completed')
    expect(message(fixture.project([thought]).items, thought.id).thinkingDurationMs).toBeUndefined()
  })

  it('does not turn a later reasoning boundary into evidence of an unrecorded duration', () => {
    const fixture = setup(), thought = node('thought', 'thinking', { createdAt: 10_000, updatedAt: 10_000 })
    const item = message(fixture.project([thought, node('answer', 'answer', { createdAt: 22_000 })]).items, thought.id)
    expect(item.node.settled).toBe(true)
    expect(item.thinkingDurationMs).toBeUndefined()
  })

  it.each([0, 250, 12_000])('uses recorded reasoning duration %s even when WorkNode timing is zero', durationMs => {
    const fixture = setup(), thought = node('thought', 'thinking', { turnId: 'turn', createdAt: 10_000, updatedAt: 10_000 })
    fixture.turn({ id: 'turn', role: 'assistant', content: '', timestamp: 10_000,
      metadata: { thinking: { content: thought.content, durationMs } } })
    expect(message(fixture.project([thought]).items, thought.id).thinkingDurationMs).toBe(durationMs)
  })

  it('updates a stable thought item when authoritative timing metadata arrives late', () => {
    const fixture = setup(), thought = node('thought', 'thinking', { turnId: 'turn', createdAt: 10_000, updatedAt: 10_000 })
    const before = message(fixture.project([thought]).items, thought.id)
    const turn: AgentTurn = { id: 'turn', role: 'assistant', content: '', timestamp: 10_000,
      metadata: { thinking: { content: thought.content, durationMs: 12_000 } } }
    fixture.turn(turn)
    const after = message(fixture.project([thought]).items, thought.id)
    expect(after.node).toBe(before.node)
    expect(after).not.toBe(before)
    expect(after.thinkingDurationMs).toBe(12_000)
    turn.metadata!.thinking!.durationMs = 24_000
    expect(message(fixture.project([thought]).items, thought.id).thinkingDurationMs).toBe(24_000)
  })

  it('settles an old thought before a running terminal rather than leaving two active stages', () => {
    const fixture = setup(), thought = node('thought', 'thinking')
    const snapshot = fixture.project([thought, node('command', 'tool', { toolName: 'run_command', createdAt: 500, lastSeq: 5 })])
    expect(message(snapshot.items, 'thought').node).toMatchObject({ status: 'completed', settled: true })
    expect(snapshot.items.at(-1)).toMatchObject({ kind: 'work', nodes: [{ status: 'running', settled: false }] })
  })

  it('only closes earlier reasoning in the same run and keeps the latest segment active', () => {
    const fixture = setup()
    const snapshot = fixture.project([node('first', 'thinking'), node('unrelated', 'tool', { runId: 'another-run' }),
      node('second', 'thinking', { createdAt: 600, lastSeq: 6 }), node('phase:run-1', 'phase', { content: 'thinking', lastSeq: 8 })])
    expect(message(snapshot.items, 'first').node).toMatchObject({ settled: true })
    expect(message(snapshot.items, 'second').node).toMatchObject({ settled: false, status: 'running' })
  })

  it('does not close reasoning for an unrelated run or a phase-only update', () => {
    const fixture = setup()
    const snapshot = fixture.project([node('thought', 'thinking'), node('unrelated', 'tool', { runId: 'another-run' }),
      node('phase:run-1', 'phase', { content: 'thinking', lastSeq: 8 })])
    expect(message(snapshot.items, 'thought').node).toMatchObject({ settled: false, status: 'running' })
  })

  it('removes intermediate answer footer reservation when a following tool appears', () => {
    const fixture = setup(), answer = node('answer', 'answer')
    const before = message(fixture.project([answer]).items, 'answer')
    expect(before.reserveFooter).toBe(true)
    const after = message(fixture.project([answer, node('command', 'tool', { toolName: 'run_command', lastSeq: 3 })]).items, 'answer')
    expect(after.reserveFooter).toBe(false)
    expect(after).not.toBe(before)
  })

  it('reserves a final answer footer throughout streaming, stream end and run completion', () => {
    const fixture = setup(), phase = node('phase:run-1', 'phase', { content: 'thinking', lastSeq: 1 })
    const answer = node('answer', 'answer', { lastSeq: 4 })
    const streaming = fixture.project([phase, answer])
    const ended = fixture.project([phase, { ...answer, settled: true, status: 'completed', lastSeq: 5 }])
    fixture.run('completed')
    const completed = fixture.project([phase, { ...answer, settled: true, status: 'completed', lastSeq: 5 }])
    expect([streaming, ended, completed].map(snapshot => message(snapshot.items, 'answer').reserveFooter)).toEqual([true, true, true])
    expect(ended.items.some(item => item.kind === 'waiting')).toBe(false)
    expect(message(completed.items, 'answer').finalDelivery).toBe(true)
  })

  it('only shows waiting after a genuinely newer phase instead of replaying an old phase at stream end', () => {
    const fixture = setup(), answer = node('answer', 'answer', { settled: true, status: 'completed', lastSeq: 5 })
    const stale = fixture.project([node('phase:run-1', 'phase', { lastSeq: 1 }), answer])
    expect(stale.items.some(item => item.kind === 'waiting')).toBe(false)
    const next = fixture.project([answer, node('phase:run-1', 'phase', { lastSeq: 6 })])
    expect(next.items.at(-1)?.kind).toBe('waiting')
    expect(message(next.items, 'answer').reserveFooter).toBe(false)
  })

  it('does not replace a simple reasoning disclosure with a process fold at completion', () => {
    const fixture = setup(), thought = node('thought', 'thinking', { settled: true, status: 'completed' })
    fixture.run('completed')
    const snapshot = fixture.project([thought, node('answer', 'answer', { settled: true, status: 'completed', lastSeq: 4 })])
    expect(snapshot.items.map(item => item.key)).toEqual(['header:run-1', 'node:thought', 'node:answer'])
    expect(snapshot.newlyFoldedRunIds).toEqual([])
  })

  it('folds initially loaded completed work with its final summary outside the process', () => {
    const fixture = setup()
    fixture.run('completed')
    const snapshot = fixture.project([node('thought', 'thinking', { settled: true, status: 'completed' }),
      node('command', 'tool', { toolName: 'run_command', settled: true, status: 'completed', lastSeq: 3 }),
      node('answer', 'answer', { settled: true, status: 'completed', lastSeq: 4 })])
    expect(snapshot.items.map(item => item.key)).toEqual(['header:run-1', 'process:run-1', 'node:answer'])
    expect(snapshot.liveStart).toBe(snapshot.items.length)
  })

  it('folds the current run immediately at completion while retaining normal-flow ownership', () => {
    const fixture = setup(), input = node('input', 'input', { settled: true, status: 'completed' })
    const thought = node('thought', 'thinking'), command = node('command', 'tool', { toolName: 'run_command', lastSeq: 3 })
    const answer = node('answer', 'answer', { lastSeq: 4 })
    const running = fixture.project([input, thought, command, answer])
    fixture.run('completed')
    const finishedNodes = [input, thought, command, answer].map(item => ({ ...item, settled: true, status: 'completed' as const }))
    const completed = fixture.project(finishedNodes)
    expect(completed.items.map(item => item.key)).toEqual(['node:input', 'header:run-1', 'process:run-1', 'node:answer'])
    const process = completed.items.find(item => item.kind === 'process')
    expect(process?.kind === 'process' && process.children.map(item => item.key)).toEqual(['node:thought', 'work:command'])
    expect(completed.liveStart).toBe(running.liveStart)
    expect(completed.newlyFoldedRunIds).toEqual(['run-1'])
    expect(message(completed.items, 'answer')).toMatchObject({ finalDelivery: true, reserveFooter: true })
    const repeated = fixture.project(finishedNodes)
    expect(repeated.items).toEqual(completed.items)
    expect(repeated.newlyFoldedRunIds).toEqual([])
    const next = fixture.project([...finishedNodes, node('next-input', 'input', { runId: 'run-2' })])
    expect(next.items.some(item => item.kind === 'process' && item.runId === 'run-1')).toBe(true)
    expect(next.newlyFoldedRunIds).toEqual([])
  })

  it('waits for the final answer to settle when completion metadata arrives first', () => {
    const fixture = setup(), command = node('command', 'tool', { toolName: 'run_command' })
    const answer = node('answer', 'answer', { lastSeq: 4 })
    fixture.project([command, answer])
    fixture.run('completed')
    expect(fixture.project([command, answer]).items.some(item => item.kind === 'process')).toBe(false)
    const completed = fixture.project([command, { ...answer, settled: true, status: 'completed' }])
    expect(completed.items.map(item => item.key)).toEqual(['header:run-1', 'process:run-1', 'node:answer'])
    expect(completed.newlyFoldedRunIds).toEqual(['run-1'])
  })

  it('keeps footer decisions local to each run and each runless user reply', () => {
    const fixture = setup()
    const snapshot = fixture.project([node('answer-one', 'answer'), node('other-answer', 'answer', { runId: 'run-2' }),
      node('runless-input', 'input', { runId: undefined }), node('runless-answer', 'answer', { runId: undefined }),
      node('next-input', 'input', { runId: undefined }), node('next-answer', 'answer', { runId: undefined })])
    expect(['answer-one', 'other-answer', 'runless-answer', 'next-answer'].map(id => message(snapshot.items, id).reserveFooter)).toEqual([true, true, true, true])
  })

  it('prepares completed history before optimistic input without folding an active run', () => {
    const fixture = setup(), input = node('input', 'input', { settled: true, status: 'completed' })
    const command = node('command', 'tool', { toolName: 'run_command', lastSeq: 3 })
    const answer = node('answer', 'answer', { lastSeq: 4 })
    const running = fixture.project([input, command, answer])
    fixture.prepareForInput()
    const active = fixture.project([input, command, answer])
    expect(active.items.map(item => item.key)).toEqual(running.items.map(item => item.key))
    expect(active.liveStart).toBe(running.liveStart)

    fixture.run('completed')
    const finished = [input, command, answer].map(item => ({ ...item, settled: true, status: 'completed' as const }))
    const completed = fixture.project(finished)
    expect(completed.items.some(item => item.kind === 'process')).toBe(true)
    expect(completed.liveStart).toBe(running.liveStart)
    fixture.prepareForInput()
    const beforeOptimistic = fixture.project(finished)
    expect(beforeOptimistic.items.some(item => item.kind === 'process')).toBe(true)
    expect(beforeOptimistic.liveStart).toBe(beforeOptimistic.items.length)
    const committed = fixture.project([...finished, node('next-input', 'input', { runId: 'run-2' })])
    expect(committed.items.slice(0, beforeOptimistic.items.length).map(item => item.key))
      .toEqual(beforeOptimistic.items.map(item => item.key))
    expect(committed.newlyFoldedRunIds).toEqual([])
  })
})
