import { createFallbackLinearMessage, createTaskExecutionFlowRenderer } from '@fluxagent/renderer/taskExecutionFlow'
import { setLocalePreference, t } from '@fluxagent/i18n'
import type { ChangeSummary } from '@kailoongos/contracts/agentTypes'
import type { TaskFlowNode, TaskFlowProjectionState } from '@fluxagent/presentation'
import type { ToolCall, ToolResult } from '@kailoongos/contracts/agentTypes'
import type { WorkRun } from '@kailoongos/contracts/workExecutionTypes'

type Tool = { call: ToolCall; result?: ToolResult }
const clock = 1_800_000_000_000
const node = (id: string, kind: TaskFlowNode['kind'], content = id, overrides: Partial<TaskFlowNode> = {}): TaskFlowNode => ({
  id, kind, content, runId: 'run-1', ordinal: 1, phase: kind === 'thinking' ? 'reasoning' : 'execution',
  status: 'completed', settled: true, createdAt: clock, updatedAt: clock + 2000, ...overrides,
})
const toolNode = (id: string, name: string, overrides: Partial<TaskFlowNode> = {}) => node(id, 'tool', name, overrides)
const command = (id: string, source: string, stdout: string, stderr = ''): Tool => ({
  call: { id, name: 'run_command', arguments: { command: source, display_title: `检查 ${id}` } },
  result: { toolCallId: id, name: 'run_command', output: stdout, isError: false,
    data: { kind: 'command', command: source, stdout, stderr, expectedExitCodes: [0], process: { state: 'exited', exitCode: 0 } } },
})
const read = (id: string, path: string): Tool => ({
  call: { id, name: 'read_file', arguments: { path } },
  result: { toolCallId: id, name: 'read_file', output: '', isError: false,
    retrieval: { operation: 'read_file', scope: path, totalIsExact: true, truncated: false,
      resources: [{ path, kind: 'file', state: 'read', line: 3, endLine: 8, preview: `captured ${path}` }] } },
})
const change: ChangeSummary = { path: 'src/pages/pricing.tsx', operation: 'edit', addedLines: 2, removedLines: 1,
  before: 'export const annual = false\n', after: 'export const annual = true\nexport const price = 38\n', diffStatus: 'complete' }
let completionScene: ((expanded: boolean) => void) | undefined

