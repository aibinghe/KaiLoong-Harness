import { RenderLifetime } from '@fluxagent/renderer'
import { brandIcon } from '@fluxagent/renderer/brandIcons'
import type { WorkbenchSettingsSnapshot, WorkbenchSettingsUpdate, WorkbenchSnapshot } from '@fluxagent/workbench'
import { buildReasoningOptions, effectiveReasoningConfig, reasoningOptionIndex, reasoningSliderDetentIndex, reasoningSliderDetentValue, reasoningSliderIndex, reasoningSliderProgress } from './reasoningPresentation'
import { presentDesktopError } from './conversationRendering'
import { modelProviderMark, normalizedModelProvider } from './modelPresentation'
import { anchoredComposerPopoverPosition, type ComposerPopoverPlacement } from './composerPopoverPlacement'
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
  getComposerPopoverPlacement?(): ComposerPopoverPlacement
}) {
  const lifetime = new RenderLifetime()
  const popover = document.createElement('section')
  popover.className = 'model-popover'
  popover.setAttribute('aria-hidden', 'true')
  app.append(popover)
  let settings: WorkbenchSettingsSnapshot | null = null
  let draft: WorkbenchSettingsUpdate | null = null
  let activePickerAnchor: HTMLElement | null = null
  let activePickerWidth = 252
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
  function positionModelPicker(anchor: HTMLElement, mainWidth = 252): void {
    const rect = anchor.getBoundingClientRect()
    const position = anchoredComposerPopoverPosition(
      rect,
      { width: window.innerWidth, height: window.innerHeight },
      mainWidth,
      popover.classList.contains('model-only-popover') ? 'above' : options.getComposerPopoverPlacement?.() || 'above',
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
    positionModelPicker(anchor, 264)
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
    popover.onkeydown = event => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        hidePicker()
        anchor.focus({ preventScroll: true })
        return
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
      const buttons = [...popover.querySelectorAll<HTMLButtonElement>('[data-quick-model], [data-model-settings]')]
      if (!buttons.length) return
      event.preventDefault()
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
        : (current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
      buttons[index].focus({ preventScroll: true })
      buttons[index].scrollIntoView({ block: 'nearest' })
    }
  }

  async function openReasoningPicker(anchor: HTMLElement): Promise<void> {
    if (popover.classList.contains('visible') && activePickerAnchor === anchor) {
      hidePicker()
      return
    }
    popover.className = 'model-popover reasoning-popover'
    positionModelPicker(anchor, 340)
    app.querySelectorAll<HTMLElement>('#model-pill, #reasoning-tab').forEach(item => item.setAttribute('aria-expanded', String(item === anchor)))
    popover.onkeydown = null
    popover.innerHTML = `<div class="reasoning-choice-card model-picker-loading" role="status" aria-live="polite"><span class="model-picker-spinner"></span><span>${t('modelPicker.loadingReasoning')}</span></div>`
    popover.classList.add('visible')
    popover.setAttribute('aria-hidden', 'false')
    try {
      await ensureSettings()
    } catch (error) {
      if (!popover.classList.contains('visible')) return
      const message = presentDesktopError(error)
      popover.innerHTML = `<div class="reasoning-choice-card model-picker-error"><strong>${t('modelPicker.reasoningFailed')}</strong><span>${escapeHtml(message)}</span></div>`
      return
    }
    if (!popover.classList.contains('visible') || !settings || !draft) return
    const profile = selectedProfile(draft)
    if (!profile) return
    const model = modelForConnection(settings, profile.id, profile.model)
    const capability = model?.reasoningCapabilities
    if (!capability) {
      popover.innerHTML = `<div class="reasoning-choice-card reasoning-unavailable"><strong>${t('modelPicker.reasoningUnavailable')}</strong><span>${t('modelPicker.reasoningDefault')}</span></div>`
      return
    }
    const effectiveReasoning = effectiveReasoningConfig(profile.reasoning, model?.reasoning, capability)
    const reasoningOptions = buildReasoningOptions(capability, effectiveReasoning)
    const activeIndex = reasoningOptionIndex(reasoningOptions, effectiveReasoning)
    const active = reasoningOptions[activeIndex]
    if (!active) {
      popover.innerHTML = `<div class="reasoning-choice-card reasoning-unavailable"><strong>${t('modelPicker.reasoningFixed')}</strong><span>${t('modelPicker.reasoningNoAdjustment')}</span></div>`
      return
    }
    const defaultReasoning = effectiveReasoningConfig(undefined, model?.reasoning, capability)
    const defaultIndex = reasoningOptionIndex(reasoningOptions, defaultReasoning)
    const activeProgress = reasoningSliderProgress(activeIndex, reasoningOptions.length) / 100
    const lastReasoningIndex = reasoningOptions.length - 1
    const starLayers = [
      { name: 'far', count: 12, size: 0.8 },
      { name: 'middle', count: 20, size: 1.1 },
      { name: 'near', count: 12, size: 1.5 },
      { name: 'dust', count: 28, size: 0.6 },
    ].map((layer, layerIndex) => {
      const stars = Array.from({ length: layer.count }, (_, index) => {
        const seed = index + layerIndex * 19
        const x = ((seed * 73.39 + 11.23) % 100).toFixed(2)
        const y = (8 + ((seed * seed * 13.73 + 7.17) % 84)).toFixed(2)
        const opacity = (0.38 + ((seed * 17) % 10) * 0.06).toFixed(2)
        const size = (layer.size * (index % 4 === 0 ? 1.25 : 1)).toFixed(2)
        return `<i class="reasoning-star" style="--star-x:${x}%;--star-y:${y}%;--star-size:${size}px;--star-opacity:${opacity}"></i>`
      }).join('')
      // Matching tiles make the flow seamless; only the four layers animate.
      return `<span class="reasoning-star-layer is-${layer.name}"><span class="reasoning-star-tile">${stars}</span><span class="reasoning-star-tile">${stars}</span></span>`
    }).join('')
    const depthStars = Array.from({ length: 18 }, (_, index) => {
      const angle = index * 2.39996
      const x = 180 + Math.abs(Math.cos(angle)) * 130
      const y = Math.sin(angle) * 25
      const direction = Math.atan2(y, x) * 180 / Math.PI
      return `<i class="reasoning-depth-star" style="--flight-x:${x.toFixed(2)}px;--flight-y:${y.toFixed(2)}px;--flight-angle:${direction.toFixed(2)}deg;--flight-delay:${(-index * 0.29).toFixed(2)}s"></i>`
    }).join('')
    popover.innerHTML = `
      <div class="reasoning-choice-card" data-reasoning-tone="${active.tone}" style="--reasoning-progress:${activeProgress}">
        <header><strong>${t('modelPicker.reasoningEffort')} <span id="reasoning-choice-name">${escapeHtml(active.label)}</span></strong><span aria-hidden="true">${t('modelPicker.faster')} <i></i> ${t('modelPicker.deeper')}</span></header>
        <div class="reasoning-slider-shell">
          <div class="reasoning-slider-rail" aria-hidden="true">
            <div class="reasoning-slider-track">
              <span class="reasoning-slider-fill"></span>
              <span class="reasoning-nebula"></span>
              <span class="reasoning-starfield">${starLayers}</span>
              <span class="reasoning-depth">${depthStars}</span>
            </div>
            <div class="reasoning-slider-marks">${reasoningOptions.map((_, index) => `<i class="reasoning-slider-mark${index <= activeIndex ? ' filled' : ''}${index === activeIndex ? ' current' : ''}${index === lastReasoningIndex ? ' peak' : ''}"></i>`).join('')}</div>
            <span class="reasoning-slider-thumb"></span>
          </div>
          <input id="reasoning-slider" type="range" min="0" max="${lastReasoningIndex}" step="0.001" value="${activeIndex}" aria-label="${t('modelPicker.reasoningAria')}" aria-valuetext="${escapeHtml(active.label)}">
        </div>
        <div class="reasoning-choice-caption" aria-live="polite"><span id="reasoning-choice-detail">${escapeHtml(active.detail)}</span><small id="reasoning-choice-default" ${activeIndex === defaultIndex ? '' : 'hidden'}>${t('modelPicker.modelDefault')}</small></div>
      </div>`
    const card = popover.querySelector<HTMLElement>('.reasoning-choice-card')!
    const slider = popover.querySelector<HTMLInputElement>('#reasoning-slider')!
    const value = popover.querySelector<HTMLElement>('#reasoning-choice-name')!
    const detail = popover.querySelector<HTMLElement>('#reasoning-choice-detail')!
    const defaultLabel = popover.querySelector<HTMLElement>('#reasoning-choice-default')!
    const reasoningTab = app.querySelector<HTMLElement>('#reasoning-tab')
    if (reasoningTab) reasoningTab.dataset.reasoningTone = active.tone
    let displayedReasoningIndex = activeIndex
    let notchAnimationTimer: number | null = null
    const preview = (rawValue: number, selectNearest = false) => {
      const index = selectNearest
        ? reasoningSliderIndex(rawValue, reasoningOptions.length)
        : reasoningSliderDetentIndex(rawValue, reasoningOptions.length, displayedReasoningIndex)
      const option = reasoningOptions[index]
      if (!option) return
      const detentValue = reasoningSliderDetentValue(rawValue, reasoningOptions.length, index)
      const detentProgress = reasoningSliderProgress(detentValue, reasoningOptions.length) / 100
      card.style.setProperty('--reasoning-progress', String(detentProgress))
      card.dataset.reasoningTone = option.tone
      if (index !== displayedReasoningIndex) {
        card.classList.remove('is-shifting')
        void card.offsetWidth
        card.classList.add('is-shifting')
        value.textContent = option.label
        detail.textContent = option.detail
        defaultLabel.hidden = index !== defaultIndex
        displayedReasoningIndex = index
        if (notchAnimationTimer !== null) lifetime.clearTimeout(notchAnimationTimer)
        card.classList.remove('is-notching')
        void card.offsetWidth
        card.classList.add('is-notching')
        notchAnimationTimer = lifetime.timeout(() => {
          card.classList.remove('is-notching')
          notchAnimationTimer = null
        }, 190)
      }
      slider.setAttribute('aria-valuenow', String(index))
      slider.setAttribute('aria-valuetext', `${option.label}，${option.detail}${index === defaultIndex ? `，${t('modelPicker.modelDefault')}` : ''}`)
      const reasoningName = app.querySelector<HTMLElement>('#reasoning-name')
      if (reasoningName) reasoningName.textContent = option.label
      if (reasoningTab) reasoningTab.dataset.reasoningTone = option.tone
      popover.querySelectorAll<HTMLElement>('.reasoning-slider-mark').forEach((mark, markIndex) => {
        mark.classList.toggle('filled', markIndex <= index)
        mark.classList.toggle('current', markIndex === index)
      })
    }
    let latestReasoningIndex = activeIndex
    let reasoningRevision = 0
    let persistedReasoningRevision = 0
    let reasoningPersistTimer: number | null = null
    let reasoningPersisting = false
    const persistLatestReasoning = async () => {
      if (reasoningPersisting) return
      reasoningPersisting = true
      let latestSnapshot: WorkbenchSnapshot | null = null
      let persistFailed = false
      try {
        while (persistedReasoningRevision < reasoningRevision) {
          const targetRevision = reasoningRevision
          const index = latestReasoningIndex
          const option = reasoningOptions[index]
          const currentProfile = draft ? selectedProfile(draft) : undefined
          if (!option || !currentProfile) {
            persistedReasoningRevision = targetRevision
            continue
          }
          currentProfile.reasoning = { ...option.config }
          applyManagedModelCapabilities(currentProfile, model)
          const snapshot = await persistQuickChange({ keepPickerOpen: true, applySnapshot: false })
          if (!snapshot) {
            persistFailed = true
            return
          }
          latestSnapshot = snapshot
          persistedReasoningRevision = targetRevision
          if (reasoningRevision > persistedReasoningRevision && draft) {
            const pendingProfile = selectedProfile(draft)
            const pendingOption = reasoningOptions[latestReasoningIndex]
            if (pendingProfile && pendingOption) pendingProfile.reasoning = { ...pendingOption.config }
          }
        }
      } finally {
        reasoningPersisting = false
        if (!persistFailed && persistedReasoningRevision < reasoningRevision) {
          void persistLatestReasoning()
        } else if (latestSnapshot) {
          options.onSnapshot(latestSnapshot)
        }
      }
    }
    const commit = (index: number) => {
      if (index === latestReasoningIndex) return
      const option = reasoningOptions[index]
      const currentProfile = draft ? selectedProfile(draft) : undefined
      if (!option || !currentProfile) return
      currentProfile.reasoning = { ...option.config }
      applyManagedModelCapabilities(currentProfile, model)
      latestReasoningIndex = index
      reasoningRevision += 1
      if (reasoningPersistTimer !== null) lifetime.clearTimeout(reasoningPersistTimer)
      reasoningPersistTimer = lifetime.timeout(() => {
        reasoningPersistTimer = null
        void persistLatestReasoning()
      }, 80)
    }
    const settleAt = (index: number) => {
      slider.value = String(index)
      if (notchAnimationTimer !== null) lifetime.clearTimeout(notchAnimationTimer)
      notchAnimationTimer = null
      card.classList.remove('is-dragging')
      card.classList.remove('is-notching')
      card.classList.add('is-settling')
      preview(index, true)
      lifetime.timeout(() => card.classList.remove('is-settling'), 420)
    }
    const finishDragging = () => {
      if (!card.classList.contains('is-dragging')) return
      const index = displayedReasoningIndex
      settleAt(index)
      void commit(index)
    }
    let selectNearestOnInput = false
    slider.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !event.isPrimary) return
      const bounds = slider.getBoundingClientRect()
      const progress = reasoningSliderProgress(Number(slider.value), reasoningOptions.length) / 100
      const thumbCenter = bounds.left + 16 + (bounds.width - 32) * progress
      selectNearestOnInput = Math.abs(event.clientX - thumbCenter) > 16
      card.classList.remove('is-settling')
      card.classList.add('is-dragging')
    })
    slider.addEventListener('input', () => {
      const dragging = card.classList.contains('is-dragging')
      preview(Number(slider.value), selectNearestOnInput || !dragging)
      selectNearestOnInput = false
      if (!dragging) {
        settleAt(displayedReasoningIndex)
        void commit(displayedReasoningIndex)
      }
    })
    slider.addEventListener('change', finishDragging)
    slider.addEventListener('pointerup', finishDragging)
    slider.addEventListener('lostpointercapture', finishDragging)
    slider.addEventListener('pointercancel', () => settleAt(latestReasoningIndex))
    slider.addEventListener('keydown', event => {
      const index = reasoningSliderIndex(Number(slider.value), reasoningOptions.length)
      let nextIndex = index
      if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIndex = Math.max(0, index - 1)
      else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = Math.min(reasoningOptions.length - 1, index + 1)
      else if (event.key === 'Home') nextIndex = 0
      else if (event.key === 'End') nextIndex = reasoningOptions.length - 1
      else return
      event.preventDefault()
      settleAt(nextIndex)
      void commit(nextIndex)
    })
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
