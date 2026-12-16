import {
  projectWorkProjection,
  type TaskFlowProjectionState,
} from '@fluxagent/presentation'
import type { WorkbenchSnapshot } from '@fluxagent/workbench'

export {
  applyTaskFlowEvent,
  applyTaskFlowWorkSnapshot,
  createTaskFlowProjection,
  latestTaskFlowNodeId,
  orderTaskFlowNodeIds,
  projectWorkProjection,
  syncTaskFlowLiveText,
  taskFlowNodeIdForTool,
  taskFlowNodeIdForTurn,
} from '@fluxagent/presentation'
export type {
  TaskFlowNode,
  TaskFlowProjectionState,
} from '@fluxagent/presentation'

export function projectTaskFlowSnapshot(snapshot: WorkbenchSnapshot): TaskFlowProjectionState {
  return projectWorkProjection(snapshot.work.projection)
}
