import { basename } from 'node:path'
import type { AgentEventType } from '@fluxos/agent-runtime/agentEngine'
import { createAgentRuntime, type AgentRuntime } from '@fluxos/agent-runtime/runtime/agentRuntime'
import type { AgentAttachment, AgentCapabilitySelection, AgentMode, AgentTurn } from '@fluxos/contracts/agentTypes'
import type { AnyAppendConversationEventInput, AnyConversationEvent, ConversationRunOutcome } from '@fluxos/contracts/conversationEvent'
import type { FluxAgentConfig } from '@fluxos/models/config'
import { loadProfile } from '@fluxos/models/profile'
import { ConversationManager } from '@fluxos/conversations/conversations/manager'
import type { PersistedConversation } from '@fluxos/conversations/conversations/types'
import { ConversationEventLog, ConversationEventNormalizer } from '@fluxos/conversations/events/index'
import { redactComputerAgentEvent } from '@fluxos/conversations/privacy/computerPrivacy'
import {
  buildGeekBootHandshakePrompt,
  buildGeekModeSystemPrompt,
  createRedConversationId,
  GEEK_BOOT_OK_TOKEN,
  mountGeekRuntime,
  resolveSessionFlavor,
  type SessionFlavor,
} from '@fluxos/geek'
import type { ProfileStorageLayout, WorkspaceBindingRecord } from '@fluxos/profiles'

const TERMINAL_SURFACE_PROMPT = [
  'You are running in the FluxAgent terminal client.',
  'Your replies are rendered as Markdown in a monospace terminal that may be narrow.',
  'Prefer short paragraphs, lists and fenced code blocks. Avoid HTML, wide tables and decorative formatting.',
].join(' ')
const ANSWER_FLUSH_MS = 16

export interface ConversationSessionOptions {
  workspacePath: string
  config: FluxAgentConfig
  storage: ProfileStorageLayout
  binding: WorkspaceBindingRecord
  overlayRoot: string
  conversationId?: string
  flavor?: SessionFlavor
  mode?: AgentMode
  connectMcp: boolean
  trustedProjectMcpDigest: string | null
  onAgentEvent: (event: AgentEventType) => void
  onPersistenceError: (error: Error | null) => void
}

export interface RunInput {
  attachments?: readonly AgentAttachment[]
  capabilities?: AgentCapabilitySelection
}

export interface RunSettlement {
  outcome: ConversationRunOutcome
  error?: string
}

/** Outcome of the RED CHAT boot handshake — the geek kernel proving it ate its prompt. */
export interface GeekBootHandshakeResult {
  ok: boolean
  /** The model's raw boot reply (trimmed). Empty when the run failed. */
  reply: string
  /** The prompt went in and the model answered at all — the session is usable. */
  loaded: boolean
  /** How many handshake turns it took to get the token. */
  attempts: number
  error?: string
  durationMs: number
}

/** How much of the boot reply we keep for the transcript; the token is tiny, this is slack. */
const HANDSHAKE_REPLY_LIMIT = 2000
const HANDSHAKE_TIMEOUT_MS = 90_000
/** One retry: a model that missed the directive the first time usually lands it the second. */
const HANDSHAKE_ATTEMPTS = 2

