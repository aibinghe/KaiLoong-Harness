import type { RenderLifetime } from '@fluxagent/renderer'
import { artifactIconName } from '@fluxagent/renderer/brandIcons'
import type { RetrievalFileTarget } from '@fluxagent/renderer/retrievalView'
import { renderDiffPreview } from '@fluxagent/renderer/richContent'
import type {
  AgentTurn,
  ChangeSummary,
  WorkbenchCommandResult,
  WorkbenchSnapshot,
  WorkStepControlAction,
} from '@fluxagent/workbench'
import type {
  BrowserSystemEvent,
  BrowserSystemSnapshot,
  BrowserViewportMode,
} from '@fluxagent/presentation'
import { formatNumber, formatRelativeTime as formatLocalizedRelativeTime, getLocale, t, type MessageKey } from '@fluxagent/i18n'
import type { DesktopWorkbenchSnapshot } from '../desktopTypes'
import type { FileEditorPanel } from './fileEditor'
import { createFileIcon } from './fileIcons'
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
import {
  adjacentInspectorTabId,
  inspectorTabLayout,
  reorderInspectorTabIds,
} from './inspectorTabs'
import { revealNavigatedView } from './navigationMotion'
import { describeRuntimeTask } from './runtimeTaskPresentation'
import type { WorkbenchAttachmentsController } from './workbenchAttachments'
import type { WorkbenchDialogOptions } from './workbenchDialog'
import { icon } from './workbenchIcons'
import {
  renderActivityPanel,
  renderContextPanel,
  renderGitPanel,
} from './workbenchPanels'
import { createWorkspaceFilePicker } from './workspaceFilePicker'

export type InspectorTab = 'activity' | 'outputs' | 'browser' | 'terminal' | 'files' | 'context' | 'git' | 'agents'

