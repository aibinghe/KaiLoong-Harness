import { extractProviderErrorDetail, requestErrorSummary } from '@fluxos/presentation'
import type { AgentTurn, WorkbenchSnapshot } from '@fluxagent/workbench'
import { t } from '@fluxagent/i18n'

export interface ConversationFailurePresentation {
  runId: string
  turnId: string
  prompt: string
  title: string
  message: string
  detail?: string
  /** Account-side refusal the user resolves in the account center. */
  action?: 'subscription'
}

function renderFingerprint(value: unknown): string {
  let hash = 0x811c9dc5
  let size = 0
  const activeObjects = new WeakSet<object>()

  const write = (chunk: string) => {
    size += chunk.length
    for (let index = 0; index < chunk.length; index += 1) {
      hash = Math.imul(hash ^ chunk.charCodeAt(index), 0x01000193)
    }
  }
  const visit = (candidate: unknown) => {
    if (candidate === null) return write('null;')
    if (typeof candidate === 'string') {
      write(`s${candidate.length}:`)
      write(candidate)
      return
    }
    if (typeof candidate === 'number') return write(`n${String(candidate)};`)
    if (typeof candidate === 'boolean') return write(candidate ? 'b1;' : 'b0;')
    if (typeof candidate === 'undefined') return write('u;')
    if (typeof candidate !== 'object') return write(`${typeof candidate}:${String(candidate)};`)
    if (activeObjects.has(candidate)) return write('circular;')

    activeObjects.add(candidate)
    if (Array.isArray(candidate)) {
      write(`a${candidate.length}[`)
      for (const item of candidate) visit(item)
      write(']')
    } else {
      const record = candidate as Record<string, unknown>
      const keys = Object.keys(record).sort()
      write(`o${keys.length}{`)
      for (const key of keys) {
        visit(key)
        visit(record[key])
      }
      write('}')
    }
    activeObjects.delete(candidate)
  }

  visit(value)
  return `${size.toString(36)}.${(hash >>> 0).toString(36)}`
}

export function isInternalRequestErrorTurn(turn: AgentTurn): boolean {
  return turn.role === 'assistant' && turn.metadata?.internalKind === 'request_error'
}

// The managed-model loopback relays account-service refusals with their own message and a type.
const MANAGED_REFUSAL = /"type"\s*:\s*"(fluxagent_billing|fluxagent_service)"/
function managedRefusal(error: string): { message: string; billing: boolean } | undefined {
  const kind = error.match(MANAGED_REFUSAL)?.[1]
  const message = kind ? extractProviderErrorDetail(error) : undefined
  return message ? { message, billing: kind === 'fluxagent_billing' } : undefined
}

export function presentFailureMessage(error: string): string {
  return managedRefusal(error)?.message ?? requestErrorSummary(error)
}

