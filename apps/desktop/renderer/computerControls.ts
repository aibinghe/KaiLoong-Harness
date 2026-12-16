import type {
  ComputerActivitySnapshot,
  ComputerPermissionKind,
  ComputerSystemEvent,
  ComputerSystemSnapshot,
} from '@fluxagent/presentation'
import { presentDesktopError } from './conversationRendering'
import { t } from '@fluxagent/i18n'
import { brandIcon } from '@fluxagent/renderer/brandIcons'

interface ComputerControlsOptions {
  showToast(message: string): void
  onActivityChange?(): void
}

export interface ComputerControlsController {
  getSnapshot(): ComputerSystemSnapshot | null
  getCompanionState(): { active: boolean; title: string; detail: string; attention: boolean } | null
  refresh(): Promise<ComputerSystemSnapshot | null>
  setRuntimeActive(active: boolean): void
  dispose(): void
}

const permissionDefinitions: Array<{
  kind: ComputerPermissionKind
  key: 'screenRecording' | 'accessibility' | 'postEvent'
  title: string
  detail: string
}> = [
  {
    kind: 'screen-recording',
    key: 'screenRecording',
    title: t('computer.permission.screenRecording.title'),
    detail: t('computer.permission.screenRecording.detail'),
  },
  {
    kind: 'accessibility',
    key: 'accessibility',
    title: t('computer.permission.accessibility.title'),
    detail: t('computer.permission.accessibility.detail'),
  },
  {
    kind: 'post-event',
    key: 'postEvent',
    title: t('computer.permission.postEvent.title'),
    detail: t('computer.permission.postEvent.detail'),
  },
]

function computerGlyph(): HTMLSpanElement {
  const glyph = document.createElement('span')
  glyph.className = 'computer-control-glyph'
  glyph.innerHTML = brandIcon('computer')
  return glyph
}

