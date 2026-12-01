import { createFileIcon } from './fileIcons'
import { createWorkspaceFilePicker } from './workspaceFilePicker'
import type { FileEditorPanel } from './fileEditor'
import type { RetrievalFileTarget } from '@fluxagent/renderer/retrievalView'
import { createChildAgentPanel } from './childAgentPanel'
import { workbenchShellMarkup } from './workbenchShell'
import { revealNavigatedView } from './navigationMotion'
import { RenderLifetime } from '@fluxagent/renderer'
import { TranscriptIndex } from '@fluxos/presentation'
import {
  isBuiltInBrowserTool,
  isBuiltInComputerTool,
  stripTextToolCallMarkup,
  applyConversationViewEvent,
  applyConversationViewEvents,
  applyConversationViewSnapshot,
  type ConversationViewState,
} from '@fluxos/presentation'
import type {
  AgentAttachment,
  AgentCapabilityReference,
  AgentCapabilitySelection,
  AgentTurn,
  AnyConversationEvent,
  ApprovalPolicy,
  BrowserSystemEvent,
  BrowserSystemSnapshot,
  BrowserViewportMode,
  ChangeSummary,
  WorkbenchArtifactPreview,
  WorkbenchCommandResult,
  WorkbenchFileReference,
  WorkbenchPendingPaste,
  WorkbenchSnapshot,
  WorkStepControlAction,
  WorkflowSurfaceSpec,
} from '@fluxagent/workbench'
import type { DesktopWorkbenchEvent as WorkbenchEvent, DesktopWorkbenchSnapshot } from '../desktopTypes'

import { projectHistoryRewrite, type HistoryRewriteProjection } from '../historyRewrite'
import {
  disposeRichContent,
  renderDiffPreview,
  renderMarkdown,
} from '@fluxagent/renderer/richContent'
import { formatNumber, formatRelativeTime as formatLocalizedRelativeTime, getLocale, t, type MessageKey } from '@fluxagent/i18n'
import { describeRuntimeTask } from './runtimeTaskPresentation'
import { createComposerModelPicker } from './composerModelPicker'
import { createSettingsUpdate } from './desktopSettingsUpdate'

import { createUserProfile } from './userProfile'
import { createSettingsCenter } from './settingsCenter'
import { createProfileMenu } from './profileMenu'
import { readUiPreferences } from './desktopUiPreferences'
import type { AccountSnapshot } from '../accountTypes'
import { profileAvatarMarkup, profileColor } from './profileIdentity'
import { planCreditsLabel } from './accountCredits'

import { reasoningBudgetLabel, reasoningEffortLabel, reasoningTone } from './reasoningPresentation'
import { createCommandPalette } from './commandPalette'
import { createComputerControls } from './computerControls'
import { playTaskCompletionChime, primeTaskCompletionChime } from './taskCompletionChime'
import { modelProviderMark, normalizedModelProvider } from './modelPresentation'
import { createImageLightbox, type ImageLightbox, type ImageLightboxItem } from './imageLightbox'
import { renderVisualEvidence, visualEvidenceItems } from './visualEvidence'
import {
  conversationRenderSignature,
  hasRenderableTurnPayload,
  isHistoryRewriteUserTurn,
  isInternalRequestErrorTurn,
  latestConversationFailure,
  presentDesktopError,
} from './conversationRendering'
import {
  executionOutcomeFromWorkRunStatus,
} from '@fluxagent/renderer/executionPresentation'
import { presentWorkRun } from './workExecutionPresentation'
import {
  createTaskFlowProjection,
  projectTaskFlowSnapshot,
  type TaskFlowProjectionState,
} from './taskFlowProjection'
import { NEW_TASK_TITLE, taskDisplayTitle, visibleTaskConversations } from '../conversationPolicy'
import { createContextUsagePopover } from './contextUsagePopover'
import {
  INSPECTOR_MINIMUM_WIDTH,
  clampInspectorWidth as clampInspectorWidthValue,
  defaultInspectorWidth as defaultInspectorWidthValue,
  inspectorDismissTriggerX,
  inspectorDragWidthMode,
  inspectorWidthFromKey,
  inspectorWidthFromRatio,
  inspectorWidthRatio,
  maximumInspectorWidth as maximumInspectorWidthValue,
  shouldDismissInspectorAtPointer,
  type InspectorWidthMode,
} from './inspectorResize'
import { shouldPlayTaskCompletionSound } from '../taskCompletionSound'
import {
  adjacentInspectorTabId,
  inspectorTabLayout,
  reorderInspectorTabIds,
} from './inspectorTabs'
import {
  renderActivityPanel,
  renderContextPanel,
  renderGitPanel,
} from './workbenchPanels'
import { TranscriptViewport, type TranscriptViewportAnchor } from './transcriptViewport'
import { createConversationNavigatorMarkers } from './conversationNavigatorView'
import {
  createFallbackLinearMessage,
  createTaskExecutionFlowRenderer,
} from '@fluxagent/renderer/taskExecutionFlow'
import { SerializedAsyncQueue, SingleFlightGuard } from './interactionConcurrency'
import { createWorkspaceTaskList } from './workspaceTaskList'
import { projectWorkspaceConversationGroups, UNGROUPED_WORKSPACE_KEY } from './workspaceConversationProjection'
import { createTerminalPanel } from './terminalPanel'
import { presentComposerRunButton, type ComposerRunButtonPresentation } from './composerRunButton'
import { openWorkspaceDialog } from './workspaceDialog'
import { createVpsWorkspacePicker } from './vpsWorkspacePicker'
import { createWorkbenchDialog } from './workbenchDialog'
import {
  activeConversationNavigatorIndices,
  conversationNavigatorMinimumItems,
  conversationNavigatorDirectory,
} from './conversationNavigator'
import { artifactIconName } from '@fluxagent/renderer/brandIcons'
import { icon, approvalPolicyIcon } from './workbenchIcons'
// Run states during which managed calls may still be settling on the account service.
const ACTIVE_RUN_STATUSES = new Set(['running', 'paused', 'awaiting-action'])

type InspectorTab = 'activity' | 'outputs' | 'browser' | 'terminal' | 'files' | 'context' | 'git' | 'agents'
type InspectorPanelTab = {
  id: string
  kind: 'module' | 'browser' | 'artifact' | 'change' | 'file' | 'landing'
  inspectorTab: InspectorTab
  title: string
  iconName: string
  isPreview?: boolean
  browserTabId?: string
  artifactId?: string
  change?: ChangeSummary
  file?: RetrievalFileTarget
  workspacePath?: string
}

const INSPECTOR_PRIMARY_NAVIGATION: ReadonlyArray<{ tab: InspectorTab; label: string; iconName: string }> = [
  { tab: 'browser', label: t('workbench.nav.browser'), iconName: 'browser' },
]

const INSPECTOR_UTILITY_NAVIGATION: ReadonlyArray<{ tab: InspectorTab; label: string; iconName: string }> = [
  { tab: 'terminal', label: t('desktop.terminal'), iconName: 'terminal' },
  { tab: 'files', label: t('workbench.inspector.file'), iconName: 'folder' },
  { tab: 'agents', label: t('workbench.nav.agents'), iconName: 'parallel' },
  { tab: 'context', label: t('workbench.nav.context'), iconName: 'context' },
  { tab: 'git', label: t('workbench.nav.git'), iconName: 'git' },
]

const capabilityNameOverrides: Readonly<Record<string, string>> = {
  'office-workagent': t('workbench.capability.officeWorkagent'),
}

function capabilityDisplayName(capability: AgentCapabilityReference): string {
  return capabilityNameOverrides[capability.id] || capability.name || capability.id
}
function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]!)
}

