import {
  browserToolGroupKind,
  groupedToolStatus,
  linearFlowGapBefore,
  linearTaskFlowItems,
  phaseTitle,
} from '@fluxagent/presentation'
import { type ChangeSummary } from '@kailoongos/contracts/agentTypes'
import {
  type AgentAttachment,
  type ToolCall,
  type ToolResult,
} from '@kailoongos/contracts/agentTypes'
import {
  browserToolActionTitle,
  browserToolResultDetail,
  normalizeThinkingContent,
  renderThinkingContent,
  renderMarkdown,
  renderDiffPreview,
  toolDisplayName,
} from './richContent'
import type { TaskFlowNode } from '@fluxagent/presentation'
import { createBrandIcon } from './brandIcons'
import { formatNumber, t, type MessageKey } from '@fluxagent/i18n'
import { toolActivityIcon, toolActivitySummary } from './toolActivityPresentation'
import type { RetrievalViewOptions } from './retrievalView'
import { createToolResultView } from './toolResultView'
import { scrollFadeEdges } from './scrollFade'

export {
  browserToolGroupKind,
  groupedToolStatus,
  linearFlowGapBefore,
  linearTaskFlowItems,
  phaseTitle,
}
export type { LinearFlowGap, LinearTaskFlowItem, LinearToolGroupKind } from '@fluxagent/presentation'

export interface LinearTaskFlowTool extends RetrievalViewOptions {
  call: ToolCall
  result?: ToolResult
  onPreviewDiff?: (change: ChangeSummary) => void
  onOpenBrowser?: () => void
  createImagePreview?: (attachment: AgentAttachment) => HTMLElement
}

export function shouldDeferCanonicalTaskFlowRender(input: {
  force?: boolean
  streamingAnswer: boolean
  streamingReasoning: boolean
}): boolean {
  return !input.force && (input.streamingAnswer || input.streamingReasoning)
}

export function shouldUpdateLinearAnswerInPlace(node: Pick<TaskFlowNode, 'kind' | 'status' | 'settled'>, hasExistingAnswer: boolean): boolean {
  return hasExistingAnswer && node.kind === 'answer' && node.status === 'running' && !node.settled
}

const TERMINAL_RUN_STATUSES = new Set(['completed', 'partial', 'failed', 'cancelled'])
const reasoningOverflowObservers = new WeakMap<HTMLElement, ResizeObserver>()

export function isFinalDeliveryAnswer(input: {
  nodeKind: TaskFlowNode['kind']
  nodeId: string
  runId?: string
  finalAnswerId?: string
  runStatus?: string
  hasToolCalls?: boolean
  interrupted?: boolean
}): boolean {
  return Boolean(
    input.nodeKind === 'answer'
    && input.runId
    && input.finalAnswerId === input.nodeId
    && input.runStatus
    && TERMINAL_RUN_STATUSES.has(input.runStatus)
    && input.hasToolCalls !== true
    && input.interrupted !== true,
  )
}

function disclosureChevron(): HTMLElement {
  const chevron = document.createElement('span')
  chevron.className = 'linear-disclosure-chevron'
  chevron.setAttribute('aria-hidden', 'true')
  chevron.append(createBrandIcon('chevron', { width: 16, height: 16 }))
  return chevron
}

function toggleDisclosure(root: HTMLElement, expanded: boolean): void {
  root.classList.toggle('expanded', expanded)
  root.querySelector<HTMLElement>('.linear-disclosure-row')?.setAttribute('aria-expanded', String(expanded))
  const body = root.querySelector<HTMLElement>('.linear-disclosure-body')
  body?.setAttribute('aria-hidden', String(!expanded))
  if (body) body.inert = !expanded
  const expandLabel = root.querySelector<HTMLElement>('.linear-reasoning-expand-label')
  if (expandLabel) expandLabel.textContent = expanded ? t('common.collapse') : t('common.expand')
  scheduleReasoningOverflowSync(root)
}

