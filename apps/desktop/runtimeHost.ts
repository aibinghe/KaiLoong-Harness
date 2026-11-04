import { createHash } from 'node:crypto'
import { copyFile, mkdir, open as openFile, readFile, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { nativeImage } from 'electron'
import {

  WorkbenchRuntime,
  WorkspaceBindingService,
  buildWorkPackCatalog,
  configureNetworkProxy,
  loadConfig,
  type AgentAttachment,
  type AgentCapabilitySelection,
  type ApprovalPolicy,
  type ArtifactSource,

  type McpClient,
  type PluginPermission,
  type ProfileStorageLayout,
  WorkbenchCommandId,
  WorkbenchDraftSnapshot,
  type WorkbenchEvent,
  WorkbenchFileReference,
  WorkbenchMemoryCreateInput,
  WorkbenchMemoryFilters,
  WorkbenchMemoryUpdateInput,
  WorkbenchSettingsUpdate,
  type FluxAgentConfig,
  type WorkbenchSnapshot,
} from '@fluxagent/workbench'
import { DESKTOP_EXPERIENCE_SYSTEM_PROMPT } from './productExperience'
import { fallbackTaskTitle, isPlaceholderTaskTitle, reusableEmptyConversation } from './conversationPolicy'
import { recoverContextUsage } from './contextUsageRecovery'
import type { DesktopWorkbenchSnapshot } from './desktopTypes'
import { projectHistoryRewrite } from './historyRewrite'
import { runtimeTransitionBlocker } from './runtimeTransitionPolicy'
import { generateTaskTitle } from './taskTitleGenerator'
import { FluxBotPreferences } from './fluxBotPreferences'
import { generateHomeTaskTemplates } from './homeTaskGenerator'
import { homeMemorySources, readHomeProjectDocuments } from './homeTaskContext'
import type { HomeTaskTemplates } from './homeTaskTypes'
import { TaskTitleApplyGateRegistry, type TaskTitleApplyGate } from './taskTitleApplyGate'
import { isPathInside } from './pathContainment.js'

import { assertExecutableConversationWorkspace } from './conversationWorkspacePolicy'

import { MANAGED_API_CONFIG_ID, type DesktopProductModels } from './productModels'

export type DesktopRuntimeEventListener = (event: WorkbenchEvent) => void

export interface DesktopRuntimeHostOptions {
  productModels?: DesktopProductModels
  onUsageEvent?: (event: WorkbenchEvent) => void
  registerSystemPlugins?: (client: McpClient, context: { conversationId: string; ownerConversationId?: string; workspaceOverlayRoot?: string; workspacePath: string }) => void | (() => void)
  storagePath?: string
  profileStorage?: ProfileStorageLayout
  unscopedWorkspacePath?: string
  externalTransitionBlocker?: () => string | null
}

interface ManagedTaskTitleState {
  title: string
  evaluatedPromptCount: number
}

function desktopTimingSummary(samples: readonly number[]) {
  if (samples.length === 0) return { count: 0, totalMs: 0, p50Ms: 0, p90Ms: 0, maxMs: 0 }
  const sorted = [...samples].sort((left, right) => left - right)
  const percentile = (fraction: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))]!
  return {
    count: samples.length,
    totalMs: Number(samples.reduce((total, value) => total + value, 0).toFixed(3)),
    p50Ms: Number(percentile(0.5).toFixed(3)),
    p90Ms: Number(percentile(0.9).toFixed(3)),
    maxMs: Number(sorted.at(-1)!.toFixed(3)),
  }
}

const MAX_IMPORTED_FILE_BYTES = 50 * 1024 * 1024
const MAX_PREVIEW_IMAGE_BYTES = 20 * 1024 * 1024
const PREVIEW_THUMBNAIL_WIDTH = 560
const PREVIEW_THUMBNAIL_HEIGHT = 420
const PREVIEW_THUMBNAIL_CACHE_LIMIT = 48
const PREVIEW_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const DESKTOP_REMOVED_TOOLS = ['web_search', 'web_fetch']
type ImagePreviewPurpose = 'thumbnail' | 'full'

function mimeForPath(filePath: string): string {
  const extension = extname(filePath).toLowerCase()
  return ({
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.pdf': 'application/pdf',
    '.md': 'text/markdown',
    '.txt': 'text/plain',
    '.csv': 'text/csv',
    '.tsv': 'text/tab-separated-values',
    '.json': 'application/json',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  } as Record<string, string>)[extension] || 'application/octet-stream'
}

function safeFilename(value: string): string {
  return basename(value).replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(0, 120) || 'attachment'
}

export class DesktopRuntimeHost {
  private readonly productModels?: DesktopProductModels
  private readonly onUsageEvent?: DesktopRuntimeHostOptions['onUsageEvent']
  private runtime: WorkbenchRuntime | null = null
  private destroyPromise?: Promise<void>
  private readonly workspaceRuntimes = new Map<string, { runtime: WorkbenchRuntime; config: FluxAgentConfig; unsubscribe: () => void }>()
  private readonly workspaceRuntimeLoads = new Map<string, Promise<WorkbenchRuntime>>()
  private readonly listeners = new Set<DesktopRuntimeEventListener>()
  private workspacePath: string
  private registerSystemPlugins?: DesktopRuntimeHostOptions['registerSystemPlugins']
  private readonly storagePath?: string
  private readonly profileStorage?: ProfileStorageLayout
  private readonly workspaceBindingService?: WorkspaceBindingService
  private readonly unscopedWorkspacePath?: string
  private readonly externalTransitionBlocker?: DesktopRuntimeHostOptions['externalTransitionBlocker']

  private runtimeConfig: FluxAgentConfig | null = null
  private suppressRuntimeEvents = false
  private readonly managedTaskTitles = new Map<string, ManagedTaskTitleState>()
  private readonly taskPrompts = new Map<string, string[]>()
  private readonly submittedPromptCounts = new Map<string, number>()
  private readonly taskRunPromptCounts = new Map<string, number[]>()
  private readonly taskTitleUpdates = new Map<string, Promise<void>>()
  private readonly taskTitleRevisions = new Map<string, number>()
  private readonly taskTitleApplyGates = new TaskTitleApplyGateRegistry()
  private readonly historyRewriteConversations = new Set<string>()
  private readonly imageThumbnailCache = new Map<string, string>()
  private managedTaskTitleSave = Promise.resolve()
  private directedConversationOperations = Promise.resolve()
  private readonly fluxBotPreferences: FluxBotPreferences
  private readonly homeTemplateControllers = new Map<string, { workspacePath: string; controller: AbortController }>()
  private readonly homeTemplateCache = new Map<string, { key: string; value: HomeTaskTemplates }>()
  private readonly homeTemplateRequests = new Map<string, Promise<HomeTaskTemplates>>()
  private runtimeEpoch = 0
  private runtimeTransitioning = false
  private desktopStreamTraceActive = false
  private readonly desktopStreamListenerDurations = new Map<string, number[]>()

