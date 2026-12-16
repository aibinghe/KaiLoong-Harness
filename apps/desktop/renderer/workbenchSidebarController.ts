import type { RenderLifetime } from '@fluxagent/renderer'
import type { WorkbenchSnapshot } from '@fluxagent/workbench'
import { formatRelativeTime as formatLocalizedRelativeTime, t } from '@fluxagent/i18n'
import type { AccountSnapshot } from '../accountTypes'
import { taskDisplayTitle, visibleTaskConversations } from '../conversationPolicy'
import type { DesktopWorkbenchSnapshot } from '../desktopTypes'
import { planCreditsLabel } from './accountCredits'
import type { SingleFlightGuard } from './interactionConcurrency'
import { revealNavigatedView } from './navigationMotion'
import { profileAvatarMarkup, profileColor } from './profileIdentity'
import { createProfileMenu } from './profileMenu'
import { createSettingsCenter } from './settingsCenter'
import { createUserProfile } from './userProfile'
import type { WorkbenchDialogOptions } from './workbenchDialog'
import { icon } from './workbenchIcons'
import { projectWorkspaceConversationGroups, UNGROUPED_WORKSPACE_KEY } from './workspaceConversationProjection'
import { openWorkspaceDialog } from './workspaceDialog'
import { createWorkspaceTaskList } from './workspaceTaskList'

export interface WorkbenchSidebarControllerOptions {
  app: HTMLDivElement
  bridge: FluxAgentDesktopBridge | undefined
  hasAccount: boolean
  lifetime: RenderLifetime
  shell: HTMLDivElement
  sidebarToggle: HTMLButtonElement
  mainScroll: HTMLDivElement
  transcript: HTMLElement
  newTaskButton: HTMLButtonElement
  taskInput: HTMLTextAreaElement
  composerActionGuard: SingleFlightGuard
  conversationNavigationGuard: SingleFlightGuard
  openWorkbenchDialog(options: WorkbenchDialogOptions): Promise<boolean | string | null>
  getCurrentSnapshot(): WorkbenchSnapshot | null
  persistDraftNow(): Promise<void>
  clearDraftInputs(): void
  closeComposerMenus(): void
  copyMessageText(text: string): Promise<void>
  enterFullScreenSurface(): Promise<void>
  leaveFullScreenSurface(): void
  changeExecutionLocation(request: () => Promise<DesktopWorkbenchSnapshot | null>): Promise<void>
  applySnapshot(snapshot: WorkbenchSnapshot, renderConversation?: boolean): void
  showToast(message: string): void
  errorMessage(error: unknown): string
}