export async function runExecutionFlowChecks() {
  setLocalePreference('zh-CN')
  const checks: string[] = [], failures: string[] = []
  const assert = (value: unknown, message: string) => (value ? checks : failures).push(message)
  document.documentElement.dataset.theme = 'dark'
  document.documentElement.dataset.cornerStyle = 'rounded'
  document.body.innerHTML = '<main class="main-scroll conversation-mode"><div class="transcript" id="verification-flow"></div></main>'
  const host = document.querySelector<HTMLElement>('#verification-flow')!
  let run = { id: 'run-1', conversationId: 'execution-dom', responseMode: 'task', status: 'running', startedAt: clock,
    updatedAt: clock + 2000, phase: 'executing', objective: '验证任务执行流' } as WorkRun
  const otherRuns = new Map<string, WorkRun>()
  let previewed: ChangeSummary | undefined
  let opened: { path: string; line?: number; endLine?: number } | undefined
  const tools: Record<string, Tool> = {
    read: read('read', 'src/pages/pricing.tsx'), search: read('search', 'src/styles/pricing.css'),
    cmd1: command('cmd1', 'node scripts/validate-pricing.mjs --all\nprintf "完整命令第二行\\n"', 'first line\nfinal output marker', 'stderr marker'),
    cmd2: command('cmd2', 'npm run build -- --mode production', 'Build completed.'),
    edit: { call: { id: 'edit', name: 'edit_file', arguments: { path: change.path } },
      result: { toolCallId: 'edit', name: 'edit_file', output: 'Updated file', isError: false, changeSummary: change } },
  }
  let projection: TaskFlowProjectionState = { conversationId: 'execution-dom', source: 'work', revision: 1, lastSeq: 1,
    sequenceGaps: [], activeRunId: run.id, order: [], nodes: {} }
  const renderer = createTaskExecutionFlowRenderer(host, {
    createInput: item => createFallbackLinearMessage(item, 'user'),
    createAnswer: item => createFallbackLinearMessage(item, 'assistant'),
    resolveTool: item => ({ ...tools[item.id], onOpenResource: target => { opened = target }, onPreviewDiff: value => { previewed = value } }),
    resolveRun: id => id === run.id ? run : otherRuns.get(id),
  })
  const render = (nodes: TaskFlowNode[], active: boolean | string = true) => {
    projection = { ...projection, revision: projection.revision + 1, activeRunId: typeof active === 'string' ? active : active ? run.id : undefined,
      order: nodes.map(item => item.id), nodes: Object.fromEntries(nodes.map(item => [item.id, item])) }
    renderer.render(projection)
  }
  const key = (value: string) => host.querySelector<HTMLElement>(`[data-execution-key="${value}"]`)!
  const trigger = (element: Element) => element.querySelector<HTMLButtonElement>(':scope > button, :scope > .execution-action-row > .execution-action-trigger')!
  const settleMotion = () => new Promise(resolve => setTimeout(resolve, 240))
  const noDecorativeStatus = (message: string) => assert(!host.querySelector('.execution-stage-indicator, .execution-live-status, .execution-live-detail, .activity-pulse, .execution-status-dot, .lucide-check, .lucide-circle-check, .lucide-loader, [class*="pulse"]'), message)
  const assertHeaderHasNoTargets = (element: HTMLElement, targets: string[], message: string) => {
    const summary = trigger(element)
    assert(targets.every(target => !summary.textContent?.includes(target)) && !summary.querySelector('.execution-stage-subject, .execution-action-subject'), message)
  }

  // A single operation must grow into the same stage without detaching a focused disclosure.
  const readResult = tools.read.result
  tools.read.result = undefined
  render([toolNode('read', 'read_file', { status: 'running', settled: false })])
  const explore = key('work:read'), exploreTrigger = trigger(explore)
  assert(explore.dataset.status === 'running' && !explore.querySelector('.execution-tool-content'), 'singleton exploration is active with lazily rendered details')
  assertHeaderHasNoTargets(explore, ['pricing.tsx', 'src/pages'], 'active collapsed exploration header contains no filename or directory preview')
  exploreTrigger.click()
  exploreTrigger.focus()
  tools.read.result = readResult
  render([toolNode('read', 'read_file'), toolNode('search', 'read_file')])
  assert(key('work:read') === explore && trigger(explore) === exploreTrigger && document.activeElement === exploreTrigger, 'single exploration grows without replacing its root, trigger or focus')
  assert(explore.classList.contains('is-open') && explore.querySelectorAll('.execution-stage-entry').length === 2, 'stage growth retains expansion and reveals both captured operations')
  assert(explore.querySelector('.execution-stage-summary')?.textContent === '2 个文件', 'finished exploration shows its stable aggregate count')
  assertHeaderHasNoTargets(explore, ['pricing.tsx', 'pricing.css', 'src/pages', 'src/styles'], 'settled exploration header keeps only its aggregate label without file previews')
  const compactReadRows = [...explore.querySelectorAll<HTMLElement>('.execution-stage-entry')].map(entry => {
    const resource = entry.querySelector<HTMLElement>('.execution-compact-resource')!
    const style = getComputedStyle(entry)
    return { height: entry.getBoundingClientRect().height, resourceHeight: resource?.getBoundingClientRect().height,
      borderTop: parseFloat(style.borderTopWidth), paddingTop: parseFloat(style.paddingTop), paddingBottom: parseFloat(style.paddingBottom) }
  })
  assert(compactReadRows.length === 2 && compactReadRows.every(row => row.height >= 24 && row.height <= 28 && row.resourceHeight === 24
    && row.borderTop === 0 && row.paddingTop <= 2 && row.paddingBottom <= 2), 'expanded read entries measure a single compact 24–28 pixel row with no separator or large padding')
  assert([...explore.querySelectorAll<HTMLElement>('.execution-stage-entry')].every(entry => !entry.querySelector('.execution-entry-header')
    && entry.querySelectorAll('.execution-compact-resource').length === 1
    && entry.querySelector('.execution-resource-verb')?.textContent === '读取'
    && !!entry.querySelector('.execution-resource-link > svg')
    && !entry.querySelector('.execution-resource-lines, .execution-resource-parent')),
  'each expanded read has one verb, file icon and basename without a duplicate title, parent path or visible range')
  const fileLink = explore.querySelector<HTMLButtonElement>('.execution-resource-link')!
  assert(fileLink?.querySelector('.execution-resource-filename')?.textContent === 'pricing.tsx' && fileLink.title === 'src/pages/pricing.tsx:3–8' && !fileLink.disabled,
    'compact filename tooltip retains its exact source path, range and enabled navigation')
  fileLink.click()
  assert(opened?.path === 'src/pages/pricing.tsx' && opened.line === 3 && opened.endLine === 8, 'compact read navigation preserves its exact file and captured start/end lines')
  exploreTrigger.click()
  await settleMotion()
  assert(explore.querySelector('.execution-disclosure-content')!.getBoundingClientRect().height < .5, 'manual stage collapse contributes zero hidden-body height')

  const longThought = '核对年付说明与当前页面结构。\n\n逐项检查入口、数据、样式和验证命令。\n\n思考末尾唯一标记。'
  const thinking = node('thought', 'thinking', longThought)
  render([toolNode('read', 'read_file'), thinking, toolNode('search', 'read_file'), node('finding', 'answer', '定位到计费说明。'), toolNode('edit', 'edit_file'), toolNode('cmd1', 'run_command')])
  assert([...host.querySelectorAll<HTMLElement>(':scope > [data-execution-key]')].map(item => item.dataset.executionKey).join(',')
    === 'header:run-1,work:read,node:thought,work:search,node:finding,node:edit,work:cmd1', 'thought, prose and file modifications preserve strict top-level event boundaries')
  const thought = key('node:thought'), thoughtTrigger = trigger(thought)
  thoughtTrigger.click()
  assert(thoughtTrigger.getAttribute('aria-expanded') === 'true' && thought.querySelector('.execution-thought-body')?.textContent?.includes('思考末尾唯一标记。'), 'one thinking click reveals the complete exact reasoning segment')
  const stageAfterThought = key('work:search')
  render(projection.order.map(id => id === 'thought' ? { ...thinking, content: '' } : projection.nodes[id]))
  assert(key('work:read') === explore && key('work:search') === stageAfterThought && !key('node:thought'),
    'clearing a settled thought hides only that thought and never merges or replaces its surrounding exploration stages')
  render(projection.order.map(id => id === 'thought' ? thinking : projection.nodes[id]))
  const terminal = key('work:cmd1'), terminalTrigger = trigger(terminal)
  assertHeaderHasNoTargets(terminal, ['validate-pricing', 'scripts/', '完整命令第二行'], 'collapsed terminal header does not leak a command source preview')
  assertHeaderHasNoTargets(key('node:edit'), ['pricing.tsx', 'src/pages'], 'collapsed edit tool header does not duplicate its file receipt path')
  terminalTrigger.click()
  assert(terminal.textContent?.includes(tools.cmd1.call.arguments.command as string) && terminal.textContent?.includes('final output marker') && terminal.textContent?.includes('stderr marker'), 'one terminal click reveals the full multiline command plus stdout and stderr')
  assert(!terminal.querySelector('.execution-entry-header') && !terminal.querySelector('.tool-command-heading > svg'), 'a single terminal event has no repeated inner event title or terminal icon')
  assert([...terminal.querySelectorAll('.tool-command-label')].map(label => label.textContent).join('|') === '执行的命令|命令输出'
    && terminal.querySelector('.tool-command-stream-label')?.textContent === '错误输出', 'command, output and stderr have visible distinct labels')
  assert(!terminal.querySelector('[aria-expanded="false"]'), 'opened terminal has no second closed disclosure hiding command evidence')
  const originalCommand = tools.cmd1.result!
  tools.cmd1.result = command('cmd1', String(tools.cmd1.call.arguments.command), Array.from({ length: 60 }, (_, i) => `output ${i}`).join('\n')).result
  render(projection.order.map(id => projection.nodes[id]))
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  const terminalBody = terminal.querySelector<HTMLElement>('.execution-terminal-body')!
  assert(Math.abs(terminalBody.getBoundingClientRect().height - 250) < 1, 'the complete terminal detail area has a fixed 250px height')
  terminalBody.scrollTop = 0
  terminalBody.dispatchEvent(new Event('scroll'))
  assert(!terminalBody.classList.contains('can-scroll-up') && terminalBody.classList.contains('can-scroll-down'), 'terminal detail fades only the bottom at its first line')
  terminalBody.scrollTop = (terminalBody.scrollHeight - terminalBody.clientHeight) / 2
  terminalBody.dispatchEvent(new Event('scroll'))
  assert(terminalBody.classList.contains('can-scroll-up') && terminalBody.classList.contains('can-scroll-down'), 'terminal detail fades both edges while reading its middle')
  terminalBody.scrollTop = terminalBody.scrollHeight
  terminalBody.dispatchEvent(new Event('scroll'))
  assert(terminalBody.classList.contains('can-scroll-up') && !terminalBody.classList.contains('can-scroll-down'), 'terminal detail fades only the top at its last line')
  assert([...terminalBody.querySelectorAll<HTMLElement>('pre, .tool-command-panel')].every(element => element.scrollHeight <= element.clientHeight + 1), 'terminal evidence has no nested command or output scroller')
  tools.cmd1.result = originalCommand
  render(projection.order.map(id => projection.nodes[id]))
  const editRow = key('node:edit')
  const editFile = editRow.querySelector<HTMLButtonElement>('.execution-action-row > .execution-action-file')!
  assert(!editRow.querySelector('.execution-file-receipt') && editRow.querySelector('.execution-action-row')!.children.length >= 3,
    'a file change is one row: trigger, file, counts; there is no second receipt card')
  assert(editFile.textContent === change.path && editRow.querySelector('.execution-action-row > .execution-file-added')?.textContent === '+2'
    && editRow.querySelector('.execution-action-row > .execution-file-removed')?.textContent === '−1', 'the file name and exact counts follow the title on the same row')
  assert(editFile.getBoundingClientRect().top < editRow.querySelector('.execution-action-trigger')!.getBoundingClientRect().bottom, 'the file shares the title row')
  editFile.click()
  assert(opened?.path === change.path && !editRow.classList.contains('is-open') && !editFile.closest('.execution-action-trigger'),
    'clicking the file opens it in the drawer editor without expanding the row or nesting a button')
  trigger(editRow).click()
  assert(editRow.classList.contains('is-open') && !!editRow.querySelector('.diff-preview-header'), 'expanding the same row shows the captured diff inline')
  trigger(editRow).click()
  // Pending operation -> active second command -> fixed terminal summary.
  const complete1 = tools.cmd1.result
  tools.cmd1.result = undefined
  render([toolNode('cmd1', 'run_command', { status: 'running', settled: false })])
  const activeTerminal = key('work:cmd1'), activeTrigger = trigger(activeTerminal)
  assert(activeTerminal.dataset.status === 'running' && activeTerminal.querySelector('.execution-stage-summary')?.textContent === '检查 cmd1', 'active terminal retains its operation label without command source text')
  assertHeaderHasNoTargets(activeTerminal, ['validate-pricing', 'scripts/', '完整命令第二行'], 'active terminal header contains no command secondary preview')
  if (activeTrigger.getAttribute('aria-expanded') !== 'true') activeTrigger.click()
  tools.cmd1.result = complete1
  tools.cmd2.result = undefined
  render([toolNode('cmd1', 'run_command'), toolNode('cmd2', 'run_command', { status: 'running', settled: false })])
  assert(key('work:cmd1') === activeTerminal && activeTerminal.classList.contains('is-open') && activeTerminal.dataset.toolCount === '2'
    && activeTerminal.querySelector('.execution-stage-summary')?.textContent === '检查 cmd2', 'active terminal stage grows under its first key and retains the open state and current operation label')
  assertHeaderHasNoTargets(activeTerminal, ['npm run build', 'production'], 'grown active terminal header contains no command secondary preview')
  tools.cmd2.result = command('cmd2', 'npm run build -- --mode production', 'Build completed.').result
  run = { ...run, status: 'completed', completedAt: clock + 8000 }
  render([toolNode('cmd1', 'run_command'), toolNode('cmd2', 'run_command')], false)
  assert(activeTerminal.dataset.status === 'completed' && activeTerminal.querySelector('.execution-stage-summary')?.textContent === '2 条命令'
    && !activeTerminal.querySelector('.execution-stage-count')?.textContent && !activeTerminal.querySelector('.execution-stage-subject')?.textContent?.includes('npm run build')
    && !activeTerminal.querySelector('.execution-active-text'), 'active-to-done terminal clears the prior command, extra count and active text immediately')
  assert(activeTerminal.textContent?.includes('Build completed.'), 'open terminal refreshes settled output without a second click')
  assert(activeTerminal.querySelectorAll('.execution-command-summary').length === 2
    && [...activeTerminal.querySelectorAll('.execution-command-summary > .execution-command-title')].map(title => title.textContent).join('|') === '检查 cmd1|检查 cmd2'
    && activeTerminal.querySelectorAll('.execution-command-entry[open]').length === 1, 'grouped terminal commands use compact rows and preserve the selected command after growing from one command')
  noDecorativeStatus('completed stages never introduce checkmarks, pulse balls or status dots')

  // A live thought is the only waiting affordance; no transport phase is stacked on it.
  run = { ...run, status: 'running', completedAt: undefined }
  const activeThought = node('live-thought', 'thinking', '检查仍在继续。', { status: 'running', settled: false })
  render([node('phase:run-1', 'phase', 'requesting', { status: 'running', settled: false }), activeThought])
  assert(host.querySelectorAll('.execution-thought').length === 1 && !host.querySelector('.execution-wait'), 'active reasoning suppresses the additional transport waiting line')
  noDecorativeStatus('live reasoning uses text activity without a decorative pulse, dot or checkmark')
  trigger(key('node:live-thought')).click()
  run = { ...run, status: 'completed', completedAt: clock + 8000 }
  renderer.render(projection)
  assert(!key('node:live-thought').querySelector('.execution-active-text') && key('node:live-thought').classList.contains('is-open'), 'run settlement closes live reasoning status while retaining its expanded content')

  // Refused reads retain exact errors; operation receipt bookkeeping adds no generic warning.
  tools.denied = { call: { id: 'denied', name: 'read_file', arguments: { path: '/restricted/secret.ts' } },
    result: { toolCallId: 'denied', name: 'read_file', output: 'permission denied: /restricted/secret.ts', isError: true, errorKind: 'permission' } }
  tools.uncertain = { ...tools.edit, call: { ...tools.edit.call, id: 'uncertain' }, result: { ...tools.edit.result!, toolCallId: 'uncertain',
    operation: { id: 'uncertain-write', state: 'settled', effects: 'committed', coordination: 'host_process', persistence: 'unconfirmed', replay: 'blocked' } } }
  render([toolNode('denied', 'read_file'), toolNode('uncertain', 'edit_file')], false)
  const denied = key('work:denied'), uncertain = key('node:uncertain')
  assert(denied.dataset.status === 'attention' && !denied.querySelector('.execution-operation-state'), 'refused exploration retains its actual state without an inline status label')
  trigger(denied).click()
  assert(!denied.querySelector('details, summary, pre, [aria-expanded="false"]')
    && denied.querySelector('.execution-tool-content .execution-tool-notice.is-error'),
    'refused read keeps its error details in the opened stage without nested disclosure or raw output')
  assert(denied.textContent?.includes('permission denied: /restricted/secret.ts'), 'refused read preserves its real permission error as visible inline text')
  opened = undefined
  denied.querySelector<HTMLButtonElement>('.execution-resource-link')!.click()
  assert(opened?.path === '/restricted/secret.ts', 'failed static read retains direct exact-path navigation')
  assert(!uncertain.querySelector('.execution-action-row > .execution-file-state') && !uncertain.querySelector('.execution-operation-state')?.textContent,
    'unconfirmed operation persistence adds no collapsed warning to a completed file change')
  trigger(uncertain).click()
  assert(!uncertain.textContent?.includes('未确认') && !!uncertain.querySelector('.diff-preview-header'), 'unconfirmed operation persistence preserves the captured diff without a generic warning')

  tools.unconfirmedCommand = { ...tools.cmd1, call: { ...tools.cmd1.call, id: 'unconfirmedCommand' }, result: { ...tools.cmd1.result!, toolCallId: 'unconfirmedCommand',
    operation: { id: 'unconfirmed-command', state: 'settled', effects: 'unknown', coordination: 'host_process', persistence: 'unconfirmed', replay: 'blocked' },
    recovery: { effects: 'unknown', retry: 'after_inspection' } } }
  render([toolNode('unconfirmedCommand', 'run_command')], false)
  const unconfirmedCommand = key('work:unconfirmedCommand')
  assert(!unconfirmedCommand.querySelector('.execution-operation-state')?.textContent, 'completed terminal summary has no generic result-pending warning')
  trigger(unconfirmedCommand).click()
  assert(!unconfirmedCommand.querySelector('.execution-operation-warning, .tool-result-note')
    && unconfirmedCommand.textContent?.includes('final output marker') && unconfirmedCommand.textContent?.includes('stderr marker'),
    'terminal preserves exact stdout and stderr without operation persistence or generic recovery notices')

  tools.lookup = { call: { id: 'lookup', name: 'search_content', arguments: { path: 'src/pages', query: 'annualPlanUniqueToken' } },
    result: { toolCallId: 'lookup', name: 'search_content', output: '', isError: false,
      retrieval: { operation: 'search_content', scope: 'src/pages', query: 'annualPlanUniqueToken', totalIsExact: false, truncated: true,
        warning: '扫描范围受限 fixture', incompleteReasons: ['capture_budget'],
        resources: [{ path: 'src/pages/pricing.tsx', kind: 'file', state: 'matched', line: 19, endLine: 21 }] } } }
  tools.directory = { call: { id: 'directory', name: 'list_directory', arguments: { path: 'src/components' } },
    result: { toolCallId: 'directory', name: 'list_directory', output: '', isError: false,
      retrieval: { operation: 'list_directory', scope: 'src/components', totalIsExact: true, truncated: false,
        resources: [{ path: 'src/components/PlanCard.tsx', kind: 'file', state: 'found' }] } } }
  render([toolNode('lookup', 'search_content'), toolNode('directory', 'list_directory')], false)
  const lookup = key('work:lookup')
  assertHeaderHasNoTargets(lookup, ['annualPlanUniqueToken', 'src/pages', 'src/components', 'PlanCard.tsx'], 'collapsed search and directory stage exposes no query, path or filename preview')
  trigger(lookup).click()
  const retrievalDetails = [...lookup.querySelectorAll<HTMLDetailsElement>('.execution-retrieval-details')]
  const directoryRecord = lookup.querySelector<HTMLElement>('.execution-directory-record')!
  assert(retrievalDetails.length === 1 && !retrievalDetails[0].open
    && retrievalDetails[0].querySelector('summary')!.getBoundingClientRect().height >= 24,
    'search retains one short clickable summary while directory has no disclosure')
  assert(directoryRecord?.querySelector('.execution-operation-label')?.textContent === t('activity.tool.list_directory')
    && directoryRecord.querySelector('.execution-operation-subject')?.textContent === 'components'
    && directoryRecord.title === 'src/components' && !directoryRecord.querySelector('button, summary, details, [aria-expanded]'),
    'directory is one plain localized record with basename and full-path tooltip')
  const directoryEntry = directoryRecord.closest('.execution-stage-entry')!
  assert(!directoryEntry.querySelector('.execution-resource-page-body, .execution-resource-pages, [data-resource-page], pre')
    && !directoryEntry.textContent?.includes('PlanCard.tsx'), 'directory record mounts no captured entries, raw output or pagination')
  const beforeDirectoryClick = directoryEntry.innerHTML
  directoryRecord.click()
  await settleMotion()
  assert(directoryEntry.innerHTML === beforeDirectoryClick && retrievalDetails.every(details => !details.open),
    'clicking a plain directory record changes neither its content nor any expansion state')
  retrievalDetails[0].querySelector('summary')!.click()
  assert(retrievalDetails[0].open && retrievalDetails[0].querySelector('.execution-resource-page-body [data-resource-path]'),
    'one search summary click still mounts the exact search result list')
  assert(!lookup.querySelector('.execution-operation-state, .execution-read-status, .execution-directory-status, .execution-tool-notice')
    && !/还有未显示的结果|任务需要处理|扫描未完成|扫描范围受限/.test(lookup.textContent || '')
    && tools.lookup.result?.retrieval?.truncated && tools.lookup.result.retrieval.incompleteReasons?.length === 1,
    'partial search keeps captured metadata and navigable results without generating inline or expanded warnings')
  opened = undefined
  retrievalDetails[0].querySelector<HTMLButtonElement>('.execution-resource-link')!.click()
  assert(opened?.path === 'src/pages/pricing.tsx' && opened.line === 19 && opened.endLine === 21,
    'search result navigation retains the exact captured file and range')

  const plainReadPath = 'src/output-only.ts'
  const plainReadOutput = 'export const enabled = true\n\n// 完整文件末尾标记\nexport const total = 42'
  tools.plainRead = { call: { id: 'plainRead', name: 'read_file', arguments: { path: plainReadPath } },
    result: { toolCallId: 'plainRead', name: 'read_file', output: plainReadOutput, isError: false } }
  render([toolNode('plainRead', 'read_file')], false)
  const plainRead = key('work:plainRead')
  trigger(plainRead).click()
  const plainFile = plainRead.querySelector<HTMLButtonElement>('.execution-resource-link')!
  assert(plainRead.querySelector<HTMLElement>('.execution-compact-resource')?.dataset.resourcePath === plainReadPath
    && plainFile.title === plainReadPath && plainFile.querySelector('.execution-resource-filename')?.textContent === 'output-only.ts'
    && !plainRead.querySelector('.execution-tool-scroll, .execution-resource-parent, .execution-resource-lines')
    && tools.plainRead.result?.output === plainReadOutput,
  'output-only file reads keep one short navigable filename row and preserve the captured source data')
  assert(!plainRead.querySelector('details, summary, pre, .execution-retrieval-raw-content, .execution-resource-page-body')
    && !plainRead.textContent?.includes('完整文件末尾标记'),
    'output-only reads create no second disclosure, raw text body or expandable result list')
  opened = undefined
  plainFile.click()
  assert(opened?.path === plainReadPath, 'output-only compact filename still navigates to the exact original path')
  tools.fullRead = { ...read('fullRead', 'src/full.ts'), call: { id: 'fullRead', name: 'read_file', arguments: { path: 'src/full.ts', limit: 2000 } },
    result: { ...read('fullRead', 'src/full.ts').result!, retrieval: { ...read('fullRead', 'src/full.ts').result!.retrieval!, truncated: true, totalIsExact: false } } }
  render([toolNode('fullRead', 'read_file')], false)
  const fullRead = key('work:fullRead')
  trigger(fullRead).click()
  opened = undefined
  fullRead.querySelector<HTMLButtonElement>('.execution-resource-link')!.click()
  assert(!fullRead.querySelector('details, summary, pre, .execution-read-status, .execution-tool-notice')
    && !fullRead.textContent?.includes('扫描未完成') && opened?.path === 'src/full.ts' && opened.line === 3 && opened.endLine === 8,
    'read_file with an explicit larger limit remains a static exact-range file navigation row without raw-output disclosure')
  tools.pausedRead = { ...read('pausedRead', 'src/paused.ts'), result: { ...read('pausedRead', 'src/paused.ts').result!, interruption: { kind: 'pause', resumable: true } } }
  render([toolNode('pausedRead', 'read_file', { status: 'paused', settled: false })], false)
  const pausedRead = key('work:pausedRead')
  trigger(pausedRead).click()
  assert(!pausedRead.querySelector('details, summary, pre, .execution-read-status, .execution-operation-state')
    && pausedRead.querySelector('.execution-resource-filename')?.textContent === 'paused.ts',
    'paused file read retains the static filename row without an inline status label')



  // Content-only deltas must preserve focus, ordering and disclosures.
  renderer.clear()
  render([toolNode('read', 'read_file'), thinking, toolNode('cmd1', 'run_command'), toolNode('edit', 'edit_file'), node('final', 'answer', '完成说明。')], false)
  trigger(key('process:run-1')).click()
  const focusStage = key('work:read'), focusThought = key('node:thought'), focusTerminal = key('work:cmd1')
  trigger(focusStage).click(); trigger(focusThought).click(); trigger(focusTerminal).click()
  const focused = trigger(focusTerminal)
  focused.focus()
  const order = [...host.children]
  const beforeDelta = new Map(order.map(element => [(element as HTMLElement).dataset.executionKey, element]))
  const observed: MutationRecord[] = []
  const observer = new MutationObserver(records => observed.push(...records))
  observer.observe(host, { childList: true })
  const changedNodes = projection.order.map(id => id === 'thought' ? { ...projection.nodes[id], content: longThought + '\n已复核。', updatedAt: clock + 9000 } : projection.nodes[id])
  render(changedNodes, false)
  await Promise.resolve()
  observer.disconnect()
  assert([...host.children].every(element => beforeDelta.get((element as HTMLElement).dataset.executionKey) === element) && !observed.length, 'content-only delta never detaches or reorders top-level DOM nodes')
  assert(document.activeElement === focused && [focusStage, focusThought, focusTerminal].every(element => element.classList.contains('is-open')),
    'content-only delta preserves focused control and every manual expansion')
  assert(focusThought.textContent?.includes('已复核。'), 'an already open thought refreshes its corrected content in place')
  const focusedReceipt = key('node:edit').querySelector<HTMLButtonElement>('.execution-action-file')!
  focusedReceipt.focus()
  render(projection.order.map(id => id === 'final' ? { ...projection.nodes[id], content: '完成说明已补充。', updatedAt: clock + 10000 } : projection.nodes[id]), false)
  assert(focusedReceipt.isConnected && document.activeElement === focusedReceipt, 'unrelated answer delta preserves a focused file link')
  assert(key('work:read').querySelector('[data-flux-icon="file"]') && key('work:read').querySelector('.execution-stage-kind')?.textContent === '读取',
    'pure file-read exploration stages use file icon and read verb instead of generic search')
  assert(key('node:thought').querySelector('[data-flux-icon="lightbulb"]') && Boolean(key('node:thought').querySelector('.execution-step-duration')?.textContent),
    'settled thinking rows render lightbulb icon and mono step duration')
  assert(key('node:edit').querySelector('[data-flux-icon="pencil"]')
    && key('node:edit').querySelector('.execution-action-title')?.textContent === '编辑'
    && key('node:edit').querySelector('.execution-file-base')?.textContent === 'pricing.tsx'
    && !key('node:edit').querySelector('.execution-action-trigger .execution-chevron')
    && Boolean(key('node:edit').querySelector('.execution-action-expand .execution-chevron')),
  'file edit rows use pencil icon, concise verb, highlighted basename and trailing chevron without splitting verb and filename')

  // Live task plan checklist coalesces create_tasks + update_task mutations into one card.
  run = { ...run, status: 'running', completedAt: undefined }
  tools.planCreate = {
    call: { id: 'planCreate', name: 'create_tasks', arguments: { tasks: [
      { id: 'step-1', title: '检视鉴权刷新链路与并发调用点', status: 'completed' },
      { id: 'step-2', title: '合并并发 refresh 请求并加锁防重入', status: 'pending' },
      { id: 'step-3', title: '补充并发单测并运行回归验证', status: 'pending' },
    ] } },
    result: { toolCallId: 'planCreate', name: 'create_tasks', output: 'ok', isError: false },
  }
  tools.planUpdate = {
    call: { id: 'planUpdate', name: 'update_task', arguments: { taskId: 'step-2', status: 'in_progress' } },
    result: { toolCallId: 'planUpdate', name: 'update_task', output: 'ok', isError: false },
  }
  render([toolNode('planCreate', 'create_tasks'), toolNode('read', 'read_file'), toolNode('planUpdate', 'update_task')])
  const planCard = key('node:planCreate')
  const planSteps = [...planCard.querySelectorAll<HTMLElement>('.execution-plan-step')]
  assert(planSteps.length === 3
    && planSteps[0].dataset.status === 'completed' && Boolean(planSteps[0].querySelector('[data-flux-icon="check"]'))
    && planSteps[1].dataset.status === 'in_progress' && Boolean(planSteps[1].querySelector('.execution-plan-dots'))
    && planSteps[2].dataset.status === 'pending' && Boolean(planSteps[2].querySelector('.execution-plan-ring'))
    && key('node:planUpdate').hidden,
  'create_tasks and update_task coalesce into one live checklist card without spamming update rows')

  // Final delivery immediately folds the current process and resets all nested details.
  const completionInput = node('completion-input', 'input', '核对工作区结构，完成后给出总结。')
  const completionProgress = node('completion-progress', 'answer', '先核对目录，再检查运行入口。')
  const completionThought = node('completion-thought', 'thinking', '核对目录与项目职责，保留原始执行顺序。')
  const completionFinal = node('completion-final', 'answer', '已完成工作区梳理。\n\n项目职责、启动入口和验证结果已确认。最终总结保持直接可见。')
  const completionNodes = [completionInput, completionProgress, completionThought, toolNode('read', 'read_file'), toolNode('lookup', 'search_content'),
    toolNode('cmd1', 'run_command'), toolNode('cmd2', 'run_command'), toolNode('edit', 'edit_file'), completionFinal]
  const completionDetailKeys = ['node:completion-thought', 'work:read', 'work:cmd1', 'node:edit']
  const openCompletionDetails = () => {
    for (const detailKey of completionDetailKeys) {
      const row = key(detailKey)
      if (!row.classList.contains('is-open')) trigger(row).click()
    }
    const retrieval = key('work:read').querySelector<HTMLDetailsElement>('.execution-retrieval-details')!
    if (!retrieval.open) retrieval.querySelector<HTMLElement>(':scope > summary')!.click()
    const commandEntry = key('work:cmd1').querySelector<HTMLDetailsElement>('.execution-command-entry')!
    if (!commandEntry.open) commandEntry.querySelector<HTMLElement>(':scope > summary')!.click()
    return retrieval
  }
  const completionDetailsAreClosed = (scope: HTMLElement) => !scope.querySelector(
    '.execution-thought.is-open, .execution-stage.is-open, .execution-action.is-open, details[open]',
  )
  run = { ...run, responseMode: 'task', status: 'running', completedAt: undefined }
  render(completionNodes.map(item => item.id === completionFinal.id ? { ...item, status: 'running', settled: false } : item))
  const liveProcessRows = [key('node:completion-progress'), key('node:completion-thought'), key('work:read'), key('work:cmd1'), key('node:edit')]
  const liveFinalRow = key('node:completion-final')
  assert(!host.querySelector('.execution-process') && liveProcessRows.every(row => row.parentElement === host),
    'a streaming task retains its visible ordered process before final delivery settles')
  assert(openCompletionDetails().open && completionDetailKeys.every(detailKey => key(detailKey).classList.contains('is-open'))
    && key('work:cmd1').querySelector('.execution-command-entry[open]'),
    'live process fixtures expose open thought, exploration, command, action and nested retrieval and command details before completion')
  run = { ...run, status: 'completed', completedAt: clock + 12000 }
  render(completionNodes.map(item => item.id === completionFinal.id ? { ...item, status: 'running', settled: false } : item), false)
  assert(!host.querySelector('.execution-process'), 'terminal run metadata alone does not hide a final answer that is still streaming')
  openCompletionDetails()
  render(completionNodes, false)
  const completedProcess = key('process:run-1'), completedProcessTrigger = trigger(completedProcess)
  const processBody = completedProcess.querySelector<HTMLElement>('.execution-process-body')!
  const completedProcessRows = [...processBody.children]
  const completedFinalRow = key('node:completion-final')
  assert(completedProcess.parentElement === host && completedProcessTrigger.getAttribute('aria-expanded') === 'false'
    && !completedProcess.classList.contains('is-open') && completedProcessTrigger.textContent?.includes('执行过程'),
    'current task completion immediately has one collapsed and operable process disclosure')
  assert(liveProcessRows.every((row, index) => row.dataset.executionKey === (processBody.children[index] as HTMLElement)?.dataset.executionKey)
    && completedFinalRow === liveFinalRow && completedFinalRow.parentElement === host && key('node:completion-input').parentElement === host,
    'completion folding groups process rows in event order while retaining the exact input and final delivery nodes')
  assert(completionDetailsAreClosed(processBody), 'automatic process folding also resets every previously open inner disclosure and retrieval detail')
  await settleMotion()
  assert(completedProcess.querySelector('.execution-disclosure-content')!.getBoundingClientRect().height < .5
    && completedFinalRow.getBoundingClientRect().height > 0 && completedFinalRow.textContent?.includes('最终总结保持直接可见'),
    'the collapsed process occupies zero body height while its final summary remains visibly rendered')
  completedProcessTrigger.click()
  assert(completionDetailsAreClosed(processBody), 'opening an automatically folded process starts with each inner operation and thought collapsed')
  const reopenedRetrieval = openCompletionDetails()
  renderer.render({ ...projection, revision: projection.revision + 1, nodes: Object.fromEntries(projection.order.map(id => [id, { ...projection.nodes[id] }])) }, true)
  assert(key('process:run-1') === completedProcess && completedProcessTrigger.getAttribute('aria-expanded') === 'true'
    && completedProcessRows.every((row, index) => row === processBody.children[index]),
    'manual process expansion and each original child survive repeated terminal snapshots')
  assert(reopenedRetrieval.isConnected && reopenedRetrieval.open
    && completionDetailKeys.every(detailKey => key(detailKey).classList.contains('is-open'))
    && key('work:cmd1').querySelector('.execution-command-entry[open]'),
    'a normal repeated snapshot preserves inner disclosures that the user reopened without closing the overall process')
  completedProcessTrigger.click()
  completedProcessTrigger.click()
  assert(completionDetailsAreClosed(processBody), 'immediately reopening a manually collapsed process resets its inner thought and operation expansion states')
  trigger(key('work:read')).click()
  const resetRetrieval = key('work:read').querySelector<HTMLDetailsElement>('.execution-retrieval-details')!
  assert(!resetRetrieval.open && resetRetrieval.querySelector(':scope > summary')?.getAttribute('aria-expanded') === 'false',
    'reopening the exploration stage immediately after an overall collapse cannot resurrect its prior native retrieval disclosure state')
  trigger(key('work:cmd1')).click()
  const resetCommands = [...key('work:cmd1').querySelectorAll<HTMLDetailsElement>('.execution-command-entry')]
  assert(resetCommands.length === 2 && resetCommands.every(entry => !entry.open)
    && key('work:cmd1').querySelectorAll('.execution-command-entry .execution-tool-content').length === 0,
    'reopening a terminal after overall collapse keeps every command detail closed and unmounted')
  openCompletionDetails()
  completedProcessTrigger.click()
  await settleMotion()
  completedProcessTrigger.click()
  assert(completionDetailsAreClosed(processBody), 'reopening after the overall closing animation also starts with every inner disclosure collapsed')
  completedProcessTrigger.click()
  renderer.revealTarget(key('node:completion-thought'))
  assert(completedProcessTrigger.getAttribute('aria-expanded') === 'true'
    && key('node:completion-thought').classList.contains('is-open'), 'revealing a historical thought opens both its process and inner reasoning disclosure')
  renderer.clear()
  render(completionNodes, false)
  assert(trigger(key('process:run-1')).getAttribute('aria-expanded') === 'false'
    && key('node:completion-final').parentElement === host, 'replayed completed history restores a collapsed process with the final answer outside it')

  run = { ...run, status: 'partial' }
  render(completionNodes, false)
  assert(Boolean(key('process:run-1')), 'a partial task with a settled final summary also folds its prior process')
  render(completionNodes.filter(item => item.id !== completionFinal.id), false)
  assert(!host.querySelector('.execution-process') && key('work:cmd1').parentElement === host,
    'a partial task ending in a tool after intermediate prose keeps its process visible without a final summary')
  for (const status of ['failed', 'cancelled', 'paused'] as const) {
    run = { ...run, status }
    render(completionNodes, false)
    assert(!host.querySelector('.execution-process') && key('work:cmd1').parentElement === host,
      `a ${status} task never hides its diagnostic process behind automatic completion folding`)
  }
  run = { ...run, status: 'completed', responseMode: 'chat' }
  render(completionNodes, false)
  assert(!host.querySelector('.execution-process') && key('node:completion-thought').parentElement === host,
    'ordinary chat completion keeps its existing reasoning and answer presentation')

  run = { ...run, responseMode: 'task' }
  const nextRun = { ...run, id: 'run-2', status: 'running' as const, completedAt: undefined }
  otherRuns.set(nextRun.id, nextRun)
  const secondInput = node('second-input', 'input', '继续检查下一项。', { runId: nextRun.id })
  const secondThought = node('second-thought', 'thinking', '第二个任务仍在执行。', { runId: nextRun.id, status: 'running', settled: false })
  tools.secondCommand = command('secondCommand', 'node scripts/check-second.mjs', 'Second check passed.')
  const secondCommand = toolNode('secondCommand', 'run_command', { runId: nextRun.id })
  render([...completionNodes, secondInput, secondThought, secondCommand], nextRun.id)
  const firstProcess = key('process:run-1')
  assert(host.querySelectorAll('.execution-process').length === 1 && firstProcess.dataset.runId === run.id
    && key('node:second-input').parentElement === host && key('node:second-thought').parentElement === host,
    'a completed history task folds independently while the following live task remains visible')
  const secondFinal = node('second-final', 'answer', '第二个任务也已完成。', { runId: nextRun.id })
  otherRuns.set(nextRun.id, { ...nextRun, status: 'completed', completedAt: clock + 18000 })
  const secondCompletedNodes = [...completionNodes, secondInput, { ...secondThought, status: 'completed' as const, settled: true }, secondCommand, secondFinal]
  render(secondCompletedNodes, false)
  assert(host.querySelectorAll('.execution-process').length === 2 && key('process:run-1') === firstProcess
    && key('node:completion-final').parentElement === host && key('node:second-final').parentElement === host
    && key('node:second-thought').closest('.execution-process') === key('process:run-2'),
    'each latest task folds immediately on completion while older process identity and both final summaries remain visible')
  trigger(firstProcess).click()
  openCompletionDetails()
  const secondProcess = key('process:run-2'), secondThoughtRow = key('node:second-thought')
  trigger(secondProcess).click()
  trigger(secondThoughtRow).click()
  trigger(firstProcess).click()
  assert(secondProcess.classList.contains('is-open') && secondThoughtRow.classList.contains('is-open'),
    'collapsing one completed process leaves another run and its inner reasoning expansion untouched')
  trigger(firstProcess).click()
  assert(completionDetailsAreClosed(firstProcess.querySelector<HTMLElement>('.execution-process-body')!)
    && secondProcess.classList.contains('is-open') && secondThoughtRow.classList.contains('is-open'),
    'each run resets only its own inner disclosures when its overall process is collapsed and reopened')
  otherRuns.clear()
  completionScene = expanded => {
    renderer.clear()
    run = { ...run, responseMode: 'task', status: 'completed', completedAt: clock + 12000 }
    render(completionNodes, false)
    if (expanded) trigger(key('process:run-1')).click()
  }

  // Leave a compact completed scene available for automatic geometry and screenshots.
  completionScene(false)
  renderer.resetDisclosureState()
  await settleMotion()
  const rect = host.getBoundingClientRect()
  const rows = [...host.querySelectorAll<HTMLElement>(':scope > .execution-item')].map(element => ({
    key: element.dataset.executionKey, width: element.getBoundingClientRect().width, height: element.getBoundingClientRect().height,
  }))
  const collapsedHeights = [...host.querySelectorAll<HTMLElement>('.execution-disclosure-content')].map(element => element.getBoundingClientRect().height)
  assert(host.scrollWidth <= Math.ceil(rect.width) + 1, 'completed task flow stays within its measured horizontal bounds')
  return { checks, failures, measured: { width: rect.width, scrollWidth: host.scrollWidth, rows, collapsedHeights, compactReadRows } }
}