export type InspectorPanelTab = {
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

export const INSPECTOR_PRIMARY_NAVIGATION: ReadonlyArray<{ tab: InspectorTab; label: string; iconName: string }> = [
  { tab: 'browser', label: t('workbench.nav.browser'), iconName: 'browser' },
]

export const INSPECTOR_UTILITY_NAVIGATION: ReadonlyArray<{ tab: InspectorTab; label: string; iconName: string }> = [
  { tab: 'terminal', label: t('desktop.terminal'), iconName: 'terminal' },
  { tab: 'files', label: t('workbench.inspector.file'), iconName: 'folder' },
  { tab: 'agents', label: t('workbench.nav.agents'), iconName: 'parallel' },
  { tab: 'context', label: t('workbench.nav.context'), iconName: 'context' },
  { tab: 'git', label: t('workbench.nav.git'), iconName: 'git' },
]

export interface WorkbenchInspectorControllerOptions {
  app: HTMLDivElement
  bridge: FluxAgentDesktopBridge | undefined
  lifetime: RenderLifetime
  shell: HTMLDivElement
  workbenchSurface: HTMLDivElement
  mainPanel: HTMLElement
  inspectorPanel: HTMLElement
  inspectorResizeHandle: HTMLElement
  inspectorContent: HTMLDivElement
  inspectorToggle: HTMLButtonElement
  terminalToggle: HTMLButtonElement
  conversationTools: HTMLElement
  terminalPanelElement: HTMLElement
  inspectorTabs: HTMLElement
  inspectorBrowserActivity: HTMLElement
  inspectorBrowserNewTab: HTMLButtonElement
  inspectorModuleMenuToggle: HTMLButtonElement
  inspectorModuleMenu: HTMLElement
  attachments: WorkbenchAttachmentsController
  openWorkbenchDialog(options: WorkbenchDialogOptions): Promise<boolean | string | null>
  getCurrentSnapshot(): WorkbenchSnapshot | null
  getChildPanel(): { mount(host: HTMLElement): void; hide(): void } | undefined
  getTerminalPanel(): { setVisible(visible: boolean): void } | null
  getComputerCompanionState(): { title: string; detail: string; attention: boolean } | null | undefined
  refreshComputerControls(): Promise<unknown>
  closeComposerMenus(): void
  handleCommandResult(result: WorkbenchCommandResult): Promise<void>
  applySnapshot(snapshot: WorkbenchSnapshot, renderConversation?: boolean): void
  showToast(message: string): void
  errorMessage(error: unknown): string
}

export function createWorkbenchInspectorController(options: WorkbenchInspectorControllerOptions) {
  const {
    app,
    bridge,
    lifetime,
    shell,
    workbenchSurface,
    mainPanel,
    inspectorPanel,
    inspectorResizeHandle,
    inspectorContent,
    inspectorToggle,
    terminalToggle,
    conversationTools,
    terminalPanelElement,
    inspectorTabs,
    inspectorBrowserActivity,
    inspectorBrowserNewTab,
    inspectorModuleMenuToggle,
    inspectorModuleMenu,
    attachments,
    openWorkbenchDialog,
    getCurrentSnapshot,
    getChildPanel,
    getTerminalPanel,
    getComputerCompanionState,
    refreshComputerControls,
    closeComposerMenus,
    handleCommandResult,
    applySnapshot,
    showToast,
    errorMessage,
  } = options

  let currentInspectorTab: InspectorTab = 'activity'
  let inspectorEntryTrigger: HTMLButtonElement | null = null
  let inspectorFilePicker: { workspacePath: string; element: HTMLElement } | undefined
  let inspectorPanelTabs: InspectorPanelTab[] = []
  let activeInspectorPanelTabId: string | null = null
  let inspectorUserFullWidth = false
  let selectedArtifactId: string | null = null
  let selectedWorkRunId: string | null = null
  let artifactPreviewLoading = false
  let browserSnapshot: BrowserSystemSnapshot | null = null
  let lastAutoOpenedBrowserToolCallId = ''
  let browserVisibleBeforeFullScreen = false
  let browserInspectorOpenBeforeFullScreen = false
  let fullScreenSurfaceDepth = 0
  let browserBoundsFrame: number | null = null
  let inspectorChromeResizeFrame: number | null = null
  let inspectorDraggingTabId: string | null = null
  let browserLayoutMode: BrowserViewportMode = 'portrait'

  const inspectorLandingPanels = new Map<string, HTMLElement>()
  const fileEditorPanels = new Map<string, FileEditorPanel>()
  const fileEditorLoads = new Set<string>()
  const pendingFileEditorDiffs = new Map<string, { originalContent: string; modifiedContent: string; target: RetrievalFileTarget }>()

  const inspectorWidthStorageKey = 'fluxagent.inspector.right-panel-width:v3'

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

  let regularInspectorWidthRatio = inspectorWidthRatio(
    defaultInspectorWidthValue(inspectorMainContentWidth(), window.innerHeight),
    inspectorMainContentWidth(),
  )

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
      refreshComputerControls(),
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

  function openFileInspectorTab(target: RetrievalFileTarget, diffPayload?: { originalContent: string; modifiedContent: string }) {
    const currentSnapshot = getCurrentSnapshot()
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
    const existingPanel = fileEditorPanels.get(id)
    if (diffPayload) {
      if (existingPanel) existingPanel.revealDiff(diffPayload.originalContent, diffPayload.modifiedContent, file)
      else pendingFileEditorDiffs.set(id, { ...diffPayload, target: file })
    } else {
      pendingFileEditorDiffs.delete(id)
      existingPanel?.reveal(file)
    }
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
      const currentSnapshot = getCurrentSnapshot()
      if (tab.workspacePath !== currentSnapshot?.workspace.path) return
      const vps = (currentSnapshot as DesktopWorkbenchSnapshot).workspace.vps
      const panel = createFileEditorPanel(tab.file!, bridge!, () => renderInspectorChrome(), path => openFileInspectorTab({ path }),
        vps?.path ?? tab.workspacePath!, Boolean(vps))
      fileEditorPanels.set(tab.id, panel)
      const pendingDiff = pendingFileEditorDiffs.get(tab.id)
      if (pendingDiff) {
        pendingFileEditorDiffs.delete(tab.id)
        panel.revealDiff(pendingDiff.originalContent, pendingDiff.modifiedContent, pendingDiff.target)
      }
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
    getChildPanel()?.hide()
    getTerminalPanel()?.setVisible(false)
    shell.classList.remove('inspector-open')
    inspectorPanel.setAttribute('aria-hidden', 'true')
    setInspectorModuleMenu(false)
    browserLayoutMode = 'portrait'
    inspectorUserFullWidth = false
    scheduleBrowserBoundsSync()
    updateInspectorToggleState()
    if (returnFocus) (trigger && !conversationTools.hidden ? trigger : inspectorToggle).focus({ preventScroll: true })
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

  function updateConversationTools() {
    conversationTools.hidden = !mainPanel.classList.contains('has-conversation') || shell.classList.contains('inspector-open')
  }

  function toggleTerminalDrawer() {
    if (shell.classList.contains('inspector-open') && activeInspectorPanelTab()?.inspectorTab === 'terminal') closeInspector()
    else openInspector('terminal')
  }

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
    const currentSnapshot = getCurrentSnapshot()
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
        attachments.evictArtifact(artifact.id)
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
      const preview = attachments.getCachedArtifactPreview(artifact.id)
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
          void attachments.loadArtifactPreview(artifact.id).catch(error => showToast(errorMessage(error))).finally(() => {
            artifactPreviewLoading = false
            if (selectedArtifactId === artifact.id) renderInspector()
          })
        }
      }
    }
    inspectorContent.append(heading, surface)
  }

  function prependComputerActivity() {
    const state = getComputerCompanionState()
    if (!state) return
    const section = document.createElement('section')
    section.className = `companion-computer-activity${state.attention ? ' attention' : ''}`
    section.innerHTML = `${icon('computer')}<span><strong></strong><small></small></span><b></b>`
    section.querySelector('strong')!.textContent = state.title
    section.querySelector('small')!.textContent = state.detail
    section.querySelector('b')!.textContent = state.attention ? t('workbench.computer.attention') : t('workbench.computer.inProgress')
    inspectorContent.prepend(section)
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

  function renderInspector() {
    renderInspectorChrome()
    updateInspectorToggleState()
    const activePanelTab = activeInspectorPanelTab()
    const terminalView = activePanelTab?.inspectorTab === 'terminal'
    inspectorContent.hidden = terminalView
    getTerminalPanel()?.setVisible(terminalView && shell.classList.contains('inspector-open'))
    inspectorContent.classList.toggle('file-editor-content', activePanelTab?.kind === 'file')
    const childView = activePanelTab?.kind === 'module' && activePanelTab.inspectorTab === 'agents'
    inspectorContent.classList.toggle('child-session-content', childView)
    shell.classList.toggle('child-inspector-open', childView)
    if (!childView) getChildPanel()?.hide()
    if (terminalView) {
      scheduleBrowserBoundsSync()
      return
    }
    if (!activePanelTab) {
      renderInspectorLanding()
      scheduleBrowserBoundsSync()
      return
    }
    const snapshot = getCurrentSnapshot()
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
      getChildPanel()?.mount(inspectorContent)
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
      const change = activePanelTab.change
      if (typeof change.before === 'string' && typeof change.after === 'string') {
        const actionsBar = document.createElement('div')
        actionsBar.className = 'output-diff-actions'
        const openDiffBtn = document.createElement('button')
        openDiffBtn.type = 'button'
        openDiffBtn.className = 'ui-button'
        openDiffBtn.textContent = getLocale() === 'zh-CN' ? '编辑器并排对比 (Diff)' : 'Open Side-by-Side Diff Editor'
        openDiffBtn.addEventListener('click', () => {
          openFileInspectorTab({ path: change.path }, { originalContent: change.before!, modifiedContent: change.after! })
        })
        actionsBar.append(openDiffBtn)
        inspectorContent.append(actionsBar)
      }
      const preview = document.createElement('div')
      preview.className = 'output-diff-preview'
      inspectorContent.append(preview)
      renderDiffPreview(preview, change)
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
          ? `${artifactKindLabel(artifact.kind)} · ${artifactSourceLabel(artifact.source)} · ${formatLocalizedRelativeTime(artifact.updatedAt)}`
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
    const turnAttachments = snapshot.conversation.turns.flatMap(turn => turn.metadata?.attachments || [])
    for (const attachment of turnAttachments) group.append(createContextItem('folder', attachment.filename, `${Math.max(1, Math.round(attachment.size / 1024))} KB`))
    for (const file of snapshot.draft.files) group.append(createContextItem('folder', file.filename, t('workbench.context.pendingFile')))
    if (turnAttachments.length === 0 && snapshot.draft.files.length === 0) group.append(createMutedNote(t('workbench.context.empty')))
    inspectorContent.append(group)
  }

  function setInspectorFullWidth(full: boolean) {
    inspectorUserFullWidth = full
    if (!full) browserLayoutMode = 'portrait'
    applyInspectorWidthForCurrentTab()
    renderInspectorChrome()
  }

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

  return {
    get currentTab() { return currentInspectorTab },
    get browserSnapshot() { return browserSnapshot },
    resetSelectedWorkRun() { selectedWorkRunId = null },
    openAgentsInspector() {
      inspectorUserFullWidth = false
      openInspector('agents')
      setInspectorWidth(Math.max(440, inspectorMainContentWidth() * 0.56), false, 'regular')
    },
    activeInspectorPanelTab,
    openInspector,
    openInspectorNewTab,
    openFileInspectorTab,
    openChangeInspectorTab,
    closeInspectorPanelTab,
    closeInspector,
    toggleTerminalDrawer,
    setInspectorModuleMenu,
    updateConversationTools,
    applyInspectorWidthForCurrentTab,
    renderInspector,
    renderBrowserSnapshot,
    refreshConversationSystemSnapshots,
    openBrowserExecution,
    handleBrowserEvent,
    enterFullScreenSurface,
    leaveFullScreenSurface,
    dispose() {
      if (browserBoundsFrame !== null) lifetime.cancelFrame(browserBoundsFrame)
      if (inspectorChromeResizeFrame !== null) lifetime.cancelFrame(inspectorChromeResizeFrame)
      inspectorObserver.disconnect()
      inspectorLandingPanels.clear()
      for (const panel of fileEditorPanels.values()) panel.dispose()
      fileEditorPanels.clear()
    },
  }
}

export type WorkbenchInspectorController = ReturnType<typeof createWorkbenchInspectorController>
