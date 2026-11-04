import type { WorkbenchSnapshot } from '@fluxagent/workbench'
import { t } from '@fluxagent/i18n'

type Conversation = WorkbenchSnapshot['conversationCatalog'][number]
type Project = WorkbenchSnapshot['projects']['projects'][number]

export const UNGROUPED_WORKSPACE_KEY = 'ungrouped'

export interface WorkspaceConversationGroup {
  key: string
  projectId?: string
  name: string
  path?: string
  containsCurrent: boolean
  conversations: Conversation[]
}

function normalizedPath(path: string, platform: NodeJS.Platform): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '') || '/'
  return platform === 'win32' ? normalized.toLowerCase() : normalized
}

function byRecency(left: Conversation, right: Conversation): number {
  return right.updatedAt - left.updatedAt || right.id.localeCompare(left.id)
}

/**
 * The unscoped fallback workspace is an internal userData directory; its
 * basename must never surface in the sidebar as a project name.
 */
function displayNameForWorkspace(name: string, path: string | undefined, platform: NodeJS.Platform): string {
  if (path && /\/workspace\/unscoped\/?$/i.test(normalizedPath(path, platform))) return t('workbench.defaultWorkspace')
  return name
}

export function projectWorkspaceConversationGroups(input: {
  conversations: readonly Conversation[]
  projects: readonly Project[]
  currentConversationId: string
  platform: NodeJS.Platform
  query?: string
  workspaceOrder?: readonly string[]
}): WorkspaceConversationGroup[] {
  const query = input.query?.trim().toLocaleLowerCase() || ''
  const currentConversation = input.conversations.find(conversation => conversation.id === input.currentConversationId)
  const currentPath = currentConversation ? normalizedPath(currentConversation.workspacePath, input.platform) : undefined
  const conversationsByPath = new Map<string, Conversation[]>()
  for (const conversation of input.conversations.filter(conversation => conversation.turnCount > 0)) {
    const key = normalizedPath(conversation.workspacePath, input.platform)
    const bucket = conversationsByPath.get(key) || []
    bucket.push(conversation)
    conversationsByPath.set(key, bucket)
  }

  const groups: WorkspaceConversationGroup[] = []
  const registeredPaths = new Set<string>()
  for (const project of input.projects) {
    const pathKey = normalizedPath(project.path, input.platform)
    if (registeredPaths.has(pathKey)) continue
    registeredPaths.add(pathKey)
    const conversations = [...(conversationsByPath.get(pathKey) || [])].sort(byRecency)
    const name = displayNameForWorkspace(project.name, project.path, input.platform)
    const visible = query === '' || name.toLocaleLowerCase().includes(query)
      ? conversations
      : conversations.filter(conversation => conversation.title.toLocaleLowerCase().includes(query))
    if (query !== '' && visible.length === 0 && !name.toLocaleLowerCase().includes(query)) continue
    groups.push({
      key: project.id,
      projectId: project.id,
      name,
      path: project.path,
      containsCurrent: pathKey === currentPath,
      conversations: visible,
    })
  }

  const ungrouped = input.conversations
    .filter(conversation => conversation.turnCount > 0 && !registeredPaths.has(normalizedPath(conversation.workspacePath, input.platform)))
    .sort(byRecency)
  const visibleUngrouped = query === ''
    ? ungrouped
    : ungrouped.filter(conversation => conversation.title.toLocaleLowerCase().includes(query))
  if (visibleUngrouped.length > 0) {
    groups.push({
      key: UNGROUPED_WORKSPACE_KEY,
      name: t('workspace.ungrouped'),
      containsCurrent: ungrouped.some(conversation => conversation.id === input.currentConversationId),
      conversations: visibleUngrouped,
    })
  }
  const order = new Map((input.workspaceOrder || []).map((key, index) => [key, index]))
  // Unordered workspaces retain the project catalog order; selection and task
  // activity only affect highlighting and the tasks inside each workspace.
  return groups.sort((left, right) =>
    (order.get(left.key) ?? Number.MAX_SAFE_INTEGER) - (order.get(right.key) ?? Number.MAX_SAFE_INTEGER))
}
