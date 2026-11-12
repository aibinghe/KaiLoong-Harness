import './userProfile.css'
import { RenderLifetime } from '@fluxagent/renderer'
import { brandIcon } from '@fluxagent/renderer/brandIcons'
import type { DesktopUserActivity } from '../desktopTypes'
import type { AccountCredits, AccountSnapshot } from '../accountTypes'
import { formatCredits } from './accountCredits'
import { presentDesktopError } from './conversationRendering'
import { profileAvatarMarkup, profileColor } from './profileIdentity'
import { activityDayLabel, profileActivityMarkup, profileActivityOverview } from './profileActivityView'
import { formatNumber, getLocale, t, type MessageKey } from '@fluxagent/i18n'

// Plan, balance, expiry and the five-hour window. Only the server charges; this row only reports.
function creditsMarkup(credits: AccountCredits): string {
  const amount = (micros: number) => formatCredits(micros, credits.unitScale)
  const day = (time: number) => new Intl.DateTimeFormat(getLocale(), { month: 'numeric', day: 'numeric' }).format(time)
  const clock = (time: number) => new Intl.DateTimeFormat(getLocale(), { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(time)
  const { plan } = credits, window = plan.window
  const facts = [
    `<span class="account-plan-name">${escapeHtml(plan.name)}</span>`,
    plan.paidUntil ? `<span>${t('userProfile.planPaidUntil', { date: day(plan.paidUntil) })}</span>` : '',
    credits.heldMicros ? `<span>${t('userProfile.creditsAvailable', { amount: amount(credits.availableMicros) })}</span>` : '',
    credits.expiringMicros ? `<span class="is-warning">${t('userProfile.creditsExpiring', { amount: amount(credits.expiringMicros) })}</span>` : '',
  ].filter(Boolean).join('')
  const ratio = window && window.limitMicros ? Math.min(1, window.usedMicros / window.limitMicros) : 0
  const meter = window ? `<div class="account-plan-window${window.resetAt ? ' is-full' : ''}"><span>${t('userProfile.window', { used: amount(window.usedMicros), limit: amount(window.limitMicros) })}</span><span class="account-plan-meter" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(ratio * 100)}"><i style="--plan-window:${ratio.toFixed(4)}"></i></span>${window.resetAt ? `<small>${t('userProfile.windowReset', { time: clock(window.resetAt) })}</small>` : ''}</div>` : ''
  return `<div class="account-setting-row account-plan-row" data-setting-row="credits"><div class="account-row-copy"><strong>${t('userProfile.credits')}</strong><p>${t('userProfile.creditsDescription')}</p>
      <div class="account-plan-facts">${facts}</div>${meter}${credits.enabled ? '' : `<p class="account-plan-trial">${t('userProfile.creditsTrial')}</p>`}</div>
    <div class="account-row-control account-plan-control"><strong class="account-credit-value">${t('userProfile.creditsBalance', { amount: amount(credits.balanceMicros) })}</strong><button class="ui-button" type="button" data-manage-subscription>${t('userProfile.manageSubscription')}</button></div></div>`
}
interface UserProfileOptions {
  showToast(message: string): void
  onIdentityChanged(snapshot: AccountSnapshot): void
  onOpen(): Promise<void> | void
  onClose(): void
}

export interface UserProfileController {
  initialize(): Promise<void>
  dispose(): void
  open(anchor?: HTMLElement): Promise<void>
  mount(container: HTMLElement): Promise<void>
  close(): void
  refreshActivity(): Promise<void>
  isOpen(): boolean
  isBusy(): boolean
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!)
}

const camera = brandIcon('camera')

/** StarWard mark as vector paths so it follows the active theme at any scale. */
const starwardMark = (className: string) => `<svg class="${className}" viewBox="140 228 996 822" aria-hidden="true" focusable="false"><path d="M320 498 1130 233 860 446 320 650Z"/><path d="M146 1030 320 752 812 488Z"/><path d="M428 846 634 706 766 808 766 574 990 800 990 1045Z"/></svg>`

/** A single card over a still, blurred colour field; the app icon tile, title and both entries sit inside the card. */
function welcomeMarkup(): string {
  return `<div class="account-welcome" data-state="idle">
    <section class="account-welcome-panel">
      <div class="account-welcome-message"><span class="account-welcome-tile">${starwardMark('account-welcome-mark')}</span><h1 id="account-welcome-title">${escapeHtml(t('userProfile.welcome.title'))}</h1><p>${escapeHtml(t('userProfile.welcome.description'))}</p></div>
      <div class="account-welcome-actions">
        <div class="account-welcome-entry"><button class="account-welcome-button is-primary" type="button" data-welcome-login data-identity-control><span>${escapeHtml(t('userProfile.welcome.login'))}</span>${brandIcon('external')}</button><button class="account-welcome-button" type="button" data-welcome-register data-identity-control><span>${escapeHtml(t('userProfile.welcome.create'))}</span></button></div>
        <div class="account-browser-status" role="status" hidden><div class="account-browser-status-box">${brandIcon('browser')}<span data-browser-status-text></span></div><p class="account-welcome-line"><span>${escapeHtml(t('userProfile.welcome.browserHint'))}</span><button type="button" data-browser-reopen>${escapeHtml(t('userProfile.welcome.reopen'))}</button><span aria-hidden="true">·</span><button type="button" data-browser-cancel>${escapeHtml(t('userProfile.welcome.cancel'))}</button></p></div>
        <p class="user-profile-feedback" role="status" aria-live="polite"></p>
      </div>
    </section>
    <p class="account-welcome-note">${escapeHtml(t('userProfile.welcome.localData'))}</p>
  </div>`
}

export function createUserProfile(app: HTMLElement, bridge: FluxAgentDesktopBridge, options: UserProfileOptions): UserProfileController {
  const lifetime = new RenderLifetime()
  const overlay = document.createElement('div')
  overlay.className = 'user-profile-overlay'
  overlay.hidden = true
  overlay.innerHTML = `<section class="user-profile-dialog" role="dialog" aria-modal="true" aria-labelledby="user-profile-title" tabindex="-1"><header class="user-profile-header"><span id="user-profile-title">${t('userProfile.title')}</span><button class="user-profile-close" type="button" aria-label="${t('userProfile.close')}" >${brandIcon('close')}</button></header><div class="user-profile-body"></div></section><div class="profile-activity-tooltip" id="profile-activity-tooltip" role="tooltip" hidden></div>`
  app.append(overlay)
  const dialog = overlay.querySelector<HTMLElement>('.user-profile-dialog')!
  const body = overlay.querySelector<HTMLElement>('.user-profile-body')!
  const tooltip = overlay.querySelector<HTMLElement>('.profile-activity-tooltip')!
  app.append(tooltip)
  const shell = app.querySelector<HTMLElement>('.desktop-shell')
  let previousFocus: HTMLElement | null = null
  let account: AccountSnapshot | null = null
  let authGate = false
  let githubPending = false
  let browserPending = false
  let browserMode: 'login' | 'register' = 'login'
  let activity: DesktopUserActivity | null = null
  let year = new Date().getFullYear()
  let busy = false
  let generation = 0
  let identityRevision = 0
  let browserLoginRevision = 0
  let githubLoginRevision = 0
  let poll: number | undefined
  let refreshing = false
  let renderedDay = ''
  let opening = false
  let embedded: HTMLElement | null = null

  function isOpen(): boolean { return !overlay.hidden || embedded !== null }

  function setBusy(value: boolean): void {
    busy = value
    dialog.setAttribute('aria-busy', String(value))
    body.querySelectorAll<HTMLButtonElement | HTMLInputElement>('[data-identity-control]').forEach(control => {
      const methodUnavailable = control.hasAttribute('data-github') ? !account?.methods.github : false
      control.disabled = value || githubPending || browserPending || methodUnavailable
    })
  }

  function renderActivity(): void {
    const grid = body.querySelector<HTMLElement>('[data-profile-activity]')
    if (!grid || !activity) return
    const now = new Date()
    renderedDay = now.toDateString()
    const overview = profileActivityOverview(activity, now)
    const compact = new Intl.NumberFormat(getLocale(), { notation: 'compact', maximumFractionDigits: 1 })
    for (const [key, value] of Object.entries(overview)) {
      const element = body.querySelector<HTMLElement>(`[data-profile-stat="${key}"]`)
      if (element) { element.textContent = key.endsWith('Tokens') ? compact.format(value) : formatNumber(value); element.title = formatNumber(value) }
    }
    const years = body.querySelector<HTMLSelectElement>('[data-profile-year]')
    if (years) {
      const currentYear = new Date().getFullYear()
      years.innerHTML = Array.from({ length: Math.max(1, currentYear - new Date(activity.recordedSince).getFullYear() + 1) }, (_, index) => currentYear - index)
        .map(value => `<option value="${value}"${value === year ? ' selected' : ''}>${value}</option>`).join('')
    }
    const focusedDate = (document.activeElement as HTMLElement | null)?.dataset.day
    grid.innerHTML = profileActivityMarkup(activity, year, now, embedded && window.innerWidth >= 1000 ? 'year' : 'halves')
    if (focusedDate) grid.querySelector<HTMLElement>(`[data-day="${focusedDate}"]`)?.focus({ preventScroll: true })
  }

  function feedback(message: string): void {
    const element = body.querySelector<HTMLElement>('.user-profile-feedback')
    if (element) element.textContent = message
  }
  function windowTheme(): 'light' | 'dark' {
    return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
  }
  async function accept(snapshot: AccountSnapshot): Promise<void> {
    if (lifetime.disposed) return
    const revision = ++identityRevision
    account = snapshot
    options.onIdentityChanged(snapshot)
    if (!snapshot.user) {
      if (embedded) close(true)
      authGate = true
      await bridge.setWindowTheme(windowTheme())
      if (lifetime.disposed || revision !== identityRevision) return
      if (!isOpen()) await open()
    } else if (authGate) {
      await bridge.setWindowTheme(windowTheme())
      if (lifetime.disposed || revision !== identityRevision) return
      authGate = false
      close(true)
      return
    }
    if (!lifetime.disposed && revision === identityRevision) render()
  }
  async function perform(operation: () => Promise<void>): Promise<void> {
    if (busy || lifetime.disposed) return
    // An account read started before a write cannot replace the resulting identity.
    identityRevision++
    setBusy(true)
    feedback('')
    try { await operation() } catch (error) { if (!lifetime.disposed) feedback(presentDesktopError(error)) }
    finally { if (!lifetime.disposed) setBusy(false) }
  }
  function render(): void {
    if (!account) return
    const profile = account.user
    const welcome = !profile
    dialog.classList.toggle('is-welcome', welcome)
    overlay.classList.toggle('is-auth-gate', authGate)
    app.classList.toggle('account-required', authGate)
    dialog.querySelector<HTMLElement>('.user-profile-header')!.hidden = welcome
    dialog.querySelector<HTMLButtonElement>('.user-profile-close')!.setAttribute('aria-label', authGate ? t('userProfile.backToWelcome') : t('userProfile.close'))
    dialog.setAttribute('aria-labelledby', welcome ? 'account-welcome-title' : embedded ? 'preferences-heading' : 'user-profile-title')
    if (welcome) {
      renderWelcome(account)
      return
    }
    const loginMethods = new Intl.ListFormat(getLocale(), { style: 'long', type: 'conjunction' }).format(profile.providers.map(provider => provider === 'email' ? 'Email' : 'GitHub'))
    body.innerHTML = `<div class="user-profile-identity" data-setting-row="identity" style="--profile-color:${profileColor(profile)}"><button class="user-profile-avatar" type="button" data-profile-upload data-identity-control aria-label="${t('userProfile.avatar.upload')}"><span data-profile-avatar>${profileAvatarMarkup(profile)}</span><i>${camera}</i></button><div class="user-profile-identity-copy"><h2>${escapeHtml(profile.displayName)}</h2><p class="account-email">${escapeHtml(profile.email)}</p></div><button class="ui-button profile-edit-button" type="button" data-profile-edit>${t('userProfile.edit')}</button></div>
      <dl class="profile-overview" aria-label="${t('userProfile.stats.aria')}">${[
        ['totalTokens', 'userProfile.stats.totalTokens', ''], ['activeDays', 'userProfile.stats.activeDays', 'userProfile.stats.days'],
        ['longestStreak', 'userProfile.stats.longestStreak', 'userProfile.stats.days'], ['currentStreak', 'userProfile.stats.currentStreak', 'userProfile.stats.days'],
      ].map(([key,label,unit]) => `<div${key === 'currentStreak' ? ` title="${t('userProfile.stats.streakTitle')}"` : ''}><dt>${t(label as MessageKey)}</dt><dd><span data-profile-stat="${key}">—</span>${unit ? `<small>${t(unit as MessageKey)}</small>` : ''}</dd></div>`).join('')}</dl>
      <p class="account-status" role="status" ${githubPending ? '' : 'hidden'}>${t('userProfile.github.pending')} <button class="ui-button" type="button" data-github-cancel>${t('userProfile.welcome.cancel')}</button></p>
      <p class="user-profile-feedback" role="status" aria-live="polite">${escapeHtml(account.error || '')}</p>
      <section class="user-profile-activity" data-setting-row="activity" aria-labelledby="user-profile-activity-title"><header><div><h3 id="user-profile-activity-title">${t('userProfile.activity.title')}</h3><p>${t('userProfile.activity.description')}</p></div><select class="ui-select" data-profile-year aria-label="${t('userProfile.activity.year')}"></select></header><div data-profile-activity><p class="user-profile-activity-status" role="status">${t('userProfile.activity.loading')}</p></div><dl class="profile-activity-insights"><div><dt>${t('userProfile.activity.peak')}</dt><dd><span data-profile-stat="peakTokens">—</span> Token</dd></div><div><dt>${t('userProfile.activity.average')}</dt><dd><span data-profile-stat="averageTokens">—</span> Token</dd></div></dl></section>
      <div class="profile-account-columns">
      <section class="account-details"><h3>${t('userProfile.details.title')}</h3><form class="user-profile-name-form account-setting-row"><div class="account-row-copy"><label for="user-profile-name">${t('userProfile.details.displayName')}</label><p>${t('userProfile.details.displayNameDescription')}</p></div><div class="account-row-control"><input class="ui-input" id="user-profile-name" value="${escapeHtml(profile.displayName)}" maxlength="80" required data-identity-control><button class="ui-button" type="submit" data-identity-control>${t('userProfile.save')}</button></div></form>
      <div class="account-setting-row"><div class="account-row-copy"><strong>${t('userProfile.loginMethod')}</strong><p>${t('userProfile.loginMethodDescription')}</p></div><div class="account-row-control"><span>${escapeHtml(loginMethods)}</span>${!profile.providers.includes('github') && account.methods.github ? `<button type="button" class="ui-button" data-link-github data-identity-control>${t('userProfile.linkGithub')}</button>` : ''}</div></div>
      ${account.credits ? creditsMarkup(account.credits) : ''}</section>
      <section class="account-security" data-setting-row="security"><h3>${t('userProfile.security.title')}</h3><div class="account-setting-row"><div class="account-row-copy"><strong>${t('userProfile.security.resetPassword')}</strong><p>${t('userProfile.security.resetDescription')}</p></div><button class="ui-button" type="button" data-password-reset data-identity-control>${t('userProfile.security.resetPassword')}</button></div><div class="account-setting-row"><div class="account-row-copy"><strong>${t('userProfile.security.signOutAll')}</strong><p>${t('userProfile.security.signOutAllDescription')}</p></div><button class="ui-button" type="button" data-signout-all data-identity-control>${t('userProfile.security.signOutAll')}</button></div>
      <button type="button" class="ui-button ui-button--danger account-signout" data-signout data-identity-control>${t('userProfile.security.signOut')}</button></section></div>`
    body.querySelector('[data-profile-edit]')!.addEventListener('click', () => {
      const input = body.querySelector<HTMLInputElement>('#user-profile-name')!
      input.scrollIntoView({ block: 'center', behavior: 'instant' })
      input.focus({ preventScroll: true })
      input.select()
    })
    body.querySelector('form')!.addEventListener('submit', event => {
      event.preventDefault()
      const name = body.querySelector<HTMLInputElement>('#user-profile-name')!.value.trim()
      void perform(async () => { await accept(await bridge.updateAccount({ displayName: name })); feedback(t('userProfile.feedback.nameSaved')) })
    })
    body.querySelector('[data-profile-upload]')!.addEventListener('click', () => void perform(async () => { const next = await bridge.chooseAccountAvatar(); if (next) await accept(next) }))
    body.querySelector('[data-signout]')!.addEventListener('click', () => void perform(async () => { githubPending = false; activity = null; await accept(await bridge.signOutAccount()) }))
    body.querySelector('[data-password-reset]')?.addEventListener('click', () => void perform(() => bridge.openAccountResetPage()))
    body.querySelector('[data-manage-subscription]')?.addEventListener('click', () => void perform(() => bridge.openAccountPage('subscription')))
    body.querySelector('[data-signout-all]')?.addEventListener('click', () => void perform(async () => { githubPending = false; activity = null; await accept(await bridge.signOutAllAccounts()) }))
    body.querySelector('[data-link-github]')?.addEventListener('click', () => void beginGithub(true))
    body.querySelector('[data-github-cancel]')?.addEventListener('click', () => { githubLoginRevision++; githubPending = false; void bridge.cancelGithubLogin(); render() })
    body.querySelector<HTMLSelectElement>('[data-profile-year]')!.addEventListener('change', event => { year = Number((event.target as HTMLSelectElement).value); tooltip.hidden = true; renderActivity() })
    renderActivity()
    setBusy(busy)
  }
  /** The welcome view is built once and updated in place, so the entry controls and focus survive state changes. */
  function renderWelcome(snapshot: AccountSnapshot): void {
    let root = body.querySelector<HTMLElement>('.account-welcome')
    if (!root) {
      body.innerHTML = welcomeMarkup()
      root = body.querySelector<HTMLElement>('.account-welcome')!
      for (const [selector, next] of [['[data-welcome-login]', 'login'], ['[data-welcome-register]', 'register']] as const) {
        root.querySelector(selector)!.addEventListener('click', () => void perform(async () => {
          const revision = ++browserLoginRevision
          await bridge.startBrowserLogin(next)
          if (lifetime.disposed || revision !== browserLoginRevision) return
          browserMode = next
          browserPending = true
          render()
          dialog.focus({ preventScroll: true })
        }))
      }
      root.querySelector('[data-browser-reopen]')!.addEventListener('click', () => void perform(async () => {
        browserLoginRevision++
        await bridge.startBrowserLogin(browserMode)
      }))
      root.querySelector('[data-browser-cancel]')!.addEventListener('click', () => {
        browserLoginRevision++
        browserPending = false
        void bridge.cancelBrowserLogin()
        render()
        body.querySelector<HTMLButtonElement>('[data-welcome-login]')?.focus()
      })
    }
    root.dataset.state = browserPending ? 'pending' : 'idle'
    root.querySelector<HTMLElement>('.account-welcome-entry')!.hidden = browserPending
    root.querySelector<HTMLElement>('.account-browser-status')!.hidden = !browserPending
    root.querySelector<HTMLElement>('[data-browser-status-text]')!.textContent = t(browserMode === 'register' ? 'userProfile.welcome.browserPendingRegister' : 'userProfile.welcome.browserPendingLogin')
    feedback(snapshot.error || '')
    setBusy(busy)
  }

  async function beginGithub(link = false): Promise<void> {
    if (githubPending) return
    await perform(async () => {
      const revision = ++githubLoginRevision
      await bridge.startGithubLogin(link)
      if (lifetime.disposed || revision !== githubLoginRevision) return
      githubPending = true
      render()
    })
  }

  async function refreshActivity(): Promise<void> {
    if (lifetime.disposed || !account?.user || refreshing) return
    refreshing = true
    const requestGeneration = generation
    try {
      const next = await bridge.getUserActivity()
      if (requestGeneration !== generation) return
      if (JSON.stringify(next) !== JSON.stringify(activity) || renderedDay !== new Date().toDateString()) { activity = next; renderActivity() }
    } catch (error) {
      if (requestGeneration === generation && !activity) {
        const grid = body.querySelector<HTMLElement>('[data-profile-activity]')
        if (grid) grid.innerHTML = `<p class="user-profile-activity-status">${escapeHtml(presentDesktopError(error))}</p><button class="ui-button" type="button" data-activity-retry>${t('userProfile.activity.retry')}</button>`
        grid?.querySelector('[data-activity-retry]')?.addEventListener('click', () => void refreshActivity())
      }
    } finally { refreshing = false }
  }

  function close(force = false): void {
    if (!isOpen() || (busy && !force)) return
    browserLoginRevision++
    githubLoginRevision++
    if (authGate && !force) {
      githubPending = false
      void bridge.cancelGithubLogin()
      browserPending = false
      void bridge.cancelBrowserLogin()
      render()
      body.querySelector<HTMLButtonElement>('[data-welcome-login]')?.focus()
      return
    }
    generation += 1
    const wasEmbedded = Boolean(embedded)
    if (embedded) {
      overlay.prepend(dialog)
      dialog.classList.remove('is-embedded')
      dialog.setAttribute('role', 'dialog')
      dialog.setAttribute('aria-modal', 'true')
      embedded = null
    }
    overlay.hidden = true
    app.classList.remove('account-required')
    tooltip.hidden = true
    window.clearInterval(poll)
    githubPending = false
    browserPending = false
    void bridge.cancelBrowserLogin()
    void bridge.cancelGithubLogin()
    if (!wasEmbedded) {
      shell?.removeAttribute('inert')
      previousFocus?.setAttribute('aria-expanded', 'false')
      options.onClose()
      previousFocus?.focus({ preventScroll: true })
    }
  }

  async function refreshIdentity(requestGeneration: number): Promise<void> {
    const revision = identityRevision
    try {
      const next = await bridge.getAccount()
      if (lifetime.disposed || requestGeneration !== generation || revision !== identityRevision) return
      if (account && JSON.stringify([account.user, account.credits, account.methods]) === JSON.stringify([next.user, next.credits, next.methods])) {
        account = next
        feedback(next.error || '')
        return
      }
      await accept(next)
    } catch (error) {
      if (!lifetime.disposed && requestGeneration === generation && revision === identityRevision) feedback(presentDesktopError(error))
    }
  }

  async function open(anchor?: HTMLElement, container?: HTMLElement): Promise<void> {
    if (lifetime.disposed || isOpen() || opening) return
    const openingGeneration = generation
    opening = true
    try {
      if (!account) account = await bridge.getLocalAccount()
      if (lifetime.disposed || openingGeneration !== generation) return
      if (container && !container.isConnected) return
      options.onIdentityChanged(account)
      if (authGate && account.user) {
        await bridge.setWindowTheme(windowTheme())
        if (lifetime.disposed || openingGeneration !== generation) return
        authGate = false
        app.classList.remove('account-required')
        void refreshIdentity(generation)
        void refreshActivity()
        return
      }
      // Every signed-out entry, including sign-out from the personal menu, shows the welcome page in the same window.
      if (authGate) await bridge.setWindowTheme(windowTheme())
      if (lifetime.disposed || openingGeneration !== generation) return
      previousFocus = anchor || (document.activeElement instanceof HTMLElement ? document.activeElement : null)
      if (!container) await options.onOpen()
      if (lifetime.disposed || openingGeneration !== generation || (container && !container.isConnected)) return
      render()
      if (container && account.user) {
        embedded = container
        container.append(dialog)
        dialog.classList.add('is-embedded')
        dialog.setAttribute('role', 'region')
        dialog.removeAttribute('aria-modal')
        renderActivity()
      } else {
        dialog.setAttribute('aria-modal', 'true')
        overlay.hidden = false
        shell?.setAttribute('inert', '')
        previousFocus?.setAttribute('aria-expanded', 'true')
        dialog.focus({ preventScroll: true })
      }
      const requestGeneration = ++generation
      void refreshIdentity(requestGeneration)
      void refreshActivity()
      poll = window.setInterval(() => {
        if (browserPending && !refreshing) {
          const revision = browserLoginRevision
          refreshing = true
          void bridge.pollBrowserLogin().then(async result => {
            if (lifetime.disposed || requestGeneration !== generation || revision !== browserLoginRevision || !browserPending) return
            if (!result.pending && result.snapshot) { browserPending = false; await accept(result.snapshot) }
          }).catch(error => { if (!lifetime.disposed && requestGeneration === generation && revision === browserLoginRevision && browserPending) { browserPending = false; render(); feedback(presentDesktopError(error)) } }).finally(() => { refreshing = false })
        } else if (githubPending && !refreshing) {
          const revision = githubLoginRevision
          refreshing = true
          void bridge.pollGithubLogin().then(async result => {
            if (lifetime.disposed || requestGeneration !== generation || revision !== githubLoginRevision || !githubPending) return
            if (!result.pending && result.snapshot) { githubPending = false; await accept(result.snapshot) }
          }).catch(error => { if (!lifetime.disposed && requestGeneration === generation && revision === githubLoginRevision && githubPending) { githubPending = false; render(); feedback(presentDesktopError(error)) } }).finally(() => { refreshing = false })
        } else void refreshActivity()
      }, 2_500)
    } finally { opening = false }
  }

  async function initialize(): Promise<void> {
    if (lifetime.disposed) return
    authGate = true
    app.classList.add('account-required')
    const local = await bridge.getLocalAccount()
    if (lifetime.disposed) return
    account = local
    await open()
  }

  function showDay(target: EventTarget | null): void {
    const day = target instanceof Element ? target.closest<HTMLElement>('.profile-activity-day:not(:disabled)') : null
    if (!day?.dataset.day) { tooltip.hidden = true; return }
    tooltip.textContent = activityDayLabel(day.dataset.day, Number(day.dataset.tokens || 0))
    tooltip.hidden = false
    const rect = day.getBoundingClientRect()
    tooltip.style.left = `${Math.max(12, Math.min(window.innerWidth - tooltip.offsetWidth - 12, rect.left + rect.width / 2 - tooltip.offsetWidth / 2))}px`
    tooltip.style.top = `${Math.max(8, rect.top - tooltip.offsetHeight - 9)}px`
  }
  dialog.querySelector('.user-profile-close')!.addEventListener('click', () => close())
  overlay.addEventListener('click', event => { if (event.target === overlay) close() })
  body.addEventListener('pointerover', event => showDay(event.target))
  body.addEventListener('pointerout', event => { if (!(event.relatedTarget instanceof Element) || !event.relatedTarget.closest('.profile-activity-day')) tooltip.hidden = true })
  body.addEventListener('focusin', event => showDay(event.target))
  body.addEventListener('focusout', () => { tooltip.hidden = true })
  dialog.addEventListener('scroll', () => { tooltip.hidden = true })
  lifetime.listen(window, 'resize', () => { tooltip.hidden = true; if (isOpen()) renderActivity() })
  dialog.addEventListener('keydown', event => {
    if (!isOpen()) return
    if (event.key === 'Escape' && !embedded) { event.preventDefault(); event.stopPropagation(); close(); return }
    if (event.key === 'Tab' && !embedded) {
      const controls = [...dialog.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled)')]
        .filter(control => control.tabIndex >= 0 && control.getClientRects().length > 0)
      const first = controls[0]
      const last = controls.at(-1)
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
        event.preventDefault(); last?.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first?.focus()
      }
    }
    const target = event.target as HTMLElement
    const offset = ({ ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 } as Record<string, number>)[event.key]
    if (offset && target.dataset.day) {
      event.preventDefault()
      const date = new Date(`${target.dataset.day}T12:00:00`)
      date.setDate(date.getDate() + offset)
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
      const next = body.querySelector<HTMLButtonElement>(`[data-day="${key}"]:not(:disabled)`)
      if (next) { target.tabIndex = -1; next.tabIndex = 0; next.focus({ preventScroll: true }) }
    }
  })
  return { initialize, open, mount: container => open(undefined, container), close, isOpen, isBusy: () => busy, refreshActivity, dispose: () => { lifetime.dispose(); close(true); generation++; app.classList.remove('account-required'); window.clearInterval(poll); void bridge.cancelGithubLogin(); void bridge.cancelBrowserLogin(); overlay.remove(); tooltip.remove() } }
}