export function mountWorkbench(app: HTMLDivElement): () => void {
  const lifetime = new RenderLifetime()
  let snapshotPaintFrame: number | null = null
  let transcriptPaintFrame: number | null = null
  let conversationDeltaTimer: number | null = null
  const STREAM_DELIVERY_WINDOW_MS = 30
  const platform = navigator.platform || navigator.userAgent
  document.documentElement.classList.toggle('platform-macos', /Mac/i.test(platform))
  const bridge = window.fluxAgentDesktop
  const hasAccount = bridge?.edition === 'official'
  app.innerHTML = workbenchShellMarkup(INSPECTOR_PRIMARY_NAVIGATION, INSPECTOR_UTILITY_NAVIGATION, hasAccount)
  const childPanel = bridge ? createChildAgentPanel(app, bridge, { open: () => {
    inspectorUserFullWidth = false
    openInspector('agents')
    setInspectorWidth(Math.max(440, inspectorMainContentWidth() * 0.56), false, 'regular')
  } }) : undefined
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
  const sidebarCollapsedStorageKey = 'fluxagent.sidebar.collapsed:v1'
  const composerActionGuard = new SingleFlightGuard()
  const draftRecordQueue = new SerializedAsyncQueue()
  const conversationNavigationGuard = new SingleFlightGuard()
  let currentSnapshot: WorkbenchSnapshot | null = null
  let initialSnapshotPainted = false
  let indexedExecution: WorkbenchSnapshot['activity']['execution'] | null = null
  let indexedRuns = new Map<string, WorkbenchSnapshot['activity']['execution']['runs'][number]>()
  function resolveExecutionRun(runId: string) {
    const execution = currentSnapshot?.activity.execution
    if (execution !== indexedExecution) {
      indexedExecution = execution || null
      indexedRuns = new Map(execution?.runs.map(run => [run.id, run]) || [])
    }
    return indexedRuns.get(runId)
  }
  let renderedConversationMode: boolean | undefined
  let pendingSnapshotPaint: { conversationChanged: boolean; renderConversation: boolean } | null = null
  let closeSidebarMenu: ((restoreFocus?: boolean) => void) | null = null
  let workflowSurface: HTMLElement | null = null
  let workflowSurfaceRequestId = ''
  let workflowSurfaceReturnFocus: HTMLElement | null = null
  let currentInspectorTab: InspectorTab = 'activity'
  let inspectorEntryTrigger: HTMLButtonElement | null = null
  let inspectorFilePicker: { workspacePath: string; element: HTMLElement } | undefined
  let inspectorPanelTabs: InspectorPanelTab[] = []
  let activeInspectorPanelTabId: string | null = null
  let inspectorUserFullWidth = false
  let selectedArtifactId: string | null = null
  let selectedWorkRunId: string | null = null
  const inspectorLandingPanels = new Map<string, HTMLElement>()
  lifetime.add(() => inspectorLandingPanels.clear())
  const fileEditorPanels = new Map<string, FileEditorPanel>()
  const fileEditorLoads = new Set<string>()
  lifetime.add(() => { for (const panel of fileEditorPanels.values()) panel.dispose(); fileEditorPanels.clear() })
  const artifactPreviewCache = new Map<string, WorkbenchArtifactPreview>()
  const artifactThumbnailCache = new Map<string, Promise<WorkbenchArtifactPreview>>()
  const attachmentPreviewCache = new Map<string, Promise<{ mode: 'image'; dataUrl: string }>>()
  const attachmentThumbnailCache = new Map<string, Promise<{ mode: 'image'; dataUrl: string }>>()
  const pendingAttachmentThumbnails = new WeakMap<HTMLElement, { image: HTMLImageElement; path: string }>()
  const attachmentThumbnailObserver = typeof IntersectionObserver === 'undefined'
    ? null
    : new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const host = entry.target as HTMLElement
          const pending = pendingAttachmentThumbnails.get(host)
          attachmentThumbnailObserver?.unobserve(host)
          pendingAttachmentThumbnails.delete(host)
          if (pending) void loadAttachmentThumbnailNow(host, pending.image, pending.path)
        }
      }, { root: transcript, rootMargin: '240px 0px' })
  let artifactPreviewLoading = false
  let imageLightbox: ImageLightbox | null = null
  let canonicalTaskFlowForce = false
  let submissionPending = false
  let submissionPauseRequested = false
  let activeTaskStartedAt = 0
  let pendingConversationDeltas: AnyConversationEvent[] = []
  let taskFlowProjection: TaskFlowProjectionState | null = null
  let conversationView: ConversationViewState | null = null
  const transcriptIndex = new TranscriptIndex()
  const liveTurnCache = transcriptIndex.turns

  const taskExecutionFlowRenderer = createTaskExecutionFlowRenderer(transcript, {
    onContentUnmount(element) {
      for (const thumbnail of [element, ...element.querySelectorAll<HTMLElement>('[data-attachment-path]')]) {
        if (!thumbnail.dataset.attachmentPath) continue
        attachmentThumbnailObserver?.unobserve(thumbnail)
        pendingAttachmentThumbnails.delete(thumbnail)
      }
    },
    onDisclosureToggle: preserveTaskFoldViewport,
    onLayoutChange: scheduleConversationNavigatorSync,
    createInput: node => {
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
      // Runtime status/sequence changes must not replace a message or its editor.
      if (editingTurnId && row.dataset.turnId === editingTurnId) return true
      const turn = node.turnId ? liveTurnCache.get(node.turnId) : undefined
      return Boolean(turn && row.dataset.inputSignature === conversationRenderSignature([turn]))
    },
    createAnswer: (node, presentation) => {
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
        createImagePreview: attachment => createToolImagePreview(attachment),
      }
    },
    resolveTurn: turnId => liveTurnCache.get(turnId)
      || currentSnapshot?.conversation.turns.find(turn => turn.id === turnId),
    resolveRun: resolveExecutionRun,
    nodeVersion: node => String(node.callId
      ? transcriptIndex.toolVersion(node.invocationId || node.callId)
      : node.turnId ? transcriptIndex.turnVersion(node.turnId) : 0),
  })
  let draftTimer: number | null = null
  let draftAttachments: AgentAttachment[] = []
  let draftFiles: WorkbenchFileReference[] = []
  let pendingPastes: WorkbenchPendingPaste[] = []
  let draftCapabilities: AgentCapabilityReference[] = []
  let snapshotRefreshTimer: number | null = null
  let snapshotRefreshInFlight = false
  let snapshotRefreshPending = false
  let renderedTranscriptVersion = -1
  let renderedConversationListSignature = ''
  const workspaceTaskQuery = ''
  let expandedWorkspaceTaskGroups = new Set<string>()
  let currentWorkspaceTaskGroupKey = ''
  const workspaceOrderStorageKey = 'fluxagent.workspace-groups.order'
  let workspaceOrder: string[] = (() => {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(workspaceOrderStorageKey) || '[]')
      return Array.isArray(stored) ? [...new Set(stored.filter((key): key is string => typeof key === 'string'))] : []
    } catch { return [] }
  })()
  const workspaceGroupExpansionStorageKey = 'fluxagent.workspace-groups.expansion'
  let workspaceGroupExpansion: Record<string, boolean> = (() => {
    try {
      const stored = JSON.parse(localStorage.getItem(workspaceGroupExpansionStorageKey) || '{}')
      return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored as Record<string, boolean> : {}
    } catch {
      return {}
    }
  })()
  let browserSnapshot: BrowserSystemSnapshot | null = null
  let lastAutoOpenedBrowserToolCallId = ''
  let browserVisibleBeforeFullScreen = false
  let browserInspectorOpenBeforeFullScreen = false
  let fullScreenSurfaceDepth = 0
  let browserBoundsFrame: number | null = null
  let inspectorChromeResizeFrame: number | null = null
  const liveToolCalls = transcriptIndex.calls
  const liveToolResults = transcriptIndex.results
  let pendingOptimisticUserElement: HTMLElement | null = null
  let pendingOptimisticUserPrompt = ''
  let pendingOptimisticInputId = ''
  let pendingOptimisticKnownTurnIds = new Set<string>()
  let editingTurnId = ''
  let cancelMessageEditor: (() => void) | null = null
  let pendingConversationRender = false
  let resendingTurnId = ''
  let historyRewriteRevision = 0
  let historyRewriteOptimisticTurn: AgentTurn | null = null
  let pendingConversationNavigationId = ''
  let conversationTransitionKind: 'switch' | 'new' | null = null
  let conversationTransitionTargetId = ''
  let conversationBeforeTransition: string | undefined
  let conversationTransitionSource: HTMLElement | null = null
  let conversationTransitionSequence = 0
  let activeConversationTransitionId = 0
  const workbenchDialog = createWorkbenchDialog(app)
  const openWorkbenchDialog = workbenchDialog.open
  lifetime.add(workbenchDialog.dispose)
  const transcriptViewport = new TranscriptViewport(transcript, scheduleConversationNavigatorSync)
  lifetime.add(() => transcriptViewport.dispose())
  let conversationNavigatorSyncFrame: number | null = null
  let conversationNavigatorActiveIndex = -1
  let conversationNavigatorScrub: { pointerId: number; index: number; moved: boolean } | null = null
  let conversationNavigatorStructureSignature = ''
  let conversationNavigatorPreviewIndex: number | undefined
  let conversationNavigatorActiveIndices = new Set<number>()
  let visualEvidenceConversationId = ''
  let visualEvidenceArtifacts: unknown = null
  let visualEvidenceExecution: unknown = null
  let visualEvidenceMountedSignature = ''
  let conversationNavigatorEntries: Array<{
    marker?: HTMLButtonElement
    nodeId: string
    turnId?: string
    answerNodeId?: string
    offsetTop: number
    title: string
    summary: string
  }> = []
  const inspectorWidthStorageKey = 'fluxagent.inspector.right-panel-width:v3'
  let regularInspectorWidthRatio = inspectorWidthRatio(
    defaultInspectorWidthValue(inspectorMainContentWidth(), window.innerHeight),
    inspectorMainContentWidth(),
  )
  let browserLayoutMode: BrowserViewportMode = 'portrait'

  function setSidebarCollapsed(collapsed: boolean, persist = true) {
    shell.classList.toggle('sidebar-collapsed', collapsed)
    sidebarToggle.setAttribute('aria-pressed', String(collapsed))
    sidebarToggle.setAttribute('aria-label', collapsed ? t('workbench.sidebar.expand') : t('workbench.sidebar.collapse'))
    sidebarToggle.title = collapsed ? t('workbench.sidebar.expand') : t('workbench.sidebar.collapse')
    sidebarToggle.innerHTML = icon(collapsed ? 'sidebarExpand' : 'sidebarCollapse')
    if (persist) {
      try { window.localStorage.setItem(sidebarCollapsedStorageKey, String(collapsed)) } catch {}
    }
  }

  let initialSidebarCollapsed = false
  try { initialSidebarCollapsed = window.localStorage.getItem(sidebarCollapsedStorageKey) === 'true' } catch {}
  shell.classList.add('sidebar-state-initializing')
  setSidebarCollapsed(initialSidebarCollapsed, false)
  lifetime.frame(() => shell.classList.remove('sidebar-state-initializing'))

  function inspectorWidthModeForTab(tab: InspectorTab): InspectorWidthMode {
    return inspectorUserFullWidth || (tab === 'browser' && browserLayoutMode === 'landscape')
      ? 'full'
      : 'regular'
  }

  function currentInspectorWidthMode(): InspectorWidthMode {
    return inspectorWidthModeForTab(currentInspectorTab)
  }

  function inspectorMainContentWidth(): number {
    return workbenchSurface.clientWidth
  }

  function maximumInspectorWidth(mode: InspectorWidthMode = currentInspectorWidthMode()): number {
    return maximumInspectorWidthValue(inspectorMainContentWidth(), mode)
  }

  function defaultInspectorWidth(): number {
    return defaultInspectorWidthValue(inspectorMainContentWidth(), window.innerHeight)
  }

  function clampInspectorWidth(value: number, mode: InspectorWidthMode = currentInspectorWidthMode()): number {
    return clampInspectorWidthValue(value, inspectorMainContentWidth(), mode)
  }

  function setInspectorWidth(value: number, persist = false, mode: InspectorWidthMode = currentInspectorWidthMode()) {
    const width = clampInspectorWidth(value, mode)
    shell.style.setProperty('--work-panel-width', `${width}px`)
    shell.classList.toggle('inspector-full-width', mode === 'full')
    mainPanel.inert = mode === 'full' && shell.classList.contains('inspector-open')
    inspectorResizeHandle.setAttribute('aria-valuemin', String(INSPECTOR_MINIMUM_WIDTH))
    inspectorResizeHandle.setAttribute('aria-valuemax', String(Math.round(maximumInspectorWidth(mode))))
    inspectorResizeHandle.setAttribute('aria-valuenow', String(width))
    inspectorResizeHandle.setAttribute('aria-valuetext', mode === 'full' ? t('workbench.inspector.fullscreen') : t('workbench.inspector.width', { width: formatNumber(width) }))
    if (persist && mode === 'regular') {
      regularInspectorWidthRatio = inspectorWidthRatio(width, inspectorMainContentWidth(), mode)
      try { window.localStorage.setItem(inspectorWidthStorageKey, String(regularInspectorWidthRatio)) } catch { /* storage may be unavailable */ }
    }
    scheduleBrowserBoundsSync()
  }

  function applyInspectorWidthForTab(tab: InspectorTab) {
    const mode = inspectorWidthModeForTab(tab)
    setInspectorWidth(
      mode === 'full'
        ? maximumInspectorWidth(mode)
        : inspectorWidthFromRatio(regularInspectorWidthRatio, inspectorMainContentWidth(), mode),
      false,
      mode,
    )
  }

  function applyInspectorWidthForCurrentTab() {
    applyInspectorWidthForTab(currentInspectorTab)
  }

  try {
    const storedInspectorWidth = Number(window.localStorage.getItem(inspectorWidthStorageKey))
    regularInspectorWidthRatio = Number.isFinite(storedInspectorWidth) && storedInspectorWidth >= 0
      ? storedInspectorWidth <= 1
        ? storedInspectorWidth
        : inspectorWidthRatio(storedInspectorWidth, inspectorMainContentWidth())
      : inspectorWidthRatio(defaultInspectorWidth(), inspectorMainContentWidth())
  } catch {
    regularInspectorWidthRatio = inspectorWidthRatio(defaultInspectorWidth(), inspectorMainContentWidth())
  }
  setInspectorWidth(inspectorWidthFromRatio(regularInspectorWidthRatio, inspectorMainContentWidth()), false, 'regular')

  function showToast(message: string) {
    if (lifetime.disposed) return
    toast.textContent = message
    toast.classList.add('visible')
    lifetime.timeout(() => toast.classList.remove('visible'), 2400)
  }

  function cachedValue<K, V>(cache: Map<K, V>, key: K): V | undefined {
    const value = cache.get(key)
    if (value === undefined) return undefined
    cache.delete(key)
    cache.set(key, value)
    return value
  }

  function cacheValue<K, V>(cache: Map<K, V>, key: K, value: V, limit: number): V {
    cache.delete(key)
    cache.set(key, value)
    while (cache.size > limit) {
      const oldest = cache.keys().next().value as K | undefined
      if (oldest === undefined) break
      cache.delete(oldest)
    }
    return value
  }

  async function loadArtifactPreview(artifactId: string, purpose: 'thumbnail' | 'full' = 'full'): Promise<WorkbenchArtifactPreview> {
    if (purpose === 'thumbnail') {
      const cached = cachedValue(artifactThumbnailCache, artifactId)
      if (cached) return cached
      if (!bridge) throw new Error(t('workbench.bridge.unavailable'))
      const request = bridge.previewArtifact(artifactId, 'thumbnail')
      cacheValue(artifactThumbnailCache, artifactId, request, 48)
      request.catch(() => artifactThumbnailCache.delete(artifactId))
      return request
    }
    const cached = cachedValue(artifactPreviewCache, artifactId)
    if (cached) return cached
    if (!bridge) throw new Error(t('workbench.bridge.unavailable'))
    return cacheValue(artifactPreviewCache, artifactId, await bridge.previewArtifact(artifactId, 'full'), 3)
  }

  function loadAttachmentPreview(path: string, purpose: 'thumbnail' | 'full' = 'full'): Promise<{ mode: 'image'; dataUrl: string }> {
    const cache = purpose === 'thumbnail' ? attachmentThumbnailCache : attachmentPreviewCache
    const cached = cachedValue(cache, path)
    if (cached) return cached
    if (!bridge) return Promise.reject(new Error(t('workbench.bridge.unavailable')))
    const preview = bridge.previewImageAttachment(path, purpose)
    cacheValue(cache, path, preview, purpose === 'thumbnail' ? 48 : 3)
    preview.catch(() => cache.delete(path))
    return preview
  }

  function attachmentLightboxItems(attachments: AgentAttachment[]): ImageLightboxItem[] {
    return attachments.filter(attachment => attachment.type === 'image').map(attachment => ({
      id: attachment.id,
      title: attachment.filename,
      detail: t('workbench.attachment.userImage'),
      source: { kind: 'attachment', path: attachment.path },
    }))
  }

  function createToolImagePreview(attachment: AgentAttachment): HTMLElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'tool-image-preview'
    button.title = t('workbench.attachment.viewImage', { filename: attachment.filename })
    button.setAttribute('aria-label', button.title)
    const image = document.createElement('img')
    image.alt = attachment.filename
    image.decoding = 'async'
    button.append(image)
    hydrateAttachmentThumbnail(button, image, attachment.path)
    button.onclick = () => imageLightbox?.open([{
      id: attachment.id, title: attachment.filename,
      source: { kind: 'attachment', path: attachment.path },
    }])
    return button
  }

  function evidenceLightboxItems(items: ReturnType<typeof visualEvidenceItems>): ImageLightboxItem[] {
    return items.map(item => ({
      id: item.artifactId,
      title: item.title,
      detail: item.detail || t(item.source === 'browser' ? 'workbench.attachment.browserScreenshot' : 'workbench.attachment.computerAction'),
      source: { kind: 'artifact', artifactId: item.artifactId },
    }))
  }

  async function loadAttachmentThumbnailNow(host: HTMLElement, image: HTMLImageElement, path: string): Promise<void> {
    try {
      const preview = await loadAttachmentPreview(path, 'thumbnail')
      if (!host.isConnected || host.dataset.attachmentPath !== path) return
      image.src = preview.dataUrl
      if (typeof image.decode === 'function') await image.decode()
      if (!host.isConnected || host.dataset.attachmentPath !== path) return
      host.classList.remove('loading', 'failed')
    } catch {
      if (host.dataset.attachmentPath === path) host.classList.add('failed')
    }
  }

  function hydrateAttachmentThumbnail(host: HTMLElement, image: HTMLImageElement, path: string, eager = false) {
    host.classList.add('loading')
    host.dataset.attachmentPath = path
    if (eager || !attachmentThumbnailObserver) {
      void loadAttachmentThumbnailNow(host, image, path)
      return
    }
    pendingAttachmentThumbnails.set(host, { image, path })
    attachmentThumbnailObserver.observe(host)
  }

  imageLightbox = createImageLightbox({
    loadPreview: item => item.source.kind === 'artifact'
      ? loadArtifactPreview(item.source.artifactId)
      : loadAttachmentPreview(item.source.path),
    exportImage: item => item.source.kind === 'artifact'
      ? bridge?.exportArtifact(item.source.artifactId) || Promise.resolve(null)
      : bridge?.exportImageAttachment(item.source.path) || Promise.resolve(null),
    notify: showToast,
  })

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

  function activeBrowserTab() {
    const panelTab = activeInspectorPanelTab()
    const browserTabId = panelTab?.kind === 'browser' ? panelTab.browserTabId : browserSnapshot?.activeTabId
    return browserSnapshot?.tabs.find(tab => tab.id === browserTabId) || null
  }

  function browserActivityText(snapshot: BrowserSystemSnapshot): string {
    if (!snapshot.activity) return ''
    return t(`workbench.browser.activity.${snapshot.activity.phase}` as MessageKey)
  }

  function updateBrowserActivity(element: HTMLElement, snapshot: BrowserSystemSnapshot) {
    const label = browserActivityText(snapshot)
    element.hidden = !label
    element.classList.toggle('active', Boolean(label))
    const copy = element.querySelector<HTMLElement>('span:last-child')
    if (copy) copy.textContent = label
  }

  function setInspectorModuleMenu(open: boolean) {
    inspectorModuleMenu.classList.toggle('visible', open)
    inspectorModuleMenu.setAttribute('aria-hidden', String(!open))
    inspectorModuleMenuToggle.setAttribute('aria-expanded', String(open))
    scheduleBrowserBoundsSync()
  }

  function inspectorModuleDescriptor(tab: InspectorTab): InspectorPanelTab {
    const item = [...INSPECTOR_PRIMARY_NAVIGATION, ...INSPECTOR_UTILITY_NAVIGATION]
      .find(candidate => candidate.tab === tab) || INSPECTOR_PRIMARY_NAVIGATION[0]
    return {
      id: `module:${tab}`,
      kind: 'module',
      inspectorTab: tab,
      title: item.label,
      iconName: item.iconName,
    }
  }

  function activeInspectorPanelTab(): InspectorPanelTab | null {
    return inspectorPanelTabs.find(tab => tab.id === activeInspectorPanelTabId) || null
  }

  function reflectActiveInspectorPanelTab() {
    const tab = activeInspectorPanelTab()
    if (!tab) return
    currentInspectorTab = tab.inspectorTab
    selectedArtifactId = tab.kind === 'artifact' ? tab.artifactId || null : null
  }

  function ensureInspectorPanelTab(tab: InspectorPanelTab): InspectorPanelTab {
    const existing = inspectorPanelTabs.find(candidate => candidate.id === tab.id)
    if (existing) {
      const preservePinnedState = tab.isPreview === true && existing.isPreview === false
      Object.assign(existing, tab)
      if (preservePinnedState) existing.isPreview = false
      return existing
    }
    if (tab.isPreview) {
      const previewIndex = inspectorPanelTabs.findIndex(candidate => candidate.isPreview)
      if (previewIndex !== -1) {
        inspectorPanelTabs.splice(previewIndex, 1, tab)
        return tab
      }
    }
    inspectorPanelTabs.push(tab)
    return tab
  }

  function renderInspectorSelection(previousId: string | null, wasOpen: boolean) {
    renderInspector()
    if (wasOpen && previousId !== activeInspectorPanelTabId) {
      revealNavigatedView(inspectorContent.hidden ? terminalPanelElement.querySelector('.terminal-stage') : inspectorContent)
    }
  }

  function activateInspectorPanelTab(tabId: string) {
    const tab = inspectorPanelTabs.find(candidate => candidate.id === tabId)
    if (!tab) return
    const wasOpen = shell.classList.contains('inspector-open')
    const previousId = activeInspectorPanelTabId
    activeInspectorPanelTabId = tab.id
    reflectActiveInspectorPanelTab()
    if (tab.inspectorTab !== 'browser') browserLayoutMode = 'portrait'
    if (tab.kind === 'browser' && tab.browserTabId && browserSnapshot?.activeTabId !== tab.browserTabId) {
      void bridge?.browserActivateTab(tab.browserTabId).then(renderBrowserSnapshot).catch(error => showToast(errorMessage(error)))
    }
    if (wasOpen) applyInspectorWidthForCurrentTab()
    renderInspectorSelection(previousId, wasOpen)
  }

  function syncInspectorBrowserTabs(snapshot: BrowserSystemSnapshot) {
    const browserTabIds = new Set(snapshot.tabs.map(tab => `browser:${tab.id}`))
    const previousIds = inspectorPanelTabs.map(tab => tab.id)
    const previousActiveTab = activeInspectorPanelTab()
    inspectorPanelTabs = inspectorPanelTabs.filter(tab => tab.kind !== 'browser' || tab.id === 'browser:new' || browserTabIds.has(tab.id))
    if (snapshot.tabs.length > 0) inspectorPanelTabs = inspectorPanelTabs.filter(tab => tab.id !== 'browser:new')
    for (const browserTab of snapshot.tabs) {
      ensureInspectorPanelTab({
        id: `browser:${browserTab.id}`,
        kind: 'browser',
        inspectorTab: 'browser',
        title: browserTab.crashed ? t('workbench.browser.pageStopped') : browserTab.title || t('workbench.browser.newTab'),
        iconName: 'browser',
        browserTabId: browserTab.id,
      })
    }
    if (previousActiveTab?.kind === 'browser') {
      const activeBrowserId = snapshot.activeTabId ? `browser:${snapshot.activeTabId}` : null
      if (activeBrowserId && inspectorPanelTabs.some(tab => tab.id === activeBrowserId)) activeInspectorPanelTabId = activeBrowserId
      else if (!inspectorPanelTabs.some(tab => tab.id === activeInspectorPanelTabId)) {
        activeInspectorPanelTabId = adjacentInspectorTabId(previousIds, previousActiveTab.id)
      }
    }
    if (activeInspectorPanelTabId && !inspectorPanelTabs.some(tab => tab.id === activeInspectorPanelTabId)) {
      activeInspectorPanelTabId = inspectorPanelTabs[0]?.id || null
    }
    reflectActiveInspectorPanelTab()
    if (inspectorPanelTabs.length === 0 && shell.classList.contains('inspector-open')) closeInspector()
  }

  async function closeInspectorPanelTab(tabId: string) {
    const tab = inspectorPanelTabs.find(candidate => candidate.id === tabId)
    if (!tab) return
    inspectorLandingPanels.delete(tabId)
    const filePanel = fileEditorPanels.get(tabId)
    if (filePanel?.dirty && !await openWorkbenchDialog({ title: t('workbench.browser.unsavedTitle'), message: t('workbench.browser.unsavedMessage'), confirmLabel: t('workbench.browser.discardAndClose'), danger: true })) return
    if (filePanel) { filePanel.dispose(); fileEditorPanels.delete(tabId) }
    if (tab.kind === 'browser' && tab.browserTabId) {
      if (!bridge) {
        showToast(t('workbench.bridge.unavailable'))
        return
      }
      try {
        renderBrowserSnapshot(await bridge.browserCloseTab(tab.browserTabId))
      } catch (error) {
        showToast(errorMessage(error))
      }
      return
    }
    const tabIds = inspectorPanelTabs.map(candidate => candidate.id)
    const nextActiveTabId = activeInspectorPanelTabId === tabId
      ? adjacentInspectorTabId(tabIds, tabId)
      : activeInspectorPanelTabId
    inspectorPanelTabs = inspectorPanelTabs.filter(candidate => candidate.id !== tabId)
    if (inspectorPanelTabs.length === 0) {
      activeInspectorPanelTabId = null
      closeInspector()
      return
    }
    if (nextActiveTabId) activateInspectorPanelTab(nextActiveTabId)
    else renderInspectorChrome()
    lifetime.frame(() => inspectorTabs.querySelector<HTMLButtonElement>('.inspector-tab-slot.active .inspector-tab')?.focus())
  }

  let inspectorDraggingTabId: string | null = null

  function beginInspectorTabDrag(tabId: string, event: PointerEvent) {
    if (event.button !== 0 || (event.target as Element | null)?.closest('.inspector-tab-close')) return
    const startX = event.clientX
    let moved = false
    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== event.pointerId) return
      if (!moved && Math.abs(moveEvent.clientX - startX) < 5) return
      moved = true
      inspectorDraggingTabId = tabId
      const target = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY)?.closest<HTMLElement>('.inspector-tab-slot')
      const targetTabId = target?.dataset.tabId
      if (!targetTabId || targetTabId === tabId) return
      const orderedIds = reorderInspectorTabIds(inspectorPanelTabs.map(tab => tab.id), tabId, targetTabId)
      inspectorPanelTabs = orderedIds.map(id => inspectorPanelTabs.find(tab => tab.id === id)!).filter(Boolean)
      renderInspectorChrome()
    }
    const finish = (finishEvent: PointerEvent) => {
      if (finishEvent.pointerId !== event.pointerId) return
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      inspectorDraggingTabId = null
      if (moved) renderInspectorChrome()
    }
    lifetime.listen(window, 'pointermove', move)
    lifetime.listen(window, 'pointerup', finish)
    lifetime.listen(window, 'pointercancel', finish)
  }

  function renderInspectorChrome() {
    const activePanelTab = activeInspectorPanelTab()
    const tabFocused = Boolean(inspectorTabs.querySelector('.inspector-tab:focus'))
    inspectorPanel.classList.toggle('inspector-landing-mode', !activePanelTab)
    const fallbackWidth = Math.max(180, inspectorPanel.getBoundingClientRect().width - 156)
    const layout = inspectorTabLayout(
      inspectorPanelTabs.map(tab => tab.id),
      activeInspectorPanelTabId,
      inspectorTabs.clientWidth || fallbackWidth,
    )
    const layoutById = new Map(layout.map(item => [item.id, item]))
    const fragment = document.createDocumentFragment()
    for (const panelTab of inspectorPanelTabs) {
      const panelTabIndex = inspectorPanelTabs.indexOf(panelTab)
      const item = layoutById.get(panelTab.id)
      const slot = document.createElement('div')
      slot.className = `inspector-tab-slot${panelTab.id === activeInspectorPanelTabId ? ' active' : ''}${panelTab.id === inspectorDraggingTabId ? ' dragging' : ''}`
      slot.dataset.tabId = panelTab.id
      slot.dataset.preview = String(panelTab.isPreview === true)
      slot.dataset.closeAvailable = String(panelTab.id === activeInspectorPanelTabId || (item?.width || 0) >= 100)
      slot.style.width = `${item?.width || 132}px`
      const tab = document.createElement('button')
      tab.className = 'inspector-tab'
      tab.type = 'button'
      tab.title = panelTab.title
      tab.setAttribute('role', 'tab')
      tab.setAttribute('aria-selected', String(panelTab.id === activeInspectorPanelTabId))
      tab.setAttribute('aria-label', panelTab.title)
      tab.setAttribute('aria-controls', panelTab.inspectorTab === 'terminal' ? 'terminal-panel' : 'inspector-content')
      const browserState = panelTab.browserTabId
        ? browserSnapshot?.tabs.find(candidate => candidate.id === panelTab.browserTabId)
        : null
      const glyph = document.createElement('span')
      glyph.className = `inspector-tab-icon${browserState?.loading ? ' loading' : ''}`
      if (panelTab.kind === 'file' && panelTab.file) glyph.append(createFileIcon(panelTab.file.path))
      else glyph.innerHTML = icon(panelTab.iconName)
      const title = document.createElement('span')
      title.className = `inspector-tab-title${item?.showsTitle === false ? ' hidden-title' : ''}`
      title.textContent = panelTab.title + (fileEditorPanels.get(panelTab.id)?.dirty ? ' •' : '')
      const close = document.createElement('button')
      close.className = 'inspector-tab-close'
      close.type = 'button'
      close.title = `${t('common.close')} ${panelTab.title}`
      close.setAttribute('aria-label', close.title)
      close.innerHTML = icon('close')
      close.addEventListener('pointerdown', closeEvent => closeEvent.stopPropagation())
      close.addEventListener('click', closeEvent => {
        closeEvent.stopPropagation()
        void closeInspectorPanelTab(panelTab.id)
      })
      tab.append(glyph, title)
      tab.addEventListener('click', () => activateInspectorPanelTab(panelTab.id))
      tab.addEventListener('dblclick', () => {
        if (!panelTab.isPreview) return
        panelTab.isPreview = false
        renderInspectorChrome()
      })
      tab.addEventListener('keydown', keyEvent => {
        if (keyEvent.key !== 'ArrowLeft' && keyEvent.key !== 'ArrowRight' && keyEvent.key !== 'Home' && keyEvent.key !== 'End') return
        const direction = keyEvent.key === 'ArrowLeft' ? -1 : keyEvent.key === 'ArrowRight' ? 1 : 0
        const nextIndex = keyEvent.key === 'Home'
          ? 0
          : keyEvent.key === 'End'
            ? inspectorPanelTabs.length - 1
            : (panelTabIndex + direction + inspectorPanelTabs.length) % inspectorPanelTabs.length
        const nextTab = inspectorPanelTabs[nextIndex]
        if (!nextTab) return
        keyEvent.preventDefault()
        activateInspectorPanelTab(nextTab.id)
        lifetime.frame(() => inspectorTabs.querySelector<HTMLButtonElement>(`.inspector-tab-slot[data-tab-id="${CSS.escape(nextTab.id)}"] .inspector-tab`)?.focus())
      })
      tab.addEventListener('auxclick', auxEvent => {
        if (auxEvent.button !== 1) return
        auxEvent.preventDefault()
        void closeInspectorPanelTab(panelTab.id)
      })
      slot.addEventListener('pointerdown', dragEvent => beginInspectorTabDrag(panelTab.id, dragEvent))
      slot.append(tab, close)
      const nextPanelTab = inspectorPanelTabs[panelTabIndex + 1]
      if (nextPanelTab && panelTab.id !== activeInspectorPanelTabId && nextPanelTab.id !== activeInspectorPanelTabId) {
        const separator = document.createElement('span')
        separator.className = 'inspector-tab-separator'
        separator.setAttribute('aria-hidden', 'true')
        slot.append(separator)
      }
      fragment.append(slot)
    }
    inspectorTabs.replaceChildren(fragment)
    if (tabFocused) inspectorTabs.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true })
    lifetime.frame(() => inspectorTabs.querySelector<HTMLElement>('.inspector-tab-slot.active')?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' }))

    if (browserSnapshot) updateBrowserActivity(inspectorBrowserActivity, browserSnapshot)
    else inspectorBrowserActivity.hidden = true
    inspectorModuleMenu.querySelectorAll<HTMLButtonElement>('.inspector-module-option[data-tab]').forEach(option => {
      const selected = option.dataset.tab === currentInspectorTab
      option.classList.toggle('active', selected)
      option.setAttribute('aria-checked', String(selected))
    })
  }

  function navigateBrowserAddress(value: string, tabId?: string) {
    const address = value.trim()
    if (!address) return
    void bridge?.browserNavigate(address, tabId).then(renderBrowserSnapshot).catch(error => showToast(errorMessage(error)))
  }

  function scheduleBrowserBoundsSync() {
    if (!bridge || !browserSnapshot?.visible) return
    if (browserBoundsFrame !== null) lifetime.cancelFrame(browserBoundsFrame)
    browserBoundsFrame = lifetime.frame(() => {
      browserBoundsFrame = null
      // Native browser views sit above DOM menus, so clear their bounds while the menu is open.
      const surface = currentInspectorTab === 'browser'
        && shell.classList.contains('inspector-open')
        && !inspectorModuleMenu.classList.contains('visible')
        ? inspectorContent.querySelector<HTMLElement>('.inspector-browser-surface')
        : null
      const rect = surface?.getBoundingClientRect()
      const bounds = !rect || rect.width < 2 || rect.height < 2
        ? { x: 0, y: 0, width: 0, height: 0 }
        : { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
      void bridge.browserSetBounds(bounds)
        .catch(error => showToast(errorMessage(error)))
    })
  }

  function updateInspectorBrowser(snapshot: BrowserSystemSnapshot): boolean {
    if (!shell.classList.contains('inspector-open') || currentInspectorTab !== 'browser') return false
    renderInspectorChrome()
    const panel = inspectorContent.querySelector<HTMLElement>('.inspector-browser')
    const active = activeBrowserTab()
    if (!panel || !snapshot.visible || !active) return false
    const back = panel.querySelector<HTMLButtonElement>('[data-browser-command="back"]')
    const forward = panel.querySelector<HTMLButtonElement>('[data-browser-command="forward"]')
    const reload = panel.querySelector<HTMLButtonElement>('[data-browser-command="reload"]')
    const address = panel.querySelector<HTMLInputElement>('.inspector-browser-address')
    const external = panel.querySelector<HTMLButtonElement>('[data-browser-command="external"]')
    if (!back || !forward || !reload || !address || !external) return false
    back.disabled = !active.canGoBack
    forward.disabled = !active.canGoForward
    reload.title = active.loading ? t('workbench.browser.reload') : t('workbench.browser.refresh')
    reload.classList.toggle('loading', active.loading)
    if (document.activeElement !== address) address.value = active.url === 'about:blank' ? '' : active.url
    external.disabled = active.url === 'about:blank'
    return true
  }

  function renderBrowserSnapshot(snapshot: BrowserSystemSnapshot) {
    if (lifetime.disposed) return
    browserSnapshot = snapshot
    syncInspectorBrowserTabs(snapshot)
    const agentToolCallId = snapshot.activity?.toolCallId || ''
    if (
      snapshot.visible
      && agentToolCallId
      && agentToolCallId !== lastAutoOpenedBrowserToolCallId
      && fullScreenSurfaceDepth === 0
    ) {
      lastAutoOpenedBrowserToolCallId = agentToolCallId
      openInspector('browser', undefined, false)
    }
    if (shell.classList.contains('inspector-open')) {
      if (activeInspectorPanelTab()?.kind !== 'browser' || !updateInspectorBrowser(snapshot)) renderInspector()
    }
    if (snapshot.visible) scheduleBrowserBoundsSync()
  }

  async function refreshConversationSystemSnapshots(): Promise<void> {
    if (!bridge) return
    const [browserResult, computerResult] = await Promise.allSettled([
      bridge.browserGetState(),
      computerControls?.refresh() || Promise.resolve(null),
    ])
    if (browserResult.status === 'fulfilled') renderBrowserSnapshot(browserResult.value)
    else showToast(errorMessage(browserResult.reason))
    if (computerResult.status === 'rejected') showToast(errorMessage(computerResult.reason))
  }

  async function openBrowserInInspector(url: string) {
    if (!bridge) return
    try {
      openInspector('browser')
      let snapshot = await bridge.browserShow()
      const active = snapshot.tabs.find(tab => tab.id === snapshot.activeTabId)
      if (active?.url === 'about:blank' && snapshot.tabs.length === 1) snapshot = await bridge.browserNavigate(url, active.id)
      else if (active?.url !== url) snapshot = await bridge.browserNewTab(url)
      renderBrowserSnapshot(snapshot)
    } catch (error) {
      showToast(errorMessage(error))
    }
  }

  async function openBrowserTabInInspector(tabId: string) {
    if (!bridge) return
    try {
      let snapshot = await bridge.browserShow()
      if (snapshot.tabs.some(tab => tab.id === tabId) && snapshot.activeTabId !== tabId) {
        snapshot = await bridge.browserActivateTab(tabId)
      }
      renderBrowserSnapshot(snapshot)
      openInspector('browser')
    } catch (error) {
      showToast(errorMessage(error))
    }
  }

  async function openBrowserExecution(toolCallId: string) {
    if (!bridge) return
    try {
      const latest = await bridge.browserGetState()
      renderBrowserSnapshot(latest)
      const execution = (latest.executions || []).find(candidate => candidate.toolCallId === toolCallId)
      await openBrowserTabInInspector(execution?.tabId || '')
    } catch (error) {
      showToast(errorMessage(error))
    }
  }

  function handleBrowserEvent(event: BrowserSystemEvent) {
    if (event.type === 'state') {
      renderBrowserSnapshot(event.snapshot)
      return
    }
    if (event.type === 'layout-request') {
      browserLayoutMode = event.mode
      if (shell.classList.contains('inspector-open') && activeInspectorPanelTab()?.kind === 'browser') {
        applyInspectorWidthForCurrentTab()
        renderInspectorChrome()
      }
      return
    }
    if (event.type === 'blocked-navigation') {
      showToast(t('workbench.browser.securityBlocked', { reason: event.reason }))
      return
    }
    if (event.type === 'download') {
      const { download } = event
      const message = download.status === 'started'
        ? t('workbench.browser.downloadStarting', { filename: download.filename })
        : download.status === 'completed'
          ? t('workbench.browser.downloadSaved', { filename: download.filename })
          : t(download.status === 'cancelled' ? 'workbench.browser.downloadCancelled' : 'workbench.browser.downloadFailed', { filename: download.filename })
      showToast(message)
    }
  }

  const computerControls = bridge ? createComputerControls(app, bridge, {
    showToast,
    onActivityChange: () => {
      if (shell.classList.contains('inspector-open') && currentInspectorTab === 'activity') renderInspector()
    },
  }) : null

  const terminalPanel = bridge ? createTerminalPanel(
    terminalPanelElement,
    bridge,
    showToast,
    closeInspector,
  ) : null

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

  async function changeExecutionLocation(request: () => Promise<DesktopWorkbenchSnapshot | null>) {
    if (composerActionGuard.active) throw new Error(t('desktop.vps.switching'))
    const release = conversationNavigationGuard.tryAcquire()
    if (!release) throw new Error(t('desktop.vps.switching'))
    try {
      await persistDraftNow()
      const snapshot = await request()
      if (snapshot) applySnapshot(snapshot)
    } finally {
      finishConversationNavigation(release)
    }
  }

  async function enterFullScreenSurface() {
    if (!bridge) return
    fullScreenSurfaceDepth += 1
    if (fullScreenSurfaceDepth > 1) return
    browserVisibleBeforeFullScreen = browserSnapshot?.visible === true
    browserInspectorOpenBeforeFullScreen = browserVisibleBeforeFullScreen
      && currentInspectorTab === 'browser'
      && shell.classList.contains('inspector-open')
    closeComposerMenus()
    closeInspector()
    if (!browserVisibleBeforeFullScreen) return
    try {
      renderBrowserSnapshot(await bridge.browserHide())
    } catch (error) {
      browserVisibleBeforeFullScreen = false
      browserInspectorOpenBeforeFullScreen = false
      showToast(errorMessage(error))
    }
  }

  function leaveFullScreenSurface() {
    fullScreenSurfaceDepth = Math.max(0, fullScreenSurfaceDepth - 1)
    if (fullScreenSurfaceDepth > 0) return
    const restoreBrowser = browserVisibleBeforeFullScreen
    const restoreInspector = browserInspectorOpenBeforeFullScreen
    browserVisibleBeforeFullScreen = false
    browserInspectorOpenBeforeFullScreen = false
    if (!restoreBrowser || !bridge) return
    void (async () => {
      try {
        const snapshot = await bridge.browserShow()
        renderBrowserSnapshot(snapshot)
        if (restoreInspector) openInspector('browser', undefined, false)
      } catch (error) {
        showToast(errorMessage(error))
      }
    })()
  }

  const modelPicker = bridge ? createComposerModelPicker(app, bridge, {
    showToast,
    onSnapshot: snapshot => applySnapshot(snapshot),
  }) : null

  let activeProfileIdentity: AccountSnapshot['user'] = null
  let profileIdentityRevision = 0
  const userProfile = bridge && hasAccount ? createUserProfile(app, bridge, {
    showToast,
    onIdentityChanged: renderProfileIdentity,
    onOpen: enterFullScreenSurface,
    onClose: leaveFullScreenSurface,
  }) : null
  const settingsCenter = bridge ? createSettingsCenter(app, bridge, {
    showToast, onSnapshot: snapshot => applySnapshot(snapshot),
    onOpen: enterFullScreenSurface,
    onClose(revealWorkbench) {
      leaveFullScreenSurface()
      if (revealWorkbench) revealConversationView()
    },
    account: userProfile ?? undefined,
    openConversation: async conversationId => { await switchConversation(conversationId) },
  }) : null
  const profileMenu = bridge && hasAccount ? createProfileMenu(app, bridge, {
    showToast, openSettings: section => void settingsCenter?.open(section),
    onSignedOut: async () => { settingsCenter?.close(); await userProfile?.initialize() },
  }) : null

  if (settingsCenter && !hasAccount) {
    const settingsButton = app.querySelector<HTMLButtonElement>('#profile-center-button')!
    lifetime.listen(settingsButton, 'click', () => void settingsCenter.open('models', settingsButton))
  }

  function renderProfileIdentity(snapshot: AccountSnapshot): void {
    if (lifetime.disposed) return
    profileIdentityRevision++
    profileMenu?.update(snapshot)
    if (!snapshot.user) settingsCenter?.close(true)
    const active = snapshot.user || { displayName: t('workbench.account.signIn'), avatarDataUrl: undefined }
    const avatarChanged = !activeProfileIdentity
      || activeProfileIdentity.displayName !== active.displayName
      || activeProfileIdentity.avatarDataUrl !== active.avatarDataUrl
    activeProfileIdentity = snapshot.user
    const name = app.querySelector<HTMLElement>('#sidebar-profile-name')
    const state = app.querySelector<HTMLElement>('#sidebar-profile-state')
    if (name && name.textContent !== active.displayName) name.textContent = active.displayName
    const avatar = app.querySelector<HTMLElement>('#sidebar-profile-avatar')
    if (avatar && avatarChanged) {
      avatar.innerHTML = profileAvatarMarkup(active)
      avatar.style.setProperty('--profile-color', profileColor(active))
    }
    if (state) state.textContent = snapshot.user ? (snapshot.credits ? planCreditsLabel(snapshot.credits, 'workbench.account.planCredits') : snapshot.user.email) : t('workbench.account.loginMethods')
  }

  // Managed calls settle on the server when a run ends; pull the new balance shortly after, at most every 15 seconds.
  let accountRefreshedAt = 0
  let accountRefreshTimer: number | null = null
  function scheduleAccountRefresh(): void {
    if (!bridge || lifetime.disposed || accountRefreshTimer !== null || !activeProfileIdentity) return
    const revision = profileIdentityRevision
    const accountId = activeProfileIdentity.id
    accountRefreshTimer = lifetime.timeout(() => {
      accountRefreshTimer = null
      if (!bridge || revision !== profileIdentityRevision) return
      accountRefreshedAt = Date.now()
      void bridge.getAccount().then(snapshot => {
        if (!lifetime.disposed && revision === profileIdentityRevision && snapshot.user?.id === accountId) renderProfileIdentity(snapshot)
      }).catch(() => undefined)
    }, Math.max(1_500, 15_000 - (Date.now() - accountRefreshedAt)))
  }

  async function refreshSidebarProfileIdentity(): Promise<void> {
    if (!bridge) return
    const revision = profileIdentityRevision
    try {
      const snapshot = await bridge.getLocalAccount()
      if (!lifetime.disposed && revision === profileIdentityRevision) renderProfileIdentity(snapshot)
    } catch {
      if (lifetime.disposed || revision !== profileIdentityRevision) return
      const state = app.querySelector<HTMLElement>('#sidebar-profile-state')
      if (state) state.textContent = t('workbench.account.unavailable')
    }
  }
  void userProfile?.initialize()

  const commandPalette = bridge ? createCommandPalette(app, bridge, {
    getConversationId: () => currentSnapshot?.conversation.id,
    showToast,
    onResult: result => handleCommandResult(result),
  }) : null

  function errorMessage(error: unknown): string {
    return presentDesktopError(error)
  }

  async function handleCommandResult(result: WorkbenchCommandResult): Promise<void> {
    if (result.snapshot) applySnapshot(result.snapshot)
    if (result.open === 'activity' || result.open === 'context' || result.open === 'git') openInspector(result.open)
  }

  function formatRelativeTime(timestamp: number): string {
    return formatLocalizedRelativeTime(timestamp)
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

  function setConversationMode(active: boolean) {
    if (renderedConversationMode === active) return
    renderedConversationMode = active
    if (active) executionPicker?.close()
    mainScroll.classList.toggle('conversation-mode', active)
    mainPanel.classList.toggle('has-conversation', active)
    updateConversationTools()
    scheduleConversationNavigatorSync()
  }

  function refreshConversationTransitionTargets() {
    app.querySelectorAll<HTMLElement>('.navigation-pending').forEach(element => element.classList.remove('navigation-pending'))
    app.querySelectorAll<HTMLElement>('[aria-busy="true"][data-conversation-id], #new-task[aria-busy="true"], .workspace-task-group-create[aria-busy="true"]')
      .forEach(element => element.removeAttribute('aria-busy'))
    if (!activeConversationTransitionId) return
    let source = conversationTransitionSource
    if (conversationTransitionKind === 'switch') {
      source = Array.from(app.querySelectorAll<HTMLButtonElement>('[data-conversation-id]'))
        .find(button => button.dataset.conversationId === conversationTransitionTargetId) || null
    }
    if (!source) return
    source.classList.add('navigation-pending')
    source.setAttribute('aria-busy', 'true')
    source.closest<HTMLElement>('.conversation-row')?.classList.add('navigation-pending')
  }

  function beginConversationTransition(kind: 'switch' | 'new', targetId = '', source: HTMLElement | null = null): number {
    const transitionId = ++conversationTransitionSequence
    activeConversationTransitionId = transitionId
    conversationBeforeTransition = currentSnapshot?.conversation.id
    conversationTransitionKind = kind
    conversationTransitionTargetId = targetId
    conversationTransitionSource = source || (kind === 'new' ? newTaskButton : null)
    closeComposerMenus()
    mainScroll.setAttribute('aria-busy', 'true')
    refreshConversationTransitionTargets()
    return transitionId
  }

  function revealConversationView() {
    revealNavigatedView(mainScroll.classList.contains('conversation-mode') ? transcript : mainScroll.querySelector('.welcome-block'))
  }

  function finishConversationTransition(transitionId: number, succeeded: boolean) {
    if (activeConversationTransitionId !== transitionId) return
    activeConversationTransitionId = 0
    mainScroll.removeAttribute('aria-busy')
    conversationTransitionKind = null
    conversationTransitionTargetId = ''
    conversationTransitionSource = null
    refreshConversationTransitionTargets()
    const destination = currentSnapshot?.conversation.id
    if (succeeded && destination && destination !== conversationBeforeTransition) {
      // applySnapshot queues its paint before this frame. Read the surface after its mode has changed.
      lifetime.frame(() => {
        if (transitionId === conversationTransitionSequence && currentSnapshot?.conversation.id === destination) revealConversationView()
      })
    }
  }

  function resetTranscriptViewport() {
    transcriptViewport.reset()
  }

  const navigatorMarkers = createConversationNavigatorMarkers(conversationNavigatorMarkers, {
    bind(index, marker) { const entry = conversationNavigatorEntries[index]; if (entry) entry.marker = marker || undefined },
    jump(index) { const entry = conversationNavigatorEntries[index]; if (entry) jumpToConversationNavigatorTarget(entry) },
    preview: previewConversationNavigatorEntry,
    interacting: () => Boolean(conversationNavigatorScrub),
  })
  lifetime.add(() => navigatorMarkers.dispose())
  function renderNavigatorMarkers() {
    navigatorMarkers.render(conversationNavigatorEntries, conversationNavigatorActiveIndices, conversationNavigatorPreviewIndex)
  }

  function syncConversationNavigatorActiveState() {
    if (!conversationNavigator.classList.contains('visible')) return
    const offsets = taskExecutionFlowRenderer.getNodeOffsets(conversationNavigatorEntries.map(entry => entry.nodeId))
    for (const entry of conversationNavigatorEntries) entry.offsetTop = offsets.get(entry.nodeId) ?? entry.offsetTop
    const activeIndices = activeConversationNavigatorIndices(
      conversationNavigatorEntries.map(entry => entry.offsetTop),
      transcript.scrollTop,
      transcript.clientHeight,
    )
    const activeSet = new Set(activeIndices)
    if (activeIndices.length !== conversationNavigatorActiveIndices.size || activeIndices.some(index => !conversationNavigatorActiveIndices.has(index))) {
      conversationNavigatorActiveIndices = activeSet
      renderNavigatorMarkers()
    }
    const activeIndex = activeIndices[0] ?? -1
    if (activeIndex !== conversationNavigatorActiveIndex) {
      conversationNavigatorActiveIndex = activeIndex
      const activeMarker = conversationNavigatorEntries[activeIndex]?.marker
      if (activeMarker) {
        const markerTop = activeMarker.offsetTop
        const markerBottom = markerTop + activeMarker.offsetHeight
        const viewportTop = conversationNavigatorMarkers.scrollTop
        const viewportBottom = viewportTop + conversationNavigatorMarkers.clientHeight
        if (markerTop < viewportTop + 4) conversationNavigatorMarkers.scrollTop = Math.max(0, markerTop - 4)
        else if (markerBottom > viewportBottom - 4) {
          conversationNavigatorMarkers.scrollTop = markerBottom - conversationNavigatorMarkers.clientHeight + 4
        }
      }
    }
  }

  function previewConversationNavigatorEntry(previewIndex?: number) {
    conversationNavigatorMarkers.classList.toggle('interacting', previewIndex !== undefined)
    if (conversationNavigatorPreviewIndex !== previewIndex) {
      conversationNavigatorPreviewIndex = previewIndex
      renderNavigatorMarkers()
    }
    const entry = previewIndex === undefined ? undefined : conversationNavigatorEntries[previewIndex]
    if (!entry) {
      conversationNavigatorPopover.classList.remove('visible')
      conversationNavigatorPopover.setAttribute('aria-hidden', 'true')
      return
    }
    conversationNavigatorPopoverTitle.textContent = entry.title
    conversationNavigatorPopoverSummary.textContent = entry.summary
    conversationNavigatorPopover.classList.add('visible')
    conversationNavigatorPopover.setAttribute('aria-hidden', 'false')
    const navigatorBounds = conversationNavigator.getBoundingClientRect()
    const markerBounds = entry.marker?.getBoundingClientRect()
    if (!markerBounds) return
    const popoverHalfHeight = conversationNavigatorPopover.offsetHeight / 2
    const markerCenter = markerBounds.top - navigatorBounds.top + (markerBounds.height / 2)
    const popoverTop = Math.min(
      Math.max(popoverHalfHeight + 5, markerCenter),
      Math.max(popoverHalfHeight + 5, conversationNavigator.clientHeight - popoverHalfHeight - 5),
    )
    conversationNavigatorPopover.style.setProperty('--conversation-navigator-popover-top', `${popoverTop}px`)
  }

  function jumpToConversationNavigatorTarget(entry: typeof conversationNavigatorEntries[number]) {
    const target = taskExecutionFlowRenderer.revealNode(entry.nodeId)
    if (!target) return
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    transcriptViewport.navigate(target)
    target.classList.remove('conversation-navigator-target')
    lifetime.frame(() => target.classList.add('conversation-navigator-target'))
    lifetime.timeout(() => target.classList.remove('conversation-navigator-target'), reduceMotion ? 80 : 1_400)
  }

  function syncConversationNavigator() {
    conversationNavigatorSyncFrame = null
    if (currentSnapshot) refreshExecutionVisualEvidence(currentSnapshot)
    const directory = taskFlowProjection ? conversationNavigatorDirectory(taskFlowProjection) : []
    const conversationActive = mainScroll.classList.contains('conversation-mode')
    const mainBounds = mainScroll.getBoundingClientRect()
    const transcriptBounds = transcript.getBoundingClientRect()
    const hasLeftGutter = transcriptBounds.left - mainBounds.left >= 48
    const visible = conversationActive && directory.length >= conversationNavigatorMinimumItems && hasLeftGutter
    conversationNavigator.classList.toggle('visible', visible)
    conversationNavigator.setAttribute('aria-hidden', String(!visible))
    if (!visible) {
      conversationNavigatorActiveIndex = -1
      conversationNavigatorStructureSignature = ''
      conversationNavigatorEntries = []
      renderNavigatorMarkers()
      previewConversationNavigatorEntry()
      return
    }

    conversationNavigator.style.setProperty('--conversation-navigator-top', `${Math.max(0, transcriptBounds.top - mainBounds.top)}px`)
    conversationNavigator.style.setProperty('--conversation-navigator-height', `${Math.max(0, transcriptBounds.height)}px`)

    const signature = directory.map(entry => entry.nodeId).join('\0')
    if (signature !== conversationNavigatorStructureSignature) {
      conversationNavigatorStructureSignature = signature
      conversationNavigatorEntries = directory.map(entry => ({ ...entry, offsetTop: taskExecutionFlowRenderer.getNodeOffset(entry.nodeId) ?? 0 }))
      renderNavigatorMarkers()
    } else {
      for (const [index, copy] of directory.entries()) {
        const entry = conversationNavigatorEntries[index]
        entry.title = copy.title; entry.summary = copy.summary; entry.answerNodeId = copy.answerNodeId
      }
    }
    syncConversationNavigatorActiveState()
  }

  conversationNavigatorMarkers.addEventListener('scroll', () => previewConversationNavigatorEntry(), { passive: true })

  function conversationNavigatorIndexAt(clientY: number): number | undefined {
    const bounds = conversationNavigatorMarkers.getBoundingClientRect()
    if (bounds.height <= 0) return undefined
    const pointY = Math.max(bounds.top, Math.min(clientY, bounds.bottom - 1))
    const element = document.elementFromPoint(bounds.left + (bounds.width / 2), pointY)
    const marker = element?.closest<HTMLButtonElement>('.conversation-navigator-marker')
    if (!marker || !conversationNavigatorMarkers.contains(marker)) return undefined
    const index = Number(marker.dataset.navigatorIndex)
    return Number.isInteger(index) ? index : undefined
  }

  function finishConversationNavigatorScrub(pointerId: number, clientY?: number, commit = false) {
    const scrub = conversationNavigatorScrub
    if (!scrub || scrub.pointerId !== pointerId) return
    conversationNavigatorScrub = null
    conversationNavigatorMarkers.classList.remove('scrubbing')
    if (conversationNavigatorMarkers.hasPointerCapture?.(pointerId)) {
      conversationNavigatorMarkers.releasePointerCapture(pointerId)
    }
    const index = clientY === undefined ? undefined : conversationNavigatorIndexAt(clientY)
    // Pointer capture retargets click to the markers container, so a plain tap has to jump here.
    if (commit && !scrub.moved && index !== undefined) {
      const entry = conversationNavigatorEntries[index]
      if (entry) jumpToConversationNavigatorTarget(entry)
    }
    previewConversationNavigatorEntry(index)
  }

  conversationNavigatorMarkers.addEventListener('pointerdown', event => {
    if (event.button !== 0) return
    const marker = event.target instanceof Element
      ? event.target.closest<HTMLButtonElement>('.conversation-navigator-marker')
      : null
    if (!marker) return
    const index = Number(marker.dataset.navigatorIndex)
    if (!Number.isInteger(index)) return
    conversationNavigatorScrub = { pointerId: event.pointerId, index, moved: false }
    conversationNavigatorMarkers.classList.add('scrubbing')
    conversationNavigatorMarkers.setPointerCapture?.(event.pointerId)
    previewConversationNavigatorEntry(index)
  })

  conversationNavigatorMarkers.addEventListener('pointermove', event => {
    const scrub = conversationNavigatorScrub
    if (!scrub || scrub.pointerId !== event.pointerId) return
    if ((event.buttons & 1) === 0) {
      finishConversationNavigatorScrub(event.pointerId, event.clientY)
      return
    }
    const index = conversationNavigatorIndexAt(event.clientY)
    if (index === undefined || index === scrub.index) return
    scrub.index = index
    scrub.moved = true
    previewConversationNavigatorEntry(index)
    const entry = conversationNavigatorEntries[index]
    if (entry) jumpToConversationNavigatorTarget(entry)
  })

  conversationNavigatorMarkers.addEventListener('pointerup', event => {
    finishConversationNavigatorScrub(event.pointerId, event.clientY, true)
  })
  conversationNavigatorMarkers.addEventListener('pointercancel', event => {
    finishConversationNavigatorScrub(event.pointerId)
  })
  conversationNavigatorMarkers.addEventListener('lostpointercapture', event => {
    finishConversationNavigatorScrub(event.pointerId)
  })

  function jumpToAdjacentConversationNavigatorEntry(direction: 'previous' | 'next'): boolean {
    if (!conversationNavigator.classList.contains('visible') || conversationNavigatorEntries.length === 0) return false
    const transcriptTop = transcript.scrollTop
    let targetIndex = -1
    if (direction === 'next') {
      targetIndex = conversationNavigatorEntries.findIndex(entry => (
        entry.offsetTop > transcriptTop + 24
      ))
    } else {
      for (let index = conversationNavigatorEntries.length - 1; index >= 0; index -= 1) {
        const itemTop = conversationNavigatorEntries[index].offsetTop
        if (Math.abs(itemTop - transcriptTop) <= 24) {
          targetIndex = index - 1
          break
        }
        if (itemTop < transcriptTop) {
          targetIndex = index
          break
        }
      }
      if (targetIndex < 0 && conversationNavigatorEntries[0].offsetTop > transcriptTop) {
        targetIndex = 0
      }
    }
    const entry = conversationNavigatorEntries[targetIndex]
    if (!entry) return false
    jumpToConversationNavigatorTarget(entry)
    return true
  }

  function scheduleConversationNavigatorSync() {
    if (conversationNavigatorSyncFrame !== null) return
    conversationNavigatorSyncFrame = lifetime.frame(syncConversationNavigator)
  }

  function preserveTaskFoldViewport(disclosure: HTMLButtonElement, apply: () => void) {
    transcriptViewport.preserveElement(disclosure, apply)
  }

  function clearHistoryRewriteOptimisticTurn() {
    removeOptimisticUserElement(transcript.querySelector<HTMLElement>('[data-history-rewrite-optimistic="true"]'))
    historyRewriteOptimisticTurn = null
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

  const conversationNavigatorResizeObserver = new ResizeObserver(scheduleConversationNavigatorSync)
  conversationNavigatorResizeObserver.observe(mainScroll)
  conversationNavigatorResizeObserver.observe(transcript)
  scheduleConversationNavigatorSync()

  function collectChanges(turns: AgentTurn[]): ChangeSummary[] {
    const changes: ChangeSummary[] = []
    const seen = new Set<string>()
    for (const turn of turns) {
      for (const result of turn.toolResults || []) {
        const change = result.changeSummary
        if (!change) continue
        const key = `${result.toolCallId}:${change.path}`
        if (seen.has(key)) continue
        seen.add(key)
        changes.push(change)
      }
    }
    return changes.reverse()
  }

  function prepareForHistoryRewrite(retainedTurns: AgentTurn[]) {
    transcriptIndex.reset(retainedTurns)
    activeTaskStartedAt = 0
    taskExecutionFlowRenderer.resetDisclosureState()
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
      renderVisualEvidence(host, items, { loadPreview: artifactId => loadArtifactPreview(artifactId, 'thumbnail'),
        open: (evidence, initialIndex) => imageLightbox?.open(evidenceLightboxItems(evidence), initialIndex), defaultCollapsed: true })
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
      editButton.addEventListener('click', () => startEditingTurn(turn, row))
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
    const pending = pendingOptimisticInputId === turn.id ? pendingOptimisticUserElement : null
    const rewritten = historyRewriteOptimisticTurn?.id === turn.id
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
    if (rewritten) historyRewriteOptimisticTurn = null
    return row
  }

  function startEditingTurn(turn: AgentTurn, row: HTMLElement) {
    if (resendingTurnId) return
    if (!bridge) return showToast(t('workbench.message.desktopUnavailable'))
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
      if (pendingConversationRender && currentSnapshot) {
        pendingConversationRender = false
        renderTurns()
        renderedTranscriptVersion = transcriptIndex.version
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
      const conversationId = currentSnapshot?.conversation.id || ''
      send.disabled = true
      cancel.disabled = true
      input.readOnly = true
      try {
        if (rewrite.abandonedToolCount > 0) {
          const changedFiles = rewrite.abandonedChangedPaths.length > 0
            ? t('workbench.message.restartChangedFiles', { count: formatNumber(rewrite.abandonedChangedPaths.length) })
            : ''
          const confirmed = await openWorkbenchDialog({
            title: t('workbench.message.restartTitle'),
            message: t('workbench.message.restartWarning', { files: changedFiles }),
            confirmLabel: t('workbench.message.editAndResend'),
          })
          if (confirmed !== true) return
        }
        await submitHistoryRewrite(rewrite, editedTurnAnchor)
      } catch (error) {
        if (currentSnapshot?.conversation.id === conversationId) showToast(errorMessage(error))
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

  async function submitHistoryRewrite(rewrite: HistoryRewriteProjection, editedTurnAnchor: TranscriptViewportAnchor | null = null) {
    if (!bridge || !currentSnapshot) return
    const conversationId = currentSnapshot.conversation.id
    const revision = ++historyRewriteRevision
    const turnId = rewrite.optimisticTurn.id
    const viewportAnchor = transcriptViewport.captureTurn(turnId) || editedTurnAnchor
    const ownsOperation = () => historyRewriteRevision === revision && currentSnapshot?.conversation.id === conversationId
    editingTurnId = ''
    cancelMessageEditor = null
    pendingConversationRender = false
    renderedTranscriptVersion = -1
    resendingTurnId = turnId
    updateRunButton(currentSnapshot)
    clearHistoryRewriteOptimisticTurn()
    historyRewriteOptimisticTurn = rewrite.optimisticTurn
    beginRequestStatusAttempt()
    prepareForHistoryRewrite(rewrite.retainedTurns)
    mountHistoryRewriteOptimisticTurn()
    transcriptViewport.holdTurn(turnId, viewportAnchor)
    try {
      await bridge.resendFromTurn(turnId, rewrite.optimisticTurn.content)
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
        if (currentSnapshot) updateRunButton(currentSnapshot)
        const fresh = await bridge.getSnapshot().catch(() => null)
        if (ownsOperation() && fresh?.conversation.id === conversationId) applySnapshot(fresh, true)
        else if (ownsOperation() && !fresh) scheduleSnapshotRefresh(32)
      }
    }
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
        const lightboxItems = attachmentLightboxItems(imageAttachments)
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
          thumbnail.addEventListener('click', () => imageLightbox?.open(lightboxItems, imageIndex))
          hydrateAttachmentThumbnail(thumbnail, image, attachment.path)
          gallery.append(thumbnail)
        })
        if (turn.role === 'user') row.insertBefore(gallery, row.querySelector('.message-content'))
        else row.append(gallery)
      }
      if (fileAttachments.length) {
        const attachments = document.createElement('div')
        attachments.className = 'message-attachments'
        for (const attachment of fileAttachments) {
        const chip = document.createElement('span')
        chip.textContent = attachment.filename
        attachments.append(chip)
        }
        row.append(attachments)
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
    reconcileHistoryRewriteProjection()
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

  function reconcileHistoryRewriteUserTurn(turn: AgentTurn): HTMLElement | null {
    historyRewriteOptimisticTurn = turn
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

  function reconcileHistoryRewriteProjection() {
    const turn = historyRewriteOptimisticTurn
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

  const dismissedConversationFailures = new Set<string>()
  let pendingFailureRetry: { conversationId: string } | null = null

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
      if (!bridge || currentSnapshot?.conversation.id !== snapshot.conversation.id) return
      const rewrite = projectHistoryRewrite(Array.from(liveTurnCache.values()), failure.turnId, failure.prompt)
      if (!rewrite) return showToast(t('workbench.message.notFound'))
      retry.disabled = true
      const operation = { conversationId: snapshot.conversation.id }
      pendingFailureRetry = operation
      row.remove()
      try {
        await submitHistoryRewrite(rewrite)
      } catch (error) {
        if (currentSnapshot?.conversation.id === snapshot.conversation.id) showToast(errorMessage(error))
      } finally {
        if (pendingFailureRetry === operation) {
          pendingFailureRetry = null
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
    attachments: AgentAttachment[] | undefined,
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
        attachments,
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

  function reconcileOptimisticUserTurn(turn: AgentTurn) {
    if (
      turn.role !== 'user'
      || !pendingOptimisticUserElement?.isConnected
      || turn.content !== pendingOptimisticUserPrompt
      || pendingOptimisticKnownTurnIds.has(turn.id)
    ) return
    pendingOptimisticInputId = turn.id
    pendingOptimisticUserElement.dataset.optimisticInputId = turn.id
    submissionPending = false
  }

  function renderTurns() {
    cancelCanonicalTaskFlowRender()
    const activeWorkflowSurface = workflowSurface
    const viewportAnchor = !transcriptViewport.following
      ? transcriptViewport.capture()
      : null
    pendingConversationRender = false
    transcript.classList.add('restoring')
    // Reconcile owned keyed rows in place. Detaching the whole transcript loses
    // native scroll anchors, focus, disclosure state and decoded image geometry.
    for (const child of Array.from(transcript.children)) {
      if (child.classList.contains('execution-item') || child.hasAttribute('data-execution-owned') || child === activeWorkflowSurface) continue
      if (child === pendingOptimisticUserElement || child.hasAttribute('data-history-rewrite-optimistic')) continue
      if (transcriptViewport.isReserve(child)) continue
      child.remove()
    }
    editingTurnId = ''
    cancelMessageEditor = null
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

  // React owns task rows and the single open menu; callbacks retain the product actions.
  const workspaceTaskList = createWorkspaceTaskList(app.querySelector<HTMLDivElement>('#conversation-list')!, {
    icon, time: formatRelativeTime,
    switchConversation,
    error: error => showToast(errorMessage(error)),
    layout: refreshConversationTransitionTargets,
    async renameConversation(conversation) {
      if (!bridge) return
      const next = await openWorkbenchDialog({ title: t('workbench.conversation.renameTitle'), message: t('workbench.conversation.renameDescription'),
        confirmLabel: t('common.save'), inputValue: taskDisplayTitle(conversation) })
      if (typeof next !== 'string' || !next) return
      if (!await bridge.renameConversation(conversation.id, next)) throw new Error(t('workbench.conversation.renameFailed'))
      applySnapshot(await bridge.getSnapshot(), false)
    },
    async deleteConversation(conversation) {
      if (!bridge) return
      const confirmed = await openWorkbenchDialog({ title: t('workbench.conversation.deleteTitle'),
        message: `${taskDisplayTitle(conversation)}\n\n${t('workbench.conversation.deleteDescription')}`, confirmLabel: t('common.delete'), danger: true })
      if (confirmed !== true) return
      if (!await bridge.deleteConversation(conversation.id)) throw new Error(t('workbench.conversation.deleteFailed'))
      applySnapshot(await bridge.getSnapshot())
    },
    async createConversation(group, trigger) {
      if (!bridge || !group.projectId || composerActionGuard.active || conversationNavigationGuard.active) return
      const release = conversationNavigationGuard.tryAcquire()
      if (!release) return
      const transitionId = beginConversationTransition('new', '', trigger)
      let succeeded = false
      try {
        await persistDraftNow()
        const result = await bridge.newConversationInProject(group.projectId)
        taskInput.value = ''; draftAttachments = []; draftFiles = []; pendingPastes = []
        renderDraftTray(); applySnapshot(result.snapshot); taskInput.focus(); succeeded = true
      } finally { finishConversationTransition(transitionId, succeeded); finishConversationNavigation(release) }
    },
    workspaceMenu(group) {
      if (group.projectId?.startsWith('vps-')) return [{
        label: t('workbench.conversation.copyPath'), glyph: 'copy', run: async () => {
          const host = (await bridge?.listVpsWorkspaces())?.find(item => item.id === group.projectId)
          if (host) await copyMessageText(host.path)
        },
      }]
      return [
        { label: t('workbench.conversation.rename'), glyph: 'edit', run: async () => {
          if (!bridge || !group.projectId) return
          const name = await openWorkbenchDialog({ title: t('workbench.conversation.renameWorkspace'),
            message: t('workbench.conversation.renameWorkspaceDescription'), confirmLabel: t('common.save'), inputValue: group.name })
          if (typeof name === 'string' && name) applySnapshot(await bridge.renameProject(group.projectId, name), false)
        } },
        ...(group.path ? [{ label: t('workbench.conversation.copyPath'), glyph: 'copy', run: () => copyMessageText(group.path!) }] : []),
      ]
    },
    async removeWorkspace(group) {
      if (!bridge || !group.projectId) return
      const vps = group.projectId.startsWith('vps-')
      const confirmed = await openWorkbenchDialog({
        title: t(vps ? 'desktop.vps.removeTitle' : 'workbench.conversation.removeWorkspaceTitle', { name: group.name }),
        message: t(vps ? 'desktop.vps.removeBody' : 'workbench.conversation.removeWorkspaceDescription', { name: group.name }),
        confirmLabel: t('common.remove'), danger: true,
      })
      if (confirmed !== true) return
      if (vps) {
        await changeExecutionLocation(() => bridge.removeVpsWorkspace(group.projectId!))
        showToast(t('desktop.vps.removed'))
        return
      }
      const next = await bridge.removeProject(group.projectId)
      delete workspaceGroupExpansion[group.key]; expandedWorkspaceTaskGroups.delete(group.key)
      localStorage.setItem(workspaceGroupExpansionStorageKey, JSON.stringify(workspaceGroupExpansion))
      applySnapshot(next, false); showToast(t('workbench.conversation.removedWorkspace'))
      app.querySelector<HTMLButtonElement>('#workspace-task-add')?.focus({ preventScroll: true })
    },
    expand(key, expanded) {
      workspaceGroupExpansion = { ...workspaceGroupExpansion, [key]: expanded }
      if (!expanded) expandedWorkspaceTaskGroups.delete(key)
      localStorage.setItem(workspaceGroupExpansionStorageKey, JSON.stringify(workspaceGroupExpansion))
      if (currentSnapshot) renderConversationList(currentSnapshot)
    },
    overflow(key, expanded) {
      if (expanded) expandedWorkspaceTaskGroups.add(key); else expandedWorkspaceTaskGroups.delete(key)
      if (currentSnapshot) renderConversationList(currentSnapshot)
    },
    move(source, target, after) {
      const previous = workspaceOrder.filter(key => key !== source)
      const index = previous.indexOf(target)
      if (index < 0 || source === target) return
      previous.splice(index + (after ? 1 : 0), 0, source)
      workspaceOrder = previous
      localStorage.setItem(workspaceOrderStorageKey, JSON.stringify(workspaceOrder))
      if (currentSnapshot) renderConversationList(currentSnapshot)
      app.querySelector<HTMLButtonElement>(`[data-workspace-key="${CSS.escape(source)}"] .workspace-task-group-toggle`)?.focus({ preventScroll: true })
    },
  })
  closeSidebarMenu = workspaceTaskList.closeMenu
  lifetime.add(() => workspaceTaskList.dispose())

  function renderConversationList(snapshot: WorkbenchSnapshot) {
    const runtimes = new Map(snapshot.conversationRuntimes.map(runtime => [runtime.conversationId, runtime]))
    const activeConversationIds = new Set(snapshot.conversationRuntimes
      .filter(runtime => ['running', 'paused', 'awaiting-action'].includes(runtime.status))
      .map(runtime => runtime.conversationId))
    const conversations = visibleTaskConversations(
      snapshot.conversationCatalog,
      snapshot.conversation.id,
      activeConversationIds,
      Number.MAX_SAFE_INTEGER,
    )
    const currentHasTurns = snapshot.conversation.turns.some(turn => turn.role === 'user' || turn.role === 'assistant')
    if (!conversations.some(item => item.id === snapshot.conversation.id)) {
      const title = taskDisplayTitle({
        title: snapshot.conversation.turns.find(turn => turn.role === 'user')?.content,
        titleSource: 'generated',
        turnCount: currentHasTurns ? snapshot.conversation.turns.length : 0,
      })
      conversations.unshift({
        id: snapshot.conversation.id,
        title,
        workspacePath: snapshot.workspace.path,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        mode: snapshot.runtime.mode,
        model: snapshot.runtime.model,
        provider: snapshot.runtime.provider,
        turnCount: currentHasTurns ? snapshot.conversation.turns.length : 0,
      })
    }
    const groups = projectWorkspaceConversationGroups({
      conversations,
      projects: snapshot.projects.projects,
      currentConversationId: snapshot.conversation.id,
      platform: snapshot.platform,
      query: workspaceTaskQuery,
      workspaceOrder,
    })
    // Freeze the initial order and append new workspaces. The project service
    // returns recent workspaces first, so saving only on drag would still let
    // untouched workspaces jump when a conversation is selected.
    const nextWorkspaceOrder = groups.map(group => group.key)
    if (JSON.stringify(nextWorkspaceOrder) !== JSON.stringify(workspaceOrder)) {
      workspaceOrder = nextWorkspaceOrder
      localStorage.setItem(workspaceOrderStorageKey, JSON.stringify(workspaceOrder))
    }
    const preferredWorkspaceTaskGroupKey = groups.find(group => group.containsCurrent)?.key
      || groups.find(group => group.key !== UNGROUPED_WORKSPACE_KEY)?.key
      || groups[0]?.key
      || ''
    if (preferredWorkspaceTaskGroupKey && preferredWorkspaceTaskGroupKey !== currentWorkspaceTaskGroupKey) {
      workspaceGroupExpansion = Object.fromEntries(groups.map(group => [group.key, group.key === preferredWorkspaceTaskGroupKey]))
      expandedWorkspaceTaskGroups.clear()
      currentWorkspaceTaskGroupKey = preferredWorkspaceTaskGroupKey
    }
    const conversationListSignature = () => JSON.stringify({
      current: snapshot.conversation.id,
      query: workspaceTaskQuery,
      groups: groups.map(group => ({
        key: group.key,
        name: group.name,
        expanded: workspaceTaskQuery !== '' || workspaceGroupExpansion[group.key] === true,
        showAll: expandedWorkspaceTaskGroups.has(group.key),
        conversations: group.conversations.map(conversation => ({ id: conversation.id, title: conversation.title, updatedMinute: Math.floor(conversation.updatedAt / 60_000), turnCount: conversation.turnCount })),
      })),
      runtimes: snapshot.conversationRuntimes.map(runtime => ({ conversationId: runtime.conversationId, status: runtime.status })),
    })
    const listSignature = conversationListSignature()
    if (listSignature === renderedConversationListSignature) return
    renderedConversationListSignature = listSignature
    workspaceTaskList.render({ groups, runtimes, currentId: snapshot.conversation.id, query: workspaceTaskQuery,
      expanded: workspaceGroupExpansion, showAll: expandedWorkspaceTaskGroups })
  }

  function showInspectorPanelTab(panelTab: InspectorPanelTab, workRunId?: string, revealSelection = true) {
    const wasOpen = shell.classList.contains('inspector-open')
    const previousTab = activeInspectorPanelTab()
    if (previousTab?.kind === 'landing' && panelTab.kind !== 'landing') {
      const index = inspectorPanelTabs.indexOf(previousTab)
      inspectorPanelTabs = inspectorPanelTabs.filter(tab => tab.id !== previousTab.id)
      inspectorLandingPanels.delete(previousTab.id)
      if (!inspectorPanelTabs.some(tab => tab.id === panelTab.id)) inspectorPanelTabs.splice(index, 0, panelTab)
    }
    const ensuredTab = ensureInspectorPanelTab(panelTab)
    activeInspectorPanelTabId = ensuredTab.id
    reflectActiveInspectorPanelTab()
    if (panelTab.inspectorTab !== 'browser') browserLayoutMode = 'portrait'
    if (!wasOpen) applyInspectorWidthForTab(panelTab.inspectorTab)
    if (panelTab.inspectorTab === 'activity') selectedWorkRunId = workRunId || null
    shell.classList.add('inspector-open')
    inspectorPanel.setAttribute('aria-hidden', 'false')
    if (wasOpen) applyInspectorWidthForCurrentTab()
    setInspectorModuleMenu(false)
    renderInspectorSelection(previousTab?.id ?? null, wasOpen && revealSelection)
  }

  function renderInspectorLanding() {
    inspectorContent.classList.remove('browser-content')
    inspectorContent.innerHTML = `<div class="inspector-landing"><div class="inspector-landing-actions"><button class="inspector-landing-entry" type="button" data-inspector-entry="browser"><span class="inspector-landing-entry-icon">${icon('browser')}</span><span>${t('workbench.inspector.browser')}</span></button></div></div>`
    inspectorContent.querySelector<HTMLButtonElement>('[data-inspector-entry="browser"]')?.addEventListener('click', () => void openBrowserInInspector('about:blank'))
  }

  function showInspectorLanding() {
    activeInspectorPanelTabId = null
    selectedArtifactId = null
    setInspectorWidth(INSPECTOR_MINIMUM_WIDTH, false, 'regular')
    shell.classList.add('inspector-open')
    inspectorPanel.setAttribute('aria-hidden', 'false')
    setInspectorModuleMenu(false)
    renderInspector()
  }

  function openInspector(tab: InspectorTab, workRunId?: string, revealSelection = true) {
    if (tab === 'browser') {
      const browserTab = browserSnapshot?.tabs.find(candidate => candidate.id === browserSnapshot?.activeTabId)
      showInspectorPanelTab(browserTab
        ? {
            id: `browser:${browserTab.id}`,
            kind: 'browser',
            inspectorTab: 'browser',
            title: browserTab.crashed ? t('workbench.browser.pageStopped') : browserTab.title || t('workbench.browser.newTab'),
            iconName: 'browser',
            browserTabId: browserTab.id,
          }
        : {
            id: 'browser:new',
            kind: 'browser',
            inspectorTab: 'browser',
            title: t('workbench.browser.newTab'),
            iconName: 'browser',
          }, workRunId, revealSelection)
      return
    }
    showInspectorPanelTab(inspectorModuleDescriptor(tab), workRunId, revealSelection)
  }

  function openFileInspectorTab(target: RetrievalFileTarget) {
    if (!currentSnapshot) return
    const workspacePath = currentSnapshot.workspace.path
    const vps = (currentSnapshot as DesktopWorkbenchSnapshot).workspace.vps
    const fileRoot = vps?.path ?? workspacePath
    const path = target.path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(target.path)
      ? target.path : `${fileRoot.replace(/\/$/, '')}/${target.path.replace(/^\.\//, '')}`
    const id = `file:${workspacePath}:${path}`
    const file = { ...target, path }
    showInspectorPanelTab({ id, kind: 'file', inspectorTab: 'outputs', title: path.split(/[\\/]/).at(-1) || path,
      iconName: 'file', file, workspacePath })
    if (!fileEditorPanels.size && currentInspectorWidthMode() === 'regular') setInspectorWidth(Math.max(inspectorPanel.getBoundingClientRect().width, Math.min(680, inspectorMainContentWidth() * 0.58)), true, 'regular')
    fileEditorPanels.get(id)?.reveal(file)
  }

  function openInspectorNewTab() {
    showInspectorPanelTab({ id: `landing:${crypto.randomUUID()}`, kind: 'landing', inspectorTab: 'outputs', title: t('workbench.browser.newTab'), iconName: 'plus' })
  }

  function renderInspectorNewTab() {
    const tabId = activeInspectorPanelTabId!
    const existing = inspectorLandingPanels.get(tabId)
    if (existing) { if (inspectorContent.firstElementChild !== existing) inspectorContent.replaceChildren(existing); return }
    const landing = document.createElement('div')
    landing.className = 'inspector-new-tab'
    const heading = document.createElement('h3')
    heading.textContent = t('workbench.inspector.openTools')
    const choices = document.createElement('div')
    choices.className = 'inspector-new-tab-choices'
    const choose = (title: string, iconName: string, action: () => void) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.innerHTML = icon(iconName)
      const label = document.createElement('span'); label.textContent = title; button.append(label)
      button.addEventListener('click', action); choices.append(button)
    }
    choose(t('workbench.inspector.browser'), 'browser', () => { void openBrowserInInspector('about:blank') })
    for (const item of INSPECTOR_UTILITY_NAVIGATION) choose(item.label, item.iconName, () => openInspector(item.tab))
    landing.append(heading, choices)
    inspectorLandingPanels.set(tabId, landing)
    inspectorContent.replaceChildren(landing)
  }

  function renderFileEditorTab(tab: InspectorPanelTab) {
    if (!tab.file || !bridge) return
    const existing = fileEditorPanels.get(tab.id)
    if (existing) { if (inspectorContent.firstElementChild !== existing.element) inspectorContent.replaceChildren(existing.element); return }
    inspectorContent.innerHTML = `<div class="empty-inspector"><p>${t('workbench.inspector.editorPreparing')}</p></div>`
    if (fileEditorLoads.has(tab.id)) return
    fileEditorLoads.add(tab.id)
    void import('./fileEditor').then(({ createFileEditorPanel }) => {
      if (lifetime.disposed || !inspectorPanelTabs.some(item => item.id === tab.id)) return
      if (tab.workspacePath !== currentSnapshot?.workspace.path) return
      const vps = (currentSnapshot as DesktopWorkbenchSnapshot).workspace.vps
      const panel = createFileEditorPanel(tab.file!, bridge!, () => renderInspectorChrome(), path => openFileInspectorTab({ path }),
        vps?.path ?? tab.workspacePath!, Boolean(vps))
      fileEditorPanels.set(tab.id, panel)
      if (activeInspectorPanelTabId === tab.id) renderInspector()
    }).catch(error => {
      if (activeInspectorPanelTabId === tab.id) { inspectorContent.replaceChildren(); const note = document.createElement('p'); note.textContent = errorMessage(error); inspectorContent.append(note) }
    }).finally(() => fileEditorLoads.delete(tab.id))
  }

  function openArtifactInspectorTab(artifact: WorkbenchSnapshot['artifacts']['artifacts'][number]) {
    showInspectorPanelTab({
      id: `artifact:${artifact.id}`,
      kind: 'artifact',
      inspectorTab: 'outputs',
      title: artifact.name,
      iconName: artifactIconName(artifact.kind),
      isPreview: true,
      artifactId: artifact.id,
    })
  }

  function openChangeInspectorTab(change: ChangeSummary) {
    showInspectorPanelTab({
      id: `change:${change.operation}:${change.path}`,
      kind: 'change',
      inspectorTab: 'outputs',
      title: change.path.split(/[\\/]/).at(-1) || change.path,
      iconName: 'code',
      change,
    })
  }

  function reopenInspector() {
    const activeTab = activeInspectorPanelTab()
    if (activeTab) showInspectorPanelTab(activeTab)
    else showInspectorLanding()
  }

  function closeInspector() {
    const returnFocus = inspectorPanel.contains(document.activeElement)
    const trigger = inspectorEntryTrigger
    inspectorEntryTrigger = null
    childPanel?.hide()
    terminalPanel?.setVisible(false)
    shell.classList.remove('inspector-open')
    inspectorPanel.setAttribute('aria-hidden', 'true')
    setInspectorModuleMenu(false)
    browserLayoutMode = 'portrait'
    inspectorUserFullWidth = false
    scheduleBrowserBoundsSync()
    updateInspectorToggleState()
    if (returnFocus) (trigger && !conversationTools.hidden ? trigger : inspectorToggle).focus({ preventScroll: true })
  }

  function updateConversationTools() {
    conversationTools.hidden = !mainPanel.classList.contains('has-conversation') || shell.classList.contains('inspector-open')
  }

  function toggleTerminalDrawer() {
    if (shell.classList.contains('inspector-open') && activeInspectorPanelTab()?.inspectorTab === 'terminal') closeInspector()
    else openInspector('terminal')
  }

  function updateInspectorToggleState() {
    const open = shell.classList.contains('inspector-open')
    const terminalOpen = open && activeInspectorPanelTab()?.inspectorTab === 'terminal'
    mainPanel.inert = open && currentInspectorWidthMode() === 'full'
    inspectorToggle.classList.toggle('active', open)
    inspectorToggle.setAttribute('aria-pressed', String(open))
    inspectorToggle.title = open ? t('workbench.inspector.closeDrawer') : t('workbench.inspector.openDrawer')
    inspectorToggle.setAttribute('aria-label', inspectorToggle.title)
    terminalToggle.classList.toggle('active', terminalOpen)
    terminalToggle.setAttribute('aria-pressed', String(terminalOpen))
    terminalToggle.title = terminalOpen ? t('terminal.hide') : t('terminal.show')
    terminalToggle.setAttribute('aria-label', terminalToggle.title)
    updateConversationTools()
  }

  function artifactKindLabel(kind: WorkbenchSnapshot['artifacts']['artifacts'][number]['kind']): string {
    const key = ({
      document: 'workbench.artifact.kind.document', pdf: 'workbench.artifact.kind.pdf', presentation: 'workbench.artifact.kind.presentation',
      spreadsheet: 'workbench.artifact.kind.spreadsheet', image: 'workbench.artifact.kind.image', archive: 'workbench.artifact.kind.archive',
      code: 'workbench.artifact.kind.code', data: 'workbench.artifact.kind.data', other: 'workbench.artifact.kind.other',
    } as const)[kind]
    return t(key)
  }

  function artifactSourceLabel(source: WorkbenchSnapshot['artifacts']['artifacts'][number]['source']): string {
    const key = ({ agent: 'workbench.artifact.source.agent', browser: 'workbench.artifact.source.browser', 'browser-download': 'workbench.artifact.source.browserDownload', import: 'workbench.artifact.source.import', plugin: 'workbench.artifact.source.plugin' } as const)[source]
    return t(key)
  }

  function renderArtifactDetail(artifactId: string) {
    if (!currentSnapshot) return
    const artifact = currentSnapshot.artifacts.artifacts.find(item => item.id === artifactId)
    if (!artifact) {
      inspectorContent.innerHTML = `<div class="empty-inspector"><div class="empty-module-icon"></div><h3>${t('workbench.artifact.unavailable.title')}</h3><p>${t('workbench.artifact.unavailable.body')}</p></div>`
      return
    }
    const heading = document.createElement('section')
    heading.className = 'artifact-detail-heading'
    const copy = document.createElement('div')
    const name = document.createElement('strong')
    name.textContent = artifact.name
    const meta = document.createElement('small')
    meta.textContent = `${artifactKindLabel(artifact.kind)} · ${artifactSourceLabel(artifact.source)} · ${formatNumber(Math.max(1, Math.round(artifact.size / 1024)))} KB`
    copy.append(name, meta)
    const actions = document.createElement('div')
    for (const [label, action] of [
      [t('workbench.artifact.action.open'), () => bridge?.openArtifact(artifact.id)],
      [t('workbench.artifact.action.reveal'), () => bridge?.revealArtifact(artifact.id)],
      [t('workbench.artifact.action.export'), () => bridge?.exportArtifact(artifact.id)],
    ] as const) {
      const button = document.createElement('button')
      button.textContent = label
      button.disabled = !artifact.available
      button.addEventListener('click', () => void Promise.resolve(action()).catch(error => showToast(errorMessage(error))))
      actions.append(button)
    }
    const remove = document.createElement('button')
    remove.className = 'danger'
    const managedFile = artifact.source === 'browser' || artifact.source === 'browser-download' || artifact.metadata?.visualSource === 'computer'
    remove.textContent = managedFile ? t('workbench.artifact.action.delete') : t('workbench.artifact.action.removeRecord')
    remove.addEventListener('click', async () => {
      const confirmed = await openWorkbenchDialog({
        title: managedFile ? t('workbench.artifact.delete.title') : t('workbench.artifact.removeRecord.title'),
        message: managedFile ? t('workbench.artifact.delete.body') : t('workbench.artifact.removeRecord.body'),
        confirmLabel: managedFile ? t('common.delete') : t('common.remove'),
        danger: true,
      })
      if (confirmed !== true) return
      try {
        await bridge?.removeArtifact(artifact.id)
        artifactPreviewCache.delete(artifact.id)
        artifactThumbnailCache.delete(artifact.id)
        await closeInspectorPanelTab(`artifact:${artifact.id}`)
        if (bridge) applySnapshot(await bridge.getSnapshot(), false)
      } catch (error) { showToast(errorMessage(error)) }
    })
    actions.append(remove)
    heading.append(copy, actions)
    const surface = document.createElement('div')
    surface.className = `artifact-preview artifact-preview-${artifact.kind}`
    if (!artifact.available) {
      surface.innerHTML = `<div class="artifact-preview-message"><strong>${t('workbench.artifact.unavailableFile.title')}</strong><p>${t('workbench.artifact.unavailableFile.body')}</p></div>`
    } else {
      const preview = artifactPreviewCache.get(artifact.id)
      if (preview?.mode === 'image' && preview.dataUrl) {
        const image = document.createElement('img')
        image.src = preview.dataUrl
        image.alt = artifact.name
        surface.append(image)
      } else if (preview?.mode === 'pdf' && preview.dataUrl) {
        const frame = document.createElement('iframe')
        frame.src = preview.dataUrl
        frame.title = artifact.name
        surface.append(frame)
      } else if (preview?.mode === 'text') {
        const pre = document.createElement('pre')
        pre.textContent = preview.text || ''
        surface.append(pre)
        if (preview.message) {
          const note = document.createElement('p')
          note.className = 'artifact-preview-note'
          note.textContent = preview.message
          surface.prepend(note)
        }
      } else if (preview?.mode === 'external') {
        const message = document.createElement('div')
        message.className = 'artifact-preview-message'
        const kind = document.createElement('strong')
        kind.textContent = artifactKindLabel(artifact.kind)
        const detail = document.createElement('p')
        detail.textContent = preview.message || t('workbench.artifact.openWithSystem')
        message.append(kind, detail)
        surface.append(message)
      } else {
        surface.innerHTML = `<div class="artifact-preview-message loading"><span></span><p>${t('workbench.artifact.preparingPreview')}</p></div>`
        if (!artifactPreviewLoading && bridge) {
          artifactPreviewLoading = true
          void loadArtifactPreview(artifact.id).catch(error => showToast(errorMessage(error))).finally(() => {
            artifactPreviewLoading = false
            if (selectedArtifactId === artifact.id) renderInspector()
          })
        }
      }
    }
    inspectorContent.append(heading, surface)
  }

  function prependComputerActivity() {
    const state = computerControls?.getCompanionState()
    if (!state) return
    const section = document.createElement('section')
    section.className = `companion-computer-activity${state.attention ? ' attention' : ''}`
    section.innerHTML = `${icon('computer')}<span><strong></strong><small></small></span><b></b>`
    section.querySelector('strong')!.textContent = state.title
    section.querySelector('small')!.textContent = state.detail
    section.querySelector('b')!.textContent = state.attention ? t('workbench.computer.attention') : t('workbench.computer.inProgress')
    inspectorContent.prepend(section)
  }

  function renderInspector() {
    renderInspectorChrome()
    updateInspectorToggleState()
    const activePanelTab = activeInspectorPanelTab()
    const terminalView = activePanelTab?.inspectorTab === 'terminal'
    inspectorContent.hidden = terminalView
    terminalPanel?.setVisible(terminalView && shell.classList.contains('inspector-open'))
    inspectorContent.classList.toggle('file-editor-content', activePanelTab?.kind === 'file')
    const childView = activePanelTab?.kind === 'module' && activePanelTab.inspectorTab === 'agents'
    inspectorContent.classList.toggle('child-session-content', childView)
    shell.classList.toggle('child-inspector-open', childView)
    if (!childView) childPanel?.hide()
    if (terminalView) {
      scheduleBrowserBoundsSync()
      return
    }
    if (!activePanelTab) {
      renderInspectorLanding()
      scheduleBrowserBoundsSync()
      return
    }
    const snapshot = currentSnapshot
    if (!snapshot) {
      inspectorContent.innerHTML = `<div class="empty-inspector"><p>${t('workbench.inspector.coreStarting')}</p></div>`
      return
    }
    if (activePanelTab.kind === 'file' && activePanelTab.workspacePath !== snapshot.workspace.path) {
      inspectorContent.innerHTML = `<div class="empty-inspector"><p>${t('desktop.vps.fileLocationChanged')}</p></div>`
      return
    }
    if (activePanelTab.inspectorTab === 'git' && (snapshot as DesktopWorkbenchSnapshot).workspace.vps) {
      inspectorContent.innerHTML = `<div class="empty-inspector"><p>${t('desktop.vps.gitThroughTerminal')}</p></div>`
      return
    }
    if (activePanelTab.inspectorTab === 'files' && bridge) {
      inspectorContent.classList.remove('browser-content')
      if (inspectorFilePicker?.workspacePath !== snapshot.workspace.path) {
        inspectorFilePicker = {
          workspacePath: snapshot.workspace.path,
          element: createWorkspaceFilePicker(bridge, path => openFileInspectorTab({ path })),
        }
      }
      if (inspectorContent.firstElementChild !== inspectorFilePicker.element) inspectorContent.replaceChildren(inspectorFilePicker.element)
      scheduleBrowserBoundsSync()
      return
    }
    if (childView) {
      inspectorContent.classList.remove('browser-content')
      childPanel?.mount(inspectorContent)
      scheduleBrowserBoundsSync()
      return
    }
    if (activePanelTab.kind === 'file') { inspectorContent.classList.remove('browser-content'); scheduleBrowserBoundsSync(); renderFileEditorTab(activePanelTab); return }
    if (activePanelTab.kind === 'landing') { inspectorContent.classList.remove('browser-content'); scheduleBrowserBoundsSync(); renderInspectorNewTab(); return }
    inspectorContent.replaceChildren()
    inspectorContent.classList.toggle('browser-content', activePanelTab?.kind === 'browser')
    scheduleBrowserBoundsSync()

    const panelActions = {
      compactContext: async () => {
        if (!bridge) return
        try {
          const result = await bridge.executeCommand('context.compact')
          await handleCommandResult(result)
          if (result.message) showToast(result.message)
        } catch (error) {
          showToast(errorMessage(error))
        }
      },
      refreshGit: async () => {
        if (!bridge) return
        try {
          const result = await bridge.executeCommand('git.refresh')
          await handleCommandResult(result)
          if (result.message) showToast(result.message)
        } catch (error) {
          showToast(errorMessage(error))
        }
      },
      acknowledgeNotification: async (id: string) => {
        if (!bridge) return
        try {
          await bridge.acknowledgeNotification(id)
          const next = await bridge.getSnapshot()
          applySnapshot(next, false)
        } catch (error) {
          showToast(errorMessage(error))
        }
      },
      controlWorkStep: async (id: string, action: WorkStepControlAction) => {
        if (!bridge) return
        try {
          const result = await bridge.controlWorkStep(id, action)
          applySnapshot(result.snapshot, false)
          const messages = { retry: 'workbench.step.retryReady', skip: 'workbench.step.skipped', cancel: 'workbench.step.cancelled', resume: 'workbench.step.resumed' } as const
          showToast(t(messages[action]))
        } catch (error) {
          showToast(errorMessage(error))
        }
      },
      pauseRun: async () => {
        if (!bridge) return
        await bridge.pause()
        applySnapshot(await bridge.getSnapshot(), false)
      },
      resumeRun: async () => {
        if (!bridge) return
        await bridge.resume()
        applySnapshot(await bridge.getSnapshot(), false)
      },
      stopRun: async () => {
        if (!bridge) return
        try {
          await bridge.stop(snapshot.conversation.id)
        } catch (error) {
          showToast(errorMessage(error))
        }
      },
      selectWorkRun: (id: string) => {
        selectedWorkRunId = id
        renderInspector()
      },
      stageGit: async (paths: string[]) => {
        if (!bridge) return
        const response = await bridge.gitStage(paths)
        applySnapshot(response.snapshot, false)
        if (!response.result.ok) { showToast(response.result.error || t('workbench.git.stageFailed')); return }
        showToast(t('workbench.git.stagedSelected'))
      },
      unstageGit: async (paths: string[]) => {
        if (!bridge) return
        const response = await bridge.gitUnstage(paths)
        applySnapshot(response.snapshot, false)
        if (!response.result.ok) { showToast(response.result.error || t('workbench.git.unstageFailed')); return }
        showToast(t('workbench.git.unstaged'))
      },
      commitGit: async (message: string) => {
        if (!bridge) return
        const response = await bridge.gitCommit(message)
        applySnapshot(response.snapshot, false)
        if (!response.result.ok) { showToast(response.result.error || t('workbench.git.commitFailed')); return }
        showToast(response.result.nothingToCommit ? t('workbench.git.nothingToCommit') : `${t('workbench.git.commitCreated')}${response.result.hash ? ` · ${response.result.hash.slice(0, 8)}` : ''}`)
      },
      createGitBranch: async (name: string) => {
        if (!bridge) return
        const response = await bridge.gitCreateBranch(name)
        applySnapshot(response.snapshot, false)
        if (!response.result.ok) { showToast(response.result.error || t('workbench.git.createBranchFailed')); return }
        showToast(t('workbench.git.branchSwitched', { name }))
      },
      switchGitBranch: async (name: string) => {
        if (!bridge) return
        const response = await bridge.gitSwitchBranch(name)
        applySnapshot(response.snapshot, false)
        if (!response.result.ok) { showToast(response.result.error || t('workbench.git.switchBranchFailed')); return }
        showToast(t('workbench.git.branchSwitched', { name }))
      },
      restoreGit: async (paths: string[]) => {
        if (!bridge) return
        const response = await bridge.gitRestore(paths)
        applySnapshot(response.snapshot, false)
        if (!response.result.ok) { showToast(response.result.error || t('workbench.git.restoreFailed')); return }
        showToast(t('workbench.git.restored'))
      },
      pushGit: async (remote?: string, branch?: string, setUpstream?: boolean) => {
        if (!bridge) return
        const response = await bridge.gitPush(remote, branch, setUpstream)
        applySnapshot(response.snapshot, false)
        if (!response.result.ok) { showToast(response.result.error || t('workbench.git.pushFailed')); return }
        showToast(t('workbench.git.pushed'))
      },
      readGitDiff: async (path: string, scope: 'working' | 'staged' | 'all') => {
        if (!bridge) throw new Error(t('workbench.git.readDiffUnavailable'))
        const response = await bridge.gitDiff(path, scope)
        if (!response.result.ok) throw new Error(response.result.error || t('workbench.git.readDiffFailed'))
        return response.result.output || t('workbench.git.noDiff')
      },
      confirm: async (dialogTitle: string, message: string, danger = false) => (
        await openWorkbenchDialog({ title: dialogTitle, message, confirmLabel: danger ? t('common.continue') : t('common.confirm'), danger }) === true
      ),
      prompt: async (dialogTitle: string, message: string, initialValue = '') => {
        const value = await openWorkbenchDialog({ title: dialogTitle, message, confirmLabel: t('common.continue'), inputValue: initialValue })
        return typeof value === 'string' && value.trim() ? value.trim() : null
      },
    }

    if (activePanelTab?.kind === 'browser') {
      const active = activeBrowserTab()
      if (!browserSnapshot?.visible || !active) {
        inspectorContent.innerHTML = `<div class="empty-inspector browser-empty"><div class="empty-module-icon">${icon('browser')}</div><h3>${t('workbench.browser.openTitle')}</h3><p>${t('workbench.browser.openBody')}</p><button class="empty-inspector-action">${t('workbench.browser.start')}</button></div>`
        inspectorContent.querySelector<HTMLButtonElement>('.empty-inspector-action')?.addEventListener('click', () => void openBrowserInInspector(active?.url || 'about:blank'))
        return
      }
      const browserPanel = document.createElement('div')
      browserPanel.className = 'inspector-browser'

      const toolbar = document.createElement('div')
      toolbar.className = 'inspector-browser-toolbar'
      const navigation = document.createElement('div')
      navigation.className = 'inspector-browser-navigation'
      const createNavigationButton = (name: string, label: string, disabled: boolean, action: () => void) => {
        const button = document.createElement('button')
        button.dataset.browserCommand = name
        button.title = label
        button.disabled = disabled
        button.innerHTML = icon(name)
        button.addEventListener('click', action)
        return button
      }
      const back = createNavigationButton('back', t('workbench.browser.back'), !active.canGoBack, () => {
        const tabId = activeBrowserTab()?.id
        if (tabId) void bridge?.browserBack(tabId).then(renderBrowserSnapshot).catch(error => showToast(errorMessage(error)))
      })
      const forward = createNavigationButton('forward', t('workbench.browser.forward'), !active.canGoForward, () => {
        const tabId = activeBrowserTab()?.id
        if (tabId) void bridge?.browserForward(tabId).then(renderBrowserSnapshot).catch(error => showToast(errorMessage(error)))
      })
      const reload = createNavigationButton('reload', active.loading ? t('workbench.browser.reload') : t('workbench.browser.refresh'), false, () => {
        const tabId = activeBrowserTab()?.id
        if (tabId) void bridge?.browserReload(tabId).then(renderBrowserSnapshot).catch(error => showToast(errorMessage(error)))
      })
      if (active.loading) reload.classList.add('loading')
      navigation.append(back, forward, reload)

      const addressForm = document.createElement('form')
      addressForm.className = 'inspector-browser-address-form'
      addressForm.innerHTML = icon('globe')
      const address = document.createElement('input')
      address.className = 'inspector-browser-address'
      address.setAttribute('aria-label', t('workbench.browser.address'))
      address.placeholder = t('workbench.browser.searchOrUrl')
      address.autocomplete = 'off'
      address.spellcheck = false
      address.value = active.url === 'about:blank' ? '' : active.url
      addressForm.append(address)
      addressForm.addEventListener('submit', event => {
        event.preventDefault()
        address.blur()
        navigateBrowserAddress(address.value, activeBrowserTab()?.id)
      })

      const actions = document.createElement('div')
      actions.className = 'inspector-browser-actions'
      const external = document.createElement('button')
      external.dataset.browserCommand = 'external'
      external.title = t('workbench.browser.openExternal')
      external.innerHTML = icon('external')
      external.disabled = active.url === 'about:blank'
      external.addEventListener('click', () => {
        const url = activeBrowserTab()?.url
        if (url && url !== 'about:blank') void bridge?.openExternal(url).catch(error => showToast(errorMessage(error)))
      })
      actions.append(external)
      toolbar.append(navigation, addressForm, actions)
      const surface = document.createElement('div')
      surface.className = 'inspector-browser-surface'
      surface.innerHTML = `<div>${icon('browser')}<p>${t('workbench.browser.preparingPage')}</p></div>`
      browserPanel.append(toolbar, surface)
      inspectorContent.append(browserPanel)
      scheduleBrowserBoundsSync()
      return
    }

    if (activePanelTab?.kind === 'module' && activePanelTab.inspectorTab === 'activity') {
      renderActivityPanel(inspectorContent, snapshot, panelActions, selectedWorkRunId)
      prependComputerActivity()
      return
    }

    if (activePanelTab?.kind === 'change' && activePanelTab.change) {
      const preview = document.createElement('div')
      preview.className = 'output-diff-preview'
      inspectorContent.append(preview)
      renderDiffPreview(preview, activePanelTab.change)
      return
    }

    if (activePanelTab?.kind === 'artifact' && activePanelTab.artifactId) {
      renderArtifactDetail(activePanelTab.artifactId)
      return
    }

    if (activePanelTab?.kind === 'module' && activePanelTab.inspectorTab === 'outputs') {
      const changes = collectChanges(snapshot.conversation.turns)
      const artifacts = snapshot.artifacts.artifacts
      const previews = snapshot.activity.runtimeTasks
        .map(task => ({ task, view: describeRuntimeTask(task) }))
        .filter(item => item.view?.category === 'service' && item.view.previewUrl)
        .sort((left, right) => right.task.updatedAt - left.task.updatedAt)
      if (changes.length === 0 && previews.length === 0 && artifacts.length === 0) {
        inspectorContent.innerHTML = `<div class="empty-inspector"><div class="empty-module-icon">${icon('outputs')}</div><h3>${t('workbench.output.empty.title')}</h3><p>${t('workbench.output.empty.body')}</p></div>`
        return
      }
      const list = document.createElement('div')
      list.className = 'output-list'
      for (const artifact of artifacts) {
        const button = document.createElement('button')
        button.className = `output-item artifact-item${artifact.available ? '' : ' unavailable'}`
        const glyph = document.createElement('span')
        glyph.innerHTML = icon(artifactIconName(artifact.kind))
        const copy = document.createElement('span')
        const name = document.createElement('strong')
        name.textContent = artifact.name
        const detail = document.createElement('small')
        detail.textContent = artifact.available
          ? `${artifactKindLabel(artifact.kind)} · ${artifactSourceLabel(artifact.source)} · ${formatRelativeTime(artifact.updatedAt)}`
          : `${artifactKindLabel(artifact.kind)} · ${t('workbench.artifact.unavailable')}`
        copy.append(name, detail)
        const arrow = document.createElement('span')
        arrow.className = 'output-item-arrow'
        arrow.innerHTML = icon('chevron')
        button.append(glyph, copy, arrow)
        button.addEventListener('click', () => openArtifactInspectorTab(artifact))
        list.append(button)
      }
      for (const { task, view } of previews) {
        if (!view?.previewUrl) continue
        const button = document.createElement('button')
        button.className = `output-item local-preview-item ${task.status}`
        button.disabled = !view.active
        const glyph = document.createElement('span')
        glyph.innerHTML = icon('preview')
        const copy = document.createElement('span')
        const name = document.createElement('strong')
        name.textContent = t('workbench.output.localPreview')
        const detail = document.createElement('small')
        detail.textContent = view.active ? view.title : `${view.title} · ${view.detail}`
        copy.append(name, detail)
        const action = document.createElement('span')
        action.textContent = view.active ? t('workbench.output.open') : t('workbench.output.stopped')
        button.append(glyph, copy, action)
        button.addEventListener('click', () => void openBrowserInInspector(view.previewUrl!))
        list.append(button)
      }
      for (const change of changes) {
        const button = document.createElement('button')
        button.className = 'output-item'
        const glyph = document.createElement('span')
        glyph.innerHTML = icon(change.operation === 'write' ? 'changeAdd' : change.operation === 'delete' ? 'changeDelete' : 'changeModify')
        const copy = document.createElement('span')
        const name = document.createElement('strong')
        name.textContent = change.path.split(/[\\/]/).at(-1) || change.path
        const path = document.createElement('small')
        path.textContent = `${change.path} · +${change.addedLines ?? 0} −${change.removedLines ?? 0}`
        copy.append(name, path)
        const arrow = document.createElement('span')
        arrow.className = 'output-item-arrow'
        arrow.innerHTML = icon('chevron')
        button.append(glyph, copy, arrow)
        button.addEventListener('click', () => openChangeInspectorTab(change))
        list.append(button)
      }
      inspectorContent.append(list)
      return
    }

    if (activePanelTab?.kind === 'module' && activePanelTab.inspectorTab === 'git') {
      renderGitPanel(inspectorContent, snapshot, panelActions)
      return
    }

    if (activePanelTab.kind !== 'module' || activePanelTab.inspectorTab !== 'context') return
    renderContextPanel(inspectorContent, snapshot, panelActions)
    const group = document.createElement('div')
    group.className = 'inspector-group'
    const label = document.createElement('div')
    label.className = 'group-label'
    label.textContent = t('workbench.context.source')
    group.append(label, createContextItem('folder', snapshot.workspace.name, snapshot.workspace.path, true))
    const attachments = snapshot.conversation.turns.flatMap(turn => turn.metadata?.attachments || [])
    for (const attachment of attachments) group.append(createContextItem('folder', attachment.filename, `${Math.max(1, Math.round(attachment.size / 1024))} KB`))
    for (const file of snapshot.draft.files) group.append(createContextItem('folder', file.filename, t('workbench.context.pendingFile')))
    if (attachments.length === 0 && snapshot.draft.files.length === 0) group.append(createMutedNote(t('workbench.context.empty')))
    inspectorContent.append(group)
  }

  function createContextItem(iconName: string, itemTitle: string, itemDetail: string, checked = false): HTMLElement {
    const item = document.createElement('div')
    item.className = 'context-item'
    item.innerHTML = icon(iconName)
    const copy = document.createElement('span')
    const title = document.createElement('strong')
    title.textContent = itemTitle
    const detail = document.createElement('small')
    detail.textContent = itemDetail
    copy.append(title, detail)
    item.append(copy)
    if (checked) {
      const mark = document.createElement('span')
      mark.className = 'context-check'
      mark.innerHTML = icon('check')
      item.append(mark)
    }
    return item
  }

  function createMutedNote(text: string): HTMLElement {
    const note = document.createElement('p')
    note.className = 'inspector-note'
    note.textContent = text
    return note
  }

  function currentDraft() {
    return {
      text: taskInput.value,
      attachments: draftAttachments.map(attachment => ({ ...attachment })),
      files: draftFiles.map(file => ({ ...file })),
      pendingPastes: pendingPastes.map(paste => ({ ...paste })),
      capabilities: { items: draftCapabilities.map(capability => ({ ...capability })) },
    }
  }

  function scheduleDraftRecord() {
    if (draftTimer !== null) lifetime.clearTimeout(draftTimer)
    draftTimer = lifetime.timeout(() => {
      draftTimer = null
      const draft = currentDraft()
      if (bridge) void draftRecordQueue.enqueue(() => bridge.recordDraft(draft)).catch(() => undefined)
    }, 350)
  }

  async function persistDraftNow(): Promise<void> {
    if (draftTimer !== null) {
      lifetime.clearTimeout(draftTimer)
      draftTimer = null
    }
    const draft = currentDraft()
    if (bridge) await draftRecordQueue.enqueue(() => bridge.recordDraft(draft))
  }

  function renderDraftTray() {
    draftTray.replaceChildren()
    const items: Array<{ id: string; kind: 'file' | 'paste'; label: string; detail: string }> = [
      ...draftFiles.map(item => ({ id: item.id, kind: 'file' as const, label: item.filename, detail: `${Math.max(1, Math.round(item.size / 1024))} KB`, path: item.path })),
      ...pendingPastes.map(item => ({ id: item.placeholder, kind: 'paste' as const, label: t('workbench.draft.largePaste'), detail: t('workbench.draft.characters', { count: formatNumber(item.text.length) }) })),
    ]
    draftTray.classList.toggle('visible', draftAttachments.length + items.length > 0)

    if (draftAttachments.length) {
      const imageStrip = document.createElement('div')
      imageStrip.className = 'draft-image-strip'
      const lightboxItems = attachmentLightboxItems(draftAttachments)
      draftAttachments.forEach((attachment, imageIndex) => {
        const card = document.createElement('article')
        card.className = 'draft-image-card'
        const preview = document.createElement('button')
        preview.type = 'button'
        preview.className = 'draft-image-preview'
        preview.setAttribute('aria-label', t('workbench.draft.viewImage', { index: formatNumber(imageIndex + 1) }))
        const placeholder = document.createElement('span')
        placeholder.className = 'attachment-image-placeholder'
        placeholder.dataset.failedLabel = t('workbench.attachment.previewFailed')
        const image = document.createElement('img')
        image.alt = attachment.filename
        image.decoding = 'async'
        preview.append(placeholder, image)
        preview.addEventListener('click', () => imageLightbox?.open(lightboxItems, imageIndex))
        hydrateAttachmentThumbnail(preview, image, attachment.path, true)
        const remove = document.createElement('button')
        remove.type = 'button'
        remove.className = 'draft-image-remove'
        remove.title = t('workbench.draft.removeImage')
        remove.setAttribute('aria-label', t('workbench.draft.removeImage'))
        remove.addEventListener('click', () => {
          draftAttachments = draftAttachments.filter(candidate => candidate.id !== attachment.id)
          renderDraftTray()
          scheduleDraftRecord()
          if (currentSnapshot) updateRunButton(currentSnapshot)
        })
        card.append(preview, remove)
        imageStrip.append(card)
      })
      draftTray.append(imageStrip)
    }

    for (const item of items) {
      const chip = document.createElement('article')
      chip.className = `draft-chip ${item.kind}`
      const preview = document.createElement('span')
      preview.className = 'draft-chip-preview'
      preview.innerHTML = icon(item.kind === 'paste' ? 'paste' : 'folder')
      const copy = document.createElement('span')
      const label = document.createElement('strong')
      label.textContent = item.label
      const detail = document.createElement('small')
      detail.textContent = item.detail
      copy.append(label, detail)
      const remove = document.createElement('button')
      remove.title = t('common.remove')
      remove.innerHTML = icon('close')
      remove.addEventListener('click', () => {
        draftAttachments = draftAttachments.filter(attachment => attachment.id !== item.id)
        draftFiles = draftFiles.filter(file => file.id !== item.id)
        const paste = pendingPastes.find(candidate => candidate.placeholder === item.id)
        if (paste) taskInput.value = taskInput.value.replace(paste.placeholder, '').replace(/\n{3,}/g, '\n\n').trimStart()
        pendingPastes = pendingPastes.filter(candidate => candidate.placeholder !== item.id)
        renderDraftTray()
        scheduleDraftRecord()
        if (currentSnapshot) updateRunButton(currentSnapshot)
      })
      chip.append(preview, copy, remove)
      draftTray.append(chip)
    }
  }

  function renderCapabilityTray() {
    capabilityTray.replaceChildren()
    capabilityTray.classList.toggle('visible', draftCapabilities.length > 0)
    for (const capability of draftCapabilities) {
      const chip = document.createElement('span')
      chip.className = `composer-capability ${capability.type}`
      chip.innerHTML = capability.type === 'skill'
        ? icon('spark')
        : capability.id === 'browser'
          ? icon('globe')
          : capability.id === 'computer'
            ? icon('computer')
            : icon('plug')
      const label = document.createElement('strong')
      label.textContent = capabilityDisplayName(capability)
      const remove = document.createElement('button')
      remove.title = t('workbench.capability.remove', { name: capabilityDisplayName(capability) })
      remove.innerHTML = icon('close')
      remove.addEventListener('click', async () => {
        draftCapabilities = draftCapabilities.filter(item => !(item.type === capability.type && item.id === capability.id))
        renderCapabilityTray()
        await persistDraftNow()
      })
      chip.append(label, remove)
      capabilityTray.append(chip)
    }
  }

  function loadDraft(snapshot: WorkbenchSnapshot) {
    taskInput.value = snapshot.draft.text || ''
    draftAttachments = snapshot.draft.attachments.map(attachment => ({ ...attachment }))
    draftFiles = snapshot.draft.files.map(file => ({ ...file }))
    pendingPastes = snapshot.draft.pendingPastes.map(paste => ({ ...paste }))
    draftCapabilities = snapshot.draft.capabilities.items.map(capability => ({ ...capability }))
    renderDraftTray()
    renderCapabilityTray()
  }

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

  function hasCurrentDraftInput(): boolean {
    return Boolean(taskInput.value.trim() || draftAttachments.length || draftFiles.length || pendingPastes.length)
  }

  function currentRunButtonPresentation(snapshot: WorkbenchSnapshot): ComposerRunButtonPresentation {
    return presentComposerRunButton({
      runtimeStatus: snapshot.runtime.status,
      submissionPending,
      hasDraftInput: hasCurrentDraftInput(),
      interactionLocked: Boolean(resendingTurnId) || submissionPauseRequested || composerActionGuard.active && !submissionPending,
    })
  }

  function updateRunButton(snapshot: WorkbenchSnapshot) {
    const active = submissionPending || snapshot.runtime.status === 'running' || snapshot.runtime.status === 'paused' || snapshot.runtime.status === 'awaiting-action'
    const presentation = currentRunButtonPresentation(snapshot)
    computerControls?.setRuntimeActive(active)
    runButton.classList.toggle('runtime-active', presentation.action !== 'send')
    runButton.disabled = presentation.disabled || (snapshot as DesktopWorkbenchSnapshot).workspace.vps?.available === false
    runButton.title = presentation.title
    runButton.setAttribute('aria-label', presentation.title)
    if (runButton.dataset.action !== presentation.action) {
      runButton.dataset.action = presentation.action
      runButton.innerHTML = icon(presentation.icon)
    }
  }

  function reasoningSummary(snapshot: WorkbenchSnapshot): string {
    const reasoning = snapshot.runtime.reasoning
    if (!reasoning || reasoning.enabled === false || reasoning.effort === 'none') return t('workbench.reasoning.off')
    if (reasoning.budgetTokens) return reasoningBudgetLabel(reasoning.budgetTokens)
    return reasoning.effort ? reasoningEffortLabel(reasoning.effort) : t('workbench.reasoning.on')
  }

  function applySnapshot(snapshot: WorkbenchSnapshot, renderConversation = true) {
    if (lifetime.disposed) return
    flushConversationDeltas()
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
    if (nextView === conversationView && initialSnapshotPainted) return
    if (rewriteCommitted) resendingTurnId = ''
    const conversationChanged = currentSnapshot?.conversation.id !== snapshot.conversation.id
    const firstSnapshot = !initialSnapshotPainted
    if (conversationChanged) {
      cancelCanonicalTaskFlowRender()
      historyRewriteRevision++
      // A new conversation opens at its latest content. Reading/expansion
      // anchors and in-flight scroll gestures belong to the previous one.
      resetTranscriptViewport()
      closeWorkflowSurface()
      selectedWorkRunId = null
      clearHistoryRewriteOptimisticTurn()
      clearPendingOptimisticUserTurn()
      submissionPending = false
      submissionPauseRequested = false
      resendingTurnId = ''
    }
    if (conversationChanged || rewriteCommitted) transcriptIndex.reset()
    for (const turn of snapshot.conversation.turns) {
      transcriptIndex.setTurn(turn)
      reconcileOptimisticUserTurn(turn)
    }
    transcriptIndex.setWorkProjection(snapshot.work.projection)
    if (currentSnapshot && ACTIVE_RUN_STATUSES.has(currentSnapshot.runtime.status) && !ACTIVE_RUN_STATUSES.has(nextView.status)) scheduleAccountRefresh()
    const vps = (snapshot as DesktopWorkbenchSnapshot).workspace.vps
    const previousVps = (currentSnapshot as DesktopWorkbenchSnapshot | null)?.workspace.vps
    currentSnapshot = snapshot
    if (vps?.id !== previousVps?.id) terminalPanel?.setLocation(vps?.id)
    childPanel?.update(snapshot.conversation.id, snapshot.activity.childSessions || [])
    conversationView = nextView
    taskFlowProjection = nextView.flow
    snapshot.runtime.status = nextView.status
    // Conversation changes render the new transcript inside paintSnapshot.
    if (!conversationChanged && !firstSnapshot && snapshot.activity.execution.runs.some(run => run.responseMode === 'task')) {
      scheduleCanonicalTaskFlowRender()
    }
    if (firstSnapshot) {
      // A window opened in the background may not receive animation frames yet.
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
    const hasWorkspace = workspaceSpecified(snapshot)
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
    app.querySelector('#reasoning-name')!.textContent = reasoningSummary(snapshot)
    reasoningTab.dataset.reasoningTone = reasoningTone(snapshot.runtime.reasoning)
    reasoningTab.classList.toggle('active', Boolean(snapshot.runtime.reasoning && snapshot.runtime.reasoning.enabled !== false && snapshot.runtime.reasoning.effort !== 'none'))
    const approvalLabel = approvalPolicyName(snapshot.runtime.approvalPolicy)
    const accessLabel = ({ 'read-only': t('workbench.access.readOnly'), 'workspace-write': t('workbench.access.workspace'), 'danger-full-access': t('workbench.access.full') } as Record<string, string>)[snapshot.runtime.capabilityProfile || ''] || t('workbench.access.default')
    app.querySelector('#runtime-policy')!.textContent = `${approvalLabel} · ${accessLabel}`
    const approvalName = app.querySelector<HTMLElement>('#approval-name')!
    approvalName.textContent = approvalLabel
    approvalIcon.innerHTML = approvalPolicyIcon(snapshot.runtime.approvalPolicy)
    approvalPill.dataset.policy = snapshot.runtime.approvalPolicy
    approvalPill.setAttribute('aria-label', t('workbench.approval.changeLabel', { name: approvalLabel }))
    if (firstSnapshot || conversationChanged) loadDraft(snapshot)
    else {
      renderCapabilityTray()
    }
    renderConversationList(snapshot)
    const canRenderConversation = renderConversation || snapshot.runtime.status === 'error'
    if (conversationChanged || canRenderConversation) {
      const nextTranscriptVersion = transcriptIndex.version
      if (conversationChanged || nextTranscriptVersion !== renderedTranscriptVersion) {
        if (editingTurnId && !conversationChanged) {
          pendingConversationRender = true
        } else {
          pendingConversationRender = false
          if (conversationChanged || firstSnapshot) {
            renderTurns()
          } else {
            scheduleCanonicalTaskFlowRender()
          }
          renderedTranscriptVersion = nextTranscriptVersion
        }
      }
    }
    reconcileConversationFailure(snapshot)
    refreshExecutionVisualEvidence(snapshot)
    if (shell.classList.contains('inspector-open')) renderInspector()
    updateRunButton(snapshot)
    renderRecoveryState(snapshot)
    const workflowRequest = snapshot.runtime.pendingRequests.find(request => request.ui)
    if (workflowRequest?.ui && (
      workflowSurfaceRequestId !== workflowRequest.id
      || workflowSurface?.dataset.stage !== workflowRequest.ui.stage
    )) {
      showWorkflowSurface({ requestId: workflowRequest.id, question: workflowRequest.question, ui: workflowRequest.ui })
    } else if (!workflowRequest && workflowSurface) {
      closeWorkflowSurface()
    }
    if (conversationChanged && !firstSnapshot) void refreshConversationSystemSnapshots()
  }

  function currentConversationTitle(snapshot: WorkbenchSnapshot): string {
    const indexed = snapshot.conversations.find(conversation => conversation.id === snapshot.conversation.id)
    if (indexed) return taskDisplayTitle(indexed)
    const firstPrompt = snapshot.conversation.turns.find(turn => turn.role === 'user' && turn.metadata?.internal !== true)?.content.trim()
    return firstPrompt ? firstPrompt.replace(/\s+/g, ' ').slice(0, 42) : NEW_TASK_TITLE
  }

  function renderBreadcrumb() {
    const snapshot = currentSnapshot
    const title = snapshot ? currentConversationTitle(snapshot) : t('desktop.workbench')
    breadcrumbTitle.textContent = title
    breadcrumb.setAttribute('aria-label', title)
  }

  function workspaceSpecified(snapshot: WorkbenchSnapshot): boolean {
    return (snapshot as DesktopWorkbenchSnapshot).workspace.specified !== false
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
      const rewriteRevision = historyRewriteRevision
      void bridge.getSnapshot()
        .then(snapshot => {
          if (rewriteRevision !== historyRewriteRevision) return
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
      showWorkflowSurface({ requestId: event.requestId, question: event.question, ui: event.ui })
      return
    }
    transcript.querySelector(`[data-request-id="${CSS.escape(event.requestId || '')}"]`)?.remove()
    const card = document.createElement('section')
    card.className = 'request-card'
    card.dataset.requestId = event.requestId || ''
    if (event.toolName && isBuiltInBrowserTool(event.toolName)) {
      card.classList.add('browser-request')
      const context = document.createElement('span')
      context.className = 'request-context'
      context.innerHTML = `${icon('globe')}<span>${t('workbench.request.webApproval')}</span>`
      card.append(context)
    } else if (event.toolName && isBuiltInComputerTool(event.toolName)) {
      card.classList.add('computer-request')
      const context = document.createElement('span')
      context.className = 'request-context'
      context.innerHTML = `${icon('computer')}<span>${t('workbench.request.computerApproval')}</span>`
      card.append(context)
    }
    const question = document.createElement('strong')
    question.textContent = event.question
    card.append(question)
    if (event.reason) {
      const reason = document.createElement('p')
      reason.textContent = event.reason
      card.append(reason)
    }
    const actions = document.createElement('div')
    actions.className = 'request-actions'
    const options = event.options?.length ? event.options : [t('workbench.request.submit')]
    if (event.options?.length) {
      for (const option of options) {
        const button = document.createElement('button')
        button.className = 'request-button'
        button.textContent = ({ 'allow-once': t('workbench.request.allowOnce'), 'allow-run': t('workbench.request.allowRun'), 'allow-session': t('workbench.request.allowSession'), deny: t('workbench.request.deny') } as Record<string, string>)[option] || option
        button.addEventListener('click', () => void resolveRequest(event.requestId || '', option, card))
        actions.append(button)
      }
    } else {
      const input = document.createElement('input')
      input.className = 'request-input'
      input.placeholder = t('workbench.request.replyPlaceholder')
      const button = document.createElement('button')
      button.className = 'request-button'
      button.textContent = t('workbench.request.submit')
      button.addEventListener('click', () => void resolveRequest(event.requestId || '', input.value, card))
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
        if (workflowSurfaceRequestId === requestId) closeWorkflowSurface(requestId)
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
    if (
      submissionPending
      && (event.type === 'turn.started' || event.type === 'stream.started' || event.type === 'run.started' || event.type === 'run.state_changed')
    ) {
      submissionPending = false
      if (currentSnapshot) updateRunButton(currentSnapshot)
    }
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
            historyRewriteOptimisticTurn = turn
            resendingTurnId = ''
            reconcileHistoryRewriteUserTurn(turn)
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
        closeWorkflowSurface(event.payload.requestId)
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
    if (event.type === 'conversation-event' && event.conversationId !== currentSnapshot?.conversation.id) return
    const isDelta = event.type === 'conversation-event'
      && (event.event.type === 'stream.delta' || event.event.type === 'tool.delta')
    // Control facts and snapshots fence the stream queue, preserving the exact
    // event order for approvals, navigation, persistence and terminal outcomes.
    if (!isDelta) flushConversationDeltas()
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
    if (event.type === 'settings-updated') modelPicker?.handleSettingsUpdate(event.settings)
    if (event.type === 'persistence' && currentSnapshot) {
      currentSnapshot.persistence = event.health
      renderRecoveryState(currentSnapshot)
      if (event.health.status === 'degraded') showToast(event.health.error || t('workbench.persistence.unavailable'))
    }
    if (event.type === 'runtime-error') {
      if (resendingTurnId && (!event.conversationId || event.conversationId === currentSnapshot?.conversation.id)) {
        resendingTurnId = ''
        clearHistoryRewriteOptimisticTurn()
        scheduleSnapshotRefresh(32)
      }
      showToast(event.message)
    }
  }

  function insertPromptText(value: string) {
    const start = taskInput.selectionStart
    const end = taskInput.selectionEnd
    taskInput.setRangeText(value, start, end, 'end')
    taskInput.dispatchEvent(new Event('input'))
  }

  function addDraftFiles(files: WorkbenchFileReference[]) {
    const known = new Set([...draftAttachments.map(item => item.id), ...draftFiles.map(item => item.id)])
    for (const file of files) {
      if (known.has(file.id)) continue
      known.add(file.id)
      if (file.type === 'image') {
        draftAttachments.push({
          id: file.id,
          type: 'image',
          path: file.path,
          mime: file.mime,
          filename: file.filename,
          size: file.size,
        })
      } else {
        draftFiles.push({ ...file })
      }
    }
    renderDraftTray()
    scheduleDraftRecord()
    if (currentSnapshot) updateRunButton(currentSnapshot)
  }

  function fileToBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onerror = () => reject(reader.error || new Error(t('workbench.clipboard.imageReadFailed')))
      reader.onload = () => resolve(String(reader.result || '').split(',').at(-1) || '')
      reader.readAsDataURL(file)
    })
  }

  async function importComposerFiles(files: File[]) {
    if (!bridge || files.length === 0) return
    const conversationId = currentSnapshot?.conversation.id
    const localFiles = files.map(file => ({ file, path: bridge.pathForFile(file) }))
    const paths = localFiles.map(item => item.path).filter(Boolean)
    const clipboardFiles = localFiles.filter(item => !item.path).map(item => item.file)
    const unreadable = clipboardFiles.find(file => !file.type.startsWith('image/'))
    if (unreadable) throw new Error(t('workbench.attachment.pathUnreadable', { name: unreadable.name }))
    const imported = paths.length > 0 ? await bridge.importFiles(paths) : []
    for (const [index, file] of clipboardFiles.entries()) {
      imported.push(await bridge.importClipboardImage(
        await fileToBase64(file),
        file.type,
        file.name || `clipboard-${index + 1}.png`,
      ))
    }
    if (lifetime.disposed || currentSnapshot?.conversation.id !== conversationId) return
    addDraftFiles(imported)
    showToast(t('workbench.attachment.added', { count: formatNumber(imported.length) }))
  }

  function closeComposerMenus() {
    executionPicker?.close()
    composerMenu.classList.remove('visible')
    composerMenu.setAttribute('aria-hidden', 'true')
    composerAddButton.setAttribute('aria-expanded', 'false')
    capabilityMenu.classList.remove('visible')
    capabilityMenu.setAttribute('aria-hidden', 'true')
    if (approvalMenu.classList.contains('visible')) approvalTooltip.hidden = true
    approvalMenu.classList.remove('visible')
    approvalMenu.setAttribute('aria-hidden', 'true')
    approvalPill.setAttribute('aria-expanded', 'false')
  }

  function syncComposerMenuPlacement() {
    const availableHeight = composerCard.getBoundingClientRect().top - mainScroll.getBoundingClientRect().top - 16
    composerCard.parentElement?.style.setProperty('--composer-menu-max-height', `${Math.max(96, availableHeight)}px`)
  }

  function createComposerMenuRow(options: {
    glyph: string
    title: string
    detail?: string
    selected?: boolean
    disabled?: boolean
    onClick(): void
  }): HTMLButtonElement {
    const button = document.createElement('button')
    button.className = `composer-menu-row${options.selected ? ' selected' : ''}`
    button.disabled = options.disabled === true
    const glyph = document.createElement('span')
    glyph.className = 'composer-menu-glyph'
    glyph.innerHTML = options.glyph
    const copy = document.createElement('span')
    copy.className = 'composer-menu-copy'
    const title = document.createElement('strong')
    title.textContent = options.title
    copy.append(title)
    if (options.detail) {
      const detail = document.createElement('small')
      detail.textContent = options.detail
      copy.append(detail)
    }
    const mark = document.createElement('i')
    mark.innerHTML = options.selected ? icon('check') : ''
    button.setAttribute('role', options.selected === undefined ? 'menuitem' : 'menuitemcheckbox')
    if (options.selected !== undefined) button.setAttribute('aria-checked', String(options.selected))
    button.append(glyph, copy, mark)
    button.addEventListener('click', options.onClick)
    return button
  }

  function appendComposerMenuSection(title: string, target = composerMenu): HTMLElement {
    const section = document.createElement('section')
    const label = document.createElement('div')
    label.className = 'composer-menu-label'
    label.textContent = title
    section.append(label)
    target.append(section)
    return section
  }

  async function chooseDraftFiles() {
    try {
      const files = await bridge?.chooseFiles() || []
      addDraftFiles(files)
      if (files.length > 0) showToast(t('workbench.attachment.addedFiles', { count: formatNumber(files.length) }))
    } catch (error) {
      showToast(errorMessage(error))
    }
  }

  async function chooseTaskWorkspace() {
    if (!bridge) return showToast(t('workbench.desktop.coreDisconnected'))
    if (composerActionGuard.active) return
    const release = conversationNavigationGuard.tryAcquire()
    if (!release) return
    try {
      await persistDraftNow()
      const snapshot = await bridge.chooseWorkspace()
      if (snapshot) applySnapshot(snapshot)
    } catch (error) {
      showToast(errorMessage(error))
    } finally {
      finishConversationNavigation(release)
    }
  }

  function renderComposerMenu() {
    composerMenu.replaceChildren()
    composerMenu.setAttribute('role', 'menu')
    composerMenu.append(
      createComposerMenuRow({
        glyph: icon('paperclip'),
        title: t('workbench.menu.addFile'),
        onClick: () => {
          closeComposerMenus()
          void chooseDraftFiles()
        },
      }),
    )
    if (!(currentSnapshot as DesktopWorkbenchSnapshot | null)?.workspace.vps) {
      composerMenu.append(createComposerMenuRow({
        glyph: icon('spark'),
        title: t('workbench.menu.chooseSkill'),
        onClick: openSkillMenu,
      }))
    }
  }

  let skillMenuRevision = 0
  let skillSelectionPending = false

  function renderSkillMenu() {
    const revision = ++skillMenuRevision
    capabilityMenu.replaceChildren()
    capabilityMenu.setAttribute('role', 'dialog')
    capabilityMenu.setAttribute('aria-label', t('workbench.skill.menu'))
    const header = document.createElement('div')
    header.className = 'composer-skill-header'
    const back = document.createElement('button')
    back.type = 'button'
    back.className = 'composer-skill-back'
    back.setAttribute('aria-label', t('workbench.skill.backToAddMenu'))
    back.innerHTML = `${icon('chevron')}<span>${t('workbench.menu.chooseSkill')}</span>`
    back.onclick = toggleComposerMenu
    header.append(back)
    const search = document.createElement('input')
    search.type = 'search'
    search.className = 'composer-skill-search'
    search.placeholder = t('workbench.skill.search')
    search.setAttribute('aria-label', t('workbench.skill.search'))
    const list = document.createElement('div')
    list.className = 'composer-skill-list'
    list.setAttribute('role', 'group')
    list.setAttribute('aria-label', t('workbench.skill.available'))
    const loading = document.createElement('p')
    loading.className = 'composer-menu-empty'
    loading.textContent = t('workbench.skill.loading')
    list.append(loading)
    capabilityMenu.append(header, search, list)
    if (!bridge) { loading.textContent = t('workbench.skill.desktopOnly'); return }
    void bridge.getSnapshot().then(snapshot => {
      if (revision !== skillMenuRevision || !capabilityMenu.classList.contains('visible')) return
      const renderRows = () => {
        list.replaceChildren()
        const query = search.value.trim().toLocaleLowerCase()
        const skills = snapshot.skills.filter(skill => `${skill.name} ${skill.command} ${skill.description}`.toLocaleLowerCase().includes(query))
        for (const skill of skills) {
          const selected = draftCapabilities.some(item => item.type === 'skill' && item.id === skill.id)
          const row = createComposerMenuRow({
            glyph: icon('spark'), title: skill.name, selected,
            onClick: () => void (async () => {
              if (skillSelectionPending) return
              skillSelectionPending = true
              const previous = draftCapabilities
              draftCapabilities = selected
                ? draftCapabilities.filter(item => !(item.type === 'skill' && item.id === skill.id))
                : [{ type: 'skill', id: skill.id, name: skill.name }, ...draftCapabilities.filter(item => item.type !== 'skill')]
              renderCapabilityTray()
              list.querySelectorAll<HTMLButtonElement>('button').forEach(button => { button.disabled = true })
              try {
                await persistDraftNow()
                closeComposerMenus()
                taskInput.focus()
              } catch (error) {
                draftCapabilities = previous
                renderCapabilityTray()
                renderRows()
                showToast(errorMessage(error))
              } finally { skillSelectionPending = false }
            })(),
          })
          row.dataset.skillId = skill.id
          row.setAttribute('role', 'checkbox')
          row.title = skill.description || skill.name
          list.append(row)
        }
        if (!skills.length) {
          const empty = document.createElement('p')
          empty.className = 'composer-menu-empty'
          empty.textContent = query ? t('workbench.skill.noMatches') : t('workbench.skill.noneAvailable')
          list.append(empty)
        }
      }
      renderRows()
      search.addEventListener('input', renderRows)
    }).catch(error => { loading.textContent = errorMessage(error) })
    lifetime.frame(() => search.focus())
  }

  function toggleComposerMenu() {
    const opening = !composerMenu.classList.contains('visible')
    closeComposerMenus()
    if (!opening) return
    syncComposerMenuPlacement()
    renderComposerMenu()
    composerMenu.classList.add('visible')
    composerMenu.setAttribute('aria-hidden', 'false')
    composerAddButton.setAttribute('aria-expanded', 'true')
  }

  function openSkillMenu() {
    closeComposerMenus()
    syncComposerMenuPlacement()
    renderSkillMenu()
    capabilityMenu.classList.add('visible')
    capabilityMenu.setAttribute('aria-hidden', 'false')
    composerAddButton.setAttribute('aria-expanded', 'true')
  }

  function approvalPolicyName(policy: ApprovalPolicy): string {
    return ({ ask: t('settings.askEveryTime'), agent: t('settings.autoLowRisk'), full: t('settings.fullAccess') } as const)[policy]
  }

  function approvalDescription(policy: ApprovalPolicy): string {
    if (policy === 'ask') return t('workbench.approval.askDescription')
    if (policy === 'agent') return t('workbench.approval.agentDescription')
    return t('workbench.approval.fullDescription')
  }

  let approvalSelectionPending = false
  async function selectApprovalPolicy(policy: ApprovalPolicy, source: 'menu' | 'shortcut' = 'shortcut') {
    if (!bridge || approvalSelectionPending || currentSnapshot?.runtime.approvalPolicy === policy) return
    approvalSelectionPending = true
    approvalPill.setAttribute('aria-busy', 'true')
    try {
      const settings = await bridge.getSettings(false)
      const update = createSettingsUpdate(settings)
      update.approvalPolicy = policy
      if (policy === 'full') update.capabilityProfile = 'danger-full-access'
      const result = await bridge.saveSettings(update)
      applySnapshot(result.snapshot, false)
      if (source === 'shortcut') showToast(t('workbench.approval.changed', { name: approvalPolicyName(policy) }))
    } catch (error) {
      showToast(errorMessage(error))
    } finally {
      approvalSelectionPending = false
      approvalPill.removeAttribute('aria-busy')
    }
  }

  function dismissApprovalMenu() {
    approvalPill.focus({ preventScroll: true })
    closeComposerMenus()
  }

  function toggleApprovalMenu(event: MouseEvent) {
    if (approvalSelectionPending) return
    const opening = !approvalMenu.classList.contains('visible')
    closeComposerMenus()
    if (!opening || !currentSnapshot) return
    approvalMenu.replaceChildren()
    const label = document.createElement('div')
    label.className = 'composer-menu-label'
    label.textContent = t('workbench.approval.label')
    approvalMenu.append(label)
    for (const policy of ['ask', 'agent', 'full'] as ApprovalPolicy[]) {
      const row = createComposerMenuRow({
        glyph: approvalPolicyIcon(policy),
        title: approvalPolicyName(policy),
        detail: approvalDescription(policy),
        selected: currentSnapshot.runtime.approvalPolicy === policy,
        onClick: () => {
          dismissApprovalMenu()
          void selectApprovalPolicy(policy, 'menu')
        },
      })
      row.setAttribute('role', 'menuitemradio')
      row.dataset.policy = policy
      approvalMenu.append(row)
    }
    syncComposerMenuPlacement()
    approvalMenu.classList.add('visible')
    approvalMenu.setAttribute('aria-hidden', 'false')
    approvalPill.setAttribute('aria-expanded', 'true')
    if (event.detail === 0) approvalMenu.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus({ preventScroll: true })
  }

  async function submitCurrentPrompt() {
    if (composerActionGuard.active || resendingTurnId) return
    const release = composerActionGuard.tryAcquire()
    if (!release) return
    if (currentSnapshot) updateRunButton(currentSnapshot)
    else runButton.disabled = true
    try {
      await submitCurrentPromptOnce()
    } catch (error) {
      showToast(errorMessage(error))
    } finally {
      release()
      if (currentSnapshot) updateRunButton(currentSnapshot)
      else runButton.disabled = false
      continuePendingConversationNavigation()
    }
  }

  async function submitCurrentPromptOnce() {
    if (!bridge) return showToast(t('workbench.desktop.coreDisconnected'))
    clearHistoryRewriteOptimisticTurn()
    const value = taskInput.value.trim()
    const hasDraftInput = hasCurrentDraftInput()
    if (value.startsWith('/') && draftAttachments.length === 0 && draftFiles.length === 0 && pendingPastes.length === 0) {
      try {
        const normalized = value.toLowerCase().replace(/\s+/g, ' ')
        const command = (await bridge.listCommands()).find(item => item.slash?.toLowerCase() === normalized)
        if (!command) {
          showToast(t('workbench.command.noMatches'))
          await commandPalette?.open()
          return
        }
        const result = await bridge.executeCommand(command.id, currentSnapshot?.conversation.id)
        taskInput.value = ''
        await persistDraftNow()
        if (result.message) showToast(result.message)
        await handleCommandResult(result)
      } catch (error) {
        showToast(errorMessage(error))
      }
      return
    }
    const active = currentSnapshot && ['running', 'paused', 'awaiting-action'].includes(currentSnapshot.runtime.status)
    if (!hasDraftInput) {
      taskInput.focus()
      return
    }
    const submittedDraft = currentDraft()
    try {
      let expandedPrompt = value || t('workbench.attachment.defaultPrompt')
      for (const paste of pendingPastes) expandedPrompt = expandedPrompt.replaceAll(paste.placeholder, paste.text)
      const submittedAttachments = [
        ...draftAttachments,
        ...draftFiles.map(file => ({ ...file, type: 'file' as const })),
      ]
      const submittedCapabilities = draftCapabilities.length > 0
        ? { items: draftCapabilities.map(capability => ({ ...capability })) }
        : undefined
      beginRequestStatusAttempt()
      if (draftTimer !== null) {
        lifetime.clearTimeout(draftTimer)
        draftTimer = null
      }
      submissionPending = !active
      submissionPauseRequested = false
      taskInput.value = ''
      draftAttachments = []
      draftFiles = []
      pendingPastes = []
      renderDraftTray()
      const optimisticElement = !active
        ? mountOptimisticUserTurn(
            expandedPrompt,
            submittedAttachments.length > 0 ? submittedAttachments : undefined,
            submittedCapabilities,
          )
        : null
      if (currentSnapshot) updateRunButton(currentSnapshot)
      void draftRecordQueue.enqueue(() => bridge.recordDraft(currentDraft())).catch(() => undefined)
      const result = await bridge.submitPrompt(
        expandedPrompt,
        submittedAttachments.length > 0 ? submittedAttachments : undefined,
        submittedCapabilities,
      )
      if (optimisticElement?.isConnected && pendingOptimisticUserElement === optimisticElement) {
        if (result.status === 'started') {
          pendingOptimisticInputId = result.inputId
          optimisticElement.dataset.optimisticInputId = result.inputId
          scheduleCanonicalTaskFlowRender()
        } else {
          clearPendingOptimisticUserTurn()
          scheduleCanonicalTaskFlowRender()
        }
      }
      if (result.status === 'started' && !activeTaskStartedAt) {
        activeTaskStartedAt = Date.now()
      }
      if (result.status !== 'started') {
        submissionPending = false
      }
      if (submissionPauseRequested && result.status === 'started') {
        await bridge.pause()
        applySnapshot(await bridge.getSnapshot(), false)
      }
      submissionPauseRequested = false
      if (currentSnapshot) updateRunButton(currentSnapshot)
      if (result.status === 'queued') showToast(t('workbench.run.queued'))
      if (result.status === 'steering') showToast(t('workbench.run.steering'))
    } catch (error) {
      submissionPending = false
      submissionPauseRequested = false
      clearPendingOptimisticUserTurn()
      taskInput.value = [submittedDraft.text, taskInput.value].filter(Boolean).join('\n')
      const attachmentIds = new Set(draftAttachments.map(item => item.id))
      draftAttachments = [
        ...submittedDraft.attachments.filter(item => !attachmentIds.has(item.id)),
        ...draftAttachments,
      ]
      const fileIds = new Set(draftFiles.map(item => item.id))
      draftFiles = [...submittedDraft.files.filter(item => !fileIds.has(item.id)), ...draftFiles]
      const pasteIds = new Set(pendingPastes.map(item => item.placeholder))
      pendingPastes = [...submittedDraft.pendingPastes.filter(item => !pasteIds.has(item.placeholder)), ...pendingPastes]
      draftCapabilities = submittedDraft.capabilities.items.map(item => ({ ...item }))
      renderDraftTray()
      scheduleCanonicalTaskFlowRender()
      void draftRecordQueue.enqueue(() => bridge.recordDraft(currentDraft())).catch(() => undefined)
      if (currentSnapshot) updateRunButton(currentSnapshot)
      showToast(errorMessage(error))
    }
  }

  async function controlRunFromComposer(action: 'pause' | 'resume') {
    if (!bridge || composerActionGuard.active) return
    const release = composerActionGuard.tryAcquire()
    if (!release) return
    if (currentSnapshot) updateRunButton(currentSnapshot)
    try {
      if (action === 'pause') await bridge.pause()
      else await bridge.resume()
      applySnapshot(await bridge.getSnapshot(), false)
    } catch (error) {
      showToast(errorMessage(error))
    } finally {
      release()
      if (currentSnapshot) updateRunButton(currentSnapshot)
    }
  }

  function activateRunButton() {
    if (!currentSnapshot) return
    const presentation = currentRunButtonPresentation(currentSnapshot)
    if (presentation.disabled) return
    if (presentation.action === 'send') {
      void submitCurrentPrompt()
      return
    }
    if (presentation.action === 'pause' && submissionPending) {
      submissionPauseRequested = true
      updateRunButton(currentSnapshot)
      return
    }
    void controlRunFromComposer(presentation.action)
  }

  async function switchConversation(id: string) {
    if (!bridge) return
    if (id === currentSnapshot?.conversation.id) {
      return
    }
    if (composerActionGuard.active || conversationNavigationGuard.active) {
      pendingConversationNavigationId = id
      return
    }
    const release = conversationNavigationGuard.tryAcquire()
    if (!release) return
    const transitionId = beginConversationTransition('switch', id)
    let succeeded = false
    try {
      await persistDraftNow()
      const result = await bridge.switchConversation(id)
      applySnapshot(result.snapshot)
      succeeded = true
    } catch (error) {
      showToast(errorMessage(error))
    } finally {
      finishConversationTransition(transitionId, succeeded)
      finishConversationNavigation(release)
    }
  }

  function finishConversationNavigation(release: () => void) {
    release()
    continuePendingConversationNavigation()
  }

  function continuePendingConversationNavigation() {
    if (composerActionGuard.active || conversationNavigationGuard.active) return
    const pendingId = pendingConversationNavigationId
    pendingConversationNavigationId = ''
    if (pendingId && pendingId !== currentSnapshot?.conversation.id) void switchConversation(pendingId)
  }

  app.querySelector('#workspace-task-add')?.addEventListener('click', async () => {
    if (!bridge) return showToast(t('workbench.desktop.coreDisconnected'))
    try {
      const project = await openWorkspaceDialog(bridge, () => currentSnapshot?.projects.projects || [])
      if (!project || !currentSnapshot) return
      applySnapshot({
        ...currentSnapshot,
        projects: {
          ...currentSnapshot.projects,
          projects: [project, ...currentSnapshot.projects.projects.filter(item => item.id !== project.id)],
        },
      }, false)
      workspaceGroupExpansion = { ...workspaceGroupExpansion, [project.id]: true }
      localStorage.setItem(workspaceGroupExpansionStorageKey, JSON.stringify(workspaceGroupExpansion))
      renderConversationList(currentSnapshot)
      const group = Array.from(app.querySelectorAll<HTMLElement>('[data-workspace-key]'))
        .find(element => element.dataset.workspaceKey === project.id)
      group?.scrollIntoView({ block: 'nearest' })
      group?.querySelector<HTMLButtonElement>('.workspace-task-group-toggle')?.focus({ preventScroll: true })
      showToast(t('workbench.workspace.ready'))
    } catch (error) {
      showToast(errorMessage(error))
    }
  })

  app.querySelector('#run-button')?.addEventListener('click', activateRunButton)
  sidebarToggle.addEventListener('click', () => setSidebarCollapsed(!shell.classList.contains('sidebar-collapsed')))
  newTaskButton.addEventListener('click', async () => {
    if (!bridge) return
    if (composerActionGuard.active) return
    const release = conversationNavigationGuard.tryAcquire()
    if (!release) return
    const transitionId = beginConversationTransition('new', '', newTaskButton)
    let succeeded = false
    try {
      await persistDraftNow()
      const result = await bridge.newConversation()
      taskInput.value = ''
      draftAttachments = []
      draftFiles = []
      pendingPastes = []
      renderDraftTray()
      applySnapshot(result.snapshot)
      taskInput.focus()
      succeeded = true
    } catch (error) {
      showToast(errorMessage(error))
    } finally {
      finishConversationTransition(transitionId, succeeded)
      finishConversationNavigation(release)
    }
  })
  app.querySelector('#composer-start-workspace')?.addEventListener('click', () => {
    if ((currentSnapshot as DesktopWorkbenchSnapshot | null)?.workspace.vps) openInspector('files')
    else void chooseTaskWorkspace()
  })
  app.querySelector('#composer-add')?.addEventListener('click', toggleComposerMenu)
  approvalPill.addEventListener('click', toggleApprovalMenu)
  const allowApprovalTooltip = () => { approvalTooltip.hidden = false }
  approvalPill.addEventListener('pointerenter', allowApprovalTooltip)
  approvalPill.addEventListener('focus', allowApprovalTooltip)
  approvalMenu.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const row = event.target
    if (!(row instanceof HTMLButtonElement)) return
    let next: Element | null
    switch (event.key) {
      case 'ArrowDown': next = row.nextElementSibling ?? approvalMenu.querySelector('button'); break
      case 'ArrowUp': next = row.previousElementSibling instanceof HTMLButtonElement ? row.previousElementSibling : approvalMenu.lastElementChild; break
      case 'Home': next = approvalMenu.querySelector('button'); break
      case 'End': next = approvalMenu.lastElementChild; break
      default: return
    }
    event.preventDefault()
    if (next instanceof HTMLButtonElement) next.focus()
  })
  app.querySelector('#model-pill')?.addEventListener('click', event => void modelPicker?.openModelPicker(event.currentTarget as HTMLElement))
  app.querySelector('#reasoning-tab')?.addEventListener('click', event => void modelPicker?.openReasoningPicker(event.currentTarget as HTMLElement))
  terminalToggle.addEventListener('click', toggleTerminalDrawer)
  for (const button of conversationTools.querySelectorAll<HTMLButtonElement>('[data-drawer-tab]')) {
    button.addEventListener('click', () => {
      const tab = button.dataset.drawerTab as InspectorTab
      inspectorEntryTrigger = button
      openInspector(tab)
      inspectorTabs.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true })
      if (tab === 'browser' && !browserSnapshot?.visible) {
        void bridge?.browserShow().then(renderBrowserSnapshot).catch(error => showToast(errorMessage(error)))
      }
    })
  }
  inspectorToggle.addEventListener('click', () => shell.classList.contains('inspector-open') ? closeInspector() : reopenInspector())
  app.querySelector('#inspector-scrim')?.addEventListener('click', () => closeInspector())
  function setInspectorFullWidth(full: boolean) {
    inspectorUserFullWidth = full
    if (!full) browserLayoutMode = 'portrait'
    applyInspectorWidthForCurrentTab()
    renderInspectorChrome()
  }

  inspectorResizeHandle.addEventListener('pointerdown', event => {
    if (!shell.classList.contains('inspector-open') || event.button !== 0) return
    event.preventDefault()
    const startRect = inspectorPanel.getBoundingClientRect()
    const grabOffset = event.clientX - startRect.left
    const startWidth = startRect.width
    const startMode = currentInspectorWidthMode()
    const startRatio = regularInspectorWidthRatio
    const startUserFullWidth = inspectorUserFullWidth
    const startBrowserLayout = browserLayoutMode
    const pointerId = event.pointerId
    let mode = startMode
    let snapWidth: number | null = null
    let dragging = true
    inspectorResizeHandle.setPointerCapture(pointerId)
    shell.classList.add('inspector-resizing')
    const cleanup = () => {
      if (!dragging) return
      dragging = false
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      inspectorResizeHandle.removeEventListener('lostpointercapture', finish)
      if (inspectorResizeHandle.hasPointerCapture(pointerId)) inspectorResizeHandle.releasePointerCapture(pointerId)
      shell.classList.remove('inspector-resizing', 'inspector-snapping')
    }
    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId || !dragging) return
      const contentRect = workbenchSurface.getBoundingClientRect()
      const contentLeft = contentRect.left + workbenchSurface.clientLeft
      const contentWidth = inspectorMainContentWidth()
      const nextMode = inspectorDragWidthMode(moveEvent.clientX, contentLeft, contentWidth, mode)
      if (nextMode !== mode) {
        // A snap changes layout, not the pointer gesture. Keep the same capture until release.
        mode = nextMode
        regularInspectorWidthRatio = 1
        snapWidth = maximumInspectorWidth(mode)
        shell.classList.add('inspector-snapping')
        setInspectorFullWidth(mode === 'full')
        return
      }
      if (mode === 'full') return
      const dismissTriggerX = inspectorDismissTriggerX(contentLeft, contentWidth)
      if (shouldDismissInspectorAtPointer(moveEvent.clientX, dismissTriggerX)) {
        cleanup()
        closeInspector()
        setInspectorWidth(inspectorWidthFromRatio(regularInspectorWidthRatio, contentWidth), false, 'regular')
        return
      }
      const width = clampInspectorWidth(contentLeft + contentWidth - moveEvent.clientX + grabOffset, 'regular')
      // Let the snap settle until the pointer reaches the divider's regular-width range.
      if (snapWidth === width) return
      snapWidth = null
      shell.classList.remove('inspector-snapping')
      setInspectorWidth(width, false, 'regular')
    }
    const finish = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId || !dragging) return
      const width = Number.parseFloat(shell.style.getPropertyValue('--work-panel-width'))
      cleanup()
      if (upEvent.type === 'pointercancel' || upEvent.type === 'lostpointercapture') {
        regularInspectorWidthRatio = startRatio
        inspectorUserFullWidth = startUserFullWidth
        browserLayoutMode = startBrowserLayout
        setInspectorWidth(startWidth, false, startMode)
        renderInspectorChrome()
        return
      }
      if (mode === 'regular') setInspectorWidth(width, true, 'regular')
      else {
        try { window.localStorage.setItem(inspectorWidthStorageKey, String(regularInspectorWidthRatio)) } catch {}
      }
    }
    lifetime.listen(window, 'pointermove', move)
    lifetime.listen(window, 'pointerup', finish)
    lifetime.listen(window, 'pointercancel', finish)
    inspectorResizeHandle.addEventListener('lostpointercapture', finish)
  })
  inspectorResizeHandle.addEventListener('dblclick', () => {
    setInspectorFullWidth(false)
    setInspectorWidth(defaultInspectorWidth(), true)
  })
  inspectorResizeHandle.addEventListener('keydown', event => {
    if (!shell.classList.contains('inspector-open')) return
    if (event.key === 'End') {
      event.preventDefault()
      setInspectorFullWidth(true)
      return
    }
    if (currentInspectorWidthMode() === 'full') {
      if (event.key === 'ArrowRight' || event.key === 'Home') {
        event.preventDefault()
        setInspectorFullWidth(false)
        if (event.key === 'Home') setInspectorWidth(INSPECTOR_MINIMUM_WIDTH, true)
      }
      return
    }
    const width = inspectorWidthFromKey(
      inspectorPanel.getBoundingClientRect().width,
      event.key,
      event.shiftKey,
      inspectorMainContentWidth(),
      currentInspectorWidthMode(),
    )
    if (width === null) return
    event.preventDefault()
    setInspectorWidth(width, true)
  })
  lifetime.listen(window, 'resize', () => {
    if (shell.classList.contains('inspector-open')) applyInspectorWidthForCurrentTab()
    transcriptViewport.commit()
  })
  lifetime.listen(window, 'fluxagent:ui-preferences-change', () => {
    // 字体、字号和内容宽度先重排，再在同一次偏好变更中恢复阅读位置。
    transcriptViewport.commit()
  })
  const inspectorObserver = new ResizeObserver(() => {
    scheduleBrowserBoundsSync()
    if (!shell.classList.contains('inspector-open')) return
    if (inspectorChromeResizeFrame !== null) lifetime.cancelFrame(inspectorChromeResizeFrame)
    inspectorChromeResizeFrame = lifetime.frame(() => {
      inspectorChromeResizeFrame = null
      renderInspectorChrome()
    })
  })
  inspectorObserver.observe(inspectorPanel)
  lifetime.add(() => inspectorObserver.disconnect())
  const composerResizeObserver = new ResizeObserver(() => {
    if (composerMenu.classList.contains('visible') || capabilityMenu.classList.contains('visible') || approvalMenu.classList.contains('visible')) syncComposerMenuPlacement()
    modelPicker?.repositionComposerPicker()
  })
  composerResizeObserver.observe(composerCard)
  composerResizeObserver.observe(mainScroll)
  lifetime.add(() => composerResizeObserver.disconnect())
  lifetime.listen(composerCard, 'click', event => {
    const target = event.target
    if (!(target instanceof Element)
      || target.closest('button, a[href], label, input, select, textarea, [contenteditable], [tabindex]')) return
    taskInput.focus({ preventScroll: true })
  })
  taskInput.addEventListener('input', () => {
    // Native field sizing can change the message viewport within this event.
    if (renderedConversationMode) transcriptViewport.commit()
    if (currentSnapshot) updateRunButton(currentSnapshot)
    scheduleDraftRecord()
  })
  taskInput.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      void submitCurrentPrompt()
    }
  })
  taskInput.addEventListener('paste', event => {
    const clipboardFiles = Array.from(event.clipboardData?.files || [])
    if (clipboardFiles.length > 0 && bridge) {
      event.preventDefault()
      void importComposerFiles(clipboardFiles).catch(error => showToast(errorMessage(error)))
      return
    }
    const text = event.clipboardData?.getData('text/plain') || ''
    if (text.length < 4_000) return
    event.preventDefault()
    const placeholder = t('workbench.clipboard.pastePlaceholder', { index: formatNumber(pendingPastes.length + 1), count: formatNumber(text.length) })
    pendingPastes.push({ placeholder, text })
    insertPromptText(placeholder)
    renderDraftTray()
    scheduleDraftRecord()
  })
  composerCard.dataset.dropLabel = t('workbench.composer.dropFiles')
  for (const eventName of ['dragenter', 'dragover']) {
    composerCard.addEventListener(eventName, event => {
      const dragEvent = event as DragEvent
      if (!dragEvent.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      composerCard.classList.add('drop-active')
    })
  }
  for (const eventName of ['dragleave', 'drop']) {
    composerCard.addEventListener(eventName, event => {
      if (eventName === 'drop') event.preventDefault()
      composerCard.classList.remove('drop-active')
    })
  }
  composerCard.addEventListener('drop', event => {
    const files = Array.from(event.dataTransfer?.files || [])
    if (files.length > 0) void importComposerFiles(files).catch(error => showToast(errorMessage(error)))
  })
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

  lifetime.listen(window, 'keydown', event => {
    if (!event.defaultPrevented && (event.metaKey || event.ctrlKey) && !event.altKey && event.key === ',') {
      event.preventDefault()
      profileMenu?.close()
      if (!app.classList.contains('account-required')) void settingsCenter?.open()
      return
    }
    if (settingsCenter?.isOpen() || userProfile?.isOpen()) return
    const keyboardTarget = event.target
    if (
      event.key === 'Tab'
      && event.shiftKey
      && !event.metaKey
      && !event.ctrlKey
      && !event.altKey
      && !event.isComposing
      && !event.defaultPrevented
      && currentSnapshot
      && !commandPalette?.isOpen()
      && !workflowSurface
      && !(keyboardTarget instanceof Element && keyboardTarget.closest('dialog[open], [aria-modal="true"]'))
    ) {
      // Approval is a workbench shortcut, independent of the last focused row
      // or composer control. Consume repeats too so focus never falls back to
      // the browser's reverse-Tab navigation while a settings save is pending.
      event.preventDefault()
      if (event.repeat) return
      const policies: ApprovalPolicy[] = ['ask', 'agent', 'full']
      const nextPolicy = policies[(policies.indexOf(currentSnapshot.runtime.approvalPolicy) + 1) % policies.length]
      if (approvalMenu.contains(document.activeElement)) dismissApprovalMenu()
      else closeComposerMenus()
      void selectApprovalPolicy(nextPolicy)
      return
    }
    const editingText = keyboardTarget instanceof HTMLElement && (
      keyboardTarget.isContentEditable
      || keyboardTarget.tagName === 'INPUT'
      || keyboardTarget.tagName === 'TEXTAREA'
      || keyboardTarget.tagName === 'SELECT'
    )
    if (!event.defaultPrevented && (event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'j') {
      event.preventDefault()
      toggleTerminalDrawer()
      return
    }
    if (
      !event.defaultPrevented
      && !editingText
      && !event.altKey
      && !event.shiftKey
      && (event.metaKey || event.ctrlKey)
      && event.key.toLowerCase() === 'b'
    ) {
      event.preventDefault()
      setSidebarCollapsed(!shell.classList.contains('sidebar-collapsed'))
      return
    }
    if (
      !event.defaultPrevented
      && !editingText
      && event.altKey
      && !event.shiftKey
      && !event.ctrlKey
      && !event.metaKey
      && (event.key === 'ArrowUp' || event.key === 'ArrowDown')
      && jumpToAdjacentConversationNavigatorEntry(event.key === 'ArrowUp' ? 'previous' : 'next')
    ) {
      event.preventDefault()
      return
    }
    if (!event.defaultPrevented && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'l' && browserSnapshot?.visible) {
      event.preventDefault()
      openInspector('browser')
      lifetime.frame(() => {
        const address = inspectorContent.querySelector<HTMLInputElement>('.inspector-browser-address')
        address?.focus()
        address?.select()
      })
      return
    }
    if (!event.defaultPrevented && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 't' && shell.classList.contains('inspector-open')) {
      event.preventDefault()
      openInspectorNewTab()
      return
    }
    if (!event.defaultPrevented && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'w' && shell.classList.contains('inspector-open') && activeInspectorPanelTab()) {
      event.preventDefault()
      const panelTab = activeInspectorPanelTab()
      if (panelTab) void closeInspectorPanelTab(panelTab.id)
      return
    }
    if (!event.defaultPrevented && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault()
      void commandPalette?.open()
    }
    if (event.key === 'Escape') {
      if (commandPalette?.isOpen()) commandPalette.close()
      else if (workflowSurface) void resolveRequest(workflowSurfaceRequestId, 'cancelled', workflowSurface)
      else if (approvalMenu.classList.contains('visible')) dismissApprovalMenu()
      else if (composerMenu.classList.contains('visible') || capabilityMenu.classList.contains('visible')) closeComposerMenus()
      else if (inspectorModuleMenu.classList.contains('visible')) setInspectorModuleMenu(false)
      else if (shell.classList.contains('inspector-open')) closeInspector()
    }
  })

  lifetime.listen(document, 'click', event => {
    const target = event.target
    if (!(target instanceof Element) || !target.closest('.conversation-menu')) closeSidebarMenu?.()
    if (target instanceof Element && !target.closest('#composer-menu, #composer-add, #capability-menu, #approval-menu, #approval-pill, #composer-start-runtime, #vps-execution-menu')) closeComposerMenus()
    if (target instanceof Element && !target.closest('#inspector-module-menu, #inspector-module-menu-toggle')) setInspectorModuleMenu(false)
  })

  app.querySelector('#conversation-list')?.addEventListener('scroll', () => closeSidebarMenu?.())
  lifetime.listen(window, 'resize', () => closeSidebarMenu?.())

  const primeCompletionSound = () => {
    window.removeEventListener('pointerdown', primeCompletionSound, true)
    window.removeEventListener('keydown', primeCompletionSound, true)
    void primeTaskCompletionChime()
  }
  lifetime.listen(window, 'pointerdown', primeCompletionSound, { capture: true, once: true })
  lifetime.listen(window, 'keydown', primeCompletionSound, { capture: true, once: true })

  inspectorModuleMenuToggle.title = t('workbench.inspector.newTab')
  inspectorModuleMenuToggle.setAttribute('aria-label', t('workbench.inspector.newTab'))
  inspectorModuleMenuToggle.removeAttribute('aria-haspopup')
  inspectorModuleMenuToggle.addEventListener('click', openInspectorNewTab)
  inspectorBrowserNewTab.addEventListener('click', () => {
    setInspectorModuleMenu(false)
    void bridge?.browserNewTab().then(snapshot => {
      renderBrowserSnapshot(snapshot)
      openInspector('browser')
    }).catch(error => showToast(errorMessage(error)))
  })
  inspectorModuleMenu.querySelectorAll<HTMLButtonElement>('.inspector-module-option[data-tab]').forEach(button => {
    button.addEventListener('click', () => {
      setInspectorModuleMenu(false)
      openInspector(button.dataset.tab as InspectorTab)
    })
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
    lifetime.add(bridge.onRuntimeEvent(handleRuntimeEvent))
    lifetime.add(bridge.onBrowserEvent(handleBrowserEvent))
    lifetime.listen(startupRetry, 'click', () => void loadInitialSnapshot())
    void loadInitialSnapshot()
    void bridge.browserGetState().then(renderBrowserSnapshot).catch(error => showToast(errorMessage(error)))
  } else {
    startupStatus.hidden = false
    startupMessage.textContent = t('workbench.desktop.bridgeUnavailable')
  }
  lifetime.add(() => {
    taskExecutionFlowRenderer.dispose()
    disposeRichContent(app)
    pendingConversationDeltas = []
    indexedRuns.clear()
    indexedExecution = null
    transcriptIndex.reset()
    attachmentThumbnailObserver?.disconnect()
    conversationNavigatorResizeObserver.disconnect()
    modelPicker?.dispose()
    profileMenu?.dispose()
    settingsCenter?.dispose()
    userProfile?.dispose()
    for (const timer of [snapshotRefreshTimer, draftTimer]) {
      if (timer !== null) lifetime.clearTimeout(timer)
    }
    for (const frame of [browserBoundsFrame, inspectorChromeResizeFrame, conversationNavigatorSyncFrame]) {
      if (frame !== null) lifetime.cancelFrame(frame)
    }
    computerControls?.dispose()
    terminalPanel?.dispose()
    closeSidebarMenu?.(false)
    closeWorkflowSurface()
    imageLightbox?.dispose()
  })
  return () => lifetime.dispose()

}
