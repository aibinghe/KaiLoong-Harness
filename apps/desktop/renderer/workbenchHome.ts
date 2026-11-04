import './workbenchHome.css'
import type { HomeTaskTemplate, HomeTaskTemplates } from '../homeTaskTypes'
import { homeTaskIcon, icon } from './workbenchIcons'
import { fluxBotAvatar, mountFluxBotAvatars } from './fluxBotAvatar'
import { FLUXBOT_DEFAULT_TEMPLATES } from './fluxBotDefaults'
import { getLocale, t } from '@fluxagent/i18n'

function escape(value: string): string {
  return value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!)
}

export function fluxBotToggleMarkup(): string {
  return `<span class="composer-tooltip-anchor fluxbot-toggle-anchor"><button class="fluxbot-toggle" id="fluxbot-toggle" type="button" role="switch" aria-checked="false" aria-label="${t('home.toggleFluxBot', { state: t('home.enable') })}" aria-describedby="fluxbot-tooltip">${fluxBotAvatar('fluxbot-mini')}</button><span class="composer-tooltip fluxbot-tooltip" id="fluxbot-tooltip" role="tooltip"><strong>${t('home.fluxBotTooltipTitle')}</strong><span>${t('home.fluxBotTooltipBody')}</span></span></span>`
}

export function homeTaskStartersMarkup(): string {
  return `<section class="home-task-starters fluxbot-bar" id="home-task-starters" aria-label="${t('home.fluxBotSuggestions')}">
    <div class="fluxbot-identity">${fluxBotAvatar('fluxbot-home')}<div class="fluxbot-name"><strong>FluxBot</strong><span data-bot-caption>${t('home.fluxBotCaption')}</span></div></div>
    <div class="fluxbot-suggestion"><div class="fluxbot-meta"><span data-bot-kind>${t('home.defaultTemplate')}</span><span class="fluxbot-position" data-bot-position aria-hidden="true"></span><span class="fluxbot-status" data-bot-status role="status"></span></div><button class="fluxbot-task" data-home-task type="button"></button></div>
    <div class="fluxbot-actions"><button class="fluxbot-refresh" type="button" data-home-regenerate title="${t('home.refreshSuggestion')}" aria-label="${t('home.refreshSuggestion')}" hidden>${icon('reload')}</button><button class="fluxbot-next" type="button" data-home-next aria-label="${t('home.nextSuggestion')}">${icon('forward')}</button></div>
  </section>`
}

interface HomeTaskContext { workspacePath: string; specified: boolean; model: string; revision: string; visible: boolean }
interface FluxBotBridge {
  getFluxBotPreference(): Promise<{ workspacePath: string; enabled: boolean }>
  setFluxBotEnabled(path: string, enabled: boolean): Promise<{ workspacePath: string; enabled: boolean }>
  getHomeTaskTemplates(path: string, force?: boolean): Promise<HomeTaskTemplates>
}
interface FluxBotOptions { bridge?: FluxBotBridge; toggle: HTMLButtonElement; onError?: (error: string) => void; debounceMs?: number; minRefreshMs?: number }

