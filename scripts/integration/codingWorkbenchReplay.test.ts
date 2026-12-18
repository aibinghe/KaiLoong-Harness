import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { createEmptyConfig } from '@kailoongos/models/config'
import { createProfileStorageLayout, ensureProfileStorageLayout } from '@kailoongos/profiles/profileStorageLayout'
import { WorkbenchRuntime } from '@fluxagent/workbench/workbench/workbenchRuntime'

const require = createRequire(import.meta.url)
const vitestModule = join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs')
const model = 'coding-workbench-fixture'
const task = 'Repair both tax calculation files and run the test suite.'
const resume = 'Resume the same task and finish passing the test suite.'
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

it.each(['failed', 'passed'] as const)('restores the compacted window and %s command state before continuing', async checkpointStatus => {
  const root = await mkdtemp(join(tmpdir(), 'fluxagent-coding-replay-'))
  const workspace = join(root, 'workspace')
  const savedVersions: Array<{ path: string; source_version: string }> = []
  const invokePrefix = process.platform === 'win32' ? '& ' : ''
  const testCommand = {
    command: `${invokePrefix}${JSON.stringify(process.execPath)} ${JSON.stringify(vitestModule)} run total.test.js`,
    timeout: 30_000,
  }
  let round = 0
  let resumedChecked = false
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
        message.role === 'user'
        && !String(message.content).startsWith('<model_context ')
        && !String(message.content).startsWith('<system-reminder>'))?.content ?? '')
      const latest = messages.findLast((message: { role: string; content?: unknown }) => message.role === 'tool')
      const latestOutput = typeof latest?.content === 'string' ? latest.content : undefined
      const runtimeResult = runtime?.runtime.engine.getSession().turns
        .findLast(turn => turn.role === 'tool_result')?.toolResults?.at(-1)
      let delta: Record<string, unknown> = { content: 'Fixture complete.' }
      const call = (id: string, name: string, args: Record<string, unknown>) => {
        delta = { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }
      }
      const observed = (path: string) => {
        const fileResource = runtimeResult?.retrieval?.operation === 'read_file'
          ? runtimeResult.retrieval.resources[0]
          : undefined
        expect(fileResource?.path).toBe(path)
        expect(fileResource?.sourceVersion).toMatch(/^[a-f0-9]{64}$/)
        expect(latestOutput?.trim().startsWith('{"status":')).toBe(false)
        return { path, source_version: fileResource!.sourceVersion as string }
      }

      if (incoming.tools?.length && lastUser.includes(resume) && !resumedChecked) {
        const restored = messages.some((message: { content: unknown }) => {
          const content = String(message.content)
          return content.includes('KaiLoong Harness Development Handoff') && content.includes('rates.js') && content.includes('total.js')
        })
        expect(restored, 'model should receive the durable compacted handoff').toBe(true)
        const fileEvidence = messages.find((message: { content: unknown }) => String(message.content).includes('<recent_files>'))
        expect(fileEvidence?.content).toContain('path="rates.js" state="changed"')
        expect(fileEvidence?.content).not.toContain('export const rate = 0.1')
        resumedChecked = true
        if (checkpointStatus === 'failed') {
          call('refresh-total', 'read_file', { path: 'total.js' })
        }
      } else if (
        incoming.tools?.length
        && (lastUser.includes(task) || lastUser.includes(resume))
        && round < (checkpointStatus === 'failed' && !resumedChecked ? 6 : 9)
      ) {
        switch (round++) {
          case 0: call('read-rates', 'read_file', { path: 'rates.js' }); break
          case 1:
            savedVersions.push(observed('rates.js'))
            call('read-total', 'read_file', { path: 'total.js' })
            break
          case 2:
            savedVersions.push(observed('total.js'))
            call('edit-rates', 'edit_file', { path: 'rates.js', edits: [{ old_text: 'export const rate = 0.1', new_text: 'export const rate = 0.2' }], source_version: savedVersions[0].source_version })
            break
          case 3:
            expect(runtimeResult?.isError).toBe(false)
            call('edit-total', 'edit_file', { path: 'total.js', edits: [{ old_text: 'amount + rate', new_text: 'amount - rate' }], source_version: savedVersions[1].source_version })
            break
          case 4:
            expect(runtimeResult?.isError).toBe(false)
            call('test-failing', 'run_command', testCommand)
            break
          case 5: {
            expect(runtimeResult?.data).toMatchObject({ kind: 'command', process: { state: 'exited', exitCode: 1 } })
            if (checkpointStatus === 'passed') {
              call('refresh-total', 'read_file', { path: 'total.js' })
            }
            break
          }
          case 6: {
            const version = observed('total.js').source_version
            expect(version).not.toBe(savedVersions[1].source_version)
            call('fix-total', 'edit_file', { path: 'total.js', edits: [{ old_text: 'amount - rate', new_text: 'amount * (1 + rate)' }], source_version: version })
            break
          }
          case 7:
            expect(runtimeResult?.changeSummary?.path).toBe('total.js')
            expect(runtimeResult?.changeSummary?.afterVersion).not.toBe(runtimeResult?.changeSummary?.beforeVersion)
            call('test-passing', 'run_command', testCommand)
            break
          case 8: {
            expect(runtimeResult?.data).toMatchObject({ kind: 'command', process: { state: 'exited', exitCode: 0 } })
            break
          }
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
    expect(round).toBe(checkpointStatus === 'failed' ? 6 : 9)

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
    expect(resumedChecked).toBe(true)
    expect(round).toBe(9)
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
