import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { AgentEventType } from '@kailoongos/agent-runtime/agentEngine'
import type {
  AgentAttachment,
  AgentCapabilitySelection,
  ApprovalPolicy,
} from '@kailoongos/contracts/agentTypes'
import type { ConversationQueuedInput } from '@kailoongos/conversations/conversations/index'
import type { AnyConversationEvent } from '@kailoongos/conversations/events/index'
import { redactComputerAgentEvent } from '../privacy/computerPrivacy'
import type { PluginService } from '@kailoongos/extensions/plugins/pluginService'
import type { FluxAgentConfig } from '@kailoongos/models/config'
import { emitStreamTimingTrace, streamTimingTraceEnabled, summarizeTimings } from '@kailoongos/platform/streamTimingTrace'
import type { ArtifactService, ArtifactSource } from '../artifacts/artifactService'
import {
  applyPendingConfigurationToSlot,
  withoutRuntimeContext,
  type WorkbenchConversationRuntime,
} from './conversationSlotFactory'
import { resolveCapabilitySelection, syncSlotExecutionTrust } from './mcpExecutionTrust'
import { resolveWorkbenchRunCompletion, type WorkbenchRunCompletionStatus } from './runCompletion'
import type { WorkbenchEvent, WorkbenchMcpServerSummary, WorkbenchSubmitResult } from './types'
import { recordWorkflowProgress, resolveWorkflowContract, workflowContext } from './workflowCoordinator'

export function createInputId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
}

export function cloneCapabilitySelection(selection?: AgentCapabilitySelection): AgentCapabilitySelection | undefined {
  return selection?.items.length
    ? { items: selection.items.map(item => ({ ...item })) }
    : undefined
}

export function sameCapabilitySelection(left?: AgentCapabilitySelection, right?: AgentCapabilitySelection): boolean {
  const leftKeys = (left?.items || []).map(item => `${item.type}:${item.id}`).sort()
  const rightKeys = (right?.items || []).map(item => `${item.type}:${item.id}`).sort()
  return leftKeys.length === rightKeys.length && leftKeys.every((key, index) => key === rightKeys[index])
}

export function validatePromptSubmission(params: {
  slot: WorkbenchConversationRuntime
  prompt: string
  config: FluxAgentConfig
  rewriteConflictMessage: string
}): string {
  const { slot, prompt, config, rewriteConflictMessage } = params
  if (slot.destroying) throw new Error('Conversation runtime is shutting down')
  if (slot.historyRewrite) throw new Error(rewriteConflictMessage)
  const text = prompt.trim()
  if (!text) throw new Error('Prompt cannot be empty')
  if (!config.apiKey) {
    throw new Error('No API key is configured. Configure an API key in Settings or run `fluxagent` setup.')
  }
  if (!config.model) {
    throw new Error('No model is configured. Configure an API key in Settings or run `fluxagent` setup.')
  }
  if (!slot.conversations.isPersistenceHealthy()) {
    throw new Error('会话暂时无法保存，请先重试保存；如仍失败，可导出诊断数据。')
  }
  return text
}

export function getQueuedInputs(slot: WorkbenchConversationRuntime): ConversationQueuedInput[] {
  return slot.conversations.getInteractionState().queuedInputs.map(input => ({
    ...input,
    attachments: input.attachments?.map(attachment => ({ ...attachment })),
    capabilities: input.capabilities ? { items: input.capabilities.items.map(item => ({ ...item })) } : undefined,
  }))
}

export function enqueueInputDurably(
  slot: WorkbenchConversationRuntime,
  input: ConversationQueuedInput,
  publishEvents: (slot: WorkbenchConversationRuntime, events: readonly AnyConversationEvent[]) => void,
): void {
  const queuedInputs = [...getQueuedInputs(slot), input]
  if (!slot.conversations.recordQueueState(queuedInputs)) {
    throw new Error('消息未能可靠保存，因此没有加入队列；请重试。')
  }
  publishEvents(slot, slot.work.recordInputState({
    inputId: input.id,
    intent: 'queued-turn',
    state: 'queued',
    text: input.prompt,
    attachments: input.attachments,
    capabilities: input.capabilities,
    approvalPolicy: input.approvalPolicy,
  }))
}

