import { RenderLifetime } from '@fluxagent/renderer'
import { brandIcon } from '@fluxagent/renderer/brandIcons'
import type { WorkbenchSettingsSnapshot, WorkbenchSettingsUpdate, WorkbenchSnapshot } from '@fluxagent/workbench'
import { buildReasoningOptions, effectiveReasoningConfig, reasoningOptionIndex } from './reasoningPresentation'
import { presentDesktopError } from './conversationRendering'
import { modelProviderMark, normalizedModelProvider } from './modelPresentation'
import { anchoredComposerPopoverPosition } from './composerPopoverPlacement'
import { applyManagedModelCapabilities } from './managedModelSelection'
import { connectionModelChoices, MANAGED_API_CONFIG_ID, modelForConnection, selectConnectionModel, selectedApiProfile as selectedProfile } from './modelConnectionSelection'
import { createSettingsUpdate } from './desktopSettingsUpdate'
import { t } from '@fluxagent/i18n'
import { modelRate, modelRateCaption } from './accountCredits'
import type { AccountCredits } from '../accountTypes'

function escapeHtml(value: unknown): string {
  return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#039;')
}
export function createComposerModelPicker(app: HTMLDivElement, bridge: FluxAgentDesktopBridge, options: {
  showToast(message: string): void
  onSnapshot(snapshot: WorkbenchSnapshot): void
}) {
  const lifetime = new RenderLifetime()
  const popover = document.createElement('section')
  popover.className = 'model-popover'
  popover.setAttribute('aria-hidden', 'true')
  app.append(popover)
  let settings: WorkbenchSettingsSnapshot | null = null
  let draft: WorkbenchSettingsUpdate | null = null
  let activePickerAnchor: HTMLElement | null = null
  let activePickerWidth = 264
  let loading: Promise<void> | null = null
  let savingModel = false

  function handleSettingsUpdate(next: WorkbenchSettingsSnapshot): void {
    settings = next
    draft = createSettingsUpdate(next)
    if (popover.classList.contains('model-only-popover') && activePickerAnchor?.isConnected) {
      const anchor = activePickerAnchor
      hidePicker()
      void openModelPicker(anchor)
    }
  }

  async function ensureSettings(force = false): Promise<void> {
    if (settings && !settings.modelDiscovery?.error && !force) return
    if (loading) return loading
    loading = bridge.getSettings(force).then(snapshot => {
      settings = snapshot
      draft = createSettingsUpdate(snapshot)
    }).finally(() => { loading = null })
    return loading
  }

  function positionModelPicker(anchor: HTMLElement, mainWidth = 264): void {
    const rect = anchor.getBoundingClientRect()
    const position = anchoredComposerPopoverPosition(
      rect,
      { width: window.innerWidth, height: window.innerHeight },
      mainWidth,
      'above',
    )
    activePickerAnchor = anchor
    activePickerWidth = mainWidth
    popover.classList.remove('submenu-left')
    popover.dataset.placement = position.placement
    popover.style.left = `${position.left}px`
    popover.style.width = `${position.width}px`
    popover.style.right = 'auto'
    popover.style.top = position.top === null ? 'auto' : `${position.top}px`
    popover.style.bottom = position.bottom === null ? 'auto' : `${position.bottom}px`
    popover.style.maxHeight = `${position.maxHeight}px`
    popover.style.transformOrigin = position.transformOrigin
  }

  function repositionComposerPicker(): void {
    if (!popover.classList.contains('visible') || !activePickerAnchor?.isConnected) return
    positionModelPicker(activePickerAnchor, activePickerWidth)
  }

  function hidePicker(): void {
    popover.classList.remove('visible')
    popover.setAttribute('aria-hidden', 'true')
    activePickerAnchor = null
    app.querySelectorAll<HTMLElement>('#model-pill, #reasoning-tab').forEach(item => item.setAttribute('aria-expanded', 'false'))
  }

  function bindMenuKeyboardNavigation(anchor: HTMLElement, selector: string): void {
    popover.onkeydown = event => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        hidePicker()
        anchor.focus({ preventScroll: true })
        return
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
      const buttons = [...popover.querySelectorAll<HTMLButtonElement>(selector)]
      if (!buttons.length) return
      event.preventDefault()
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
        : (current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
      buttons[index].focus({ preventScroll: true })
      buttons[index].scrollIntoView({ block: 'nearest' })
    }
  }

  async function persistQuickChange(behavior: { keepPickerOpen?: boolean; applySnapshot?: boolean } = {}): Promise<WorkbenchSnapshot | null> {
    if (!draft) return null
    try {
      const result = await bridge.saveSettings({ ...draft, mcpServers: undefined })
      settings = result.settings
      draft = createSettingsUpdate(result.settings)
      if (behavior.applySnapshot !== false) options.onSnapshot(result.snapshot)
      if (!behavior.keepPickerOpen) hidePicker()
      return result.snapshot
    } catch (error) {
      options.showToast(presentDesktopError(error))
      return null
    }
  }

  async function openModelPicker(anchor: HTMLElement, force = false): Promise<void> {
    if (!force && popover.classList.contains('visible') && activePickerAnchor === anchor) {
      hidePicker()
      return
    }
    popover.className = 'model-popover model-only-popover'
    positionModelPicker(anchor, 268)
    app.querySelectorAll<HTMLElement>('#model-pill, #reasoning-tab').forEach(item => item.setAttribute('aria-expanded', String(item === anchor)))
    popover.innerHTML = `<div class="model-quick-menu model-picker-loading" role="status" aria-live="polite"><span class="model-picker-spinner"></span><span>${t('modelPicker.loadingModels')}</span></div>`
    popover.classList.add('visible')
    popover.setAttribute('aria-hidden', 'false')
    try {
      await ensureSettings(force)
    } catch (error) {
      if (!popover.classList.contains('visible')) return
      const message = presentDesktopError(error)
      popover.innerHTML = `<div class="model-quick-menu model-picker-error"><strong>${t('modelPicker.failed')}</strong><span>${escapeHtml(message)}</span><button type="button" class="ui-button" data-retry-models>${t('modelPicker.retry')}</button></div>`
      popover.querySelector('[data-retry-models]')?.addEventListener('click', () => { void openModelPicker(anchor, true) })
      return
    }
    if (!popover.classList.contains('visible')) return
    if (!settings || !draft) return
    const profile = selectedProfile(draft)
    if (!profile) return
    const candidates = connectionModelChoices(settings)
    // Multipliers come from the locally cached account; the picker never waits on the network for them.
    let credits: AccountCredits | null = null
    if (candidates.some(item => item.apiConfigId === MANAGED_API_CONFIG_ID)) credits = (await bridge.getLocalAccount().catch(() => null))?.credits ?? null
    if (!popover.classList.contains('visible')) return
    const modelIdentity = (item: typeof candidates[number]) => {
      const provider = item.provider
      const rate = item.apiConfigId === MANAGED_API_CONFIG_ID ? modelRateCaption(modelRate(credits, item.model)) : ''
      const connection = item.apiConfigId === MANAGED_API_CONFIG_ID ? [t('modelPicker.managedConnection'), rate].filter(Boolean).join(' · ') : `${item.connectionName} · ${t('modelPicker.customConnection')}`
      return `<span class="model-selection-icon" data-provider="${escapeHtml(normalizedModelProvider(provider, item.model))}">${modelProviderMark(provider, item.model)}</span><span class="model-selection-copy"><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(connection)}</small></span>`
    }
    const isSelected = (item: typeof candidates[number]) => item.apiConfigId === draft!.activeApiConfigId && item.model === profile.model
    popover.innerHTML = `
      <div class="model-only-menu">
        <header><span>${t('modelPicker.choose')}</span></header>
        ${settings.modelDiscovery.error ? `<div class="model-submenu-empty" role="status">${t('modelPicker.catalogUnavailable')}<button type="button" class="ui-button" data-retry-models>${t('modelPicker.retry')}</button></div>` : ''}
        <div class="model-submenu-list model-selection-list" role="menu" aria-label="${t('modelPicker.aria')}">${candidates.map(item => `<button type="button" role="menuitemradio" aria-checked="${isSelected(item)}" title="${escapeHtml(`${item.connectionName}: ${item.model}`)}" data-model-connection="${escapeHtml(item.apiConfigId)}" data-quick-model="${escapeHtml(item.model)}" class="${isSelected(item) ? 'selected' : ''}">${modelIdentity(item)}<i aria-hidden="true">${isSelected(item) ? brandIcon('check') : ''}</i></button>`).join('') || `<div class="model-submenu-empty">${t('modelPicker.none')}</div>`}</div>
      </div>`
    popover.querySelector('[data-retry-models]')?.addEventListener('click', () => { void openModelPicker(anchor, true) })
    popover.querySelectorAll<HTMLButtonElement>('[data-quick-model]').forEach(button => button.addEventListener('click', async () => {
      if (!draft || savingModel) return
      const chosen = candidates.find(item => item.apiConfigId === button.dataset.modelConnection && item.model === button.dataset.quickModel)
      if (!chosen) return
      if (!selectConnectionModel(draft, chosen)) {
        hidePicker()
        return
      }
      savingModel = true
      popover.querySelectorAll<HTMLButtonElement>('button').forEach(control => { control.disabled = true })
      try {
        const snapshot = await persistQuickChange()
        if (!snapshot && settings) {
          draft = createSettingsUpdate(settings)
          hidePicker()
        }
      } finally {
        savingModel = false
        popover.querySelectorAll<HTMLButtonElement>('button').forEach(control => { control.disabled = false })
      }
    }))
    bindMenuKeyboardNavigation(anchor, '[data-quick-model], [data-model-settings]')
  }

  async function openReasoningPicker(anchor: HTMLElement): Promise<void> {
    if (popover.classList.contains('visible') && activePickerAnchor === anchor) {
      hidePicker()
      return
    }
    popover.className = 'model-popover reasoning-popover'
    positionModelPicker(anchor, 268)
    app.querySelectorAll<HTMLElement>('#model-pill, #reasoning-tab').forEach(item => item.setAttribute('aria-expanded', String(item === anchor)))
    popover.onkeydown = null
    popover.innerHTML = `<div class="model-quick-menu model-picker-loading" role="status" aria-live="polite"><span class="model-picker-spinner"></span><span>${t('modelPicker.loadingReasoning')}</span></div>`
    popover.classList.add('visible')
    popover.setAttribute('aria-hidden', 'false')
    try {
      await ensureSettings()
    } catch (error) {
      if (!popover.classList.contains('visible')) return
      const message = presentDesktopError(error)
      popover.innerHTML = `<div class="model-quick-menu model-picker-error"><strong>${t('modelPicker.reasoningFailed')}</strong><span>${escapeHtml(message)}</span></div>`
      return
    }
    if (!popover.classList.contains('visible') || !settings || !draft) return
    const profile = selectedProfile(draft)
    if (!profile) return
    const model = modelForConnection(settings, profile.id, profile.model)
    const capability = model?.reasoningCapabilities
    if (!capability) {
      popover.innerHTML = `<div class="model-only-menu reasoning-only-menu"><div class="reasoning-unavailable"><strong>${t('modelPicker.reasoningUnavailable')}</strong><span>${t('modelPicker.reasoningDefault')}</span></div></div>`
      return
    }
    const effectiveReasoning = effectiveReasoningConfig(profile.reasoning, model?.reasoning, capability)
    const reasoningOptions = buildReasoningOptions(capability, effectiveReasoning)
    const activeIndex = reasoningOptionIndex(reasoningOptions, effectiveReasoning)
    const active = reasoningOptions[activeIndex]
    if (!active) {
      popover.innerHTML = `<div class="model-only-menu reasoning-only-menu"><div class="reasoning-unavailable"><strong>${t('modelPicker.reasoningFixed')}</strong><span>${t('modelPicker.reasoningNoAdjustment')}</span></div></div>`
      return
    }
    const defaultReasoning = effectiveReasoningConfig(undefined, model?.reasoning, capability)
    const defaultIndex = reasoningOptionIndex(reasoningOptions, defaultReasoning)
    const reasoningTab = app.querySelector<HTMLElement>('#reasoning-tab')
    if (reasoningTab) reasoningTab.dataset.reasoningTone = active.tone
    popover.innerHTML = `
      <div class="model-only-menu reasoning-only-menu">
        <header><span>${t('modelPicker.reasoningEffort')}</span></header>
        <div class="model-submenu-list model-selection-list reasoning-selection-list" role="menu" aria-label="${t('modelPicker.reasoningAria')}">
          ${reasoningOptions.map((option, index) => {
            const selected = index === activeIndex
            const isDefault = index === defaultIndex
            return `<button type="button" role="menuitemradio" aria-checked="${selected}" data-reasoning-index="${index}" data-reasoning-tone="${option.tone}" class="${selected ? 'selected' : ''}">
              <span class="reasoning-selection-dot" aria-hidden="true"></span>
              <span class="model-selection-copy">
                <strong class="reasoning-selection-heading"><span>${escapeHtml(option.label)}</span>${isDefault ? `<em class="reasoning-default-tag">${t('modelPicker.modelDefault')}</em>` : ''}</strong>
                <small>${escapeHtml(option.detail)}</small>
              </span>
              <i aria-hidden="true">${selected ? brandIcon('check') : ''}</i>
            </button>`
          }).join('')}
        </div>
      </div>`
    popover.querySelectorAll<HTMLButtonElement>('[data-reasoning-index]').forEach(button => button.addEventListener('click', async () => {
      if (!draft || savingModel) return
      const index = Number(button.dataset.reasoningIndex)
      const chosen = reasoningOptions[index]
      if (!chosen) return
      if (index === activeIndex) {
        hidePicker()
        return
      }
      const currentProfile = selectedProfile(draft)
      if (!currentProfile) return
      currentProfile.reasoning = { ...chosen.config }
      applyManagedModelCapabilities(currentProfile, model)
      const reasoningName = app.querySelector<HTMLElement>('#reasoning-name')
      if (reasoningName) reasoningName.textContent = chosen.label
      if (reasoningTab) reasoningTab.dataset.reasoningTone = chosen.tone
      savingModel = true
      popover.querySelectorAll<HTMLButtonElement>('button').forEach(control => { control.disabled = true })
      try {
        const snapshot = await persistQuickChange()
        if (!snapshot && settings) {
          draft = createSettingsUpdate(settings)
          hidePicker()
        }
      } finally {
        savingModel = false
        popover.querySelectorAll<HTMLButtonElement>('button').forEach(control => { control.disabled = false })
      }
    }))
    bindMenuKeyboardNavigation(anchor, '[data-reasoning-index]')
  }

  lifetime.listen(document, 'pointerdown', event => {
    if (!popover.classList.contains('visible')) return
    const target = event.target as Node
    if (!popover.contains(target) && !(target instanceof Element && target.closest('#model-pill, #reasoning-tab'))) hidePicker()
  })
  lifetime.listen(window, 'resize', repositionComposerPicker)
  return { openModelPicker, openReasoningPicker, repositionComposerPicker, handleSettingsUpdate,
    dispose: () => { lifetime.dispose(); hidePicker(); popover.remove() } }
}
