import type { VpsWorkspaceLocation } from './vpsWorkspaces'
import type {
  WorkbenchConversationResult,
  WorkbenchEvent,
  WorkbenchSettingsSaveResult,
  WorkbenchSnapshot,
} from '@fluxagent/workbench'

export type DesktopWorkbenchSnapshot = WorkbenchSnapshot & {
  conversationRuntimes: Array<WorkbenchSnapshot['conversationRuntimes'][number] & { workspacePath: string }>
  workspace: WorkbenchSnapshot['workspace'] & { specified: boolean; vps?: VpsWorkspaceLocation }
}

export type DesktopWorkbenchEvent =
  | Exclude<WorkbenchEvent, { type: 'snapshot' }>
  | { type: 'snapshot'; snapshot: DesktopWorkbenchSnapshot }

export type DesktopWorkbenchConversationResult = Omit<WorkbenchConversationResult, 'snapshot'> & {
  snapshot: DesktopWorkbenchSnapshot
}

export type DesktopWorkbenchSettingsSaveResult = Omit<WorkbenchSettingsSaveResult, 'snapshot'> & {
  snapshot: DesktopWorkbenchSnapshot
}

export interface DesktopUserActivity {
  recordedSince: number
  days: Record<string, number>
}
