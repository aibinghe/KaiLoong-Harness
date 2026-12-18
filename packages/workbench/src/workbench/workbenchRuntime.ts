import { basename, join } from 'node:path'
import type { AgentEventType } from '@kailoongos/agent-runtime/agentEngine'
import type { AgentRuntime } from '@kailoongos/agent-runtime/runtime/agentRuntime'
import type { AgentAttachment, AgentCapabilitySelection, AgentMode, ApprovalPolicy } from '@kailoongos/contracts/agentTypes'
import type { PluginPermission } from '@kailoongos/contracts/pluginTypes'
import type { WorkStepControlAction } from '@kailoongos/contracts/workExecutionTypes'
import type { ConversationCatalog, ConversationManager, ConversationMeta } from '@kailoongos/conversations/conversations/index'
import type { AnyConversationEvent } from '@kailoongos/conversations/events/index'
import type { McpClient } from '@kailoongos/extensions/mcp/client'
import type { PluginService } from '@kailoongos/extensions/plugins/pluginService'
import type { FluxAgentConfig } from '@kailoongos/models/config'
import { ensureProfileStorageLayout, type ProfileStorageLayout, type WorkspaceBindingRecord, type WorkspaceBindingService } from '@kailoongos/profiles'
import type { GitDiffScope } from '@kailoongos/tools/gitService'
import type { ArtifactService, ArtifactSource } from '../artifacts/artifactService'
import type { ProjectService } from '../projects/projectService'
import { executeWorkbenchCommand, listRuntimeWorkbenchCommands } from './commands'
import {
  WorkbenchUnavailableError, applyPendingConfigurationToSlot, conversationConfigurationBusy,
  createConversationSlot, deleteConversationById, disposeConversationSlot, disposeWorkbenchResources,
  ensureOrLoadConversationSlot, initializeAdmittedNewSlot, initializeConversationSlot,
  listMergedConversationCatalog, readWorkspaceTaskHistory, recordDraftOnConversations,
  registerInstanceLease, releaseInstanceLease, renameConversationById, syncConversationCatalogSlot,
  syncSkillsToEngine, type WorkbenchConversationRuntime,
} from './conversationSlotFactory'
import { resendConversationFromTurn } from './historyRewriteRunner'
import {
  getMcpServerSummaries, reconnectMcpServer, resolveCapabilitySelection,
  trustProjectMcpBundle, trustedProjectMcpDigest, type ExecutionTrustContext,
} from './mcpExecutionTrust'
import {
  createStreamTraceState, handleConversationAgentEvent, publishConversationEventsWithTrace,
  restorePersistedQueueOnSlot, startConversationPromptRun, startNextQueuedPromptIfIdle, submitConversationPrompt,
} from './promptRunCoordinator'
import { SettingsController } from './settingsReconciliation'
import {
  MemoryMaintenanceScheduler, buildNavigationSnapshot, buildWorkbenchSnapshot, computeRuntimeStatus,
  createWorkbenchStorageResources, forgetWorkbenchMemory, getPendingInteractionRequests,
  listFilteredMemories, reloadAllSlotsSkills, rememberWorkbenchMemory, updateWorkbenchMemory,
} from './snapshotBuilder'
import { controlChildSessionOnSlot, readChildSessionFromSlot, readSubAgentDetail } from './subAgentProjection'
import type {
  WorkbenchCommandDefinition, WorkbenchCommandId, WorkbenchCommandResult, WorkbenchConversationResult,
  WorkbenchDraftSnapshot, WorkbenchEvent, WorkbenchGitActionResult, WorkbenchGitDiffResult,
  WorkbenchInteractiveRequest, WorkbenchMemoryCreateInput, WorkbenchMemoryFilters, WorkbenchMemorySnapshot,
  WorkbenchMemoryUpdateInput, WorkbenchModelReasoningUpdate, WorkbenchResendOptions, WorkbenchSettingsSaveResult, WorkbenchSettingsSnapshot,
  WorkbenchSettingsUpdate, WorkbenchSnapshot, WorkbenchSubAgentActionResult, WorkbenchSubAgentDetail, WorkbenchSubmitResult,
} from './types'

export interface CreateWorkbenchRuntimeOptions {
  workspacePath: string
  config: FluxAgentConfig
  persistConfig?: (config: FluxAgentConfig) => FluxAgentConfig
  storagePath?: string
  runtimeStoragePath?: string
  profileStorage?: ProfileStorageLayout
  workspaceBindingService?: WorkspaceBindingService
  connectMcp?: boolean
  registerSystemPlugins?: (client: McpClient, context: { conversationId: string; ownerConversationId?: string; workspaceOverlayRoot?: string }) => void | (() => void)
  conversationPrefix?: string
  surfaceSystemPrompt?: string
  workspaceName?: string
  workspaceTools?: { allowed: string[]; register(runtime: AgentRuntime): void }
}