export function restorePersistedQueueOnSlot(
  slot: WorkbenchConversationRuntime,
  publishEvents: (slot: WorkbenchConversationRuntime, events: readonly AnyConversationEvent[]) => void,
): void {
  const committedTurnIds = new Set(slot.runtime.engine.getFullConversationTurns().map(turn => turn.id))
  const persisted = slot.conversations.getInteractionState().queuedInputs
  const queuedInputs = persisted.filter(input => !committedTurnIds.has(input.id))
  if (queuedInputs.length !== persisted.length) slot.conversations.recordQueueState(queuedInputs)
  for (const input of queuedInputs) {
    publishEvents(slot, slot.work.recordInputState({
      inputId: input.id,
      intent: 'queued-turn',
      state: 'queued',
      text: input.prompt,
      attachments: input.attachments,
      capabilities: input.capabilities,
      approvalPolicy: input.approvalPolicy,
      provenance: 'restored',
    }))
  }
}

export function commitQueuedInput(
  slot: WorkbenchConversationRuntime,
  inputId: string,
  publishEvents: (slot: WorkbenchConversationRuntime, events: readonly AnyConversationEvent[]) => void,
): void {
  const queuedInputs = getQueuedInputs(slot)
  if (queuedInputs[0]?.id !== inputId) return
  const remaining = queuedInputs.slice(1)
  if (!slot.conversations.recordQueueState(remaining)) return
  publishEvents(slot, slot.work.recordInputState({
    inputId,
    intent: 'queued-turn',
    state: 'committed',
    turnId: inputId,
    runId: inputId,
  }))
}

export type StartPromptFn = (
  prompt: string,
  attachments: AgentAttachment[] | undefined,
  capabilities: AgentCapabilitySelection | undefined,
  inputId: string,
  approvalPolicy?: ApprovalPolicy,
  slot?: WorkbenchConversationRuntime,
  fromQueue?: boolean,
  reuseLastUserTurn?: boolean,
) => void

export function startNextQueuedPromptIfIdle(params: {
  slot: WorkbenchConversationRuntime
  isDestroyed: () => boolean
  getConfig: () => FluxAgentConfig
  startPrompt: StartPromptFn
}): boolean {
  const { slot } = params
  const config = params.getConfig()
  if (
    params.isDestroyed()
    || slot.destroying
    || slot.historyRewrite
    || slot.activeRun
    || slot.runtime.engine.isRunning()
    || slot.runtime.engine.isContextCompacting()
    || !slot.conversations.isPersistenceHealthy()
    || !config.apiKey
    || !config.model
  ) return false
  const next = getQueuedInputs(slot)[0]
  if (!next) return false

  params.startPrompt(next.prompt, next.attachments, next.capabilities, next.id, next.approvalPolicy, slot, true)
  return true
}

export function submitConversationPrompt(params: {
  prompt: string
  attachments?: AgentAttachment[]
  capabilities?: AgentCapabilitySelection
  runOptions: {
    approvalPolicy?: ApprovalPolicy
    forceQueue?: boolean
    allowSteering?: boolean
    requireSteering?: boolean
    slot?: WorkbenchConversationRuntime
  }
  activeSlot: WorkbenchConversationRuntime
  config: FluxAgentConfig
  getMcpSummaries: (slot: WorkbenchConversationRuntime) => WorkbenchMcpServerSummary[]
  publishEvents: (slot: WorkbenchConversationRuntime, events: readonly AnyConversationEvent[]) => void
  startNextQueuedPrompt: (slot: WorkbenchConversationRuntime) => boolean
  startPrompt: StartPromptFn
}): WorkbenchSubmitResult {
  const slot = params.runOptions.slot ?? params.activeSlot
  const text = validatePromptSubmission({
    slot,
    prompt: params.prompt,
    config: params.config,
    rewriteConflictMessage: 'Conversation history is being updated; wait for the edited message to restart',
  })
  const requestedCapabilities = params.capabilities ?? slot.conversations.getInteractionState().draft.capabilities
  const selectedCapabilities = resolveCapabilitySelection(requestedCapabilities, slot, params.getMcpSummaries(slot))
  const inputId = createInputId('desktop-input')

  const hasActiveWork = Boolean(
    slot.activeRun
    || slot.runtime.engine.isRunning()
    || slot.runtime.engine.isContextCompacting(),
  )
  const hasQueuedInputs = getQueuedInputs(slot).length > 0
  if (hasActiveWork || hasQueuedInputs) {
    const canSteerWithCurrentCapabilities = sameCapabilitySelection(selectedCapabilities, slot.activeRunCapabilities)
    if (
      hasActiveWork
      && !params.runOptions.forceQueue
      && (slot === params.activeSlot || params.runOptions.allowSteering)
      && canSteerWithCurrentCapabilities
      && (!params.attachments || params.attachments.length === 0)
      && slot.runtime.engine.submitSteeringMessage(text, inputId)
    ) {
      return { status: 'steering', inputId }
    }
    if (params.runOptions.requireSteering) throw new Error('The target conversation is not accepting steering messages')
    const queuedInput: ConversationQueuedInput = {
      id: inputId,
      prompt: text,
      attachments: params.attachments,
      capabilities: selectedCapabilities,
      approvalPolicy: params.runOptions.approvalPolicy,
    }
    enqueueInputDurably(slot, queuedInput, params.publishEvents)
    if (!hasActiveWork) params.startNextQueuedPrompt(slot)
    return { status: 'queued', inputId }
  }

  if (params.runOptions.requireSteering) throw new Error('The target conversation is not accepting steering messages')
  params.startPrompt(text, params.attachments, selectedCapabilities, inputId, params.runOptions.approvalPolicy, slot)
  return { status: 'started', inputId }
}