export function presentDesktopError(error: unknown): string {
  const raw = error instanceof Error
    ? error.message
    : error && typeof error === 'object' && 'message' in error
      ? String((error as { message?: unknown }).message || '')
      : String(error)
  const unwrapped = raw
    .replace(/^Error invoking remote method ['"][^'"]+['"]:\s*Error:\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .trim()
  return unwrapped || t('conversation.error.incomplete')
}

export function latestConversationFailure(snapshot: WorkbenchSnapshot): ConversationFailurePresentation | undefined {
  if (['running', 'paused', 'awaiting-action'].includes(snapshot.runtime?.status)) return undefined
  const userTurn = [...snapshot.conversation.turns].reverse().find(turn => turn.role === 'user' && turn.metadata?.internal !== true)
  if (!userTurn) return undefined
  const runId = userTurn.metadata?.workRunId || userTurn.id
  const run = [...snapshot.activity.execution.runs].reverse().find(candidate => (
    candidate.id === runId
    && candidate.conversationId === snapshot.conversation.id
  ))
  if (!run?.error || run.status !== 'failed') return undefined
  const refusal = managedRefusal(run.error)
  if (refusal) return { runId, turnId: userTurn.id, prompt: userTurn.content, title: t('conversation.error.title'), message: refusal.message, ...(refusal.billing ? { action: 'subscription' as const } : {}) }
  return {
    runId,
    turnId: userTurn.id,
    prompt: userTurn.content,
    title: t('conversation.error.title'),
    message: presentFailureMessage(run.error),
    detail: extractProviderErrorDetail(run.error),
  }
}

export function conversationRenderSignature(
  turns: AgentTurn[],
  failure?: ConversationFailurePresentation,
): string {
  const turnSignature = turns
    .filter(turn => !isInternalRequestErrorTurn(turn))
    .map(turn => {
      return [
        turn.id,
        turn.role,
        turn.timestamp,
        renderFingerprint(turn.content),
        renderFingerprint(turn.metadata?.thinking),
        renderFingerprint(turn.metadata?.duration),
        renderFingerprint(turn.metadata?.attachments),
        renderFingerprint(turn.metadata?.capabilities),
        renderFingerprint(turn.toolCalls),
        renderFingerprint(turn.toolResults),
      ].join(':')
    })
    .join('|')
  const failureSignature = renderFingerprint(failure)
  return `${turnSignature}#${failureSignature}`
}


export function hasRenderableTurnPayload(input: {
  visibleContent: string
  attachmentCount: number
  capabilityCount: number
}): boolean {
  return Boolean(input.visibleContent || input.attachmentCount || input.capabilityCount)
}

export function shouldPresentWorkMetadata(input: {
  visibleToolCount?: number
  explicitTaskSignal?: boolean
}): boolean {
  return Boolean(input.explicitTaskSignal || (input.visibleToolCount || 0) > 0)
}

export function shouldDeferWorkDelivery(input: {
  turnRunId?: string
  activeRunId?: string
  runTerminal: boolean
  hasLiveWork: boolean
}): boolean {
  return Boolean(
    input.hasLiveWork
    && input.turnRunId
    && input.activeRunId
    && input.turnRunId === input.activeRunId
    && !input.runTerminal,
  )
}

export function shouldPublishPendingWorkDelivery(outcome: string | undefined): boolean {
  return outcome === 'completed' || outcome === 'partial'
}

export type WorkTurnPresentationRole = 'ordinary' | 'progress' | 'candidate-delivery' | 'delivery'

export function resolveWorkTurnPresentation(input: {
  hasLiveWork: boolean
  visibleToolCount: number
  runTerminal: boolean
  matchesActiveRun: boolean
}): WorkTurnPresentationRole {
  if (!input.hasLiveWork) return 'ordinary'
  if (input.visibleToolCount > 0) return 'progress'
  if (!input.matchesActiveRun || input.runTerminal) return 'delivery'
  return 'candidate-delivery'
}

export function latestUserTurnId(turns: readonly AgentTurn[]): string | undefined {
  return [...turns].reverse().find(turn => turn.role === 'user' && turn.metadata?.internal !== true)?.id
}

export function shouldRestoreRequestStatus(input: {
  terminalFenceApplies: boolean
  activeTask: boolean
  activeRunId?: string | null
  runtimeStatus?: WorkbenchSnapshot['runtime']['status']
  runPhase?: WorkbenchSnapshot['runtime']['runState']['phase']
  startedAt?: number
}): boolean {
  return Boolean(
    !input.terminalFenceApplies
    && input.activeTask
    && input.activeRunId
    && input.runtimeStatus === 'running'
    && input.runPhase === 'thinking'
    && input.startedAt,
  )
}

export function isHistoryRewriteUserTurn(input: {
  resendingTurnId: string
  eventType: string
  turnId?: string
  turnRole?: string
}): boolean {
  return Boolean(
    input.resendingTurnId
    && input.eventType === 'turn.started'
    && input.turnRole === 'user'
    && input.turnId === input.resendingTurnId,
  )
}

export function shouldAttachUserAnswerToLiveWork(input: {
  role: string
  turnRunId?: string
  liveRunId?: string
  hasLiveGroup: boolean
}): boolean {
  return Boolean(
    input.role === 'user'
    && input.hasLiveGroup
    && input.turnRunId
    && input.liveRunId
    && input.turnRunId === input.liveRunId,
  )
}
