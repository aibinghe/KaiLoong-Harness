import { formatNumber, getLocale, setLocalePreference, t, type Locale } from '@fluxagent/i18n'
import type { AgentTurn, ToolCall, ToolResult } from '@kailoongos/contracts/agentTypes'
import type { TaskFlowNode, TaskFlowProjectionState } from '@fluxagent/presentation'
import type { WorkRun } from '@kailoongos/contracts/workExecutionTypes'
import { createTaskExecutionFlowRenderer } from '../../packages/renderer/src/taskExecutionFlow'

const node = (id: string, kind: TaskFlowNode['kind'], overrides: Partial<TaskFlowNode> = {}): TaskFlowNode => ({
  id, kind, runId: 'run', ordinal: 1, phase: kind === 'thinking' ? 'reasoning' : 'execution', content: '',
  status: 'completed', settled: true, createdAt: 1_000, updatedAt: 3_000, ...overrides,
})

export async function runExecutionFlowI18nChecks() {
  const checks: string[] = [], failures: string[] = [], locales: Array<{ locale: Locale; stage: string; range: string; waiting: string }> = []
  const observations: Array<{ locale: Locale; earlierThought: string | null; obsoleteStageFailure: string | null; stageStatus: string | undefined }> = []
  let locale: Locale = 'en'
  const assert = (condition: unknown, message: string) => (condition ? checks : failures).push(`${locale}: ${message}`)
  for (locale of ['en', 'zh-CN'] as const) {
    setLocalePreference(locale)
    assert(getLocale() === locale, 'source locale selection')
    const host = document.createElement('main')
    document.body.append(host)
    const tools = new Map<string, { call: ToolCall; result?: ToolResult }>()
    const turns = new Map<string, AgentTurn>()
    let state: TaskFlowProjectionState = { conversationId: `locale-${locale}`, source: 'work', revision: 0, lastSeq: 0,
      activeRunId: 'run', nodes: {}, order: [], sequenceGaps: [] }
    const renderer = createTaskExecutionFlowRenderer(host, { createInput: () => null, createAnswer: () => null,
      resolveTool: item => tools.get(item.id)!, resolveTurn: id => turns.get(id) })
    const render = (nodes: TaskFlowNode[]) => {
      state = { ...state, revision: state.revision + 1, nodes: Object.fromEntries(nodes.map(item => [item.id, item])), order: nodes.map(item => item.id) }
      renderer.render(state)
    }
    const addTool = (id: string, name: string, overrides: Partial<TaskFlowNode> = {}) => {
      tools.set(id, { call: { id, name, arguments: { path: `${id}.ts`, command: 'printf fixture' } } })
      return node(id, 'tool', { content: name, toolName: name, ...overrides })
    }
    const files = Array.from({ length: 50 }, (_, index) => addTool(`file-${index}`, 'read_file'))
    const exploration = [...files, addTool('directory', 'list_directory'), addTool('search', 'search_files'), addTool('page', 'web_fetch')]
    const thought = node('thought', 'thinking', { content: 'Reasoning payload', status: 'paused', settled: false })
    const commands = [addTool('command-a', 'run_command'), addTool('command-b', 'run_command')]
    render([...exploration, thought, ...commands])
    const stage = host.querySelector<HTMLElement>('[data-execution-key="work:file-0"]')!
    const stageTrigger = stage.querySelector<HTMLButtonElement>('.execution-stage-trigger')!
    const summary = [t('executionFlow.count.files', { count: formatNumber(50) }),
      t('executionFlow.count.directory', { count: formatNumber(1) }), t('executionFlow.count.search', { count: formatNumber(1) }),
      t('executionFlow.count.page', { count: formatNumber(1) })].join(t('executionFlow.count.separator'))
    assert(stage.querySelector('.execution-stage-kind')?.textContent === t('executionFlow.stage.explore'), 'exploration heading follows locale')
    assert(stage.querySelector('.execution-stage-kind')?.textContent === (locale === 'en' ? 'Search' : '搜索'), 'exploration heading resolves a real catalog message')
    assert(stage.querySelector('.execution-stage-summary')?.textContent === summary, 'stage counts use translated singular/plural resources')
    assert(host.querySelector('[data-execution-key="work:command-a"] .execution-stage-kind')?.textContent === t('executionFlow.stage.execute'), 'terminal heading follows locale')
    assert(host.querySelector('[data-execution-key="work:command-a"] .execution-stage-summary')?.textContent === t('executionFlow.count.commands', { count: formatNumber(2) }), 'command count follows locale')
    const earlierThought = host.querySelector('.execution-thought-label')?.textContent ?? null
    assert(earlierThought === t('taskFlow.thinkingSeconds', { seconds: formatNumber(2) }), 'earlier reasoning settles when later commands begin')
    stageTrigger.click()
    const navigation = stage.querySelector<HTMLElement>('.execution-stage-pages')!
    const previous = navigation.querySelector<HTMLButtonElement>('button:first-child')!
    const next = navigation.querySelector<HTMLButtonElement>('button:last-child')!
    assert(navigation.getAttribute('aria-label') === t('executionFlow.pagination.label'), 'pagination accessible label follows locale')
    assert(previous.textContent === t('executionFlow.pagination.previous') && next.textContent === t('executionFlow.pagination.next'), 'pagination controls follow locale')
    const range = t('executionFlow.pagination.range', { start: formatNumber(34), end: formatNumber(53), total: formatNumber(53) })
    assert(navigation.querySelector('.execution-stage-range')?.textContent === range, 'pagination range uses locale-aware numbers')
    assert(!host.textContent?.includes('executionFlow.'), 'stage, thinking and paging labels resolve catalog messages')
    assert(stage.querySelectorAll('.execution-stage-entry').length === 20, 'localized newest page remains bounded')
    previous.focus(); previous.click()
    assert(document.activeElement === previous && navigation === stage.querySelector('.execution-stage-pages'), 'localized page navigation preserves focus and controls')
    assert(stage.querySelectorAll('.execution-stage-entry').length === 20, 'earlier page remains bounded')
    stageTrigger.click()
    await new Promise(resolve => setTimeout(resolve, 240))
    assert(stage.querySelectorAll('.execution-stage-entry').length === 0, 'closing localized disclosure releases hidden operations')
    render([...exploration.map((item, index) => index ? item : { ...item, status: 'failed' as const }), thought, ...commands])
    observations.push({ locale, earlierThought, obsoleteStageFailure: stage.querySelector('.execution-operation-state')?.textContent ?? null, stageStatus: stage.dataset.status })
    assert(stage.dataset.status === 'attention' && stage.querySelector('.execution-stage-kind')?.textContent === t('executionFlow.stage.explore'), 'failed stage retains its attention state and localized heading')
    assert(!stage.textContent?.includes('executionFlow.'), 'stage failure counts resolve catalog messages')
    render([thought])
    assert(host.querySelector('.execution-thought-label')?.textContent === t('executionFlow.thinking.paused'), 'paused tail thinking follows locale')
    const completedThought = { ...thought, status: 'completed' as const, settled: true }
    render([completedThought])
    assert(host.querySelector('.execution-thought-label')?.textContent === t('taskFlow.thinkingSeconds', { seconds: formatNumber(2) }), 'completed thinking duration follows locale')
    const historyThought = { ...completedThought, turnId: 'history-thought', createdAt: 1_792_975_397_038, updatedAt: 1_792_975_397_038 }
    turns.set('history-thought', { id: 'history-thought', role: 'assistant', content: '', timestamp: historyThought.createdAt, metadata: { duration: 2_984 } })
    render([historyThought])
    const unknownThought = host.querySelector('.execution-thought')
    assert(host.querySelector('.execution-thought-label')?.textContent === (locale === 'en' ? 'Thought' : '已思考'), 'history without recorded timing shows a completed label without fabricated seconds')
    for (const durationMs of [0, 250, 12_000]) {
      turns.set('history-thought', { id: 'history-thought', role: 'assistant', content: '', timestamp: historyThought.createdAt,
        metadata: { thinking: { content: 'Reasoning payload', durationMs } } })
      render([historyThought])
      assert(host.querySelector('.execution-thought-label')?.textContent === t('taskFlow.thinkingSeconds', { seconds: formatNumber(durationMs < 1_000 ? 1 : 12) }), `recorded ${durationMs}ms thinking duration follows locale when metadata arrives late`)
      assert(host.querySelector('.execution-thought') === unknownThought, 'late recorded thinking timing preserves its message row')
    }
    render([{ ...thought, status: 'running', settled: false }])
    assert(host.querySelector('.execution-thought-label')?.textContent === t('taskRun.phase.thinking'), 'active thinking follows locale')
    render([node('approval', 'approval', { status: 'waiting', settled: false })])
    assert(host.querySelector('.execution-runtime')?.textContent === t('executionFlow.approval.waiting'), 'approval request follows locale')
    render([node('approval', 'approval')])
    assert(host.querySelector('.execution-runtime')?.textContent === t('executionFlow.approval.handled'), 'settled approval follows locale')
    assert(!host.textContent?.includes('executionFlow.'), 'visible labels contain no unresolved catalog keys')
    renderer.clear(); host.remove()

    const waitingHost = document.createElement('section')
    document.body.append(waitingHost)
    const run = { id: 'run', status: 'running', responseMode: 'task', startedAt: 1_000, updatedAt: 3_000 } as WorkRun
    const waiting = createTaskExecutionFlowRenderer(waitingHost, { createInput: () => null, createAnswer: () => null,
      resolveTool: () => { throw new Error('Phase has no tool') }, resolveRun: () => run })
    const phase = node('phase:run', 'phase', { content: 'planning', status: 'running', settled: false })
    waiting.render({ ...state, nodes: { [phase.id]: phase }, order: [phase.id] })
    const waitingText = waitingHost.querySelector('.execution-wait')?.textContent || ''
    assert(waitingText === t('taskRun.phase.thinking'), 'waiting phase follows locale without kernel Chinese text')
    locales.push({ locale, stage: summary, range, waiting: waitingText })
    waiting.clear(); waitingHost.remove()
  }
  return { checks, failures, locales, observations }
}
