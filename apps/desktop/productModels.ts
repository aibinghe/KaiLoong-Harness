import { randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { once } from 'node:events'
import { Readable } from 'node:stream'
import type { FluxAgentConfig, WorkbenchSettingsSnapshot, WorkbenchSettingsUpdate } from '@fluxagent/workbench'
import { getModelReasoningCapabilities, normalizeNativeReasoningConfig } from '@kailoongos/models/modelRegistry'
import type { ModelCapabilities } from '@kailoongos/models/config'
import { saveConfig, switchActiveApiConfig } from '@kailoongos/models/config'

type ModelRequest = (path: '/models' | '/chat/completions' | '/responses', options?: RequestInit) => Promise<Response>
interface ProductModel { id: string; name: string; contextWindow: number; maxTokens: number; description: string; capabilities: ModelCapabilities }
export const MANAGED_API_CONFIG_ID = 'fluxagent-managed'
const PROFILE_ID = MANAGED_API_CONFIG_ID
const BODY_LIMIT = 20 * 1024 * 1024

export function parseProductModels(payload: unknown): ProductModel[] {
  const data = (payload as { data?: unknown })?.data
  if (!Array.isArray(data) || data.length > 100) throw new Error('模型目录格式无效')
  const seen = new Set<string>()
  return data.map(item => {
    if (!item || typeof item.id !== 'string' || !/^[\w./:-]{1,200}$/.test(item.id) || seen.has(item.id)
      || typeof item.name !== 'string' || !item.name.trim() || item.name.length > 100
      || !Number.isSafeInteger(item.contextWindow) || item.contextWindow < 1024 || item.contextWindow > 10_000_000
      || !Number.isSafeInteger(item.maxTokens) || item.maxTokens < 1 || item.maxTokens > item.contextWindow
      || !item.capabilities || typeof item.capabilities !== 'object' || Array.isArray(item.capabilities)) throw new Error('模型目录包含无效模型')
    seen.add(item.id)
    const capabilities: ModelCapabilities = { tools: false, vision: false, reasoning: false, structuredOutput: false,
      responsesCustomTools: false, supportedEndpoints: ['chat/completions'] }
    for (const key of ['tools', 'responsesCustomTools', 'vision', 'reasoning', 'structuredOutput', 'reasoningToggle', 'reasoningDefaultEnabled', 'reasoningMandatory', 'reasoningSupportsMaxTokens'] as const) {
      if (item.capabilities[key] !== undefined) {
        if (typeof item.capabilities[key] !== 'boolean') throw new Error('模型能力格式无效')
        capabilities[key] = item.capabilities[key]
      }
    }
    for (const key of ['inputModalities', 'outputModalities', 'supportedParameters', 'supportedEndpoints'] as const) {
      if (item.capabilities[key] !== undefined) {
        if (!Array.isArray(item.capabilities[key]) || item.capabilities[key].length > 30
          || item.capabilities[key].some((value: unknown) => typeof value !== 'string' || value.length > 100)) throw new Error('模型能力格式无效')
        capabilities[key] = [...item.capabilities[key]]
      }
    }
    const efforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
    if (item.capabilities.reasoningEfforts !== undefined) {
      if (!Array.isArray(item.capabilities.reasoningEfforts) || item.capabilities.reasoningEfforts.length > efforts.length
        || item.capabilities.reasoningEfforts.some((value: unknown) => !efforts.includes(String(value)))) throw new Error('推理配置无效')
      capabilities.reasoningEfforts = [...item.capabilities.reasoningEfforts]
    }
    if (item.capabilities.reasoningDefaultEffort !== undefined) {
      if (!capabilities.reasoningEfforts?.includes(item.capabilities.reasoningDefaultEffort)) throw new Error('默认推理配置无效')
      capabilities.reasoningDefaultEffort = item.capabilities.reasoningDefaultEffort
    }
    return { id: item.id, name: item.name.trim(), contextWindow: item.contextWindow, maxTokens: item.maxTokens,
      description: typeof item.description === 'string' ? item.description.slice(0, 1000) : '', capabilities }
  })
}

/** Error `type` for account-side refusals the user can resolve: no credits, or the five-hour plan window. */
export const MANAGED_BILLING_ERROR = 'fluxagent_billing'
/** Error `type` for other account-service refusals, shown with the service's own message. */
export const MANAGED_SERVICE_ERROR = 'fluxagent_service'
/**
 * Keeps the account service's message for the kernel's error presentation. A 402, or a 429 that
 * carries Retry-After (the five-hour window; concurrency limits retry without one), is a billing
 * refusal; anything unreadable falls back to a generic message.
 */
export function managedFailure(status: number, retryAfter: string | null, body: string): { message: string; type?: string } {
  if (status === 401) return { message: '登录已过期，请重新登录' }
  let message = ''
  try { const parsed = JSON.parse(body)?.error?.message; if (typeof parsed === 'string') message = parsed.trim().slice(0, 300) } catch {}
  if (!message) return { message: '模型服务暂时不可用，请稍后重试' }
  return { message, type: status === 402 || (status === 429 && retryAfter) ? MANAGED_BILLING_ERROR : MANAGED_SERVICE_ERROR }
}

/** Desktop transport keeps managed credentials private while users own their custom connections. */
export class DesktopProductModels {
  private server?: Server
  private readonly secret = randomBytes(32).toString('base64url')
  private baseUrl = ''
  private models: ProductModel[] = []
  private fetchedAt = 0
  private error?: string
  private refreshPromise?: Promise<void>
  private generation = 0
  constructor(private readonly request: ModelRequest) {}

  invalidate(): void { this.generation += 1; this.models = []; this.error = undefined; this.fetchedAt = 0; this.refreshPromise = undefined }

  persistConfiguration(config: FluxAgentConfig): FluxAgentConfig {
    // The managed transport is recreated each launch; custom connections are durable.
    const apiConfigs = config.apiConfigs?.map(profile => profile.id === PROFILE_ID
      ? { ...profile, apiKey: '', baseUrl: '' } : profile)
    saveConfig({ ...config, ...(config.activeApiConfigId === PROFILE_ID ? { apiKey: '', baseUrl: '' } : {}), apiConfigs })
    return config
  }

  async start(): Promise<void> {
    this.server = createServer(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Content-Type', 'application/json')
      const controller = new AbortController()
      res.on('close', () => { if (!res.writableEnded) controller.abort() })
      try {
        if (req.headers.origin || req.headers.authorization !== `Bearer ${this.secret}`) throw new Error('模型调用未授权')
        const path = req.url
        if (req.method === 'GET' && path === '/v1/models') {
          await this.refresh()
          if (this.error) throw new Error(this.error)
          res.end(JSON.stringify({ object: 'list', data: this.models.map(model => ({ ...model, context_window: model.contextWindow, max_output_tokens: model.maxTokens })) }))
          return
        }
        if (req.method !== 'POST' || !['/v1/chat/completions', '/v1/responses'].includes(path || '')) throw new Error('不支持的模型请求')
        if (!(req.headers['content-type'] || '').startsWith('application/json')) throw new Error('模型请求格式无效')
        const chunks: Buffer[] = []; let size = 0
        for await (const chunk of req) { size += chunk.length; if (size > BODY_LIMIT) throw new Error('模型请求内容过大'); chunks.push(chunk) }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        await this.refresh()
        this.requireModel(body?.model)
        const response = await this.request(path!.slice(3) as '/chat/completions' | '/responses', {
          method: 'POST', body: JSON.stringify(body), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(300_000)]),
        })
        if (!response.ok) {
          res.statusCode = response.status
          const retryAfter = response.headers.get('retry-after')
          if (retryAfter) res.setHeader('Retry-After', retryAfter)
          res.end(JSON.stringify({ error: managedFailure(response.status, retryAfter, await response.text().catch(() => '')) }))
          return
        }
        res.setHeader('Content-Type', response.headers.get('content-type') || 'application/json')
        if (!response.body) throw new Error('模型服务未返回内容')
        const stream = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream)
        stream.on('error', () => res.destroy())
        stream.pipe(res)
      } catch (error) {
        if (res.headersSent) { res.destroy(); return }
        res.statusCode = 503
        res.end(JSON.stringify({ error: { message: error instanceof Error ? error.message : '模型服务暂时不可用' } }))
      }
    })
    this.server.listen(0, '127.0.0.1')
    await once(this.server, 'listening')
    const address = this.server.address()
    if (!address || typeof address === 'string') throw new Error('无法启动模型服务')
    this.baseUrl = `http://127.0.0.1:${address.port}/v1`
  }

  async refresh(force = false): Promise<void> {
    if (!force && this.fetchedAt && Date.now() - this.fetchedAt < 60_000) return
    if (this.refreshPromise) return this.refreshPromise
    const generation = this.generation
    const pending = (async () => {
      try {
        const response = await this.request('/models')
        if (!response.ok) { await response.body?.cancel(); throw new Error('模型目录暂时不可用，请稍后刷新') }
        const models = parseProductModels(await response.json())
        if (generation !== this.generation) return
        this.models = models
        this.error = this.models.length ? undefined : '后台尚未提供可用模型'
      } catch (error) {
        if (generation !== this.generation) return
        this.error = error instanceof Error ? error.message : '模型目录暂时不可用'
      } finally { if (generation === this.generation) this.fetchedAt = Date.now() }
    })().finally(() => { if (this.refreshPromise === pending) this.refreshPromise = undefined })
    this.refreshPromise = pending
    return pending
  }

  assertAvailable(id: string, activeApiConfigId = PROFILE_ID): void {
    if (activeApiConfigId === PROFILE_ID) this.requireModel(id)
  }

  private requireModel(id: string): ProductModel {
    if (this.error) throw new Error(this.error)
    const model = this.models.find(item => item.id === id)
    if (!model) throw new Error(this.error || '该模型当前不可用，请重新选择')
    return model
  }

  async configuration(local: FluxAgentConfig): Promise<FluxAgentConfig> {
    const custom = (local.apiConfigs ?? []).filter(profile => profile.id !== PROFILE_ID)
    const activeCustom = custom.find(profile => profile.id === local.activeApiConfigId)
    const saved = local.apiConfigs?.find(profile => profile.id === PROFILE_ID)
    if (!activeCustom) await this.refresh()
    const previous = saved ?? (!activeCustom ? local : undefined)
    const selected = this.models.find(model => model.id === previous?.model) ?? this.models[0]
    // A saved selection remains visible during a managed-service outage.
    const model = selected?.id ?? previous?.model ?? ''
    const reasoning = selected ? normalizeNativeReasoningConfig(model, previous?.model === model ? previous.reasoning : undefined, 'openai', selected.capabilities) : previous?.reasoning
    const profile = { id: PROFILE_ID, name: 'FluxAgent', provider: 'openai' as const, baseUrl: this.baseUrl, apiKey: this.secret,
      model, contextWindow: selected?.contextWindow ?? previous?.contextWindow ?? 1024, maxTokens: selected?.maxTokens ?? previous?.maxTokens ?? 1,
      maxOutputTokens: selected?.maxTokens ?? previous?.maxTokens ?? 1, modelCapabilities: selected?.capabilities ?? previous?.modelCapabilities, modelMetadataSources: ['gateway' as const], reasoning,
      createdAt: saved?.createdAt ?? 1, updatedAt: saved?.updatedAt ?? 1 }
    return switchActiveApiConfig({ ...local, activeApiConfigId: activeCustom?.id ?? PROFILE_ID, apiConfigs: [profile, ...custom] }, activeCustom?.id ?? PROFILE_ID)
  }

  settings(snapshot: WorkbenchSettingsSnapshot): WorkbenchSettingsSnapshot {
    const managed = snapshot.activeApiConfigId === PROFILE_ID
    const explicitEndpoints = snapshot.apiProfiles.find(profile => profile.id === snapshot.activeApiConfigId)?.modelCapabilities?.supportedEndpoints
    return { ...snapshot,
      apiProfiles: snapshot.apiProfiles.map(profile => profile.id === PROFILE_ID
        ? { ...profile, baseUrl: '', hasApiKey: false, apiKeyPreview: undefined } : profile),
      ...(managed ? {
        models: this.models.map(model => ({ id: model.id, model: model.id, name: model.name, provider: 'openai' as const, baseUrl: '',
          contextWindow: model.contextWindow, maxTokens: model.maxTokens, maxOutputTokens: model.maxTokens, description: model.description,
          capabilities: model.capabilities, metadataSources: ['gateway' as const], availability: 'api' as const,
          reasoningCapabilities: getModelReasoningCapabilities(model.id, 'openai', model.capabilities) })),
        modelDiscovery: { source: 'network' as const, stale: Boolean(this.error), fetchedAt: this.fetchedAt, error: this.error },
      } : { models: snapshot.models.map(model => explicitEndpoints?.length
        ? { ...model, capabilities: { ...model.capabilities, supportedEndpoints: [...explicitEndpoints] } } : model) }),
    }
  }

  async settingsUpdate(update: WorkbenchSettingsUpdate, current: FluxAgentConfig, options: { preview?: boolean } = {}): Promise<WorkbenchSettingsUpdate> {
    if (!update || typeof update !== 'object' || !Array.isArray(update.apiProfiles) || !update.apiProfiles.length || update.apiProfiles.length > 32) throw new Error('模型连接配置无效')
    const ids = new Set<string>()
    for (const profile of update.apiProfiles) {
      if (!profile || typeof profile.id !== 'string' || !profile.id.trim() || ids.has(profile.id.trim())) throw new Error('模型连接 ID 无效或重复')
      ids.add(profile.id.trim())
    }
    const managed = update.apiProfiles.filter(profile => profile.id === PROFILE_ID)
    if (managed.length !== 1 || !update.apiProfiles.some(profile => profile.id === update.activeApiConfigId)) throw new Error('请选择有效的模型连接')
    const selected = managed[0]
    if (selected.provider !== 'openai' || selected.baseUrl || selected.apiKey) throw new Error('FluxAgent 连接由后台管理')
    if (selected.reasoning && (typeof selected.reasoning !== 'object'
      || (selected.reasoning.enabled !== undefined && typeof selected.reasoning.enabled !== 'boolean')
      || (selected.reasoning.budgetTokens !== undefined && (!Number.isSafeInteger(selected.reasoning.budgetTokens) || selected.reasoning.budgetTokens < 1)))) throw new Error('推理设置无效')
    const profiles = update.apiProfiles.map(profile => {
      if (profile.id === PROFILE_ID) return profile
      let url: URL
      try { url = new URL(profile.baseUrl) } catch { throw new Error('请输入有效的 API 地址') }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('API 地址需使用 HTTP 或 HTTPS，且不能包含账号、参数或片段')
      const apiKey = profile.apiKey?.trim() || current.apiConfigs?.find(existing => existing.id === profile.id)?.apiKey || ''
      if (!apiKey) throw new Error('请输入 API Key')
      if (!profile.name?.trim() || (!options.preview && !profile.model?.trim())) throw new Error('请填写连接名称和模型 ID')
      return { ...profile, apiKey }
    })
    if (update.activeApiConfigId === PROFILE_ID) {
      await this.refresh()
      const previous = current.apiConfigs?.find(profile => profile.id === PROFILE_ID)
      const switchingToManaged = current.activeApiConfigId !== PROFILE_ID
      if (!switchingToManaged && !(this.error && selected.model === previous?.model)) {
        if (selected.model) this.requireModel(selected.model)
        else if (this.models.length) throw new Error('请选择可用模型')
      }
      // Returning from a custom connection may carry an empty or retired saved ID.
      // configuration resolves that saved choice against the current catalog.
    }
    const config = await this.configuration({ ...current, activeApiConfigId: update.activeApiConfigId, apiConfigs: profiles.map(profile => ({
      ...profile, apiKey: profile.apiKey || '', createdAt: current.apiConfigs?.find(existing => existing.id === profile.id)?.createdAt ?? Date.now(), updatedAt: Date.now(),
    })) })
    const hydratedManaged = config.apiConfigs!.find(profile => profile.id === PROFILE_ID)!
    // Workbench validates custom inputs before normalization; keep their numeric/provider fields intact.
    return { ...update, apiProfiles: profiles.map(profile => profile.id === PROFILE_ID ? hydratedManaged : profile) }
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = undefined
    if (!server) return
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
}
