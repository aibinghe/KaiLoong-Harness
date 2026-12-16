const COMPUTER_APPROVAL_RESTORE_TOOLS = new Set([
  'computer__click',
  'computer__double_click',
  'computer__move',
  'computer__drag',
  'computer__scroll',
  'computer__type_text',
  'computer__press',
])

const COMPUTER_PERMISSION_GUIDES = {
  'screen-recording': {
    title: 'desktop.computer.permission.screen.title',
    message: 'desktop.computer.permission.screen.message',
    detail: 'desktop.computer.permission.screen.detail',
    settingsLabel: 'desktop.computer.permission.screen.settings',
  },
  accessibility: {
    title: 'desktop.computer.permission.accessibility.title',
    message: 'desktop.computer.permission.accessibility.message',
    detail: 'desktop.computer.permission.accessibility.detail',
    settingsLabel: 'desktop.computer.permission.accessibility.settings',
  },
  'post-event': {
    title: 'desktop.computer.permission.input.title',
    message: 'desktop.computer.permission.input.message',
    detail: 'desktop.computer.permission.input.detail',
    settingsLabel: 'desktop.computer.permission.input.settings',
  },
}

export function createComputerPermissionsAndControl({
  app,
  dialog,
  ipcMain,
  mainT,
  requireText,
  getMainWindow,
  getRuntimeHost,
  browserSystems,
  computerSystems,
  getActiveConversationId,
  getComputerLeaseOwnerId,
  requireComputerSystem,
  syncComputerActivityOverlay,
}) {
  function computerPermissionStatus(snapshot, kind) {
    if (kind === 'screen-recording') return snapshot.permissions.screenRecording
    if (kind === 'accessibility') return snapshot.permissions.accessibility
    if (kind === 'post-event') return snapshot.permissions.postEvent
    throw new Error(`Unknown computer permission: ${kind}`)
  }

  function computerPermissionOutcome(snapshot, kind) {
    const status = computerPermissionStatus(snapshot, kind)
    if (status.state === 'granted') return 'granted'
    if (status.restartRequired) return 'restart-required'
    return 'needs-settings'
  }

  function relaunchDesktopApplication() {
    app.relaunch()
    app.quit()
    return true
  }

  function computerPermissionGuide(kind) {
    const guide = COMPUTER_PERMISSION_GUIDES[kind]
    if (!guide) throw new Error(`Unknown computer permission: ${kind}`)
    return Object.fromEntries(Object.entries(guide).map(([key, messageKey]) => [key, mainT(messageKey)]))
  }

  function computerPermissionIdentity(kind) {
    if (kind === 'screen-recording') return app.isPackaged ? 'KaiLoong Harness' : 'Electron'
    return app.isPackaged
      ? mainT('desktop.computer.permission.appHelper')
      : 'FluxAgentComputerHelper'
  }

  async function requestComputerPermission(system, kind) {
    const guide = computerPermissionGuide(kind)
    const current = system.getSnapshot()
    const currentOutcome = computerPermissionOutcome(current, kind)
    if (currentOutcome !== 'needs-settings') return { kind, outcome: currentOutcome, snapshot: current }
    const identityHint = mainT('desktop.computer.permission.identityHint', { identity: computerPermissionIdentity(kind) })
    const mainWindow = getMainWindow()
    const prompt = await dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: mainT('desktop.computer.permission.title', { permission: guide.title }),
      message: guide.message,
      detail: mainT('desktop.computer.permission.requestDetail', { guide: guide.detail, identityHint }),
      buttons: [mainT('common.continue'), mainT('common.cancel')],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    })
    if (prompt.response !== 0) return { kind, outcome: 'cancelled', snapshot: current }
    const snapshot = await system.requestPermission(kind)
    return {
      kind,
      outcome: computerPermissionOutcome(snapshot, kind),
      snapshot,
    }
  }

  async function openComputerPermissionSettings(system, kind) {
    const guide = computerPermissionGuide(kind)
    const identityHint = mainT('desktop.computer.permission.enableIdentity', { identity: computerPermissionIdentity(kind) })
    const mainWindow = getMainWindow()
    const prompt = await dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: mainT('desktop.computer.permission.title', { permission: guide.title }),
      message: mainT('desktop.computer.permission.settingsMessage', { settings: guide.settingsLabel }),
      detail: mainT('desktop.computer.permission.settingsDetail', { identityHint }),
      buttons: [mainT('desktop.computer.permission.openSettings'), mainT('common.cancel')],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    })
    if (prompt.response !== 0) return false
    await system.openPermissionSettings(kind)
    return true
  }

  async function requestComputerPermissionForAgent(system, kind) {
    const first = await requestComputerPermission(system, kind)
    if (first.outcome === 'granted') return true
    if (first.outcome === 'cancelled') return false
    const mainWindow = getMainWindow()
    if (first.outcome === 'restart-required') {
      const restart = await dialog.showMessageBox(mainWindow, {
        type: 'info',
        title: mainT('desktop.computer.permission.restart.title'),
        message: mainT('desktop.computer.permission.restart.message'),
        detail: mainT('desktop.computer.permission.restart.detail'),
        buttons: [mainT('desktop.computer.permission.restartNow'), mainT('desktop.computer.permission.later')],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      })
      if (restart.response === 0) relaunchDesktopApplication()
      return false
    }
    const guide = computerPermissionGuide(kind)
    const prompt = await dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: mainT('desktop.computer.permission.title', { permission: guide.title }),
      message: mainT('desktop.computer.permission.enableMessage', { settings: guide.settingsLabel }),
      detail: mainT('desktop.computer.permission.enableDetail', { guide: guide.detail }),
      buttons: [mainT('desktop.computer.permission.openSettings'), mainT('common.cancel')],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    })
    if (prompt.response !== 0) return false
    await system.openPermissionSettings(kind)
    const completed = await dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: mainT('desktop.computer.permission.wait.title'),
      message: mainT('desktop.computer.permission.wait.message'),
      detail: mainT('desktop.computer.permission.wait.detail'),
      buttons: [mainT('desktop.computer.permission.doneContinue'), mainT('common.cancel')],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    })
    if (completed.response !== 0) return false
    const refreshed = await system.refresh()
    return computerPermissionStatus(refreshed, kind).state === 'granted'
  }

  async function takeComputerControl() {
    const conversationId = getComputerLeaseOwnerId() || getActiveConversationId()
    const system = conversationId ? computerSystems.get(conversationId) || requireComputerSystem() : requireComputerSystem()
    const snapshot = system.takeControl()
    if (conversationId) {
      browserSystems.get(conversationId)?.pauseForRuntime()
      await (await getRuntimeHost()).pauseConversation(conversationId)
    }
    syncComputerActivityOverlay()
    return snapshot
  }

  async function resumeComputerControl() {
    const conversationId = getComputerLeaseOwnerId() || getActiveConversationId()
    const system = conversationId ? computerSystems.get(conversationId) || requireComputerSystem() : requireComputerSystem()
    const snapshot = system.resumeControl()
    if (conversationId) {
      browserSystems.get(conversationId)?.resumeForRuntime()
      await (await getRuntimeHost()).resumeConversation(conversationId)
    }
    syncComputerActivityOverlay()
    return snapshot
  }

  async function emergencyStopComputerControl() {
    const host = await getRuntimeHost()
    const browsers = [...browserSystems.values()]
    const systems = [...computerSystems.values()]
    for (const browser of browsers) browser.pauseForRuntime()
    for (const system of systems) system.emergencyStop()
    for (const runtime of host.getNavigationSnapshot().conversationRuntimes) host.stopConversation(runtime.conversationId)
    await Promise.all([
      ...browsers.map(browser => browser.finishTask()),
      ...systems.map(system => system.finishTask()),
    ])
    syncComputerActivityOverlay()
    return requireComputerSystem().getSnapshot()
  }

  async function resolveRuntimeRequest(requestId, response) {
    const host = await getRuntimeHost()
    const request = host.getPendingInteractionRequests().find(candidate => candidate.id === requestId)
    if (!request) return false
    if (request.kind === 'permission' && COMPUTER_APPROVAL_RESTORE_TOOLS.has(request.toolName || '') && response !== 'deny') {
      await requireComputerSystem().restoreObservedTargetAfterApproval()
    }
    const resolved = host.resolveRequest(requestId, response)
    syncComputerActivityOverlay()
    return resolved
  }

  async function handleComputerOverlayAction(action, payload) {
    if (action === 'take-control') return takeComputerControl()
    if (action === 'resume-control') return resumeComputerControl()
    if (action === 'stop-control') return emergencyStopComputerControl()
    if (action === 'resolve-approval') {
      const requestId = requireText(payload?.requestId, 'requestId')
      const response = requireText(payload?.response, 'response')
      return resolveRuntimeRequest(requestId, response)
    }
    throw new Error(`Unsupported Computer overlay action: ${String(action)}`)
  }

  ipcMain.handle('desktop:computer-get-state', async () => {
    await getRuntimeHost()
    return requireComputerSystem().getSnapshot()
  })
  ipcMain.handle('desktop:computer-refresh', async () => {
    await getRuntimeHost()
    return requireComputerSystem().refresh()
  })
  ipcMain.handle('desktop:computer-request-permission', (_event, kind) => requestComputerPermission(requireComputerSystem(), requireText(kind, 'permission')))
  ipcMain.handle('desktop:computer-open-permission-settings', (_event, kind) => openComputerPermissionSettings(requireComputerSystem(), requireText(kind, 'permission')))
  ipcMain.handle('desktop:computer-relaunch', () => relaunchDesktopApplication())
  ipcMain.handle('desktop:computer-take-control', () => takeComputerControl())
  ipcMain.handle('desktop:computer-resume-control', () => resumeComputerControl())
  ipcMain.handle('desktop:computer-emergency-stop', () => emergencyStopComputerControl())

  return {
    requestComputerPermissionForAgent,
    resolveRuntimeRequest,
    handleComputerOverlayAction,
  }
}