  private constructor(workspacePath: string, options: DesktopRuntimeHostOptions = {}) {
    this.productModels = options.productModels
    this.onUsageEvent = options.onUsageEvent
    this.workspacePath = workspacePath
    this.registerSystemPlugins = options.registerSystemPlugins
    this.storagePath = options.storagePath
    this.profileStorage = options.profileStorage
    this.workspaceBindingService = options.profileStorage ? new WorkspaceBindingService(options.profileStorage) : undefined
    this.unscopedWorkspacePath = options.unscopedWorkspacePath ? resolve(options.unscopedWorkspacePath) : undefined
    this.externalTransitionBlocker = options.externalTransitionBlocker
    const platformStoragePath = options.profileStorage?.platformRoot
      ?? options.storagePath
      ?? join(workspacePath, '.fluxagent', 'desktop-state')
    this.fluxBotPreferences = new FluxBotPreferences(join(options.profileStorage?.configRoot ?? platformStoragePath, 'fluxbot.json'))

  }

  static async create(workspacePath: string, options: DesktopRuntimeHostOptions = {}): Promise<DesktopRuntimeHost> {
    configureNetworkProxy()
    const host = new DesktopRuntimeHost(resolve(workspacePath), options)

    await host.loadManagedTaskTitles()
    await host.replaceRuntime(host.workspacePath)

    return host
  }

