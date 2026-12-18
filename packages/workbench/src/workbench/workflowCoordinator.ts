import type { AgentCapabilitySelection } from '@kailoongos/contracts/agentTypes'
import type { PluginWorkflow } from '@kailoongos/contracts/pluginTypes'
import type { WorkflowInstanceState, WorkflowProgressUpdate, WorkflowRunContract } from '@kailoongos/contracts/workflowSurfaceTypes'
import type { PluginService } from '@kailoongos/extensions/plugins/pluginService'
import type { WorkbenchConversationRuntime } from './conversationSlotFactory'

export function workflowContract(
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

export function workflowContext(workflow: WorkflowRunContract): string {
  return [
    `Plugin ${workflow.pluginId || 'unknown'} activated workflow ${workflow.workflow} for skill ${workflow.skillId || 'unknown'}. Follow the declared host checkpoints; do not bypass or duplicate them.`,
    ...(workflow.responses || []).map(response => (
      `Workflow ${workflow.workflow} already resolved stage ${response.stage} with ${JSON.stringify(response.response)}. Do not ask it again.`
    )),
  ].join('\n')
}

export function resolveWorkflowContract(params: {
  slot: WorkbenchConversationRuntime
  selection: AgentCapabilitySelection | undefined
  inputId: string
  plugins: PluginService
  hasWorkspaceTools: boolean
}): WorkflowRunContract | undefined {
  const { slot, selection, inputId, plugins, hasWorkspaceTools } = params
  if (hasWorkspaceTools) return undefined
  const skillId = selection?.items.find(item => item.type === 'skill')?.id
  const installedPlugins = plugins.list().plugins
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
    if (plugin && workflow) return workflowContract(plugin.id, plugin.manifest.version, workflow, persisted)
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
  return workflowContract(plugin.id, plugin.manifest.version, workflow, state)
}

export function recordWorkflowProgress(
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
