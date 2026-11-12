import { join, resolve } from 'node:path'
import type { AgentEventType } from '@fluxos/agent-runtime/agentEngine'
import type { AgentMode, AgentTurn, ApprovalPolicy, CapabilityProfile, NativeReasoningConfig } from '@fluxos/contracts/agentTypes'
import type { GitIntegrationState } from '@fluxos/contracts/gitTypes'
import { createApiConfigProfile, loadConfig, saveApiConfigProfile, saveConfig, type FluxAgentConfig, type FluxAgentProvider } from '@fluxos/models/config'
import { discoverModelPresets, type ModelDiscoveryResult } from '@fluxos/models/modelDiscovery'
import { normalizeNativeReasoningConfig } from '@fluxos/models/modelRegistry'
import { ConversationRepositoryV2 } from '@fluxos/conversations/conversations/conversationRepositoryV2'
import type { ConversationMeta } from '@fluxos/conversations/conversations/types'
import { configureActiveProfilePaths, defaultActiveProfilePaths } from '@fluxos/platform/profilePaths'
import {
  InstallationProfileRegistry,
  ProfileArchiveImporter,
  ProfileLifecycleCoordinator,
  WorkspaceBindingService,
  type ProfileContext,
  type WorkspaceBindingRecord,
} from '@fluxos/profiles'
import { ConversationSession, type RunSettlement } from './conversationSession'
import { InstanceLeases } from './instanceLease'

export type HostEvent =
  | { type: 'agent'; event: AgentEventType }
  | { type: 'conversation'; reason: 'new' | 'switched'; conversationId: string; title?: string; turns: AgentTurn[] }
  | { type: 'run'; status: 'started' | 'settled'; settlement?: RunSettlement }
  | { type: 'input'; status: 'queued' | 'steering'; text: string }
  | { type: 'persistence'; error: string | null }
  | { type: 'config' }

export type SubmitResult = 'started' | 'steering' | 'queued'

export interface TerminalHostOptions {
  workspacePath: string
  dataRoot?: string
  connectMcp?: boolean
}

export interface ModelConnectionInput {
  provider: FluxAgentProvider
  baseUrl: string
  apiKey: string
  model?: string
}

export interface HostStatus {
  model: string
  provider: string
  mode: AgentMode
  approvalPolicy: ApprovalPolicy
  capabilityProfile: CapabilityProfile
  /** Current advertised model controls; absent when the model declares none. */
  reasoning?: NativeReasoningConfig
  busy: boolean
  contextTokens: number
  contextWindow: number
  git: GitIntegrationState
}

/** Community terminal data lives beside, not inside, the desktop profile registry. */
function terminalDataRoot(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.FLUXAGENT_TUI_DATA_DIR || join(defaultActiveProfilePaths().configRoot, 'terminal'))
}

export function isModelConfigured(config: FluxAgentConfig): boolean {
  return Boolean(config.apiKey && config.baseUrl && config.model)
}

export class TerminalHost {
  private readonly listeners = new Set<(event: HostEvent) => void>()
  private session!: ConversationSession
  private readonly queue: string[] = []
  private disposed = false
  private sessionChange: Promise<void> | null = null

  private constructor(
    readonly workspacePath: string,
    private readonly profile: ProfileContext,
    private readonly binding: WorkspaceBindingRecord,
    private readonly overlayRoot: string,
    private readonly leases: InstanceLeases,
    private configuration: FluxAgentConfig,
    private readonly connectMcp: boolean,
  ) {}

  static async open(options: TerminalHostOptions): Promise<TerminalHost> {
    const workspacePath = resolve(options.workspacePath)
    const dataRoot = resolve(options.dataRoot ?? terminalDataRoot())
    const leases = new InstanceLeases(dataRoot)
    const { sole } = leases.register()
    try {
      const registry = new InstallationProfileRegistry(dataRoot, { deviceRoot: join(dataRoot, 'device') })
      registry.initialize()
      if (sole) {
        await new ProfileArchiveImporter({ registry }).recoverTransactions()
        new ProfileLifecycleCoordinator({ registry }).recoverTransactions()
      }
      const context = registry.activeContext()
      if (sole) new ConversationRepositoryV2(context.storage.conversationsV2Root).recoverInterruptedConversations()
      registry.setState(context.profile.id, 'ready')
      const profile = registry.activeContext()
      configureActiveProfilePaths({
        configRoot: profile.storage.configRoot,
        conversationsRoot: profile.storage.conversationsRoot,
        userSkillsRoot: profile.storage.userSkillsRoot,
        globalMcpSettingsPath: profile.storage.settingsPath,
      })
      const bindings = new WorkspaceBindingService(profile.storage)
      const binding = bindings.ensureBound(workspacePath)
      const host = new TerminalHost(
        workspacePath, profile, binding, bindings.overlayRoot(binding.id), leases,
        await loadConfig(), options.connectMcp ?? true,
      )
      host.session = await host.openSession()
      return host
    } catch (error) {
      leases.releaseAll()
      throw error
    }
  }

