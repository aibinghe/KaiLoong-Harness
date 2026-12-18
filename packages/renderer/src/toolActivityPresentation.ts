import { brandIcon, type BrandIconName } from './brandIcons'
import type { RetrievalResult } from '@kailoongos/contracts/retrievalTypes'
import type { TaskFlowNode } from '@fluxagent/presentation'
import type { ToolCall, ToolResult } from '@kailoongos/contracts/agentTypes'
import type { ToolResultData } from '@kailoongos/contracts/toolResultData'
import type { WorkRun } from '@kailoongos/contracts/workExecutionTypes'
import { toolResultExecutionStatus } from '@kailoongos/contracts/toolResultData'
import { t, type MessageKey } from '@fluxagent/i18n'

export type ToolActivityIconKind = 'file' | 'folder' | 'search' | 'file-search' | 'edit' | 'git' | 'terminal' | 'tasks' | 'question' | 'bell' | 'memory' | 'plugin' | 'agent' | 'web' | 'computer' | 'tool'

const ICONS: Record<ToolActivityIconKind, BrandIconName> = {
  file: 'file', folder: 'folderOpen', search: 'search', 'file-search': 'fileSearch', edit: 'pencil',
  git: 'git', terminal: 'terminal', tasks: 'list', question: 'question', bell: 'bell',
  memory: 'memory', plugin: 'plugin', agent: 'agent', web: 'globe', computer: 'computer', tool: 'tool',
}

export const TOOL_ACTIVITIES: Record<string, { titleKey: MessageKey; icon: ToolActivityIconKind }> = {
  set_response_mode: { titleKey: 'activity.tool.set_response_mode', icon: 'tasks' },
  read_file: { titleKey: 'activity.tool.read_file', icon: 'file' },
  read_tool_result: { titleKey: 'activity.tool.read_tool_result', icon: 'file' },
  list_directory: { titleKey: 'activity.tool.list_directory', icon: 'folder' },
  search_files: { titleKey: 'activity.tool.search_files', icon: 'file-search' },
  search_content: { titleKey: 'activity.tool.search_content', icon: 'search' },
  code_navigation: { titleKey: 'activity.tool.code_navigation', icon: 'file-search' },
  write_file: { titleKey: 'activity.tool.write_file', icon: 'edit' },
  replace_file: { titleKey: 'activity.tool.replace_file', icon: 'edit' },
  edit_file: { titleKey: 'activity.tool.edit_file', icon: 'edit' },
  multi_edit: { titleKey: 'activity.tool.edit_file', icon: 'edit' },
  apply_patch: { titleKey: 'activity.tool.apply_patch', icon: 'edit' },
  delete_file: { titleKey: 'activity.tool.delete_file', icon: 'edit' },
  web_search: { titleKey: 'activity.tool.web_search', icon: 'web' },
  web_fetch: { titleKey: 'activity.tool.web_fetch', icon: 'web' },
  web: { titleKey: 'activity.tool.web', icon: 'web' },
  tool_search: { titleKey: 'activity.tool.tool_search', icon: 'plugin' },
  call_tool: { titleKey: 'activity.tool.call_tool', icon: 'plugin' },
  search_history: { titleKey: 'activity.tool.search_history', icon: 'search' },
  read_history: { titleKey: 'activity.tool.read_history', icon: 'memory' },
  memory: { titleKey: 'activity.tool.memory', icon: 'memory' },
  list_memories: { titleKey: 'activity.tool.list_memories', icon: 'memory' },
  remember: { titleKey: 'activity.tool.remember', icon: 'memory' },
  forget: { titleKey: 'activity.tool.forget', icon: 'memory' },
  git_status: { titleKey: 'activity.tool.git_status', icon: 'git' },
  git_diff: { titleKey: 'activity.tool.git_diff', icon: 'git' },
  git_log: { titleKey: 'activity.tool.git_log', icon: 'git' },
  git_show: { titleKey: 'activity.tool.git_show', icon: 'git' },
  git_stage: { titleKey: 'activity.tool.git_stage', icon: 'git' },
  git_commit: { titleKey: 'activity.tool.git_commit', icon: 'git' },
  git_restore: { titleKey: 'activity.tool.git_restore', icon: 'git' },
  git_revert: { titleKey: 'activity.tool.git_revert', icon: 'git' },
  git_create_branch: { titleKey: 'activity.tool.git_create_branch', icon: 'git' },
  git_switch_branch: { titleKey: 'activity.tool.git_switch_branch', icon: 'git' },
  git_stash: { titleKey: 'activity.tool.git_stash', icon: 'git' },
  git_push: { titleKey: 'activity.tool.git_push', icon: 'git' },
  run_command: { titleKey: 'activity.tool.run_command', icon: 'terminal' },
  terminal: { titleKey: 'activity.tool.terminal', icon: 'terminal' },
  read_terminal: { titleKey: 'activity.tool.read_terminal', icon: 'terminal' },
  write_terminal: { titleKey: 'activity.tool.write_terminal', icon: 'terminal' },
  kill_terminal: { titleKey: 'activity.tool.kill_terminal', icon: 'terminal' },
  list_terminals: { titleKey: 'activity.tool.list_terminals', icon: 'terminal' },
  create_tasks: { titleKey: 'activity.tool.create_tasks', icon: 'tasks' },
  update_task: { titleKey: 'activity.tool.update_task', icon: 'tasks' },
  add_task_dependency: { titleKey: 'activity.tool.add_task_dependency', icon: 'tasks' },
  remove_task_dependency: { titleKey: 'activity.tool.remove_task_dependency', icon: 'tasks' },
  list_tasks: { titleKey: 'activity.tool.list_tasks', icon: 'tasks' },
  ask_user: { titleKey: 'activity.tool.ask_user', icon: 'question' },
  notify_user: { titleKey: 'activity.tool.notify_user', icon: 'bell' },
  use_skill: { titleKey: 'activity.tool.use_skill', icon: 'plugin' },
  present_workflow: { titleKey: 'activity.tool.present_workflow', icon: 'question' },
  read_web_source: { titleKey: 'activity.tool.read_web_source', icon: 'web' },
  agent: { titleKey: 'activity.tool.agent', icon: 'agent' },
  send_agent_message: { titleKey: 'activity.tool.send_agent_message', icon: 'agent' },
  followup_agent: { titleKey: 'activity.tool.followup_agent', icon: 'agent' },
  close_agent: { titleKey: 'activity.tool.close_agent', icon: 'agent' },
  spawn_agent: { titleKey: 'activity.tool.spawn_agent', icon: 'agent' },
  wait_agents: { titleKey: 'activity.tool.wait_agents', icon: 'agent' },
  detach_agent: { titleKey: 'activity.tool.detach_agent', icon: 'agent' },
  list_agents: { titleKey: 'activity.tool.list_agents', icon: 'agent' },
  read_agent: { titleKey: 'activity.tool.read_agent', icon: 'agent' },
  cancel_agent: { titleKey: 'activity.tool.cancel_agent', icon: 'agent' },
  swarm_plan: { titleKey: 'activity.tool.swarm_plan', icon: 'tasks' },
  swarm_status: { titleKey: 'activity.tool.swarm_status', icon: 'tasks' },
  swarm_claim: { titleKey: 'activity.tool.swarm_claim', icon: 'agent' },
  swarm_complete: { titleKey: 'activity.tool.swarm_complete', icon: 'tasks' },
  swarm_message: { titleKey: 'activity.tool.swarm_message', icon: 'agent' },
}

