import { createTaskExecutionFlowRenderer } from '@fluxagent/renderer/taskExecutionFlow'
import { disposeRichContent, renderMarkdown, renderThinkingContent } from '../../packages/renderer/src/richContent'
import { runRichContentChecks } from './renderer-rich-content-checks'
import { createExecutionToolContent, createExecutionFileReceipt, executionFileFacts } from '../../packages/renderer/src/executionToolContent'
import { getLocale, setLocalePreference, t } from '@fluxagent/i18n'
import type { RetrievedResource } from '@kailoongos/contracts/retrievalTypes'
import type { TaskFlowNode, TaskFlowProjectionState } from '@fluxagent/presentation'
import type { ToolCall, ToolResult } from '@kailoongos/contracts/agentTypes'
import type { WorkRun } from '@kailoongos/contracts/workExecutionTypes'

type Config = { label: string; frames: number; tools: number[]; markdownBytes: number[]; correctness: boolean; locale: 'en' | 'zh-CN' }
type Browser = Window & { gc?: () => void; rendererPerformanceConfig: Config; rendererPerformanceResult: Promise<unknown> }
const browser = window as unknown as Browser
const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve))
const quantile = (values: number[], q: number) => values.length ? [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) * q)] : 0
const timings = (values: number[]) => ({ count: values.length, p50Ms: quantile(values, .5), p95Ms: quantile(values, .95), maxMs: Math.max(0, ...values) })
const memory = () => (performance as Performance & { memory?: { usedJSHeapSize: number; totalJSHeapSize: number } }).memory?.usedJSHeapSize ?? null
function assert(value: unknown, message: string): asserts value { if (!value) throw new Error(message) }
const at = 1_800_000_000_000

// Exact fixed input, no network, model, workspace writes or runtime state involved.
function markdown(bytes: number) {
  const block = '## Validation result\n\nA completed paragraph with **strong text**, [a source](https://example.com/paper) and a stable explanation of the measured task.\n\n| Operation | Result |\n| --- | --- |\n| Read | Passed |\n| Build | Passed |\n\n```ts\nconst output = { valid: true, count: 123 }\nconsole.log(output)\n```\n\n- Inspect the captured output\n- Preserve the completed evidence\n\n'
  return Array.from({ length: Math.ceil(bytes / block.length) }, () => block).join('').slice(0, bytes)
}

function measurement(host: HTMLElement, historical: (element: Element) => boolean = () => false) {
  const longTasks: number[] = [], gaps: number[] = [], renders: number[] = []
  let historicalMutations = 0, previous = 0, handle = 0
  const mutation = new MutationObserver(records => {
    for (const record of records) {
      const element = record.target instanceof Element ? record.target : record.target.parentElement
      if (element && historical(element)) historicalMutations++
    }
  })
  mutation.observe(host, { subtree: true, childList: true, attributes: true, characterData: true })
  const observer = new PerformanceObserver(list => longTasks.push(...list.getEntries().map(entry => entry.duration)))
  observer.observe({ type: 'longtask', buffered: false })
  const tick = (time: number) => { if (previous) gaps.push(time - previous); previous = time; handle = requestAnimationFrame(tick) }
  handle = requestAnimationFrame(tick)
  return {
    renders,
    async finish() {
      await frame(); await frame()
      cancelAnimationFrame(handle); mutation.disconnect(); observer.disconnect()
      return { update: timings(renders), frame: timings(gaps), longTaskCount: longTasks.length, longTaskTotalMs: longTasks.reduce((sum, duration) => sum + duration, 0), maxLongTaskMs: Math.max(0, ...longTasks), historicalMutations, domNodes: host.querySelectorAll('*').length, heapUsedBytes: memory() }
    },
  }
}

