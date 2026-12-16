import { RenderLifetime } from '@fluxagent/renderer'
import { disposeRichContent } from '@fluxagent/renderer/richContent'
import { applyConversationViewSnapshot, TranscriptIndex } from '@fluxagent/presentation'
import type { WorkbenchCommandResult, WorkbenchSnapshot } from '@fluxagent/workbench'
import { t } from '@fluxagent/i18n'
import { NEW_TASK_TITLE, taskDisplayTitle } from '../conversationPolicy'
import type { DesktopWorkbenchSnapshot } from '../desktopTypes'
import { createChildAgentPanel } from './childAgentPanel'
import { createCommandPalette } from './commandPalette'
import { createComposerModelPicker } from './composerModelPicker'
import { createComputerControls } from './computerControls'
import { createContextUsagePopover } from './contextUsagePopover'
import { presentDesktopError } from './conversationRendering'
import { SerializedAsyncQueue, SingleFlightGuard } from './interactionConcurrency'
import { modelProviderMark, normalizedModelProvider } from './modelPresentation'
import { reasoningTone } from './reasoningPresentation'
import { projectTaskFlowSnapshot } from './taskFlowProjection'
import { createTerminalPanel } from './terminalPanel'
import { TranscriptViewport } from './transcriptViewport'
import { createVpsWorkspacePicker } from './vpsWorkspacePicker'
import { createWorkbenchAttachments } from './workbenchAttachments'
import { createWorkbenchComposerController, type WorkbenchComposerController } from './workbenchComposerController'
import { createWorkbenchDialog } from './workbenchDialog'
import { createWorkbenchHistoryRewrite, type WorkbenchHistoryRewriteController } from './workbenchHistoryRewrite'
import { approvalPolicyIcon } from './workbenchIcons'
import {
  createWorkbenchInspectorController,
  INSPECTOR_PRIMARY_NAVIGATION,
  INSPECTOR_UTILITY_NAVIGATION,
  type WorkbenchInspectorController,
} from './workbenchInspectorController'
import { createWorkbenchNavigatorController, type WorkbenchNavigatorController } from './workbenchNavigatorController'
import { workbenchShellMarkup } from './workbenchShell'
import { attachWorkbenchShortcuts } from './workbenchShortcuts'
import { createWorkbenchSidebarController, type WorkbenchSidebarController } from './workbenchSidebarController'
import { createWorkbenchTranscriptController, type WorkbenchTranscriptController } from './workbenchTranscriptController'
import { createWorkbenchWorkflowSurface, type WorkbenchWorkflowSurfaceController } from './workbenchWorkflowSurface'

// Run states during which managed calls may still be settling on the account service.
const ACTIVE_RUN_STATUSES = new Set(['running', 'paused', 'awaiting-action'])

