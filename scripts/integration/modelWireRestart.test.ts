import { cp, mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { AgentAttachment } from '@kailoongos/contracts/agentTypes'
import { createEmptyConfig } from '@kailoongos/models/config'
import { ModelSurface } from '@kailoongos/models/modelSurface'
import { createProfileStorageLayout, ensureProfileStorageLayout } from '@kailoongos/profiles/profileStorageLayout'
import { ConversationEventStoreV2 } from '@kailoongos/conversations/conversations/conversationEventStoreV2'
import { ConversationRepositoryV2 } from '@kailoongos/conversations/conversations/conversationRepositoryV2'
import { WorkbenchRuntime } from '@fluxagent/workbench/workbench/workbenchRuntime'

const model = 'wire-restart-fixture'
const prompt = 'Read the fixture source file.'
const callId = 'call_restart_fixture'
const fileText = 'const value = 42;\n'
const skillText = 'Verify the image against the marker WIRE-IMAGE-SKILL-263338.'
const fixtureImage = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWQAAAABJRU5ErkJggg=='
const protocols = ['chat/completions', 'responses', 'messages'] as const
type Protocol = typeof protocols[number]
const calls = {
  file: { name: 'read_file', args: { path: 'value.js' } },
  skill: { name: 'call_tool', args: { name: 'use_skill', arguments: { skill: 'wire-image-skill' } } },
}
const scenarios = protocols.flatMap(protocol => [[protocol, 'file'], [protocol, 'skill']] as const)
type FixtureCall = typeof calls[keyof typeof calls]
type WireMessage = { content?: unknown }
type WireBody = { messages?: WireMessage[]; input?: WireMessage[]; tools?: unknown[]; system?: unknown; instructions?: unknown }

function withoutAnthropicCacheMarkers(message: WireMessage): WireMessage {
  if (!Array.isArray(message.content)) return message
  const blocks = message.content.map(({ cache_control, ...block }) => block)
  const first = blocks[0]
  return { ...message, content: blocks.length === 1 && first.type === 'text' && Object.keys(first).length === 2 ? first.text : blocks }
}

function respond(response: ServerResponse, protocol: Protocol, call?: FixtureCall) {
  response.setHeader('content-type', 'text/event-stream')
  const event = (value: unknown) => response.write(`data: ${JSON.stringify(value)}\n\n`)
  if (protocol === 'messages') {
    event({ type: 'content_block_start', index: 0, content_block: call
      ? { type: 'tool_use', id: callId, name: call.name, input: {} }
      : { type: 'text', text: '' } })
    event({ type: 'content_block_delta', index: 0, delta: call
      ? { type: 'input_json_delta', partial_json: JSON.stringify(call.args) }
      : { type: 'text_delta', text: 'Fixture response.' } })
    event({ type: 'content_block_stop', index: 0 })
    event({ type: 'message_stop' })
  } else if (protocol === 'responses') {
    event({ type: 'response.completed', response: { output: call
      ? [{ type: 'function_call', call_id: callId, name: call.name, arguments: JSON.stringify(call.args) }]
      : [{ type: 'message', content: [{ type: 'output_text', text: 'Fixture response.' }] }] } })
  } else {
    event({ choices: [{ index: 0, delta: call
      ? { tool_calls: [{ index: 0, type: 'function', id: callId, function: { name: call.name, arguments: JSON.stringify(call.args) } }] }
      : { content: 'Fixture response.' }, finish_reason: call ? 'tool_calls' : 'stop' }] })
    response.write('data: [DONE]\n\n')
  }
  response.end()
}

it.each(scenarios)('preserves the %s request prefix with %s activity across reopen', async (protocol, activity) => {
  const root = await mkdtemp(join(tmpdir(), 'fluxagent-wire-restart-'))
  const workspace = join(root, 'workspace')
  const requests: WireBody[] = []
  let nextTool: FixtureCall | undefined = calls[activity]
  let receivedRequests = 0
  let serverError: unknown
  let runtime: WorkbenchRuntime | undefined
  const server = createServer(async (request, response) => {
    try {
      if (request.url?.endsWith('/models')) {
        response.end(JSON.stringify({ data: [{ id: model }] }))
        return
      }
      expect(request.url).toBe(`/v1/${protocol}`)
      receivedRequests += 1
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk)
      const incoming = JSON.parse(Buffer.concat(chunks).toString('utf8')) as WireBody
      const call = incoming.tools?.length ? nextTool : undefined
      if (incoming.tools?.length) {
        requests.push(incoming)
        nextTool = undefined
      }
      respond(response, protocol, call)
    } catch (error) {
      serverError ??= error
      response.writeHead(400).end(JSON.stringify({ error: { message: String(error) } }))
    }
  })

  try {
    await mkdir(workspace)
    await writeFile(join(workspace, 'value.js'), fileText)
    if (activity === 'skill') {
      const directory = join(workspace, '.fluxagent', 'skills', 'wire-image-skill')
      await mkdir(directory, { recursive: true })
      await writeFile(join(directory, 'SKILL.md'), '---\nname: wire-image-skill\ndescription: Check the wire fixture image.\n---\n' + skillText)
    }
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing fixture server address')
    const profileStorage = createProfileStorageLayout(join(root, 'data'), join(root, 'device'), 'wire-restart-profile')
    ensureProfileStorageLayout(profileStorage)
    const open = (layout = profileStorage) => new WorkbenchRuntime({
      workspacePath: workspace, storagePath: join(root, 'storage'), runtimeStoragePath: join(root, 'runtime'),
      profileStorage: layout, connectMcp: false,
      config: { ...createEmptyConfig(), provider: 'custom', model, apiKey: 'fixture',
        baseUrl: `http://127.0.0.1:${address.port}/v1`, modelCapabilities: { supportedEndpoints: [`/${protocol}`], vision: true },
        contextWindow: 128_000, approvalPolicy: 'full', capabilityProfile: 'workspace-write', gitEnabled: false },
    })
    const submit = async (workbench: WorkbenchRuntime, text: string, instruction: string, attachments?: AgentAttachment[]) => {
      workbench.runtime.engine.setAppendSystemPrompt(instruction)
      expect(workbench.submitPrompt(text, attachments).status).toBe('started')
      const slot = () => (workbench as unknown as { activeConversationRuntime: { activeRun: Promise<void> | null } }).activeConversationRuntime
      const run = slot().activeRun
      if (!run) throw new Error('Wire fixture did not start a foreground run')
      await run.catch(() => undefined)
      await workbench.runtime.engine.waitUntilIdle()
      if (serverError) throw serverError
      expect(slot().activeRun).toBeNull()
    }
    const messages = (request: WireBody) => request.messages ?? request.input ?? []

    runtime = open()
    let attachments: AgentAttachment[] | undefined
    if (activity === 'skill') {
      const path = join(runtime.attachmentRoot, 'fixture.png')
      const bytes = Buffer.from(fixtureImage, 'base64')
      await mkdir(runtime.attachmentRoot, { recursive: true })
      await writeFile(path, bytes)
      runtime.registerArtifact(path, 'import', { name: 'fixture.png', mime: 'image/png' })
      attachments = [{ id: 'fixture-image', type: 'image', path, filename: 'fixture.png', mime: 'image/png', size: bytes.length }]
    }
    await submit(runtime, activity === 'skill' ? 'Use the selected skill to check the attached image.' : prompt, 'Runtime context before the tool.', attachments)
    expect(runtime.getSnapshot().runtime.status).toBe('ready')
    expect(requests).toHaveLength(2)
    const afterTool = JSON.stringify(messages(requests[1]!))
    if (activity === 'work') {
      expect(afterTool).toContain('Read fixture step')
      expect(afterTool).toContain('work_execution\\" revision=\\"1\\" state=\\"current')
    } else if (activity === 'skill') {
      expect(JSON.stringify(messages(requests[0]!))).toContain(fixtureImage)
      expect(afterTool).toContain(skillText)
      expect(afterTool).toContain(fixtureImage)
    } else expect(afterTool).toContain(fileText.trim())
    await submit(runtime, 'Confirm the prior answer.', 'Runtime context before reopen.')
    expect(requests).toHaveLength(3)
    const warm = requests[2]!
    const conversationId = runtime.getSnapshot().conversation.id
    await runtime.destroy()
    runtime = open()
    await runtime.switchConversation(conversationId)
    await submit(runtime, 'Continue after reopening.', 'Runtime context after reopen.')
    expect(runtime.getSnapshot().runtime.status).toBe('ready')
    expect(requests).toHaveLength(4)
    const cold = requests[3]!
    // The Anthropic adapter marks the last two messages on each request.
    // Comparing the immutable content ignores those moving breakpoints only.
    const immutableMessages = (request: WireBody) =>
      protocol === 'messages' ? messages(request).map(withoutAnthropicCacheMarkers) : messages(request)
    const prefix = immutableMessages(warm)
    const coldPrefix = immutableMessages(cold).slice(0, prefix.length)
    if (activity === 'skill') {
      expect(JSON.stringify(coldPrefix)).toContain(fixtureImage)
      expect(JSON.stringify(coldPrefix)).toContain(skillText)
    }
    expect(JSON.stringify(coldPrefix)).toBe(JSON.stringify(prefix))
    expect(cold.tools).toEqual(warm.tools)
    expect(cold.system).toEqual(warm.system)
    expect(cold.instructions).toBe(warm.instructions)
    expect(runtime.getSnapshot().conversation.turns.some(turn => turn.metadata?.runtimeContext !== undefined)).toBe(false)

    const store = new ConversationEventStoreV2(join(profileStorage.conversationsV2Root, 'events'))
    expect(store.readAll(conversationId).filter(event => event.type === 'turn.context_updated')).toHaveLength(3)
    const updates = store.readAll(conversationId).filter(event => event.type === 'model.surface_updated')
    if (activity === 'work') {
      expect(updates.flatMap(event => event.payload.appended)).toMatchObject([
        { after: { afterToolResults: true }, snapshot: { source: 'work_execution', revision: 1, content: expect.stringContaining('Read fixture step') } },
        { snapshot: { source: 'work_execution', revision: 2, content: '' } },
      ])
    } else if (activity === 'skill') {
      expect(updates.flatMap(event => event.payload.appended)).toContainEqual(expect.objectContaining({
        snapshot: expect.objectContaining({ source: 'activated_skill:wire-image-skill', content: expect.stringContaining(skillText) }),
      }))
      expect(store.readAll(conversationId).filter(event => event.type === 'item.created' && event.payload.item.kind === 'user_message'))
        .toContainEqual(expect.objectContaining({ payload: { item: expect.objectContaining({
          payload: expect.objectContaining({ attachments: [{
            id: 'fixture-image', type: 'image', filename: 'fixture.png', relativePath: 'fixture.png',
            mime: 'image/png', size: Buffer.from(fixtureImage, 'base64').length,
          }] }),
        }) } }))
    } else expect(updates).toEqual([])
    if (protocol === 'chat/completions' && activity === 'file') {
      const receivedBeforeFailure = receivedRequests
      const append = ConversationEventStoreV2.prototype.append
      const write = vi.spyOn(ConversationEventStoreV2.prototype, 'append').mockImplementation(function (this: ConversationEventStoreV2, inputs, onAppend) {
        if (inputs.some(event => event.type === 'turn.context_updated')) throw new Error('Fixture context write failed')
        return append.call(this, inputs, onAppend)
      })
      try {
        const rejectedPrompt = 'Continue while the context store is unavailable.'
        await submit(runtime, rejectedPrompt, 'This instruction requires a durable record.')
        expect(receivedRequests).toBe(receivedBeforeFailure)
        expect(runtime.runtime.engine.getSession().turns.find(turn => turn.content === rejectedPrompt)?.metadata?.runtimeContext).toBeUndefined()
        expect(store.readAll(conversationId).filter(event => event.type === 'turn.context_updated')).toHaveLength(3)
      } finally {
        write.mockRestore()
      }
    }
    if (activity === 'file') {
      for (let index = 0; index < 6; index++) await submit(runtime, `File evidence follow-up ${index}`, '')
      await runtime.compactContext()
      expect(runtime.runtime.engine.getContextCompactionState()?.phase).toBe('completed')
      const checkpoint = store.readAll(conversationId).findLast(event => event.type === 'context.compaction_committed')
      expect(checkpoint).toBeDefined()
      const fileObservation = () => immutableMessages(requests.at(-1)!)
        .map(message => String(message.content)).find(content => content.includes('<recent_files>'))
      let warmObservation: string | undefined
      let resumedStorage = profileStorage
      let deniedStorage: typeof profileStorage | undefined
      if (protocol === 'chat/completions') {
        // Compare two branches from the same durable checkpoint and workspace.
        await cp(join(root, 'data'), join(root, 'cold-data'), { recursive: true })
        resumedStorage = createProfileStorageLayout(join(root, 'cold-data'), join(root, 'cold-device'), profileStorage.profileId)
        await cp(join(root, 'data'), join(root, 'denied-data'), { recursive: true })
        deniedStorage = createProfileStorageLayout(join(root, 'denied-data'), join(root, 'denied-device'), profileStorage.profileId)
        await submit(runtime, 'Continue with the compacted file evidence.', '')
        warmObservation = fileObservation()
        expect(warmObservation).toContain(fileText.trim())
      }
      await runtime.destroy()
      if (protocol === 'responses') await writeFile(join(workspace, 'value.js'), 'const value = 87;\n')
      if (protocol === 'messages') await unlink(join(workspace, 'value.js'))
      runtime = open(resumedStorage)
      await runtime.switchConversation(conversationId)
      await submit(runtime, 'Continue with the compacted file evidence.', '')
      const observation = fileObservation()
      if (protocol === 'chat/completions') {
        expect(observation).toBe(warmObservation)
        expect(observation).toMatch(/path="value\.js" state="verified" source_version="[a-f0-9]{64}"/u)
      } else {
        const state = protocol === 'responses' ? 'changed' : 'unconfirmed'
        expect(observation).toContain(`path="value.js" state="${state}"`)
        expect(observation).toContain('Use read_file to refresh')
        expect(observation).not.toContain(fileText.trim())
      }
      const resumedStore = new ConversationEventStoreV2(join(resumedStorage.conversationsV2Root, 'events'))
      const preparations = () => resumedStore.readAll(conversationId).flatMap(event =>
        event.type === 'model.surface_updated' && event.payload.preparedCompactionFilesFor ? [event.payload] : [])
      const compactionFileSnapshots = resumedStore.readAll(conversationId).flatMap(event =>
        event.type === 'model.surface_updated'
          ? event.payload.appended.filter(entry => entry.snapshot.source === 'compaction_files')
          : [])
      expect(compactionFileSnapshots).toMatchObject([
        { snapshot: { source: 'compaction_files' } },
        { snapshot: { source: 'compaction_files', content: '' } },
      ])
      expect(preparations()).toMatchObject([{ preparedCompactionFilesFor: checkpoint?.payload.compactionId,
        appended: [{ snapshot: { source: 'compaction_files', content: '' } }],
      }])
      await runtime.destroy()
      new ConversationRepositoryV2(resumedStorage.conversationsV2Root).rebuildAllProjections()
      runtime = open(resumedStorage)
      await runtime.switchConversation(conversationId)
      await submit(runtime, 'Follow up after the file evidence was prepared.', '')
      expect(preparations()).toHaveLength(1)
      const priorFileBlocks = immutableMessages(requests.at(-1)!).filter(message => String(message.content).includes('<recent_files>'))
      expect(priorFileBlocks).toHaveLength(1)
      if (deniedStorage) {
        await runtime.destroy()
        runtime = open(deniedStorage)
        await runtime.switchConversation(conversationId)
        runtime.runtime.engine.setDisabledTools(['read_file'])
        const read = vi.spyOn(runtime.runtime.toolExecutor, 'readFileRange')
        await submit(runtime, 'Continue with file access disabled.', '')
        expect(fileObservation()).toBeUndefined()
        expect(read.mock.calls.some(([path]) => path.endsWith('value.js'))).toBe(false)
        const deniedStore = new ConversationEventStoreV2(join(deniedStorage.conversationsV2Root, 'events'))
        expect(deniedStore.readAll(conversationId).filter(event => event.type === 'model.surface_updated'
          && event.payload.preparedCompactionFilesFor)).toMatchObject([{ payload: {
          preparedCompactionFilesFor: checkpoint?.payload.compactionId, appended: [],
        } }])
      }
    }
    if (protocol === 'chat/completions' && activity === 'work') {
      for (let index = 0; index < 6; index++) await submit(runtime, `Compaction fixture follow-up ${index}`, '')
      const engine = runtime.runtime.engine
      const activeWindow = engine.getSession().turns.map(turn => turn.id)
      const priorSegments = engine.getContextSegments()
      const priorReservoir = engine.getContextReservoir()
      const surface = (workbench: WorkbenchRuntime) => new ModelSurface(workbench.runtime.engine.getModelSurfaceState())
        .projectTurns().map(turn => turn.content)
      const uncompressedSurface = surface(runtime)
      const appendCheckpoint = ConversationEventStoreV2.prototype.append
      const checkpointWrite = vi.spyOn(ConversationEventStoreV2.prototype, 'append').mockImplementation(function (this: ConversationEventStoreV2, inputs, ...options) {
        if (inputs.some(event => event.type === 'context.compaction_committed')) throw new Error('Fixture checkpoint write failed')
        return appendCheckpoint.call(this, inputs, ...options)
      })
      try {
        await expect(runtime.compactContext()).rejects.toThrow('Fixture checkpoint write failed')
        expect(store.readAll(conversationId).some(event => event.type === 'context.compaction_committed')).toBe(false)
        expect(engine.getSession().turns.map(turn => turn.id)).toEqual(activeWindow)
        expect(engine.getContextSegments()).toEqual(priorSegments)
        expect(engine.getContextReservoir()).toEqual(priorReservoir)
        expect(engine.getContextCompactionState()?.phase).toBe('failed')
      } finally {
        checkpointWrite.mockRestore()
        runtime.retryPersistence()
      }
      expect(runtime.retryPersistence().status).toBe('healthy')
      await runtime.destroy()
      runtime = open()
      await runtime.switchConversation(conversationId)
      expect(surface(runtime)).toEqual(uncompressedSurface)
      const projectionFailure = vi.fn(() => { throw new Error('Fixture checkpoint projection failed') })
      const checkpointReplay = vi.spyOn(ConversationEventStoreV2.prototype, 'append').mockImplementation(function (this: ConversationEventStoreV2, inputs, project, onJournalCommit) {
        return appendCheckpoint.call(this, inputs,
          inputs.some(event => event.type === 'context.compaction_committed') ? projectionFailure : project,
          onJournalCommit)
      })
      try {
        await runtime.compactContext()
        expect(projectionFailure).toHaveBeenCalledTimes(1)
        expect(runtime.runtime.engine.getContextCompactionState()?.phase).toBe('completed')
        expect(runtime.runtime.engine.getSession().turns.length).toBeLessThan(activeWindow.length)
      } finally {
        checkpointReplay.mockRestore()
      }
      const checkpoints = store.readAll(conversationId).filter(event => event.type === 'context.compaction_committed')
      expect(checkpoints).toHaveLength(1)
      const committed = checkpoints[0]
      expect(committed?.payload.checkpoint).toBeDefined()
      expect(committed?.payload.snapshotAnchor).toHaveProperty('turnId')
      const compactedSurface = surface(runtime)
      expect(compactedSurface.at(-2)).toContain('state="current"')
      expect(compactedSurface.at(-1)).toContain('state="cleared"')

      await runtime.destroy()
      new ConversationRepositoryV2(profileStorage.conversationsV2Root).rebuildAllProjections()
      runtime = open()
      await runtime.switchConversation(conversationId)
      expect(surface(runtime)).toEqual(compactedSurface)
      await submit(runtime, 'Continue after compaction.', '')
      const compactedRequest = JSON.stringify(immutableMessages(requests.at(-1)!))
      expect(compactedRequest).toContain('work_execution\\" revision=\\"2\\" state=\\"cleared')

      // The first request can create the work step. The second request must wait
      // for its snapshot to be durable.
      const previousCount = receivedRequests
      const append = ConversationEventStoreV2.prototype.append
      const write = vi.spyOn(ConversationEventStoreV2.prototype, 'append').mockImplementation(function (this: ConversationEventStoreV2, inputs, onAppend) {
        if (inputs.some(event => event.type === 'model.surface_updated')) throw new Error('Fixture snapshot write failed')
        return append.call(this, inputs, onAppend)
      })
      try {
        nextTool = calls.work
        await submit(runtime, 'Create one more fixture step.', '')
        expect(receivedRequests).toBe(previousCount + 1)
        expect(store.readAll(conversationId).filter(event => event.type === 'model.surface_updated')).toHaveLength(updates.length)
      } finally {
        write.mockRestore()
      }
    }
  } finally {
    try { await runtime?.destroy() } finally {
      server.closeAllConnections()
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  }
}, 30_000)
