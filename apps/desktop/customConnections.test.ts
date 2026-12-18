import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { WorkbenchRuntime, type FluxAgentConfig, type WorkbenchSettingsSnapshot, type WorkbenchSettingsUpdate } from '@fluxagent/workbench'
import { getConfigFile, loadConfig } from '@kailoongos/models/config'
vi.mock('electron', () => ({ nativeImage: {} }))
import { DesktopRuntimeHost } from './runtimeHost'
import { DesktopProductModels } from './productModels'
import { CUSTOM_SUBAGENT_MODEL_OPTION, SUBAGENT_ROUTING_SLOTS, createCustomApiConnections } from './renderer/customApiConnections'

function updateFrom(snapshot: WorkbenchSettingsSnapshot): WorkbenchSettingsUpdate {
  return { activeApiConfigId: snapshot.activeApiConfigId, approvalPolicy: snapshot.approvalPolicy,
    capabilityProfile: snapshot.capabilityProfile, gitEnabled: snapshot.gitEnabled, profile: {},
    apiProfiles: snapshot.apiProfiles.map(({ hasApiKey: _has, apiKeyPreview: _preview, ...profile }) => profile) }
}

it('previews without persistence, saves and switches actual runtimes, and reloads custom credentials offline', async () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-custom-connections-'))
  const workspace = join(root, 'workspace'); mkdirSync(workspace)
  vi.stubEnv('FLUXAGENT_CONFIG_DIR', join(root, 'config'))
  vi.stubEnv('FLUXAGENT_CONVERSATIONS_DIR', join(root, 'conversations'))
  let managedRequests = 0
  const managedModel = { id: 'managed-model', name: 'Managed', contextWindow: 8000, maxTokens: 1000, capabilities: { tools: true } }
  const service = new DesktopProductModels(async () => { managedRequests++; return Response.json({ data: [managedModel] }) })
  await service.start()
  const config = await service.configuration({ provider: 'custom', apiKey: '', model: '', baseUrl: '', contextWindow: 32000,
    maxTokens: 2000, approvalPolicy: 'ask', capabilityProfile: 'workspace-write', gitEnabled: false, apiConfigs: [] } as FluxAgentConfig)
  service.persistConfiguration(config)
  const runtime = new WorkbenchRuntime({ workspacePath: workspace, config, persistConfig: next => service.persistConfiguration(next) })
  const host = Reflect.construct(DesktopRuntimeHost, [workspace, { productModels: service }]) as DesktopRuntimeHost
  Object.assign(host, { runtime, runtimeConfig: config })
  const fetchModels = vi.fn(async (url: unknown) => {
    if (String(url).startsWith('http://127.0.0.1:')) return Response.json({ data: [managedModel] })
    expect(String(url)).toBe('https://custom.example/v1/models')
    return Response.json({ data: [{ id: 'custom-model', name: 'Custom', context_window: 32000, max_output_tokens: 2000,
      capabilities: { tools: true } }] })
  })
  vi.stubGlobal('fetch', fetchModels)
  try {
    const original = readFileSync(getConfigFile(), 'utf8')
    const publicSettings = service.settings(await runtime.getSettings(false))
    const custom = { id: 'custom-test', name: 'Custom connection', provider: 'custom' as const,
      apiKey: 'custom-secret', baseUrl: 'https://custom.example/v1', model: '', contextWindow: 32000, maxTokens: 2000,
      modelCapabilities: { supportedEndpoints: ['responses'] },
      subAgentModels: { fast: 'fast-m', balanced: 'bal-m', deep: 'deep-architect-m', worker: 'worker-m' } }
    const draft = { ...updateFrom(publicSettings), activeApiConfigId: custom.id, apiProfiles: [...updateFrom(publicSettings).apiProfiles, custom] }
    const preview = await host.previewSettingsModels(draft)
    expect(preview.models.find(model => model.model === 'custom-model')).toBeTruthy()
    expect(preview.models[0].capabilities?.supportedEndpoints).toEqual(['responses'])
    expect(readFileSync(getConfigFile(), 'utf8')).toBe(original)
    expect(JSON.stringify(preview)).not.toContain('custom-secret')
    await expect(host.previewSettingsModels({ ...draft, apiProfiles: [...draft.apiProfiles.slice(0, 1), { ...custom, contextWindow: -1 }] })).rejects.toThrow('context window')
    custom.model = 'custom-model'
    const result = await host.saveSettings(draft)
    expect(result.settings.activeApiConfigId).toBe(custom.id)
    expect(result.snapshot.runtime.model).toBe(custom.model)
    expect(result.settings.apiProfiles.find(profile => profile.id === custom.id)?.subAgentModels).toEqual({
      fast: 'fast-m', balanced: 'bal-m', deep: 'deep-architect-m', worker: 'worker-m',
    })
    expect(JSON.stringify(result)).not.toContain('custom-secret')
    expect(await loadConfig()).toMatchObject({
      activeApiConfigId: custom.id,
      apiKey: custom.apiKey,
      model: custom.model,
      subAgentModels: { fast: 'fast-m', balanced: 'bal-m', deep: 'deep-architect-m', worker: 'worker-m' },
    })
    const beforeRefresh = managedRequests
    await host.getSettings(true)
    expect(managedRequests).toBe(beforeRefresh)
    const offline = new DesktopProductModels(async () => { throw new Error('managed offline') })
    const restored = await offline.configuration(await loadConfig())
    expect(restored).toMatchObject({ activeApiConfigId: custom.id, apiKey: custom.apiKey, baseUrl: custom.baseUrl })
    const managedDraft = updateFrom(result.settings)
    managedDraft.activeApiConfigId = 'fluxagent-managed'
    const back = await host.saveSettings(managedDraft)
    expect(back.snapshot.runtime.model).toBe(managedModel.id)
    expect((await loadConfig()).apiConfigs?.find(profile => profile.id === custom.id)?.apiKey).toBe(custom.apiKey)
    expect((await loadConfig()).apiConfigs?.find(profile => profile.id === 'fluxagent-managed')).toMatchObject({ apiKey: '', baseUrl: '' })
    const removed = updateFrom(back.settings)
    removed.apiProfiles = removed.apiProfiles.filter(profile => profile.id !== custom.id)
    await host.saveSettings(removed)
    expect((await loadConfig()).apiConfigs?.map(profile => profile.id)).toEqual(['fluxagent-managed'])
  } finally {
    await host.destroy(); await service.stop(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true })
  }
})


