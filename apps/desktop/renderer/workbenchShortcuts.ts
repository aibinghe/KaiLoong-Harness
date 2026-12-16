import type { RenderLifetime } from '@fluxagent/renderer'
import type { ApprovalPolicy, WorkbenchSnapshot } from '@fluxagent/workbench'
import type { BrowserSystemSnapshot } from '@fluxagent/presentation'
import { primeTaskCompletionChime } from './taskCompletionChime'
import type { InspectorPanelTab, InspectorTab } from './workbenchInspectorController'

export interface WorkbenchShortcutsOptions {
  app: HTMLDivElement
  shell: HTMLDivElement
  lifetime: RenderLifetime
  inspectorContent: HTMLDivElement
  inspectorModuleMenu: HTMLElement
  approvalMenu: HTMLElement
  composerMenu: HTMLElement
  capabilityMenu: HTMLElement
  getCurrentSnapshot(): WorkbenchSnapshot | null
  getBrowserSnapshot(): BrowserSystemSnapshot | null
  getWorkflowSurface(): HTMLElement | null
  getWorkflowSurfaceRequestId(): string
  commandPalette: { isOpen(): boolean; open(): Promise<void> | void; close(): void } | null
  settingsCenter: { isOpen(): boolean; open(section?: string): Promise<void> | void } | null
  userProfile: { isOpen(): boolean } | null
  profileMenu: { close(): void } | null
  closeSidebarMenu(restoreFocus?: boolean): void
  setSidebarCollapsed(collapsed: boolean, persist?: boolean): void
  toggleTerminalDrawer(): void
  openInspector(tab: InspectorTab): void
  openInspectorNewTab(): void
  activeInspectorPanelTab(): InspectorPanelTab | null
  closeInspectorPanelTab(tabId: string): Promise<void>
  setInspectorModuleMenu(open: boolean): void
  closeInspector(): void
  closeComposerMenus(): void
  dismissApprovalMenu(): void
  selectApprovalPolicy(policy: ApprovalPolicy, source?: 'menu' | 'shortcut'): Promise<void>
  jumpToAdjacentConversationNavigatorEntry(direction: 'previous' | 'next'): boolean
  resolveRequest(requestId: string, response: string, card: HTMLElement): Promise<void>
}

export function attachWorkbenchShortcuts(options: WorkbenchShortcutsOptions) {
  const {
    app,
    shell,
    lifetime,
    inspectorContent,
    inspectorModuleMenu,
    approvalMenu,
    composerMenu,
    capabilityMenu,
    getCurrentSnapshot,
    getBrowserSnapshot,
    getWorkflowSurface,
    getWorkflowSurfaceRequestId,
    commandPalette,
    settingsCenter,
    userProfile,
    profileMenu,
    closeSidebarMenu,
    setSidebarCollapsed,
    toggleTerminalDrawer,
    openInspector,
    openInspectorNewTab,
    activeInspectorPanelTab,
    closeInspectorPanelTab,
    setInspectorModuleMenu,
    closeInspector,
    closeComposerMenus,
    dismissApprovalMenu,
    selectApprovalPolicy,
    jumpToAdjacentConversationNavigatorEntry,
    resolveRequest,
  } = options

  lifetime.listen(window, 'keydown', event => {
    if (!event.defaultPrevented && (event.metaKey || event.ctrlKey) && !event.altKey && event.key === ',') {
      event.preventDefault()
      profileMenu?.close()
      if (!app.classList.contains('account-required')) void settingsCenter?.open()
      return
    }
    if (settingsCenter?.isOpen() || userProfile?.isOpen()) return
    const keyboardTarget = event.target
    const currentSnapshot = getCurrentSnapshot()
    const workflowSurface = getWorkflowSurface()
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
    const browserSnapshot = getBrowserSnapshot()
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
      else if (workflowSurface) void resolveRequest(getWorkflowSurfaceRequestId(), 'cancelled', workflowSurface)
      else if (approvalMenu.classList.contains('visible')) dismissApprovalMenu()
      else if (composerMenu.classList.contains('visible') || capabilityMenu.classList.contains('visible')) closeComposerMenus()
      else if (inspectorModuleMenu.classList.contains('visible')) setInspectorModuleMenu(false)
      else if (shell.classList.contains('inspector-open')) closeInspector()
    }
  })

  lifetime.listen(document, 'click', event => {
    const target = event.target
    if (!(target instanceof Element) || !target.closest('.conversation-menu')) closeSidebarMenu()
    if (target instanceof Element && !target.closest('#composer-menu, #composer-add, #capability-menu, #approval-menu, #approval-pill, #composer-start-runtime, #vps-execution-menu')) closeComposerMenus()
    if (target instanceof Element && !target.closest('#inspector-module-menu, #inspector-module-menu-toggle')) setInspectorModuleMenu(false)
  })

  app.querySelector('#conversation-list')?.addEventListener('scroll', () => closeSidebarMenu())
  lifetime.listen(window, 'resize', () => closeSidebarMenu())

  const primeCompletionSound = () => {
    window.removeEventListener('pointerdown', primeCompletionSound, true)
    window.removeEventListener('keydown', primeCompletionSound, true)
    void primeTaskCompletionChime()
  }
  lifetime.listen(window, 'pointerdown', primeCompletionSound, { capture: true, once: true })
  lifetime.listen(window, 'keydown', primeCompletionSound, { capture: true, once: true })
}