export function reasoningBodyOverflows(
  dimensions: Pick<HTMLElement, 'scrollHeight' | 'clientHeight'>,
): boolean {
  return dimensions.scrollHeight > dimensions.clientHeight + 1
}

export function reasoningFollowStateFromScroll(
  dimensions: Pick<HTMLElement, 'scrollHeight' | 'scrollTop' | 'clientHeight'>,
): boolean {
  return dimensions.scrollHeight - dimensions.scrollTop - dimensions.clientHeight <= 2
}

function syncReasoningScrollFade(body: HTMLElement): void {
  const edges = body.classList.contains('has-overflow')
    ? scrollFadeEdges(body) : { top: false, bottom: false }
  body.classList.toggle('can-scroll-up', edges.top)
  body.classList.toggle('can-scroll-down', edges.bottom)
}

export function reasoningScrollHandoffDelta(input: {
  deltaY: number
  deltaMode: number
  source: Pick<HTMLElement, 'scrollHeight' | 'scrollTop' | 'clientHeight'>
  transcript: Pick<HTMLElement, 'scrollHeight' | 'scrollTop' | 'clientHeight'>
}): number {
  const unit = input.deltaMode === 1
    ? 16
    : input.deltaMode === 2
      ? Math.max(1, input.transcript.clientHeight)
      : 1
  const delta = input.deltaY * unit
  if (!Number.isFinite(delta) || delta === 0) return 0
  const sourceAtStart = input.source.scrollTop <= 1
  const sourceAtEnd = input.source.scrollHeight - input.source.scrollTop - input.source.clientHeight <= 1
  const transcriptAtStart = input.transcript.scrollTop <= 0
  const transcriptAtEnd = input.transcript.scrollHeight - input.transcript.scrollTop - input.transcript.clientHeight <= 1
  if (delta < 0 && sourceAtStart && !transcriptAtStart) return delta
  if (delta > 0 && sourceAtEnd && !transcriptAtEnd) return delta
  return 0
}

function syncReasoningOverflow(root: HTMLElement): void {
  const body = root.querySelector<HTMLElement>('.linear-reasoning-body')
  if (!body) return
  const overflows = root.classList.contains('expanded')
    && body.clientHeight > 0
    && reasoningBodyOverflows(body)
  body.classList.toggle('has-overflow', overflows)
  if (!overflows) body.scrollTop = 0
  syncReasoningScrollFade(body)
}

function scheduleReasoningOverflowSync(root: HTMLElement): void {
  const previousFrame = Number(root.dataset.reasoningOverflowFrame || 0)
  if (previousFrame) window.cancelAnimationFrame(previousFrame)
  const frame = window.requestAnimationFrame(() => {
    delete root.dataset.reasoningOverflowFrame
    syncReasoningOverflow(root)
  })
  root.dataset.reasoningOverflowFrame = String(frame)
}

function observeReasoningOverflow(root: HTMLElement, body: HTMLElement): void {
  if (typeof ResizeObserver === 'undefined') {
    scheduleReasoningOverflowSync(root)
    return
  }
  const observer = new ResizeObserver(() => scheduleReasoningOverflowSync(root))
  observer.observe(body)
  reasoningOverflowObservers.set(root, observer)
  scheduleReasoningOverflowSync(root)
}

export function reasoningDurationLabel(
  node: Pick<TaskFlowNode, 'createdAt' | 'updatedAt' | 'status' | 'settled'>,
  now = Date.now(),
): string {
  const running = node.status === 'running' && !node.settled
  const endedAt = running ? now : node.updatedAt
  const seconds = Math.max(1, Math.round(Math.max(0, endedAt - node.createdAt) / 1_000))
  return t('taskFlow.thinkingSeconds', { seconds: formatNumber(seconds) })
}

function stopReasoningDurationTicker(root: HTMLElement | null): void {
  if (!root) return
  const timer = Number(root.dataset.reasoningDurationTimer || 0)
  if (timer) window.clearInterval(timer)
  delete root.dataset.reasoningDurationTimer
}

