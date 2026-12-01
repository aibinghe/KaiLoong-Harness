import { ConversationMemoryHistory } from '@fluxos/conversations/conversations/conversationMemoryHistory'
import { toolResultCallStatus, toolResultExecutionStatus } from '@fluxos/contracts/toolResultData'
import { AGENT_COLORS, type ChildAgentSnapshot, type ChildAgentDetail } from '@fluxos/contracts/childAgentTypes'
import { existsSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { collectShutdownStage, throwIfShutdownFailed, type ShutdownStageResult } from './shutdownReport'
import type { AgentEventType } from '@fluxos/agent-runtime/agentEngine'
import {
  createApiConfigProfile,
  createEmptyConfig,
  getApiConfigProfiles,
  saveConfig,
  switchActiveApiConfig,
  FLUXAGENT_PROVIDERS,
  type ModelPreset,
  type FluxAgentApiConfigProfile,
  type FluxAgentConfig,
} from '@fluxos/models/config'
import { discoverModelPresets } from '@fluxos/models/modelDiscovery'
import { maskedApiKey } from '@fluxos/contracts/apiKeyPresentation'
import { getModelReasoningCapabilities } from '@fluxos/models/modelRegistry'
import type { GitDiffScope } from '@fluxos/tools/gitService'
import { loadProfile, saveProfile } from '@fluxos/models/profile'
import { productPersonalization } from './personalization'
import { loadMcpSettings, saveProjectMcpSettings } from '@fluxos/extensions/mcp/settings'
import type { McpClient } from '@fluxos/extensions/mcp/client'
import type { McpServerConfig, McpSettings } from '@fluxos/extensions/mcp/types'
import { createAgentRuntime, type AgentRuntime } from '@fluxos/agent-runtime/runtime/agentRuntime'
import { emitStreamTimingTrace, streamTimingTraceEnabled, summarizeTimings } from '@fluxos/platform/streamTimingTrace'
import type { SubAgentTaskSnapshot, SubAgentTranscriptRecord } from '@fluxos/agent-runtime/runtime/subAgentTaskManager'
import type { SubAgentResult } from '@fluxos/contracts/subAgentTypes'
import type { SubAgentEvent, SubAgentEvidence } from '@fluxos/contracts/subAgentTypes'
import type { WorkflowInstanceState, WorkflowProgressUpdate, WorkflowRunContract } from '@fluxos/contracts/workflowSurfaceTypes'
import type { PluginWorkflow } from '@fluxos/contracts/pluginTypes'
import {
  normalizeApprovalPolicy,
  resolveCapabilityProfileForApproval,
  type AgentAttachment,
  type AgentCapabilitySelection,
  type AgentMode,
  type AgentTurn,
  type ApprovalPolicy,
} from '@fluxos/contracts/agentTypes'
import { normalizeSandboxConfig } from '@fluxos/contracts/sandboxTypes'
import {
  ConversationCatalog,
  ConversationManager,
  ConversationRepositoryV2,
  persistedConversationFromProjectionV2,
  type ConversationMeta,
  type ConversationQueuedInput,
} from '@fluxos/conversations/conversations/index'
import {
  deleteConversationAsync,
  getConversationsDir,
  loadConversationAsync,
  sameWorkspacePath,
  updateConversationMetadata,
} from '@fluxos/conversations/conversations/store'
import { conversationV2IdFactory } from '@fluxos/conversations/conversations/conversationV2Ids'
import { WorkSession } from '../work/index'
import { ProjectService } from '../projects/projectService'

import { ArtifactService, type ArtifactSource } from '../artifacts/artifactService'
import { PluginService } from '@fluxos/extensions/plugins/pluginService'
import {
  ensureProfileStorageLayout,
  WorkspaceBindingService,
  type ProfileStorageLayout,
  type WorkspaceBindingRecord,
} from '@fluxos/profiles'
import {
  redactComputerActiveTask,
  redactComputerAgentEvent,
  redactComputerContextSegments,
  redactComputerTurn,
  redactComputerTurns,
} from '@fluxos/conversations/privacy/computerPrivacy'
import { listWorkbenchCommands } from './commands'
import { resolveWorkbenchRunCompletion, type WorkbenchRunCompletionStatus } from './runCompletion'
import type {

  WorkbenchCommandDefinition,
  WorkbenchCommandId,
  WorkbenchCommandResult,
  WorkbenchConversationResult,
  WorkbenchDraftSnapshot,
  WorkbenchEvent,
  WorkbenchGitActionResult,
  WorkbenchGitDiffResult,
  WorkbenchInteractiveRequest,
  WorkbenchMemoryCreateInput,
  WorkbenchMemoryFilters,
  WorkbenchMemorySnapshot,
  WorkbenchMemoryUpdateInput,
  WorkbenchMcpServerSummary,
  WorkbenchSettingsSaveResult,
  WorkbenchProjectMcpTrust,
  WorkbenchSettingsSnapshot,
  WorkbenchSettingsUpdate,
  WorkbenchSnapshot,
  WorkbenchSubAgentActionResult,
  WorkbenchSubAgentDetail,
  WorkbenchSubAgentEvidence,
  WorkbenchSubAgentSummary,
  WorkbenchSubmitResult,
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
  workspaceTools?: {
    allowed: string[]
    register(runtime: AgentRuntime): void
  }

}

export type WorkbenchEventListener = (event: WorkbenchEvent) => void

interface WorkbenchConversationRuntime {
  id: string
  runtime: AgentRuntime
  conversations: ConversationManager
  work: WorkSession
  activeRun: Promise<void> | null
  pendingConfiguration?: Parameters<AgentRuntime['applyConfiguration']>
  pendingMode?: AgentMode
  historyRewrite: Promise<WorkbenchSubmitResult> | null
  destroying: boolean
  destroyPromise: Promise<void> | null
  activeRunCapabilities?: AgentCapabilitySelection

  currentRecovery?: WorkbenchSnapshot['conversation']['recovery']
  updatedAt: number
  unsubscribeEngine: () => void
  unsubscribeSession: () => void
}

const MODEL_DISCOVERY_BACKGROUND_REFRESH_INTERVAL_MS = 5 * 60 * 1000
const HISTORY_REWRITE_STOP_TIMEOUT_MS = 10_000
const CONVERSATION_SHUTDOWN_TIMEOUT_MS = 8_000
const sharedConversationCatalogs = new Map<string, ConversationCatalog>()

function sharedConversationCatalog(directory: string): ConversationCatalog {
  const key = resolve(directory)
  const existing = sharedConversationCatalogs.get(key)
  if (existing) return existing
  const catalog = new ConversationCatalog(key)
  sharedConversationCatalogs.set(key, catalog)
  return catalog
}
const RESOURCE_SHUTDOWN_TIMEOUT_MS = 5_000

class WorkbenchUnavailableError extends Error {
  constructor() {
    super('Workbench runtime has been destroyed')
    this.name = 'WorkbenchUnavailableError'
  }
}

function waitForSettlement<T>(promise: Promise<T>, timeoutMs: number, timeoutMessage: string): Promise<T> {
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => rejectPromise(new Error(timeoutMessage)), timeoutMs)
    timer.unref?.()
    promise.then(
      value => {
        clearTimeout(timer)
        resolvePromise(value)
      },
      error => {
        clearTimeout(timer)
        rejectPromise(error)
      },
    )
  })
}

function createInputId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
}

function withoutRuntimeContext(turn: AgentTurn): AgentTurn {
  if (turn.metadata?.runtimeContext === undefined) return turn
  const metadata = { ...turn.metadata }
  delete metadata.runtimeContext
  return { ...turn, metadata }
}

function cloneCapabilitySelection(selection?: AgentCapabilitySelection): AgentCapabilitySelection | undefined {
  return selection?.items.length
    ? { items: selection.items.map(item => ({ ...item })) }
    : undefined
}

function sameCapabilitySelection(left?: AgentCapabilitySelection, right?: AgentCapabilitySelection): boolean {
  const leftKeys = (left?.items || []).map(item => `${item.type}:${item.id}`).sort()
  const rightKeys = (right?.items || []).map(item => `${item.type}:${item.id}`).sort()
  return leftKeys.length === rightKeys.length && leftKeys.every((key, index) => key === rightKeys[index])
}

function toInteractiveRequest(request: ReturnType<AgentRuntime['engine']['getPendingInteractiveRequests']>['active']): WorkbenchInteractiveRequest | null {
  if (!request) return null
  return {
    id: request.id,
    kind: request.kind,
    question: request.event.question,
    options: request.event.options,
    reason: request.event.reason,
    command: request.event.command,
    toolName: request.event.toolName,
    path: request.event.path,
    ui: request.event.ui,
  }
}

function requirePositiveInteger(value: unknown, name: string): number {
  if (!Number.isInteger(value) || Number(value) <= 0) throw new Error(`${name} must be a positive integer`)
  return Number(value)
}

function cloneMcpConfig(config: McpServerConfig): McpServerConfig {
  return {
    ...config,
    args: config.args ? [...config.args] : undefined,
    env: config.env ? { ...config.env } : undefined,
    httpHeaders: config.httpHeaders ? { ...config.httpHeaders } : undefined,
    enabledTools: config.enabledTools ? [...config.enabledTools] : undefined,
    disabledTools: config.disabledTools ? [...config.disabledTools] : undefined,
  }
}

const FINISHED_SUBAGENT_STATUSES = new Set(['completed', 'failed', 'stopped', 'interrupted', 'orphaned'])

function compactText(value: unknown, limit = 240): string {
  return typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit)
    : ''
}

function projectSubAgentEvidence(value: SubAgentEvidence): WorkbenchSubAgentEvidence {
  return {
    path: compactText(value.path, 500),
    startLine: Math.max(1, Math.floor(value.startLine || 1)),
    endLine: Math.max(1, Math.floor(value.endLine || value.startLine || 1)),
    preview: compactText(value.preview, 1_200),
    reason: compactText(value.reason, 500),
    kind: value.kind,
    confidence: value.confidence,
    symbol: compactText(value.symbol, 200) || undefined,
  }
}

function projectSubAgentResult(value: unknown): WorkbenchSubAgentDetail['result'] | undefined {
  if (!value || typeof value !== 'object') return undefined
  const result = value as Partial<SubAgentResult>
  if (typeof result.ok !== 'boolean') return undefined
  return {
    ok: result.ok,
    finalText: compactText(result.finalText, 20_000),
    turns: Math.max(0, Math.floor(result.turns || 0)),
    elapsedMs: Math.max(0, Math.floor(result.elapsedMs || 0)),
    truncated: result.truncated === true,
    error: compactText(result.error, 1_000) || undefined,
    evidence: Array.isArray(result.evidence) ? result.evidence.slice(0, 50).map(projectSubAgentEvidence) : [],
  }
}

function describeSubAgentEvent(event: unknown): { title: string; detail?: string; progress?: number; evidence?: WorkbenchSubAgentEvidence } {
  if (!event || typeof event !== 'object') return { title: '记录了一项进展' }
  const value = event as SubAgentEvent
  switch (value.type) {
    case 'turn_start':
      return { title: `开始第 ${value.turn} 轮`, detail: `最多 ${value.maxTurns} 轮`, progress: value.maxTurns > 0 ? Math.min(95, Math.round(((value.turn - 1) / value.maxTurns) * 100)) : 0 }
    case 'model_wait': return { title: '正在思考', detail: `第 ${value.turn} 轮` }
    case 'model_retry': return { title: '正在调整并重试', detail: compactText(value.reason, 320) }
    case 'model_response': return { title: '已形成下一步', detail: value.returnedTools.length ? `准备使用 ${value.returnedTools.join('、')}` : `第 ${value.turn} 轮完成` }
    case 'turn_complete': return { title: `第 ${value.turn} 轮完成`, detail: value.calls ? `完成 ${value.calls} 项操作` : '已完成分析', progress: Math.min(95, Math.max(5, value.turn * 12)) }
    case 'tool_call': return { title: `正在使用 ${compactText(value.tool, 80)}`, detail: `第 ${value.turn} 轮` }
    case 'tool_result': return { title: value.ok ? `${compactText(value.tool, 80)} 已完成` : `${compactText(value.tool, 80)} 未完成`, detail: compactText(value.summary, 500) }
    case 'evidence': return { title: '找到关键证据', detail: compactText(value.evidence.reason, 500), evidence: projectSubAgentEvidence(value.evidence) }
    case 'final': return { title: '已整理结果', detail: compactText(value.text, 900), progress: 100 }
    case 'error': return { title: '执行遇到问题', detail: compactText(value.message, 900) }
  }
  return { title: '运行记录已更新' }
}

function summarizeSubAgentTask(
  task: SubAgentTaskSnapshot,
  records: SubAgentTranscriptRecord[] = [],
  transcriptCount = 0,
): WorkbenchSubAgentSummary {
  const result = projectSubAgentResult(task.result)
  const finished = FINISHED_SUBAGENT_STATUSES.has(task.runtimeTask.status)
  let progress = finished ? 100 : task.runtimeTask.status === 'starting' ? 3 : 15
  let lastEvent: string | undefined
  for (const record of records) {
    if (record.type !== 'event') continue
    const presentation = describeSubAgentEvent(record.event)
    if (typeof presentation.progress === 'number') progress = Math.max(progress, presentation.progress)
    lastEvent = presentation.detail ? `${presentation.title} · ${presentation.detail}` : presentation.title
  }
  return {
    id: task.id,
    agentType: task.agentType,
    label: task.label,
    objective: task.objective,
    startedAt: task.startedAt,
    endedAt: task.runtimeTask.endedAt,
    updatedAt: task.runtimeTask.updatedAt,
    status: task.runtimeTask.status,
    error: task.runtimeTask.error,
    progress,
    transcriptCount,
    lastEvent,
    resultSummary: result ? compactText(result.finalText || result.error, 320) || undefined : undefined,
    retryOf: task.retryOf,
    retryable: finished,
  }
}

function projectSubAgentTimelineRecord(record: SubAgentTranscriptRecord, index: number) {
  if (record.type === 'start') {
    return { id: `start-${index}`, timestamp: record.timestamp, type: 'start' as const, title: '并行任务已启动', detail: record.task.objective }
  }
  if (record.type === 'event') {
    const presentation = describeSubAgentEvent(record.event)
    return { id: `event-${index}`, timestamp: record.timestamp, type: presentation.evidence ? 'evidence' as const : 'progress' as const, ...presentation }
  }
  if (record.type === 'result') {
    const result = projectSubAgentResult(record.result)
    return {
      id: `result-${index}`,
      timestamp: record.timestamp,
      type: 'result' as const,
      title: record.status === 'completed' ? '并行任务已完成' : record.status === 'stopped' ? '并行任务已停止' : '并行任务失败',
      detail: compactText(result?.finalText || record.error, 900) || undefined,
      status: record.status,
    }
  }
  if (record.type === 'join_policy') {
    return {
      id: `join-${index}`,
      timestamp: record.timestamp,
      type: 'state' as const,
      title: 'Join policy updated',
      detail: record.joinPolicy,
      status: record.joinPolicy,
    }
  }
  return {
    id: `state-${index}`,
    timestamp: record.timestamp,
    type: 'state' as const,
    title: record.status === 'completed' ? '状态已完成' : record.status === 'failed' ? '状态失败' : record.status === 'stopped' ? '状态已停止' : '状态已更新',
    detail: compactText(record.error, 900) || undefined,
    status: record.status,
  }
}

