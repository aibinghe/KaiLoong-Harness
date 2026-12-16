import type { TaskFlowProjectionState } from '@fluxagent/presentation'
export interface ConversationNavigatorTaskItem {
  kind: 'input' | 'answer'
  runId: string
  finalDelivery?: boolean
}

export interface ConversationNavigatorTaskPair {
  inputIndex: number
  answerIndex?: number
}

export interface ConversationNavigatorMarkerVisual {
  opacity: number
  scaleX: number
  tone: 'focus' | 'near' | 'mid' | 'far' | 'idle'
}

export const conversationNavigatorMinimumItems = 4

export function compactConversationNavigatorText(value: string, limit = 110): string {
  const compact = value.replace(/\s+/g, ' ').trim()
  if (compact.length <= limit) return compact
  return `${compact.slice(0, Math.max(1, limit - 1)).trimEnd()}…`
}

export function conversationNavigatorMarkerVisual(
  itemIndex: number,
  interactionIndex?: number,
): ConversationNavigatorMarkerVisual {
  if (interactionIndex === undefined) return { opacity: 0.4, scaleX: 0.2308, tone: 'idle' }
  const distance = Math.abs(itemIndex - interactionIndex)
  if (distance === 0) return { opacity: 1, scaleX: 1, tone: 'focus' }
  if (distance === 1) return { opacity: 0.4, scaleX: 0.7692, tone: 'near' }
  if (distance === 2) return { opacity: 0.4, scaleX: 0.5385, tone: 'mid' }
  if (distance === 3) return { opacity: 0.4, scaleX: 0.3846, tone: 'far' }
  return { opacity: 0.4, scaleX: 0.2308, tone: 'idle' }
}

export function activeConversationNavigatorIndices(
  offsets: number[],
  scrollTop: number,
  clientHeight: number,
  topInset = 16,
): number[] {
  const viewportTop = scrollTop + topInset
  const viewportBottom = scrollTop + clientHeight
  return offsets.flatMap((offset, index) => {
    const nextOffset = offsets[index + 1] ?? Number.POSITIVE_INFINITY
    return offset < viewportBottom && nextOffset > viewportTop ? [index] : []
  })
}

export function pairConversationNavigatorTasks(
  items: ConversationNavigatorTaskItem[],
): ConversationNavigatorTaskPair[] {
  const pairs: ConversationNavigatorTaskPair[] = []
  let current: ConversationNavigatorTaskPair | undefined
  let hasFinalAnswer = false
  items.forEach((item, index) => {
    if (item.kind === 'input') {
      current = { inputIndex: index, answerIndex: undefined }
      pairs.push(current)
      hasFinalAnswer = false
    } else if (current && (item.finalDelivery || !hasFinalAnswer)) {
      current.answerIndex = index
      hasFinalAnswer ||= Boolean(item.finalDelivery)
    }
  })
  return pairs
}

export interface ConversationNavigatorDirectoryEntry {
  nodeId: string
  turnId?: string
  answerNodeId?: string
  title: string
  summary: string
}

/** The directory is derived from message facts, including rows outside the DOM window. */
export function conversationNavigatorDirectory(flow: TaskFlowProjectionState): ConversationNavigatorDirectoryEntry[] {
  const entries: ConversationNavigatorDirectoryEntry[] = []
  let current: ConversationNavigatorDirectoryEntry | undefined
  for (const id of flow.order) {
    const node = flow.nodes[id]
    if (node?.kind === 'input') {
      current = { nodeId: node.id, turnId: node.turnId, title: compactConversationNavigatorText(node.content, 64), summary: '' }
      entries.push(current)
    } else if (node?.kind === 'answer' && current && node.content.trim()) {
      current.answerNodeId = node.id
      // Bound summary work even when a single streamed answer grows to megabytes.
      current.summary = compactConversationNavigatorText(node.content.slice(0, 1024), 168)
    }
  }
  return entries
}
