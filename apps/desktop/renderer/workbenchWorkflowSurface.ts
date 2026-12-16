import type { RenderLifetime } from '@fluxagent/renderer'
import type { WorkbenchSnapshot, WorkflowSurfaceSpec } from '@fluxagent/workbench'
import { formatNumber, t } from '@fluxagent/i18n'
import { icon } from './workbenchIcons'

export interface WorkbenchWorkflowSurfaceOptions {
  bridge: FluxAgentDesktopBridge | undefined
  lifetime: RenderLifetime
  appendTranscriptElement(element: HTMLElement): void
  setConversationMode(active: boolean): void
  scrollTranscript(force?: boolean): void
  resolveRequest(requestId: string, response: string, card: HTMLElement): Promise<void>
}

export function createWorkbenchWorkflowSurface(options: WorkbenchWorkflowSurfaceOptions) {
  const { bridge, lifetime, appendTranscriptElement, setConversationMode, scrollTranscript, resolveRequest } = options
  let workflowSurface: HTMLElement | null = null
  let workflowSurfaceRequestId = ''
  let workflowSurfaceReturnFocus: HTMLElement | null = null

  function closeWorkflowSurface(requestId?: string) {
    if (!workflowSurface || requestId && requestId !== workflowSurfaceRequestId) return
    const surface = workflowSurface
    const returnFocus = workflowSurfaceReturnFocus
    workflowSurface = null
    workflowSurfaceRequestId = ''
    workflowSurfaceReturnFocus = null
    surface.classList.remove('visible')
    lifetime.timeout(() => {
      surface.remove()
      returnFocus?.focus({ preventScroll: true })
    }, 240)
  }

  function syncPendingWorkflowRequest(snapshot: WorkbenchSnapshot) {
    const workflowRequest = snapshot.runtime.pendingRequests.find(request => request.ui)
    if (workflowRequest?.ui && (
      workflowSurfaceRequestId !== workflowRequest.id
      || workflowSurface?.dataset.stage !== workflowRequest.ui.stage
    )) {
      showWorkflowSurface({ requestId: workflowRequest.id, question: workflowRequest.question, ui: workflowRequest.ui })
    } else if (!workflowRequest && workflowSurface) {
      closeWorkflowSurface()
    }
  }

  function showWorkflowSurface(event: {
    requestId?: string
    question: string
    ui: WorkflowSurfaceSpec
  }) {
    if (!bridge || !event.requestId) return
    closeWorkflowSurface()
    const ui = event.ui
    const overlay = document.createElement('div')
    overlay.className = 'workflow-surface-inline'
    overlay.dataset.workflow = ui.workflow
    overlay.dataset.stage = ui.stage
    overlay.dataset.renderer = ui.renderer
    overlay.setAttribute('aria-label', ui.title)
    const surface = document.createElement('section')
    surface.className = 'workflow-surface'
    surface.dataset.renderer = ui.renderer
    const header = document.createElement('header')
    header.className = 'workflow-surface-header'
    const title = document.createElement('h2')
    title.textContent = ui.title
    const detail = document.createElement('p')
    detail.textContent = ui.detail || event.question
    detail.id = `workflow-surface-detail-${event.requestId}`
    overlay.setAttribute('aria-describedby', detail.id)
    const close = document.createElement('button')
    close.className = 'workflow-surface-close'
    close.type = 'button'
    close.setAttribute('aria-label', t('workbench.workflow.close'))
    close.innerHTML = icon('close')
    close.addEventListener('click', () => void resolveRequest(event.requestId || '', 'cancelled', overlay))
    header.append(title, detail, close)
    surface.append(header)

    const directions = ui.directions || []
    if (directions.length > 0) {
      const grid = document.createElement('div')
      grid.className = 'workflow-surface-gallery'
      for (const [index, direction] of directions.entries()) {
        const card = document.createElement('article')
        card.className = 'workflow-surface-card'
        card.style.setProperty('--workflow-index', String(index))
        const visual = document.createElement('div')
        visual.className = 'workflow-surface-card-visual'
        const image = document.createElement('img')
        image.alt = t('workbench.workflow.previewAlt', { id: direction.id, name: direction.name })
        image.loading = 'lazy'
        const placeholder = document.createElement('span')
        placeholder.className = 'workflow-surface-card-placeholder'
        placeholder.textContent = direction.id
        visual.append(placeholder, image)
        if (direction.screenshotPath) {
          void bridge.previewImageAttachment(direction.screenshotPath, 'thumbnail').then(preview => {
            image.src = preview.dataUrl
            image.classList.add('loaded')
            placeholder.remove()
          }).catch(() => {
            placeholder.textContent = t('workbench.workflow.previewUnavailable')
          })
        }
        const copy = document.createElement('div')
        copy.className = 'workflow-surface-card-copy'
        const eyebrow = document.createElement('span')
        eyebrow.className = 'workflow-surface-card-id'
        eyebrow.textContent = direction.id
        const name = document.createElement('h3')
        name.textContent = direction.name
        const thesis = document.createElement('p')
        thesis.textContent = direction.thesis
        copy.append(eyebrow, name, thesis)
        if (direction.tags?.length) {
          const tags = document.createElement('div')
          tags.className = 'workflow-surface-tags'
          for (const tag of direction.tags.slice(0, 4)) {
            const tagElement = document.createElement('span')
            tagElement.textContent = tag
            tags.append(tagElement)
          }
          copy.append(tags)
        }
        const choose = document.createElement('button')
        choose.className = 'workflow-surface-select'
        choose.type = 'button'
        choose.replaceChildren(Object.assign(document.createElement('span'), { textContent: t('workbench.workflow.choose', { id: direction.id }) }))
        choose.insertAdjacentHTML('beforeend', icon('chevron'))
        choose.addEventListener('click', () => void resolveRequest(event.requestId || '', direction.id, overlay))
        card.append(visual, copy, choose)
        grid.append(card)
      }
      surface.append(grid)
    } else {
      const choices = ui.choices || []
      const choiceGrid = document.createElement('div')
      choiceGrid.className = 'workflow-surface-choices'
      for (const [index, choice] of choices.entries()) {
        const button = document.createElement('button')
        button.className = 'workflow-surface-choice'
        button.type = 'button'
        button.style.setProperty('--workflow-index', String(index))
        const sequence = document.createElement('span')
        sequence.className = 'workflow-surface-choice-index'
        sequence.textContent = String(index + 1).padStart(2, '0')
        const copy = document.createElement('span')
        copy.className = 'workflow-surface-choice-copy'
        const label = document.createElement('strong')
        label.textContent = choice.label
        copy.append(label)
        if (choice.detail) {
          const choiceDetail = document.createElement('span')
          choiceDetail.textContent = choice.detail
          copy.append(choiceDetail)
        }
        const arrow = document.createElement('span')
        arrow.className = 'workflow-surface-choice-arrow'
        arrow.innerHTML = icon('chevron')
        const countMarker = document.createElement('span')
        countMarker.className = 'workflow-surface-count-marker'
        countMarker.setAttribute('aria-hidden', 'true')
        button.append(sequence, copy, countMarker, arrow)
        button.addEventListener('click', () => void resolveRequest(event.requestId || '', choice.id, overlay))
        choiceGrid.append(button)
      }
      surface.append(choiceGrid)
      const countInput = ui.input || (ui.renderer === 'count' || ui.stage.toLowerCase().includes('count')
        ? { type: 'number' as const, min: 1, max: 20, placeholder: '1–20', label: t('workbench.workflow.countLabel') }
        : undefined)
      if (countInput?.type === 'number') {
        const custom = document.createElement('div')
        custom.className = 'workflow-surface-custom-count'
        const customLabel = document.createElement('label')
        customLabel.textContent = countInput.label || t('workbench.workflow.customCount')
        const field = document.createElement('span')
        field.className = 'workflow-surface-count-field'
        const input = document.createElement('input')
        input.type = countInput.type
        if (typeof countInput.min === 'number') input.min = String(countInput.min)
        if (typeof countInput.max === 'number') input.max = String(countInput.max)
        input.placeholder = countInput.placeholder || ''
        input.setAttribute('aria-label', countInput.label || t('workbench.workflow.customCount'))
        const suffix = document.createElement('span')
        suffix.textContent = t('workbench.workflow.directionCount')
        field.append(input, suffix)
        const submit = document.createElement('button')
        submit.className = 'workflow-surface-select'
        submit.type = 'button'
        submit.innerHTML = `<span>${t('workbench.workflow.continue')}</span>${icon('chevron')}`
        const error = document.createElement('span')
        error.className = 'workflow-surface-input-error'
        error.id = `workflow-surface-count-error-${event.requestId}`
        input.setAttribute('aria-describedby', error.id)
        const submitCount = () => {
          const min = typeof countInput.min === 'number' ? countInput.min : 1
          const max = typeof countInput.max === 'number' ? countInput.max : 20
          const count = Number.parseInt(input.value, 10)
          if (!Number.isInteger(count) || count < min || count > max) {
            error.textContent = t('workbench.workflow.countError', { min: formatNumber(min), max: formatNumber(max) })
            input.setAttribute('aria-invalid', 'true')
            return
          }
          error.textContent = ''
          input.removeAttribute('aria-invalid')
          void resolveRequest(event.requestId || '', String(count), overlay)
        }
        submit.addEventListener('click', submitCount)
        input.addEventListener('input', () => {
          error.textContent = ''
          input.removeAttribute('aria-invalid')
        })
        input.addEventListener('keydown', keyEvent => {
          if (keyEvent.key !== 'Enter') return
          keyEvent.preventDefault()
          submitCount()
        })
        custom.append(customLabel, field, submit, error)
        surface.append(custom)
      } else if (countInput?.type === 'text') {
        const custom = document.createElement('div')
        custom.className = 'workflow-surface-custom-text'
        const customLabel = document.createElement('label')
        customLabel.textContent = countInput.label || t('workbench.workflow.additionalDetails')
        const input = document.createElement('textarea')
        input.maxLength = 4_000
        input.rows = 4
        input.placeholder = countInput.placeholder || ''
        input.setAttribute('aria-label', countInput.label || t('workbench.workflow.additionalDetails'))
        const submit = document.createElement('button')
        submit.className = 'workflow-surface-select'
        submit.type = 'button'
        submit.innerHTML = `<span>${t('workbench.workflow.continue')}</span>${icon('chevron')}`
        const error = document.createElement('span')
        error.className = 'workflow-surface-input-error'
        error.id = `workflow-surface-text-error-${event.requestId}`
        input.setAttribute('aria-describedby', error.id)
        const submitText = () => {
          const value = input.value.trim()
          if (!value) {
            error.textContent = t('workbench.workflow.inputRequired')
            input.setAttribute('aria-invalid', 'true')
            return
          }
          error.textContent = ''
          input.removeAttribute('aria-invalid')
          void resolveRequest(event.requestId || '', value, overlay)
        }
        submit.addEventListener('click', submitText)
        input.addEventListener('input', () => {
          error.textContent = ''
          input.removeAttribute('aria-invalid')
        })
        input.addEventListener('keydown', keyEvent => {
          if (keyEvent.key !== 'Enter' || (!keyEvent.metaKey && !keyEvent.ctrlKey)) return
          keyEvent.preventDefault()
          submitText()
        })
        custom.append(customLabel, input, submit, error)
        surface.append(custom)
      }
    }
    overlay.append(surface)
    appendTranscriptElement(overlay)
    setConversationMode(true)
    workflowSurfaceReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    workflowSurface = overlay
    workflowSurfaceRequestId = event.requestId
    lifetime.frame(() => overlay.classList.add('visible'))
    const firstControl = surface.querySelector<HTMLElement>('.workflow-surface-choice, .workflow-surface-select, input, .workflow-surface-close')
    firstControl?.focus({ preventScroll: true })
    scrollTranscript()
  }

  return {
    closeWorkflowSurface,
    showWorkflowSurface,
    syncPendingWorkflowRequest,
    get surface() { return workflowSurface },
    get requestId() { return workflowSurfaceRequestId },
  }
}

export type WorkbenchWorkflowSurfaceController = ReturnType<typeof createWorkbenchWorkflowSurface>
