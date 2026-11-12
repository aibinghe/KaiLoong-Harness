import type { ToolCall, ToolResult } from '@fluxos/contracts/agentTypes'
import { canComputeDiff, computeHunks, type DiffLine } from '@fluxos/presentation/diffCompute'
import { getLocale } from '../i18n'

const VERBS: Record<string, string> = {
  read_file: '读取', read_tool_result: '读取输出', write_file: '写入', replace_file: '写入', edit_file: '编辑',
  multi_edit: '编辑', apply_patch: '应用补丁', delete_file: '删除', list_directory: '列出', search_files: '查找文件',
  search_content: '搜索', code_navigation: '代码导航', web_search: '搜索网页', web_fetch: '获取网页',
  run_command: '执行', read_terminal: '读取终端', write_terminal: '写入终端', kill_terminal: '结束终端',
  list_terminals: '列出终端', git_status: 'Git 状态', git_diff: 'Git diff', git_log: 'Git 日志', git_show: 'Git 查看',
  git_stage: 'Git 暂存', git_commit: 'Git 提交', git_restore: 'Git 恢复', git_revert: 'Git 回滚',
  git_create_branch: 'Git 新建分支', git_switch_branch: 'Git 切换分支', git_stash: 'Git stash', git_push: 'Git 推送',
  create_tasks: '创建任务', update_task: '更新任务', list_tasks: '列出任务', remember: '记住', forget: '忘记',
  recall: '回忆', spawn_agent: '启动子代理', wait_agents: '等待子代理', use_skill: '使用技能',
}

const VERBS_EN: Record<string, string> = {
  read_file: 'Read', write_file: 'Write', replace_file: 'Write', edit_file: 'Edit', multi_edit: 'Edit',
  apply_patch: 'Patch', delete_file: 'Delete', list_directory: 'List', search_files: 'Find', search_content: 'Search',
  web_search: 'Web search', web_fetch: 'Fetch', run_command: 'Run',
}

const HIDDEN_TOOLS = new Set(['set_response_mode', 'ask_user', 'notify_user', 'present_workflow'])

export function isHiddenTool(name: string): boolean {
  return HIDDEN_TOOLS.has(name)
}

function english(): boolean {
  return getLocale() === 'en'
}

