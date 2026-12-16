import type { TranscriptIndex } from '@fluxagent/presentation'
import type { AgentTurn, WorkbenchSnapshot } from '@fluxagent/workbench'
import { disposeRichContent } from '@fluxagent/renderer/richContent'
import { formatNumber, getLocale, t } from '@fluxagent/i18n'
import { projectHistoryRewrite, type HistoryRewriteProjection } from '../historyRewrite'
import { conversationRenderSignature } from './conversationRendering'
import { SingleFlightGuard } from './interactionConcurrency'
import type { TaskFlowProjectionState } from './taskFlowProjection'
import type { TranscriptViewport, TranscriptViewportAnchor } from './transcriptViewport'
import type { WorkbenchDialogOptions } from './workbenchDialog'
import { icon } from './workbenchIcons'

export interface WorkbenchHistoryRewriteOptions {
  app: HTMLDivElement
  bridge: FluxAgentDesktopBridge | undefined
  transcript: HTMLElement
  transcriptIndex: TranscriptIndex
  transcriptViewport: TranscriptViewport
  openWorkbenchDialog(options: WorkbenchDialogOptions): Promise<boolean | string | null>
  showToast(message: string): void
  errorMessage(error: unknown): string
  getCurrentSnapshot(): WorkbenchSnapshot | null
  getTaskFlowProjection(): TaskFlowProjectionState | null
  createMessageElement(turn: AgentTurn, includeActions?: boolean, includeUsage?: boolean): HTMLElement | null
  appendOptimisticUserElement(element: HTMLElement): void
  removeOptimisticUserElement(element: HTMLElement | null): void
  setConversationMode(active: boolean): void
  beginRequestStatusAttempt(): void
  prepareForHistoryRewrite(retainedTurns: AgentTurn[]): void
  renderTurns(): void
  resetRenderedTranscriptVersion(version?: number): void
  updateRunButton(snapshot: WorkbenchSnapshot): void
  applySnapshot(snapshot: WorkbenchSnapshot, renderConversation?: boolean): void
  scheduleSnapshotRefresh(delay?: number): void
}