export function mountWorkbench(app: HTMLDivElement): () => void {
  const lifetime = new RenderLifetime()
  let snapshotPaintFrame: number | null = null
  const platform = navigator.platform || navigator.userAgent
  document.documentElement.classList.toggle('platform-macos', /Mac/i.test(platform))
  const bridge = window.fluxAgentDesktop
  const hasAccount = bridge?.edition === 'official'
  app.innerHTML = workbenchShellMarkup(INSPECTOR_PRIMARY_NAVIGATION, INSPECTOR_UTILITY_NAVIGATION, hasAccount)

  let inspectorController!: WorkbenchInspectorController
  let composerController!: WorkbenchComposerController
  let transcriptController!: WorkbenchTranscriptController
  let historyRewrite!: WorkbenchHistoryRewriteController
  let workflowSurfaceController!: WorkbenchWorkflowSurfaceController
  let navigatorController!: WorkbenchNavigatorController
  let sidebarController!: WorkbenchSidebarController

  const childPanel = bridge ? createChildAgentPanel(app, bridge, {
    open: () => inspectorController.openAgentsInspector(),
  }) : undefined
  lifetime.add(() => childPanel?.destroy())

  const shell = app.querySelector<HTMLDivElement>('.desktop-shell')!
  const sidebarToggle = app.querySelector<HTMLButtonElement>('#sidebar-toggle')!
  const workbenchSurface = app.querySelector<HTMLDivElement>('.workbench-surface')!
  const breadcrumb = app.querySelector<HTMLElement>('#breadcrumb')!
  const breadcrumbTitle = app.querySelector<HTMLElement>('#breadcrumb-title')!
  const mainScroll = app.querySelector<HTMLDivElement>('#main-scroll')!
  const newTaskButton = app.querySelector<HTMLButtonElement>('#new-task')!
  const taskInput = app.querySelector<HTMLTextAreaElement>('#task-input')!
  const transcript = app.querySelector<HTMLElement>('#transcript')!
  const conversationNavigator = app.querySelector<HTMLElement>('#conversation-navigator')!
  const conversationNavigatorMarkers = app.querySelector<HTMLElement>('#conversation-navigator-markers')!
  const conversationNavigatorPopover = app.querySelector<HTMLElement>('#conversation-navigator-popover')!
  const conversationNavigatorPopoverTitle = app.querySelector<HTMLElement>('#conversation-navigator-popover-title')!
  const conversationNavigatorPopoverSummary = app.querySelector<HTMLElement>('#conversation-navigator-popover-summary')!
  const toast = app.querySelector<HTMLDivElement>('#toast')!
  const startupStatus = app.querySelector<HTMLElement>('#workbench-startup-status')!
  const startupMessage = app.querySelector<HTMLElement>('#workbench-startup-message')!
  const startupRetry = app.querySelector<HTMLButtonElement>('#workbench-startup-retry')!
  const runButton = app.querySelector<HTMLButtonElement>('#run-button')!
  const recoveryBanner = app.querySelector<HTMLElement>('#recovery-banner')!
  const draftTray = app.querySelector<HTMLElement>('#draft-tray')!
  const capabilityTray = app.querySelector<HTMLElement>('#composer-capability-tray')!
  const composerCard = app.querySelector<HTMLElement>('#composer-card')!
  const composerAddButton = app.querySelector<HTMLButtonElement>('#composer-add')!
  const capabilityMenu = app.querySelector<HTMLElement>('#capability-menu')!
  const reasoningTab = app.querySelector<HTMLButtonElement>('#reasoning-tab')!
  const approvalPill = app.querySelector<HTMLButtonElement>('#approval-pill')!
  const approvalTooltip = app.querySelector<HTMLElement>('#approval-tooltip')!
  const approvalIcon = app.querySelector<HTMLElement>('#approval-icon')!
  const composerMenu = app.querySelector<HTMLElement>('#composer-menu')!
  const approvalMenu = app.querySelector<HTMLElement>('#approval-menu')!
  const inspectorPanel = app.querySelector<HTMLElement>('#inspector-panel')!
  const inspectorResizeHandle = app.querySelector<HTMLElement>('#inspector-resize-handle')!
  const inspectorContent = app.querySelector<HTMLDivElement>('#inspector-content')!
  const inspectorToggle = app.querySelector<HTMLButtonElement>('#inspector-toggle')!
  const terminalToggle = app.querySelector<HTMLButtonElement>('#terminal-toggle')!
  const conversationTools = app.querySelector<HTMLElement>('#conversation-tools')!
  const terminalPanelElement = app.querySelector<HTMLElement>('#terminal-panel')!
  const mainPanel = app.querySelector<HTMLElement>('#main-panel')!
  const inspectorTabs = app.querySelector<HTMLElement>('#inspector-tabs')!
  const inspectorBrowserActivity = app.querySelector<HTMLElement>('#inspector-browser-activity')!
  const inspectorBrowserNewTab = app.querySelector<HTMLButtonElement>('#inspector-browser-new-tab')!
  const inspectorModuleMenuToggle = app.querySelector<HTMLButtonElement>('#inspector-module-menu-toggle')!
  const inspectorModuleMenu = app.querySelector<HTMLElement>('#inspector-module-menu')!

  const composerActionGuard = new SingleFlightGuard()
  const draftRecordQueue = new SerializedAsyncQueue()
  const conversationNavigationGuard = new SingleFlightGuard()
  const transcriptIndex = new TranscriptIndex()

  let currentSnapshot: WorkbenchSnapshot | null = null
  let initialSnapshotPainted = false
  let renderedConversationMode: boolean | undefined
  let pendingSnapshotPaint: { conversationChanged: boolean; renderConversation: boolean } | null = null
  let snapshotRefreshTimer: number | null = null
  let snapshotRefreshInFlight = false
  let snapshotRefreshPending = false
  let renderedTranscriptVersion = -1

  function showToast(message: string) {
    if (lifetime.disposed) return
    toast.textContent = message
    toast.classList.add('visible')
    lifetime.timeout(() => toast.classList.remove('visible'), 2400)
  }

  function errorMessage(error: unknown): string {
    return presentDesktopError(error)
  }

  const workbenchDialog = createWorkbenchDialog(app)
  const openWorkbenchDialog = workbenchDialog.open
  lifetime.add(workbenchDialog.dispose)

  const attachments = createWorkbenchAttachments({ bridge, transcript, showToast })
  const scheduleConversationNavigatorSync = () => navigatorController?.scheduleSync()
  const transcriptViewport = new TranscriptViewport(transcript, scheduleConversationNavigatorSync)
  lifetime.add(() => transcriptViewport.dispose())

  const contextUsagePopover = createContextUsagePopover(app, app.querySelector<HTMLButtonElement>('#composer-context')!, {
    compact: async () => {
      if (!bridge) return
      const conversationId = currentSnapshot?.conversation.id
      const result = await bridge.executeCommand('context.compact')
      if (result.snapshot && currentSnapshot?.conversation.id === conversationId) applySnapshot(result.snapshot)
      if (result.message) showToast(result.message)
    },
    onError: error => showToast(errorMessage(error)),
  })
  lifetime.add(() => contextUsagePopover.dispose())

  function renderComposerContext(snapshot: WorkbenchSnapshot) {
    contextUsagePopover.update(snapshot)
  }

  function renderComposerModelIdentity() {
    const modelId = currentSnapshot?.runtime.model || ''
    const provider = currentSnapshot?.runtime.provider || ''
    const iconElement = app.querySelector<HTMLElement>('#model-icon')
    if (iconElement) {
      iconElement.innerHTML = modelProviderMark(provider, modelId)
      iconElement.dataset.provider = normalizedModelProvider(provider, modelId)
    }
  }

  const computerControls = bridge ? createComputerControls(app, bridge, {
    showToast,
    onActivityChange: () => {
      if (shell.classList.contains('inspector-open') && inspectorController.currentTab === 'activity') inspectorController.renderInspector()
    },
  }) : null

  const terminalPanel = bridge ? createTerminalPanel(
    terminalPanelElement,
    bridge,
    showToast,
    () => inspectorController.closeInspector(),
  ) : null

  async function handleCommandResult(result: WorkbenchCommandResult): Promise<void> {
    if (result.snapshot) applySnapshot(result.snapshot)
    if (result.open === 'activity' || result.open === 'context' || result.open === 'git') inspectorController.openInspector(result.open)
  }

  inspectorController = createWorkbenchInspectorController({
    app, bridge, lifetime, shell, workbenchSurface, mainPanel, inspectorPanel, inspectorResizeHandle, inspectorContent,
    inspectorToggle, terminalToggle, conversationTools, terminalPanelElement, inspectorTabs, inspectorBrowserActivity,
    inspectorBrowserNewTab, inspectorModuleMenuToggle, inspectorModuleMenu, attachments, openWorkbenchDialog,
    getCurrentSnapshot: () => currentSnapshot,
    getChildPanel: () => childPanel,
    getTerminalPanel: () => terminalPanel,
    getComputerCompanionState: () => computerControls?.getCompanionState(),
    refreshComputerControls: () => computerControls?.refresh() || Promise.resolve(null),
    closeComposerMenus: () => composerController.closeComposerMenus(),
    handleCommandResult, applySnapshot, showToast, errorMessage,
  })

  async function changeExecutionLocation(request: () => Promise<DesktopWorkbenchSnapshot | null>) {
    if (composerActionGuard.active) throw new Error(t('desktop.vps.switching'))
    const release = conversationNavigationGuard.tryAcquire()
    if (!release) throw new Error(t('desktop.vps.switching'))
    try {
      await composerController.persistDraftNow()
      const snapshot = await request()
      if (snapshot) applySnapshot(snapshot)
    } finally {
      sidebarController.finishConversationNavigation(release)
    }
  }

  const executionPicker = bridge?.listVpsWorkspaces ? createVpsWorkspacePicker({
    trigger: app.querySelector<HTMLButtonElement>('#composer-start-runtime')!,
    menu: app.querySelector<HTMLElement>('#vps-execution-menu')!,
    bridge,
    current: () => (currentSnapshot as DesktopWorkbenchSnapshot | null)?.workspace.vps,
    switchTo: id => changeExecutionLocation(() => bridge.selectVpsWorkspace(id)),
    onAdded: () => scheduleSnapshotRefresh(0),
    remove: changeExecutionLocation,
    notify: showToast,
    error: errorMessage,
  }) : null
  lifetime.add(() => executionPicker?.dispose())

  if (bridge?.onVpsNavigationRequested) {
    lifetime.add(bridge.onVpsNavigationRequested(request => {
      void (async () => {
        try {
          if (currentSnapshot?.conversation.id === request.conversationId) {
            await changeExecutionLocation(() => bridge.respondVpsNavigation(
              request.requestId, currentSnapshot?.conversation.id === request.conversationId,
            ))
          } else {
            await bridge.respondVpsNavigation(request.requestId, false)
          }
        } catch {
          // The originating tool reports failures; release any request that was not accepted.
          await bridge.respondVpsNavigation(request.requestId, false).catch(() => undefined)
        }
      })()
    }))
  }

  const modelPicker = bridge ? createComposerModelPicker(app, bridge, {
    showToast,
    onSnapshot: snapshot => applySnapshot(snapshot),
  }) : null

  const commandPalette = bridge ? createCommandPalette(app, bridge, {
    getConversationId: () => currentSnapshot?.conversation.id,
    showToast,
    onResult: result => handleCommandResult(result),
  }) : null

  function setConversationMode(active: boolean) {
    if (renderedConversationMode === active) return
    renderedConversationMode = active
    if (active) executionPicker?.close()
    mainScroll.classList.toggle('conversation-mode', active)
    mainPanel.classList.toggle('has-conversation', active)
    inspectorController.updateConversationTools()
    scheduleConversationNavigatorSync()
  }

  transcriptController = createWorkbenchTranscriptController({
    bridge, lifetime, mainScroll, transcript, transcriptIndex, transcriptViewport, attachments,
    getCurrentSnapshot: () => currentSnapshot,
    getHistoryRewrite: () => historyRewrite,
    getWorkflowSurface: () => workflowSurfaceController,
    isSubmissionPending: () => composerController.submissionPending,
    clearSubmissionPending: () => composerController.clearSubmissionPending(),
    setConversationMode, scheduleConversationNavigatorSync,
    openBrowserExecution: toolCallId => inspectorController.openBrowserExecution(toolCallId),
    openFileInspectorTab: target => inspectorController.openFileInspectorTab(target),
    openChangeInspectorTab: change => inspectorController.openChangeInspectorTab(change),
    updateRunButton: snapshot => composerController.updateRunButton(snapshot),
    renderComposerContext,
    renderConversationList: snapshot => sidebarController.renderConversationList(snapshot),
    renderRecoveryState,
    handleSettingsUpdate: settings => modelPicker?.handleSettingsUpdate(settings),
    applySnapshot, scheduleSnapshotRefresh, showToast, errorMessage,
  })

  workflowSurfaceController = createWorkbenchWorkflowSurface({
    bridge, lifetime,
    appendTranscriptElement: element => transcriptController.appendTranscriptElement(element),
    setConversationMode,
    scrollTranscript: force => transcriptController.scrollTranscript(force),
    resolveRequest: (requestId, response, card) => transcriptController.resolveRequest(requestId, response, card),
  })

  historyRewrite = createWorkbenchHistoryRewrite({
    app, bridge, transcript, transcriptIndex, transcriptViewport, openWorkbenchDialog, showToast, errorMessage,
    getCurrentSnapshot: () => currentSnapshot,
    getTaskFlowProjection: () => transcriptController.taskFlowProjection,
    createMessageElement: (turn, includeActions, includeUsage) => transcriptController.createMessageElement(turn, includeActions, includeUsage),
    appendOptimisticUserElement: element => transcriptController.appendOptimisticUserElement(element),
    removeOptimisticUserElement: element => transcriptController.removeOptimisticUserElement(element),
    setConversationMode,
    beginRequestStatusAttempt: () => transcriptController.beginRequestStatusAttempt(),
    prepareForHistoryRewrite: retainedTurns => transcriptController.prepareForHistoryRewrite(retainedTurns),
    renderTurns: () => transcriptController.renderTurns(),
    resetRenderedTranscriptVersion: (version = -1) => { renderedTranscriptVersion = version },
    updateRunButton: snapshot => composerController.updateRunButton(snapshot),
    applySnapshot, scheduleSnapshotRefresh,
  })

  navigatorController = createWorkbenchNavigatorController({
    lifetime, mainScroll, transcript, conversationNavigator, conversationNavigatorMarkers,
    conversationNavigatorPopover, conversationNavigatorPopoverTitle, conversationNavigatorPopoverSummary,
    transcriptViewport,
    getCurrentSnapshot: () => currentSnapshot,
    getTaskFlowProjection: () => transcriptController.taskFlowProjection,
    getFlowRenderer: () => transcriptController.flowRenderer,
    refreshExecutionVisualEvidence: snapshot => transcriptController.refreshExecutionVisualEvidence(snapshot),
  })
  scheduleConversationNavigatorSync()

  sidebarController = createWorkbenchSidebarController({
    app, bridge, hasAccount, lifetime, shell, sidebarToggle, mainScroll, transcript, newTaskButton, taskInput,
    composerActionGuard, conversationNavigationGuard, openWorkbenchDialog,
    getCurrentSnapshot: () => currentSnapshot,
    persistDraftNow: () => composerController.persistDraftNow(),
    clearDraftInputs: () => composerController.clearDraftInputs(),
    closeComposerMenus: () => composerController.closeComposerMenus(),
    copyMessageText: text => transcriptController.copyMessageText(text),
    enterFullScreenSurface: () => inspectorController.enterFullScreenSurface(),
    leaveFullScreenSurface: () => inspectorController.leaveFullScreenSurface(),
    changeExecutionLocation, applySnapshot, showToast, errorMessage,
  })

  composerController = createWorkbenchComposerController({
    app, bridge, lifetime, mainScroll, taskInput, runButton, draftTray, capabilityTray, composerCard,
    composerAddButton, capabilityMenu, approvalPill, approvalTooltip, approvalMenu, composerMenu,
    composerActionGuard, draftRecordQueue, conversationNavigationGuard, transcriptViewport, attachments,
    getCurrentSnapshot: () => currentSnapshot,
    isRenderedConversationMode: () => Boolean(renderedConversationMode),
    getResendingTurnId: () => historyRewrite.resendingTurnId,
    clearHistoryRewriteOptimisticTurn: () => historyRewrite.clearHistoryRewriteOptimisticTurn(),
    beginRequestStatusAttempt: () => transcriptController.beginRequestStatusAttempt(),
    mountOptimisticUserTurn: (prompt, submittedAttachments, capabilities) => transcriptController.mountOptimisticUserTurn(prompt, submittedAttachments, capabilities),
    onOptimisticSubmitResult: (element, status, inputId) => transcriptController.onOptimisticSubmitResult(element, status, inputId),
    clearPendingOptimisticUserTurn: cancelHold => transcriptController.clearPendingOptimisticUserTurn(cancelHold),
    scheduleCanonicalTaskFlowRender: force => transcriptController.scheduleCanonicalTaskFlowRender(force),
    markTaskStartedIfUnset: () => transcriptController.markTaskStartedIfUnset(),
    setComputerRuntimeActive: active => computerControls?.setRuntimeActive(active),
    closeExecutionPicker: () => executionPicker?.close(),
    repositionModelPicker: () => modelPicker?.repositionComposerPicker(),
    openCommandPalette: () => commandPalette?.open(),
    handleCommandResult,
    openFilesInspector: () => inspectorController.openInspector('files'),
    applySnapshot,
    finishConversationNavigation: release => sidebarController.finishConversationNavigation(release),
    continuePendingConversationNavigation: () => sidebarController.continuePendingConversationNavigation(),
    showToast, errorMessage,
  })

  const reconcileOptimisticUserTurn = transcriptController.reconcileOptimisticUserTurn
  const scheduleCanonicalTaskFlowRender = transcriptController.scheduleCanonicalTaskFlowRender
  const refreshExecutionVisualEvidence = transcriptController.refreshExecutionVisualEvidence
  const refreshConversationSystemSnapshots = inspectorController.refreshConversationSystemSnapshots

  function renderRecoveryState(snapshot: WorkbenchSnapshot) {
    recoveryBanner.replaceChildren()
    const degraded = snapshot.persistence.status === 'degraded'
    recoveryBanner.classList.toggle('visible', degraded)
    if (!degraded) return
    const copy = document.createElement('span')
    const title = document.createElement('strong')
    title.textContent = t('workbench.recovery.title')
    const detail = document.createElement('small')
    detail.textContent = t('workbench.recovery.body')
    copy.append(title, detail)
    const actions = document.createElement('div')
    const retry = document.createElement('button')
    retry.textContent = t('workbench.recovery.retrySave')
    retry.addEventListener('click', async () => {
      try {
        const health = await bridge?.retryPersistence()
        if (health?.status === 'healthy' && bridge) applySnapshot(await bridge.getSnapshot(), false)
        showToast(health?.status === 'healthy' ? t('workbench.recovery.restored') : t('workbench.recovery.stillUnavailable'))
      } catch (error) {
        showToast(errorMessage(error))
      }
    })
    actions.append(retry)
    const exportButton = document.createElement('button')
    exportButton.textContent = t('workbench.recovery.exportDiagnostics')
    exportButton.addEventListener('click', async () => {
      try {
        const path = await bridge?.exportRecovery()
        if (path) showToast(t('workbench.recovery.diagnosticsExported'))
      } catch (error) {
        showToast(errorMessage(error))
      }
    })
    actions.append(exportButton)
    recoveryBanner.append(copy, actions)
  }

  function applySnapshot(snapshot: WorkbenchSnapshot, renderConversation = true) {
    if (lifetime.disposed) return
    transcriptController.flushConversationDeltas()
    const resendingTurnId = historyRewrite.resendingTurnId
    const conversationView = transcriptController.conversationView
    const rewriteCommitted = Boolean(resendingTurnId
      && snapshot.conversation.id === currentSnapshot?.conversation.id
      && (snapshot.work.projection.generation ?? 0) > (conversationView?.generation ?? 0))
    if (resendingTurnId && snapshot.conversation.id === currentSnapshot?.conversation.id && !rewriteCommitted) return
    const nextView = applyConversationViewSnapshot(conversationView, {
      generation: snapshot.work.projection.generation,
      flow: projectTaskFlowSnapshot(snapshot),
      execution: snapshot.activity.execution,
      runState: snapshot.runtime.runState,
      status: snapshot.runtime.status,
    })
    const previousRuntime = currentSnapshot?.runtime
    const modelSettingsChanged = previousRuntime?.model !== snapshot.runtime.model
      || previousRuntime?.provider !== snapshot.runtime.provider
      || previousRuntime?.reasoning?.enabled !== snapshot.runtime.reasoning?.enabled
      || previousRuntime?.reasoning?.effort !== snapshot.runtime.reasoning?.effort
      || previousRuntime?.reasoning?.budgetTokens !== snapshot.runtime.reasoning?.budgetTokens
    if (nextView === conversationView && initialSnapshotPainted && !modelSettingsChanged) return
    if (rewriteCommitted) historyRewrite.clearResending()
    const conversationChanged = currentSnapshot?.conversation.id !== snapshot.conversation.id
    const firstSnapshot = !initialSnapshotPainted
    if (conversationChanged) {
      transcriptController.cancelCanonicalTaskFlowRender()
      transcriptController.resetTranscriptViewport()
      workflowSurfaceController.closeWorkflowSurface()
      inspectorController.resetSelectedWorkRun()
      historyRewrite.resetOnConversationChange()
      transcriptController.clearPendingOptimisticUserTurn()
      composerController.resetOnConversationChange()
    }
    if (conversationChanged || rewriteCommitted) transcriptIndex.reset()
    for (const turn of snapshot.conversation.turns) {
      transcriptIndex.setTurn(turn)
      reconcileOptimisticUserTurn(turn)
    }
    transcriptIndex.setWorkProjection(snapshot.work.projection)
    if (currentSnapshot && ACTIVE_RUN_STATUSES.has(currentSnapshot.runtime.status) && !ACTIVE_RUN_STATUSES.has(nextView.status)) sidebarController.scheduleAccountRefresh()
    const vps = (snapshot as DesktopWorkbenchSnapshot).workspace.vps
    const previousVps = (currentSnapshot as DesktopWorkbenchSnapshot | null)?.workspace.vps
    currentSnapshot = snapshot
    if (vps?.id !== previousVps?.id) terminalPanel?.setLocation(vps?.id)
    childPanel?.update(snapshot.conversation.id, snapshot.activity.childSessions || [])
    transcriptController.setConversationState(nextView)
    snapshot.runtime.status = nextView.status
    if (!conversationChanged && !firstSnapshot && snapshot.activity.execution.runs.some(run => run.responseMode === 'task')) {
      scheduleCanonicalTaskFlowRender()
    }
    if (firstSnapshot) {
      paintSnapshot(snapshot, { conversationChanged, firstSnapshot, renderConversation })
      initialSnapshotPainted = true
      startupStatus.hidden = true
      return
    }
    pendingSnapshotPaint = {
      conversationChanged: conversationChanged || pendingSnapshotPaint?.conversationChanged || false,
      renderConversation: renderConversation || pendingSnapshotPaint?.renderConversation || false,
    }
    if (snapshotPaintFrame === null) snapshotPaintFrame = lifetime.frame(() => {
      snapshotPaintFrame = null
      const pending = pendingSnapshotPaint
      pendingSnapshotPaint = null
      if (pending && currentSnapshot) paintSnapshot(currentSnapshot, { ...pending, firstSnapshot: false })
    })
  }

  function paintSnapshot(snapshot: WorkbenchSnapshot, flags: { conversationChanged: boolean; firstSnapshot: boolean; renderConversation: boolean }) {
    const { conversationChanged, firstSnapshot, renderConversation } = flags
    const hasWorkspace = (snapshot as DesktopWorkbenchSnapshot).workspace.specified !== false
    const vps = (snapshot as DesktopWorkbenchSnapshot).workspace.vps
    executionPicker?.update(vps)
    const workspaceButton = app.querySelector<HTMLButtonElement>('#composer-start-workspace')!
    workspaceButton.title = vps?.path || t(vps ? 'desktop.vps.connectionRemoved' : 'desktop.chooseWorkspace')
    workspaceButton.disabled = vps?.available === false
    app.querySelector('#composer-start-workspace-name')!.textContent = vps
      ? vps.path || t('desktop.vps.connectionRemoved')
      : hasWorkspace ? snapshot.workspace.name : t('workbench.composer.chooseWorkspace')
    app.querySelector('#composer-start-workspace-action')!.textContent = vps
      ? vps.available ? t('desktop.vps.browse') : ''
      : hasWorkspace ? t('workbench.composer.change') : t('workbench.composer.choose')
    renderBreadcrumb()
    app.querySelector('#model-name')!.textContent = snapshot.runtime.model || t('workbench.composer.chooseModel')
    renderComposerModelIdentity()
    renderComposerContext(snapshot)
    app.querySelector('#reasoning-name')!.textContent = composerController.reasoningSummary(snapshot)
    reasoningTab.dataset.reasoningTone = reasoningTone(snapshot.runtime.reasoning)
    reasoningTab.classList.toggle('active', Boolean(snapshot.runtime.reasoning && snapshot.runtime.reasoning.enabled !== false && snapshot.runtime.reasoning.effort !== 'none'))
    const approvalLabel = composerController.approvalPolicyName(snapshot.runtime.approvalPolicy)
    const accessLabel = ({ 'read-only': t('workbench.access.readOnly'), 'workspace-write': t('workbench.access.workspace'), 'danger-full-access': t('workbench.access.full') } as Record<string, string>)[snapshot.runtime.capabilityProfile || ''] || t('workbench.access.default')
    app.querySelector('#runtime-policy')!.textContent = `${approvalLabel} · ${accessLabel}`
    const approvalName = app.querySelector<HTMLElement>('#approval-name')!
    approvalName.textContent = approvalLabel
    approvalIcon.innerHTML = approvalPolicyIcon(snapshot.runtime.approvalPolicy)
    approvalPill.dataset.policy = snapshot.runtime.approvalPolicy
    approvalPill.setAttribute('aria-label', t('workbench.approval.changeLabel', { name: approvalLabel }))
    if (firstSnapshot || conversationChanged) composerController.loadDraft(snapshot)
    else composerController.renderCapabilityTray()
    sidebarController.renderConversationList(snapshot)
    const canRenderConversation = renderConversation || snapshot.runtime.status === 'error'
    if (conversationChanged || canRenderConversation) {
      const nextTranscriptVersion = transcriptIndex.version
      if (conversationChanged || nextTranscriptVersion !== renderedTranscriptVersion) {
        const editingTurnId = historyRewrite.editingTurnId
        if (editingTurnId && !conversationChanged) {
          historyRewrite.deferConversationRender()
        } else {
          historyRewrite.clearPendingConversationRender()
          if (conversationChanged || firstSnapshot) {
            transcriptController.renderTurns()
          } else {
            scheduleCanonicalTaskFlowRender()
          }
          renderedTranscriptVersion = nextTranscriptVersion
        }
      }
    }
    transcriptController.reconcileConversationFailure(snapshot)
    refreshExecutionVisualEvidence(snapshot)
    if (shell.classList.contains('inspector-open')) inspectorController.renderInspector()
    composerController.updateRunButton(snapshot)
    renderRecoveryState(snapshot)
    workflowSurfaceController.syncPendingWorkflowRequest(snapshot)
    if (conversationChanged && !firstSnapshot) void refreshConversationSystemSnapshots()
  }

  function currentConversationTitle(snapshot: WorkbenchSnapshot): string {
    const indexed = snapshot.conversations.find(conversation => conversation.id === snapshot.conversation.id)
    if (indexed) return taskDisplayTitle(indexed)
    const firstPrompt = snapshot.conversation.turns.find(turn => turn.role === 'user' && turn.metadata?.internal !== true)?.content.trim()
    return firstPrompt ? firstPrompt.replace(/\s+/g, ' ').slice(0, 42) : NEW_TASK_TITLE
  }

  function renderBreadcrumb() {
    const title = currentSnapshot ? currentConversationTitle(currentSnapshot) : t('desktop.workbench')
    breadcrumbTitle.textContent = title
    breadcrumb.setAttribute('aria-label', title)
  }

  function scheduleSnapshotRefresh(delay = 80) {
    if (!bridge) return
    snapshotRefreshPending = true
    if (snapshotRefreshTimer !== null || snapshotRefreshInFlight) return
    snapshotRefreshTimer = lifetime.timeout(() => {
      snapshotRefreshTimer = null
      snapshotRefreshPending = false
      snapshotRefreshInFlight = true
      const conversationId = currentSnapshot?.conversation.id
      const rewriteRevision = historyRewrite.revision
      void bridge.getSnapshot()
        .then(snapshot => {
          if (rewriteRevision !== historyRewrite.revision) return
          if (conversationId && (
            currentSnapshot?.conversation.id !== conversationId
            || snapshot.conversation.id !== conversationId
          )) return
          applySnapshot(snapshot, false)
        })
        .catch(() => undefined)
        .finally(() => {
          snapshotRefreshInFlight = false
          if (snapshotRefreshPending) scheduleSnapshotRefresh(120)
        })
    }, Math.max(currentSnapshot?.runtime.status === 'running' ? 1_000 : 32, delay))
  }

  app.querySelector('#model-pill')?.addEventListener('click', event => void modelPicker?.openModelPicker(event.currentTarget as HTMLElement))
  app.querySelector('#reasoning-tab')?.addEventListener('click', event => void modelPicker?.openReasoningPicker(event.currentTarget as HTMLElement))

  lifetime.listen(window, 'resize', () => {
    if (shell.classList.contains('inspector-open')) inspectorController.applyInspectorWidthForCurrentTab()
    transcriptViewport.commit()
  })
  lifetime.listen(window, 'fluxagent:ui-preferences-change', () => {
    transcriptViewport.commit()
  })

  attachWorkbenchShortcuts({
    app, shell, lifetime, inspectorContent, inspectorModuleMenu, approvalMenu, composerMenu, capabilityMenu,
    getCurrentSnapshot: () => currentSnapshot,
    getBrowserSnapshot: () => inspectorController.browserSnapshot,
    getWorkflowSurface: () => workflowSurfaceController.surface,
    getWorkflowSurfaceRequestId: () => workflowSurfaceController.requestId,
    commandPalette,
    settingsCenter: sidebarController.settingsCenter,
    userProfile: sidebarController.userProfile,
    profileMenu: sidebarController.profileMenu,
    closeSidebarMenu: restoreFocus => sidebarController.closeSidebarMenu(restoreFocus),
    setSidebarCollapsed: (collapsed, persist) => sidebarController.setSidebarCollapsed(collapsed, persist),
    toggleTerminalDrawer: () => inspectorController.toggleTerminalDrawer(),
    openInspector: tab => inspectorController.openInspector(tab),
    openInspectorNewTab: () => inspectorController.openInspectorNewTab(),
    activeInspectorPanelTab: () => inspectorController.activeInspectorPanelTab(),
    closeInspectorPanelTab: tabId => inspectorController.closeInspectorPanelTab(tabId),
    setInspectorModuleMenu: open => inspectorController.setInspectorModuleMenu(open),
    closeInspector: () => inspectorController.closeInspector(),
    closeComposerMenus: () => composerController.closeComposerMenus(),
    dismissApprovalMenu: () => composerController.dismissApprovalMenu(),
    selectApprovalPolicy: (policy, source) => composerController.selectApprovalPolicy(policy, source),
    jumpToAdjacentConversationNavigatorEntry: direction => navigatorController.jumpToAdjacent(direction),
    resolveRequest: (requestId, response, card) => transcriptController.resolveRequest(requestId, response, card),
  })

  async function loadInitialSnapshot() {
    if (!bridge || initialSnapshotPainted || startupRetry.disabled) return
    startupStatus.hidden = false
    startupMessage.textContent = t('workbench.desktop.loadingWorkspace')
    startupRetry.disabled = true
    try {
      const snapshot = await bridge.getSnapshot()
      applySnapshot(snapshot)
    } catch (error) {
      if (lifetime.disposed || initialSnapshotPainted) return
      startupMessage.textContent = t('workbench.desktop.startupFailed', { error: errorMessage(error) })
      startupRetry.hidden = false
    } finally {
      startupRetry.disabled = false
    }
  }

  if (bridge) {
    lifetime.add(bridge.onRuntimeEvent(event => transcriptController.handleRuntimeEvent(event)))
    lifetime.add(bridge.onBrowserEvent(event => inspectorController.handleBrowserEvent(event)))
    lifetime.listen(startupRetry, 'click', () => void loadInitialSnapshot())
    void loadInitialSnapshot()
    void bridge.browserGetState().then(snapshot => inspectorController.renderBrowserSnapshot(snapshot)).catch(error => showToast(errorMessage(error)))
  } else {
    startupStatus.hidden = false
    startupMessage.textContent = t('workbench.desktop.bridgeUnavailable')
  }

  lifetime.add(() => {
    if (snapshotPaintFrame !== null) lifetime.cancelFrame(snapshotPaintFrame)
    if (snapshotRefreshTimer !== null) lifetime.clearTimeout(snapshotRefreshTimer)
    transcriptController.dispose()
    disposeRichContent(app)
    transcriptIndex.reset()
    navigatorController.dispose()
    inspectorController.dispose()
    composerController.dispose()
    historyRewrite.dispose()
    sidebarController.dispose()
    modelPicker?.dispose()
    computerControls?.dispose()
    terminalPanel?.dispose()
    workflowSurfaceController.closeWorkflowSurface()
    attachments.dispose()
  })

  return () => lifetime.dispose()
}
