import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { WorkbenchRuntime } from '@fluxagent/workbench/workbench/workbenchRuntime'
import { createEmptyConfig } from '@fluxos/models/config'
import { createProfileStorageLayout, ensureProfileStorageLayout } from '@fluxos/profiles/profileStorageLayout'

const python = process.env.FLUXOS_PYTEST_PYTHON

it.skipIf(!python)('takes pytest receipts through editing, command logs, and reopening the workbench', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fluxagent-pytest-workbench-'))
  const workspace = join(root, 'workspace')
  const baseCommand = `"${python}" -m pytest -q -p no:cacheprovider`
  const shellCommand = process.platform === 'win32' ? `& ${baseCommand}` : baseCommand
  const prompt = 'Fix the label and verify it.'
  const followUp = 'Recover the passing pytest check from the saved command log.'
  let round = 0
  let sourceVersion = ''
  let passingLog = ''
  let providerFailure: unknown
  let recoveredCheck = false
  let runtime: WorkbenchRuntime | undefined
  const server = createServer(async (request, response) => {
    try {
      if (request.url?.endsWith('/models')) {
        response.end(JSON.stringify({ data: [{ id: 'pytest-fixture' }] }))
        return
      }
      const body: Buffer[] = []
      for await (const chunk of request) body.push(chunk)
      const input = JSON.parse(Buffer.concat(body).toString('utf8'))
      const messages: Array<{ role: string; content: string }> = input.messages ?? []
      const user = String(messages.findLast(message => message.role === 'user' && !String(message.content).startsWith('<model_context '))?.content)
      const latestTool = messages.findLast(message => message.role === 'tool')
      const result = latestTool ? JSON.parse(latestTool.content) : undefined
      let delta: Record<string, unknown> = { content: 'Verified the label.' }
      const call = (id: string, name: string, args: object) => {
        delta = { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }
      }
      const run = (id: string, target: string, {
        timeout = 10_000, automatic = false, env = {},
      }: { timeout?: number; automatic?: boolean; env?: Record<string, string> } = {}) => call(id, 'run_command', {
        command: `${automatic ? shellCommand : baseCommand} ${target}`, timeout,
        ...(automatic ? {} : { verification: 'pytest', verification_paths: ['label.py', 'test_labels.py', 'pytest.ini'] }),
        env: Object.entries({ PYTHONDONTWRITEBYTECODE: '1', ...env }).map(([name, value]) => ({ name, value })),
      })
      if (input.tool_choice?.function?.name === 'set_response_mode') {
        call('mode', 'set_response_mode', { mode: 'task' })
      } else if (input.tools?.length && user.includes(followUp)) {
        if (result?.verificationCheck) {
          expect(result.verificationCheck).toMatchObject({ status: 'stale', recordedStatus: 'passed', changedPaths: ['label.py'] })
          expect(result.output).toContain('1 passed')
          recoveredCheck = true
        } else {
          expect(messages.some(message => message.role === 'tool' && message.content.includes(passingLog))).toBe(true)
          call('reopen-log', 'read_tool_result', { source_id: passingLog })
        }
      } else if (input.tools?.length && user.includes(prompt)) {
        switch (round++) {
          case 0: call('read-label', 'read_file', { path: 'label.py' }); break
          case 1:
            sourceVersion = result.file.sourceVersion
            expect(sourceVersion).toMatch(/^[a-f0-9]{64}$/u)
            run('failing', 'test_labels.py', { automatic: true })
            break
          case 2: {
            expect(result.verification, JSON.stringify(result)).toMatchObject({ runner: 'pytest', status: 'failed', counts: { failed: 1, passed: 0 },
              failures: [{ path: 'test_labels.py', line: 3, name: 'test_label' }] })
            const projectReport = await readFile(join(workspace, 'project-report.xml'), 'utf8')
            expect(projectReport).toContain('name="test_label"')
            expect(projectReport).not.toContain('file="test_labels.py"')
            call('fix-label', 'edit_file', { path: 'label.py', source_version: sourceVersion, old_content: 'return "bad"', new_content: 'return "good"' })
            break
          }
          case 3: run('passing', '--junitxml "manual report.xml" test_labels.py'); break
          case 4:
            expect(result.verification).toMatchObject({ runner: 'pytest', status: 'passed', counts: { passed: 1 },
              sources: [{ path: 'label.py', status: 'unchanged' }, { path: 'test_labels.py', status: 'unchanged' }, { path: 'pytest.ini', status: 'unchanged' }] })
            passingLog = result.verification.logSource
            expect(passingLog).toMatch(/^command-log\//u)
            expect(await readFile(join(workspace, 'manual report.xml'), 'utf8')).toContain('name="test_label"')
            run('empty', 'empty')
            break
          case 5:
            expect(result.verification).toMatchObject({ status: 'no_tests', counts: { total: 0 } })
            run('collection', 'test_broken.py', { automatic: true, env: { PYTEST_ADDOPTS: '--junitxml=environment-report.xml',
              PYTEST_PLUGINS: 'existing_project_plugin', PYTHONPATH: join(root, 'project-plugin') } })
            break
          case 6:
            expect(result.verification).toMatchObject({ runner: 'pytest', status: 'failed', counts: { failed: 0, failedSuites: 1 } })
            expect(result.verification.logSource).toMatch(/^command-log\//u)
            expect(await readFile(join(workspace, 'environment-report.xml'), 'utf8')).toContain('collection failure')
            expect(await readFile(join(workspace, 'project-plugin-ran.txt'), 'utf8')).toBe('1')
            run('interrupted', 'test_slow.py', { timeout: 1500 })
            break
          case 7:
            expect(result.verification).toEqual({ runner: 'pytest', status: 'interrupted', logSource: expect.any(String),
              observationRoot: expect.any(String), sources: expect.any(Array) })
            run('environment-error', '--unrecognized-pytest-fixture-option')
            break
          case 8:
            expect(result.verification).toMatchObject({ runner: 'pytest', status: 'unconfirmed', reason: 'runner_error' })
            run('version', '--version', { automatic: true })
            break
          case 9:
            expect(result.verification).toBeUndefined()
            expect(result.output).toMatch(/pytest \d/u)
            run('pipeline', `test_broken.py | ${process.platform === 'win32' ? 'Select-Object -Last 20' : 'tail -20'}`, { automatic: true })
            break
          case 10:
            expect(result.verification).toBeUndefined()
            expect(result.output).toContain('error during collection')
            run('disabled', '-o addopts= -p no:junitxml test_labels.py', { automatic: true })
            break
          case 11:
            expect(result.verification).toMatchObject({ runner: 'pytest', status: 'unconfirmed', reason: 'missing_report' })
            expect(result.output).toContain('1 passed')
            break
          default: throw new Error('Unexpected additional pytest fixture step')
        }
      }
      const finish = delta.tool_calls ? 'tool_calls' : 'stop'
      if (input.stream) {
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        const event = (part: object, reason: string | null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: part, finish_reason: reason }] })}\n\n`
        response.end(event(delta, null) + event({}, finish) + 'data: [DONE]\n\n')
      } else {
        response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', ...delta }, finish_reason: finish }] }))
      }
    } catch (error) {
      providerFailure ??= error
      response.writeHead(400).end(JSON.stringify({ error: { message: String(error) } }))
    }
  })
  try {
    await Promise.all([mkdir(join(workspace, 'empty'), { recursive: true }), mkdir(join(root, 'project-plugin'), { recursive: true })])
    await Promise.all([
      writeFile(join(workspace, 'pytest.ini'), '[pytest]\naddopts = --junitxml=project-report.xml\njunit_family = xunit2\n'),
      writeFile(join(root, 'project-plugin', 'existing_project_plugin.py'), `from pathlib import Path\n\ndef pytest_sessionstart():\n    marker = Path('project-plugin-ran.txt')\n    marker.write_text(str((int(marker.read_text()) if marker.exists() else 0) + 1))\n`),
      writeFile(join(workspace, 'label.py'), 'def label():\n    return "bad"\n'),
      writeFile(join(workspace, 'test_labels.py'), 'from label import label\n\ndef test_label():\n    assert label() == "good"\n'),
      writeFile(join(workspace, 'test_broken.py'), 'import missing_fluxagent_pytest_fixture\n'),
      writeFile(join(workspace, 'test_slow.py'), 'from time import sleep\n\ndef test_slow():\n    sleep(20)\n'),
    ])
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing pytest fixture server address')
    const profileStorage = createProfileStorageLayout(join(root, 'data'), join(root, 'device'), 'pytest-fixture-profile')
    ensureProfileStorageLayout(profileStorage)
    const open = () => new WorkbenchRuntime({ workspacePath: workspace, storagePath: join(root, 'storage'),
      runtimeStoragePath: join(root, 'runtime'), profileStorage, connectMcp: false,
      config: { ...createEmptyConfig(), provider: 'custom', model: 'pytest-fixture', apiKey: 'fixture',
        baseUrl: `http://127.0.0.1:${address.port}/v1`, contextWindow: 128_000,
        approvalPolicy: 'full', capabilityProfile: 'workspace-write', gitEnabled: false },
    })
    const waitForReady = async (workbench: WorkbenchRuntime) => {
      await vi.waitFor(() => {
        if (providerFailure) throw providerFailure
        expect(workbench.getSnapshot().runtime.status).toBe('ready')
      }, { timeout: 25_000 })
    }
    runtime = open()
    const conversationId = runtime.getSnapshot().conversation.id
    expect(runtime.submitPrompt(prompt).status).toBe('started')
    await waitForReady(runtime)
    expect(round).toBe(12)
    expect(await readFile(join(workspace, 'label.py'), 'utf8')).toContain('return "good"')
    await runtime.destroy()
    await writeFile(join(workspace, 'label.py'), 'def label():\n    return "changed after check"\n')
    runtime = open()
    await runtime.switchConversation(conversationId)
    expect(runtime.submitPrompt(followUp).status).toBe('started')
    await waitForReady(runtime)
    expect(recoveredCheck).toBe(true)
  } finally {
    server.closeAllConnections()
    await runtime?.destroy()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(root, { recursive: true, force: true })
  }
}, 65_000)