async function markdownCase(bytes: number, frames: number) {
  const host = document.querySelector<HTMLElement>('#transcript')!
  disposeRichContent(host); await Promise.resolve()
  host.replaceChildren(); browser.gc?.(); await frame()
  const source = markdown(bytes), durations = measurement(host), heapBeforeBytes = memory()
  const start = performance.now()
  renderMarkdown(host, source.slice(0, Math.floor(source.length / 2)), true)
  const initialMs = performance.now() - start
  const original = host.querySelector('h2')
  for (let i = 1; i <= frames; i++) {
    await frame()
    const length = Math.floor(source.length / 2 + source.length / 2 * i / frames)
    const began = performance.now(); renderMarkdown(host, source.slice(0, length), true); durations.renders.push(performance.now() - began)
  }
  const settledAt = performance.now(); renderMarkdown(host, source, false)
  const settlementMs = performance.now() - settledAt
  const stablePrefix = original === host.querySelector('h2')
  const report = await durations.finish()
  assert(host.textContent?.includes('Validation result'), 'Markdown was not painted')
  const fresh = document.createElement('div'); renderMarkdown(fresh, source, false)
  // Highlighting settles during idle time. Compare Markdown structure and exact
  // code text independently of whether either deferred decoration has run yet.
  const semantics = (element: HTMLElement) => {
    const clone = element.cloneNode(true) as HTMLElement
    for (const code of clone.querySelectorAll('pre code')) { const text = code.textContent || ''; code.replaceChildren(document.createTextNode(text)); code.classList.remove('hljs') }
    return clone.innerHTML
  }
  assert(semantics(host) === semantics(fresh), 'Streamed Markdown differs from one-shot final render')
  disposeRichContent(fresh)
  if (browser.rendererPerformanceConfig.correctness) assert(stablePrefix, 'Markdown replaced completed prefix')
  return { case: `markdown-${bytes}`, inputBytes: source.length, frames, initialMs, settlementMs, heapBeforeBytes, stablePrefix, ...report }
}

