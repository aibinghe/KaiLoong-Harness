import { createElement as h, Fragment, memo, useCallback, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { brandIconNodes, type BrandIconName } from '@fluxagent/renderer/brandIcons'
import type { ChildAgentSnapshot } from '@kailoongos/contracts/childAgentTypes'
import { childAgentAccessibleLabel } from '@kailoongos/contracts/childAgentTypes'
import type { ChildConversationItem, ChildToolActivity } from '@fluxagent/presentation'
import { toolResultCallStatus } from '@kailoongos/contracts/toolResultData'
import { type TaskFlowNode } from '@fluxagent/presentation'
import { ReactMarkdown, ReactThinkingContent, disposeRichContent, withDeferredRichContentMounts } from '@fluxagent/renderer/richContent'
import { createLinearToolNode } from '@fluxagent/renderer/linearTaskFlow'
import { formatNumber, t } from '@fluxagent/i18n'

export const childAgentColors: Record<ChildAgentSnapshot['color'], string> = {
  blue: '#527cba', teal: '#428b80', violet: '#8a70b1', amber: '#ba8d3e',
  rose: '#b66e83', cyan: '#4a90a5', lime: '#819650', orange: '#ba8052',
}
export interface ChildAgentListRow {
  agentId: string
  name: string
  roleLabel: string
  color: ChildAgentSnapshot['color']
  status: string
  running: boolean
}
function brandGlyph(name: BrandIconName, size = 14): ReactElement {
  return h('svg', { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', strokeWidth: 1.7,
    strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false', 'data-flux-icon': name, className: 'flux-icon' },
  brandIconNodes(name).map(([tag, attributes], index) => h(tag, { ...attributes, key: index })))
}
const ChildAgentRow = memo(function ChildAgentRow({ row, onSelect }: { row: ChildAgentListRow; onSelect: (agentId: string) => void }): ReactElement {
  return h('button', { type: 'button', className: 'child-agent-row', 'data-agent-id': row.agentId, onClick: () => onSelect(row.agentId) },
    h('span', { className: 'child-agent-identity', 'aria-label': childAgentAccessibleLabel(row) },
      h('span', { className: 'child-agent-role' }, row.roleLabel),
      h('span', { className: 'child-agent-color', style: { backgroundColor: childAgentColors[row.color] }, 'aria-hidden': 'true' }),
      h('strong', null, row.name)),
    h('small', null, row.status), h('span', { className: 'child-row-arrow', 'aria-hidden': 'true' }, brandGlyph('chevron')))
}, (left, right) => left.onSelect === right.onSelect && left.row.agentId === right.row.agentId
  && left.row.name === right.row.name && left.row.roleLabel === right.row.roleLabel
  && left.row.color === right.row.color && left.row.status === right.row.status)

export function ChildAgentList({ rows, onSelect }: { rows: readonly ChildAgentListRow[]; onSelect: (agentId: string) => void }): ReactElement {
  if (!rows.length) return h('p', { className: 'child-list-empty' }, t('child.empty'))
  return h(Fragment, null, [true, false].flatMap(running => {
    const group = rows.filter(row => row.running === running)
    return group.length ? [h('h3', { key: running ? 'running' : 'finished' }, t(running ? 'child.group.running' : 'child.group.finished')),
      ...group.map(row => h(ChildAgentRow, { key: `agent:${row.agentId}`, row, onSelect }))] : []
  }))
}

const activityIcon = brandGlyph('tool', 17)
const brainIcon = brandGlyph('brain')

function ChildReasoning({ source, durationMs, itemId, ui }: { source: string; durationMs?: number; itemId: string; ui: ChildTranscriptUiState }): ReactElement {
  const [expanded, setExpanded] = useState(() => ui.reasoning.has(itemId))
  const body = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState({ active: false, top: false, bottom: false })
  const syncOverflow = useCallback(() => {
    const element = body.current
    if (!element) return
    const active = expanded && element.scrollHeight > element.clientHeight + 1
    const next = { active, top: active && element.scrollTop > 1, bottom: active && element.scrollHeight - element.clientHeight - element.scrollTop > 1 }
    setOverflow(previous => previous.active === next.active && previous.top === next.top && previous.bottom === next.bottom ? previous : next)
  }, [expanded])
  useLayoutEffect(() => {
    const element = body.current
    if (!expanded || !element) return
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(syncOverflow)
    observer?.observe(element)
    const frame = requestAnimationFrame(syncOverflow)
    return () => { cancelAnimationFrame(frame); observer?.disconnect() }
  }, [expanded, source, syncOverflow])
  const toggle = () => { const next = !expanded; if (next) ui.reasoning.add(itemId); else ui.reasoning.delete(itemId); setExpanded(next) }
  const realSeconds = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0
    ? Math.max(1, Math.round(durationMs / 1000))
    : undefined
  return h('section', { className: `linear-reasoning linear-disclosure${expanded ? ' expanded' : ''}`, 'data-status': 'completed', 'data-user-expanded': String(expanded) },
    h('button', { type: 'button', className: 'linear-disclosure-row', 'aria-expanded': expanded, onClick: toggle },
      h('span', { className: 'linear-disclosure-leading linear-reasoning-leading' }, h('span', { className: 'linear-reasoning-icon' }, brainIcon)),
      h('strong', { className: 'linear-disclosure-title' }, t('taskFlow.reasoning')),
      h('span', { className: 'linear-reasoning-expand-action' }, h('span', { className: 'linear-reasoning-expand-label' }, t(expanded ? 'common.collapse' : 'common.expand')),
        h('span', { className: 'linear-disclosure-chevron', 'aria-hidden': 'true' }, brandGlyph('chevron', 16))),
      realSeconds !== undefined
        ? h('span', { className: 'linear-reasoning-duration' }, t('taskFlow.thinkingSeconds', { seconds: formatNumber(realSeconds) }))
        : null),
    h('div', { className: 'linear-disclosure-body', 'aria-hidden': !expanded, inert: !expanded },
      h('div', { className: 'linear-disclosure-body-inner linear-reasoning-frame' },
        h('div', { ref: body, className: `linear-reasoning-body${expanded && overflow.active ? ' has-overflow' : ''}${expanded && overflow.top ? ' can-scroll-up' : ''}${expanded && overflow.bottom ? ' can-scroll-down' : ''}`, onScroll: syncOverflow }, h(ReactThinkingContent, { source, expanded })))))
}

interface DisclosureState { expanded: boolean; userExpanded?: string }
export interface ChildTranscriptUiState {
  tools: Set<string>
  reasoning: Set<string>
  nativeTools: Map<string, DisclosureState[]>
}
export function createChildTranscriptUiState(): ChildTranscriptUiState {
  return { tools: new Set(), reasoning: new Set(), nativeTools: new Map() }
}
/** Tool widgets retain their native interactions in an explicitly owned island. */
const NativeChildTool = memo(function NativeChildTool({ tool, itemKey, ui }: { tool: ChildToolActivity; itemKey: string; ui: ChildTranscriptUiState }): ReactElement {
  const host = useRef<HTMLDivElement>(null)
  const disclosure = useRef<DisclosureState[]>(ui.nativeTools.get(itemKey) || [])
  useLayoutEffect(() => {
    const status = tool.result ? toolResultCallStatus(tool.result) : 'running'
    const execution: TaskFlowNode = { id: tool.call.id, callId: tool.call.id, toolName: tool.call.name, ordinal: 0, kind: 'tool', phase: 'execution', status, content: '', createdAt: 0, updatedAt: 0, settled: Boolean(tool.result) }
    const node = withDeferredRichContentMounts(() => createLinearToolNode(execution, tool))
    const disclosures = [node, ...node.querySelectorAll<HTMLElement>('.linear-disclosure')].filter(element => element.classList.contains('linear-disclosure'))
    disclosures.forEach((element, index) => {
      const state = disclosure.current[index]
      if (!state) return
      element.classList.toggle('expanded', state.expanded)
      if (state.userExpanded !== undefined) element.dataset.userExpanded = state.userExpanded
      element.querySelector<HTMLElement>(':scope > .linear-disclosure-row')?.setAttribute('aria-expanded', String(state.expanded))
      const body = element.querySelector<HTMLElement>(':scope > .linear-disclosure-body')
      body?.setAttribute('aria-hidden', String(!state.expanded))
      if (body) body.inert = !state.expanded
    })
    host.current?.append(node)
    return () => {
      disclosure.current = disclosures.map(element => ({ expanded: element.classList.contains('expanded'), userExpanded: element.dataset.userExpanded }))
      ui.nativeTools.set(itemKey, disclosure.current)
      disposeRichContent(node)
      // Detach the complete native subtree. Its nested roots can safely finish
      // their deferred cleanup without React or this controller clearing them.
      node.remove()
    }
  }, [tool.call, tool.result, itemKey, ui])
  return h('div', { ref: host, className: 'child-tool-native' })
}, (left, right) => left.tool.call === right.tool.call && left.tool.result === right.tool.result && left.ui === right.ui && left.itemKey === right.itemKey)

function ChildTools({ item, summarize, ui }: { item: Extract<ChildConversationItem, { kind: 'tools' }>; summarize: (tools: ChildToolActivity[]) => string; ui: ChildTranscriptUiState }): ReactElement {
  const [expanded, setExpanded] = useState(() => ui.tools.has(item.id))
  return h('details', { className: 'child-tool-group', open: expanded, onToggle: event => { const open = (event.currentTarget as HTMLDetailsElement).open; if (open) ui.tools.add(item.id); else ui.tools.delete(item.id); setExpanded(open) } },
    h('summary', null, activityIcon, h('span', null, summarize(item.tools))),
    h('div', { className: 'child-tool-details' }, expanded ? item.tools.map((tool, index) => h(NativeChildTool, { key: `${tool.call.id}:${index}`, itemKey: `${item.id}:${tool.call.id}:${index}`, tool, ui })) : null))
}
function sameItem(left: ChildConversationItem, right: ChildConversationItem): boolean {
  if (left.kind === 'message' && right.kind === 'message') return left.turn === right.turn
  return left.kind === 'tools' && right.kind === 'tools' && left.tools.length === right.tools.length
    && left.tools.every((tool, index) => tool.call === right.tools[index].call && tool.result === right.tools[index].result)
}
const ChildTranscriptRow = memo(function ChildTranscriptRow({ item, summarize, ui }: { item: ChildConversationItem; summarize: (tools: ChildToolActivity[]) => string; ui: ChildTranscriptUiState }): ReactElement {
  return h('article', { className: `linear-flow-item child-session-item ${item.kind === 'message' ? 'linear-flow-answer' : 'linear-flow-tool'}`, 'data-item-id': item.id },
    item.kind === 'message' ? h('article', { className: `message-row ${item.turn.role}`, 'data-turn-id': item.turn.id },
      item.turn.role === 'assistant' && item.turn.metadata?.thinking?.content ? h(ChildReasoning, { source: item.turn.metadata.thinking.content, durationMs: item.turn.metadata.thinking.durationMs, itemId: item.id, ui }) : null,
      h('div', { className: 'message-content' }, item.turn.role === 'assistant' ? h(ReactMarkdown, { source: item.turn.content }) : item.turn.content))
      : h(ChildTools, { item, summarize, ui }))
}, (left, right) => left.summarize === right.summarize && left.ui === right.ui && sameItem(left.item, right.item))

export const ChildAgentTranscript = memo(function ChildAgentTranscript({ items, resultText, summarize, ui }: { items: readonly ChildConversationItem[]; resultText: string; summarize: (tools: ChildToolActivity[]) => string; ui: ChildTranscriptUiState }): ReactElement {
  const alreadyShown = resultText && items.some(item => item.kind === 'message' && item.turn.role === 'assistant' && item.turn.content.trim() === resultText)
  return h(Fragment, null, items.map(item => h(ChildTranscriptRow, { key: item.id, item, summarize, ui })),
    resultText && !alreadyShown ? h('article', { key: 'saved-result', className: 'linear-flow-item linear-flow-answer child-session-item child-saved-result' },
      h('article', { className: 'message-row assistant' }, h('div', { className: 'message-content' }, h(ReactMarkdown, { source: resultText })))) : null)
})