function oneLine(value: string, max = 80): string {
  const flat = value.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

function stringArg(call: ToolCall, ...names: string[]): string | undefined {
  for (const name of names) {
    const value = call.arguments[name]
    if (typeof value === 'string' && value.trim()) return value
    if (Array.isArray(value) && typeof value[0] === 'string') return value.join(', ')
  }
  return undefined
}

export function toolTarget(call: ToolCall): string {
  return stringArg(call, 'display_title', 'command', 'path', 'pattern', 'query', 'urls', 'objective', 'name') ?? ''
}

export function toolTitle(call: ToolCall): { verb: string; target: string } {
  const verb = (english() ? VERBS_EN[call.name] : VERBS[call.name]) ?? call.name.replace(/^mcp__/, '').replace(/__/g, ' · ')
  const target = toolTarget(call)
  if (call.name === 'search_content' && target) return { verb, target: `"${oneLine(target, 60)}"` }
  return { verb, target: oneLine(target) }
}

function countLines(text: string): number {
  return text ? text.replace(/\n$/, '').split('\n').length : 0
}

/** A declared non-zero success code is valid; an unaccepted exit is failure
 * even if a third-party adapter forgot its redundant isError flag.
 */
export function toolResultFailed(result: ToolResult): boolean {
  if (result.isError) return true
  const data = result.data
  return data?.kind === 'command' && data.process?.state === 'exited' && typeof data.process.exitCode === 'number'
    && !(data.expectedExitCodes ?? [0]).includes(data.process.exitCode)
}

export function toolResultSummary(call: ToolCall, result: ToolResult): { text: string; tone: 'ok' | 'error' | 'muted' } {
  if (result.isError) {
    const first = sanitizeTerminalText(result.output).split('\n').find(line => line.trim()) ?? (english() ? 'failed' : '失败')
    return { text: oneLine(first.replace(/^Error(?: \([^)]*\))?:\s*/, ''), 100), tone: 'error' }
  }
  const change = result.changeSummary
  if (change) {
    if (change.operation === 'delete') return { text: english() ? 'deleted' : '已删除', tone: 'muted' }
    const plural = (count: number) => count === 1 ? 'line' : 'lines'
    const counts = english()
      ? [change.addedLines ? `added ${change.addedLines} ${plural(change.addedLines)}` : '', change.removedLines ? `removed ${change.removedLines} ${plural(change.removedLines)}` : '']
      : [change.addedLines ? `新增 ${change.addedLines} 行` : '', change.removedLines ? `删除 ${change.removedLines} 行` : '']
    const text = counts.filter(Boolean).join(english() ? ', ' : '，')
    return { text: text ? (english() ? text[0]!.toUpperCase() + text.slice(1) : text) : (english() ? 'Updated' : '已修改'), tone: 'muted' }
  }
  const data = result.data
  if (data?.kind === 'command') {
    const process = data.process
    const exit = process?.state === 'exited' ? process.exitCode : undefined
    const lines = countLines(data.stdout) + countLines(data.stderr ?? '')
    const exitText = process?.state === 'running' ? (english() ? 'process running' : '进程运行中')
      : process?.state === 'aborted' ? (english() ? 'process interrupted' : '进程已中断')
      : exit === undefined || exit === null ? '' : (english() ? `exit ${exit}` : `退出码 ${exit}`)
    const expected = data.expectedExitCodes ?? [0]
    return { text: [exitText, lines ? (english() ? `${lines} lines` : `${lines} 行输出`) : ''].filter(Boolean).join(' · '), tone: typeof exit === 'number' && !expected.includes(exit) ? 'error' : 'muted' }
  }
  const retrieval = result.retrieval
  if (call.name === 'read_file') {
    if (retrieval?.byteRange) {
      const bytes = retrieval.byteRange.endOffset - retrieval.byteRange.offset
      return { text: english() ? `Read ${bytes} bytes` : `读取了 ${bytes} 字节`, tone: 'muted' }
    }
    const ranges = retrieval?.resources.filter(resource => resource.line !== undefined && resource.endLine !== undefined)
    const lines = ranges?.length ? ranges.reduce((sum, resource) => sum + Math.max(0, resource.endLine! - resource.line! + 1), 0) : countLines(result.output)
    const qualifier = retrieval?.truncated ? (english() ? ' (partial)' : '（部分内容）') : ''
    return { text: (english() ? `Read ${lines} lines` : `读取了 ${lines} 行`) + qualifier, tone: 'muted' }
  }
  if (['search_content', 'search_files', 'list_directory', 'code_navigation'].includes(call.name)) {
    const known = retrieval?.total ?? retrieval?.resources.length ?? countLines(result.output)
    const qualifier = retrieval && !retrieval.totalIsExact ? (english() ? 'at least ' : '至少 ') : ''
    const label = call.name === 'list_directory' ? (english() ? `Listed ${qualifier}${known} entries` : `列出了${qualifier}${known} 项`)
      : call.name === 'search_content' ? (english() ? `Found ${qualifier}${known} matches` : `找到了${qualifier}${known} 处匹配`)
      : (english() ? `Found ${qualifier}${known} files` : `找到了${qualifier}${known} 个文件`)
    return { text: label, tone: 'muted' }
  }
  if (result.data?.kind === 'web_search') return { text: english() ? `Found ${result.data.response.results.length} sources` : `找到了 ${result.data.response.results.length} 个来源`, tone: 'muted' }
  return { text: oneLine(result.output.split('\n')[0] ?? '', 80), tone: 'muted' }
}

export interface DiffPreviewLine {
  kind: DiffLine['kind'] | 'gap'
  text: string
  /** Line number in the file after the change (before it, for removals). */
  line?: number
}

/** Small changed-lines preview, without the full hunk context. */
export function diffPreview(before: string, after: string, maxLines = 8): DiffPreviewLine[] {
  if (!canComputeDiff(before, after)) return []
  const lines: DiffPreviewLine[] = []
  for (const hunk of computeHunks(before, after, 0)) {
    if (lines.length) lines.push({ kind: 'gap', text: '…' })
    for (const line of hunk.lines) {
      if (line.kind === 'context') continue
      const number = line.kind === 'remove' ? line.oldLine : line.newLine
      lines.push({ kind: line.kind, text: line.text, ...(number === undefined ? {} : { line: number }) })
      if (lines.length >= maxLines) return [...lines, { kind: 'gap', text: '…' }]
    }
  }
  return lines
}