export function startConversationPromptRun(params: {
  prompt: string
  attachments: AgentAttachment[] | undefined
  capabilities: AgentCapabilitySelection | undefined
  inputId: string
  approvalPolicy?: ApprovalPolicy
  slot: WorkbenchConversationRuntime
  fromQueue: boolean
  reuseLastUserTurn: boolean
  isDestroyed: () => boolean
  abortMemoryMaintenance: () => void
  getConfig: () => FluxAgentConfig
  getTrustedDigest: () => string | null
  plugins: PluginService
  hasWorkspaceTools: boolean
  publishEvents: (slot: WorkbenchConversationRuntime, events: readonly AnyConversationEvent[]) => void
  emit: (event: WorkbenchEvent) => void
  emitSnapshot: () => void
  startNextQueuedPrompt: (slot: WorkbenchConversationRuntime) => boolean
}): void {
  params.abortMemoryMaintenance()
  const { slot } = params
  if (params.isDestroyed() || slot.destroying) throw new Error('Conversation runtime is shutting down')
  if (slot.activeRun) throw new Error('Conversation runtime already owns a foreground run')
  applyPendingConfigurationToSlot(slot)

  if (params.approvalPolicy) slot.runtime.engine.setApprovalPolicy(params.approvalPolicy)
  slot.activeRunCapabilities = cloneCapabilitySelection(params.capabilities)
  const running = executeConversationPromptRun({
    slot,
    prompt: params.prompt,
    attachments: params.attachments,
    capabilities: params.capabilities,
    inputId: params.inputId,
    reuseLastUserTurn: params.reuseLastUserTurn,
    getTrustedDigest: params.getTrustedDigest,
    plugins: params.plugins,
    hasWorkspaceTools: params.hasWorkspaceTools,
    publishEvents: params.publishEvents,
    emit: params.emit,
  })
  slot.activeRun = running
  void settleConversationPromptRun({
    slot,
    running,
    inputId: params.inputId,
    fromQueue: params.fromQueue,
    isDestroyed: params.isDestroyed,
    getConfig: params.getConfig,
    emit: params.emit,
    emitSnapshot: params.emitSnapshot,
    startNextQueuedPrompt: params.startNextQueuedPrompt,
  }).catch(() => undefined)
}