it.each(['chat/completions', 'responses', 'messages'] as const)('runs a saved custom %s connection through the real local HTTP transport', async endpoint => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-custom-wire-'))
  const workspace = join(root, 'workspace'); mkdirSync(workspace)
  vi.stubEnv('FLUXAGENT_CONFIG_DIR', join(root, 'config'))
  vi.stubEnv('FLUXAGENT_CONVERSATIONS_DIR', join(root, 'conversations'))
  const answer = `Custom ${endpoint} connection succeeded.`
  const testReasoning = endpoint === 'responses'
  const modelId = testReasoning ? 'gpt-5.2' : 'custom-wire-fixture'
  const capabilities = {
    supportedEndpoints: [endpoint], tools: true, vision: false, reasoning: testReasoning,
    ...(testReasoning ? { reasoningEfforts: ['medium', 'xhigh'] as const, reasoningDefaultEffort: 'medium' as const } : {}),
  }
  const requests: Array<{ path: string; headers: import('node:http').IncomingHttpHeaders; body: Record<string, unknown> }> = []
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.end(JSON.stringify({ data: [{ id: modelId, name: 'Local wire fixture', context_window: 128000,
        max_output_tokens: 4096, capabilities, supported_endpoint_types: [endpoint] }] }))
      return
    }
    if (req.method !== 'POST' || req.url !== `/v1/${endpoint}`) {
      res.statusCode = 404; res.end(JSON.stringify({ error: 'Unexpected endpoint' })); return
    }
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
    requests.push({ path: req.url, headers: req.headers, body })
    if (body.stream !== true) {
      const text = 'Local custom API task'
      res.end(JSON.stringify(endpoint === 'messages' ? { content: [{ type: 'text', text }] }
        : endpoint === 'responses' ? { output: [{ type: 'message', content: [{ type: 'output_text', text }] }] }
          : { choices: [{ message: { role: 'assistant', content: text } }] }))
      return
    }
    res.setHeader('Content-Type', 'text/event-stream')
    const frames = endpoint === 'messages' ? [
      { type: 'message_start', message: { id: 'local-message', usage: { input_tokens: 20 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 10 } },
      { type: 'message_stop' },
    ] : endpoint === 'responses' ? [
      { type: 'response.output_text.delta', delta: answer },
      { type: 'response.completed', response: { id: 'local-response', status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: answer }] }], usage: { input_tokens: 20, output_tokens: 10 } } },
    ] : [{ id: 'local-chat', choices: [{ delta: { content: answer }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 20, completion_tokens: 10 } }]
    for (const frame of frames) res.write(`data: ${JSON.stringify(frame)}\n\n`)
    res.end('data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing local fixture port')
  const baseUrl = `http://127.0.0.1:${address.port}/v1`
  const managedInference = vi.fn()
  const service = new DesktopProductModels(async path => {
    if (path !== '/models') { managedInference(path); throw new Error('Must use the custom provider') }
    return Response.json({ data: [{ id: 'managed-fixture', name: 'Managed', contextWindow: 8000, maxTokens: 1000, capabilities: { tools: true } }] })
  })
  await service.start()
  const config = await service.configuration({ provider: 'custom', apiKey: '', model: '', baseUrl: '', contextWindow: 128000,
    maxTokens: 4096, approvalPolicy: 'ask', capabilityProfile: 'workspace-write', gitEnabled: false, apiConfigs: [] } as FluxAgentConfig)
  const runtime = new WorkbenchRuntime({ workspacePath: workspace, config, persistConfig: next => service.persistConfiguration(next) })
  const host = Reflect.construct(DesktopRuntimeHost, [workspace, { productModels: service }]) as DesktopRuntimeHost
  Object.assign(host, { runtime, runtimeConfig: config })
  try {
    await runtime.initializePlatform()
    const current = updateFrom(await host.getSettings())
    const previous = { ...current.apiProfiles[0], id: 'previous-deepseek', name: 'DeepSeek', provider: 'deepseek' as const,
      model: 'deepseek-reasoner', apiKey: 'previous-fixture-key', baseUrl }
    if (testReasoning) {
      const old = await host.saveSettings({ ...current, activeApiConfigId: previous.id, apiProfiles: [...current.apiProfiles, previous] })
      Object.assign(current, updateFrom(old.settings))
    }
    const custom = { id: 'custom-wire', name: 'Local API fixture', provider: endpoint === 'messages' ? 'anthropic' as const : testReasoning ? 'openai' as const : 'custom' as const,
      apiKey: 'local-wire-secret', baseUrl, model: '', contextWindow: 128000, maxTokens: 4096,
      modelCapabilities: { ...capabilities, reasoningEfforts: capabilities.reasoningEfforts ? [...capabilities.reasoningEfforts] : undefined } }
    const draft = { ...current, activeApiConfigId: custom.id, apiProfiles: [...current.apiProfiles, custom] }
    const preview = await host.previewSettingsModels(draft)
    expect(preview.models.some(model => model.model === modelId)).toBe(true)
    custom.model = modelId
    const settingsEvents: WorkbenchSettingsSnapshot[] = []
    runtime.subscribe(event => { if (event.type === 'settings-updated') settingsEvents.push(event.settings) })
    const saved = await host.saveSettings(draft)
    if (testReasoning) {
      expect(settingsEvents.at(-1)?.activeApiConfigId).toBe(custom.id)
      expect(saved.snapshot.runtime.reasoning?.effort).toBe('medium')
      const config = { enabled: true, effort: 'xhigh' as const }
      const before = await loadConfig()
      await expect(host.saveSettings({ modelReasoning: { apiConfigId: current.activeApiConfigId!, model: previous.model, config } }))
        .rejects.toThrow('当前模型已切换')
      expect(await loadConfig()).toEqual(before)
      const raised = await host.saveSettings({ modelReasoning: { apiConfigId: custom.id, model: modelId, config } })
      expect(raised.snapshot.runtime).toMatchObject({ model: modelId, reasoning: config })
      expect(raised.settings.apiProfiles.map(profile => profile.id)).toEqual(saved.settings.apiProfiles.map(profile => profile.id))
      expect((await loadConfig()).apiConfigs?.find(profile => profile.id === previous.id))
        .toEqual(before.apiConfigs?.find(profile => profile.id === previous.id))
      expect(await loadConfig()).toMatchObject({ activeApiConfigId: custom.id, model: modelId, apiKey: custom.apiKey, reasoning: config })
    }
    expect(host.submitPrompt('Reply with a short connection confirmation.').status).toBe('started')
    await vi.waitFor(() => expect(runtime.runtime.engine.getSession().turns.some(turn => turn.role === 'assistant' && turn.content === answer)).toBe(true), { timeout: 8000 })
    await vi.waitFor(() => expect(runtime.getSnapshot().runtime.status).toBe('ready'))
    const streaming = requests.filter(request => request.body.stream === true)
    expect(streaming).toHaveLength(1)
    expect(streaming[0]).toMatchObject({ path: `/v1/${endpoint}`, body: { model: modelId } })
    if (testReasoning) expect(streaming[0].body.reasoning).toMatchObject({ effort: 'xhigh' })
    expect(streaming[0].headers[endpoint === 'messages' ? 'x-api-key' : 'authorization']).toBe(endpoint === 'messages' ? 'local-wire-secret' : 'Bearer local-wire-secret')
    expect(managedInference).not.toHaveBeenCalled()
    expect(JSON.stringify(await host.getSettings())).not.toContain('local-wire-secret')
  } finally {
    await host.destroy(); await service.stop()
    server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true })
  }
}, 15000)

