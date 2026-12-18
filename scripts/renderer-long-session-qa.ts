import { createFallbackLinearMessage, createTaskExecutionFlowRenderer } from '../packages/renderer/src/taskExecutionFlow'
import { disposeRichContent, renderMarkdown } from '../packages/renderer/src/richContent'
import { runRichContentChecks } from './fixtures/renderer-rich-content-checks'
import { runRendererShellChecks } from './fixtures/renderer-shell-react-checks'
import { applyTaskFlowEvents, type TaskFlowNode, type TaskFlowProjectionState } from '@fluxagent/presentation'
import { type AnyConversationEvent } from '@kailoongos/contracts/conversationEvent'
import { type ToolCall, type ToolResult } from '@kailoongos/contracts/agentTypes'
import { type WorkRun } from '@kailoongos/contracts/workExecutionTypes'

const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve))
const pause = (duration: number) => new Promise(resolve => setTimeout(resolve, duration))
const quantile = (values: number[], q: number) => [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) * q)] || 0
function assert(value: unknown, message: string): asserts value { if (!value) throw new Error(message) }
const at = 1_800_000_000_000

async function richContentInteractions(): Promise<string[]> {
  const checks = await runRichContentChecks()
  const host = document.createElement('section'); document.body.append(host)
  const source = 'const exactCopiedValue = "captured code"\n'
  const markdown = '# Stable heading\n\nA stable completed paragraph.\n\n```ts\n' + source + '```'
  renderMarkdown(host, markdown, true)
  const heading = host.querySelector('h1'), paragraph = host.querySelector('p')
  assert(!host.querySelector('.hljs, .code-toolbar'), 'Streaming code scheduled highlighting or a toolbar')
  renderMarkdown(host, markdown + '\n\nThe final paragraph.', false)
  assert(host.querySelector('h1') === heading && host.querySelector('p') === paragraph, 'Settlement remounted stable Markdown prefix')
  assert(host.querySelectorAll('.code-toolbar').length === 1, 'Settled code has no unique toolbar')
  const deadline = performance.now() + 2000
  while (!host.querySelector('.hljs') && performance.now() < deadline) { await pause(20); await frame() }
  assert(host.querySelector('.hljs'), 'Bounded code did not receive deferred highlighting')
  let copied: string | undefined
  const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (value: string) => { copied = value } } })
  try { host.querySelector<HTMLButtonElement>('.code-toolbar button')!.click(); await Promise.resolve(); await frame() }
  finally { if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor); else Reflect.deleteProperty(navigator, 'clipboard') }
  assert(copied === source, 'Code copy handler did not preserve exact source')
  checks.push('React code: streaming plaintext, stable prefix, deferred highlighting and exact copy')
  const huge = ('const boundedHighlight = 1;\n').repeat(2000)
  renderMarkdown(host, '```ts\n' + huge + '```', false); await pause(50); await frame()
  assert(!host.querySelector('.hljs') && host.querySelector('pre code')?.textContent === huge, 'Oversized code highlighted or lost full plaintext')
  disposeRichContent(host); await Promise.resolve()
  assert(host.childNodes.length === 0, 'Rich content disposal retained its React children')
  renderMarkdown(host, 'Remount after disposal.', false)
  assert(host.textContent?.trim() === 'Remount after disposal.', 'Disposed rich content failed to mount again')
  disposeRichContent(host); await Promise.resolve(); host.remove()
  checks.push('React code: bounded highlighting, full oversized source and disposal/remount')
  return checks
}

