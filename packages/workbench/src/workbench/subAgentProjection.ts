import type { AgentRuntime } from '@kailoongos/agent-runtime/runtime/agentRuntime'
import type { SubAgentTaskSnapshot, SubAgentTranscriptRecord } from '@kailoongos/agent-runtime/runtime/subAgentTaskManager'
import type { SubAgentEvent, SubAgentEvidence, SubAgentHandoffReceipt, SubAgentResult } from '@kailoongos/contracts/subAgentTypes'
import type { WorkbenchConversationRuntime } from './conversationSlotFactory'
import type { WorkbenchSubAgentDetail, WorkbenchSubAgentEvidence, WorkbenchSubAgentSummary } from './types'

const FINISHED_SUBAGENT_STATUSES = new Set(['completed', 'failed', 'stopped', 'interrupted', 'orphaned'])

export function compactText(value: unknown, limit = 240): string {
  return typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit)
    : ''
}

export function projectSubAgentEvidence(value: SubAgentEvidence): WorkbenchSubAgentEvidence {
  return {
    path: compactText(value.path, 500),
    startLine: Math.max(1, Math.floor(value.startLine || 1)),
    endLine: Math.max(1, Math.floor(value.endLine || value.startLine || 1)),
    preview: compactText(value.preview, 1_200),
    reason: compactText(value.reason, 500),
    kind: value.kind,
    confidence: value.confidence,
    symbol: compactText(value.symbol, 200) || undefined,
  }
}

export function projectSubAgentReceipt(value: unknown): SubAgentHandoffReceipt | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Partial<SubAgentHandoffReceipt>
  const changedFiles = Array.isArray(raw.changedFiles)
    ? raw.changedFiles.map(item => compactText(item, 500)).filter(Boolean).slice(0, 100)
    : []
  const worktree = raw.worktree && typeof raw.worktree === 'object' && typeof raw.worktree.branchName === 'string' && raw.worktree.branchName.trim()
    ? {
      branchName: compactText(raw.worktree.branchName, 200),
      worktreePath: compactText(raw.worktree.worktreePath, 500),
      baseSha: compactText(raw.worktree.baseSha, 80),
      headSha: compactText(raw.worktree.headSha, 80),
      clean: raw.worktree.clean === true,
    }
    : undefined
  return {
    changedFiles,
    ...(worktree ? { worktree } : {}),
  }
}

export function projectSubAgentResult(value: unknown): WorkbenchSubAgentDetail['result'] | undefined {
  if (!value || typeof value !== 'object') return undefined
  const result = value as Partial<SubAgentResult>
  if (typeof result.ok !== 'boolean') return undefined
  const receipt = projectSubAgentReceipt(result.receipt)
  return {
    ok: result.ok,
    finalText: compactText(result.finalText, 20_000),
    turns: Math.max(0, Math.floor(result.turns || 0)),
    elapsedMs: Math.max(0, Math.floor(result.elapsedMs || 0)),
    truncated: result.truncated === true,
    error: compactText(result.error, 1_000) || undefined,
    evidence: Array.isArray(result.evidence) ? result.evidence.slice(0, 50).map(projectSubAgentEvidence) : [],
    ...(receipt ? { receipt } : {}),
  }
}

export function describeSubAgentEvent(event: unknown): { title: string; detail?: string; progress?: number; evidence?: WorkbenchSubAgentEvidence } {
  if (!event || typeof event !== 'object') return { title: '记录了一项进展' }
  const value = event as SubAgentEvent
  switch (value.type) {
    case 'turn_start':
      return { title: `开始第 ${value.turn} 轮`, detail: `最多 ${value.maxTurns} 轮`, progress: value.maxTurns > 0 ? Math.min(95, Math.round(((value.turn - 1) / value.maxTurns) * 100)) : 0 }
    case 'model_wait': return { title: '正在思考', detail: `第 ${value.turn} 轮` }
    case 'model_retry': return { title: '正在调整并重试', detail: compactText(value.reason, 320) }
    case 'model_response': return { title: '已形成下一步', detail: value.returnedTools.length ? `准备使用 ${value.returnedTools.join('、')}` : `第 ${value.turn} 轮完成` }
    case 'turn_complete': return { title: `第 ${value.turn} 轮完成`, detail: value.calls ? `完成 ${value.calls} 项操作` : '已完成分析', progress: Math.min(95, Math.max(5, value.turn * 12)) }
    case 'tool_call': return { title: `正在使用 ${compactText(value.tool, 80)}`, detail: `第 ${value.turn} 轮` }
    case 'tool_result': return { title: value.ok ? `${compactText(value.tool, 80)} 已完成` : `${compactText(value.tool, 80)} 未完成`, detail: compactText(value.summary, 500) }
    case 'evidence': return { title: '找到关键证据', detail: compactText(value.evidence.reason, 500), evidence: projectSubAgentEvidence(value.evidence) }
    case 'final': return { title: '已整理结果', detail: compactText(value.text, 900), progress: 100 }
    case 'error': return { title: '执行遇到问题', detail: compactText(value.message, 900) }
  }
  return { title: '运行记录已更新' }
}

