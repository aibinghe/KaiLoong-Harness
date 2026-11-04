import {
  projectWorkProjection,
  type TaskFlowProjectionState,
} from '@fluxos/presentation'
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
} from '@fluxos/presentation'
export type {
  TaskFlowNode,
  TaskFlowProjectionState,
} from '@fluxos/presentation'

export function projectTaskFlowSnapshot(snapshot: WorkbenchSnapshot): TaskFlowProjectionState {
  return projectWorkProjection(snapshot.work.projection)
}
