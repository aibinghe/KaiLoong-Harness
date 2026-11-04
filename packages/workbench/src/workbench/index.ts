export { WorkbenchRuntime } from './workbenchRuntime'
export { WorkbenchShutdownError, collectShutdownStage, throwIfShutdownFailed, type ShutdownStageResult } from './shutdownReport'
export { listWorkbenchCommands, WORKBENCH_COMMANDS } from './commands'
export { ProjectService } from '../projects/projectService'

export { ArtifactService } from '../artifacts/artifactService'
export { PluginService } from '@fluxos/extensions/plugins/pluginService'
export { buildWorkPackCatalog } from '@fluxos/extensions/workPacks/workPackCatalog'
export type { ProjectRecord, ProjectSnapshot } from '../projects/projectService'

export type { ArtifactKind, ArtifactRecord, ArtifactSnapshot, ArtifactSource } from '../artifacts/artifactService'
export type { PluginRecord, PluginSnapshot } from '@fluxos/extensions/plugins/pluginService'
export type { WorkPackCatalogSnapshot } from '@fluxos/extensions/workPacks/workPackCatalog'
export type { WorkPackEntry, WorkPackKind, WorkPackInstallState } from '@fluxos/contracts/workPackTypes'
export type { DesignAtlasChoice, DesignAtlasDirectionPreview, DesignAtlasWorkflowSpec, DesignAtlasWorkflowStage, WorkflowSurfaceCard, WorkflowSurfaceChoice, WorkflowSurfaceInput, WorkflowSurfaceRenderer, WorkflowSurfaceSpec, WorkflowSurfaceStage } from '@fluxos/contracts/workflowSurfaceTypes'
export type { CreateWorkbenchRuntimeOptions, WorkbenchEventListener } from './workbenchRuntime'
export type {
  WorkbenchApiConfigInput,
  WorkbenchApiConfigSummary,
  WorkbenchConversationResult,
  WorkbenchActivitySummary,

  WorkbenchCommandDefinition,
  WorkbenchCommandId,
  WorkbenchCommandResult,
  WorkbenchContextSummary,
  WorkbenchDraftSnapshot,
  WorkbenchEvent,
  WorkbenchFileReference,
  WorkbenchGitActionResult,
  WorkbenchGitDiffResult,
  WorkbenchArtifactPreview,
  WorkbenchInteractiveRequest,
  WorkbenchMemoryCreateInput,
  WorkbenchMemoryFilters,
  WorkbenchMemorySnapshot,
  WorkbenchMemoryUpdateInput,
  WorkbenchMcpServerInput,
  WorkbenchMcpServerSummary,
  WorkbenchModelOption,
  WorkbenchPendingPaste,
  WorkbenchRuntimeSummary,
  WorkbenchSettingsSaveResult,
  WorkbenchSettingsSnapshot,
  WorkbenchSettingsUpdate,
  WorkbenchSkillSummary,
  WorkbenchWorkPackSnapshot,
  WorkbenchWorkStepActionResult,
  WorkbenchSnapshot,
  WorkbenchSubAgentSummary,
  WorkbenchSubAgentDetail,
  WorkbenchSubAgentActionResult,
  WorkbenchSubAgentEvidence,
  WorkbenchSubAgentTimelineItem,
  WorkbenchSubmitResult,
} from './types'
export type { WorkExecutionSnapshot, WorkRun, WorkStep, WorkActivity, WorkStepControlAction } from '@fluxos/contracts/workExecutionTypes'
