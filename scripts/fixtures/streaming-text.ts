import { createFallbackLinearMessage, createTaskExecutionFlowRenderer } from '@fluxagent/renderer/taskExecutionFlow'
import { disposeRichContent, renderMarkdown } from '@fluxagent/renderer/richContent'
import { setLocalePreference } from '@fluxagent/i18n'
import type { TaskFlowNode, TaskFlowProjectionState } from '@fluxagent/presentation'
import type { WorkRun } from '@kailoongos/contracts/workExecutionTypes'

function assert(value: unknown, message: string): asserts value { if (!value) throw new Error(message) }
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
const paint = async () => { await frame(); await frame() }
const firstText = (root: Node): Text => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const node = walker.nextNode()
  assert(node instanceof Text, 'Expected rendered text')
  return node
}
function assertStaticText(root: HTMLElement) {
  assert(!root.getAnimations({ subtree: true }).some(animation => (animation.effect as KeyframeEffect)?.getKeyframes().some(keyframe =>
    typeof keyframe.filter === 'string' && keyframe.filter.includes('blur('))), 'Streaming text started a per-character blur animation')
  for (const element of root.querySelectorAll<HTMLElement>('p, strong, em, code')) {
    const style = getComputedStyle(element)
    assert(style.filter === 'none' && Number(style.opacity) === 1, 'Received text is temporarily blurred or hidden')
  }
}
function select(text: Text, backward: boolean) {
  const selection = getSelection()!
  selection.removeAllRanges()
  const end = Math.min(8, text.length), start = Math.min(2, end)
  selection.setBaseAndExtent(text, backward ? end : start, text, backward ? start : end)
  const expected = selection.toString(), anchor = selection.anchorOffset, focus = selection.focusOffset
  return () => assert(selection.toString() === expected && selection.anchorNode === text && selection.focusNode === text
    && selection.anchorOffset === anchor && selection.focusOffset === focus, 'Streaming changed selection text, direction or endpoints')
}