export function toolActivityDefinition(name: string): { title: string; icon: ToolActivityIconKind } {
  const activity = TOOL_ACTIVITIES[name]
  if (activity) return { title: t(activity.titleKey), icon: activity.icon }
  if (name.startsWith('browser__')) return { title: t('activity.generic.browser'), icon: 'web' }
  if (name.startsWith('computer__')) return { title: t('activity.generic.computer'), icon: 'computer' }
  return { title: t('activity.generic.extension'), icon: 'tool' }
}

export function toolActivityIcon(name: string): string {
  return brandIcon(ICONS[toolActivityDefinition(name).icon], { width: 16, height: 16 })
}

export function commandProcessLabel(data: Extract<ToolResultData, { kind: 'command' }>): string {
  const { process, expectedExitCodes } = data
  if (process.state === 'running') return t('toolResult.command.running')
  if (process.state === 'exited') {
    const expected = expectedExitCodes.includes(process.exitCode)
    return `${t('toolResult.command.exitCode', { code: process.exitCode })}${expected && process.exitCode !== 0 ? t('toolResult.command.expectedExit') : ''}`
  }
  if (process.state === 'signaled') return t('toolResult.command.signal', { signal: process.signal })
  if (process.state === 'timed_out') return t('toolResult.command.timeout')
  if (process.state === 'aborted') return process.termination?.status === 'unknown'
    ? t('toolResult.command.abortedUnconfirmed')
    : process.termination?.status === 'confirmed' ? t('toolResult.command.stopped') : t('toolResult.command.cancelled')
  return process.state === 'unknown' ? t('toolResult.command.unknown') : t('toolResult.command.failed')
}

function compact(value: unknown, limit = 100): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, limit) : ''
}

export function retrievalSummary(result: RetrievalResult): string {
  const scope = result.scope === '.' || !result.scope ? t('activity.retrieval.currentWorkspace') : result.scope
  if (result.navigation) {
    const info = result.navigation
    if (info.status === 'unsupported' || info.status === 'unavailable') return scope
    const label = t(({
      definition: 'activity.retrieval.definition',
      references: 'activity.retrieval.references',
      hover: 'activity.retrieval.hover',
      documentSymbols: 'activity.retrieval.documentSymbols',
      workspaceSymbols: 'activity.retrieval.workspaceSymbols',
      implementations: 'activity.retrieval.implementations',
      diagnostics: 'activity.retrieval.diagnostics',
    } as const)[info.operation])
    return `${scope} · ${label} ${result.resources.length}`
  }
  if (result.operation === 'read_file') {
    if (result.byteRange) return `${scope} · ${t('activity.retrieval.bytes', { count: result.byteRange.endOffset - result.byteRange.offset })}`
    return scope
  }
  if (result.operation === 'list_directory') return scope
  const query = compact(result.query, 64)
  return query ? `“${query}”` : scope
}