  subscribe(listener: DesktopRuntimeEventListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  setSystemPluginRegistrar(registrar: DesktopRuntimeHostOptions['registerSystemPlugins']): void {
    this.registerSystemPlugins = registrar
    if (registrar) for (const [workspacePath, { runtime }] of this.workspaceRuntimes) {
      runtime.registerSystemPlugins((client, context) => registrar(client, { ...context, workspacePath }))
    }
  }

  getFluxBotPreference() {
    const snapshot = this.getSnapshot()
    return { workspacePath: snapshot.workspace.path, enabled: snapshot.workspace.specified && this.fluxBotPreferences.isEnabled(snapshot.workspace.path) }
  }

  setFluxBotEnabled(workspacePath: string, enabled: boolean) {
    const snapshot = this.getSnapshot()
    if (!snapshot.workspace.specified || workspacePath !== snapshot.workspace.path) throw new Error('请先选择当前工作区')
    this.fluxBotPreferences.setEnabled(workspacePath, enabled)
    if (!enabled) {
      for (const entry of this.homeTemplateControllers.values()) if (entry.workspacePath === workspacePath) entry.controller.abort()
      this.homeTemplateCache.delete(workspacePath)
    }
    return this.getFluxBotPreference()
  }

  async getHomeTaskTemplates(requestedWorkspacePath: string, force = false): Promise<HomeTaskTemplates> {
    const runtime = this.requireRuntime()
    const snapshot = this.getSnapshot()
    const config = this.runtimeConfig
    if (!snapshot.workspace.specified || requestedWorkspacePath !== snapshot.workspace.path) throw new Error('请先选择当前工作区')
    if (!this.fluxBotPreferences.isEnabled(snapshot.workspace.path)) throw new Error('请先开启 FluxBot 项目建议')
    if (!config?.apiKey || !config.model || !config.baseUrl) throw new Error('请先选择可用模型')
    const workspacePath = snapshot.workspace.path
    const epoch = this.runtimeEpoch
    // All calls for a workspace coalesce, including repeated refresh clicks.
    const requestKey = JSON.stringify([workspacePath, epoch, config.provider, config.model, config.baseUrl])
    const pending = this.homeTemplateRequests.get(requestKey)
    if (pending && !this.homeTemplateControllers.get(requestKey)?.controller.signal.aborted) return pending
    const controller = new AbortController()
    this.homeTemplateControllers.set(requestKey, { workspacePath, controller })
    const request = (async () => {
      const [history, memory, documents] = await Promise.all([
        runtime.readProjectTaskHistory(), runtime.listMemories({}, true), readHomeProjectDocuments(workspacePath),
      ])
      controller.signal.throwIfAborted()
      if (!this.fluxBotPreferences.isEnabled(workspacePath)) throw new Error('FluxBot 项目建议已关闭')
      const sources = [
        ...history.map(item => ({ id: `task:${item.id}`, label: item.title,
          text: `更新时间：${new Date(item.updatedAt).toISOString()}\n${item.turns.map(turn => `${turn.role}: ${turn.content}`).join('\n').slice(0, 2600)}` })),
        ...homeMemorySources(memory), ...documents,
        ...(snapshot.git.snapshot ? [{ id: 'git', label: '最近代码变更（工作台快照）', text: JSON.stringify({ branch: snapshot.git.snapshot.branch,
          files: snapshot.git.snapshot.files.slice(0, 30).map(file => file.path), commits: snapshot.git.snapshot.recentCommits.slice(0, 6).map(commit => commit.subject) }) }] : []),
      ]
      const key = createHash('sha256').update(JSON.stringify([config.provider, config.model, config.baseUrl, sources])).digest('hex')
      const cached = this.homeTemplateCache.get(workspacePath)
      if (!force && cached?.key === key && Date.now() - cached.value.generatedAt < 300_000) return cached.value
      const templates = await generateHomeTaskTemplates(config, sources, fetch, controller.signal)
      controller.signal.throwIfAborted()
      if (this.runtime !== runtime || this.runtimeEpoch !== epoch || this.runtimeConfig !== config) throw new Error('项目或模型已切换，请重新生成模板')
      const value: HomeTaskTemplates = { workspacePath, model: config.model, generatedAt: Date.now(), templates,
        sources: sources.map(({ id, label }) => ({ id, label })) }
      this.homeTemplateCache.delete(workspacePath)
      this.homeTemplateCache.set(workspacePath, { key, value })
      if (this.homeTemplateCache.size > 12) this.homeTemplateCache.delete(this.homeTemplateCache.keys().next().value!)
      return value
    })().finally(() => {
      if (this.homeTemplateRequests.get(requestKey) === request) this.homeTemplateRequests.delete(requestKey)
      if (this.homeTemplateControllers.get(requestKey)?.controller === controller) this.homeTemplateControllers.delete(requestKey)
    })
    this.homeTemplateRequests.set(requestKey, request)
    return request
  }

  getSnapshot(): DesktopWorkbenchSnapshot {
    return this.decorateSnapshot(this.requireRuntime().getSnapshot())
  }

  transitionBlocker(options: { allowRecoverableError?: boolean } = {}): string | null {
    const externalBlocker = this.externalTransitionBlocker?.()
    if (externalBlocker) return externalBlocker
    if (this.runtimeTransitioning) return '工作环境正在更新，请稍后再试'
    return runtimeTransitionBlocker(this.getSnapshot(), options)
  }

  async getSettings(forceModels = false) {
    const managed = this.runtimeConfig?.activeApiConfigId === MANAGED_API_CONFIG_ID
    if (managed) await this.productModels?.refresh(forceModels)
    const settings = await this.requireRuntime().getSettings(this.productModels && managed ? false : forceModels)
    return this.productModels ? this.productModels.settings(settings) : settings
  }

  async previewSettingsModels(update: WorkbenchSettingsUpdate) {
    this.assertRuntimeAvailable()
    const prepared = this.productModels ? await this.productModels.settingsUpdate(update, this.runtimeConfig!, { preview: true }) : update
    const settings = await this.requireRuntime().previewSettingsModels(prepared)
    return this.productModels ? this.productModels.settings(settings) : settings
  }

  async saveSettings(update: WorkbenchSettingsUpdate) {
    this.assertRuntimeAvailable()
    const prepared = this.productModels ? await this.productModels.settingsUpdate(update, this.runtimeConfig!) : update
    const result = await this.requireRuntime().saveSettings(prepared)
    if (this.productModels) this.runtimeConfig = await this.productModels.configuration({ ...this.runtimeConfig!,
      activeApiConfigId: prepared.activeApiConfigId, apiConfigs: prepared.apiProfiles.map(profile => ({ ...profile, apiKey: profile.apiKey || '', createdAt: 1, updatedAt: Date.now() })),
      approvalPolicy: update.approvalPolicy, capabilityProfile: update.capabilityProfile, gitEnabled: update.gitEnabled })

    const entry = this.workspaceRuntimes.get(resolve(this.workspacePath))
    if (entry && this.runtimeConfig) entry.config = this.runtimeConfig
    return { ...result, settings: this.productModels ? this.productModels.settings(result.settings) : result.settings, snapshot: this.decorateSnapshot(result.snapshot) }
  }

  submitPrompt(prompt: string, attachments?: AgentAttachment[], capabilities?: AgentCapabilitySelection) {
    this.assertRuntimeReadyForRun()
    const runtime = this.requireRuntime()
    this.applyDesktopToolPolicy(runtime)
    const snapshot = runtime.getSnapshot()
    const activeConversation = snapshot.conversationCatalog.find(conversation => conversation.id === snapshot.conversation.id)
    if (activeConversation) assertExecutableConversationWorkspace(activeConversation.workspacePath)
    const paused = snapshot.runtime.status === 'paused'
    if (paused) runtime.stopConversation(snapshot.conversation.id)
    const startsNewRun = !['running', 'paused', 'awaiting-action'].includes(snapshot.runtime.status)
    const titleApplyGate = startsNewRun ? this.taskTitleApplyGates.begin(snapshot.conversation.id) : undefined
    let result: ReturnType<WorkbenchRuntime['submitPrompt']>
    try {
      result = runtime.submitPrompt(prompt, attachments, capabilities, { forceQueue: paused })
    } catch (error) {
      if (titleApplyGate) this.taskTitleApplyGates.release(snapshot.conversation.id, titleApplyGate)
      throw error
    }
    if (result.status !== 'started' && titleApplyGate) {
      this.taskTitleApplyGates.release(snapshot.conversation.id, titleApplyGate)
    }
    const promptCount = this.recordTaskPrompt(snapshot.conversation.id, prompt, snapshot)
    this.trackTaskRunPromptCount(snapshot.conversation.id, promptCount, result.status)
    this.scheduleTaskTitleUpdate(snapshot.conversation.id, promptCount, result.status === 'started' ? titleApplyGate : undefined)
    return result
  }

  submitPromptToConversation(conversationId: string, prompt: string, mode: 'turn' | 'queue' | 'steer' = 'turn') {
    return this.runDirectedConversationOperation(conversationId, async runtime => {
      this.applyDesktopToolPolicy(runtime)
      const result = await runtime.submitPromptToConversation(conversationId, prompt, undefined, undefined, mode)
      const promptCount = this.recordTaskPrompt(conversationId, prompt, runtime.getSnapshot())
      this.trackTaskRunPromptCount(conversationId, promptCount, result.status)
      this.scheduleTaskTitleUpdate(conversationId, promptCount)
      return result
    })
  }

  controlConversation(conversationId: string, action: 'pause' | 'resume' | 'stop') {
    return this.runDirectedConversationOperation(conversationId, runtime => {
      if (action === 'pause') return runtime.pauseConversation(conversationId)
      if (action === 'resume') return runtime.resumeConversation(conversationId)
      return runtime.stopConversation(conversationId)
    })
  }

  async resendFromTurn(turnId: string, prompt: string) {
    this.assertRuntimeReadyForRun()
    const runtime = this.requireRuntime()
    this.applyDesktopToolPolicy(runtime)
    const snapshot = runtime.getSnapshot()
    const activeConversation = snapshot.conversationCatalog.find(conversation => conversation.id === snapshot.conversation.id)
    if (activeConversation) assertExecutableConversationWorkspace(activeConversation.workspacePath)
    const rewrite = projectHistoryRewrite(snapshot.conversation.turns, turnId, prompt)
    if (!rewrite) throw new Error('这条消息已经不在当前会话中')
    const conversationId = snapshot.conversation.id
    const titleApplyGate = this.taskTitleApplyGates.begin(conversationId)
    this.taskTitleRevisions.set(conversationId, (this.taskTitleRevisions.get(conversationId) || 0) + 1)
    this.historyRewriteConversations.add(conversationId)
    let result: Awaited<ReturnType<WorkbenchRuntime['resendFromTurn']>>
    try {
      result = await runtime.resendFromTurn(turnId, prompt)
    } catch (error) {
      this.taskTitleApplyGates.release(conversationId, titleApplyGate)
      throw error
    } finally {
      this.historyRewriteConversations.delete(conversationId)
    }
    const previousPromptCount = this.submittedPromptCounts.get(conversationId)
    const previousPrompts = this.taskPrompts.get(conversationId)
    this.submittedPromptCounts.set(conversationId, rewrite.promptCount)
    this.taskPrompts.set(conversationId, rewrite.prompts.slice(-6))
    this.taskRunPromptCounts.set(conversationId, [rewrite.promptCount])
    const managed = this.managedTaskTitles.get(conversationId)
    if (managed && managed.evaluatedPromptCount >= rewrite.promptCount) {
      this.managedTaskTitles.set(conversationId, {
        ...managed,
        evaluatedPromptCount: Math.max(0, rewrite.promptCount - 1),
      })
    }
    try {
      this.scheduleTaskTitleUpdate(conversationId, rewrite.promptCount, titleApplyGate)
    } catch (error) {
      if (previousPromptCount === undefined) this.submittedPromptCounts.delete(conversationId)
      else this.submittedPromptCounts.set(conversationId, previousPromptCount)
      if (previousPrompts === undefined) this.taskPrompts.delete(conversationId)
      else this.taskPrompts.set(conversationId, previousPrompts)
      throw error
    }
    return result
  }

  recordDraft(draft: WorkbenchDraftSnapshot | string) {
    return this.requireRuntime().recordDraft(draft)
  }

  listCommands() {
    return this.requireRuntime().listCommands()
  }

  async executeCommand(command: WorkbenchCommandId) {
    const result = await this.requireRuntime().executeCommand(command)
    return result.snapshot ? { ...result, snapshot: this.decorateSnapshot(result.snapshot) } : result
  }

  stop() {
    return this.requireRuntime().stop()
  }

  stopConversation(id: string) {
    return this.runtimeForConversation(id).stopConversation(id)
  }

  pause() {
    return this.requireRuntime().pause()
  }

  pauseConversation(id: string) {
    return this.runtimeForConversation(id).pauseConversation(id)
  }

  resumeConversation(id: string) {
    const target = this.getSnapshot().conversationCatalog.find(conversation => conversation.id === id)
    if (target) assertExecutableConversationWorkspace(target.workspacePath)
    return this.runtimeForConversation(id).resumeConversation(id)
  }

  resume() {
    const runtime = this.requireRuntime()
    const snapshot = runtime.getSnapshot()
    const target = snapshot.conversationCatalog.find(conversation => conversation.id === snapshot.conversation.id)
    if (target) assertExecutableConversationWorkspace(target.workspacePath)
    return runtime.resume()
  }

  readChildSession(conversationId: string, agentId: string, cursor?: number) {
    return this.runtimeForConversation(conversationId).readChildSession(conversationId, agentId, cursor)
  }

  controlChildSession(input: Parameters<WorkbenchRuntime['controlChildSession']>[0]) {
    return this.runtimeForConversation(input.conversationId).controlChildSession(input)
  }

  controlWorkStep(taskId: string, action: 'retry' | 'skip' | 'cancel' | 'resume') {
    const result = this.requireRuntime().controlWorkStep(taskId, action)
    return { ...result, snapshot: this.decorateSnapshot(result.snapshot) }
  }

  resolveRequest(requestId: string, response: string) {
    return this.requireRuntime().resolveRequest(requestId, response)
  }

  resolveRequestForConversation(conversationId: string, requestId: string, response: string) {
    return this.runDirectedConversationOperation(conversationId, runtime => (
      runtime.resolveRequestForConversation(conversationId, requestId, response)
    ))
  }

  async newConversation() {
    const runtime = this.requireRuntime()
    const snapshot = runtime.getSnapshot()
    const reusable = reusableEmptyConversation(snapshot.conversations, snapshot.conversation.id)
    const hasActiveWork = snapshot.conversationRuntimes.some(conversationRuntime => conversationRuntime.status !== 'ready')
    if (hasActiveWork || !reusable) {
      const result = await runtime.newConversation()
      this.applyDesktopToolPolicy(runtime)
      return { ...result, snapshot: this.decorateSnapshot(result.snapshot) }
    }
    if (reusable.id === snapshot.conversation.id) {
      this.applyDesktopToolPolicy(runtime)
      return { id: reusable.id, snapshot: this.decorateSnapshot(snapshot) }
    }
    const result = await runtime.switchConversation(reusable.id)
    this.applyDesktopToolPolicy(runtime)
    return { ...result, snapshot: this.decorateSnapshot(result.snapshot) }
  }

  async switchConversation(id: string) {
    return this.switchConversationWithOptions(id, true)
  }

  async activateRemoteSession(id: string) {
    return this.switchConversationWithOptions(id, false)
  }

  private async switchConversationWithOptions(id: string, startQueuedPrompt: boolean) {
    const currentRuntime = this.requireRuntime()
    const target = this.getSnapshot().conversationCatalog.find(conversation => conversation.id === id)
    if (!target) throw new Error(`Conversation not found: ${id}`)
    assertExecutableConversationWorkspace(target.workspacePath)
    const currentWorkspacePath = resolve(currentRuntime.getSnapshot().workspace.path)
    const targetWorkspacePath = resolve(target.workspacePath)
    if (targetWorkspacePath === currentWorkspacePath) {
      const result = await currentRuntime.switchConversation(id, { startQueuedPrompt })
      this.applyDesktopToolPolicy(currentRuntime)
      return { ...result, snapshot: this.decorateSnapshot(result.snapshot) }
    }

    this.suppressRuntimeEvents = true
    try {
      await this.setWorkspace(targetWorkspacePath)
      const runtime = this.requireRuntime()
      const result = await runtime.switchConversation(id, { startQueuedPrompt })
      this.applyDesktopToolPolicy(runtime)
      return { ...result, snapshot: this.decorateSnapshot(result.snapshot) }
    } finally {
      this.suppressRuntimeEvents = false
    }
  }

  deleteConversation(id: string) {
    return this.runtimeForConversation(id).deleteConversation(id)
  }

  async renameConversation(id: string, title: string) {
    const renamed = await this.runtimeForConversation(id).renameConversation(id, title)
    if (renamed) {
      this.managedTaskTitles.delete(id)
      await this.saveManagedTaskTitles()
    }
    return renamed
  }

  async stageGit(paths: string[]) {
    const result = await this.requireRuntime().stageGit(paths)
    return { ...result, snapshot: this.decorateSnapshot(result.snapshot) }
  }

  async unstageGit(paths: string[]) {
    const result = await this.requireRuntime().unstageGit(paths)
    return { ...result, snapshot: this.decorateSnapshot(result.snapshot) }
  }

  async commitGit(message: string, paths?: string[]) {
    const result = await this.requireRuntime().commitGit(message, paths)
    return { ...result, snapshot: this.decorateSnapshot(result.snapshot) }
  }

  async createGitBranch(name: string, startPoint?: string) {
    const result = await this.requireRuntime().createGitBranch(name, startPoint)
    return { ...result, snapshot: this.decorateSnapshot(result.snapshot) }
  }

  async switchGitBranch(name: string) {
    const result = await this.requireRuntime().switchGitBranch(name)
    return { ...result, snapshot: this.decorateSnapshot(result.snapshot) }
  }

  async restoreGit(paths: string[], source?: string) {
    const result = await this.requireRuntime().restoreGit(paths, source)
    return { ...result, snapshot: this.decorateSnapshot(result.snapshot) }
  }

  async pushGit(remote?: string, branch?: string, setUpstream = false) {
    const result = await this.requireRuntime().pushGit(remote, branch, setUpstream)
    return { ...result, snapshot: this.decorateSnapshot(result.snapshot) }
  }

  readGitDiff(path?: string, scope?: 'working' | 'staged' | 'all') {
    return this.requireRuntime().readGitDiff(path, scope)
  }

  addProject(path: string, name?: string) {
    return this.requireRuntime().addProject(path, name)
  }

  renameProject(id: string, name: string) {
    this.requireRuntime().updateProject(id, { name })
    return this.getSnapshot()
  }

  removeProject(id: string) {
    this.requireRuntime().removeProject(id)
    return this.getSnapshot()
  }

  async newConversationInProject(id: string) {
    const project = this.requireRuntime().getProject(id)
    if (!project) throw new Error(`Project not found: ${id}`)
    this.suppressRuntimeEvents = true
    try {
      await this.setWorkspace(project.path)
      const runtime = this.requireRuntime()
      const snapshot = runtime.getSnapshot()
      const reusable = reusableEmptyConversation(snapshot.conversations, snapshot.conversation.id)
      const hasActiveWork = snapshot.conversationRuntimes.some(conversationRuntime => conversationRuntime.status !== 'ready')
      if (reusable?.id === snapshot.conversation.id && !hasActiveWork) {
        return { id: reusable.id, snapshot: this.decorateSnapshot(snapshot) }
      }
      if (reusable && !hasActiveWork) {
        const result = await runtime.switchConversation(reusable.id)
        return { ...result, snapshot: this.decorateSnapshot(result.snapshot) }
      }
      const result = await runtime.newConversation()
      this.applyDesktopToolPolicy(runtime)
      return { ...result, snapshot: this.decorateSnapshot(result.snapshot) }
    } finally {
      this.suppressRuntimeEvents = false
    }
  }

  async registerArtifact(path: string, source: ArtifactSource, options?: { name?: string; mime?: string; taskId?: string; conversationId?: string; ownerConversationId?: string; metadata?: Record<string, string | number | boolean> }) {
    const ownerId = options?.ownerConversationId ?? options?.conversationId
    const runtime = ownerId ? this.runtimeForConversation(ownerId) : this.requireRuntime()
    const [workspaceRoot, artifactPath] = await Promise.all([realpath(runtime.getSnapshot().workspace.path), realpath(resolve(path))])
    const artifactRelativePath = relative(workspaceRoot, artifactPath)
    if (!artifactRelativePath || artifactRelativePath === '..' || artifactRelativePath.startsWith(`..${sep}`) || isAbsolute(artifactRelativePath)) {
      throw new Error(`Artifact is outside the active workspace: ${artifactPath}`)
    }
    return runtime.registerArtifact(artifactPath, source, options)
  }

  async removeArtifact(id: string) {
    const runtime = this.requireRuntime()
    const artifact = runtime.getArtifact(id)
    if (!artifact) throw new Error(`Artifact not found: ${id}`)
    const managed = artifact.source === 'browser'
      || artifact.source === 'browser-download'
      || artifact.metadata?.visualSource === 'computer'
    if (managed && artifact.available) {
      const [workspaceRoot, artifactPath] = await Promise.all([realpath(this.workspacePath), realpath(artifact.path)])
      const artifactRelativePath = relative(workspaceRoot, artifactPath)
      if (!artifactRelativePath || artifactRelativePath === '..' || artifactRelativePath.startsWith(`..${sep}`) || isAbsolute(artifactRelativePath)) {
        throw new Error(`Managed artifact is outside the active workspace: ${artifactPath}`)
      }
      await unlink(artifactPath)
    }
    return runtime.removeArtifact(id)
  }

  getArtifact(id: string) {
    return this.requireRuntime().getArtifact(id)
  }

  private async previewImageDataUrl(filePath: string, mime: string, purpose: ImagePreviewPurpose): Promise<string> {
    if (purpose === 'full') {
      const data = await readFile(filePath)
      return `data:${mime};base64,${data.toString('base64')}`
    }
    const info = await stat(filePath)
    const cacheKey = `${filePath}:${info.size}:${info.mtimeMs}`
    const cached = this.imageThumbnailCache.get(cacheKey)
    if (cached) {
      this.imageThumbnailCache.delete(cacheKey)
      this.imageThumbnailCache.set(cacheKey, cached)
      return cached
    }
    let image = nativeImage.createFromPath(filePath)
    if (image.isEmpty()) throw new Error('Image could not be decoded')
    const size = image.getSize()
    const scale = Math.min(1, PREVIEW_THUMBNAIL_WIDTH / size.width, PREVIEW_THUMBNAIL_HEIGHT / size.height)
    if (scale < 1) {
      image = image.resize({
        width: Math.max(1, Math.round(size.width * scale)),
        height: Math.max(1, Math.round(size.height * scale)),
        quality: 'best',
      })
    }
    const dataUrl = image.toDataURL()
    this.imageThumbnailCache.set(cacheKey, dataUrl)
    while (this.imageThumbnailCache.size > PREVIEW_THUMBNAIL_CACHE_LIMIT) {
      const oldest = this.imageThumbnailCache.keys().next().value
      if (typeof oldest !== 'string') break
      this.imageThumbnailCache.delete(oldest)
    }
    return dataUrl
  }

  async previewArtifact(id: string, purpose: ImagePreviewPurpose = 'full') {
    const artifact = this.requireRuntime().getArtifact(id)
    if (!artifact?.available) throw new Error('Artifact is unavailable')
    if (artifact.kind === 'image' || artifact.kind === 'pdf') {
      if (artifact.size > 20 * 1024 * 1024) return { artifact, mode: 'external' as const, message: '文件较大，请使用系统应用打开。' }
      const dataUrl = artifact.kind === 'image'
        ? await this.previewImageDataUrl(artifact.path, artifact.mime, purpose)
        : `data:${artifact.mime};base64,${(await readFile(artifact.path)).toString('base64')}`
      return { artifact, mode: artifact.kind as 'image' | 'pdf', dataUrl }
    }
    if (artifact.kind === 'document' || artifact.kind === 'code' || artifact.kind === 'data' || artifact.kind === 'spreadsheet') {
      const extension = extname(artifact.path).toLowerCase()
      if (['.md', '.txt', '.rtf', '.json', '.yaml', '.yml', '.xml', '.sql', '.csv', '.tsv', '.ts', '.tsx', '.js', '.jsx', '.py', '.rs', '.go', '.java', '.swift', '.html', '.css'].includes(extension)) {
        const handle = await openFile(artifact.path, 'r')
        try {
          const buffer = Buffer.allocUnsafe(Math.min(500_001, Math.max(1, artifact.size)))
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
          const truncated = artifact.size > bytesRead
          return {
            artifact,
            mode: 'text' as const,
            text: buffer.subarray(0, Math.min(bytesRead, 500_000)).toString('utf8'),
            message: truncated ? '预览已截断到 500,000 字节。' : undefined,
          }
        } finally {
          await handle.close()
        }
      }
    }
    return { artifact, mode: 'external' as const, message: '此格式可使用系统应用打开，并支持定位或导出副本。' }
  }

  async resolveImageAttachment(filePath: string) {
    const attachmentRoot = await realpath(this.workspaceAttachmentsRoot()).catch(() => '')
    const designAtlasRoot = await realpath(join(this.workspacePath, '.fluxagent', 'design-atlas')).catch(() => '')
    const workflowRoot = await realpath(join(this.workspacePath, '.fluxagent', 'workflows')).catch(() => '')
    const attachmentPath = await realpath(resolve(this.workspacePath, filePath))
    const allowed = Boolean(attachmentRoot && isPathInside(attachmentRoot, attachmentPath))
      || Boolean(designAtlasRoot && isPathInside(designAtlasRoot, attachmentPath))
      || Boolean(workflowRoot && isPathInside(workflowRoot, attachmentPath))
    if (!allowed) {
      throw new Error('Image preview is outside the FluxAgent visual workspace')
    }
    const info = await stat(attachmentPath)
    const mime = mimeForPath(attachmentPath)
    if (!info.isFile() || !PREVIEW_IMAGE_MIMES.has(mime)) throw new Error('Unsupported image attachment')
    if (info.size === 0 || info.size > MAX_PREVIEW_IMAGE_BYTES) throw new Error('Image attachment must be between 1 byte and 20 MB')
    return { path: attachmentPath, filename: basename(attachmentPath), mime, size: info.size }
  }

  async previewImageAttachment(filePath: string, purpose: ImagePreviewPurpose = 'full') {
    const attachment = await this.resolveImageAttachment(filePath)
    const dataUrl = await this.previewImageDataUrl(attachment.path, attachment.mime, purpose)
    return { ...attachment, mode: 'image' as const, dataUrl }
  }

  listPlugins() {
    return this.requireRuntime().listPlugins()
  }

  inspectPlugin(path: string) {
    return this.requireRuntime().inspectPlugin(path)
  }

  async installLocalPlugin(path: string, approvedPermissions: PluginPermission[]) {
    const inspected = await this.requireRuntime().inspectPlugin(path)
    await this.requireRuntime().installPlugin(inspected.path, approvedPermissions)
    await this.requireRuntime().setPluginEnabled(inspected.manifest.id, true)
    return this.listWorkPacks()
  }

  retryPersistence() {
    return this.requireRuntime().retryPersistence()
  }

  exportRecoveryBundle(requestedPath?: string) {
    return this.requireRuntime().exportRecoveryBundle(requestedPath)
  }

  listWorkPacks() {
    const runtime = this.requireRuntime()
    const plugins = runtime.listPlugins()
    return buildWorkPackCatalog({
      installedSkills: runtime.getSnapshot().skills,
      plugins,
    })
  }

  async refreshWorkPacks() {
    this.requireRuntime().reloadSkills()
    return this.listWorkPacks()
  }

  async setWorkPackEnabled(workPackId: string, enabled: boolean) {
    const entry = this.listWorkPacks().entries.find(candidate => candidate.id === workPackId)
    if (!entry) throw new Error(`能力包不存在：${workPackId}`)
    if (entry.backend.type !== 'local-plugin') {
      if (!enabled) throw new Error('工作流能力包始终可用，不能停用')
      return this.listWorkPacks()
    }
    await this.requireRuntime().setPluginEnabled(entry.backend.pluginId, enabled)
    return this.listWorkPacks()
  }

  async uninstallWorkPack(workPackId: string) {
    const entry = this.listWorkPacks().entries.find(candidate => candidate.id === workPackId)
    if (!entry) throw new Error(`能力包不存在：${workPackId}`)
    if (entry.backend.type === 'local-plugin') {
      await this.requireRuntime().uninstallPlugin(entry.backend.pluginId)
      return this.listWorkPacks()
    }
    throw new Error('本地工作流由文件系统管理，插件不会擅自删除')
  }

  reconnectMcp(name: string) {
    return this.requireRuntime().reconnectMcp(name)
  }

  acknowledgeNotification(notificationId: string) {
    return this.requireRuntime().acknowledgeNotification(notificationId)
  }

  listMemories(filters?: WorkbenchMemoryFilters, forceReload = false) {
    return this.requireRuntime().listMemories(filters, forceReload)
  }

  rememberMemory(input: WorkbenchMemoryCreateInput) {
    return this.requireRuntime().rememberMemory(input)
  }

  updateMemory(id: string, update: WorkbenchMemoryUpdateInput) {
    return this.requireRuntime().updateMemory(id, update)
  }

  forgetMemory(id: string, reason?: string) {
    return this.requireRuntime().forgetMemory(id, reason)
  }

  async normalizeAttachments(value: unknown): Promise<AgentAttachment[] | undefined> {
    if (!Array.isArray(value) || value.length === 0) return undefined
    const normalized: AgentAttachment[] = []
    // Use the same store as import and preview, including profile overlays.
    const attachmentRoot = await realpath(this.workspaceAttachmentsRoot())
    for (const item of value.slice(0, 20)) {
      if (!item || typeof item !== 'object' || typeof item.path !== 'string') continue
      const attachmentPath = await realpath(resolve(item.path))
      if (!isPathInside(attachmentRoot, attachmentPath)) {
        throw new Error(`Attachment is outside the FluxAgent attachment store: ${item.path}`)
      }
      const info = await stat(attachmentPath)
      if (!info.isFile() || info.size === 0 || info.size > MAX_IMPORTED_FILE_BYTES) {
        throw new Error(`Attachment must be a non-empty file up to 50 MB: ${item.path}`)
      }
      const mime = mimeForPath(attachmentPath)
      normalized.push({
        id: typeof item.id === 'string' && item.id ? item.id : `desktop-image-${Date.now()}-${normalized.length}`,
        type: mime.startsWith('image/') ? 'image' : 'file',
        path: attachmentPath,
        filename: typeof item.filename === 'string' && item.filename ? safeFilename(item.filename) : basename(attachmentPath),
        mime,
        size: info.size,
      })
    }
    return normalized.length > 0 ? normalized : undefined
  }

  async importFiles(paths: string[]): Promise<WorkbenchFileReference[]> {
    const uniquePaths = [...new Set(paths.map(filePath => resolve(filePath)))].slice(0, 20)
    const targetDirectory = this.workspaceAttachmentsRoot()
    await mkdir(targetDirectory, { recursive: true })
    const imported: WorkbenchFileReference[] = []
    for (const sourcePath of uniquePaths) {
      const info = await stat(sourcePath)
      if (!info.isFile()) continue
      if (info.size > MAX_IMPORTED_FILE_BYTES) throw new Error(`${basename(sourcePath)} exceeds the 50 MB attachment limit`)
      const digest = createHash('sha256').update(await readFile(sourcePath)).digest('hex').slice(0, 16)
      const filename = safeFilename(sourcePath)
      const targetPath = join(targetDirectory, `${digest}-${filename}`)
      await copyFile(sourcePath, targetPath)
      const mime = mimeForPath(targetPath)
      imported.push({
        id: `attachment-${digest}`,
        type: mime.startsWith('image/') ? 'image' : 'file',
        path: targetPath,
        mime,
        filename,
        size: info.size,
      })
      this.requireRuntime().registerArtifact(targetPath, 'import', { name: filename, mime })
    }
    return imported
  }

  async importClipboardImage(base64: string, mime: string, filename = 'clipboard.png'): Promise<WorkbenchFileReference> {
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mime)) throw new Error('Unsupported clipboard image type')
    const data = Buffer.from(base64, 'base64')
    if (data.length === 0 || data.length > 20 * 1024 * 1024) throw new Error('Clipboard image must be between 1 byte and 20 MB')
    const digest = createHash('sha256').update(data).digest('hex').slice(0, 16)
    const extension = ({ 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' } as Record<string, string>)[mime]
    const displayFilename = `${safeFilename(filename).replace(/\.[^.]+$/, '')}${extension}`
    const targetDirectory = this.workspaceAttachmentsRoot()
    await mkdir(targetDirectory, { recursive: true })
    const targetPath = join(targetDirectory, `${digest}-${displayFilename}`)
    await writeFile(targetPath, data, { mode: 0o600 })
    this.requireRuntime().registerArtifact(targetPath, 'import', { name: displayFilename, mime })
    return { id: `attachment-${digest}`, type: 'image', path: targetPath, mime, filename: displayFilename, size: data.length }
  }

  async setWorkspace(workspacePath: string) {
    const nextPath = resolve(workspacePath)
    const info = await stat(nextPath)
    if (!info.isDirectory()) throw new Error(`Workspace is not a directory: ${nextPath}`)

    const activeWorkspacePath = resolve(this.requireRuntime().getSnapshot().workspace.path)
    if (nextPath !== activeWorkspacePath) {
      this.assertRuntimeAvailable()
      this.runtimeTransitioning = true
      try {
        await this.replaceRuntime(nextPath)
        this.workspacePath = nextPath
      } finally {
        this.runtimeTransitioning = false
      }
    } else {
      this.workspacePath = activeWorkspacePath
    }
    return this.getSnapshot()
  }

  private runDirectedConversationOperation<T>(conversationId: string, operation: (runtime: WorkbenchRuntime) => Promise<T> | T): Promise<T> {
    const next = this.directedConversationOperations.catch(() => undefined).then(async () => {
      this.assertRuntimeReadyForRun()
      const initialSnapshot = this.getSnapshot()
      const initialTarget = initialSnapshot.conversationCatalog.find(conversation => conversation.id === conversationId)
      if (!initialTarget) throw new Error(`Conversation not found: ${conversationId}`)
      assertExecutableConversationWorkspace(initialTarget.workspacePath)
      const targetWorkspacePath = resolve(initialTarget.workspacePath)
      const runtime = await this.ensureWorkspaceRuntime(targetWorkspacePath)
      const confirmedTarget = runtime.getSnapshot().conversationCatalog.find(conversation => conversation.id === conversationId)
      if (!confirmedTarget || resolve(confirmedTarget.workspacePath) !== targetWorkspacePath) {
        throw new Error(`Conversation target changed before execution: ${conversationId}`)
      }
      return operation(runtime)
    })
    this.directedConversationOperations = next.then(() => undefined, () => undefined)
    return next
  }

  private decorateSnapshot(snapshot: WorkbenchSnapshot): DesktopWorkbenchSnapshot {
    const specified = !this.unscopedWorkspacePath || resolve(snapshot.workspace.path) !== this.unscopedWorkspacePath
    const projects = this.unscopedWorkspacePath
      ? snapshot.projects.projects.filter(project => resolve(project.path) !== this.unscopedWorkspacePath)
      : snapshot.projects.projects
    const snapshotWorkspace = resolve(snapshot.workspace.path)
    const snapshots = [...this.workspaceRuntimes.entries()].map(([workspacePath, entry]) => (
      workspacePath === snapshotWorkspace ? snapshot : entry.runtime.getNavigationSnapshot()
    ))
    if (!snapshots.some(item => item.workspace.path === snapshot.workspace.path)) snapshots.push(snapshot)
    const catalog = new Map(snapshots.flatMap(item => item.conversationCatalog).map(item => [item.id, item]))
    // A loaded workspace owns its live titles and metadata.
    for (const item of snapshots) for (const conversation of item.conversations) catalog.set(conversation.id, conversation)
    return {
      ...snapshot,
      conversationCatalog: [...catalog.values()].sort((a, b) => b.updatedAt - a.updatedAt),
      conversationRuntimes: snapshots.flatMap(item => item.conversationRuntimes.map(runtime => ({ ...runtime, workspacePath: item.workspace.path }))),
      context: {
        ...snapshot.context,
        usage: recoverContextUsage(snapshot.context.usage, snapshot.conversation.turns),
      },
      workspace: {
        ...snapshot.workspace,
        name: specified
          ? projects.find(project => resolve(project.path) === resolve(snapshot.workspace.path))?.name || snapshot.workspace.name
          : '未指定工作区',
        specified,
      },
      projects: {
        ...snapshot.projects,
        projects,
      },

    }
  }

  destroy(): Promise<void> {
    this.destroyPromise ??= this.performDestroy()
    return this.destroyPromise
  }

  private async performDestroy(): Promise<void> {
    for (const entry of this.homeTemplateControllers.values()) entry.controller.abort()
    const errors: unknown[] = []
    const attempt = async (cleanup: () => void | Promise<unknown>) => {
      try { await cleanup() } catch (error) { errors.push(error) }
    }
    this.taskTitleApplyGates.clear()
    await Promise.allSettled(this.workspaceRuntimeLoads.values())
    const runtimes = new Set([...this.workspaceRuntimes.values()].map(entry => entry.runtime))
    if (this.runtime) runtimes.add(this.runtime)
    await Promise.all([...this.workspaceRuntimes.values()].map(entry => attempt(entry.unsubscribe)))
    this.workspaceRuntimes.clear()
    this.runtime = null
    await Promise.all([...runtimes].map(runtime => attempt(() => runtime.destroy())))
    this.listeners.clear()
    if (errors.length > 0) throw new AggregateError(errors, 'Desktop runtime shutdown failed')
  }

  private async replaceRuntime(workspacePath: string): Promise<void> {
    const runtime = await this.ensureWorkspaceRuntime(workspacePath)
    if (this.destroyPromise) throw new Error('Desktop runtime is shutting down')
    this.runtimeConfig = this.workspaceRuntimes.get(resolve(workspacePath))!.config
    for (const entry of this.homeTemplateControllers.values()) entry.controller.abort()
    this.runtime = runtime
    this.runtimeEpoch += 1
  }

  private ensureWorkspaceRuntime(workspacePath: string): Promise<WorkbenchRuntime> {
    const path = resolve(workspacePath)
    const existing = this.workspaceRuntimes.get(path)
    if (existing) return Promise.resolve(existing.runtime)
    const pending = this.workspaceRuntimeLoads.get(path)
    if (pending) return pending
    const load = this.createWorkspaceRuntime(path).finally(() => this.workspaceRuntimeLoads.delete(path))
    this.workspaceRuntimeLoads.set(path, load)
    return load
  }

  private async createWorkspaceRuntime(workspacePath: string): Promise<WorkbenchRuntime> {
    const localConfig = await loadConfig()
    const config = this.productModels ? await this.productModels.configuration(localConfig) : localConfig
    const runtime = new WorkbenchRuntime({
      workspacePath,
      config,
      persistConfig: this.productModels ? config => this.productModels!.persistConfiguration(config) : undefined,
      storagePath: this.storagePath,
      profileStorage: this.profileStorage,
      workspaceBindingService: this.workspaceBindingService,
      connectMcp: true,
      registerSystemPlugins: (client, context) => this.registerSystemPlugins?.(client, { ...context, workspacePath }),
      conversationPrefix: 'desktop',
      surfaceSystemPrompt: DESKTOP_EXPERIENCE_SYSTEM_PROMPT,

    })
    this.applyDesktopToolPolicy(runtime)
    try {
      await runtime.initializePlatform()
    } catch (error) {
      await runtime.destroy().catch(() => undefined)
      throw error
    }
    const unsubscribe = runtime.subscribe(event => {
      if (!this.ownsRuntime(runtime)) return
      this.onUsageEvent?.(event)
      const canonicalType = event.type === 'conversation-event' ? event.event.type : event.type
      if (process.env.FLUXAGENT_STREAM_TRACE === '1' && canonicalType === 'stream.started') {
        this.desktopStreamTraceActive = true
        this.desktopStreamListenerDurations.clear()
      }
      if (
        event.type === 'conversation-event'
        && ['stream.delta', 'stream.committed', 'tool.delta', 'tool.proposed'].includes(event.event.type)
      ) {
        this.taskTitleApplyGates.release(event.conversationId)
      }
      if (event.type === 'conversation-run') this.taskTitleApplyGates.release(event.conversationId)
      if (this.suppressRuntimeEvents && this.runtime === runtime) return
      // Only conversation-scoped events may come directly from a background workspace.
      if (this.runtime !== runtime && !['snapshot', 'conversation-event', 'conversation-run', 'runtime-error'].includes(event.type)) return
      if (event.type === 'conversation-run' && !this.historyRewriteConversations.has(event.conversationId)) {
        const queue = this.taskRunPromptCounts.get(event.conversationId)
        const promptCount = queue?.shift()
        if (queue && queue.length === 0) this.taskRunPromptCounts.delete(event.conversationId)
        if (promptCount) this.scheduleTaskTitleUpdate(event.conversationId, promptCount)
      }
      const desktopEvent = event.type === 'snapshot'
        ? { ...event, snapshot: this.runtime === runtime ? this.decorateSnapshot(event.snapshot) : this.getSnapshot() }
        : event.type === 'settings-updated' && this.productModels ? { ...event, settings: this.productModels.settings(event.settings) }
        : event
      const listenersStartedAt = this.desktopStreamTraceActive ? performance.now() : 0
      for (const listener of this.listeners) listener(desktopEvent)
      if (this.desktopStreamTraceActive) {
        const samples = this.desktopStreamListenerDurations.get(canonicalType) || []
        samples.push(performance.now() - listenersStartedAt)
        this.desktopStreamListenerDurations.set(canonicalType, samples)
      }
      if (this.desktopStreamTraceActive && canonicalType === 'stream.ended') {
        console.error(`[FluxAgent stream trace] ${JSON.stringify({
          scope: 'desktop-runtime-host',
          at: Date.now(),
          listeners: Object.fromEntries(
            [...this.desktopStreamListenerDurations.entries()].map(([type, samples]) => [type, desktopTimingSummary(samples)]),
          ),
        })}`)
        this.desktopStreamTraceActive = false
      }
    })
    this.workspaceRuntimes.set(resolve(workspacePath), { runtime, config, unsubscribe })
    return runtime
  }

  private applyDesktopToolPolicy(runtime: WorkbenchRuntime): void {
    runtime.runtime.engine.setDisabledTools(DESKTOP_REMOVED_TOOLS)
  }

  private recordTaskPrompt(conversationId: string, prompt: string, snapshot: ReturnType<WorkbenchRuntime['getSnapshot']>): number {
    const existingTurns = snapshot.conversation.id === conversationId
      ? snapshot.conversation.turns.filter(turn => turn.role === 'user' && turn.metadata?.internal !== true).map(turn => turn.content.trim()).filter(Boolean)
      : []
    const prompts = this.taskPrompts.get(conversationId) || existingTurns.slice(-5)
    if (prompts.at(-1) !== prompt.trim()) prompts.push(prompt.trim())
    this.taskPrompts.set(conversationId, prompts.filter(Boolean).slice(-6))
    const currentCount = this.submittedPromptCounts.get(conversationId) ?? existingTurns.length
    const nextCount = currentCount + 1
    this.submittedPromptCounts.set(conversationId, nextCount)
    return nextCount
  }

  private trackTaskRunPromptCount(conversationId: string, promptCount: number, status: 'started' | 'steering' | 'queued'): void {
    const queue = this.taskRunPromptCounts.get(conversationId) || []
    if (status === 'steering' && queue.length > 0) queue[0] = promptCount
    else queue.push(promptCount)
    this.taskRunPromptCounts.set(conversationId, queue)
  }

  private scheduleTaskTitleUpdate(
    conversationId: string,
    promptCount: number,
    applyGate?: TaskTitleApplyGate,
  ): void {
    const runtime = this.runtimeForConversation(conversationId)
    const config = this.workspaceRuntimes.get(resolve(runtime.getSnapshot().workspace.path))?.config ?? this.runtimeConfig
    const titleRevision = this.taskTitleRevisions.get(conversationId) || 0
    const previous = this.taskTitleUpdates.get(conversationId) || Promise.resolve()
    const update = previous
      .catch(() => undefined)
      .then(() => this.updateTaskTitle(runtime, config, conversationId, promptCount, titleRevision, applyGate))
      .catch(() => undefined)
      .finally(() => {
        if (this.taskTitleUpdates.get(conversationId) === update) this.taskTitleUpdates.delete(conversationId)
      })
    this.taskTitleUpdates.set(conversationId, update)
  }

  private async updateTaskTitle(
    runtime: WorkbenchRuntime,
    config: FluxAgentConfig | null,
    conversationId: string,
    promptCount: number,
    titleRevision: number,
    applyGate?: TaskTitleApplyGate,
  ): Promise<void> {
    if (!this.ownsRuntime(runtime)) return
    if ((this.taskTitleRevisions.get(conversationId) || 0) !== titleRevision) return
    if (!config?.apiKey || !config.baseUrl || !config.model) return
    const snapshot = runtime.getSnapshot()
    const conversation = snapshot.conversations.find(item => item.id === conversationId)
    if (!conversation) return
    const managed = this.managedTaskTitles.get(conversationId)
    if (conversation.titleSource === 'custom' && !managed) return
    if (managed && managed.evaluatedPromptCount >= promptCount) return
    const prompts = this.taskPrompts.get(conversationId) || []
    if (prompts.length === 0) return
    const currentTitle = isPlaceholderTaskTitle(conversation.title) ? '新任务' : conversation.title.trim()
    let title = currentTitle
    try {
      title = await generateTaskTitle(config, { currentTitle, prompts })
    } catch {
      if (isPlaceholderTaskTitle(currentTitle)) title = fallbackTaskTitle(prompts[0])
    }
    title = title.trim().slice(0, 32)
    if (!title || isPlaceholderTaskTitle(title)) {
      title = isPlaceholderTaskTitle(currentTitle) ? fallbackTaskTitle(prompts[0]) : currentTitle
    }
    if (!title || isPlaceholderTaskTitle(title)) return
    if (applyGate) await applyGate.wait
    if (!this.ownsRuntime(runtime)) return
    if ((this.taskTitleRevisions.get(conversationId) || 0) !== titleRevision) return
    const latestConversation = runtime.getSnapshot().conversations.find(item => item.id === conversationId)
    const latestManaged = this.managedTaskTitles.get(conversationId)
    if (!latestConversation || (latestConversation.titleSource === 'custom' && !latestManaged)) return
    if (latestConversation.title.trim() !== title) {
      const renamed = await runtime.renameConversation(conversationId, title, 'generated')
      if (!renamed) return
    }
    this.managedTaskTitles.set(conversationId, { title, evaluatedPromptCount: promptCount })
    await this.saveManagedTaskTitles()
  }

  private assertRuntimeAvailable(): void {
    const externalBlocker = this.externalTransitionBlocker?.()
    if (externalBlocker) throw new Error(externalBlocker)
    if (this.destroyPromise) throw new Error('Desktop runtime is shutting down')
    if (this.runtimeTransitioning) throw new Error('正在更新工作环境，请稍后再试')
  }

  private assertRuntimeReadyForRun(): void {
    this.assertRuntimeAvailable()
    this.productModels?.assertAvailable(this.runtimeConfig?.model || '', this.runtimeConfig?.activeApiConfigId)

  }

  private workspaceAttachmentsRoot(): string {
    const overlayRoot = this.runtime?.workspaceOverlayRoot
    return overlayRoot
      ? join(overlayRoot, 'attachments')
      : join(this.workspacePath, '.fluxagent', 'attachments')
  }

  private ownsRuntime(runtime: WorkbenchRuntime): boolean {
    return [...this.workspaceRuntimes.values()].some(entry => entry.runtime === runtime)
  }

  private runtimeForConversation(id: string): WorkbenchRuntime {
    return [...this.workspaceRuntimes.values()].find(entry =>
      entry.runtime.getSnapshot().conversationRuntimes.some(item => item.conversationId === id),
    )?.runtime ?? this.requireRuntime()
  }

  private managedTaskTitlesPath(): string | null {
    return this.profileStorage?.managedTaskTitlesPath
      ?? (this.storagePath ? join(this.storagePath, 'managed-task-titles.json') : null)
  }

  private async loadManagedTaskTitles(): Promise<void> {
    const path = this.managedTaskTitlesPath()
    if (!path) return
    try {
      const value = JSON.parse(await readFile(path, 'utf8')) as { entries?: Record<string, ManagedTaskTitleState> }
      for (const [id, entry] of Object.entries(value.entries || {})) {
        if (typeof entry?.title !== 'string' || !Number.isSafeInteger(entry.evaluatedPromptCount)) continue
        this.managedTaskTitles.set(id, { title: entry.title, evaluatedPromptCount: Math.max(0, entry.evaluatedPromptCount) })
      }
    } catch {}
  }

  private async saveManagedTaskTitles(): Promise<void> {
    const path = this.managedTaskTitlesPath()
    if (!path) return
    const content = `${JSON.stringify({ version: 1, entries: Object.fromEntries(this.managedTaskTitles) }, null, 2)}\n`
    this.managedTaskTitleSave = this.managedTaskTitleSave.catch(() => undefined).then(async () => {
      await mkdir(dirname(path), { recursive: true })
      const temporaryPath = `${path}.${process.pid}.tmp`
      await writeFile(temporaryPath, content, { encoding: 'utf8', mode: 0o600 })
      await rename(temporaryPath, path)
    })
    await this.managedTaskTitleSave
  }

  private requireRuntime(): WorkbenchRuntime {
    if (!this.runtime) throw new Error('Desktop runtime is not ready')
    return this.runtime
  }

}
