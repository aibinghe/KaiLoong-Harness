import { toolResultExecutionStatus } from '@kailoongos/contracts/toolResultData'
import { describeComputerToolActivity } from '@fluxagent/presentation'
import {
  type AgentTurn,
  type ToolCall,
  type ToolResult,
} from '@kailoongos/contracts/agentTypes'
import { formatNumber, t, type MessageKey } from '@fluxagent/i18n'

export type ExecutionStepCategory = 'browse' | 'computer' | 'read' | 'change' | 'verify' | 'external'
export type ExecutionOutcome = 'completed' | 'partial' | 'failed' | 'cancelled' | 'interrupted'
export type ExecutionPhase = 'running' | 'completed' | 'partial' | 'failed' | 'cancelled'

export interface ExecutionGroupPresentation {
  summary: string
  meta: string
  totalSteps: number
  settledSteps: number
  completedSteps: number
  failedSteps: number
  outputCount: number
  visibleStepIds: string[]
  hiddenSteps: number
  phase: ExecutionPhase
  categories: ExecutionStepCategory[]
  stages: ExecutionStagePresentation[]
}

export interface ExecutionStagePresentation {
  category: ExecutionStepCategory
  label: string
  totalSteps: number
  completedSteps: number
  failedSteps: number
  state: 'pending' | 'running' | 'completed' | 'partial' | 'failed' | 'cancelled'
}

export interface ExecutionPresentationOptions {
  finalized?: boolean
  outcome?: ExecutionOutcome
  durationMs?: number
  outputCount?: number
}

export function isFinalAssistantTurnInTask(turns: AgentTurn[], turnIndex: number): boolean {
  if (turns[turnIndex]?.role !== 'assistant') return false
  for (let index = turnIndex + 1; index < turns.length; index += 1) {
    if (turns[index]?.role === 'user') break
    if (turns[index]?.role === 'assistant') return false
  }
  return true
}

export function shouldFinalizeAssistantTurnInTask(
  turns: AgentTurn[],
  turnIndex: number,
  activeWorkRunId?: string,
): boolean {
  const turn = turns[turnIndex]
  if (activeWorkRunId && turn?.metadata?.workRunId === activeWorkRunId) return false
  return isFinalAssistantTurnInTask(turns, turnIndex)
}

export function shouldFinalizeExecutionGroup(
  runId: string,
  activeWorkRunId: string,
  allStepsSettled: boolean,
  outcome?: ExecutionOutcome,
): boolean {
  if (outcome) return true
  if (runId && activeWorkRunId && runId === activeWorkRunId) return false
  return allStepsSettled
}

export function shouldSplitExecutionGroup(currentRunId: string, nextRunId: string): boolean {
  return Boolean(currentRunId && nextRunId && currentRunId !== nextRunId)
}

export function executionOutcomeFromWorkRunStatus(status: string | undefined): ExecutionOutcome | undefined {
  if (status === 'completed' || status === 'partial' || status === 'failed' || status === 'cancelled') return status
  return undefined
}

const READ_TOOL_PATTERN = /(^|__)(read|get|list|search|find|query|inspect|observe|snapshot|fetch)(_|$)/
const CHANGE_TOOL_PATTERN = /(^|__)(write|edit|create|delete|remove|patch|replace|update|save|move|copy|rename|import|install)(_|$)/
const VERIFY_TOOL_PATTERN = /(^|__)(test|check|verify|assert|lint|diagnostic|validate|build)(_|$)/

export function classifyExecutionStep(call: ToolCall): ExecutionStepCategory {
  const name = call.name.toLowerCase()
  if (name === 'browser__assert' || name === 'browser__diagnostics') return 'verify'
  if (name.startsWith('browser__')) return 'browse'
  if (name === 'computer__assert') return 'verify'
  if (name.startsWith('computer__')) return 'computer'
  if (name === 'run_command') {
    const kind = typeof call.arguments.display_kind === 'string' ? call.arguments.display_kind : ''
    if (kind === 'check' || kind === 'build') return 'verify'
    if (kind === 'export') return 'change'
    return 'external'
  }
  if (VERIFY_TOOL_PATTERN.test(name)) return 'verify'
  if (CHANGE_TOOL_PATTERN.test(name)) return 'change'
  if (READ_TOOL_PATTERN.test(name)) return 'read'
  return 'external'
}

