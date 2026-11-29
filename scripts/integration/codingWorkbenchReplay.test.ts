import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { createEmptyConfig } from '@fluxos/models/config'
import { createProfileStorageLayout, ensureProfileStorageLayout } from '@fluxos/profiles/profileStorageLayout'
import { WorkbenchRuntime } from '@fluxagent/workbench/workbench/workbenchRuntime'

const require = createRequire(import.meta.url)
const vitestModule = join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs')
const model = 'coding-workbench-fixture'
const task = 'Repair both tax calculation files and verify the result.'
const resume = 'Resume the same task and retrieve its verification log.'
const patch = `*** Begin Patch
*** Update File: rates.js
@@
-export const rate = 0.1
+export const rate = 0.2
*** Update File: total.js
@@
-export const total = amount => amount + rate
+export const total = amount => amount - rate
*** End Patch`

it.each(['failed', 'passed'] as const)('restores the compacted window and the %s check before continuing', async checkpointStatus => {
  const root = await mkdtemp(join(tmpdir(), 'fluxagent-coding-replay-'))
  const workspace = join(root, 'workspace')
  const savedVersions: Array<{ path: string; source_version: string }> = []
  const testCommand = { command: '',
    verification: 'vitest', verification_paths: ['rates.js', 'total.js', 'total.test.js', 'vitest.config.mjs'], timeout: 30_000 }
  let round = 0
  let logSource: string | undefined
  let retrieved = false
  let providerFailure: unknown
  let runtime: WorkbenchRuntime | undefined
  const server = createServer(async (request, response) => {
    try {
      if (request.url?.endsWith('/models')) {
        response.end(JSON.stringify({ data: [{ id: model }] }))
        return
      }
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk)
      const incoming = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const messages = incoming.messages ?? []
      const lastUser = JSON.stringify(messages.findLast((message: { role: string; content: unknown }) =>
        message.role === 'user' && !String(message.content).startsWith('<model_context '))?.content ?? '')
      const latest = messages.findLast((message: { role: string }) => message.role === 'tool')
      const result = latest ? JSON.parse(latest.content) : undefined
      let delta: Record<string, unknown> = { content: 'Fixture complete.' }
      const call = (id: string, name: string, args: Record<string, unknown>) => {
        delta = { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }
      }
      const observed = (path: string) => {
        expect(result.file.path).toBe(path)
        expect(result.file.sourceVersion).toMatch(/^[a-f0-9]{64}$/)
        return { path, source_version: result.file.sourceVersion as string }
      }

      if (incoming.tools?.length && lastUser.includes(resume) && !retrieved) {
        if (String(result?.output).startsWith('[Command log JSONL')) {
          expect(result.output).toContain('computes tax')
          expect(result.output).toContain(checkpointStatus === 'failed' ? 'numFailedTests' : 'numPassedTests')
          expect(result.verificationCheck).toMatchObject({ status: 'stale', recordedStatus: checkpointStatus, changedPaths: ['vitest.config.mjs'] })
          retrieved = true
          if (checkpointStatus === 'failed') call('refresh-total', 'read_file', { path: 'total.js' })
        } else {
          expect(logSource).toBeDefined()
          const restored = messages.some((message: { content: unknown }) => {
            const content = String(message.content)
            return content.includes(logSource!) && content.includes('Last structured check')
          })
          expect(restored, 'model should receive the durable handoff with the verification source').toBe(true)
          const fileEvidence = messages.find((message: { content: unknown }) => String(message.content).includes('<recent_files>'))
          expect(fileEvidence?.content).toContain('path="rates.js" state="changed"')
          expect(fileEvidence?.content).not.toContain('export const rate = 0.1')
          expect(messages.some((message: { role: string; content: unknown }) =>
            message.role === 'tool' && JSON.parse(String(message.content)).verification?.logSource === logSource)).toBe(false)
          call('read-verification-evidence', 'read_tool_result', { source_id: logSource })
        }
      } else if (incoming.tools?.length && (lastUser.includes(task) || lastUser.includes(resume))
        && round < (checkpointStatus === 'failed' && !retrieved ? 7 : 10)) {
        switch (round++) {
          case 0: call('read-rates', 'read_file', { path: 'rates.js' }); break
          case 1:
            savedVersions.push(observed('rates.js'))
            call('read-total', 'read_file', { path: 'total.js' })
            break
          case 2:
            savedVersions.push(observed('total.js'))
            call('patch-both', 'apply_patch', { patch, source_versions: savedVersions })
            break
          case 3:
            expect(result.receipt).toMatchObject({ status: 'completed', counts: { committed: 2, pending: 0 } })
            call('find-vitest-tool', 'tool_search', { query: 'discover_tests' })
            break
          case 4:
            expect(result.output).toContain('discover_tests')
            call('discover-vitest', 'call_tool', { name: 'discover_tests', arguments_json: '{"path":"."}' })
            break
          case 5: {
            const candidate = JSON.parse(result.output).packages[0]
            expect(candidate).toMatchObject({ status: 'ready', cwd: '.', verification: 'vitest', configFiles: ['vitest.config.mjs'] })
            testCommand.command = `${candidate.command} total.test.js`
            call('test-failing', 'run_command', testCommand)
            break
          }
          case 6:
            expect(result.verification).toMatchObject({ status: 'failed', counts: { failed: 1 }, failures: [{ path: 'total.test.js' }] })
            if (checkpointStatus === 'failed') {
              logSource = result.verification.logSource
              expect(logSource).toMatch(/^command-log\//)
            } else call('refresh-total', 'read_file', { path: 'total.js' })
            break
          case 7: {
            const version = observed('total.js').source_version
            expect(version).not.toBe(savedVersions[1].source_version)
            call('fix-total', 'edit_file', { path: 'total.js', old_content: 'amount - rate', new_content: 'amount * (1 + rate)', source_version: version })
            break
          }
          case 8:
            expect(result.fileChange.path).toBe('total.js')
            expect(result.fileChange.afterVersion).not.toBe(result.fileChange.beforeVersion)
            call('test-passing', 'run_command', testCommand)
            break
          case 9:
            expect(result.verification).toMatchObject({ status: 'passed', counts: { passed: 1 }, sources: [
              { path: 'rates.js', status: 'unchanged' }, { path: 'total.js', status: 'unchanged' }, { path: 'total.test.js', status: 'unchanged' },
              { path: 'vitest.config.mjs', status: 'unchanged' },
            ] })
            logSource = result.verification.logSource
            expect(logSource).toMatch(/^command-log\//)
            break
          default: throw new Error('Unexpected additional coding turn')
        }
      }
      const finish = delta.tool_calls ? 'tool_calls' : 'stop'
      if (incoming.stream) {
        response.setHeader('content-type', 'text/event-stream')
        const event = (part: object, finishReason: string | null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: part, finish_reason: finishReason }] })}\n\n`
        response.end(event({ role: 'assistant', ...delta }, null) + event({}, finish) + 'data: [DONE]\n\n')
      } else {
        response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', ...delta }, finish_reason: finish }] }))
      }
    } catch (error) {
      providerFailure ??= error
      response.writeHead(400).end(JSON.stringify({ error: { message: String(error) } }))
    }
  })

  try {
    const modules = join(workspace, 'node_modules')
    const bin = join(modules, '.bin')
    const windows = process.platform === 'win32'
    await mkdir(bin, { recursive: true })
    await Promise.all([
      symlink(dirname(vitestModule), join(modules, 'vitest'), windows ? 'junction' : 'dir'),
      writeFile(join(bin, windows ? 'vitest.cmd' : 'vitest'), windows ? '@node "%~dp0\\..\\vitest\\vitest.mjs" %*\r\n'
        : '#!/bin/sh\nexec node "$(dirname "$0")/../vitest/vitest.mjs" "$@"\n', { mode: 0o755 }),
      writeFile(join(workspace, 'package.json'), '{"type":"module","private":true,"scripts":{"test":"vitest run"}}'),
      writeFile(join(workspace, 'vitest.config.mjs'), 'export default {}\n'),
      writeFile(join(workspace, 'rates.js'), 'export const rate = 0.1\n'),
      writeFile(join(workspace, 'total.js'), "import { rate } from './rates.js'\nexport const total = amount => amount + rate\n"),
      writeFile(join(workspace, 'total.test.js'), "import { test, expect } from 'vitest'\nimport { total } from './total.js'\ntest('computes tax', () => expect(total(100)).toBe(120))\n"),
    ])
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing fixture server address')
    const profileStorage = createProfileStorageLayout(join(root, 'data'), join(root, 'device'), 'coding-workbench-profile')
    ensureProfileStorageLayout(profileStorage)
    const open = () => new WorkbenchRuntime({ workspacePath: workspace, storagePath: join(root, 'storage'), runtimeStoragePath: join(root, 'runtime'),
      profileStorage, connectMcp: false, config: { ...createEmptyConfig(), provider: 'custom', model,
        apiKey: 'fixture', baseUrl: `http://127.0.0.1:${address.port}/v1`, contextWindow: 128_000,
        approvalPolicy: 'full', capabilityProfile: 'workspace-write', gitEnabled: false } })
    const submit = async (workbench: WorkbenchRuntime, prompt: string) => {
      expect(workbench.submitPrompt(prompt).status).toBe('started')
      const deadline = Date.now() + 35_000
      const active = () => (workbench as unknown as { activeConversationRuntime: { activeRun: Promise<void> | null } }).activeConversationRuntime.activeRun
      while (active() || workbench.runtime.engine.isRunning()) {
        if (providerFailure) throw providerFailure
        if (Date.now() > deadline) throw new Error('Fixture task did not settle')
        await sleep(20)
      }
      if (providerFailure) throw providerFailure
      expect(workbench.getSnapshot().runtime.status).toBe('ready')
    }

    runtime = open()
    await submit(runtime, task)
    expect(round).toBe(checkpointStatus === 'failed' ? 7 : 10)

    for (let index = 0; index < 6; index++) await submit(runtime, `Fixture follow-up ${index}`)
    await runtime.compactContext()
    expect(runtime.runtime.engine.getContextCompactionState().phase).toBe('completed')
    const conversationId = runtime.getSnapshot().conversation.id
    await runtime.destroy()
    await writeFile(join(workspace, 'vitest.config.mjs'), 'export default { test: { isolate: true } }\n')
    runtime = open()
    await runtime.switchConversation(conversationId)
    expect(runtime.runtime.engine.getContextCompactionState()?.phase).toBe('completed')
    expect(runtime.runtime.engine.getSession().turns.length).toBeLessThan(runtime.runtime.engine.getFullConversationTurns().length)
    await submit(runtime, resume)
    expect(runtime.getSnapshot().conversation.id).toBe(conversationId)
    expect(retrieved).toBe(true)
    expect(round).toBe(10)
    expect(await readFile(join(workspace, 'rates.js'), 'utf8')).toBe('export const rate = 0.2\n')
    const independent = await promisify(execFile)(process.execPath, [vitestModule, 'run', 'total.test.js', '--reporter=json'], { cwd: workspace, timeout: 20_000 })
    expect(JSON.parse(independent.stdout)).toMatchObject({ success: true, numPassedTests: 1 })
  } finally {
    try { await runtime?.destroy() } finally {
      server.closeAllConnections()
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  }
}, 90_000)
