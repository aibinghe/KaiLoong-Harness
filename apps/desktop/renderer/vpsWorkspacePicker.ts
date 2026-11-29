import { t } from '@fluxagent/i18n'
import type { DesktopWorkbenchSnapshot } from '../desktopTypes'
import type { VpsWorkspace, VpsWorkspaceLocation } from '../vpsWorkspaces'
import { icon } from './workbenchIcons'
import './vpsWorkspacePicker.css'

type Bridge = Pick<FluxAgentDesktopBridge, 'listVpsWorkspaces' | 'addVpsWorkspace' | 'removeVpsWorkspace'>
type Options = {
  trigger: HTMLButtonElement
  menu: HTMLElement
  bridge: Bridge
  current(): VpsWorkspaceLocation | undefined
  switchTo(id: string | null): Promise<void>
  onAdded(): void
  remove(request: () => Promise<DesktopWorkbenchSnapshot>): Promise<void>
  notify(message: string): void
  error(cause: unknown): string
}

export function createVpsWorkspacePicker(options: Options) {
  const { trigger, menu, bridge } = options
  let dialog: HTMLDialogElement | undefined
  let request = 0
  let switching = false

  function syncExpanded() {
    trigger.setAttribute('aria-expanded', String(menu.matches(':popover-open')))
  }

  function closeMenu() {
    request++
    if (menu.matches(':popover-open')) menu.hidePopover()
    syncExpanded()
  }

  function update(location?: VpsWorkspaceLocation) {
    const label = trigger.querySelector('span[data-execution-label]')!
    const glyph = trigger.querySelector<HTMLElement>('[data-execution-icon]')!
    const title = location?.name ?? t('desktop.localExecution')
    if (label.textContent !== title) label.textContent = title
    if (glyph.dataset.executionIcon !== String(Boolean(location))) {
      glyph.dataset.executionIcon = String(Boolean(location))
      glyph.innerHTML = icon(location ? 'terminal' : 'computer')
    }
    trigger.title = location?.available === false ? t('desktop.vps.connectionRemoved')
      : location?.path || t('desktop.vps.executionLocation')
    trigger.setAttribute('aria-label', `${t('desktop.vps.executionLocation')} · ${title}`)
  }

  function row(title: string, detail: string, glyph: string, chosen: boolean | undefined, action: () => void) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'composer-menu-row'
    button.setAttribute('role', chosen === undefined ? 'menuitem' : 'menuitemradio')
    if (chosen !== undefined) button.setAttribute('aria-checked', String(chosen))
    const mark = document.createElement('span')
    mark.className = 'composer-menu-glyph'
    mark.innerHTML = icon(glyph)
    const copy = document.createElement('span')
    copy.className = 'composer-menu-copy'
    const heading = document.createElement('strong')
    heading.textContent = title
    copy.append(heading)
    if (detail) {
      const path = document.createElement('small')
      path.textContent = detail
      copy.append(path)
    }
    const check = document.createElement('i')
    if (chosen) check.innerHTML = icon('check')
    button.append(mark, copy, check)
    button.addEventListener('click', action)
    return button
  }

  async function switchTo(id: string | null) {
    closeMenu()
    trigger.focus({ preventScroll: true })
    if ((options.current()?.id ?? null) === id || switching) return
    switching = true
    trigger.setAttribute('aria-busy', 'true')
    trigger.title = t('desktop.vps.switching')
    try {
      await options.switchTo(id)
    } catch (cause) {
      options.notify(options.error(cause))
    } finally {
      switching = false
      trigger.removeAttribute('aria-busy')
      update(options.current())
    }
  }

  async function toggleMenu() {
    if (switching) return
    if (menu.matches(':popover-open')) { closeMenu(); return }
    const token = ++request
    const bounds = trigger.getBoundingClientRect()
    menu.style.left = `${Math.max(8, Math.min(bounds.left, window.innerWidth - 312))}px`
    menu.style.bottom = `${window.innerHeight - bounds.top + 8}px`
    menu.style.maxHeight = `${Math.max(104, bounds.top - 22)}px`
    menu.replaceChildren()
    const loading = document.createElement('p')
    loading.className = 'vps-picker-note'
    loading.textContent = t('common.loading')
    loading.setAttribute('role', 'status')
    menu.append(loading)
    const popover = menu as HTMLElement & { showPopover(options: { source: HTMLElement }): void }
    popover.showPopover({ source: trigger })
    syncExpanded()
    try {
      const hosts = await bridge.listVpsWorkspaces()
      if (token !== request || !menu.matches(':popover-open')) return
      const current = options.current()
      menu.replaceChildren(
        row(t('desktop.localExecution'), '', 'computer', !current, () => void switchTo(null)),
        ...hosts.map(host => row(host.name, host.path, 'terminal', current?.id === host.id, () => void switchTo(host.id))),
        row(t(hosts.length ? 'desktop.vps.manage' : 'desktop.vps.add'), '', hosts.length ? 'settings' : 'plus', undefined, () => {
          closeMenu()
          manage(hosts)
        }),
      )
      ;(menu.querySelector<HTMLElement>('[aria-checked="true"]') ?? menu.querySelector('button'))?.focus()
    } catch (cause) {
      if (token !== request) return
      closeMenu()
      options.notify(options.error(cause))
    }
  }

  function onMenuKey(event: KeyboardEvent) {
    const items = [...menu.querySelectorAll('button')]
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeMenu()
      trigger.focus({ preventScroll: true })
    } else if (items.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End')) {
      event.preventDefault()
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
      items[next]?.focus()
    }
  }

  function manage(initialHosts: VpsWorkspace[]) {
    if (dialog) return
    const surface = document.createElement('dialog')
    dialog = surface
    surface.className = 'vps-workspace-dialog'
    surface.setAttribute('aria-labelledby', 'vps-dialog-title')
    surface.innerHTML = `
      <header class="vps-dialog-header">
        <h2 id="vps-dialog-title">${t('desktop.vps.manage')}</h2>
        <button class="ui-button vps-icon-button" data-vps-close type="button" aria-label="${t('common.close')}">${icon('close')}</button>
      </header>
      <div class="vps-dialog-body">
        <div class="vps-host-list" data-vps-hosts></div>
        <form class="vps-fields" data-vps-form hidden>
          <label>${t('desktop.vps.name')}<input class="ui-input" name="name" required maxlength="120" placeholder="Staging"></label>
          <label>${t('desktop.vps.host')}<input class="ui-input" name="host" required maxlength="253" placeholder="vps.example.com" spellcheck="false" autocomplete="off"></label>
          <div class="vps-login-fields">
            <label>${t('desktop.vps.user')}<input class="ui-input" name="user" required maxlength="64" placeholder="deploy" spellcheck="false" autocomplete="off"></label>
            <label>${t('desktop.vps.port')}<input class="ui-input" name="port" type="number" required min="1" max="65535" value="22"></label>
          </div>
          <label>${t('desktop.vps.path')}<input class="ui-input" name="path" required maxlength="4096" placeholder="/home/deploy/project" spellcheck="false" autocomplete="off"></label>
          <p class="vps-picker-note">${t('desktop.vps.auth')}</p>
          <div class="vps-dialog-actions">
            <button class="ui-button" data-vps-back type="button">${t('common.back')}</button>
            <button class="ui-button ui-button--primary" data-vps-save type="submit">${t('desktop.vps.add')}</button>
          </div>
        </form>
        <p class="vps-dialog-error" role="alert" hidden></p>
      </div>`
    const list = surface.querySelector<HTMLElement>('[data-vps-hosts]')!
    const form = surface.querySelector<HTMLFormElement>('[data-vps-form]')!
    const input = form.elements.namedItem('name') as HTMLInputElement
    const save = surface.querySelector<HTMLButtonElement>('[data-vps-save]')!
    const back = surface.querySelector<HTMLButtonElement>('[data-vps-back]')!
    const error = surface.querySelector<HTMLElement>('.vps-dialog-error')!
    const close = surface.querySelector<HTMLButtonElement>('[data-vps-close]')!
    let hosts = initialHosts
    let busy = false

    function setError(cause?: unknown) {
      error.hidden = cause === undefined
      error.textContent = cause === undefined ? '' : options.error(cause)
    }

    function showForm() {
      setError()
      list.hidden = true
      form.hidden = false
      input.focus()
    }

    function renderList() {
      form.hidden = true
      list.hidden = false
      list.replaceChildren()
      if (!hosts.length) {
        const note = document.createElement('p')
        note.className = 'vps-picker-note'
        note.textContent = t('desktop.vps.empty')
        list.append(note)
      }
      for (const host of hosts) {
        const entry = document.createElement('div')
        entry.className = 'vps-host-entry'
        const copy = document.createElement('div')
        const name = document.createElement('strong')
        name.textContent = host.name
        const address = document.createElement('p')
        address.textContent = `${host.user}@${host.host.includes(':') ? `[${host.host}]` : host.host}:${host.port}`
        const path = document.createElement('p')
        path.textContent = host.path
        copy.append(name, address, path)
        const remove = document.createElement('button')
        remove.type = 'button'
        remove.className = 'ui-button vps-icon-button'
        remove.innerHTML = icon('trash')
        remove.setAttribute('aria-label', t('desktop.vps.remove', { name: host.name }))
        remove.title = remove.getAttribute('aria-label')!
        remove.addEventListener('click', () => confirmRemoval(host))
        entry.append(copy, remove)
        list.append(entry)
      }
      const add = document.createElement('button')
      add.type = 'button'
      add.className = 'ui-button ui-button--primary vps-add-button'
      add.textContent = t('desktop.vps.add')
      add.addEventListener('click', showForm)
      list.append(add)
      return add
    }

    function confirmRemoval(host: VpsWorkspace) {
      setError()
      list.replaceChildren()
      const title = document.createElement('h3')
      title.textContent = t('desktop.vps.removeTitle', { name: host.name })
      const note = document.createElement('p')
      note.className = 'vps-picker-note'
      note.textContent = t('desktop.vps.removeBody')
      const actions = document.createElement('div')
      actions.className = 'vps-dialog-actions'
      const cancel = document.createElement('button')
      cancel.type = 'button'
      cancel.className = 'ui-button'
      cancel.textContent = t('common.cancel')
      cancel.addEventListener('click', () => renderList().focus())
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.className = 'ui-button ui-button--danger'
      remove.textContent = t('common.remove')
      remove.addEventListener('click', async () => {
        busy = close.disabled = remove.disabled = cancel.disabled = true
        setError()
        try {
          await options.remove(() => bridge.removeVpsWorkspace(host.id))
          hosts = hosts.filter(item => item.id !== host.id)
          renderList().focus()
          options.notify(t('desktop.vps.removed'))
        } catch (cause) {
          setError(cause)
        } finally {
          busy = close.disabled = remove.disabled = cancel.disabled = false
        }
      })
      actions.append(cancel, remove)
      list.append(title, note, actions)
      cancel.focus()
    }

    function dismiss() {
      if (busy) return
      surface.close()
      surface.remove()
      dialog = undefined
      trigger.focus({ preventScroll: true })
    }
    surface.addEventListener('cancel', event => { event.preventDefault(); dismiss() })
    surface.addEventListener('keydown', event => event.stopPropagation())
    close.addEventListener('click', dismiss)
    back.addEventListener('click', () => { setError(); renderList().focus() })
    form.addEventListener('submit', async event => {
      event.preventDefault()
      if (busy) return
      const data = new FormData(form)
      const value = (key: string) => String(data.get(key) ?? '').trim()
      busy = close.disabled = back.disabled = save.disabled = true
      const inputs = Array.from(form.querySelectorAll('input'))
      for (const field of inputs) field.readOnly = true
      save.textContent = t('desktop.vps.testing')
      save.setAttribute('aria-busy', 'true')
      setError()
      try {
        const host = await bridge.addVpsWorkspace({
          name: value('name'), host: value('host'), user: value('user'),
          port: Number(value('port')), path: value('path'),
        })
        hosts = [...hosts, host]
        form.reset()
        renderList().focus()
        options.onAdded()
        options.notify(t('desktop.vps.added'))
      } catch (cause) {
        setError(cause)
        input.focus()
      } finally {
        busy = close.disabled = back.disabled = save.disabled = false
        for (const field of inputs) field.readOnly = false
        save.textContent = t('desktop.vps.add')
        save.removeAttribute('aria-busy')
      }
    })
    document.body.append(surface)
    surface.showModal()
    if (hosts.length) renderList().focus()
    else showForm()
  }

  const click = () => void toggleMenu()
  trigger.addEventListener('click', click)
  menu.addEventListener('toggle', syncExpanded)
  menu.addEventListener('keydown', onMenuKey)
  return {
    update,
    close: closeMenu,
    dispose() {
      closeMenu()
      trigger.removeEventListener('click', click)
      menu.removeEventListener('toggle', syncExpanded)
      menu.removeEventListener('keydown', onMenuKey)
      dialog?.remove()
      dialog = undefined
    },
  }
}
