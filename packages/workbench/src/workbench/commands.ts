import type { PluginService } from '@kailoongos/extensions/plugins/pluginService'
import { getSharedCommand, type SharedCommandName } from '../commands/catalog'
import type {
  WorkbenchCommandDefinition,
  WorkbenchCommandId,
  WorkbenchCommandResult,
  WorkbenchConversationResult,
  WorkbenchSnapshot,
} from './types'

function desktopCommand(name: SharedCommandName): WorkbenchCommandDefinition {
  const command = getSharedCommand(name)
  return {
    id: command.desktopId,
    slash: `/${command.name}`,
    title: command.desktopTitle,
    detail: command.desktopDetail,
    group: command.desktopGroup,
    keywords: [command.name, `/${command.name}`, ...(command.aliases || []), ...command.keywords],
  }
}

export const WORKBENCH_COMMANDS: WorkbenchCommandDefinition[] = [
  desktopCommand('vibe'),
  { id: 'run.pause', title: '暂停当前任务', detail: '保留当前状态，稍后继续', group: 'Run', keywords: ['pause', '暂停'] },
  { id: 'run.resume', title: '继续当前任务', detail: '从暂停状态继续执行', group: 'Run', keywords: ['resume', '继续'] },
  { id: 'run.stop', title: '停止当前任务', detail: '停止当前智能代理运行', group: 'Run', keywords: ['stop', '停止'] },
  desktopCommand('context'),
  desktopCommand('compact'),
  desktopCommand('git'),
  { id: 'git.refresh', slash: '/git refresh', title: '刷新 Git 状态', detail: '重新读取当前仓库状态', group: 'Workspace', keywords: ['git refresh', '刷新'] },
  { id: 'activity.open', title: '查看任务活动', detail: '查看任务步骤、并行工作、队列和结果', group: 'Workspace', keywords: ['task', 'ps', 'flow', 'subagent', '任务'] },
  desktopCommand('mcp'),
  desktopCommand('skills'),
  { id: 'conversation.new', title: '新建任务', detail: '创建一个新的工作对话', group: 'Conversation', keywords: ['new', '新建'], shortcut: '⌘ N' },
  desktopCommand('flow'),
  { id: 'flow.retry', slash: '/flow retry', title: '重试保存对话', detail: '恢复持久化并再次保存当前状态', group: 'Conversation', keywords: ['flow retry', '恢复', '重试'] },
  { id: 'flow.export', slash: '/flow export', title: '导出恢复包', detail: '导出当前对话和未保存的数据', group: 'Conversation', keywords: ['flow export', '导出恢复'] },
]

export function listWorkbenchCommands(): WorkbenchCommandDefinition[] {
  return WORKBENCH_COMMANDS.map(command => ({ ...command, keywords: [...command.keywords] }))
}

export function listRuntimeWorkbenchCommands(plugins: PluginService, hasWorkspaceTools: boolean): WorkbenchCommandDefinition[] {
  return [
    ...listWorkbenchCommands(),
    ...(hasWorkspaceTools ? [] : plugins.listCommands()).map(command => ({
      id: `plugin:${command.pluginId}:${command.id}` as WorkbenchCommandId,
      title: command.title,
      detail: command.detail,
      group: 'Tools' as const,
      keywords: ['plugin', command.pluginId, command.id, command.title],
    })),
  ]
}

export async function executeWorkbenchCommand(
  command: WorkbenchCommandId,
  actions: {
    hasWorkspaceTools: boolean
    plugins: PluginService
    activeConversationId: string
    setMode: (mode: 'vibe') => WorkbenchSnapshot
    pause: () => boolean
    resume: () => boolean
    stop: () => boolean
    getSnapshot: () => WorkbenchSnapshot
    compactContext: () => Promise<void>
    refreshGit: () => Promise<void>
    newConversation: () => Promise<WorkbenchConversationResult>
    retryPersistence: () => WorkbenchSnapshot['persistence']
    exportRecoveryBundle: () => string
  },
): Promise<WorkbenchCommandResult> {
  if (command.startsWith('plugin:')) {
    if (actions.hasWorkspaceTools) throw new Error('Local plugin commands are unavailable in an SSH workspace')
    const [, pluginId, ...commandParts] = command.split(':')
    if (!pluginId || commandParts.length === 0) throw new Error('Invalid plugin command')
    const result = await actions.plugins.executeCommand(pluginId, commandParts.join(':'), actions.activeConversationId)
    return { message: typeof result === 'string' ? result : JSON.stringify(result) }
  }
  switch (command) {
    case 'mode.vibe': return { snapshot: actions.setMode('vibe'), message: '已切换到 Vibe' }
    case 'run.pause': return { message: actions.pause() ? '任务已暂停' : '当前没有可暂停的任务', snapshot: actions.getSnapshot() }
    case 'run.resume': return { message: actions.resume() ? '任务已继续' : '当前任务未暂停', snapshot: actions.getSnapshot() }
    case 'run.stop': return { message: actions.stop() ? '正在停止任务' : '当前没有运行中的任务' }
    case 'context.open': return { open: 'context' }
    case 'context.compact':
      await actions.compactContext()
      return { message: '上下文压缩完成', open: 'context', snapshot: actions.getSnapshot() }
    case 'git.open': return { open: 'git' }
    case 'git.refresh':
      await actions.refreshGit()
      return { message: 'Git 状态已刷新', open: 'git', snapshot: actions.getSnapshot() }
    case 'activity.open': return { open: 'activity' }
    case 'mcp.open': return { open: 'mcp' }
    case 'skills.open': return { open: 'skills' }
    case 'conversation.new': {
      const result = await actions.newConversation()
      return { message: '已新建任务', snapshot: result.snapshot }
    }
    case 'flow.retry': {
      const health = actions.retryPersistence()
      return { message: health.status === 'healthy' ? '会话存储已恢复' : health.error || '会话存储仍不可用', snapshot: actions.getSnapshot() }
    }
    case 'flow.export': return { message: actions.exportRecoveryBundle() }
    default: throw new Error(`Unsupported workbench command: ${String(command)}`)
  }
}
