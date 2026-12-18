import type { RenderLifetime } from '@fluxagent/renderer'
import { executionOutcomeFromWorkRunStatus } from '@fluxagent/renderer/executionPresentation'
import type { RetrievalFileTarget } from '@fluxagent/renderer/retrievalView'
import { renderMarkdown } from '@fluxagent/renderer/richContent'
import {
  createFallbackLinearMessage,
  createTaskExecutionFlowRenderer,
} from '@fluxagent/renderer/taskExecutionFlow'
import {
  applyConversationViewEvent,
  applyConversationViewEvents,
  isBuiltInBrowserTool,
  isBuiltInComputerTool,
  type ConversationViewState,
  type TranscriptIndex,
} from '@fluxagent/presentation'
import { stripTextToolCallMarkup } from '@kailoongos/contracts/toolCallMarkup'
import type {
  AgentAttachment,
  AgentCapabilitySelection,
  AgentTurn,
  AnyConversationEvent,
  ChangeSummary,
  WorkbenchSettingsSnapshot,
  WorkbenchSnapshot,
  WorkflowSurfaceSpec,
} from '@fluxagent/workbench'
import { formatNumber, getLocale, t } from '@fluxagent/i18n'
import type { DesktopWorkbenchEvent as WorkbenchEvent } from '../desktopTypes'
import { projectHistoryRewrite } from '../historyRewrite'
import { shouldPlayTaskCompletionSound } from '../taskCompletionSound'
import {
  conversationRenderSignature,
  hasRenderableTurnPayload,
  isHistoryRewriteUserTurn,
  isInternalRequestErrorTurn,
  latestConversationFailure,
  presentDesktopError,
} from './conversationRendering'
import { readUiPreferences } from './desktopUiPreferences'
import { createFileIcon } from './fileIcons'
import { playTaskCompletionChime } from './taskCompletionChime'
import {
  createTaskFlowProjection,
  projectTaskFlowSnapshot,
  type TaskFlowProjectionState,
} from './taskFlowProjection'
import type { TranscriptViewport } from './transcriptViewport'
import { renderVisualEvidence, visualEvidenceItems } from './visualEvidence'
import type { WorkbenchAttachmentsController } from './workbenchAttachments'
import { capabilityDisplayName } from './workbenchComposerController'
import type { WorkbenchHistoryRewriteController } from './workbenchHistoryRewrite'
import { icon } from './workbenchIcons'
import type { WorkbenchWorkflowSurfaceController } from './workbenchWorkflowSurface'

const STREAM_DELIVERY_WINDOW_MS = 30

export interface WorkbenchTranscriptControllerOptions {
  bridge: FluxAgentDesktopBridge | undefined
  lifetime: RenderLifetime
  mainScroll: HTMLDivElement
  transcript: HTMLElement
  transcriptIndex: TranscriptIndex
  transcriptViewport: TranscriptViewport
  attachments: WorkbenchAttachmentsController
  getCurrentSnapshot(): WorkbenchSnapshot | null
  getHistoryRewrite(): WorkbenchHistoryRewriteController
  getWorkflowSurface(): WorkbenchWorkflowSurfaceController
  isSubmissionPending(): boolean
  clearSubmissionPending(): void
  setConversationMode(active: boolean): void
  scheduleConversationNavigatorSync(): void
  openBrowserExecution(toolCallId: string): Promise<void>
  openFileInspectorTab(target: RetrievalFileTarget): void
  openChangeInspectorTab(change: ChangeSummary): void
  updateRunButton(snapshot: WorkbenchSnapshot): void
  renderComposerContext(snapshot: WorkbenchSnapshot): void
  renderConversationList(snapshot: WorkbenchSnapshot): void
  renderRecoveryState(snapshot: WorkbenchSnapshot): void
  handleSettingsUpdate(settings: WorkbenchSettingsSnapshot): void
  applySnapshot(snapshot: WorkbenchSnapshot, renderConversation?: boolean): void
  scheduleSnapshotRefresh(delay?: number): void
  showToast(message: string): void
  errorMessage(error: unknown): string
}