export function toolActivityStatus(
  node: Pick<TaskFlowNode, 'status' | 'settled'>,
  result?: ToolResult,
  runStatus?: WorkRun['status'],
): TaskFlowNode['status'] {
  // A returned result settles the call, including errors and background-process launches.
  if (result) {
    if (result.interruption?.kind === 'pause') return 'interrupted'
    if (result.errorKind === 'abort') return 'cancelled'
    const status = toolResultExecutionStatus(result)
    return status === 'running' ? 'completed' : status
  }
  if (['completed', 'failed', 'cancelled', 'interrupted'].includes(node.status)) return node.status
  if (runStatus === 'cancelled') return 'cancelled'
  if (runStatus === 'failed') return 'failed'
  // A finished run cannot still be executing a call whose result is unavailable.
  if (node.settled || runStatus === 'completed' || runStatus === 'partial') return 'interrupted'
  return node.status
}

export function toolActivitySummary(call: ToolCall, result?: ToolResult, status?: TaskFlowNode['status']): string {
  if (result?.data?.kind === 'tasks') {
    const data = result.data
    const label = t(({ completed: 'activity.summary.tasksCompleted', partial: 'activity.summary.tasksPartial', failed: 'activity.summary.tasksFailed' } as const)[data.status])
    return `${label} · ${t('activity.summary.tasksRecorded', { count: data.tasks.length })}${data.failures.length ? ` · ${t('activity.summary.tasksWithIssues', { count: data.failures.length })}` : ''}`
  }
  if (result?.data?.kind === 'patch') {
    const data = result.data
    return `${t(`toolResult.patch.${data.status}` as MessageKey)} · ${t('toolResult.patch.detail', { committed: data.committed.length, pending: data.pending.length, unknown: data.unknown.length })}`
  }
  if (result?.isError) {
    if (result.errorKind === 'abort') return t('activity.summary.stopped')
    if (call.name === 'git_status' && /not a .*Git repository|not a git repository|Git.*unavailable/i.test(result.output)) return t('activity.summary.gitUnavailable')
    const labelKey = ({ validation: 'activity.summary.validation', permission: 'activity.summary.permission', environment: 'activity.summary.environment', execution: 'activity.summary.execution', timeout: 'activity.summary.timeout', abort: 'activity.summary.stopped' } as const)[result.errorKind || 'execution']
    return t(labelKey)
  }
  if (result?.data?.kind === 'command') {
    const command = compact(result.data.command || call.arguments.command, 72)
    return [command, commandProcessLabel(result.data)].filter(Boolean).join(' · ')
  }
  if (status === 'failed') return t('activity.summary.failed')
  if (status === 'paused') return t('activity.summary.paused')
  if (status === 'cancelled' || status === 'interrupted') return t('activity.summary.stopped')
  if (result?.retrieval) return retrievalSummary(result.retrieval)
  if (call.name === 'read_tool_result' && result?.outputSource) {
    return t('activity.summary.outputSnippet')
  }
  if (result?.data?.kind === 'repository') {
    const snapshot = result.data.snapshot
    return `${snapshot.branch || t('activity.summary.repositoryDetached')} · ${snapshot.clean ? t('activity.summary.workingTreeClean') : t('activity.summary.uncommittedChanges')}`
  }
  if (result?.data?.kind === 'web_search') return [compact(call.arguments.query, 64), !result.data.response.partial && !result.data.response.results.length ? t('activity.summary.noWebResults') : ''].filter(Boolean).join(' · ')
  if (result?.data?.kind === 'web_fetch') {
    const page = result.data.response.pages.length === 1 ? result.data.response.pages[0] : undefined
    return compact(page?.title || page?.url || call.arguments.url, 72)
  }
  if (result?.data?.kind === 'items') return compact(call.arguments.query) || (result.data.items.length ? '' : t('activity.summary.noResults'))
  if (result?.changeSummary) return `${result.changeSummary.path} · +${result.changeSummary.addedLines ?? 0} / -${result.changeSummary.removedLines ?? 0}`
  const query = compact(call.arguments.pattern || call.arguments.query)
  const path = compact(call.arguments.path || call.arguments.file_path)
  if (query) return `${query}${path && path !== '.' ? ` · ${path}` : ''}`
  return compact(call.arguments.command || call.arguments.display_detail) || path || compact(call.arguments.url || call.arguments.title)
    || (result || status === 'completed' ? t('activity.summary.completed') : status === 'waiting' ? t('activity.summary.waiting') : t('activity.summary.running'))
}