function validateApiProfile(
  input: WorkbenchSettingsUpdate['apiProfiles'][number],
  existing?: FluxAgentApiConfigProfile,
): FluxAgentApiConfigProfile {
  const id = typeof input.id === 'string' ? input.id.trim() : ''
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!id) throw new Error('Every API configuration needs an id')
  if (!name) throw new Error('Every API configuration needs a name')
  if (!FLUXAGENT_PROVIDERS.includes(input.provider)) throw new Error(`Unsupported provider: ${String(input.provider)}`)
  const baseUrl = typeof input.baseUrl === 'string' ? input.baseUrl.trim() : ''
  if (baseUrl) {
    try {
      new URL(baseUrl)
    } catch {
      throw new Error(`${name} has an invalid API URL`)
    }
  }
  const apiKey = typeof input.apiKey === 'string' && input.apiKey.trim()
    ? input.apiKey.trim()
    : existing?.apiKey || ''
  return createApiConfigProfile({
    ...existing,
    ...input,
    id,
    name,
    apiKey,
    baseUrl,
    model: typeof input.model === 'string' ? input.model.trim() : '',
    contextWindow: requirePositiveInteger(input.contextWindow, `${name} context window`),
    maxTokens: requirePositiveInteger(input.maxTokens, `${name} max tokens`),
    maxOutputTokens: input.maxOutputTokens === undefined
      ? undefined
      : requirePositiveInteger(input.maxOutputTokens, `${name} max output tokens`),
  })
}

function configFromSettingsUpdate(currentConfig: FluxAgentConfig, update: WorkbenchSettingsUpdate): FluxAgentConfig {
  if (!update || typeof update !== 'object' || !Array.isArray(update.apiProfiles)) {
    throw new Error('Invalid settings payload')
  }
  if (update.apiProfiles.length > 32) throw new Error('Too many API configurations')

  const currentProfiles = new Map(getApiConfigProfiles(currentConfig).map(profile => [profile.id, profile]))
  const ids = new Set<string>()
  const profiles = update.apiProfiles.map(input => {
    const profile = validateApiProfile(input, currentProfiles.get(input.id))
    if (ids.has(profile.id)) throw new Error(`Duplicate API configuration id: ${profile.id}`)
    ids.add(profile.id)
    return profile
  })
  if (profiles.length === 0) return createEmptyConfig()
  const activeApiConfigId = ids.has(update.activeApiConfigId || '')
    ? update.activeApiConfigId!
    : profiles[0].id
  return switchActiveApiConfig({
    ...currentConfig,
    apiConfigs: profiles,
    activeApiConfigId,
  }, activeApiConfigId)
}

function connectionChangeCarriedModel(
  currentConfig: FluxAgentConfig,
  nextConfig: FluxAgentConfig,
  update: WorkbenchSettingsUpdate,
): { profileId: string } | null {
  const nextProfile = getApiConfigProfiles(nextConfig).find(profile => profile.id === nextConfig.activeApiConfigId)
  const currentProfile = getApiConfigProfiles(currentConfig).find(profile => profile.id === nextProfile?.id)
  const input = update.apiProfiles.find(profile => profile.id === nextProfile?.id)
  if (!nextProfile || !currentProfile || !input) return null
  const connectionChanged = currentProfile.provider !== nextProfile.provider
    || currentProfile.baseUrl.replace(/\/+$/, '') !== nextProfile.baseUrl.replace(/\/+$/, '')
    || currentProfile.apiKey !== nextProfile.apiKey
  const inputModel = typeof input.model === 'string' ? input.model.trim() : ''
  if (!connectionChanged || (inputModel && inputModel !== currentProfile.model)) return null
  return { profileId: nextProfile.id }
}

function configWithDiscoveredModel(config: FluxAgentConfig, preset: ModelPreset): FluxAgentConfig {
  const activeApiConfigId = config.activeApiConfigId
  if (!activeApiConfigId) return config
  const profiles = getApiConfigProfiles(config).map(profile => profile.id === activeApiConfigId
    ? createApiConfigProfile({
      ...profile,
      model: preset.model,
      contextWindow: preset.contextWindow,
      maxTokens: preset.maxTokens,
      maxOutputTokens: preset.maxOutputTokens,
      modelCapabilities: {
        ...preset.capabilities,
        // Connection discovery enriches model metadata without changing the chosen wire protocol.
        ...(profile.modelCapabilities?.supportedEndpoints?.length
          ? { supportedEndpoints: [...profile.modelCapabilities.supportedEndpoints] } : {}),
      },
      modelMetadataSources: preset.metadataSources,
      reasoning: preset.reasoning,
    })
    : profile)
  return switchActiveApiConfig({ ...config, apiConfigs: profiles }, activeApiConfigId)
}

export class WorkbenchRuntime {
  readonly projects: ProjectService

  readonly artifacts: ArtifactService
  readonly plugins: PluginService
  readonly workspaceBinding?: WorkspaceBindingRecord
  readonly runtimeStoragePath?: string
  readonly workspaceOverlayRoot?: string

  private readonly listeners = new Set<WorkbenchEventListener>()

  private workbenchStreamTraceActive = false
  private readonly workbenchStreamTraceStages = new Map<string, number[]>()
  private readonly conversationCatalog: ConversationCatalog
  private readonly conversationRepositoryV2?: ConversationRepositoryV2
  private readonly workspaceBindingService?: WorkspaceBindingService
  private readonly conversationsRoot?: string
  private readonly userSkillsRoot?: string
  private readonly memoryRoot?: string
  private readonly memoryHistory?: ConversationMemoryHistory
  private memoryTimer: ReturnType<typeof setTimeout> | null = null
  private memoryController: AbortController | null = null
  private memoryMaintenance: Promise<void> | null = null
  private readonly globalMemoryRoot?: string
  private readonly runtimeLogsRoot?: string
  private readonly conversationRuntimes = new Map<string, WorkbenchConversationRuntime>()
  private readonly conversationRuntimeLoads = new Map<string, Promise<WorkbenchConversationRuntime>>()
  private readonly deletingConversations = new Set<string>()
  private activeConversationId = ''
  private platformInitialized = false

  private modelDiscoveryRefresh: Promise<void> | null = null
  private modelDiscoveryRefreshStartedAt = 0
  private pendingModelReconciliation: { config: FluxAgentConfig; profileId: string } | null = null
  private destroyed = false
  private destroyPromise: Promise<void> | null = null

  constructor(private readonly options: CreateWorkbenchRuntimeOptions) {
    const workspaceName = options.workspaceName ?? (basename(options.workspacePath) || 'workspace')
    const storagePath = options.storagePath || join(options.workspacePath, '.fluxagent', 'desktop-state')
    const profileStorage = options.profileStorage
    if (profileStorage) ensureProfileStorageLayout(profileStorage)
    const workspaceBindings = options.workspaceBindingService
      ?? (profileStorage ? new WorkspaceBindingService(profileStorage) : undefined)
    this.workspaceBindingService = workspaceBindings
    this.workspaceBinding = workspaceBindings?.ensureBound(options.workspacePath, workspaceName)
    this.workspaceOverlayRoot = this.workspaceBinding && workspaceBindings
      ? workspaceBindings.overlayRoot(this.workspaceBinding.id)
      : undefined
    this.runtimeStoragePath = options.runtimeStoragePath ?? (this.workspaceOverlayRoot ? join(this.workspaceOverlayRoot, 'runtime') : undefined)
    this.memoryRoot = this.workspaceOverlayRoot ? join(this.workspaceOverlayRoot, 'memory') : undefined
    this.globalMemoryRoot = profileStorage?.globalMemoryRoot
    this.runtimeLogsRoot = this.workspaceOverlayRoot ? join(this.workspaceOverlayRoot, 'runtime', 'runtime-logs') : undefined
    this.conversationsRoot = profileStorage?.conversationsRoot
    this.userSkillsRoot = profileStorage?.userSkillsRoot
    this.projects = new ProjectService(profileStorage?.projectsPath ?? join(storagePath, 'projects.json'))

    this.artifacts = new ArtifactService(
      profileStorage?.artifactsPath ?? join(storagePath, 'artifacts.json'),
      this.workspaceOverlayRoot ? { workspacePath: options.workspacePath, rootPath: this.workspaceOverlayRoot } : undefined,
    )
    this.plugins = new PluginService(
      profileStorage?.pluginsIndexPath ?? join(storagePath, 'plugins.json'),
      profileStorage?.pluginsRoot ?? join(storagePath, 'plugins'),
      options.workspacePath,
      () => this.emitSnapshot(),
    )
    this.conversationCatalog = sharedConversationCatalog(getConversationsDir(this.conversationsRoot))
    this.conversationRepositoryV2 = profileStorage
      ? new ConversationRepositoryV2(profileStorage.conversationsV2Root)
      : undefined
    if (this.conversationRepositoryV2 && this.workspaceBinding && profileStorage) {
      this.memoryHistory = new ConversationMemoryHistory(this.conversationRepositoryV2,
        join(profileStorage.globalMemoryRoot, 'recall-index'), this.workspaceBinding.id)
    }
    if (!options.workspaceTools) this.projects.recordOpened(options.workspacePath)
    const initial = this.createConversationRuntime(undefined, workspaceName)
    this.conversationRuntimes.set(initial.id, initial)
    this.activeConversationId = initial.id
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

  get runtime(): AgentRuntime {
    return this.activeConversationRuntime.runtime
  }

  get conversations(): ConversationManager {
    return this.activeConversationRuntime.conversations
  }

  private get activeConversationRuntime(): WorkbenchConversationRuntime {
    const runtime = this.conversationRuntimes.get(this.activeConversationId)
    if (!runtime) throw new Error('Active conversation runtime is unavailable')
    return runtime
  }

  private get activeRun(): Promise<void> | null {
    return this.activeConversationRuntime.activeRun
  }

  private set activeRun(value: Promise<void> | null) {
    this.activeConversationRuntime.activeRun = value
  }

  private get activeRunCapabilities(): AgentCapabilitySelection | undefined {
    return this.activeConversationRuntime.activeRunCapabilities
  }

  private set activeRunCapabilities(value: AgentCapabilitySelection | undefined) {
    this.activeConversationRuntime.activeRunCapabilities = value
  }

  private get currentRecovery(): WorkbenchSnapshot['conversation']['recovery'] {
    return this.activeConversationRuntime.currentRecovery
  }

  private set currentRecovery(value: WorkbenchSnapshot['conversation']['recovery']) {
    this.activeConversationRuntime.currentRecovery = value
  }

  private syncConversationCatalogRuntime(slot: WorkbenchConversationRuntime): ConversationMeta {
    const meta = slot.conversations.getCatalogMeta(slot.updatedAt)
    this.conversationCatalog.upsert(meta, slot.conversations.hasCatalogContent())
    return meta
  }

  private syncConversationCatalogFromRuntimes(): void {
    for (const slot of this.conversationRuntimes.values()) this.syncConversationCatalogRuntime(slot)
  }

  private listConversationCatalog(): ConversationMeta[] {
    const journalConversations = this.conversationCatalog.listAll()
    if (!this.conversationRepositoryV2) return journalConversations

    const bindings = new Map(
      (this.workspaceBindingService?.list().workspaces || []).map(workspace => [workspace.id, workspace]),
    )
    const v2 = this.conversationRepositoryV2.list({ limit: 200 }).conversations
      .filter(conversation => conversation.status !== 'archived')
      .map(conversation => ({
        id: conversation.id,
        title: conversation.title,
        titleSource: conversation.titleSource,
        workspacePath: conversation.workspaceId
          ? bindings.get(conversation.workspaceId)?.localPath || `fluxagent-unbound:${conversation.workspaceId}`
          : this.options.workspacePath,
        createdAt: conversation.createdAt,
        updatedAt: conversation.updatedAt,
        mode: conversation.mode,
        model: conversation.model,
        provider: conversation.provider,
        turnCount: conversation.turnCount,
      }))

    const merged = new Map(journalConversations.map(conversation => [conversation.id, conversation]))
    for (const conversation of v2) merged.set(conversation.id, conversation)
    return [...merged.values()].sort((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id))
  }

  /** Read current-project history without activating a conversation or changing its draft. */
  async readProjectTaskHistory() {
    this.assertAvailable()
    this.syncConversationCatalogFromRuntimes()
    const catalog = this.listConversationCatalog()
      .filter(item => sameWorkspacePath(item.workspacePath, this.options.workspacePath) && item.turnCount > 0)
      .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 8)
    return Promise.all(catalog.map(async item => {
      const live = this.conversationRuntimes.get(item.id)
      const turns = live?.runtime.engine.getFullConversationTurns()
        ?? (this.conversationRepositoryV2
          ? persistedConversationFromProjectionV2(this.conversationRepositoryV2.projection(item.id), this.options.workspacePath)?.turns
          : (await loadConversationAsync(item.id, this.conversationsRoot))?.turns)
        ?? []
      return { id: item.id, title: item.title, updatedAt: item.updatedAt,
        turns: redactComputerTurns(turns).filter(turn => (turn.role === 'user' || turn.role === 'assistant') && turn.metadata?.internal !== true)
          .slice(-6).map(turn => ({ role: turn.role, content: turn.content.slice(0, 1200) })) }
    }))
  }

  get workspacePath(): string {
    return this.options.workspacePath
  }

  get attachmentRoot(): string {
    return join(this.workspaceOverlayRoot ?? join(this.options.workspacePath, '.fluxagent'), 'attachments')
  }

  /** Sidebar state across workspaces, without copying transcripts or work projections. */
  getNavigationSnapshot(): Pick<WorkbenchSnapshot, 'conversations' | 'conversationCatalog' | 'conversationRuntimes'> & { workspace: { path: string } } {
    this.syncConversationCatalogFromRuntimes()
    const conversationCatalog = this.listConversationCatalog()
    return {
      workspace: { path: this.options.workspacePath },
      conversationCatalog,
      conversations: conversationCatalog.filter(conversation => sameWorkspacePath(conversation.workspacePath, this.options.workspacePath)),
      conversationRuntimes: [...this.conversationRuntimes.values()].map(runtime => ({
        conversationId: runtime.id,
        status: this.runtimeStatus(runtime),
        runState: runtime.runtime.engine.getRunState(),
        updatedAt: runtime.updatedAt,
      })),
    }
  }

