import '../../apps/desktop/renderer/styles.css'
import { workbenchShellMarkup } from '../../apps/desktop/renderer/workbenchShell'
import { createTaskExecutionFlowRenderer, createFallbackLinearMessage } from '../../apps/desktop/renderer/executionFlow'
import { setLocalePreference } from '@fluxagent/i18n'
import type { TaskFlowNode, TaskFlowProjectionState, WorkRun } from '@fluxos/presentation'

setLocalePreference('zh-CN')
document.documentElement.dataset.theme = 'light'
document.documentElement.dataset.cornerStyle = 'rounded'
const app = document.querySelector<HTMLElement>('#app')!
app.innerHTML = workbenchShellMarkup([])
app.querySelector('#main-scroll')!.classList.add('conversation-mode')
;(app.querySelector('#welcome-block') as HTMLElement).hidden = true
;(app.querySelector('#home-task-starters') as HTMLElement).hidden = true
app.querySelector('#breadcrumb-title')!.textContent = '检查思考区滚动渐隐'
app.querySelector('#sidebar-profile-name')!.textContent = 'FluxAgent'
app.querySelector('#sidebar-profile-state')!.textContent = '独立界面验收'
app.querySelector('#model-name')!.textContent = '项目模型'
app.querySelector('#reasoning-name')!.textContent = '高'
app.querySelector('#approval-name')!.textContent = '自动执行'
app.querySelector('#conversation-list')!.innerHTML = '<div class="conversation-row active"><button class="conversation"><span class="conversation-copy"><strong>检查思考区滚动渐隐</strong></span></button></div>'
const now = Date.now()
let run = { id: 'fade-run', conversationId: 'fade-conversation', responseMode: 'task', status: 'completed', startedAt: now - 20_000,
  completedAt: now, updatedAt: now, phase: 'thinking', objective: '检查思考区滚动渐隐' } as WorkRun
const node = (id: string, kind: TaskFlowNode['kind'], content: string): TaskFlowNode => ({ id, kind, content, runId: run.id,
  ordinal: kind === 'input' ? 0 : 1, phase: 'execution', status: 'completed', settled: true, createdAt: now - 20_000, updatedAt: now })
const longText = Array.from({ length: 24 }, (_, i) => `${i + 1}. 检查当前思考过程的滚动位置、内容更新和窗口尺寸。只有滚动区域之外还有内容时，对应边缘才逐渐淡出，保持中间文字清楚可读。`).join('\n\n')
let current = node('thought', 'thinking', longText)
let revision = 0
const input = node('input', 'input', '检查长思考内容上下边缘的渐隐，并验证滚动和更新后保持正确。')
const renderer = createTaskExecutionFlowRenderer(app.querySelector('#transcript')!, {
  createInput: n => createFallbackLinearMessage(n, 'user'), createAnswer: n => createFallbackLinearMessage(n, 'assistant'),
  resolveTool: () => { throw new Error('Reasoning QA does not execute tools') }, resolveRun: () => run,
})
function render() {
  const state: TaskFlowProjectionState = { conversationId: run.conversationId, source: 'work', revision: ++revision,
    activeRunId: current.settled ? undefined : run.id, lastSeq: revision, sequenceGaps: [], order: [input.id, current.id], nodes: { [input.id]: input, [current.id]: current } }
  renderer.render(state)
}
function setContent(content: string, streaming = false) {
  current = { ...current, content, status: streaming ? 'running' : 'completed', settled: !streaming, updatedAt: Date.now() }
  run = { ...run, status: streaming ? 'running' : 'completed', completedAt: streaming ? undefined : Date.now(), updatedAt: Date.now() }
  render()
}
Object.assign(window, { reasoningFadeQa: {
  setContent, longText,
  append() { setContent(current.content + '\n\n新增思考内容：继续检查流式输出、滚动跟随与手动浏览的关系。'.repeat(4), true) },
  scene(kind: string) {
    setContent(kind === 'short' ? '这一段内容很短，完整显示，无需渐隐。' : kind === 'resize'
      ? '检查窗口宽度改变时，思考区会重新计算内容是否溢出。内容完整显示时不添加边缘渐隐，内容超出时根据当前位置显示。'.repeat(7) : longText)
  },
  theme(value: string) { document.documentElement.dataset.theme = value },
  clear() { renderer.clear() },
} })
render()
