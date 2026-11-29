import type { ToolCall, ToolResult } from '@fluxos/contracts/agentTypes'
import { toolResultExecutionStatus, type TestVerification } from '@fluxos/contracts/toolResultData'
import { canComputeDiff, computeHunks, type DiffLine } from '@fluxos/presentation/diffCompute'
import { getLocale } from '../i18n'
import { formatByteSize } from './format'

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
  redkit__arsenal_catalog: 'RedKit 清单',
  redkit__cyber_codec: '密码编码分析',
  redkit__code_sec_scan: '源码污点扫描',
  redkit__http_security_audit: 'HTTP 安全审计',
  redkit__recon_probe: '资产测绘探测',
  redkit__log_threat_hunt: '日志威胁取证',
  redkit__detection_rule_forge: '检测规则构建',
  redkit__run_tactical_script: '安全脚本执行',
}

const VERBS_EN: Record<string, string> = {
  read_file: 'Read', write_file: 'Write', replace_file: 'Write', edit_file: 'Update', multi_edit: 'Update',
  apply_patch: 'Patch', delete_file: 'Delete', list_directory: 'List', search_files: 'Glob', search_content: 'Search',
  web_search: 'WebSearch', web_fetch: 'Fetch', run_command: 'Bash',
  redkit__arsenal_catalog: 'Arsenal',
  redkit__cyber_codec: 'CyberCodec',
  redkit__code_sec_scan: 'CodeSecScan',
  redkit__http_security_audit: 'HttpSecAudit',
  redkit__recon_probe: 'ReconProbe',
  redkit__log_threat_hunt: 'ThreatHunt',
  redkit__detection_rule_forge: 'RuleForge',
  redkit__run_tactical_script: 'TacticalScript',
}

const HIDDEN_TOOLS = new Set(['set_response_mode', 'ask_user', 'notify_user', 'present_workflow'])
const EXPLORATION_TOOLS = new Set(['read_file', 'search_content', 'search_files', 'list_directory', 'code_navigation'])

export function isHiddenTool(name: string): boolean {
  return HIDDEN_TOOLS.has(name)
}

export function isExplorationTool(name: string): boolean {
  return EXPLORATION_TOOLS.has(name)
}

function english(): boolean {
  return getLocale() === 'en'
}

function oneLine(value: string, max = 96): string {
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
  if (call.name === 'search_content' || call.name === 'search_files') {
    const pattern = stringArg(call, 'pattern', 'query')
    const scope = stringArg(call, 'path')
    if (pattern) return scope && scope !== '.' ? `${pattern} · ${scope}` : pattern
  }
  return stringArg(call, 'display_title', 'command', 'url', 'host', 'scriptId', 'target', 'operation', 'format', 'path', 'pattern', 'query', 'urls', 'objective', 'name') ?? ''
}

export function toolTitle(call: ToolCall): { verb: string; target: string } {
  const verb = (english() ? VERBS_EN[call.name] : VERBS[call.name]) ?? call.name.replace(/^mcp__/, '').replace(/__/g, ' · ')
  const target = toolTarget(call)
  if (call.name === 'search_content' && target) return { verb, target: `"${oneLine(target, 64)}"` }
  return { verb, target: oneLine(target) }
}

function countLines(text: string): number {
  return text ? text.replace(/\n$/, '').split('\n').length : 0
}

export function toolResultFailed(result: ToolResult): boolean {
  if (result.isError) return true
  const data = result.data
  if (data?.kind === 'command' && data.verification) return toolResultExecutionStatus(result) === 'failed'
  return data?.kind === 'command' && data.process?.state === 'exited' && typeof data.process.exitCode === 'number'
    && !(data.expectedExitCodes ?? [0]).includes(data.process.exitCode)
}

const TEST_STATUS = {
  passed: ['Tests passed', '测试通过'],
  failed: ['Tests failed', '测试失败'],
  no_tests: ['No tests ran', '未运行测试'],
  unconfirmed: ['Tests unconfirmed', '测试结果未确认'],
  interrupted: ['Tests interrupted', '测试已中断'],
} satisfies Record<TestVerification['status'], [string, string]>

