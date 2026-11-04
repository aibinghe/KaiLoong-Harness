/* eslint-disable no-await-in-loop -- Replay must preserve IPC sequence and allow a paint between updates. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { WebSocket } from 'ws'
import { repositoryRoot } from './workspace-packages.mjs'

// Replay production snapshot/event contracts in an isolated, hidden Desktop.
// No model, user conversation, or installed application is modified.
const output = resolve(process.env.FLUXAGENT_LONG_RUN_QA_DIR || 'apps/desktop/generated/long-run-qa')
const profile = join(output, `profile-${Date.now()}`)
await mkdir(profile, { recursive: true })
const ports = createServer()
await new Promise(resolve => ports.listen(0, '127.0.0.1', resolve))
const port = ports.address().port
await new Promise(resolve => ports.close(resolve))
const entry = join(output, 'launch.mjs')
await writeFile(entry, `import { BrowserWindow } from 'electron'
process.on('message', event => { for (const window of BrowserWindow.getAllWindows()) window.webContents.send('desktop:runtime-event', event) })
void import(${JSON.stringify(join(repositoryRoot, 'apps/desktop/generated/main.mjs'))})
`)
const require = createRequire(join(repositoryRoot, 'package.json'))
const child = spawn(require('electron'), [`--remote-debugging-port=${port}`, `--user-data-dir=${join(profile, 'electron')}`, entry], {
  cwd: repositoryRoot, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  env: { ...process.env, FLUXAGENT_CONFIG_DIR: join(profile, 'config'), FLUXAGENT_CONVERSATIONS_DIR: join(profile, 'conversations'), FLUXAGENT_DESKTOP_QA_HIDDEN: '1', FLUXAGENT_DESKTOP_URL: '' },
})
const logs = [], errors = [], pending = new Map()
child.stdout.on('data', data => logs.push(String(data)))
child.stderr.on('data', data => logs.push(String(data)))
let socket, sequence = 0
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)) }, 20_000)
    pending.set(id, { resolve, reject, timer })
    socket.send(JSON.stringify({ id, method, params }))
  })
}
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
  return result.result.value
}
async function until(operation, label) {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    if (await operation().catch(() => false)) return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error(`Timed out: ${label}`)
}
const replay = event => new Promise((resolve, reject) => child.send(event, error => error ? reject(error) : resolve()))
const frames = () => evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
try {
  await until(async () => {
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json())
    const target = targets.find(item => item.type === 'page' && item.url.includes('index.html'))
    if (!target) return false
    socket = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject) })
    socket.on('message', raw => {
      const message = JSON.parse(raw)
      if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text)
      const item = pending.get(message.id)
      if (!item) return
      pending.delete(message.id); clearTimeout(item.timer)
      if (message.error) item.reject(new Error(message.error.message))
      else item.resolve(message.result)
    })
    return true
  }, 'hidden Desktop')
  await send('Runtime.enable')
  await until(() => evaluate('window.fluxAgentDesktop.getSnapshot().then(s => !!s.conversation.id)'), 'runtime')
  const snapshot = await evaluate('window.fluxAgentDesktop.getSnapshot()')
  const conversationId = snapshot.conversation.id
  let seq = 1000
  const turns = [], nodes = {}, order = [], runs = []
  const at = Date.now() - 3_600_000
  function node(key, kind, runId, content, extras = {}) {
    nodes[key] = { key, kind, runId, content, ordinal: order.length, anchorSeq: ++seq, lastSeq: seq, status: 'completed', settled: true, startedAt: at, updatedAt: at + 1000, ...extras }
    order.push(key)
  }
  function run(id, status = 'completed') {
    return { id, conversationId, objective: '长任务渲染验证', presentation: 'work', responseMode: 'task', status, phase: status, rootStepIds: [], steps: {}, activities: {}, startedAt: at, updatedAt: at + 1000, ...(status === 'completed' ? { completedAt: at + 1000 } : {}) }
  }
  const historyRuns = Number(process.env.FLUXAGENT_LONG_RUN_HISTORY || 40)
  for (let i = 0; i < historyRuns; i++) {
    const id = `history-${i}`
    const historicalRun = run(id)
    if (i === 0) historicalRun.executionSegments = [{ startedAt: at, endedAt: at + 400, outcome: 'paused' }, { startedAt: at + 500, endedAt: at + 1000, outcome: 'completed' }]
    runs.push(historicalRun)
    turns.push({ id: `${id}-input`, role: 'user', content: `历史任务 ${i}`, timestamp: at, metadata: { workRunId: id } })
    node(`input:${id}-input`, 'input', id, `历史任务 ${i}`, { turnId: `${id}-input` })
    const calls = Array.from({ length: 5 }, (_, t) => ({ id: `${id}-tool-${t}`, name: 'run_command', arguments: { command: `echo ${t}` } }))
    turns.push({ id: `${id}-tools`, role: 'assistant', content: '执行检查', timestamp: at, toolCalls: calls, metadata: { workRunId: id } })
    for (const [t, call] of calls.entries()) node(`tool:${call.id}`, 'tool', id, call.name, { callId: call.id, toolName: call.name, detail: JSON.stringify(call.arguments), startedAt: at + t * 180 })
    turns.push({ id: `${id}-results`, role: 'tool', content: '', timestamp: at, toolResults: calls.map(call => ({ toolCallId: call.id, name: call.name, output: 'PASS\n' + '验证输出\n'.repeat(100), isError: false })), metadata: { workRunId: id } })
    turns.push({ id: `${id}-answer`, role: 'assistant', content: `任务 ${i} 已完成。`, timestamp: at + 1000, metadata: { workRunId: id } })
    node(`answer:${id}`, 'answer', id, `任务 ${i} 已完成。`, { turnId: `${id}-answer`, startedAt: at + 900 })
  }
  runs.push(run('live', 'running'))
  turns.push({ id: 'live-input', role: 'user', content: '持续工作', timestamp: at, metadata: { workRunId: 'live' } })
  node('input:live-input', 'input', 'live', '持续工作', { turnId: 'live-input' })
  node('turn:live-turn:response:answer', 'answer', 'live', '持续输出 ', { turnId: 'live-turn', status: 'running', settled: false })
  snapshot.runtime.status = 'running'
  snapshot.runtime.runState = { phase: 'thinking', startedAt: at, updatedAt: at }
  snapshot.conversation.turns = turns
  snapshot.activity.execution = { ...snapshot.activity.execution, currentRunId: 'live', runs }
  snapshot.work.projection = { schemaVersion: 1, sessionId: conversationId, threadId: conversationId, generation: 1, revision: seq, lastSeq: seq, activeRunId: 'live', nodes, order }
  await replay({ type: 'snapshot', snapshot })
  await until(() => evaluate(`document.querySelectorAll('.task-turn-fold-region').length === ${historyRuns}`), 'history folds')
  const inspectorOpen = process.env.FLUXAGENT_LONG_RUN_INSPECTOR === '1'
  if (inspectorOpen) {
    await evaluate(`document.querySelector('#inspector-toggle').click()`)
    await until(() => evaluate(`document.querySelector('.desktop-shell').classList.contains('inspector-open')`), 'inspector')
  }
  await evaluate(`Promise.all(document.getAnimations().filter(animation => animation.effect?.target?.closest?.('[data-run-id^="history-"]')).map(animation => animation.finished.catch(() => {})))`)
  await frames()
  await evaluate(`window.longRunStats = { mutations: 0, frames: [], longTasks: [] };
    window.longRunObserver = new MutationObserver(records => { for (const record of records) {
      const target = record.target instanceof Element ? record.target : record.target.parentElement;
      if (target?.closest('[data-run-id^="history-"], .task-turn-fold-region')) window.longRunStats.mutations++;
    } });
    window.longRunObserver.observe(document.querySelector('#transcript'), { subtree: true, childList: true, attributes: true, characterData: true });
    window.longRunPerformance = new PerformanceObserver(list => { window.longRunStats.longTasks.push(...list.getEntries().map(entry => entry.duration)) });
    window.longRunPerformance.observe({ type: 'longtask' });
    window.longRunTick = time => { if (window.longRunLastFrame) window.longRunStats.frames.push(time - window.longRunLastFrame); window.longRunLastFrame = time; window.longRunFrame = requestAnimationFrame(window.longRunTick) };
    window.longRunFrame = requestAnimationFrame(window.longRunTick);
    window.longRunFold = document.querySelector('.task-turn-fold-region');`)
  await send('Profiler.enable'); await send('Profiler.start')
  const deltaCount = Number(process.env.FLUXAGENT_LONG_RUN_DELTAS || 80)
  for (let i = 0; i < deltaCount; i++) {
    await replay({ type: 'conversation-event', conversationId, event: { schemaVersion: 1, generation: 1, conversationId, threadId: conversationId, seq: ++seq, eventId: `delta-${i}`, type: 'stream.delta', at: Date.now(), runId: 'live', turnId: 'live-turn', payload: { channel: 'answer', text: `进度 ${i} ` } } })
    await frames()
  }
  // The production stream boundary flushes the throttled final chunk.
  await replay({ type: 'conversation-event', conversationId, event: { schemaVersion: 1, generation: 1, conversationId, threadId: conversationId, seq: ++seq, eventId: 'stream-end', type: 'stream.ended', at: Date.now(), runId: 'live', turnId: 'live-turn', payload: { channel: 'answer', interrupted: false } } })
  await frames()
  const { profile: cpuProfile } = await send('Profiler.stop')
  await writeFile(join(output, 'renderer.cpuprofile'), JSON.stringify(cpuProfile))
  const stats = await evaluate(`(() => { cancelAnimationFrame(window.longRunFrame); window.longRunObserver.disconnect(); window.longRunPerformance.disconnect(); return { ...window.longRunStats, foldRetained: window.longRunFold === document.querySelector('.task-turn-fold-region'), finalText: document.querySelector('[data-run-id="live"].linear-flow-answer')?.textContent, folds: document.querySelectorAll('.task-turn-fold-region').length } })()`)
  const sorted = stats.frames.sort((a, b) => a - b)
  const report = { historyRuns, nodes: order.length, deltaCount, inspectorOpen, historicalMutations: stats.mutations, foldRetained: stats.foldRetained, folds: stats.folds, frameP95Ms: sorted[Math.floor(sorted.length * .95)], maxFrameMs: sorted.at(-1), longTasks: stats.longTasks, errors }
  await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2))
  assert.equal(stats.folds, historyRuns)
  assert.match(stats.finalText, new RegExp(`进度 ${deltaCount - 1}`))
  assert.deepEqual(errors, [])
  if (process.env.FLUXAGENT_LONG_RUN_ASSERT_INCREMENTAL === '1') {
    assert.equal(stats.foldRetained, true, 'Streaming must retain historical fold identity')
    assert.equal(stats.mutations, 0, 'Streaming must not mutate completed history')
  }
  await evaluate(`window.longRunStats.mutations = 0; window.longRunObserver.observe(document.querySelector('#transcript'), { subtree: true, childList: true, attributes: true, characterData: true })`)
  const toolCount = Number(process.env.FLUXAGENT_LONG_RUN_TOOLS || 20)
  for (let i = 0; i < toolCount; i++) {
    const toolCall = { id: `live-tool-${i}`, name: 'run_command', arguments: { command: `echo ${i}` } }
    const envelope = payload => ({ schemaVersion: 1, generation: 1, conversationId, threadId: conversationId, seq: ++seq, eventId: `tool-event-${seq}`, at: Date.now(), runId: 'live', itemId: toolCall.id, payload })
    await replay({ type: 'conversation-event', conversationId, event: { ...envelope({ toolCall }), type: 'tool.proposed' } })
    await frames()
    await replay({ type: 'conversation-event', conversationId, event: { ...envelope({ toolResult: { toolCallId: toolCall.id, name: toolCall.name, output: `PASS ${i}`, isError: false } }), type: 'tool.completed' } })
    await frames()
  }
  const growth = await evaluate(`(() => { window.longRunObserver.disconnect(); return { historicalMutations: window.longRunStats.mutations, foldRetained: window.longRunFold === document.querySelector('.task-turn-fold-region'), tools: document.querySelectorAll('[data-run-id="live"] .linear-tool').length } })()`)
  assert.equal(growth.tools, toolCount)
  if (process.env.FLUXAGENT_LONG_RUN_ASSERT_INCREMENTAL === '1') {
    assert.equal(growth.foldRetained, true, 'Appending tools must retain historical folds')
    assert.equal(growth.historicalMutations, 0, 'Appending tools must not rebuild completed history')
  }
  report.toolGrowth = growth
  const toolDisclosure = await evaluate(`(async () => {
    const tool = document.querySelector('[data-run-id="live"] .linear-tool');
    tool.querySelector('.linear-disclosure-row').click();
    await Promise.all(tool.getAnimations({ subtree: true }).filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {})));
    const body = tool.querySelector('.linear-disclosure-body-inner');
    const expandedHeight = body.getBoundingClientRect().height, outputVisible = body.textContent.includes('PASS 0');
    tool.querySelector('.linear-disclosure-row').click();
    await Promise.all(tool.getAnimations({ subtree: true }).filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {})));
    return { expandedHeight, outputVisible, collapsedVisibility: getComputedStyle(body).contentVisibility };
  })()`)
  assert.ok(toolDisclosure.expandedHeight > 0)
  assert.equal(toolDisclosure.outputVisible, true)
  assert.equal(toolDisclosure.collapsedVisibility, 'hidden')
  report.toolDisclosure = toolDisclosure
  await evaluate(`document.querySelector('.linear-flow-input[data-run-id="history-0"] .task-turn-disclosure').click()`)
  await frames()
  for (let i = 0; i < toolCount; i++) node(`tool:live-tool-${i}`, 'tool', 'live', 'run_command', { callId: `live-tool-${i}`, toolName: 'run_command' })
  const answerKey = 'turn:live-turn:response:answer'
  nodes[answerKey] = { ...nodes[answerKey], status: 'completed', settled: true, lastSeq: seq, content: '持续输出 ' + Array.from({ length: deltaCount }, (_, i) => `进度 ${i} `).join('') }
  snapshot.work.projection = { ...snapshot.work.projection, nodes, lastSeq: seq, revision: seq,
    order: [...Array.from({ length: historyRuns }, (_, i) => `history-${historyRuns - i - 1}`), 'live'].flatMap(id => order.filter(key => nodes[key].runId === id)) }
  await replay({ type: 'snapshot', snapshot })
  await frames()
  const reorder = await evaluate(`(() => { const host = document.querySelector('#transcript'); return {
    foldRetained: window.longRunFold === host.querySelector('.task-turn-fold-region[data-run-id="history-0"]'),
    expanded: host.querySelector('.linear-flow-input[data-run-id="history-0"] .task-turn-disclosure')?.getAttribute('aria-expanded'),
    firstRun: host.querySelector('.linear-flow-input')?.dataset.runId,
    pauseRows: host.querySelectorAll('.linear-flow-run-status[data-run-id="history-0"]').length,
    expandedVisibility: getComputedStyle(host.querySelector('.task-turn-fold-region[data-run-id="history-0"] .task-turn-fold-content')).contentVisibility,
    expandedHeight: host.querySelector('.task-turn-fold-region[data-run-id="history-0"] .task-turn-fold-content').getBoundingClientRect().height,
  } })()`)
  assert.equal(reorder.foldRetained, true)
  assert.equal(reorder.expanded, 'true')
  assert.equal(reorder.firstRun, `history-${historyRuns - 1}`)
  assert.equal(reorder.pauseRows, 1)
  assert.equal(reorder.expandedVisibility, 'visible')
  assert.ok(reorder.expandedHeight > 0)
  report.reorder = reorder
  await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
} finally {
  socket?.close()
  child.kill('SIGTERM')
  await writeFile(join(output, 'electron.log'), logs.join(''))
}
