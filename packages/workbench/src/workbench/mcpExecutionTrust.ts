import type { AgentRuntime } from '@kailoongos/agent-runtime/runtime/agentRuntime'
import type { AgentCapabilitySelection } from '@kailoongos/contracts/agentTypes'
import type { HookEngine } from '@kailoongos/extensions/hooks/hookEngine'
import {
  computeProjectExecutionTrustDigest,
  isProjectExecutionTrusted,
  loadMcpSettings,
} from '@kailoongos/extensions/mcp/settings'
import type { McpServerConfig, McpSettings } from '@kailoongos/extensions/mcp/types'
import type { PluginService } from '@kailoongos/extensions/plugins/pluginService'
import type { WorkspaceBindingRecord, WorkspaceBindingService } from '@kailoongos/profiles'
import { conversationConfigurationBusy, type WorkbenchConversationRuntime } from './conversationSlotFactory'
import type {
  WorkbenchMcpServerSummary,
  WorkbenchProjectMcpTrust,
  WorkbenchSettingsSnapshot,
  WorkbenchSettingsUpdate,
} from './types'

export interface ExecutionTrustContext {
  workspacePath: string
  workspaceBinding?: WorkspaceBindingRecord
  workspaceBindingService?: WorkspaceBindingService
  slots: readonly WorkbenchConversationRuntime[]
}

export function cloneMcpConfig(config: McpServerConfig): McpServerConfig {
  return {
    ...config,
    args: config.args ? [...config.args] : undefined,
    env: config.env ? { ...config.env } : undefined,
    httpHeaders: config.httpHeaders ? { ...config.httpHeaders } : undefined,
    enabledTools: config.enabledTools ? [...config.enabledTools] : undefined,
    disabledTools: config.disabledTools ? [...config.disabledTools] : undefined,
  }
}

export function storedProjectExecutionTrustDigest(
  workspaceBinding?: WorkspaceBindingRecord,
  workspaceBindingService?: WorkspaceBindingService,
): string | null {
  const binding = workspaceBinding && workspaceBindingService?.get(workspaceBinding.id)
  return binding?.projectSettingsTrust?.digest ?? null
}

/** Live-verified cryptographic execution bundle digest; returns null immediately if disk files changed or errored. */
export function trustedProjectMcpDigest(
  workspacePath: string,
  workspaceBinding?: WorkspaceBindingRecord,
  workspaceBindingService?: WorkspaceBindingService,
): string | null {
  const stored = storedProjectExecutionTrustDigest(workspaceBinding, workspaceBindingService)
  if (!stored) return null
  return isProjectExecutionTrusted(workspacePath, stored) ? stored : null
}

export function resolveSlotHookEngine(slot: WorkbenchConversationRuntime): HookEngine | null {
  const runtimeWithHooks = slot.runtime as AgentRuntime & { hookEngine?: HookEngine | null }
  if (runtimeWithHooks.hookEngine) return runtimeWithHooks.hookEngine
  const engineWithHooks = slot.runtime.engine as unknown as {
    getHookEngine?: () => HookEngine | null
    hookEngine?: HookEngine | null
  }
  return engineWithHooks.getHookEngine?.() ?? engineWithHooks.hookEngine ?? null
}

export function syncSlotExecutionTrust(
  slot: WorkbenchConversationRuntime,
  verifiedDigest: string | null,
  forceReload = false,
): void {
  const trusted = verifiedDigest !== null
  const hookEngine = resolveSlotHookEngine(slot)
  if (
    !forceReload
    && slot.lastSyncedTrustDigest === verifiedDigest
    && hookEngine
    && hookEngine.isWorkspaceTrusted() === trusted
  ) {
    return
  }
  slot.lastSyncedTrustDigest = verifiedDigest
  const extensibleRuntime = slot.runtime as AgentRuntime & {
    refreshProjectExecutionTrust?: (trustedProjectDigest: string | null) => void
  }
  extensibleRuntime.refreshProjectExecutionTrust?.(verifiedDigest)
  if (hookEngine) {
    hookEngine.setWorkspaceTrusted(trusted)
    if (forceReload) hookEngine.reload()
  }
  const engineInternal = slot.runtime.engine as unknown as {
    permissions?: { setWorkspaceTrusted?: (isTrusted: boolean) => void }
  }
  engineInternal.permissions?.setWorkspaceTrusted?.(trusted)
}

