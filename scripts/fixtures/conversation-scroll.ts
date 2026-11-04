/** Full workbench fixture. All rendering/navigation code is production source. */
import '../../apps/desktop/renderer/styles.css'
import { mountWorkbench } from '../../apps/desktop/renderer/workbench'
import { initializeTheme } from '../../apps/desktop/renderer/theme'
import { initializeUiPreferences } from '../../apps/desktop/renderer/desktopUiPreferences'
import type { DesktopWorkbenchSnapshot } from '../../apps/desktop/desktopTypes'

const statuses = ['source', 'partial', 'completed', 'failed', 'interrupted', 'running'] as const
const startedAt = Date.now() - 60_000
const clone = <T>(value: T): T => structuredClone(value)
const paragraphs = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}：第 ${i + 1} 段。保留历史中的滚动位置，检查真实工作台切换后的最新任务内容。`).join('\n\n')
const catalog = statuses.map((id, index) => ({ id, title: id === 'source' ? '原任务：正在查看历史' : `滚动验证：${id}`, titleSource: 'generated', workspacePath: '/scroll-qa', createdAt: startedAt, updatedAt: startedAt + index, mode: 'vibe', model: 'offline-fixture', provider: 'openai', turnCount: 3 }))
const snapshots = new Map<string, DesktopWorkbenchSnapshot>()
for (const id of statuses) {
  const runId = `${id}-run`
  const runtimeStatus = id === 'running' ? 'running' : id === 'failed' ? 'error' : 'ready'
  const runStatus = id === 'source' ? 'completed' : id === 'interrupted' ? 'cancelled' : id
  const run = { id: runId, conversationId: id, objective: `会话切换 ${id}`, presentation: 'work', responseMode: 'task', status: runStatus, phase: runStatus, rootStepIds: [], steps: {}, activities: {}, startedAt, updatedAt: startedAt + 1000, ...(id !== 'running' ? { completedAt: startedAt + 1000 } : {}) }
  const inputId = `${id}-input`, reasoningId = `${id}-reasoning`, answerId = `${id}-answer`
  const answer = paragraphs(`${id} 的执行记录`, id === 'source' ? 55 : 80)
  const reasoning = paragraphs('思考记录', 20)
  const turns = [
    { id: inputId, role: 'user', content: `检查 ${id} 任务的最新结果`, timestamp: startedAt, metadata: { workRunId: runId } },
    { id: reasoningId, role: 'assistant', content: '', reasoning, timestamp: startedAt, metadata: { workRunId: runId } },
    { id: answerId, role: 'assistant', content: answer, timestamp: startedAt + 1000, metadata: { workRunId: runId } },
  ]
  const nodes = {
    [`input:${inputId}`]: { key: `input:${inputId}`, kind: 'input', runId, turnId: inputId, content: turns[0]!.content, ordinal: 0, anchorSeq: 1, lastSeq: 1, status: 'completed', settled: true, startedAt, updatedAt: startedAt },
    [`thinking:${reasoningId}`]: { key: `thinking:${reasoningId}`, kind: 'thinking', runId, turnId: reasoningId, content: reasoning, ordinal: 1, anchorSeq: 2, lastSeq: 2, status: 'completed', settled: true, startedAt, updatedAt: startedAt + 200 },
    [`turn:${answerId}:response:answer`]: { key: `turn:${answerId}:response:answer`, kind: 'answer', runId, turnId: answerId, content: answer, ordinal: 2, anchorSeq: 3, lastSeq: 3, status: id === 'running' ? 'running' : 'completed', settled: id !== 'running', startedAt, updatedAt: startedAt + 1000 },
  }
  snapshots.set(id, {
    schemaVersion: 1, product: 'FluxAgent Workbench', platform: 'darwin',
    workspace: { path: '/scroll-qa', name: 'Scroll QA', specified: true },
    runtime: { status: runtimeStatus, configured: true, provider: 'openai', model: 'offline-fixture', mode: 'vibe', approvalPolicy: 'full', capabilityProfile: 'danger-full-access', runState: { phase: id === 'running' ? 'thinking' : 'idle', startedAt, updatedAt: startedAt }, pendingRequests: [] },
    conversation: { id, turns }, conversations: catalog, conversationCatalog: catalog, conversationRuntimes: [],
    work: { schemaVersion: 1, window: { schemaVersion: 1, conversationId: id, events: [], firstSeq: 1, lastSeq: 3 }, projection: { schemaVersion: 1, sessionId: id, threadId: id, generation: 1, revision: 3, lastSeq: 3, activeRunId: runId, nodes, order: Object.keys(nodes) } },
    skills: [], context: { usage: { inputTokens: 1000, outputTokens: 500, totalTokens: 1500 }, contextWindow: 128000, segments: [], compaction: null },
    git: { enabled: false, available: false },
    activity: { execution: { schemaVersion: 1, currentRunId: runId, runs: [run] }, activeTask: null, taskTree: [], runtimeTasks: [], subagents: [], childSessions: [] },
    projects: { schemaVersion: 1, warnings: [], projects: [] }, artifacts: { schemaVersion: 1, artifacts: [] }, plugins: { schemaVersion: 1, installed: [], available: [] },
    draft: { text: '', attachments: [], files: [], pendingPastes: [], capabilities: { items: [] } }, persistence: { status: 'healthy' },
  } as unknown as DesktopWorkbenchSnapshot)
}

let selected = 'source'
let nextSequence = 3
const runtimeListeners = new Set<(event: unknown) => void>()
const account = { configured: true, methods: { email: true, github: false }, user: { id: 'qa', email: 'scroll-qa@example.test', displayName: 'Scroll QA', providers: ['email'], createdAt: startedAt, updatedAt: startedAt }, credits: null }
const browser = { visible: false, tabs: [], activeTabId: null, activity: null }
const computer = { available: false, handoffActive: false, permissions: {}, activity: null }
const bridge = {
  getSnapshot: async () => clone(snapshots.get(selected)!),
  switchConversation: async (id: string) => { if (!snapshots.has(id)) throw new Error(`Unknown fixture ${id}`); selected = id; nextSequence = snapshots.get(id)!.work.projection.lastSeq; return { id, snapshot: clone(snapshots.get(id)!) } },
  onRuntimeEvent: (listener: (event: unknown) => void) => { runtimeListeners.add(listener); return () => runtimeListeners.delete(listener) },
  onBrowserEvent: () => () => {}, onComputerEvent: () => () => {}, onTerminalEvent: () => () => {},
  browserGetState: async () => browser, computerRefresh: async () => computer, computerGetState: async () => computer,
  getLocalAccount: async () => account, getAccount: async () => account, getUserActivity: async () => ({ recordedSince: startedAt, days: {} }),
  setAccountWindowMode: async () => {}, recordDraft: async () => {}, cancelBrowserLogin: async () => {}, cancelGithubLogin: async () => {},
  getFluxBotPreference: async () => ({ workspacePath: '/scroll-qa', enabled: false }),
}
window.fluxAgentDesktop = bridge as unknown as FluxAgentDesktopBridge
initializeTheme()
initializeUiPreferences()
const dispose = mountWorkbench(document.querySelector<HTMLDivElement>('#app')!)

export function measure() {
  const transcript = document.querySelector<HTMLElement>('#transcript')!
  const bounds = transcript.getBoundingClientRect()
  return { selected, scrollTop: transcript.scrollTop, scrollHeight: transcript.scrollHeight, clientHeight: transcript.clientHeight,
    distance: Math.max(0, transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight),
    bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
    title: document.querySelector('#breadcrumb-title')?.textContent, tail: transcript.textContent?.slice(-120),
    documentWidth: document.documentElement.scrollWidth, viewport: innerWidth }
}
export function sidebarButton(id: string) {
  const button = document.querySelector<HTMLButtonElement>(`.conversation[data-conversation-id="${id}"]`)
  if (!button) throw new Error(`No sidebar button ${id}`)
  const rect = button.getBoundingClientRect()
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
}
export function appendStream(text: string) {
  if (selected !== 'running') throw new Error('Stream fixture must be running')
  const snapshot = snapshots.get(selected)!
  const key = `turn:${selected}-answer:response:answer`
  snapshot.conversation.turns.at(-1)!.content += text
  snapshot.work.projection.nodes[key]!.content += text
  snapshot.work.projection.lastSeq = ++nextSequence
  snapshot.work.projection.revision = nextSequence
  const event = { schemaVersion: 1, generation: 1, conversationId: selected, threadId: selected, seq: nextSequence, eventId: `scroll-qa-${nextSequence}`, type: 'stream.delta', at: Date.now(), runId: `${selected}-run`, turnId: `${selected}-answer`, payload: { channel: 'answer', text } }
  runtimeListeners.forEach(listener => listener({ type: 'conversation-event', conversationId: selected, event }))
}
export function replayCurrentSnapshot() { runtimeListeners.forEach(listener => listener({ type: 'snapshot', snapshot: clone(snapshots.get(selected)!) })) }
export function close() { dispose() }
