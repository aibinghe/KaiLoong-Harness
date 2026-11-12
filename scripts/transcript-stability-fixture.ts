/** Production workbench, isolated deterministic bridge; no user files or model calls. */
import '../apps/desktop/renderer/styles.css'
import { mountWorkbench } from '../apps/desktop/renderer/workbench'
import { initializeTheme, setThemePreference } from '../apps/desktop/renderer/theme'
import { applyAccentPreference, type AccentPreference } from '../apps/desktop/renderer/accent'
import { initializeUiPreferences } from '../apps/desktop/renderer/desktopUiPreferences'
import type { DesktopWorkbenchSnapshot } from '../apps/desktop/desktopTypes'

type FixtureTurn = DesktopWorkbenchSnapshot['conversation']['turns'][number]
type FixtureNode = DesktopWorkbenchSnapshot['work']['projection']['nodes'][string]
type FixtureRun = DesktopWorkbenchSnapshot['activity']['execution']['runs'][number]
type FixtureRunState = DesktopWorkbenchSnapshot['runtime']['runState']

const clone = <T>(value: T): T => structuredClone(value)
const workspaceFiles = new Map<string, string>()
const startedAt = Date.now() - 60_000
let serial = 0, sequence = 20, generation = 1, submissionSerial = 0, rewriteSerial = 0
let submittedInputId = ''
let responseMode: 'task' | 'chat' = 'task'
let snapshot: DesktopWorkbenchSnapshot
const scopeSnapshots = new Map<string, DesktopWorkbenchSnapshot>()
let pendingSubmit: { prompt: string; inputId: string; resolve: (value: unknown) => void; reject: (reason: Error) => void } | undefined
let pendingSubmitAck: ((value: unknown) => void) | undefined
type PendingRewrite = { id: number; conversationId: string; turnId: string; prompt: string; resolve: (value: unknown) => void; reject: (error: Error) => void }
let pendingRewrite: PendingRewrite | undefined
const rewriteRequests = new Map<number, PendingRewrite>()
let thinkingTimingSources: unknown[] = []
const listeners = new Set<(event: unknown) => void>()
const paragraphs = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}：第 ${i + 1} 段。用户向上阅读时，输出和状态更新应保留当前位置。`).join('\n\n')
function buildSnapshot(id: string, count: number, mode: 'task' | 'chat' = 'task'): DesktopWorkbenchSnapshot {
  const turns: unknown[] = [], nodes: Record<string, unknown> = {}, runs: unknown[] = []
  for (let i = 0; i < count; i++) {
    const inputId = `user-${i}`, answerId = `answer-${i}`, runId = `run-${i}`
    const at = startedAt + i * 1000
    const input = { id: inputId, role: 'user', content: `消息稳定性检查 ${i + 1}`, timestamp: at, metadata: { workRunId: runId } }
    const answer = { id: answerId, role: 'assistant', content: paragraphs(`历史回答 ${i + 1}`, 8), timestamp: at + 500, metadata: { workRunId: runId } }
    turns.push(input, answer)
    runs.push({ id: runId, conversationId: id, objective: input.content, presentation: 'work', responseMode: mode, status: 'completed', phase: 'completed', rootStepIds: [], steps: {}, activities: {}, startedAt: at, completedAt: at + 500, updatedAt: at + 500 })
    for (const [kind, turn] of [['input', input], ['answer', answer]] as const) {
      const key = kind === 'input' ? `input:${turn.id}` : `turn:${turn.id}:response:answer`
      nodes[key] = { key, kind, runId, turnId: turn.id, content: turn.content, ordinal: Object.keys(nodes).length, anchorSeq: Object.keys(nodes).length + 1, lastSeq: sequence, status: 'completed', settled: true, startedAt: turn.timestamp, updatedAt: turn.timestamp }
    }
  }
  const catalog = [{ id, title: '消息位置稳定性验收', titleSource: 'generated', workspacePath: '/transcript-qa', createdAt: startedAt, updatedAt: startedAt, mode: 'vibe', model: 'offline-fixture', provider: 'openai', turnCount: turns.length }]
  return {
    schemaVersion: 1, product: 'FluxAgent Workbench', platform: 'darwin', workspace: { path: '/transcript-qa', name: 'Transcript QA', specified: true },
    runtime: { status: 'ready', configured: true, provider: 'openai', model: 'offline-fixture', mode: 'vibe', approvalPolicy: 'full', capabilityProfile: 'danger-full-access', runState: { phase: 'idle', updatedAt: startedAt }, pendingRequests: [] },
    conversation: { id, turns }, conversations: catalog, conversationCatalog: catalog, conversationRuntimes: [],
    work: { schemaVersion: 1, window: { schemaVersion: 1, conversationId: id, events: [], firstSeq: 1, lastSeq: sequence }, projection: { schemaVersion: 1, sessionId: id, threadId: id, generation, revision: sequence, lastSeq: sequence, nodes, order: Object.keys(nodes) } },
    skills: [], context: { usage: { inputTokens: 1000, outputTokens: 500, totalTokens: 1500 }, contextWindow: 128000, segments: [], compaction: null }, git: { enabled: false, available: false },
    activity: { execution: { schemaVersion: 1, currentRunId: null, runs }, activeTask: null, taskTree: [], runtimeTasks: [], subagents: [], childSessions: [] }, projects: { schemaVersion: 1, warnings: [], projects: [] }, artifacts: { schemaVersion: 1, artifacts: [] }, plugins: { schemaVersion: 1, installed: [], available: [] }, draft: { text: '', attachments: [], files: [], pendingPastes: [], capabilities: { items: [] } }, persistence: { status: 'healthy' },
  } as unknown as DesktopWorkbenchSnapshot
}
snapshot = buildSnapshot('transcript-0', 4)
const emit = (event: unknown) => listeners.forEach(listener => listener(event))
function replay() {
  snapshot.work.projection.revision = ++sequence
  snapshot.work.projection.lastSeq = sequence
  emit({ type: 'snapshot', snapshot: clone(snapshot) })
}
function addInput(id: string, prompt: string) {
  const now = Date.now(), runId = `run-${id}`
  const turn = { id, role: 'user', content: prompt, timestamp: now, metadata: { workRunId: runId } }
  snapshot.conversation.turns.push(turn as FixtureTurn)
  snapshot.work.projection.nodes[`input:${id}`] = { key: `input:${id}`, kind: 'input', runId, turnId: id, content: prompt, ordinal: snapshot.work.projection.order.length, anchorSeq: sequence + 1, lastSeq: sequence + 1, status: 'completed', settled: true, startedAt: now, updatedAt: now } as FixtureNode
  snapshot.work.projection.order.push(`input:${id}`)
  snapshot.work.projection.activeRunId = runId
  snapshot.activity.execution.currentRunId = runId
  snapshot.activity.execution.runs.push({ id: runId, conversationId: snapshot.conversation.id, objective: prompt, presentation: 'work', responseMode, status: 'running', phase: 'thinking', rootStepIds: [], steps: {}, activities: {}, startedAt: now, updatedAt: now } as FixtureRun)
  snapshot.runtime.status = 'running'
  snapshot.runtime.runState = { phase: 'thinking', startedAt: now, updatedAt: now } as FixtureRunState
  return turn
}
const account = { configured: true, methods: { email: true, github: false }, user: { id: 'qa', email: 'transcript@example.test', displayName: 'Transcript QA', providers: ['email'], createdAt: startedAt, updatedAt: startedAt }, credits: null }
const bridge = {
  getSnapshot: async () => clone(snapshot),
  switchConversation: async (id: string) => {
    const selected = scopeSnapshots.get(id)
    if (!selected) throw new Error(`Unknown scope ${id}`)
    snapshot = selected
    return { id, snapshot: clone(selected) }
  },
  onRuntimeEvent: (listener: (event: unknown) => void) => { listeners.add(listener); return () => listeners.delete(listener) },
  onBrowserEvent: () => () => {}, onComputerEvent: () => () => {}, onTerminalEvent: () => () => {},
  browserGetState: async () => ({ visible: false, tabs: [], activeTabId: null, activity: null }),
  computerRefresh: async () => ({ available: false, handoffActive: false, permissions: {}, activity: null }),
  computerGetState: async () => ({ available: false, handoffActive: false, permissions: {}, activity: null }),
  getLocalAccount: async () => account, getAccount: async () => account, getUserActivity: async () => ({ recordedSince: startedAt, days: {} }),
  setWindowTheme: async () => {}, recordDraft: async () => {}, cancelBrowserLogin: async () => {}, cancelGithubLogin: async () => {},
  setInterfaceLocale: async () => {},
  submitPrompt: (prompt: string) => new Promise((resolve, reject) => {
    submittedInputId = ++submissionSerial === 1 ? 'new-user' : `new-user-${submissionSerial}`
    pendingSubmit = { prompt, inputId: submittedInputId, resolve, reject }; pendingSubmitAck = resolve
  }),
  resendFromTurn: (turnId: string, prompt: string) => new Promise((resolve, reject) => {
    pendingRewrite = { id: ++rewriteSerial, conversationId: snapshot.conversation.id, turnId, prompt, resolve, reject }
    rewriteRequests.set(pendingRewrite.id, pendingRewrite)
  }),
  pause: async () => {},
  readWorkspaceTextFile: async (path: string) => {
    const name = path.split('/').at(-1) || path
    const content = workspaceFiles.get(name) ?? workspaceFiles.get(path)
    if (content === undefined) throw new Error(`Unknown fixture file ${path}`)
    return { id: `doc:${path}`, path, content, revision: 'fixture-1', encoding: 'utf8', lineEnding: 'lf', size: content.length, readOnly: false }
  },
  saveWorkspaceTextFile: async () => { throw new Error('The fixture workspace is read-only') },
  closeWorkspaceTextFile: async () => {},
  listWorkspaceDirectory: async () => ({ path: '/transcript-qa', entries: [] }),
  openWorkspaceTextFileExternal: async () => true,
  revealWorkspaceTextFile: async () => true,
}
window.fluxAgentDesktop = bridge as unknown as FluxAgentDesktopBridge
initializeTheme()
initializeUiPreferences()
const dispose = mountWorkbench(document.querySelector<HTMLDivElement>('#app')!)
const identities = new WeakMap<Element, number>()
let identitySerial = 0
const identity = (element: Element) => { if (!identities.has(element)) identities.set(element, ++identitySerial); return identities.get(element)! }
let traceFrame = 0
let traceLabel = ''
let traceSamples: unknown[] = []
let traceActionApplied = false
const focusEvents: unknown[] = []
for (const type of ['pointerdown', 'keydown', 'focusin']) window.addEventListener(type, event => {
  const target = event.target instanceof HTMLElement ? event.target : null
  focusEvents.push({ type, trusted: event.isTrusted, key: event instanceof KeyboardEvent ? event.key : undefined, tag: target?.tagName, id: target?.id, className: target?.className, inTranscript: Boolean(target?.closest('#transcript')) })
  if (focusEvents.length > 40) focusEvents.shift()
}, { capture: true })
function box(element: Element | null, viewport?: DOMRect) {
  if (!element) return null
  const rect = element.getBoundingClientRect(), origin = viewport?.top || 0
  return { top: rect.top - origin, bottom: rect.bottom - origin, left: rect.left, right: rect.right, width: rect.width, height: rect.height, documentTop: rect.top - origin + (viewport ? document.querySelector<HTMLElement>('#transcript')!.scrollTop : 0), identity: identity(element), text: element.textContent?.slice(0, 100) || '' }
}
function layoutGeometry(transcript: HTMLElement, viewport: DOMRect) {
  const rows = [...transcript.querySelectorAll<HTMLElement>('.execution-item')]
  const tools = [...transcript.querySelectorAll<HTMLElement>('.execution-stage-trigger:not(.execution-process-trigger), .execution-action-trigger')]
  const bodies = [...transcript.querySelectorAll<HTMLElement>('.message-row.assistant .message-content')]
  return {
    main: box(document.querySelector('#main-scroll')), transcript: box(transcript), composer: box(document.querySelector('.composer-card')), composerStack: box(document.querySelector('.composer-stack')), composerInput: box(document.querySelector('#task-input')),
    tail: box([...transcript.querySelectorAll<HTMLElement>(':scope > .execution-item')].reverse().find(element => element.getBoundingClientRect().height > 0) || null, viewport),
    welcome: box(document.querySelector('#welcome-block')), conversationMode: document.querySelector('#main-scroll')?.classList.contains('conversation-mode'),
    transcriptDisplay: getComputedStyle(transcript).display,
    flowRows: rows.map(element => ({ ...box(element, viewport), className: element.className, key: element.dataset.executionKey, runId: element.dataset.runId, reserveFooter: element.dataset.reserveFooter, marginTop: getComputedStyle(element).marginTop })),
    headers: [...transcript.querySelectorAll('.execution-run-header')].map(element => box(element, viewport)),
    waiting: [...transcript.querySelectorAll('.execution-wait')].map(element => ({ row: box(element, viewport), label: box(element.querySelector('.execution-thought-label') || element, viewport) })),
    thoughts: [...transcript.querySelectorAll('.execution-thought-trigger:not(.execution-wait-trigger)')].map(element => ({ row: box(element.closest('.execution-thought'), viewport), trigger: box(element, viewport), label: box(element.querySelector('.execution-thought-label'), viewport) })),
    durations: [...transcript.querySelectorAll('.execution-run-duration, .execution-run-footer, .execution-footer, .message-usage')].map(element => ({ ...box(element, viewport), className: element.className, parentClass: element.parentElement?.className })),
    bodies: bodies.map(element => ({ ...box(element, viewport), turnId: element.closest<HTMLElement>('[data-turn-id]')?.dataset.turnId, footer: box(element.parentElement?.querySelector('.message-meta') || null, viewport) })),
    bodyToolGaps: bodies.flatMap(body => {
      const tool = tools.find(tool => Boolean(body.compareDocumentPosition(tool) & Node.DOCUMENT_POSITION_FOLLOWING))
      if (!tool) return []
      const blocks = [...body.children].filter(child => child.getBoundingClientRect().height > 0)
      const last = blocks.at(-1) || body
      return [{ turnId: body.closest<HTMLElement>('[data-turn-id]')?.dataset.turnId, body: box(body, viewport), lastBlock: box(last, viewport), tool: box(tool, viewport), gap: tool.getBoundingClientRect().top - last.getBoundingClientRect().bottom, footerCount: body.parentElement?.querySelectorAll('.message-meta').length || 0 }]
    }),
  }
}
function measure() {
  const transcript = document.querySelector<HTMLElement>('#transcript')!, rect = transcript.getBoundingClientRect()
  const paddingBottom = parseFloat(getComputedStyle(transcript).paddingBottom) || 0
  const naturalChildren = [...transcript.children].filter(element => !element.classList.contains('transcript-viewport-reserve') && element.getBoundingClientRect().height > 0)
  const naturalContentBottom = Math.max(0, ...naturalChildren.map(element => element.getBoundingClientRect().bottom - rect.top + transcript.scrollTop)) + paddingBottom
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null
  return { conversationId: snapshot.conversation.id, viewportMode: transcript.dataset.viewportMode, activeElement: { tag: focused?.tagName, id: focused?.id, className: focused?.className, inTranscript: Boolean(focused?.closest('#transcript')) }, focusEvents: focusEvents.slice(-8), scrollTop: transcript.scrollTop, scrollHeight: transcript.scrollHeight, clientHeight: transcript.clientHeight, bottom: transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight, rect: rect.toJSON(), paddingTop: parseFloat(getComputedStyle(transcript).paddingTop), paddingBottom, naturalContentBottom,
    rows: Array.from(transcript.querySelectorAll<HTMLElement>('[data-turn-id]'), row => ({ id: row.dataset.turnId, identity: identity(row), top: row.getBoundingClientRect().top - rect.top, documentTop: row.getBoundingClientRect().top - rect.top + transcript.scrollTop, height: row.getBoundingClientRect().height, metaHeight: row.querySelector('.message-meta')?.getBoundingClientRect().height || 0, optimistic: row.classList.contains('optimistic-user-turn'), text: row.querySelector('.message-content')?.textContent?.slice(0, 80) })),
    spacers: Array.from(transcript.children).filter((el): el is HTMLElement => el instanceof HTMLElement && (el.className.includes('space') || el.className.includes('reserve') || el.hasAttribute('data-transcript-spacer'))).map(el => ({ className: el.className, height: el.getBoundingClientRect().height })),
    geometry: layoutGeometry(transcript, rect),
  }
}
function sampleTrace() {
  const value = measure()
  traceSamples.push({ at: performance.now(), afterAction: traceActionApplied, viewportMode: value.viewportMode, scrollTop: value.scrollTop, clientHeight: value.clientHeight, bottom: value.bottom, rows: value.rows, spacers: value.spacers, geometry: value.geometry })
  traceFrame = requestAnimationFrame(sampleTrace)
}
const transcriptQa = () => (window as unknown as { transcriptQa: { toolStarted(turnId: string, id: string, name: string): void; toolCompleted(turnId: string, id: string, name: string): void } }).transcriptQa
Object.assign(window, { transcriptQa: {
  pending: () => ({ submit: Boolean(pendingSubmit), rewrite: Boolean(pendingRewrite) }),
  reset(count = 4, mode: 'task' | 'chat' = 'task') { pendingSubmit = undefined; pendingSubmitAck = undefined; pendingRewrite = undefined; rewriteRequests.clear(); scopeSnapshots.clear(); submissionSerial = 0; submittedInputId = ''; responseMode = mode; generation = 1; snapshot = buildSnapshot(`transcript-${++serial}`, count, mode); scopeSnapshots.set(snapshot.conversation.id, snapshot); replay() },
  setupScopeRace() {
    pendingSubmit = undefined; pendingSubmitAck = undefined; pendingRewrite = undefined; rewriteRequests.clear(); scopeSnapshots.clear(); submissionSerial = 0; submittedInputId = ''; generation = 1; responseMode = 'task'
    const a = buildSnapshot(`scope-a-${++serial}`, 2), b = buildSnapshot(`scope-b-${serial}`, 1)
    const catalog = [...a.conversations, ...b.conversations]
    a.conversations = catalog; a.conversationCatalog = catalog; b.conversations = catalog; b.conversationCatalog = catalog
    scopeSnapshots.set(a.conversation.id, a); scopeSnapshots.set(b.conversation.id, b); snapshot = a; replay()
    return { a: a.conversation.id, b: b.conversation.id }
  },
  rewriteRequestId: () => pendingRewrite?.id,
  finishRewriteRequest(id: number, outcome: 'reject' | 'resolve') {
    const request = rewriteRequests.get(id)
    if (!request) throw new Error(`Unknown rewrite request ${id}`)
    rewriteRequests.delete(id)
    if (pendingRewrite?.id === id) pendingRewrite = undefined
    if (outcome === 'reject') request.reject(new Error('Deterministic rewrite rejection'))
    else request.resolve({ status: 'started', inputId: request.turnId })
  },
  inputId: () => submittedInputId,
  ack() { if (!pendingSubmitAck) throw new Error('No pending submit acknowledgement'); pendingSubmitAck({ status: 'started', inputId: submittedInputId }); pendingSubmitAck = undefined },
  rejectSubmission() { if (!pendingSubmit) throw new Error('No pending submit'); const { reject } = pendingSubmit; pendingSubmit = undefined; pendingSubmitAck = undefined; reject(new Error('Deterministic submission failure')) },
  commitInput(snapshotOnly = false) {
    if (!pendingSubmit) throw new Error('No pending submit')
    const turn = addInput(pendingSubmit.inputId, pendingSubmit.prompt)
    pendingSubmit = undefined
    if (!snapshotOnly) emit({ type: 'conversation-event', conversationId: snapshot.conversation.id, event: { schemaVersion: 1, generation, conversationId: snapshot.conversation.id, threadId: snapshot.conversation.id, seq: ++sequence, eventId: `qa-${sequence}`, type: 'turn.started', at: Date.now(), runId: turn.metadata.workRunId, turnId: turn.id, payload: { turn } } })
    replay()
  },
  commitRewrite() {
    if (!pendingRewrite) throw new Error('No pending rewrite')
    const { turnId, prompt, resolve } = pendingRewrite
    rewriteRequests.delete(pendingRewrite.id)
    const index = snapshot.conversation.turns.findIndex(turn => turn.id === turnId)
    const retained = snapshot.conversation.turns.slice(0, index)
    const retainedIds = new Set(retained.map(turn => turn.id))
    snapshot.conversation.turns = retained
    snapshot.work.projection.order = snapshot.work.projection.order.filter(key => retainedIds.has(snapshot.work.projection.nodes[key]!.turnId!))
    snapshot.work.projection.nodes = Object.fromEntries(snapshot.work.projection.order.map(key => [key, snapshot.work.projection.nodes[key]!]))
    snapshot.activity.execution.runs = snapshot.activity.execution.runs.filter(run => retained.some(turn => turn.metadata?.workRunId === run.id))
    snapshot.work.projection.generation = ++generation
    const turn = addInput(turnId, prompt)
    pendingRewrite = undefined
    emit({ type: 'conversation-event', conversationId: snapshot.conversation.id, event: { schemaVersion: 1, generation, conversationId: snapshot.conversation.id, threadId: snapshot.conversation.id, seq: ++sequence, eventId: `qa-${sequence}`, type: 'turn.started', at: Date.now(), runId: turn.metadata.workRunId, turnId, payload: { turn } } })
    replay()
    resolve({ status: 'started', inputId: turnId })
  },
  phase(phase: FixtureRunState['phase'] = 'thinking') {
    const runId = snapshot.activity.execution.currentRunId!, now = Date.now(), key = `phase:${runId}`
    const state = { phase, startedAt: snapshot.runtime.runState.startedAt, updatedAt: now } as FixtureRunState
    snapshot.runtime.runState = state
    snapshot.work.projection.nodes[key] = { key, kind: 'phase', runId, content: '', ordinal: snapshot.work.projection.order.length, anchorSeq: sequence + 1, lastSeq: sequence + 1, status: 'running', settled: false, startedAt: now, updatedAt: now } as FixtureNode
    if (!snapshot.work.projection.order.includes(key)) snapshot.work.projection.order.push(key)
    snapshot.work.projection.lastSeq = ++sequence; snapshot.work.projection.revision = sequence
    emit({ type: 'conversation-event', conversationId: snapshot.conversation.id, event: { schemaVersion: 1, generation, conversationId: snapshot.conversation.id, threadId: snapshot.conversation.id, seq: sequence, eventId: `qa-${sequence}`, type: 'run.state_changed', at: now, runId, payload: { state } } })
  },
  answer(text: string, id = 'new-answer') {
    const runId = snapshot.activity.execution.currentRunId!, now = Date.now(), key = `turn:${id}:response:answer`
    let turn = snapshot.conversation.turns.find(candidate => candidate.id === id)
    if (!turn) { turn = { id, role: 'assistant', content: '', timestamp: now, metadata: { workRunId: runId } } as FixtureTurn; snapshot.conversation.turns.push(turn!) }
    turn!.content += text
    snapshot.work.projection.nodes[key] = { key, kind: 'answer', runId, turnId: id, content: turn!.content, ordinal: snapshot.work.projection.order.length, anchorSeq: sequence + 1, lastSeq: sequence + 1, status: 'running', settled: false, startedAt: now, updatedAt: now } as FixtureNode
    if (!snapshot.work.projection.order.includes(key)) snapshot.work.projection.order.push(key)
    snapshot.work.projection.lastSeq = ++sequence
    snapshot.work.projection.revision = sequence
    emit({ type: 'conversation-event', conversationId: snapshot.conversation.id, event: { schemaVersion: 1, generation, conversationId: snapshot.conversation.id, threadId: snapshot.conversation.id, seq: sequence, eventId: `qa-${sequence}`, type: 'stream.delta', at: now, runId, turnId: id, payload: { channel: 'answer', text } } })
  },
  think(text: string) {
    const runId = snapshot.activity.execution.currentRunId!, now = Date.now(), id = 'new-answer', key = `turn:${id}:response:reasoning`
    let turn = snapshot.conversation.turns.find(candidate => candidate.id === id)
    if (!turn) { turn = { id, role: 'assistant', content: '', timestamp: now, metadata: { workRunId: runId } } as FixtureTurn; snapshot.conversation.turns.push(turn!) }
    const content = `${turn!.metadata?.thinking?.content || ''}${text}`
    turn!.metadata = { ...turn!.metadata, thinking: { content } } as FixtureTurn['metadata']
    snapshot.work.projection.nodes[key] = { key, kind: 'reasoning', runId, turnId: id, content, ordinal: snapshot.work.projection.order.length, anchorSeq: sequence + 1, lastSeq: sequence + 1, status: 'running', settled: false, startedAt: now, updatedAt: now } as FixtureNode
    if (!snapshot.work.projection.order.includes(key)) snapshot.work.projection.order.push(key)
    snapshot.work.projection.lastSeq = ++sequence
    snapshot.work.projection.revision = sequence
    emit({ type: 'conversation-event', conversationId: snapshot.conversation.id, event: { schemaVersion: 1, generation, conversationId: snapshot.conversation.id, threadId: snapshot.conversation.id, seq: sequence, eventId: `qa-${sequence}`, type: 'stream.delta', at: now, runId, turnId: id, payload: { channel: 'thinking', text } } })
  },
  streamEnded(channel: 'thinking' | 'answer', turnId = 'new-answer') {
    const runId = snapshot.activity.execution.currentRunId!, now = Date.now(), key = `turn:${turnId}:response:${channel === 'thinking' ? 'reasoning' : 'answer'}`
    const node = snapshot.work.projection.nodes[key]
    if (node) Object.assign(node, { status: 'completed', settled: true, updatedAt: now, lastSeq: sequence + 1 })
    snapshot.work.projection.lastSeq = ++sequence; snapshot.work.projection.revision = sequence
    emit({ type: 'conversation-event', conversationId: snapshot.conversation.id, event: { schemaVersion: 1, generation, conversationId: snapshot.conversation.id, threadId: snapshot.conversation.id, seq: sequence, eventId: `qa-${sequence}`, type: 'stream.ended', at: now, runId, turnId, payload: { channel, interrupted: false } } })
  },
  recordedThinkingSamples(seconds: number[]) {
    const runId = snapshot.activity.execution.currentRunId!, base = Date.now() - 180_000
    seconds.forEach((duration, index) => {
      const id = `recorded-thinking-${index}`, start = base + index * 30_000, end = start + duration * 1_000
      const thinking = `记录的第 ${index + 1} 段思考持续 ${duration} 秒。`
      snapshot.conversation.turns.push({ id, role: 'assistant', content: '随后输出正文。', timestamp: start, metadata: { workRunId: runId, thinking: { content: thinking } } } as FixtureTurn)
      for (const kind of ['reasoning', 'answer'] as const) {
        const key = `turn:${id}:response:${kind}`, seq = ++sequence
        snapshot.work.projection.nodes[key] = { key, kind, runId, turnId: id, content: kind === 'reasoning' ? thinking : '随后输出正文。', ordinal: snapshot.work.projection.order.length, anchorSeq: seq, lastSeq: seq, status: kind === 'reasoning' ? 'running' : 'completed', settled: kind === 'answer', startedAt: start, updatedAt: kind === 'reasoning' ? end : end + 1_000 } as FixtureNode
        snapshot.work.projection.order.push(key)
      }
    })
    replay()
  },
  thinkingTimingCases() {
    const runId = snapshot.activity.execution.currentRunId!, base = Date.now() - 60_000
    thinkingTimingSources = []
    const cases = [
      { id: 'legacy-v2-thinking', intervalMs: 0, durationMs: undefined },
      { id: 'known-zero-thinking', intervalMs: 4_000, durationMs: 0 },
      { id: 'known-subsecond-thinking', intervalMs: 4_000, durationMs: 250 },
      { id: 'late-metadata-thinking', intervalMs: 0, durationMs: undefined },
    ]
    cases.forEach(({ id, intervalMs, durationMs }, index) => {
      const start = base + index * 10_000, text = `真实时长事实样本 ${index + 1}。`
      // Legacy V2 records have only text/omitted and no timing evidence. The
      // renderer fixture supplies their canonical zero-width time interval;
      // persistence/materialization itself is verified in the kernel tests.
      const item = { schemaVersion: 1, id, conversationId: snapshot.conversation.id, runId, kind: 'reasoning', status: 'completed', createdAt: start, updatedAt: start, payload: { text, omitted: false } }
      snapshot.conversation.turns.push({ id, role: 'assistant', content: '样本后的正文。', timestamp: start, metadata: { workRunId: runId, ...(durationMs !== undefined ? { thinking: { content: text, durationMs } } : {}) } } as FixtureTurn)
      for (const kind of ['reasoning', 'answer'] as const) {
        const key = `turn:${id}:response:${kind}`, seq = ++sequence
        snapshot.work.projection.nodes[key] = { key, kind, runId, turnId: id, content: kind === 'reasoning' ? text : '样本后的正文。', ordinal: snapshot.work.projection.order.length, anchorSeq: seq, lastSeq: seq, status: 'completed', settled: true, startedAt: start, updatedAt: start + (kind === 'reasoning' ? intervalMs : 0) } as FixtureNode
        snapshot.work.projection.order.push(key)
      }
      thinkingTimingSources.push({ item, intervalMs, metadataDurationMs: durationMs })
    })
    replay()
  },
  lateThinkingDuration(durationMs: number) {
    const turn = snapshot.conversation.turns.find(candidate => candidate.id === 'late-metadata-thinking')!
    turn.metadata = { ...turn.metadata, thinking: { content: '真实时长事实样本 4。', durationMs } } as FixtureTurn['metadata']
    replay()
  },
  thinkingTimingEvidence() {
    return clone({ sources: thinkingTimingSources, canonical: snapshot.conversation.turns.filter(turn => ['legacy-v2-thinking', 'known-zero-thinking', 'known-subsecond-thinking', 'late-metadata-thinking'].includes(turn.id)).map(turn => ({ turn, node: snapshot.work.projection.nodes[`turn:${turn.id}:response:reasoning`] })) })
  },
  toolStarted(turnId = 'progress-answer', id = 'layout-tool', name = 'read_file') {
    const runId = snapshot.activity.execution.currentRunId!, now = Date.now(), key = `tool:${id}`
    const toolCall = { id, name, arguments: { path: 'README.md' } }
    const turn = snapshot.conversation.turns.find(candidate => candidate.id === turnId)
    if (turn) turn.toolCalls = [...(turn.toolCalls || []), toolCall]
    snapshot.work.projection.nodes[key] = { key, kind: 'tool', runId, turnId, callId: id, toolName: name, toolCall, content: name, ordinal: snapshot.work.projection.order.length, anchorSeq: sequence + 1, lastSeq: sequence + 1, status: 'running', settled: false, startedAt: now, updatedAt: now } as FixtureNode
    if (!snapshot.work.projection.order.includes(key)) snapshot.work.projection.order.push(key)
    snapshot.work.projection.lastSeq = ++sequence; snapshot.work.projection.revision = sequence
    emit({ type: 'conversation-event', conversationId: snapshot.conversation.id, event: { schemaVersion: 1, generation, conversationId: snapshot.conversation.id, threadId: snapshot.conversation.id, seq: sequence, eventId: `qa-${sequence}`, type: 'tool.proposed', at: now, runId, turnId, itemId: id, payload: { toolCall } } })
  },
  toolCompleted(turnId = 'progress-answer', id = 'layout-tool', name = 'read_file') {
    const runId = snapshot.activity.execution.currentRunId!, now = Date.now(), key = `tool:${id}`
    const toolResult = { toolCallId: id, name, output: 'Fixture file contents.', isError: false }
    const turn = snapshot.conversation.turns.find(candidate => candidate.id === turnId)
    if (turn) turn.toolResults = [...(turn.toolResults || []), toolResult]
    const node = snapshot.work.projection.nodes[key]
    if (node) Object.assign(node, { toolResult, status: 'completed', settled: true, updatedAt: now, lastSeq: sequence + 1 })
    snapshot.work.projection.lastSeq = ++sequence; snapshot.work.projection.revision = sequence
    emit({ type: 'conversation-event', conversationId: snapshot.conversation.id, event: { schemaVersion: 1, generation, conversationId: snapshot.conversation.id, threadId: snapshot.conversation.id, seq: sequence, eventId: `qa-${sequence}`, type: 'tool.completed', at: now, runId, turnId, itemId: id, payload: { toolResult } } })
  },
  status(status: string, error?: string) {
    snapshot.runtime.status = status === 'running' ? 'running' : status === 'failed' ? 'error' : status === 'paused' ? 'paused' : 'ready'
    snapshot.runtime.runState = { ...snapshot.runtime.runState, phase: status === 'running' ? 'thinking' : status === 'paused' ? 'paused' : 'idle', updatedAt: Date.now() } as FixtureRunState
    const run = snapshot.activity.execution.runs.at(-1)!
    Object.assign(run, { status, error, updatedAt: Date.now(), ...(status === 'completed' || status === 'failed' || status === 'cancelled' ? { completedAt: Date.now() } : {}) })
    if (status === 'completed' || status === 'failed' || status === 'cancelled') for (const node of Object.values(snapshot.work.projection.nodes)) if (node.runId === run.id) Object.assign(node, { settled: true, status: status === 'completed' ? 'completed' : status })
    replay()
  },
  replay,
  appearance(theme: 'light' | 'dark', accent: AccentPreference = 'white') {
    setThemePreference(theme)
    applyAccentPreference(accent)
  },
  commands(count: number, turnId = 'command-answer') {
    for (let index = 0; index < count; index++) {
      const id = `command-${index}`
      transcriptQa().toolStarted(turnId, id, 'run_command')
      const node = snapshot.work.projection.nodes[`tool:${id}`]!
      const toolCall = { id, name: 'run_command', arguments: { command: `echo MATRIX_EVIDENCE_${index}` } }
      Object.assign(node, { toolCall })
      transcriptQa().toolCompleted(turnId, id, 'run_command')
      Object.assign(snapshot.work.projection.nodes[`tool:${id}`]!, { toolResult: { toolCallId: id, name: 'run_command', output: `MATRIX_EVIDENCE_${index}`, isError: false, data: { kind: 'command', command: `echo MATRIX_EVIDENCE_${index}`, stdout: `MATRIX_EVIDENCE_${index}\n`, process: { state: 'exited', exitCode: 0 }, expectedExitCodes: [0] } } })
    }
    replay()
  },
  /** A completed write_file call whose captured change is a new file of `lines` lines, as a model would produce. */
  fileWrite(lines = 759, path = 'textures.js', turnId = 'file-write-answer') {
    const runId = snapshot.activity.execution.currentRunId!, now = Date.now(), id = 'file-write', key = `tool:${id}`
    const after = Array.from({ length: lines }, (_, index) => index === 0 ? "import * as THREE from 'three';" : index === 1 ? "import { makeRng, fbm, noise2, clamp } from './noise.js';"
      : index % 9 === 0 ? '' : index % 9 === 1 ? `function build${index}(width, height = width) {` : index % 9 === 8 ? '}' : `  const value${index} = compute(${index}, 'texture');`).join('\n')
    const change = { path, operation: 'write', before: '', after, addedLines: lines, removedLines: 0 }
    workspaceFiles.set(path, after)
    const toolCall = { id, name: 'write_file', arguments: { path } }
    const toolResult = { toolCallId: id, name: 'write_file', output: 'ok', isError: false, changeSummary: change }
    let turn = snapshot.conversation.turns.find(candidate => candidate.id === turnId)
    if (!turn) { turn = { id: turnId, role: 'assistant', content: '', timestamp: now, metadata: { workRunId: runId } } as FixtureTurn; snapshot.conversation.turns.push(turn!) }
    turn!.toolCalls = [...(turn!.toolCalls || []), toolCall]
    turn!.toolResults = [...(turn!.toolResults || []), toolResult]
    snapshot.work.projection.nodes[key] = { key, kind: 'tool', runId, turnId, callId: id, toolName: 'write_file', toolCall, toolResult, content: 'write_file', ordinal: snapshot.work.projection.order.length, anchorSeq: sequence + 1, lastSeq: sequence + 1, status: 'completed', settled: true, startedAt: now, updatedAt: now } as FixtureNode
    if (!snapshot.work.projection.order.includes(key)) snapshot.work.projection.order.push(key)
    snapshot.work.projection.lastSeq = ++sequence; snapshot.work.projection.revision = sequence
    emit({ type: 'conversation-event', conversationId: snapshot.conversation.id, event: { schemaVersion: 1, generation, conversationId: snapshot.conversation.id, threadId: snapshot.conversation.id, seq: sequence, eventId: `qa-${sequence}`, type: 'tool.proposed', at: now, runId, turnId, itemId: id, payload: { toolCall } } })
    emit({ type: 'conversation-event', conversationId: snapshot.conversation.id, event: { schemaVersion: 1, generation, conversationId: snapshot.conversation.id, threadId: snapshot.conversation.id, seq: ++sequence, eventId: `qa-${sequence}`, type: 'tool.completed', at: now, runId, turnId, itemId: id, payload: { toolResult } } })
    replay()
  },
  approval(requestId = 'matrix-approval') {
    const runId = snapshot.activity.execution.currentRunId!, now = Date.now()
    emit({ type: 'conversation-event', conversationId: snapshot.conversation.id, event: { schemaVersion: 1, generation, conversationId: snapshot.conversation.id, threadId: snapshot.conversation.id, seq: ++sequence, eventId: `qa-${sequence}`, type: 'approval.requested', at: now, runId, payload: { requestId, kind: 'permission', question: '允许运行 npm test 吗？', reason: '验证当前修改需要执行测试命令。', toolName: 'run_command', options: ['allow-once', 'allow-run', 'deny'] } } })
  },
  font(font = 'times', textSize = 'default') {
    const value = JSON.stringify({ ...JSON.parse(localStorage.getItem('fluxagent.desktop.ui') || '{}'), font, textSize })
    localStorage.setItem('fluxagent.desktop.ui', value)
    window.dispatchEvent(new StorageEvent('storage', { key: 'fluxagent.desktop.ui', newValue: value, storageArea: localStorage, url: location.href }))
    window.dispatchEvent(new CustomEvent('fluxagent:ui-preferences-change'))
  },
  measure,
  startTrace(label: string) { cancelAnimationFrame(traceFrame); traceSamples = []; traceLabel = label; traceActionApplied = false; sampleTrace() },
  markTraceAction() { traceActionApplied = true },
  stopTrace() { cancelAnimationFrame(traceFrame); return { label: traceLabel, samples: traceSamples } },
  dispose,
} })