async function run() {
  setLocalePreference('zh-CN')
  const host = document.querySelector<HTMLElement>('#transcript')!
  host.classList.add('conversation-mode')
  const checks: string[] = [], records: unknown[] = []
  for (const theme of ['light', 'dark']) {
    document.documentElement.dataset.theme = theme
    const prose = document.createElement('div'); prose.className = 'message-content'; host.append(prose)
    const prefix = '已确认的历史文字保持清晰与稳定。'
    renderMarkdown(prose, prefix + '\n\n正在接收', true)
    const paragraph = prose.querySelector('p')!, text = firstText(paragraph)
    for (const backward of [false, true]) {
      const preserved = select(text, backward)
      let received = prefix + '\n\n正在接收'
      for (const delta of ['中文', '与👩', '🏽‍💻、e', '\u0301组合文字。']) {
        received += delta
        renderMarkdown(prose, received, true)
        assert(prose.querySelector('p') === paragraph && firstText(paragraph) === text, 'Append replaced a completed paragraph or its text node')
        preserved(); assertStaticText(prose)
      }
      const final = received + '\n\n最后一片段必须立即可见。'
      renderMarkdown(prose, final, true)
      assert(prose.textContent?.includes('最后一片段必须立即可见。'), 'The last chunk waited for another event')
      renderMarkdown(prose, final, false)
      preserved(); assertStaticText(prose)
      assert(prose.textContent?.includes('👩🏽‍💻、e\u0301组合文字。'), 'Chunk boundaries lost emoji or combining characters')
      records.push({ theme, backward, stableParagraph: true, stableTextNode: true, finalChunkVisible: true, text: prose.textContent })
    }
    getSelection()?.removeAllRanges()
    renderMarkdown(prose, '前缀段落。\n\n未闭合**强调', true)
    renderMarkdown(prose, '前缀段落。\n\n未闭合**强调结束**，继续。', true)
    assert(prose.querySelector('strong')?.textContent === '强调结束', 'Closing an inline delimiter broke Markdown')
    assertStaticText(prose)
    disposeRichContent(prose); await Promise.resolve(); prose.remove()
    checks.push(`${theme}: immediate text, grapheme fidelity, stable paragraph/text nodes, forward/backward selection and final chunk`)
  }

  let run = { id: 'streaming-run', conversationId: 'streaming-react', responseMode: 'chat', status: 'running', phase: 'executing', objective: 'React streaming QA', startedAt: Date.now(), updatedAt: Date.now() } as WorkRun
  const at = Date.now()
  const node = (id: string, kind: TaskFlowNode['kind'], content: string): TaskFlowNode => ({ id, kind, runId: run.id, turnId: id,
    ordinal: 1, phase: kind === 'thinking' ? 'reasoning' : 'execution', content, status: 'running', settled: false, createdAt: at, updatedAt: at })
  let thought = node('thinking', 'thinking', '第一段推理保持稳定。\n\n正在检查调用链。'), answer = node('answer', 'answer', '稳定回答前缀。\n\n正在生成回答。')
  const state: TaskFlowProjectionState = { conversationId: run.conversationId, source: 'work', revision: 1, lastSeq: 1,
    activeRunId: run.id, order: ['thinking', 'answer'], nodes: { thinking: thought, answer }, sequenceGaps: [] }
  const renderer = createTaskExecutionFlowRenderer(host, {
    createInput: value => createFallbackLinearMessage(value, 'user'), createAnswer: value => createFallbackLinearMessage(value, 'assistant'),
    updateAnswer: (element, value) => { renderMarkdown(element.querySelector<HTMLElement>('.message-content')!, value.content, !value.settled); return true },
    resolveTool: () => { throw new Error('This fixture has no tools') }, resolveRun: () => run,
  })
  const render = () => { state.nodes = { thinking: thought, answer }; state.revision++; state.lastSeq++; renderer.render(state) }
  render(); await paint()
  assert(host.querySelector('[data-execution-react-root]'), 'Timeline has no actual React root')
  const reasoning = host.querySelector<HTMLElement>('.execution-thought')!, trigger = reasoning.querySelector<HTMLButtonElement>('.execution-thought-trigger')!
  const body = reasoning.querySelector<HTMLElement>('.execution-thought-body')!
  assert(trigger.getAttribute('aria-expanded') === 'false' && body.childNodes.length === 0, 'Collapsed reasoning mounted its body')
  thought = { ...thought, content: thought.content + ' 隐藏时已接收的新推理。' }; render()
  assert(body.childNodes.length === 0, 'A hidden reasoning delta mounted content')
  trigger.click(); await paint()
  assert(body.textContent?.includes('隐藏时已接收的新推理。'), 'Opening reasoning lost its received chunks')
  const thoughtParagraph = body.querySelector('p')!, thoughtText = firstText(thoughtParagraph), preservedThought = select(thoughtText, true)
  thought = { ...thought, content: thought.content + ' 展开后的最后片段。' }; render(); await paint()
  assert(body.querySelector('p') === thoughtParagraph && firstText(thoughtParagraph) === thoughtText, 'An open reasoning delta replaced its stable text node')
  preservedThought(); assertStaticText(body)
  getSelection()?.removeAllRanges()
  trigger.click(); await new Promise(resolve => setTimeout(resolve, 260)); await paint()
  assert(body.childNodes.length === 0, 'Closing reasoning retained body or rendering work')
  trigger.click(); await paint()
  assert(body.textContent?.includes('展开后的最后片段。'), 'Reopening reasoning lost the final content')
  checks.push('React timeline reasoning remains lazy while collapsed, preserves selected text while open and releases/reconstructs its body')

  const answerRoot = host.querySelector<HTMLElement>('[data-task-flow-node-id="answer"]')!, answerBody = answerRoot.querySelector<HTMLElement>('.message-content')!
  const answerParagraph = answerBody.querySelector('p')!, answerText = firstText(answerParagraph), preservedAnswer = select(answerText, false)
  answer = { ...answer, content: answer.content + '\n\nFINAL_CHUNK_WITHOUT_FOLLOWUP', updatedAt: at + 1000 }; render()
  assert(answerBody.textContent?.includes('FINAL_CHUNK_WITHOUT_FOLLOWUP'), 'Timeline did not paint the final received chunk')
  run = { ...run, status: 'completed', completedAt: at + 2000 }
  thought = { ...thought, status: 'completed', settled: true }; answer = { ...answer, status: 'completed', settled: true }; render(); await paint()
  assert(host.querySelector('[data-task-flow-node-id="answer"]') === answerRoot && firstText(answerParagraph) === answerText, 'Settlement remounted the answer or stable text node')
  preservedAnswer(); assertStaticText(answerBody)
  checks.push('Last timeline chunk is immediately visible and settlement preserves the answer shell, prefix text node and active selection')
  getSelection()?.removeAllRanges()
  renderer.clear()
  assert(!host.querySelector('[data-execution-key]'), 'Clearing the conversation retained React rows')
  render(); await paint()
  assert(host.textContent?.includes('FINAL_CHUNK_WITHOUT_FOLLOWUP'), 'History replay lost the last settled chunk')
  checks.push('Clear releases owned rows and settled history replays without a reveal animation')
  records.push({ reasoningText: body.textContent, finalText: host.textContent })
  return { ok: true, actualReactRoot: true, checks, records, retiredCharacterAnimation: false }
}

;(window as unknown as { qaResult: Promise<unknown> }).qaResult = run()
