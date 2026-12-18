import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import type { AgentEventType } from '@kailoongos/agent-runtime/agentEngine'
import { createAgentRuntime, type AgentRuntime } from '@kailoongos/agent-runtime/runtime/agentRuntime'
import type { AgentCapabilitySelection, AgentMode, AgentTurn } from '@kailoongos/contracts/agentTypes'
import type { ConversationMemoryHistory } from '@kailoongos/conversations/conversations/conversationMemoryHistory'
import { conversationV2IdFactory } from '@kailoongos/conversations/conversations/conversationV2Ids'
import {
  ConversationCatalog,
  ConversationManager,
  ConversationRepositoryV2,
  persistedConversationFromProjectionV2,
  type ConversationMeta,
} from '@kailoongos/conversations/conversations/index'
import {
  deleteConversationAsync,
  loadConversationAsync,
  sameWorkspacePath,
  updateConversationMetadata,
} from '@kailoongos/conversations/conversations/store'
import {
  redactComputerAgentEvent,
  redactComputerCanonicalEvent,
  redactComputerContextSegments,
  redactComputerConversation,
  redactComputerTurns,
} from '../privacy/computerPrivacy'
import type { McpClient } from '@kailoongos/extensions/mcp/client'
import type { PluginService } from '@kailoongos/extensions/plugins/pluginService'
import { getConfigDir, type FluxAgentConfig } from '@kailoongos/models/config'
import { loadProfile } from '@kailoongos/models/profile'
import type { ProfileStorageLayout, WorkspaceBindingRecord, WorkspaceBindingService } from '@kailoongos/profiles'
import { WorkSession } from '../work/index'
import { productPersonalization } from './personalization'
import { collectShutdownStage, throwIfShutdownFailed, type ShutdownStageResult } from './shutdownReport'
import type { WorkbenchDraftSnapshot, WorkbenchSnapshot, WorkbenchSubmitResult } from './types'

export interface WorkbenchConversationRuntime {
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
  lastSyncedTrustDigest?: string | null
  currentRecovery?: WorkbenchSnapshot['conversation']['recovery']
  updatedAt: number
  unsubscribeEngine: () => void
  unsubscribeSession: () => void
}

export const HISTORY_REWRITE_STOP_TIMEOUT_MS = 10_000
export const CONVERSATION_SHUTDOWN_TIMEOUT_MS = 8_000
export const RESOURCE_SHUTDOWN_TIMEOUT_MS = 5_000

const sharedConversationCatalogs = new Map<string, ConversationCatalog>()

export function sharedConversationCatalog(directory: string): ConversationCatalog {
  const key = resolve(directory)
  const existing = sharedConversationCatalogs.get(key)
  if (existing) return existing
  const catalog = new ConversationCatalog(key)
  sharedConversationCatalogs.set(key, catalog)
  return catalog
}

export class WorkbenchUnavailableError extends Error {
  constructor() {
    super('Workbench runtime has been destroyed')
    this.name = 'WorkbenchUnavailableError'
  }
}