function syncReasoningDuration(root: HTMLElement, node: TaskFlowNode): void {
  const duration = root.querySelector<HTMLElement>('.linear-reasoning-duration')
  if (!duration) return
  root.dataset.reasoningCreatedAt = String(node.createdAt)
  root.dataset.reasoningUpdatedAt = String(node.updatedAt)
  duration.textContent = reasoningDurationLabel(node)
  const running = node.status === 'running' && !node.settled
  if (!running) {
    stopReasoningDurationTicker(root)
    return
  }
  if (root.dataset.reasoningDurationTimer) return
  const timer = window.setInterval(() => {
    if (!root.isConnected || !root.classList.contains('running')) {
      stopReasoningDurationTicker(root)
      return
    }
    duration.textContent = reasoningDurationLabel({
      createdAt: Number(root.dataset.reasoningCreatedAt),
      updatedAt: Number(root.dataset.reasoningUpdatedAt),
      status: 'running',
      settled: false,
    })
  }, 1_000)
  root.dataset.reasoningDurationTimer = String(timer)
}

export function nextReasoningDisclosureState(input: {
  running: boolean
  expanded: boolean
  userExpanded?: boolean
}): { expanded: boolean; userExpanded: boolean } {
  const expanded = !input.expanded
  return { expanded, userExpanded: expanded }
}

function scrollReasoningToLatest(root: HTMLElement): void {
  window.requestAnimationFrame(() => {
    const body = root.querySelector<HTMLElement>('.linear-reasoning-body')
    syncReasoningOverflow(root)
    if (body?.classList.contains('has-overflow') && root.dataset.reasoningFollowLatest !== 'false') {
      body.scrollTop = body.scrollHeight
      syncReasoningScrollFade(body)
    }
  })
}

function createReasoningNode(node: TaskFlowNode): HTMLElement {
  const content = normalizeThinkingContent(node.content)
  const root = document.createElement('section')
  root.className = 'linear-reasoning linear-disclosure'
  const row = document.createElement('button')
  row.type = 'button'
  row.className = 'linear-disclosure-row'
  const leading = document.createElement('span')
  leading.className = 'linear-disclosure-leading linear-reasoning-leading'
  const icon = document.createElement('span')
  icon.className = 'linear-reasoning-icon'
  icon.append(createBrandIcon('brain', { width: 14, height: 14, 'stroke-width': 1.7, 'aria-hidden': 'true' }))
  leading.append(icon)
  row.append(leading)
  const title = document.createElement('strong')
  title.className = 'linear-disclosure-title'
  title.textContent = t('taskFlow.reasoning')
  const duration = document.createElement('span')
  duration.className = 'linear-reasoning-duration'
  const expandAction = document.createElement('span')
  expandAction.className = 'linear-reasoning-expand-action'
  const expandLabel = document.createElement('span')
  expandLabel.className = 'linear-reasoning-expand-label'
  expandLabel.textContent = t('common.expand')
  expandAction.append(expandLabel, disclosureChevron())
  row.append(title, expandAction, duration)
  const body = document.createElement('div')
  body.className = 'linear-disclosure-body'
  const bodyFrame = document.createElement('div')
  bodyFrame.className = 'linear-disclosure-body-inner linear-reasoning-frame'
  const bodyInner = document.createElement('div')
  bodyInner.className = 'linear-reasoning-body'
  renderThinkingContent(bodyInner, content || t('taskFlow.thinking'), node.status === 'running' && !node.settled)
  bodyFrame.append(bodyInner)
  body.append(bodyFrame)
  root.append(row, body)
  observeReasoningOverflow(root, bodyInner)
  const running = node.status === 'running' && !node.settled
  root.dataset.status = node.status
  root.dataset.userExpanded = 'false'
  root.dataset.reasoningFollowLatest = 'true'
  root.classList.toggle('running', running)
  toggleDisclosure(root, false)
  syncReasoningDuration(root, node)
  if (running) scrollReasoningToLatest(root)
  bodyInner.addEventListener('scroll', () => {
    syncReasoningScrollFade(bodyInner)
    root.dataset.reasoningFollowLatest = String(reasoningFollowStateFromScroll(bodyInner))
  }, { passive: true })
  bodyInner.addEventListener('wheel', event => {
    if (event.deltaY < 0) root.dataset.reasoningFollowLatest = 'false'
    const transcript = root.closest<HTMLElement>('.transcript')
    if (!transcript) return
    const delta = reasoningScrollHandoffDelta({
      deltaY: event.deltaY,
      deltaMode: event.deltaMode,
      source: bodyInner,
      transcript,
    })
    if (delta === 0) return
    event.preventDefault()
    transcript.scrollTop += delta
  }, { passive: false })
  row.addEventListener('click', () => {
    const next = nextReasoningDisclosureState({
      running: root.classList.contains('running'),
      expanded: root.classList.contains('expanded'),
      userExpanded: root.dataset.userExpanded === undefined ? undefined : root.dataset.userExpanded === 'true',
    })
    root.dataset.userExpanded = String(next.userExpanded)
    toggleDisclosure(root, next.expanded)
  })
  return root
}