  hasConversationRuntime(id: string): boolean {
    return this.conversationRuntimes.has(id)
  }

  getPendingInteractionRequests(): WorkbenchInteractiveRequest[] {
    const pending = this.runtime.engine.getPendingInteractiveRequests()
    return [pending.active, ...pending.queued]
      .map(toInteractiveRequest)
      .filter((request): request is WorkbenchInteractiveRequest => request !== null)
  }

  getSnapshot(): WorkbenchSnapshot {
    const pendingRequests = this.getPendingInteractionRequests()
    const runState = this.runtime.engine.getRunState()
    const status = this.runtimeStatus(this.activeConversationRuntime)
    const interactionState = this.conversations.getInteractionState()
    const activeSkillId = this.runtime.skillRuntime.getActiveSkillId()
    const ownerSessionId = this.runtime.sessionRegistry.getCurrentId()
    const fullConversationTurns = this.runtime.engine.getFullConversationTurns()
    const currentConversationId = this.conversations.getCurrentId()
    const navigation = this.getNavigationSnapshot()
    const artifacts = this.artifacts.list(this.options.workspacePath)
    const persistence = this.conversations.getPersistenceHealth()
    const modelUsage = this.conversations.getModelUsageSummary()
    const runtimeSummary: WorkbenchSnapshot['runtime'] = {
      status,
      configured: Boolean(this.options.config.apiKey && this.options.config.baseUrl && this.options.config.model),
      provider: this.options.config.provider,
      model: this.options.config.model,
      reasoning: this.options.config.reasoning ? { ...this.options.config.reasoning } : undefined,
      mode: this.activeConversationRuntime.pendingMode ?? this.runtime.engine.getMode(),
      approvalPolicy: this.activeConversationRuntime.pendingConfiguration?.[1]?.approvalPolicy ?? this.runtime.engine.getApprovalPolicy(),
      capabilityProfile: this.options.config.capabilityProfile,
      sandboxStatus: this.runtime.toolExecutor.getSandboxStatus?.(),
      runState,
      pendingRequests,
    }
    const runtimeTasks = this.runtime.runtimeTaskManager.listTasks({ ownerSessionId })
    const subagents = this.runtime.subAgentTaskManager.listTasks().map(task => {
      const transcript = this.runtime.subAgentTaskManager.readTranscript(task.id, { limit: 40 })
      return summarizeSubAgentTask(task, transcript.records, transcript.total)
    })
    const execution = this.runtime.engine.getWorkExecutionSnapshot()
    const currentExecution = execution.currentRunId
      ? execution.runs.find(run => run.id === execution.currentRunId)
      : execution.runs.at(-1)
    if (currentExecution) {
      for (const task of runtimeTasks) {
        const taskRunId = typeof task.metadata?.runId === 'string' ? task.metadata.runId : undefined
        const workRunId = typeof task.metadata?.workRunId === 'string' ? task.metadata.workRunId : taskRunId
        if (workRunId ? workRunId !== currentExecution.id : task.startedAt < currentExecution.startedAt - 1_000) continue
        const status = task.status === 'failed' || task.status === 'orphaned'
          ? 'failed'
          : ['completed', 'stopped', 'interrupted'].includes(task.status)
            ? task.status === 'completed' ? 'completed' : 'cancelled'
            : 'running'
        currentExecution.activities[`runtime-${task.id}`] = {
          id: `runtime-${task.id}`,
          runId: currentExecution.id,
          stepId: typeof task.metadata?.stepId === 'string' ? task.metadata.stepId : undefined,
          kind: task.presentation?.previewUrl ? 'browser' : 'service',
          title: task.presentation?.title || task.kind,
          detail: task.presentation?.detail,
          status,
          attempt: 1,
          startedAt: task.startedAt,
          updatedAt: task.updatedAt,
          completedAt: task.endedAt,
          metadata: { runtimeTaskId: task.id },
        }
      }
      for (const agent of subagents) {
        if (agent.startedAt < currentExecution.startedAt - 1_000) continue
        currentExecution.activities[`subagent-${agent.id}`] = {
          id: `subagent-${agent.id}`,
          runId: currentExecution.id,
          kind: 'subagent',
          title: agent.label || agent.agentType,
          detail: agent.lastEvent || agent.objective,
          status: agent.status === 'failed' || agent.status === 'orphaned'
            ? 'failed'
            : agent.status === 'completed'
              ? 'completed'
              : ['stopped', 'interrupted'].includes(agent.status) ? 'cancelled' : 'running',
          attempt: agent.retryOf ? 2 : 1,
          startedAt: agent.startedAt,
          updatedAt: agent.updatedAt,
          completedAt: agent.endedAt,
          error: agent.error,
          result: agent.resultSummary,
          metadata: { subagentId: agent.id, retryOf: agent.retryOf },
        }
        currentExecution.presentation = 'work'
      }
    }
    const activity: WorkbenchSnapshot['activity'] = {
      execution,
      activeTask: redactComputerActiveTask(this.runtime.engine.getTaskManager().getActiveTaskContext()),
      taskTree: this.runtime.engine.getTaskManager().getFullTree(),
      runtimeTasks,
      subagents,
      childSessions: this.runtime.engine.getChildAgentController()?.list(this.runtime.sessionRegistry.getCurrentId()) || [],
    }

    return {
      schemaVersion: 1,
      product: 'FluxAgent Workbench',
      platform: process.platform,
      workspace: {
        path: this.options.workspacePath,
        name: this.options.workspaceName ?? (basename(this.options.workspacePath) || 'workspace'),
      },
      runtime: runtimeSummary,
      conversation: {
        id: currentConversationId,
        turns: fullConversationTurns.map(turn => redactComputerTurn(withoutRuntimeContext(turn))),
        recovery: this.currentRecovery,
      },
      conversations: navigation.conversations,
      conversationCatalog: navigation.conversationCatalog,
      conversationRuntimes: navigation.conversationRuntimes,
      work: this.activeConversationRuntime.work.getProjectionSnapshot(),
      skills: this.runtime.skillRuntime.getAll().map(skill => ({
        id: skill.id,
        name: skill.name,
        command: skill.command,
        description: skill.description,
          category: skill.category,
          icon: skill.icon,
          filePath: skill.filePath,
          active: skill.id === activeSkillId,
        })),
      context: {
        ...(modelUsage ? { modelUsage } : {}),
        usage: this.runtime.engine.getContextUsage(),
        contextWindow: this.options.config.contextWindow,
        segments: redactComputerContextSegments(this.runtime.engine.getContextSegments(), fullConversationTurns),
        compaction: this.runtime.engine.getContextCompactionState(),
      },
      git: this.runtime.engine.getGitState(),
      activity,
      projects: this.projects.list(),

      artifacts,
      plugins: this.plugins.list(),
      draft: {
        text: interactionState.draft.text,
        attachments: interactionState.draft.attachments?.map(attachment => ({ ...attachment })) || [],
        files: interactionState.draft.files?.map(file => ({ ...file })) || [],
        pendingPastes: interactionState.draft.pendingPastes?.map(paste => ({ ...paste })) || [],
        capabilities: interactionState.draft.capabilities
          ? { items: interactionState.draft.capabilities.items.map(item => ({ ...item })) }
          : { items: [] },
      },
      persistence,
    }
  }

  async readChildSession(conversationId: string, agentId: string, cursor?: number) {
    const slot = await this.ensureConversationRuntime(conversationId)
    const controller = slot.runtime.engine.getChildAgentController()
    if (!controller) throw new Error('Child sessions are unavailable')
    return controller.read(agentId, conversationId, cursor)
  }

  async controlChildSession(input: { conversationId: string; agentId: string; action: 'message' | 'followup' | 'interrupt' | 'close' | 'respond'; message?: string; requestId?: string }) {
    const slot = await this.ensureConversationRuntime(input.conversationId)
    const controller = slot.runtime.engine.getChildAgentController()
    if (!controller) throw new Error('Child sessions are unavailable')
    const { agentId, conversationId } = input
    controller.get(agentId, conversationId)
    if (input.action === 'message') controller.message(agentId, conversationId, input.message || '')
    else if (input.action === 'followup') slot.runtime.engine.followupChildAgent(agentId, input.message || '')
    else if (input.action === 'interrupt') await slot.runtime.engine.stopSubAgentTask(agentId)
    else if (input.action === 'close') await slot.runtime.engine.closeChildAgent(agentId)
    else if (input.action === 'respond') {
      if (!controller.respond(agentId, conversationId, input.requestId || '', input.message || 'deny')) throw new Error('Child request is no longer pending')
    } else throw new Error('Unknown child action')
    this.emitSnapshot()
    return controller.get(agentId, conversationId)
  }

  readSubAgent(taskId: string, offset?: number, limit?: number): WorkbenchSubAgentDetail {
    this.assertAvailable()
    const task = this.runtime.subAgentTaskManager.getTask(taskId)
    if (!task) throw new Error(`Subagent task not found: ${taskId}`)
    const transcript = this.runtime.subAgentTaskManager.readTranscript(taskId, {
      offset,
      limit: limit === undefined ? 80 : Math.max(1, Math.min(200, Math.floor(limit))),
    })
    return {
      task: summarizeSubAgentTask(task, transcript.records, transcript.total),
      timeline: transcript.records.map((record, index) => projectSubAgentTimelineRecord(record, transcript.offset + index)),
      offset: transcript.offset,
      nextOffset: transcript.nextOffset,
      total: transcript.total,
      result: projectSubAgentResult(task.result),
    }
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
    runOptions: {
      approvalPolicy?: ApprovalPolicy

      forceQueue?: boolean
      allowSteering?: boolean
      requireSteering?: boolean
      slot?: WorkbenchConversationRuntime
    } = {},
  ): WorkbenchSubmitResult {
    this.assertAvailable()
    const slot = runOptions.slot ?? this.activeConversationRuntime
    if (slot.destroying) throw new Error('Conversation runtime is shutting down')
    if (slot.historyRewrite) throw new Error('Conversation history is being updated; wait for the edited message to restart')
    const text = prompt.trim()
    if (!text) throw new Error('Prompt cannot be empty')
    if (!this.options.config.apiKey) throw new Error('No API key is configured. Run `tf st` to configure a provider.')
    if (!this.options.config.model) throw new Error('No model is configured. Run `tf st` to choose a model.')
    if (!slot.conversations.isPersistenceHealthy()) {
      throw new Error('会话暂时无法保存，请先重试保存；如仍失败，可导出诊断数据。')
    }
    const requestedCapabilities = capabilities ?? slot.conversations.getInteractionState().draft.capabilities
    const selectedCapabilities = this.resolveCapabilitySelection(requestedCapabilities, slot)

    const inputId = createInputId('desktop-input')

    const hasActiveWork = Boolean(
      slot.activeRun
      || slot.runtime.engine.isRunning()
      || slot.runtime.engine.isContextCompacting(),
    )
    const hasQueuedInputs = this.getQueuedInputs(slot).length > 0
    if (hasActiveWork || hasQueuedInputs) {
      const canSteerWithCurrentCapabilities = sameCapabilitySelection(selectedCapabilities, slot.activeRunCapabilities)
      if (hasActiveWork && !runOptions.forceQueue && (slot === this.activeConversationRuntime || runOptions.allowSteering) && canSteerWithCurrentCapabilities && (!attachments || attachments.length === 0) && slot.runtime.engine.submitSteeringMessage(text, inputId)) {
        return { status: 'steering', inputId }
      }
      if (runOptions.requireSteering) throw new Error('The target conversation is not accepting steering messages')
      const queuedInput: ConversationQueuedInput = {
        id: inputId,
        prompt: text,
        attachments,
        capabilities: selectedCapabilities,
        approvalPolicy: runOptions.approvalPolicy,

      }
      this.enqueueInputDurably(slot, queuedInput)
      if (!hasActiveWork) this.startNextQueuedPromptIfIdle(slot)
      return { status: 'queued', inputId }
    }

    if (runOptions.requireSteering) throw new Error('The target conversation is not accepting steering messages')
    this.startPrompt(text, attachments, selectedCapabilities, inputId, runOptions.approvalPolicy, slot)
    return { status: 'started', inputId }
  }

  async submitPromptToConversation(
    conversationId: string,
    prompt: string,
    attachments?: AgentAttachment[],
    capabilities?: AgentCapabilitySelection,
    mode: 'turn' | 'queue' | 'steer' = 'turn',
  ): Promise<WorkbenchSubmitResult> {
    const slot = await this.ensureConversationRuntime(conversationId)
    return this.submitPrompt(prompt, attachments, capabilities, {
      slot,
      forceQueue: mode !== 'steer',
      allowSteering: mode === 'steer',
      requireSteering: mode === 'steer',
    })
  }

  async resendFromTurn(turnId: string, prompt: string): Promise<WorkbenchSubmitResult> {
    this.assertAvailable()
    const slot = this.activeConversationRuntime
    if (slot.destroying) throw new Error('Conversation runtime is shutting down')
    if (slot.historyRewrite) throw new Error('Another edited message is already being applied')
    const text = prompt.trim()
    if (!text) throw new Error('Prompt cannot be empty')
    if (!this.options.config.apiKey) throw new Error('No API key is configured. Run `tf st` to configure a provider.')
    if (!this.options.config.model) throw new Error('No model is configured. Run `tf st` to choose a model.')
    if (!slot.conversations.isPersistenceHealthy()) {
      throw new Error('会话暂时无法保存，请先重试保存；如仍失败，可导出诊断数据。')
    }
    if (this.getQueuedInputs(slot).length > 0) throw new Error('Cannot edit a message while another input is queued')

    const turns = slot.runtime.engine.getFullConversationTurns()
    const turnIndex = turns.findIndex(turn => turn.id === turnId && turn.role === 'user')
    if (turnIndex < 0) throw new Error('The message is no longer available to edit')
    const original = turns[turnIndex]!
    const retainedTurns = turns.slice(0, turnIndex)
    const attachments = original.metadata?.attachments?.map(attachment => ({ ...attachment }))
    const capabilities = this.resolveCapabilitySelection(original.metadata?.capabilities)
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
        await this.stopConversationRun(slot, '停止当前任务超时，原消息尚未改写；请重试停止任务后再编辑。')
      }
      if (this.destroyed || slot.destroying) throw new Error('Conversation runtime is shutting down')

