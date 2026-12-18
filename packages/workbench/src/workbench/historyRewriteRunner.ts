import type {
  AgentAttachment,
  AgentCapabilitySelection,
  AgentTurn,
} from '@kailoongos/contracts/agentTypes'
import type { FluxAgentConfig } from '@kailoongos/models/config'
import {
  HISTORY_REWRITE_STOP_TIMEOUT_MS,
  waitForSettlement,
  type WorkbenchConversationRuntime,
} from './conversationSlotFactory'
import {
  getQueuedInputs,
  validatePromptSubmission,
  type StartPromptFn,
} from './promptRunCoordinator'
import type { WorkbenchResendOptions, WorkbenchSubmitResult } from './types'

export async function stopConversationRun(
  slot: WorkbenchConversationRuntime,
  timeoutMessage: string,
): Promise<void> {
  slot.runtime.engine.abort()
  const pending = [slot.activeRun, slot.runtime.engine.waitUntilIdle()]
    .filter(Boolean) as Promise<unknown>[]
  await waitForSettlement(
    Promise.allSettled(pending).then(() => undefined),
    HISTORY_REWRITE_STOP_TIMEOUT_MS,
    timeoutMessage,
  )
}

export async function resendConversationFromTurn(params: {
  slot: WorkbenchConversationRuntime
  turnId: string
  prompt: string
  explicitAttachments?: AgentAttachment[]
  options?: WorkbenchResendOptions
  config: FluxAgentConfig
  isDestroyed: () => boolean
  resolveCapabilities: (selection?: AgentCapabilitySelection) => AgentCapabilitySelection | undefined
  emitSnapshot: () => void
  startPrompt: StartPromptFn
}): Promise<WorkbenchSubmitResult> {
  const { slot, turnId, options: resolvedOptions } = params
  const text = validatePromptSubmission({
    slot,
    prompt: params.prompt,
    config: params.config,
    rewriteConflictMessage: 'Another edited message is already being applied',
  })
  if (getQueuedInputs(slot).length > 0) throw new Error('Cannot edit a message while another input is queued')

  const turns = slot.runtime.engine.getFullConversationTurns()
  const turnIndex = turns.findIndex(turn => turn.id === turnId && turn.role === 'user')
  if (turnIndex < 0) throw new Error('The message is no longer available to edit')
  const original = turns[turnIndex]!
  const retainedTurns = turns.slice(0, turnIndex)
  const attachments = (params.explicitAttachments ?? original.metadata?.attachments)?.map(attachment => ({ ...attachment }))
  const capabilities = params.resolveCapabilities(original.metadata?.capabilities)
  const editedTurn: AgentTurn = {
    ...original,
    content: text,
    timestamp: Date.now(),
    metadata: {
      ...original.metadata,
      ...(attachments ? { attachments } : {}),
      ...(capabilities ? { capabilities } : {}),
      workRunId: turnId,
    },
  }
  const rewrittenTurns = [...retainedTurns, editedTurn]
  const previousContextSegments = slot.runtime.engine.getContextSegments()
  const previousContextReservoir = slot.runtime.engine.getContextReservoir()
  const previousContextCompaction = slot.runtime.engine.getContextCompactionState()
  const previousRecovery = slot.currentRecovery

  const rewrite = Promise.resolve().then(async (): Promise<WorkbenchSubmitResult> => {
    if (slot.activeRun || slot.runtime.engine.isRunning() || slot.runtime.engine.isContextCompacting()) {
      await stopConversationRun(slot, '停止当前任务超时，原消息尚未改写；请重试停止任务后再编辑。')
    }
    if (params.isDestroyed() || slot.destroying) throw new Error('Conversation runtime is shutting down')

    let rewritePersisted = false
    try {
      if (resolvedOptions?.rewindFiles === true) {
        try {
          slot.runtime.engine.rewindFilesystemToTurn(turnId, { inclusive: true })
        } catch (casError) {
          const message = casError instanceof Error ? casError.message : String(casError)
          if (message.startsWith('Turn checkpoint not found:')) {
            const abandonedIds = new Set(turns.slice(turnIndex).map(item => item.id))
            const fallback = slot.runtime.engine.getWorkspaceCasStore?.()?.listTurnCheckpoints()
              .find(checkpoint => abandonedIds.has(checkpoint.turnId))
            if (fallback) {
              try {
                slot.runtime.engine.rewindFilesystemToTurn(fallback.turnId, { inclusive: true })
              } catch (fallbackError) {
                const fallbackMessage = fallbackError instanceof Error ? fallbackError.message : String(fallbackError)
                if (!/Turn checkpoint not found:|Workspace CAS history is not configured|Cannot rewind filesystem without an active workspacePath|Workspace root does not exist:/i.test(fallbackMessage)) {
                  throw fallbackError
                }
              }
            }
          } else if (!/Workspace CAS history is not configured|Cannot rewind filesystem without an active workspacePath|Workspace root does not exist:/i.test(message)) {
            throw casError
          }
        } finally {
          slot.runtime.engine.getObservedFileRegistry().clear()
        }
      }
      slot.work.replaceFromTurns(rewrittenTurns)
      slot.conversations.replaceCanonicalEvents(slot.work.log.getEvents())
      slot.runtime.engine.restoreFromTurns(rewrittenTurns, {
        emitRunState: false,
        emitRuntimeEvents: false,
      })
      if (resolvedOptions?.rewindFiles === true) {
        slot.runtime.engine.getObservedFileRegistry().clear()
      }
      slot.runtime.engine.setContextSegments([])
      slot.runtime.engine.setContextReservoir([])
      slot.runtime.engine.setContextCompactionState(null)
      slot.currentRecovery = undefined
      slot.conversations.rewriteCurrentSnapshot()
      rewritePersisted = true
      slot.updatedAt = Date.now()
      params.emitSnapshot()
      params.startPrompt(text, attachments, capabilities, turnId, undefined, slot, false, true)
      return { status: 'started', inputId: turnId }
    } catch (error) {
      if (slot.activeRun || slot.runtime.engine.isRunning() || slot.runtime.engine.isContextCompacting()) {
        try {
          await stopConversationRun(slot, '停止编辑后的任务超时，无法安全回滚消息。')
        } catch (stopError) {
          throw new AggregateError([error, stopError], 'Edited message could not be rolled back safely', { cause: stopError })
        }
      }
      if (params.isDestroyed() || slot.destroying) throw error
      slot.work.replaceFromTurns(turns)
      slot.conversations.replaceCanonicalEvents(slot.work.log.getEvents())
      slot.runtime.engine.restoreFromTurns(turns, {
        emitRunState: false,
        emitRuntimeEvents: false,
      })
      slot.runtime.engine.setContextSegments(previousContextSegments)
      slot.runtime.engine.setContextReservoir(previousContextReservoir)
      slot.runtime.engine.setContextCompactionState(previousContextCompaction)
      slot.currentRecovery = previousRecovery
      if (rewritePersisted) slot.conversations.rewriteCurrentSnapshot()
      slot.updatedAt = Date.now()
      params.emitSnapshot()
      throw error
    }
  })
  slot.historyRewrite = rewrite
  params.emitSnapshot()
  try {
    return await rewrite
  } finally {
    if (slot.historyRewrite === rewrite) slot.historyRewrite = null
    params.emitSnapshot()
  }
}