function safeJson(value: string | undefined): unknown {
  if (!value) return undefined
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

function compactText(value: unknown, limit = 132): string {
  if (typeof value !== 'string') return ''
  return value.replace(/\s+/g, ' ').trim().slice(0, limit)
}


const TASK_PLAN_TOOLS = new Set(['create_tasks', 'update_task'])

export function isTaskPlanTool(name: string): boolean {
  return TASK_PLAN_TOOLS.has(name)
}

function taskStatusLabel(status: unknown): string {
  const key = ({ pending: 'taskFlow.update.waiting', in_progress: 'taskFlow.update.started', completed: 'taskFlow.update.completed', failed: 'taskFlow.update.failed' } as Record<string, MessageKey>)[String(status || '')] || 'taskFlow.update.other'
  return t(key)
}

function taskPlanSummary(call: ToolCall, result?: ToolResult): { title: string; summary: string } {
  if (call.name === 'create_tasks') {
    const tasks = Array.isArray(call.arguments.tasks)
      ? call.arguments.tasks.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      : []
    const firstTitle = compactText(tasks[0]?.title, 72)
    return {
      title: t('taskFlow.plan.create'),
      summary: firstTitle || t('taskFlow.plan.prepare'),
    }
  }
  const output = safeJson(result?.output)
  const outputTitle = output && typeof output === 'object' ? compactText((output as Record<string, unknown>).title, 88) : ''
  return {
    title: t('taskFlow.plan.update'),
    summary: `${taskStatusLabel(call.arguments.status)}${outputTitle ? ` · ${outputTitle}` : ''}`,
  }
}

function toolIcon(name: string): string {
  return toolActivityIcon(name)
}

function toolStatusLabel(status: TaskFlowNode['status'], result?: ToolResult): string {
  if (status === 'paused') return t('taskFlow.status.paused')
  if (result?.interruption?.kind === 'pause') return t('taskFlow.status.interrupted')
  if (status === 'running') return t('taskFlow.status.running')
  if (status === 'waiting') return t('taskFlow.status.waiting')
  if (status === 'failed') return t('taskFlow.status.failed')
  if (status === 'cancelled' || status === 'interrupted') return t('taskFlow.status.stopped')
  return t('taskFlow.status.completed')
}

function toolPresentation(node: TaskFlowNode, tool: LinearTaskFlowTool): {
  title: string
  summary: string
} {
  const { call, result } = tool
  const plan = isTaskPlanTool(call.name) ? taskPlanSummary(call, result) : undefined
  const title = plan?.title || (call.name === 'run_command' ? compactText(call.arguments.display_title, 72) : '')
    || browserToolActionTitle(call.name) || toolDisplayName(call.name)
  const browserDetail = browserToolResultDetail(call.name, result)
  const change = result?.changeSummary
  const interruption = node.status === 'paused' || node.status === 'cancelled' || node.status === 'interrupted'
    ? toolStatusLabel(node.status, result) : ''
  const failure = node.status === 'failed' || result?.isError ? toolActivitySummary(call, result, node.status) : ''
  const summary = interruption || failure || plan?.summary || browserDetail
    || (change ? `${change.path} · +${change.addedLines ?? 0} −${change.removedLines ?? 0}` : '')
    || toolActivitySummary(call, result, node.status)
  return { title, summary }
}

function updateToolBody(host: HTMLElement, tool: LinearTaskFlowTool, status?: TaskFlowNode['status']): void {
  host.replaceChildren(createToolResultView(tool.call, tool.result, { renderMarkdown, renderDiffPreview, onPreviewDiff: tool.onPreviewDiff, onOpenBrowser: tool.onOpenBrowser, createImagePreview: tool.createImagePreview, onOpenResource: tool.onOpenResource, createResourceIcon: tool.createResourceIcon, status }))
}

function createToolNode(node: TaskFlowNode, tool: LinearTaskFlowTool): HTMLElement {
  const presentation = toolPresentation(node, tool)
  const root = document.createElement('section')
  root.className = `linear-tool linear-disclosure status-${node.status}`
  root.classList.toggle('linear-plan-audit', isTaskPlanTool(tool.call.name))
  root.dataset.toolId = node.callId || tool.call.id
  const row = document.createElement('button')
  row.type = 'button'
  row.className = 'linear-disclosure-row linear-tool-row'
  const leading = document.createElement('span')
  leading.className = 'linear-disclosure-leading'
  const icon = document.createElement('span')
  icon.className = 'linear-tool-icon'
  icon.dataset.toolName = tool.call.name
  icon.innerHTML = toolIcon(tool.call.name)
  const chevron = disclosureChevron()
  chevron.classList.add('linear-tool-chevron')
  leading.append(icon)
  const title = document.createElement('strong')
  title.className = 'linear-disclosure-title'
  title.textContent = presentation.title
  const separator = document.createElement('span')
  separator.className = 'linear-disclosure-separator'
  separator.setAttribute('aria-hidden', 'true')
  const summary = document.createElement('span')
  summary.className = 'linear-disclosure-summary'
  summary.textContent = presentation.summary
  const status = document.createElement('span')
  status.className = 'visually-hidden'
  status.textContent = toolStatusLabel(node.status, tool.result)
  row.append(leading, title, chevron, separator, summary, status)
  const body = document.createElement('div')
  body.className = 'linear-disclosure-body'
  const bodyInner = document.createElement('div')
  bodyInner.className = 'linear-disclosure-body-inner linear-tool-body'
  updateToolBody(bodyInner, tool, node.status)
  body.append(bodyInner)
  root.append(row, body)
  toggleDisclosure(root, false)
  row.onclick = () => {
    const expanded = !root.classList.contains('expanded')
    root.dataset.userExpanded = String(expanded)
    toggleDisclosure(root, expanded)
  }
  return root
}

/** Standalone disclosure for the child-agent inspector. */
export function createLinearToolNode(node: TaskFlowNode, tool: LinearTaskFlowTool): HTMLElement {
  return createToolNode(node, tool)
}

/** Standalone reasoning disclosure for the child-agent inspector. */
export function createLinearReasoningNode(node: TaskFlowNode): HTMLElement {
  return createReasoningNode(node)
}

export function approvalNodeTitle(status: TaskFlowNode['status']): string {
  if (status === 'completed') return t('taskFlow.approval.confirmed')
  if (status === 'cancelled' || status === 'interrupted') return t('taskFlow.approval.cancelled')
  if (status === 'failed') return t('taskFlow.approval.failed')
  return t('taskFlow.approval.waiting')
}

export function createFallbackLinearMessage(node: TaskFlowNode, role: 'user' | 'assistant'): HTMLElement {
  const row = document.createElement('article')
  row.className = `message-row ${role}${node.status === 'running' ? ' streaming' : ''}`
  if (node.turnId) row.dataset.turnId = node.turnId
  const content = document.createElement('div')
  content.className = 'message-content'
  if (role === 'assistant') renderMarkdown(content, node.content || '…', node.status === 'running')
  else content.textContent = node.content
  row.append(content)
  return row
}