export function createWorkbenchSidebarController(options: WorkbenchSidebarControllerOptions) {
  const {
    app,
    bridge,
    hasAccount,
    lifetime,
    shell,
    sidebarToggle,
    mainScroll,
    transcript,
    newTaskButton,
    taskInput,
    composerActionGuard,
    conversationNavigationGuard,
    openWorkbenchDialog,
    getCurrentSnapshot,
    persistDraftNow,
    clearDraftInputs,
    closeComposerMenus,
    copyMessageText,
    enterFullScreenSurface,
    leaveFullScreenSurface,
    changeExecutionLocation,
    applySnapshot,
    showToast,
    errorMessage,
  } = options

  const sidebarCollapsedStorageKey = 'fluxagent.sidebar.collapsed:v1'
  let renderedConversationListSignature = ''
  const workspaceTaskQuery = ''
  const expandedWorkspaceTaskGroups = new Set<string>()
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
    } catch { return {} }
  })()

  let pendingConversationNavigationId = ''
  let conversationTransitionKind: 'switch' | 'new' | null = null
  let conversationTransitionTargetId = ''
  let conversationBeforeTransition: string | undefined
  let conversationTransitionSource: HTMLElement | null = null
  let conversationTransitionSequence = 0
  let activeConversationTransitionId = 0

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

  function revealConversationView() {
    revealNavigatedView(mainScroll.classList.contains('conversation-mode') ? transcript : mainScroll.querySelector('.welcome-block'))
  }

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
  void userProfile?.initialize()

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
    conversationBeforeTransition = getCurrentSnapshot()?.conversation.id
    conversationTransitionKind = kind
    conversationTransitionTargetId = targetId
    conversationTransitionSource = source || (kind === 'new' ? newTaskButton : null)
    closeComposerMenus()
    mainScroll.setAttribute('aria-busy', 'true')
    refreshConversationTransitionTargets()
    return transitionId
  }

  function finishConversationTransition(transitionId: number, succeeded: boolean) {
    if (activeConversationTransitionId !== transitionId) return
    activeConversationTransitionId = 0
    mainScroll.removeAttribute('aria-busy')
    conversationTransitionKind = null
    conversationTransitionTargetId = ''
    conversationTransitionSource = null
    refreshConversationTransitionTargets()
    const destination = getCurrentSnapshot()?.conversation.id
    if (succeeded && destination && destination !== conversationBeforeTransition) {
      // applySnapshot queues its paint before this frame. Read the surface after its mode has changed.
      lifetime.frame(() => {
        const currentSnapshot = getCurrentSnapshot()
        if (transitionId === conversationTransitionSequence && currentSnapshot?.conversation.id === destination) revealConversationView()
      })
    }
  }

  async function switchConversation(id: string) {
    const currentSnapshot = getCurrentSnapshot()
    if (!bridge || id === currentSnapshot?.conversation.id) return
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
    if (pendingId && pendingId !== getCurrentSnapshot()?.conversation.id) void switchConversation(pendingId)
  }

  // React owns task rows and the single open menu; callbacks retain the product actions.
  const workspaceTaskList = createWorkspaceTaskList(app.querySelector<HTMLDivElement>('#conversation-list')!, {
    icon, time: formatLocalizedRelativeTime,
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
        clearDraftInputs(); applySnapshot(result.snapshot); taskInput.focus(); succeeded = true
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
      const currentSnapshot = getCurrentSnapshot()
      if (currentSnapshot) renderConversationList(currentSnapshot)
    },
    overflow(key, expanded) {
      if (expanded) expandedWorkspaceTaskGroups.add(key); else expandedWorkspaceTaskGroups.delete(key)
      const currentSnapshot = getCurrentSnapshot()
      if (currentSnapshot) renderConversationList(currentSnapshot)
    },
    move(source, target, after) {
      const previous = workspaceOrder.filter(key => key !== source)
      const index = previous.indexOf(target)
      if (index < 0 || source === target) return
      previous.splice(index + (after ? 1 : 0), 0, source)
      workspaceOrder = previous
      localStorage.setItem(workspaceOrderStorageKey, JSON.stringify(workspaceOrder))
      const currentSnapshot = getCurrentSnapshot()
      if (currentSnapshot) renderConversationList(currentSnapshot)
      app.querySelector<HTMLButtonElement>(`[data-workspace-key="${CSS.escape(source)}"] .workspace-task-group-toggle`)?.focus({ preventScroll: true })
    },
  })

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

  app.querySelector('#workspace-task-add')?.addEventListener('click', async () => {
    if (!bridge) return showToast(t('workbench.desktop.coreDisconnected'))
    try {
      const project = await openWorkspaceDialog(bridge, () => getCurrentSnapshot()?.projects.projects || [])
      const currentSnapshot = getCurrentSnapshot()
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
      const latestSnapshot = getCurrentSnapshot()
      if (latestSnapshot) renderConversationList(latestSnapshot)
      const group = Array.from(app.querySelectorAll<HTMLElement>('[data-workspace-key]'))
        .find(element => element.dataset.workspaceKey === project.id)
      group?.scrollIntoView({ block: 'nearest' })
      group?.querySelector<HTMLButtonElement>('.workspace-task-group-toggle')?.focus({ preventScroll: true })
      showToast(t('workbench.workspace.ready'))
    } catch (error) {
      showToast(errorMessage(error))
    }
  })

  sidebarToggle.addEventListener('click', () => setSidebarCollapsed(!shell.classList.contains('sidebar-collapsed')))
  newTaskButton.addEventListener('click', async () => {
    if (!bridge || composerActionGuard.active) return
    const release = conversationNavigationGuard.tryAcquire()
    if (!release) return
    const transitionId = beginConversationTransition('new', '', newTaskButton)
    let succeeded = false
    try {
      await persistDraftNow()
      const result = await bridge.newConversation()
      clearDraftInputs()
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

  return {
    settingsCenter,
    userProfile,
    profileMenu,
    closeSidebarMenu: workspaceTaskList.closeMenu,
    setSidebarCollapsed,
    scheduleAccountRefresh,
    renderConversationList,
    finishConversationNavigation,
    continuePendingConversationNavigation,
    dispose() {
      if (accountRefreshTimer !== null) lifetime.clearTimeout(accountRefreshTimer)
      workspaceTaskList.closeMenu(false)
      workspaceTaskList.dispose()
      profileMenu?.dispose()
      settingsCenter?.dispose()
      userProfile?.dispose()
    },
  }
}

export type WorkbenchSidebarController = ReturnType<typeof createWorkbenchSidebarController>