async function settleConversationPromptRun(params: {
  slot: WorkbenchConversationRuntime
  running: Promise<void>
  inputId: string
  fromQueue: boolean
  isDestroyed: () => boolean
  getConfig: () => FluxAgentConfig
  emit: (event: WorkbenchEvent) => void
  emitSnapshot: () => void
  startNextQueuedPrompt: (slot: WorkbenchConversationRuntime) => boolean
}): Promise<void> {
  const { slot, running } = params
  let settlementError: unknown
  try {
    await running
    await slot.runtime.engine.waitUntilIdle()
  } catch (error) {
    settlementError = error
  }
  if (slot.activeRun !== running) return
  slot.activeRun = null
  slot.activeRunCapabilities = undefined

  slot.runtime.engine.setApprovalPolicy(params.getConfig().approvalPolicy || 'ask')

  if (settlementError) {
    params.emit({
      type: 'runtime-error',
      message: settlementError instanceof Error ? settlementError.message : String(settlementError),
      conversationId: slot.id,
    })
  }
  if (params.isDestroyed() || slot.destroying) return
  applyPendingConfigurationToSlot(slot)
  const queuedInputDidNotCommit = params.fromQueue && getQueuedInputs(slot)[0]?.id === params.inputId
  if (!queuedInputDidNotCommit) {
    try {
      params.startNextQueuedPrompt(slot)
    } catch (error) {
      params.emit({
        type: 'runtime-error',
        message: error instanceof Error ? error.message : String(error),
        conversationId: slot.id,
      })
    }
  }
  params.emitSnapshot()
}

async function executeConversationPromptRun(params: {
  slot: WorkbenchConversationRuntime
  prompt: string
  attachments: AgentAttachment[] | undefined
  capabilities: AgentCapabilitySelection | undefined
  inputId: string
  reuseLastUserTurn: boolean
  getTrustedDigest: () => string | null
  plugins: PluginService
  hasWorkspaceTools: boolean
  publishEvents: (slot: WorkbenchConversationRuntime, events: readonly AnyConversationEvent[]) => void
  emit: (event: WorkbenchEvent) => void
}): Promise<void> {
  const { slot, inputId } = params
  syncSlotExecutionTrust(slot, params.getTrustedDigest(), false)
  params.publishEvents(slot, slot.work.startRun({ runId: inputId, objective: params.prompt }))
  let completionStatus: WorkbenchRunCompletionStatus = 'failed'
  let errorMessage: string | undefined
  let resultSummary: string | undefined
  try {
    const workflow = resolveWorkflowContract({
      slot,
      selection: params.capabilities,
      inputId,
      plugins: params.plugins,
      hasWorkspaceTools: params.hasWorkspaceTools,
    })
    const turns = await slot.runtime.engine.run(params.prompt, {
      attachments: params.attachments,
      capabilities: params.capabilities,
      userTurnId: inputId,
      reuseLastUserTurn: params.reuseLastUserTurn,
      workflow,
      workflowContext: workflow ? workflowContext(workflow) : undefined,
      onWorkflowProgress: workflow ? update => recordWorkflowProgress(slot, workflow, update) : undefined,
    })
    const completion = resolveWorkbenchRunCompletion({
      runId: inputId,
      turns,
      execution: slot.runtime.engine.getWorkExecutionSnapshot(),
      fallbackStatus: 'completed',
    })
    completionStatus = completion.status
    resultSummary = completion.resultSummary
    errorMessage = completion.error
  } catch (error) {
    const aborted = (error as { aborted?: boolean })?.aborted === true
      || /aborted/i.test(error instanceof Error ? error.message : String(error))
    completionStatus = aborted ? 'interrupted' : 'failed'
    errorMessage = aborted ? undefined : error instanceof Error ? error.message : String(error)
    if (errorMessage) params.emit({ type: 'runtime-error', message: errorMessage, conversationId: slot.id })
  } finally {
    const completedRun = slot.runtime.engine.getWorkExecutionSnapshot().runs.find(run => run.id === inputId)
    params.publishEvents(slot, slot.work.finishRun({
      outcome: completionStatus,
      error: errorMessage,
      run: completedRun,
      state: {
        ...slot.runtime.engine.getRunState(),
        phase: completionStatus === 'failed' ? 'recoverable_error' : 'completed',
        updatedAt: completedRun?.completedAt ?? Date.now(),
      },
      at: completedRun?.completedAt,
    }))
    params.emit({
      type: 'conversation-run',
      conversationId: slot.id,
      status: completionStatus,
      resultSummary,
    })

    if (completionStatus !== 'completed') slot.conversations.persist(true)
    slot.updatedAt = Date.now()
    // settleConversationPromptRun publishes the snapshot after releasing run ownership.
    // Publishing here would pair a terminal event with status "running".
  }
}

export interface StreamTraceState {
  active: boolean
  readonly stages: Map<string, number[]>
}

export function createStreamTraceState(): StreamTraceState {
  return { active: false, stages: new Map() }
}

