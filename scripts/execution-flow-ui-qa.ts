import '../apps/desktop/renderer/styles.css'
import { workbenchShellMarkup } from '../apps/desktop/renderer/workbenchShell'
import { createTaskExecutionFlowRenderer, createFallbackLinearMessage } from '@fluxagent/renderer/taskExecutionFlow'
import { setLocalePreference } from '@fluxagent/i18n'

// Preview fidelity: reviews judge Chinese copy; pin the locale instead of
// inheriting whatever navigator.language the review browser reports.
setLocalePreference('zh-CN')
import type { TaskFlowNode, TaskFlowProjectionState } from '@fluxagent/presentation'
import type { WorkRun } from '@kailoongos/contracts/workExecutionTypes'
import type { ToolCall, ToolResult } from '@kailoongos/contracts/agentTypes'

document.documentElement.dataset.theme = new URLSearchParams(location.search).get('theme') || 'dark'
document.documentElement.dataset.cornerStyle = 'rounded'
const app = document.querySelector<HTMLElement>('#app')!
app.innerHTML = workbenchShellMarkup([], [])
app.querySelector('#main-scroll')!.classList.add('conversation-mode')
;(app.querySelector('#welcome-block') as HTMLElement).hidden = true
app.querySelector('#breadcrumb-title')!.textContent = '完善官网定价页'
app.querySelector('#sidebar-profile-name')!.textContent = 'FluxAgent'
app.querySelector('#sidebar-profile-state')!.textContent = '本机工作区'
app.querySelector('#model-name')!.textContent = '项目模型'
app.querySelector('#reasoning-name')!.textContent = '高'
app.querySelector('#approval-name')!.textContent = '自动执行'
app.querySelector('#conversation-list')!.innerHTML = '<section class="workspace-task-group"><div class="workspace-task-group-header"><button class="workspace-task-group-toggle">官网项目</button></div><div class="conversation-row active"><button class="conversation"><span class="conversation-copy"><strong>完善官网定价页</strong></span></button></div></section>'
const now = Date.now()
let run = { id: 'qa-run', conversationId: 'qa-conversation', responseMode: 'task', status: 'running', startedAt: now - 38_000, updatedAt: now, phase: 'thinking', objective: '完善官网定价页' } as WorkRun
const node = (id: string, kind: TaskFlowNode['kind'], content: string, at: number): TaskFlowNode => ({ id, kind, content, runId: run.id, ordinal: at, phase: 'execution', status: 'completed', settled: true, createdAt: now - 38000 + at * 1000, updatedAt: now - 35000 + at * 1000 })
const tools: Record<string, { call: ToolCall; result?: ToolResult }> = {
  read: { call: { id: 'read', name: 'read_file', arguments: { path: 'src/pages/pricing.tsx' } }, result: { toolCallId: 'read', output: '', retrieval: { operation: 'read_file', scope: 'src/pages/pricing.tsx', truncated: false, totalIsExact: true, resources: [{ kind: 'file', path: 'src/pages/pricing.tsx', state: 'read', line: 18, endLine: 27, preview: "export const pricing = { team: 46, annual: 38 }" }] } } },
  readStyle: { call: { id: 'readStyle', name: 'read_file', arguments: { path: 'src/styles/pricing.css' } }, result: { toolCallId: 'readStyle', output: '.pricing-grid { display: grid; }', retrieval: { operation: 'read_file', scope: 'src/styles/pricing.css', truncated: false, totalIsExact: true, resources: [{ kind: 'file', path: 'src/styles/pricing.css', state: 'read', line: 1, endLine: 1 }] } } },
  search: { call: { id: 'search', name: 'search_content', arguments: { query: 'billingCycle', path: 'src' } }, result: { toolCallId: 'search', output: 'src/pages/pricing.tsx:18: const billingCycle = "monthly"' } },
  edit: { call: { id: 'edit', name: 'edit_file', arguments: { path: 'src/pages/pricing.tsx' } }, result: { toolCallId: 'edit', output: '已更新定价说明', changeSummary: { path: 'src/pages/pricing.tsx', operation: 'edit', addedLines: 3, removedLines: 1, before: 'export const teamPlan = {\n  price: 46,\n  note: "团队版"\n};\n', after: 'export const teamPlan = {\n  price: 46,\n  annualPrice: 38,\n  note: "按人每月计费，年付更优惠",\n  billingCycle: "monthly"\n};\n', diffStatus: 'complete' } } },
  check: { call: { id: 'check', name: 'run_command', arguments: { command: 'npm run check:pricing', display_title: '检查定价数据与页面构建' } } },
}
const nodes = [
  node('input', 'input', '补全官网定价页的年付说明，保持现在的页面布局，改完检查一下。', 0),
  node('intro', 'answer', '先核对定价数据和页面结构，确认年付说明应该放在哪里。', 1),
  node('thought1', 'thinking', '检查组件数据与样式入口，定位计费周期字段。', 2),
  node('read', 'tool', 'read_file', 3), node('readStyle', 'tool', 'read_file', 4), node('search', 'tool', 'search_content', 5),
  node('finding', 'answer', '页面已经有月付价格，缺少年付折算和计费说明。我会把它们补在同一个方案里，保留现有布局。', 8),
  node('edit', 'tool', 'edit_file', 10),
  node('progress', 'answer', '年付说明已补齐。现在检查定价字段和页面构建，确认没有影响现有方案。', 12),
  node('thought2', 'thinking', '运行当前项目提供的定价检查。', 13),
  { ...node('check', 'tool', 'run_command', 15), status: 'running' as const, settled: false },
]
const state: TaskFlowProjectionState = { conversationId: 'qa-conversation', source: 'work', revision: 1, activeRunId: run.id, lastSeq: 1, sequenceGaps: [], nodes: Object.fromEntries(nodes.map(n => [n.id, n])), order: nodes.map(n => n.id) }
const renderer = createTaskExecutionFlowRenderer(app.querySelector('#transcript')!, {
  createInput: n => createFallbackLinearMessage(n, 'user'), createAnswer: n => createFallbackLinearMessage(n, 'assistant'),
  resolveTool: n => tools[n.id], resolveRun: () => run,
})
function finish() {
  run = { ...run, status: 'completed', completedAt: Date.now(), updatedAt: Date.now() }
  state.nodes.check = { ...state.nodes.check, status: 'completed', settled: true, updatedAt: now }
  tools.check.result = { toolCallId: 'check', output: 'Pricing checks passed.\nBuild completed.', data: { kind: 'command', command: 'npm run check:pricing', stdout: 'Pricing checks passed.\nBuild completed.', expectedExitCodes: [0], process: { state: 'exited', exitCode: 0 } } }
  state.nodes.final = node('final', 'answer', '已补全年付价格与计费说明，页面布局保持原样。\n\n定价检查和页面构建均通过。可以点击上面的文件查看具体差异。', 20)
  state.order.push('final')
  renderer.render(state)
}
renderer.render(state)
const capturedTools = structuredClone(tools)
const steps = [
  { end: 0, active: '' }, { end: 2, active: 'thought1' }, { end: 3, active: 'read' },
  { end: 4, active: 'readStyle' }, { end: 5, active: 'search' }, { end: 7, active: 'edit' },
  { end: 9, active: 'thought2' }, { end: 10, active: 'check' }, { end: 10, active: '' },
]
let replayTimer: number | undefined
let stepIndex = 0
const controls = document.createElement('div')
controls.className = 'execution-qa-controls'
controls.innerHTML = '<span>执行流回放</span><button type="button" data-action="replay">重播</button><button type="button" data-action="next">下一步</button>'
app.querySelector('.topbar')!.append(controls)
const style = document.createElement('style')
style.textContent = '.execution-qa-controls { display:flex; align-items:center; gap:8px; margin-left:auto; margin-right:76px; color:var(--faint); font-size:11px } .execution-qa-controls button { padding:4px 7px; border:1px solid var(--line); border-radius:5px; background:transparent; color:var(--muted); font:inherit }'
document.head.append(style)
function showStep(index: number) {
  stepIndex = Math.min(index, steps.length - 1)
  const step = steps[stepIndex]
  Object.assign(tools, structuredClone(capturedTools))
  run = { ...run, status: 'running', phase: 'thinking', completedAt: undefined }
  const visible = nodes.slice(0, step.end + 1).map(node => ({ ...node, status: node.id === step.active ? 'running' as const : 'completed' as const, settled: node.id !== step.active }))
  state.nodes = Object.fromEntries(visible.map(node => [node.id, node]))
  state.order = visible.map(node => node.id)
  state.activeRunId = run.id
  if (step.active && tools[step.active]) tools[step.active].result = undefined
  if (stepIndex === steps.length - 1) finish()
  else renderer.render(state)
}
function replay() {
  window.clearInterval(replayTimer)
  renderer.clear()
  run.startedAt = Date.now()
  showStep(0)
  replayTimer = window.setInterval(() => {
    showStep(stepIndex + 1)
    if (stepIndex === steps.length - 1) window.clearInterval(replayTimer)
  }, 2400)
}
controls.querySelector('[data-action="replay"]')!.addEventListener('click', replay)
controls.querySelector('[data-action="next"]')!.addEventListener('click', () => { window.clearInterval(replayTimer); showStep(stepIndex + 1) })
if (!new URLSearchParams(location.search).has('state')) replay()
if (new URLSearchParams(location.search).get('state') === 'completed') finish()
Object.assign(window, { executionFlowQa: { finish, renderer, state } })
