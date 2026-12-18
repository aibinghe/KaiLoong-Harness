import './settingsCenter.css'
import { RenderLifetime } from '@fluxagent/renderer'
import type { WorkbenchSettingsSnapshot, WorkbenchSettingsUpdate, WorkbenchMemorySnapshot, WorkbenchWorkPackSnapshot } from '@fluxagent/workbench'
import type { DesktopWorkbenchSnapshot } from '../desktopTypes'
import type { ComputerSystemSnapshot } from '@fluxagent/presentation'
import { DEFAULT_SANDBOX_CONFIG, normalizeDomainList, normalizeSandboxConfig, normalizeSandboxNetworkMode } from '@kailoongos/contracts/sandboxTypes'
import { presentDesktopError } from './conversationRendering'
import { createSettingsUpdate } from './desktopSettingsUpdate'
import { currentThemePreference, setThemePreference, type ThemePreference } from './theme'
import { ACCENT_CHOICES, currentAccentPreference, setAccentPreference, type AccentPreference } from './accent'
import { localizedUiFontChoices, readUiPreferences, saveUiPreferences, type DesktopUiPreferences } from './desktopUiPreferences'
import { applyManagedModel } from './managedModelSelection'
import { createCustomApiConnections } from './customApiConnections'
import { revealNavigatedView } from './navigationMotion'
import { MANAGED_API_CONFIG_ID } from './modelConnectionSelection'
import { SETTINGS_SECTIONS, SETTINGS_DESCRIPTIONS, searchSettings, type SettingsSection } from './settingsCatalog'
import { escapeSettings as escape, settingsIcon as glyph, settingGroup as group, settingRow as row, settingSelect as select, settingSwitch as toggle } from './settingsUi'
import type { UserProfileController } from './userProfile'
import appIcon from '../build/fluxagent-app-icon.png'
import desktopPackage from '../package.json'
import { playTaskCompletionChime } from './taskCompletionChime'
import { formatDate, formatDateTime, formatNumber, getLocale, getLocalePreference, setLocalePreference, t, type LocalePreference } from '@fluxagent/i18n'

interface SettingsOptions {
  showToast(message: string): void
  onSnapshot(snapshot: DesktopWorkbenchSnapshot): void
  openConversation?(id: string): Promise<void>
  onOpen(): Promise<void> | void
  onClose(revealWorkbench: boolean): void
  account?: UserProfileController
}

