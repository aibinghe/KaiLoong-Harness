import { isDeepStrictEqual } from 'node:util'
import type { AgentRuntime } from '@kailoongos/agent-runtime/runtime/agentRuntime'
import {
  REASONING_EFFORTS,
  normalizeApprovalPolicy,
  resolveCapabilityProfileForApproval,
} from '@kailoongos/contracts/agentTypes'
import { maskedApiKey } from '@kailoongos/contracts/apiKeyPresentation'
import { normalizeSandboxConfig } from '@kailoongos/contracts/sandboxTypes'
import { saveProjectMcpSettings } from '@kailoongos/extensions/mcp/settings'
import type { PluginService } from '@kailoongos/extensions/plugins/pluginService'
import {
  FLUXAGENT_PROVIDERS,
  createApiConfigProfile,
  createEmptyConfig,
  getApiConfigProfiles,
  saveConfig,
  switchActiveApiConfig,
  type FluxAgentApiConfigProfile,
  type FluxAgentConfig,
  type ModelCapabilities,
  type ModelMetadataSource,
  type ModelPreset,
} from '@kailoongos/models/config'
import { discoverModelPresets } from '@kailoongos/models/modelDiscovery'
import { getModelReasoningCapabilities } from '@kailoongos/models/modelRegistry'
import { inferProviderFromBaseUrl } from '@kailoongos/models/normalizeBaseUrl'
import { loadProfile, saveProfile } from '@kailoongos/models/profile'
import type { ProfileStorageLayout } from '@kailoongos/profiles'
import {
  configureConversationSlot,
  conversationConfigurationBusy,
  type WorkbenchConversationRuntime,
} from './conversationSlotFactory'
import {
  applyMcpSettingsToRuntimes,
  buildProjectMcpTrust,
  getMcpServerSummaries,
  loadTrustedMcpSettings,
  recordProjectMcpTrust,
  refreshAllRuntimesExecutionTrust,
  trustedProjectMcpDigest,
  validateMcpSettings,
  type ExecutionTrustContext,
} from './mcpExecutionTrust'
import { productPersonalization } from './personalization'
import type {
  WorkbenchEvent,
  WorkbenchModelReasoningUpdate,
  WorkbenchSettingsSaveResult,
  WorkbenchSettingsSnapshot,
  WorkbenchSettingsUpdate,
  WorkbenchSkillSummary,
  WorkbenchSnapshot,
} from './types'

export const MODEL_DISCOVERY_BACKGROUND_REFRESH_INTERVAL_MS = 5 * 60 * 1000

export interface PendingModelReconciliation {
  config: FluxAgentConfig
  profileId: string
  allowFallbackModel: boolean
}

function requirePositiveInteger(value: unknown, name: string): number {
  if (!Number.isInteger(value) || Number(value) <= 0) throw new Error(`${name} must be a positive integer`)
  return Number(value)
}

export function initialPendingModelReconciliation(options: {
  config: FluxAgentConfig
  persistConfig?: (config: FluxAgentConfig) => FluxAgentConfig
  profileStorage?: ProfileStorageLayout
}): PendingModelReconciliation | null {
  const initialActiveProfile = options.config.activeApiConfigId
    ? options.config.apiConfigs?.find(profile => profile.id === options.config.activeApiConfigId)
    : undefined
  if (
    initialActiveProfile
    && initialActiveProfile.id !== 'fluxagent-managed'
    && initialActiveProfile.baseUrl.trim()
    && initialActiveProfile.apiKey.trim()
    && initialActiveProfile.model.trim()
    && !initialActiveProfile.maxOutputTokens
    && (options.persistConfig || options.profileStorage || process.env.FLUXAGENT_CONFIG_DIR)
  ) {
    return {
      config: options.config,
      profileId: initialActiveProfile.id,
      allowFallbackModel: false,
    }
  }
  return null
}

export function validateApiProfile(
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
  const subAgentModels = Object.prototype.hasOwnProperty.call(input, 'subAgentModels')
    ? input.subAgentModels
    : existing?.subAgentModels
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
    subAgentModels,
  })
}

