import type { TaskFlowNode } from '@fluxagent/presentation'
import type { WorkRun } from '@kailoongos/contracts/workExecutionTypes'
import { formatNumber, t } from '@fluxagent/i18n'
export function formatTaskDuration(durationMs: number): string {
  const seconds = Math.floor(Math.max(0, Number.isFinite(durationMs) ? durationMs : 0) / 1_000)
  if (seconds < 60) return t('taskRun.duration.seconds', { seconds: formatNumber(seconds) })
  const minutes = Math.floor(seconds / 60)
  const remainder = seconds % 60
  return remainder ? t('taskRun.duration.minutesSeconds', { minutes: formatNumber(minutes), seconds: formatNumber(remainder) })
    : t('taskRun.duration.minutes', { minutes: formatNumber(minutes) })
}

export function taskRunElapsedMs(run: WorkRun, now = Date.now()): number {
  const running = ['pending', 'running', 'waiting'].includes(run.status)
  const end = running ? now : run.completedAt ?? run.updatedAt
  if (!run.executionSegments?.length) return Math.max(0, end - run.startedAt)
  return run.executionSegments.reduce((total, segment) => total + Math.max(0, (segment.endedAt ?? end) - segment.startedAt), 0)
}

export function phaseStatusLabel(node: TaskFlowNode, run?: WorkRun, now = Date.now()): string {
  if (node.status === 'paused') return t('taskRun.phase.paused')
  if (node.status === 'failed') return t('taskRun.phase.attention')
  if (node.status === 'cancelled' || node.status === 'interrupted') return t('taskRun.phase.stopped')
  if (node.status === 'completed') return t('taskRun.phase.completed')
  const normalized = node.content.trim().toLowerCase()
  if (normalized.includes('paused by user') || normalized === 'paused') return t('taskRun.phase.paused')
  if (normalized.includes('resuming')) return t('taskRun.phase.resuming')
  if (normalized.includes('planning') || normalized.includes('next step')) return t('taskRun.phase.requesting')
  if (/^running\s+/.test(normalized) || normalized.includes('tool_running') || normalized.includes('thinking')) return t('taskRun.phase.thinking')
  if (normalized.includes('compact')) return t('taskRun.phase.compacting')
  if (normalized.includes('approval')) return t('taskRun.phase.approval')
  if (normalized.includes('input')) return t('taskRun.phase.input')
  if (normalized.includes('abort')) return t('taskRun.phase.stopping')
  return node.content.trim() || t('taskRun.phase.requesting')
}

export function taskRunStatusLabel(run: WorkRun, now = Date.now()): string {
  const duration = formatTaskDuration(taskRunElapsedMs(run, now))
  if (run.status === 'completed') return t('taskRun.elapsed.completed', { duration })
  if (run.status === 'failed') return t('taskRun.elapsed.failed', { duration })
  if (run.status === 'partial') return t('taskRun.elapsed.partial', { duration })
  if (run.status === 'cancelled') return t('taskRun.elapsed.stopped', { duration })
  if (run.status === 'paused') return t('taskRun.elapsed.paused', { duration })
  return t('taskRun.elapsed.total', { duration })
}

export function taskRunSegmentIndex(run: WorkRun | undefined, timestamp: number): number {
  const segments = run?.executionSegments || []
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    if (segments[index].startedAt <= timestamp) return index
  }
  return 0
}