export function summarizeSubAgentTask(
  task: SubAgentTaskSnapshot,
  records: SubAgentTranscriptRecord[] = [],
  transcriptCount = 0,
): WorkbenchSubAgentSummary {
  const result = projectSubAgentResult(task.result)
  const finished = FINISHED_SUBAGENT_STATUSES.has(task.runtimeTask.status)
  let progress = finished ? 100 : task.runtimeTask.status === 'starting' ? 3 : 15
  let lastEvent: string | undefined
  for (const record of records) {
    if (record.type !== 'event') continue
    const presentation = describeSubAgentEvent(record.event)
    if (typeof presentation.progress === 'number') progress = Math.max(progress, presentation.progress)
    lastEvent = presentation.detail ? `${presentation.title} · ${presentation.detail}` : presentation.title
  }
  return {
    id: task.id,
    agentType: task.agentType,
    label: task.label,
    objective: task.objective,
    startedAt: task.startedAt,
    endedAt: task.runtimeTask.endedAt,
    updatedAt: task.runtimeTask.updatedAt,
    status: task.runtimeTask.status,
    error: task.runtimeTask.error,
    progress,
    transcriptCount,
    lastEvent,
    resultSummary: result ? compactText(result.finalText || result.error, 320) || undefined : undefined,
    retryOf: task.retryOf,
    retryable: finished,
  }
}

export function projectSubAgentTimelineRecord(record: SubAgentTranscriptRecord, index: number) {
  if (record.type === 'start') {
    return { id: `start-${index}`, timestamp: record.timestamp, type: 'start' as const, title: '并行任务已启动', detail: record.task.objective }
  }
  if (record.type === 'event') {
    const presentation = describeSubAgentEvent(record.event)
    return { id: `event-${index}`, timestamp: record.timestamp, type: presentation.evidence ? 'evidence' as const : 'progress' as const, ...presentation }
  }
  if (record.type === 'result') {
    const result = projectSubAgentResult(record.result)
    return {
      id: `result-${index}`,
      timestamp: record.timestamp,
      type: 'result' as const,
      title: record.status === 'completed' ? '并行任务已完成' : record.status === 'stopped' ? '并行任务已停止' : '并行任务失败',
      detail: compactText(result?.finalText || record.error, 900) || undefined,
      status: record.status,
    }
  }
  if (record.type === 'join_policy') {
    return {
      id: `join-${index}`,
      timestamp: record.timestamp,
      type: 'state' as const,
      title: 'Join policy updated',
      detail: record.joinPolicy,
      status: record.joinPolicy,
    }
  }
  return {
    id: `state-${index}`,
    timestamp: record.timestamp,
    type: 'state' as const,
    title: record.status === 'completed' ? '状态已完成' : record.status === 'failed' ? '状态失败' : record.status === 'stopped' ? '状态已停止' : '状态已更新',
    detail: compactText(record.error, 900) || undefined,
    status: record.status,
  }
}

export function readSubAgentDetail(
  runtime: AgentRuntime,
  taskId: string,
  offset?: number,
  limit?: number,
): WorkbenchSubAgentDetail {
  const task = runtime.subAgentTaskManager.getTask(taskId)
  if (!task) throw new Error(`Subagent task not found: ${taskId}`)
  const transcript = runtime.subAgentTaskManager.readTranscript(taskId, {
    offset,
    limit: limit === undefined ? 80 : Math.max(1, Math.min(200, Math.floor(limit))),
  })
  return {
    task: summarizeSubAgentTask(task, transcript.records, transcript.total),
    timeline: transcript.records.map((record, index) => projectSubAgentTimelineRecord(record, transcript.offset + index)),
    offset: transcript.offset,
    nextOffset: transcript.nextOffset,
    total: transcript.total,
    result: projectSubAgentResult(task.result),
  }
}

export function readChildSessionFromSlot(
  slot: WorkbenchConversationRuntime,
  conversationId: string,
  agentId: string,
  cursor?: number,
) {
  const controller = slot.runtime.engine.getChildAgentController()
  if (!controller) throw new Error('Child sessions are unavailable')
  return controller.read(agentId, conversationId, cursor)
}

export async function controlChildSessionOnSlot(
  slot: WorkbenchConversationRuntime,
  input: {
    conversationId: string
    agentId: string
    action: 'message' | 'followup' | 'interrupt' | 'close' | 'respond'
    message?: string
    requestId?: string
  },
  emitSnapshot: () => void,
) {
  const controller = slot.runtime.engine.getChildAgentController()
  if (!controller) throw new Error('Child sessions are unavailable')
  const { agentId, conversationId } = input
  controller.get(agentId, conversationId)
  if (input.action === 'message') controller.message(agentId, conversationId, input.message || '')
  else if (input.action === 'followup') slot.runtime.engine.followupChildAgent(agentId, input.message || '')
  else if (input.action === 'interrupt') await slot.runtime.engine.stopSubAgentTask(agentId)
  else if (input.action === 'close') await slot.runtime.engine.closeChildAgent(agentId)
  else if (input.action === 'respond') {
    if (!controller.respond(agentId, conversationId, input.requestId || '', input.message || 'deny')) {
      throw new Error('Child request is no longer pending')
    }
  } else throw new Error('Unknown child action')
  emitSnapshot()
  return controller.get(agentId, conversationId)
}