export function configFromSettingsUpdate(currentConfig: FluxAgentConfig, update: WorkbenchSettingsUpdate): FluxAgentConfig {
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

export function mergeActiveModelCapabilities(
  configured?: ModelCapabilities,
  discovered?: ModelCapabilities,
  metadataSources?: ModelMetadataSource[],
): ModelCapabilities | undefined {
  if (!configured && !discovered) return undefined
  const merged: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(configured ?? {})) {
    if (value !== undefined) merged[key] = value
  }
  for (const [key, value] of Object.entries(discovered ?? {})) {
    if (value !== undefined) merged[key] = value
  }
  const efforts = discovered?.reasoningEfforts?.length
    ? discovered.reasoningEfforts
    : configured?.reasoningEfforts
  if (efforts?.length) merged.reasoningEfforts = [...efforts]
  else delete merged.reasoningEfforts

  if (configured?.supportedEndpoints?.length) {
    merged.supportedEndpoints = [...configured.supportedEndpoints]
  }
  // Preserve an explicit user `reasoning: true` toggle when upstream `/models` omits capability flags,
  // while letting API / models.dev `reasoning: true` upgrade an unprobed connection's default `false`.
  if (configured?.reasoning === true && discovered?.reasoning === undefined) {
    merged.reasoning = true
  } else if (discovered?.reasoning === true && (!metadataSources || metadataSources.length === 0)) {
    merged.reasoning = true
  }
  return Object.keys(merged).length > 0 ? (merged as ModelCapabilities) : undefined
}

export function pendingModelReconciliationForUpdate(
  currentConfig: FluxAgentConfig,
  nextConfig: FluxAgentConfig,
  update: WorkbenchSettingsUpdate,
): { profileId: string; allowFallbackModel: boolean } | null {
  const nextProfile = getApiConfigProfiles(nextConfig).find(profile => profile.id === nextConfig.activeApiConfigId)
  const input = update.apiProfiles.find(profile => profile.id === nextProfile?.id)
  if (!nextProfile || !input || nextProfile.id === 'fluxagent-managed') return null
  const currentProfile = getApiConfigProfiles(currentConfig).find(profile => profile.id === nextProfile.id)
  const inputModel = typeof input.model === 'string' ? input.model.trim() : ''
  if (currentProfile) {
    const connectionChanged = currentProfile.provider !== nextProfile.provider
      || currentProfile.baseUrl.replace(/\/+$/, '') !== nextProfile.baseUrl.replace(/\/+$/, '')
      || currentProfile.apiKey !== nextProfile.apiKey
    if (connectionChanged && (!inputModel || inputModel === currentProfile.model)) {
      return { profileId: nextProfile.id, allowFallbackModel: true }
    }
  }
  if (nextProfile.baseUrl.trim() && inputModel && (!nextProfile.modelMetadataSources?.length || !nextProfile.maxOutputTokens)) {
    return { profileId: nextProfile.id, allowFallbackModel: false }
  }
  return null
}

export function configWithDiscoveredModel(config: FluxAgentConfig, preset: ModelPreset): FluxAgentConfig {
  const activeApiConfigId = config.activeApiConfigId
  if (!activeApiConfigId) return config
  const profiles = getApiConfigProfiles(config).map(profile => profile.id === activeApiConfigId
    ? createApiConfigProfile({
      ...profile,
      model: preset.model,
      contextWindow: preset.contextWindow,
      maxTokens: preset.maxTokens,
      maxOutputTokens: preset.maxOutputTokens,
      modelCapabilities: mergeActiveModelCapabilities(
        profile.modelCapabilities,
        preset.capabilities,
        profile.modelMetadataSources,
      ),
      modelMetadataSources: preset.metadataSources,
      reasoning: profile.model.toLowerCase() === preset.model.toLowerCase() && profile.reasoning
        ? profile.reasoning
        : preset.reasoning,
    })
    : profile)
  return switchActiveApiConfig({ ...config, apiConfigs: profiles }, activeApiConfigId)
}

