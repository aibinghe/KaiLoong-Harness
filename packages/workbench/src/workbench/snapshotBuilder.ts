import { basename, join } from 'node:path'
import type { AgentRuntime } from '@kailoongos/agent-runtime/runtime/agentRuntime'
import { ConversationMemoryHistory } from '@kailoongos/conversations/conversations/conversationMemoryHistory'
import { ConversationCatalog, ConversationRepositoryV2, type ConversationMeta } from '@kailoongos/conversations/conversations/index'
import { getConversationsDir, sameWorkspacePath } from '@kailoongos/conversations/conversations/store'
import {
  redactComputerActiveTask,
  redactComputerContextSegments,
  redactComputerTurn,
} from '../privacy/computerPrivacy'
import { PluginService } from '@kailoongos/extensions/plugins/pluginService'
import type { FluxAgentConfig } from '@kailoongos/models/config'
import { WorkspaceBindingService, type ProfileStorageLayout, type WorkspaceBindingRecord } from '@kailoongos/profiles'
import { ArtifactService } from '../artifacts/artifactService'
import { ProjectService } from '../projects/projectService'
import { conversationConfigurationBusy, sharedConversationCatalog, syncSkillsToEngine, withoutRuntimeContext, type WorkbenchConversationRuntime } from './conversationSlotFactory'
import { summarizeSubAgentTask } from './subAgentProjection'
import type {
  WorkbenchInteractiveRequest,
  WorkbenchMemoryCreateInput,
  WorkbenchMemoryFilters,
  WorkbenchMemorySnapshot,
  WorkbenchMemoryUpdateInput,
  WorkbenchSnapshot,
} from './types'

export interface WorkbenchStorageResources {
  workspaceName: string
  workspaceBindingService?: WorkspaceBindingService
  workspaceBinding?: WorkspaceBindingRecord
  workspaceOverlayRoot?: string
  runtimeStoragePath?: string
  memoryRoot?: string
  globalMemoryRoot?: string
  runtimeLogsRoot?: string
  conversationsRoot?: string
  userSkillsRoot?: string
  projects: ProjectService
  artifacts: ArtifactService
  plugins: PluginService
  conversationCatalog: ConversationCatalog
  conversationRepositoryV2?: ConversationRepositoryV2
  memoryHistory?: ConversationMemoryHistory
}

export function createWorkbenchStorageResources(
  options: {
    workspacePath: string
    workspaceName?: string
    storagePath?: string
    runtimeStoragePath?: string
    profileStorage?: ProfileStorageLayout
    workspaceBindingService?: WorkspaceBindingService
    hasWorkspaceTools: boolean
  },
  emitSnapshot: () => void,
): WorkbenchStorageResources {
  const workspaceName = options.workspaceName ?? (basename(options.workspacePath) || 'workspace')
  const storagePath = options.storagePath || join(options.workspacePath, '.fluxagent', 'desktop-state')
  const profileStorage = options.profileStorage
  const workspaceBindingService = options.workspaceBindingService ?? (profileStorage ? new WorkspaceBindingService(profileStorage) : undefined)
  const workspaceBinding = workspaceBindingService?.ensureBound(options.workspacePath, workspaceName)
  const workspaceOverlayRoot = workspaceBinding && workspaceBindingService ? workspaceBindingService.overlayRoot(workspaceBinding.id) : undefined
  const runtimeStoragePath = options.runtimeStoragePath ?? (workspaceOverlayRoot ? join(workspaceOverlayRoot, 'runtime') : undefined)
  const memoryRoot = workspaceOverlayRoot ? join(workspaceOverlayRoot, 'memory') : undefined
  const globalMemoryRoot = profileStorage?.globalMemoryRoot
  const runtimeLogsRoot = workspaceOverlayRoot ? join(workspaceOverlayRoot, 'runtime', 'runtime-logs') : undefined
  const conversationsRoot = profileStorage?.conversationsRoot
  const userSkillsRoot = profileStorage?.userSkillsRoot
  const projects = new ProjectService(profileStorage?.projectsPath ?? join(storagePath, 'projects.json'))
  const artifacts = new ArtifactService(
    profileStorage?.artifactsPath ?? join(storagePath, 'artifacts.json'),
    workspaceOverlayRoot ? { workspacePath: options.workspacePath, rootPath: workspaceOverlayRoot } : undefined,
  )
  const plugins = new PluginService(
    profileStorage?.pluginsIndexPath ?? join(storagePath, 'plugins.json'),
    profileStorage?.pluginsRoot ?? join(storagePath, 'plugins'),
    options.workspacePath,
    emitSnapshot,
  )
  const conversationCatalog = sharedConversationCatalog(getConversationsDir(conversationsRoot))
  const conversationRepositoryV2 = profileStorage ? new ConversationRepositoryV2(profileStorage.conversationsV2Root) : undefined
  const memoryHistory = conversationRepositoryV2 && workspaceBinding && profileStorage
    ? new ConversationMemoryHistory(conversationRepositoryV2, join(profileStorage.globalMemoryRoot, 'recall-index'), workspaceBinding.id)
    : undefined
  if (!options.hasWorkspaceTools) projects.recordOpened(options.workspacePath)
  return {
    workspaceName, workspaceBindingService, workspaceBinding, workspaceOverlayRoot, runtimeStoragePath,
    memoryRoot, globalMemoryRoot, runtimeLogsRoot, conversationsRoot, userSkillsRoot,
    projects, artifacts, plugins, conversationCatalog, conversationRepositoryV2, memoryHistory,
  }
}

