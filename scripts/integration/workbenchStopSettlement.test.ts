import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { WorkbenchRuntime } from '@fluxagent/workbench/workbench/workbenchRuntime'
import { ConversationRepositoryV2 } from '@kailoongos/conversations/conversations/conversationRepositoryV2'
import { createEmptyConfig } from '@kailoongos/models/config'
import { createProfileStorageLayout, ensureProfileStorageLayout } from '@kailoongos/profiles/profileStorageLayout'

it.each(['running', 'launching'] as const)('settles a %s terminal before the stopped parent and its queued prompt', async terminalState => {
  const root = await mkdtemp(join(tmpdir(), 'fluxagent-workbench-stop-'))
  const workspace = join(root, 'workspace')
  const parentPrompt = 'Inspect the workspace with a child and run the fixture process.'
  const childPrompt = 'Read the stop settlement fixture.'
  const queuedPrompt = 'Confirm that the first task has stopped.'
  const childClosed = Promise.withResolvers<void>()
  const releaseStop = Promise.withResolvers<void>()
  const publishLaunch = Promise.withResolvers<void>()
  let childStreaming = false
  let parentStreaming = false
  let processSpawned = false
  let queuedRequests = 0
  let round = 0
  let providerError: unknown
  let runtime: WorkbenchRuntime | undefined
  const server = createServer(async (request, response) => {
    try {
      if (request.url?.endsWith('/models')) {
        response.end(JSON.stringify({ data: [{ id: 'stop-fixture' }] }))
        return
      }
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk)
      const input = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const user = JSON.stringify(input.messages?.findLast((message: { role: string; content?: unknown }) =>
        message.role === 'user'
        && !String(message.content ?? '').startsWith('<model_context ')
        && !String(message.content ?? '').startsWith('<system-reminder>'))?.content ?? '')
      if (user.includes(queuedPrompt)) queuedRequests += 1
      let delta: Record<string, unknown> = { content: 'The queued check ran.' }
      const call = (name: string, args: Record<string, unknown>) => {
        delta = { tool_calls: [{ index: 0, id: name, type: 'function',
          function: { name, arguments: JSON.stringify(args) } }] }
      }
      const event = (part: object, finish: string | null) =>
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: part, finish_reason: finish }] })}\n\n`
      if (input.tool_choice?.function?.name === 'set_response_mode') {
        call('set_response_mode', { mode: user.includes(queuedPrompt) ? 'chat' : 'task' })
      } else if (user.includes(childPrompt)) {
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.write(event({ content: 'Child streaming has started.' }, null))
        childStreaming = true
        response.once('close', () => childClosed.resolve())
        return
      } else if (user.includes(parentPrompt)) {
        if (round++ === 0) {
          call('call_tool', { name: 'agent', arguments: { action: 'spawn', agent_type: 'research', name: 'Reader', objective: childPrompt } })
        } else if (round === 2) {
          call('run_command', { command: 'node stop-fixture.cjs', run_in_background: true })
        } else {
          response.writeHead(200, { 'content-type': 'text/event-stream' })
          response.write(event({ content: 'Parent streaming while both resources are active.' }, null))
          parentStreaming = true
          return
        }
      }
      const finish = delta.tool_calls ? 'tool_calls' : 'stop'
      if (input.stream) {
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.end(event(delta, finish) + 'data: [DONE]\n\n')
      } else {
        response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', ...delta }, finish_reason: finish }] }))
      }
    } catch (error) {
      providerError ??= error
      response.destroy()
    }
  })

  try {
    await mkdir(workspace)
    const pidFile = join(workspace, 'process.json')
    await writeFile(join(workspace, 'stop-fixture.cjs'),
      "require('node:fs').writeFileSync('process.json', JSON.stringify(process.pid)); setInterval(() => {}, 1000)\n")
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing fixture server address')
    const profileStorage = createProfileStorageLayout(join(root, 'data'), join(root, 'device'), 'stop-fixture-profile')
    ensureProfileStorageLayout(profileStorage)
    const open = () => new WorkbenchRuntime({
      workspacePath: workspace, storagePath: join(root, 'storage'), runtimeStoragePath: join(root, 'runtime'),
      profileStorage, connectMcp: false,
      config: { ...createEmptyConfig(), provider: 'custom', model: 'stop-fixture', apiKey: 'fixture',
        baseUrl: `http://127.0.0.1:${address.port}/v1`, contextWindow: 128_000,
        approvalPolicy: 'full', capabilityProfile: 'workspace-write', gitEnabled: false },
    })
    runtime = open()
    const workbench = runtime
    const conversationId = workbench.getSnapshot().conversation.id
    const repository = new ConversationRepositoryV2(profileStorage.conversationsV2Root)
    const parentRun = () => repository.projection(conversationId).runs.find(run => run.objective === parentPrompt)
    const executor = workbench.runtime.toolExecutor
    const launch = executor.startBackgroundCommand.bind(executor)
    const kill = executor.ptyKill.bind(executor)
    if (terminalState === 'launching') {
      vi.spyOn(executor, 'startBackgroundCommand').mockImplementation(async (...args) => {
        const result = await launch(...args)
        processSpawned = result.success
        await publishLaunch.promise
        return result
      })
    }
    const ptyKill = vi.spyOn(executor, 'ptyKill').mockImplementation(async id => {
      await releaseStop.promise
      return kill(id)
    })
    expect(workbench.submitPrompt(parentPrompt).status).toBe('started')
    await vi.waitFor(() => {
      if (providerError) throw providerError
      expect(childStreaming && (terminalState === 'running' ? parentStreaming : processSpawned)).toBe(true)
    }, { timeout: 10_000 })
    const pid = await vi.waitFor(async () => Number(JSON.parse(await readFile(pidFile, 'utf8'))), { timeout: 5_000 })
    expect(workbench.stopConversation(conversationId)).toBe(true)
    const queued = workbench.submitPrompt(queuedPrompt)
    expect(queued.status).toBe('queued')
    publishLaunch.resolve()
    await vi.waitFor(() => expect(ptyKill).toHaveBeenCalledOnce())
    await childClosed.promise

    expect(() => process.kill(pid, 0)).not.toThrow()
    expect(ptyKill).toHaveBeenCalledOnce()
    expect(queuedRequests).toBe(0)
    expect(workbench.getSnapshot().runtime.runState.phase).toBe('aborting')
    expect(parentRun()).toMatchObject({ status: 'stopping' })
    expect(parentRun()?.completedAt).toBeUndefined()

    releaseStop.resolve()
    await vi.waitFor(() => {
      if (providerError) throw providerError
      expect(queuedRequests).toBeGreaterThan(0)
      expect(workbench.getSnapshot().runtime.status).toBe('ready')
    }, { timeout: 10_000 })
    expect(() => process.kill(pid, 0)).toThrow()
    expect(parentRun()).toMatchObject({ status: 'cancelled', completedAt: expect.any(Number) })
    if (terminalState === 'launching') {
      const result = repository.projection(conversationId).items.find(item =>
        item.kind === 'tool_result' && item.payload.toolName === 'run_command')
      expect(result).toMatchObject({ payload: { data: { kind: 'command', sessionId: expect.any(String), process: { state: 'aborted' } } } })
    }
    expect(repository.projection(conversationId).runs.find(run => run.objective === queuedPrompt)?.status).toBe('completed')
    await workbench.destroy()
    runtime = open()
    await runtime.switchConversation(conversationId)
    expect(runtime.getSnapshot().runtime.status).toBe('ready')
    expect(parentRun()?.status).toBe('cancelled')
  } finally {
    publishLaunch.resolve()
    releaseStop.resolve()
    server.closeAllConnections()
    await runtime?.destroy()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(root, { recursive: true, force: true })
  }
}, 35_000)
