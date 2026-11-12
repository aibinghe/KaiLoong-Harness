import { createHash, randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AccountCredits, AccountPlan, AccountSnapshot, ProductAccount } from './accountTypes'

interface Session { accessToken: string; refreshToken: string; accessExpiresAt: number; refreshExpiresAt: number; user: ProductAccount }
class AccountRequestError extends Error { constructor(readonly status: number, message: string) { super(message) } }

function accountOrigin(value: string | undefined): string | undefined {
  if (!value) return undefined
  const url = new URL(value)
  if (url.username || url.password || url.search || url.hash || !['/', '/fluxagent-account'].includes(url.pathname)) throw new Error('账号服务地址无效')
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))) throw new Error('账号服务必须使用 HTTPS')
  return `${url.origin}${url.pathname === '/' ? '' : url.pathname}`
}
function accountPayload(value: unknown): ProductAccount {
  const user = value as ProductAccount
  if (!user || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(user.id)
    || typeof user.email !== 'string' || user.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user.email)
    || typeof user.displayName !== 'string' || !user.displayName.trim() || user.displayName.length > 80
    || !Number.isSafeInteger(user.createdAt) || !Number.isSafeInteger(user.updatedAt)
    || !Array.isArray(user.providers) || !user.providers.length || user.providers.some(provider => !['email', 'github'].includes(provider))
    || (user.avatarDataUrl !== undefined && (typeof user.avatarDataUrl !== 'string' || user.avatarDataUrl.length > 1_048_576 || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(user.avatarDataUrl)))) throw new Error('账号服务返回了无效身份')
  return { id: user.id, email: user.email, displayName: user.displayName, avatarDataUrl: user.avatarDataUrl, providers: user.providers, createdAt: user.createdAt, updatedAt: user.updatedAt }
}
const amount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const instant = (value: unknown): value is number | null => value === null || amount(value)
function planPayload(value: unknown): AccountPlan {
  const plan = value as AccountPlan
  const window = plan?.window
  if (!plan || typeof plan.id !== 'string' || !plan.id || typeof plan.name !== 'string' || !instant(plan.paidUntil)
    || (plan.cycle !== undefined && plan.cycle !== 'month' && plan.cycle !== 'year')
    || (window !== null && (!window || !amount(window.usedMicros) || !amount(window.limitMicros) || !instant(window.resetAt) || !amount(window.windowMs)))) throw new Error('账号服务返回了无效套餐信息')
  return { id: plan.id, name: plan.name, ...(plan.cycle ? { cycle: plan.cycle } : {}), paidUntil: plan.paidUntil,
    window: window && { usedMicros: window.usedMicros, limitMicros: window.limitMicros, resetAt: window.resetAt, windowMs: window.windowMs } }
}
/** Copies only the validated fields; a zero multiplier is a free model. */
function creditsPayload(value: unknown): AccountCredits {
  const credits = value as AccountCredits
  if (!credits || typeof credits.enabled !== 'boolean' || credits.unitScale !== 1_000_000
    || ![credits.balanceMicros, credits.availableMicros, credits.heldMicros, credits.expiringMicros].every(amount) || !instant(credits.nextExpiryAt)
    || !Array.isArray(credits.modelRates) || credits.modelRates.some(rate => typeof rate?.modelId !== 'string' || !amount(rate.multiplierMicros)
      || !Number.isSafeInteger(rate.offpeakPercent) || rate.offpeakPercent < 1 || rate.offpeakPercent > 100 || !amount(rate.version) || !amount(rate.effectiveAt))) throw new Error('账号服务返回了无效积分信息')
  return {
    enabled: credits.enabled, balanceMicros: credits.balanceMicros, availableMicros: credits.availableMicros, heldMicros: credits.heldMicros,
    expiringMicros: credits.expiringMicros, nextExpiryAt: credits.nextExpiryAt, unitScale: 1_000_000, plan: planPayload(credits.plan),
    modelRates: credits.modelRates.map(({ modelId, multiplierMicros, offpeakPercent, version, effectiveAt }) => ({ modelId, multiplierMicros, offpeakPercent, version, effectiveAt })),
  }
}
function sessionPayload(value: unknown): Session {
  const data = value as Session
  if (!data || !/^[A-Za-z0-9_-]{43}$/.test(data.accessToken) || !/^[A-Za-z0-9_-]{43}$/.test(data.refreshToken)
    || !Number.isSafeInteger(data.accessExpiresAt) || !Number.isSafeInteger(data.refreshExpiresAt)) throw new Error('账号服务返回了无效会话')
  return { accessToken: data.accessToken, refreshToken: data.refreshToken, accessExpiresAt: data.accessExpiresAt, refreshExpiresAt: data.refreshExpiresAt, user: accountPayload(data.user) }
}
export class DesktopAccountClient {
  private session: Session | null = null
  private loaded = false
  private loadPending: Promise<void> | null = null
  private publicMetadata: Pick<AccountSnapshot, 'methods' | 'credits'> = { methods: { email: false, github: false }, credits: null }
  private queue: Promise<unknown> = Promise.resolve()
  private pending: { ticket: string; verifier: string; expiresAt: number; link: boolean } | null = null
  private browserPending: { ticket: string; verifier: string; expiresAt: number } | null = null
  private browserGeneration = 0
  private githubGeneration = 0
  readonly origin: string | undefined
  constructor(private readonly root: string, origin: string | undefined, private readonly fetcher: typeof fetch = fetch) { this.origin = accountOrigin(origin) }
  get accountId(): string | null { return this.session?.user.id || null }
  async activityIdentity(): Promise<string | null> { return (await this.localSnapshot()).user?.id || null }
  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation)
    this.queue = next.catch(() => undefined)
    return next
  }
  private async load(): Promise<void> {
    if (this.loaded) return
    if (this.loadPending) return this.loadPending
    this.loadPending = this.loadSession().finally(() => { this.loadPending = null })
    return this.loadPending
  }
  private async loadSession(): Promise<void> {
    try {
      const record = JSON.parse(await readFile(join(this.root, 'session.json'), 'utf8'))
      if (record.origin === this.origin) {
        this.session = sessionPayload(record.session)
        if (typeof record.methods?.email === 'boolean' && typeof record.methods?.github === 'boolean') this.publicMetadata.methods = { email: record.methods.email, github: record.methods.github }
        // Cached credits are only a display hint; a stale or unreadable copy is refetched instead of blocking sign-in.
        if (record.credits) { try { this.publicMetadata.credits = creditsPayload(record.credits) } catch { this.publicMetadata.credits = null } }
      }
      this.loaded = true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') this.loaded = true
      else throw error
    }
  }
  private async save(session: Session | null): Promise<void> {
    if (!session) { await rm(join(this.root, 'session.json'), { force: true }); this.session = null; this.publicMetadata.credits = null; return }
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    await chmod(this.root, 0o700)
    const path = join(this.root, 'session.json'), temp = `${path}.${process.pid}.tmp`
    await writeFile(temp, JSON.stringify({ origin: this.origin, session, ...this.publicMetadata }), { mode: 0o600 })
    await rename(temp, path)
    this.session = session
  }
  private async request(path: string, body?: unknown, access?: string, method = body === undefined ? 'GET' : 'POST'): Promise<any> {
    if (!this.origin) throw new Error('账号服务尚未配置')
    const response = await this.fetcher(`${this.origin}${path}`, { method, redirect: 'error', signal: AbortSignal.timeout(20_000), headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(access ? { Authorization: `Bearer ${access}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    const payload = await response.json().catch(() => {
      if (response.ok) throw new Error('账号服务返回了无效响应')
      return null
    })
    if (!response.ok) throw new AccountRequestError(response.status, typeof payload?.error?.message === 'string' ? payload.error.message : '账号服务暂时不可用')
    return payload
  }
  private async access(): Promise<string> {
    await this.load()
    if (!this.session) throw new Error('请先登录')
    if (this.session.refreshExpiresAt <= Date.now()) { await this.save(null); throw new Error('登录已过期，请重新登录') }
    if (this.session.accessExpiresAt < Date.now() + 60_000) {
      try { await this.save(sessionPayload(await this.request('/v1/auth/refresh', { refreshToken: this.session.refreshToken }))) }
      catch (error) { if (error instanceof AccountRequestError && error.status === 401) await this.save(null); throw error }
    }
    return this.session!.accessToken
  }
  private async snapshotInternal(): Promise<AccountSnapshot> {
    const snapshot: AccountSnapshot = { configured: Boolean(this.origin), methods: { email: false, github: false }, user: null, credits: null }
    if (!this.origin) return snapshot
    try {
      await this.load()
      const methods = await this.request('/v1/auth/options')
      if (typeof methods.email !== 'boolean' || typeof methods.github !== 'boolean') throw new Error('账号登录方式无效')
      snapshot.methods = { email: methods.email, github: methods.github }
      this.publicMetadata.methods = snapshot.methods
      if (this.session) {
        try {
          const next = await this.request('/v1/account', undefined, await this.access())
          const user = accountPayload(next.user)
          if (user.id !== this.session!.user.id) throw new Error('账号身份不匹配，请重新登录')
          snapshot.user = user; snapshot.credits = creditsPayload(next.credits)
          this.publicMetadata.credits = snapshot.credits
          this.session!.user = user
          await this.save(this.session)
        } catch (error) {
          if (error instanceof AccountRequestError && error.status === 401) await this.save(null)
          throw error
        }
      }
    } catch (error) { snapshot.user = this.session?.user || null; snapshot.error = error instanceof Error ? error.message : '账号服务暂时不可用' }
    return snapshot
  }
  async localSnapshot(): Promise<AccountSnapshot> {
    try { await this.load() }
    catch (error) {
      return { configured: Boolean(this.origin), methods: { email: false, github: false }, user: null, credits: null, error: error instanceof Error ? error.message : '本地登录资料读取失败' }
    }
    const user = this.session && this.session.refreshExpiresAt > Date.now() ? this.session.user : null
    return structuredClone({ configured: Boolean(this.origin), methods: this.publicMetadata.methods, user, credits: user ? this.publicMetadata.credits : null })
  }
  snapshot(): Promise<AccountSnapshot> { return this.serialize(() => this.snapshotInternal()) }
  async modelServiceRequest(path: '/models' | '/chat/completions' | '/responses', options: RequestInit = {}): Promise<Response> {
    if (!['/models', '/chat/completions', '/responses'].includes(path)) throw new Error('模型服务路径无效')
    const access = await this.serialize(() => this.access())
    if (!this.origin) throw new Error('模型服务尚未配置')
    const headers = new Headers(options.headers)
    headers.set('Authorization', `Bearer ${access}`)
    headers.set('Content-Type', 'application/json')
    return this.fetcher(`${this.origin}/v1/inference${path}`, {
      ...options, headers, redirect: 'error',
      signal: options.signal ?? AbortSignal.timeout(20_000),
    })
  }
  startBrowser(mode: 'login' | 'register'): Promise<{ authorizeUrl: string; expiresAt: number }> {
    const generation = ++this.browserGeneration
    this.browserPending = null
    return this.serialize(async () => {
      await this.load()
      if (generation !== this.browserGeneration) throw new Error('浏览器登录已取消')
      if (this.session && this.session.refreshExpiresAt <= Date.now()) await this.save(null)
      if (this.session) throw new Error('请先退出当前账号')
      const verifier = randomBytes(32).toString('base64url')
      const challenge = createHash('sha256').update(verifier).digest('base64url')
      const result = await this.request('/v1/auth/desktop/start', { challenge, mode })
      if (generation !== this.browserGeneration) throw new Error('浏览器登录已取消')
      const url = new URL(result.authorizeUrl), endpoint = new URL(this.origin!)
      const base = endpoint.pathname === '/' ? '' : endpoint.pathname
      if (url.origin !== endpoint.origin || url.pathname !== `${base}/${mode}` || url.username || url.password || url.hash
        || !/^[A-Za-z0-9_-]{43}$/.test(result.ticket) || url.searchParams.get('request') !== result.ticket || !Number.isSafeInteger(result.expiresAt)) throw new Error('浏览器登录地址无效')
      this.browserPending = { ticket: result.ticket, verifier, expiresAt: result.expiresAt }
      return { authorizeUrl: url.href, expiresAt: result.expiresAt }
    })
  }
  cancelBrowser(): void { this.browserGeneration++; this.browserPending = null }
  pollBrowser(): Promise<{ pending: boolean; snapshot?: AccountSnapshot }> {
    return this.serialize(async () => {
      const generation = this.browserGeneration
      const pending = this.browserPending
      if (!pending || pending.expiresAt <= Date.now()) { this.browserPending = null; throw new Error('浏览器登录已超时，请重试') }
      const result = await this.request('/v1/auth/desktop/poll', { ticket: pending.ticket, verifier: pending.verifier })
      if (this.browserPending !== pending) {
        if (!result.pending && result.refreshToken) await this.request('/v1/auth/logout', { refreshToken: sessionPayload(result).refreshToken }).catch(() => undefined)
        return { pending: true }
      }
      if (result.pending) return { pending: true }
      this.browserPending = null
      return this.completeLogin(sessionPayload(result), () => generation === this.browserGeneration)
    })
  }
  private async completeLogin(session: Session, isCurrent: () => boolean): Promise<{ pending: boolean; snapshot?: AccountSnapshot }> {
    try { await this.save(session) } catch (error) { await this.request('/v1/auth/logout', { refreshToken: session.refreshToken }).catch(() => undefined); throw error }
    // Cancellation may arrive during either the initial write or snapshot refresh.
    if (!isCurrent()) return this.discardCancelledLogin(session)
    const snapshot = await this.snapshotInternal()
    if (!isCurrent()) return this.discardCancelledLogin(session)
    return { pending: false, snapshot }
  }
  private async discardCancelledLogin(session: Session): Promise<{ pending: true }> {
    const refreshToken = this.session?.refreshToken || session.refreshToken
    try { await this.save(null) }
    finally { await this.request('/v1/auth/logout', { refreshToken }).catch(() => undefined) }
    return { pending: true }
  }
  update(patch: { displayName?: string; avatarDataUrl?: string }): Promise<AccountSnapshot> {
    return this.serialize(async () => {
      const next = await this.request('/v1/account', patch, await this.access(), 'PATCH')
      const user = accountPayload(next.user)
      if (user.id !== this.session!.user.id) throw new Error('账号身份不匹配')
      this.session!.user = user
      await this.save(this.session)
      return this.snapshotInternal()
    })
  }
  signOutAll(): Promise<AccountSnapshot> {
    return this.serialize(async () => {
      await this.request('/v1/account/signout-all', {}, await this.access())
      this.pending = null
      this.browserPending = null
      await this.save(null)
      return this.snapshotInternal()
    })
  }
  signOut(): Promise<AccountSnapshot> {
    return this.serialize(async () => {
      await this.load()
      this.pending = null
      this.browserPending = null
      const refreshToken = this.session?.refreshToken
      await this.save(null)
      const snapshot = await this.snapshotInternal()
      if (refreshToken) { try { await this.request('/v1/auth/logout', { refreshToken }) } catch { snapshot.error = '已退出本机，服务端会话暂未撤销；联网后需在其他设备退出' } }
      return snapshot
    })
  }
  startGithub(link = false): Promise<{ authorizeUrl: string; expiresAt: number }> {
    const generation = ++this.githubGeneration
    this.pending = null
    return this.serialize(async () => {
      await this.load()
      if (generation !== this.githubGeneration) throw new Error('GitHub 授权已取消')
      if (this.session && this.session.refreshExpiresAt <= Date.now()) await this.save(null)
      if (this.session && !link) throw new Error('请先退出当前账号')
      const verifier = randomBytes(32).toString('base64url')
      const challenge = createHash('sha256').update(verifier).digest('base64url')
      const result = await this.request('/v1/auth/github/start', { challenge, link }, link ? await this.access() : undefined)
      if (generation !== this.githubGeneration) throw new Error('GitHub 授权已取消')
      const url = new URL(result.authorizeUrl)
      if (url.origin !== 'https://github.com' || url.pathname !== '/login/oauth/authorize' || url.username || url.password) throw new Error('GitHub 授权地址无效')
      if (!/^[A-Za-z0-9_-]{43}$/.test(result.ticket) || !Number.isFinite(result.expiresAt)) throw new Error('GitHub 登录信息无效')
      this.pending = { ticket: result.ticket, verifier, expiresAt: result.expiresAt, link }
      return { authorizeUrl: url.href, expiresAt: result.expiresAt }
    })
  }
  cancelGithub(): void { this.githubGeneration++; this.pending = null }
  pollGithub(): Promise<{ pending: boolean; snapshot?: AccountSnapshot }> {
    return this.serialize(async () => {
      const generation = this.githubGeneration
      const pending = this.pending
      if (!pending || pending.expiresAt <= Date.now()) { this.pending = null; throw new Error('GitHub 授权已超时，请重试') }
      const result = await this.request('/v1/auth/github/poll', { ticket: pending.ticket, verifier: pending.verifier })
      if (this.pending !== pending) {
        if (!pending.link && !result.pending && result.refreshToken) await this.request('/v1/auth/logout', { refreshToken: sessionPayload(result).refreshToken }).catch(() => undefined)
        return { pending: true }
      }
      if (result.pending) return { pending: true }
      this.pending = null
      if (pending.link) {
        if (!this.session || result.user?.id !== this.session.user.id) throw new Error('账号已切换，请重新关联')
        this.session.user = accountPayload(result.user); await this.save(this.session)
        if (generation !== this.githubGeneration) return { pending: true }
        const snapshot = await this.snapshotInternal()
        return generation === this.githubGeneration ? { pending: false, snapshot } : { pending: true }
      } else {
        return this.completeLogin(sessionPayload(result), () => generation === this.githubGeneration)
      }
    })
  }
}
