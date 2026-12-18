import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { parseArgs } from 'node:util'
import { summarizeAgentRun, summarizeModelRequests } from '@kailoongos/contracts/modelUsage'
import { parseConversationEventV2 } from '@kailoongos/conversations/conversations/conversationEventStoreV2'
import { projectConversationEvents } from '@kailoongos/conversations'
import { persistedConversationFromProjectionV2 } from '@kailoongos/conversations/conversations/conversationRuntimeRepositoryV2'

const { values } = parseArgs({ options: {
  journal: { type: 'string' }, output: { type: 'string' }, manifest: { type: 'string' }, help: { type: 'boolean' },
}, strict: true })
if (values.help) {
  console.log('npm run metrics:export -- --journal /path/to/conversation.jsonl --output /path/to/metrics.json [--manifest /path/to/benchmark-manifest.json]\nReads the current V2 journal only. Does not call a provider or alter the journal. Exports metrics without conversation content.')
  process.exit(0)
}
if (!values.journal || !values.output) throw new Error('--journal and --output are required')
const inputPath = resolve(values.journal)
const outputPath = resolve(values.output)
if (inputPath === outputPath) throw new Error('Metrics output must not overwrite the journal')
const bytes = readFileSync(inputPath)
const events = bytes.toString('utf8').split('\n').filter(line => line.trim()).map((line, index) => {
  try { return parseConversationEventV2(JSON.parse(line)) }
  catch { throw new Error(`Invalid journal entry at line ${index + 1}; no report generated`) }
})
if (!events.length) throw new Error('Journal is empty')
if (new Set(events.map(event => event.conversationId)).size !== 1) throw new Error('Mixed conversation IDs')
const sequenceGaps = events.slice(1).filter((event, index) => event.seq !== events[index].seq + 1).length
const duplicateEvents = events.length - new Set(events.map(event => event.eventId)).size
if (sequenceGaps || duplicateEvents) throw new Error('Journal has sequence gaps or duplicate events; no report generated')
const projection = projectConversationEvents(events)
const conversation = persistedConversationFromProjectionV2(projection, '')
if (!conversation) throw new Error('Conversation is unavailable')
let manifest: Record<string, string | number> | undefined
if (values.manifest) {
  const declared = JSON.parse(readFileSync(resolve(values.manifest), 'utf8'))
  const strings = ['benchmarkId', 'taskId', 'agentName', 'agentRevision', 'model', 'provider', 'reasoningEffort', 'environmentDigest', 'toolsetDigest']
  const numbers = ['maxOutputTokens', 'tokenBudget', 'maxDurationMs', 'repetition', 'seed']
  if (!declared || typeof declared !== 'object' || Array.isArray(declared)
    || Object.keys(declared).some(key => !strings.includes(key) && !numbers.includes(key))
    || strings.some(key => declared[key] !== undefined && (typeof declared[key] !== 'string' || !declared[key] || declared[key].length > 256))
    || numbers.some(key => declared[key] !== undefined && (!Number.isSafeInteger(declared[key]) || declared[key] < 0))) throw new Error('Invalid benchmark manifest')
  manifest = declared
}
const requests = projection.modelRequests ?? []
const report = {
  schemaVersion: 1,
  measurement: 'client-observed-semantic-chunks',
  source: { journalSha256: createHash('sha256').update(bytes).digest('hex'), eventCount: events.length, throughSeq: projection.throughSeq,
    rewritten: events.some(event => event.type === 'conversation.rewritten'), provenance: [...new Set(events.map(event => event.provenance))] },
  declaredBenchmark: manifest,
  benchmarkScore: null,
  monetaryCost: null,
  usage: summarizeModelRequests(requests),
  unassignedModelAttempts: requests.filter(request => !request.runId || !projection.runs.some(run => run.id === request.runId)).length,
  runs: (conversation.workExecution?.runs ?? []).map(run => ({
    ...summarizeAgentRun({ ...run, recoveredFromPersistence: projection.runs.find(record => record.id === run.id)?.recoveredFromPersistence }, requests),
    recordedRunStatus: projection.runs.find(record => record.id === run.id)?.status,
  })),
  limitations: [
    'First output is a parsed non-empty chunk observed by the client, not server-side token generation time.',
    'Request settings show values sent to the provider; they do not prove upstream settings were honored.',
    'Wall-clock task/tool times and monotonic per-request durations have different measurement boundaries.',
    'Token usage can be partial or unknown. Reasoning tokens are a subset of output, cached/cache-write tokens are subsets of input.',
    'Model/parallel tool duration sums are not task wall time. Missing pause segments leave active duration unknown.',
    'This report covers this conversation; separately stored child-agent conversations must be linked before comparing whole-agent costs.',
    'Declared benchmark settings are not enforced by this exporter. Quality scores need an independent evaluator; monetary costs need a versioned price table.',
  ],
}
mkdirSync(dirname(outputPath), { recursive: true })
writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
console.log(JSON.stringify({ output: outputPath, runs: report.runs.length, attempts: report.usage.attempts, unknownUsageAttempts: report.usage.unknownUsageAttempts }))