function testReceiptSummary(verification: TestVerification): string {
  const locale = english() ? 0 : 1
  const label = TEST_STATUS[verification.status][locale]
  const counts = verification.counts
  const summary = counts?.total ? `${label} · ${counts.passed}/${counts.total}` : label
  const collectionErrors = verification.runner === 'pytest' ? counts?.failedSuites : undefined
  if (!collectionErrors) return summary
  return `${summary} · ${locale === 0 ? 'Collection errors · ' + collectionErrors : collectionErrors + ' 处收集错误'}`
}

export function toolResultSummary(call: ToolCall, result: ToolResult): { text: string; tone: 'ok' | 'error' | 'muted' } {
  const data = result.data
  if (data?.kind === 'command' && data.verification) {
    return { text: testReceiptSummary(data.verification), tone: toolResultFailed(result) ? 'error' : 'muted' }
  }
  if (result.isError) {
    const first = sanitizeTerminalText(result.output).split('\n').find(line => line.trim()) ?? (english() ? 'failed' : '失败')
    return { text: oneLine(first.replace(/^Error(?: \([^)]*\))?:\s*/, ''), 100), tone: 'error' }
  }
  const change = result.changeSummary
  if (change) {
    if (change.operation === 'delete') return { text: english() ? 'Deleted' : '已删除', tone: 'muted' }
    const plural = (count: number) => count === 1 ? 'line' : 'lines'
    const counts = english()
      ? [change.addedLines ? `Added ${change.addedLines} ${plural(change.addedLines)}` : '', change.removedLines ? `removed ${change.removedLines} ${plural(change.removedLines)}` : '']
      : [change.addedLines ? `新增 ${change.addedLines} 行` : '', change.removedLines ? `删除 ${change.removedLines} 行` : '']
    const baseText = counts.filter(Boolean).join(english() ? ', ' : '，') || (english() ? 'Updated' : '已修改')
    const afterBytes = typeof change.after === 'string' && change.after.length > 0 ? Buffer.byteLength(change.after, 'utf8') : 0
    return {
      text: afterBytes >= 1024 ? `${baseText} · ${formatByteSize(afterBytes)}` : baseText,
      tone: 'muted',
    }
  }
  if (data?.kind === 'command') {
    const process = data.process
    const exit = process?.state === 'exited' ? process.exitCode : undefined
    const lines = countLines(data.stdout) + countLines(data.stderr ?? '')
    const outBytes = Buffer.byteLength(data.stdout ?? '', 'utf8') + Buffer.byteLength(data.stderr ?? '', 'utf8')
    const exitText = process?.state === 'running' ? (english() ? 'process running' : '进程运行中')
      : process?.state === 'aborted' ? (english() ? 'process interrupted' : '进程已中断')
      : exit === undefined || exit === null ? '' : (english() ? `exit ${exit}` : `退出码 ${exit}`)
    const expected = data.expectedExitCodes ?? [0]
    return {
      text: [
        exitText,
        lines ? (english() ? `${lines} lines` : `${lines} 行输出`) : '',
        outBytes >= 1024 ? formatByteSize(outBytes) : '',
      ].filter(Boolean).join(' · '),
      tone: typeof exit === 'number' && !expected.includes(exit) ? 'error' : 'muted',
    }
  }
  const retrieval = result.retrieval
  if (call.name === 'read_file') {
    if (retrieval?.byteRange) {
      const bytes = retrieval.byteRange.endOffset - retrieval.byteRange.offset
      return { text: english() ? `Read ${formatByteSize(bytes)}` : `读取了 ${formatByteSize(bytes)}`, tone: 'muted' }
    }
    const ranges = retrieval?.resources.filter(resource => resource.line !== undefined && resource.endLine !== undefined)
    const lines = ranges?.length ? ranges.reduce((sum, resource) => sum + Math.max(0, resource.endLine! - resource.line! + 1), 0) : countLines(result.output)
    const qualifier = retrieval?.truncated ? (english() ? ' (partial)' : '（部分内容）') : ''
    const outBytes = result.output ? Buffer.byteLength(result.output, 'utf8') : 0
    const rangeTag = ranges?.length === 1 ? ` (L${ranges[0]!.line}–${ranges[0]!.endLine})` : ''
    const base = (english() ? `Read ${lines} lines` : `读取了 ${lines} 行`) + rangeTag + qualifier
    return { text: outBytes >= 1024 ? `${base} · ${formatByteSize(outBytes)}` : base, tone: 'muted' }
  }
  if (['search_content', 'search_files', 'list_directory', 'code_navigation'].includes(call.name)) {
    const known = retrieval?.total ?? retrieval?.resources.length ?? countLines(result.output)
    const qualifier = retrieval && !retrieval.totalIsExact ? (english() ? 'at least ' : '至少 ') : ''
    const zhPrefix = qualifier || ' '
    const label = call.name === 'list_directory' ? (english() ? `Listed ${qualifier}${known} entries` : `列出了${zhPrefix}${known} 项`)
      : call.name === 'search_content' ? (english() ? `Found ${qualifier}${known} matches` : `找到了${zhPrefix}${known} 处匹配`)
      : (english() ? `Found ${qualifier}${known} files` : `找到了${zhPrefix}${known} 个文件`)
    const fileSet = call.name === 'search_content' && retrieval?.resources.length
      ? new Set(retrieval.resources.map(r => r.path).filter(Boolean)).size
      : 0
    const fileSpan = fileSet > 1 ? (english() ? ` · ${fileSet} files` : ` · ${fileSet} 个文件`) : ''
    return { text: label + fileSpan, tone: 'muted' }
  }
  if (result.data?.kind === 'web_search') return { text: english() ? `Found ${result.data.response.results.length} sources` : `找到了 ${result.data.response.results.length} 个来源`, tone: 'muted' }
  return { text: oneLine(result.output.split('\n')[0] ?? '', 80), tone: 'muted' }
}