export function toInteractiveRequest(
  request: ReturnType<AgentRuntime['engine']['getPendingInteractiveRequests']>['active'],
): WorkbenchInteractiveRequest | null {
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

export function getPendingInteractionRequests(engine: AgentRuntime['engine']): WorkbenchInteractiveRequest[] {
  const pending = engine.getPendingInteractiveRequests()
  return [pending.active, ...pending.queued]
    .map(toInteractiveRequest)
    .filter((request): request is WorkbenchInteractiveRequest => request !== null)
}

export function computeRuntimeStatus(slot: WorkbenchConversationRuntime): WorkbenchSnapshot['runtime']['status'] {
  const runState = slot.runtime.engine.getRunState()
  const runControl = slot.runtime.engine.getRunControlSnapshot()
  if (runControl.paused) return 'paused'
  if (runState.phase === 'awaiting_approval' || runState.phase === 'awaiting_input') return 'awaiting-action'
  if (runState.phase === 'recoverable_error') return 'error'
  if (
    slot.historyRewrite
    || slot.activeRun
    || runControl.active
    || slot.runtime.engine.isRunning()
    || slot.runtime.engine.isContextCompacting()
  ) {
    return 'running'
  }
  return 'ready'
}

export function buildNavigationSnapshot(params: {
  workspacePath: string
  conversationCatalog: ConversationMeta[]
  conversationRuntimes: Iterable<WorkbenchConversationRuntime>
}): Pick<WorkbenchSnapshot, 'conversations' | 'conversationCatalog' | 'conversationRuntimes'> & { workspace: { path: string } } {
  return {
    workspace: { path: params.workspacePath },
    conversationCatalog: params.conversationCatalog,
    conversations: params.conversationCatalog.filter(conversation => Boolean(conversation.workspacePath && params.workspacePath) && sameWorkspacePath(conversation.workspacePath, params.workspacePath)),
    conversationRuntimes: [...params.conversationRuntimes].map(runtime => ({
      conversationId: runtime.id,
      status: computeRuntimeStatus(runtime),
      runState: runtime.runtime.engine.getRunState(),
      updatedAt: runtime.updatedAt,
    })),
  }
}

export function buildWorkbenchSnapshot(params: {
  workspacePath: string
  workspaceName?: string
  config: FluxAgentConfig
  activeSlot: WorkbenchConversationRuntime
  navigation: ReturnType<typeof buildNavigationSnapshot>
  projects: ProjectService
  artifacts: ArtifactService
  plugins: PluginService
}): WorkbenchSnapshot {
  const { activeSlot, config, navigation } = params
  const coreRuntime = activeSlot.runtime
  const conversations = activeSlot.conversations
  const pendingRequests = getPendingInteractionRequests(coreRuntime.engine)
  const runState = coreRuntime.engine.getRunState()
  const status = computeRuntimeStatus(activeSlot)
  const interactionState = conversations.getInteractionState()
  const activeSkillId = coreRuntime.skillRuntime.getActiveSkillId()
  const ownerSessionId = coreRuntime.sessionRegistry.getCurrentId()
  const fullConversationTurns = coreRuntime.engine.getFullConversationTurns()
  const currentConversationId = conversations.getCurrentId()
  const artifacts = params.artifacts.list(params.workspacePath)
  const persistence = conversations.getPersistenceHealth()
  const modelUsage = conversations.getModelUsageSummary()

  const runtimeSummary: WorkbenchSnapshot['runtime'] = {
    status,
    configured: Boolean(config.apiKey && config.baseUrl && config.model),
    provider: config.provider,
    model: config.model,
    reasoning: config.reasoning ? { ...config.reasoning } : undefined,
    mode: activeSlot.pendingMode ?? coreRuntime.engine.getMode(),
    approvalPolicy: activeSlot.pendingConfiguration?.[1]?.approvalPolicy ?? coreRuntime.engine.getApprovalPolicy(),
    capabilityProfile: config.capabilityProfile,
    sandboxStatus: coreRuntime.toolExecutor.getSandboxStatus?.(),
    runState,
    pendingRequests,
  }

  const runtimeTasks = coreRuntime.runtimeTaskManager.listTasks({ ownerSessionId })
  const subagents = coreRuntime.subAgentTaskManager.listTasks().map(task => {
    const transcript = coreRuntime.subAgentTaskManager.readTranscript(task.id, { limit: 40 })
    return summarizeSubAgentTask(task, transcript.records, transcript.total)
  })
  const execution = coreRuntime.engine.getWorkExecutionSnapshot()
  const currentExecution = execution.currentRunId
    ? execution.runs.find(run => run.id === execution.currentRunId)
    : execution.runs.at(-1)
  if (currentExecution) {
    for (const task of runtimeTasks) {
      const taskRunId = typeof task.metadata?.runId === 'string' ? task.metadata.runId : undefined
      const workRunId = typeof task.metadata?.workRunId === 'string' ? task.metadata.workRunId : taskRunId
      if (workRunId ? workRunId !== currentExecution.id : task.startedAt < currentExecution.startedAt - 1_000) continue
      const taskStatus = task.status === 'failed' || task.status === 'orphaned'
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
        status: taskStatus,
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
    activeTask: redactComputerActiveTask(coreRuntime.engine.getTaskManager().getActiveTaskContext()),
    taskTree: coreRuntime.engine.getTaskManager().getFullTree(),
    runtimeTasks,
    subagents,
    childSessions: coreRuntime.engine.getChildAgentController()?.list(coreRuntime.sessionRegistry.getCurrentId()) || [],
  }

  return {
    schemaVersion: 1,
    product: 'KaiLoong Harness Workbench',
    platform: process.platform,
    workspace: {
      path: params.workspacePath,
      name: params.workspaceName ?? (basename(params.workspacePath) || 'workspace'),
    },
    runtime: runtimeSummary,
    conversation: {
      id: currentConversationId,
      turns: fullConversationTurns.map(turn => redactComputerTurn(withoutRuntimeContext(turn))),
      recovery: activeSlot.currentRecovery,
    },
    conversations: navigation.conversations,
    conversationCatalog: navigation.conversationCatalog,
    conversationRuntimes: navigation.conversationRuntimes,
    work: activeSlot.work.getProjectionSnapshot(),
    skills: coreRuntime.skillRuntime.getAll().map(skill => ({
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
      usage: coreRuntime.engine.getContextUsage(),
      contextWindow: config.contextWindow,
      segments: redactComputerContextSegments(coreRuntime.engine.getContextSegments(), fullConversationTurns),
      compaction: coreRuntime.engine.getContextCompactionState(),
    },
    git: coreRuntime.engine.getGitState(),
    activity,
    projects: params.projects.list(),
    artifacts,
    plugins: params.plugins.list(),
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

export async function listFilteredMemories(
  runtime: AgentRuntime,
  workspacePath: string,
  filters: WorkbenchMemoryFilters = {},
  forceReload = false,
): Promise<WorkbenchMemorySnapshot> {
  const result = await runtime.toolExecutor.memoryList(workspacePath, forceReload, filters.includeInactive === true)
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
    maintenance: runtime.toolExecutor.memoryMaintenanceStatus(),
    history: query ? (await runtime.toolExecutor.memorySearchHistory({ query, limit: 10 })).data?.items : [],
  }
}

export async function rememberWorkbenchMemory(
  runtime: AgentRuntime,
  workspacePath: string,
  conversationId: string,
  input: WorkbenchMemoryCreateInput,
): Promise<WorkbenchMemorySnapshot> {
  const result = await runtime.toolExecutor.memoryRemember({
    workspacePath,
    text: input.text,
    scope: input.scope,
    kind: input.kind,
    confidence: input.confidence,
    tags: input.tags,
    conversationId,
  })
  if (!result.success || !result.data?.id) throw new Error(result.error || 'Unable to create memory')
  const reviewed = await runtime.toolExecutor.memoryUpdate({
    workspacePath,
    id: result.data.id,
    pinned: input.pinned,
    reviewState: 'user_approved',
  })
  if (!reviewed.success) throw new Error(reviewed.error || 'Unable to approve memory')
  return listFilteredMemories(runtime, workspacePath, { includeInactive: true }, true)
}

export async function updateWorkbenchMemory(
  runtime: AgentRuntime,
  workspacePath: string,
  id: string,
  update: WorkbenchMemoryUpdateInput,
): Promise<WorkbenchMemorySnapshot> {
  const result = await runtime.toolExecutor.memoryUpdate({
    workspacePath,
    id,
    ...update,
    reviewState: update.reviewState || 'user_edited',
  })
  if (!result.success) throw new Error(result.error || 'Unable to update memory')
  return listFilteredMemories(runtime, workspacePath, { includeInactive: true }, true)
}

export async function forgetWorkbenchMemory(
  runtime: AgentRuntime,
  workspacePath: string,
  id: string,
  reason?: string,
): Promise<WorkbenchMemorySnapshot> {
  const result = await runtime.toolExecutor.memoryForget({ workspacePath, id, reason })
  if (!result.success) throw new Error(result.error || 'Unable to forget memory')
  return listFilteredMemories(runtime, workspacePath, { includeInactive: true }, true)
}

export function reloadAllSlotsSkills(slots: Iterable<WorkbenchConversationRuntime>): void {
  for (const slot of slots) {
    const activeSkillId = slot.runtime.skillRuntime.getActiveSkillId()
    slot.runtime.skillRuntime.reload()
    syncSkillsToEngine(slot)
    if (activeSkillId && slot.runtime.skillRuntime.getById(activeSkillId)) {
      slot.runtime.skillRuntime.activate(activeSkillId, slot.runtime.engine)
    } else {
      slot.runtime.skillRuntime.deactivate(slot.runtime.engine)
    }
  }
}

export class MemoryMaintenanceScheduler {
  private memoryTimer: ReturnType<typeof setTimeout> | null = null
  private memoryController: AbortController | null = null
  private memoryMaintenance: Promise<void> | null = null

  constructor(
    private readonly memoryHistory: ConversationMemoryHistory | undefined,
    private readonly deps: {
      isDestroyed: () => boolean
      getActiveSlot: () => WorkbenchConversationRuntime
      getSlots: () => ReadonlyMap<string, WorkbenchConversationRuntime>
    },
  ) {}

  get activePromise(): Promise<void> | null {
    return this.memoryMaintenance
  }

  abort(): void {
    this.memoryController?.abort()
  }

  stop(): void {
    this.memoryController?.abort()
    this.memoryHistory?.close()
    if (this.memoryTimer) clearTimeout(this.memoryTimer)
    this.memoryTimer = null
  }

  schedule(delay = 60_000): void {
    if (this.deps.isDestroyed() || !this.memoryHistory || this.memoryTimer) return
    this.memoryTimer = setTimeout(() => {
      this.memoryTimer = null
      if (this.deps.isDestroyed()) return
      const slots = this.deps.getSlots()
      if (this.memoryMaintenance || [...slots.values()].some(slot => conversationConfigurationBusy(slot))) {
        this.schedule()
        return
      }
      const controller = new AbortController()
      this.memoryController = controller
      this.memoryMaintenance = this.deps.getActiveSlot().runtime.engine.maintainMemory(controller.signal)
        .then(() => undefined, () => undefined)
        .finally(() => {
          if (this.memoryController === controller) this.memoryController = null
          this.memoryMaintenance = null
          this.schedule(60_000)
        })
    }, delay)
    this.memoryTimer.unref?.()
  }
}
