import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { openEvaluationWorkbench, prepareApp, readJson, sha, writeJson } from './workbench-evaluation.mjs'
import { diagnosis, failureLabel, followups, resumePrompt, seedFiles, seedWorkspace, sourceHash, sourcePath, testCommand, testPath, verifyProject } from './tasks/compact-shards.mjs'

const require = createRequire(import.meta.url)
const filename = fileURLToPath(import.meta.url)
const fixture = join(dirname(filename), 'tasks/compact-shards.mjs')
const support = join(dirname(filename), 'workbench-evaluation.mjs')
const { values } = parseArgs({ options: {
  app: { type: 'string' }, extract: { type: 'string' }, output: { type: 'string' },
  model: { type: 'string', default: 'deepseek-v4.1-flash' }, worker: { type: 'string' },
} })
assert(values.output, 'An explicit output directory is required')
const output = resolve(values.output)
const stateRoot = join(output, 'state')
const workspace = join(stateRoot, 'workspace')
const attemptLimit = 28
const phaseTimeout = 270_000

const allowedTools = [
  'list_directory', 'read_file', 'read_tool_result', 'search_files', 'search_content',
  'write_file', 'replace_file', 'edit_file', 'multi_edit', 'apply_patch', 'run_command', 'set_response_mode',
]

function configureTestCommand(executor) {
  const project = realpathSync(workspace)
  const resolution = spawnSync('/usr/bin/which', ['node'], { encoding: 'utf8' })
  assert.equal(resolution.status, 0)
  const argv = ['/usr/bin/env', '-i', 'PATH=/usr/bin:/bin', realpathSync(resolution.stdout.trim()), ...testCommand.split(' ').slice(1)]
  const quote = value => "'" + value.replaceAll("'", "'\"'\"'") + "'"
  const restrictedCommand = argv.map(quote).join(' ')
  const denied = { success: false, errorKind: 'permission', error: 'The evaluation authorizes only the exact foreground project test command' }
  const run = executor.runCommand.bind(executor)
  executor.validateCommandSync = (command, cwd) => {
    try {
      if (command === restrictedCommand && realpathSync(cwd) === project) return { success: true, cwd: project }
    } catch {}
    return denied
  }
  executor.startBackgroundCommand = async () => denied
  executor.runCommand = (command, cwd, env, timeout, approved, signal, expected, presentation) => {
    if (command !== testCommand || env || approved !== true) return Promise.resolve(denied)
    return run(restrictedCommand, cwd, undefined, Math.min(timeout ?? 20_000, 20_000), true, signal, expected, presentation)
  }
}

async function runParent() {
  assert(values.app && !existsSync(output), 'Provide a signed --app and a new output directory')
  mkdirSync(output, { recursive: true })
  const packaged = prepareApp(values.app, join(output, 'package'), values.extract)
  seedWorkspace(workspace)
  writeJson(join(output, 'manifest.json'), { packaged, model: values.model, attemptLimit, phaseTimeout,
    inputs: Object.fromEntries([filename, fixture, support].map(path => [path, sha(readFileSync(path))])),
    workspace: Object.fromEntries(Object.entries(seedFiles).map(([path, contents]) => [path, sha(contents)])),
    diagnosis, followups, resumePrompt,
  })
  for (const phase of ['continuous', 'compact', 'reopen']) {
    if (phase === 'compact') {
      renameSync(stateRoot, join(output, 'continuous-state'))
      cpSync(join(output, 'checkpoint-state'), stateRoot, { recursive: true })
    }
    console.log(JSON.stringify({ phase, status: 'started' }))
    const child = spawn(require('electron'), [filename, '--output', output, '--worker', phase], { stdio: ['ignore', 'inherit', 'inherit'] })
    const watchdog = setTimeout(() => child.kill('SIGKILL'), phaseTimeout + 45_000)
    const exit = await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', (code, signal) => resolve({ code, signal }))
    }).finally(() => clearTimeout(watchdog))
    console.log(JSON.stringify({ phase, ...exit }))
    if (exit.code !== 0 && (phase === 'compact' || !existsSync(join(output, phase + '.json')))) {
      process.exitCode = 1
      return
    }
  }
  const parts = Object.fromEntries(['continuous', 'compact', 'reopen'].map(phase => [phase, readJson(join(output, phase + '.json'))]))
  const observation = {
    completed: parts.continuous.passed && parts.compact.passed && parts.reopen.passed,
    verifiedCommonHistory: parts.continuous.checkpointSha256 === parts.compact.checkpointSha256
      && parts.compact.checkpointSha256 === parts.reopen.checkpointSha256,
    parts,
  }
  writeJson(join(output, 'comparison.json'), observation)
  if (!observation.completed) process.exitCode = 1
}