export function mountHomeTaskStarters(host: HTMLElement, input: HTMLTextAreaElement, options: FluxBotOptions) {
  const { bridge, toggle } = options
  const taskButton = host.querySelector<HTMLButtonElement>('[data-home-task]')!
  const status = host.querySelector<HTMLElement>('[data-bot-status]')!
  const kind = host.querySelector<HTMLElement>('[data-bot-kind]')!
  const caption = host.querySelector<HTMLElement>('[data-bot-caption]')!
  const position = host.querySelector<HTMLElement>('[data-bot-position]')!
  const regenerate = host.querySelector<HTMLButtonElement>('[data-home-regenerate]')!
  let context: HomeTaskContext | undefined
  let contextKey = '', permissionSequence = 0, requestSequence = 0
  let disposed = false, enabled = false, preferenceReady = false, saving = false, loading = false
  let error = '', result: HomeTaskTemplates | undefined
  let index = 0, timer: ReturnType<typeof setTimeout> | undefined, lastStartedAt = 0, lastRequestedKey = ''
  const avatars = mountFluxBotAvatars(host, toggle)
  const entries = () => result?.templates.length ? result.templates : FLUXBOT_DEFAULT_TEMPLATES
  const currentTask = () => entries()[index % entries().length]
  const refresh = () => { host.hidden = Boolean(input.value.trim()) || context?.visible === false; avatars.update(loading, !host.hidden, error) }
  const render = () => {
    refresh()
    const task = currentTask()
    taskButton.innerHTML = `${homeTaskIcon(task.icon)}<span class="fluxbot-task-copy"><strong>${escape(task.title)}</strong><small>${escape(task.description)}</small></span>`
    taskButton.title = result ? t('home.evidenceTitle', { sources: task.sources.map(id => result?.sources.find(source => source.id === id)?.label).filter(Boolean).join(getLocale() === 'zh-CN' ? '、' : ', ') }) : t('home.fillTaskTitle')
    toggle.setAttribute('aria-checked', String(enabled))
    toggle.setAttribute('aria-label', t('home.toggleFluxBot', { state: enabled ? t('home.disable') : t('home.enable') }))
    toggle.disabled = saving || !bridge || !context?.specified || !preferenceReady
    toggle.title = !context?.specified ? t('home.chooseWorkspaceFirst') : enabled ? t('home.fluxBotEnabled') : t('home.fluxBotDisabled')
    toggle.dataset.botState = loading ? 'thinking' : 'ready'
    host.dataset.botState = loading ? 'thinking' : 'ready'
    host.dataset.personalized = String(Boolean(result))
    host.dataset.state = error ? 'error' : loading ? 'loading' : 'ready'
    regenerate.setAttribute('aria-busy', String(loading))
    position.textContent = `${index % entries().length + 1} / ${entries().length}`
    caption.textContent = enabled ? t('home.personalizedCaption') : t('home.fluxBotCaption')
    kind.textContent = result ? t('home.projectSuggestion') : t('home.defaultTemplate')
    status.textContent = error || (loading ? t('home.suggestionPending') : enabled && !context?.model ? t('home.chooseModelForSuggestion') : '')
    status.title = error
    regenerate.hidden = !enabled
    regenerate.disabled = loading || !context?.model
    regenerate.title = error ? `${error} · ${t('common.retry')}` : t('home.refreshSuggestion')
  }
  const cancelTimer = () => { if (timer) clearTimeout(timer); timer = undefined }
  const schedule = (force = false) => {
    if (!bridge || !enabled || !preferenceReady || !context?.specified || !context.model || disposed || loading) return
    if (!force && contextKey === lastRequestedKey) return
    cancelTimer()
    const delay = force ? 0 : Math.max(options.debounceMs ?? 1200, (options.minRefreshMs ?? 60_000) - (Date.now() - lastStartedAt))
    timer = setTimeout(() => { timer = undefined; void load(force) }, delay)
  }
  const load = async (force: boolean) => {
    if (!bridge || !context || !enabled || disposed || loading) return
    const requestId = ++requestSequence
    const { workspacePath, model } = context
    const key = contextKey
    lastRequestedKey = key
    lastStartedAt = Date.now()
    loading = true; error = ''; render()
    try {
      const value = await bridge.getHomeTaskTemplates(workspacePath, force)
      if (disposed || requestId !== requestSequence || !enabled) return
      if (value.workspacePath !== context?.workspacePath || value.model !== context.model || model !== context.model) return
      result = value; index = 0
    } catch (cause) {
      if (disposed || requestId !== requestSequence || !enabled) return
      const message = cause instanceof Error ? cause.message : ''
      error = /timeout|aborted due to timeout|超时/i.test(message) ? t('home.modelTimedOut') : t('home.suggestionUnavailable')
    } finally {
      if (!disposed && requestId === requestSequence) { loading = false; render(); if (key !== contextKey) schedule() }
    }
  }
  const readPreference = async () => {
    if (!bridge || !context?.specified) { preferenceReady = true; render(); return }
    const sequence = ++permissionSequence
    const path = context.workspacePath
    try {
      const preference = await bridge.getFluxBotPreference()
      if (disposed || sequence !== permissionSequence || path !== context?.workspacePath) return
      if (preference.workspacePath !== path) throw new Error(t('home.workspaceChanged'))
      enabled = preference.enabled; preferenceReady = true; render(); schedule()
    } catch (cause) {
      if (disposed || sequence !== permissionSequence) return
      error = t('home.suggestionUnavailable'); preferenceReady = false; render()
    }
  }
  const onToggle = async () => {
    if (!bridge || !context?.specified || saving || !preferenceReady) return
    const path = context.workspacePath
    const sequence = permissionSequence
    saving = true; render()
    try {
      const preference = await bridge.setFluxBotEnabled(path, !enabled)
      if (disposed || sequence !== permissionSequence || path !== context?.workspacePath) return
      enabled = preference.enabled
      if (!enabled) { cancelTimer(); requestSequence++; loading = false; result = undefined; index = 0; lastRequestedKey = ''; error = '' }
      else schedule(true)
    } catch (cause) {
      if (!disposed) options.onError?.(t('home.suggestionUnavailable'))
    } finally { if (!disposed && sequence === permissionSequence) { saving = false; render() } }
  }
  const next = () => { index = (index + 1) % entries().length; render() }
  const onClick = (event: MouseEvent) => {
    const target = event.target
    if (!(target instanceof Element)) return
    if (target.closest('[data-home-next]')) { next(); return }
    if (target.closest('[data-home-regenerate]')) { if (!loading) schedule(true); return }
    if (!target.closest('[data-home-task]') || input.value.trim()) return
    const task: HomeTaskTemplate = currentTask()
    input.value = task.prompt
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.focus()
    const placeholder = task.prompt.match(/\[[^\]\n]{1,80}\]/)
    const start = placeholder?.index ?? task.prompt.length
    input.setSelectionRange(start, start + (placeholder?.[0].length || 0))
  }

  host.addEventListener('click', onClick)
  toggle.addEventListener('click', onToggle); input.addEventListener('input', refresh)
  render()
  return {
    refresh,
    update(next: HomeTaskContext) {
      const scopeChanged = next.workspacePath !== context?.workspacePath || next.specified !== context?.specified
      const modelChanged = next.model !== context?.model
      context = next
      const key = JSON.stringify([next.workspacePath, next.specified, next.model, next.revision])
      if (scopeChanged || modelChanged) {
        cancelTimer(); requestSequence++; loading = false; result = undefined; index = 0; error = ''; lastRequestedKey = ''; lastStartedAt = 0
      }
      if (scopeChanged) { permissionSequence++; enabled = false; preferenceReady = false; saving = false }
      const changed = key !== contextKey
      contextKey = key
      if (scopeChanged) void readPreference()
      else if (changed) schedule()
      render()
    },
    dispose() {
      disposed = true; permissionSequence++; requestSequence++; cancelTimer()
      avatars.dispose()
      host.removeEventListener('click', onClick)
      toggle.removeEventListener('click', onToggle); input.removeEventListener('input', refresh)
    },
  }
}