export function resultDiff(result: ToolResult, maxLines = 8): DiffPreviewLine[] {
  const change = result.changeSummary
  if (!change || result.isError) return []
  if (typeof change.before === 'string' && typeof change.after === 'string') return diffPreview(change.before, change.after, maxLines)
  if (change.preview) return change.preview.split('\n').slice(0, maxLines).map(text => ({ kind: 'add' as const, text }))
  return []
}

/** Preview of what an edit is about to do, shown on the approval card. */
export function proposedDiff(call: ToolCall | undefined): DiffPreviewLine[] {
  if (!call) return []
  const before = call.arguments.old_content
  const after = call.arguments.new_content
  if (typeof before === 'string' && typeof after === 'string') return diffPreview(before, after, 12)
  const content = call.arguments.content
  if (typeof content === 'string') return content.split('\n').slice(0, 12).map(text => ({ kind: 'add' as const, text }))
  const patch = call.arguments.patch
  if (typeof patch === 'string') {
    return patch.split('\n').filter(line => /^[+-](?![+-])/.test(line)).slice(0, 12)
      .map(line => ({ kind: line.startsWith('+') ? 'add' as const : 'remove' as const, text: line.slice(1) }))
  }
  return []
}

/** Keep terminal control sequences out of the source before adding our own SGR.
 * Commands and model text are data, never instructions for the user's terminal.
 */
export function sanitizeTerminalText(value: string): string {
  return value
    .replace(/(?:\x1b\]|\x9d)[^\x07\x1b]*(?:\x07|\x1b\\|$)/g, '')
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[P^_][\s\S]*?(?:\x1b\\|$)/g, '')
    .replace(/\x1b[@-_]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '')
}

/** The full captured evidence; previews are a separate presentation decision. */
export function toolOutput(call: ToolCall, result: ToolResult): { title: string; text: string } {
  const data = result.data
  if (data?.kind !== 'command') return { title: call.name, text: result.output }
  const parts: string[] = []
  const command = data.command ?? (typeof call.arguments.command === 'string' ? call.arguments.command : undefined)
  if (command) parts.push(`$ ${command}`)
  if (data.cwd) parts.push(`${english() ? 'Directory' : '目录'}: ${data.cwd}`)
  if (data.stdout) parts.push(`${english() ? 'stdout' : '标准输出'}:\n${data.stdout}`)
  if (data.stderr) parts.push(`${english() ? 'stderr' : '标准错误'}:\n${data.stderr}`)
  if (result.output && !data.stdout && !data.stderr) parts.push(result.output)
  else if (result.isError && result.output) {
    // Structured stdout/stderr are canonical, but a separate failure receipt
    // may contain an additional explanation. Retain that evidence once.
    let explanation = result.output
    for (const captured of [data.stdout, data.stderr]) if (captured) explanation = explanation.split(captured).join('')
    explanation = explanation.replace(/^Error(?: \([^)]*\))?:\s*/, '').trim()
    if (explanation) parts.push(explanation)
  }
  return { title: call.name, text: parts.join('\n') }
}

export function isCompactRetrieval(call: ToolCall): boolean {
  return ['read_file', 'read_tool_result', 'list_directory', 'search_files', 'search_content', 'code_navigation', 'web_search', 'web_fetch'].includes(call.name)
}

/** Actual output first. Header command and cwd are separate contextual facts,
 * and stdout needs a label only when stderr also has content to distinguish.
 */
export function toolEvidenceOutput(call: ToolCall, result: ToolResult): string {
  const data = result.data
  if (data?.kind !== 'command') return result.output
  const parts: string[] = []
  if (data.stdout) parts.push(data.stderr ? `${english() ? 'stdout' : '标准输出'}:\n${data.stdout}` : data.stdout)
  if (data.stderr) parts.push(data.stdout ? `${english() ? 'stderr' : '标准错误'}:\n${data.stderr}` : data.stderr)
  if (!data.stdout && !data.stderr) {
    if (result.output) parts.push(result.output)
    else if (data.error) parts.push(data.error)
  } else if (result.isError && result.output) {
    let explanation = result.output
    for (const captured of [data.stdout, data.stderr]) if (captured) explanation = explanation.split(captured).join('')
    explanation = explanation.replace(/^Error(?: \([^)]*\))?:\s*/, '').trim()
    if (explanation) parts.push(explanation)
  }
  return parts.join('\n')
}