export function presentExecutionGroup(
  calls: ToolCall[],
  results: ToolResult[],
  options: ExecutionPresentationOptions = {},
): ExecutionGroupPresentation {
  const resultMap = new Map(results.map(result => [result.toolCallId, result]))
  const settledSteps = calls.filter(call => resultMap.has(call.id)).length
  const completedSteps = calls.filter(call => resultMap.get(call.id) && toolResultExecutionStatus(resultMap.get(call.id)!) === 'completed').length
  const runningProcesses = calls.some(call => resultMap.get(call.id) && toolResultExecutionStatus(resultMap.get(call.id)!) === 'running')
  const failedSteps = calls.filter(call => (resultMap.get(call.id) && toolResultExecutionStatus(resultMap.get(call.id)!) === 'failed')).length
  const unfinishedSteps = Math.max(0, calls.length - completedSteps)
  const categories = [...new Set(calls.map(classifyExecutionStep))]
  const outputCount = options.outputCount ?? countChangedOutputs(results)
  const visibleStepIds = visibleExecutionStepIds(calls, resultMap)
  const phase: ExecutionPhase = options.outcome === 'interrupted'
    ? 'cancelled'
    : options.outcome
      ? options.outcome
      : options.finalized === false || settledSteps < calls.length || runningProcesses
        ? 'running'
        : 'completed'

  return {
    summary: summarizeExecution(calls, resultMap, phase, completedSteps, unfinishedSteps, outputCount),
    meta: summarizeExecutionMeta(calls.length, options.durationMs),
    totalSteps: calls.length,
    settledSteps,
    completedSteps,
    failedSteps,
    outputCount,
    visibleStepIds,
    hiddenSteps: Math.max(0, calls.length - visibleStepIds.length),
    phase,
    categories,
    stages: presentStages(calls, resultMap, phase),
  }
}

function summarizeExecution(
  calls: ToolCall[],
  resultMap: Map<string, ToolResult>,
  phase: ExecutionGroupPresentation['phase'],
  completedSteps: number,
  unfinishedSteps: number,
  outputCount: number,
): string {
  const totalSteps = calls.length
  if (totalSteps === 0) {
    return t(({ running: 'execution.status.processing', failed: 'execution.status.failed', partial: 'execution.status.partial', cancelled: 'execution.status.interrupted', completed: 'execution.status.completed' } as const)[phase])
  }

  if (phase === 'running') {
    const activeCall = calls.find(call => !resultMap.has(call.id)) || calls.at(-1)!
    return t('execution.status.processingStage', { stage: stageLabel(classifyExecutionStep(activeCall)) })
  }

  if (phase === 'failed') {
    if (completedSteps === 0) return t('execution.status.failed')
    if (unfinishedSteps > 0) return t('execution.summary.incompleteCount', { completed: formatNumber(completedSteps), unfinished: formatNumber(unfinishedSteps) })
    return t('execution.summary.incompletePreserved')
  }

  if (phase === 'partial') {
    return unfinishedSteps > 0
      ? t('execution.summary.partialCount', { unfinished: formatNumber(unfinishedSteps) })
      : t('execution.status.partial')
  }

  if (phase === 'cancelled') {
    return completedSteps > 0 || outputCount > 0 ? t('execution.summary.interruptedPreserved') : t('execution.status.interrupted')
  }

  const singleTitle = totalSteps === 1 ? semanticTitle(calls[0]!) : undefined
  if (singleTitle) return t('execution.summary.completedTitle', { title: singleTitle })
  if (outputCount > 0) return t('execution.summary.deliverables', { count: formatNumber(outputCount) })
  const categories = [...new Set(calls.map(classifyExecutionStep))]
  if (categories.includes('change') && categories.includes('verify')) return t('execution.summary.contentAndChecks')
  if (categories.includes('browse') && categories.includes('computer')) return t('execution.summary.webAndApps')
  if (categories.length === 1) return completedStageLabel(categories[0]!)
  return t('execution.summary.completedRound')
}

function summarizeExecutionMeta(totalSteps: number, durationMs: number | undefined): string {
  return [formatExecutionDuration(durationMs), totalSteps > 0 ? t('execution.meta.operations', { count: formatNumber(totalSteps) }) : '']
    .filter(Boolean)
    .join(' · ')
}

