import { brandIcon, type BrandIconName } from '@fluxagent/renderer/brandIcons'
import type { ProjectSnapshot } from '@fluxagent/workbench'
import { t } from '@fluxagent/i18n'
import './workspaceDialog.css'
import './ui/controls.css'

type Project = ProjectSnapshot['projects'][number]
type WorkspaceBridge = Pick<FluxAgentDesktopBridge, 'chooseProjectFolder' | 'addProject'>

function glyph(name: BrandIconName): string {
  return brandIcon(name, { 'aria-hidden': 'true', focusable: 'false', 'stroke-width': 1.7 })
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
}

export function openWorkspaceDialog(
  bridge: WorkspaceBridge,
  getProjects: () => readonly Project[],
): Promise<Project | null> {
  const activeDialog = document.querySelector<HTMLDialogElement>('.workspace-create-dialog')
  if (activeDialog) {
    activeDialog.querySelector<HTMLInputElement>('input')?.focus()
    return Promise.resolve(null)
  }
  const returnFocus = document.activeElement as HTMLElement | null
  const dialog = document.createElement('dialog')
  dialog.className = 'workspace-create-dialog'
  dialog.setAttribute('closedby', 'closerequest')
  dialog.setAttribute('aria-labelledby', 'workspace-create-title')
  dialog.innerHTML = `
    <form class="workspace-create-form">
      <header class="workspace-create-header">
        <h2 id="workspace-create-title">${t('workspaceDialog.title')}</h2>
        <button type="button" class="workspace-create-close" aria-label="${t('workspaceDialog.close')}">${glyph('close')}</button>
      </header>
      <div class="workspace-create-body">
      <div class="workspace-create-fields">
        <div class="workspace-create-field">
          <label for="workspace-create-name">${t('workspaceDialog.name')}</label>
          <input class="ui-input" id="workspace-create-name" name="name" placeholder="${t('workspaceDialog.namePlaceholder')}" maxlength="120" autocomplete="off" required autofocus>
        </div>
        <div class="workspace-create-field">
          <span id="workspace-create-folder-label">${t('workspaceDialog.folder')}</span>
          <button type="button" class="workspace-create-folder" aria-labelledby="workspace-create-folder-label workspace-create-folder-action">
            <span class="workspace-create-folder-icon">${glyph('folder')}</span>
            <span class="workspace-create-folder-copy">
              <strong id="workspace-create-folder-action">${t('workspaceDialog.chooseFolder')}</strong>
              <span class="workspace-create-folder-path">${t('workspaceDialog.folderDescription')}</span>
            </span>
            <span class="workspace-create-folder-change">${t('workspaceDialog.choose')}</span>
          </button>
        </div>
      </div>
      <p class="workspace-create-error" id="workspace-create-error" role="alert" tabindex="-1" hidden></p>
      </div>
      <div class="workspace-create-discard" hidden>
        <strong id="workspace-create-discard-title">${t('workspaceDialog.discardTitle')}</strong>
        <p id="workspace-create-discard-description">${t('workspaceDialog.discardDescription')}</p>
      </div>
      <footer class="workspace-create-footer">
        <span class="workspace-create-status" role="status" aria-live="polite"></span>
        <div class="workspace-create-actions">
          <button type="button" class="ui-button workspace-create-cancel">${t('workspaceDialog.cancel')}</button>
          <button type="submit" class="ui-button ui-button--primary workspace-create-submit" disabled>${t('workspaceDialog.add')}</button>
        </div>
        <div class="workspace-create-discard-actions" hidden>
          <button type="button" class="ui-button workspace-create-keep">${t('workspaceDialog.keepEditing')}</button>
          <button type="button" class="ui-button ui-button--danger workspace-create-discard-confirm">${t('workspaceDialog.discard')}</button>
        </div>
      </footer>
    </form>`
  const form = dialog.querySelector<HTMLFormElement>('form')!
  const nameInput = dialog.querySelector<HTMLInputElement>('input')!
  const folderButton = dialog.querySelector<HTMLButtonElement>('.workspace-create-folder')!
  const folderName = dialog.querySelector<HTMLElement>('#workspace-create-folder-action')!
  const folderPath = dialog.querySelector<HTMLElement>('.workspace-create-folder-path')!
  const folderChange = dialog.querySelector<HTMLElement>('.workspace-create-folder-change')!
  const closeButton = dialog.querySelector<HTMLButtonElement>('.workspace-create-close')!
  const cancelButton = dialog.querySelector<HTMLButtonElement>('.workspace-create-cancel')!
  const submitButton = dialog.querySelector<HTMLButtonElement>('.workspace-create-submit')!
  const status = dialog.querySelector<HTMLElement>('.workspace-create-status')!
  const error = dialog.querySelector<HTMLElement>('.workspace-create-error')!
  const body = dialog.querySelector<HTMLElement>('.workspace-create-body')!
  const discardNotice = dialog.querySelector<HTMLElement>('.workspace-create-discard')!
  const actions = dialog.querySelector<HTMLElement>('.workspace-create-actions')!
  const discardActions = dialog.querySelector<HTMLElement>('.workspace-create-discard-actions')!
  const keepButton = dialog.querySelector<HTMLButtonElement>('.workspace-create-keep')!
  const discardButton = dialog.querySelector<HTMLButtonElement>('.workspace-create-discard-confirm')!
  let selection: Awaited<ReturnType<WorkspaceBridge['chooseProjectFolder']>> = null
  let suggestedName = ''
  let busy: 'choosing' | 'creating' | null = null
  let closed = false
  let confirmingDiscard = false
  let slowTimer: ReturnType<typeof setTimeout> | undefined

  const existingProject = () => selection && getProjects().find(project => {
    const normalize = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '')
    const selected = normalize(selection!.path)
    const existing = normalize(project.path)
    return /^[a-z]:\//i.test(selected) ? existing.toLowerCase() === selected.toLowerCase() : existing === selected
  })
  function update() {
    const existing = existingProject()
    nameInput.disabled = busy !== null
    nameInput.readOnly = Boolean(existing)
    folderButton.disabled = busy !== null
    closeButton.disabled = cancelButton.disabled = busy !== null
    submitButton.disabled = busy !== null || !selection || !nameInput.value.trim()
    submitButton.textContent = busy === 'creating' ? t('workspaceDialog.adding') : existing ? t('workspaceDialog.openWorkspace') : t('workspaceDialog.add')
    form.setAttribute('aria-busy', String(busy !== null))
    status.textContent = busy === 'choosing' ? t('workspaceDialog.choosingFolder')
      : busy === 'creating' ? t('workspaceDialog.saving')
        : existing ? t('workspaceDialog.alreadyAdded') : selection ? t('workspaceDialog.ready') : ''
    status.classList.toggle('is-busy', busy !== null)
    if (selection) {
      folderButton.classList.add('has-folder')
      folderName.textContent = selection.name
      folderPath.textContent = selection.path
      folderPath.title = selection.path
      folderChange.textContent = t('workspaceDialog.change')
      folderButton.setAttribute('aria-label', t('workspaceDialog.changeFolder', { path: selection.path }))
      folderButton.removeAttribute('aria-labelledby')
    }
  }
  function showError(cause: unknown) {
    error.textContent = errorMessage(cause)
    error.hidden = false
    dialog.setAttribute('aria-describedby', error.id)
  }
  function clearError() {
    error.textContent = ''
    error.hidden = true
    dialog.removeAttribute('aria-describedby')
  }

  return new Promise(resolve => {
    function finish(project: Project | null) {
      if (closed) return
      closed = true
      clearTimeout(slowTimer)
      dialog.close()
      dialog.remove()
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true })
      resolve(project)
    }
    function showDiscardConfirmation(show: boolean) {
      confirmingDiscard = show
      body.hidden = actions.hidden = show
      discardNotice.hidden = discardActions.hidden = !show
      status.hidden = show
      dialog.setAttribute('aria-labelledby', show ? 'workspace-create-discard-title' : 'workspace-create-title')
      if (show) dialog.setAttribute('aria-describedby', 'workspace-create-discard-description')
      else if (!error.hidden) dialog.setAttribute('aria-describedby', error.id)
      else dialog.removeAttribute('aria-describedby')
      const focusTarget = show ? keepButton : nameInput
      focusTarget.focus({ preventScroll: true })
    }
    const cancel = () => {
      if (busy) return
      if (confirmingDiscard) { showDiscardConfirmation(false); return }
      if (nameInput.value.trim() || selection) { showDiscardConfirmation(true); return }
      finish(null)
    }
    closeButton.addEventListener('click', cancel)
    cancelButton.addEventListener('click', cancel)
    keepButton.addEventListener('click', () => showDiscardConfirmation(false))
    discardButton.addEventListener('click', () => finish(null))
    dialog.addEventListener('cancel', event => { event.preventDefault(); cancel() })
    dialog.addEventListener('keydown', event => { event.stopPropagation() })
    nameInput.addEventListener('input', () => { clearError(); update() })
    folderButton.addEventListener('click', async () => {
      if (busy) return
      busy = 'choosing'
      clearError()
      update()
      try {
        const folder = await bridge.chooseProjectFolder()
        if (closed || !folder) return
        selection = folder
        const existing = existingProject()
        if (existing || !nameInput.value.trim() || nameInput.value === suggestedName) {
          nameInput.value = (existing?.name || folder.name).slice(0, 120)
        }
        suggestedName = (existing?.name || folder.name).slice(0, 120)
      } catch (cause) {
        if (!closed) showError(cause)
      } finally {
        busy = null
        if (!closed) { update(); folderButton.focus() }
      }
    })
    form.addEventListener('submit', async event => {
      event.preventDefault()
      if (busy || confirmingDiscard || !selection || !nameInput.value.trim()) return
      const existing = existingProject()
      if (existing) { finish(existing); return }
      busy = 'creating'
      clearError()
      update()
      slowTimer = setTimeout(() => { status.textContent = t('workspaceDialog.savingWait') }, 4_000)
      try {
        const projects = await bridge.addProject({ path: selection.path, name: nameInput.value.trim() })
        const project = projects.projects.find(project => project.path === selection!.path)
        if (!project) throw new Error(t('workspaceDialog.createdNotFound'))
        finish(project)
      } catch (cause) {
        clearTimeout(slowTimer)
        busy = null
        update()
        showError(cause)
        error.focus()
      }
    })
    document.body.append(dialog)
    dialog.showModal()
  })
}
