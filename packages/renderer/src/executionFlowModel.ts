import type { TaskFlowNode, TaskFlowProjectionState } from '@fluxagent/presentation'

export type ExecutionFamily = 'explore' | 'execute'
export type ExecutionItem =
  | { key: string; kind: 'node'; node: TaskFlowNode }
  | { key: string; kind: 'work'; family: ExecutionFamily; runId?: string; nodes: TaskFlowNode[]; tail: boolean }

/** Compare projection fields without serializing accumulated reasoning/tool payloads.
 * Snapshots keep primitive values so an in-place update cannot invalidate the cache.
 */
export function executionNodeSnapshot(node: TaskFlowNode): readonly unknown[] {
  return [node.id, node.anchorSeq, node.lastSeq, node.runId, node.turnId, node.responseId,
    node.callId, node.invocationId, node.toolName, node.parentId, node.ordinal, node.kind,
    node.phase, node.status, node.content, node.detail, node.createdAt, node.updatedAt, node.settled]
}

export function sameExecutionSnapshot(previous: readonly unknown[] | undefined, next: readonly unknown[]): boolean {
  return Boolean(previous && previous.length === next.length && next.every((value, index) => Object.is(value, previous[index])))
}

export const EXECUTION_STAGE_PAGE_SIZE = 20

/** Undefined start follows the newest operations; an explicit start preserves a
 * reader's position while new work arrives. Every page owns at most 20 bodies.
 */
export function executionStagePage(total: number, start?: number) {
  const latestStart = Math.max(0, total - EXECUTION_STAGE_PAGE_SIZE)
  const first = Math.min(latestStart, Math.max(0, start ?? latestStart))
  return { start: first, end: Math.min(total, first + EXECUTION_STAGE_PAGE_SIZE),
    previous: first > 0 ? Math.max(0, first - EXECUTION_STAGE_PAGE_SIZE) : undefined,
    next: first < latestStart ? Math.min(latestStart, first + EXECUTION_STAGE_PAGE_SIZE) : undefined }
}

const EXPLORATION = new Set(['read_file', 'list_directory', 'search_files', 'search_content', 'code_navigation', 'web_search', 'web_fetch', 'read_web_source'])
const EXECUTION = new Set(['run_command', 'read_terminal', 'write_terminal', 'kill_terminal'])

export function executionFamily(node: TaskFlowNode): ExecutionFamily | undefined {
  if (node.kind !== 'tool') return
  const name = node.toolName || node.content
  if (EXPLORATION.has(name)) return 'explore'
  if (EXECUTION.has(name)) return 'execute'
}

/** ZCode's consecutive work stages: real text/thought/action boundaries end a stage.
 * Identity is anchored to its first event, never to child count, status or last child.
 * Deliberately no timestamp/type sorting and no grouping across intervening messages.
 */
export function executionFlowItems(state: TaskFlowProjectionState): ExecutionItem[] {
  const result: ExecutionItem[] = []
  let boundary = false
  for (const id of state.order) {
    const node = state.nodes[id]
    if (!node || node.kind === 'phase' || (node.kind === 'tool' && (node.toolName || node.content) === 'set_response_mode')) continue
    if ((node.kind === 'thinking' || node.kind === 'answer') && !node.content.trim() && node.settled) { boundary = true; continue }
    const family = executionFamily(node)
    const previous = result.at(-1)
    if (!boundary && family && previous?.kind === 'work' && previous.family === family && previous.runId === node.runId) {
      previous.nodes.push(node)
    } else if (family) {
      result.push({ key: `work:${node.id}`, kind: 'work', family, runId: node.runId, nodes: [node], tail: false })
    } else result.push({ key: `node:${node.id}`, kind: 'node', node })
    boundary = false
  }
  const last = result.at(-1)
  if (last?.kind === 'work' && last.runId === state.activeRunId) last.tail = true
  return result
}