export function buildSettingsSnapshot(params: {
  discovery: Awaited<ReturnType<typeof discoverModelPresets>>
  config: FluxAgentConfig
  isCurrentConfig: boolean
  refreshing?: boolean
  activeSlot: WorkbenchConversationRuntime
  slots: Iterable<WorkbenchConversationRuntime>
  plugins: PluginService
  trustContext: ExecutionTrustContext
  getSkills: () => WorkbenchSkillSummary[]
}): WorkbenchSettingsSnapshot {
  const { discovery, config, refreshing = false } = params
  if (params.isCurrentConfig && !discovery.stale) {
    const apiModels = discovery.models.filter(item => item.availability === 'api')
    const nextPresets = apiModels.length > 0 ? apiModels : undefined
    for (const slot of params.slots) {
      slot.runtime.engine.setAvailableModelPresets(nextPresets)
    }
  }
  const activeModelKey = config.model.trim().toLowerCase()
  const coreRuntime: AgentRuntime = params.activeSlot.runtime
  return {
    schemaVersion: 1,
    activeApiConfigId: config.activeApiConfigId,
    memoryPolicy: coreRuntime.toolExecutor.memoryMaintenanceStatus()?.policy,
    approvalPolicy: config.approvalPolicy,
    capabilityProfile: config.capabilityProfile ?? 'workspace-write',
    sandbox: normalizeSandboxConfig(config.sandbox),
    sandboxStatus: coreRuntime.toolExecutor.getSandboxStatus?.(),
    gitEnabled: config.gitEnabled !== false,
    apiProfiles: getApiConfigProfiles(config).map(({ apiKey, ...profile }) => ({
      ...profile,
      ...(profile.subAgentModels ? { subAgentModels: { ...profile.subAgentModels } } : {}),
      hasApiKey: Boolean(apiKey),
      apiKeyPreview: maskedApiKey(apiKey),
    })),
    models: (() => {
      const sourceModels = [...discovery.models]
      if (
        activeModelKey
        && config.activeApiConfigId !== 'fluxagent-managed'
        && !sourceModels.some(item => item.model.trim().toLowerCase() === activeModelKey)
      ) {
        sourceModels.unshift({
          id: config.model,
          name: config.model,
          model: config.model,
          provider: config.provider,
          baseUrl: config.baseUrl,
          contextWindow: config.contextWindow,
          maxTokens: config.maxTokens,
          maxOutputTokens: config.maxOutputTokens,
          reasoning: config.reasoning,
          description: 'Currently configured model.',
          capabilities: config.modelCapabilities,
          metadataSources: config.modelMetadataSources ?? ['default'],
          availability: 'configured',
        })
      }
      return sourceModels.map(model => {
        const isActiveModel = model.model.trim().toLowerCase() === activeModelKey
        const capabilities = isActiveModel
          ? mergeActiveModelCapabilities(config.modelCapabilities, model.capabilities, config.modelMetadataSources)
          : model.capabilities
        const effectiveProvider = model.provider === 'custom'
          ? inferProviderFromBaseUrl(model.baseUrl || config.baseUrl, 'custom')
          : model.provider
        return {
          ...model,
          capabilities,
          reasoningCapabilities: getModelReasoningCapabilities(
            model.model,
            effectiveProvider,
            capabilities,
          ),
        }
      })
    })(),
    modelDiscovery: {
      source: discovery.source,
      stale: discovery.stale,
      fetchedAt: discovery.fetchedAt,
      refreshing,
      error: discovery.error,
    },
    profile: productPersonalization(loadProfile()),
    skills: params.getSkills(),
    mcpServers: getMcpServerSummaries({
      slot: params.activeSlot,
      plugins: params.plugins,
      trustContext: params.trustContext,
    }),
    projectMcp: buildProjectMcpTrust(params.trustContext),
    plugins: params.plugins.list(),
  }
}