/** The boot token, tolerating quoting, emphasis, case and surrounding whitespace. */
function isBootToken(reply: string): boolean {
  return reply.replace(/[`*."'\s]/g, '').toUpperCase() === 'OK'
}

function inputId(): string {
  return `terminal-input-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

function isAbort(error: unknown): boolean {
  return (error as { aborted?: boolean } | null)?.aborted === true
    || /abort/i.test(error instanceof Error ? error.message : String(error))
}

/** One conversation bound to one FluxOs runtime, journaled through canonical events. */
export class ConversationSession {
  readonly runtime: AgentRuntime
  readonly conversations: ConversationManager
  readonly flavor: SessionFlavor
  private readonly log: ConversationEventLog
  private readonly normalizer: ConversationEventNormalizer
  private generation = 0
  private activeRun: Promise<RunSettlement> | null = null
  private readonly unsubscribe: () => void
  private disposed: Promise<void> | null = null
  private answer: Extract<AgentEventType, { type: 'stream:delta' }> | undefined
  private answerTimer: ReturnType<typeof setTimeout> | undefined
  /** Journal length before the boot handshake; everything after it is boot plumbing. */
  private bootCutAfter = 0
  private bootCutAt = 0
  private bootHandshakeActive = false

  private constructor(private readonly options: ConversationSessionOptions) {
    this.flavor = resolveSessionFlavor(options.conversationId, options.flavor)
    const initialConversationId = options.conversationId
      ?? (this.flavor === 'red' ? createRedConversationId() : undefined)
    const surfaceSystemPrompt = this.flavor === 'red'
      ? buildGeekModeSystemPrompt(TERMINAL_SURFACE_PROMPT)
      : TERMINAL_SURFACE_PROMPT
    this.runtime = createAgentRuntime({
      workspacePath: options.workspacePath,
      workspaceName: basename(options.workspacePath) || 'workspace',
      config: options.config,
      runtimeStoragePath: `${options.overlayRoot}/runtime`,
      userSkillsRoot: options.storage.userSkillsRoot,
      memoryRoot: `${options.overlayRoot}/memory`,
      globalMemoryRoot: options.storage.globalMemoryRoot,
      memoryWorkspaceId: options.binding.id,
      runtimeLogsRoot: `${options.overlayRoot}/runtime/runtime-logs`,
      conversationId: initialConversationId,
      conversationPrefix: 'terminal',
      mode: options.mode,
      approvalPolicy: options.config.approvalPolicy,
      capabilityProfile: options.config.capabilityProfile,
      connectMcp: options.connectMcp,
      mcpServers: options.connectMcp ? ['all'] : undefined,
      trustedProjectMcpDigest: options.trustedProjectMcpDigest,
      profile: loadProfile(),
      surfaceSystemPrompt,
    })
    const id = this.runtime.sessionRegistry.getCurrentId()
    this.log = new ConversationEventLog(id, id)
    this.normalizer = new ConversationEventNormalizer(id, id)
    this.conversations = new ConversationManager(
      this.runtime.engine,
      options.config,
      options.workspacePath,
      error => options.onPersistenceError(error),
      this.runtime.sessionRegistry,
      {
        batchJournalStreaming: true,
        persistAnswerDeltas: true,
        conversationsRoot: options.storage.conversationsRoot,
        profileId: options.storage.profileId,
        interactionRoot: options.storage.interactionRoot,
        conversationV2Root: options.storage.conversationsV2Root,
        workspaceId: options.binding.id,
      },
    )
    // Canonical events are the only durable record; the legacy recorder stays off.
    this.runtime.engine.setEventRecorder(null)
    this.unsubscribe = this.runtime.engine.subscribe(event => this.handleAgentEvent(event))
  }

  static async open(options: ConversationSessionOptions): Promise<{ session: ConversationSession; restored: PersistedConversation | null }> {
    const session = new ConversationSession(options)
    try {
      const restored = options.conversationId ? await session.restore() : null
      await session.initialize()
      return { session, restored }
    } catch (error) {
      await session.dispose().catch(() => undefined)
      throw error
    }
  }

  get id(): string {
    return this.runtime.sessionRegistry.getCurrentId()
  }

  get engine() {
    return this.runtime.engine
  }

  isBusy(): boolean {
    return Boolean(this.bootHandshakeActive || this.activeRun || this.engine.isRunning() || this.engine.isContextCompacting())
  }

  turns(): AgentTurn[] {
    return this.engine.getFullConversationTurns()
  }

  applyConfiguration(config: FluxAgentConfig): void {
    this.runtime.applyConfiguration(config)
    this.conversations.updateConfig(config)
  }

  run(prompt: string, input: RunInput = {}): Promise<RunSettlement> {
    if (this.activeRun) throw new Error('This conversation already has a running task')
    if (!this.conversations.isPersistenceHealthy()) {
      throw new Error(this.conversations.getPersistenceHealth().error || 'Conversation persistence is degraded')
    }
    const running = this.execute(prompt, input).finally(() => {
      if (this.activeRun === running) this.activeRun = null
    })
    this.activeRun = running
    return running
  }

  /** Drops the user turn `turnId` and everything after it. Files on disk are not touched. */
  rewind(turnId: string): AgentTurn {
    if (this.isBusy()) throw new Error('This conversation has a running task')
    const turns = this.turns()
    const index = turns.findIndex(turn => turn.id === turnId && turn.role === 'user')
    if (index < 0) throw new Error('The message is no longer in this conversation')
    const retained = turns.slice(0, index)
    const engine = this.engine
    const previous = {
      events: [...this.log.getEvents()],
      generation: this.generation,
      segments: engine.getContextSegments(),
      reservoir: engine.getContextReservoir(),
      compaction: engine.getContextCompactionState(),
    }
    const apply = (history: AgentTurn[], events?: readonly AnyConversationEvent[]) => {
      const id = this.id
      this.normalizer.activate(id, id)
      this.log.activate(id, id)
      if (events) this.log.replay(events)
      else {
        this.generation += 1
        this.log.replay([])
        this.append(this.normalizer.restoreTurns(history))
      }
      this.conversations.replaceCanonicalEvents(this.log.getEvents())
      engine.restoreFromTurns(history, { emitRunState: false, emitRuntimeEvents: false })
    }
    try {
      apply(retained)
      engine.setContextSegments([])
      engine.setContextReservoir([])
      engine.setContextCompactionState(null)
      this.conversations.rewriteCurrentSnapshot()
    } catch (error) {
      this.generation = previous.generation
      apply(turns, previous.events)
      engine.setContextSegments(previous.segments)
      engine.setContextReservoir(previous.reservoir)
      engine.setContextCompactionState(previous.compaction)
      throw error
    }
    return turns[index]!
  }

  steer(text: string): boolean {
    return this.engine.submitSteeringMessage(text, inputId())
  }

  stop(): void {
    this.engine.abort()
  }

  async dispose(): Promise<void> {
    this.disposed ??= (async () => {
      this.engine.abort()
      await this.activeRun?.catch(() => undefined)
      await this.engine.waitUntilIdle().catch(() => undefined)
      this.flushAnswer()
      this.unsubscribe()
      this.conversations.destroy()
      await this.runtime.destroy()
    })()
    return this.disposed
  }

  private async initialize(): Promise<void> {
    await this.engine.initializeGit()
    this.runtime.skillRuntime.reload()
    this.initializeGeekRuntime()
    this.engine.reloadAgents()
  }

  /** Mounts the geek kernel when this session is RED CHAT; standard sessions just sync skills. */
  private initializeGeekRuntime(): void {
    if (this.flavor === 'red') {
      mountGeekRuntime(this.runtime, this.options.workspacePath)
    } else {
      this.engine.setEnabledSkills(this.runtime.skillRuntime.getAll().map(skill => ({
        id: skill.id, name: skill.name, command: skill.command, description: skill.description, systemPrompt: skill.systemPrompt,
      })))
    }
  }

  /**
   * Runs the RED CHAT boot handshake.
   *
   * The animation the user watches during `/new red chat` used to be decorative. It is now the
   * real load: the host injects the handshake directive on top of the already-mounted geek
   * prompt, runs one turn, and requires the model to answer the `OK` token. Only then does the
   * session count as loaded. The two turns (directive + ack) are removed from the journal
   * afterwards so the user's first real message starts a clean conversation.
   */
  async runBootHandshake(): Promise<GeekBootHandshakeResult> {
    const startedAt = Date.now()
    if (this.flavor !== 'red') {
      return { ok: false, loaded: false, reply: '', attempts: 0, error: 'This conversation is not a RED CHAT geek session', durationMs: 0 }
    }
    const surfacePrompt = buildGeekModeSystemPrompt(TERMINAL_SURFACE_PROMPT)
    const baseProfilePrompt = `${surfacePrompt}`.trim()
    const turnsBefore = this.engine.getFullConversationTurns().length
    this.bootCutAfter = turnsBefore
    this.bootCutAt = Date.now()
    this.bootHandshakeActive = true
    let reply = ''
    let attempts = 0
    try {
      for (let attempt = 1; attempt <= HANDSHAKE_ATTEMPTS; attempt += 1) {
        attempts = attempt
        const directive = buildGeekBootHandshakePrompt(attempt)
        this.engine.updateRuntimeConfiguration({
          profileSystemPrompt: `${baseProfilePrompt}\n\n${directive}`.trim(),
        })
        await Promise.race([
          this.execute(directive, {}),
          new Promise<never>((_, reject) => {
            setTimeout(() => reject(new Error('The boot handshake timed out')), HANDSHAKE_TIMEOUT_MS).unref?.()
          }),
        ])
        const turns = this.engine.getFullConversationTurns().slice(turnsBefore)
        const answer = turns
          .filter(turn => turn.role === 'assistant')
          .map(turn => (turn.content ?? '').trim())
          .filter(Boolean)
          .join('\n')
          .slice(0, HANDSHAKE_REPLY_LIMIT)
        if (answer) reply = answer
        if (isBootToken(answer)) {
          return { ok: true, loaded: true, reply: answer, attempts, durationMs: Date.now() - startedAt }
        }
      }
    } catch (error) {
      return {
        ok: false,
        loaded: false,
        reply,
        attempts,
        error: error instanceof Error ? error.message : String(error),
        durationMs: Date.now() - startedAt,
      }
    } finally {
      // Whatever happened, the session must continue with the plain geek prompt and a clean V2 journal.
      this.bootHandshakeActive = false
      this.bootCutAt = this.bootCutAt || Date.now()
      this.engine.updateRuntimeConfiguration({ profileSystemPrompt: baseProfilePrompt })
      this.discardBootTurns()
    }
    const durationMs = Date.now() - startedAt
    if (!reply) {
      return { ok: false, loaded: false, reply, attempts, error: 'The model answered the boot handshake with nothing', durationMs }
    }
    // The prompt landed and the model spoke; only the token format was missed. The session
    // still runs with the geek prompt in context, so it is loaded but not confirmed.
    return {
      ok: false,
      loaded: true,
      reply,
      attempts,
      error: `Expected the ${GEEK_BOOT_OK_TOKEN} boot token, the model answered: ${reply.slice(0, 120)}`,
      durationMs,
    }
  }

  /** Removes the handshake turns from both the engine and the V2 canonical journal. */
  private discardBootTurns(): void {
    const cutAfter = this.bootCutAfter
    const cutAt = this.bootCutAt
    this.bootCutAfter = 0
    this.bootCutAt = 0
    if (cutAt <= 0) return
    try {
      const turns = this.engine.getFullConversationTurns()
      const keep = turns.slice(0, Math.max(0, cutAfter))
      const trailing = turns.slice(cutAfter).filter(turn => turn.timestamp < cutAt)
      const restored = [...keep, ...trailing]
      const id = this.id
      this.generation += 1
      this.normalizer.activate(id, id)
      this.log.activate(id, id)
      this.log.replay([])
      if (restored.length) this.append(this.normalizer.restoreTurns(restored))
      this.conversations.replaceCanonicalEvents(this.log.getEvents())
      this.engine.restoreFromTurns(restored, { emitRunState: false, emitRuntimeEvents: false })
      this.conversations.rewriteCurrentSnapshot()
    } catch {
      // A dirty boot transcript is cosmetic; the session itself is still usable.
    }
  }

  private async restore(): Promise<PersistedConversation> {
    const conversation = await this.conversations.loadCurrentAsync()
    if (!conversation) throw new Error(`Conversation not found in this workspace: ${this.options.conversationId}`)
    const id = conversation.id
    this.normalizer.activate(id, id)
    this.log.activate(id, id)
    if (conversation.canonicalEvents?.length) {
      this.generation = conversation.canonicalEvents.reduce((value, event) => Math.max(value, event.generation ?? 0), 0)
      this.log.replay(conversation.canonicalEvents)
    } else {
      this.generation += 1
      this.log.replay([])
      this.append(this.normalizer.restoreTurns(conversation.turns))
      this.conversations.replaceCanonicalEvents(this.log.getEvents())
    }
    return conversation
  }

  private async execute(prompt: string, input: RunInput): Promise<RunSettlement> {
    const runId = inputId()
    // Boot-handshake turns are kernel plumbing: they must not become the conversation title,
    // not appear in the journal, and not be offered back to the model as real history.
    if (this.bootHandshakeActive) {
      try {
        const turns = await this.engine.run(prompt, { userTurnId: runId })
        if (turns.some(turn => turn.role === 'assistant' && turn.metadata?.interrupted)) return { outcome: 'interrupted' }
        await this.engine.waitUntilIdle()
        return { outcome: 'completed' }
      } catch (caught) {
        return { outcome: isAbort(caught) ? 'interrupted' : 'failed', error: isAbort(caught) ? undefined : (caught instanceof Error ? caught.message : String(caught)) }
      }
    }
    this.publish(this.normalizer.startRun({ runId, objective: prompt }))
    let outcome: ConversationRunOutcome = 'completed'
    let error: string | undefined
    try {
      const turns = await this.engine.run(prompt, {
        userTurnId: runId,
        ...(input.attachments?.length ? { attachments: [...input.attachments] } : {}),
        ...(input.capabilities?.items.length ? { capabilities: input.capabilities } : {}),
      })
      if (turns.some(turn => turn.role === 'assistant' && turn.metadata?.interrupted)) outcome = 'interrupted'
      await this.engine.waitUntilIdle()
    } catch (caught) {
      outcome = isAbort(caught) ? 'interrupted' : 'failed'
      error = outcome === 'failed' ? (caught instanceof Error ? caught.message : String(caught)) : undefined
    }
    const run = this.engine.getWorkExecutionSnapshot().runs.find(item => item.id === runId)
    this.flushAnswer()
    this.publish(this.normalizer.finishRun({
      outcome,
      error,
      run,
      state: {
        ...this.engine.getRunState(),
        phase: outcome === 'failed' ? 'recoverable_error' : 'completed',
        updatedAt: run?.completedAt ?? Date.now(),
      },
      at: run?.completedAt,
    }))
    this.conversations.persist(true)
    return { outcome, error }
  }

  private handleAgentEvent(event: AgentEventType): void {
    const projected = redactComputerAgentEvent(
      event,
      event.type === 'context:segment_created' ? this.engine.getFullConversationTurns() : [],
    )
    if (projected.type === 'stream:delta') {
      if (this.answer && this.answer.turnId !== projected.turnId) this.flushAnswer()
      if (this.answer) this.answer.text += projected.text
      else this.answer = { ...projected }
      this.answerTimer ??= setTimeout(() => this.flushAnswer(), ANSWER_FLUSH_MS)
      return
    }
    this.flushAnswer()
    const committed = this.publish(this.normalizer.normalizeAgent(projected, { at: Date.now() }))
    if (!committed && projected.type === 'turn:complete' && projected.turn.role === 'assistant') return
    this.options.onAgentEvent(projected)
  }

  private flushAnswer(): void {
    clearTimeout(this.answerTimer)
    this.answerTimer = undefined
    const answer = this.answer
    this.answer = undefined
    // Never hand text to the renderer before the V2 journal has accepted it.
    if (answer && this.publish(this.normalizer.normalizeAgent(answer, { at: Date.now() }))) this.options.onAgentEvent(answer)
  }

  private append(inputs: readonly AnyAppendConversationEventInput[]): readonly AnyConversationEvent[] {
    return this.log.appendMany(inputs.map(input => ({ ...input, generation: this.generation })))
  }

  private publish(inputs: readonly AnyAppendConversationEventInput[]): boolean {
    let committed = true
    for (const event of this.append(inputs)) {
      try {
        this.conversations.recordCanonicalEvent(event)
      } catch (error) {
        committed = false
        this.options.onPersistenceError(error instanceof Error ? error : new Error(String(error)))
      }
    }
    return committed
  }
}