function countChangedOutputs(results: ToolResult[]): number {
  return new Set(results.flatMap(result => result.changeSummary?.path ? [result.changeSummary.path] : [])).size
}

function visibleExecutionStepIds(calls: ToolCall[], resultMap: Map<string, ToolResult>): string[] {
  if (calls.length <= 4) return calls.map(call => call.id)
  const visible = new Set<string>()
  for (const category of [...new Set(calls.map(classifyExecutionStep))]) {
    const stageCalls = calls.filter(call => classifyExecutionStep(call) === category)
    const incomplete = stageCalls.filter(call => !resultMap.has(call.id))
    const failed = stageCalls.filter(call => (resultMap.get(call.id) && toolResultExecutionStatus(resultMap.get(call.id)!) === 'failed'))
    const recentCompleted = stageCalls.filter(call => resultMap.has(call.id)).slice(-3)
    for (const call of [...failed, ...recentCompleted, ...incomplete.slice(-1)]) visible.add(call.id)
  }
  return calls.filter(call => visible.has(call.id)).map(call => call.id)
}

function presentStages(
  calls: ToolCall[],
  resultMap: Map<string, ToolResult>,
  phase: ExecutionPhase,
): ExecutionStagePresentation[] {
  const categories = [...new Set(calls.map(classifyExecutionStep))]
  const currentCall = calls.find(call => !resultMap.has(call.id))
  const currentCategory = currentCall ? classifyExecutionStep(currentCall) : undefined
  return categories.map(category => {
    const stageCalls = calls.filter(call => classifyExecutionStep(call) === category)
    const stageResults = stageCalls.flatMap(call => {
      const result = resultMap.get(call.id)
      return result ? [result] : []
    })
    const failedSteps = stageResults.filter(result => toolResultExecutionStatus(result) === 'failed').length
    const completedSteps = stageResults.filter(result => toolResultExecutionStatus(result) === 'completed').length
    const runningProcesses = stageResults.some(result => toolResultExecutionStatus(result) === 'running')
    const cancelledSteps = stageResults.some(result => toolResultExecutionStatus(result) === 'cancelled')
    const state = failedSteps > 0
      ? 'failed'
      : runningProcesses ? 'running'
      : cancelledSteps ? 'cancelled'
      : completedSteps === stageCalls.length
        ? 'completed'
        : phase === 'cancelled'
          ? 'cancelled'
          : phase === 'partial'
            ? 'partial'
            : phase === 'failed'
              ? 'failed'
              : phase === 'completed'
                ? 'completed'
        : currentCategory === category
          ? 'running'
          : 'pending'
    return {
      category,
      label: stageLabel(category),
      totalSteps: stageCalls.length,
      completedSteps,
      failedSteps,
      state,
    }
  })
}

function stageLabel(category: ExecutionStepCategory): string {
  return t(`execution.stage.${category}` as MessageKey)
}

function completedStageLabel(category: ExecutionStepCategory): string {
  return t(`execution.stage.completed.${category}` as MessageKey)
}

export function formatExecutionDuration(durationMs: number | undefined): string {
  if (!Number.isFinite(durationMs) || durationMs === undefined || durationMs < 0) return ''
  if (durationMs < 1_000) return t('execution.duration.underSecond')
  const seconds = Math.round(durationMs / 1_000)
  if (seconds < 60) return t('execution.duration.seconds', { seconds: formatNumber(seconds) })
  const minutes = Math.floor(seconds / 60)
  const remainder = seconds % 60
  return remainder > 0 ? t('execution.duration.minutesSeconds', { minutes: formatNumber(minutes), seconds: formatNumber(remainder) })
    : t('execution.duration.minutes', { minutes: formatNumber(minutes) })
}

function semanticTitle(call: ToolCall): string | undefined {
  const computerPresentation = describeComputerToolActivity(call.name, call.arguments, 'completed')
  if (computerPresentation) return computerPresentation.title
  if (call.name !== 'run_command') return undefined
  const title = typeof call.arguments.display_title === 'string' ? call.arguments.display_title.trim() : ''
  return title ? title.slice(0, 80) : undefined
}