export function reconcilePendingModelDiscovery(params: {
  config: FluxAgentConfig
  discovery: Awaited<ReturnType<typeof discoverModelPresets>>
  allowFallbackSource?: boolean
  pending: PendingModelReconciliation | null
  setPending: (next: PendingModelReconciliation | null) => void
  persistConfig?: (config: FluxAgentConfig) => FluxAgentConfig
  setConfig: (config: FluxAgentConfig) => void
  slots: Iterable<WorkbenchConversationRuntime>
  startNextQueuedPromptIfIdle: (slot: WorkbenchConversationRuntime) => boolean
  emit: (event: WorkbenchEvent) => void
  getSnapshot: () => WorkbenchSnapshot
}): FluxAgentConfig {
  const { config, discovery, allowFallbackSource = false, pending } = params
  if (!pending || pending.config !== config) return config
  if (discovery.source !== 'network' && !(allowFallbackSource && discovery.source === 'fallback')) {
    return config
  }
  const activeProfile = getApiConfigProfiles(config).find(profile => profile.id === pending.profileId)
  if (!activeProfile) {
    params.setPending(null)
    return config
  }
  const exactApi = discovery.source === 'network'
    ? discovery.models.find(model => (
        model.availability === 'api' && model.model.toLowerCase() === activeProfile.model.toLowerCase()
      ))
    : undefined
  const exactModelsDev = !exactApi && !pending.allowFallbackModel
    ? discovery.models.find(model => (
        model.model.toLowerCase() === activeProfile.model.toLowerCase()
        && Boolean(model.metadataSources?.includes('models.dev'))
      ))
    : undefined
  const selected = exactApi ?? exactModelsDev ?? (discovery.source === 'network' && pending.allowFallbackModel
    ? discovery.models.find(model => model.availability === 'api')
    : undefined)
  params.setPending(null)
  if (!selected) return config

  const savedConfig = (params.persistConfig ?? saveConfig)(configWithDiscoveredModel(config, selected))
  params.setConfig(savedConfig)
  const profile = productPersonalization(loadProfile())
  const slots = [...params.slots]
  for (const slot of slots) {
    configureConversationSlot(slot, savedConfig, {
      profile,
      approvalPolicy: savedConfig.approvalPolicy,
      capabilityProfile: savedConfig.capabilityProfile,
    })
    slot.conversations.updateConfig(savedConfig)
  }
  for (const slot of slots) params.startNextQueuedPromptIfIdle(slot)
  params.emit({ type: 'snapshot', snapshot: params.getSnapshot() })
  return savedConfig
}

export async function saveWorkbenchSettings(params: {
  update: WorkbenchSettingsUpdate
  currentConfig: FluxAgentConfig
  persistConfig?: (config: FluxAgentConfig) => FluxAgentConfig
  setConfig: (config: FluxAgentConfig) => void
  setPendingModelReconciliation: (next: PendingModelReconciliation | null, resetRefreshTimer: boolean) => void
  abortMemoryMaintenance: () => void
  activeSlot: WorkbenchConversationRuntime
  trustContext: ExecutionTrustContext
  hasWorkspaceTools: boolean
  startNextQueuedPromptIfIdle: (slot: WorkbenchConversationRuntime) => boolean
  getSnapshot: () => WorkbenchSnapshot
  emit: (event: WorkbenchEvent) => void
  getSettings: () => Promise<WorkbenchSettingsSnapshot>
}): Promise<WorkbenchSettingsSaveResult> {
  const { update, currentConfig, trustContext } = params
  const loadedMcp = loadTrustedMcpSettings(trustContext)
  const nextMcpSettings = update.mcpServers ? validateMcpSettings(update.mcpServers, loadedMcp.mcpServers) : undefined
  const mcpChanged = nextMcpSettings && !isDeepStrictEqual(
    nextMcpSettings,
    validateMcpSettings(
      Object.entries(loadedMcp.mcpServers).map(([name, config]) => ({ ...config, name })),
      loadedMcp.mcpServers,
    ),
  )
  if (mcpChanged && buildProjectMcpTrust(trustContext).digest) {
    // Saving writes the project file from the visible list and would either drop untrusted MCP entries or implicitly trust unreviewed hooks/execPolicy.
    throw new Error('这个项目自带尚未信任的 MCP 或执行配置，请先在设置里决定是否信任，再修改 MCP 连接')
  }
  const slots = [...trustContext.slots]
  if (mcpChanged && slots.some(slot => conversationConfigurationBusy(slot))) {
    throw new Error('MCP 连接仍被任务使用，请在任务结束后更新连接设置')
  }
  if (update.memoryPolicy) {
    params.abortMemoryMaintenance()
    params.activeSlot.runtime.toolExecutor.memorySetPolicy(update.memoryPolicy)
  }
  const nextConfig = configFromSettingsUpdate(currentConfig, update)
  const pendingModelReconciliation = pendingModelReconciliationForUpdate(currentConfig, nextConfig, update)
  const approvalPolicy = normalizeApprovalPolicy(update.approvalPolicy, currentConfig.approvalPolicy)
  const capabilityProfile = resolveCapabilityProfileForApproval(
    approvalPolicy,
    update.capabilityProfile,
    currentConfig.capabilityProfile,
  )
  const sandbox = normalizeSandboxConfig(
    update.sandbox
      ? {
        ...normalizeSandboxConfig(currentConfig.sandbox),
        ...update.sandbox,
        filesystem: {
          ...normalizeSandboxConfig(currentConfig.sandbox).filesystem,
          ...(update.sandbox.filesystem ?? {}),
        },
        network: {
          ...normalizeSandboxConfig(currentConfig.sandbox).network,
          ...(update.sandbox.network ?? {}),
        },
      }
      : currentConfig.sandbox,
  )
  const savedConfig = (params.persistConfig ?? saveConfig)({
    ...nextConfig,
    approvalPolicy,
    capabilityProfile,
    sandbox,
    gitEnabled: update.gitEnabled !== false,
  })
  const savedProfile = saveProfile(productPersonalization({ ...loadProfile(), ...update.profile }))
  if (mcpChanged && nextMcpSettings) {
    const digest = saveProjectMcpSettings(trustContext.workspacePath, nextMcpSettings)
    if (digest) recordProjectMcpTrust(trustContext.workspaceBinding, trustContext.workspaceBindingService, digest)
    await applyMcpSettingsToRuntimes(slots, nextMcpSettings, params.hasWorkspaceTools)
    refreshAllRuntimesExecutionTrust(
      slots,
      trustedProjectMcpDigest(trustContext.workspacePath, trustContext.workspaceBinding, trustContext.workspaceBindingService),
      true,
    )
  }
  params.setConfig(savedConfig)
  params.setPendingModelReconciliation(
    pendingModelReconciliation
      ? {
          config: savedConfig,
          profileId: pendingModelReconciliation.profileId,
          allowFallbackModel: pendingModelReconciliation.allowFallbackModel,
        }
      : null,
    Boolean(pendingModelReconciliation),
  )
  for (const slot of slots) {
    configureConversationSlot(slot, savedConfig, {
      profile: savedProfile,
      approvalPolicy,
      capabilityProfile,
      sandbox,
    })
    slot.conversations.updateConfig(savedConfig)
  }
  for (const slot of slots) params.startNextQueuedPromptIfIdle(slot)
  const snapshot = params.getSnapshot()
  params.emit({ type: 'snapshot', snapshot })
  return {
    settings: await params.getSettings(),
    snapshot,
  }
}