async function flowCase(count: number, frames: number, openThenClose = false) {
  const host = document.querySelector<HTMLElement>('#transcript')!
  disposeRichContent(host); await Promise.resolve()
  host.replaceChildren(); browser.gc?.(); await frame()
  const tools = new Map<string, { call: ToolCall; result: ToolResult }>()
  const toolRevisions = new Map<string, number>()
  const nodes: Record<string, TaskFlowNode> = {}, order: string[] = []
  const run = { id: 'live', conversationId: 'performance', objective: 'Offline renderer replay', responseMode: 'task', status: 'running', phase: 'executing', startedAt: at, updatedAt: at + 1000 } as WorkRun
  const add = (id: string, kind: TaskFlowNode['kind'], content: string, extra: Partial<TaskFlowNode> = {}) => {
    nodes[id] = { id, kind, runId: run.id, content, ordinal: order.length, phase: 'execution', status: 'completed', settled: true, createdAt: at, updatedAt: at + 1, lastSeq: order.length + 1, ...extra }; order.push(id)
  }
  const output = ('line of captured output with deterministic contents\n').repeat(820)
  for (let i = 0; i < count; i++) {
    const id = `tool-${i}`, name = openThenClose || Math.floor(i / 5) % 2 ? 'run_command' : 'read_file'
    tools.set(id, { call: { id, name, arguments: { command: `echo fixture-${i}`, path: `src/fixture-${i}.ts` } }, result: { toolCallId: id, name, output, isError: false } })
    add(id, 'tool', name, { callId: id, toolName: name })
  }
  add('thought', 'thinking', 'Inspecting the captured evidence.\n\nContinuing', { status: 'running', settled: false })
  add('answer', 'answer', markdown(20_000), { status: 'running', settled: false })
  let resolveToolCalls = 0
  const createMessage = (node: TaskFlowNode, role: string) => {
    const element = document.createElement('article'); element.className = `message-row ${role}`
    const content = document.createElement('div'); content.className = 'message-content'; element.append(content)
    if (role === 'assistant') renderMarkdown(content, node.content, !node.settled)
    else content.textContent = node.content
    return element
  }
  const renderer = createTaskExecutionFlowRenderer(host, {
    createInput: node => createMessage(node, 'user'), createAnswer: node => createMessage(node, 'assistant'),
    updateAnswer: (element, node) => { renderMarkdown(element.firstElementChild as HTMLElement, node.content, !node.settled); return true },
    resolveTool: node => { resolveToolCalls++; return tools.get(node.callId!)! }, resolveRun: () => run,
    nodeVersion: node => String(toolRevisions.get(node.id) ?? node.lastSeq ?? 0),
  })
  const state: TaskFlowProjectionState = { conversationId: 'performance', source: 'work', revision: 1, lastSeq: order.length, activeRunId: run.id, sequenceGaps: [], nodes, order }
  const heapBeforeBytes = memory(), initialAt = performance.now(); renderer.render(state)
  const initialMs = performance.now() - initialAt
  const first = host.querySelector<HTMLElement>('[data-execution-key="work:tool-0"]')!
  const trigger = first.querySelector<HTMLButtonElement>(':scope > button')!
  let expansionMs = 0, collapseMs = 0, expandedDomNodes = 0
  if (openThenClose) {
    const expandAt = performance.now(); trigger.click(); expansionMs = performance.now() - expandAt
    expandedDomNodes = host.querySelectorAll('*').length
    const collapseAt = performance.now(); trigger.click(); collapseMs = performance.now() - collapseAt
    await new Promise(resolve => setTimeout(resolve, 240))
  }
  const thought = host.querySelector<HTMLElement>('[data-execution-key="node:thought"]')!
  thought.querySelector<HTMLButtonElement>(':scope > button')!.click()
  trigger.focus({ preventScroll: true })
  await frame(); await frame()
  const stream = measurement(host, element => Boolean(element.closest('.execution-stage')))
  const initialToolCalls = resolveToolCalls
  for (let i = 1; i <= frames; i++) {
    await frame()
    nodes.answer = { ...nodes.answer, content: nodes.answer.content + `\n\nProgress ${i}: validating the captured output.`, updatedAt: at + i + 1, lastSeq: order.length + i }
    nodes.thought = { ...nodes.thought, content: nodes.thought.content + ` inspection ${i}`, updatedAt: at + i + 1, lastSeq: order.length + i }
    state.revision++; state.lastSeq++
    const began = performance.now(); renderer.render(state); stream.renders.push(performance.now() - began)
  }
  nodes.answer = { ...nodes.answer, settled: true, status: 'completed' }; nodes.thought = { ...nodes.thought, settled: true, status: 'completed' }
  renderer.render(state)
  const report = await stream.finish()
  const retainedHistory = first === host.querySelector('[data-execution-key="work:tool-0"]')
  const retainedFocus = document.activeElement === trigger
  assert(retainedHistory && retainedFocus, 'Streaming lost historical row identity or focus')
  assert(host.querySelector('[data-execution-key="node:answer"]')?.textContent?.includes(`Progress ${frames}:`), 'Final streamed answer is incomplete')
  assert(thought.textContent?.includes(`inspection ${frames}`), 'Final streamed thought is incomplete')
  const result = { case: `history-${count}${openThenClose ? '-opened-closed' : ''}`, tools: count, outputBytesPerTool: output.length, frames, initialMs, expansionMs, collapseMs, expandedDomNodes, heapBeforeBytes, resolveToolCalls: resolveToolCalls - initialToolCalls, retainedHistory, retainedFocus, ...report }
  Object.assign(browser, { rendererPerformanceLastCase: result })
  const checks: string[] = []
  if (browser.rendererPerformanceConfig.correctness) {
    assert(report.historicalMutations === 0, 'Unrelated deltas mutated completed history')
    assert(result.resolveToolCalls === 0, 'Unrelated deltas resolved completed tool evidence')
    checks.push('history delta has zero mutations and tool resolutions')
    if (openThenClose) {
      const detail = first.querySelector<HTMLElement>('.execution-disclosure-inner')!
      assert(detail.childElementCount === 0, 'Collapsed stage retained its detail children')
      trigger.click()
      const entries = () => [...first.querySelectorAll<HTMLElement>('.execution-stage-entry')]
      assert(entries().length <= 20 && entries().at(-1)?.dataset.taskFlowNodeId === `tool-${count - 1}`, 'Expanded stage must start on bounded latest page')
      const seen = new Set(entries().map(element => element.dataset.taskFlowNodeId))
      const previous = first.querySelector<HTMLButtonElement>('.execution-stage-page')!
      while (!previous.disabled) {
        previous.click()
        assert(entries().length <= 20, 'Paging exceeded bounded detail count')
        for (const element of entries()) seen.add(element.dataset.taskFlowNodeId)
      }
      assert(seen.size === count, 'Paging lost captured tool evidence')
      const target = document.createElement('span'); target.dataset.taskFlowNodeId = 'tool-0'
      renderer.revealTarget(target)
      assert(entries().some(element => element.dataset.taskFlowNodeId === 'tool-0'), 'Reveal target did not locate evidence outside current page')
      const oldNode = nodes['tool-0'], tool = tools.get('tool-0')!
      tools.set('tool-0', { ...tool, result: { ...tool.result, output: 'VERSION_ONLY_RESULT_MARKER' } })
      toolRevisions.set('tool-0', oldNode.lastSeq! + 10000)
      renderer.render(state)
      assert(nodes['tool-0'] === oldNode && first.textContent?.includes('VERSION_ONLY_RESULT_MARKER'), 'Tool revision without a node edit failed to refresh captured result')
      trigger.click(); await new Promise(resolve => setTimeout(resolve, 240)); await frame(); await frame()
      assert(detail.childElementCount === 0, 'Closing a revisited page retained detail children: ' + JSON.stringify({
        triggerConnected: trigger.isConnected, sameTrigger: trigger === first.querySelector(':scope > button'), expanded: trigger.getAttribute('aria-expanded'),
        open: first.classList.contains('is-open'), detailConnected: detail.isConnected, sameDetail: detail === first.querySelector('.execution-disclosure-inner'),
        children: [...detail.children].map(element => ({ tag: element.tagName, className: element.className })),
      }))
      trigger.click()
      assert(first.textContent?.includes('VERSION_ONLY_RESULT_MARKER'), 'Reopening lost exact updated output')
      checks.push('bounded pages expose every captured tool', 'version-only tool update refreshes output', 'reveal locates evidence outside page', 'close releases and reopen reconstructs exact output')
    }
  }
  renderer.clear(); assert(!host.querySelector('[data-execution-key], [data-execution-spacer]'), 'Renderer clear retained owned rows')
  if (browser.rendererPerformanceConfig.correctness) {
    renderer.render({ ...state, conversationId: 'next-performance-conversation' })
    assert(first !== host.querySelector('[data-execution-key="work:tool-0"]'), 'Conversation switch retained the previous conversation row')
    renderer.clear(); assert(!host.querySelector('[data-execution-key], [data-execution-spacer]'), 'Conversation cleanup retained rows')
    checks.push('conversation switch resets row and tool caches')
  }
  renderer.dispose()
  browser.gc?.(); await frame()
  return { ...result, checks, heapAfterClearBytes: memory() }
}

