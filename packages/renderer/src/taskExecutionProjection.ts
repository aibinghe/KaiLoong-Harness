import type { AgentTurn, TaskFlowNode, TaskFlowProjectionState, WorkRun } from '@fluxos/presentation'
import { isFinalDeliveryAnswer, type LinearTaskFlowTool } from './linearTaskFlow'
import { executionFlowItems, executionNodeSnapshot, sameExecutionSnapshot, type ExecutionItem } from './executionFlowModel'
import { toolActivityStatus } from './toolActivityPresentation'

export interface TaskExecutionFlowOptions {
  createInput(node: TaskFlowNode): HTMLElement | null
  updateInput?(row: HTMLElement, node: TaskFlowNode): boolean
  createAnswer(node: TaskFlowNode, presentation: { finalDelivery: boolean; reserveFooter: boolean; animateInitial?: boolean }): HTMLElement | null
  updateAnswer?(row: HTMLElement, node: TaskFlowNode, presentation: { finalDelivery: boolean; reserveFooter: boolean }): boolean
  resolveTool(node: TaskFlowNode): LinearTaskFlowTool
  resolveTurn?(turnId: string): AgentTurn | undefined
  resolveRun?(runId: string): WorkRun | undefined
  nodeVersion?(node: TaskFlowNode): string
  createAgentIdentity?(): HTMLElement
  onDisclosureToggle?(trigger: HTMLButtonElement, apply: () => void): void
  onLayoutChange?(): void
  onContentUnmount?(element: HTMLElement): void
  getScrollElement?(): HTMLElement | null
  virtualizeAfter?: number
}

export type ExecutionViewItem =
  | (Extract<ExecutionItem, { kind: 'node' }> & { finalDelivery: boolean; reserveFooter: boolean; inputVersion?: string; thinkingDurationMs?: number })
  | Extract<ExecutionItem, { kind: 'work' }>
  | { key: string; kind: 'header'; runId?: string; run?: WorkRun }
  | { key: string; kind: 'waiting'; node: TaskFlowNode }
  | { key: string; kind: 'process'; runId: string; children: ExecutionViewItem[] }
export interface ExecutionViewSnapshot {
  conversationId: string
  items: ExecutionViewItem[]
  liveStart: number
  initialPaint: boolean
  revision: number
  newlyFoldedRunIds: string[]
}
export function executionItemRunId(item: ExecutionViewItem): string | undefined {
  return item.kind === 'header' || item.kind === 'work' || item.kind === 'process' ? item.runId : item.node.runId
}
export function active(node: TaskFlowNode): boolean { return !node.settled && (node.status === 'running' || node.status === 'waiting') }

/** 产品语义归投影层所有；React 消费稳定的有序视图，不维护第二份消息事实。 */
export class TaskExecutionProjection {
  private conversationId = ''
  private nodes = new Map<string, { fields: readonly unknown[]; externalVersion?: string; runStatus?: WorkRun['status']; node: TaskFlowNode; tool?: LinearTaskFlowTool }>()
  private items = new Map<string, { fields: readonly unknown[]; item: ExecutionViewItem }>()
  private foldedRuns = new Set<string>()
  private retainedLiveRunId: string | undefined
  private latestInputId: string | undefined
  constructor(private readonly options: TaskExecutionFlowOptions) {}
  tool(node: TaskFlowNode): LinearTaskFlowTool { return this.nodes.get(node.id)?.tool || this.options.resolveTool(node) }
  /** Commit historical folding before a new optimistic input is laid out. */
  prepareForInput(): void { this.retainedLiveRunId = undefined }
  clear(): void { this.nodes.clear(); this.items.clear(); this.foldedRuns.clear(); this.conversationId = ''; this.retainedLiveRunId = undefined; this.latestInputId = undefined }

