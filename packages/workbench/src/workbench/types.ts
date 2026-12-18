import type { MemoryPolicy, MemoryMaintenanceStatus, MemoryHistoryHit } from '@kailoongos/contracts/memoryTypes'
import type { ChildAgentSnapshot } from '@kailoongos/contracts/childAgentTypes'
import type { SubAgentHandoffReceipt } from '@kailoongos/contracts/subAgentTypes'
import type { ModelUsageSummary } from '@kailoongos/contracts/modelUsage'
import type {
  ModelPreset,
  FluxAgentApiConfigProfile,
  FluxAgentConfig,
} from '@kailoongos/models/config'
import type { ModelReasoningCapabilities } from '@kailoongos/models/modelRegistry'
import type { FluxAgentProfile } from '@kailoongos/models/profile'
import type { GitDiffScope, GitIntegrationState, GitOperationResult } from '@kailoongos/tools/gitService'
import type { ActiveTaskContext, TaskTreeNode } from '@kailoongos/agent-runtime/taskManager'
import type { UntrustedMcpServer } from '@kailoongos/extensions/mcp/settings'
import type { McpServerConfig, McpToolInfo } from '@kailoongos/extensions/mcp/types'
import type { ContextCompactionState, ContextSegment } from '@kailoongos/contracts/stateTypes'
import type { RuntimeTask } from '@kailoongos/contracts/runtimeTaskTypes'
import type { WorkExecutionSnapshot, WorkStepControlAction } from '@kailoongos/contracts/workExecutionTypes'
import type { Memory, MemoryConfidence, MemoryKind, MemoryScope } from '@kailoongos/contracts/memoryTypes'
import type {
  AgentAttachment,
  AgentCapabilitySelection,
  ApprovalPolicy,
  AgentMode,
  AgentRunState,
  CapabilityProfile,
  AgentTurn,
  NativeReasoningConfig,
  TokenUsage,
} from '@kailoongos/contracts/agentTypes'
import type { SandboxConfig, SandboxRuntimeStatus } from '@kailoongos/contracts/sandboxTypes'
import type { ConversationMeta, ConversationPersistenceHealth } from '@kailoongos/conversations/conversations/index'
import type { AnyConversationEvent } from '@kailoongos/conversations/events/index'
import type { ProjectSnapshot } from '../projects/projectService'

import type { ArtifactRecord, ArtifactSnapshot } from '../artifacts/artifactService'
import type { PluginSnapshot } from '@kailoongos/extensions/plugins/pluginService'
import type { WorkPackCatalogSnapshot } from '@kailoongos/extensions/workPacks/workPackCatalog'
import type { WorkSessionSnapshot } from '../work/index'
import type { WorkflowSurfaceSpec } from '@kailoongos/contracts/workflowSurfaceTypes'
import type { WorkbenchRunCompletionStatus } from './runCompletion'

export interface WorkbenchSkillSummary {
  id: string
  name: string
  command: string
  description: string
  category: string
  icon?: string
  filePath: string
  active: boolean
}

export type WorkbenchWorkPackSnapshot = WorkPackCatalogSnapshot

export interface WorkbenchSubAgentSummary {
  id: string
  agentType: string
  label: string
  objective: string
  startedAt: number
  endedAt?: number
  updatedAt: number
  status: RuntimeTask['status']
  error?: string
  progress: number
  transcriptCount: number
  lastEvent?: string
  resultSummary?: string
  retryOf?: string
  retryable: boolean
}

export interface WorkbenchSubAgentEvidence {
  path: string
  startLine: number
  endLine: number
  preview: string
  reason: string
  kind?: string
  confidence?: string
  symbol?: string
}

export interface WorkbenchSubAgentTimelineItem {
  id: string
  timestamp: number
  type: 'start' | 'progress' | 'evidence' | 'result' | 'state'
  title: string
  detail?: string
  status?: string
  evidence?: WorkbenchSubAgentEvidence
}

export interface WorkbenchSubAgentDetail {
  task: WorkbenchSubAgentSummary
  timeline: WorkbenchSubAgentTimelineItem[]
  offset: number
  nextOffset: number
  total: number
  result?: {
    ok: boolean
    finalText: string
    turns: number
    elapsedMs: number
    truncated: boolean
    error?: string
    evidence: WorkbenchSubAgentEvidence[]
    receipt?: SubAgentHandoffReceipt
  }
}

export interface WorkbenchSubAgentActionResult {
  taskId: string
  snapshot: WorkbenchSnapshot
}

export interface WorkbenchActivitySummary {
  execution: WorkExecutionSnapshot
  activeTask: ActiveTaskContext | null
  taskTree: TaskTreeNode[]
  runtimeTasks: RuntimeTask[]
  subagents: WorkbenchSubAgentSummary[]
  childSessions?: ChildAgentSnapshot[]
}

export interface WorkbenchWorkStepActionResult {
  taskId: string
  action: WorkStepControlAction
  snapshot: WorkbenchSnapshot
}