export function refreshAllRuntimesExecutionTrust(
  slots: Iterable<WorkbenchConversationRuntime>,
  verifiedDigest: string | null,
  forceReload = false,
): void {
  for (const slot of slots) {
    syncSlotExecutionTrust(slot, verifiedDigest, forceReload)
  }
}

export function recordProjectMcpTrust(
  workspaceBinding: WorkspaceBindingRecord | undefined,
  workspaceBindingService: WorkspaceBindingService | undefined,
  digest: string,
): void {
  if (!workspaceBinding || !workspaceBindingService) {
    throw new Error('This workspace has no binding to record trust in')
  }
  workspaceBindingService.trustProjectSettings(workspaceBinding.id, digest)
}

/** Project MCP servers load only when the workspace's live execution bundle matches the trusted digest. */
export function loadTrustedMcpSettings(context: ExecutionTrustContext) {
  const verifiedDigest = trustedProjectMcpDigest(
    context.workspacePath,
    context.workspaceBinding,
    context.workspaceBindingService,
  )
  refreshAllRuntimesExecutionTrust(context.slots, verifiedDigest, false)
  return loadMcpSettings(context.workspacePath, verifiedDigest)
}

export function buildProjectMcpTrust(context: ExecutionTrustContext): WorkbenchProjectMcpTrust {
  const verifiedDigest = trustedProjectMcpDigest(
    context.workspacePath,
    context.workspaceBinding,
    context.workspaceBindingService,
  )
  refreshAllRuntimesExecutionTrust(context.slots, verifiedDigest, false)
  const loaded = loadMcpSettings(context.workspacePath, verifiedDigest)
  const bundle = loaded.trustBundle
  const isTrusted = verifiedDigest !== null && bundle.digest === verifiedDigest
  const hasUntrustedExecutionConfig = !isTrusted && bundle.digest !== null
  return {
    untrusted: loaded.untrustedProjectServers,
    digest: hasUntrustedExecutionConfig ? bundle.digest : null,
    errors: loaded.errors,
    ...(hasUntrustedExecutionConfig && bundle.hasHooks
      ? { hasHooks: true, hookRuleCount: bundle.summary.hookRuleCount }
      : {}),
    ...(hasUntrustedExecutionConfig && bundle.hasExecPolicy
      ? { hasExecPolicy: true, execPolicyRuleCount: bundle.summary.execPolicyTotalRuleCount }
      : {}),
    ...(hasUntrustedExecutionConfig && bundle.sources.length > 0
      ? { sources: [...bundle.sources] }
      : {}),
  }
}