  project(state: TaskFlowProjectionState) {
    const initialPaint = this.conversationId !== state.conversationId
    const previousKeys = [...this.items.keys()]
    if (initialPaint) { this.clear(); this.conversationId = state.conversationId }
    const runs = new Map<string, WorkRun>()
    for (const id of state.order) {
      const runId = state.nodes[id]?.runId
      if (runId && !runs.has(runId)) { const run = this.options.resolveRun?.(runId); if (run) runs.set(run.id, run) }
    }
    const latestInput = [...state.order].reverse().map(id => state.nodes[id]).find(node => node?.kind === 'input')
    if (latestInput?.id !== this.latestInputId) this.retainedLiveRunId = undefined
    this.latestInputId = latestInput?.id
    const currentRun = state.activeRunId ? runs.get(state.activeRunId) : undefined
    if (currentRun && ['pending', 'running', 'waiting', 'paused'].includes(currentRun.status)) this.retainedLiveRunId = currentRun.id
    // A later answer/action is a real boundary of the preceding reasoning
    // segment, even when a provider omits its separate stream-ended event.
    const reasoningBoundaries = new Map<string, TaskFlowNode>(), nextWorkByRun = new Map<string, TaskFlowNode>()
    for (let index = state.order.length - 1; index >= 0; index--) {
      const source = state.nodes[state.order[index]]
      if (!source?.runId || source.kind === 'input' || source.kind === 'phase') continue
      const next = nextWorkByRun.get(source.runId)
      if (source.kind === 'thinking' && next) reasoningBoundaries.set(source.id, next)
      nextWorkByRun.set(source.runId, source)
    }
    const nodes: Record<string, TaskFlowNode> = {}
    for (const id of state.order) {
      const source = state.nodes[id]
      if (!source) continue
      const boundary = reasoningBoundaries.get(id)
      const previous = this.nodes.get(id), fields = [...executionNodeSnapshot(source), boundary?.id, boundary?.createdAt]
      const externalVersion = this.options.nodeVersion?.(source), runStatus = source.runId ? runs.get(source.runId)?.status : undefined
      const same = sameExecutionSnapshot(previous?.fields, fields) && previous?.externalVersion === externalVersion && previous?.runStatus === runStatus
      const tool = source.kind === 'tool' ? same && this.options.nodeVersion ? previous?.tool : { ...this.options.resolveTool(source) } : undefined
      if (previous && same && previous.tool?.call === tool?.call && previous.tool?.result === tool?.result) { nodes[id] = previous.node; continue }
      let node = { ...source }
      if (tool) {
        const status = toolActivityStatus(source, tool.result, runStatus)
        node = { ...source, status, settled: !['running', 'waiting', 'paused'].includes(status) }
      } else if (source.kind === 'thinking' && !source.settled && boundary && ['running', 'waiting', 'paused'].includes(source.status)) {
        node = { ...source, status: 'completed', settled: true, updatedAt: Math.max(source.createdAt, source.updatedAt, boundary.createdAt) }
      } else if (source.kind === 'thinking' && !source.settled && runStatus && ['completed', 'partial', 'failed', 'cancelled', 'paused'].includes(runStatus)) {
        node = { ...source, status: runStatus === 'paused' ? 'paused' : runStatus === 'failed' ? 'failed' : runStatus === 'cancelled' ? 'interrupted' : 'completed', settled: true }
      }
      nodes[id] = node
      this.nodes.set(id, { fields, externalVersion, runStatus, node, tool })
    }
    for (const id of this.nodes.keys()) if (!nodes[id]) this.nodes.delete(id)
    const flow = executionFlowItems({ ...state, nodes })
    const finalAnswers = new Map<string, string>(), lastByRun = new Map<string, string>()
    const groupByKey = new Map<string, string>(), lastByGroup = new Map<string, string>()
    let inputBoundary = 'initial'
    for (const item of flow) {
      if (item.kind === 'node' && item.node.kind === 'input') inputBoundary = item.node.id
      const runId = item.kind === 'work' ? item.runId : item.node.runId
      const group = runId ? `run:${runId}` : `reply:${inputBoundary}`
      groupByKey.set(item.key, group); lastByGroup.set(group, item.key)
      if (runId) lastByRun.set(runId, item.key)
      if (item.kind === 'node' && item.node.kind === 'answer' && runId) finalAnswers.set(runId, item.node.id)
    }
    const finalDelivery = (node: TaskFlowNode) => {
      if (node.kind !== 'answer') return false
      const key = `node:${node.id}`, group = groupByKey.get(key)
      if (!group || lastByGroup.get(group) !== key) return false
      const turn = node.turnId ? this.options.resolveTurn?.(node.turnId) : undefined
      return isFinalDeliveryAnswer({ nodeKind: node.kind, nodeId: node.id, runId: node.runId, finalAnswerId: finalAnswers.get(node.runId || ''),
        runStatus: node.runId ? runs.get(node.runId)?.status : undefined, hasToolCalls: Boolean(turn?.toolCalls?.length), interrupted: node.status === 'interrupted' })
    }
    const processParents = new Map<string, string>(), foldedRuns = new Set<string>()
    for (let end = 0; end < flow.length; end++) {
      const final = flow[end]
      if (final.kind !== 'node' || !final.node.runId || !final.node.settled || !finalDelivery(final.node) || lastByRun.get(final.node.runId) !== final.key) continue
      const run = runs.get(final.node.runId)
      if (run?.responseMode !== 'task' || !['completed', 'partial'].includes(run.status)) continue
      // Completion folds the process immediately. Keeping this run in normal
      // flow below only controls virtualization; it must not defer disclosure
      // policy until another input arrives.
      let start = end
      while (start > 0) {
        const previous = flow[start - 1], runId = previous.kind === 'work' ? previous.runId : previous.node.runId
        if (runId !== run.id || previous.kind === 'node' && previous.node.kind === 'input') break
        start--
      }
      // A lone reasoning disclosure already is the compact work history.
      // Replacing its 24px row with a process row at completion moves the label.
      if (!flow.slice(start, end).some(item => item.kind === 'work' || item.kind === 'node' && item.node.kind !== 'thinking')) continue
      if (start < end) foldedRuns.add(run.id)
      for (let i = start; i < end; i++) processParents.set(flow[i].key, run.id)
    }
    const phase = state.activeRunId ? nodes[`phase:${state.activeRunId}`] : undefined, activeRun = state.activeRunId ? runs.get(state.activeRunId) : undefined
    const hasLive = flow.some(item => item.kind === 'node' ? item.node.runId === state.activeRunId && item.node.kind !== 'input' && active(item.node) : item.runId === state.activeRunId && item.nodes.some(active))
    const lastRunContent = [...flow].reverse().find(item => (item.kind === 'work' ? item.runId : item.node.runId) === state.activeRunId
      && !(item.kind === 'node' && item.node.kind === 'input'))
    const lastRunNode = lastRunContent?.kind === 'work' ? lastRunContent.nodes.at(-1) : lastRunContent?.node
    const newerPhase = !lastRunNode || Boolean(phase && (phase.lastSeq !== undefined && lastRunNode.lastSeq !== undefined
      ? phase.lastSeq > lastRunNode.lastSeq : phase.updatedAt > lastRunNode.updatedAt))
    // stream.ended precedes run.completed. Its old "thinking" phase is not a
    // new request and must not replace the footer with another waiting row.
    const showWaiting = Boolean(phase && active(phase) && newerPhase && activeRun
      && ['running', 'waiting', 'pending'].includes(activeRun.status) && !hasLive)
    const changedRunIds = new Set<string>(), wanted = new Map<string, { fields: readonly unknown[]; item: ExecutionViewItem }>()
    const intern = (item: ExecutionViewItem, fields: readonly unknown[]): ExecutionViewItem => {
      const previous = this.items.get(item.key)
      const result = previous && sameExecutionSnapshot(previous.fields, fields) ? previous.item : item
      wanted.set(item.key, { fields, item: result })
      if (result !== previous?.item) { const runId = executionItemRunId(result); if (runId) changedRunIds.add(runId) }
      return result
    }
    const view: ExecutionViewItem[] = [], emitted = new Set<string>(), processes = new Map<string, Extract<ExecutionViewItem, { kind: 'process' }>>()
    let replyStartId = 'initial'
    const appendIdentity = (node: TaskFlowNode) => {
      const key = `header:${node.runId || `reply:${replyStartId}`}`
      if (emitted.has(key)) return
      const run = node.runId ? runs.get(node.runId) : undefined
      view.push(intern({ key, kind: 'header', runId: node.runId, run }, ['header', run?.responseMode, run?.status, run?.startedAt, run?.completedAt, run?.updatedAt, run?.executionSegments]))
      emitted.add(key)
    }
    for (const source of flow) {
      const node = source.kind === 'node' ? source.node : source.nodes[0]
      if (node.kind === 'input') replyStartId = node.id
      else appendIdentity(node)
      const reserveFooter = source.kind === 'node' && source.node.kind === 'answer'
        && lastByGroup.get(groupByKey.get(source.key)!) === source.key
        && !(showWaiting && source.node.runId === state.activeRunId)
      let thinkingDurationMs: number | undefined
      if (source.kind === 'node' && source.node.kind === 'thinking') {
        const recorded = source.node.turnId ? this.options.resolveTurn?.(source.node.turnId)?.metadata?.thinking?.durationMs : undefined
        const original = state.nodes[source.node.id]
        // A replayed committed item can have one timestamp for its entire
        // lifetime. Absence of timing is different from a measured zero.
        thinkingDurationMs = recorded !== undefined && Number.isFinite(recorded) && recorded >= 0 ? recorded
          : original && original.updatedAt > original.createdAt ? original.updatedAt - original.createdAt : undefined
      }
      const item = source.kind === 'work' ? intern(source, ['work', source.tail, ...source.nodes])
        : intern({ ...source, finalDelivery: finalDelivery(source.node), reserveFooter, thinkingDurationMs, inputVersion: this.options.nodeVersion?.(source.node) }, ['node', source.node, finalDelivery(source.node), reserveFooter, thinkingDurationMs, this.options.nodeVersion?.(source.node)])
      const parentRun = processParents.get(item.key)
      if (!parentRun) { view.push(item); continue }
      let process = processes.get(parentRun)
      if (!process) { process = { key: `process:${parentRun}`, kind: 'process', runId: parentRun, children: [] }; processes.set(parentRun, process); view.push(process) }
      process.children.push(item)
    }
    for (let i = 0; i < view.length; i++) { const item = view[i]; if (item.kind === 'process') view[i] = intern(item, ['process', ...item.children]) }
    if (showWaiting && phase && activeRun) {
      appendIdentity(phase)
      view.push(intern({ key: `waiting:${activeRun.id}`, kind: 'waiting', node: phase }, ['waiting', phase]))
    }
    const live = state.activeRunId && (hasLive || activeRun && ['running', 'waiting', 'pending'].includes(activeRun.status))
    // Normal-flow ownership lasts as long as the visible run structure does.
    // Terminal labels must not migrate a whole reply through virtual estimates.
    const liveRunId = this.retainedLiveRunId || (live ? state.activeRunId : undefined)
    const firstLive = liveRunId ? view.findIndex(item => executionItemRunId(item) === liveRunId) : -1
    const newlyFoldedRunIds = [...foldedRuns].filter(id => !this.foldedRuns.has(id))
    this.foldedRuns = foldedRuns; this.items = wanted
    const snapshot: ExecutionViewSnapshot = { conversationId: state.conversationId, items: view, liveStart: firstLive < 0 ? view.length : firstLive, initialPaint, revision: state.revision, newlyFoldedRunIds }
    return { snapshot, structureChanged: !sameExecutionSnapshot(previousKeys, [...wanted.keys()]), changedRunIds: [...changedRunIds] }
  }
}