export function startModelDiscoveryBackgroundRefresh(params: {
  config: FluxAgentConfig
  isDestroyed: () => boolean
  getCurrentConfig: () => FluxAgentConfig
  reconcile: (config: FluxAgentConfig, discovery: Awaited<ReturnType<typeof discoverModelPresets>>, allowFallback: boolean) => FluxAgentConfig
  buildSnapshot: (discovery: Awaited<ReturnType<typeof discoverModelPresets>>, config: FluxAgentConfig) => WorkbenchSettingsSnapshot
  emit: (event: WorkbenchEvent) => void
  onSettled: (refresh: Promise<void>, completedConfig: FluxAgentConfig) => void
}): Promise<void> {
  const { config } = params
  let completedConfig = config
  const refresh = discoverModelPresets(config, { force: true })
    .then(discovery => {
      if (params.isDestroyed() || params.getCurrentConfig() !== config) return
      completedConfig = params.reconcile(config, discovery, true)
      params.emit({ type: 'settings-updated', settings: params.buildSnapshot(discovery, completedConfig) })
    })
    .catch(async () => {
      if (params.isDestroyed() || params.getCurrentConfig() !== config) return
      const cached = await discoverModelPresets(config, { cacheOnly: true })
      if (params.isDestroyed() || params.getCurrentConfig() !== config) return
      params.emit({
        type: 'settings-updated',
        settings: params.buildSnapshot({ ...cached, stale: true, error: cached.error || '模型获取失败，请重试。' }, config),
      })
    })
    .finally(() => {
      params.onSettled(refresh, completedConfig)
    })
  return refresh
}

export class SettingsController {
  private modelDiscoveryRefresh: Promise<void> | null = null
  private modelDiscoveryRefreshStartedAt = 0
  private pendingModelReconciliation: PendingModelReconciliation | null