export function createWorkbenchTranscriptController(options: WorkbenchTranscriptControllerOptions) {
  const {
    bridge,
    lifetime,
    mainScroll,
    transcript,
    transcriptIndex,
    transcriptViewport,
    attachments,
    getCurrentSnapshot,
    getHistoryRewrite,
    getWorkflowSurface,
    isSubmissionPending,
    clearSubmissionPending,
    setConversationMode,
    scheduleConversationNavigatorSync,
    openBrowserExecution,
    openFileInspectorTab,
    openChangeInspectorTab,
    updateRunButton,
    renderComposerContext,
    renderConversationList,
    renderRecoveryState,
    handleSettingsUpdate,
    applySnapshot,
    scheduleSnapshotRefresh,
    showToast,
    errorMessage,
  } = options

  const liveTurnCache = transcriptIndex.turns
  const liveToolCalls = transcriptIndex.calls
  const liveToolResults = transcriptIndex.results

  let transcriptPaintFrame: number | null = null
  let conversationDeltaTimer: number | null = null
  let canonicalTaskFlowForce = false
  let activeTaskStartedAt = 0
  let pendingConversationDeltas: AnyConversationEvent[] = []
  let taskFlowProjection: TaskFlowProjectionState | null = null
  let conversationView: ConversationViewState | null = null
  let indexedExecution: WorkbenchSnapshot['activity']['execution'] | null = null
  let indexedRuns = new Map<string, WorkbenchSnapshot['activity']['execution']['runs'][number]>()

  let pendingOptimisticUserElement: HTMLElement | null = null
  let pendingOptimisticUserPrompt = ''
  let pendingOptimisticInputId = ''
  let pendingOptimisticKnownTurnIds = new Set<string>()

  let visualEvidenceConversationId = ''
  let visualEvidenceArtifacts: unknown = null
  let visualEvidenceExecution: unknown = null
  let visualEvidenceMountedSignature = ''

  const dismissedConversationFailures = new Set<string>()
  let pendingFailureRetry: { conversationId: string } | null = null

  function resolveExecutionRun(runId: string) {
    const execution = getCurrentSnapshot()?.activity.execution
    if (execution !== indexedExecution) {
      indexedExecution = execution || null
      indexedRuns = new Map(execution?.runs.map(run => [run.id, run]) || [])
    }
    return indexedRuns.get(runId)
  }

  function preserveTaskFoldViewport(disclosure: HTMLButtonElement, apply: () => void) {
    transcriptViewport.preserveElement(disclosure, apply)
  }

  const taskExecutionFlowRenderer = createTaskExecutionFlowRenderer(transcript, {
    onContentUnmount(element) {
      attachments.unobserveElementThumbnails(element)
    },
    onDisclosureToggle: preserveTaskFoldViewport,
    onLayoutChange: scheduleConversationNavigatorSync,
    createInput: node => {
      const currentSnapshot = getCurrentSnapshot()
      const turn = (node.turnId ? liveTurnCache.get(node.turnId) : undefined)
        || currentSnapshot?.conversation.turns.find(candidate => candidate.id === node.turnId)
      if (turn && isInternalRequestErrorTurn(turn)) return null
      const row = turn
        ? adoptOptimisticUserTurn(turn)
          || createMessageElement(turn, true, false)
          || createFallbackLinearMessage(node, 'user')
        : createFallbackLinearMessage(node, 'user')
      if (turn) row.dataset.inputSignature = conversationRenderSignature([turn])
      return row
    },
    updateInput: (row, node) => {
      const editingTurnId = getHistoryRewrite().editingTurnId
      // Runtime status/sequence changes must not replace a message or its editor.
      if (editingTurnId && row.dataset.turnId === editingTurnId) return true
      const turn = node.turnId ? liveTurnCache.get(node.turnId) : undefined
      return Boolean(turn && row.dataset.inputSignature === conversationRenderSignature([turn]))
    },
    createAnswer: (node, presentation) => {
      const currentSnapshot = getCurrentSnapshot()
      const turn = (node.turnId ? liveTurnCache.get(node.turnId) : undefined)
        || currentSnapshot?.conversation.turns.find(candidate => candidate.id === node.turnId)
      if (turn && isInternalRequestErrorTurn(turn)) return null
      const row = turn
        ? createMessageElement(
            turn,
            presentation.finalDelivery,
            presentation.finalDelivery && (node.runId ? resolveExecutionRun(node.runId) : undefined)?.responseMode !== 'task',
          )
          || createFallbackLinearMessage(node, 'assistant')
        : createFallbackLinearMessage(node, 'assistant')
      if (row && presentation.reserveFooter && !row.querySelector('.message-meta')) reserveMessageMeta(row)
      if (row && !node.settled && (node.status === 'running' || node.status === 'waiting')) {
        const content = row.querySelector<HTMLElement>('.message-content')
        const source = stripTextToolCallMarkup(node.content, { stripIncomplete: true }).trim()
        if (content && source) {
          if (presentation.animateInitial) renderMarkdown(content, '', true)
          renderMarkdown(content, source, true)
          row.classList.add('streaming')
        }
      }
      return row
    },
    updateAnswer: (row, node, presentation) => {
      const currentSnapshot = getCurrentSnapshot()
      const turn = (node.turnId ? liveTurnCache.get(node.turnId) : undefined)
        || currentSnapshot?.conversation.turns.find(candidate => candidate.id === node.turnId)
      if (turn && (isInternalRequestErrorTurn(turn) || turn.metadata?.attachments?.length)) return false
      const content = row.querySelector<HTMLElement>('.message-content')
      const source = !node.settled || node.content.length > (turn?.content.length || 0)
        ? node.content
        : turn?.content || node.content
      const visibleContent = stripTextToolCallMarkup(source, { stripIncomplete: true }).trim()
      if (!content || !visibleContent) return false
      const streaming = !node.settled && (node.status === 'running' || node.status === 'waiting')
      row.classList.toggle('streaming', streaming)
      renderMarkdown(content, visibleContent, streaming)
      if (!turn) {
        if (presentation.reserveFooter) reserveMessageMeta(row)
        else row.querySelector('.message-meta')?.remove()
        return true
      }
      row.dataset.turnId = turn.id
      row.dataset.timestamp = String(turn.timestamp)
      const previousMeta = row.querySelector('.message-meta')
      if (presentation.finalDelivery && !streaming) {
        const includeUsage = (node.runId ? resolveExecutionRun(node.runId) : undefined)?.responseMode !== 'task'
        const meta = createMessageMeta(turn, visibleContent, row, includeUsage)
        if (previousMeta) previousMeta.replaceWith(meta)
        else row.append(meta)
      } else if (presentation.reserveFooter) reserveMessageMeta(row)
      else previousMeta?.remove()
      return true
    },
    resolveTool: node => {
      const invocationId = node.invocationId || node.callId || ''
      const call = liveToolCalls.get(invocationId)
        || {
          id: node.callId || node.id.replace(/^tool:/, ''),
          name: node.toolName || node.content || 'tool',
          arguments: typeof node.detail === 'string' && node.detail.trim().startsWith('{')
            ? (() => { try { return JSON.parse(node.detail) as Record<string, unknown> } catch { return {} } })()
            : {},
        }
      const result = liveToolResults.get(invocationId)
      return {
        call,
        result,
        onOpenBrowser: isBuiltInBrowserTool(call.name)
          ? () => void openBrowserExecution(call.id)
          : undefined,
        onOpenResource: target => openFileInspectorTab(target),
        createResourceIcon: createFileIcon,
        onPreviewDiff: change => openChangeInspectorTab(change),
        createImagePreview: attachment => attachments.createToolImagePreview(attachment),
      }
    },
    resolveTurn: turnId => liveTurnCache.get(turnId)
      || getCurrentSnapshot()?.conversation.turns.find(turn => turn.id === turnId),
    resolveRun: resolveExecutionRun,
    nodeVersion: node => String(node.callId
      ? transcriptIndex.toolVersion(node.invocationId || node.callId)
      : node.turnId ? transcriptIndex.turnVersion(node.turnId) : 0),
  })

  function resetTranscriptViewport() {
    transcriptViewport.reset()
  }

  function appendTranscriptElement(element: HTMLElement) {
    transcriptViewport.append(element)
  }

  function appendOptimisticUserElement(element: HTMLElement) {
    const wrapper = document.createElement('div')
    wrapper.className = 'execution-item linear-flow-item linear-flow-input'
    wrapper.dataset.optimisticInput = 'true'
    wrapper.append(element)
    appendTranscriptElement(wrapper)
  }

  function removeOptimisticUserElement(element: HTMLElement | null) {
    const wrapper = element?.parentElement
    if (wrapper?.dataset.optimisticInput === 'true') wrapper.remove()
    else element?.remove()
  }

  function scrollTranscript(force = false) {
    if (force) transcriptViewport.followTail()
    else transcriptViewport.commit()
  }

  function prepareForHistoryRewrite(retainedTurns: AgentTurn[]) {
    transcriptIndex.reset(retainedTurns)
    activeTaskStartedAt = 0
    taskExecutionFlowRenderer.resetDisclosureState()
    const currentSnapshot = getCurrentSnapshot()
    if (currentSnapshot) {
      const retainedRunIds = new Set(retainedTurns
        .filter(turn => turn.role === 'user')
        .map(turn => turn.metadata?.workRunId || turn.id))
      const retainedWorkNodes = Object.fromEntries(Object.entries(currentSnapshot.work.projection.nodes)
        .filter(([, node]) => !node.runId || retainedRunIds.has(node.runId)))
      currentSnapshot.conversation.turns = retainedTurns
      currentSnapshot.activity.execution = {
        ...currentSnapshot.activity.execution,
        currentRunId: null,
        runs: currentSnapshot.activity.execution.runs.filter(run => retainedRunIds.has(run.id)),
      }
      currentSnapshot.work = {
        ...currentSnapshot.work,
        projection: {
          ...currentSnapshot.work.projection,
          revision: currentSnapshot.work.projection.revision + 1,
          activeRunId: undefined,
          nodes: retainedWorkNodes,
          order: currentSnapshot.work.projection.order.filter(key => Boolean(retainedWorkNodes[key])),
        },
      }
      // The optimistic rewrite must render the retained history, not the old
      // flow that still contains the edited input and its abandoned answers.
      taskFlowProjection = projectTaskFlowSnapshot(currentSnapshot)
    }
    renderTurns()
  }

  function refreshExecutionVisualEvidence(snapshot: WorkbenchSnapshot) {
    const groups = [...transcript.querySelectorAll<HTMLElement>('.linear-flow-item[data-run-id]')]
    const mountedSignature = groups.map(group => group.dataset.executionKey).join('\0')
    const executionVersion = JSON.stringify([snapshot.activity.execution.currentRunId,
      snapshot.activity.execution.runs.map(run => [run.id, run.status, run.startedAt, run.completedAt])])
    if (snapshot.conversation.id === visualEvidenceConversationId && snapshot.artifacts.artifacts === visualEvidenceArtifacts
      && executionVersion === visualEvidenceExecution && mountedSignature === visualEvidenceMountedSignature) return
    visualEvidenceConversationId = snapshot.conversation.id
    visualEvidenceArtifacts = snapshot.artifacts.artifacts
    visualEvidenceExecution = executionVersion
    visualEvidenceMountedSignature = mountedSignature
    // A virtual window remount must recover real evidence, while empty evidence
    // must never append placeholder DOM to unchanged completed messages.
    const runs = new Map(snapshot.activity.execution.runs.map(run => [run.id, run]))
    const targets = new Map<string, HTMLElement>()
    for (const group of groups) if (group.dataset.runId) targets.set(group.dataset.runId, group)
    for (const group of groups) {
      const runId = group.dataset.runId || ''
      let host = group.querySelector<HTMLElement>('.execution-visual-evidence')
      if (!runId || targets.get(runId) !== group) { host?.remove(); continue }
      const run = runs.get(runId)
      if (!snapshot.artifacts.artifacts.length || snapshot.activity.execution.currentRunId === runId
        || run && !executionOutcomeFromWorkRunStatus(run.status)) { host?.remove(); continue }
      const startedAt = Number(group.dataset.startedAt) || run?.startedAt || 0
      if (!Number.isFinite(startedAt) || startedAt <= 0) { host?.remove(); continue }
      const completedAt = Number(group.dataset.completedAt)
      const items = visualEvidenceItems(snapshot.artifacts.artifacts, { conversationId: snapshot.conversation.id, startedAt,
        completedAt: Number.isFinite(completedAt) && completedAt > 0 ? completedAt : run?.completedAt })
      if (!items.length) { host?.remove(); continue }
      if (!host) {
        host = document.createElement('div')
        host.className = 'execution-visual-evidence linear-flow-visual-evidence'
        group.append(host)
      }
      renderVisualEvidence(host, items, { loadPreview: artifactId => attachments.loadArtifactPreview(artifactId, 'thumbnail'),
        open: (evidence, initialIndex) => attachments.openLightbox(attachments.evidenceLightboxItems(evidence), initialIndex), defaultCollapsed: true })
    }
  }

  async function copyMessageText(text: string) {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      const fallback = document.createElement('textarea')
      fallback.value = text
      fallback.style.position = 'fixed'
      fallback.style.opacity = '0'
      document.body.append(fallback)
      fallback.select()
      document.execCommand('copy')
      fallback.remove()
    }
    showToast(t('workbench.message.copied'))
  }

  function createMessageTime(timestamp: number): HTMLTimeElement {
    const date = new Date(timestamp)
    const time = document.createElement('time')
    time.className = 'message-time'
    time.dateTime = date.toISOString()
    time.textContent = new Intl.DateTimeFormat(getLocale(), {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(date)
    time.title = date.toLocaleString([], {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
    return time
  }

  function createMessageActions(turn: AgentTurn, visibleContent: string, row: HTMLElement): HTMLElement {
    const actions = document.createElement('div')
    actions.className = 'message-actions'
    const copyButton = document.createElement('button')
    copyButton.type = 'button'
    copyButton.className = 'message-action'
    copyButton.title = t('workbench.message.copy')
    copyButton.setAttribute('aria-label', t('workbench.message.copyMessage'))
    copyButton.innerHTML = icon('copy')
    copyButton.addEventListener('click', () => void copyMessageText(visibleContent))
    actions.append(copyButton)
    if (turn.role === 'user') {
      const editButton = document.createElement('button')
      editButton.type = 'button'
      editButton.className = 'message-action'
      editButton.title = t('workbench.message.editResend')
      editButton.setAttribute('aria-label', t('workbench.message.editResendFromHere'))
      editButton.innerHTML = icon('edit')
      editButton.addEventListener('click', () => getHistoryRewrite().startEditingTurn(turn, row))
      actions.append(editButton)
    }
    return actions
  }

  function formatMessageDuration(durationMs: number | undefined): string {
    const duration = Number.isFinite(durationMs) && durationMs !== undefined && durationMs >= 0
      ? durationMs < 1_000
        ? t('workbench.message.duration.short')
        : t('workbench.message.duration.seconds', { seconds: formatNumber(Math.max(1, Math.round(durationMs / 1_000))) })
      : ''
    return duration
  }

  function createMessageMeta(turn: AgentTurn, visibleContent: string, row: HTMLElement, includeUsage = false): HTMLElement {
    const meta = document.createElement('div')
    meta.className = 'message-meta'
    if (turn.role === 'user') meta.append(createMessageTime(turn.timestamp))
    if (turn.role === 'assistant' && includeUsage) {
      const usage = document.createElement('span')
      usage.className = 'message-usage'
      usage.textContent = formatMessageDuration(turn.metadata?.duration)
      usage.hidden = !usage.textContent
      meta.append(usage)
    }
    meta.append(createMessageActions(turn, visibleContent, row))
    return meta
  }

  function reserveMessageMeta(row: HTMLElement) {
    let meta = row.querySelector<HTMLElement>('.message-meta')
    if (!meta) {
      meta = document.createElement('div')
      row.append(meta)
    }
    meta.className = 'message-meta message-meta-placeholder'
    meta.setAttribute('aria-hidden', 'true')
    meta.inert = true
    meta.replaceChildren()
  }

  function adoptOptimisticUserTurn(turn: AgentTurn): HTMLElement | null {
    const historyRewrite = getHistoryRewrite()
    const pending = pendingOptimisticInputId === turn.id ? pendingOptimisticUserElement : null
    const rewritten = historyRewrite.optimisticTurn?.id === turn.id
      ? transcript.querySelector<HTMLElement>('[data-history-rewrite-optimistic="true"]')
      : null
    const row = pending || rewritten
    if (!row || row.querySelector('.message-content')?.textContent !== turn.content) return null
    transcriptViewport.adoptTurn(row.dataset.turnId || turn.id, turn.id)
    row.classList.remove('optimistic-user-turn')
    delete row.dataset.optimisticUserTurn
    delete row.dataset.optimisticInputId
    delete row.dataset.historyRewriteOptimistic
    row.dataset.turnId = turn.id
    row.dataset.timestamp = String(turn.timestamp)
    const meta = createMessageMeta(turn, turn.content, row)
    const previousMeta = row.querySelector('.message-meta')
    if (previousMeta) previousMeta.replaceWith(meta)
    else row.append(meta)
    if (pending) {
      pendingOptimisticUserElement = null
      pendingOptimisticUserPrompt = ''
      pendingOptimisticInputId = ''
      pendingOptimisticKnownTurnIds.clear()
    }
    if (rewritten) historyRewrite.setOptimisticTurn(null)
    return row
  }

  function createMessageElement(
    turn: AgentTurn,
    includeActions = true,
    includeUsage = true,
  ): HTMLElement | null {
    if (turn.role !== 'user' && turn.role !== 'assistant') return null
    if (isInternalRequestErrorTurn(turn)) return null
    const visibleContent = turn.role === 'assistant'
      ? stripTextToolCallMarkup(turn.content, { stripIncomplete: true }).trim()
      : turn.content
    if (!hasRenderableTurnPayload({
      visibleContent,
      attachmentCount: turn.metadata?.attachments?.length || 0,
      capabilityCount: turn.metadata?.capabilities?.items.length || 0,
    })) return null

    const row = document.createElement('article')
    row.className = `message-row ${turn.role}`
    row.dataset.turnId = turn.id
    row.dataset.timestamp = String(turn.timestamp)

    if (visibleContent) {
      const content = document.createElement('div')
      content.className = 'message-content'
      if (turn.role === 'assistant') renderMarkdown(content, visibleContent)
      else content.textContent = visibleContent
      row.append(content)
    }

    if (turn.metadata?.attachments?.length) {
      const imageAttachments = turn.metadata.attachments.filter(attachment => attachment.type === 'image')
      const fileAttachments = turn.metadata.attachments.filter(attachment => attachment.type !== 'image')
      if (imageAttachments.length) {
        const gallery = document.createElement('div')
        gallery.className = 'message-image-grid'
        gallery.dataset.count = String(Math.min(4, imageAttachments.length))
        const lightboxItems = attachments.attachmentLightboxItems(imageAttachments)
        imageAttachments.forEach((attachment, imageIndex) => {
          const thumbnail = document.createElement('button')
          thumbnail.type = 'button'
          thumbnail.className = 'message-image-thumbnail'
          thumbnail.setAttribute('aria-label', t('workbench.message.viewImage', { index: formatNumber(imageIndex + 1) }))
          const placeholder = document.createElement('span')
          placeholder.className = 'attachment-image-placeholder'
          placeholder.dataset.failedLabel = t('workbench.attachment.previewFailed')
          const image = document.createElement('img')
          image.alt = attachment.filename
          image.decoding = 'async'
          thumbnail.append(placeholder, image)
          thumbnail.addEventListener('click', () => attachments.openLightbox(lightboxItems, imageIndex))
          attachments.hydrateAttachmentThumbnail(thumbnail, image, attachment.path)
          gallery.append(thumbnail)
        })
        if (turn.role === 'user') row.insertBefore(gallery, row.querySelector('.message-content'))
        else row.append(gallery)
      }
      if (fileAttachments.length) {
        const fileList = document.createElement('div')
        fileList.className = 'message-attachments'
        for (const attachment of fileAttachments) {
          const chip = document.createElement('span')
          chip.textContent = attachment.filename
          fileList.append(chip)
        }
        row.append(fileList)
      }
    }

    if (turn.metadata?.capabilities?.items.length) {
      const capabilities = document.createElement('div')
      capabilities.className = 'message-capabilities'
      for (const capability of turn.metadata.capabilities.items) {
        const chip = document.createElement('span')
        chip.className = capability.type
        chip.innerHTML = capability.type === 'skill'
          ? icon('spark')
          : capability.id === 'browser'
            ? icon('globe')
            : capability.id === 'computer'
              ? icon('computer')
              : icon('plug')
        chip.append(document.createTextNode(capabilityDisplayName(capability)))
        capabilities.append(chip)
      }
      row.append(capabilities)
    }

    if (includeActions && visibleContent) row.append(createMessageMeta(turn, visibleContent, row, turn.role === 'assistant' && includeUsage))

    return row
  }

  function renderCanonicalTaskFlow(force = false) {
    if (!taskFlowProjection) return
    cancelCanonicalTaskFlowRender()
    const { structureChanged } = taskExecutionFlowRenderer.render(taskFlowProjection, force)
    for (const wrapper of transcript.querySelectorAll(':scope > [data-optimistic-input="true"]:empty')) wrapper.remove()
    getHistoryRewrite().reconcileHistoryRewriteProjection()
    if (pendingOptimisticUserElement?.isConnected && pendingOptimisticInputId) {
      const committed = transcript.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(pendingOptimisticInputId)}"]:not(.optimistic-user-turn)`)
      if (committed) {
        transcriptViewport.adoptTurn(pendingOptimisticUserElement.dataset.turnId || '', pendingOptimisticInputId)
        clearPendingOptimisticUserTurn(false)
      }
    }
    // React 的隐藏控制节点与虚拟占位始终存在，不能据此把空任务切成对话布局。
    // 消息使用权威投影；尚未提交的输入与请求/错误卡只按明确的产品内容计算。
    const hasPendingInput = Boolean(pendingOptimisticUserElement?.isConnected
      || transcript.querySelector('[data-history-rewrite-optimistic="true"]'))
    const hasInlineSurface = Array.from(transcript.children).some(child => (
      child instanceof HTMLElement && !child.hidden
      && child.matches('.request-card, .workflow-surface-inline, .conversation-failure')
    ))
    setConversationMode(taskFlowProjection.order.length > 0 || hasPendingInput || hasInlineSurface)
    if (force || structureChanged) {
      visualEvidenceConversationId = ''
      visualEvidenceArtifacts = null
      visualEvidenceExecution = null
    }
    const currentSnapshot = getCurrentSnapshot()
    if (currentSnapshot) refreshExecutionVisualEvidence(currentSnapshot)
    scrollTranscript()
    if (structureChanged) scheduleConversationNavigatorSync()
  }

  function cancelCanonicalTaskFlowRender() {
    if (transcriptPaintFrame !== null) lifetime.cancelFrame(transcriptPaintFrame)
    transcriptPaintFrame = null
    canonicalTaskFlowForce = false
  }

  function scheduleCanonicalTaskFlowRender(force = false) {
    canonicalTaskFlowForce ||= force
    if (transcriptPaintFrame !== null || document.visibilityState === 'hidden') return
    transcriptPaintFrame = lifetime.frame(() => {
      transcriptPaintFrame = null
      renderCanonicalTaskFlow(canonicalTaskFlowForce)
    })
  }

  function conversationFailureKey(snapshot: WorkbenchSnapshot): string {
    const failure = latestConversationFailure(snapshot)
    const turn = failure && snapshot.conversation.turns.find(candidate => candidate.id === failure.turnId)
    return failure ? `${snapshot.conversation.id}:${failure.runId}:${failure.turnId}:${turn?.timestamp}:${failure.message}:${failure.detail || ''}` : ''
  }

  function reconcileConversationFailure(snapshot: WorkbenchSnapshot) {
    const key = conversationFailureKey(snapshot)
    const existing = transcript.querySelector<HTMLElement>('.conversation-failure')
    if (!key || dismissedConversationFailures.has(key) || pendingFailureRetry?.conversationId === snapshot.conversation.id) {
      existing?.remove()
      return
    }
    if (existing?.dataset.failureKey === key) return
    existing?.remove()
    const row = createConversationFailureElement(snapshot)
    if (row) appendTranscriptElement(row)
  }

  function createConversationFailureElement(snapshot: WorkbenchSnapshot): HTMLElement | null {
    const failure = latestConversationFailure(snapshot)
    if (!failure) return null
    const row = document.createElement('article')
    row.className = 'conversation-failure'
    row.dataset.runId = failure.runId
    row.dataset.failureKey = conversationFailureKey(snapshot)
    row.setAttribute('role', 'status')
    const copy = document.createElement('span')
    copy.className = 'conversation-failure-copy'
    const title = document.createElement('strong')
    title.textContent = failure.title
    const detail = document.createElement('small')
    detail.textContent = failure.message
    copy.append(title, detail)
    if (failure.detail) {
      const upstream = document.createElement('span')
      upstream.className = 'conversation-failure-upstream'
      const label = document.createElement('b')
      label.textContent = t('workbench.error.upstream')
      const message = document.createElement('code')
      message.textContent = failure.detail
      upstream.append(label, message)
      copy.append(upstream)
    }
    const actions = document.createElement('span')
    actions.className = 'conversation-failure-actions'
    const retry = document.createElement('button')
    retry.type = 'button'
    retry.textContent = t('workbench.error.retry')
    retry.disabled = !bridge || snapshot.runtime.status === 'running' || snapshot.persistence.status === 'degraded'
    retry.addEventListener('click', async () => {
      if (!bridge || getCurrentSnapshot()?.conversation.id !== snapshot.conversation.id) return
      const rewrite = projectHistoryRewrite(Array.from(liveTurnCache.values()), failure.turnId, failure.prompt)
      if (!rewrite) return showToast(t('workbench.message.notFound'))
      retry.disabled = true
      const operation = { conversationId: snapshot.conversation.id }
      pendingFailureRetry = operation
      row.remove()
      try {
        await getHistoryRewrite().submitHistoryRewrite(rewrite)
      } catch (error) {
        if (getCurrentSnapshot()?.conversation.id === snapshot.conversation.id) showToast(errorMessage(error))
      } finally {
        if (pendingFailureRetry === operation) {
          pendingFailureRetry = null
          const currentSnapshot = getCurrentSnapshot()
          if (currentSnapshot?.conversation.id === snapshot.conversation.id) reconcileConversationFailure(currentSnapshot)
        }
      }
    })
    const dismiss = document.createElement('button')
    dismiss.type = 'button'
    dismiss.textContent = t('common.close')
    dismiss.setAttribute('aria-label', t('workbench.error.dismiss'))
    dismiss.addEventListener('click', () => {
      dismissedConversationFailures.add(conversationFailureKey(snapshot))
      row.remove()
    })
    if (failure.action === 'subscription') {
      const manage = document.createElement('button')
      manage.type = 'button'
      manage.textContent = t('workbench.error.manageCredits')
      manage.addEventListener('click', () => { void bridge?.openAccountPage('subscription').catch(error => showToast(presentDesktopError(error))) })
      actions.append(manage)
    }
    actions.append(retry, dismiss)
    row.append(copy, actions)
    return row
  }

  function clearPendingOptimisticUserTurn(cancelHold = true) {
    if (cancelHold && pendingOptimisticUserElement?.dataset.turnId) transcriptViewport.cancelTurnHold(pendingOptimisticUserElement.dataset.turnId)
    removeOptimisticUserElement(pendingOptimisticUserElement)
    pendingOptimisticUserElement = null
    pendingOptimisticUserPrompt = ''
    pendingOptimisticInputId = ''
    pendingOptimisticKnownTurnIds.clear()
  }

  function mountOptimisticUserTurn(
    prompt: string,
    submittedAttachments: AgentAttachment[] | undefined,
    capabilities: AgentCapabilitySelection | undefined,
  ): HTMLElement | null {
    clearPendingOptimisticUserTurn()
    // 上一轮的历史整理与本次用户提交同帧完成；不能等 ACK 后再折叠旧内容。
    taskExecutionFlowRenderer.prepareForInput()
    if (taskFlowProjection?.order.length) renderCanonicalTaskFlow(canonicalTaskFlowForce)
    const turn: AgentTurn = {
      id: `optimistic-user-${Date.now()}`,
      role: 'user',
      content: prompt,
      timestamp: Date.now(),
      metadata: {
        attachments: submittedAttachments,
        capabilities,
      },
    }
    const element = createMessageElement(turn, false, false)
    if (!element) return null
    reserveMessageMeta(element)
    element.classList.add('optimistic-user-turn')
    element.dataset.optimisticUserTurn = 'true'
    pendingOptimisticUserElement = element
    pendingOptimisticUserPrompt = prompt
    pendingOptimisticInputId = ''
    pendingOptimisticKnownTurnIds = new Set(liveTurnCache.keys())
    setConversationMode(true)
    appendOptimisticUserElement(element)
    transcriptViewport.followTail()
    return element
  }

  function onOptimisticSubmitResult(optimisticElement: HTMLElement | null, status: string, inputId?: string) {
    if (!optimisticElement?.isConnected || pendingOptimisticUserElement !== optimisticElement) return
    if (status === 'started' && inputId) {
      pendingOptimisticInputId = inputId
      optimisticElement.dataset.optimisticInputId = inputId
      scheduleCanonicalTaskFlowRender()
    } else {
      clearPendingOptimisticUserTurn()
      scheduleCanonicalTaskFlowRender()
    }
  }

  function reconcileOptimisticUserTurn(turn: AgentTurn) {
    if (
      turn.role !== 'user'
      || !pendingOptimisticUserElement?.isConnected
      || turn.content !== pendingOptimisticUserPrompt
      || pendingOptimisticKnownTurnIds.has(turn.id)
    ) return
    pendingOptimisticInputId = turn.id
    pendingOptimisticUserElement.dataset.optimisticInputId = turn.id
    clearSubmissionPending()
  }

  function renderTurns() {
    cancelCanonicalTaskFlowRender()
    const activeWorkflowSurface = getWorkflowSurface().surface
    const viewportAnchor = !transcriptViewport.following
      ? transcriptViewport.capture()
      : null
    const historyRewrite = getHistoryRewrite()
    historyRewrite.clearEditingState()
    transcript.classList.add('restoring')
    // Reconcile owned keyed rows in place. Detaching the whole transcript loses
    // native scroll anchors, focus, disclosure state and decoded image geometry.
    for (const child of Array.from(transcript.children)) {
      if (child.classList.contains('execution-item') || child.hasAttribute('data-execution-owned') || child === activeWorkflowSurface) continue
      if (child === pendingOptimisticUserElement || child.hasAttribute('data-history-rewrite-optimistic')) continue
      if (transcriptViewport.isReserve(child)) continue
      child.remove()
    }
    const currentSnapshot = getCurrentSnapshot()
    if (!taskFlowProjection && currentSnapshot) taskFlowProjection = projectTaskFlowSnapshot(currentSnapshot)
    if (!taskFlowProjection) throw new Error(t('workbench.error.flowUnavailable'))
    renderCanonicalTaskFlow(true)
    if (currentSnapshot) {
      reconcileConversationFailure(currentSnapshot)
    }
    if (activeWorkflowSurface) appendTranscriptElement(activeWorkflowSurface)
    activeTaskStartedAt = currentSnapshot?.runtime.runState.startedAt || 0
    if (viewportAnchor) transcriptViewport.restore(viewportAnchor)
    else transcriptViewport.commit()
    lifetime.frame(() => transcript.classList.remove('restoring'))
  }

  function beginRequestStatusAttempt() {
    transcript.querySelector('.conversation-failure')?.remove()
  }

  function showRequest(event: {
    requestId?: string
    question: string
    options?: string[]
    reason?: string
    toolName?: string
    path?: string
    ui?: WorkflowSurfaceSpec
  }) {
    if (event.ui?.workflow) {
      getWorkflowSurface().showWorkflowSurface({ requestId: event.requestId, question: event.question, ui: event.ui })
      return
    }
    transcript.querySelector(`[data-request-id="${CSS.escape(event.requestId || '')}"]`)?.remove()
    const card = document.createElement('section')
    card.className = 'request-card'
    card.dataset.requestId = event.requestId || ''
    card.setAttribute('aria-label', event.question)
    const isBrowser = Boolean(event.toolName && isBuiltInBrowserTool(event.toolName))
    const isComputer = Boolean(!isBrowser && event.toolName && isBuiltInComputerTool(event.toolName))
    if (isBrowser) card.classList.add('browser-request')
    else if (isComputer) card.classList.add('computer-request')

    const pendingCall = [...liveToolCalls.values()].reverse().find(call => !liveToolResults.has(call.id) && (!event.toolName || call.name === event.toolName))
    const callCommand = typeof pendingCall?.arguments.command === 'string' ? pendingCall.arguments.command.trim() : ''
    const questionMatch = event.question.trim().match(/^(?:允许运行|请求运行|是否运行)\s*[`"'“”]?(.+?)[`"'“”]?\s*(?:吗[？?]?|[？?])$/u)
      || event.question.trim().match(/^(?:Allow running|Run command:?)\s*[`"']?(.+?)[`"']?\??$/iu)
    const commandSnippet = callCommand || (questionMatch?.[1]?.trim() ?? '') || (event.path?.trim() ?? '')
    const zh = getLocale().startsWith('zh')
    const headingText = (callCommand || questionMatch) && (event.toolName === 'run_command' || questionMatch)
      ? (zh ? '请求运行工作区命令' : 'Request to run workspace command')
      : event.question

    const header = document.createElement('div')
    header.className = 'request-header'
    const question = document.createElement('strong')
    question.textContent = headingText
    header.append(question)
    const workspaceName = getCurrentSnapshot()?.workspace?.name?.trim()
    const scopeText = isBrowser ? t('workbench.request.webApproval')
      : isComputer ? t('workbench.request.computerApproval')
        : workspaceName || 'workspace'
    const scope = document.createElement('span')
    scope.className = 'request-scope'
    scope.textContent = scopeText
    header.append(scope)
    card.append(header)

    if (commandSnippet) {
      const well = document.createElement('pre')
      well.className = 'request-command-well'
      const code = document.createElement('code')
      code.textContent = commandSnippet
      well.append(code)
      card.append(well)
    }
    if (event.reason) {
      const reason = document.createElement('p')
      reason.className = 'request-reason'
      reason.textContent = event.reason
      card.append(reason)
    }
    const actions = document.createElement('div')
    actions.className = 'request-actions'
    const requestOptions = event.options?.length ? event.options : [t('workbench.request.submit')]
    if (event.options?.length) {
      let primaryAssigned = false
      for (const option of requestOptions) {
        const button = document.createElement('button')
        button.type = 'button'
        const isPrimary = !primaryAssigned && (option === 'allow-once' || option !== 'deny')
        if (isPrimary) primaryAssigned = true
        button.className = `request-button${isPrimary ? ' is-primary' : ''}${option === 'deny' ? ' is-deny' : ''}`
        button.textContent = ({ 'allow-once': t('workbench.request.allowOnce'), 'allow-run': t('workbench.request.allowRun'), 'allow-session': t('workbench.request.allowSession'), deny: t('workbench.request.deny') } as Record<string, string>)[option] || option
        button.addEventListener('click', () => void resolveRequest(event.requestId || '', option, card))
        actions.append(button)
      }
    } else {
      const input = document.createElement('input')
      input.className = 'request-input'
      input.placeholder = t('workbench.request.replyPlaceholder')
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'request-button is-primary'
      button.textContent = t('workbench.request.submit')
      button.addEventListener('click', () => void resolveRequest(event.requestId || '', input.value, card))
      input.addEventListener('keydown', keyEvent => {
        if (keyEvent.key === 'Enter' && !keyEvent.isComposing) {
          keyEvent.preventDefault()
          void resolveRequest(event.requestId || '', input.value, card)
        }
      })
      actions.append(input, button)
    }
    card.append(actions)
    appendTranscriptElement(card)
    setConversationMode(true)
    scrollTranscript()
  }

  async function resolveRequest(requestId: string, response: string, card: HTMLElement) {
    if (!bridge || !requestId || !response.trim()) return
    if (card.dataset.resolving === 'true') return
    card.dataset.resolving = 'true'
    const controls = Array.from(card.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button'))
    for (const control of controls) control.disabled = true
    const feedback = document.createElement('span')
    feedback.className = 'request-feedback'
    feedback.textContent = t('workbench.request.received')
    card.append(feedback)
    try {
      beginRequestStatusAttempt()
      const resolved = await bridge.resolveRequest(requestId, response.trim())
      if (resolved) {
        card.remove()
        const workflowSurface = getWorkflowSurface()
        if (workflowSurface.requestId === requestId) workflowSurface.closeWorkflowSurface(requestId)
      } else {
        card.dataset.resolving = 'false'
        feedback.remove()
        for (const control of controls) control.disabled = false
        showToast(t('workbench.request.submitFailed'))
      }
    } catch (error) {
      card.dataset.resolving = 'false'
      feedback.remove()
      for (const control of controls) control.disabled = false
      showToast(errorMessage(error))
    }
  }

  function handleConversationEvent(event: AnyConversationEvent) {
    const currentSnapshot = getCurrentSnapshot()
    if (
      isSubmissionPending()
      && (event.type === 'turn.started' || event.type === 'stream.started' || event.type === 'run.started' || event.type === 'run.state_changed')
    ) {
      clearSubmissionPending()
      if (currentSnapshot) updateRunButton(currentSnapshot)
    }
    const historyRewrite = getHistoryRewrite()
    const resendingTurnId = historyRewrite.resendingTurnId
    switch (event.type) {
      case 'turn.started':
      case 'turn.completed': {
        const turn = event.payload.turn
        transcriptIndex.setTurn(turn)
        if (event.type === 'turn.started' && turn.role === 'user') {
          reconcileOptimisticUserTurn(turn)
          if (isHistoryRewriteUserTurn({
            resendingTurnId,
            eventType: 'turn.started',
            turnId: turn.id,
            turnRole: turn.role,
          })) {
            beginRequestStatusAttempt()
            historyRewrite.setOptimisticTurn(turn)
            historyRewrite.clearResending()
            historyRewrite.reconcileHistoryRewriteUserTurn(turn)
          }
        }
        break
      }
      case 'tool.proposed':
        transcriptIndex.setCall(event.payload.toolCall)
        break
      case 'tool.completed':
        transcriptIndex.setResult(event.payload.toolResult)
        break
      case 'approval.requested':
        showRequest({
          requestId: event.payload.requestId,
          question: event.payload.question,
          options: event.payload.options,
          reason: event.payload.reason,
          toolName: event.payload.toolName,
          path: event.payload.path,
          ui: event.payload.ui,
        })
        break
      case 'approval.resolved':
      case 'approval.cancelled':
        getWorkflowSurface().closeWorkflowSurface(event.payload.requestId)
        transcript.querySelector(`[data-request-id="${CSS.escape(event.payload.requestId)}"]`)?.remove()
        break
      case 'run.state_changed':
        if (currentSnapshot) { updateRunButton(currentSnapshot); renderComposerContext(currentSnapshot) }
        break
      case 'usage.updated':
        if (currentSnapshot) {
          currentSnapshot.context.usage = { ...currentSnapshot.context.usage, ...event.payload.usage }
          renderComposerContext(currentSnapshot)
        }
        break
      case 'context.compaction':
        if (currentSnapshot) {
          currentSnapshot.context.compaction = event.payload.state
          renderComposerContext(currentSnapshot)
        }
        break
      case 'notification.raised':
        if (event.payload.level === 'warning' || event.payload.level === 'error') showToast(event.payload.message)
        break
      case 'run.completed':
        activeTaskStartedAt = 0
        if (currentSnapshot) updateRunButton(currentSnapshot)
        break
      case 'runtime.event':
        // Model request diagnostics carry no workbench state. The settled run
        // still publishes its authoritative snapshot after releasing ownership.
        if (event.payload.kind !== 'model:protocol') scheduleSnapshotRefresh()
        break
    }
  }

  function flushConversationDeltas() {
    if (conversationDeltaTimer !== null) lifetime.clearTimeout(conversationDeltaTimer)
    conversationDeltaTimer = null
    const events = pendingConversationDeltas
    pendingConversationDeltas = []
    const currentSnapshot = getCurrentSnapshot()
    const resendingTurnId = getHistoryRewrite().resendingTurnId
    if (!events.length || !currentSnapshot || !conversationView || resendingTurnId) return
    const previous = conversationView
    const next = applyConversationViewEvents(previous, events)
    if (next === previous) {
      scheduleSnapshotRefresh(32)
      return
    }
    conversationView = next
    taskFlowProjection = next.flow
    currentSnapshot.activity.execution = next.execution
    currentSnapshot.runtime.runState = next.runState
    currentSnapshot.runtime.status = next.status
    scheduleCanonicalTaskFlowRender()
  }

  function handleRuntimeEvent(event: WorkbenchEvent) {
    if (lifetime.disposed) return
    const currentSnapshot = getCurrentSnapshot()
    if (event.type === 'conversation-event' && event.conversationId !== currentSnapshot?.conversation.id) return
    const isDelta = event.type === 'conversation-event'
      && (event.event.type === 'stream.delta' || event.event.type === 'tool.delta')
    // Control facts and snapshots fence the stream queue, preserving the exact
    // event order for approvals, navigation, persistence and terminal outcomes.
    if (!isDelta) flushConversationDeltas()
    const historyRewrite = getHistoryRewrite()
    const resendingTurnId = historyRewrite.resendingTurnId
    if (resendingTurnId) {
      if (event.type === 'conversation-event' && event.conversationId === currentSnapshot?.conversation.id) {
        const rewrittenInput = event.event.type === 'turn.started'
          && isHistoryRewriteUserTurn({
            resendingTurnId,
            eventType: event.event.type,
            turnId: event.event.payload.turn.id,
            turnRole: event.event.payload.turn.role,
          })
        if (!rewrittenInput) return
      }
      if (event.type === 'conversation-run' && event.conversationId === currentSnapshot?.conversation.id) return
      if (event.type === 'runtime-error' && (!event.conversationId || event.conversationId === currentSnapshot?.conversation.id)) return
    }
    if (shouldPlayTaskCompletionSound(event) && readUiPreferences().completionSound) void playTaskCompletionChime()
    if (event.type === 'conversation-event') {
      if (!currentSnapshot) return
      if (isDelta && conversationView) {
        const tail = pendingConversationDeltas.at(-1)
        const expectedSeq = (tail?.seq ?? conversationView.flow.lastSeq) + 1
        if ((event.event.generation ?? 0) === (conversationView.generation ?? 0)
          && event.event.threadId === event.conversationId && event.event.seq === expectedSeq) {
          pendingConversationDeltas.push(event.event)
          // Bound memory and latency even if the producer outruns frame delivery.
          if (pendingConversationDeltas.length >= 256) flushConversationDeltas()
          else if (conversationDeltaTimer === null) conversationDeltaTimer = lifetime.timeout(flushConversationDeltas,
            document.visibilityState === 'hidden' ? 150 : STREAM_DELIVERY_WINDOW_MS)
          return
        }
        flushConversationDeltas()
      }
      const previousView = conversationView || {
        generation: currentSnapshot.work.projection.generation,
        flow: taskFlowProjection || createTaskFlowProjection(event.conversationId),
        execution: currentSnapshot.activity.execution,
        runState: currentSnapshot.runtime.runState,
        status: currentSnapshot.runtime.status,
      }
      const nextView = applyConversationViewEvent(previousView, event.event)
      if (nextView === previousView) {
        if ((event.event.generation ?? 0) > (previousView.generation ?? 0)
          || (event.event.generation ?? 0) === (previousView.generation ?? 0) && event.event.seq > previousView.flow.lastSeq) scheduleSnapshotRefresh(32)
        return
      }
      conversationView = nextView
      taskFlowProjection = nextView.flow
      currentSnapshot.activity.execution = nextView.execution
      currentSnapshot.runtime.runState = nextView.runState
      currentSnapshot.runtime.status = nextView.status
      if (previousView.status !== nextView.status) {
        const runtime = currentSnapshot.conversationRuntimes.find(candidate => candidate.conversationId === event.conversationId)
        if (runtime) {
          runtime.status = nextView.status
          runtime.runState = nextView.runState
          runtime.updatedAt = event.event.at
          renderConversationList(currentSnapshot)
        }
        updateRunButton(currentSnapshot)
      }
      handleConversationEvent(event.event)
      scheduleCanonicalTaskFlowRender()
      return
    }
    if (event.type === 'snapshot') {
      applySnapshot(event.snapshot, event.snapshot.runtime.status === 'ready')
    }
    if (event.type === 'settings-updated') handleSettingsUpdate(event.settings)
    if (event.type === 'persistence' && currentSnapshot) {
      currentSnapshot.persistence = event.health
      renderRecoveryState(currentSnapshot)
      if (event.health.status === 'degraded') showToast(event.health.error || t('workbench.persistence.unavailable'))
    }
    if (event.type === 'runtime-error') {
      if (resendingTurnId && (!event.conversationId || event.conversationId === currentSnapshot?.conversation.id)) {
        historyRewrite.clearResending()
        historyRewrite.clearHistoryRewriteOptimisticTurn()
        scheduleSnapshotRefresh(32)
      }
      showToast(event.message)
    }
  }

  lifetime.listen(mainScroll, 'wheel', event => {
    if (!(event instanceof WheelEvent) || event.target !== mainScroll
      || !mainScroll.classList.contains('conversation-mode') || event.deltaY === 0) return
    const remaining = event.deltaY < 0 ? transcript.scrollTop
      : transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop
    if (remaining <= 0) return
    event.preventDefault()
    transcriptViewport.scrollBy(event.deltaY)
  }, { passive: false })

  transcript.addEventListener('click', event => {
    const target = event.target
    const anchor = target instanceof Element ? target.closest<HTMLAnchorElement>('a[href]') : null
    if (anchor) {
      event.preventDefault()
      void bridge?.openExternal(anchor.href).catch(error => showToast(errorMessage(error)))
      return
    }
    const pathCode = target instanceof Element ? target.closest<HTMLElement>('code[data-inline-code-kind="path"][data-file-path]') : null
    if (pathCode && window.getSelection()?.isCollapsed !== false) {
      event.preventDefault()
      openFileInspectorTab({
        path: pathCode.dataset.filePath!,
        line: Number(pathCode.dataset.fileLine) || undefined,
        column: Number(pathCode.dataset.fileColumn) || undefined,
      })
    }
  })

  lifetime.listen(document, 'visibilitychange', () => {
    if (document.visibilityState !== 'visible') {
      if (transcriptPaintFrame !== null) lifetime.cancelFrame(transcriptPaintFrame)
      transcriptPaintFrame = null
      return
    }
    flushConversationDeltas()
    if (taskFlowProjection) scheduleCanonicalTaskFlowRender()
  })

  return {
    get flowRenderer() { return taskExecutionFlowRenderer },
    get taskFlowProjection() { return taskFlowProjection },
    get conversationView() { return conversationView },
    setConversationState(nextView: ConversationViewState) {
      conversationView = nextView
      taskFlowProjection = nextView.flow
    },
    markTaskStartedIfUnset() {
      if (!activeTaskStartedAt) activeTaskStartedAt = Date.now()
    },
    resetTranscriptViewport,
    appendTranscriptElement,
    appendOptimisticUserElement,
    removeOptimisticUserElement,
    scrollTranscript,
    prepareForHistoryRewrite,
    refreshExecutionVisualEvidence,
    copyMessageText,
    createMessageElement,
    renderCanonicalTaskFlow,
    cancelCanonicalTaskFlowRender,
    scheduleCanonicalTaskFlowRender,
    reconcileConversationFailure,
    clearPendingOptimisticUserTurn,
    mountOptimisticUserTurn,
    onOptimisticSubmitResult,
    reconcileOptimisticUserTurn,
    renderTurns,
    beginRequestStatusAttempt,
    resolveRequest,
    flushConversationDeltas,
    handleRuntimeEvent,
    dispose() {
      if (conversationDeltaTimer !== null) lifetime.clearTimeout(conversationDeltaTimer)
      if (transcriptPaintFrame !== null) lifetime.cancelFrame(transcriptPaintFrame)
      taskExecutionFlowRenderer.dispose()
      pendingConversationDeltas = []
      indexedRuns.clear()
      indexedExecution = null
    },
  }
}

export type WorkbenchTranscriptController = ReturnType<typeof createWorkbenchTranscriptController>