export function createWorkbenchHistoryRewrite(options: WorkbenchHistoryRewriteOptions) {
  const {
    app,
    bridge,
    transcript,
    transcriptIndex,
    transcriptViewport,
    openWorkbenchDialog,
    showToast,
    errorMessage,
    getCurrentSnapshot,
    getTaskFlowProjection,
    createMessageElement,
    appendOptimisticUserElement,
    removeOptimisticUserElement,
    setConversationMode,
    beginRequestStatusAttempt,
    prepareForHistoryRewrite,
    renderTurns,
    resetRenderedTranscriptVersion,
    updateRunButton,
    applySnapshot,
    scheduleSnapshotRefresh,
  } = options

  const liveTurnCache = transcriptIndex.turns
  let editingTurnId = ''
  let cancelMessageEditor: (() => void) | null = null
  let pendingConversationRender = false
  let resendingTurnId = ''
  let historyRewriteRevision = 0
  let historyRewriteOptimisticTurn: AgentTurn | null = null
  let closeHistoryRewriteModal: (() => void) | null = null

  function clearHistoryRewriteOptimisticTurn() {
    removeOptimisticUserElement(transcript.querySelector<HTMLElement>('[data-history-rewrite-optimistic="true"]'))
    historyRewriteOptimisticTurn = null
  }

  function mountHistoryRewriteOptimisticTurn(): HTMLElement | null {
    const turn = historyRewriteOptimisticTurn
    if (!turn) return null
    const existing = transcript.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(turn.id)}"][data-history-rewrite-optimistic="true"]`)
    if (existing) return existing
    const element = createMessageElement(turn, true, false)
    if (!element) return null
    element.classList.add('optimistic-user-turn')
    element.dataset.historyRewriteOptimistic = 'true'
    appendOptimisticUserElement(element)
    setConversationMode(true)
    return element
  }

  function reconcileHistoryRewriteUserTurn(turn: AgentTurn): HTMLElement | null {
    historyRewriteOptimisticTurn = turn
    const taskFlowProjection = getTaskFlowProjection()
    const committed = taskFlowProjection?.order.some(id => {
      const node = taskFlowProjection?.nodes[id]
      return node?.kind === 'input' && node.turnId === turn.id
    })
    if (committed) {
      clearHistoryRewriteOptimisticTurn()
      return transcript.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(turn.id)}"]`)
    }
    const existing = transcript.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(turn.id)}"][data-history-rewrite-optimistic="true"]`)
    if (!existing) return mountHistoryRewriteOptimisticTurn()
    const replacement = createMessageElement(turn)
    if (!replacement) return existing
    replacement.classList.add('optimistic-user-turn')
    replacement.dataset.historyRewriteOptimistic = 'true'
    existing.replaceWith(replacement)
    return replacement
  }

  function reconcileHistoryRewriteProjection() {
    const turn = historyRewriteOptimisticTurn
    const taskFlowProjection = getTaskFlowProjection()
    if (!turn || !taskFlowProjection) return
    const committed = taskFlowProjection.order.some(id => {
      const node = taskFlowProjection?.nodes[id]
      return node?.kind === 'input' && node.turnId === turn.id
    })
    if (!committed) {
      mountHistoryRewriteOptimisticTurn()
      return
    }
    clearHistoryRewriteOptimisticTurn()
  }

  function startEditingTurn(turn: AgentTurn, row: HTMLElement) {
    if (resendingTurnId) return
    if (!bridge) return showToast(t('workbench.message.desktopUnavailable'))
    const currentSnapshot = getCurrentSnapshot()
    if (currentSnapshot?.persistence.status === 'degraded') return showToast(t('workbench.message.saveUnavailable'))
    if (editingTurnId === turn.id) return
    cancelMessageEditor?.()
    const editedTurnAnchor = transcriptViewport.captureTurn(turn.id)
    transcriptViewport.hold()
    const viewportAnchor = transcriptViewport.capture()
    editingTurnId = turn.id
    row.classList.add('editing')
    const editor = document.createElement('div')
    editor.className = 'message-editor'
    const input = document.createElement('textarea')
    input.value = turn.content
    input.rows = 3
    input.setAttribute('aria-label', t('workbench.message.edit'))
    const footer = document.createElement('div')
    footer.className = 'message-editor-actions'
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.className = 'message-editor-cancel'
    cancel.textContent = t('common.cancel')
    const send = document.createElement('button')
    send.type = 'button'
    send.className = 'message-editor-send'
    send.title = t('workbench.message.resend')
    send.setAttribute('aria-label', t('workbench.message.resendEdited'))
    send.innerHTML = icon('arrow')
    footer.append(cancel, send)
    editor.append(input, footer)
    disposeRichContent(row)
    row.replaceChildren(editor)
    if (viewportAnchor) transcriptViewport.restore(viewportAnchor)

    const resendGuard = new SingleFlightGuard()
    const restore = () => {
      if (resendGuard.active) return
      const viewportAnchor = transcriptViewport.capture()
      editingTurnId = ''
      cancelMessageEditor = null
      const restoredTurn = liveTurnCache.get(turn.id) || turn
      const replacement = createMessageElement(restoredTurn)
      if (replacement) {
        replacement.dataset.inputSignature = conversationRenderSignature([restoredTurn])
        disposeRichContent(row)
        row.replaceWith(replacement)
      }
      if (pendingConversationRender && getCurrentSnapshot()) {
        pendingConversationRender = false
        renderTurns()
        resetRenderedTranscriptVersion(transcriptIndex.version)
      }
      if (viewportAnchor) transcriptViewport.restore(viewportAnchor)
    }
    cancelMessageEditor = restore
    const resend = async () => {
      const text = input.value.trim()
      if (!text) return showToast(t('workbench.message.empty'))
      const snapshotTurns = Array.from(liveTurnCache.values())
      const rewrite = projectHistoryRewrite(snapshotTurns, turn.id, text)
      if (!rewrite) return showToast(t('workbench.message.notFound'))
      const release = resendGuard.tryAcquire()
      if (!release) return
      const conversationId = getCurrentSnapshot()?.conversation.id || ''
      send.disabled = true
      cancel.disabled = true
      input.readOnly = true
      try {
        let rewindFiles = false
        if (rewrite.abandonedChangedPaths.length > 0) {
          const decision = await confirmHistoryRewriteWithFiles(rewrite)
          if (!decision.confirmed) return
          rewindFiles = decision.rewindFiles
        } else if (rewrite.abandonedToolCount > 0) {
          const confirmed = await openWorkbenchDialog({
            title: t('workbench.message.restartTitle'),
            message: t('workbench.message.restartWarning', { files: '' }),
            confirmLabel: t('workbench.message.editAndResend'),
          })
          if (confirmed !== true) return
        }
        await submitHistoryRewrite(rewrite, editedTurnAnchor, rewindFiles ? { rewindFiles: true } : undefined)
      } catch (error) {
        if (getCurrentSnapshot()?.conversation.id === conversationId) showToast(errorMessage(error))
      } finally {
        release()
        if (input.isConnected) {
          input.readOnly = false
          send.disabled = false
          cancel.disabled = false
          input.focus({ preventScroll: true })
        }
      }
    }
    cancel.addEventListener('click', restore)
    send.addEventListener('click', () => void resend())
    input.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault()
        restore()
      } else if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault()
        void resend()
      }
    })
    input.focus({ preventScroll: true })
    input.setSelectionRange(input.value.length, input.value.length)
  }

  function confirmHistoryRewriteWithFiles(
    rewrite: HistoryRewriteProjection,
  ): Promise<{ confirmed: boolean; rewindFiles: boolean }> {
    closeHistoryRewriteModal?.()
    return new Promise(resolve => {
      const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const modal = document.createElement('dialog')
      modal.className = 'workbench-dialog-overlay'
      const titleId = `history-rewrite-dialog-${++historyRewriteRevision}`
      modal.setAttribute('aria-labelledby', titleId)
      modal.setAttribute('aria-describedby', `${titleId}-description`)

      const panel = document.createElement('section')
      panel.className = 'workbench-dialog history-rewrite-dialog'
      const heading = document.createElement('h3')
      heading.id = titleId
      heading.textContent = t('workbench.message.restartTitle')

      const changedFiles = t('workbench.message.restartChangedFiles', {
        count: formatNumber(rewrite.abandonedChangedPaths.length),
      })
      const description = document.createElement('p')
      description.id = `${titleId}-description`
      description.textContent = t('workbench.message.restartWarning', { files: changedFiles })

      const toggleLabel = document.createElement('label')
      toggleLabel.className = 'history-rewrite-rewind-option'
      const checkbox = document.createElement('input')
      checkbox.type = 'checkbox'
      checkbox.className = 'history-rewrite-rewind-checkbox'
      checkbox.checked = true
      const toggleText = document.createElement('span')
      const countText = formatNumber(rewrite.abandonedChangedPaths.length)
      toggleText.textContent = getLocale() === 'zh-CN'
        ? `同时将此消息后修改的 ${countText} 个工作区文件恢复到之前的状态`
        : `Also restore ${countText} workspace file(s) modified after this message`
      toggleLabel.append(checkbox, toggleText)

      const fileList = document.createElement('div')
      fileList.className = 'history-rewrite-file-list'
      for (const path of rewrite.abandonedChangedPaths.slice(0, 4)) {
        const chip = document.createElement('code')
        chip.textContent = path
        fileList.append(chip)
      }
      if (rewrite.abandonedChangedPaths.length > 4) {
        const more = document.createElement('small')
        const extra = formatNumber(rewrite.abandonedChangedPaths.length - 4)
        more.textContent = getLocale() === 'zh-CN' ? `+${extra} 个文件` : `+${extra} more`
        fileList.append(more)
      }

      const actions = document.createElement('footer')
      const cancelBtn = document.createElement('button')
      cancelBtn.type = 'button'
      cancelBtn.className = 'ui-button dialog-secondary'
      cancelBtn.textContent = t('common.cancel')
      const confirmBtn = document.createElement('button')
      confirmBtn.type = 'button'
      confirmBtn.className = 'ui-button dialog-primary'
      confirmBtn.textContent = t('workbench.message.editAndResend')
      actions.append(cancelBtn, confirmBtn)

      panel.append(heading, description, toggleLabel, fileList, actions)
      modal.append(panel)
      app.append(modal)

      let settled = false
      const finish = (confirmed: boolean) => {
        if (settled) return
        settled = true
        closeHistoryRewriteModal = null
        modal.close()
        modal.remove()
        if (previousFocus?.isConnected) previousFocus.focus()
        resolve({ confirmed, rewindFiles: confirmed ? checkbox.checked : false })
      }
      closeHistoryRewriteModal = () => finish(false)
      cancelBtn.addEventListener('click', () => finish(false))
      confirmBtn.addEventListener('click', () => finish(true))
      modal.addEventListener('cancel', event => {
        event.preventDefault()
        finish(false)
      })
      modal.addEventListener('keydown', event => event.stopPropagation())
      modal.showModal()
      confirmBtn.focus()
    })
  }

  async function submitHistoryRewrite(
    rewrite: HistoryRewriteProjection,
    editedTurnAnchor: TranscriptViewportAnchor | null = null,
    options?: { rewindFiles?: boolean },
  ) {
    const currentSnapshot = getCurrentSnapshot()
    if (!bridge || !currentSnapshot) return
    const conversationId = currentSnapshot.conversation.id
    const revision = ++historyRewriteRevision
    const turnId = rewrite.optimisticTurn.id
    const viewportAnchor = transcriptViewport.captureTurn(turnId) || editedTurnAnchor
    const ownsOperation = () => historyRewriteRevision === revision && getCurrentSnapshot()?.conversation.id === conversationId
    editingTurnId = ''
    cancelMessageEditor = null
    pendingConversationRender = false
    resetRenderedTranscriptVersion(-1)
    resendingTurnId = turnId
    updateRunButton(currentSnapshot)
    clearHistoryRewriteOptimisticTurn()
    historyRewriteOptimisticTurn = rewrite.optimisticTurn
    beginRequestStatusAttempt()
    prepareForHistoryRewrite(rewrite.retainedTurns)
    mountHistoryRewriteOptimisticTurn()
    transcriptViewport.holdTurn(turnId, viewportAnchor)
    try {
      await bridge.resendFromTurn(turnId, rewrite.optimisticTurn.content, options?.rewindFiles ? { rewindFiles: true } : undefined)
    } catch (error) {
      if (ownsOperation()) {
        clearHistoryRewriteOptimisticTurn()
        transcriptViewport.hold()
      }
      throw error
    } finally {
      // ACK和快照可以互相超前；迟到操作只能收尾自己的会话和重写代次。
      if (ownsOperation()) {
        if (resendingTurnId === turnId) resendingTurnId = ''
        const latestSnapshot = getCurrentSnapshot()
        if (latestSnapshot) updateRunButton(latestSnapshot)
        const fresh = await bridge.getSnapshot().catch(() => null)
        if (ownsOperation() && fresh?.conversation.id === conversationId) applySnapshot(fresh, true)
        else if (ownsOperation() && !fresh) scheduleSnapshotRefresh(32)
      }
    }
  }

  return {
    get editingTurnId() { return editingTurnId },
    get resendingTurnId() { return resendingTurnId },
    get revision() { return historyRewriteRevision },
    get optimisticTurn() { return historyRewriteOptimisticTurn },
    setOptimisticTurn(turn: AgentTurn | null) { historyRewriteOptimisticTurn = turn },
    clearResending() { resendingTurnId = '' },
    clearEditingState() {
      editingTurnId = ''
      cancelMessageEditor = null
      pendingConversationRender = false
    },
    deferConversationRender() { pendingConversationRender = true },
    clearPendingConversationRender() { pendingConversationRender = false },
    resetOnConversationChange() {
      historyRewriteRevision++
      clearHistoryRewriteOptimisticTurn()
      resendingTurnId = ''
    },
    clearHistoryRewriteOptimisticTurn,
    mountHistoryRewriteOptimisticTurn,
    reconcileHistoryRewriteUserTurn,
    reconcileHistoryRewriteProjection,
    startEditingTurn,
    submitHistoryRewrite,
    dispose() {
      closeHistoryRewriteModal?.()
    },
  }
}

export type WorkbenchHistoryRewriteController = ReturnType<typeof createWorkbenchHistoryRewrite>
