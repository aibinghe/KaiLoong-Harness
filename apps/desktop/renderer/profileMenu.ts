import './profileMenu.css'
import { RenderLifetime } from '@fluxagent/renderer'
import type { AccountSnapshot } from '../accountTypes'
import { profileAvatarMarkup, profileColor } from './profileIdentity'
import { currentThemePreference, setThemePreference, type ThemePreference } from './theme'
import { escapeSettings as escape, settingsIcon as glyph } from './settingsUi'
import type { SettingsSection } from './settingsCatalog'
import { presentDesktopError } from './conversationRendering'
import { formatNumber, getLocale, t } from '@fluxagent/i18n'

interface ProfileMenuOptions {
  openSettings(section: SettingsSection): void
  onSignedOut(): Promise<void>
  showToast(message: string): void
}

export function createProfileMenu(app: HTMLElement, bridge: FluxAgentDesktopBridge, options: ProfileMenuOptions) {
  const lifetime = new RenderLifetime()
  const anchor = app.querySelector<HTMLButtonElement>('#profile-center-button')!
  const menu = document.createElement('div')
  menu.className = 'account-menu'
  menu.id = 'account-menu'
  menu.hidden = true
  menu.setAttribute('role', 'menu')
  menu.setAttribute('aria-label', t('profileMenu.label'))
  anchor.setAttribute('aria-controls', menu.id)
  anchor.setAttribute('aria-haspopup', 'menu')
  app.append(menu)
  let account: AccountSnapshot | null = null
  let closing: number | undefined
  let revision = 0
  let signingOut = false
  let confirmSignout = false
  const names = { system: t('profileMenu.theme.system'), light: t('profileMenu.theme.light'), dark: t('profileMenu.theme.dark') }
  function isOpen() { return menu.classList.contains('is-open') }
  function row(id: string, label: string, icon: string, detail = '') {
    return `<button type="button" role="menuitem" data-menu-action="${id}">${glyph(icon)}<span>${label}</span>${detail}</button>`
  }
  function render() {
    const user = account?.user
    const restoreTheme = menu.classList.contains('has-theme-menu')
    menu.classList.remove('has-theme-menu')
    const balance = account?.credits?.enabled
      ? t('profileMenu.credits', { amount: new Intl.NumberFormat(getLocale(), { maximumFractionDigits: 2 }).format(account.credits.balanceMicros / account.credits.unitScale) }) : ''
    const fallbackUser = { displayName: t('profileMenu.you') }
    menu.innerHTML = `<div class="account-menu-identity"><button type="button" role="menuitem" data-menu-action="account" class="account-menu-profile"><span class="account-menu-avatar" style="--profile-color:${profileColor(user || fallbackUser)}">${profileAvatarMarkup(user || fallbackUser)}</span><span><strong>${escape(user?.displayName || t('profileMenu.signIn'))}</strong><small>${escape(balance || user?.email || t('profileMenu.openProfile'))}</small></span></button>${user ? `<button class="account-menu-copy" type="button" role="menuitem" data-menu-action="copy" aria-label="${t('profileMenu.copyEmail')}">${glyph('copy')}</button>` : ''}</div>
      <div class="account-menu-group">${row('general', t('profileMenu.settings'), 'settings', '<kbd>⌘ ,</kbd>')}${row('theme', t('profileMenu.appearance'), 'palette', `<small>${names[currentThemePreference()]}</small>${glyph('chevron')}`)}${row('personalization', t('profileMenu.personalization'), 'spark')}</div>
      <div class="account-menu-group">${row('shortcuts', t('profileMenu.shortcuts'), 'keyboard')}${row('about', t('profileMenu.about'), 'info')}</div>
      ${user ? `<div class="account-menu-group account-menu-signout">${confirmSignout ? `<p>${t('profileMenu.confirmSignout')}<small>${t('profileMenu.signoutDescription')}</small></p><div><button type="button" role="menuitem" data-menu-action="cancel-signout">${t('profileMenu.cancel')}</button><button type="button" role="menuitem" data-menu-action="confirm-signout" ${signingOut ? 'disabled' : ''}>${signingOut ? t('profileMenu.signingOut') : t('profileMenu.signout')}</button></div>` : row('signout', t('profileMenu.signout'), 'signout')}</div>` : ''}`
    menu.querySelector('[data-menu-action="theme"]')?.setAttribute('aria-haspopup', 'menu')
    menu.querySelector('[data-menu-action="theme"]')?.setAttribute('aria-expanded', 'false')
    if (restoreTheme) toggleTheme()
  }
  function place() {
    if (menu.hidden) return
    const rect = anchor.getBoundingClientRect()
    const sidebar = anchor.closest('.sidebar')?.getBoundingClientRect() || rect
    const width = Math.min(216, sidebar.width - 24, window.innerWidth - 24)
    menu.style.width = `${Math.max(0, width)}px`
    menu.style.left = `${Math.max(sidebar.left + 12, Math.min(rect.left, sidebar.right - width - 12))}px`
    menu.style.maxHeight = `${Math.max(0, rect.top - 20)}px`
    menu.style.top = `${Math.max(12, rect.top - menu.offsetHeight - 6)}px`
  }
  function close(restoreFocus = false) {
    revision++
    anchor.setAttribute('aria-expanded', 'false')
    menu.classList.remove('is-open')
    menu.inert = true
    if (restoreFocus) anchor.focus({ preventScroll: true })
    window.clearTimeout(closing)
    closing = window.setTimeout(() => { menu.hidden = true; menu.querySelector('.account-theme-menu')?.remove(); menu.classList.remove('has-theme-menu') }, 140)
  }
  async function open(keyboard = false) {
    if (isOpen()) { close(true); return }
    const request = ++revision
    window.clearTimeout(closing)
    confirmSignout = false
    menu.classList.remove('has-theme-menu')
    render()
    menu.hidden = false
    menu.inert = false
    place()
    void menu.offsetWidth
    menu.classList.add('is-open')
    anchor.setAttribute('aria-expanded', 'true')
    if (keyboard) menu.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
    try {
      const next = await bridge.getLocalAccount()
      if (revision !== request || !isOpen()) return
      const focusedAction = (document.activeElement as HTMLElement)?.dataset.menuAction
      account = next
      render()
      place()
      if (focusedAction) menu.querySelector<HTMLElement>(`[data-menu-action="${focusedAction}"]`)?.focus()
    } catch (error) { options.showToast(presentDesktopError(error)) }
  }
  function toggleTheme() {
    const existing = menu.querySelector('.account-theme-menu')
    const trigger = menu.querySelector<HTMLElement>('[data-menu-action="theme"]')!
    trigger.setAttribute('aria-expanded', String(!existing))
    if (existing) { existing.remove(); menu.classList.remove('has-theme-menu'); place(); return }
    const submenu = document.createElement('div')
    submenu.className = 'account-theme-menu'
    submenu.setAttribute('role', 'menu')
    submenu.setAttribute('aria-label', t('profileMenu.theme'))
    submenu.innerHTML = `<button type="button" role="menuitem" data-menu-action="back-theme" class="account-theme-back">${glyph('back')}<span>${t('profileMenu.appearance')}</span></button>` + (['light', 'dark', 'system'] as const).map(theme => `<button type="button" role="menuitemradio" aria-checked="${theme === currentThemePreference()}" data-menu-theme="${theme}"><span>${names[theme]}</span>${theme === currentThemePreference() ? glyph('check') : ''}</button>`).join('')
    menu.append(submenu)
    menu.classList.add('has-theme-menu')
    place()
    submenu.querySelector<HTMLElement>('[aria-checked="true"]')?.focus()
  }
  lifetime.listen(anchor, 'click', event => void open((event as MouseEvent).detail === 0))
  lifetime.listen(anchor, 'keydown', rawEvent => {
    const event = rawEvent as KeyboardEvent
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); if (!isOpen()) void open(true); else menu.querySelector<HTMLElement>('[role="menuitem"]')?.focus() }
  })
  lifetime.listen(menu, 'click', event => {
    const target = (event.target as Element).closest<HTMLElement>('button')
    if (!target || signingOut) return
    if (target.dataset.menuTheme) {
      setThemePreference(target.dataset.menuTheme as ThemePreference)
      return
    }
    const action = target.dataset.menuAction
    if (!action) return
    if (action === 'theme' || action === 'back-theme') { toggleTheme(); if (action === 'back-theme') menu.querySelector<HTMLElement>('[data-menu-action="theme"]')?.focus(); return }
    if (action === 'copy') { void navigator.clipboard.writeText(account?.user?.email || '').then(() => options.showToast(t('profileMenu.emailCopied'))).catch(() => options.showToast(t('profileMenu.copyEmailFailed'))); return }
    if (action === 'signout' || action === 'cancel-signout') { confirmSignout = action === 'signout'; render(); place(); menu.querySelector<HTMLElement>(confirmSignout ? '[data-menu-action="cancel-signout"]' : '[data-menu-action="signout"]')?.focus(); return }
    if (action === 'confirm-signout') {
      signingOut = true; render()
      void bridge.signOutAccount().then(async () => { close(); await options.onSignedOut() }).catch(error => { options.showToast(presentDesktopError(error)); confirmSignout = false }).finally(() => { signingOut = false; if (isOpen()) { render(); place() } })
      return
    }
    close()
    options.openSettings(action as SettingsSection)
  })
  lifetime.listen(menu, 'keydown', rawEvent => {
    const event = rawEvent as KeyboardEvent
    const submenu = menu.querySelector<HTMLElement>('.account-theme-menu')
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (submenu) { toggleTheme(); menu.querySelector<HTMLElement>('[data-menu-action="theme"]')?.focus() } else close(true); return }
    if (event.key === 'Tab') { close(true); return }
    if (event.key === 'ArrowRight' && (event.target as HTMLElement).dataset.menuAction === 'theme') { event.preventDefault(); if (!submenu) toggleTheme(); menu.querySelector<HTMLElement>('[data-menu-theme]')?.focus(); return }
    if (event.key === 'ArrowLeft' && submenu?.contains(event.target as Node)) { event.preventDefault(); toggleTheme(); menu.querySelector<HTMLElement>('[data-menu-action="theme"]')?.focus(); return }
    const scope = submenu?.contains(event.target as Node) ? submenu : menu
    const controls = [...scope.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')].filter(button => !submenu || scope === submenu || !submenu.contains(button))
    const index = controls.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'ArrowDown' ? (index + 1) % controls.length : event.key === 'ArrowUp' ? (index - 1 + controls.length) % controls.length : event.key === 'Home' ? 0 : event.key === 'End' ? controls.length - 1 : -1
    if (next >= 0) { event.preventDefault(); controls[next]?.focus() }
  })
  lifetime.listen(document, 'pointerdown', event => { if (isOpen() && !menu.contains(event.target as Node) && !anchor.contains(event.target as Node)) close() })
  lifetime.listen(window, 'resize', place)
  lifetime.listen(window, 'blur', () => close())
  lifetime.listen(window, 'fluxagent:theme-change', () => { if (isOpen()) { render(); place() } })
  return { close, isOpen, update(snapshot: AccountSnapshot) { account = snapshot; if (isOpen() && !signingOut) { render(); place() } }, dispose() { revision++; window.clearTimeout(closing); lifetime.dispose(); menu.remove() } }
}