export interface WorkbenchContextSummary {
  modelUsage?: ModelUsageSummary
  usage: TokenUsage
  contextWindow: number
  segments: ContextSegment[]
  compaction: ContextCompactionState | null
}

export interface WorkbenchGitActionResult {
  result: GitOperationResult
  snapshot: WorkbenchSnapshot
}

export interface WorkbenchGitDiffResult {
  path?: string
  scope: GitDiffScope
  result: GitOperationResult
}

export interface WorkbenchArtifactPreview {
  artifact: ArtifactRecord
  mode: 'image' | 'pdf' | 'text' | 'external'
  dataUrl?: string
  text?: string
  message?: string
}

export interface WorkbenchMemoryFilters {
  query?: string
  scope?: MemoryScope
  kind?: MemoryKind
  status?: Memory['status']
  pinned?: boolean
  includeInactive?: boolean
}

export interface WorkbenchMemorySnapshot {
  schemaVersion: 1
  workspacePath: string
  totalCount: number
  injectionTokens: number
  warnings: string[]
  builtAt: number
  items: Memory[]
  maintenance?: MemoryMaintenanceStatus
  history?: MemoryHistoryHit[]
}

export interface WorkbenchMemoryCreateInput {
  text: string
  scope?: MemoryScope
  kind?: MemoryKind
  confidence?: MemoryConfidence
  tags?: string[]
  pinned?: boolean
}

export interface WorkbenchMemoryUpdateInput {
  text?: string
  scope?: MemoryScope
  kind?: MemoryKind
  confidence?: MemoryConfidence
  tags?: string[]
  pinned?: boolean
  reviewState?: Memory['reviewState']
  status?: Memory['status']
}

export interface WorkbenchMcpToolSummary extends Pick<McpToolInfo, 'name' | 'description' | 'serverName' | 'annotations'> {}

export interface WorkbenchMcpServerSummary {
  name: string
  displayName?: string
  description?: string
  system?: boolean
  enabled: boolean
  command?: string
  args?: string[]
  url?: string
  cwd?: string
  startupTimeoutMs?: number
  toolTimeoutMs?: number
  enabledTools?: string[]
  disabledTools?: string[]
  envKeys: string[]
  headerKeys: string[]
  status: 'disabled' | 'disconnected' | 'connecting' | 'connected' | 'error' | 'closed'
  error?: string
  tools: WorkbenchMcpToolSummary[]
}

export interface WorkbenchMcpServerInput extends Omit<McpServerConfig, 'env' | 'httpHeaders'> {
  name: string
  env?: Record<string, string>
  httpHeaders?: Record<string, string>
  preserveEnv?: boolean
  preserveHttpHeaders?: boolean
}

export interface WorkbenchFileReference {
  id: string
  type: 'image' | 'file'
  path: string
  mime: string
  filename: string
  size: number
}

export interface WorkbenchPendingPaste {
  placeholder: string
  text: string
}

export interface WorkbenchDraftSnapshot {
  text: string
  attachments: AgentAttachment[]
  files: WorkbenchFileReference[]
  pendingPastes: WorkbenchPendingPaste[]
  capabilities: AgentCapabilitySelection
}

export type WorkbenchCommandId =
  | 'mode.vibe' | 'mode.plan'
  | 'run.pause' | 'run.resume' | 'run.stop'
  | 'context.open' | 'context.compact'
  | 'git.open' | 'git.refresh'
  | 'activity.open' | 'mcp.open' | 'skills.open'
  | 'conversation.new' | 'flow.retry' | 'flow.export'
  | `plugin:${string}:${string}`

export interface WorkbenchCommandDefinition {
  id: WorkbenchCommandId
  slash?: string
  title: string
  detail: string
  group: 'Run' | 'Workspace' | 'Capabilities' | 'Tools' | 'Conversation'
  keywords: string[]
  shortcut?: string
}

export interface WorkbenchCommandResult {
  message?: string
  snapshot?: WorkbenchSnapshot
  open?: 'activity' | 'context' | 'git' | 'mcp' | 'skills'
}

export interface WorkbenchInteractiveRequest {
  id: string
  kind: 'permission' | 'input'
  question: string
  options?: string[]
  reason?: string
  command?: string
  toolName?: string
  path?: string
  ui?: WorkflowSurfaceSpec
}

export interface WorkbenchRuntimeSummary {
  status: 'ready' | 'running' | 'paused' | 'awaiting-action' | 'error'
  configured: boolean
  provider: FluxAgentConfig['provider']
  model: string
  reasoning?: NativeReasoningConfig
  mode: AgentMode
  approvalPolicy: ApprovalPolicy
  capabilityProfile?: CapabilityProfile
  sandboxStatus?: SandboxRuntimeStatus
  runState: AgentRunState
  pendingRequests: WorkbenchInteractiveRequest[]
}

export interface WorkbenchConversationRuntimeSummary {
  conversationId: string
  status: WorkbenchRuntimeSummary['status']
  runState: AgentRunState
  updatedAt: number
}

