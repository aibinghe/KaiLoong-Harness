import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path'
import type { AgentEventType } from '@fluxos/agent-runtime/agentEngine'
import type { TaskTreeNode } from '@fluxos/agent-runtime/taskManager'
import type { AgentAttachment, AgentMode, AgentTurn, ApprovalPolicy, CapabilityProfile, NativeReasoningConfig, TaskStatus } from '@fluxos/contracts/agentTypes'
import type { GitIntegrationState } from '@fluxos/contracts/gitTypes'
import type { ModelPreset } from '@fluxos/contracts/modelConfigTypes'
import {
  createApiConfigProfile, getActiveApiConfigProfile, getApiConfigProfiles, loadConfig, saveApiConfigProfile, saveConfig, switchActiveApiConfig,
  type FluxAgentConfig, type FluxAgentProvider,
} from '@fluxos/models/config'
import { discoverModelPresets, type ModelDiscoveryResult } from '@fluxos/models/modelDiscovery'
import { WorkspaceSearch } from '@fluxos/tools/workspaceSearch'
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
  | { type: 'compaction'; status: 'started' | 'completed' | 'unchanged' | 'interrupted' | 'failed'; before?: number; after?: number; window?: number; error?: string }

export type SubmitResult = 'started' | 'steering' | 'queued'

export interface TaskItem {
  id: string
  title: string
  status: TaskStatus
  depth: number
}

export interface ModelChoices {
  models: ModelPreset[]
  connections: Array<{ id: string; name: string; model: string; active: boolean }>
  error?: string
}

interface PendingPrompt {
  text: string
  attachments: AgentAttachment[]
}

const IMAGE_MIMES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }
const FILE_INDEX_TTL_MS = 10_000
const FILE_INDEX_LIMIT = 10_000

