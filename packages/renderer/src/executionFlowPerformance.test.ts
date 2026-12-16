import { describe, expect, it } from 'vitest'
import type { TaskFlowNode } from '@fluxagent/presentation'
import { EXECUTION_STAGE_PAGE_SIZE, executionNodeSnapshot, executionStagePage, sameExecutionSnapshot } from './executionFlowModel'

const node = (): TaskFlowNode => ({ id: 'tool:read', runId: 'run-1', kind: 'tool', phase: 'execution',
  content: 'read_file', detail: '{"path":"src/main.ts"}', ordinal: 1, status: 'running', settled: false,
  createdAt: 10, updatedAt: 20, lastSeq: 2 })

describe('execution flow invalidation', () => {
  it('recognizes recreated history without serializing its accumulated payload', () => {
    const original = { ...node(), content: 'x'.repeat(100_000) }
    Object.defineProperty(original, 'toJSON', { value: () => { throw new Error('must not serialize history') } })
    expect(sameExecutionSnapshot(executionNodeSnapshot(original), executionNodeSnapshot({ ...original }))).toBe(true)
  })

  it.each(['content', 'detail', 'status', 'lastSeq', 'settled', 'invocationId'] as const)('detects %s changes even when timestamps are unchanged', field => {
    const original = node()
    const before = executionNodeSnapshot(original)
    const updates = { content: 'search_content', detail: '{"path":"src/other.ts"}', status: 'failed', lastSeq: 3,
      settled: true, invocationId: 'invocation-2' } as const
    Object.assign(original, { [field]: updates[field] })
    expect(sameExecutionSnapshot(before, executionNodeSnapshot(original))).toBe(false)
  })
})

describe('bounded execution stage pages', () => {
  it('opens the latest operations and preserves an explicit older page as work grows', () => {
    expect(executionStagePage(53)).toEqual({ start: 33, end: 53, previous: 13, next: undefined })
    expect(executionStagePage(53, 13)).toEqual({ start: 13, end: 33, previous: 0, next: 33 })
    expect(executionStagePage(80, 13)).toEqual({ start: 13, end: 33, previous: 0, next: 33 })
    expect(executionStagePage(80)).toMatchObject({ start: 60, end: 80 })
  })

  it('can reach every exact operation while never accumulating earlier page bodies', () => {
    const visited = new Set<number>()
    let page = executionStagePage(2_003)
    while (true) {
      expect(page.end - page.start).toBeLessThanOrEqual(EXECUTION_STAGE_PAGE_SIZE)
      for (let index = page.start; index < page.end; index++) visited.add(index)
      if (page.previous === undefined) break
      page = executionStagePage(2_003, page.previous)
    }
    expect(visited.size).toBe(2_003)
    expect(executionStagePage(3, 100)).toEqual({ start: 0, end: 3, previous: undefined, next: undefined })
  })
})