async function compactRetrievalChecks() {
  const checks: string[] = []
  const host = document.createElement('div'); document.body.append(host)
  for (const name of ['read_file', 'search_content', 'list_directory']) {
    const reading = name === 'read_file'
    const resources: RetrievedResource[] = Array.from({ length: 503 }, (_, index) => ({ path: name === 'search_content' ? `https://example.com/resource/${index}?query=fixture` : `src/fixture-${index}.ts`,
      kind: 'file', state: reading ? 'read' : 'matched', line: index + 1, column: 2, endLine: index + 4, endColumn: 5, preview: 'captured preview' }))
    const call: ToolCall = { id: name, name, arguments: { path: 'src', query: 'fixture' } }
    const result: ToolResult = { toolCallId: name, name, output: 'RAW_CAPTURED_OUTPUT_SENTINEL'.repeat(100), isError: false,
      retrieval: { operation: name, scope: 'src', query: 'fixture', resources, total: resources.length, totalIsExact: true, truncated: false } }
    const original = JSON.stringify(result)
    let opened: unknown
    const node: TaskFlowNode = { id: name, kind: 'tool', content: name, callId: name, toolName: name, ordinal: 1, phase: 'execution', status: 'completed', settled: true, createdAt: at, updatedAt: at }
    const content = createExecutionToolContent({ call, result, onOpenResource: target => { opened = target } }, node)
    host.replaceChildren(content)
    if (name === 'list_directory') {
      const record = content.querySelector<HTMLElement>('.execution-directory-record')
      assert(record && record.querySelector('.execution-operation-label')?.textContent === t('activity.tool.list_directory')
        && record.querySelector('.execution-operation-subject')?.textContent === 'src' && record.title === 'src', 'Directory record lost its localized label, basename or full-path tooltip')
      assert(!content.querySelector('details, summary, button, [aria-expanded], .execution-resource-page-body, [data-resource-page], pre'), 'Directory record retains nested expansion, captured results, pagination or raw output')
      const beforeClick = content.innerHTML
      record.click(); await frame()
      assert(content.innerHTML === beforeClick, 'Directory record click changed static content')
      assert(JSON.stringify(result) === original, 'Directory rendering modified raw captured output or retrieval metadata')
      checks.push('list_directory: one static localized row with no nested disclosure, results, pagination or raw output', 'list_directory: click is inert and captured source data is unchanged')
      continue
    }
    const details = content.querySelector<HTMLDetailsElement>('.execution-retrieval-details')
    if (reading) {
      assert(!details && !content.querySelector('details, summary, pre, [aria-expanded], .execution-retrieval-raw-details'), `${name}: static batch read retains a disclosure or raw body`)
    } else {
      assert(details && !details.open && !content.querySelector('.execution-resource-page-body [data-resource-path]'), `${name}: closed operation eagerly mounted captured resources`)
      details.querySelector<HTMLElement>('summary')!.click()
      assert(details.open, `${name}: operation summary did not open on one click`)
      // Paging focus is exercised after the native details opening frame settles.
      await new Promise(resolve => setTimeout(resolve, 240))
    }
    const rows = () => [...content.querySelectorAll<HTMLElement>(reading ? '.execution-compact-resource[data-resource-path]' : '.execution-resource-page-body [data-resource-path]')]
    assert(rows().length === 20 && rows()[0].dataset.resourcePath === resources[0].path, 'Retrieval did not begin on bounded first page')
    const seen = new Set<string>()
    let pages = 0
    while (true) {
      const current = rows()
      assert(current.length <= 20, 'Retrieval page accumulated off-page resources')
      if (reading) assert(current.every(row => row.querySelector('.execution-resource-verb')?.textContent === t('taskFlow.read.active')
        && row.querySelector('.execution-resource-link > svg') && !row.querySelector('details, summary, pre, .execution-resource-parent, .execution-resource-lines')), 'Static batch read lost direct compact file rows or regained a disclosure')
      else assert(current.every(row => !row.querySelector('svg, [data-file-icon], .execution-resource-verb, .execution-resource-parent, .execution-resource-lines')), 'Expanded results repeat file glyphs, verbs, parent paths or line metadata')
      for (const row of current) seen.add(row.dataset.resourcePath!)
      const first = resources.find(resource => resource.path === current[0].dataset.resourcePath)!
      const button = current[0].querySelector<HTMLButtonElement>('.execution-resource-link')!
      const location = `${first.path}:${first.line}:${first.column}–${first.endLine}:${first.endColumn}`
      assert(button.getAttribute('aria-label') === t('executionFlow.resource.open', { path: location }) && button.title === location, 'Resource accessibility text lost the exact range or uses the wrong locale')
      button.click()
      assert(JSON.stringify(opened) === JSON.stringify({ path: first.path, line: first.line, column: first.column, endLine: first.endLine, endColumn: first.endColumn }), 'Resource paging changed an exact path, URL or source range')
      pages++
      const next = content.querySelector<HTMLButtonElement>('[data-resource-page="next"]')!
      if (next.disabled) break
      next.focus(); next.click()
      const expectedFocus = next.disabled ? content.querySelector('[data-resource-page="previous"]') : next
      assert(document.activeElement === expectedFocus, 'Resource paging lost its usable focused control')
    }
    assert(seen.size === resources.length && pages === 26, 'Retrieval paging omitted captured resources')
    if (details) {
      details.querySelector<HTMLElement>('summary')!.click()
      await new Promise(resolve => setTimeout(resolve, 240))
      assert(!details.open && details.querySelector('.execution-resource-page-body')?.childElementCount === 0, 'Closed retrieval details retained resource bodies')
      details.querySelector<HTMLElement>('summary')!.click()
      await new Promise(resolve => setTimeout(resolve, 240))
      assert(rows().length === 3 && rows().at(-1)?.dataset.resourcePath === resources.at(-1)?.path, 'Reopening retrieval lost the selected page')
      await frame()
      assert(rows().length === 3, 'Deferred native toggle remounted the selected resource page')
    } else assert(!content.querySelector('details, summary, pre, [aria-expanded]') && !content.textContent?.includes('RAW_CAPTURED_OUTPUT_SENTINEL'), 'Static read paging mounted a raw-output body or disclosure')
    const previous = content.querySelector<HTMLButtonElement>('[data-resource-page="previous"]')!
    while (!previous.disabled) {
      previous.focus(); previous.click()
      const expectedFocus = previous.disabled ? content.querySelector('[data-resource-page="next"]') : previous
      assert(document.activeElement === expectedFocus, 'Reverse resource paging lost its usable focused control')
    }
    assert(rows()[0].dataset.resourcePath === resources[0].path, 'Reverse paging did not reach the first captured resource')
    assert(JSON.stringify(result) === original, 'Retrieval paging modified raw output, resource order or metadata')
    checks.push(`${name}: 503 exact resources accessible across 26 bounded pages`, `${name}: exact URL/path/range navigation and focused controls retained`, `${name}: raw captured output and retrieval metadata unchanged`)
    checks.push(reading ? `${name}: direct paged file rows have no disclosure or raw-output body` : `${name}: closed operation mounts zero rows, releases bodies, and reopens the selected page`)
  }
  const receiptNode: TaskFlowNode = { id: 'receipt', kind: 'tool', content: 'edit_file', ordinal: 1, phase: 'execution', status: 'completed', settled: true, createdAt: at, updatedAt: at }
  const diffFacts = executionFileFacts({ call: { id: 'edit', name: 'edit_file', arguments: {} },
    result: { toolCallId: 'edit', name: 'edit_file', output: '', isError: false, changeSummary: { path: 'src/changed.ts', operation: 'edit', addedLines: 1, removedLines: 0 } } }, receiptNode)
  const patchFacts = executionFileFacts({ call: { id: 'patch', name: 'apply_patch', arguments: {} },
    result: { toolCallId: 'patch', name: 'apply_patch', output: '', isError: false, data: { kind: 'patch', status: 'completed', committed: [{ operationIndex: 0, path: '/workspace/changed.ts', displayPath: 'changed.ts', action: 'write' }], pending: [], unknown: [] } } }, receiptNode)
  assert(diffFacts?.path === 'src/changed.ts' && diffFacts.added === 1 && diffFacts.removed === 0 && !diffFacts.stateKey, 'File change row facts carry the path and exact counts')
  assert(patchFacts?.path === 'changed.ts' && patchFacts.count === undefined && !patchFacts.stateKey, 'A single-file patch row names that file')
  checks.push('file change and patch rows expose path, counts and outcome as data')
  host.remove()
  return checks
}

export async function runRendererPerformance() {
  const config = browser.rendererPerformanceConfig
  setLocalePreference(config.locale)
  assert(getLocale() === config.locale && document.documentElement.lang === config.locale, 'Renderer benchmark locale was not applied')
  document.documentElement.dataset.theme = 'dark'
  const checks = config.correctness ? await runRichContentChecks() : []
  const cases: unknown[] = []
  Object.assign(browser, { rendererPerformancePartial: cases })
  for (const bytes of config.markdownBytes) cases.push(await markdownCase(bytes, config.frames))
  for (const count of config.tools) cases.push(await flowCase(count, config.frames))
  cases.push(await flowCase(config.tools[0], config.frames, true))
  if (config.correctness) checks.push(...await compactRetrievalChecks())
  const host = document.querySelector<HTMLElement>('#transcript')!
  renderMarkdown(host, '# Renderer performance replay complete\n\nDeterministic Markdown, historical tools, incremental answer and reasoning updates, focus retention, and cleanup have been exercised.', false)
  return { ok: true, config, checks, cases, heapMeasurement: 'Chromium performance.memory (after optional exposed GC); not retained-object or process RSS proof', userAgent: navigator.userAgent }
}
browser.rendererPerformanceResult = runRendererPerformance()
