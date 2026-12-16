import { Notification } from 'electron'
import { classifyComputerOverlayRuntimeEvent } from '../computer/computerActivityOverlay.ts'
import { taskCompletionNotificationDelivery, taskCompletionNotificationPresentation } from '../taskCompletionNotification.ts'

export function createConversationSystemsRegistry({
  BrowserSystem,
  ComputerSystem,
  productIconPath,
  mainT,
  getMainWindow,
  getComputerActivityOverlay,
  getRuntimeHost,
  getRuntimeHostInstance,
  requestComputerPermissionForAgent,
  systemNotificationsAvailable,
  requestBackgroundAttention,
  revealWorkbenchWindow,
}) {
  const browserSystems = new Map()
  const computerSystems = new Map()
  const childSystemOwners = new Map()
  const visibleTaskCompletionNotifications = new Set()
  let activeConversationId = null
  let browserSystem = null
  let computerSystem = null
  let computerLeaseOwnerId = null

  function requireBrowserSystem() {
    if (!browserSystem) throw new Error(mainT('desktop.main.error.browserNotReady'))
    return browserSystem
  }

  function requireComputerSystem() {
    if (!computerSystem) throw new Error('Computer system is not ready')
    return computerSystem
  }

  function broadcastRuntimeEvent(event) {
    const mainWindow = getMainWindow()
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('desktop:runtime-event', event)
  }

  function broadcastTerminalEvent(event) {
    const mainWindow = getMainWindow()
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('desktop:terminal-event', event)
  }

  async function requestConversationStop(host, conversationId) {
    const browser = browserSystems.get(conversationId)
    const computer = computerSystems.get(conversationId)
    if (!host.stopConversation(conversationId)) return false
    await Promise.all([browser?.finishTask(), computer?.finishTask()])
    return true
  }

  function conversationTitle(conversationId) {
    const snapshot = getRuntimeHostInstance()?.getNavigationSnapshot()
    return snapshot?.conversationCatalog?.find(conversation => conversation.id === conversationId)?.title
      || snapshot?.conversations?.find(conversation => conversation.id === conversationId)?.title
  }

  async function revealCompletedTask(conversationId) {
    const workbenchWindow = await revealWorkbenchWindow()
    if (!workbenchWindow) return
    try {
      const host = await getRuntimeHost()
      const result = await host.switchConversation(conversationId, { publishSnapshot: false })
      activateConversationSystems(result.id, result.snapshot)
      if (!workbenchWindow.isDestroyed()) {
        workbenchWindow.webContents.send('desktop:runtime-event', { type: 'snapshot', snapshot: result.snapshot })
      }
    } catch (error) {
      console.error('Failed to reveal completed task:', error)
    }
  }

  function showTaskCompletionNotification(event) {
    const mainWindow = getMainWindow()
    const appIsForeground = Boolean(mainWindow
      && !mainWindow.isDestroyed()
      && mainWindow.isFocused())
    const delivery = taskCompletionNotificationDelivery(event, appIsForeground)
    if (!delivery.showSystemNotification) return
    if (!systemNotificationsAvailable()) return
    const presentation = taskCompletionNotificationPresentation(event, conversationTitle(event.conversationId))
    if (!presentation) return
    if (delivery.requestBackgroundAttention) requestBackgroundAttention()
    try {
      const notification = new Notification({
        title: presentation.title,
        body: presentation.body,
        icon: productIconPath,
        silent: true,
        timeoutType: 'default',
        urgency: 'normal',
      })
      visibleTaskCompletionNotifications.add(notification)
      const release = () => visibleTaskCompletionNotifications.delete(notification)
      notification.once('click', () => {
        release()
        if (event.conversationId) void revealCompletedTask(event.conversationId)
      })
      notification.once('close', release)
      notification.once('failed', release)
      notification.show()
    } catch (error) {
      console.error('Failed to show task completion notification:', error)
    }
  }

  function broadcastBrowserEvent(conversationId, event) {
    if (event?.type === 'artifact-ready' && event.path) {
      const source = event.kind === 'download' ? 'browser-download' : 'browser'
      void getRuntimeHost().then(host => host.registerArtifact(event.path, source, {
        name: event.name,
        mime: event.mime,
        conversationId,
        ownerConversationId: childSystemOwners.get(conversationId),
        metadata: {
          browserTabId: event.tabId || '',
          browserTitle: event.title || '',
          browserUrl: event.url || '',
        },
      })).catch(error => {
        console.error('Failed to register browser artifact:', error)
      })
    }
    const mainWindow = getMainWindow()
    if (conversationId === activeConversationId && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('desktop:browser-event', event)
    }
  }

  function broadcastComputerEvent(conversationId, event) {
    if (event?.type === 'artifact-ready' && event.path) {
      void getRuntimeHost().then(host => host.registerArtifact(event.path, 'agent', {
        name: event.name,
        mime: event.mime,
        conversationId,
        ownerConversationId: childSystemOwners.get(conversationId),
        metadata: {
          visualSource: 'computer',
          capturedAt: event.capturedAt || Date.now(),
          observationId: event.observationId || '',
          computerAppName: event.appName || '',
          computerWindowTitle: event.windowTitle || '',
        },
      })).catch(error => {
        console.error('Failed to register computer visual evidence:', error)
      })
    }
    const system = computerSystems.get(conversationId)
    if (conversationId !== activeConversationId || !system) return
    const computerActivityOverlay = getComputerActivityOverlay()
    if (computerActivityOverlay) computerActivityOverlay.handleEvent(event, system.getSnapshot())
    const mainWindow = getMainWindow()
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('desktop:computer-event', event)
  }

  function syncComputerActivityOverlay(snapshot) {
    const computerActivityOverlay = getComputerActivityOverlay()
    if (!computerActivityOverlay || !computerSystem) return
    const computerSnapshot = computerSystem.getSnapshot()
    const active = computerSnapshot.sessionActive || computerSnapshot.handoffActive
    const request = active
      ? (snapshot?.runtime?.pendingRequests ?? getRuntimeHostInstance()?.getPendingInteractionRequests())?.find(candidate => candidate.kind === 'permission')
      : undefined
    computerActivityOverlay.sync(computerSnapshot, request ? {
      id: request.id,
      kind: 'permission',
      question: request.question,
      reason: request.reason,
      toolName: request.toolName,
      options: Array.isArray(request.options) ? request.options : [],
    } : null)
  }

  function handleRuntimeEvent(event) {
    showTaskCompletionNotification(event)
    const classification = classifyComputerOverlayRuntimeEvent(event, activeConversationId)
    const conversationId = classification.action.conversationId
    const taskFinished = classification.taskFinished
    if (taskFinished && conversationId) {
      const browser = browserSystems.get(conversationId)
      const computer = computerSystems.get(conversationId)
      if (browser) void browser.finishTask().catch(error => console.error('Failed to clear Browser task data:', error))
      if (computer) void computer.finishTask().catch(error => console.error('Failed to clear Computer task data:', error))
    }
    if (classification.action.kind === 'activate') {
      activateConversationSystems(classification.action.conversationId, classification.action.snapshot)
    } else if (classification.action.kind === 'sync') syncComputerActivityOverlay()
    broadcastRuntimeEvent(event)
  }

  function ensureConversationSystems(conversationId, workspaceOverlayRoot) {
    const mainWindow = getMainWindow()
    if (!mainWindow || mainWindow.isDestroyed()) throw new Error('Workbench window is not ready')
    let browser = browserSystems.get(conversationId)
    if (!browser) {
      browser = new BrowserSystem(mainWindow, process.cwd(), event => broadcastBrowserEvent(conversationId, event), conversationId)
      browser.setPresentationEnabled(conversationId === activeConversationId)
      browserSystems.set(conversationId, browser)
    }
    if (workspaceOverlayRoot) browser.setStorageRoot(workspaceOverlayRoot)
    let computer = computerSystems.get(conversationId)
    if (!computer) {
      computer = new ComputerSystem(mainWindow, process.cwd(), event => broadcastComputerEvent(conversationId, event), undefined, {
        storageRoot: workspaceOverlayRoot,
        pauseRuntime: () => getRuntimeHostInstance()?.pauseConversation(conversationId),
        requestPermission: kind => requestComputerPermissionForAgent(computer, kind),
        beforeVisualCapture: () => conversationId === activeConversationId ? getComputerActivityOverlay()?.suspendForCapture() : undefined,
        afterVisualCapture: () => conversationId === activeConversationId ? getComputerActivityOverlay()?.resumeAfterCapture() : undefined,
        acquireControl: () => {
          if (computerLeaseOwnerId && computerLeaseOwnerId !== conversationId) return false
          computerLeaseOwnerId = conversationId
          return true
        },
        releaseControl: () => {
          if (computerLeaseOwnerId === conversationId) computerLeaseOwnerId = null
        },
      })
      computerSystems.set(conversationId, computer)
    }
    if (workspaceOverlayRoot) computer.setStorageRoot(workspaceOverlayRoot)
    return { browser, computer }
  }

  function activateConversationSystems(conversationId, snapshot) {
    const mainWindow = getMainWindow()
    if (!conversationId || !mainWindow || mainWindow.isDestroyed()) return
    if (activeConversationId && activeConversationId !== conversationId) {
      browserSystems.get(activeConversationId)?.setPresentationEnabled(false)
    }
    activeConversationId = conversationId
    const systems = ensureConversationSystems(conversationId)
    browserSystem = systems.browser
    computerSystem = systems.computer
    browserSystem.setPresentationEnabled(true)
    syncComputerActivityOverlay(snapshot)
  }

  function destroyConversationSystems(conversationId) {
    browserSystems.get(conversationId)?.destroy()
    browserSystems.delete(conversationId)
    computerSystems.get(conversationId)?.destroy()
    computerSystems.delete(conversationId)
    if (computerLeaseOwnerId === conversationId) computerLeaseOwnerId = null
    if (activeConversationId === conversationId) {
      activeConversationId = null
      browserSystem = null
      computerSystem = null
    }
  }

  function destroyAllConversationSystems() {
    for (const browser of browserSystems.values()) browser.destroy()
    for (const computer of computerSystems.values()) computer.destroy()
    browserSystems.clear()
    computerSystems.clear()
    activeConversationId = null
    browserSystem = null
    computerSystem = null
    computerLeaseOwnerId = null
  }

  function reconcileConversationSystems(snapshot) {
    const validConversationIds = new Set(snapshot.conversationRuntimes.map(runtime => runtime.conversationId))
    const workspaceForConversation = id => snapshot.conversationRuntimes.find(runtime => runtime.conversationId === id)?.workspacePath
      || snapshot.conversationCatalog.find(conversation => conversation.id === id)?.workspacePath
      || snapshot.workspace.path
    for (const conversationId of new Set([...browserSystems.keys(), ...computerSystems.keys()])) {
      if (!validConversationIds.has(conversationId) && !validConversationIds.has(childSystemOwners.get(conversationId))) {
        destroyConversationSystems(conversationId)
      }
    }
    for (const [childId, parentId] of childSystemOwners) if (validConversationIds.has(parentId)) {
      browserSystems.get(childId)?.setWorkspacePath(workspaceForConversation(parentId))
      computerSystems.get(childId)?.setWorkspacePath(workspaceForConversation(parentId))
    }
    for (const conversationId of validConversationIds) {
      const systems = ensureConversationSystems(conversationId)
      systems.browser.setWorkspacePath(workspaceForConversation(conversationId))
      systems.computer.setWorkspacePath(workspaceForConversation(conversationId))
    }
    activateConversationSystems(snapshot.conversation.id, snapshot)
  }

  function registerSystemPlugins(client, context) {
    if (context.ownerConversationId) childSystemOwners.set(context.conversationId, context.ownerConversationId)
    const systems = ensureConversationSystems(context.conversationId, context.workspaceOverlayRoot)
    systems.browser.setWorkspacePath(context.workspacePath)
    systems.computer.setWorkspacePath(context.workspacePath)
    systems.browser.register(client)
    systems.computer.register(client)
    if (context.ownerConversationId) {
      return () => {
        childSystemOwners.delete(context.conversationId)
        destroyConversationSystems(context.conversationId)
      }
    }
  }

  return {
    browserSystems,
    computerSystems,
    getActiveConversationId: () => activeConversationId,
    getComputerSystem: () => computerSystem,
    getComputerLeaseOwnerId: () => computerLeaseOwnerId,
    requireBrowserSystem,
    requireComputerSystem,
    broadcastRuntimeEvent,
    broadcastTerminalEvent,
    requestConversationStop,
    syncComputerActivityOverlay,
    handleRuntimeEvent,
    activateConversationSystems,
    destroyConversationSystems,
    destroyAllConversationSystems,
    reconcileConversationSystems,
    registerSystemPlugins,
  }
}