export interface WorkbenchSnapshot {
  schemaVersion: 1
  product: 'KaiLoong Harness Workbench'
  platform: NodeJS.Platform
  workspace: {
    path: string
    name: string
  }
  runtime: WorkbenchRuntimeSummary
  conversation: {
    id: string
    turns: AgentTurn[]
    recovery?: {
      interrupted: boolean
      truncatedJournal: boolean
      unresolvedToolCalls: number
    }
  }
  conversations: ConversationMeta[]
  conversationCatalog: ConversationMeta[]
  conversationRuntimes: WorkbenchConversationRuntimeSummary[]
  work: Omit<WorkSessionSnapshot, 'window'>
  skills: WorkbenchSkillSummary[]
  context: WorkbenchContextSummary
  git: GitIntegrationState
  activity: WorkbenchActivitySummary
  projects: ProjectSnapshot

  artifacts: ArtifactSnapshot
  plugins: PluginSnapshot
  draft: WorkbenchDraftSnapshot
  persistence: ConversationPersistenceHealth
}

export type WorkbenchEvent =
  | { type: 'conversation-event'; conversationId: string; event: AnyConversationEvent }
  | { type: 'snapshot'; snapshot: WorkbenchSnapshot }
  | { type: 'settings-updated'; settings: WorkbenchSettingsSnapshot }
  | { type: 'persistence'; health: ConversationPersistenceHealth }
  | { type: 'runtime-error'; message: string; conversationId?: string }
  | {
      type: 'conversation-run'
      conversationId: string
      status: WorkbenchRunCompletionStatus
      resultSummary?: string
    }

export interface WorkbenchSubmitResult {
  status: 'started' | 'steering' | 'queued'
  inputId: string
}

export interface WorkbenchResendOptions {
  rewindFiles?: boolean
}

export interface WorkbenchConversationResult {
  id: string
  snapshot: WorkbenchSnapshot
}

export interface WorkbenchApiConfigSummary extends Omit<FluxAgentApiConfigProfile, 'apiKey'> {
  hasApiKey: boolean
  apiKeyPreview?: string
  subAgentModels?: Record<string, string>
}

export interface WorkbenchModelOption extends ModelPreset {
  reasoningCapabilities: ModelReasoningCapabilities | null
}

export interface WorkbenchSettingsSnapshot {
  memoryPolicy?: MemoryPolicy
  schemaVersion: 1
  activeApiConfigId?: string
  approvalPolicy: ApprovalPolicy
  capabilityProfile: CapabilityProfile
  sandbox?: SandboxConfig
  sandboxStatus?: SandboxRuntimeStatus
  gitEnabled: boolean
  apiProfiles: WorkbenchApiConfigSummary[]
  models: WorkbenchModelOption[]
  modelDiscovery: {
    source: 'network' | 'cache' | 'fallback'
    stale: boolean
    fetchedAt: number
    refreshing?: boolean
    error?: string
  }
  profile: FluxAgentProfile
  skills: WorkbenchSkillSummary[]
  mcpServers: WorkbenchMcpServerSummary[]
  projectMcp: WorkbenchProjectMcpTrust
  plugins: PluginSnapshot
}

/** Repository execution bundle (MCP servers, project hooks, project execPolicy) starts only after the user trusts this exact digest. */
export interface WorkbenchProjectMcpTrust {
  untrusted: UntrustedMcpServer[]
  /** Canonical SHA-256 execution bundle digest of the reviewed content; trusting requires the same digest. */
  digest: string | null
  errors: string[]
  hasHooks?: boolean
  hookRuleCount?: number
  hasExecPolicy?: boolean
  execPolicyRuleCount?: number
  sources?: string[]
}

export interface WorkbenchApiConfigInput {
  id: string
  name: string
  provider: FluxAgentConfig['provider']
  apiKey?: string
  baseUrl: string
  model: string
  contextWindow: number
  maxTokens: number
  maxOutputTokens?: number
  modelCapabilities?: FluxAgentConfig['modelCapabilities']
  modelMetadataSources?: FluxAgentConfig['modelMetadataSources']
  reasoning?: NativeReasoningConfig
  subAgentModels?: Record<string, string>
}

export interface WorkbenchSettingsUpdate {
  memoryPolicy?: MemoryPolicy
  activeApiConfigId?: string
  approvalPolicy: ApprovalPolicy
  capabilityProfile: CapabilityProfile
  sandbox?: Partial<SandboxConfig>
  gitEnabled: boolean
  mcpServers?: WorkbenchMcpServerInput[]
  apiProfiles: WorkbenchApiConfigInput[]
  profile: Partial<FluxAgentProfile>
}

export interface WorkbenchModelReasoningUpdate {
  modelReasoning: {
    apiConfigId: string
    model: string
    config: NativeReasoningConfig
  }
}

export interface WorkbenchSettingsSaveResult {
  settings: WorkbenchSettingsSnapshot
  snapshot: WorkbenchSnapshot
}