export function waitForSettlement<T>(promise: Promise<T>, timeoutMs: number, timeoutMessage: string): Promise<T> {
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

export function withoutRuntimeContext(turn: AgentTurn): AgentTurn {
  if (turn.metadata?.runtimeContext === undefined) return turn
  const metadata = { ...turn.metadata }
  delete metadata.runtimeContext
  return { ...turn, metadata }
}

export function registerInstanceLease(profileStorage: ProfileStorageLayout | undefined, leasePaths: string[]): void {
  const leaseRoots = new Set<string>()
  if (profileStorage?.dataRoot) leaseRoots.add(resolve(profileStorage.dataRoot))
  if (process.env.FLUXAGENT_CONFIG_DIR?.trim()) leaseRoots.add(resolve(process.env.FLUXAGENT_CONFIG_DIR.trim()))
  if (leaseRoots.size === 0) leaseRoots.add(resolve(getConfigDir()))
  const token = randomUUID()
  const instanceId = `desktop-${process.pid}-${token}`
  const startedAt = Date.now()
  const payload = JSON.stringify({ instanceId, pid: process.pid, token, startedAt })
  for (const root of leaseRoots) {
    try {
      const instancesDir = join(root, 'terminal-instances')
      mkdirSync(instancesDir, { recursive: true, mode: 0o700 })
      const leasePath = join(instancesDir, `${instanceId}.json`)
      writeFileSync(leasePath, payload, { flag: 'wx', mode: 0o600 })
      leasePaths.push(leasePath)
    } catch {
      // Ignore non-writable synthetic test environments.
    }
  }
}

export function releaseInstanceLease(leasePaths: string[]): void {
  for (const leasePath of leasePaths.splice(0)) {
    try {
      rmSync(leasePath, { force: true })
    } catch {}
  }
}

export function conversationConfigurationBusy(slot: WorkbenchConversationRuntime): boolean {
  return Boolean(slot.activeRun || slot.historyRewrite || slot.runtime.engine.isRunning() || slot.runtime.engine.isContextCompacting())
}

export function applyPendingConfigurationToSlot(slot: WorkbenchConversationRuntime): void {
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

export function configureConversationSlot(
  slot: WorkbenchConversationRuntime,
  ...configuration: Parameters<AgentRuntime['applyConfiguration']>
): void {
  slot.pendingConfiguration = configuration
  if (!conversationConfigurationBusy(slot)) applyPendingConfigurationToSlot(slot)
}

export function syncSkillsToEngine(slot: WorkbenchConversationRuntime): void {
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

export interface CreateConversationSlotParams {
  workspacePath: string
  workspaceName: string
  config: FluxAgentConfig
  conversationId?: string
  conversationPrefix: string
  mode?: AgentMode
  connectMcp?: boolean
  initialTrustDigest: string | null
  surfaceSystemPrompt?: string
  runtimeStoragePath?: string
  userSkillsRoot?: string
  memoryRoot?: string
  globalMemoryRoot?: string
  memoryHistory?: ConversationMemoryHistory
  workspaceBinding?: WorkspaceBindingRecord
  runtimeLogsRoot?: string
  conversationsRoot?: string
  profileStorage?: ProfileStorageLayout
  workspaceOverlayRoot?: string
  attachmentRoot: string
  workspaceTools?: {
    allowed: string[]
    register(runtime: AgentRuntime): void
  }
  registerSystemPlugins?: (client: McpClient, context: { conversationId: string; ownerConversationId?: string; workspaceOverlayRoot?: string }) => void | (() => void)
  onPersistenceError: (slot: WorkbenchConversationRuntime, conversations: ConversationManager) => void
  onAgentEvent: (slot: WorkbenchConversationRuntime, event: AgentEventType) => void
}

export function createConversationSlot(params: CreateConversationSlotParams): WorkbenchConversationRuntime {
  const workspaceName = params.workspaceName || basename(params.workspacePath) || 'workspace'
  const runtime = createAgentRuntime({
    workspacePath: params.workspacePath,
    workspaceName,
    config: params.config,
    runtimeStoragePath: params.runtimeStoragePath,
    userSkillsRoot: params.userSkillsRoot,
    memoryRoot: params.memoryRoot,
    globalMemoryRoot: params.globalMemoryRoot,
    memoryHistory: params.memoryHistory,
    memoryWorkspaceId: params.workspaceBinding?.id,
    runtimeLogsRoot: params.runtimeLogsRoot,
    conversationId: params.conversationId,
    conversationPrefix: params.conversationPrefix,
    mode: params.mode,
    approvalPolicy: params.config.approvalPolicy,
    capabilityProfile: params.config.capabilityProfile,
    connectMcp: params.connectMcp === true,
    mcpServers: params.connectMcp === true ? ['all'] : undefined,
    trustedProjectMcpDigest: params.initialTrustDigest,
    profile: productPersonalization(loadProfile()),
    surfaceSystemPrompt: params.surfaceSystemPrompt,
    registerChildSystemPlugins: params.registerSystemPlugins
      ? (client, context) => params.registerSystemPlugins?.(client, { ...context, workspaceOverlayRoot: params.workspaceOverlayRoot })
      : undefined,
  })
  if (params.workspaceTools) {
    runtime.engine.setAllowedTools(params.workspaceTools.allowed)
    params.workspaceTools.register(runtime)
  }
  params.registerSystemPlugins?.(runtime.mcpClient, {
    conversationId: runtime.sessionRegistry.getCurrentId(),
    workspaceOverlayRoot: params.workspaceOverlayRoot,
  })
  const work = new WorkSession(runtime.sessionRegistry.getCurrentId())
  let slot!: WorkbenchConversationRuntime
  const conversations = new ConversationManager(
    runtime.engine,
    params.config,
    params.workspacePath,
    () => {
      if (slot) params.onPersistenceError(slot, conversations)
    },
    runtime.sessionRegistry,
    {
      batchJournalStreaming: true,
      persistencePolicy: {
        canonicalEvent: redactComputerCanonicalEvent,
        agentEvent: redactComputerAgentEvent,
        snapshot: redactComputerConversation,
        contextSegment: (segment, turns) => redactComputerContextSegments([segment], turns)[0] ?? segment,
      },
      conversationsRoot: params.conversationsRoot,
      profileId: params.profileStorage?.profileId,
      interactionRoot: params.profileStorage?.interactionRoot,
      conversationV2Root: params.profileStorage?.conversationsV2Root,
      workspaceId: params.workspaceBinding?.id,
      attachmentRoot: params.attachmentRoot,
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
    lastSyncedTrustDigest: params.initialTrustDigest,
    updatedAt: Date.now(),
    unsubscribeEngine: () => undefined,
    unsubscribeSession: () => undefined,
  }
  runtime.engine.setEventRecorder(null)
  slot.unsubscribeEngine = runtime.engine.subscribe(event => params.onAgentEvent(slot, event))
  slot.unsubscribeSession = runtime.sessionRegistry.subscribe(({ currentId }) => {
    slot.work.activate(currentId, currentId, runtime.engine.getFullConversationTurns())
  })
  return slot
}

export async function initializeConversationSlot(
  slot: WorkbenchConversationRuntime,
  plugins: PluginService,
  hasWorkspaceTools: boolean,
): Promise<void> {
  if (hasWorkspaceTools) return
  await Promise.all([
    plugins.initialize(slot.runtime.mcpClient, { conversationId: slot.id }),
    slot.runtime.engine.initializeGit(),
  ])
  slot.runtime.skillRuntime.reload()
  slot.runtime.engine.reloadAgents()
  syncSkillsToEngine(slot)
}

export async function disposeConversationSlot(
  slot: WorkbenchConversationRuntime,
  plugins: PluginService,
): Promise<void> {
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
  await collectShutdownStage(report, 'plugins.detach', () => plugins.detachMcpClient(slot.runtime.mcpClient), RESOURCE_SHUTDOWN_TIMEOUT_MS)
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

export function syncConversationCatalogSlot(catalog: ConversationCatalog, slot: WorkbenchConversationRuntime): ConversationMeta {
  const meta = slot.conversations.getCatalogMeta(slot.updatedAt)
  catalog.upsert(meta, slot.conversations.hasCatalogContent())
  return meta
}

export function listMergedConversationCatalog(params: {
  catalog: ConversationCatalog
  conversationRepositoryV2?: ConversationRepositoryV2
  workspaceBindingService?: WorkspaceBindingService
  workspacePath: string
}): ConversationMeta[] {
  const journalConversations = params.catalog.listAll()
  if (!params.conversationRepositoryV2) return journalConversations

  const bindings = new Map(
    (params.workspaceBindingService?.list().workspaces || []).map(workspace => [workspace.id, workspace]),
  )
  const v2 = params.conversationRepositoryV2.list({ limit: 200 }).conversations
    .filter(conversation => conversation.status !== 'archived')
    .map(conversation => ({
      id: conversation.id,
      title: conversation.title,
      titleSource: conversation.titleSource,
      workspacePath: conversation.workspaceId
        ? bindings.get(conversation.workspaceId)?.localPath || `fluxagent-unbound:${conversation.workspaceId}`
        : params.workspacePath,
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

export async function readWorkspaceTaskHistory(params: {
  catalog: ConversationMeta[]
  workspacePath: string
  conversationRuntimes: ReadonlyMap<string, WorkbenchConversationRuntime>
  conversationRepositoryV2?: ConversationRepositoryV2
  conversationsRoot?: string
}) {
  const relevant = params.catalog
    .filter(item => sameWorkspacePath(item.workspacePath, params.workspacePath) && item.turnCount > 0)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 8)
  return Promise.all(relevant.map(async item => {
    const live = params.conversationRuntimes.get(item.id)
    const turns = live?.runtime.engine.getFullConversationTurns()
      ?? (params.conversationRepositoryV2
        ? persistedConversationFromProjectionV2(params.conversationRepositoryV2.projection(item.id), params.workspacePath)?.turns
        : (await loadConversationAsync(item.id, params.conversationsRoot))?.turns)
      ?? []
    return {
      id: item.id,
      title: item.title,
      updatedAt: item.updatedAt,
      turns: redactComputerTurns(turns)
        .filter(turn => (turn.role === 'user' || turn.role === 'assistant') && turn.metadata?.internal !== true)
        .slice(-6)
        .map(turn => ({ role: turn.role, content: turn.content.slice(0, 1200) })),
    }
  }))
}

export function initializeAdmittedNewSlot(params: {
  slot: WorkbenchConversationRuntime
  assertAvailable: () => void
  isPlatformInitialized: () => boolean
  initializeSlot: (slot: WorkbenchConversationRuntime) => Promise<void>
  destroySlot: (slot: WorkbenchConversationRuntime) => Promise<void>
  conversationRuntimes: Map<string, WorkbenchConversationRuntime>
  conversationRuntimeLoads: Map<string, Promise<WorkbenchConversationRuntime>>
}): Promise<WorkbenchConversationRuntime> {
  const { slot } = params
  const load = Promise.resolve().then(async () => {
    try {
      params.assertAvailable()
      if (params.isPlatformInitialized()) await params.initializeSlot(slot)
      params.assertAvailable()
      params.conversationRuntimes.set(slot.id, slot)
      return slot
    } catch (error) {
      try {
        await params.destroySlot(slot)
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], `Conversation ${slot.id} initialization and cleanup failed`, { cause: cleanupError })
      }
      throw error
    }
  })
  params.conversationRuntimeLoads.set(slot.id, load)
  return load.finally(() => {
    if (params.conversationRuntimeLoads.get(slot.id) === load) params.conversationRuntimeLoads.delete(slot.id)
  })
}

export function loadPersistedConversationSlot(params: {
  id: string
  assertAvailable: () => void
  deletingConversations: ReadonlySet<string>
  createSlot: (id: string) => WorkbenchConversationRuntime
  restorePersistedQueue: (slot: WorkbenchConversationRuntime) => void
  isPlatformInitialized: () => boolean
  initializeSlot: (slot: WorkbenchConversationRuntime) => Promise<void>
  destroySlot: (slot: WorkbenchConversationRuntime) => Promise<void>
  conversationRuntimes: Map<string, WorkbenchConversationRuntime>
  catalog: ConversationCatalog
}): Promise<WorkbenchConversationRuntime> {
  return loadPersistedConversationSlotImpl(params)
}

export async function ensureOrLoadConversationSlot(params: {
  id: string
  assertAvailable: () => void
  deletingConversations: ReadonlySet<string>
  conversationRuntimeLoads: Map<string, Promise<WorkbenchConversationRuntime>>
  conversationRuntimes: Map<string, WorkbenchConversationRuntime>
  createSlot: (id: string) => WorkbenchConversationRuntime
  restorePersistedQueue: (slot: WorkbenchConversationRuntime) => void
  isPlatformInitialized: () => boolean
  initializeSlot: (slot: WorkbenchConversationRuntime) => Promise<void>
  destroySlot: (slot: WorkbenchConversationRuntime) => Promise<void>
  catalog: ConversationCatalog
}): Promise<WorkbenchConversationRuntime> {
  const { id } = params
  params.assertAvailable()
  if (params.deletingConversations.has(id)) throw new Error('Conversation is being deleted')
  const pending = params.conversationRuntimeLoads.get(id)
  if (pending) return pending
  const existing = params.conversationRuntimes.get(id)
  if (existing) return existing
  const load = Promise.resolve().then(() => loadPersistedConversationSlotImpl(params))
  params.conversationRuntimeLoads.set(id, load)
  try {
    return await load
  } finally {
    if (params.conversationRuntimeLoads.get(id) === load) params.conversationRuntimeLoads.delete(id)
  }
}

async function loadPersistedConversationSlotImpl(params: {
  id: string
  assertAvailable: () => void
  deletingConversations: ReadonlySet<string>
  createSlot: (id: string) => WorkbenchConversationRuntime
  restorePersistedQueue: (slot: WorkbenchConversationRuntime) => void
  isPlatformInitialized: () => boolean
  initializeSlot: (slot: WorkbenchConversationRuntime) => Promise<void>
  destroySlot: (slot: WorkbenchConversationRuntime) => Promise<void>
  conversationRuntimes: Map<string, WorkbenchConversationRuntime>
  catalog: ConversationCatalog
}): Promise<WorkbenchConversationRuntime> {
  const { id } = params
  params.assertAvailable()
  if (params.deletingConversations.has(id)) throw new Error('Conversation is being deleted')
  const runtime = params.createSlot(id)
  try {
    const conversation = await runtime.conversations.loadCurrentAsync()
    params.assertAvailable()
    if (params.deletingConversations.has(id)) throw new Error('Conversation is being deleted')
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
    params.restorePersistedQueue(runtime)
    if (params.isPlatformInitialized()) await params.initializeSlot(runtime)
    params.assertAvailable()
    if (params.deletingConversations.has(id)) throw new Error('Conversation is being deleted')
    params.conversationRuntimes.set(id, runtime)
    syncConversationCatalogSlot(params.catalog, runtime)
    return runtime
  } catch (error) {
    if (params.conversationRuntimes.get(id) === runtime) params.conversationRuntimes.delete(id)
    try {
      await params.destroySlot(runtime)
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], `Conversation ${id} initialization and cleanup failed`, { cause: cleanupError })
    }
    throw error
  }
}

export async function deleteConversationById(params: {
  id: string
  assertAvailable: () => void
  deletingConversations: Set<string>
  conversationRuntimeLoads: ReadonlyMap<string, Promise<WorkbenchConversationRuntime>>
  conversationRuntimes: Map<string, WorkbenchConversationRuntime>
  getActiveId: () => string
  setActiveId: (id: string) => void
  getStatus: (slot: WorkbenchConversationRuntime) => WorkbenchSnapshot['runtime']['status']
  initializeNewSlot: () => Promise<WorkbenchConversationRuntime>
  destroySlot: (slot: WorkbenchConversationRuntime) => Promise<void>
  conversationRepositoryV2?: ConversationRepositoryV2
  conversationsRoot?: string
  catalog: ConversationCatalog
  emitSnapshot: () => void
}): Promise<boolean> {
  const { id } = params
  params.assertAvailable()
  if (params.deletingConversations.has(id)) throw new Error('Conversation is already being deleted')
  params.deletingConversations.add(id)
  try {
    await params.conversationRuntimeLoads.get(id)?.catch(() => undefined)
    params.assertAvailable()
    const target = params.conversationRuntimes.get(id)
    if (target && params.getStatus(target) !== 'ready' && params.getStatus(target) !== 'error') {
      throw new Error(id === params.getActiveId()
        ? 'Cannot delete the active conversation while the agent is running'
        : 'Cannot delete a conversation while its agent is running')
    }
    if (target) {
      if (params.getActiveId() === id) {
        const next = [...params.conversationRuntimes.values()].filter(slot => slot.id !== id)
          .sort((left, right) => right.updatedAt - left.updatedAt)[0]
          || await params.initializeNewSlot()
        params.assertAvailable()
        params.setActiveId(next.id)
      }
      params.conversationRuntimes.delete(id)
      await params.destroySlot(target)
    }
    const stored = params.conversationRepositoryV2?.projection(id).conversation
    const archived = Boolean(stored && stored.status !== 'archived')
    if (stored && archived) {
      const at = Date.now()
      params.conversationRepositoryV2!.append([{
        eventId: conversationV2IdFactory(id).stable('archive', id, at),
        profileId: stored.profileId, conversationId: id, workspaceId: stored.workspaceId ?? undefined,
        source: 'user', provenance: 'live', type: 'conversation.archived', at, payload: { archivedAt: at },
      }])
    }
    const deleted = await deleteConversationAsync(id, params.conversationsRoot)
    if (deleted || archived || target) {
      params.catalog.remove(id)
      params.emitSnapshot()
    }
    return deleted || archived || Boolean(target)
  } finally {
    params.deletingConversations.delete(id)
  }
}

export async function renameConversationById(params: {
  id: string
  title: string
  source: 'custom' | 'generated'
  catalog: ConversationCatalog
  conversationRuntimes: ReadonlyMap<string, WorkbenchConversationRuntime>
  conversationRepositoryV2?: ConversationRepositoryV2
  conversationsRoot?: string
  emitSnapshot: () => void
}): Promise<boolean> {
  const { id, title, source } = params
  const indexed = params.catalog.get(id)
  const target = params.conversationRuntimes.get(id)
  let renamed = false
  if (target) {
    renamed = await target.conversations.renameAsync(id, title, source)
    if (renamed) {
      target.updatedAt = Date.now()
      syncConversationCatalogSlot(params.catalog, target)
    }
  } else {
    const requestedTitle = title.trim().replace(/\s+/g, ' ').slice(0, 80)
    const updatedAt = Date.now()
    if (requestedTitle) {
      const stored = params.conversationRepositoryV2?.projection(id).conversation
      if (stored && stored.status !== 'archived') {
        params.conversationRepositoryV2!.append([{
          eventId: conversationV2IdFactory(id).stable('rename', id, requestedTitle, updatedAt),
          profileId: stored.profileId, conversationId: id, workspaceId: stored.workspaceId ?? undefined,
          source: 'user', provenance: 'live', type: 'conversation.renamed', at: updatedAt,
          payload: { title: requestedTitle, titleSource: source },
        }])
        renamed = true
      } else if (!stored && indexed) {
        const next = { ...indexed, title: requestedTitle, titleSource: source, updatedAt }
        renamed = updateConversationMetadata(next, params.conversationsRoot)
        if (renamed) params.catalog.upsert(next)
      }
    }
  }
  if (renamed) params.emitSnapshot()
  return renamed
}

export function recordDraftOnConversations(
  conversations: ConversationManager,
  draft: WorkbenchDraftSnapshot | string,
): boolean {
  const next = typeof draft === 'string'
    ? { text: draft, attachments: [], files: [], pendingPastes: [], capabilities: { items: [] } }
    : draft
  return conversations.recordDraftState({
    text: next.text,
    attachments: next.attachments.map(attachment => ({ ...attachment })),
    files: next.files.map(file => ({ ...file })),
    pendingPastes: next.pendingPastes.map(paste => ({ ...paste })),
    capabilities: { items: (next.capabilities?.items || []).map(item => ({ ...item })) },
  })
}

export async function disposeWorkbenchResources(params: {
  memoryMaintenance: Promise<void> | null
  syncCatalog: () => void
  clearListeners: () => void
  conversationRuntimeLoads: ReadonlyMap<string, Promise<WorkbenchConversationRuntime>>
  conversationRuntimes: Map<string, WorkbenchConversationRuntime>
  destroySlot: (slot: WorkbenchConversationRuntime) => Promise<void>
  plugins: PluginService
  catalog: ConversationCatalog
  leasePaths: string[]
}): Promise<void> {
  const report: ShutdownStageResult[] = []
  if (params.memoryMaintenance) await collectShutdownStage(report, 'memory.stop', () => params.memoryMaintenance!, RESOURCE_SHUTDOWN_TIMEOUT_MS)
  await collectShutdownStage(report, 'catalog.snapshot', () => params.syncCatalog())
  params.clearListeners()
  await Promise.all([
    ...[...params.conversationRuntimeLoads].map(([id, load]) => collectShutdownStage(
      report, `conversation-load:${id}`, () => load.catch(error => {
        if (!(error instanceof WorkbenchUnavailableError)) throw error
      }), RESOURCE_SHUTDOWN_TIMEOUT_MS,
    )),
    ...[...params.conversationRuntimes.values()].map(runtime => collectShutdownStage(
      report, `conversation:${runtime.id}`, () => params.destroySlot(runtime),
    )),
  ])
  await collectShutdownStage(report, 'plugins.destroy', () => params.plugins.destroy(), RESOURCE_SHUTDOWN_TIMEOUT_MS)
  params.conversationRuntimes.clear()
  await collectShutdownStage(report, 'catalog.flush', () => params.catalog.flush(), RESOURCE_SHUTDOWN_TIMEOUT_MS)
  await collectShutdownStage(report, 'instance.lease', () => releaseInstanceLease(params.leasePaths))
  throwIfShutdownFailed('Workbench runtime shutdown failed', report)
}
