import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { WorkbenchRuntime, type FluxAgentConfig, type WorkbenchSettingsSnapshot, type WorkbenchSettingsUpdate } from '@fluxagent/workbench'
import { getConfigFile, loadConfig } from '@fluxos/models/config'
vi.mock('electron', () => ({ nativeImage: {} }))
import { DesktopRuntimeHost } from './runtimeHost'
import { DesktopProductModels } from './productModels'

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
      modelCapabilities: { supportedEndpoints: ['responses'] } }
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
    expect(JSON.stringify(result)).not.toContain('custom-secret')
    expect(await loadConfig()).toMatchObject({ activeApiConfigId: custom.id, apiKey: custom.apiKey, model: custom.model })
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
  const modelId = 'custom-wire-fixture'
  const requests: Array<{ path: string; headers: import('node:http').IncomingHttpHeaders; body: Record<string, unknown> }> = []
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.end(JSON.stringify({ data: [{ id: modelId, name: 'Local wire fixture', context_window: 128000,
        max_output_tokens: 4096, capabilities: { tools: true, vision: false, reasoning: false }, supported_endpoint_types: [endpoint] }] }))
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
    const current = await host.getSettings()
    const custom = { id: 'custom-wire', name: 'Local API fixture', provider: endpoint === 'messages' ? 'anthropic' as const : 'custom' as const,
      apiKey: 'local-wire-secret', baseUrl, model: '', contextWindow: 128000, maxTokens: 4096,
      modelCapabilities: { supportedEndpoints: [endpoint], tools: true, reasoning: false } }
    const draft = { ...updateFrom(current), activeApiConfigId: custom.id, apiProfiles: [...updateFrom(current).apiProfiles, custom] }
    const preview = await host.previewSettingsModels(draft)
    expect(preview.models.some(model => model.model === modelId)).toBe(true)
    custom.model = modelId
    await host.saveSettings(draft)
    expect(host.submitPrompt('Reply with a short connection confirmation.').status).toBe('started')
    await vi.waitFor(() => expect(runtime.runtime.engine.getSession().turns.some(turn => turn.role === 'assistant' && turn.content === answer)).toBe(true), { timeout: 8000 })
    await vi.waitFor(() => expect(runtime.getSnapshot().runtime.status).toBe('ready'))
    const streaming = requests.filter(request => request.body.stream === true)
    expect(streaming).toHaveLength(1)
    expect(streaming[0]).toMatchObject({ path: `/v1/${endpoint}`, body: { model: modelId } })
    expect(streaming[0].headers[endpoint === 'messages' ? 'x-api-key' : 'authorization']).toBe(endpoint === 'messages' ? 'local-wire-secret' : 'Bearer local-wire-secret')
    expect(managedInference).not.toHaveBeenCalled()
    expect(JSON.stringify(await host.getSettings())).not.toContain('local-wire-secret')
  } finally {
    await host.destroy(); await service.stop()
    server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true })
  }
}, 15000)