export function createComputerControls(
  app: HTMLDivElement,
  bridge: FluxAgentDesktopBridge,
  options: ComputerControlsOptions,
): ComputerControlsController {
  const mainPanel = app.querySelector<HTMLElement>('#main-panel')!
  const strip = document.createElement('section')
  strip.className = 'computer-control-strip'
  strip.setAttribute('aria-live', 'polite')

  const pulse = document.createElement('span')
  pulse.className = 'computer-control-pulse'
  const copy = document.createElement('span')
  copy.className = 'computer-control-copy'
  const title = document.createElement('strong')
  const detail = document.createElement('small')
  copy.append(title, detail)
  const actions = document.createElement('span')
  actions.className = 'computer-control-actions'
  const takeControl = document.createElement('button')
  takeControl.textContent = t('computer.takeControl')
  const resume = document.createElement('button')
  resume.className = 'primary'
  resume.textContent = t('computer.resume')
  const stop = document.createElement('button')
  stop.className = 'danger'
  stop.textContent = t('computer.stop')
  actions.append(takeControl, resume, stop)
  strip.append(computerGlyph(), pulse, copy, actions)
  mainPanel.append(strip)

  let snapshot: ComputerSystemSnapshot | null = null
  let hideTimer: number | null = null
  let actionPending = false
  let runtimeActive = false
  let activitySeen = false
  let lastActivity: ComputerActivitySnapshot | undefined

  function setActionPending(pending: boolean): void {
    actionPending = pending
    takeControl.disabled = pending
    resume.disabled = pending
    stop.disabled = pending
  }

  function hideStripSoon(): void {
    if (hideTimer !== null) window.clearTimeout(hideTimer)
    hideTimer = window.setTimeout(() => {
      hideTimer = null
      strip.classList.remove('visible')
    }, 760)
  }

  function renderStrip(): void {
    const activity = snapshot?.activity
    const handoff = snapshot?.handoffActive === true
    const keepingControlAvailable = runtimeActive && activitySeen
    if (!activity && !handoff && !keepingControlAvailable) {
      if (strip.classList.contains('visible')) hideStripSoon()
      return
    }
    if (hideTimer !== null) {
      window.clearTimeout(hideTimer)
      hideTimer = null
    }
    const visibleActivity = activity || lastActivity
    const phase = handoff ? 'handoff' : activity?.phase || 'waiting'
    strip.className = `computer-control-strip visible phase-${phase}`
    title.textContent = visibleActivity?.appName || snapshot?.activeApp?.name || t('computer.title')
    detail.textContent = handoff
      ? visibleActivity?.description || t('computer.pausedDetail')
      : activity?.description || (keepingControlAvailable ? t('computer.preparing') : ({
        observing: t('computer.observing'),
        acting: t('computer.acting'),
        waiting: t('computer.waiting'),
        handoff: t('computer.handoff'),
      } as const)[phase])
    takeControl.hidden = handoff
    resume.hidden = !handoff
  }

  function applySnapshot(next: ComputerSystemSnapshot): ComputerSystemSnapshot {
    if (next.activity) {
      lastActivity = { ...next.activity }
      activitySeen = true
    }
    snapshot = next
    renderStrip()
    options.onActivityChange?.()
    return next
  }

  async function runControlAction(
    action: () => Promise<ComputerSystemSnapshot>,
    successMessage?: string,
  ): Promise<void> {
    if (actionPending) return
    setActionPending(true)
    try {
      applySnapshot(await action())
      if (successMessage) options.showToast(successMessage)
    } catch (error) {
      options.showToast(presentDesktopError(error))
    } finally {
      setActionPending(false)
    }
  }

  takeControl.addEventListener('click', () => void runControlAction(
    () => bridge.computerTakeControl(),
    t('computer.pausedToast'),
  ))
  resume.addEventListener('click', () => void runControlAction(
    () => bridge.computerResumeControl(),
    t('computer.resumedToast'),
  ))
  stop.addEventListener('click', () => void runControlAction(
    () => bridge.computerEmergencyStop(),
    t('computer.stoppedToast'),
  ))

  function handleEvent(event: ComputerSystemEvent): void {
    if (event.type === 'state') {
      applySnapshot(event.snapshot)
      return
    }
    if (!snapshot) {
      void refresh()
      return
    }
    if (event.type === 'activity-changed') {
      snapshot = { ...snapshot, activity: event.activity }
      if (event.activity) {
        lastActivity = { ...event.activity }
        activitySeen = true
      }
    }
    if (event.type === 'handoff-changed') snapshot = { ...snapshot, handoffActive: event.active, paused: event.active || snapshot.paused }
    if (event.type === 'permission-changed') {
      const key = permissionDefinitions.find(definition => definition.kind === event.permission.kind)?.key
      if (key) snapshot = { ...snapshot, permissions: { ...snapshot.permissions, [key]: event.permission } }
    }
    if (event.type === 'permission-required') {
      snapshot = { ...snapshot, permissionRequirement: event.requirement }
      options.showToast(event.requirement.message)
    }
    if (event.type === 'error') {
      snapshot = { ...snapshot, lastError: event.error }
      options.showToast(event.error.message)
    }
    renderStrip()
    options.onActivityChange?.()
  }

  async function refresh(): Promise<ComputerSystemSnapshot | null> {
    try {
      return applySnapshot(await bridge.computerRefresh())
    } catch (error) {
      options.showToast(presentDesktopError(error))
      return snapshot
    }
  }

  function setRuntimeActive(active: boolean): void {
    runtimeActive = active
    if (!active && snapshot?.handoffActive !== true) activitySeen = false
    renderStrip()
    if (!active && snapshot?.handoffActive !== true) lastActivity = undefined
    options.onActivityChange?.()
  }

  const unsubscribe = bridge.onComputerEvent(handleEvent)
  void bridge.computerRefresh().then(applySnapshot).catch(() => {
    void bridge.computerGetState().then(applySnapshot).catch(() => undefined)
  })

  return {
    getSnapshot: () => snapshot,
    getCompanionState: () => {
      const activity = snapshot?.activity || lastActivity
      const active = Boolean(snapshot?.handoffActive || runtimeActive && activitySeen)
      if (!active) return null
      return {
        active,
        title: snapshot?.handoffActive ? t('computer.handoff') : t('computer.activity.title'),
        detail: activity?.appName || activity?.description || snapshot?.activeApp?.name || t('computer.localApp'),
        attention: snapshot?.handoffActive === true,
      }
    },
    refresh,
    setRuntimeActive,
    dispose: unsubscribe,
  }
}