export function getMcpServerSummaries(params: {
  slot: WorkbenchConversationRuntime
  plugins: PluginService
  trustContext: ExecutionTrustContext
}): WorkbenchMcpServerSummary[] {
  const settings = loadTrustedMcpSettings(params.trustContext)
  const connections = new Map(params.slot.runtime.mcpClient.getAllConnections().map(connection => [connection.name, connection]))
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
  for (const connection of params.slot.runtime.mcpClient.getAllConnections()) {
    if (!connection.system || summaries.some(summary => summary.name === connection.name)) continue
    summaries.unshift({
      name: connection.name,
      displayName: connection.name === 'browser' ? '内置浏览器' : connection.name === 'computer' ? '电脑操控' : params.plugins.getByServerName(connection.name)?.manifest.name || connection.name,
      description: connection.name === 'browser'
        ? '安全浏览网页、检索资料并完成在线任务'
        : connection.name === 'computer'
          ? '在你授权后操作原生应用，并在每一步重新观察和验收'
          : params.plugins.getByServerName(connection.name)?.manifest.description || connection.instructions,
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

export function validateMcpSettings(
  inputs: NonNullable<WorkbenchSettingsUpdate['mcpServers']>,
  existingServers: Record<string, McpServerConfig>,
): McpSettings {
  if (inputs.length > 32) throw new Error('Too many MCP servers')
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
    const current = existingServers[name]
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

export async function applyMcpSettingsToRuntimes(
  slots: Iterable<WorkbenchConversationRuntime>,
  settings: McpSettings,
  hasWorkspaceTools: boolean,
): Promise<void> {
  if (hasWorkspaceTools) return
  await Promise.all([...slots].map(async slot => {
    await slot.runtime.mcpClient.disconnectAll({ preserveSystem: true })
    await Promise.all(Object.entries(settings.mcpServers)
      .filter(([, config]) => config.enabled)
      .map(([name, config]) => slot.runtime.mcpClient.connect(name, config)))
  }))
}

export async function trustProjectMcpBundle(params: {
  digest: string
  trustContext: ExecutionTrustContext
  hasWorkspaceTools: boolean
  emitSnapshot: () => void
  getSettings: () => Promise<WorkbenchSettingsSnapshot>
}): Promise<WorkbenchSettingsSnapshot> {
  const bundle = computeProjectExecutionTrustDigest(params.trustContext.workspacePath)
  if (!bundle.digest) {
    if (bundle.errors.length > 0) {
      throw new Error(`项目执行配置包含错误，无法信任：${bundle.errors[0]}`)
    }
    return params.getSettings()
  }
  if (bundle.digest !== params.digest) {
    throw new Error('项目的执行或 MCP 设置在你查看后又变了，请重新查看再决定是否信任')
  }
  const current = loadTrustedMcpSettings(params.trustContext)
  if (
    current.untrustedProjectServers.length > 0
    && [...params.trustContext.slots].some(slot => conversationConfigurationBusy(slot))
  ) {
    throw new Error('MCP 连接仍被任务使用，请在任务结束后再信任项目 MCP 服务')
  }
  recordProjectMcpTrust(params.trustContext.workspaceBinding, params.trustContext.workspaceBindingService, bundle.digest)
  if (current.untrustedProjectServers.length > 0) {
    await applyMcpSettingsToRuntimes(params.trustContext.slots, loadTrustedMcpSettings(params.trustContext), params.hasWorkspaceTools)
  }
  refreshAllRuntimesExecutionTrust(params.trustContext.slots, bundle.digest, true)
  params.emitSnapshot()
  return params.getSettings()
}

export async function reconnectMcpServer(params: {
  name: string
  hasWorkspaceTools: boolean
  trustContext: ExecutionTrustContext
  emitSnapshot: () => void
  getSettings: () => Promise<WorkbenchSettingsSnapshot>
}): Promise<WorkbenchSettingsSnapshot> {
  if (params.hasWorkspaceTools) throw new Error('Local MCP connections are unavailable in an SSH workspace')
  const settings = loadTrustedMcpSettings(params.trustContext)
  const config = settings.mcpServers[params.name]
  if (!config) throw new Error(`MCP server not found: ${params.name}`)
  if (!config.enabled) throw new Error(`MCP server is disabled: ${params.name}`)
  await Promise.all([...params.trustContext.slots].map(slot => slot.runtime.mcpClient.connect(params.name, config)))
  params.emitSnapshot()
  return params.getSettings()
}

export function resolveCapabilitySelection(
  selection: AgentCapabilitySelection | undefined,
  slot: WorkbenchConversationRuntime,
  mcpSummaries: WorkbenchMcpServerSummary[],
): AgentCapabilitySelection | undefined {
  if (!selection?.items.length) return undefined
  const skills = new Map(slot.runtime.skillRuntime.getAll().map(skill => [skill.id, skill]))
  const mcpServers = new Map(mcpSummaries.map(server => [server.name, server]))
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