it('renders fast · balanced · deep · worker subagent routing, supports custom model ID inputs when models are empty or via __custom__, and renders managed routing', async () => {
  expect(SUBAGENT_ROUTING_SLOTS.map(([slot]) => slot)).toEqual(['fast', 'balanced', 'deep', 'worker'])

  const originalDocument = globalThis.document
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { body: {} },
  })
  try {
    let savedUpdate: WorkbenchSettingsUpdate | undefined
    let currentSnapshot: WorkbenchSettingsSnapshot = {
      schemaVersion: 1,
      activeApiConfigId: 'custom-1',
      approvalPolicy: 'ask',
      capabilityProfile: 'workspace-write',
      gitEnabled: true,
      apiProfiles: [
        {
          id: 'fluxagent-managed',
          name: 'FluxAgent',
          provider: 'openai',
          baseUrl: '',
          model: 'flux-pro',
          contextWindow: 200_000,
          maxTokens: 65_536,
          hasApiKey: false,
          createdAt: 1,
          updatedAt: 1,
        },
        {
          id: 'custom-1',
          name: 'Relay Gateway',
          provider: 'custom',
          baseUrl: 'https://relay.example/v1',
          model: 'main-pro',
          contextWindow: 200_000,
          maxTokens: 65_536,
          hasApiKey: true,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      models: [],
      modelDiscovery: { source: 'cache', stale: false, fetchedAt: 1 },
      profile: {} as WorkbenchSettingsSnapshot['profile'],
      skills: [],
      mcpServers: [],
      projectMcp: { untrusted: [], digest: null, errors: [] },
      plugins: { plugins: [], warnings: [] },
    }

    const controller = createCustomApiConnections({
      bridge: {
        edition: 'official',
        getSettings: async () => currentSnapshot,
        previewSettingsModels: async () => currentSnapshot,
      } as unknown as FluxAgentDesktopBridge,
      snapshot: () => currentSnapshot,
      save: async update => { savedUpdate = update },
      perform: async operation => { await operation() },
      render: () => {},
      focus: () => {},
    })

    // 1. Custom connection with empty discovered models shows all 4 slots + custom model ID inputs
    const customHtml = controller.render(currentSnapshot)
    expect(customHtml).toContain('fast · balanced · deep · worker')
    for (const slot of ['fast', 'balanced', 'deep', 'worker']) {
      expect(customHtml).toContain(`data-api-subagent-slot="${slot}"`)
      expect(customHtml).toContain(`data-api-subagent-custom="${slot}"`)
    }

    // Typing a custom deep model ID updates the draft and saves on submit
    const deepInput = {
      dataset: { apiSubagentCustom: 'deep' },
      value: 'deepseek-reasoner-architect',
      closest: () => null,
    } as unknown as HTMLInputElement
    expect(controller.onInput(deepInput)).toBe(true)
    expect(controller.onSubmit({
      dataset: { form: 'api-connection' },
      querySelector: () => ({ open: true }),
    } as unknown as HTMLFormElement)).toBe(true)
    await vi.waitFor(() => expect(savedUpdate).toBeDefined())
    expect(savedUpdate?.apiProfiles.find(profile => profile.id === 'custom-1')?.subAgentModels).toEqual({
      deep: 'deepseek-reasoner-architect',
    })

    // 2. Managed connection detail renders subagent routing and saves slot selection
    currentSnapshot = {
      ...currentSnapshot,
      activeApiConfigId: 'fluxagent-managed',
      models: [{
        id: 'flux-architect-deep',
        model: 'flux-architect-deep',
        name: 'Flux Architect Deep',
        description: '',
        provider: 'openai',
        baseUrl: '',
        contextWindow: 200_000,
        maxTokens: 65_536,
        reasoningCapabilities: null,
      }],
    }
    controller.reset()
    const managedHtml = controller.render(currentSnapshot)
    expect(managedHtml).toContain('data-api-managed-subagent-routing')
    expect(managedHtml).toContain('fast · balanced · deep · worker')
    expect(managedHtml).toContain(`value="${CUSTOM_SUBAGENT_MODEL_OPTION}"`)

    savedUpdate = undefined
    expect(controller.onChange({
      dataset: { apiManagedSubagentSlot: 'deep' },
      value: 'flux-architect-deep',
    } as unknown as HTMLSelectElement)).toBe(true)
    await vi.waitFor(() => expect(savedUpdate).toBeDefined())
    expect(savedUpdate?.apiProfiles.find(profile => profile.id === 'fluxagent-managed')?.subAgentModels).toEqual({
      deep: 'flux-architect-deep',
    })
  } finally {
    Object.defineProperty(globalThis, 'document', { configurable: true, value: originalDocument })
  }
})