interface DiffWordSpan {
  readonly text: string
  readonly highlight: boolean
}

export interface DiffPreviewLine {
  readonly kind: DiffLine['kind'] | 'gap'
  readonly text: string
  readonly line?: number
  readonly spans?: readonly DiffWordSpan[]
}

/** Computes inline changed spans between a paired removal and addition when <= 55% changed. */
function pairWordDiff(oldText: string, newText: string): [readonly DiffWordSpan[], readonly DiffWordSpan[]] | null {
  if (!oldText || !newText || oldText === newText) return null
  let prefix = 0
  const minLen = Math.min(oldText.length, newText.length)
  while (prefix < minLen && oldText[prefix] === newText[prefix]) prefix++
  let suffix = 0
  while (
    suffix < oldText.length - prefix
    && suffix < newText.length - prefix
    && oldText[oldText.length - 1 - suffix] === newText[newText.length - 1 - suffix]
  ) suffix++

  const total = Math.max(oldText.length, newText.length)
  const isAlphaNum = (ch: string | undefined) => ch !== undefined && /[A-Za-z0-9]/.test(ch)
  let snappedPrefix = prefix
  while (
    snappedPrefix > 0
    && isAlphaNum(oldText[snappedPrefix - 1])
    && (isAlphaNum(oldText[snappedPrefix]) || isAlphaNum(newText[snappedPrefix]))
  ) snappedPrefix--

  let snappedSuffix = suffix
  while (
    snappedSuffix > 0
    && isAlphaNum(oldText[oldText.length - snappedSuffix])
    && (isAlphaNum(oldText[oldText.length - snappedSuffix - 1]) || isAlphaNum(newText[newText.length - snappedSuffix - 1]))
  ) snappedSuffix--

  if (snappedPrefix + snappedSuffix > 0 && (total - (snappedPrefix + snappedSuffix)) / total <= 0.55) {
    prefix = snappedPrefix
    suffix = snappedSuffix
  }

  const unchanged = prefix + suffix
  if (unchanged === 0 || (total - unchanged) / total > 0.55) return null

  const build = (source: string): DiffWordSpan[] => {
    const midEnd = source.length - suffix
    const spans: DiffWordSpan[] = []
    if (prefix > 0) spans.push({ text: source.slice(0, prefix), highlight: false })
    if (midEnd > prefix) spans.push({ text: source.slice(prefix, midEnd), highlight: true })
    if (suffix > 0) spans.push({ text: source.slice(midEnd), highlight: false })
    return spans
  }
  return [build(oldText), build(newText)]
}