async function run() {
  document.documentElement.dataset.theme = 'dark'
  document.body.innerHTML = '<main class="main-scroll conversation-mode"><div id="transcript" class="transcript"></div><textarea id="fixture-composer" aria-label="Fixture composer">Keep this unsent draft selected</textarea></main>'
  const host = document.querySelector<HTMLElement>('#transcript')!
  host.style.cssText = 'display:block!important;height:640px!important;max-height:640px!important;min-height:640px!important;overflow:auto!important;flex:none!important;width:900px;max-width:100%;margin:auto;padding:6px 20px 24px'
  const composer = document.querySelector<HTMLTextAreaElement>('#fixture-composer')!
  composer.style.cssText = 'display:block;width:700px;max-width:90%;margin:12px auto;height:48px'
  const reports = []
  const checks: string[] = [...await richContentInteractions(), ...await runRendererShellChecks()]
  for (const count of [100, 500, 1000]) {
    const tools = new Map<string, { call: ToolCall; result: ToolResult }>()
    const runs = new Map<string, WorkRun>()
    const nodes: Record<string, TaskFlowNode> = {}, order: string[] = []
    const add = (id: string, kind: TaskFlowNode['kind'], runId: string, content: string, extras: Partial<TaskFlowNode> = {}) => {
      nodes[id] = { id, kind, runId, content, ordinal: order.length, phase: kind === 'input' ? 'control' : kind === 'answer' ? 'delivery' : 'execution',
        status: 'completed', settled: true, createdAt: at + order.length, updatedAt: at + order.length, lastSeq: order.length + 1, ...extras }
      order.push(id)
    }
    const run = (id: string, status: WorkRun['status']): WorkRun => ({ id, conversationId: `stress-${count}`, responseMode: 'chat', status,
      objective: 'Isolated React history replay', phase: status, startedAt: at, updatedAt: at + 1000 } as WorkRun)
    for (let i = 0; i < count; i++) {
      const runId = `history-${i}`, toolId = `tool-${i}`
      runs.set(runId, run(runId, 'completed'))
      tools.set(toolId, { call: { id: toolId, name: 'run_command', arguments: { command: `echo exact-history-${i}` } },
        result: { toolCallId: toolId, name: 'run_command', output: `Exact history evidence ${i}\n` + 'captured output\n'.repeat(3500), isError: false } })
      add(`input-${i}`, 'input', runId, `Historical input ${i}`, { turnId: `user-${i}` })
      add(toolId, 'tool', runId, 'run_command', { callId: toolId, toolName: 'run_command' })
      add(`answer-${i}`, 'answer', runId, `Historical answer ${i}.\n\n**Stable evidence.**`, { turnId: `assistant-${i}` })
    }
    runs.set('live', run('live', 'running'))
    add('live-input', 'input', 'live', 'Keep this live editor selected', { turnId: 'live-user' })
    add('turn:live-answer:response:answer', 'answer', 'live', 'Streaming', { turnId: 'live-answer', status: 'running', settled: false })
    let state: TaskFlowProjectionState = { conversationId: `stress-${count}`, source: 'work', revision: 1, lastSeq: order.length, activeRunId: 'live', sequenceGaps: [], nodes, order }
    let toolResolutions = 0
    const input = (node: TaskFlowNode) => {
      const row = createFallbackLinearMessage(node, 'user')
      if (node.id === 'live-input') {
        const editor = document.createElement('textarea'); editor.dataset.liveEditor = 'true'; editor.value = node.content; editor.setAttribute('aria-label', 'Live input editor')
        row.append(editor)
      }
      return row
    }
    const answer = (node: TaskFlowNode) => {
      const row = document.createElement('article'); row.className = 'message-row assistant'; row.dataset.turnId = node.turnId || ''
      const content = document.createElement('div'); content.className = 'message-content'; row.append(content)
      renderMarkdown(content, node.content, !node.settled)
      return row
    }
    const renderer = createTaskExecutionFlowRenderer(host, {
      createInput: input, updateInput: () => true, createAnswer: answer,
      updateAnswer: (row, node) => { renderMarkdown(row.firstElementChild as HTMLElement, node.content, !node.settled); return true },
      resolveTool: node => { toolResolutions++; return tools.get(node.callId!)! }, resolveRun: id => runs.get(id),
      nodeVersion: node => String(node.lastSeq ?? 0), getScrollElement: () => host,
    })
    const start = performance.now(); renderer.render(state); const initialMs = performance.now() - start
    const workflow = document.createElement('section'); workflow.dataset.fixtureWorkflow = 'true'; workflow.textContent = 'Owned by the workflow host'
    host.append(workflow)
    await frame(); await frame()
    assert([host, ...host.querySelectorAll('*')].some(element => Object.keys(element).some(key => key.startsWith('__reactContainer$'))), 'Transcript did not mount an actual React root')
    assert(host.dataset.executionVirtualized === 'true', `${count}: historical rows did not enable virtualization`)
    const totalHistory = Number(host.dataset.executionHistoryCount)
    const maxMounted = { history: Number(host.dataset.executionMountedHistory), dom: host.querySelectorAll('*').length }
    assert(totalHistory >= count * 3 && maxMounted.history < 100 && maxMounted.dom < 2500, `${count}: historical DOM is not bounded: ${JSON.stringify({ totalHistory, ...maxMounted })}`)
    assert(host.querySelectorAll('[data-execution-spacer]').length > 0, 'Virtualized transcript has no measured spacers')
    checks.push(`${count}: actual React root and bounded historical DOM`)

    // Reading a historical disclosure must work after leaving and re-entering its window.
    const historical = renderer.revealNode('tool-0')
    assert(historical, 'Reveal did not mount an initially distant historical node')
    await frame(); await frame()
    const firstStage = host.querySelector<HTMLElement>('[data-execution-key="work:tool-0"]')!
    const firstTrigger = firstStage?.querySelector<HTMLButtonElement>(':scope > button')
    assert(firstTrigger, 'Revealed historical stage has no usable disclosure')
    if (!firstStage.classList.contains('is-open')) firstTrigger.click()
    assert(firstStage.classList.contains('is-open') && firstStage.textContent?.includes('Exact history evidence 0'), 'Historical disclosure did not reveal exact captured output')
    renderer.revealNode(`answer-${count - 1}`)
    host.scrollTop = host.scrollHeight; host.dispatchEvent(new Event('scroll')); await frame(); await frame(); await frame()
    assert(!host.querySelector('[data-execution-key="work:tool-0"]'), 'Offscreen historical stage stayed mounted after leaving its window')
    renderer.revealNode('tool-0'); await frame(); await frame()
    const returned = host.querySelector<HTMLElement>('[data-execution-key="work:tool-0"]')!
    assert(returned?.classList.contains('is-open') && returned.textContent?.includes('Exact history evidence 0'), 'Virtual remount lost disclosure state or captured output')
    const exactTurn = renderer.revealTurn('user-0')
    assert(exactTurn?.dataset.turnId === 'user-0' || exactTurn?.querySelector('[data-turn-id="user-0"]'), 'Turn navigation failed to mount exact historical input')
    checks.push(`${count}: historical unmount, stateful remount and exact node/turn navigation`)

    renderer.revealNode('live-input'); host.scrollTop = host.scrollHeight; host.dispatchEvent(new Event('scroll')); await frame(); await frame()
    const editor = host.querySelector<HTMLTextAreaElement>('[data-live-editor]')!
    assert(editor, 'Live tail input editor was not mounted')
    editor.focus({ preventScroll: true }); editor.setSelectionRange(5, 14)
    const activeAnswer = host.querySelector('[data-execution-key="node:turn:live-answer:response:answer"]')
    const durations: number[] = [], gaps: number[] = []
    let previous = await frame(), maximumDom = host.querySelectorAll('*').length
    const resolutionsBeforeStream = toolResolutions
    for (let i = 1; i <= 90; i++) {
      const next = await frame(); gaps.push(next - previous); previous = next
      const id = 'turn:live-answer:response:answer'
      state = { ...state, revision: state.revision + 1, lastSeq: state.lastSeq + 1,
        nodes: { ...state.nodes, [id]: { ...state.nodes[id], content: `Streaming ${i}: ` + 'text '.repeat(i), updatedAt: at + i, lastSeq: state.lastSeq + 1 } } }
      const began = performance.now(); renderer.render(state); durations.push(performance.now() - began)
      maximumDom = Math.max(maximumDom, host.querySelectorAll('*').length)
    }
    assert(host.querySelector('[data-live-editor]') === editor && document.activeElement === editor && editor.selectionStart === 5 && editor.selectionEnd === 14, 'Streaming replaced the live editor, focus or selection')
    assert(host.querySelector('[data-execution-key="node:turn:live-answer:response:answer"]') === activeAnswer, 'Streaming remounted the active answer shell')
    composer.focus({ preventScroll: true }); composer.setSelectionRange(3, 19)
    const seq = state.lastSeq
    const event = (offset: number, type: AnyConversationEvent['type'], payload: unknown): AnyConversationEvent => ({ schemaVersion: 1, eventId: `terminal-${offset}`,
      conversationId: state.conversationId, threadId: state.conversationId, runId: 'live', turnId: 'live-answer', seq: seq + offset,
      at: at + seq + offset, source: 'agent', provenance: 'live', type, payload } as AnyConversationEvent)
    state = applyTaskFlowEvents(state, [event(1, 'stream.delta', { channel: 'answer', text: '\n\nFINAL_CHUNK_BEFORE_COMPLETION' }),
      event(2, 'stream.ended', { channel: 'answer' }), event(3, 'run.completed', { outcome: 'completed' })])
    runs.set('live', { ...runs.get('live')!, status: 'completed' })
    renderer.render(state); await frame(); await frame()
    renderer.revealNode('turn:live-answer:response:answer')
    assert(host.textContent?.includes('FINAL_CHUNK_BEFORE_COMPLETION') && state.nodes['turn:live-answer:response:answer'].settled, 'Completion dropped the final stream chunk or failed to settle')
    assert(document.activeElement === composer && composer.selectionStart === 3 && composer.selectionEnd === 19 && composer.value === 'Keep this unsent draft selected', 'Terminal rendering altered composer draft, focus or selection')
    assert(maximumDom < 2500, `${count}: streaming grew historical DOM beyond its bound: ${maximumDom}`)
    assert(host.querySelector('[data-fixture-workflow]') === workflow && workflow.textContent === 'Owned by the workflow host', 'Timeline reconciliation replaced an externally owned workflow surface')
    checks.push(`${count}: live editor and composer selection, stable live shell and final delta/completion fence`)
    reports.push({ tools: count, outputBytesPerTool: tools.get('tool-0')!.result.output.length, frames: durations.length, initialMs,
      totalHistory, initialMountedHistory: maxMounted.history, initialDomNodes: maxMounted.dom, maximumDomNodes: maximumDom,
      p95RenderMs: quantile(durations, .95), maxRenderMs: Math.max(...durations), p95FrameGapMs: quantile(gaps, .95), maxFrameGapMs: Math.max(...gaps),
      streamToolResolutions: toolResolutions - resolutionsBeforeStream, virtualHistory: true, actualReactRoot: true, finalChunkVisible: true })
    renderer.clear()
    assert(!host.querySelector('[data-execution-key], [data-execution-spacer]'), 'Clear retained owned timeline rows or spacers')
    assert(host.querySelector('[data-fixture-workflow]') === workflow, 'Timeline clear removed an externally owned workflow surface')
    workflow.remove()
    renderer.render({ ...state, conversationId: `next-${count}` }); await frame()
    assert(host.querySelector('[data-execution-key]'), 'Controller failed to mount the next conversation after clearing')
    if (count === 1000) {
      const screenshots = {
        history: () => { renderer.revealNode('tool-0') },
        tail: () => { renderer.revealNode('turn:live-answer:response:answer'); host.scrollTop = host.scrollHeight; host.dispatchEvent(new Event('scroll')) },
      }
      Object.assign(window, { rendererQaScreenshots: screenshots })
      screenshots.tail(); await frame(); await frame()
    } else renderer.dispose()
    await pause(1)
  }
  return { ok: true, reports, checks, evidence: 'Current source React root in isolated Electron; no installed product process, IPC replay, provider request or model usage.' }
}
;(window as unknown as { qaResult: Promise<unknown> }).qaResult = run()