  constructor(
    initialOptions: {
      config: FluxAgentConfig
      persistConfig?: (config: FluxAgentConfig) => FluxAgentConfig
      profileStorage?: ProfileStorageLayout
    },
    private readonly deps: {
      getConfig: () => FluxAgentConfig
      setConfig: (next: FluxAgentConfig) => void
      persistConfig?: (config: FluxAgentConfig) => FluxAgentConfig
      isDestroyed: () => boolean
      getActiveSlot: () => WorkbenchConversationRuntime
      getTrustContext: () => ExecutionTrustContext
      plugins: PluginService
      hasWorkspaceTools: boolean
      abortMemoryMaintenance: () => void
      startNextQueuedPromptIfIdle: (slot: WorkbenchConversationRuntime) => boolean
      getSnapshot: () => WorkbenchSnapshot
      emit: (event: WorkbenchEvent) => void
    },
  ) {
    this.pendingModelReconciliation = initialPendingModelReconciliation(initialOptions)
  }

  get hasPendingModelReconciliation(): boolean {
    return this.pendingModelReconciliation !== null
  }

  clearRefresh(): void {
    this.modelDiscoveryRefresh = null
  }

  async getSettings(forceModels = false): Promise<WorkbenchSettingsSnapshot> {
    let config = this.deps.getConfig()
    let discovery = await discoverModelPresets(config, forceModels ? { force: true } : { cacheOnly: true })
    while (config !== this.deps.getConfig()) {
      config = this.deps.getConfig()
      forceModels = false
      discovery = await discoverModelPresets(config, { cacheOnly: true })
    }
    const settingsConfig = this.reconcilePending(config, discovery, forceModels)
    if (!forceModels) this.scheduleRefresh()
    return this.snapshot(discovery, settingsConfig, !forceModels && Boolean(this.modelDiscoveryRefresh))
  }

  async previewSettingsModels(update: WorkbenchSettingsUpdate): Promise<WorkbenchSettingsSnapshot> {
    const config = configFromSettingsUpdate(this.deps.getConfig(), update)
    return this.snapshot(await discoverModelPresets(config, { force: true }), config)
  }

  async saveSettings(update: WorkbenchSettingsUpdate | WorkbenchModelReasoningUpdate): Promise<WorkbenchSettingsSaveResult> {
    if (!update || typeof update !== 'object') throw new Error('Invalid settings payload')
    const result = 'modelReasoning' in update
      ? await this.saveModelReasoning(update.modelReasoning)
      : await this.saveFullSettings(update)
    this.deps.emit({ type: 'settings-updated', settings: result.settings })
    return result
  }

  private async saveModelReasoning(update: WorkbenchModelReasoningUpdate['modelReasoning']): Promise<WorkbenchSettingsSaveResult> {
    const settings = await this.getSettings()
    const current = this.deps.getConfig()
    const profiles = getApiConfigProfiles(current)
    const active = profiles.find(profile => profile.id === current.activeApiConfigId)
    if (!active || active.id !== update?.apiConfigId || active.model !== update.model) {
      throw new Error('当前模型已切换，请重新打开推理强度菜单')
    }
    const reasoning = update.config
    if (!reasoning || typeof reasoning !== 'object' || Array.isArray(reasoning)
      || (reasoning.enabled !== undefined && typeof reasoning.enabled !== 'boolean')
      || (reasoning.effort !== undefined && !REASONING_EFFORTS.includes(reasoning.effort))
      || (reasoning.budgetTokens !== undefined && (!Number.isSafeInteger(reasoning.budgetTokens) || reasoning.budgetTokens < 1))) {
      throw new Error('推理设置无效')
    }
    const discovered = settings.activeApiConfigId === active.id && settings.models.find(model => model.model === active.model)
    const modelCapabilities = discovered ? discovered.capabilities : active.modelCapabilities
    const nextProfile = createApiConfigProfile({ ...active, modelCapabilities, reasoning, updatedAt: Date.now() })
    const apiConfigs = profiles.map(profile => profile.id === active.id ? nextProfile : profile)
    const next = switchActiveApiConfig({ ...current, apiConfigs }, active.id)
    const profile = productPersonalization(loadProfile())
    const saved = (this.deps.persistConfig ?? saveConfig)(next)
    this.deps.setConfig(saved)
    if (this.pendingModelReconciliation?.config === current) {
      this.pendingModelReconciliation = { ...this.pendingModelReconciliation, config: saved }
    }
    const slots = this.deps.getTrustContext().slots
    for (const slot of slots) {
      configureConversationSlot(slot, saved, { profile, approvalPolicy: saved.approvalPolicy, capabilityProfile: saved.capabilityProfile })
      slot.conversations.updateConfig(saved)
    }
    for (const slot of slots) this.deps.startNextQueuedPromptIfIdle(slot)
    const snapshot = this.deps.getSnapshot()
    this.deps.emit({ type: 'snapshot', snapshot })
    const savedSettings = await this.getSettings()
    return { settings: savedSettings, snapshot: this.deps.getSnapshot() }
  }