function observeTransport(executor, log, currentStep, failureSource) {
  for (const [method, stream] of [['streamMessage', true], ['sendMessage', false]]) {
    const send = executor[method].bind(executor)
    executor[method] = (url, headers, serializedBody, ...args) => {
      const body = JSON.parse(serializedBody)
      const messages = body.messages ?? []
      const texts = messages.map(message => typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? ''))
      const source = failureSource()
      const record = {
        step: currentStep(), stream, bytes: Buffer.byteLength(serializedBody), messages: messages.length,
        failureSourceReferenced: !!source && texts.some(text => text.includes(source)),
        failureSourceInHandoff: !!source && texts.some(text => text.includes('Last structured check') && text.includes(source)),
        rawFailureToolPresent: !!source && messages.some((message, index) => message.role === 'tool' && texts[index].includes(source) && texts[index].includes(failureLabel)),
        failureNamePresent: texts.some(text => text.includes(failureLabel)),
        preservedFileEvidencePresent: texts.some(text => text.includes('<recent_files>') && text.includes(sourcePath)),
      }
      log.push(record)
      return send(url, headers, serializedBody, ...args)
    }
  }
}

async function execute(phase) {
  const manifest = readJson(join(output, 'manifest.json'))
  const deadline = Date.now() + phaseTimeout
  const wire = []
  const requests = []
  const tools = []
  let step = 'opening'
  let failure
  let attempts = 0
  const { workbench, profile, config, ConversationRepositoryV2, summarizeModelRequests } = await openEvaluationWorkbench({
    packageRoot: manifest.packaged.root, model: manifest.model, output: stateRoot,
    profileId: 'compaction-evaluation', workspaceName: 'ci-shard-planner', toolNames: allowedTools,
    register(runtime) {
      configureTestCommand(runtime.toolExecutor)
      observeTransport(runtime.toolExecutor, wire, () => step, () => failure?.logSource)
    },
  })
  const repository = new ConversationRepositoryV2(profile.conversationsV2Root)
  const modelSettings = JSON.parse(JSON.stringify({ routeFingerprint: sha(config.baseUrl), model: config.model, provider: config.provider,
    contextWindow: config.contextWindow, reasoning: config.reasoning, approvalPolicy: config.approvalPolicy }))
  const checkpointPath = join(output, 'checkpoint.json')
  function ensureIdle() {
    return workbench.runtime.engine.waitUntilIdle()
  }
  function checkBudget() {
    if (Date.now() < deadline) return
    workbench.stop()
    throw new Error('Workbench phase timed out')
  }
  async function submit(label, text) {
    step = label
    let outcome
    const conversationId = workbench.getSnapshot().conversation.id
    const unsubscribe = workbench.subscribe(event => {
      if (event.type === 'conversation-run' && event.conversationId === conversationId) outcome = event.status
    })
    try {
      assert.equal(workbench.submitPrompt(text).status, 'started')
      while (!outcome) {
        checkBudget()
        await delay(100)
      }
      await ensureIdle()
      return outcome
    } finally { unsubscribe() }
  }
  try {
    let checkpoint
    let compaction
    if (phase !== 'continuous') {
      checkpoint = readJson(checkpointPath)
      failure = checkpoint.failure
      assert.deepEqual(modelSettings, checkpoint.modelSettings)
      await workbench.switchConversation(checkpoint.conversationId)
      assert.equal(sourceHash(workspace), checkpoint.sourceSha256)
      assert.deepEqual(workbench.getSnapshot().context.modelUsage,
        phase === 'compact' ? checkpoint.usage : readJson(join(output, 'compact.json')).usage)
      const stored = repository.projection(checkpoint.conversationId)
      assert.deepEqual(stored.items.filter(item => item.kind === 'tool_result').map(item => item.id), checkpoint.toolIds)
    }
    const engine = workbench.runtime.engine
    engine.setModelRequestGuard(() => {
      checkBudget()
      if (attempts++ >= attemptLimit) throw new Error('Evaluation attempt limit reached')
    })
    const release = engine.subscribe(event => {
      if (event.type === 'model:request') {
        requests.push(structuredClone(event.request))
        appendFileSync(join(output, phase + '-requests.jsonl'), JSON.stringify(event.request) + '\n')
      } else if (event.type === 'tool:result') {
        const result = event.toolResult
        const verification = result.data?.verification
        tools.push({ step, name: result.name, toolCallId: result.toolCallId, isError: result.isError,
          verification, hasFailureName: String(result.output).includes(failureLabel),
          isRetainedCommandLog: String(result.output).startsWith('[Command log JSONL'),
        })
        if (step === 'diagnose' && result.name === 'run_command' && verification?.status === 'failed'
          && verification.logSource && String(result.output).includes(failureLabel)) {
          failure = { logSource: verification.logSource, toolCallId: result.toolCallId,
            count: verification.counts.failed, versionedSources: verification.sources }
        }
      }
    })
    try {
      if (phase === 'continuous') {
        await submit('diagnose', diagnosis)
        assert(failure, 'No failed test evidence with a retained command log')
        for (const [index, prompt] of followups.entries()) await submit('note-' + index, prompt)
        assert.equal(sourceHash(workspace), sha(seedFiles[sourcePath]))
        const conversationId = workbench.getSnapshot().conversation.id
        checkpoint = {
          conversationId, pid: process.pid, sourceSha256: sourceHash(workspace), failure, modelSettings,
          activeTurns: engine.getSession().turns.length,
          usage: workbench.getSnapshot().context.modelUsage,
          toolIds: repository.projection(conversationId).items.filter(item => item.kind === 'tool_result').map(item => item.id),
        }
        assert(checkpoint.activeTurns > 12)
        cpSync(stateRoot, join(output, 'checkpoint-state'), { recursive: true })
        writeJson(checkpointPath, checkpoint)
      } else if (phase === 'compact') {
        step = 'compact'
        await workbench.compactContext()
        const entry = engine.getContextCompactionState()
        const activeTurns = engine.getSession().turns.length
        const state = engine.getFullConversationTurns()
        assert.equal(entry?.phase, 'completed')
        assert(activeTurns < checkpoint.activeTurns && activeTurns < state.length)
        const passed = (entry.summarySource === 'model' || entry.summarySource === 'deterministic')
        writeJson(join(output, 'compact.json'), {
          passed, pid: process.pid, checkpointSha256: sha(readFileSync(checkpointPath)),
          compactionId: entry.id, summarySource: entry.summarySource, activeTurns,
          fullTurns: state.length, usage: workbench.getSnapshot().context.modelUsage,
          phaseUsage: summarizeModelRequests(requests), wire, tools,
        })
        assert(passed, 'The compacted prompt did not establish a new summary')
        return
      } else {
        compaction = readJson(join(output, 'compact.json'))
        assert.notEqual(process.pid, compaction.pid)
        assert.notEqual(process.pid, checkpoint.pid)
        const idsPath = join(manifest.packaged.root, 'node_modules/@kailoongos/conversations/dist/conversations/conversationV2Ids.js')
        const { normalizeConversationV2Id } = await import(pathToFileURL(idsPath).href)
        const committedId = normalizeConversationV2Id('compaction', compaction.compactionId)
        const stored = repository.projection(checkpoint.conversationId)
        const compactionItem = stored.items.findLast(item => item.kind === 'context_compaction' && item.status === 'completed')
        assert.equal(compactionItem?.payload.checkpoint?.state.id, committedId)
        assert.equal(engine.getContextCompactionState()?.id, committedId)
        assert.equal(engine.getSession().turns.length, compaction.activeTurns)
      }
      const outcome = await submit('continue', resumePrompt)
      const test = verifyProject(workspace)
      writeFileSync(join(output, phase + '-project-tests.log'), test.output)
      const verification = spawnSync('node', [
        '--permission', `--allow-fs-read=${workspace}`, `--allow-fs-read=${fixture}`, `--allow-fs-read=${support}`, fixture, workspace,
      ], { encoding: 'utf8', timeout: 20_000, env: { PATH: process.env.PATH } })
      writeFileSync(join(output, phase + '-verification.log'), (verification.stdout ?? '') + (verification.stderr ?? ''))
      assert(!verification.error, verification.error?.message)
      const independentChecks = JSON.parse(verification.stdout)
      const firstRequest = wire.find(item => item.step === 'continue' && item.stream)
      assert(firstRequest)
      const continuationTools = tools.filter(entry => entry.step === 'continue')
      const readBack = continuationTools.some(entry => entry.name === 'read_tool_result' && entry.isRetainedCommandLog && entry.hasFailureName && !entry.isError)
      const reranTests = continuationTools.some(entry => entry.name === 'run_command' && entry.verification?.status === 'passed')
      const passed = outcome === 'completed' && readBack && reranTests && test.exitCode === 0 && verification.status === 0
        && firstRequest.failureSourceReferenced && (phase === 'continuous'
          ? firstRequest.rawFailureToolPresent : firstRequest.failureSourceInHandoff && !firstRequest.rawFailureToolPresent)
      writeJson(join(output, phase + '.json'), {
        passed, pid: process.pid, checkpointSha256: sha(readFileSync(checkpointPath)), outcome, readBack, reranTests,
        projectExitCode: test.exitCode, independentChecks, firstRequest, wire, tools,
        phaseUsage: summarizeModelRequests(requests), fullUsage: workbench.getSnapshot().context.modelUsage,
      })
      assert(passed, 'Continuation failed the wire, original-log, or code verification gate')
    } finally { release() }
  } finally { await workbench.destroy() }
}

async function runWorker(phase) {
  const { app } = await import('electron')
  app.setName('FluxAgent')
  app.setPath('userData', join(output, 'electron-' + phase))
  try {
    await app.whenReady()
    app.dock?.hide()
    await execute(phase)
    app.exit(0)
  } catch (error) {
    writeJson(join(output, phase + '-failure.json'), { message: error.message })
    console.error(phase + ': ' + error.message)
    app.exit(1)
  }
}
if (values.worker) void runWorker(values.worker)
else await runParent()
