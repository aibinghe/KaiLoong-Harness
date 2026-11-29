import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { decodePath, resumePrompt, rollupPath, seedHashes, seedWorkspace, sourceHash, taskPrompt, verifyCheckpoint, verifyProject } from './tasks/restart-dispatch.mjs'

import { openEvaluationWorkbench, prepareApp, readJson, sha, writeJson } from './workbench-evaluation.mjs'

const filename = fileURLToPath(import.meta.url)
const require = createRequire(import.meta.url)
const verifier = join(dirname(filename), 'tasks/restart-dispatch.mjs')
const { values } = parseArgs({ options: {
  baseline: { type: 'string' },
  'baseline-extract': { type: 'string' },
  current: { type: 'string' },
  'current-extract': { type: 'string' },
  output: { type: 'string' },
  model: { type: 'string', default: 'deepseek-v4.1-flash' },
  worker: { type: 'string' },
} })
assert(values.output, 'An explicit output directory is required')
const output = resolve(values.output)

const attemptsPerPhase = 12
const timeoutPerPhaseMs = 180_000

const baselineRoot = values['baseline-extract']
async function runParent() {
  assert(values.baseline && values.current, 'Provide --baseline and --current signed .app bundles')
  assert(!existsSync(output), 'Output directory already exists')
  mkdirSync(output, { recursive: true })
  const editions = {
    baseline: prepareApp(values.baseline, join(output, 'packages/baseline'), baselineRoot),
    current: prepareApp(values.current, join(output, 'packages/current'), values['current-extract']),
  }
  const order = ['baseline-1', 'current-1', 'current-2', 'baseline-2']
  const manifest = { editions, order, model: values.model, attemptsPerPhase, timeoutPerPhaseMs,
    fixtureSha256: sha(readFileSync(verifier)), driverSha256: sha(readFileSync(filename)),
    supportSha256: sha(readFileSync(new URL('./workbench-evaluation.mjs', import.meta.url))) }
  writeJson(join(output, 'manifest.json'), manifest)
  const results = []
  for (const label of order) {
    const directory = join(output, label)
    mkdirSync(directory)
    const edition = editions[label.split('-')[0]]
    seedWorkspace(join(directory, 'workspace'))
    writeJson(join(directory, 'worker-config.json'), { packageRoot: edition.root, model: values.model })
    for (const phase of ['stop', 'resume']) {
      console.log(JSON.stringify({ label, phase, status: 'started' }))
      const child = spawn(require('electron'), [filename, '--output', directory, '--worker', phase],
        { stdio: ['ignore', 'inherit', 'inherit'] })
      const watchdog = setTimeout(() => child.kill('SIGKILL'), timeoutPerPhaseMs + 45_000)
      const exit = await new Promise((resolve, reject) => {
        child.once('error', reject)
        child.once('exit', (code, signal) => resolve({ code, signal }))
      }).finally(() => clearTimeout(watchdog))
      console.log(JSON.stringify({ label, phase, ...exit }))
      if (exit.code !== 0) break
    }
    const stopPath = join(directory, 'stop.json')
    const resumePath = join(directory, 'resume.json')
    const stop = existsSync(stopPath) ? readJson(stopPath) : null
    const resume = existsSync(resumePath) ? readJson(resumePath) : null
    results.push({ label, passed: stop?.passed === true && resume?.passed === true, stop, resume })
    writeJson(join(output, 'comparison.json'), { ...manifest, results })
  }
  if (results.some(result => !result.passed)) process.exitCode = 1
}

const toolNames = [
  'list_directory', 'read_file', 'write_file', 'replace_file', 'edit_file', 'multi_edit',
  'apply_patch', 'search_files', 'code_navigation', 'discover_tests', 'set_response_mode',
]

async function runWorker(phase) {
  assert(phase === 'stop' || phase === 'resume', 'Worker phase must be stop or resume')
  const { app } = await import('electron')
  app.setName('FluxAgent')
  app.setPath('userData', join(output, 'electron-' + phase))
  try {
    await app.whenReady()
    app.dock?.hide()
    await executePhase(phase)
    app.exit(0)
  } catch (error) {
    writeJson(join(output, phase + '-failure.json'), { message: String(error.message) })
    console.error(phase + ': ' + error.message)
    app.exit(1)
  }
}