  get config(): FluxAgentConfig {
    return this.configuration
  }

  get conversationId(): string {
    return this.session.id
  }

  subscribe(listener: (event: HostEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  status(): HostStatus {
    const engine = this.session.engine
    const runtime = this.session.runtime
    const activeModel = runtime.stateProvider.getActiveModel()
    const activeConfig = runtime.stateProvider.getActiveConfig()
    const reasoning = activeConfig ? normalizeNativeReasoningConfig(
      activeConfig.defaultModel, activeConfig.reasoning, activeConfig.provider, activeConfig.modelCapabilities,
    ) : undefined
    const usage = engine.getContextUsage()
    return {
      model: activeModel?.id ?? this.configuration.model,
      provider: activeModel?.provider ?? this.configuration.provider,
      mode: engine.getMode(),
      approvalPolicy: engine.getApprovalPolicy(),
      capabilityProfile: runtime.toolExecutor.getCapabilityProfile(),
      ...(reasoning ? { reasoning } : {}),
      busy: this.session.isBusy(),
      contextTokens: usage.input ?? usage.total ?? 0,
      contextWindow: activeModel?.contextWindow ?? this.configuration.contextWindow,
      git: engine.getGitState(),
    }
  }

  turns(): AgentTurn[] {
    return this.session.turns()
  }

  submit(prompt: string): SubmitResult {
    if (this.disposed) throw new Error('The terminal session is closed')
    if (this.sessionChange) throw new Error('The conversation is changing; try again when it opens')
    const text = prompt.trim()
    if (!text) throw new Error('Prompt cannot be empty')
    if (!isModelConfigured(this.configuration)) throw new Error('No model is configured')
    if (this.session.isBusy()) {
      if (this.queue.length === 0 && this.session.steer(text)) {
        this.emit({ type: 'input', status: 'steering', text })
        return 'steering'
      }
      this.queue.push(text)
      this.emit({ type: 'input', status: 'queued', text })
      return 'queued'
    }
    this.start(text)
    return 'started'
  }

  respond(requestId: string, response: string): boolean {
    return this.session.engine.submitAskUserResponse(response, requestId)
  }

  /** Denies a permission request and passes the user's reason to the running task. */
  deny(requestId: string, reason?: string): boolean {
    const resolved = this.respond(requestId, 'deny')
    if (resolved && reason?.trim()) this.session.steer(reason.trim())
    return resolved
  }

  stop(): void {
    this.queue.length = 0
    this.session.stop()
  }

  setMode(mode: AgentMode): void {
    if (this.disposed) throw new Error('The terminal session is closed')
    if (this.sessionChange) throw new Error('The conversation is changing; try again when it opens')
    this.session.engine.setMode(mode)
  }

  async listConversations(): Promise<ConversationMeta[]> {
    const items = await this.session.conversations.listAsync()
    return items
      .filter(item => item.turnCount > 0 && !this.leases.isHeldElsewhere(item.id))
      .sort((left, right) => right.updatedAt - left.updatedAt)
  }

  async newConversation(): Promise<void> {
    await this.replaceSession(undefined, 'new')
  }

  async switchConversation(id: string): Promise<void> {
    if (id === this.session.id) return
    await this.replaceSession(id, 'switched')
  }

  async continueLatest(): Promise<boolean> {
    const [latest] = await this.listConversations()
    if (!latest) return false
    await this.switchConversation(latest.id)
    return true
  }

  renameConversation(id: string, title: string): Promise<boolean> {
    return this.session.conversations.renameAsync(id, title, 'custom')
  }

  async deleteConversation(id: string): Promise<boolean> {
    if (id === this.session.id) return false
    this.leases.acquire(id)
    try {
      return await this.session.conversations.deleteAsync(id)
    } finally {
      this.leases.release(id)
    }
  }

  async discoverModels(input: ModelConnectionInput): Promise<ModelDiscoveryResult> {
    const draft = saveApiConfigProfile(this.configuration, createApiConfigProfile({ ...input, model: input.model ?? '' }))
    return discoverModelPresets(draft, { force: true })
  }

  saveModelConnection(input: ModelConnectionInput & { model: string }, preset?: { contextWindow?: number; maxTokens?: number; maxOutputTokens?: number; capabilities?: FluxAgentConfig['modelCapabilities'] }): void {
    const profile = createApiConfigProfile({
      ...input,
      contextWindow: preset?.contextWindow,
      maxTokens: preset?.maxTokens,
      maxOutputTokens: preset?.maxOutputTokens,
      modelCapabilities: preset?.capabilities,
    })
    const firstConnection = !this.configuration.apiConfigs?.length
    const next = saveApiConfigProfile(this.configuration, profile)
    // A terminal agent needs shell commands. The first setup enables them behind
    // per-call approval; later saves keep whatever policy the user has chosen.
    this.configuration = saveConfig(firstConnection
      ? { ...next, approvalPolicy: 'ask', capabilityProfile: 'danger-full-access' }
      : next)
    if (!this.session.isBusy()) this.session.applyConfiguration(this.configuration)
    this.emit({ type: 'config' })
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.queue.length = 0
    try {
      await this.sessionChange?.catch(() => undefined)
      await this.session?.dispose()
    } finally {
      this.leases.releaseAll()
      this.listeners.clear()
    }
  }

  private start(prompt: string): void {
    const session = this.session
    this.emit({ type: 'run', status: 'started' })
    session.run(prompt).then(
      settlement => this.settle(session, settlement),
      error => this.settle(session, { outcome: 'failed', error: error instanceof Error ? error.message : String(error) }),
    )
  }

  private settle(session: ConversationSession, settlement: RunSettlement): void {
    if (this.disposed || session !== this.session) return
    this.emit({ type: 'run', status: 'settled', settlement })
    const next = settlement.outcome === 'interrupted' ? undefined : this.queue.shift()
    if (settlement.outcome === 'interrupted') this.queue.length = 0
    if (next) this.start(next)
  }

  private replaceSession(conversationId: string | undefined, reason: 'new' | 'switched'): Promise<void> {
    if (this.disposed) return Promise.reject(new Error('The terminal session is closed'))
    if (this.sessionChange) return Promise.reject(new Error('A conversation is already opening'))
    if (this.session.isBusy()) return Promise.reject(new Error('A task is still running'))
    const previous = this.session
    const pending = (async () => {
      const next = await this.openSession(conversationId, previous.engine.getMode())
      let meta: ConversationMeta | undefined
      try {
        if (!this.disposed && conversationId) meta = (await next.conversations.listAsync()).find(item => item.id === conversationId)
      } catch (error) {
        try { await next.dispose() } finally { this.leases.release(next.id) }
        throw error
      }
      if (this.disposed) {
        try { await next.dispose() } finally { this.leases.release(next.id) }
        return
      }
      this.session = next
      this.queue.length = 0
      this.emit({ type: 'conversation', reason, conversationId: next.id, title: meta?.title, turns: next.turns() })
      try { await previous.dispose() }
      catch (error) { this.emit({ type: 'persistence', error: error instanceof Error ? error.message : String(error) }) }
      finally { this.leases.release(previous.id) }
    })().finally(() => { if (this.sessionChange === pending) this.sessionChange = null })
    this.sessionChange = pending
    return pending
  }

  private async openSession(conversationId?: string, mode?: AgentMode): Promise<ConversationSession> {
    if (conversationId) this.leases.acquire(conversationId)
    try {
      let opened: ConversationSession | undefined
      const { session } = await ConversationSession.open({
        workspacePath: this.workspacePath,
        config: this.configuration,
        storage: this.profile.storage,
        binding: this.binding,
        overlayRoot: this.overlayRoot,
        conversationId,
        mode,
        connectMcp: this.connectMcp,
        onAgentEvent: event => { if (opened && this.session === opened && !this.disposed) this.emit({ type: 'agent', event }) },
        onPersistenceError: error => { if (opened && this.session === opened && !this.disposed) this.emit({ type: 'persistence', error: error?.message ?? null }) },
      })
      opened = session
      this.leases.acquire(session.id)
      return session
    } catch (error) {
      if (conversationId) this.leases.release(conversationId)
      throw error
    }
  }

  private emit(event: HostEvent): void {
    for (const listener of this.listeners) listener(event)
  }
}