  private saveFullSettings(update: WorkbenchSettingsUpdate): Promise<WorkbenchSettingsSaveResult> {
    return saveWorkbenchSettings({
      update,
      currentConfig: this.deps.getConfig(),
      persistConfig: this.deps.persistConfig,
      setConfig: next => this.deps.setConfig(next),
      setPendingModelReconciliation: (next, resetRefresh) => {
        this.pendingModelReconciliation = next
        if (resetRefresh) this.modelDiscoveryRefreshStartedAt = 0
      },
      abortMemoryMaintenance: () => this.deps.abortMemoryMaintenance(),
      activeSlot: this.deps.getActiveSlot(),
      trustContext: this.deps.getTrustContext(),
      hasWorkspaceTools: this.deps.hasWorkspaceTools,
      startNextQueuedPromptIfIdle: slot => this.deps.startNextQueuedPromptIfIdle(slot),
      getSnapshot: () => this.deps.getSnapshot(),
      emit: event => this.deps.emit(event),
      getSettings: () => this.getSettings(false),
    })
  }

  scheduleRefresh(): void {
    if (this.deps.isDestroyed() || !this.deps.getConfig().baseUrl || this.modelDiscoveryRefresh) return
    const now = Date.now()
    if (now - this.modelDiscoveryRefreshStartedAt < MODEL_DISCOVERY_BACKGROUND_REFRESH_INTERVAL_MS) return
    this.modelDiscoveryRefreshStartedAt = now
    this.modelDiscoveryRefresh = startModelDiscoveryBackgroundRefresh({
      config: this.deps.getConfig(),
      isDestroyed: () => this.deps.isDestroyed(),
      getCurrentConfig: () => this.deps.getConfig(),
      reconcile: (cfg, disc, fallback) => this.reconcilePending(cfg, disc, fallback),
      buildSnapshot: (disc, cfg) => this.snapshot(disc, cfg),
      emit: event => this.deps.emit(event),
      onSettled: (refresh, completedConfig) => {
        if (this.modelDiscoveryRefresh !== refresh) return
        this.modelDiscoveryRefresh = null
        if (!this.deps.isDestroyed() && this.deps.getConfig() !== completedConfig) {
          this.modelDiscoveryRefreshStartedAt = 0
          this.scheduleRefresh()
        }
      },
    })
  }

  private snapshot(
    discovery: Awaited<ReturnType<typeof discoverModelPresets>>,
    config = this.deps.getConfig(),
    refreshing = false,
  ): WorkbenchSettingsSnapshot {
    const trustContext = this.deps.getTrustContext()
    return buildSettingsSnapshot({
      discovery,
      config,
      isCurrentConfig: config === this.deps.getConfig(),
      refreshing,
      activeSlot: this.deps.getActiveSlot(),
      slots: trustContext.slots,
      plugins: this.deps.plugins,
      trustContext,
      getSkills: () => this.deps.getSnapshot().skills,
    })
  }

  private reconcilePending(
    config: FluxAgentConfig,
    discovery: Awaited<ReturnType<typeof discoverModelPresets>>,
    allowFallbackSource = false,
  ): FluxAgentConfig {
    return reconcilePendingModelDiscovery({
      config,
      discovery,
      allowFallbackSource,
      pending: this.pendingModelReconciliation,
      setPending: next => { this.pendingModelReconciliation = next },
      persistConfig: this.deps.persistConfig,
      setConfig: next => this.deps.setConfig(next),
      slots: this.deps.getTrustContext().slots,
      startNextQueuedPromptIfIdle: slot => this.deps.startNextQueuedPromptIfIdle(slot),
      emit: event => this.deps.emit(event),
      getSnapshot: () => this.deps.getSnapshot(),
    })
  }
}
