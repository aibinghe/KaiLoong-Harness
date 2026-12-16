import { randomUUID } from 'node:crypto'
import { registerVpsWorkspaceCapability } from '../vpsWorkspaceCapability.ts'

export function createVpsWorkspaceCoordinator({
  ipcMain,
  mainT,
  requireText,
  getMainWindow,
  getRuntimeHost,
  getRuntimeHostInstance,
  getTerminalSystem,
  reconcileConversationSystems,
  handleRuntimeEvent,
}) {
  let pendingVpsNavigation

  function assertVpsToolSource(host, conversationId, signal) {
    signal?.throwIfAborted()
    if (getRuntimeHostInstance() !== host || host.activeConversationId !== conversationId) {
      throw new Error(mainT('desktop.vps.agentSourceChanged'))
    }
  }

  async function selectDesktopVpsWorkspace(host, id, options) {
    const snapshot = await host.selectVpsWorkspace(id, options)
    reconcileConversationSystems(snapshot)
    return snapshot
  }

  async function removeDesktopVpsWorkspace(host, id) {
    const terminals = getTerminalSystem()
    const snapshot = await host.removeVpsWorkspace(id, () => {
      if (terminals?.list().some(session => session.workspaceId === id && session.status !== 'exited')) {
        throw new Error(mainT('desktop.vps.closeTerminals'))
      }
    })
    for (const session of terminals?.list() ?? []) {
      if (session.workspaceId === id) await terminals.close(session.id)
    }
    reconcileConversationSystems(snapshot)
    return snapshot
  }

  function requestVpsNavigation(host, targetId, conversationId, signal) {
    const guard = () => assertVpsToolSource(host, conversationId, signal)
    guard()
    const mainWindow = getMainWindow()
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoadingMainFrame() || pendingVpsNavigation) {
      throw new Error(mainT('desktop.vps.agentNavigationUnavailable'))
    }

    return new Promise((resolve, reject) => {
      const requestId = randomUUID()
      function clear() {
        clearTimeout(timeout)
        signal?.removeEventListener('abort', abort)
        if (pendingVpsNavigation?.requestId === requestId) pendingVpsNavigation = undefined
      }
      function cancel(error) {
        clear()
        reject(error)
      }
      const abort = () => cancel(signal?.reason || new Error(mainT('desktop.vps.agentNavigationCancelled')))
      const timeout = setTimeout(() => cancel(new Error(mainT('desktop.vps.agentNavigationUnavailable'))), 12_000)
      signal?.addEventListener('abort', abort, { once: true })
      pendingVpsNavigation = {
        requestId,
        async respond(accepted) {
          if (!accepted) {
            cancel(new Error(mainT('desktop.vps.agentSourceChanged')))
            return null
          }
          clear()
          try {
            guard()
            const snapshot = await selectDesktopVpsWorkspace(host, targetId, { guard, signal })
            resolve(snapshot)
            return snapshot
          } catch (error) {
            reject(error)
            throw error
          }
        },
      }
      mainWindow.webContents.send('desktop:vps-navigation-requested', { requestId, conversationId })
    })
  }

  function workspaceExecution(snapshot) {
    const vps = snapshot.workspace.vps
    return vps ? { id: vps.id, name: vps.name } : { id: 'local', name: mainT('desktop.localExecution') }
  }

  function registerWorkspaceManagement(client, host, conversationId) {
    registerVpsWorkspaceCapability(client, conversationId, {
      list() {
        return { execution: workspaceExecution(host.getSnapshot()), hosts: host.vpsWorkspaces.list() }
      },
      async add(input, signal) {
        const guard = () => assertVpsToolSource(host, conversationId, signal)
        guard()
        const added = await host.addVpsWorkspace(input, { signal, guard })
        handleRuntimeEvent({ type: 'snapshot', snapshot: host.getSnapshot() })
        return added
      },
      async remove(id, signal) {
        assertVpsToolSource(host, conversationId, signal)
        const snapshot = await removeDesktopVpsWorkspace(host, id)
        handleRuntimeEvent({ type: 'snapshot', snapshot })
      },
      async select(id, signal) {
        return workspaceExecution(await requestVpsNavigation(host, id, conversationId, signal))
      },
    })
  }

  ipcMain.handle('desktop:vps-list', async () => (await getRuntimeHost()).vpsWorkspaces.list())
  ipcMain.handle('desktop:vps-add', async (_event, input) => (await getRuntimeHost()).addVpsWorkspace(input))
  ipcMain.handle('desktop:vps-select', async (_event, id) => (
    selectDesktopVpsWorkspace(await getRuntimeHost(), id === null ? null : requireText(id, 'VPS workspace ID'))
  ))
  ipcMain.handle('desktop:vps-remove', async (_event, id) => (
    removeDesktopVpsWorkspace(await getRuntimeHost(), requireText(id, 'VPS workspace ID'))
  ))
  ipcMain.handle('desktop:vps-navigation-respond', (_event, requestId, accepted) => {
    const request = pendingVpsNavigation
    if (!request || request.requestId !== requireText(requestId, 'request ID')) return null
    return request.respond(accepted === true)
  })

  return {
    registerWorkspaceManagement,
  }
}
