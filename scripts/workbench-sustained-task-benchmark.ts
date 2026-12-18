import { createServer } from 'node:http'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { performance } from 'node:perf_hooks'
import { createEmptyConfig } from '@kailoongos/models/config'
import { createProfileStorageLayout, ensureProfileStorageLayout } from '@kailoongos/profiles/profileStorageLayout'
import { ConversationRepositoryV2 } from '@kailoongos/conversations/conversations/conversationRepositoryV2'
import { ConversationRuntimeRepositoryV2 } from '@kailoongos/conversations/conversations/conversationRuntimeRepositoryV2'
import { WorkbenchRuntime } from '@fluxagent/workbench/workbench/workbenchRuntime'

const root = mkdtempSync(join(tmpdir(), 'fluxagent-sustained-'))
const rounds = Number(process.env.FLUXAGENT_STRESS_ROUNDS || 24)
const repetitions = Number(process.env.FLUXAGENT_STRESS_RUNS || 3)
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
writeFileSync(join(root, 'fixture.txt'), Array.from({length: 400}, (_, i) => `${i}: ${'fixture '.repeat(15)}`).join('\n'))
let round = 0, totalRounds = 0, requests = 0
const provider = createServer(async (request, response) => {
  let raw = ''; for await (const chunk of request) raw += chunk
  const input = raw ? JSON.parse(raw) : {}
  if (request.url?.endsWith('/models')) { response.end(JSON.stringify({data: [{id: 'stress-fixture-model'}]})); return }
  if (!input.stream) { response.end(JSON.stringify({choices: [{message: {role: 'assistant', content: 'Sustained fixture'}}]})); return }
  requests++
  response.writeHead(200, {'Content-Type': 'text/event-stream'})
  const send = (delta: unknown) => response.write(`data: ${JSON.stringify({choices: [{index: 0, delta, finish_reason: null}]})}\n\n`)
  const mode = input.tool_choice?.function?.name === 'set_response_mode'
  const tools = !mode && round < rounds
  if (mode) send({tool_calls: [{index: 0, id: `mode-${requests}`, type: 'function', function: {name: 'set_response_mode', arguments: '{"mode":"task"}'}}]})
  else {
    for (let i = 0; i < 64; i++) { send({reasoning_content: `Checking fixture ${round}:${i}. `}); await sleep(5) }
    send({content: tools ? `Read fixture batch ${round}.` : 'Sustained fixture completed.'})
    if (tools) {
      for (let i = 0; i < 4; i++) send({tool_calls: [{index: i, id: `fixture-${requests}-${i}`, type: 'function', function: {name: 'read_file', arguments: '{"path":"fixture.txt"}'}}]})
      round++; totalRounds++
    }
  }
  response.write(`data: ${JSON.stringify({choices: [{index: 0, delta: {}, finish_reason: mode || tools ? 'tool_calls' : 'stop'}], usage: {prompt_tokens: 100, completion_tokens: 50, total_tokens: 150}})}\n\n`)
  response.end('data: [DONE]\n\n')
})
await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve))
const address = provider.address() as {port: number}
const layout = createProfileStorageLayout(join(root, 'data'), join(root, 'device'), 'stress-profile')
ensureProfileStorageLayout(layout)
const runtime = new WorkbenchRuntime({workspacePath: root, storagePath: join(root, 'storage'), runtimeStoragePath: join(root, 'runtime'), profileStorage: layout,
  config: {...createEmptyConfig(), apiKey: 'local-test-only', provider: 'custom', model: 'stress-fixture-model', baseUrl: `http://127.0.0.1:${address.port}/v1`, contextWindow: 2_000_000, approvalPolicy: 'full', capabilityProfile: 'workspace-write', gitEnabled: false}, connectMcp: false})
const counts: Record<string, number> = {}, serializedBytes: Record<string, number> = {}, listenerTimes: number[] = []
const unsubscribe = runtime.subscribe(event => {
  const start = performance.now()
  const type = event.type === 'conversation-event' ? event.event.type : event.type
  counts[type] = (counts[type] || 0) + 1
  serializedBytes[type] = (serializedBytes[type] || 0) + Buffer.byteLength(JSON.stringify(event))
  listenerTimes.push(performance.now() - start)
})
const samples: {run: number; wallMs: number; p95LagMs: number; maxLagMs: number; rss: number; heap: number}[] = []
const quantile = (values: number[], q: number) => [...values].sort((a,b) => a-b)[Math.floor((values.length-1)*q)] || 0
try {
  for (let run = 0; run < repetitions; run++) {
    round = 0
    const lags: number[] = []
    let previous = performance.now()
    const heartbeat = setInterval(() => { const now = performance.now(); lags.push(Math.max(0, now - previous - 10)); previous = now }, 10)
    const start = performance.now()
    runtime.submitPrompt(`Read fixture batches, run ${run}.`)
    // Resolve the actual run promise; polling a full snapshot would distort the measurement.
    const slot = (runtime as unknown as {activeConversationRuntime: {activeRun: Promise<void> | null}}).activeConversationRuntime
    await slot.activeRun
    const deadline = performance.now() + 120_000
    while (slot.activeRun || runtime.runtime.engine.isRunning()) {
      if (performance.now() > deadline) throw new Error('Run settlement timed out')
      await sleep(10)
    }
    globalThis.gc?.()
    clearInterval(heartbeat)
    const mem = process.memoryUsage()
    samples.push({run, wallMs: performance.now() - start, p95LagMs: quantile(lags, .95), maxLagMs: Math.max(0, ...lags), rss: mem.rss, heap: mem.heapUsed})
    console.error(JSON.stringify(samples.at(-1)))
  }
  const final = runtime.getSnapshot()
  if (final.runtime.status !== 'ready' || totalRounds !== rounds * repetitions) throw new Error(`Fixture incomplete: ${totalRounds}/${rounds*repetitions}, status ${final.runtime.status}`)
  const projection = new ConversationRepositoryV2(layout.conversationsV2Root).projection(final.conversation.id)
  const restored = new ConversationRuntimeRepositoryV2(layout.conversationsV2Root, layout.profileId, projection.conversation!.workspaceId!, root).load(final.conversation.id)
  const restoredTools = restored?.workExecution?.runs.flatMap(run => Object.values(run.activities)).filter(activity => activity.kind === 'tool') ?? []
  const results = projection.items.filter(item => item.kind === 'tool_result')
  if (results.length !== totalRounds * 4 || restoredTools.length !== totalRounds * 4
    || restoredTools.some(activity => activity.status !== 'completed' || !activity.result?.includes('fixture'))) throw new Error('Durable round trip lost tool results')
  console.log(JSON.stringify({ok: true, roundTrip: {tools: restoredTools.length, toolResults: results.length}, fixture: {rounds, repetitions, tools: totalRounds*4, requests}, samples, counts, serializedBytes, listenerP95Ms: quantile(listenerTimes,.95), finalSnapshotBytes: Buffer.byteLength(JSON.stringify(final))}, null, 2))
} finally {
  unsubscribe(); await runtime.destroy(); provider.closeAllConnections(); await new Promise<void>(resolve => provider.close(() => resolve())); rmSync(root, {recursive: true, force: true})
}
