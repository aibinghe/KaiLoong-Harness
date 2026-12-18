import { afterEach, describe, expect, it, vi } from 'vitest'
import { saveConfig } from '@kailoongos/models/config'
import type { FluxAgentConfig, WorkbenchSettingsSnapshot, WorkbenchSettingsUpdate } from '@fluxagent/workbench'
import { DesktopProductModels, MANAGED_BILLING_ERROR, MANAGED_SERVICE_ERROR, managedFailure, parseProductModels } from './productModels'
vi.mock('@kailoongos/models/config', async importOriginal => ({ ...await importOriginal<typeof import('@kailoongos/models/config')>(), saveConfig: vi.fn(config => config) }))

const model = { id: 'product-test-model', name: '产品模型', contextWindow: 4096, maxTokens: 512,
  capabilities: { tools: true, vision: false, reasoning: true, reasoningEfforts: ['low', 'high'], supportedEndpoints: ['chat/completions'] } }
const local: FluxAgentConfig = { provider: 'custom', model: 'old-local-model', baseUrl: 'https://old.example/v1', apiKey: 'old-key',
  contextWindow: 200000, maxTokens: 16000, approvalPolicy: 'ask', gitEnabled: true }
const services: DesktopProductModels[] = []
afterEach(async () => { for (const service of services.splice(0)) await service.stop() })
async function fixture(request: ConstructorParameters<typeof DesktopProductModels>[0] = async () => Response.json({ data: [model] })) {
  const service = new DesktopProductModels(request); services.push(service); await service.start()
  const config = await service.configuration(local)
  const snapshot = service.settings({ activeApiConfigId: config.activeApiConfigId, apiProfiles: config.apiConfigs!.map(({ apiKey: _key, ...profile }) => ({ ...profile, hasApiKey: true })),
    models: [{ model: 'old-local-model' }] } as unknown as WorkbenchSettingsSnapshot)
  const update: WorkbenchSettingsUpdate = { activeApiConfigId: config.activeApiConfigId, apiProfiles: snapshot.apiProfiles,
    approvalPolicy: 'ask', capabilityProfile: 'workspace-write', gitEnabled: true, profile: {} }
  return { service, config, snapshot, update }
}

