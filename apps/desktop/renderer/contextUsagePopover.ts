import { RenderLifetime } from '@fluxagent/renderer'
import type { WorkbenchSnapshot } from '@fluxagent/workbench'
import { formatNumber, t } from '@fluxagent/i18n'
import { anchoredComposerPopoverPosition } from './composerPopoverPlacement'
import { contextUsagePresentation } from './contextUsagePresentation'
import { icon } from './workbenchIcons'
import './contextUsagePopover.css'

function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${formatNumber(value / 1_000_000, { maximumFractionDigits: 1 })}M`
  if (value >= 1_000) return `${formatNumber(value / 1_000, { maximumFractionDigits: 1 })}K`
  return formatNumber(Math.round(value))
}

function formatPercent(value: number): string {
  return `${formatNumber(value, { maximumFractionDigits: 1 })}%`
}

export function createContextUsagePopover(host: HTMLElement, anchor: HTMLButtonElement, options: {
  compact(): Promise<void>
  onError(error: unknown): void
}) {
  const lifetime = new RenderLifetime()
  const popover = document.createElement('section')
  popover.id = `${anchor.id}-popover`
  popover.className = 'context-usage-popover'
  popover.hidden = true
  popover.setAttribute('role', 'dialog')
  popover.setAttribute('aria-label', t('contextUsage.title'))
  popover.innerHTML = `
    <header class="context-usage-header"><strong>${t('contextUsage.title')}</strong><button type="button" class="context-usage-close" aria-label="${t('common.close')}">${icon('close')}</button></header>
    <div class="context-usage-summary"><strong data-context-percent></strong><span data-context-total></span></div>
    <div class="context-usage-meter" role="meter" aria-label="${t('contextUsage.title')}" aria-valuemin="0" aria-valuemax="100"><i data-context-part="input"></i><i data-context-part="output"></i><i data-context-part="other"></i></div>
    <div class="context-usage-breakdown">
      <div class="context-usage-row" data-context-row="input"><i class="context-usage-dot input"></i><span>${t('contextUsage.input')}</span><small data-context-count="input"></small><b data-context-share="input"></b></div>
      <div class="context-usage-row" data-context-row="output"><i class="context-usage-dot output"></i><span>${t('contextUsage.output')}</span><small data-context-count="output"></small><b data-context-share="output"></b></div>
      <div class="context-usage-row" data-context-row="other" hidden><i class="context-usage-dot other"></i><span>${t('contextUsage.other')}</span><small data-context-count="other"></small><b data-context-share="other"></b></div>
      <div class="context-usage-row remaining" data-context-row="remaining"><i class="context-usage-dot remaining"></i><span>${t('contextUsage.remaining')}</span><small data-context-count="remaining"></small><b data-context-share="remaining"></b></div>
    </div>
    <p class="context-usage-cache" data-context-cache></p>
    <button type="button" class="ui-button context-usage-compact">${icon('context')}<span data-context-compact-label>${t('contextUsage.compact')}</span></button>
    <p class="context-usage-status" role="status" hidden></p>`
  host.append(popover)
  anchor.setAttribute('aria-haspopup', 'dialog')
  anchor.setAttribute('aria-controls', popover.id)
  anchor.setAttribute('aria-expanded', 'false')
  // The card replaces the old one-line CSS tooltip.
  anchor.removeAttribute('data-tooltip')
  const percent = popover.querySelector<HTMLElement>('[data-context-percent]')!
  const total = popover.querySelector<HTMLElement>('[data-context-total]')!
  const meter = popover.querySelector<HTMLElement>('.context-usage-meter')!
  const cache = popover.querySelector<HTMLElement>('[data-context-cache]')!
  const breakdown = popover.querySelector<HTMLElement>('.context-usage-breakdown')!
  const closeButton = popover.querySelector<HTMLButtonElement>('.context-usage-close')!
  const compactButton = popover.querySelector<HTMLButtonElement>('.context-usage-compact')!
  const status = popover.querySelector<HTMLElement>('.context-usage-status')!
  let snapshot: WorkbenchSnapshot | null = null
  let pinned = false
  let pending = false
  let suppressFocus = false
  let openTimer: number | null = null
  let closeTimer: number | null = null

  function cancelTimers() {
    if (openTimer !== null) lifetime.clearTimeout(openTimer)
    if (closeTimer !== null) lifetime.clearTimeout(closeTimer)
    openTimer = closeTimer = null
  }

  function position() {
    if (popover.hidden) return
    const rect = anchor.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) { close(); return }
    const viewport = { width: window.innerWidth, height: window.innerHeight }
    const placement = rect.top > viewport.height / 2 ? 'above' : 'below'
    const position = anchoredComposerPopoverPosition(rect, viewport, 280, placement, 8)
    Object.assign(popover.style, { left: `${position.left}px`, width: `${position.width}px`,
      top: position.top === null ? 'auto' : `${position.top}px`,
      bottom: position.bottom === null ? 'auto' : `${position.bottom}px`, maxHeight: `${position.maxHeight}px` })
  }

  function close(restoreFocus = false) {
    cancelTimers()
    popover.hidden = true
    pinned = false
    anchor.setAttribute('aria-expanded', 'false')
    if (restoreFocus) {
      suppressFocus = true
      anchor.focus({ preventScroll: true })
      suppressFocus = false
    }
  }

  function open(keepOpen = false) {
    cancelTimers()
    if (!snapshot) return
    pinned ||= keepOpen
    popover.hidden = false
    anchor.setAttribute('aria-expanded', 'true')
    position()
  }

  function scheduleClose() {
    cancelTimers()
    if (pinned) return
    closeTimer = lifetime.timeout(() => {
      closeTimer = null
      if (!popover.contains(document.activeElement)) close()
    }, 200)
  }

  function render() {
    if (!snapshot) return
    const view = contextUsagePresentation(snapshot.context)
    const measured = view.known && view.percent !== null
    const usedPercent = measured ? formatPercent(view.percent!) : '—'
    percent.textContent = usedPercent
    total.textContent = t(view.known ? 'contextUsage.used' : 'contextUsage.capacity', {
      used: formatTokens(view.used), total: view.capacity > 0 ? formatTokens(view.capacity) : '—',
    })
    anchor.style.setProperty('--context-progress', `${Math.min(100, view.percent || 0) * 3.6}deg`)
    anchor.dataset.level = view.percent !== null && view.percent >= 90 ? 'critical' : view.percent !== null && view.percent >= 75 ? 'high' : 'normal'
    anchor.setAttribute('aria-label', t('contextUsage.trigger', { percent: usedPercent, used: view.known ? formatTokens(view.used) : '—', total: view.capacity > 0 ? formatTokens(view.capacity) : '—' }))
    popover.dataset.level = anchor.dataset.level
    if (measured) meter.setAttribute('aria-valuenow', String(Math.min(100, view.percent!)))
    else meter.removeAttribute('aria-valuenow')
    meter.setAttribute('aria-valuetext', measured ? usedPercent : t('contextUsage.unmeasured'))
    for (const part of ['input', 'output', 'other'] as const) {
      popover.querySelector<HTMLElement>(`[data-context-part="${part}"]`)!.style.width = `${view.known ? view.widths[part] : 0}%`
    }
    for (const part of ['input', 'output', 'other', 'remaining'] as const) {
      const row = popover.querySelector<HTMLElement>(`[data-context-row="${part}"]`)!
      row.hidden = part === 'other' ? view.other === 0 : false
      popover.querySelector<HTMLElement>(`[data-context-count="${part}"]`)!.textContent = view.known ? formatTokens(view[part]) : '—'
      popover.querySelector<HTMLElement>(`[data-context-share="${part}"]`)!.textContent = measured ? formatPercent(view[part] / view.capacity * 100) : '—'
    }
    breakdown.hidden = !view.known
    cache.textContent = view.known ? t('contextUsage.cache', { count: formatTokens(view.cached) }) : t('contextUsage.unmeasured')
    const compactDisabled = pending || view.compacting || snapshot.runtime.status !== 'ready' || snapshot.conversation.turns.length === 0
    if (compactDisabled && document.activeElement === compactButton) closeButton.focus({ preventScroll: true })
    compactButton.disabled = compactDisabled
    compactButton.querySelector('[data-context-compact-label]')!.textContent = t(pending || view.compacting ? 'contextUsage.compacting' : 'contextUsage.compact')
    compactButton.setAttribute('aria-busy', String(pending || view.compacting))
    compactButton.title = t(snapshot.runtime.status !== 'ready' ? 'contextUsage.waitForTask'
      : snapshot.conversation.turns.length === 0 ? 'contextUsage.noMessages' : 'contextUsage.description')
    const compaction = snapshot.context.compaction
    const busyDetail = compaction?.error || compaction?.detail || t('contextUsage.compacting')
    const progress = Number.isFinite(compaction?.progress) ? Math.min(100, Math.max(0, compaction!.progress!)) : null
    status.textContent = pending || view.compacting ? `${busyDetail}${progress !== null ? ` ${formatPercent(progress)}` : ''}`
      : compaction?.phase === 'failed' ? compaction.error || compaction.detail || t('contextUsage.failed')
      : ''
    status.hidden = !status.textContent
    position()
  }

  lifetime.listen(anchor, 'pointerenter', event => {
    if ((event as PointerEvent).pointerType === 'touch') return
    cancelTimers()
    openTimer = lifetime.timeout(() => { openTimer = null; open() }, 140)
  })
  lifetime.listen(anchor, 'pointerleave', scheduleClose)
  lifetime.listen(popover, 'pointerenter', cancelTimers)
  lifetime.listen(popover, 'pointerleave', scheduleClose)
  lifetime.listen(anchor, 'focus', () => { if (!suppressFocus) open() })
  lifetime.listen(anchor, 'click', () => { if (pinned) close(); else open(true) })
  lifetime.listen(anchor, 'keydown', event => {
    const key = event as KeyboardEvent
    if (key.key === 'ArrowDown') { key.preventDefault(); open(true); closeButton.focus({ preventScroll: true }) }
  })
  const onFocusOut = (event: Event) => {
    const next = (event as FocusEvent).relatedTarget as Node | null
    if (next && next !== anchor && !popover.contains(next)) close()
  }
  lifetime.listen(anchor, 'focusout', onFocusOut)
  lifetime.listen(popover, 'focusout', onFocusOut)
  lifetime.listen(closeButton, 'click', () => close(true))
  lifetime.listen(document, 'pointerdown', event => {
    const target = event.target as Node
    if (!anchor.contains(target) && !popover.contains(target)) close()
  }, true)
  lifetime.listen(document, 'keydown', event => {
    if (event.key !== 'Escape' || popover.hidden) return
    event.preventDefault()
    event.stopPropagation()
    close(popover.contains(document.activeElement) || document.activeElement === anchor)
  }, true)
  lifetime.listen(window, 'resize', position)
  lifetime.listen(document, 'scroll', position, true)
  lifetime.listen(compactButton, 'click', () => {
    if (compactButton.disabled) return
    pinned = true
    pending = true
    render()
    void options.compact().catch(error => options.onError(error)).finally(() => {
      if (lifetime.disposed) return
      pending = false
      render()
    })
  })
  lifetime.add(() => { close(); popover.remove(); anchor.removeAttribute('aria-controls'); anchor.removeAttribute('aria-haspopup') })
  return {
    update(next: WorkbenchSnapshot) {
      if (snapshot && snapshot.conversation.id !== next.conversation.id) close()
      snapshot = next
      render()
    },
    close,
    dispose: () => lifetime.dispose(),
  }
}