      let rewritePersisted = false
      try {
        slot.work.replaceFromTurns(rewrittenTurns)
        slot.conversations.replaceCanonicalEvents(slot.work.log.getEvents())
        slot.runtime.engine.restoreFromTurns(rewrittenTurns, {
          emitRunState: false,
          emitRuntimeEvents: false,
        })
        slot.runtime.engine.setContextSegments([])
        slot.runtime.engine.setContextReservoir([])
        slot.runtime.engine.setContextCompactionState(null)
        slot.currentRecovery = undefined
        slot.conversations.rewriteCurrentSnapshot()
        rewritePersisted = true
        slot.updatedAt = Date.now()
        this.emitSnapshot()
        this.startPrompt(text, attachments, capabilities, turnId, undefined, slot, false, true)
        return { status: 'started', inputId: turnId }
      } catch (error) {
        if (slot.activeRun || slot.runtime.engine.isRunning() || slot.runtime.engine.isContextCompacting()) {
          try {
            await this.stopConversationRun(slot, '停止编辑后的任务超时，无法安全回滚消息。')
          } catch (stopError) {
            throw new AggregateError([error, stopError], 'Edited message could not be rolled back safely', { cause: stopError })
          }
        }
        if (this.destroyed || slot.destroying) throw error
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
        this.emitSnapshot()
        throw error
      }
    })
    slot.historyRewrite = rewrite
    this.emitSnapshot()
    try {
      return await rewrite
    } finally {
      if (slot.historyRewrite === rewrite) slot.historyRewrite = null
      this.emitSnapshot()
    }
  }

  stop(): boolean {
    return this.stopConversation(this.activeConversationId)
  }

  stopConversation(id: string): boolean {
    const slot = this.conversationRuntimes.get(id)
    if (!slot || (!slot.runtime.engine.isRunning() && !slot.runtime.engine.isContextCompacting())) return false
    slot.runtime.engine.abort()
    return true
  }

  pause(): boolean {
    return this.runtime.engine.pause()
  }

  pauseConversation(id: string): boolean {
    const slot = this.conversationRuntimes.get(id)
    return slot?.runtime.engine.pause() ?? false
  }

  resumeConversation(id: string): boolean {
    const slot = this.conversationRuntimes.get(id)
    if (!slot) return false
    if (slot.runtime.engine.getRunControlSnapshot().paused) this.applyPendingConfiguration(slot)
    return slot.runtime.engine.resume()
  }

  resume(): boolean {
    return this.resumeConversation(this.activeConversationId)
  }

  controlWorkStep(taskId: string, action: import('@fluxos/contracts/workExecutionTypes').WorkStepControlAction) {
    this.assertAvailable()
    const task = this.runtime.engine.getTaskManager().getTask(taskId)
    if (!this.runtime.engine.controlWorkStep(taskId, action)) throw new Error(`Work step not found: ${taskId}`)
    if (action === 'retry' && task) {
      this.submitPrompt(`重试并完成工作步骤「${task.title}」。先检查上次失败的证据，修正原因后重新验收；不要把单次工具失败当作步骤最终失败。`)
    }
    const snapshot = this.getSnapshot()
    this.emit({ type: 'snapshot', snapshot })
    return { taskId, action, snapshot }
  }

  resolveRequest(requestId: string, response: string): boolean {
    this.assertAvailable()
    return this.runtime.engine.submitAskUserResponse(response, requestId)
  }

  async resolveRequestForConversation(conversationId: string, requestId: string, response: string): Promise<boolean> {
    this.assertAvailable()
    const slot = await this.ensureConversationRuntime(conversationId)
    return slot.runtime.engine.submitAskUserResponse(response, requestId)
  }

  setMode(mode: AgentMode): WorkbenchSnapshot {
    this.assertAvailable()
    const slot = this.activeConversationRuntime
    slot.pendingMode = mode
    if (!this.conversationConfigurationBusy(slot)) this.applyPendingConfiguration(slot)
    const snapshot = this.getSnapshot()
    this.emit({ type: 'snapshot', snapshot })
    return snapshot
  }

  private conversationConfigurationBusy(slot: WorkbenchConversationRuntime): boolean {
    return Boolean(slot.activeRun || slot.historyRewrite || slot.runtime.engine.isRunning() || slot.runtime.engine.isContextCompacting())
  }

  private configureConversation(slot: WorkbenchConversationRuntime, ...configuration: Parameters<AgentRuntime['applyConfiguration']>): void {
    slot.pendingConfiguration = configuration
    if (!this.conversationConfigurationBusy(slot)) this.applyPendingConfiguration(slot)
  }

  private applyPendingConfiguration(slot: WorkbenchConversationRuntime): void {
    // Saved preferences belong to the next run or explicit resume boundary.
    if (slot.pendingConfiguration) {
      const configuration = slot.pendingConfiguration
      slot.pendingConfiguration = undefined
      slot.runtime.applyConfiguration(...configuration)
    }
    if (slot.pendingMode !== undefined) {
      const mode = slot.pendingMode
      slot.pendingMode = undefined
      slot.runtime.engine.setMode(mode)
    }
  }

  async getSettings(forceModels = false): Promise<WorkbenchSettingsSnapshot> {
    this.assertAvailable()
    const config = this.options.config
    const discovery = await discoverModelPresets(config, forceModels ? { force: true } : { cacheOnly: true })
    const settingsConfig = this.reconcilePendingModelDiscovery(config, discovery)
    if (!forceModels) this.scheduleModelDiscoveryRefresh()
    return this.settingsSnapshot(discovery, settingsConfig, !forceModels && Boolean(this.modelDiscoveryRefresh))
  }

  async previewSettingsModels(update: WorkbenchSettingsUpdate): Promise<WorkbenchSettingsSnapshot> {
    this.assertAvailable()
    const config = configFromSettingsUpdate(this.options.config, update)
    const discovery = await discoverModelPresets(config, { force: true })
    return this.settingsSnapshot(discovery, config)
  }

  private settingsSnapshot(
    discovery: Awaited<ReturnType<typeof discoverModelPresets>>,
    config = this.options.config,
    refreshing = false,
  ): WorkbenchSettingsSnapshot {
    const activeModelKey = config.model.trim().toLowerCase()
    return {
      schemaVersion: 1,
      activeApiConfigId: config.activeApiConfigId,
      memoryPolicy: this.runtime.toolExecutor.memoryMaintenanceStatus()?.policy,
      approvalPolicy: config.approvalPolicy,
      capabilityProfile: config.capabilityProfile ?? 'workspace-write',
      sandbox: normalizeSandboxConfig(config.sandbox),
      sandboxStatus: this.runtime.toolExecutor.getSandboxStatus?.(),
      gitEnabled: config.gitEnabled !== false,
      apiProfiles: getApiConfigProfiles(config).map(({ apiKey, ...profile }) => ({
        ...profile,
        hasApiKey: Boolean(apiKey),
        apiKeyPreview: maskedApiKey(apiKey),
      })),
      models: discovery.models.map(model => {
        // A relay often reports only `reasoning: true` and omits effort
        // details. Preserve richer capability metadata already learned for
        // the active model instead of replacing it with a false fixed state.
        const capabilities = model.model.trim().toLowerCase() === activeModelKey
          ? {
              ...config.modelCapabilities,
              ...model.capabilities,
              reasoningEfforts: model.capabilities?.reasoningEfforts?.length
                ? model.capabilities.reasoningEfforts
                : config.modelCapabilities?.reasoningEfforts,
            }
          : model.capabilities
        return {
          ...model,
          capabilities,
          reasoningCapabilities: getModelReasoningCapabilities(
            model.model,
            model.provider,
            capabilities,
          ),
        }
      }),
      modelDiscovery: {
        source: discovery.source,
        stale: discovery.stale,
        fetchedAt: discovery.fetchedAt,
        refreshing,
        error: discovery.error,
      },
      profile: productPersonalization(loadProfile()),
      skills: this.getSnapshot().skills,
      mcpServers: this.getMcpServerSummaries(),
      projectMcp: this.projectMcpTrust(),
      plugins: this.plugins.list(),
    }
  }

  private scheduleModelDiscoveryRefresh(): void {
    if (this.destroyed || !this.options.config.baseUrl || this.modelDiscoveryRefresh) return
    const now = Date.now()
    if (now - this.modelDiscoveryRefreshStartedAt < MODEL_DISCOVERY_BACKGROUND_REFRESH_INTERVAL_MS) return
    this.modelDiscoveryRefreshStartedAt = now
    const config = this.options.config
    let completedConfig = config
    const refresh = discoverModelPresets(config, { force: true })
      .then(discovery => {
        if (this.destroyed || this.options.config !== config) return
        completedConfig = this.reconcilePendingModelDiscovery(config, discovery)
        this.emit({ type: 'settings-updated', settings: this.settingsSnapshot(discovery, completedConfig) })
      })
      .catch(async () => {
        if (this.destroyed || this.options.config !== config) return
        const cached = await discoverModelPresets(config, { cacheOnly: true })
        if (this.destroyed || this.options.config !== config) return
        this.emit({ type: 'settings-updated', settings: this.settingsSnapshot({ ...cached, stale: true, error: cached.error || '模型获取失败，请重试。' }, config) })
      })
      .finally(() => {
        if (this.modelDiscoveryRefresh !== refresh) return
        this.modelDiscoveryRefresh = null
        if (!this.destroyed && this.options.config !== completedConfig) {
          this.modelDiscoveryRefreshStartedAt = 0
          this.scheduleModelDiscoveryRefresh()
        }
      })
    this.modelDiscoveryRefresh = refresh
  }

  private reconcilePendingModelDiscovery(
    config: FluxAgentConfig,
    discovery: Awaited<ReturnType<typeof discoverModelPresets>>,
  ): FluxAgentConfig {
    const pending = this.pendingModelReconciliation
    if (!pending || pending.config !== config || discovery.source !== 'network') return config
    const activeProfile = getApiConfigProfiles(config).find(profile => profile.id === pending.profileId)
    if (!activeProfile) {
      this.pendingModelReconciliation = null
      return config
    }
    const selected = discovery.models.find(model => (
      model.availability === 'api' && model.model.toLowerCase() === activeProfile.model.toLowerCase()
    )) ?? discovery.models.find(model => model.availability === 'api')
    this.pendingModelReconciliation = null
    if (!selected) return config

    const savedConfig = (this.options.persistConfig ?? saveConfig)(configWithDiscoveredModel(config, selected))
    this.options.config = savedConfig
    const profile = productPersonalization(loadProfile())
    for (const slot of this.conversationRuntimes.values()) {
      this.configureConversation(slot, savedConfig, {
        profile,
        approvalPolicy: savedConfig.approvalPolicy,
        capabilityProfile: savedConfig.capabilityProfile,
      })
      slot.conversations.updateConfig(savedConfig)
    }
    for (const slot of this.conversationRuntimes.values()) this.startNextQueuedPromptIfIdle(slot)
    this.emit({ type: 'snapshot', snapshot: this.getSnapshot() })
    return savedConfig
  }

  async initializePlatform(): Promise<void> {
    await Promise.all([
      this.conversationCatalog.initialize(),
      ...[...this.conversationRuntimes.values()].map(runtime => this.initializeConversationRuntime(runtime)),
    ])
    this.platformInitialized = true
    this.scheduleMemoryMaintenance(30000)
    this.syncConversationCatalogFromRuntimes()
    for (const slot of this.conversationRuntimes.values()) this.startNextQueuedPromptIfIdle(slot)

    this.emitSnapshot()
  }

  listPlugins() {
    return this.plugins.list()
  }

  inspectPlugin(path: string) {
    return this.plugins.inspectDirectory(path)
  }

  async installPlugin(path: string, approvedPermissions: import('@fluxos/contracts/pluginTypes').PluginPermission[]) {
    const snapshot = await this.plugins.installFromDirectory(path, approvedPermissions)
    this.emitSnapshot()
    return snapshot
  }

  async setPluginEnabled(id: string, enabled: boolean) {
    const snapshot = await this.plugins.setEnabled(id, enabled)
    for (const slot of this.conversationRuntimes.values()) {
      slot.runtime.skillRuntime.reload()
      slot.runtime.engine.reloadAgents()
      this.syncSkills(slot)
    }
    this.emitSnapshot()
    return snapshot
  }

  async uninstallPlugin(id: string) {
    const snapshot = await this.plugins.uninstall(id)
    for (const slot of this.conversationRuntimes.values()) {
      slot.runtime.skillRuntime.reload()
      slot.runtime.engine.reloadAgents()
      this.syncSkills(slot)
    }
    this.emitSnapshot()
    return snapshot
  }

  async saveSettings(update: WorkbenchSettingsUpdate): Promise<WorkbenchSettingsSaveResult> {
    this.assertAvailable()
    const nextMcpSettings = update.mcpServers ? this.validateMcpSettings(update.mcpServers) : undefined
    const mcpChanged = nextMcpSettings && !isDeepStrictEqual(
      nextMcpSettings,
      this.validateMcpSettings(Object.entries(this.loadMcp().mcpServers)
        .map(([name, config]) => ({ ...config, name }))),
    )
    if (mcpChanged && this.loadMcp().untrustedProjectServers.length) {
      // Saving writes the project file from the visible list and would drop the repository's entries.
      throw new Error('这个项目自带尚未信任的 MCP 服务，请先在设置里决定是否信任，再修改 MCP 连接')
    }
    if (mcpChanged && [...this.conversationRuntimes.values()].some(slot => this.conversationConfigurationBusy(slot))) {
      throw new Error('MCP 连接仍被任务使用，请在任务结束后更新连接设置')
    }
    if (update.memoryPolicy) {
      this.memoryController?.abort()
      this.runtime.toolExecutor.memorySetPolicy(update.memoryPolicy)
    }
    const currentConfig = this.options.config
    let nextConfig = configFromSettingsUpdate(currentConfig, update)
    const pendingModelReconciliation = connectionChangeCarriedModel(currentConfig, nextConfig, update)
    const approvalPolicy = normalizeApprovalPolicy(update.approvalPolicy, this.options.config.approvalPolicy)
    const capabilityProfile = resolveCapabilityProfileForApproval(
      approvalPolicy,
      update.capabilityProfile,
      this.options.config.capabilityProfile,
    )
    const sandbox = normalizeSandboxConfig(
      update.sandbox
        ? {
          ...normalizeSandboxConfig(this.options.config.sandbox),
          ...update.sandbox,
          filesystem: {
            ...normalizeSandboxConfig(this.options.config.sandbox).filesystem,
            ...(update.sandbox.filesystem ?? {}),
          },
          network: {
            ...normalizeSandboxConfig(this.options.config.sandbox).network,
            ...(update.sandbox.network ?? {}),
          },
        }
        : this.options.config.sandbox,
    )
    const savedConfig = (this.options.persistConfig ?? saveConfig)({
      ...nextConfig,
      approvalPolicy,
      capabilityProfile,
      sandbox,
      gitEnabled: update.gitEnabled !== false,
    })
    const savedProfile = saveProfile(productPersonalization({ ...loadProfile(), ...update.profile }))
    if (mcpChanged && nextMcpSettings) {
      const digest = saveProjectMcpSettings(this.options.workspacePath, nextMcpSettings)
      if (digest) this.recordProjectMcpTrust(digest)
      await this.applyMcpSettings(nextMcpSettings)
    }
    this.options.config = savedConfig
    this.pendingModelReconciliation = pendingModelReconciliation
      ? { config: savedConfig, profileId: pendingModelReconciliation.profileId }
      : null
    if (pendingModelReconciliation) this.modelDiscoveryRefreshStartedAt = 0
    for (const slot of this.conversationRuntimes.values()) {
      this.configureConversation(slot, savedConfig, {
        profile: savedProfile,
        approvalPolicy,
        capabilityProfile,
        sandbox,
      })
      slot.conversations.updateConfig(savedConfig)
    }
    for (const slot of this.conversationRuntimes.values()) this.startNextQueuedPromptIfIdle(slot)
    const snapshot = this.getSnapshot()
    this.emit({ type: 'snapshot', snapshot })
    return {
      settings: await this.getSettings(false),
      snapshot,
    }
  }

  async newConversation(): Promise<WorkbenchConversationResult> {
    this.assertAvailable()
    this.conversations.persist(true)
    const runtime = await this.initializeNewConversationRuntime(this.activeConversationRuntime.pendingMode ?? this.runtime.engine.getMode())
    this.assertAvailable()
    this.activeConversationId = runtime.id
    const id = runtime.id
    const snapshot = this.getSnapshot()
    this.emit({ type: 'snapshot', snapshot })
    return { id, snapshot }
  }

  private initializeNewConversationRuntime(mode?: AgentMode): Promise<WorkbenchConversationRuntime> {
    const slot = this.createConversationRuntime(undefined, undefined, mode)
    // Track initialization before it can yield: shutdown must join its cleanup,
    // and other callers must not execute against a half-initialized conversation.
    const load = Promise.resolve().then(async () => {
      try {
        this.assertAvailable()
        if (this.platformInitialized) await this.initializeConversationRuntime(slot)
        this.assertAvailable()
        this.conversationRuntimes.set(slot.id, slot)
        return slot
      } catch (error) {
        try {
          await this.destroyConversationRuntime(slot)
        } catch (cleanupError) {
          throw new AggregateError([error, cleanupError], `Conversation ${slot.id} initialization and cleanup failed`, { cause: cleanupError })
        }
        throw error
      }
    })
    this.conversationRuntimeLoads.set(slot.id, load)
    return load.finally(() => {
      if (this.conversationRuntimeLoads.get(slot.id) === load) this.conversationRuntimeLoads.delete(slot.id)
    })
  }

  async switchConversation(id: string, options: { startQueuedPrompt?: boolean; publishSnapshot?: boolean } = {}): Promise<WorkbenchConversationResult> {
    this.assertAvailable()
    const runtime = await this.ensureConversationRuntime(id)
    this.activeConversationId = id
    if (options.startQueuedPrompt !== false) this.startNextQueuedPromptIfIdle(runtime)
    const snapshot = this.getSnapshot()
    if (options.publishSnapshot !== false) this.emit({ type: 'snapshot', snapshot })
    return { id, snapshot }
  }

  private async ensureConversationRuntime(id: string): Promise<WorkbenchConversationRuntime> {
    this.assertAvailable()
    if (this.deletingConversations.has(id)) throw new Error('Conversation is being deleted')
    const pending = this.conversationRuntimeLoads.get(id)
    if (pending) return pending
    const existing = this.conversationRuntimes.get(id)
    if (existing) return existing
    // Publish the shared promise before any initialization code can reenter.
    const load = Promise.resolve().then(() => this.loadConversationRuntime(id))
    this.conversationRuntimeLoads.set(id, load)
    try {
      return await load
    } finally {
      if (this.conversationRuntimeLoads.get(id) === load) this.conversationRuntimeLoads.delete(id)
    }
  }

  private async loadConversationRuntime(id: string): Promise<WorkbenchConversationRuntime> {
    this.assertAvailable()
    if (this.deletingConversations.has(id)) throw new Error('Conversation is being deleted')
    const runtime = this.createConversationRuntime(id)
    try {
      const conversation = await runtime.conversations.loadCurrentAsync()
      this.assertAvailable()
      if (this.deletingConversations.has(id)) throw new Error('Conversation is being deleted')
      if (!conversation) throw new Error(`Conversation not found in this workspace: ${id}`)
      runtime.currentRecovery = conversation.recovery ? { ...conversation.recovery } : undefined
      runtime.updatedAt = conversation.updatedAt
      if (conversation.canonicalEvents?.length) {
        const restoredLastSeq = conversation.canonicalEvents.at(-1)?.seq ?? 0
        runtime.work.replaceFromEvents(conversation.canonicalEvents, conversation.turns)
        for (const event of runtime.work.log.getEvents()) {
          if (event.seq > restoredLastSeq) runtime.conversations.recordCanonicalEvent(event)
        }
      } else {
        runtime.work.replaceFromTurns(conversation.turns)
        runtime.conversations.replaceCanonicalEvents(runtime.work.log.getEvents())
      }
      this.restorePersistedQueue(runtime)
      if (this.platformInitialized) await this.initializeConversationRuntime(runtime)
      this.assertAvailable()
      if (this.deletingConversations.has(id)) throw new Error('Conversation is being deleted')
      this.conversationRuntimes.set(id, runtime)
      this.syncConversationCatalogRuntime(runtime)
      return runtime
    } catch (error) {
      if (this.conversationRuntimes.get(id) === runtime) this.conversationRuntimes.delete(id)
      try {
        await this.destroyConversationRuntime(runtime)
      } catch (cleanupError) {
        const failure = new AggregateError([error, cleanupError], `Conversation ${id} initialization and cleanup failed`, { cause: cleanupError })
        throw failure
      }
      throw error
    }
  }

  async deleteConversation(id: string): Promise<boolean> {
    this.assertAvailable()
    if (this.deletingConversations.has(id)) throw new Error('Conversation is already being deleted')
    this.deletingConversations.add(id)
    try {
      // A loader observes the deletion marker before registering or launching.
      await this.conversationRuntimeLoads.get(id)?.catch(() => undefined)
      this.assertAvailable()
      const target = this.conversationRuntimes.get(id)
      if (target && this.runtimeStatus(target) !== 'ready' && this.runtimeStatus(target) !== 'error') {
        throw new Error(id === this.activeConversationId
          ? 'Cannot delete the active conversation while the agent is running'
          : 'Cannot delete a conversation while its agent is running')
      }
      if (target) {
        if (this.activeConversationId === id) {
          const next = [...this.conversationRuntimes.values()].filter(slot => slot.id !== id)
            .sort((left, right) => right.updatedAt - left.updatedAt)[0]
            || await this.initializeNewConversationRuntime()
          this.assertAvailable()
          this.activeConversationId = next.id
        }
        this.conversationRuntimes.delete(id)
        await this.destroyConversationRuntime(target)
      }
      const stored = this.conversationRepositoryV2?.projection(id).conversation
      const archived = Boolean(stored && stored.status !== 'archived')
      if (stored && archived) {
        const at = Date.now()
        this.conversationRepositoryV2!.append([{
          eventId: conversationV2IdFactory(id).stable('archive', id, at),
          profileId: stored.profileId, conversationId: id, workspaceId: stored.workspaceId ?? undefined,
          source: 'user', provenance: 'live', type: 'conversation.archived', at, payload: { archivedAt: at },
        }])
      }
      const deleted = await deleteConversationAsync(id, this.conversationsRoot)
      if (deleted || archived || target) {
        this.conversationCatalog.remove(id)
        this.emitSnapshot()
      }
      return deleted || archived || Boolean(target)
    } finally {
      this.deletingConversations.delete(id)
    }
  }

  async renameConversation(id: string, title: string, source: 'custom' | 'generated' = 'custom'): Promise<boolean> {
    this.assertAvailable()
    const indexed = this.conversationCatalog.get(id)
    const target = this.conversationRuntimes.get(id)
    let renamed = false
    if (target) {
      renamed = await target.conversations.renameAsync(id, title, source)
      if (renamed) {
        target.updatedAt = Date.now()
        this.syncConversationCatalogRuntime(target)
      }
    } else {
      const requestedTitle = title.trim().replace(/\s+/g, ' ').slice(0, 80)
      const updatedAt = Date.now()
      if (requestedTitle) {
        const stored = this.conversationRepositoryV2?.projection(id).conversation
        if (stored && stored.status !== 'archived') {
          this.conversationRepositoryV2!.append([{
            eventId: conversationV2IdFactory(id).stable('rename', id, requestedTitle, updatedAt),
            profileId: stored.profileId, conversationId: id, workspaceId: stored.workspaceId ?? undefined,
            source: 'user', provenance: 'live', type: 'conversation.renamed', at: updatedAt,
            payload: { title: requestedTitle, titleSource: source },
          }])
          renamed = true
        } else if (!stored && indexed) {
          const next = { ...indexed, title: requestedTitle, titleSource: source, updatedAt }
          renamed = updateConversationMetadata(next, this.conversationsRoot)
          if (renamed) this.conversationCatalog.upsert(next)
        }
      }
    }
    if (renamed) this.emitSnapshot()
    return renamed
  }

  recordDraft(draft: WorkbenchDraftSnapshot | string): boolean {
    const next = typeof draft === 'string'
      ? { text: draft, attachments: [], files: [], pendingPastes: [], capabilities: { items: [] } }
      : draft
    return this.conversations.recordDraftState({
      text: next.text,
      attachments: next.attachments.map(attachment => ({ ...attachment })),
      files: next.files.map(file => ({ ...file })),
      pendingPastes: next.pendingPastes.map(paste => ({ ...paste })),
      capabilities: { items: (next.capabilities?.items || []).map(item => ({ ...item })) },
    })
  }

  listCommands(): WorkbenchCommandDefinition[] {
    return [
      ...listWorkbenchCommands(),
      ...(this.options.workspaceTools ? [] : this.plugins.listCommands()).map(command => ({
        id: `plugin:${command.pluginId}:${command.id}` as WorkbenchCommandId,
        title: command.title,
        detail: command.detail,
        group: 'Tools' as const,
        keywords: ['plugin', command.pluginId, command.id, command.title],
      })),
    ]
  }

  async executeCommand(command: WorkbenchCommandId): Promise<WorkbenchCommandResult> {
    if (command.startsWith('plugin:')) {
      if (this.options.workspaceTools) throw new Error('Local plugin commands are unavailable in an SSH workspace')
      const [, pluginId, ...commandParts] = command.split(':')
      if (!pluginId || commandParts.length === 0) throw new Error('Invalid plugin command')
      const result = await this.plugins.executeCommand(pluginId, commandParts.join(':'), this.activeConversationId)
      return { message: typeof result === 'string' ? result : JSON.stringify(result) }
    }
    switch (command) {
      case 'mode.vibe': return { snapshot: this.setMode('vibe'), message: '已切换到 Vibe' }
      case 'mode.plan': return { snapshot: this.setMode('plan'), message: '已切换到 Plan' }
      case 'run.pause': return { message: this.pause() ? '任务已暂停' : '当前没有可暂停的任务', snapshot: this.getSnapshot() }
      case 'run.resume': return { message: this.resume() ? '任务已继续' : '当前任务未暂停', snapshot: this.getSnapshot() }
      case 'run.stop': return { message: this.stop() ? '正在停止任务' : '当前没有运行中的任务' }
      case 'context.open': return { open: 'context' }
      case 'context.compact':
        await this.compactContext()
        return { message: '上下文压缩完成', open: 'context', snapshot: this.getSnapshot() }
      case 'git.open': return { open: 'git' }
      case 'git.refresh':
        await this.refreshGit()
        return { message: 'Git 状态已刷新', open: 'git', snapshot: this.getSnapshot() }
      case 'activity.open': return { open: 'activity' }
      case 'mcp.open': return { open: 'mcp' }
      case 'skills.open': return { open: 'skills' }
      case 'conversation.new': {
        const result = await this.newConversation()
        return { message: '已新建任务', snapshot: result.snapshot }
      }
      case 'flow.retry': {
        const health = this.retryPersistence()
        return { message: health.status === 'healthy' ? '会话存储已恢复' : health.error || '会话存储仍不可用', snapshot: this.getSnapshot() }
      }
      case 'flow.export': return { message: this.exportRecoveryBundle() }
      default: throw new Error(`Unsupported workbench command: ${String(command)}`)
    }
  }

  async compactContext(): Promise<void> {
    this.assertIdle('compact context')
    const slot = this.activeConversationRuntime
    try {
      await slot.runtime.engine.compactContext()
    } finally {
      this.startNextQueuedPromptIfIdle(slot)
      this.emitSnapshot()
    }
  }

  async refreshGit(): Promise<void> {
    this.assertAvailable()
    await this.runtime.engine.initializeGit(true)
    this.emitSnapshot()
  }

  async stageGit(paths: string[]): Promise<WorkbenchGitActionResult> {
    this.assertIdle('stage Git paths')
    const result = await this.runtime.engine.stageGitPaths(paths)
    this.emitSnapshot()
    return { result, snapshot: this.getSnapshot() }
  }

  async unstageGit(paths: string[]): Promise<WorkbenchGitActionResult> {
    this.assertIdle('unstage Git paths')
    const result = await this.runtime.engine.unstageGitPaths(paths)
    this.emitSnapshot()
    return { result, snapshot: this.getSnapshot() }
  }

  async commitGit(message: string, paths?: string[]): Promise<WorkbenchGitActionResult> {
    this.assertIdle('create a Git commit')
    const result = await this.runtime.engine.commitGit(message, paths)
    this.emitSnapshot()
    return { result, snapshot: this.getSnapshot() }
  }

  async createGitBranch(name: string, startPoint?: string): Promise<WorkbenchGitActionResult> {
    this.assertIdle('create a Git branch')
    const result = await this.runtime.engine.createGitBranch(name, startPoint)
    this.emitSnapshot()
    return { result, snapshot: this.getSnapshot() }
  }

  async switchGitBranch(name: string): Promise<WorkbenchGitActionResult> {
    this.assertIdle('switch Git branch')
    const result = await this.runtime.engine.switchGitBranch(name)
    this.emitSnapshot()
    return { result, snapshot: this.getSnapshot() }
  }

  async restoreGit(paths: string[], source = 'HEAD'): Promise<WorkbenchGitActionResult> {
    this.assertIdle('restore Git paths')
    const result = await this.runtime.engine.restoreGitPaths(paths, source)
    this.emitSnapshot()
    return { result, snapshot: this.getSnapshot() }
  }

  async pushGit(remote?: string, branch?: string, setUpstream = false): Promise<WorkbenchGitActionResult> {
    this.assertIdle('push Git changes')
    const result = await this.runtime.engine.pushGit({ remote, branch, setUpstream })
    this.emitSnapshot()
    return { result, snapshot: this.getSnapshot() }
  }

  async readGitDiff(path?: string, scope: GitDiffScope = 'working'): Promise<WorkbenchGitDiffResult> {
    this.assertAvailable()
    const result = await this.runtime.engine.readGitDiff(path, scope)
    return { path, scope, result }
  }

  listProjects() {
    return this.projects.list()
  }

  addProject(path: string, name?: string) {
    const snapshot = this.projects.add(path, { name, conversationId: this.conversations.getCurrentId() })
    this.emitSnapshot()
    return snapshot
  }

  updateProject(id: string, patch: { name?: string; pinned?: boolean; tags?: string[] }) {
    const snapshot = this.projects.update(id, patch)
    this.emitSnapshot()
    return snapshot
  }

  removeProject(id: string) {
    const snapshot = this.projects.remove(id)
    this.emitSnapshot()
    return snapshot
  }

  getProject(id: string) {
    return this.projects.get(id)
  }

  listArtifacts() {
    return this.artifacts.list(this.options.workspacePath)
  }

  registerArtifact(path: string, source: ArtifactSource, options: { name?: string; mime?: string; taskId?: string; conversationId?: string; metadata?: Record<string, string | number | boolean> } = {}) {
    const { conversationId, ...artifactOptions } = options
    const artifact = this.artifacts.register({
      path,
      workspacePath: this.options.workspacePath,
      source,
      conversationId: conversationId || this.conversations.getCurrentId(),
      ...artifactOptions,
    })
    this.emitSnapshot()
    return artifact
  }

  removeArtifact(id: string) {
    this.artifacts.remove(id)
    this.emitSnapshot()
    return this.artifacts.list(this.options.workspacePath)
  }

  getArtifact(id: string) {
    return this.artifacts.get(id)
  }

  async listMemories(filters: WorkbenchMemoryFilters = {}, forceReload = false): Promise<WorkbenchMemorySnapshot> {
    this.assertAvailable()
    const result = await this.runtime.toolExecutor.memoryList(this.options.workspacePath, forceReload, filters.includeInactive === true)
    if (!result.success || !result.data?.snapshot) throw new Error(result.error || 'Unable to load memories')
    const snapshot = result.data.snapshot
    const query = filters.query?.trim().toLowerCase() || ''
    const items = snapshot.groups
      .flatMap(group => group.items)
      .filter(item => filters.includeInactive || item.status === 'active')
      .filter(item => !filters.scope || item.scope === filters.scope)
      .filter(item => !filters.kind || item.kind === filters.kind)
      .filter(item => !filters.status || item.status === filters.status)
      .filter(item => filters.pinned === undefined || item.pinned === filters.pinned)
      .filter(item => !query || `${item.text} ${item.tags.join(' ')} ${item.source}`.toLowerCase().includes(query))
      .sort((left, right) => Number(right.pinned) - Number(left.pinned) || right.updatedAt - left.updatedAt)
      .map(item => ({ ...item, tags: [...item.tags], evidence: item.evidence.map(evidence => ({ ...evidence })) }))
    return {
      schemaVersion: 1,
      workspacePath: snapshot.workspacePath,
      totalCount: snapshot.totalCount,
      injectionTokens: snapshot.injectionTokens,
      warnings: [...snapshot.warnings],
      builtAt: snapshot.builtAt,
      items,
      maintenance: this.runtime.toolExecutor.memoryMaintenanceStatus(),
      history: query ? (await this.runtime.toolExecutor.memorySearchHistory({ query, limit: 10 })).data?.items : [],
      continuum: (await this.runtime.toolExecutor.memoryContinuumStatus()).data ?? undefined,
    }
  }

  async rememberMemory(input: WorkbenchMemoryCreateInput): Promise<WorkbenchMemorySnapshot> {
    this.assertAvailable()
    const result = await this.runtime.toolExecutor.memoryRemember({
      workspacePath: this.options.workspacePath,
      text: input.text,
      scope: input.scope,
      kind: input.kind,
      confidence: input.confidence,
      tags: input.tags,
      conversationId: this.conversations.getCurrentId(),
    })
    if (!result.success || !result.data?.id) throw new Error(result.error || 'Unable to create memory')
    const reviewed = await this.runtime.toolExecutor.memoryUpdate({
      workspacePath: this.options.workspacePath,
      id: result.data.id,
      pinned: input.pinned,
      reviewState: 'user_approved',
    })
    if (!reviewed.success) throw new Error(reviewed.error || 'Unable to approve memory')
    return this.listMemories({ includeInactive: true }, true)
  }

  async updateMemory(id: string, update: WorkbenchMemoryUpdateInput): Promise<WorkbenchMemorySnapshot> {
    this.assertAvailable()
    const result = await this.runtime.toolExecutor.memoryUpdate({
      workspacePath: this.options.workspacePath,
      id,
      ...update,
      reviewState: update.reviewState || 'user_edited',
    })
    if (!result.success) throw new Error(result.error || 'Unable to update memory')
    return this.listMemories({ includeInactive: true }, true)
  }

  async forgetMemory(id: string, reason?: string): Promise<WorkbenchMemorySnapshot> {
    this.assertAvailable()
    const result = await this.runtime.toolExecutor.memoryForget({ workspacePath: this.options.workspacePath, id, reason })
    if (!result.success) throw new Error(result.error || 'Unable to forget memory')
    return this.listMemories({ includeInactive: true }, true)
  }

  retryPersistence() {
    const health = this.conversations.retryPersistence()
    if (health.status === 'healthy') this.startNextQueuedPromptIfIdle(this.activeConversationRuntime)
    this.emit({ type: 'persistence', health })
    this.emitSnapshot()
    return health
  }

  exportRecoveryBundle(requestedPath?: string): string {
    return this.conversations.exportRecoveryBundle(requestedPath)
  }

  reloadSkills(): WorkbenchSnapshot {
    this.assertIdle('reload skills')
    for (const slot of this.conversationRuntimes.values()) {
      const activeSkillId = slot.runtime.skillRuntime.getActiveSkillId()
      slot.runtime.skillRuntime.reload()
      this.syncSkills(slot)
      if (activeSkillId && slot.runtime.skillRuntime.getById(activeSkillId)) {
        slot.runtime.skillRuntime.activate(activeSkillId, slot.runtime.engine)
      } else {
        slot.runtime.skillRuntime.deactivate(slot.runtime.engine)
      }
    }
    const snapshot = this.getSnapshot()
    this.emit({ type: 'snapshot', snapshot })
    return snapshot
  }

  activateSkill(skillId: string): WorkbenchSnapshot {
    this.assertIdle('activate a skill')
    if (!this.runtime.skillRuntime.activate(skillId, this.runtime.engine)) throw new Error(`Skill not found: ${skillId}`)
    const snapshot = this.getSnapshot()
    this.emit({ type: 'snapshot', snapshot })
    return snapshot
  }

  deactivateSkill(): WorkbenchSnapshot {
    this.assertIdle('deactivate skills')
    this.runtime.skillRuntime.deactivate(this.runtime.engine)
    const snapshot = this.getSnapshot()
    this.emit({ type: 'snapshot', snapshot })
    return snapshot
  }

  /** Trusts the repository's MCP servers the user reviewed (by digest) and connects them. */
  async trustProjectMcp(digest: string): Promise<WorkbenchSettingsSnapshot> {
    this.assertAvailable()
    const current = this.loadMcp()
    if (!current.untrustedProjectServers.length) return this.getSettings(false)
    if (current.projectDigest !== digest) throw new Error('项目的 MCP 设置在你查看后又变了，请重新查看再决定是否信任')
    if ([...this.conversationRuntimes.values()].some(slot => this.conversationConfigurationBusy(slot))) {
      throw new Error('MCP 连接仍被任务使用，请在任务结束后再信任项目 MCP 服务')
    }
    this.recordProjectMcpTrust(digest)
    await this.applyMcpSettings(this.loadMcp())
    this.emitSnapshot()
    return this.getSettings(false)
  }

  private trustedProjectMcpDigest(): string | null {
    const binding = this.workspaceBinding && this.workspaceBindingService?.get(this.workspaceBinding.id)
    return binding?.projectSettingsTrust?.digest ?? null
  }

  private recordProjectMcpTrust(digest: string): void {
    if (!this.workspaceBinding || !this.workspaceBindingService) throw new Error('This workspace has no binding to record trust in')
    this.workspaceBindingService.trustProjectSettings(this.workspaceBinding.id, digest)
  }

  /** Project MCP servers load only when they match the digest trusted for this workspace. */
  private loadMcp() {
    return loadMcpSettings(this.options.workspacePath, this.trustedProjectMcpDigest())
  }

  private projectMcpTrust(): WorkbenchProjectMcpTrust {
    const loaded = this.loadMcp()
    return { untrusted: loaded.untrustedProjectServers, digest: loaded.untrustedProjectServers.length ? loaded.projectDigest : null, errors: loaded.errors }
  }

  async reconnectMcp(name: string): Promise<WorkbenchSettingsSnapshot> {
    this.assertAvailable()
    if (this.options.workspaceTools) throw new Error('Local MCP connections are unavailable in an SSH workspace')
    const settings = this.loadMcp()
    const config = settings.mcpServers[name]
    if (!config) throw new Error(`MCP server not found: ${name}`)
    if (!config.enabled) throw new Error(`MCP server is disabled: ${name}`)
    await Promise.all([...this.conversationRuntimes.values()].map(slot => slot.runtime.mcpClient.connect(name, config)))
    this.emitSnapshot()
    return this.getSettings(false)
  }

  acknowledgeNotification(notificationId: string): boolean {
    return this.activeConversationRuntime.work.acknowledgeNotification(notificationId).length > 0
  }

  destroy(): Promise<void> {
    if (this.destroyPromise) return this.destroyPromise
    this.destroyed = true
    this.memoryController?.abort()
    this.memoryHistory?.close()
    if (this.memoryTimer) clearTimeout(this.memoryTimer)
    this.memoryTimer = null
    this.destroyPromise = Promise.resolve().then(() => this.dispose())
    return this.destroyPromise
  }

  private async dispose(): Promise<void> {
    const report: ShutdownStageResult[] = []
    if (this.memoryMaintenance) await collectShutdownStage(report, 'memory.stop', () => this.memoryMaintenance!, RESOURCE_SHUTDOWN_TIMEOUT_MS)
    await collectShutdownStage(report, 'catalog.snapshot', () => this.syncConversationCatalogFromRuntimes())
    this.modelDiscoveryRefresh = null

    this.listeners.clear()
    // Stop all admitted work before waiting for loading or external resources.
    await Promise.all([
      ...[...this.conversationRuntimeLoads].map(([id, load]) => collectShutdownStage(
        report, `conversation-load:${id}`, () => load.catch(error => {
          // Closing admission cancels an in-flight load. That is successful
          // settlement only after loadConversationRuntime has cleaned its slot.
          if (!(error instanceof WorkbenchUnavailableError)) throw error
        }), RESOURCE_SHUTDOWN_TIMEOUT_MS,
      )),
      ...[...this.conversationRuntimes.values()].map(runtime => collectShutdownStage(
        report, `conversation:${runtime.id}`, () => this.destroyConversationRuntime(runtime),
      )),
    ])
    await collectShutdownStage(report, 'plugins.destroy', () => this.plugins.destroy(), RESOURCE_SHUTDOWN_TIMEOUT_MS)
    this.conversationRuntimes.clear()
    await collectShutdownStage(report, 'catalog.flush', () => this.conversationCatalog.flush(), RESOURCE_SHUTDOWN_TIMEOUT_MS)
    throwIfShutdownFailed('Workbench runtime shutdown failed', report)
  }

  private scheduleMemoryMaintenance(delay = 60000): void {
    if (this.destroyed || !this.memoryHistory || this.memoryTimer) return
    this.memoryTimer = setTimeout(() => {
      this.memoryTimer = null
      if (this.destroyed) return
      if (this.memoryMaintenance || [...this.conversationRuntimes.values()].some(slot => this.conversationConfigurationBusy(slot))) {
        this.scheduleMemoryMaintenance()
        return
      }
      const controller = new AbortController()
      this.memoryController = controller
      // Memory consolidation runs first so Continuum rollups see fresh
      // summaries; rollups also backfill empty summaries on later passes.
      this.memoryMaintenance = this.runtime.engine.maintainMemory(controller.signal)
        .catch(() => false)
        .then(async () => { await this.runtime.engine.maintainContinuum(controller.signal) })
        .catch(() => undefined)
        .finally(() => {
          if (this.memoryController === controller) this.memoryController = null
          this.memoryMaintenance = null
          this.scheduleMemoryMaintenance(60000)
        })
    }, delay)
    this.memoryTimer.unref?.()
  }

  private startPrompt(
    prompt: string,
    attachments: AgentAttachment[] | undefined,
    capabilities: AgentCapabilitySelection | undefined,
    inputId: string,
    approvalPolicy?: ApprovalPolicy,
    slot = this.activeConversationRuntime,
    fromQueue = false,
    reuseLastUserTurn = false,
  ): void {
    this.memoryController?.abort()
    if (this.destroyed || slot.destroying) throw new Error('Conversation runtime is shutting down')
    if (slot.activeRun) throw new Error('Conversation runtime already owns a foreground run')
    this.applyPendingConfiguration(slot)

    if (approvalPolicy) slot.runtime.engine.setApprovalPolicy(approvalPolicy)
    slot.activeRunCapabilities = cloneCapabilitySelection(capabilities)
    const running = this.runPrompt(slot, prompt, attachments, capabilities, inputId, reuseLastUserTurn)
    slot.activeRun = running
    void this.settlePromptRun(slot, running, inputId, fromQueue).catch(() => undefined)
  }

  private async settlePromptRun(slot: WorkbenchConversationRuntime, running: Promise<void>, inputId: string, fromQueue: boolean): Promise<void> {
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

    slot.runtime.engine.setApprovalPolicy(this.options.config.approvalPolicy || 'ask')

    if (settlementError) {
      this.emit({
        type: 'runtime-error',
        message: settlementError instanceof Error ? settlementError.message : String(settlementError),
        conversationId: slot.id,
      })
    }
    if (this.destroyed || slot.destroying) return
    this.applyPendingConfiguration(slot)
    const queuedInputDidNotCommit = fromQueue && this.getQueuedInputs(slot)[0]?.id === inputId
    if (!queuedInputDidNotCommit) {
      try {
        this.startNextQueuedPromptIfIdle(slot)
      } catch (error) {
        this.emit({
          type: 'runtime-error',
          message: error instanceof Error ? error.message : String(error),
          conversationId: slot.id,
        })
      }
    }
    this.emitSnapshot()
  }

  private async runPrompt(slot: WorkbenchConversationRuntime, prompt: string, attachments: AgentAttachment[] | undefined, capabilities: AgentCapabilitySelection | undefined, inputId: string, reuseLastUserTurn = false): Promise<void> {
    this.publishConversationEvents(slot, slot.work.startRun({ runId: inputId, objective: prompt }))
    let completionStatus: WorkbenchRunCompletionStatus = 'failed'
    let errorMessage: string | undefined
    let resultSummary: string | undefined
    try {
      const workflow = this.resolveWorkflowContract(slot, capabilities, inputId)
      const turns = await slot.runtime.engine.run(prompt, {
        attachments,
        capabilities,
        userTurnId: inputId,
        reuseLastUserTurn,
        workflow,
        workflowContext: workflow
          ? this.workflowContext(workflow)
          : undefined,
        onWorkflowProgress: workflow
          ? update => this.recordWorkflowProgress(slot, workflow, update)
          : undefined,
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
      if (errorMessage) this.emit({ type: 'runtime-error', message: errorMessage, conversationId: slot.id })
    } finally {
      const completedRun = slot.runtime.engine.getWorkExecutionSnapshot().runs.find(run => run.id === inputId)
      this.publishConversationEvents(slot, slot.work.finishRun({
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
      this.emit({
        type: 'conversation-run',
        conversationId: slot.id,
        status: completionStatus,
        resultSummary,
      })

      if (completionStatus !== 'completed') slot.conversations.persist(true)
      slot.updatedAt = Date.now()
      // settlePromptRun publishes the snapshot after releasing run ownership.
      // Publishing here would pair a terminal event with status "running".
    }
  }

  private handleAgentEvent(slotOrEvent: WorkbenchConversationRuntime | AgentEventType, receivedEvent?: AgentEventType): void {
    const slot = receivedEvent ? slotOrEvent as WorkbenchConversationRuntime : this.activeConversationRuntime
    const event = receivedEvent || slotOrEvent as AgentEventType
    if (event.type === 'child-agent:update') {
      this.emitSnapshot()
      return
    }

    if (streamTimingTraceEnabled() && event.type === 'stream:start') {
      this.workbenchStreamTraceActive = true
      this.workbenchStreamTraceStages.clear()
    }
    const eventStartedAt = this.workbenchStreamTraceActive ? performance.now() : 0
    slot.updatedAt = Date.now()

    if (event.type === 'tool:result') {
      const artifactSource: ArtifactSource = 'agent'
      const change = event.toolResult.changeSummary
      if (change && change.operation !== 'delete') {
        const path = resolve(this.options.workspacePath, change.path)
        if (existsSync(path)) {
          try {
            this.registerArtifact(path, artifactSource, { taskId: event.toolResult.toolCallId, conversationId: slot.id })

          } catch {}
        }
      }
      for (const attachment of event.toolResult.attachments || []) {
        if (!existsSync(attachment.path)) continue
        try {
          this.registerArtifact(attachment.path, artifactSource, { name: attachment.filename, mime: attachment.mime, taskId: event.toolResult.toolCallId, conversationId: slot.id })

        } catch {}
      }
    }
    const redactionStartedAt = this.workbenchStreamTraceActive ? performance.now() : 0
    const projectedEvent = redactComputerAgentEvent(
      event.type === 'turn:start' || event.type === 'turn:complete' ? { ...event, turn: withoutRuntimeContext(event.turn) } : event,
      event.type === 'context:segment_created' ? slot.runtime.engine.getFullConversationTurns() : [],
    )
    this.recordWorkbenchStreamTrace('privacy-redaction', redactionStartedAt)
    const projectionStartedAt = this.workbenchStreamTraceActive ? performance.now() : 0
    const canonicalEvents = slot.work.appendAgent(projectedEvent)
    this.recordWorkbenchStreamTrace('normalize-project', projectionStartedAt)
    const publishStartedAt = this.workbenchStreamTraceActive ? performance.now() : 0
    this.publishConversationEvents(slot, canonicalEvents)

    this.recordWorkbenchStreamTrace('publish-total', publishStartedAt)
    if (projectedEvent.type === 'turn:start' && projectedEvent.turn.role === 'user') {
      this.commitQueuedInput(slot, projectedEvent.turn.id)
    }
    if (
      event.type === 'run:state' && ['awaiting_approval', 'awaiting_input', 'paused'].includes(event.state.phase)
      || event.type === 'approval:state'
      || event.type === 'mode:change'
    ) {
      this.emitSnapshot()
    }
    this.recordWorkbenchStreamTrace('handle-total', eventStartedAt)
    if (this.workbenchStreamTraceActive && event.type === 'stream:end') {
      emitStreamTimingTrace('workbench-runtime', {
        stages: Object.fromEntries(
          [...this.workbenchStreamTraceStages.entries()].map(([stage, samples]) => [stage, summarizeTimings(samples)]),
        ),
      })
      this.workbenchStreamTraceActive = false
    }
  }

  private publishConversationEvents(slot: WorkbenchConversationRuntime, events: readonly import('@fluxos/conversations/events/index').AnyConversationEvent[]): void {
    for (const event of events) {
      const persistenceStartedAt = this.workbenchStreamTraceActive ? performance.now() : 0
      slot.conversations.recordCanonicalEvent(event)
      this.recordWorkbenchStreamTrace('canonical-persistence', persistenceStartedAt)
      const listenerStartedAt = this.workbenchStreamTraceActive ? performance.now() : 0
      this.emit({ type: 'conversation-event', conversationId: slot.id, event })
      this.recordWorkbenchStreamTrace('desktop-listener', listenerStartedAt)
    }
  }

  private recordWorkbenchStreamTrace(stage: string, startedAt: number): void {
    if (!this.workbenchStreamTraceActive || startedAt === 0) return
    const samples = this.workbenchStreamTraceStages.get(stage) || []
    samples.push(performance.now() - startedAt)
    this.workbenchStreamTraceStages.set(stage, samples)
  }

  private enqueueInputDurably(slot: WorkbenchConversationRuntime, input: ConversationQueuedInput): void {
    const queuedInputs = [...this.getQueuedInputs(slot), input]
    if (!slot.conversations.recordQueueState(queuedInputs)) {
      throw new Error('消息未能可靠保存，因此没有加入队列；请重试。')
    }
    this.publishConversationEvents(slot, slot.work.recordInputState({
      inputId: input.id,
      intent: 'queued-turn',
      state: 'queued',
      text: input.prompt,
      attachments: input.attachments,
      capabilities: input.capabilities,
      approvalPolicy: input.approvalPolicy,

    }))
  }

  private persistQueue(slot = this.activeConversationRuntime): boolean {
    return slot.conversations.recordQueueState(this.getQueuedInputs(slot))
  }

  private restorePersistedQueue(slot: WorkbenchConversationRuntime): void {
    const committedTurnIds = new Set(slot.runtime.engine.getFullConversationTurns().map(turn => turn.id))
    const persisted = slot.conversations.getInteractionState().queuedInputs
    const queuedInputs = persisted.filter(input => !committedTurnIds.has(input.id))
    if (queuedInputs.length !== persisted.length) slot.conversations.recordQueueState(queuedInputs)
    for (const input of queuedInputs) {
      this.publishConversationEvents(slot, slot.work.recordInputState({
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

  private startNextQueuedPromptIfIdle(slot: WorkbenchConversationRuntime): boolean {
    if (
      this.destroyed
      || slot.destroying
      || slot.historyRewrite
      || slot.activeRun
      || slot.runtime.engine.isRunning()
      || slot.runtime.engine.isContextCompacting()
      || !slot.conversations.isPersistenceHealthy()
      || !this.options.config.apiKey
      || !this.options.config.model
    ) return false
    const next = this.getQueuedInputs(slot)[0]
    if (!next) return false

    this.startPrompt(next.prompt, next.attachments, next.capabilities, next.id, next.approvalPolicy, slot, true)
    return true
  }

  private getQueuedInputs(slot = this.activeConversationRuntime): ConversationQueuedInput[] {
    return slot.conversations.getInteractionState().queuedInputs.map(input => ({
      ...input,
      attachments: input.attachments?.map(attachment => ({ ...attachment })),
      capabilities: input.capabilities ? { items: input.capabilities.items.map(item => ({ ...item })) } : undefined,
    }))
  }

  private commitQueuedInput(slot: WorkbenchConversationRuntime, inputId: string): void {
    const queuedInputs = this.getQueuedInputs(slot)
    if (queuedInputs[0]?.id !== inputId) return
    const remaining = queuedInputs.slice(1)
    if (!slot.conversations.recordQueueState(remaining)) return
    this.publishConversationEvents(slot, slot.work.recordInputState({
      inputId,
      intent: 'queued-turn',
      state: 'committed',
      turnId: inputId,
      runId: inputId,
    }))
  }

  private async stopConversationRun(slot: WorkbenchConversationRuntime, timeoutMessage: string): Promise<void> {
    slot.runtime.engine.abort()
    const pending = [slot.activeRun, slot.runtime.engine.waitUntilIdle()]
      .filter(Boolean) as Promise<unknown>[]
    await waitForSettlement(
      Promise.allSettled(pending).then(() => undefined),
      HISTORY_REWRITE_STOP_TIMEOUT_MS,
      timeoutMessage,
    )
  }

  private syncSkills(slot = this.activeConversationRuntime): void {
    slot.runtime.engine.setEnabledSkills(slot.runtime.skillRuntime.getAll().map(skill => ({
      id: skill.id,
      name: skill.name,
      command: skill.command,
      description: skill.description,
      systemPrompt: skill.systemPrompt,
      capabilities: (skill as unknown as { capabilities?: { can?: string[]; cannot?: string[] } }).capabilities,
      principles: (skill as unknown as { principles?: string[] }).principles,
    })))
  }

  private resolveCapabilitySelection(selection?: AgentCapabilitySelection, slot = this.activeConversationRuntime): AgentCapabilitySelection | undefined {
    if (!selection?.items.length) return undefined
    const skills = new Map(slot.runtime.skillRuntime.getAll().map(skill => [skill.id, skill]))
    const mcpServers = new Map(this.getMcpServerSummaries(slot).map(server => [server.name, server]))
    const items: AgentCapabilitySelection['items'] = []
    let selectedSkill = false
    const seen = new Set<string>()
    for (const item of selection.items) {
      const key = `${item.type}:${item.id}`
      if (seen.has(key)) continue
      if (item.type === 'skill') {
        const skill = skills.get(item.id)
        if (!skill) throw new Error(`${item.name || item.id} 已不在当前工作区，请从输入框重新选择`)
        if (selectedSkill) throw new Error('每次运行只能挂载一个 Skill，请保留最相关的一个')
        selectedSkill = true
        seen.add(key)
        items.push({ type: 'skill', id: skill.id, name: skill.name })
        continue
      }
      const server = mcpServers.get(item.id)
      if (!server) throw new Error(`${item.name || item.id} 已不在当前工作区，请从输入框重新选择`)
      if (!server.enabled || server.status !== 'connected') {
        const detail = server.error ? `: ${server.error}` : ''
        throw new Error(`${server.displayName || server.name} is currently unavailable${detail}`)
      }
      seen.add(key)
      items.push({ type: 'mcp', id: server.name, name: server.displayName || server.name })
    }
    return items.length > 0 ? { items } : undefined
  }

  private resolveWorkflowContract(
    slot: WorkbenchConversationRuntime,
    selection: AgentCapabilitySelection | undefined,
    inputId: string,
  ): WorkflowRunContract | undefined {
    if (this.options.workspaceTools) return undefined
    const skillId = selection?.items.find(item => item.type === 'skill')?.id
    const installedPlugins = this.plugins.list().plugins
    const persisted = slot.conversations.getInteractionState().workflow
    if (persisted?.status === 'active' && (!skillId || persisted.skillId === skillId)) {
      const plugin = installedPlugins.find(candidate => (
        candidate.id === persisted.pluginId
        && candidate.enabled
        && candidate.state === 'enabled'
        && candidate.manifest.version === persisted.pluginVersion
      ))
      const workflow = plugin?.manifest.contributes?.workflows?.find(candidate => (
        candidate.id === persisted.workflow && candidate.skillId === persisted.skillId
      ))
      if (plugin && workflow) return this.workflowContract(plugin.id, plugin.manifest.version, workflow, persisted)
      const invalidated = { ...persisted, status: 'invalidated' as const, updatedAt: Date.now() }
      if (!slot.conversations.recordWorkflowState(invalidated)) throw new Error('Workflow invalidation could not be persisted')
    } else if (persisted?.status === 'active' && skillId && persisted.skillId !== skillId) {
      const cancelled = { ...persisted, status: 'cancelled' as const, updatedAt: Date.now() }
      if (!slot.conversations.recordWorkflowState(cancelled)) throw new Error('Workflow replacement could not be persisted')
    } else if (persisted?.status === 'completed' && persisted.skillId === skillId) {
      return undefined
    }
    if (!skillId) return undefined
    const matches = installedPlugins.flatMap(plugin => {
      if (!plugin.enabled || plugin.state !== 'enabled') return []
      return (plugin.manifest.contributes?.workflows || [])
        .filter(workflow => workflow.skillId === skillId)
        .map(workflow => ({ plugin, workflow }))
    })
    if (matches.length === 0) return undefined
    if (matches.length > 1) throw new Error(`多个已启用插件为 Skill ${skillId} 声明了 Workflow，请先停用冲突插件`)
    const { plugin, workflow } = matches[0]!
    const now = Date.now()
    const state: WorkflowInstanceState = {
      schemaVersion: 1,
      instanceId: `${workflow.id}-${inputId}`,
      pluginId: plugin.id,
      pluginVersion: plugin.manifest.version,
      skillId,
      workflow: workflow.id,
      status: 'active',
      completedStages: [],
      responses: [],
      startedAt: now,
      updatedAt: now,
    }
    if (!slot.conversations.recordWorkflowState(state)) throw new Error('Workflow start could not be persisted')
    return this.workflowContract(plugin.id, plugin.manifest.version, workflow, state)
  }

  private workflowContract(
    pluginId: string,
    pluginVersion: string,
    workflow: PluginWorkflow,
    state: WorkflowInstanceState,
  ): WorkflowRunContract {
    return {
      instanceId: state.instanceId,
      pluginId,
      pluginVersion,
      skillId: state.skillId,
      workflow: workflow.id,
      stages: workflow.stages ? [...workflow.stages] : undefined,
      completedStages: [...state.completedStages],
      responses: state.responses.map(response => ({ ...response })),
      checkpoints: (workflow.checkpoints || []).map(checkpoint => JSON.parse(JSON.stringify(checkpoint))),
    }
  }

  private workflowContext(workflow: WorkflowRunContract): string {
    return [
      `Plugin ${workflow.pluginId || 'unknown'} activated workflow ${workflow.workflow} for skill ${workflow.skillId || 'unknown'}. Follow the declared host checkpoints; do not bypass or duplicate them.`,
      ...(workflow.responses || []).map(response => (
        `Workflow ${workflow.workflow} already resolved stage ${response.stage} with ${JSON.stringify(response.response)}. Do not ask it again.`
      )),
    ].join('\n')
  }

  private recordWorkflowProgress(
    slot: WorkbenchConversationRuntime,
    contract: WorkflowRunContract,
    update: WorkflowProgressUpdate,
  ): void {
    const current = slot.conversations.getInteractionState().workflow
    if (!current || current.instanceId !== contract.instanceId || update.workflow !== contract.workflow) {
      throw new Error('Workflow progress does not match the active persisted instance')
    }
    const now = Date.now()
    if (update.status === 'cancelled') {
      const cancelled = { ...current, status: 'cancelled' as const, updatedAt: now }
      if (!slot.conversations.recordWorkflowState(cancelled)) throw new Error('Workflow cancellation could not be persisted')
      return
    }
    const response = String(update.response || '').slice(0, 4_000)
    const responses = current.responses.filter(candidate => candidate.stage !== update.stage)
    responses.push({ stage: update.stage, response, resolvedAt: now })
    const completedStages = [...new Set([...current.completedStages, update.stage])]
    const completed = contract.stages?.at(-1) === update.stage
    const next: WorkflowInstanceState = {
      ...current,
      status: completed ? 'completed' : 'active',
      completedStages,
      responses,
      updatedAt: now,
    }
    if (!slot.conversations.recordWorkflowState(next)) throw new Error('Workflow progress could not be persisted')
  }

  private getMcpServerSummaries(slot = this.activeConversationRuntime): WorkbenchMcpServerSummary[] {
    const settings = this.loadMcp()
    const connections = new Map(slot.runtime.mcpClient.getAllConnections().map(connection => [connection.name, connection]))
    const systemNames = new Set([...connections.values()].filter(connection => connection.system).map(connection => connection.name))
    const summaries: WorkbenchMcpServerSummary[] = Object.entries(settings.mcpServers)
      .filter(([name]) => !systemNames.has(name))
      .map(([name, config]) => {
        const connection = connections.get(name)
        return {
          name,
          enabled: config.enabled,
          command: config.command,
          args: config.args ? [...config.args] : undefined,
          url: config.url,
          cwd: config.cwd,
          startupTimeoutMs: config.startupTimeoutMs,
          toolTimeoutMs: config.toolTimeoutMs,
          enabledTools: config.enabledTools ? [...config.enabledTools] : undefined,
          disabledTools: config.disabledTools ? [...config.disabledTools] : undefined,
          envKeys: Object.keys(config.env || {}),
          headerKeys: Object.keys(config.httpHeaders || {}),
          status: config.enabled
            ? (connection?.status || 'disconnected') as 'disconnected' | 'connecting' | 'connected' | 'error' | 'closed'
            : 'disabled' as const,
          error: connection?.error,
          tools: (connection?.tools || []).map(tool => ({
            name: tool.name,
            description: tool.description,
            serverName: tool.serverName,
            annotations: tool.annotations ? { ...tool.annotations } : undefined,
          })),
        }
      })
    for (const connection of slot.runtime.mcpClient.getAllConnections()) {
      if (!connection.system || summaries.some(summary => summary.name === connection.name)) continue
      summaries.unshift({
        name: connection.name,
        displayName: connection.name === 'browser' ? '内置浏览器' : connection.name === 'computer' ? '电脑操控' : this.plugins.getByServerName(connection.name)?.manifest.name || connection.name,
        description: connection.name === 'browser'
          ? '安全浏览网页、检索资料并完成在线任务'
          : connection.name === 'computer'
            ? '在你授权后操作原生应用，并在每一步重新观察和验收'
            : this.plugins.getByServerName(connection.name)?.manifest.description || connection.instructions,
        system: true,
        enabled: true,
        envKeys: [],
        headerKeys: [],
        status: connection.status,
        error: connection.error,
        tools: connection.tools.map(tool => ({
          name: tool.name,
          description: tool.description,
          serverName: tool.serverName,
          annotations: tool.annotations ? { ...tool.annotations } : undefined,
        })),
      })
    }
    return summaries
  }

  private validateMcpSettings(inputs: NonNullable<WorkbenchSettingsUpdate['mcpServers']>): McpSettings {
    if (inputs.length > 32) throw new Error('Too many MCP servers')
    const existing = this.loadMcp().mcpServers
    const names = new Set<string>()
    const mcpServers: Record<string, McpServerConfig> = {}
    for (const input of inputs) {
      const name = typeof input.name === 'string' ? input.name.trim() : ''
      if (!name || name.length > 80 || !/^[\w.-]+$/.test(name)) throw new Error(`Invalid MCP server name: ${name || 'empty'}`)
      if (names.has(name)) throw new Error(`Duplicate MCP server: ${name}`)
      names.add(name)
      const command = typeof input.command === 'string' ? input.command.trim() : undefined
      const url = typeof input.url === 'string' ? input.url.trim() : undefined
      if (!command && !url) throw new Error(`${name} needs a command or URL`)
      if (url) {
        const parsed = new URL(url)
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error(`${name} has an unsupported MCP URL`)
      }
      const current = existing[name]
      mcpServers[name] = cloneMcpConfig({
        command,
        url,
        args: Array.isArray(input.args) ? input.args.map(value => String(value)) : undefined,
        cwd: typeof input.cwd === 'string' && input.cwd.trim() ? input.cwd.trim() : undefined,
        env: input.preserveEnv && current?.env ? { ...current.env } : input.env ? { ...input.env } : undefined,
        httpHeaders: input.preserveHttpHeaders && current?.httpHeaders ? { ...current.httpHeaders } : input.httpHeaders ? { ...input.httpHeaders } : undefined,
        startupTimeoutMs: input.startupTimeoutMs,
        toolTimeoutMs: input.toolTimeoutMs,
        enabledTools: input.enabledTools,
        disabledTools: input.disabledTools,
        enabled: input.enabled !== false,
      })
    }
    return { mcpServers }
  }

  private async applyMcpSettings(settings: McpSettings): Promise<void> {
    if (this.options.workspaceTools) return
    await Promise.all([...this.conversationRuntimes.values()].map(async slot => {
      await slot.runtime.mcpClient.disconnectAll({ preserveSystem: true })
      await Promise.all(Object.entries(settings.mcpServers)
        .filter(([, config]) => config.enabled)
        .map(([name, config]) => slot.runtime.mcpClient.connect(name, config)))
    }))
  }

  private createConversationRuntime(
    conversationId?: string,
    workspaceName = this.options.workspaceName ?? (basename(this.options.workspacePath) || 'workspace'),
    mode?: AgentMode,
  ): WorkbenchConversationRuntime {
    const runtime = createAgentRuntime({
      workspacePath: this.options.workspacePath,
      workspaceName,
      config: this.options.config,
      runtimeStoragePath: this.runtimeStoragePath,
      userSkillsRoot: this.userSkillsRoot,
      memoryRoot: this.memoryRoot,
      globalMemoryRoot: this.globalMemoryRoot,
      memoryHistory: this.memoryHistory,
      memoryWorkspaceId: this.workspaceBinding?.id,
      runtimeLogsRoot: this.runtimeLogsRoot,
      conversationId,
      conversationPrefix: this.options.conversationPrefix || 'workbench',
      mode,
      approvalPolicy: this.options.config.approvalPolicy,
      capabilityProfile: this.options.config.capabilityProfile,
      connectMcp: this.options.connectMcp === true,
      mcpServers: this.options.connectMcp === true ? ['all'] : undefined,
      trustedProjectMcpDigest: this.trustedProjectMcpDigest(),
      profile: productPersonalization(loadProfile()),
      surfaceSystemPrompt: this.options.surfaceSystemPrompt,
      registerChildSystemPlugins: this.options.registerSystemPlugins ? (client, context) => this.options.registerSystemPlugins?.(client, { ...context, workspaceOverlayRoot: this.workspaceOverlayRoot }) : undefined,
    })
    if (this.options.workspaceTools) {
      runtime.engine.setAllowedTools(this.options.workspaceTools.allowed)
      this.options.workspaceTools.register(runtime)
    }
    this.options.registerSystemPlugins?.(runtime.mcpClient, {
      conversationId: runtime.sessionRegistry.getCurrentId(),
      workspaceOverlayRoot: this.workspaceOverlayRoot,
    })
    const work = new WorkSession(runtime.sessionRegistry.getCurrentId())
    let slot!: WorkbenchConversationRuntime
    const conversations = new ConversationManager(
      runtime.engine,
      this.options.config,
      this.options.workspacePath,
      error => {
        if (slot && slot.id === this.activeConversationId) {
          this.emit({ type: 'persistence', health: conversations.getPersistenceHealth() })
        }
      },
      runtime.sessionRegistry,
      {
        batchJournalStreaming: true,
        conversationsRoot: this.conversationsRoot,
        profileId: this.options.profileStorage?.profileId,
        interactionRoot: this.options.profileStorage?.interactionRoot,
        conversationV2Root: this.options.profileStorage?.conversationsV2Root,
        workspaceId: this.workspaceBinding?.id,
        attachmentRoot: this.attachmentRoot,
      },
    )
    slot = {
      id: runtime.sessionRegistry.getCurrentId(),
      runtime,
      conversations,
      work,
      activeRun: null,
      historyRewrite: null,
      destroying: false,
      destroyPromise: null,

      updatedAt: Date.now(),
      unsubscribeEngine: () => undefined,
      unsubscribeSession: () => undefined,
    }
    runtime.engine.setEventRecorder(null)
    slot.unsubscribeEngine = runtime.engine.subscribe(event => this.handleAgentEvent(slot, event))
    slot.unsubscribeSession = runtime.sessionRegistry.subscribe(({ currentId }) => {
      slot.work.activate(currentId, currentId, runtime.engine.getFullConversationTurns())
    })
    return slot
  }

  private async initializeConversationRuntime(slot: WorkbenchConversationRuntime): Promise<void> {
    if (this.options.workspaceTools) return
    await Promise.all([
      this.plugins.initialize(slot.runtime.mcpClient, { conversationId: slot.id }),
      slot.runtime.engine.initializeGit(),
    ])
    slot.runtime.skillRuntime.reload()
    slot.runtime.engine.reloadAgents()
    this.syncSkills(slot)
  }

  private runtimeStatus(slot: WorkbenchConversationRuntime): WorkbenchSnapshot['runtime']['status'] {
    const runState = slot.runtime.engine.getRunState()
    const runControl = slot.runtime.engine.getRunControlSnapshot()
    if (runControl.paused) return 'paused'
    if (runState.phase === 'awaiting_approval' || runState.phase === 'awaiting_input') return 'awaiting-action'
    if (runState.phase === 'recoverable_error') return 'error'
    if (slot.historyRewrite || slot.activeRun || runControl.active || slot.runtime.engine.isRunning() || slot.runtime.engine.isContextCompacting()) return 'running'
    return 'ready'
  }

  private destroyConversationRuntime(slot: WorkbenchConversationRuntime): Promise<void> {
    if (slot.destroyPromise) return slot.destroyPromise
    slot.destroying = true
    slot.destroyPromise = Promise.resolve().then(() => this.disposeConversationRuntime(slot))
    return slot.destroyPromise
  }

  private async disposeConversationRuntime(slot: WorkbenchConversationRuntime): Promise<void> {
    const report: ShutdownStageResult[] = []
    await collectShutdownStage(report, 'engine.abort', () => slot.runtime.engine.abort())
    // A run's business rejection is already reported by its owner. Waiting for
    // settlement succeeds for either outcome; failing to settle is a shutdown error.
    const settled = (pending: Promise<unknown> | null) => pending?.then(() => undefined, () => undefined)
    await Promise.all([
      collectShutdownStage(report, 'run.settle', () => settled(slot.activeRun), CONVERSATION_SHUTDOWN_TIMEOUT_MS),
      collectShutdownStage(report, 'history-rewrite.settle', () => settled(slot.historyRewrite), CONVERSATION_SHUTDOWN_TIMEOUT_MS),
      collectShutdownStage(report, 'engine.idle', () => slot.runtime.engine.waitUntilIdle(), CONVERSATION_SHUTDOWN_TIMEOUT_MS),
    ])
    await collectShutdownStage(report, 'plugins.detach', () => this.plugins.detachMcpClient(slot.runtime.mcpClient), RESOURCE_SHUTDOWN_TIMEOUT_MS)
    await collectShutdownStage(report, 'session.unsubscribe', () => slot.unsubscribeSession())
    await collectShutdownStage(report, 'engine.unsubscribe', () => slot.unsubscribeEngine())
    await collectShutdownStage(report, 'engine.recorder', () => slot.runtime.engine.setEventRecorder(null))
    await collectShutdownStage(report, 'conversation.persist', () => {
      slot.conversations.destroy()
      const health = slot.conversations.getPersistenceHealth()
      if (health.status === 'degraded') throw new Error(`Conversation persistence remains degraded: ${health.error}`)
    })
    await collectShutdownStage(report, 'runtime.destroy', () => slot.runtime.destroy(), RESOURCE_SHUTDOWN_TIMEOUT_MS)
    throwIfShutdownFailed(`Conversation ${slot.id} shutdown failed`, report)
  }

  private emitSnapshot(): void {
    if (!this.destroyed) this.emit({ type: 'snapshot', snapshot: this.getSnapshot() })
  }

  private emit(event: WorkbenchEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {}
    }
  }

  private assertAvailable(): void {
    if (this.destroyed) throw new WorkbenchUnavailableError()
  }

  private assertIdle(action: string): void {
    this.assertAvailable()
    const slot = this.activeConversationRuntime
    if (slot.historyRewrite || slot.activeRun || slot.runtime.engine.isRunning() || slot.runtime.engine.isContextCompacting()) {
      throw new Error(`Cannot ${action} while the agent is running`)
    }
  }
}