describe('desktop product model boundary', () => {
  it('persists choices without credentials or transport endpoints', async () => {
    const { service, config } = await fixture()
    expect(service.persistConfiguration(config)).toBe(config)
    expect(saveConfig).toHaveBeenLastCalledWith(expect.objectContaining({ model: model.id, apiKey: '', baseUrl: '', activeApiConfigId: 'fluxagent-managed',
      apiConfigs: [expect.objectContaining({ id: 'fluxagent-managed', apiKey: '', baseUrl: '' })] }))
  })
  it('uses only the service catalog and removes local credentials from public settings', async () => {
    const { config, snapshot } = await fixture()
    expect(config).toMatchObject({ provider: 'openai', model: model.id, contextWindow: 4096, maxTokens: 512 })
    expect(config.apiKey).not.toBe(local.apiKey)
    expect(config.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/)
    expect(snapshot.models.map(item => item.model)).toEqual([model.id])
    expect(snapshot.apiProfiles[0]).toMatchObject({ baseUrl: '', hasApiKey: false })
    expect(JSON.stringify(snapshot)).not.toContain(config.apiKey)
  })

  it('protects the managed connection endpoint, credentials and catalog', async () => {
    const { service, config, update } = await fixture()
    for (const patch of [{ baseUrl: 'https://evil.example/v1' }, { apiKey: 'user-key' }, { provider: 'custom' }, { model: 'not-enabled' }]) {
      await expect(service.settingsUpdate({ ...update, apiProfiles: [{ ...update.apiProfiles[0], ...patch }] } as WorkbenchSettingsUpdate, config)).rejects.toThrow()
    }
    await expect(service.settingsUpdate({ ...update, apiProfiles: [...update.apiProfiles, ...update.apiProfiles] }, config)).rejects.toThrow()
  })

  it('saves custom connections, preserves their keys on updates and restores them without the managed service', async () => {
    const { service, config, update } = await fixture()
    const custom = { id: 'my-api', name: 'My API', provider: 'custom' as const, baseUrl: 'http://127.0.0.1:1234/v1',
      apiKey: 'my-secret', model: 'my-model', contextWindow: 32000, maxTokens: 2000,
      modelCapabilities: { supportedEndpoints: ['responses'] } }
    const prepared = await service.settingsUpdate({ ...update, activeApiConfigId: custom.id, apiProfiles: [...update.apiProfiles, custom] }, config)
    const active = await service.configuration({ ...config, activeApiConfigId: custom.id, apiConfigs: prepared.apiProfiles as FluxAgentConfig['apiConfigs'] })
    expect(active).toMatchObject({ provider: 'custom', apiKey: 'my-secret', model: 'my-model', baseUrl: custom.baseUrl })
    expect(() => service.assertAvailable('my-model', custom.id)).not.toThrow()
    service.persistConfiguration(active)
    const stored = vi.mocked(saveConfig).mock.lastCall![0]
    expect(stored).toMatchObject({ apiKey: 'my-secret', activeApiConfigId: custom.id })
    expect(stored.apiConfigs?.find(profile => profile.id === 'fluxagent-managed')).toMatchObject({ apiKey: '', baseUrl: '' })
    expect(JSON.stringify(stored)).not.toContain(config.apiKey)
    const offline = new DesktopProductModels(async () => { throw new Error('managed service must not be called') })
    services.push(offline)
    const restored = await offline.configuration(stored)
    expect(restored).toMatchObject({ apiKey: custom.apiKey, model: custom.model, activeApiConfigId: custom.id })
    const publicProfiles = restored.apiConfigs!.map(({ apiKey, ...profile }) => ({ ...profile, hasApiKey: Boolean(apiKey) }))
    const snapshot = offline.settings({ activeApiConfigId: custom.id, apiProfiles: publicProfiles,
      models: [{ model: custom.model, capabilities: {} }], modelDiscovery: { source: 'cache' } } as WorkbenchSettingsSnapshot)
    expect(snapshot.activeApiConfigId).toBe(custom.id)
    expect(snapshot.models[0].capabilities?.supportedEndpoints).toEqual(['responses'])
    expect(JSON.stringify(snapshot)).not.toContain(custom.apiKey)
    const next = await offline.settingsUpdate({ ...update, activeApiConfigId: custom.id,
      apiProfiles: snapshot.apiProfiles.map(profile => ({ ...profile, apiKey: '' })) }, restored)
    expect(next.apiProfiles.find(profile => profile.id === custom.id)?.apiKey).toBe(custom.apiKey)
  })

  it.each(['', 'retired-managed-model'])('returns from custom to an available managed model when the saved ID is %j', async savedModel => {
    const { service, config, update } = await fixture()
    const custom = { id: 'custom', name: 'My API', provider: 'custom' as const, baseUrl: 'https://custom.example/v1',
      apiKey: 'custom-key', model: 'custom-model', contextWindow: 32000, maxTokens: 2000, createdAt: 1, updatedAt: 1 }
    const current = { ...config, ...custom, activeApiConfigId: custom.id,
      apiConfigs: [{ ...config.apiConfigs![0], model: savedModel }, custom] }
    const switched = await service.settingsUpdate({ ...update,
      apiProfiles: [{ ...update.apiProfiles[0], model: savedModel }, { ...custom, apiKey: '' }] }, current)
    expect(switched.apiProfiles[0].model).toBe(model.id)
    expect(switched.apiProfiles[1].apiKey).toBe(custom.apiKey)
    await expect(service.settingsUpdate({ ...update,
      apiProfiles: [{ ...update.apiProfiles[0], model: savedModel }] }, config)).rejects.toThrow()
  })

  it('allows model discovery before entering a model ID and rejects unsafe endpoint schemes', async () => {
    const { service, config, update } = await fixture()
    const custom = { id: 'custom', name: 'Custom API', provider: 'custom' as const, baseUrl: 'https://api.example/v1',
      apiKey: 'key', model: '', contextWindow: 32000, maxTokens: 2000 }
    const request = { ...update, activeApiConfigId: custom.id, apiProfiles: [...update.apiProfiles, custom] }
    expect((await service.settingsUpdate(request, config, { preview: true })).apiProfiles[1].model).toBe('')
    await expect(service.settingsUpdate(request, config)).rejects.toThrow('模型 ID')
    for (const baseUrl of ['file:///tmp/test', 'https://user:key@api.example/v1', 'https://api.example/v1?key=secret']) {
      await expect(service.settingsUpdate({ ...request, apiProfiles: [...update.apiProfiles, { ...custom, model: 'm', baseUrl }] }, config)).rejects.toThrow('API 地址')
    }
  })

  it('replaces caller-supplied capacities and capabilities with service metadata', async () => {
    const { service, config, update } = await fixture()
    const prepared = await service.settingsUpdate({ ...update, apiProfiles: [{ ...update.apiProfiles[0], contextWindow: 999999,
      maxTokens: 999999, modelCapabilities: { vision: true }, reasoning: { enabled: true, effort: 'high' } }] }, config)
    expect(prepared.apiProfiles[0]).toMatchObject({ contextWindow: 4096, maxTokens: 512, modelCapabilities: { vision: false }, reasoning: { effort: 'high' } })
  })

  it('retains saved display metadata without allowing an unverified model during an outage', async () => {
    const { service, config, snapshot } = await fixture(async () => new Response('', { status: 503 }))
    expect(config).toMatchObject({ model: local.model, contextWindow: local.contextWindow, maxTokens: local.maxTokens })
    expect(() => service.assertAvailable(config.model)).toThrow()
    expect(snapshot.models).toEqual([])
    expect(snapshot.modelDiscovery.error).toBeTruthy()
  })

  it('retains authoritative capacities on refresh failure and recovers after retry', async () => {
    let available = true
    const { service, config } = await fixture(async path => {
      if (path !== '/models') throw new Error('must not invoke inference during outage')
      return available ? Response.json({ data: [model] }) : new Response('', { status: 503 })
    })
    available = false; await service.refresh(true)
    expect(await service.configuration(config)).toMatchObject({ model: model.id, contextWindow: model.contextWindow })
    const response = await fetch(config.baseUrl + '/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` }, body: JSON.stringify({ model: model.id }) })
    expect(response.status).toBe(503)
    expect(() => service.assertAvailable(model.id)).toThrow()
    available = true; await service.refresh(true)
    expect(() => service.assertAvailable(model.id)).not.toThrow()
  })

  it('refreshes the new account catalog without waiting for an invalidated request', async () => {
    let release!: () => void
    let entered!: () => void
    const hold = new Promise<void>(resolve => { release = resolve })
    const started = new Promise<void>(resolve => { entered = resolve })
    let requests = 0
    const nextModel = { ...model, id: 'new-account-model' }
    const { service } = await fixture(async () => {
      requests++
      const requestedModel = requests > 2 ? nextModel : model
      if (requests === 2) { entered(); await hold }
      return Response.json({ data: [requestedModel] })
    })
    const previous = service.refresh(true)
    await started
    service.invalidate()
    const configuration = service.configuration(local)
    try {
      expect(requests).toBe(3)
    } finally { release(); await previous }
    expect((await configuration).model).toBe(nextModel.id)
    expect(() => service.assertAvailable(nextModel.id)).not.toThrow()
    expect(() => service.assertAvailable(model.id)).toThrow()
  })

  it('keeps non-model preferences editable during an outage without permitting a new model', async () => {
    let available = true
    const { service, config, update } = await fixture(async () => available ? Response.json({ data: [model] }) : new Response('', { status: 503 }))
    available = false; await service.refresh(true)
    expect((await service.settingsUpdate({ ...update, approvalPolicy: 'agent' }, config)).approvalPolicy).toBe('agent')
    await expect(service.settingsUpdate({ ...update, apiProfiles: [{ ...update.apiProfiles[0], model: 'arbitrary' }] }, config)).rejects.toThrow()
  })

  it('forwards streams only for authenticated local requests using enabled models', async () => {
    const calls: string[] = []
    const { config } = await fixture(async path => {
      calls.push(path)
      return path === '/models' ? Response.json({ data: [model] }) : new Response('data: {"ok":true}\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
    })
    const call = (id: string, key = config.apiKey) => fetch(config.baseUrl + '/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify({ model: id, stream: true }) })
    expect((await call(model.id, 'wrong')).ok).toBe(false)
    expect((await call('unlisted')).ok).toBe(false)
    const response = await call(model.id)
    expect(response.headers.get('content-type')).toBe('text/event-stream')
    expect(await response.text()).toContain('[DONE]')
    expect(calls.filter(path => path === '/chat/completions')).toHaveLength(1)
  })

  it('preserves service throttling status and retry hints without exposing its error body', async () => {
    const { config } = await fixture(async path => path === '/models' ? Response.json({ data: [model] })
      : Response.json({ error: 'upstream-secret' }, { status: 429, headers: { 'Retry-After': '3' } }))
    const response = await fetch(config.baseUrl + '/responses', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` }, body: JSON.stringify({ model: model.id }) })
    expect(response.status).toBe(429)
    expect(response.headers.get('retry-after')).toBe('3')
    expect(await response.text()).not.toContain('upstream-secret')
  })

  it('relays account-service refusals with their message and marks the ones billing can resolve', async () => {
    const { config } = await fixture(async path => path === '/models' ? Response.json({ data: [model] })
      : Response.json({ error: { message: '积分不足，请前往账号中心查看余额' } }, { status: 402 }))
    const response = await fetch(config.baseUrl + '/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` }, body: JSON.stringify({ model: model.id }) })
    expect([response.status, await response.json()]).toEqual([402, { error: { message: '积分不足，请前往账号中心查看余额', type: MANAGED_BILLING_ERROR } }])
    const body = (message: string) => JSON.stringify({ error: { message } })
    // The five-hour window carries Retry-After; a concurrency limit does not and is retried by the kernel.
    expect(managedFailure(429, '3600', body('已达到 5 小时用量上限'))).toEqual({ message: '已达到 5 小时用量上限', type: MANAGED_BILLING_ERROR })
    expect(managedFailure(429, null, body('当前套餐最多同时进行 4 个托管模型请求'))).toEqual({ message: '当前套餐最多同时进行 4 个托管模型请求', type: MANAGED_SERVICE_ERROR })
    expect(managedFailure(403, null, body('该模型尚未开放计费'))).toEqual({ message: '该模型尚未开放计费', type: MANAGED_SERVICE_ERROR })
    expect(managedFailure(401, null, body('请重新登录'))).toEqual({ message: '登录已过期，请重新登录' })
    expect(managedFailure(502, null, '<html>')).toEqual({ message: '模型服务暂时不可用，请稍后重试' })
    expect(managedFailure(400, null, body('x'.repeat(400))).message).toHaveLength(300)
  })

  it('rejects duplicate and incomplete catalog entries', () => {
    expect(() => parseProductModels({ data: [model, model] })).toThrow()
    expect(() => parseProductModels({ data: [{ id: 'missing-limits' }] })).toThrow()
  })
})
