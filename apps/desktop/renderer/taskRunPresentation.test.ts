import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getLocalePreference, setLocalePreference } from '@fluxagent/i18n'
import type { TaskFlowNode } from '@fluxagent/presentation'
import type { WorkRun } from '@kailoongos/contracts/workExecutionTypes'
import { formatTaskDuration, phaseStatusLabel, taskRunElapsedMs, taskRunSegmentIndex, taskRunStatusLabel } from '../../../packages/renderer/src/taskRunPresentation'

const previousLocale = getLocalePreference()
beforeAll(() => { setLocalePreference('zh-CN') })
afterAll(() => { setLocalePreference(previousLocale) })

const run: WorkRun = {
  id: 'run-1', conversationId: 'conversation-1', objective: 'Inspect', responseMode: 'task', presentation: 'work',
  status: 'running', phase: 'thinking', rootStepIds: [], steps: {}, activities: {}, startedAt: 1_000, updatedAt: 201_000,
  executionSegments: [
    { startedAt: 1_000, endedAt: 8_000, outcome: 'paused' },
    { startedAt: 100_000, endedAt: 105_000, outcome: 'paused' },
    { startedAt: 200_000 },
  ],
}

describe('task run presentation', () => {
  const phase: TaskFlowNode = {
    id: 'phase:run-1', runId: 'run-1', kind: 'phase', ordinal: 2, phase: 'execution',
    status: 'running', settled: false, content: 'Planning the next step', createdAt: 1_000, updatedAt: 60_000,
  }

  it.each([
    [1_000, '0秒'], [1_999, '0秒'], [2_000, '1秒'],
    [60_999, '59秒'], [61_000, '1分钟'], [62_000, '1分1秒'],
  ])('shows thinking without a request timer at %i', (now) => {
    expect(phaseStatusLabel(phase, undefined, now)).toBe('正在请求中')
    expect(phaseStatusLabel({ ...phase, content: 'Running 1 tool', updatedAt: now }, undefined, now))
      .toBe('思考中')
  })

  it('uses execution time after pause and preserves non-request statuses', () => {
    expect(phaseStatusLabel(phase, run, 248_000)).toBe('正在请求中')
    expect(phaseStatusLabel({ ...phase, status: 'paused' }, run, 248_000)).toBe('工作已暂停')
    expect(phaseStatusLabel({ ...phase, content: 'awaiting_approval' }, run, 248_000)).toBe('正在等待确认')
    expect(phaseStatusLabel({ ...phase, status: 'failed' }, run, 248_000)).toBe('任务需要处理')
    expect(phaseStatusLabel({ ...phase, status: 'completed', settled: true }, run, 248_000)).toBe('任务已完成')
  })

  it.each([
    [0, '0秒'], [999, '0秒'], [1_000, '1秒'], [59_999, '59秒'], [60_000, '1分钟'], [61_000, '1分1秒'], [3_600_000, '60分钟'],
  ])('formats %i milliseconds as %s', (ms, label) => {
    expect(formatTaskDuration(ms)).toBe(label)
  })

  it('shows the current run state with cumulative execution time excluding pauses', () => {
    expect(taskRunElapsedMs(run, 248_000)).toBe(60_000)
    expect(taskRunStatusLabel(run, 248_000)).toBe('累计用时 1分钟')
    const paused: WorkRun = { ...run, status: 'paused', updatedAt: 248_000,
      executionSegments: [...run.executionSegments!.slice(0, -1), { startedAt: 200_000, endedAt: 248_000, outcome: 'paused' }] }
    expect(taskRunStatusLabel(paused, 900_000)).toBe('已暂停 · 用时 1分钟')
    expect(taskRunStatusLabel({ ...paused, status: 'cancelled' }, 900_000)).toBe('已停止 · 用时 1分钟')
    const completed: WorkRun = { ...run, status: 'completed', completedAt: 248_000 }
    expect(taskRunStatusLabel(completed, 900_000)).toBe('用时 1分钟')
    expect(taskRunStatusLabel({ ...completed, status: 'failed' })).toBe('执行失败 · 用时 1分钟')
    expect(taskRunStatusLabel({ ...completed, status: 'partial' })).toBe('部分完成 · 用时 1分钟')
  })

  it('preserves cumulative time when a stopped execution resumes', () => {
    const resumed: WorkRun = { ...run, status: 'running', executionSegments: [{ startedAt: 1_000, endedAt: 8_000, outcome: 'stopped' }] }
    expect(taskRunStatusLabel(resumed, 248_000)).toBe('累计用时 7秒')
  })

  it('retains execution segments exclusively as work grouping boundaries', () => {
    expect(taskRunSegmentIndex(run, 2_000)).toBe(0)
    expect(taskRunSegmentIndex(run, 101_000)).toBe(1)
    expect(taskRunSegmentIndex(run, 201_000)).toBe(2)
  })
})
