/** One-time repair for local development records; never loaded by the product. */
import { copyFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { ConversationRepositoryV2 } from '@kailoongos/conversations/conversations/conversationRepositoryV2'
import { parseConversationEventV2 } from '@kailoongos/conversations/conversations/conversationEventStoreV2'
import { conversationV2IdFactory } from '@kailoongos/conversations/conversations/conversationV2Ids'

const args = process.argv.slice(2)
const rootArgument = args.find(value => value.startsWith('--root='))?.slice(7)
const id = args.find(value => value.startsWith('--conversation='))?.slice(15)
if (!rootArgument || !id) throw new Error('Expected --root=... --conversation=... [--apply]; close FluxAgent before applying.')
const root = resolve(rootArgument)
const path = join(root, 'events', `${id}.jsonl`)
const before = statSync(path)
const raw = readFileSync(path, 'utf8')
const events = raw.trimEnd().split('\n').map(line => {
  const event = parseConversationEventV2(JSON.parse(line))
  if (!event) throw new Error('Invalid event in source journal')
  return event
})
const ids = conversationV2IdFactory(id)
const turnIds = new Set(events.flatMap(event => event.type === 'turn.started' ? [event.payload.turn.id] : []))
let repaired = 0
let restoredReasoning = 0
if (args.includes('--restore-openai-reasoning')) {
  if (events.some(event => event.type === 'model.request_updated' && event.payload.request.protocol !== 'openai_chat')) throw new Error('Text reasoning recovery requires an OpenAI chat journal')
  const reasoning = new Map(events.flatMap(event => event.type === 'item.created' && event.payload.item.kind === 'reasoning' && event.payload.item.turnId && event.payload.item.payload.text
    ? [[event.payload.item.turnId, event.payload.item.payload.text] as const] : []))
  for (const event of events) if (event.type === 'turn.completed' && event.turnId && !event.payload.metadata?.rawReasoningPayload && reasoning.has(event.turnId)) {
    event.payload.metadata = { ...event.payload.metadata, rawReasoningPayload: { provider: 'openai-compatible', blocks: [], reasoningContent: reasoning.get(event.turnId)! } }
    restoredReasoning++
  }
}
for (const event of events) {
  if (event.type !== 'item.created') continue
  const item = event.payload.item
  if (item.kind !== 'tool_call' && item.kind !== 'tool_result') continue
  const owner = item.payload.operationIdentity?.turnId
  if (!owner) continue
  const turnId = ids.normalize('turn', owner)
  if (!turnIds.has(turnId)) throw new Error(`Tool owner is missing from journal: ${item.id}`)
  if (item.turnId && item.turnId !== turnId) throw new Error(`Tool ownership conflict: ${item.id}`)
  if (!item.turnId) {
    item.turnId = turnId
    event.turnId = turnId
    repaired++
  }
}
if (!args.includes('--apply')) {
  console.log(JSON.stringify({ applied: false, conversationId: id, repairableItems: repaired, restorableReasoningTurns: restoredReasoning }))
} else {
  const backup = join(root, 'repair-backups', `tool-turn-links-${Date.now()}`)
  mkdirSync(backup, { recursive: true, mode: 0o700 })
  copyFileSync(path, join(backup, `${id}.jsonl`))
  const serialized = events.map(event => JSON.stringify(event)).join('\n') + '\n'
  const temporary = `${path}.${process.pid}.repair`
  writeFileSync(temporary, serialized, { mode: 0o600 })
  const current = statSync(path)
  if (current.size !== before.size || current.mtimeMs !== before.mtimeMs) throw new Error('Journal changed during repair; source journal was not replaced.')
  renameSync(temporary, path)
  const repository = new ConversationRepositoryV2(root)
  const projection = repository.rebuild(id)
  const results = new Map(projection.items.flatMap(item => item.kind === 'tool_result' && ['completed', 'failed', 'cancelled', 'interrupted'].includes(item.status) ? [[item.payload.toolCallId, item] as const] : []))
  const completed = projection.items.flatMap(item => item.kind === 'tool_call' && item.status === 'running' && results.has(item.payload.toolCallId) ? [{
    eventId: ids.stable('repair', 'tool-completed', item.id), profileId: projection.conversation!.profileId,
    conversationId: id, workspaceId: projection.conversation!.workspaceId ?? undefined,
    runId: item.runId, turnId: item.turnId, itemId: item.id, source: 'recovery' as const, provenance: 'restored' as const,
    type: 'item.completed' as const, at: item.updatedAt, payload: { status: results.get(item.payload.toolCallId)!.status as 'completed' | 'failed' | 'cancelled' | 'interrupted', completedAt: results.get(item.payload.toolCallId)!.updatedAt },
  }] : [])
  if (completed.length) repository.append(completed)
  console.log(JSON.stringify({ applied: true, conversationId: id, repairedItems: repaired, restoredReasoningTurns: restoredReasoning, settledCalls: completed.length, backup }))
}