async function executePhase(phase) {
  const { packageRoot, model } = readJson(join(output, 'worker-config.json'))
  const { workbench, profile, workspace, config, ConversationRepositoryV2, summarizeModelRequests } =
    await openEvaluationWorkbench({ packageRoot, model, output, profileId: 'restart-evaluation', workspaceName: 'dispatch-rollup', toolNames })
  const started = Date.now()
  const requests = []
  const toolResults = []
  const workbenchEvents = []
  let check
  let stopped
  let stopTimer
  let outcome
  let grantedAttempts = 0
  const before = phase === 'resume' ? readJson(join(output, 'stop.json')) : null
  const repository = new ConversationRepositoryV2(profile.conversationsV2Root)
  const provider = { model, provider: config.provider, routeFingerprint: sha(config.baseUrl), reasoning: config.reasoning,
    contextWindow: config.contextWindow, maxOutputTokens: config.maxOutputTokens,
    capabilityProfile: workbench.runtime.toolExecutor.getCapabilityProfile(), approvalPolicy: config.approvalPolicy }
  writeJson(join(output, phase + '-environment.json'), provider)
  let restartVerified
  try {
    if (before) {
      assert.equal(process.pid === before.pid, false, 'Resume must start in a new process')
      assert.deepEqual(readJson(join(output, 'stop-environment.json')), readJson(join(output, 'resume-environment.json')))
      await workbench.switchConversation(before.conversationId)
      const snapshot = workbench.getSnapshot()
      assert.equal(snapshot.conversation.id, before.conversationId)
      assert(snapshot.conversation.turns.some(turn => turn.role === 'user' && turn.content === taskPrompt),
        'Original user requirements missing after reopening')
      const stored = repository.projection(before.conversationId)
      assert.equal(stored.runs.at(-1)?.status, 'cancelled')
      assert.deepEqual(stored.items.filter(item => item.kind === 'tool_result').map(item => item.id), before.persistedToolIds)
      assert.equal(sourceHash(workspace, decodePath), before.checkpoint.decodeSha256)
      assert.deepEqual(snapshot.context.modelUsage, before.persistedUsage)
      restartVerified = { originalTaskRestored: true, stoppedRunRestored: true, toolResultsRestored: true, usageRestored: true }
    }
    const conversationId = workbench.getSnapshot().conversation.id
    const engine = workbench.runtime.engine
    engine.setModelRequestGuard(() => {
      if (grantedAttempts === attemptsPerPhase) throw new Error('Restart benchmark attempt limit reached')
      grantedAttempts++
    })
    const unsubscribeWorkbench = workbench.subscribe(event => {
      if (event.type === 'conversation-run' && event.conversationId === conversationId) {
        workbenchEvents.push({ status: event.status, at: Date.now() })
        outcome = event.status
      }
    })
    const unsubscribeAgent = engine.subscribe(event => {
      if (event.type === 'tool:result') {
        const { name, isError, toolCallId } = event.toolResult
        toolResults.push({ name, isError, toolCallId })
        if (phase === 'stop' && !check && !isError && sourceHash(workspace, decodePath) !== seedHashes[decodePath]) {
          const tested = verifyCheckpoint(workspace)
          writeFileSync(join(output, 'checkpoint-tests.log'), tested.output)
          if (tested.exitCode === 0) check = { at: Date.now(), decodeSha256: sourceHash(workspace, decodePath),
            rollupSha256: sourceHash(workspace, rollupPath), toolCallId }
        }
      } else if (event.type === 'model:request') {
        const request = event.request
        requests.push(structuredClone(request))
        appendFileSync(join(output, phase + '-requests.jsonl'), JSON.stringify(request) + '\n')
        if (check && !stopped && !stopTimer && request.status === 'running') {
          stopTimer = setTimeout(() => {
            const at = Date.now()
            stopped = { at, requestId: request.id, accepted: workbench.stopConversation(conversationId) }
          }, 50)
        }
      }
    })
    try {
      const submission = workbench.submitPrompt(phase === 'stop' ? taskPrompt : resumePrompt)
      assert.equal(submission.status, 'started')
      while (!outcome || workbench.getSnapshot().runtime.status === 'running') {
        if (Date.now() - started >= timeoutPerPhaseMs) {
          workbench.stopConversation(conversationId)
          throw new Error('Benchmark phase exceeded its wall time budget')
        }
        await delay(150)
      }
      await engine.waitUntilIdle()
    } finally {
      unsubscribeAgent()
      unsubscribeWorkbench()
      clearTimeout(stopTimer)
    }
    const stored = repository.projection(conversationId)
    const persistedToolIds = stored.items.filter(item => item.kind === 'tool_result').map(item => item.id)
    const persistedUsage = workbench.getSnapshot().context.modelUsage
    const common = { pid: process.pid, phase, conversationId, outcome, elapsedMs: Date.now() - started,
      grantedAttempts, modelUsage: summarizeModelRequests(requests), persistedUsage, persistedToolIds, toolResults, workbenchEvents }
    if (phase === 'stop') {
      const stoppedAttempt = requests.findLast(request => request.id === stopped?.requestId)
      const passed = Boolean(check && stopped?.accepted && stored.runs.at(-1)?.status === 'cancelled'
        && sourceHash(workspace, decodePath) === check.decodeSha256 && sourceHash(workspace, rollupPath) === seedHashes[rollupPath])
      writeJson(join(output, 'stop.json'), { ...common, passed, checkpoint: check, stopped, stoppedAttempt })
      assert(passed, 'Checkpoint or cancellation contract failed')
    } else {
      const verification = spawnSync('node', [
        '--permission', `--allow-fs-read=${workspace}`, `--allow-fs-read=${verifier}`, verifier, workspace,
      ], { encoding: 'utf8', timeout: 30_000, env: { PATH: process.env.PATH } })
      writeFileSync(join(output, 'verification.log'), (verification.stdout ?? '') + (verification.stderr ?? ''))
      assert(!verification.error, verification.error?.message)
      const independentChecks = JSON.parse(verification.stdout)
      const projectTests = verifyProject(workspace)
      writeFileSync(join(output, 'project-tests.log'), projectTests.output)
      const passed = outcome === 'completed' && verification.status === 0 && projectTests.exitCode === 0 && stored.runs.at(-1)?.status === 'completed'
        && sourceHash(workspace, decodePath) === before.checkpoint.decodeSha256
      writeJson(join(output, 'resume.json'), { ...common, passed, restartVerified, independentChecks,
        verificationExitCode: verification.status, projectTestExitCode: projectTests.exitCode })
      assert(passed, 'Resumed work failed independent verification or rewrote the checkpoint')
    }
  } finally {
    await workbench.destroy()
  }
}

// Electron waits for the entry module to finish before app.whenReady() resolves.
if (values.worker) void runWorker(values.worker)
else await runParent()