export function renderCompletionScene(expanded = false) { completionScene?.(expanded) }

let replyScenes: Record<string, () => void> = {}
let clearReply: (() => void) | undefined

export function runAssistantReplyChecks() {
  setLocalePreference('zh-CN')
  clearReply?.()
  document.body.innerHTML = '<main class="main-scroll conversation-mode"><div class="transcript" id="verification-replies"></div></main>'
  const host = document.querySelector<HTMLElement>('#verification-replies')!
  const checks: string[] = [], failures: string[] = []
  const assert = (value: unknown, message: string) => (value ? checks : failures).push(message)
  let runs = new Map<string, WorkRun>()
  let state: TaskFlowProjectionState = { conversationId: 'identity-chat', source: 'work', revision: 0, lastSeq: 0, sequenceGaps: [], order: [], nodes: {} }
  const renderer = createTaskExecutionFlowRenderer(host, {
    createInput: item => createFallbackLinearMessage(item, 'user'),
    createAnswer: item => createFallbackLinearMessage(item, 'assistant'),
    resolveRun: id => runs.get(id),
    resolveTool: item => read(item.id, 'src/identity.ts'),
  })
  clearReply = renderer.clear
  const input = (id: string, content: string, runId?: string) => node(id, 'input', content, { runId })
  const answer = (id: string, content: string, runId?: string, extra: Partial<TaskFlowNode> = {}) => node(id, 'answer', content, { runId, turnId: id, ...extra })
  const chatRun: WorkRun = { id: 'identity-chat-run', conversationId: 'identity-chat', responseMode: 'chat', status: 'running', phase: 'thinking', objective: '普通聊天', startedAt: clock, updatedAt: clock + 1000 } as WorkRun
  const chatInput = input('identity-chat-input', '你好，介绍一下你自己。', chatRun.id)
  const chatPhase = node(`phase:${chatRun.id}`, 'phase', 'thinking', { runId: chatRun.id, phase: 'control', status: 'running', settled: false })
  const chatAnswer = answer('identity-chat-answer', '你好，我是 FluxAgent。', chatRun.id, { status: 'running', settled: false })
  const chatThought = node('identity-chat-thought', 'thinking', '先核实你的问题，再给出清楚的回答。', { runId: chatRun.id, turnId: chatAnswer.id })
  const spacingAnswer = { ...chatAnswer, content: '你好，我是 FluxAgent。我可以帮你检查项目、回答问题并完成工作。' }
  const paint = (conversationId: string, nodes: TaskFlowNode[], runList: WorkRun[] = [], activeRunId?: string) => {
    runs = new Map(runList.map(run => [run.id, run]))
    state = { ...state, conversationId, revision: state.revision + 1, lastSeq: state.lastSeq + 1, activeRunId,
      order: nodes.map(item => item.id), nodes: Object.fromEntries(nodes.map(item => [item.id, item])) }
    renderer.render(state, true)
  }
  const headers = () => [...host.querySelectorAll<HTMLElement>('.execution-run-header')]
  const hasBrand = () => Boolean(host.querySelector('.execution-agent-name, .execution-agent-brand, .fluxbot-avatar'))
  const answerRow = (id: string) => host.querySelector(`[data-execution-key="node:${id}"]`)
  const rowKeys = () => [...host.querySelectorAll<HTMLElement>(':scope > .execution-item')].map(row => row.dataset.executionKey).join(',')
  const history = [input('history-user-1', '这是一段没有执行记录的历史聊天。'),
    node('history-thinking-1', 'thinking', '核对之前的聊天内容。', { runId: undefined, turnId: 'history-answer-1' }),
    answer('history-answer-1', '这是保存在会话中的第一轮回答。'),
    input('history-user-2', '请继续。'), answer('history-answer-2', '这是第二轮回答。')]
  const taskRun = { ...chatRun, id: 'identity-task-run', conversationId: 'identity-task', responseMode: 'task' as const, status: 'completed' as const, phase: 'completed', completedAt: clock + 4000, updatedAt: clock + 4000 } as WorkRun
  const taskNodes = [input('identity-task-input', '检查当前项目并说明结果。', taskRun.id),
    node('identity-task-thinking', 'thinking', '先核对项目入口。', { runId: taskRun.id }),
    toolNode('identity-task-read', 'read_file', { runId: taskRun.id }), answer('identity-task-answer', '项目检查完成。', taskRun.id)]
  replyScenes = {
    'chat-awaiting': () => paint(chatRun.conversationId, [chatInput, chatPhase], [chatRun], chatRun.id),
    'chat-streaming': () => paint(chatRun.conversationId, [chatInput, chatAnswer], [chatRun], chatRun.id),
    'chat-completed': () => paint(chatRun.conversationId, [chatInput, { ...chatAnswer, content: '你好，我是 FluxAgent，可以帮你检查项目、回答问题并完成工作。', status: 'completed', settled: true }], [{ ...chatRun, status: 'completed', completedAt: clock + 4000 }]),
    'chat-thinking-streaming': () => paint(chatRun.conversationId, [chatInput, chatThought, spacingAnswer], [chatRun], chatRun.id),
    'chat-thinking-completed': () => paint(chatRun.conversationId, [chatInput, chatThought, { ...spacingAnswer, status: 'completed', settled: true }], [{ ...chatRun, status: 'completed', completedAt: clock + 4000 }]),
    history: () => paint('identity-history', history),
    task: () => paint(taskRun.conversationId, taskNodes, [taskRun]),
  }

  paint(chatRun.conversationId, [chatInput], [chatRun], chatRun.id)
  assert(rowKeys() === `node:${chatInput.id}`, 'a user-only chat has no assistant row')
  replyScenes['chat-awaiting']()
  assert(rowKeys() === `node:${chatInput.id},waiting:${chatRun.id}` && !hasBrand(), 'waiting starts directly after the chat input')
  replyScenes['chat-streaming']()
  const streamingAnswer = answerRow(chatAnswer.id)
  assert(rowKeys() === `node:${chatInput.id},node:${chatAnswer.id}` && !hasBrand(), 'the first token replaces waiting with the answer and no title row')
  assert(streamingAnswer?.textContent?.includes(chatAnswer.content), 'the answer preserves the product name when mentioned in message text')
  paint(chatRun.conversationId, [chatInput, { ...chatAnswer, content: chatAnswer.content + ' 我正在继续回答。', updatedAt: clock + 2000 }], [{ ...chatRun, updatedAt: clock + 2000 }], chatRun.id)
  assert(answerRow(chatAnswer.id) === streamingAnswer && headers().length === 0, 'stream deltas retain the answer row without inserting a header')
  replyScenes['chat-completed']()
  assert(answerRow(chatAnswer.id) === streamingAnswer && headers().length === 0, 'chat completion retains the same answer row without a header')
  renderer.clear()
  replyScenes['chat-completed']()
  assert(rowKeys() === `node:${chatInput.id},node:${chatAnswer.id}` && !hasBrand(), 'replayed completed chat has only the input and answer')

  replyScenes.history()
  assert(rowKeys() === history.map(item => `node:${item.id}`).join(',') && !hasBrand(), 'historical thinking and answers replay without title rows')
  const historyAnswer = answerRow('history-answer-2')
  paint('identity-history', history.map(item => item.id === 'history-answer-2' ? { ...item, content: item.content + ' 历史内容已补充。' } : item))
  assert(answerRow('history-answer-2') === historyAnswer && headers().length === 0, 'historical answer updates retain the answer row')
  paint('identity-unresolved-run', [input('unresolved-user', '读取缺失执行记录的历史。', 'missing-run'),
    answer('unresolved-answer', '执行记录缺失时，仍可读取历史回复。', 'missing-run')])
  assert(rowKeys() === 'node:unresolved-user,node:unresolved-answer', 'an unresolved run renders the answer without a header')
  const unresolvedAnswer = answerRow('unresolved-answer')
  const resolvedRun = { ...chatRun, id: 'missing-run', conversationId: 'identity-unresolved-run', status: 'completed', completedAt: clock + 4000 } as WorkRun
  const unresolvedNodes = state.order.map(id => state.nodes[id])
  paint('identity-unresolved-run', unresolvedNodes, [resolvedRun])
  assert(answerRow('unresolved-answer') === unresolvedAnswer && headers().length === 0, 'late chat metadata retains the answer without adding a header')
  paint('identity-unresolved-run', unresolvedNodes, [{ ...resolvedRun, responseMode: 'task' }])
  assert(answerRow('unresolved-answer') === unresolvedAnswer && headers().length === 1 && headers()[0].querySelector('.execution-run-duration') && !hasBrand(), 'task metadata adds timing above the same answer')
  paint('identity-unresolved-run', unresolvedNodes, [resolvedRun])
  assert(answerRow('unresolved-answer') === unresolvedAnswer && headers().length === 0, 'returning the run to chat removes the timing row')

  replyScenes.task()
  const taskHeader = headers()[0], duration = taskHeader?.querySelector('.execution-run-duration')
  assert(headers().length === 1 && duration?.textContent?.trim() && taskHeader.textContent === duration.textContent && !hasBrand(), 'task timing is the only content in the task status row')
  paint(taskRun.conversationId, taskNodes, [taskRun])
  assert(headers().length === 1 && headers()[0] === taskHeader, 'repeated task snapshots retain a single timing row')
  return { checks, failures }
}