/** `@path` and `@"path with spaces"` mentions, each preceded by the start or whitespace. */
export function fileMentions(prompt: string): string[] {
  return [...prompt.matchAll(/(?:^|\s)@(?:"([^"\n]+)"|(\S+))/g)].map(match => match[1] ?? match[2]!)
}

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
  private readonly queue: PendingPrompt[] = []
  private disposed = false
  private sessionChange: Promise<void> | null = null
  private compacting: Promise<void> | null = null
  /** A session-scoped policy (Shift+Tab) that outlives conversation switches but is never saved. */
  private approvalOverride?: ApprovalPolicy
  private fileIndex?: { at: number; files: Promise<string[]> }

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
    this.assertOpen()
    const text = prompt.trim()
    if (!text) throw new Error('Prompt cannot be empty')
    if (!isModelConfigured(this.configuration)) throw new Error('No model is configured')
    const pending = { text, attachments: this.attachmentsFor(text) }
    if (this.compacting || this.session.isBusy()) {
      if (!this.compacting && this.queue.length === 0 && this.session.steer(text)) {
        this.emit({ type: 'input', status: 'steering', text })
        return 'steering'
      }
      this.queue.push(pending)
      this.emit({ type: 'input', status: 'queued', text })
      return 'queued'
    }
    this.start(pending)
    return 'started'
  }

  /** Existing workspace files named by `@` mentions travel with the user turn. */
  private attachmentsFor(prompt: string): AgentAttachment[] {
    const attachments = new Map<string, AgentAttachment>()
    for (const mention of fileMentions(prompt)) {
      const path = resolve(this.workspacePath, mention)
      const inside = relative(this.workspacePath, path)
      if (!inside || inside.startsWith('..') || isAbsolute(inside) || attachments.has(path)) continue
      let size: number
      try {
        const stat = statSync(path)
        if (!stat.isFile()) continue
        size = stat.size
      } catch {
        continue
      }
      const image = IMAGE_MIMES[extname(path).toLowerCase()]
      const id = `mention-${createHash('sha256').update(path).digest('hex').slice(0, 16)}`
      attachments.set(path, { id, type: image ? 'image' : 'file', path, mime: image ?? 'text/plain', filename: basename(path), size })
    }
    return [...attachments.values()]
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
    this.assertOpen()
    this.session.engine.setMode(mode)
  }

  /** Applies to the open and later conversations; `persist` also makes it the saved default. */
  setApprovalPolicy(policy: ApprovalPolicy, persist = false): void {
    this.assertOpen()
    if (persist) {
      this.configuration = saveConfig({ ...this.configuration, approvalPolicy: policy })
      this.approvalOverride = undefined
    } else this.approvalOverride = policy
    this.session.engine.setApprovalPolicy(policy)
    this.emit({ type: 'config' })
  }

  /** Shift+Tab: confirm each → agent approval → plan → confirm each. Full auto is never entered by cycling. */
  cyclePermissionMode(): void {
    const engine = this.session.engine
    if (engine.getMode() === 'plan') {
      this.setMode('vibe')
      this.setApprovalPolicy('ask')
    } else if (engine.getApprovalPolicy() === 'ask') this.setApprovalPolicy('agent')
    else {
      this.setMode('plan')
      this.emit({ type: 'config' })
    }
  }

  usage(): { input: number; output: number } {
    return this.session.engine.getTokenUsage()
  }

  /** Summarizes older turns now. Input submitted meanwhile waits and is sent afterwards. */
  compact(): void {
    this.assertOpen()
    if (this.compacting || this.session.isBusy()) throw new Error('A task is still running')
    const session = this.session
    const before = this.status().contextTokens
    const window = this.status().contextWindow
    const segments = session.engine.getContextSegments().length
    this.emit({ type: 'compaction', status: 'started', before, window })
    const running = session.engine.compactContext().then(() => {
      if (this.disposed || session !== this.session) return
      session.conversations.persist(true)
      const state = session.engine.getContextCompactionState()
      const status = state?.phase === 'interrupted' ? 'interrupted'
        : session.engine.getContextSegments().length === segments ? 'unchanged' : 'completed'
      this.emit({ type: 'compaction', status, before, after: this.status().contextTokens, window })
    }, error => {
      if (this.disposed || session !== this.session) return
      this.emit({ type: 'compaction', status: 'failed', before, window, error: error instanceof Error ? error.message : String(error) })
    }).finally(() => {
      if (this.compacting === running) this.compacting = null
      if (this.disposed || session !== this.session) return
      const next = this.queue.shift()
      if (next) this.start(next)
    })
    this.compacting = running
  }

  async modelChoices(): Promise<ModelChoices> {
    const discovery = await discoverModelPresets(this.configuration)
    const active = this.configuration.activeApiConfigId
    return {
      models: discovery.models.filter(model => model.model?.trim()),
      connections: getApiConfigProfiles(this.configuration).map(profile => ({ id: profile.id, name: profile.name, model: profile.model, active: profile.id === active })),
      ...(discovery.error ? { error: discovery.error } : {}),
    }
  }

  /** Switches the active connection's model; preset metadata replaces the previous model's limits. */
  selectModel(model: string, preset?: ModelPreset): void {
    this.assertIdle()
    const active = getActiveApiConfigProfile(this.configuration)
    if (!active) throw new Error('No model connection is configured')
    const profile = createApiConfigProfile({
      ...active,
      model,
      ...(preset ? {
        contextWindow: preset.contextWindow,
        maxTokens: preset.maxTokens,
        maxOutputTokens: preset.maxOutputTokens,
        modelCapabilities: {
          ...preset.capabilities,
          // Discovery describes the model; the connection keeps its chosen wire protocol.
          ...(active.modelCapabilities?.supportedEndpoints?.length ? { supportedEndpoints: [...active.modelCapabilities.supportedEndpoints] } : {}),
        },
        modelMetadataSources: preset.metadataSources,
        reasoning: preset.reasoning,
      } : {}),
    })
    this.commitConfiguration(saveApiConfigProfile(this.configuration, profile))
  }

  switchConnection(id: string): void {
    this.assertIdle()
    this.commitConfiguration(switchActiveApiConfig(this.configuration, id))
  }

  /** The current work run's tasks, depth-first in display order. */
  tasks(): TaskItem[] {
    const engine = this.session.engine
    const manager = engine.getTaskManager()
    const runId = engine.getWorkExecutionSnapshot().currentRunId
    const scoped = runId ? new Set(manager.getTasksForWorkRun(runId).map(task => task.id)) : null
    const items: TaskItem[] = []
    const walk = (nodes: readonly TaskTreeNode[], depth: number) => {
      for (const node of [...nodes].sort((left, right) => left.order - right.order)) {
        const included = !scoped || scoped.has(node.id)
        if (included) items.push({ id: node.id, title: node.title, status: node.status, depth })
        walk(node.children, included ? depth + 1 : depth)
      }
    }
    walk(manager.getFullTree(), 0)
    return items
  }

  /** Workspace-relative files that ripgrep would search, refreshed at most every few seconds. */
  listFiles(): Promise<string[]> {
    const now = Date.now()
    if (!this.fileIndex || now - this.fileIndex.at > FILE_INDEX_TTL_MS) {
      this.fileIndex = { at: now, files: this.indexFiles() }
    }
    return this.fileIndex.files
  }

  private async indexFiles(): Promise<string[]> {
    const search = new WorkspaceSearch()
    const files: string[] = []
    let cursor: string | undefined
    do {
      const page = await search.files('**/*', this.workspacePath, cursor ? { cursor, limit: 500 } : { limit: 500 })
      if (!page.success || !page.data) break
      for (const path of page.data.matches) files.push(relative(this.workspacePath, path))
      cursor = page.data.nextCursor
    } while (cursor && files.length < FILE_INDEX_LIMIT)
    return files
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
    if (!this.session.isBusy()) this.applyConfiguration(this.session)
    this.emit({ type: 'config' })
  }

  private commitConfiguration(config: FluxAgentConfig): void {
    this.configuration = saveConfig(config)
    this.applyConfiguration(this.session)
    this.emit({ type: 'config' })
  }

  private applyConfiguration(session: ConversationSession): void {
    session.applyConfiguration(this.configuration)
    if (this.approvalOverride) session.engine.setApprovalPolicy(this.approvalOverride)
  }

  private assertOpen(): void {
    if (this.disposed) throw new Error('The terminal session is closed')
    if (this.sessionChange) throw new Error('The conversation is changing; try again when it opens')
  }

  private assertIdle(): void {
    this.assertOpen()
    if (this.compacting || this.session.isBusy()) throw new Error('A task is still running')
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

  private start(prompt: PendingPrompt): void {
    const session = this.session
    this.emit({ type: 'run', status: 'started' })
    session.run(prompt.text, prompt.attachments).then(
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
      if (this.approvalOverride) session.engine.setApprovalPolicy(this.approvalOverride)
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