export type WorkbenchEventListener = (event: WorkbenchEvent) => void

export class WorkbenchRuntime {
  readonly projects: ProjectService
  readonly artifacts: ArtifactService
  readonly plugins: PluginService
  readonly workspaceBinding?: WorkspaceBindingRecord
  readonly runtimeStoragePath?: string
  readonly workspaceOverlayRoot?: string

  private readonly listeners = new Set<WorkbenchEventListener>()
  private readonly streamTrace = createStreamTraceState()
  private readonly resources: ReturnType<typeof createWorkbenchStorageResources>
  private readonly conversationCatalog: ConversationCatalog
  private readonly memoryScheduler: MemoryMaintenanceScheduler
  private readonly settingsController: SettingsController
  private readonly conversationRuntimes = new Map<string, WorkbenchConversationRuntime>()
  private readonly conversationRuntimeLoads = new Map<string, Promise<WorkbenchConversationRuntime>>()
  private readonly deletingConversations = new Set<string>()
  private activeConversationId = ''
  private platformInitialized = false
  private readonly instanceLeasePaths: string[] = []
  private destroyed = false
  private destroyPromise: Promise<void> | null = null

  constructor(private readonly options: CreateWorkbenchRuntimeOptions) {
    if (options.profileStorage) ensureProfileStorageLayout(options.profileStorage)
    registerInstanceLease(options.profileStorage, this.instanceLeasePaths)
    try {
      const resources = createWorkbenchStorageResources(
        { ...options, hasWorkspaceTools: Boolean(options.workspaceTools) },
        () => this.emitSnapshot(),
      )
      this.resources = resources
      this.workspaceBinding = resources.workspaceBinding
      this.workspaceOverlayRoot = resources.workspaceOverlayRoot
      this.runtimeStoragePath = resources.runtimeStoragePath
      this.projects = resources.projects
      this.artifacts = resources.artifacts
      this.plugins = resources.plugins
      this.conversationCatalog = resources.conversationCatalog
      this.memoryScheduler = new MemoryMaintenanceScheduler(resources.memoryHistory, {
        isDestroyed: () => this.destroyed,
        getActiveSlot: () => this.activeConversationRuntime,
        getSlots: () => this.conversationRuntimes,
      })
      this.settingsController = new SettingsController(options, {
        getConfig: () => this.options.config,
        setConfig: next => { this.options.config = next },
        persistConfig: options.persistConfig,
        isDestroyed: () => this.destroyed,
        getActiveSlot: () => this.activeConversationRuntime,
        getTrustContext: () => this.trustContext,
        plugins: this.plugins,
        hasWorkspaceTools: Boolean(options.workspaceTools),
        abortMemoryMaintenance: () => this.memoryScheduler.abort(),
        startNextQueuedPromptIfIdle: slot => this.startNextQueuedPromptIfIdle(slot),
        getSnapshot: () => this.getSnapshot(),
        emit: event => this.emit(event),
      })
      const initial = this.createConversationRuntime(undefined, resources.workspaceName)
      this.conversationRuntimes.set(initial.id, initial)
      this.activeConversationId = initial.id
    } catch (error) {
      releaseInstanceLease(this.instanceLeasePaths)
      throw error
    }
  }