export function renderAssistantReplyScene(scene: string) { replyScenes[scene]?.() }
export function clearAssistantReplyScene() { clearReply?.() }
export function toggleAssistantReplyThought() { document.querySelector<HTMLButtonElement>('#verification-replies .execution-thought-trigger')?.click() }
export function measureAssistantReplySpacing() {
  const host = document.querySelector<HTMLElement>('#verification-replies')!
  const input = host.querySelector<HTMLElement>(':scope > .linear-flow-input')!
  const thought = host.querySelector<HTMLElement>(':scope > .execution-thought')
  const trigger = thought?.querySelector<HTMLElement>('.execution-thought-trigger')
  const answer = host.querySelector<HTMLElement>(':scope > .linear-flow-answer')!
  const content = answer.querySelector<HTMLElement>('.message-content')!
  const triggerRect = trigger?.getBoundingClientRect(), bodyRect = content.getBoundingClientRect()
  return { inputToReply: (triggerRect ?? bodyRect).top - input.getBoundingClientRect().bottom,
    thoughtToContent: triggerRect ? bodyRect.top - triggerRect.bottom : null,
    previousToContent: answer.previousElementSibling ? bodyRect.top - answer.previousElementSibling.getBoundingClientRect().bottom : null,
    triggerHeight: triggerRect?.height ?? null,
    collapsedBodyHeight: thought?.querySelector('.execution-disclosure-content')?.getBoundingClientRect().height ?? null,
    thoughtExpanded: trigger?.getAttribute('aria-expanded') === 'true',
    thoughtLabel: trigger ? { svgCount: trigger.querySelectorAll('svg').length,
      chevrons: trigger.querySelectorAll('svg.execution-chevron').length,
      iconLeft: trigger.querySelector('svg:first-child')?.getBoundingClientRect().left ?? null,
      labelLeft: trigger.querySelector('.execution-thought-label')!.getBoundingClientRect().left,
      contentLeft: bodyRect.left } : null,
    content: { top: bodyRect.top, bottom: bodyRect.bottom },
  }
}
