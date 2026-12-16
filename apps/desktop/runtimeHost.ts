import { createHash } from 'node:crypto'
import { copyFile, mkdir, open as openFile, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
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
  type WorkbenchModelReasoningUpdate,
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
import { TaskTitleApplyGateRegistry, type TaskTitleApplyGate } from './taskTitleApplyGate'
import { isPathInside } from './pathContainment.js'

import { VpsWorkspaces, VPS_ALLOWED_TOOLS, type VpsWorkspaceInput } from './vpsWorkspaces'
import { VPS_MANAGEMENT_TOOLS } from './vpsWorkspaceCapability'
import { assertExecutableConversationWorkspace } from './conversationWorkspacePolicy'

import { MANAGED_API_CONFIG_ID, type DesktopProductModels } from './productModels'

export type DesktopRuntimeEventListener = (event: WorkbenchEvent) => void

export interface DesktopRuntimeHostOptions {
  productModels?: DesktopProductModels
  onUsageEvent?: (event: WorkbenchEvent) => void
  registerSystemPlugins?: (client: McpClient, context: { conversationId: string; ownerConversationId?: string; workspaceOverlayRoot?: string; workspacePath: string }) => void | (() => void)
  registerWorkspaceManagement?: (client: McpClient, host: DesktopRuntimeHost, conversationId: string) => void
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
  const sanitized = basename(value).normalize('NFC').replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(0, 120)
  return sanitized.replace(/\.+$/u, '') || 'attachment'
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
  private lastLocalWorkspace: string
  readonly vpsWorkspaces?: VpsWorkspaces
  private registerSystemPlugins?: DesktopRuntimeHostOptions['registerSystemPlugins']
  private readonly registerWorkspaceManagement?: DesktopRuntimeHostOptions['registerWorkspaceManagement']
  private readonly storagePath?: string
  private readonly profileStorage?: ProfileStorageLayout
  private readonly workspaceBindingService?: WorkspaceBindingService
  private readonly unscopedWorkspacePath?: string
  private readonly externalTransitionBlocker?: DesktopRuntimeHostOptions['externalTransitionBlocker']

  private runtimeConfig: FluxAgentConfig | null = null
  private settingsWrites = Promise.resolve()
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
  private runtimeTransitioning = false
  private desktopStreamTraceActive = false
  private readonly desktopStreamListenerDurations = new Map<string, number[]>()

  private constructor(workspacePath: string, options: DesktopRuntimeHostOptions = {}) {
    this.productModels = options.productModels
    this.onUsageEvent = options.onUsageEvent
    this.workspacePath = workspacePath
    this.lastLocalWorkspace = workspacePath
    this.vpsWorkspaces = options.profileStorage
      ? new VpsWorkspaces(join(options.profileStorage.deviceBoundRoot, 'vps-workspaces'))
      : undefined
    this.registerSystemPlugins = options.registerSystemPlugins
    this.registerWorkspaceManagement = options.registerWorkspaceManagement
    this.storagePath = options.storagePath
    this.profileStorage = options.profileStorage
    this.workspaceBindingService = options.profileStorage ? new WorkspaceBindingService(options.profileStorage) : undefined
    this.unscopedWorkspacePath = options.unscopedWorkspacePath ? resolve(options.unscopedWorkspacePath) : undefined
    this.externalTransitionBlocker = options.externalTransitionBlocker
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
      if (this.vpsWorkspaces?.idFor(workspacePath)) continue
      runtime.registerSystemPlugins((client, context) => registrar(client, { ...context, workspacePath }))
    }
  }

  getSnapshot(): DesktopWorkbenchSnapshot {
    return this.decorateSnapshot(this.requireRuntime().getSnapshot())
  }

  getNavigationSnapshot() {
    const current = this.requireRuntime().getNavigationSnapshot()
    return { ...current, ...this.aggregateNavigation(current) }
  }

  getPendingInteractionRequests() {
    return this.requireRuntime().getPendingInteractionRequests()
  }

  get activeWorkspacePath(): string {
    return this.requireRuntime().workspacePath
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

  async saveSettings(update: WorkbenchSettingsUpdate | WorkbenchModelReasoningUpdate) {
    this.assertRuntimeAvailable()
    const runtime = this.requireRuntime()
    const write = this.settingsWrites.then(async () => {
      this.assertRuntimeAvailable()
      if (runtime !== this.runtime) throw new Error('工作环境已切换，请重新打开设置')
      if (!update || typeof update !== 'object') throw new Error('Invalid settings payload')
      const prepared = this.productModels && !('modelReasoning' in update)
        ? await this.productModels.settingsUpdate(update, runtime.configuration)
        : update
      this.assertRuntimeAvailable()
      if (runtime !== this.runtime) throw new Error('工作环境已切换，请重新打开设置')
      const result = await runtime.saveSettings(prepared)
      const entry = this.workspaceRuntimes.get(resolve(runtime.workspacePath))
      if (entry?.runtime === runtime) entry.config = runtime.configuration
      if (runtime === this.runtime) this.runtimeConfig = runtime.configuration
      return { ...result, settings: this.productModels ? this.productModels.settings(result.settings) : result.settings, snapshot: this.decorateSnapshot(result.snapshot) }
    })
    this.settingsWrites = write.then(() => undefined, () => undefined)
    return write
  }

  submitPrompt(prompt: string, attachments?: AgentAttachment[], capabilities?: AgentCapabilitySelection) {
    const { runtime, snapshot, paused } = this.prepareActiveConversationRun(true)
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

  async resendFromTurn(turnId: string, prompt: string, options?: { rewindFiles?: boolean }) {
    const { runtime, snapshot } = this.prepareActiveConversationRun()
    const rewrite = projectHistoryRewrite(snapshot.conversation.turns, turnId, prompt)
    if (!rewrite) throw new Error('这条消息已经不在当前会话中')
    const conversationId = snapshot.conversation.id
    const titleApplyGate = this.taskTitleApplyGates.begin(conversationId)
    this.taskTitleRevisions.set(conversationId, (this.taskTitleRevisions.get(conversationId) || 0) + 1)
    this.historyRewriteConversations.add(conversationId)
    let result: Awaited<ReturnType<WorkbenchRuntime['resendFromTurn']>>
    try {
      const resend = runtime.resendFromTurn.bind(runtime) as (
        turnId: string,
        prompt: string,
        options?: { rewindFiles?: boolean },
      ) => ReturnType<WorkbenchRuntime['resendFromTurn']>
      result = await resend(turnId, prompt, options)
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
    if (command === 'git.refresh' && this.activeVpsId) return { open: 'git' as const }
    if (command === 'run.resume' || command === 'conversation.new') this.assertWorkspaceCanRun(this.activeWorkspacePath)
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
    const target = this.getNavigationSnapshot().conversationCatalog.find(conversation => conversation.id === id)
    if (target) this.assertWorkspaceCanRun(target.workspacePath)
    return this.runtimeForConversation(id).resumeConversation(id)
  }

  resume() {
    this.assertWorkspaceCanRun(this.activeWorkspacePath)
    const runtime = this.requireRuntime()
    const snapshot = runtime.getSnapshot()
    const target = snapshot.conversationCatalog.find(conversation => conversation.id === snapshot.conversation.id)
    if (target) this.assertWorkspaceCanRun(target.workspacePath)
    return runtime.resume()
  }

  readChildSession(conversationId: string, agentId: string, cursor?: number) {
    return this.runtimeForConversation(conversationId).readChildSession(conversationId, agentId, cursor)
  }

  controlChildSession(input: Parameters<WorkbenchRuntime['controlChildSession']>[0]) {
    return this.runtimeForConversation(input.conversationId).controlChildSession(input)
  }

  controlWorkStep(taskId: string, action: 'retry' | 'skip' | 'cancel' | 'resume') {
    if (action === 'retry' || action === 'resume') this.assertWorkspaceCanRun(this.activeWorkspacePath)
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
    this.assertWorkspaceCanRun(this.activeWorkspacePath)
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

  async switchConversation(id: string, options: { publishSnapshot?: boolean } = {}) {
    return this.switchConversationWithOptions(id, true, options.publishSnapshot)
  }

  async activateRemoteSession(id: string) {
    return this.switchConversationWithOptions(id, false)
  }

  private async switchConversationWithOptions(id: string, startQueuedPrompt: boolean, publishSnapshot = true) {
    const currentRuntime = this.requireRuntime()
    const navigation = this.getNavigationSnapshot()
    const target = navigation.conversationCatalog.find(conversation => conversation.id === id)
    if (!target) throw new Error(`Conversation not found: ${id}`)
    assertExecutableConversationWorkspace(target.workspacePath)
    const currentWorkspacePath = resolve(navigation.workspace.path)
    const targetWorkspacePath = resolve(target.workspacePath)
    const vpsId = this.vpsWorkspaces?.idFor(targetWorkspacePath)
    const canStart = startQueuedPrompt && (!vpsId || Boolean(this.vpsWorkspaces?.get(vpsId)))
    if (targetWorkspacePath === currentWorkspacePath) {
      const result = await currentRuntime.switchConversation(id, { startQueuedPrompt: canStart, publishSnapshot })
      this.applyDesktopToolPolicy(currentRuntime)
      return { ...result, snapshot: this.decorateSnapshot(result.snapshot) }
    }

    this.suppressRuntimeEvents = true
    try {
      await this.activateWorkspace(targetWorkspacePath)
      const runtime = this.requireRuntime()
      const result = await runtime.switchConversation(id, { startQueuedPrompt: canStart, publishSnapshot: false })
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
    if (this.vpsWorkspaces?.contains(path)) throw new Error('Choose a local project folder')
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
    const vps = this.vpsWorkspaces?.get(id)
    if (vps) await this.vpsWorkspaces!.verify(vps.id)
    const project = vps ? { path: this.vpsWorkspaces!.pathFor(id) } : this.requireRuntime().getProject(id)
    if (!project) throw new Error(`Project not found: ${id}`)
    this.suppressRuntimeEvents = true
    try {
      await this.activateWorkspace(project.path)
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
    const [workspaceRoot, artifactPath] = await Promise.all([realpath(runtime.workspacePath), realpath(resolve(path))])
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
      throw new Error('Image preview is outside the KaiLoong Harness visual workspace')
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

  trustProjectMcp(digest: string) {
    return this.requireRuntime().trustProjectMcp(digest)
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
        throw new Error(`Attachment is outside the KaiLoong Harness attachment store: ${item.path}`)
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
        filename: safeFilename(typeof item.filename === 'string' && item.filename ? item.filename : attachmentPath),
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

  get activeVpsId(): string | undefined {
    return this.vpsWorkspaces?.idFor(this.activeWorkspacePath)
  }

  get activeConversationId(): string {
    return this.requireRuntime().runtime.sessionRegistry.getCurrentId()
  }

  async addVpsWorkspace(input: VpsWorkspaceInput, options?: { signal?: AbortSignal; guard?: () => void }) {
    this.assertRuntimeAvailable()
    if (!this.vpsWorkspaces) throw new Error('VPS workspaces need an active profile')
    return await this.vpsWorkspaces.add(input, options?.signal, () => {
      this.assertRuntimeAvailable()
      options?.guard?.()
    })
  }

  async selectVpsWorkspace(id: string | null, options?: { signal?: AbortSignal; guard?: () => void }) {
    this.assertRuntimeAvailable()
    if (!id) {
      await this.activateWorkspace(await this.localWorkspaceToRestore(), options?.guard)
    } else {
      if (!this.vpsWorkspaces) throw new Error('VPS workspaces need an active profile')
      const store = this.vpsWorkspaces
      await store.verify(id, options?.signal)
      await this.activateWorkspace(store.pathFor(id), () => {
        store.require(id)
        options?.guard?.()
      })
    }
    return this.getSnapshot()
  }

  async removeVpsWorkspace(id: string, canRemove: () => void) {
    this.assertRuntimeAvailable()
    const store = this.vpsWorkspaces
    if (!store) throw new Error('VPS workspaces need an active profile')
    const path = store.pathFor(id)
    store.require(id)
    const entry = this.workspaceRuntimes.get(path)
    if (entry?.runtime.getNavigationSnapshot().conversationRuntimes.some(runtime =>
      runtime.status === 'running' || runtime.status === 'paused' || runtime.status === 'awaiting-action')) {
      throw new Error('Finish or stop the tasks on this VPS before removing it')
    }
    canRemove()
    // Reserve the transition while switching away. The store is revoked before
    // another action can submit a prompt or create a terminal for this host.
    this.runtimeTransitioning = true
    try {
      if (this.activeVpsId === id) {
        const local = await this.localWorkspaceToRestore()
        await this.ensureWorkspaceRuntime(local)
        store.remove(id)
        await this.replaceRuntime(local)
        this.workspacePath = local
      } else {
        store.remove(id)
      }
    } finally {
      this.runtimeTransitioning = false
    }
    return this.getSnapshot()
  }

  private async localWorkspaceToRestore(): Promise<string> {
    const available = await stat(this.lastLocalWorkspace).then(info => info.isDirectory()).catch(() => false)
    if (available) return this.lastLocalWorkspace
    if (!this.unscopedWorkspacePath) throw new Error('Local workspace is unavailable')
    return this.unscopedWorkspacePath
  }

  assertVpsAccess(): void {
    this.assertRuntimeAvailable()
    this.assertWorkspaceCanRun(this.activeWorkspacePath)
  }

  private assertWorkspaceCanRun(path: string): void {
    assertExecutableConversationWorkspace(path)
    const id = this.vpsWorkspaces?.idFor(path)
    if (id) this.vpsWorkspaces!.require(id)
  }

  async setWorkspace(workspacePath: string) {
    const path = await realpath(workspacePath)
    if (this.vpsWorkspaces?.contains(path)) throw new Error('Choose this VPS from the execution location menu')
    await this.activateWorkspace(path)
    return this.getSnapshot()
  }

  private async activateWorkspace(workspacePath: string, guard?: () => void): Promise<void> {
    const nextPath = resolve(workspacePath)
    const canonical = await realpath(nextPath)
    if (this.vpsWorkspaces?.contains(canonical) && !this.vpsWorkspaces.idFor(nextPath)) {
      throw new Error('Choose this VPS from the execution location menu')
    }
    const info = await stat(canonical)
    if (!info.isDirectory()) throw new Error(`Workspace is not a directory: ${nextPath}`)

    guard?.()
    const activeWorkspacePath = resolve(this.activeWorkspacePath)
    if (nextPath !== activeWorkspacePath) {
      this.assertRuntimeAvailable()
      this.runtimeTransitioning = true
      try {
        await this.replaceRuntime(nextPath, guard)
        this.workspacePath = nextPath
        if (!this.vpsWorkspaces?.idFor(nextPath)) this.lastLocalWorkspace = nextPath
      } finally {
        this.runtimeTransitioning = false
      }
    } else {
      this.workspacePath = activeWorkspacePath
    }
  }

  private runDirectedConversationOperation<T>(conversationId: string, operation: (runtime: WorkbenchRuntime) => Promise<T> | T): Promise<T> {
    const next = this.directedConversationOperations.catch(() => undefined).then(async () => {
      this.assertRuntimeReadyForRun()
      const initialSnapshot = this.getNavigationSnapshot()
      const initialTarget = initialSnapshot.conversationCatalog.find(conversation => conversation.id === conversationId)
      if (!initialTarget) throw new Error(`Conversation not found: ${conversationId}`)
      this.assertWorkspaceCanRun(initialTarget.workspacePath)
      const targetWorkspacePath = resolve(initialTarget.workspacePath)
      const runtime = await this.ensureWorkspaceRuntime(targetWorkspacePath)
      const confirmedTarget = runtime.getNavigationSnapshot().conversationCatalog.find(conversation => conversation.id === conversationId)
      if (!confirmedTarget || resolve(confirmedTarget.workspacePath) !== targetWorkspacePath) {
        throw new Error(`Conversation target changed before execution: ${conversationId}`)
      }
      this.assertRuntimeReadyForRun()
      this.assertWorkspaceCanRun(targetWorkspacePath)
      return operation(runtime)
    })
    this.directedConversationOperations = next.then(() => undefined, () => undefined)
    return next
  }

  private aggregateNavigation(snapshot: ReturnType<WorkbenchRuntime['getNavigationSnapshot']>) {
    const snapshotWorkspace = resolve(snapshot.workspace.path)
    const snapshots = [...this.workspaceRuntimes.entries()].map(([workspacePath, entry]) => (
      workspacePath === snapshotWorkspace ? snapshot : entry.runtime.getNavigationSnapshot()
    ))
    if (!snapshots.some(item => item.workspace.path === snapshot.workspace.path)) snapshots.push(snapshot)
    const catalog = new Map(snapshots.flatMap(item => item.conversationCatalog).map(item => [item.id, item]))
    // A loaded workspace owns its live titles and metadata.
    for (const item of snapshots) for (const conversation of item.conversations) catalog.set(conversation.id, conversation)
    return {
      conversationCatalog: [...catalog.values()].sort((a, b) => b.updatedAt - a.updatedAt),
      conversationRuntimes: snapshots.flatMap(item => item.conversationRuntimes.map(runtime => ({ ...runtime, workspacePath: item.workspace.path }))),
    }
  }

  private decorateSnapshot(snapshot: WorkbenchSnapshot): DesktopWorkbenchSnapshot {
    const vpsId = this.vpsWorkspaces?.idFor(snapshot.workspace.path)
    const host = vpsId ? this.vpsWorkspaces?.get(vpsId) : undefined
    const vps = vpsId ? {
      id: vpsId, available: Boolean(host), name: host?.name ?? this.workspaceBindingService?.list().workspaces
        .find(binding => binding.localPath === snapshot.workspace.path)?.displayName ?? snapshot.workspace.name,
      path: host?.path,
    } : undefined
    const specified = !this.unscopedWorkspacePath || resolve(snapshot.workspace.path) !== this.unscopedWorkspacePath
    const projects = this.unscopedWorkspacePath
      ? snapshot.projects.projects.filter(project => resolve(project.path) !== this.unscopedWorkspacePath)
      : snapshot.projects.projects
    return {
      ...snapshot,
      ...this.aggregateNavigation(snapshot),
      context: {
        ...snapshot.context,
        usage: recoverContextUsage(snapshot.context.usage, snapshot.conversation.turns),
      },
      workspace: {
        ...snapshot.workspace,
        name: vps?.name ?? (specified
          ? projects.find(project => resolve(project.path) === resolve(snapshot.workspace.path))?.name || snapshot.workspace.name
          : '未指定工作区'),
        specified,
        ...(vps ? { vps } : {}),
      },
      projects: {
        ...snapshot.projects,
        projects: [
          ...projects.filter(project => !this.vpsWorkspaces?.idFor(project.path)),
          ...(this.vpsWorkspaces?.list().map(workspace => ({
            id: workspace.id,
            name: workspace.name,
            path: this.vpsWorkspaces!.pathFor(workspace.id),
            pinned: false, tags: [], createdAt: 0, updatedAt: 0, lastOpenedAt: 0,
            available: true,
          })) ?? []),
        ],
      },

    }
  }

  destroy(): Promise<void> {
    this.destroyPromise ??= this.performDestroy()
    return this.destroyPromise
  }

  private async performDestroy(): Promise<void> {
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

  private async replaceRuntime(workspacePath: string, guard?: () => void): Promise<void> {
    const runtime = await this.ensureWorkspaceRuntime(workspacePath)
    if (this.destroyPromise) throw new Error('Desktop runtime is shutting down')
    guard?.()
    this.runtimeConfig = this.workspaceRuntimes.get(resolve(workspacePath))!.config
    this.runtime = runtime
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
    const vpsId = this.vpsWorkspaces?.idFor(workspacePath)
    const vps = vpsId ? this.vpsWorkspaces?.get(vpsId) : undefined
    const management = this.vpsWorkspaces && this.registerWorkspaceManagement
    const runtime = new WorkbenchRuntime({
      workspacePath,
      workspaceName: vpsId ? vps?.name ?? this.workspaceBindingService?.list().workspaces
        .find(binding => binding.localPath === workspacePath)?.displayName : undefined,
      config,
      persistConfig: this.productModels ? config => this.productModels!.persistConfiguration(config) : undefined,
      storagePath: this.storagePath,
      profileStorage: this.profileStorage,
      workspaceBindingService: this.workspaceBindingService,
      connectMcp: !vpsId,
      registerSystemPlugins: !vpsId || management ? (client, context) => {
        if (!context.ownerConversationId) management?.(client, this, context.conversationId)
        if (!vpsId) return this.registerSystemPlugins?.(client, { ...context, workspacePath })
      } : undefined,
      conversationPrefix: 'desktop',
      surfaceSystemPrompt: [
        DESKTOP_EXPERIENCE_SYSTEM_PROMPT,
        ...(vpsId ? [`Execution takes place over SSH. The VPS workspace root is ${JSON.stringify(vps?.path ?? '(removed)')}. Use tool_search to find VPS file and shell tools. Use paths on the VPS. Ignore any local metadata directory shown elsewhere as a workspace path.`] : []),
        ...(management ? ['For requests to list, add, remove or switch VPS workspaces, use tool_search to discover the workspace management tools. Switches select the location for new tasks. The running task stays in its original workspace.'] : []),
      ].join('\n\n'),
      workspaceTools: vpsId ? {
        allowed: management ? [...VPS_ALLOWED_TOOLS, ...VPS_MANAGEMENT_TOOLS] : VPS_ALLOWED_TOOLS,
        register: agent => this.vpsWorkspaces!.registerTools(vpsId, agent.mcpClient,
          () => agent.toolExecutor.getCapabilityProfile() === 'danger-full-access'),
      } : undefined,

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
        console.error(`[KaiLoong Harness stream trace] ${JSON.stringify({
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
    const config = [...this.workspaceRuntimes.values()].find(entry => entry.runtime === runtime)?.config ?? this.runtimeConfig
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
    const conversation = runtime.getNavigationSnapshot().conversations.find(item => item.id === conversationId)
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
    const latestConversation = runtime.getNavigationSnapshot().conversations.find(item => item.id === conversationId)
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

  private prepareActiveConversationRun(stopPaused = false): { runtime: WorkbenchRuntime; snapshot: WorkbenchSnapshot; paused: boolean } {
    this.assertRuntimeReadyForRun()
    this.assertWorkspaceCanRun(this.activeWorkspacePath)
    const runtime = this.requireRuntime()
    this.applyDesktopToolPolicy(runtime)
    const snapshot = runtime.getSnapshot()
    const activeConversation = snapshot.conversationCatalog.find(conversation => conversation.id === snapshot.conversation.id)
    if (activeConversation) this.assertWorkspaceCanRun(activeConversation.workspacePath)
    const paused = snapshot.runtime.status === 'paused'
    if (stopPaused && paused) runtime.stopConversation(snapshot.conversation.id)
    return { runtime, snapshot, paused }
  }

  private assertRuntimeReadyForRun(): void {
    this.assertRuntimeAvailable()
    this.productModels?.assertAvailable(this.runtimeConfig?.model || '', this.runtimeConfig?.activeApiConfigId)

  }

  private workspaceAttachmentsRoot(): string {
    return this.runtime?.attachmentRoot ?? join(this.workspacePath, '.fluxagent', 'attachments')
  }

  private ownsRuntime(runtime: WorkbenchRuntime): boolean {
    return [...this.workspaceRuntimes.values()].some(entry => entry.runtime === runtime)
  }

  private runtimeForConversation(id: string): WorkbenchRuntime {
    return [...this.workspaceRuntimes.values()].find(entry =>
      entry.runtime.hasConversationRuntime(id),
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