  subscribe(listener: WorkbenchEventListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  registerSystemPlugins(registrar: NonNullable<CreateWorkbenchRuntimeOptions['registerSystemPlugins']>): void {
    for (const slot of this.conversationRuntimes.values()) {
      registrar(slot.runtime.mcpClient, { conversationId: slot.id, workspaceOverlayRoot: this.workspaceOverlayRoot })
    }
  }

  get runtime(): AgentRuntime { return this.activeConversationRuntime.runtime }
  get conversations(): ConversationManager { return this.activeConversationRuntime.conversations }
  get workspacePath(): string { return this.options.workspacePath }
  get attachmentRoot(): string { return join(this.workspaceOverlayRoot ?? join(this.options.workspacePath, '.fluxagent'), 'attachments') }

  private get activeConversationRuntime(): WorkbenchConversationRuntime {
    const runtime = this.conversationRuntimes.get(this.activeConversationId)
    if (!runtime) throw new Error('Active conversation runtime is unavailable')
    return runtime
  }

  private get trustContext(): ExecutionTrustContext {
    return {
      workspacePath: this.options.workspacePath, workspaceBinding: this.workspaceBinding,
      workspaceBindingService: this.resources.workspaceBindingService, slots: [...this.conversationRuntimes.values()],
    }
  }

  private syncConversationCatalogFromRuntimes(): void {
    for (const slot of this.conversationRuntimes.values()) syncConversationCatalogSlot(this.conversationCatalog, slot)
  }

  private listConversationCatalog(): ConversationMeta[] {
    return listMergedConversationCatalog({
      catalog: this.conversationCatalog, conversationRepositoryV2: this.resources.conversationRepositoryV2,
      workspaceBindingService: this.resources.workspaceBindingService, workspacePath: this.options.workspacePath,
    })
  }

  async readProjectTaskHistory() {
    this.assertAvailable()
    this.syncConversationCatalogFromRuntimes()
    return readWorkspaceTaskHistory({
      catalog: this.listConversationCatalog(), workspacePath: this.options.workspacePath,
      conversationRuntimes: this.conversationRuntimes, conversationRepositoryV2: this.resources.conversationRepositoryV2,
      conversationsRoot: this.resources.conversationsRoot,
    })
  }

  getNavigationSnapshot(): Pick<WorkbenchSnapshot, 'conversations' | 'conversationCatalog' | 'conversationRuntimes'> & { workspace: { path: string } } {
    this.syncConversationCatalogFromRuntimes()
    return buildNavigationSnapshot({
      workspacePath: this.options.workspacePath,
      conversationCatalog: this.listConversationCatalog(),
      conversationRuntimes: this.conversationRuntimes.values(),
    })
  }

  hasConversationRuntime(id: string): boolean { return this.conversationRuntimes.has(id) }
  getPendingInteractionRequests(): WorkbenchInteractiveRequest[] { return getPendingInteractionRequests(this.runtime.engine) }

  getSnapshot(): WorkbenchSnapshot {
    return buildWorkbenchSnapshot({
      workspacePath: this.options.workspacePath, workspaceName: this.options.workspaceName,
      config: this.options.config, activeSlot: this.activeConversationRuntime,
      navigation: this.getNavigationSnapshot(), projects: this.projects, artifacts: this.artifacts, plugins: this.plugins,
    })
  }

  async readChildSession(conversationId: string, agentId: string, cursor?: number) {
    return readChildSessionFromSlot(await this.ensureConversationRuntime(conversationId), conversationId, agentId, cursor)
  }

  async controlChildSession(input: { conversationId: string; agentId: string; action: 'message' | 'followup' | 'interrupt' | 'close' | 'respond'; message?: string; requestId?: string }) {
    return controlChildSessionOnSlot(await this.ensureConversationRuntime(input.conversationId), input, () => this.emitSnapshot())
  }

  readSubAgent(taskId: string, offset?: number, limit?: number): WorkbenchSubAgentDetail {
    this.assertAvailable()
    return readSubAgentDetail(this.runtime, taskId, offset, limit)
  }

  async stopSubAgent(taskId: string): Promise<WorkbenchSubAgentActionResult> {
    this.assertAvailable()
    const task = await this.runtime.engine.stopSubAgentTask(taskId)
    this.emitSnapshot()
    return { taskId: task.id, snapshot: this.getSnapshot() }
  }

  retrySubAgent(taskId: string): WorkbenchSubAgentActionResult {
    this.assertAvailable()
    const task = this.runtime.engine.retrySubAgentTask(taskId)
    this.emitSnapshot()
    return { taskId: task.id, snapshot: this.getSnapshot() }
  }

  submitPrompt(
    prompt: string,
    attachments?: AgentAttachment[],
    capabilities?: AgentCapabilitySelection,
    runOptions: { approvalPolicy?: ApprovalPolicy; forceQueue?: boolean; allowSteering?: boolean; requireSteering?: boolean; slot?: WorkbenchConversationRuntime } = {},
  ): WorkbenchSubmitResult {
    this.assertAvailable()
    return submitConversationPrompt({
      prompt, attachments, capabilities, runOptions,
      activeSlot: this.activeConversationRuntime, config: this.options.config,
      getMcpSummaries: slot => getMcpServerSummaries({ slot, plugins: this.plugins, trustContext: this.trustContext }),
      publishEvents: (slot, events) => this.publishConversationEvents(slot, events),
      startNextQueuedPrompt: slot => this.startNextQueuedPromptIfIdle(slot),
      startPrompt: (...args) => this.startPrompt(...args),
    })
  }

  async submitPromptToConversation(
    conversationId: string, prompt: string, attachments?: AgentAttachment[],
    capabilities?: AgentCapabilitySelection, mode: 'turn' | 'queue' | 'steer' = 'turn',
  ): Promise<WorkbenchSubmitResult> {
    const slot = await this.ensureConversationRuntime(conversationId)
    return this.submitPrompt(prompt, attachments, capabilities, {
      slot, forceQueue: mode !== 'steer', allowSteering: mode === 'steer', requireSteering: mode === 'steer',
    })
  }

  async resendFromTurn(turnId: string, prompt: string, options?: WorkbenchResendOptions): Promise<WorkbenchSubmitResult>
  async resendFromTurn(turnId: string, prompt: string, attachments: AgentAttachment[] | undefined, options?: WorkbenchResendOptions): Promise<WorkbenchSubmitResult>
  async resendFromTurn(
    turnId: string, prompt: string,
    attachmentsOrOptions?: AgentAttachment[] | WorkbenchResendOptions,
    maybeOptions?: WorkbenchResendOptions,
  ): Promise<WorkbenchSubmitResult> {
    this.assertAvailable()
    const slot = this.activeConversationRuntime
    return resendConversationFromTurn({
      slot, turnId, prompt,
      explicitAttachments: Array.isArray(attachmentsOrOptions) ? attachmentsOrOptions : undefined,
      options: Array.isArray(attachmentsOrOptions) ? maybeOptions : (attachmentsOrOptions ?? maybeOptions),
      config: this.options.config, isDestroyed: () => this.destroyed,
      resolveCapabilities: selection => resolveCapabilitySelection(
        selection, slot, getMcpServerSummaries({ slot, plugins: this.plugins, trustContext: this.trustContext }),
      ),
      emitSnapshot: () => this.emitSnapshot(), startPrompt: (...args) => this.startPrompt(...args),
    })
  }

  stop(): boolean { return this.stopConversation(this.activeConversationId) }
  pause(): boolean { return this.runtime.engine.pause() }
  pauseConversation(id: string): boolean { return this.conversationRuntimes.get(id)?.runtime.engine.pause() ?? false }
  resume(): boolean { return this.resumeConversation(this.activeConversationId) }

  stopConversation(id: string): boolean {
    const slot = this.conversationRuntimes.get(id)
    if (!slot || (!slot.runtime.engine.isRunning() && !slot.runtime.engine.isContextCompacting())) return false
    slot.runtime.engine.abort()
    return true
  }

  resumeConversation(id: string): boolean {
    const slot = this.conversationRuntimes.get(id)
    if (!slot) return false
    if (slot.runtime.engine.getRunControlSnapshot().paused) applyPendingConfigurationToSlot(slot)
    return slot.runtime.engine.resume()
  }

  controlWorkStep(taskId: string, action: WorkStepControlAction) {
    this.assertAvailable()
    const task = this.runtime.engine.getTaskManager().getTask(taskId)
    if (!this.runtime.engine.controlWorkStep(taskId, action)) throw new Error(`Work step not found: ${taskId}`)
    if (action === 'retry' && task) {
      this.submitPrompt(`重试并完成工作步骤「${task.title}」。先检查上次失败的证据，修正原因后重新验收；不要把单次工具失败当作步骤最终失败。`)
    }
    return this.publishAndReturnSnapshot(snapshot => ({ taskId, action, snapshot }))
  }

  resolveRequest(requestId: string, response: string): boolean {
    this.assertAvailable()
    return this.runtime.engine.submitAskUserResponse(response, requestId)
  }

  async resolveRequestForConversation(conversationId: string, requestId: string, response: string): Promise<boolean> {
    this.assertAvailable()
    return (await this.ensureConversationRuntime(conversationId)).runtime.engine.submitAskUserResponse(response, requestId)
  }

  setMode(mode: AgentMode): WorkbenchSnapshot {
    this.assertAvailable()
    const slot = this.activeConversationRuntime
    slot.pendingMode = mode
    if (!conversationConfigurationBusy(slot)) applyPendingConfigurationToSlot(slot)
    return this.publishAndReturnSnapshot(snapshot => snapshot)
  }

  getSettings(forceModels = false): Promise<WorkbenchSettingsSnapshot> {
    this.assertAvailable()
    return this.settingsController.getSettings(forceModels)
  }

  previewSettingsModels(update: WorkbenchSettingsUpdate): Promise<WorkbenchSettingsSnapshot> {
    this.assertAvailable()
    return this.settingsController.previewSettingsModels(update)
  }

  get configuration(): FluxAgentConfig {
    return this.options.config
  }

  saveSettings(update: WorkbenchSettingsUpdate | WorkbenchModelReasoningUpdate): Promise<WorkbenchSettingsSaveResult> {
    this.assertAvailable()
    return this.settingsController.saveSettings(update)
  }

  async initializePlatform(): Promise<void> {
    await Promise.all([
      this.conversationCatalog.initialize(),
      ...[...this.conversationRuntimes.values()].map(runtime => this.initializeConversationRuntime(runtime)),
    ])
    this.platformInitialized = true
    this.memoryScheduler.schedule(30_000)
    this.syncConversationCatalogFromRuntimes()
    for (const slot of this.conversationRuntimes.values()) this.startNextQueuedPromptIfIdle(slot)
    if (this.settingsController.hasPendingModelReconciliation && this.options.connectMcp === true) {
      this.settingsController.scheduleRefresh()
    }
    this.emitSnapshot()
  }

  listPlugins() { return this.plugins.list() }
  inspectPlugin(path: string) { return this.plugins.inspectDirectory(path) }

  async installPlugin(path: string, approvedPermissions: PluginPermission[]) {
    const snapshot = await this.plugins.installFromDirectory(path, approvedPermissions)
    this.emitSnapshot()
    return snapshot
  }

  async setPluginEnabled(id: string, enabled: boolean) {
    const snapshot = await this.plugins.setEnabled(id, enabled)
    this.reloadAllSlotPluginCapabilities()
    return snapshot
  }

  async uninstallPlugin(id: string) {
    const snapshot = await this.plugins.uninstall(id)
    this.reloadAllSlotPluginCapabilities()
    return snapshot
  }

  private reloadAllSlotPluginCapabilities(): void {
    for (const slot of this.conversationRuntimes.values()) {
      slot.runtime.skillRuntime.reload()
      slot.runtime.engine.reloadAgents()
      syncSkillsToEngine(slot)
    }
    this.emitSnapshot()
  }

  async newConversation(): Promise<WorkbenchConversationResult> {
    this.assertAvailable()
    this.conversations.persist(true)
    const runtime = await this.initializeNewConversationRuntime(this.activeConversationRuntime.pendingMode ?? this.runtime.engine.getMode())
    this.assertAvailable()
    this.activeConversationId = runtime.id
    return this.publishAndReturnSnapshot(snapshot => ({ id: runtime.id, snapshot }))
  }

  private initializeNewConversationRuntime(mode?: AgentMode): Promise<WorkbenchConversationRuntime> {
    return initializeAdmittedNewSlot({
      slot: this.createConversationRuntime(undefined, undefined, mode),
      assertAvailable: () => this.assertAvailable(), isPlatformInitialized: () => this.platformInitialized,
      initializeSlot: target => this.initializeConversationRuntime(target),
      destroySlot: target => this.destroyConversationRuntime(target),
      conversationRuntimes: this.conversationRuntimes, conversationRuntimeLoads: this.conversationRuntimeLoads,
    })
  }

  async switchConversation(id: string, options: { startQueuedPrompt?: boolean; publishSnapshot?: boolean } = {}): Promise<WorkbenchConversationResult> {
    this.assertAvailable()
    const previousSlot = id !== this.activeConversationId ? this.conversationRuntimes.get(this.activeConversationId) : undefined
    if (previousSlot) {
      previousSlot.conversations.persist(true)
    }
    const runtime = await this.ensureConversationRuntime(id)
    this.activeConversationId = id
    if (options.startQueuedPrompt !== false) this.startNextQueuedPromptIfIdle(runtime)
    const snapshot = this.getSnapshot()
    if (options.publishSnapshot !== false) this.emit({ type: 'snapshot', snapshot })
    return { id, snapshot }
  }

  private ensureConversationRuntime(id: string): Promise<WorkbenchConversationRuntime> {
    return ensureOrLoadConversationSlot({
      id, assertAvailable: () => this.assertAvailable(), deletingConversations: this.deletingConversations,
      conversationRuntimeLoads: this.conversationRuntimeLoads, conversationRuntimes: this.conversationRuntimes,
      createSlot: targetId => this.createConversationRuntime(targetId),
      restorePersistedQueue: target => this.restorePersistedQueue(target),
      isPlatformInitialized: () => this.platformInitialized,
      initializeSlot: target => this.initializeConversationRuntime(target),
      destroySlot: target => this.destroyConversationRuntime(target),
      catalog: this.conversationCatalog,
    })
  }

  deleteConversation(id: string): Promise<boolean> {
    return deleteConversationById({
      id, assertAvailable: () => this.assertAvailable(), deletingConversations: this.deletingConversations,
      conversationRuntimeLoads: this.conversationRuntimeLoads, conversationRuntimes: this.conversationRuntimes,
      getActiveId: () => this.activeConversationId, setActiveId: nextId => { this.activeConversationId = nextId },
      getStatus: target => computeRuntimeStatus(target), initializeNewSlot: () => this.initializeNewConversationRuntime(),
      destroySlot: target => this.destroyConversationRuntime(target),
      conversationRepositoryV2: this.resources.conversationRepositoryV2, conversationsRoot: this.resources.conversationsRoot,
      catalog: this.conversationCatalog, emitSnapshot: () => this.emitSnapshot(),
    })
  }

  renameConversation(id: string, title: string, source: 'custom' | 'generated' = 'custom'): Promise<boolean> {
    this.assertAvailable()
    return renameConversationById({
      id, title, source, catalog: this.conversationCatalog, conversationRuntimes: this.conversationRuntimes,
      conversationRepositoryV2: this.resources.conversationRepositoryV2, conversationsRoot: this.resources.conversationsRoot,
      emitSnapshot: () => this.emitSnapshot(),
    })
  }

  recordDraft(draft: WorkbenchDraftSnapshot | string): boolean { return recordDraftOnConversations(this.conversations, draft) }
  listCommands(): WorkbenchCommandDefinition[] { return listRuntimeWorkbenchCommands(this.plugins, Boolean(this.options.workspaceTools)) }

  executeCommand(command: WorkbenchCommandId): Promise<WorkbenchCommandResult> {
    return executeWorkbenchCommand(command, {
      hasWorkspaceTools: Boolean(this.options.workspaceTools), plugins: this.plugins, activeConversationId: this.activeConversationId,
      setMode: mode => this.setMode(mode), pause: () => this.pause(), resume: () => this.resume(), stop: () => this.stop(),
      getSnapshot: () => this.getSnapshot(), compactContext: () => this.compactContext(), refreshGit: () => this.refreshGit(),
      newConversation: () => this.newConversation(), retryPersistence: () => this.retryPersistence(),
      exportRecoveryBundle: () => this.exportRecoveryBundle(),
    })
  }

  async compactContext(): Promise<void> {
    this.assertIdle('compact context')
    const slot = this.activeConversationRuntime
    try { await slot.runtime.engine.compactContext() } finally { this.startNextQueuedPromptIfIdle(slot); this.emitSnapshot() }
  }

  async refreshGit(): Promise<void> {
    this.assertAvailable()
    await this.runtime.engine.initializeGit(true)
    this.emitSnapshot()
  }

  private async runGitAction(actionLabel: string, perform: () => Promise<WorkbenchGitActionResult['result']>): Promise<WorkbenchGitActionResult> {
    this.assertIdle(actionLabel)
    const result = await perform()
    this.emitSnapshot()
    return { result, snapshot: this.getSnapshot() }
  }

  stageGit(paths: string[]): Promise<WorkbenchGitActionResult> { return this.runGitAction('stage Git paths', () => this.runtime.engine.stageGitPaths(paths)) }
  unstageGit(paths: string[]): Promise<WorkbenchGitActionResult> { return this.runGitAction('unstage Git paths', () => this.runtime.engine.unstageGitPaths(paths)) }
  commitGit(message: string, paths?: string[]): Promise<WorkbenchGitActionResult> { return this.runGitAction('create a Git commit', () => this.runtime.engine.commitGit(message, paths)) }
  createGitBranch(name: string, startPoint?: string): Promise<WorkbenchGitActionResult> { return this.runGitAction('create a Git branch', () => this.runtime.engine.createGitBranch(name, startPoint)) }
  switchGitBranch(name: string): Promise<WorkbenchGitActionResult> { return this.runGitAction('switch Git branch', () => this.runtime.engine.switchGitBranch(name)) }
  restoreGit(paths: string[], source = 'HEAD'): Promise<WorkbenchGitActionResult> { return this.runGitAction('restore Git paths', () => this.runtime.engine.restoreGitPaths(paths, source)) }
  pushGit(remote?: string, branch?: string, setUpstream = false): Promise<WorkbenchGitActionResult> { return this.runGitAction('push Git changes', () => this.runtime.engine.pushGit({ remote, branch, setUpstream })) }

  async readGitDiff(path?: string, scope: GitDiffScope = 'working'): Promise<WorkbenchGitDiffResult> {
    this.assertAvailable()
    return { path, scope, result: await this.runtime.engine.readGitDiff(path, scope) }
  }

  listProjects() { return this.projects.list() }
  getProject(id: string) { return this.projects.get(id) }
  addProject(path: string, name?: string) { const s = this.projects.add(path, { name, conversationId: this.conversations.getCurrentId() }); this.emitSnapshot(); return s }
  updateProject(id: string, patch: { name?: string; pinned?: boolean; tags?: string[] }) { const s = this.projects.update(id, patch); this.emitSnapshot(); return s }
  removeProject(id: string) { const s = this.projects.remove(id); this.emitSnapshot(); return s }

  listArtifacts() { return this.artifacts.list(this.options.workspacePath) }
  getArtifact(id: string) { return this.artifacts.get(id) }

  registerArtifact(path: string, source: ArtifactSource, options: { name?: string; mime?: string; taskId?: string; conversationId?: string; metadata?: Record<string, string | number | boolean> } = {}) {
    const { conversationId, ...artifactOptions } = options
    const artifact = this.artifacts.register({ path, workspacePath: this.options.workspacePath, source, conversationId: conversationId || this.conversations.getCurrentId(), ...artifactOptions })
    this.emitSnapshot()
    return artifact
  }

  removeArtifact(id: string) { this.artifacts.remove(id); this.emitSnapshot(); return this.artifacts.list(this.options.workspacePath) }
  listMemories(filters: WorkbenchMemoryFilters = {}, forceReload = false): Promise<WorkbenchMemorySnapshot> { this.assertAvailable(); return listFilteredMemories(this.runtime, this.options.workspacePath, filters, forceReload) }
  rememberMemory(input: WorkbenchMemoryCreateInput): Promise<WorkbenchMemorySnapshot> { this.assertAvailable(); return rememberWorkbenchMemory(this.runtime, this.options.workspacePath, this.conversations.getCurrentId(), input) }
  updateMemory(id: string, update: WorkbenchMemoryUpdateInput): Promise<WorkbenchMemorySnapshot> { this.assertAvailable(); return updateWorkbenchMemory(this.runtime, this.options.workspacePath, id, update) }
  forgetMemory(id: string, reason?: string): Promise<WorkbenchMemorySnapshot> { this.assertAvailable(); return forgetWorkbenchMemory(this.runtime, this.options.workspacePath, id, reason) }

  retryPersistence() {
    const health = this.conversations.retryPersistence()
    if (health.status === 'healthy') this.startNextQueuedPromptIfIdle(this.activeConversationRuntime)
    this.emit({ type: 'persistence', health })
    this.emitSnapshot()
    return health
  }

  exportRecoveryBundle(requestedPath?: string): string { return this.conversations.exportRecoveryBundle(requestedPath) }
  reloadSkills(): WorkbenchSnapshot { this.assertIdle('reload skills'); reloadAllSlotsSkills(this.conversationRuntimes.values()); return this.publishAndReturnSnapshot(s => s) }
  activateSkill(skillId: string): WorkbenchSnapshot { this.assertIdle('activate a skill'); if (!this.runtime.skillRuntime.activate(skillId, this.runtime.engine)) throw new Error(`Skill not found: ${skillId}`); return this.publishAndReturnSnapshot(s => s) }
  deactivateSkill(): WorkbenchSnapshot { this.assertIdle('deactivate skills'); this.runtime.skillRuntime.deactivate(this.runtime.engine); return this.publishAndReturnSnapshot(s => s) }

  trustProjectMcp(digest: string): Promise<WorkbenchSettingsSnapshot> {
    this.assertAvailable()
    return trustProjectMcpBundle({ digest, trustContext: this.trustContext, hasWorkspaceTools: Boolean(this.options.workspaceTools), emitSnapshot: () => this.emitSnapshot(), getSettings: () => this.getSettings(false) })
  }

  reconnectMcp(name: string): Promise<WorkbenchSettingsSnapshot> {
    this.assertAvailable()
    return reconnectMcpServer({ name, hasWorkspaceTools: Boolean(this.options.workspaceTools), trustContext: this.trustContext, emitSnapshot: () => this.emitSnapshot(), getSettings: () => this.getSettings(false) })
  }

  acknowledgeNotification(notificationId: string): boolean { return this.activeConversationRuntime.work.acknowledgeNotification(notificationId).length > 0 }

  destroy(): Promise<void> {
    if (this.destroyPromise) return this.destroyPromise
    this.destroyed = true
    this.memoryScheduler.stop()
    this.destroyPromise = Promise.resolve().then(() => {
      this.settingsController.clearRefresh()
      return disposeWorkbenchResources({
        memoryMaintenance: this.memoryScheduler.activePromise,
        syncCatalog: () => this.syncConversationCatalogFromRuntimes(),
        clearListeners: () => this.listeners.clear(),
        conversationRuntimeLoads: this.conversationRuntimeLoads,
        conversationRuntimes: this.conversationRuntimes,
        destroySlot: target => this.destroyConversationRuntime(target),
        plugins: this.plugins, catalog: this.conversationCatalog, leasePaths: this.instanceLeasePaths,
      })
    })
    return this.destroyPromise
  }

  private startPrompt(
    prompt: string, attachments: AgentAttachment[] | undefined, capabilities: AgentCapabilitySelection | undefined,
    inputId: string, approvalPolicy?: ApprovalPolicy, slot = this.activeConversationRuntime,
    fromQueue = false, reuseLastUserTurn = false,
  ): void {
    startConversationPromptRun({
      prompt, attachments, capabilities, inputId, approvalPolicy, slot, fromQueue, reuseLastUserTurn,
      isDestroyed: () => this.destroyed, abortMemoryMaintenance: () => this.memoryScheduler.abort(),
      getConfig: () => this.options.config,
      getTrustedDigest: () => trustedProjectMcpDigest(this.options.workspacePath, this.workspaceBinding, this.resources.workspaceBindingService),
      plugins: this.plugins, hasWorkspaceTools: Boolean(this.options.workspaceTools),
      publishEvents: (target, events) => this.publishConversationEvents(target, events),
      emit: event => this.emit(event), emitSnapshot: () => this.emitSnapshot(),
      startNextQueuedPrompt: target => this.startNextQueuedPromptIfIdle(target),
    })
  }

  private handleAgentEvent(slotOrEvent: WorkbenchConversationRuntime | AgentEventType, receivedEvent?: AgentEventType): void {
    handleConversationAgentEvent({
      slot: receivedEvent ? slotOrEvent as WorkbenchConversationRuntime : this.activeConversationRuntime,
      event: receivedEvent || slotOrEvent as AgentEventType,
      workspacePath: this.options.workspacePath, trace: this.streamTrace,
      registerArtifact: (path, source, options) => this.registerArtifact(path, source, options),
      publishEvents: (target, events) => this.publishConversationEvents(target, events),
      emitSnapshot: () => this.emitSnapshot(),
    })
  }

  private publishConversationEvents(slot: WorkbenchConversationRuntime, events: readonly AnyConversationEvent[]): void {
    publishConversationEventsWithTrace(slot, events, this.streamTrace, event => this.emit(event))
  }

  private restorePersistedQueue(slot: WorkbenchConversationRuntime): void {
    restorePersistedQueueOnSlot(slot, (target, events) => this.publishConversationEvents(target, events))
  }

  private startNextQueuedPromptIfIdle(slot: WorkbenchConversationRuntime): boolean {
    return startNextQueuedPromptIfIdle({ slot, isDestroyed: () => this.destroyed, getConfig: () => this.options.config, startPrompt: (...args) => this.startPrompt(...args) })
  }

  private createConversationRuntime(
    conversationId?: string,
    workspaceName = this.options.workspaceName ?? (basename(this.options.workspacePath) || 'workspace'),
    mode?: AgentMode,
  ): WorkbenchConversationRuntime {
    return createConversationSlot({
      ...this.resources,
      workspacePath: this.options.workspacePath, workspaceName, config: this.options.config, conversationId,
      conversationPrefix: this.options.conversationPrefix || 'workbench',
      mode, connectMcp: this.options.connectMcp,
      initialTrustDigest: trustedProjectMcpDigest(this.options.workspacePath, this.workspaceBinding, this.resources.workspaceBindingService),
      surfaceSystemPrompt: this.options.surfaceSystemPrompt,
      profileStorage: this.options.profileStorage, attachmentRoot: this.attachmentRoot,
      workspaceTools: this.options.workspaceTools, registerSystemPlugins: this.options.registerSystemPlugins,
      onPersistenceError: (slot, conversations) => {
        if (slot.id === this.activeConversationId) this.emit({ type: 'persistence', health: conversations.getPersistenceHealth() })
      },
      onAgentEvent: (slot, event) => this.handleAgentEvent(slot, event),
    })
  }

  private async initializeConversationRuntime(slot: WorkbenchConversationRuntime): Promise<void> {
    await initializeConversationSlot(slot, this.plugins, Boolean(this.options.workspaceTools))
  }

  private destroyConversationRuntime(slot: WorkbenchConversationRuntime): Promise<void> {
    if (slot.destroyPromise) return slot.destroyPromise
    slot.destroying = true
    slot.destroyPromise = Promise.resolve().then(() => disposeConversationSlot(slot, this.plugins))
    return slot.destroyPromise
  }

  private publishAndReturnSnapshot<T>(map: (snapshot: WorkbenchSnapshot) => T): T {
    const snapshot = this.getSnapshot()
    this.emit({ type: 'snapshot', snapshot })
    return map(snapshot)
  }

  private emitSnapshot(): void {
    if (!this.destroyed) this.emit({ type: 'snapshot', snapshot: this.getSnapshot() })
  }

  private emit(event: WorkbenchEvent): void {
    for (const listener of this.listeners) {
      try { listener(event) } catch {}
    }
  }

  private assertAvailable(): void {
    if (this.destroyed) throw new WorkbenchUnavailableError()
  }

  private assertIdle(action: string): void {
    this.assertAvailable()
    if (conversationConfigurationBusy(this.activeConversationRuntime)) {
      throw new Error(`Cannot ${action} while the agent is running`)
    }
  }
}