function recordStreamTrace(trace: StreamTraceState, stage: string, startedAt: number): void {
  if (!trace.active || startedAt === 0) return
  const samples = trace.stages.get(stage) || []
  samples.push(performance.now() - startedAt)
  trace.stages.set(stage, samples)
}

export function publishConversationEventsWithTrace(
  slot: WorkbenchConversationRuntime,
  events: readonly AnyConversationEvent[],
  trace: StreamTraceState,
  emit: (event: WorkbenchEvent) => void,
): void {
  for (const event of events) {
    const persistenceStartedAt = trace.active ? performance.now() : 0
    slot.conversations.recordCanonicalEvent(event)
    recordStreamTrace(trace, 'canonical-persistence', persistenceStartedAt)
    const listenerStartedAt = trace.active ? performance.now() : 0
    emit({ type: 'conversation-event', conversationId: slot.id, event })
    recordStreamTrace(trace, 'desktop-listener', listenerStartedAt)
  }
}

export function handleConversationAgentEvent(params: {
  slot: WorkbenchConversationRuntime
  event: AgentEventType
  workspacePath: string
  trace: StreamTraceState
  registerArtifact: (
    path: string,
    source: ArtifactSource,
    options?: { name?: string; mime?: string; taskId?: string; conversationId?: string },
  ) => ReturnType<ArtifactService['register']>
  publishEvents: (slot: WorkbenchConversationRuntime, events: readonly AnyConversationEvent[]) => void
  emitSnapshot: () => void
}): void {
  const { slot, event, trace } = params
  if (event.type === 'child-agent:update') {
    params.emitSnapshot()
    return
  }

  if (streamTimingTraceEnabled() && event.type === 'stream:start') {
    trace.active = true
    trace.stages.clear()
  }
  const eventStartedAt = trace.active ? performance.now() : 0
  slot.updatedAt = Date.now()

  if (event.type === 'tool:result') {
    const artifactSource: ArtifactSource = 'agent'
    const change = event.toolResult.changeSummary
    if (change && change.operation !== 'delete') {
      const path = resolve(params.workspacePath, change.path)
      if (existsSync(path)) {
        try {
          params.registerArtifact(path, artifactSource, { taskId: event.toolResult.toolCallId, conversationId: slot.id })
        } catch {}
      }
    }
    for (const attachment of event.toolResult.attachments || []) {
      if (!existsSync(attachment.path)) continue
      try {
        params.registerArtifact(attachment.path, artifactSource, {
          name: attachment.filename,
          mime: attachment.mime,
          taskId: event.toolResult.toolCallId,
          conversationId: slot.id,
        })
      } catch {}
    }
  }
  const redactionStartedAt = trace.active ? performance.now() : 0
  const projectedEvent = redactComputerAgentEvent(
    event.type === 'turn:start' || event.type === 'turn:complete' ? { ...event, turn: withoutRuntimeContext(event.turn) } : event,
    event.type === 'context:segment_created' ? slot.runtime.engine.getFullConversationTurns() : [],
  )
  recordStreamTrace(trace, 'privacy-redaction', redactionStartedAt)
  const projectionStartedAt = trace.active ? performance.now() : 0
  const canonicalEvents = slot.work.appendAgent(projectedEvent)
  recordStreamTrace(trace, 'normalize-project', projectionStartedAt)
  const publishStartedAt = trace.active ? performance.now() : 0
  params.publishEvents(slot, canonicalEvents)
  recordStreamTrace(trace, 'publish-total', publishStartedAt)

  if (projectedEvent.type === 'turn:start' && projectedEvent.turn.role === 'user') {
    commitQueuedInput(slot, projectedEvent.turn.id, params.publishEvents)
  }
  if (
    (event.type === 'run:state' && ['awaiting_approval', 'awaiting_input', 'paused'].includes(event.state.phase))
    || event.type === 'approval:state'
    || event.type === 'mode:change'
  ) {
    params.emitSnapshot()
  }
  recordStreamTrace(trace, 'handle-total', eventStartedAt)
  if (trace.active && event.type === 'stream:end') {
    emitStreamTimingTrace('workbench-runtime', {
      stages: Object.fromEntries(
        [...trace.stages.entries()].map(([stage, samples]) => [stage, summarizeTimings(samples)]),
      ),
    })
    trace.active = false
  }
}
