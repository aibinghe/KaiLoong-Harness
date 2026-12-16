import './workbenchDialog.css'
import { t } from '@fluxagent/i18n'

export interface WorkbenchDialogOptions {
  title: string
  message: string
  confirmLabel: string
  inputValue?: string
  danger?: boolean
}

export function createWorkbenchDialog(host: HTMLElement) {
  let sequence = 0
  let active: { focus(): void; close(): void } | undefined

  function open(options: WorkbenchDialogOptions): Promise<string | boolean | null> {
    if (active) { active.focus(); return Promise.resolve(null) }
    return new Promise(resolve => {
      const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const modal = document.createElement('dialog')
      modal.className = 'workbench-dialog-overlay'
      const titleId = `workbench-dialog-title-${++sequence}`
      modal.setAttribute('aria-labelledby', titleId)
      modal.setAttribute('aria-describedby', `${titleId}-description`)
      if (options.danger) modal.setAttribute('role', 'alertdialog')
      const panel = document.createElement('section')
      panel.className = 'workbench-dialog'
      const title = document.createElement('h3')
      title.id = titleId
      const message = document.createElement('p')
      message.id = `${titleId}-description`
      panel.append(title, message)
      let input: HTMLInputElement | undefined
      if (options.inputValue !== undefined) {
        input = document.createElement('input')
        input.className = 'ui-input'
        input.value = options.inputValue
        input.maxLength = 80
        input.setAttribute('aria-label', options.title)
        input.setAttribute('aria-describedby', message.id)
        panel.append(input)
      }
      const actions = document.createElement('footer')
      const cancel = document.createElement('button')
      cancel.type = 'button'
      cancel.className = 'ui-button dialog-secondary'
      const confirm = document.createElement('button')
      confirm.type = 'button'
      actions.append(cancel, confirm)
      panel.append(actions)
      modal.append(panel)
      host.append(modal)
      let settled = false
      let discarding = false
      const focus = () => (discarding ? cancel : input || (options.danger ? cancel : confirm)).focus()
      const render = () => {
        title.textContent = discarding ? t('dialog.unsavedTitle') : options.title
        message.textContent = discarding ? t('dialog.unsavedDescription') : options.message
        cancel.textContent = discarding ? t('dialog.keepEditing') : t('common.cancel')
        confirm.textContent = discarding ? t('dialog.discardChanges') : options.confirmLabel
        confirm.className = discarding || options.danger ? 'ui-button dialog-primary danger' : 'ui-button dialog-primary'
        confirm.disabled = !discarding && Boolean(input && !input.value.trim())
        if (input) input.hidden = discarding
      }
      const finish = (value: string | boolean | null) => {
        if (settled) return
        settled = true
        active = undefined
        modal.close()
        modal.remove()
        if (previousFocus?.isConnected) previousFocus.focus()
        resolve(value)
      }
      const requestCancel = () => {
        if (input && input.value !== options.inputValue && !discarding) {
          discarding = true
          render()
          focus()
        } else if (discarding) {
          discarding = false
          render()
          focus()
        } else finish(null)
      }
      cancel.addEventListener('click', requestCancel)
      confirm.addEventListener('click', () => finish(discarding ? null : input ? input.value.trim() : true))
      input?.addEventListener('input', render)
      input?.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.isComposing) return
        event.preventDefault()
        event.stopPropagation()
        if (!confirm.disabled) finish(input!.value.trim())
      })
      // Native modal focus containment makes the workbench inert. Backdrop clicks
      // deliberately do nothing; explicit dismissal protects partially edited names.
      modal.addEventListener('cancel', event => { event.preventDefault(); requestCancel() })
      modal.addEventListener('keydown', event => event.stopPropagation())
      active = { focus, close: () => finish(null) }
      render()
      modal.showModal()
      focus()
      input?.select()
    })
  }

  return { open, dispose() { active?.close() } }
}