function annotateInlineSpans(lines: DiffPreviewLine[]): DiffPreviewLine[] {
  const result = [...lines]
  for (let index = 0; index < result.length - 1; index++) {
    const current = result[index]!, next = result[index + 1]!
    if (current.kind === 'remove' && next.kind === 'add' && result[index - 1]?.kind !== 'remove' && result[index + 2]?.kind !== 'add') {
      const paired = pairWordDiff(current.text, next.text)
      if (paired) {
        result[index] = { ...current, spans: paired[0] }
        result[index + 1] = { ...next, spans: paired[1] }
      }
    }
  }
  return result
}

/** Structured diff preview with 1-line hunk context and inline word-level change spans. */
export function diffPreview(before: string, after: string, maxLines = 10, contextLines = 1): DiffPreviewLine[] {
  if (!canComputeDiff(before, after)) return []
  const lines: DiffPreviewLine[] = []
  for (const hunk of computeHunks(before, after, contextLines)) {
    if (lines.length) lines.push({ kind: 'gap', text: '…' })
    for (const line of hunk.lines) {
      const number = line.kind === 'remove' ? line.oldLine : line.newLine ?? line.oldLine
      lines.push({ kind: line.kind, text: line.text, ...(number === undefined ? {} : { line: number }) })
      if (lines.length >= maxLines) return [...annotateInlineSpans(lines), { kind: 'gap', text: '…' }]
    }
  }
  return annotateInlineSpans(lines)
}

export function resultDiff(result: ToolResult, maxLines = 10): DiffPreviewLine[] {
  const change = result.changeSummary
  if (!change || result.isError) return []
  if (typeof change.before === 'string' && typeof change.after === 'string') return diffPreview(change.before, change.after, maxLines)
  if (change.preview) return change.preview.split('\n').slice(0, maxLines).map((text, idx) => ({ kind: 'add' as const, text, line: idx + 1 }))
  return []
}

export function proposedDiff(call: ToolCall | undefined): DiffPreviewLine[] {
  if (!call) return []
  const before = call.arguments.old_content
  const after = call.arguments.new_content
  if (typeof before === 'string' && typeof after === 'string') return diffPreview(before, after, 12, 1)
  const content = call.arguments.content
  if (typeof content === 'string') return content.split('\n').slice(0, 12).map((text, idx) => ({ kind: 'add' as const, text, line: idx + 1 }))
  const patch = call.arguments.patch
  if (typeof patch === 'string') {
    return patch.split('\n').filter(line => /^[+-](?![+-])/.test(line)).slice(0, 12)
      .map(line => ({ kind: line.startsWith('+') ? 'add' as const : 'remove' as const, text: line.slice(1) }))
  }
  return []
}

/* eslint-disable no-control-regex -- Strip terminal control sequences from untrusted text. */
export function sanitizeTerminalText(value: string): string {
  return value
    .replace(/(?:\x1b\]|\x9d)[^\x07\x1b]*(?:\x07|\x1b\\|$)/g, '')
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[P^_][\s\S]*?(?:\x1b\\|$)/g, '')
    .replace(/\x1b[@-_]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '')
}
/* eslint-enable no-control-regex */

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

export function toolEvidenceOutput(_call: ToolCall, result: ToolResult): string {
  const data = result.data
  if (data?.kind !== 'command') return result.output
  const parts: string[] = []
  if (data.verification) {
    parts.push(testReceiptSummary(data.verification))
    for (const failure of data.verification.failures ?? []) {
      const location = failure.path && (failure.line ? `${failure.path}:${failure.line}` : failure.path)
      const detail = [location, failure.name].filter(Boolean).join(' · ')
      if (detail) parts.push(detail)
    }
  }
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
