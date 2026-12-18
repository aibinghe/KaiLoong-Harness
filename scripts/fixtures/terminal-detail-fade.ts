import '../../apps/desktop/renderer/styles.css'
import { workbenchShellMarkup } from '../../apps/desktop/renderer/workbenchShell'
import { createToolResultView, restoreToolResultViewState } from '@fluxagent/renderer/toolResultView'
import { createTaskExecutionFlowRenderer } from '@fluxagent/renderer/taskExecutionFlow'
import { setLocalePreference } from '@fluxagent/i18n'
import type { TaskFlowNode, TaskFlowProjectionState } from '@fluxagent/presentation'
import type { ToolCall, ToolResult } from '@kailoongos/contracts/agentTypes'
import type { WorkRun } from '@kailoongos/contracts/workExecutionTypes'

setLocalePreference('zh-CN')
document.documentElement.dataset.theme = 'light'
document.documentElement.dataset.cornerStyle = 'rounded'
const app = document.querySelector<HTMLElement>('#app')!
app.innerHTML = workbenchShellMarkup([], [])
app.querySelector('#main-scroll')!.classList.add('conversation-mode')
;(app.querySelector('#welcome-block') as HTMLElement).hidden = true
app.querySelector('#breadcrumb-title')!.textContent = '检查终端详情滚动渐隐'
app.querySelector('#sidebar-profile-name')!.textContent = 'FluxAgent'
app.querySelector('#sidebar-profile-state')!.textContent = '独立界面验收'
app.querySelector('#model-name')!.textContent = '项目模型'
app.querySelector('#reasoning-name')!.textContent = '高'
app.querySelector('#approval-name')!.textContent = '自动执行'
app.querySelector('#conversation-list')!.innerHTML = '<div class="conversation-row active"><button class="conversation"><span class="conversation-copy"><strong>检查终端详情滚动渐隐</strong></span></button></div>'
const transcript = app.querySelector<HTMLElement>('#transcript')!
const heading = document.createElement('p')
heading.textContent = '终端详情 · 固定高度与完整命令输出'
const host = document.createElement('div')
host.className = 'execution-tool-content'
host.id = 'terminal-detail-fixture'
transcript.append(heading, host)
const longCommand = 'npm run check:pricing -- --include src/pages/pricing.tsx\n  --report reports/terminal-detail-validation.json'
const longOutput = Array.from({ length: 48 }, (_, index) => `${String(index + 1).padStart(2, '0')}. 检查终端输出：命令、标准输出和错误输出共用一个固定高度的滚动区域，边缘只在还有内容时渐隐。`).join('\n')
const wrappingLine = `完整长路径：/workspace/reports/${'terminal-detail-'.repeat(22)}result.json`
let command = longCommand
let stdout = `${longOutput}\n${wrappingLine}\n标准输出末尾标记`
let running = false
let appendCount = 0
let stageCount = 0
let revision = 0
let stageRenderer: ReturnType<typeof createTaskExecutionFlowRenderer> | undefined
const call = (): ToolCall => ({ id: 'terminal-detail-command', name: 'run_command', arguments: { command } })
const result = (): ToolResult => ({ toolCallId: 'terminal-detail-command', name: 'run_command', output: stdout,
  data: { kind: 'command', command, stdout, stderr: command === longCommand ? '错误输出末尾标记：用于确认标准错误内容仍可完整浏览。' : '',
    expectedExitCodes: [0], process: running ? { state: 'running' } : { state: 'exited', exitCode: 0 } } })
function render(preserve = true) {
  if (stageRenderer) {
    const nodes = Array.from({ length: stageCount }, (_, index): TaskFlowNode => ({
      id: `stage-command-${index}`, kind: 'tool', content: 'run_command', runId: 'terminal-stage-run', ordinal: index,
      phase: 'execution', status: index === 0 && running ? 'running' : 'completed', settled: index !== 0 || !running,
      createdAt: 1_800_000_000_000 + index, updatedAt: 1_800_000_000_000 + ++revision,
    }))
    const state: TaskFlowProjectionState = { conversationId: 'terminal-stage-conversation', source: 'work', revision,
      lastSeq: revision, activeRunId: running ? 'terminal-stage-run' : undefined, sequenceGaps: [],
      order: nodes.map(node => node.id), nodes: Object.fromEntries(nodes.map(node => [node.id, node])) }
    stageRenderer.render(state)
    return
  }
  const previous = host.firstElementChild as HTMLElement | null
  const next = createToolResultView(call(), result(), {
    renderMarkdown: (element, text) => { element.textContent = text }, renderDiffPreview: () => {}, status: running ? 'running' : 'completed',
  })
  const focus = preserve && previous ? restoreToolResultViewState(previous, next) : undefined
  host.replaceChildren(next)
  focus?.focus({ preventScroll: true })
}
Object.assign(window, { terminalDetailFadeQa: {
  theme(value: string) { document.documentElement.dataset.theme = value },
  scene(kind: string) {
    stageRenderer?.clear()
    stageRenderer = undefined
    running = false
    command = kind === 'short' ? 'printf "检查完成\\n"' : longCommand
    stdout = kind === 'short' ? '检查完成。' : `${longOutput}\n${wrappingLine}\n标准输出末尾标记`
    render(false)
  },
  stage(count = 1) {
    stageRenderer?.clear()
    host.replaceChildren()
    stageCount = count
    command = longCommand
    stdout = `${longOutput}\n${wrappingLine}\n标准输出末尾标记`
    running = false
    const run = { id: 'terminal-stage-run', conversationId: 'terminal-stage-conversation', responseMode: 'task', status: 'running',
      startedAt: 1_800_000_000_000, updatedAt: 1_800_000_000_001, phase: 'executing', objective: '检查终端详情渐隐' } as WorkRun
    stageRenderer = createTaskExecutionFlowRenderer(host, {
      createInput: () => null, createAnswer: () => null, resolveRun: () => run,
      resolveTool: node => node.id === 'stage-command-0' ? { call: call(), result: result() } : {
        call: { id: node.id, name: 'run_command', arguments: { command: 'printf "第二条命令\\n"', display_title: '第二条命令' } },
        result: { toolCallId: node.id, name: 'run_command', output: '第二条命令输出', data: { kind: 'command', command: 'printf "第二条命令\\n"',
          stdout: '第二条命令输出', expectedExitCodes: [0], process: { state: 'exited', exitCode: 0 } } },
      },
    })
    render(false)
    host.querySelector<HTMLButtonElement>('.execution-stage[data-family="execute"] > .execution-stage-trigger')!.click()
    const first = host.querySelector<HTMLDetailsElement>('.execution-command-entry')
    if (first) first.open = true
  },
  append() {
    running = true
    stdout += `\n${++appendCount}. 新增终端输出：继续验证固定高度、底部跟随与手动阅读位置。`.repeat(8)
    render()
  },
  clear() { stageRenderer?.clear(); stageRenderer = undefined; host.replaceChildren() },
} })
render(false)
