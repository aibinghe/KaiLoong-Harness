import { dialog, nativeImage, shell } from 'electron'
import { stat } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { DesktopAccountClient } from '../accountClient.ts'
import { DesktopProductModels } from '../productModels.ts'
import { DesktopRemoteHostManager } from '../remote/remoteHostManager.ts'
import { UserActivityStore } from '../userActivity.ts'

export function createAccountAndRemoteServices({
  app,
  ipcMain,
  edition,
  hiddenQaWindow,
  remoteMobileRoot,
  mainT,
  requireText,
  getMainWindow,
  getActiveProfileContext,
  getRuntimeHost,
  getRuntimeHostInstance,
}) {
  let desktopAccountClient
  let desktopProductModelsPromise
  const desktopUserActivityStores = new Map()
  let remoteHostManager
  let remoteHostManagerPromise

  function getDesktopAccountClient() {
    if (!desktopAccountClient) desktopAccountClient = new DesktopAccountClient(
      join(app.getPath('userData'), 'account'),
      process.env.FLUXAGENT_ACCOUNT_URL || 'https://app.starwardcn.com/fluxagent-account',
    )
    return desktopAccountClient
  }

  function getDesktopProductModels() {
    if (!desktopProductModelsPromise) {
      desktopProductModelsPromise = (async () => {
        const models = new DesktopProductModels((path, options) => getDesktopAccountClient().modelServiceRequest(path, options))
        await models.start()
        return models
      })().catch(error => { desktopProductModelsPromise = undefined; throw error })
    }
    return desktopProductModelsPromise
  }

  async function getDesktopUserActivityStore() {
    const accountId = await getDesktopAccountClient().activityIdentity()
    const key = accountId || 'local'
    if (!desktopUserActivityStores.has(key)) {
      const path = accountId
        ? join(app.getPath('userData'), 'account', 'activity', `${accountId}.json`)
        : join(app.getPath('userData'), 'personal', 'token-activity.json')
      const pending = Promise.resolve().then(async () => { const store = new UserActivityStore(path); await store.load(); return store })
        .catch(error => { desktopUserActivityStores.delete(key); throw error })
      desktopUserActivityStores.set(key, pending)
    }
    return desktopUserActivityStores.get(key)
  }

  function recordDesktopUserActivity(event) {
    if (event.type !== 'conversation-event' || event.event.provenance !== 'live') return
    if (event.event.type !== 'usage.updated' && !(event.event.type === 'runtime.event' && event.event.payload.kind === 'subagent:progress')) return
    void getDesktopUserActivityStore().then(store => store.record(event)).catch(error => {
      console.error('Unable to record personal token activity:', error)
    })
  }

  async function getRemoteHostManager() {
    if (remoteHostManager) return remoteHostManager
    if (!remoteHostManagerPromise) {
      remoteHostManagerPromise = (async () => {
        const profileContext = await getActiveProfileContext()
        const manager = new DesktopRemoteHostManager({
          userDataPath: profileContext.storage.deviceBoundRoot,
          displayName: `KaiLoong Harness · ${hostname()}`,
          port: process.env.FLUXAGENT_REMOTE_PORT,
          publicEndpoint: process.env.FLUXAGENT_REMOTE_PUBLIC_ENDPOINT,
          clientUrl: process.env.FLUXAGENT_REMOTE_CLIENT_URL,
          mobileWebRoot: remoteMobileRoot,
        })
        await manager.initialize()
        const runtimeHost = getRuntimeHostInstance()
        if (runtimeHost) await manager.attachRuntime(runtimeHost)
        remoteHostManager = manager
        return manager
      })().catch(error => {
        remoteHostManagerPromise = null
        throw error
      })
    }
    return remoteHostManagerPromise
  }

  async function closeRemoteHostManager() {
    const current = remoteHostManager
    const pending = remoteHostManagerPromise
    remoteHostManager = null
    remoteHostManagerPromise = null
    if (current) await current.close()
    else if (pending) await pending.then(manager => manager.close(), () => undefined)
    remoteHostManager = null
    remoteHostManagerPromise = null
  }

  if (edition.accountEnabled) {
    ipcMain.handle('desktop:account-local', async () => getDesktopAccountClient().localSnapshot())
    ipcMain.handle('desktop:account-get', async () => getDesktopAccountClient().snapshot())
    ipcMain.handle('desktop:account-browser-start', async (_event, mode) => {
      if (!['login', 'register'].includes(mode)) throw new Error(mainT('desktop.main.error.loginModeInvalid'))
      const result = await getDesktopAccountClient().startBrowser(mode)
      try { if (!hiddenQaWindow) await shell.openExternal(result.authorizeUrl) } catch (error) { getDesktopAccountClient().cancelBrowser(); throw error }
      return { expiresAt: result.expiresAt }
    })
    ipcMain.handle('desktop:account-browser-poll', async () => {
      const result = await getDesktopAccountClient().pollBrowser()
      if (!result.pending && result.snapshot?.user) await desktopProductModelsPromise?.then(models => models.invalidate())
      return result
    })
    ipcMain.handle('desktop:account-browser-cancel', async () => getDesktopAccountClient().cancelBrowser())
    ipcMain.handle('desktop:account-reset-page', async () => {
      const origin = getDesktopAccountClient().origin
      if (!origin) throw new Error(mainT('desktop.main.error.accountServiceUnavailable'))
      await shell.openExternal(`${origin}/reset`)
    })
    // Account-center pages the desktop links to; the page name is checked, never used as a path.
    const ACCOUNT_PAGES = { subscription: '/account/subscription', credits: '/account/credits', usage: '/account/usage', rates: '/account/rates' }
    ipcMain.handle('desktop:account-page', async (_event, page) => {
      const origin = getDesktopAccountClient().origin
      if (!origin) throw new Error(mainT('desktop.main.error.accountServiceUnavailable'))
      if (!Object.hasOwn(ACCOUNT_PAGES, page)) throw new Error('账号中心页面无效')
      await shell.openExternal(`${origin}${ACCOUNT_PAGES[page]}`)
    })
    ipcMain.handle('desktop:account-update', async (_event, patch) => getDesktopAccountClient().update({ displayName: patch?.displayName }))
    ipcMain.handle('desktop:account-signout-all', async () => {
      const result = await getDesktopAccountClient().signOutAll()
      await desktopProductModelsPromise?.then(models => models.invalidate())
      return result
    })
    ipcMain.handle('desktop:account-signout', async () => {
      const result = await getDesktopAccountClient().signOut()
      await desktopProductModelsPromise?.then(models => models.invalidate())
      return result
    })
    ipcMain.handle('desktop:account-github-start', async (_event, link) => {
      if (link !== true) throw new Error(mainT('desktop.main.error.githubLoginFromAccountPage'))
      const result = await getDesktopAccountClient().startGithub(true)
      try { await shell.openExternal(result.authorizeUrl) } catch (error) { getDesktopAccountClient().cancelGithub(); throw error }
      return { expiresAt: result.expiresAt }
    })
    ipcMain.handle('desktop:account-github-poll', async () => getDesktopAccountClient().pollGithub())
    ipcMain.handle('desktop:account-github-cancel', async () => getDesktopAccountClient().cancelGithub())
    ipcMain.handle('desktop:user-activity', async () => (await getDesktopUserActivityStore()).snapshot())
    ipcMain.handle('desktop:account-avatar', async () => {
      const selected = await dialog.showOpenDialog(getMainWindow(), {
        title: mainT('desktop.dialog.chooseAvatar'), buttonLabel: mainT('desktop.dialog.useAvatar'), properties: ['openFile'],
        filters: [{ name: mainT('desktop.dialog.imageFiles'), extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
      })
      if (selected.canceled || !selected.filePaths[0]) return null
      const source = selected.filePaths[0]
      if ((await stat(source)).size > 10 * 1024 * 1024) throw new Error(mainT('desktop.main.error.avatarTooLarge'))
      const image = nativeImage.createFromPath(source)
      if (image.isEmpty()) throw new Error(mainT('desktop.main.error.avatarUnreadable'))
      const { width, height } = image.getSize()
      const side = Math.min(width, height)
      const avatar = image.crop({ x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side })
        .resize({ width: 256, height: 256, quality: 'best' }).toPNG()
      return getDesktopAccountClient().update({ avatarDataUrl: `data:image/png;base64,${avatar.toString('base64')}` })
    })
  }

  ipcMain.handle('desktop:remote-status', async () => {
    await getRuntimeHost()
    return (await getRemoteHostManager()).status()
  })
  ipcMain.handle('desktop:remote-set-enabled', async (_event, enabled) => {
    await getRuntimeHost()
    return (await getRemoteHostManager()).setEnabled(enabled === true)
  })
  ipcMain.handle('desktop:remote-reset-identity', async () => {
    await getRuntimeHost()
    return (await getRemoteHostManager()).resetRemoteIdentity()
  })
  ipcMain.handle('desktop:remote-set-public-endpoint', async (_event, endpoint) => {
    await getRuntimeHost()
    return (await getRemoteHostManager()).setPublicEndpoint(typeof endpoint === 'string' ? endpoint : undefined)
  })
  ipcMain.handle('desktop:remote-set-client-url', async (_event, url) => {
    await getRuntimeHost()
    return (await getRemoteHostManager()).setClientUrl(typeof url === 'string' ? url : undefined)
  })
  ipcMain.handle('desktop:remote-create-pairing', async (_event, ttlMs) => {
    await getRuntimeHost()
    const ttl = Number.isFinite(ttlMs) ? Math.max(60_000, Math.min(15 * 60_000, Math.floor(ttlMs))) : undefined
    return (await getRemoteHostManager()).createPairingCode(ttl)
  })
  ipcMain.handle('desktop:remote-stop-control', async () => {
    await getRuntimeHost()
    return (await getRemoteHostManager()).stopRemoteControlSession()
  })
  ipcMain.handle('desktop:remote-approve-pairing', async (_event, requestId) => {
    await getRuntimeHost()
    return (await getRemoteHostManager()).approvePairing(requireText(requestId, 'requestId'))
  })
  ipcMain.handle('desktop:remote-reject-pairing', async (_event, requestId) => {
    await getRuntimeHost()
    return (await getRemoteHostManager()).rejectPairing(requireText(requestId, 'requestId'))
  })
  ipcMain.handle('desktop:remote-revoke-device', async (_event, deviceId) => {
    await getRuntimeHost()
    return (await getRemoteHostManager()).revokeDevice(requireText(deviceId, 'deviceId'))
  })

  return {
    getDesktopProductModels,
    recordDesktopUserActivity,
    getRemoteHostManager,
    getRemoteHostManagerInstance: () => remoteHostManager,
    closeRemoteHostManager,
    flushUserActivityStores: async () => {
      await Promise.all([...desktopUserActivityStores.values()].map(pending => pending.then(store => store.snapshot())))
    },
    stopProductModels: () => desktopProductModelsPromise?.then(models => models.stop()),
  }
}
