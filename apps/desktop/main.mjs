import { app, dialog, ipcMain as electronIpcMain, protocol } from 'electron'
import { existsSync, mkdirSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { translateForLocale } from '@fluxagent/i18n'
import { resolveProfileFeatureFlags } from '@fluxagent/workbench'
import { BrowserSystem } from './browser/browserSystem.ts'
import { ComputerSystem } from './computer/computerSystem.ts'
import { readBuiltDesktopEdition } from './desktopEdition.mjs'
import { effectiveCloseWindowBehavior } from './desktopHostPreferences.ts'
import { desktopAppRoot } from './desktopPaths.ts'
import { shutdownDesktopResources } from './desktopShutdown.ts'
import { createAccountAndRemoteServices } from './main/accountAndRemoteIpc.mjs'
import { createComputerPermissionsAndControl } from './main/computerPermissionsAndControl.mjs'
import { createConversationSystemsRegistry } from './main/conversationSystemsRegistry.mjs'
import { createIpcSecurity } from './main/ipcSecurity.mjs'
import { createProfileIpcHandlers } from './main/profileIpcHandlers.mjs'
import { createVpsWorkspaceCoordinator } from './main/vpsWorkspaceCoordinator.mjs'
import { createWindowAndMenu } from './main/windowAndMenu.mjs'
import { registerWorkbenchIpcHandlers } from './main/workbenchIpcHandlers.mjs'
import { DesktopRuntimeHost } from './runtimeHost.ts'
import { installVisualizationProtocol, registerVisualizationScheme } from './visualizationProtocol.mjs'

registerVisualizationScheme(protocol)

const devUrl = process.env.FLUXAGENT_DESKTOP_URL
const hiddenQaWindow = process.env.FLUXAGENT_DESKTOP_QA_HIDDEN === '1'
const profileFeatureFlags = resolveProfileFeatureFlags(process.env)

function preferredSystemLanguage() {
  try { return app.getPreferredSystemLanguages?.()[0] || '' } catch { return '' }
}
function interfaceLocaleForLanguage(language) {
  return /^zh(?:-|$)/i.test(language) ? 'zh-CN' : 'en'
}
let desktopInterfaceLocale = interfaceLocaleForLanguage(preferredSystemLanguage())
let rendererInterfaceLocaleSet = false
const mainT = (key, values = {}) => translateForLocale(desktopInterfaceLocale, key, values)

const desktopDirectory = desktopAppRoot
const repositoryRoot = resolve(desktopDirectory, '..', '..')
const rendererEntryPath = app.isPackaged
  ? join(process.resourcesPath, 'renderer', 'index.html')
  : join(repositoryRoot, 'dist-desktop', 'renderer', 'index.html')
const productIconPath = app.isPackaged
  ? join(process.resourcesPath, 'renderer', 'fluxagent-app-icon.png')
  : join(desktopAppRoot, 'build', 'fluxagent-app-icon.png')
const remoteMobileRoot = app.isPackaged
  ? join(process.resourcesPath, 'remote-mobile')
  : join(repositoryRoot, 'apps', 'remote-mobile', 'dist')

const edition = readBuiltDesktopEdition(desktopDirectory)
app.setName(edition.productName)
const isolatedUserDataPath = (!app.isPackaged || hiddenQaWindow) && app.commandLine.getSwitchValue('user-data-dir')
const userDataPath = isolatedUserDataPath ? resolve(isolatedUserDataPath) : join(app.getPath('appData'), edition.productName)
mkdirSync(userDataPath, { recursive: true, mode: 0o700 })
app.setPath('userData', userDataPath)
app.setPath('sessionData', userDataPath)
const configRoot = resolve(process.env.FLUXAGENT_CONFIG_DIR || join(homedir(), edition.configDirectory))
if (process.platform === 'win32') app.setAppUserModelId(edition.appId)
const ownsSingleInstanceLock = app.requestSingleInstanceLock()
if (!ownsSingleInstanceLock) app.quit()

if (app.isPackaged) {
  const esbuildPackage = `${process.platform === 'win32' ? 'win32' : process.platform}-${process.arch}`
  const esbuildBinary = process.platform === 'win32'
    ? join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', '@esbuild', esbuildPackage, 'esbuild.exe')
    : join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', '@esbuild', esbuildPackage, 'bin', 'esbuild')
  if (existsSync(esbuildBinary)) process.env.ESBUILD_BINARY_PATH = esbuildBinary
}

let runtimeHost
let runtimeHostPromise
let runtimeHostGeneration = 0
let runtimeHostResetPromise = Promise.resolve()
let unsubscribeRuntime
let shutdownPromise
let shutdownComplete = false

let windowAndMenu
let conversationSystems
let computerControl
let profileHandlers
let accountAndRemote
let vpsCoordinator
let workbenchHandlers

function unscopedWorkspacePath() {
  return join(app.getPath('userData'), 'workspace', 'unscoped')
}

const ipcSecurity = createIpcSecurity({
  electronIpcMain,
  devUrl,
  rendererEntryPath,
  getMainWindow: () => windowAndMenu?.getMainWindow(),
  getComputerActivityOverlay: () => windowAndMenu?.getComputerActivityOverlay(),
  onSetInterfaceLocale(locale) {
    desktopInterfaceLocale = locale
    rendererInterfaceLocaleSet = true
    windowAndMenu.installProductMenu()
    return desktopInterfaceLocale
  },
  handleComputerOverlayAction: (action, payload) => computerControl.handleComputerOverlayAction(action, payload),
  mainT,
})
const { ipcMain, isTrustedWorkbenchUrl, requireText, requireTextArray, normalizeCapabilities } = ipcSecurity

conversationSystems = createConversationSystemsRegistry({
  BrowserSystem,
  ComputerSystem,
  productIconPath,
  mainT,
  getMainWindow: () => windowAndMenu?.getMainWindow(),
  getComputerActivityOverlay: () => windowAndMenu?.getComputerActivityOverlay(),
  getRuntimeHost,
  getRuntimeHostInstance: () => runtimeHost,
  requestComputerPermissionForAgent: (system, kind) => computerControl.requestComputerPermissionForAgent(system, kind),
  systemNotificationsAvailable: () => windowAndMenu.systemNotificationsAvailable(),
  requestBackgroundAttention: () => windowAndMenu.requestBackgroundAttention(),
  revealWorkbenchWindow: () => windowAndMenu.revealWorkbenchWindow(),
})

const {
  browserSystems,
  computerSystems,
  reconcileConversationSystems,
  destroyAllConversationSystems,
  registerSystemPlugins,
  handleRuntimeEvent,
  broadcastRuntimeEvent,
} = conversationSystems

windowAndMenu = createWindowAndMenu({
  app,
  ipcMain,
  edition,
  desktopDirectory,
  rendererEntryPath,
  productIconPath,
  devUrl,
  hiddenQaWindow,
  mainT,
  isTrustedWorkbenchUrl,
  getDesktopHostPreferences: () => profileHandlers.getDesktopHostPreferences(),
  isShutdownComplete: () => shutdownComplete,
  getRuntimeHostInstance: () => runtimeHost,
  getComputerSystem: () => conversationSystems.getComputerSystem(),
  getTerminalSystem: () => workbenchHandlers?.getTerminalSystem(),
  clearTerminalSystemIfCurrent: candidate => workbenchHandlers?.clearTerminalSystemIfCurrent(candidate),
  destroyAllConversationSystems,
  syncComputerActivityOverlay: snapshot => conversationSystems.syncComputerActivityOverlay(snapshot),
  registerSystemPlugins,
  startNewConversation,
  chooseWorkspace,
})

computerControl = createComputerPermissionsAndControl({
  app,
  dialog,
  ipcMain,
  mainT,
  requireText,
  getMainWindow: () => windowAndMenu.getMainWindow(),
  getRuntimeHost,
  browserSystems,
  computerSystems,
  getActiveConversationId: () => conversationSystems.getActiveConversationId(),
  getComputerLeaseOwnerId: () => conversationSystems.getComputerLeaseOwnerId(),
  requireComputerSystem: () => conversationSystems.requireComputerSystem(),
  syncComputerActivityOverlay: snapshot => conversationSystems.syncComputerActivityOverlay(snapshot),
})

profileHandlers = createProfileIpcHandlers({
  ipcMain,
  dialog,
  getAppVersion: () => app.getVersion(),
  desktopDirectory,
  configRoot,
  userDataPath,
  profileFeatureFlags,
  unscopedWorkspacePath,
  mainT,
  requireText,
  getMainWindow: () => windowAndMenu.getMainWindow(),
  getRuntimeHost,
  getRuntimeHostInstance: () => runtimeHost,
  resetRuntimeHost,
  getTerminalSystem: () => workbenchHandlers?.getTerminalSystem(),
  destroyTerminalSystem: () => workbenchHandlers?.destroyTerminalSystem(),
  getComputerLeaseOwnerId: () => conversationSystems.getComputerLeaseOwnerId(),
  getRemoteHostManager: () => accountAndRemote.getRemoteHostManager(),
  getRemoteHostManagerInstance: () => accountAndRemote?.getRemoteHostManagerInstance(),
  closeRemoteHostManager: () => accountAndRemote.closeRemoteHostManager(),
  broadcastRuntimeEvent,
})
const { getActiveProfileContext } = profileHandlers

accountAndRemote = createAccountAndRemoteServices({
  app,
  ipcMain,
  edition,
  hiddenQaWindow,
  remoteMobileRoot,
  mainT,
  requireText,
  getMainWindow: () => windowAndMenu.getMainWindow(),
  getActiveProfileContext,
  getRuntimeHost,
  getRuntimeHostInstance: () => runtimeHost,
})
const { getRemoteHostManager } = accountAndRemote

vpsCoordinator = createVpsWorkspaceCoordinator({
  ipcMain,
  mainT,
  requireText,
  getMainWindow: () => windowAndMenu.getMainWindow(),
  getRuntimeHost,
  getRuntimeHostInstance: () => runtimeHost,
  getTerminalSystem: () => workbenchHandlers?.getTerminalSystem(),
  reconcileConversationSystems,
  handleRuntimeEvent,
})

workbenchHandlers = registerWorkbenchIpcHandlers({
  ipcMain,
  mainT,
  requireText,
  requireTextArray,
  normalizeCapabilities,
  unscopedWorkspacePath,
  getMainWindow: () => windowAndMenu.getMainWindow(),
  getRuntimeHost,
  getRuntimeHostInstance: () => runtimeHost,
  startNewConversation,
  chooseWorkspace,
  browserSystems,
  computerSystems,
  getActiveConversationId: () => conversationSystems.getActiveConversationId(),
  requireBrowserSystem: () => conversationSystems.requireBrowserSystem(),
  broadcastTerminalEvent: event => conversationSystems.broadcastTerminalEvent(event),
  requestConversationStop: (host, id) => conversationSystems.requestConversationStop(host, id),
  resolveRuntimeRequest: (id, response) => computerControl.resolveRuntimeRequest(id, response),
  activateConversationSystems: (id, snapshot) => conversationSystems.activateConversationSystems(id, snapshot),
  destroyConversationSystems: id => conversationSystems.destroyConversationSystems(id),
  reconcileConversationSystems,
})

async function getRuntimeHost() {
  while (true) {
    await runtimeHostResetPromise
    if (runtimeHost) return runtimeHost
    if (!runtimeHostPromise) {
      const generation = runtimeHostGeneration
      const pending = Promise.all([
        mkdir(unscopedWorkspacePath(), { recursive: true }),
        getActiveProfileContext(),
      ])
        .then(async ([, profileContext]) => DesktopRuntimeHost.create(unscopedWorkspacePath(), {
          productModels: edition.accountEnabled ? await accountAndRemote.getDesktopProductModels() : undefined,
          registerSystemPlugins,
          registerWorkspaceManagement: vpsCoordinator.registerWorkspaceManagement,
          profileStorage: profileContext.storage,
          onUsageEvent: edition.accountEnabled ? accountAndRemote.recordDesktopUserActivity : undefined,
          unscopedWorkspacePath: unscopedWorkspacePath(),
        }))
        .then(async host => {
          if (generation !== runtimeHostGeneration) {
            await host.destroy()
            throw new Error('Desktop runtime initialization was superseded')
          }
          unsubscribeRuntime = host.subscribe(handleRuntimeEvent)
          const snapshot = host.getSnapshot()
          reconcileConversationSystems(snapshot)
          runtimeHost = host
          await accountAndRemote.getRemoteHostManagerInstance()?.attachRuntime(host).catch(error => {
            console.error('Failed to attach the remote host runtime:', error)
          })
          return host
        })
        .catch(error => {
          if (runtimeHostPromise === pending) runtimeHostPromise = null
          throw error
        })
      runtimeHostPromise = pending
    }
    const generation = runtimeHostGeneration
    const pending = runtimeHostPromise
    try {
      const host = await pending
      if (generation !== runtimeHostGeneration) continue
      return host
    } catch (error) {
      if (generation !== runtimeHostGeneration) continue
      throw error
    }
  }
}

async function startNewConversation() {
  const host = await getRuntimeHost()
  try {
    return await host.newConversation()
  } finally {
    reconcileConversationSystems(host.getSnapshot())
  }
}

async function chooseWorkspace() {
  const host = await getRuntimeHost()
  if (host.activeVpsId) throw new Error(mainT('desktop.vps.chooseThroughLocation'))
  const result = await dialog.showOpenDialog(windowAndMenu.getMainWindow(), {
    title: mainT('desktop.dialog.chooseWorkspace'),
    buttonLabel: mainT('desktop.dialog.chooseFolder'),
    properties: ['openDirectory', 'createDirectory'],
  })
  const workspacePath = result.canceled ? null : result.filePaths[0] || null
  if (!workspacePath) return null
  if (host.activeVpsId) throw new Error(mainT('desktop.vps.chooseThroughLocation'))
  try {
    return await host.setWorkspace(workspacePath)
  } finally {
    reconcileConversationSystems(host.getSnapshot())
  }
}

function resetRuntimeHost() {
  const reset = runtimeHostResetPromise.catch(() => undefined).then(async () => {
    runtimeHostGeneration += 1
    const current = runtimeHost
    const pending = runtimeHostPromise
    runtimeHost = null
    runtimeHostPromise = null
    unsubscribeRuntime?.()
    unsubscribeRuntime = null
    await accountAndRemote?.getRemoteHostManagerInstance()?.detachRuntime()
    if (current) await current.destroy()
    else if (pending) await pending.catch(() => undefined)
    destroyAllConversationSystems()
  })
  runtimeHostResetPromise = reset
  return reset
}

function assertRuntimeResetAllowed() {
  if (!runtimeHost) return
  const blocker = profileHandlers.localizeTransitionBlocker(runtimeHost.transitionBlocker())
  if (blocker) throw new Error(blocker)
}

async function shutdownDesktopApplication() {
  await profileHandlers.awaitInitializationSettled()
  await shutdownDesktopResources({
    runtime: () => resetRuntimeHost(),
    activity: () => accountAndRemote.flushUserActivityStores(),
    terminals: () => workbenchHandlers.destroyTerminalSystem(),
    conversations: () => destroyAllConversationSystems(),
    overlay: () => windowAndMenu.destroyOverlay(),
    remote: () => accountAndRemote.closeRemoteHostManager(),
  })
  await accountAndRemote.stopProductModels()
}

if (ownsSingleInstanceLock) app.on('second-instance', () => {
  const mainWindow = windowAndMenu.getMainWindow()
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
})

if (ownsSingleInstanceLock) app.whenReady().then(async () => {
  if (!rendererInterfaceLocaleSet) {
    desktopInterfaceLocale = interfaceLocaleForLanguage(app.getLocale() || preferredSystemLanguage())
  }
  installVisualizationProtocol(protocol)
  app.setAboutPanelOptions({ applicationName: edition.productName, applicationVersion: app.getVersion(), copyright: 'KaiLoong Harness' })
  windowAndMenu.installProductMenu()
  windowAndMenu.applyProductDockIcon()
  windowAndMenu.createWindow()
  app.on('activate', () => {
    windowAndMenu.applyProductDockIcon()
    void windowAndMenu.revealWorkbenchWindow()
  })
  try {
    await getActiveProfileContext()
    if (app.isPackaged && !shutdownPromise) await getRemoteHostManager()
  } catch (error) {
    console.error('Failed to initialize desktop profile:', error)
  }
})

app.on('window-all-closed', () => {
  const desktopHostPreferences = profileHandlers.getDesktopHostPreferences()
  if (effectiveCloseWindowBehavior(desktopHostPreferences) === 'quit') app.quit()
})

app.on('before-quit', event => {
  if (shutdownComplete) return
  event.preventDefault()
  if (shutdownPromise) return
  shutdownPromise = (async () => {
    await shutdownDesktopApplication()
    return true
  })().then(completed => {
    if (!completed) {
      shutdownPromise = undefined
      return
    }
    shutdownComplete = true
    app.quit()
  }).catch(error => {
    console.error('Failed to shut down the desktop runtime cleanly:', error)
    shutdownPromise = undefined
  })
})