export function createSettingsCenter(app: HTMLDivElement, bridge: FluxAgentDesktopBridge, options: SettingsOptions) {
  const lifetime = new RenderLifetime()
  const shell = app.querySelector<HTMLElement>('.desktop-shell')!
  const overlay = document.createElement('section')
  overlay.className = 'preferences-surface'
  overlay.hidden = true
  overlay.setAttribute('role', 'dialog')
  overlay.setAttribute('aria-modal', 'true')
  overlay.setAttribute('aria-label', `KaiLoong Harness ${t('settings.title')}`)
  overlay.innerHTML = `<div class="preferences-titlebar" aria-hidden="true"></div><aside class="preferences-sidebar"><button class="preferences-back" type="button">${glyph('back')}<span>${t('settings.backToWorkbench')}</span><kbd>Esc</kbd></button><h1>${t('settings.title')}</h1><label class="preferences-search">${glyph('search')}<input type="search" placeholder="${t('settings.search')}" aria-label="${t('settings.search')}"><kbd>⌘ F</kbd></label><nav aria-label="${t('settings.categories')}"></nav><div class="preferences-brand">KaiLoong Harness <span>v${desktopPackage.version}</span></div></aside><main class="preferences-main"><header class="preferences-header"><div class="preferences-header-rail"><div class="preferences-heading-copy"><h2 id="preferences-heading"></h2><p id="preferences-description"></p></div><div class="preferences-header-actions"><span class="preferences-status" role="status" aria-live="polite"></span><button class="preferences-close" type="button" aria-label="${t('settings.close')}">${glyph('close')}</button></div></div></header><div class="preferences-scroll" tabindex="-1"><p class="preferences-feedback" role="alert" hidden></p><div class="preferences-content"></div></div></main>`
  app.append(overlay)
  const content = overlay.querySelector<HTMLElement>('.preferences-content')!
  const scroll = overlay.querySelector<HTMLElement>('.preferences-scroll')!
  const search = overlay.querySelector<HTMLInputElement>('input[type="search"]')!
  const status = overlay.querySelector<HTMLElement>('.preferences-status')!
  const feedback = overlay.querySelector<HTMLElement>('.preferences-feedback')!
  const nav = overlay.querySelector<HTMLElement>('nav')!
  let previousGroup = ''
  const sections = SETTINGS_SECTIONS.filter(item => item.id !== 'account' || options.account)
  nav.innerHTML = sections.map(item => {
    const heading = item.group !== previousGroup ? `<span class="preferences-nav-group">${item.group}</span>` : ''
    previousGroup = item.group
    return `${heading}<button type="button" data-section="${item.id}">${glyph(item.icon)}<span>${item.label}</span></button>`
  }).join('')
  let section: SettingsSection = 'general'
  let settings: WorkbenchSettingsSnapshot | null = null
  let host: DesktopHostPreferences | null = null
  let remote: DesktopRemoteHostStatus | null = null
  let computer: ComputerSystemSnapshot | null = null
  let memories: WorkbenchMemorySnapshot | null = null
  let packs: WorkbenchWorkPackSnapshot | null = null
  let busy = false
  let opening = false
  let pageGeneration = 0
  let returnFocus: HTMLElement | null = null
  let remotePoll: number | undefined
  let pairing: DesktopRemotePairingCode | null = null
  let removedMemory: string | null = null
  let pendingAccess: WorkbenchSettingsUpdate | null = null
  let instructionDraft: string | null = null
  let languageDraft: string | null = null
  let sandboxDomainsDraft: string | null = null
  let remoteDraft: { clientUrl: string; publicEndpoint: string } | null = null
  let memoryDraft = ''
  let memorySearch = ''
  let memoryFilter: 'all' | 'pinned' | 'project' | 'global' | 'rules' = 'all'
  let memorySearchGeneration = 0
  let memorySearchTimer: ReturnType<typeof setTimeout> | undefined
  const apiConnections = createCustomApiConnections({
    bridge,
    snapshot: () => settings!,
    save: async update => { const result = await bridge.saveSettings(update); settings = result.settings; options.onSnapshot(result.snapshot) },
    perform,
    render(connectionChanged) {
      content.innerHTML = modelsPage()
      if (connectionChanged) revealNavigatedView(content.querySelector('.api-connection-detail'))
    },
    focus: selector => content.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true }),
  })

  function isOpen() { return !overlay.hidden }
  function showStatus(message: string, state: 'busy' | 'success' | 'error' = 'success') {
    status.textContent = message
    status.dataset.state = state
    feedback.hidden = state !== 'error'
    feedback.textContent = state === 'error' ? message : ''
  }
  function canLeave() {
    if (busy || options.account?.isBusy()) { options.showToast(t('settings.savingWait')); return false }
    return true
  }
  function close(force = false, revealWorkbench = false) {
    if (!isOpen() || (!force && !canLeave())) return
    pageGeneration++
    apiConnections.hideSecrets()
    options.account?.close()
    overlay.hidden = true
    shell.removeAttribute('inert')
    window.clearInterval(remotePoll)
    options.onClose(revealWorkbench)
    returnFocus?.focus({ preventScroll: true })
  }
  async function open(next: SettingsSection = 'general', anchor?: HTMLElement) {
    if (opening) return
    if (isOpen()) { if (canLeave()) await navigate(next, undefined, true); return }
    opening = true
    try {
      returnFocus = anchor || app.querySelector<HTMLElement>('#profile-center-button')
      await options.onOpen()
      if (lifetime.disposed) return
      overlay.hidden = false
      shell.setAttribute('inert', '')
      search.value = ''
      await navigate(next, undefined, true)
      if (isOpen()) nav.querySelector<HTMLElement>(`[data-section="${section}"]`)?.focus({ preventScroll: true })
    } catch (error) { options.showToast(presentDesktopError(error)) }
    finally { opening = false }
  }
  function setPageHeading(title: string, description: string) {
    overlay.querySelector('#preferences-heading')!.textContent = title
    overlay.querySelector('#preferences-description')!.textContent = description
  }
  async function navigate(next: SettingsSection, target?: string, entering = false) {
    if (!sections.some(item => item.id === next) || !canLeave()) return
    if (!entering && next === section && !search.value.trim() && !target) { search.value = ''; return }
    options.account?.close()
    section = next
    showStatus('')
    pendingAccess = null
    search.value = ''
    window.clearInterval(remotePoll)
    setPageHeading(SETTINGS_SECTIONS.find(item => item.id === section)!.label, SETTINGS_DESCRIPTIONS[section])
    nav.querySelectorAll<HTMLButtonElement>('button').forEach(button => {
      if (button.dataset.section === section) button.setAttribute('aria-current', 'page')
      else button.removeAttribute('aria-current')
    })
    scroll.scrollTop = 0
    const renderedGeneration = await renderPage()
    if (renderedGeneration !== pageGeneration || !isOpen()) return
    revealNavigatedView(content)
    if (target) {
      const element = content.querySelector<HTMLElement>(`[data-setting-row="${target}"]`)
      if (element) {
        element.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
        element.classList.add('setting-highlight')
        lifetime.timeout(() => element.classList.remove('setting-highlight'), 1400)
        element.querySelector<HTMLElement>('input,select,button,textarea')?.focus({ preventScroll: true })
      }
    }
    if (next === 'remote') remotePoll = window.setInterval(() => void refreshRemote(), 3000)
  }
  async function refreshRemote() {
    const request = pageGeneration
    try {
      const next = await bridge.getRemoteStatus()
      if (request !== pageGeneration || !isOpen() || section !== 'remote' || busy || search.value) return
      if (JSON.stringify(remote) !== JSON.stringify(next) || (pairing && pairing.expiresAt <= Date.now())) {
        remote = next
        if (pairing && pairing.expiresAt <= Date.now()) pairing = null
        // Preserve endpoint input while live pairing/device state refreshes.
        const values = new Map([...content.querySelectorAll<HTMLInputElement>('[data-remote-field]')].map(input => [input.dataset.remoteField!, input.value]))
        const active = (document.activeElement as HTMLElement)?.dataset.remoteField
        content.innerHTML = remotePage()
        values.forEach((value, field) => { const input = content.querySelector<HTMLInputElement>(`[data-remote-field="${field}"]`); if (input) input.value = value })
        if (active) content.querySelector<HTMLElement>(`[data-remote-field="${active}"]`)?.focus()
      }
    } catch (error) { if (request === pageGeneration) showStatus(presentDesktopError(error), 'error') }
  }
  async function renderPage() {
    const request = ++pageGeneration
    const activeSection = section
    setPageHeading(SETTINGS_SECTIONS.find(item => item.id === activeSection)!.label, SETTINGS_DESCRIPTIONS[activeSection])
    content.setAttribute('aria-busy', 'true')
    content.innerHTML = `<p class="preferences-empty" role="status">${t('common.loading')}</p>`
    try {
      if (activeSection === 'account' && options.account) {
        content.innerHTML = '<div class="preferences-account"></div>'
        await options.account.mount(content.firstElementChild as HTMLElement)
      } else {
        let markup = ''
        if (['personalization', 'models', 'permissions'].includes(activeSection)) {
          const next = await bridge.getSettings(false)
          if (request !== pageGeneration || !isOpen()) return
          settings = next
        }
        if (activeSection === 'general') {
          host = await bridge.getHostPreferences()
          markup = generalPage()
        } else if (activeSection === 'appearance') markup = appearancePage()
        else if (activeSection === 'personalization') markup = personalizationPage()
        else if (activeSection === 'models') markup = modelsPage()
        else if (activeSection === 'permissions') markup = permissionsPage()
        else if (activeSection === 'memory') { memories = await bridge.listMemories({ query: memorySearch }); markup = memoryPage() }
        else if (activeSection === 'extensions') { [packs, settings] = await Promise.all([bridge.listWorkPacks(), bridge.getSettings(false)]); markup = extensionsPage() }
        else if (activeSection === 'computer') { computer = await bridge.computerRefresh(); markup = computerPage() }
        else if (activeSection === 'remote') { remote = await bridge.getRemoteStatus(); markup = remotePage() }
        else if (activeSection === 'shortcuts') markup = shortcutsPage()
        else if (activeSection === 'about') markup = aboutPage()
        if (request !== pageGeneration || !isOpen()) return
        content.innerHTML = markup
      }
      if (request !== pageGeneration) return
      content.dataset.section = activeSection
    } catch (error) {
      if (request === pageGeneration && isOpen()) content.innerHTML = `<div class="preferences-empty"><strong>${t('settings.cannotReadSettings')}</strong><p>${escape(presentDesktopError(error))}</p><button class="ui-button" type="button" data-action="retry">${t('settings.reloadSettings')}</button></div>`
    } finally { if (request === pageGeneration) content.removeAttribute('aria-busy') }
    return request
  }
  function generalPage() {
    return group(t('settings.windowAndTasks'), row('closeWindowBehavior', t('settings.closeWindow'), t('settings.closeWindowDescription'), select('closeWindowBehavior', host!.closeWindowBehavior, [['platform-default', t('settings.followSystemDefault')], ['keep-running', t('settings.keepRunning')], ['quit', t('settings.quitApp')]])))
      + group(t('settings.reminders'), row('completionSound', t('settings.completionSound'), t('settings.completionSoundDescription'), `<div class="setting-inline">${toggle('completionSound', readUiPreferences().completionSound)}<button class="ui-button" type="button" data-action="test-sound">${t('settings.previewSound')}</button></div>`))
      + group(t('settings.language'), row('interfaceLanguage', t('settings.generalLanguage'), t('settings.generalLanguageDescription'), select('interfaceLanguage', getLocalePreference(), [['system', t('language.system')], ['zh-CN', t('language.zhCN')], ['en', t('language.en')]])))
  }
  function appearancePage() {
    const prefs = readUiPreferences()
    return group(t('settings.themeAndColor'), row('theme', t('settings.theme'), t('settings.themeDescription'), `<div class="setting-theme-options" role="radiogroup" aria-labelledby="setting-label-theme">${(['light', 'dark', 'system'] as const).map((theme, index) => `<button class="setting-theme-choice" type="button" data-theme="${theme}" role="radio" aria-checked="${theme === currentThemePreference()}" tabindex="${theme === currentThemePreference() ? 0 : -1}"><span class="setting-theme-preview" data-preview-theme="${theme}" aria-hidden="true"><i></i><span><b></b><b></b><em></em></span></span><span class="setting-theme-name">${[t('settings.light'), t('settings.dark'), t('settings.followSystem')][index]}<span class="setting-theme-check" aria-hidden="true">${glyph('check')}</span></span></button>`).join('')}</div>`, 'stacked')
      + row('accent', t('settings.accent'), t('settings.accentDescription'), `<div class="setting-accents" role="radiogroup" aria-labelledby="setting-label-accent">${ACCENT_CHOICES.map(choice => `<button class="ui-button" type="button" data-accent="${choice.id}" role="radio" aria-checked="${choice.id === currentAccentPreference()}" tabindex="${choice.id === currentAccentPreference() ? 0 : -1}" aria-label="${choice.title}" title="${choice.title}" style="--swatch:${choice.swatch}"><span>${choice.id === currentAccentPreference() ? glyph('check') : ''}</span></button>`).join('')}</div>`))
      + group(t('settings.layoutAndReading'), row('cornerStyle', t('settings.cornerStyle'), t('settings.cornerStyleDescription'), `<div class="setting-segments" role="radiogroup" aria-labelledby="setting-label-cornerStyle">${(['rounded', 'compact'] as const).map((style, index) => `<button class="ui-button" type="button" data-corner-style="${style}" role="radio" aria-checked="${style === prefs.cornerStyle}" tabindex="${style === prefs.cornerStyle ? 0 : -1}">${[t('settings.rounded'), t('settings.compact')][index]}</button>`).join('')}</div>`)
      + row('font', t('settings.font'), t('settings.fontDescription'), select('font', prefs.font, localizedUiFontChoices()))
      + row('textSize', t('settings.textSize'), t('settings.textSizeDescription'), select('textSize', prefs.textSize, [['small', t('settings.small')], ['default', t('common.default')], ['large', t('settings.large')]]))
      + row('contentWidth', t('settings.contentWidth'), t('settings.contentWidthDescription'), select('contentWidth', prefs.contentWidth, [['standard', t('settings.standard')], ['wide', t('settings.wide')]])) )
  }
  function personalizationPage() {
    const profile = settings!.profile
    return group(t('settings.language'), row('aiOutputLanguage', t('settings.outputLanguage'), t('settings.outputLanguageDescription'), select('aiOutputLanguage', profile.aiOutputLanguage, [['follow-user', t('settings.followYourMessage')], ['zh-CN', t('language.zhCN')], ['en', t('language.en')], ['ja', t('language.ja')], ['ko', t('language.ko')], ['custom', t('settings.customLanguage')]]))
      + (profile.aiOutputLanguage === 'custom' ? row('customAiOutputLanguage', t('settings.customLanguage'), t('settings.customLanguageDescription'), `<form data-form="language" class="setting-inline"><input class="ui-input" id="setting-customAiOutputLanguage" aria-labelledby="setting-label-customAiOutputLanguage" value="${escape(languageDraft ?? profile.customAiOutputLanguage)}" maxlength="200" required><button class="ui-button" type="submit">${t('settings.saveLanguage')}</button></form>`) : ''))
      + group(t('settings.workPreferences'), `<div class="setting-editor" data-setting-row="instructions"><label for="setting-instructions">${t('settings.globalInstructions')}</label><p>${t('settings.globalInstructionsDescription')}</p><form data-form="instructions"><textarea class="ui-textarea" id="setting-instructions" rows="5" maxlength="12000" placeholder="${t('settings.instructionsPlaceholder')}">${escape(instructionDraft ?? profile.customInstructions)}</textarea><div class="setting-editor-footer"><small>${t('settings.instructionsScope')}</small><button class="ui-button preferences-primary" type="submit">${t('settings.saveInstructions')}</button></div></form></div>`)
  }
  function modelsPage() {
    const model = settings!.apiProfiles.find(item => item.id === settings!.activeApiConfigId)?.model || ''
    const models = settings!.models
    const choices: [string, string][] = models.map(item => [item.model || item.id, item.name])
    if (!choices.some(([id]) => id === model)) choices.unshift([model, model ? t('settings.unavailableCurrent', { model }) : t('settings.noModels')])
    return apiConnections.render(settings!) + (settings!.activeApiConfigId === MANAGED_API_CONFIG_ID ? group(t('settings.modelSelection'), row('model', t('settings.defaultModel'), t('settings.defaultModelDescription'), select('model', model, choices, models.length === 0))) : '')
  }
  function permissionsPage() {
    const sandbox = normalizeSandboxConfig(settings!.sandbox ?? DEFAULT_SANDBOX_CONFIG)
    const sbStatus = settings!.sandboxStatus
    const isHostFullAccess = settings!.approvalPolicy === 'full' || settings!.capabilityProfile === 'danger-full-access'
    const engineBadge = !sandbox.enabled || isHostFullAccess
      ? `<span class="setting-badge">${t('settings.sandboxStatusDisabled')}</span>`
      : sbStatus?.available && sbStatus.backend === 'macos-seatbelt'
        ? `<span class="setting-badge is-success">${t('settings.sandboxStatusSeatbelt')}</span>`
        : sbStatus?.available && sbStatus.backend === 'linux-bwrap'
          ? `<span class="setting-badge is-success">${t('settings.sandboxStatusBwrap')}</span>`
          : sbStatus?.available && sbStatus.backend === 'windows-restricted'
            ? `<span class="setting-badge is-success">Windows Restricted</span>`
            : `<span class="setting-badge">${t('settings.sandboxStatusUnavailable')}</span>`
    const domainsValue = sandboxDomainsDraft ?? sandbox.network.allowedDomains.join(', ')
    const domainsEditor = sandbox.network.mode === 'allowlist'
      ? `<div class="setting-editor" data-setting-row="sandboxAllowedDomains"><label for="setting-sandboxAllowedDomains">${t('settings.sandboxAllowedDomains')}</label><p>${t('settings.sandboxAllowedDomainsDescription')}</p><form data-form="sandbox-domains"><textarea class="ui-textarea" id="setting-sandboxAllowedDomains" rows="3" maxlength="8000" placeholder="registry.npmjs.org, *.npmjs.org, github.com">${escape(domainsValue)}</textarea><div class="setting-editor-footer"><small>${escape(String(sandbox.network.allowedDomains.length))}</small><button class="ui-button preferences-primary" type="submit">${t('settings.saveDomains')}</button></div></form></div>`
      : ''
    return group(t('settings.executionMode'), row('approvalPolicy', t('settings.approvalMode'), t('settings.approvalModeDescription'), select('approvalPolicy', settings!.approvalPolicy, [['ask', t('settings.askEveryTime')], ['agent', t('settings.autoLowRisk')], ['full', t('settings.fullAccess')]]))
      + row('capabilityProfile', t('settings.executionEnvironment'), t('settings.executionEnvironmentDescription'), select('capabilityProfile', settings!.capabilityProfile, [['read-only', t('settings.readOnly')], ['workspace-write', t('settings.workspaceWrite')], ['danger-full-access', t('settings.fullHostAccess')]], settings!.approvalPolicy === 'full')))
      + group(t('settings.sandboxSection'), row('sandboxEngine', t('settings.sandboxEngine'), sbStatus?.reason && !sbStatus.available ? escape(sbStatus.reason) : t('settings.sandboxEngineDescription'), engineBadge)
        + row('sandboxEnabled', t('settings.sandboxEnabled'), t('settings.sandboxEnabledDescription'), toggle('sandboxEnabled', sandbox.enabled))
        + row('sandboxNetworkMode', t('settings.sandboxNetworkMode'), t('settings.sandboxNetworkModeDescription'), select('sandboxNetworkMode', sandbox.network.mode, [['isolated', t('settings.sandboxNetworkIsolated')], ['allowlist', t('settings.sandboxNetworkAllowlist')], ['open', t('settings.sandboxNetworkOpen')]], !sandbox.enabled || isHostFullAccess))
        + row('sandboxAllowLocalBinding', t('settings.sandboxAllowLocalBinding'), t('settings.sandboxAllowLocalBindingDescription'), toggle('sandboxAllowLocalBinding', sandbox.network.allowLocalBinding))
        + row('sandboxAutoAllow', t('settings.sandboxAutoAllow'), t('settings.sandboxAutoAllowDescription'), toggle('sandboxAutoAllow', sandbox.autoAllowSandboxedCommands))
        + row('sandboxAllowUnsandboxed', t('settings.sandboxAllowUnsandboxed'), t('settings.sandboxAllowUnsandboxedDescription'), toggle('sandboxAllowUnsandboxed', sandbox.allowUnsandboxedCommands))
        + domainsEditor)
      + group(t('settings.project'), row('gitEnabled', t('settings.gitIntegration'), t('settings.gitIntegrationDescription'), toggle('gitEnabled', settings!.gitEnabled)))
  }
  function telemetryStrip(cells: ReadonlyArray<[string, string, string?]>) {
    return `<dl class="geek-telemetry-strip">${cells.map(([label, value, state]) => `<div><dt>${escape(label)}</dt><dd${state ? ` data-state="${state}"` : ''}>${state ? '<i></i>' : ''}<span>${escape(value)}</span></dd></div>`).join('')}</dl>`
  }
  function statusPill(label: string, tone: 'online' | 'busy' | 'error' | 'idle') {
    return `<span class="geek-status-pill is-${tone}"><i></i><span>${escape(label)}</span></span>`
  }
  function memoryPage() {
    const activeAll = memories!.items.filter(item => item.status === 'active')
    const query = memorySearch.trim().toLocaleLowerCase(getLocale())
    const matchesFilter = (item: WorkbenchMemorySnapshot['items'][number]) => {
      if (memoryFilter === 'pinned') return Boolean(item.pinned)
      if (memoryFilter === 'rules') return Boolean(item.readOnly)
      if (memoryFilter === 'global') return item.scope === 'global' && !item.readOnly
      if (memoryFilter === 'project') return (item.scope === 'workspace_private' || item.scope === 'workspace_shared') && !item.readOnly
      return true
    }
    const items = activeAll.filter(item => matchesFilter(item) && (!query
      || `${item.text} ${item.tags.join(' ')}`.toLocaleLowerCase(getLocale()).includes(query)))
    const sourceDetails = (refs: WorkbenchMemorySnapshot['items'][number]['evidence']) => refs.length ? `<details class="setting-memory-sources"><summary>${t('settings.viewEvidence', { count: refs.length })}</summary>${refs.map(ref => `<div class="setting-memory-source"><p>${escape(ref.quote || ref.path || t('settings.conversationRecord'))}</p>${ref.conversationId ? `<button class="ui-button" type="button" data-memory-conversation="${escape(ref.conversationId)}">${t('settings.openConversation')}</button>` : ''}</div>`).join('')}</details>` : ''
    const scopes: Record<string, string> = { global: t('settings.memoryScope.global'), workspace_private: t('settings.memoryScope.private'), workspace_shared: t('settings.memoryScope.shared'), conversation: t('settings.memoryScope.conversation') }
    // Rule-file memories are parsed from AGENTS.md / CLAUDE.md and friends: they have no
    // store to write to, so offering pin/remove there only produced "Memory not found".
    const memoryItem = (item: WorkbenchMemorySnapshot['items'][number]) => {
      const file = item.readOnly ? item.evidence.find(ref => ref.kind === 'file')?.path || item.source : ''
      const badges = [
        item.pinned ? `<span class="geek-micro-pill is-accent">${t('settings.memory.pinnedBadge')}</span>` : '',
        `<span class="geek-micro-pill">${escape(scopes[item.scope] || item.scope)}</span>`,
        item.scope === 'workspace_shared' ? `<span class="geek-micro-pill">${t('settings.visibleToProjectMembers')}</span>` : '',
        file ? `<code class="geek-micro-pill is-code">${escape(file.split(/[\\/]/).pop() || file)}</code>` : '',
        item.kind ? `<code class="geek-micro-pill">${escape(item.kind.toUpperCase())}</code>` : '',
      ].filter(Boolean).join('')
      const actions = item.readOnly
        ? `<span class="geek-readonly-hint">${t('settings.memoryFromFile', { source: escape(file.split(/[\\/]/).pop() || file) })}</span>`
        : `<div class="geek-memory-actions"><button class="ui-button" type="button" data-memory-pin="${escape(item.id)}" aria-pressed="${item.pinned}">${item.pinned ? t('settings.unpin') : t('settings.pin')}</button><button class="ui-button" type="button" data-memory-remove="${escape(item.id)}">${t('settings.remove')}</button></div>`
      return `<article class="geek-memory-card${item.pinned ? ' is-pinned' : ''}${item.readOnly ? ' is-readonly' : ''}" data-memory-item><header class="geek-memory-head"><div class="geek-memory-badges">${badges}</div>${actions}</header><p>${escape(item.text)}</p>${sourceDetails(item.evidence)}</article>`
    }
    const maintenance = memories!.maintenance
    const policy = maintenance?.policy
    const telemetry = telemetryStrip([
      [t('settings.memory.activeCount'), formatNumber(activeAll.length)],
      [t('settings.memory.injectionBudget'), `~${formatNumber(memories!.injectionTokens)} tok`],
      [t('settings.memory.dailyQuota'), `${maintenance?.callsToday ?? 0} / ${policy?.maxCallsPerDay ?? 0}`],
    ])
    const scopeBar = memories!.workspacePath
      ? `<div class="geek-scope-bar">${glyph('folder')}<span>${t('settings.memory.workspaceScope')}</span><code>${escape(memories!.workspacePath)}</code></div>`
      : ''
    const filterButtons = ([
      ['all', t('settings.memory.filterAll'), activeAll.length],
      ['pinned', t('settings.memory.filterPinned'), activeAll.filter(i => i.pinned).length],
      ['project', t('settings.memory.filterProject'), activeAll.filter(i => (i.scope === 'workspace_private' || i.scope === 'workspace_shared') && !i.readOnly).length],
      ['global', t('settings.memory.filterGlobal'), activeAll.filter(i => i.scope === 'global' && !i.readOnly).length],
      ['rules', t('settings.memory.filterRules'), activeAll.filter(i => i.readOnly).length],
    ] as const).map(([id, label, count]) => `<button type="button" class="geek-filter-pill" data-memory-filter="${id}" aria-pressed="${memoryFilter === id}"><span>${escape(label)}</span><code>${count}</code></button>`).join('')
    const history = memories!.history ?? []
    const historyView = memorySearch.trim() ? `<section class="setting-memory-history"><h3>${t('settings.historyMatches')}</h3>${history.length ? history.map(hit => `<article class="setting-memory-summary"><strong>${escape(hit.title)}</strong><small>${formatDateTime(hit.updatedAt)}${hit.workspaceId && policy?.crossProjectHistory ? ` · ${t('settings.includesCrossProjectSearch')}` : ''}</small><p>${escape(hit.text)}</p><button class="ui-button" type="button" data-memory-conversation="${escape(hit.conversationId)}">${t('settings.openConversation')}</button></article>`).join('') : `<p class="preferences-description">${t('settings.noHistoryMatch')}</p>`}</section>` : ''
    const savedSection = `<div class="setting-section-heading" data-setting-row="memories"><h3>${t('settings.savedMemories')} <span>${formatNumber(items.length)}</span></h3><button class="ui-button" type="button" data-action="retry">${glyph('refresh')}${t('settings.refresh')}</button></div><div class="geek-memory-toolbar"><label class="geek-search-box">${glyph('search')}<input class="setting-list-search" data-memory-search type="search" placeholder="${t('settings.searchMemory')}" aria-label="${t('settings.searchMemory')}" value="${escape(memorySearch)}"></label><div class="geek-filter-bar" role="group">${filterButtons}</div></div>${historyView}${memories!.warnings.map(warning => `<p class="preferences-notice">${escape(warning)}</p>`).join('')}<div class="setting-memory-list">${items.map(memoryItem).join('') || `<p class="preferences-empty">${activeAll.length ? t('settings.noMatchingMemories') : t('settings.noMemories')}</p>`}</div><p class="preferences-empty" data-memory-empty hidden>${t('settings.noMatchingMemories')}</p>${removedMemory ? `<div class="setting-undo">${t('settings.memoryRemoved')}<button class="ui-button" type="button" data-action="restore-memory">${t('settings.undo')}</button></div>` : ''}`
    const addSection = group(t('settings.addMemory'), `<form class="setting-editor" data-form="memory"><label for="setting-memory-text">${t('settings.memoryContent')}</label><textarea class="ui-textarea" id="setting-memory-text" rows="3" maxlength="8000" required placeholder="${t('settings.memoryContentPlaceholder')}">${escape(memoryDraft)}</textarea><div class="setting-editor-footer"><select class="ui-select" aria-label="${t('settings.memoryScope')}" name="scope"><option value="workspace_private">${t('settings.memoryScope.private')}</option><option value="global">${t('settings.memoryScope.global')}</option></select><button class="ui-button preferences-primary" type="submit">${t('settings.add')}</button></div></form>`)
    const summaries = maintenance?.summaries ?? []
    const summaryView = group(t('settings.memorySummaries'), (summaries.length ? summaries.slice(-8).reverse().map(summary => `<article class="setting-memory-summary"><div class="setting-memory-summary-head"><strong>${escape(summary.title)}</strong><code>${escape(formatDateTime(summary.updatedAt))}</code></div><p>${escape(summary.text)}</p>${sourceDetails(summary.evidence)}</article>`).join('') : `<p class="preferences-empty">${t('settings.memorySummaryEmpty')}</p>`)
      + (maintenance?.lastError ? `<p class="preferences-notice">${t('settings.lastOrganizationIncomplete', { error: escape(maintenance.lastError) })}</p>` : ''))
    const controls = policy ? group(t('settings.continuityMemory'),
      row('referenceHistory', t('settings.referenceHistory'), t('settings.referenceHistoryDescription'), toggle('referenceHistory', policy.referenceHistory))
      + row('crossProjectHistory', t('settings.crossProjectHistory'), t('settings.crossProjectHistoryDescription'), toggle('crossProjectHistory', policy.crossProjectHistory))
      + row('backgroundConsolidation', t('settings.backgroundMemory'), t('settings.backgroundMemoryDescription'), toggle('backgroundConsolidation', policy.backgroundConsolidation))
      + row('memoryDailyLimit', t('settings.dailyMemoryLimit'), t('settings.callsToday', { count: maintenance?.callsToday ?? 0 }), select('memoryDailyLimit', String(policy.maxCallsPerDay), [['0', t('settings.pauseOrganization')], ['5', t('settings.times', { count: 5 })], ['20', t('settings.times', { count: 20 })], ['50', t('settings.times', { count: 50 })], ['100', t('settings.times', { count: 100 })]]))
    ) : `<p class="preferences-notice">${t('settings.selectProjectForMemory')}</p>`
    return telemetry + scopeBar + savedSection + addSection + summaryView + controls
  }
  function extensionsPage() {
    const mcpStatus: Record<string, string> = { connected: t('settings.connected'), connecting: t('settings.connecting'), disabled: t('settings.notEnabled'), disconnected: t('settings.notConnected'), error: t('settings.connectionFailed'), closed: t('settings.closed') }
    const mcpTone = (state: string): 'online' | 'busy' | 'error' | 'idle' => state === 'connected' ? 'online' : state === 'connecting' ? 'busy' : state === 'error' ? 'error' : 'idle'
    const connectedCount = settings!.mcpServers.filter(server => server.status === 'connected').length
    const mountedTools = settings!.mcpServers.reduce((sum, server) => sum + server.tools.length, 0)
    const packNames = new Set(packs!.installed.map(pack => pack.name))
    const extraSkills = settings!.skills.filter(skill => !packNames.has(skill.name))
    const strip = telemetryStrip([
      [t('settings.ext.mcpOnline'), `${connectedCount} / ${settings!.mcpServers.length}`, connectedCount > 0 ? 'online' : undefined],
      [t('settings.ext.toolsMounted'), formatNumber(mountedTools)],
      [t('settings.ext.packsLoaded'), formatNumber(packs!.installed.length + extraSkills.length)],
    ])
    const mcpList = settings!.mcpServers.map(server => {
      const transport = server.url ? 'HTTP/SSE' : server.command ? 'STDIO' : 'BUILTIN'
      const commandLine = server.url || [server.command, ...(server.args || [])].filter(Boolean).join(' ')
      const envLine = server.envKeys.length ? `<div class="geek-env-row"><span>${t('settings.ext.envVars')}</span>${server.envKeys.map(key => `<code>${escape(key)}</code>`).join('')}</div>` : ''
      const toolsDrawer = server.tools.length
        ? `<details class="geek-mcp-tools"><summary>${t('settings.ext.viewTools', { count: server.tools.length })}</summary><div class="geek-tool-cloud">${server.tools.map(tool => `<code class="geek-tool-chip" title="${escape(tool.description || tool.name)}">${escape(tool.name)}</code>`).join('')}</div></details>`
        : ''
      return `<article class="geek-mcp-card"><div class="geek-mcp-main"><span class="setting-catalog-icon">${glyph(server.url ? 'globe' : 'terminal')}</span><div class="geek-mcp-copy"><div class="geek-mcp-title-row"><strong>${escape(server.displayName || server.name)}</strong><code>${escape(server.name)}</code>${statusPill(mcpStatus[server.status] || t('common.unknown'), mcpTone(server.status))}<span class="geek-micro-pill">${transport}</span><span class="geek-micro-pill">${t('settings.toolsCount', { count: server.tools.length })}</span></div>${server.description ? `<p>${escape(server.description)}</p>` : ''}${commandLine ? `<code class="geek-code-strip">${escape(commandLine)}</code>` : ''}${envLine}${server.error ? `<p class="geek-inline-error">${escape(server.error)}</p>` : ''}${toolsDrawer}</div>${server.enabled ? `<button class="ui-button" type="button" data-mcp-connect="${escape(server.name)}">${t('settings.reconnect')}</button>` : ''}</div></article>`
    }).join('') || `<p class="preferences-empty">${t('settings.noMcpConnections')}</p>`
    const packsList = packs!.installed.map(pack => `<article class="geek-pack-card"><span class="setting-catalog-icon">${glyph('plugin')}</span><div class="geek-mcp-copy"><div class="geek-mcp-title-row"><strong>${escape(pack.name)}</strong><code class="geek-micro-pill">v${escape(pack.version)}</code><span class="geek-micro-pill">${escape(pack.publisher)}</span></div><p>${escape(pack.description)}</p>${pack.error ? `<p class="geek-inline-error">${escape(pack.error)}</p>` : ''}</div>${pack.supportsToggle ? `<button class="setting-toggle" role="switch" aria-checked="${pack.enabled}" aria-label="${t('settings.enableItem', { name: escape(pack.name) })}" data-pack-toggle="${escape(pack.id)}"><span></span></button>` : `<span class="geek-micro-pill">${t('settings.localSkill')}</span>`}</article>`).join('')
    const skillsList = extraSkills.map(skill => `<article class="geek-pack-card"><span class="setting-catalog-icon">${glyph('code')}</span><div class="geek-mcp-copy"><div class="geek-mcp-title-row"><strong>${escape(skill.name)}</strong><span class="geek-micro-pill">${t('settings.localSkill')}</span></div>${skill.description ? `<p>${escape(skill.description)}</p>` : ''}</div></article>`).join('')
    return `${strip}<div class="setting-section-heading" data-setting-row="mcp"><h3>${t('settings.mcpConnections')} <span>${settings!.mcpServers.length}</span></h3><button class="ui-button" type="button" data-action="retry">${glyph('refresh')}${t('settings.refresh')}</button></div>${projectMcpTrust()}<div class="setting-catalog">${mcpList}</div><div class="setting-section-heading" data-setting-row="skills"><h3>${t('settings.installedSkillsAndExtensions')} <span>${packs!.installed.length + extraSkills.length}</span></h3><button class="ui-button" type="button" data-action="import-plugin">${glyph('plugin')}${t('settings.importLocalPlugin')}</button></div>${packs!.warnings.map(warning => `<p class="preferences-notice">${escape(warning)}</p>`).join('')}<div class="setting-catalog">${packsList + skillsList || `<p class="preferences-empty">${t('settings.noExtensions')}</p>`}</div>`
  }
  /** Repository-defined execution config (MCP servers, hooks, execPolicy) is listed before the user trusts it. */
  function projectMcpTrust() {
    const project = settings!.projectMcp
    const errors = project.errors.map(error => `<p class="preferences-notice">${escape(t('settings.mcpSettingsError', { error }))}</p>`).join('')
    if (!project.digest) return errors
    const servers = project.untrusted.map(server => `<div class="geek-trust-server"><strong>${escape(server.name)}</strong><code class="geek-code-strip">${escape(server.url || [server.command, ...(server.args || [])].filter(Boolean).join(' '))}</code></div>`).join('')
    const bundleItems = [
      project.hasHooks ? `<div class="geek-trust-server"><strong>hooks</strong><code class="geek-code-strip">${escape(`${project.hookRuleCount ?? 1} rule(s)`)}</code></div>` : '',
      project.hasExecPolicy ? `<div class="geek-trust-server"><strong>execpolicy</strong><code class="geek-code-strip">${escape(`${project.execPolicyRuleCount ?? 1} rule(s)`)}</code></div>` : '',
    ].join('')
    if (!servers && !bundleItems) return errors
    return `${errors}<div class="preferences-notice geek-trust-card" data-setting-row="mcp-trust"><div class="geek-trust-copy"><strong>${t('settings.projectMcpUntrusted')}</strong><p>${t('settings.projectMcpUntrustedBody')}</p>${servers}${bundleItems}</div><button class="ui-button preferences-primary" type="button" data-mcp-trust="${escape(project.digest)}">${t('settings.trustProjectMcp')}</button></div>`
  }
  function computerPage() {
    const definitions = [
      ['screen-recording', 'screenRecording', t('settings.screenRecording'), t('settings.screenRecordingDescription'), 'ScreenCaptureKit'],
      ['accessibility', 'accessibility', t('settings.accessibility'), t('settings.accessibilityDescription'), 'AXUIElement'],
      ['post-event', 'postEvent', t('settings.inputControl'), t('settings.inputControlDescription'), 'CGEventPost'],
    ] as const
    const labels: Record<string, string> = { granted: t('settings.permission.granted'), unknown: t('settings.permission.check'), prompt: t('settings.permission.pending'), 'not-determined': t('settings.permission.pending'), denied: t('settings.permission.denied'), restricted: t('settings.permission.restricted'), unavailable: t('common.unavailable') }
    const allGranted = definitions.every(([, key]) => computer!.permissions[key].state === 'granted')
    const sessionState = !computer!.available
      ? [t('common.unavailable'), 'error'] as const
      : computer!.sessionActive
        ? [computer!.paused ? t('settings.comp.statePaused') : t('settings.comp.stateActive'), computer!.paused ? 'busy' : 'online'] as const
        : allGranted
          ? [t('settings.comp.stateReady'), 'online'] as const
          : [t('settings.comp.stateAuthNeeded'), 'busy'] as const
    const primaryDisplay = computer!.displays?.[0]
    const displaySpec = primaryDisplay
      ? `${computer!.displays.length} · ${primaryDisplay.bounds.width}×${primaryDisplay.bounds.height}${primaryDisplay.scaleFactor ? ` @${primaryDisplay.scaleFactor}x` : ''}`
      : t('settings.comp.displayCount', { count: Math.max(1, computer!.displays?.length || 1) })
    const strip = telemetryStrip([
      [t('settings.comp.subsystem'), `${computer!.platform} · Helper`],
      [t('settings.comp.runtimeState'), sessionState[0], sessionState[1]],
      [t('settings.comp.displays'), displaySpec],
      [t('settings.comp.occlusion'), t('settings.comp.occlusionActive'), 'online'],
    ])
    return `${strip}<div class="setting-section-heading"><h3>${t('settings.systemPermissions')}</h3><button class="ui-button" type="button" data-action="retry">${glyph('refresh')}${t('settings.checkAgain')}</button></div>${!computer!.available ? `<p class="preferences-notice">${t('settings.computerControlUnsupported')}</p>` : ''}<section class="setting-group" data-setting-row="computerPermissions"><div class="setting-group-rows">${definitions.map(([kind, key, title, description, framework]) => {
      const permission = computer!.permissions[key]
      const tone = permission.state === 'granted' ? 'online' : permission.state === 'denied' || permission.state === 'restricted' ? 'error' : 'busy'
      return `<div class="setting-row setting-row--inline" data-setting-row="${key}"><div class="setting-copy"><label id="setting-label-${key}">${escape(title)} <code class="geek-framework-tag">${framework}</code></label><p id="setting-description-${key}">${escape(description)}</p></div><div class="setting-control">${statusPill(labels[permission.state] || t('common.unknown'), tone)}${permission.state !== 'granted' && permission.state !== 'unavailable' ? `<button class="ui-button" type="button" data-permission="${kind}">${permission.canRequest ? t('settings.permission.authorize') : t('settings.permission.openSettings')}</button>` : ''}${permission.restartRequired ? `<span class="geek-micro-pill is-warning">${t('settings.restartRequired')}</span>` : ''}</div></div>`
    }).join('')}</div></section><p class="preferences-description">${t('settings.permissionRefreshHint')}</p>`
  }
  function remotePage() {
    const state = remote!
    const formattedCode = pairing ? pairing.code.replace(/^(\d{3})(\d{3})$/, '$1 $2') : ''
    const qr = pairing && pairing.expiresAt > Date.now() ? `<div class="setting-pairing"><div class="setting-pairing-qr"><img src="${escape(pairing.qrDataUrl)}" alt="${t('settings.phonePairingQr')}"></div><div class="setting-pairing-copy"><strong>${t('settings.scanOnPhone')}</strong><div class="setting-pairing-token"><span>${t('settings.pairingCode')}</span><code>${escape(formattedCode)}</code></div><small>${t('settings.expiresAt', { time: formatDate(pairing.expiresAt, { hour: '2-digit', minute: '2-digit', second: '2-digit' }) })}</small></div></div>` : ''
    const strip = telemetryStrip([
      [t('settings.rem.daemon'), state.enabled ? t('settings.rem.listening') : t('settings.rem.standby'), state.enabled ? 'online' : 'idle'],
      [t('settings.rem.protocol'), t('settings.rem.e2eeSpec')],
      [t('settings.rem.port'), state.enabled && state.port ? `:${state.port}` : '—'],
      [t('settings.rem.trustedDevices'), formatNumber(state.pairedDevices.length)],
    ])
    const architectureCards = `<div class="geek-arch-grid"><article class="geek-arch-card"><header>${glyph('shield')}<strong>${t('settings.rem.archE2eeTitle')}</strong></header><p>${t('settings.rem.archE2eeBody')}</p></article><article class="geek-arch-card"><header>${glyph('code')}<strong>${t('settings.rem.archFingerprintTitle')}</strong></header><p>${t('settings.rem.archFingerprintBody')}</p></article><article class="geek-arch-card"><header>${glyph('phone')}<strong>${t('settings.rem.archSingleControlTitle')}</strong></header><p>${t('settings.rem.archSingleControlBody')}</p></article></div><p class="preferences-description">${t('settings.remoteAccessConfirm')}</p>`
    const localEndpoint = state.localEndpointUrl || state.endpointUrls[0] || ''
    return strip
      + group(t('settings.mobileConnection'), row('remoteEnabled', t('settings.section.remote'), t('settings.mobileConnectionDescription'), `<button class="setting-toggle" role="switch" aria-label="${t('settings.section.remote')}" aria-checked="${state.enabled}" data-toggle="remoteEnabled" ${!state.available ? 'disabled' : ''}><span></span></button>`)
        + (state.controlSession ? row('remoteControl', t('settings.connectingTo'), escape(state.controlSession.displayName), `<button class="ui-button ui-button--danger" type="button" data-action="stop-remote">${t('settings.stopControl')}</button>`) : ''))
      + (state.error ? `<p class="preferences-notice">${escape(t('settings.remoteUnavailable'))}</p>` : '')
      + (state.recoveryRequired ? `<p class="preferences-notice">${t('settings.restoreRemoteIdentity')}</p>` : '')
      + (state.enabled ? `<div class="setting-section-heading"><h3>${t('settings.pairedDevices')} <span>${state.pairedDevices.length}</span></h3><button class="ui-button preferences-primary" type="button" data-action="pair-device">${t('settings.generatePairingCode')}</button></div>${qr}${state.pendingPairings.map(request => `<div class="setting-device is-pending"><div class="setting-device-copy"><div class="geek-mcp-title-row"><strong>${escape(request.displayName)}</strong><code class="geek-micro-pill is-warning">${escape(request.fingerprint)}</code></div><small>${t('settings.requestedCapabilities', { capabilities: escape(request.capabilities.join(getLocale() === 'zh-CN' ? '、' : ', ')) })}</small></div><div class="setting-device-actions"><button class="ui-button" type="button" data-pair-reject="${escape(request.requestId)}">${t('settings.reject')}</button><button class="ui-button preferences-primary" type="button" data-pair-approve="${escape(request.requestId)}">${t('settings.allowPairing')}</button></div></div>`).join('')}<div class="setting-catalog">${state.pairedDevices.map(device => `<article class="geek-pack-card"><span class="setting-catalog-icon">${glyph('phone')}</span><div class="geek-mcp-copy"><div class="geek-mcp-title-row"><strong>${escape(device.displayName)}</strong><span class="geek-micro-pill">E2EE</span></div><p>${t('settings.validUntil', { date: formatDate(device.expiresAt) })}</p></div><button class="ui-button" type="button" data-device-revoke="${escape(device.deviceId)}">${t('settings.revokePairing')}</button></article>`).join('') || `<p class="preferences-empty">${t('settings.noPairedDevices')}</p>`}</div>${group(t('settings.connectionAddress'), `<form class="setting-editor" data-form="remote"><label for="remote-client-url">${t('settings.mobilePageAddress')}</label><p>${t('settings.mobilePageAddressDescription')}</p><input class="ui-input geek-mono-input" id="remote-client-url" data-remote-field="clientUrl" type="url" value="${escape(remoteDraft?.clientUrl ?? state.clientUrl)}" placeholder="https://…" spellcheck="false"><label for="remote-public-url">${t('settings.remoteServiceAddress')}</label><p>${t('settings.remoteServiceAddressDescription')}</p><input class="ui-input geek-mono-input" id="remote-public-url" data-remote-field="publicEndpoint" type="url" value="${escape(remoteDraft?.publicEndpoint ?? state.publicEndpoint)}" placeholder="https://…" spellcheck="false"><div class="setting-editor-footer"><div class="geek-endpoint-status"><code>${escape(localEndpoint || t('settings.waitingForService'))}</code>${localEndpoint ? `<button class="ui-button" type="button" data-copy-endpoint="${escape(localEndpoint)}">${glyph('copy')}${t('settings.rem.copyEndpoint')}</button>` : ''}</div><button class="ui-button preferences-primary" type="submit">${t('settings.saveAddresses')}</button></div></form>`)}` : architectureCards)
  }
  function shortcutsPage() {
    const modifier = navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'
    return group(t('settings.commonActions'), [[t('settings.openSettings'), `${modifier} ,`], [t('settings.searchSettings'), `${modifier} F`], [t('settings.commandPalette'), `${modifier} K`], [t('settings.toggleTerminal'), `${modifier} J`], [t('settings.toggleSidebar'), `${modifier} B`], [t('settings.toggleApproval'), '⇧ Tab'], [t('settings.sendMessage'), 'Enter'], [t('settings.newLine'), '⇧ Enter'], [t('settings.closeOverlay'), 'Esc']].map(([title, key], index) => row(index === 0 ? 'keys' : `key-${index}`, title, '', `<kbd>${key}</kbd>`)).join(''))
      + `<p class="preferences-description">${t('settings.shortcutsInputHint')}</p>`
  }
  function aboutPage() {
    return `<div class="preferences-about" data-setting-row="version"><img src="${appIcon}" alt="" width="64" height="64"><h3>KaiLoong Harness</h3><p>${t('settings.version', { version: desktopPackage.version })}</p></div>${group(t('settings.help'), row('website', t('settings.website'), t('settings.websiteDescription'), `<button class="ui-button" type="button" data-action="website">${t('settings.openWebsite')}</button>`))}<p class="preferences-description">${t('settings.aboutDescription')}</p>`
  }
  async function perform(operation: () => Promise<void>, message = t('settings.saved'), rerender = true) {
    if (busy || !isOpen()) return
    busy = true
    memorySearchGeneration++
    const request = pageGeneration
    const focused = document.activeElement as HTMLElement
    const setting = focused?.dataset.setting || focused?.dataset.toggle
    const scrollTop = scroll.scrollTop
    showStatus(t('common.saving'), 'busy')
    content.setAttribute('aria-busy', 'true')
    const enabledControls = [...content.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled)')]
    enabledControls.forEach(control => { control.disabled = true })
    try {
      await operation()
      if (lifetime.disposed) return
      showStatus(message)
      if (rerender && request === pageGeneration && isOpen()) {
        await renderPage()
        scroll.scrollTop = scrollTop
        if (setting) content.querySelector<HTMLElement>(`[data-setting="${setting}"], [data-toggle="${setting}"]`)?.focus({ preventScroll: true })
      }
    } catch (error) {
      if (lifetime.disposed) return
      showStatus(presentDesktopError(error), 'error')
      options.showToast(status.textContent)
      // Restore saved values for immediate selects/toggles, retain explicit text drafts.
      if (rerender && request === pageGeneration) { await renderPage(); scroll.scrollTop = scrollTop }
    } finally {
      busy = false
      if (request === pageGeneration) { enabledControls.forEach(control => { control.disabled = false }); content.removeAttribute('aria-busy') }
    }
  }
  async function save(patch: Partial<WorkbenchSettingsUpdate>) {
    const fresh = await bridge.getSettings(false)
    const update = { ...createSettingsUpdate(fresh), ...patch }
    const result = await bridge.saveSettings(update)
    settings = result.settings
    options.onSnapshot(result.snapshot)
  }
  function requestAccess(patch: Partial<WorkbenchSettingsUpdate>) {
    pendingAccess = { ...createSettingsUpdate(settings!), ...patch }
    content.querySelector('.setting-access-confirm')?.remove()
    const confirmation = document.createElement('div')
    confirmation.className = 'setting-access-confirm'
    confirmation.innerHTML = `<strong>${t('settings.allowFullHostAccess')}</strong><p>${t('settings.fullHostAccessDescription')}</p><div><button class="ui-button" type="button" data-action="cancel-access">${t('common.cancel')}</button><button class="ui-button preferences-primary" type="button" data-action="confirm-access">${t('settings.confirmChanges')}</button></div>`
    content.prepend(confirmation)
    confirmation.querySelector<HTMLElement>('button')!.focus()
  }
  lifetime.listen(nav, 'click', event => { const button = (event.target as Element).closest<HTMLElement>('[data-section]'); if (button) void navigate(button.dataset.section as SettingsSection) })
  const returnToWorkbench = () => close(false, true)
  lifetime.listen(overlay.querySelector<HTMLElement>('.preferences-back')!, 'click', returnToWorkbench)
  lifetime.listen(overlay.querySelector<HTMLElement>('.preferences-close')!, 'click', returnToWorkbench)
  lifetime.listen(search, 'input', () => {
    if (!canLeave()) { search.value = ''; return }
    options.account?.close()
    pageGeneration++
    if (!search.value.trim()) { void renderPage(); return }
    const results = searchSettings(search.value, Boolean(options.account))
    setPageHeading(t('settings.search'), t('settings.searchDescription'))
    content.removeAttribute('aria-busy')
    content.innerHTML = `<p class="preferences-description">${t('settings.resultCount', { count: formatNumber(results.length) })}</p><div class="setting-search-results">${results.map(result => `<button class="ui-button" type="button" data-search-section="${result.section}" data-search-target="${result.target}"><span><strong>${result.title}</strong><small>${result.label}</small></span>${glyph('chevron')}</button>`).join('') || `<p class="preferences-empty">${t('settings.searchEmpty')}</p>`}</div>`
  })
  lifetime.listen(content, 'input', event => {
    const target = event.target as HTMLInputElement
    if (apiConnections.onInput(target)) return
    if (target.id === 'setting-instructions') instructionDraft = target.value
    if (target.id === 'setting-customAiOutputLanguage') languageDraft = target.value
    if (target.id === 'setting-sandboxAllowedDomains') sandboxDomainsDraft = target.value
    if (target.dataset.remoteField && remote) {
      remoteDraft ??= { clientUrl: remote.clientUrl || '', publicEndpoint: remote.publicEndpoint || '' }
      remoteDraft[target.dataset.remoteField as keyof typeof remoteDraft] = target.value
    }
    if (target.id === 'setting-memory-text') memoryDraft = target.value
    if (target.hasAttribute('data-memory-search')) {
      memorySearch = target.value
      const generation = ++memorySearchGeneration
      const page = pageGeneration
      clearTimeout(memorySearchTimer)
      memorySearchTimer = setTimeout(() => {
        void bridge.listMemories({ query: memorySearch }).then(result => {
          if (lifetime.disposed || generation !== memorySearchGeneration || page !== pageGeneration || section !== 'memory') return
          memories = result
          const start = target.selectionStart
          content.innerHTML = memoryPage()
          const input = content.querySelector<HTMLInputElement>('[data-memory-search]')!
          input.focus({ preventScroll: true }); if (start !== null) input.setSelectionRange(start, start)
        }).catch(error => { if (generation === memorySearchGeneration && page === pageGeneration && section === 'memory') showStatus(presentDesktopError(error), 'error') })
      }, 250)
    }
  })
  lifetime.listen(content, 'change', event => {
    const control = event.target as HTMLSelectElement
    if (apiConnections.onChange(control)) return
    const id = control.dataset.setting
    if (!id) return
    const value = control.value
    if (id === 'memoryDailyLimit') { void perform(async () => { const fresh = await bridge.getSettings(false); if (!fresh.memoryPolicy) throw new Error(t('settings.memoryUnavailable')); await save({ memoryPolicy: { ...fresh.memoryPolicy, maxCallsPerDay: Number(value) } }); memories = await bridge.listMemories({ query: memorySearch }) }); return }
    if (id === 'font' || id === 'textSize' || id === 'contentWidth') { try { saveUiPreferences({ [id]: value } as Partial<DesktopUiPreferences>); showStatus(t('settings.saved')) } catch (error) { showStatus(presentDesktopError(error), 'error') } return }
    if (id === 'interfaceLanguage') {
      try {
        setLocalePreference(value as LocalePreference)
        showStatus(t('language.changed'))
        void window.fluxAgentDesktop?.setInterfaceLocale(getLocale())
        window.setTimeout(() => window.location.reload(), 120)
      } catch (error) { showStatus(presentDesktopError(error), 'error') }
      return
    }
    if (id === 'closeWindowBehavior') { void perform(async () => { host = await bridge.saveHostPreferences({ ...await bridge.getHostPreferences(), [id]: value as "platform-default" | "keep-running" | "quit" }) }); return }
    if (id === 'approvalPolicy' || id === 'capabilityProfile') {
      if (value === 'full' || value === 'danger-full-access') { requestAccess(id === 'approvalPolicy' ? { approvalPolicy: 'full', capabilityProfile: 'danger-full-access' } : { capabilityProfile: 'danger-full-access' }); return }
      void perform(() => save({ [id]: value as "platform-default" | "keep-running" | "quit" })); return
    }
    if (id === 'sandboxNetworkMode') {
      const current = normalizeSandboxConfig(settings!.sandbox ?? DEFAULT_SANDBOX_CONFIG)
      void perform(() => save({ sandbox: { ...current, network: { ...current.network, mode: normalizeSandboxNetworkMode(value) } } }))
      return
    }
    if (id === 'aiOutputLanguage') { void perform(() => save({ profile: { aiOutputLanguage: value as WorkbenchSettingsSnapshot['profile']['aiOutputLanguage'] } })); return }
    if (id === 'model') void perform(async () => {
      const fresh = await bridge.getSettings(false)
      const update = createSettingsUpdate(fresh)
      const profile = update.apiProfiles.find(item => item.id === update.activeApiConfigId)
      const model = fresh.models.find(item => (item.model || item.id) === value)
      if (!profile || !model) throw new Error(t('settings.catalogChanged'))
      applyManagedModel(profile, value, model)
      const result = await bridge.saveSettings(update)
      settings = result.settings; options.onSnapshot(result.snapshot)
    })
  })
  lifetime.listen(content, 'click', event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('button')
    if (!button || busy) return
    const data = button.dataset
    if (apiConnections.onClick(button)) return
    if (data.searchSection) { void navigate(data.searchSection as SettingsSection, data.searchTarget); return }
    if (data.cornerStyle === 'compact' || data.cornerStyle === 'rounded') {
      try {
        saveUiPreferences({ cornerStyle: data.cornerStyle })
        content.innerHTML = appearancePage()
        content.querySelector<HTMLElement>(`[data-corner-style="${data.cornerStyle}"]`)?.focus()
        showStatus(t('settings.saved'))
      } catch (error) { showStatus(presentDesktopError(error), 'error') }
      return
    }
    if (data.theme || data.accent) {
      if (data.theme) setThemePreference(data.theme as ThemePreference)
      else setAccentPreference(data.accent as AccentPreference)
      content.innerHTML = appearancePage()
      content.querySelector<HTMLElement>(data.theme ? `[data-theme="${data.theme}"]` : `[data-accent="${data.accent}"]`)?.focus()
      showStatus(t('settings.saved')); return
    }
    if (data.toggle && ['referenceHistory', 'crossProjectHistory', 'backgroundConsolidation'].includes(data.toggle)) {
      const key = data.toggle as 'referenceHistory' | 'crossProjectHistory' | 'backgroundConsolidation'
      void perform(async () => { const fresh = await bridge.getSettings(false); if (!fresh.memoryPolicy) throw new Error(t('settings.memoryUnavailable')); await save({ memoryPolicy: { ...fresh.memoryPolicy, [key]: !fresh.memoryPolicy[key] } }); memories = await bridge.listMemories({ query: memorySearch }) }); return
    }
    if (data.toggle === 'completionSound') { try { saveUiPreferences({ completionSound: !readUiPreferences().completionSound }); button.setAttribute('aria-checked', String(readUiPreferences().completionSound)); showStatus(t('settings.saved')) } catch (error) { showStatus(presentDesktopError(error), 'error') } return }
    if (data.toggle === 'gitEnabled') { void perform(() => save({ gitEnabled: !settings!.gitEnabled })); return }
    if (data.toggle === 'sandboxEnabled') { const current = normalizeSandboxConfig(settings!.sandbox ?? DEFAULT_SANDBOX_CONFIG); void perform(() => save({ sandbox: { ...current, enabled: !current.enabled } })); return }
    if (data.toggle === 'sandboxAllowLocalBinding') { const current = normalizeSandboxConfig(settings!.sandbox ?? DEFAULT_SANDBOX_CONFIG); void perform(() => save({ sandbox: { ...current, network: { ...current.network, allowLocalBinding: !current.network.allowLocalBinding } } })); return }
    if (data.toggle === 'sandboxAutoAllow') { const current = normalizeSandboxConfig(settings!.sandbox ?? DEFAULT_SANDBOX_CONFIG); void perform(() => save({ sandbox: { ...current, autoAllowSandboxedCommands: !current.autoAllowSandboxedCommands } })); return }
    if (data.toggle === 'sandboxAllowUnsandboxed') { const current = normalizeSandboxConfig(settings!.sandbox ?? DEFAULT_SANDBOX_CONFIG); void perform(() => save({ sandbox: { ...current, allowUnsandboxedCommands: !current.allowUnsandboxedCommands } })); return }
    if (data.toggle === 'remoteEnabled') { void perform(async () => { remote = await bridge.setRemoteEnabled(!remote!.enabled); pairing = null }); return }
    if (data.memoryFilter) {
      memoryFilter = data.memoryFilter as typeof memoryFilter
      content.innerHTML = memoryPage()
      content.querySelector<HTMLElement>(`[data-memory-filter="${memoryFilter}"]`)?.focus({ preventScroll: true })
      return
    }
    if (data.copyEndpoint) {
      void navigator.clipboard?.writeText(data.copyEndpoint).then(() => showStatus(t('settings.rem.copied'))).catch(() => {})
      return
    }
    if (data.memoryConversation) { const id = data.memoryConversation; close(); void options.openConversation?.(id); return }
    if (data.memoryPin) { const item = memories!.items.find(item => item.id === data.memoryPin); if (!item || item.readOnly) return; void perform(async () => { memories = await bridge.updateMemory(item.id, { pinned: !item.pinned }) }); return }
    if (data.memoryRemove) { const id = data.memoryRemove; if (memories!.items.find(item => item.id === id)?.readOnly) return; void perform(async () => { memories = await bridge.forgetMemory(id); removedMemory = id }, t('settings.memoryRemovedUndo')); return }
    if (data.packToggle) { const pack = packs!.installed.find(item => item.id === data.packToggle)!; void perform(async () => { packs = await bridge.setWorkPackEnabled(pack.id, !pack.enabled) }); return }
    if (data.mcpConnect) { void perform(async () => { settings = await bridge.reconnectMcp(data.mcpConnect!) }, t('settings.reconnected')); return }
    if (data.mcpTrust) { void perform(async () => { settings = await bridge.trustProjectMcp(data.mcpTrust!) }, t('settings.projectMcpTrusted')); return }
    if (data.permission) { void perform(async () => {
      const kind = data.permission as Parameters<FluxAgentDesktopBridge['computerRequestPermission']>[0]
      const permission = Object.values(computer!.permissions).find(item => item.kind === kind)!
      if (permission.canRequest) await bridge.computerRequestPermission(kind)
      else await bridge.computerOpenPermissionSettings(kind)
      computer = await bridge.computerRefresh()
    }, t('settings.permissionComplete')); return }
    if (data.pairApprove) { void perform(async () => { remote = await bridge.approveRemotePairing(data.pairApprove!) }, t('settings.approvedPairing')); return }
    if (data.pairReject) { void perform(async () => { remote = await bridge.rejectRemotePairing(data.pairReject!) }, t('settings.rejectedPairing')); return }
    if (data.deviceRevoke) { void perform(async () => { remote = await bridge.revokeRemoteDevice(data.deviceRevoke!) }, t('settings.pairingRemoved')); return }
    if (data.action === 'retry') { void renderPage(); return }
    if (data.action === 'cancel-access') { pendingAccess = null; content.innerHTML = permissionsPage(); return }
    if (data.action === 'confirm-access' && pendingAccess) { const pending = pendingAccess; pendingAccess = null; void perform(() => save({ approvalPolicy: pending.approvalPolicy, capabilityProfile: pending.capabilityProfile })); return }
    if (data.action === 'test-sound') { void playTaskCompletionChime().then(played => { if (!played) options.showToast(t('settings.noSoundAvailable')) }); return }
    if (data.action === 'restore-memory' && removedMemory) { const id = removedMemory; void perform(async () => { memories = await bridge.updateMemory(id, { status: 'active' }); removedMemory = null }, t('settings.memoryRestored')); return }
    if (data.action === 'import-plugin') { void perform(async () => { const next = await bridge.installLocalPlugin(); if (next) packs = next }, t('settings.extensionListUpdated')); return }
    if (data.action === 'pair-device') { void perform(async () => { pairing = await bridge.createRemotePairing() }, t('settings.pairingCodeGenerated')); return }
    if (data.action === 'stop-remote') { void perform(async () => { remote = await bridge.stopRemoteControl() }, t('settings.remoteStopped')); return }
    if (data.action === 'website') { void bridge.openExternal('https://www.starwardcn.com').catch(error => options.showToast(presentDesktopError(error))) }
  })
  lifetime.listen(content, 'submit', event => {
    const form = event.target as HTMLFormElement
    if (!form.dataset.form) return
    event.preventDefault()
    if (busy) return
    if (apiConnections.onSubmit(form)) return
    if (form.dataset.form === 'instructions') { const value = (form.querySelector('textarea') as HTMLTextAreaElement).value; instructionDraft = value; void perform(async () => { await save({ profile: { customInstructions: value } }); instructionDraft = null }, t('settings.instructionsSaved')); return }
    if (form.dataset.form === 'sandbox-domains') { const raw = (form.querySelector('textarea') as HTMLTextAreaElement).value; sandboxDomainsDraft = raw; const domains = normalizeDomainList(raw.split(/[\s,;]+/), []); const current = normalizeSandboxConfig(settings!.sandbox ?? DEFAULT_SANDBOX_CONFIG); void perform(async () => { await save({ sandbox: { ...current, network: { ...current.network, allowedDomains: domains } } }); sandboxDomainsDraft = null }, t('settings.domainsSaved')); return }
    if (form.dataset.form === 'language') { const value = form.querySelector<HTMLInputElement>('input')!.value.trim(); void perform(async () => { await save({ profile: { customAiOutputLanguage: value } }); languageDraft = null }); return }
    if (form.dataset.form === 'memory') { const text = form.querySelector('textarea')!.value.trim(); if (!text) return; const scope = form.querySelector('select')!.value as 'global' | 'workspace_private'; void perform(async () => { memories = await bridge.rememberMemory({ text, scope, kind: 'preference', confidence: 'asserted' }); memoryDraft = '' }, t('settings.memoryAdded')); return }
    if (form.dataset.form === 'remote') { const client = form.querySelector<HTMLInputElement>('[data-remote-field="clientUrl"]')!.value.trim(); const endpoint = form.querySelector<HTMLInputElement>('[data-remote-field="publicEndpoint"]')!.value.trim(); void perform(async () => { remote = await bridge.setRemoteClientUrl(client || undefined); remote = await bridge.setRemotePublicEndpoint(endpoint || undefined); pairing = null; remoteDraft = null }, t('settings.addressesSaved')) }
  })
  lifetime.listen(content, 'toggle', event => { if (event.target instanceof HTMLDetailsElement) apiConnections.onToggle(event.target) }, true)
  lifetime.listen(overlay, 'keydown', rawEvent => {
    const event = rawEvent as KeyboardEvent
    if (overlay.inert) return
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (search.value) void navigate(section, undefined, true); else returnToWorkbench(); return }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') { event.preventDefault(); event.stopPropagation(); search.focus(); search.select(); return }
    if (event.key === 'Tab') {
      const controls = [...overlay.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled)')].filter(control => control.tabIndex >= 0 && control.getClientRects().length)
      if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1)?.focus() }
      else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus() }
    }
    const radio = (event.target as Element).closest<HTMLElement>('[role="radio"]')
    if (radio && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      event.preventDefault()
      const radios = [...radio.parentElement!.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
      const index = radios.indexOf(radio as HTMLButtonElement)
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? radios.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + radios.length) % radios.length
      radios[next]?.click()
    }
  })
  return { open, close, isOpen, dispose() { pageGeneration++; apiConnections.reset(); clearTimeout(memorySearchTimer); lifetime.dispose(); window.clearInterval(remotePoll); options.account?.close(); overlay.remove() } }
}
