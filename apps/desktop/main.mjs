import { registerVisualizationScheme, installVisualizationProtocol, guardVisualizationNavigation } from './visualizationProtocol.mjs'
import { WorkspaceTextFiles } from './workspaceTextFiles.ts'
import { registerVpsWorkspaceCapability } from './vpsWorkspaceCapability.ts'
import { shutdownDesktopResources } from './desktopShutdown.ts'
import { readModelConfiguration } from '@fluxos/platform/modelConfigurationStorage'
import { app, BrowserWindow, dialog, ipcMain as electronIpcMain, Menu, nativeImage, nativeTheme, Notification, shell, protocol } from 'electron'
import { randomUUID } from 'node:crypto'
import { translateForLocale } from '@fluxagent/i18n'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
import { mkdir, readFile, realpath, rm, stat } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isPathInside } from './pathContainment.js'
import { DesktopRuntimeHost } from './runtimeHost.ts'
import { DesktopAccountClient } from './accountClient.ts'
import { DesktopProductModels } from './productModels.ts'
import { UserActivityStore } from './userActivity.ts'
import { BrowserSystem } from './browser/browserSystem.ts'
import { ComputerSystem } from './computer/computerSystem.ts'
import { ComputerActivityOverlay, classifyComputerOverlayRuntimeEvent } from './computer/computerActivityOverlay.ts'
import { desktopAppRoot } from './desktopPaths.ts'
import { readBuiltDesktopEdition } from './desktopEdition.mjs'
import { DesktopTerminalSystem } from './terminal/terminalSystem.ts'
import { DesktopRemoteHostManager } from './remote/remoteHostManager.ts'
import { taskCompletionNotificationDelivery, taskCompletionNotificationPresentation } from './taskCompletionNotification.ts'

import {
  effectiveCloseWindowBehavior,
  loadDesktopHostPreferences,
  saveDesktopHostPreferences,
} from './desktopHostPreferences.ts'
import { countVisibleProfileConversations, countVisibleProfileWorkspaces, filterVisibleProfileWorkspaces, listVisibleProfileConversations, summarizeProfileDirectory } from './profileSummary.ts'
import { profileQaPathOverride } from './profileQaPathOverrides.ts'
import { resolveWorkspaceFolder } from './workspaceFolders.ts'
import { switchDesktopProfile } from './profileSwitchCoordinator.ts'
import {
  ARCHIVE_COMPONENT_DEFINITIONS,
  configureActiveProfilePaths,
  InstallationProfileRegistry,
  inspectProfileArchiveEnvelope,
  ConversationStore,
  ConversationRepositoryV2,
  persistedConversationFromProjectionV2,
  ProfileArchiveApplicationService,
  ProfileArchiveImporter,
  ProfileExportPlanner,
  ProfileLifecycleCoordinator,
  ProfileWorkspaceRebindService,
  resolveProfileFeatureFlags,
  WorkspaceBindingService,
  copyNonSecretProfileSettings,
} from '@fluxagent/workbench'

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
const desktopWindowBackground = theme => theme === 'dark' ? '#171717' : '#f5f5f3'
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
let mainWindow
let runtimeHost
let runtimeHostPromise
let pendingVpsNavigation
let desktopAccountClient
let desktopProductModelsPromise
const desktopUserActivityStores = new Map()
let runtimeHostGeneration = 0
let runtimeHostResetPromise = Promise.resolve()
let shutdownPromise
let shutdownComplete = false
let desktopHostPreferences = loadDesktopHostPreferences('/nonexistent/fluxagent-desktop-host.json')
let unsubscribeRuntime
const browserSystems = new Map()
const computerSystems = new Map()
let activeConversationId = null
let browserSystem
let computerSystem
let computerLeaseOwnerId = null
let computerActivityOverlay
let terminalSystem
let remoteHostManager
let remoteHostManagerPromise

function systemNotificationsAvailable() {
  return !hiddenQaWindow && Notification.isSupported()
}

let profileRegistry
let activeProfileContext
let profileInitializationPromise
let profileArchiveService
let profileArchiveServiceProfileId
let profileSwitchInProgress = false
const profileArchivePathTokens = new Map()
const visibleTaskCompletionNotifications = new Set()

const COMPUTER_APPROVAL_RESTORE_TOOLS = new Set([
  'computer__click',
  'computer__double_click',
  'computer__move',
  'computer__drag',
  'computer__scroll',
  'computer__type_text',
  'computer__press',
])

function isTrustedWorkbenchUrl(value) {
  try {
    const actual = new URL(value)
    if (devUrl) return actual.origin === new URL(devUrl).origin
    return actual.protocol === 'file:' && fileURLToPath(actual) === rendererEntryPath
  } catch {
    return false
  }
}

function assertTrustedIpcSender(event) {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
    throw new Error('Rejected IPC request from an untrusted window')
  }
  const frameUrl = event.senderFrame?.url || event.sender.getURL()
  if (!isTrustedWorkbenchUrl(frameUrl)) throw new Error('Rejected IPC request from an untrusted frame')
}

const ipcMain = {
  handle(channel, listener) {
    electronIpcMain.handle(channel, (event, ...args) => {
      assertTrustedIpcSender(event)
      return listener(event, ...args)
    })
  },
}

ipcMain.handle('desktop:set-interface-locale', (_event, locale) => {
  if (locale !== 'en' && locale !== 'zh-CN') throw new Error('Invalid interface locale')
  desktopInterfaceLocale = locale
  rendererInterfaceLocaleSet = true
  installProductMenu()
  return desktopInterfaceLocale
})

electronIpcMain.handle('desktop:computer-overlay-action', async (event, action, payload) => {
  if (!computerActivityOverlay?.ownsWebContents(event.sender)) throw new Error('Rejected Computer overlay action from an untrusted window')
  return handleComputerOverlayAction(action, payload)
})

function broadcastRuntimeEvent(event) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('desktop:runtime-event', event)
}

async function requestConversationStop(host, conversationId) {
  const browser = browserSystems.get(conversationId)
  const computer = computerSystems.get(conversationId)
  if (!host.stopConversation(conversationId)) return false
  await Promise.all([browser?.finishTask(), computer?.finishTask()])
  return true
}

function conversationTitle(conversationId) {
  const snapshot = runtimeHost?.getNavigationSnapshot()
  return snapshot?.conversationCatalog?.find(conversation => conversation.id === conversationId)?.title
    || snapshot?.conversations?.find(conversation => conversation.id === conversationId)?.title
}

function requestBackgroundAttention() {
  if (process.platform === 'darwin') {
    app.dock?.bounce('informational')
    return
  }
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.flashFrame(true)
}

async function revealWorkbenchWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) createWindow()
  const workbenchWindow = mainWindow
  if (!workbenchWindow || workbenchWindow.isDestroyed()) return undefined
  if (workbenchWindow.isMinimized()) workbenchWindow.restore()
  workbenchWindow.show()
  workbenchWindow.focus()
  if (workbenchWindow.webContents.isLoadingMainFrame()) {
    await new Promise(resolveReady => {
      const finish = () => {
        workbenchWindow.webContents.removeListener('did-finish-load', finish)
        workbenchWindow.removeListener('closed', finish)
        resolveReady()
      }
      workbenchWindow.webContents.once('did-finish-load', finish)
      workbenchWindow.once('closed', finish)
    })
  }
  return workbenchWindow.isDestroyed() ? undefined : workbenchWindow
}

async function revealCompletedTask(conversationId) {
  const workbenchWindow = await revealWorkbenchWindow()
  if (!workbenchWindow) return
  try {
    const host = await getRuntimeHost()
    const result = await host.switchConversation(conversationId, { publishSnapshot: false })
    activateConversationSystems(result.id, result.snapshot)
    if (!workbenchWindow.isDestroyed()) workbenchWindow.webContents.send('desktop:runtime-event', { type: 'snapshot', snapshot: result.snapshot })
  } catch (error) {
    console.error('Failed to reveal completed task:', error)
  }
}

function showTaskCompletionNotification(event) {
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
  if (computerActivityOverlay) computerActivityOverlay.handleEvent(event, system.getSnapshot())
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('desktop:computer-event', event)
}

function broadcastTerminalEvent(event) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('desktop:terminal-event', event)
}

function syncComputerActivityOverlay(snapshot) {
  if (!computerActivityOverlay || !computerSystem) return
  const computerSnapshot = computerSystem.getSnapshot()
  const active = computerSnapshot.sessionActive || computerSnapshot.handoffActive
  const request = active
    ? (snapshot?.runtime?.pendingRequests ?? runtimeHost?.getPendingInteractionRequests())?.find(candidate => candidate.kind === 'permission')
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
  if (event?.type === 'snapshot') {

  }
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
      pauseRuntime: () => runtimeHost?.pauseConversation(conversationId),
      requestPermission: kind => requestComputerPermissionForAgent(computer, kind),
      beforeVisualCapture: () => conversationId === activeConversationId ? computerActivityOverlay?.suspendForCapture() : undefined,
      afterVisualCapture: () => conversationId === activeConversationId ? computerActivityOverlay?.resumeAfterCapture() : undefined,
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
  const workspaceForConversation = id => snapshot.conversationRuntimes.find(runtime => runtime.conversationId === id)?.workspacePath || snapshot.conversationCatalog.find(conversation => conversation.id === id)?.workspacePath || snapshot.workspace.path
  for (const conversationId of new Set([...browserSystems.keys(), ...computerSystems.keys()])) {
    if (!validConversationIds.has(conversationId) && !validConversationIds.has(childSystemOwners.get(conversationId))) destroyConversationSystems(conversationId)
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

const childSystemOwners = new Map()
function registerSystemPlugins(client, context) {
  if (context.ownerConversationId) childSystemOwners.set(context.conversationId, context.ownerConversationId)
  const systems = ensureConversationSystems(context.conversationId, context.workspaceOverlayRoot)
  systems.browser.setWorkspacePath(context.workspacePath)
  systems.computer.setWorkspacePath(context.workspacePath)
  systems.browser.register(client)
  systems.computer.register(client)
  if (context.ownerConversationId) return () => { childSystemOwners.delete(context.conversationId); destroyConversationSystems(context.conversationId) }
}

function unscopedWorkspacePath() {
  return join(app.getPath('userData'), 'workspace', 'unscoped')
}

function listImportedProfileConversations(context) {
  const repository = new ConversationRepositoryV2(context.storage.conversationsV2Root)
  const records = []
  let cursor
  do {
    const page = repository.list({ cursor, limit: 200 })
    records.push(...page.conversations)
    cursor = page.nextCursor || undefined
  } while (cursor)
  return records.map(record => persistedConversationFromProjectionV2(
    repository.projection(record.id),
    record.workspaceId ? `fluxagent-unbound:${record.workspaceId}` : unscopedWorkspacePath(),
  )).filter(Boolean)
}

function recoverProfileConversations(root) {
  return new Promise((resolveRecovery, rejectRecovery) => {
    const worker = new Worker(join(desktopDirectory, 'generated', 'profileRecoveryWorker.mjs'), { workerData: root })
    worker.once('error', rejectRecovery)
    worker.once('exit', code => {
      if (code === 0) resolveRecovery()
      else rejectRecovery(new Error(`Conversation recovery worker exited with code ${code}`))
    })
  })
}

async function getActiveProfileContext() {
  requireProfileFeature('conversationDataV2')
  if (activeProfileContext) return activeProfileContext
  if (!profileInitializationPromise) {
    profileInitializationPromise = Promise.resolve().then(async () => {
      const registry = new InstallationProfileRegistry(configRoot, {
        deviceRoot: join(userDataPath, 'device'),
      })
      registry.initialize()
      await new ProfileArchiveImporter({
        registry,
      }).recoverTransactions()
      new ProfileLifecycleCoordinator({ registry }).recoverTransactions()
      const context = registry.activeContext()
      await recoverProfileConversations(context.storage.conversationsV2Root)
      registry.setState(context.profile.id, 'ready')
      const readyContext = registry.activeContext()
      profileRegistry = registry
      applyActiveProfileContext(readyContext)
      return readyContext
    }).catch(error => {
      profileInitializationPromise = null
      throw error
    })
  }
  return profileInitializationPromise
}

async function getProfileArchiveService() {
  const context = await getActiveProfileContext()
  if (profileArchiveService && profileArchiveServiceProfileId === context.profile.id) return profileArchiveService
  profileArchiveService = new ProfileArchiveApplicationService({
    planner: new ProfileExportPlanner({
      profile: context.profile,
      layout: context.storage,
      conversationDataVersion: 2,
      excludedWorkspacePaths: [unscopedWorkspacePath()],
      appVersion: app.getVersion(),
      coreVersion: app.getVersion(),
      credentialReader: async () => {
        const config = readModelConfiguration(context.storage.configRoot)
        return { apiKey: config.apiKey, apiConfigs: Object.fromEntries((config.apiConfigs || []).map(profile => [profile.id, profile.apiKey])) }
      },
    }),
    importer: new ProfileArchiveImporter({
      registry: profileRegistry,
    }),
  })
  profileArchiveServiceProfileId = context.profile.id
  return profileArchiveService
}

function createProfileArchivePathToken(path, kind) {
  const token = randomUUID()
  const expiresAt = Date.now() + 10 * 60_000
  profileArchivePathTokens.set(token, { path, kind, expiresAt })
  return { token, expiresAt }
}

function consumeProfileArchivePathToken(token, kind) {
  const record = profileArchivePathTokens.get(token)
  profileArchivePathTokens.delete(token)
  if (!record || record.kind !== kind || record.expiresAt < Date.now()) throw new Error(mainT('desktop.main.error.fileSelectionExpiredSave'))
  return record.path
}

function resolveProfileArchivePathToken(token, kind) {
  const record = profileArchivePathTokens.get(token)
  if (!record || record.kind !== kind || record.expiresAt < Date.now()) {
    profileArchivePathTokens.delete(token)
    throw new Error(mainT('desktop.main.error.fileSelectionExpiredOpen'))
  }
  return record.path
}

function requireImportedProfileContext(profileId) {
  const context = profileRegistry?.context(requireText(profileId, 'profileId'))
  if (!context?.profile.importedFrom) throw new Error(mainT('desktop.main.error.profileNotImported'))
  return context
}

function publicWorkspaceBinding(workspace, conversationCount = 0) {
  return {
    id: workspace.id,
    displayName: workspace.displayName,
    sourceHint: workspace.sourceHint,
    state: workspace.state,
    boundFolderName: workspace.localPath ? basename(workspace.localPath) : undefined,
    conversationCount,
  }
}

function profileArchiveTransitionBlocker() {
  return localizeTransitionBlocker(profileArchiveService?.transitionBlocker() || runtimeHost?.transitionBlocker() || null)
}

function profileLifecycleCoordinator() {
  if (!profileRegistry) throw new Error(mainT('desktop.main.error.profileRegistryUnavailable'))
  return new ProfileLifecycleCoordinator({ registry: profileRegistry })
}

function requireProfileFeature(feature) {
  if (profileFeatureFlags[feature]) return
  const messageKey = feature === 'conversationDataV2'
    ? 'desktop.main.feature.conversationDataDisabled'
    : feature === 'profileCenterV2'
      ? 'desktop.main.feature.profileCenterDisabled'
      : 'desktop.main.feature.profileArchiveDisabled'
  throw new Error(mainT(messageKey))
}

const knownTransitionBlockers = new Map([
  ['本地资料正在切换，请稍后再试', 'desktop.main.blocker.profileSwitching'],
  ['仍有终端会话在运行，请先关闭终端', 'desktop.main.blocker.terminalRunning'],
  ['电脑操控仍由一个任务占用，请先停止操控', 'desktop.main.blocker.computerBusy'],
  ['手机远程控制仍在进行，请先停止远程控制', 'desktop.main.blocker.remoteControlRunning'],
  ['有任务已暂停，请先继续或停止任务后再操作', 'desktop.main.blocker.taskPaused'],
  ['有任务正在等待确认，请先处理或停止任务后再操作', 'desktop.main.blocker.taskAwaitingAction'],
  ['有任务需要处理恢复状态，请先完成处理后再操作', 'desktop.main.blocker.taskNeedsRecovery'],
  ['有任务仍在运行，请先等待完成或停止任务后再操作', 'desktop.main.blocker.taskRunning'],
  ['工作环境正在更新，请稍后再试', 'desktop.main.blocker.workspaceUpdating'],
  ['用户资料包仍在导入', 'desktop.main.blocker.profileImportRunning'],
  ['用户资料包仍在导出', 'desktop.main.blocker.profileExportRunning'],
])

function localizeTransitionBlocker(message) {
  if (!message) return null
  const messageKey = knownTransitionBlockers.get(message)
  return messageKey ? mainT(messageKey) : message
}

async function localProfileSummaries() {
  await getActiveProfileContext()
  const snapshot = profileRegistry.snapshot()
  const trashRoot = profileLifecycleCoordinator().trashRoot
  return Promise.all(snapshot.profiles.map(async profile => {
    const context = profileRegistry.context(profile.id)
    const root = profile.state === 'trashed' ? join(trashRoot, profile.id) : context.storage.profileRoot
    const conversationCount = await countVisibleProfileConversations(root)
    const conversations = await listVisibleProfileConversations(root)
    let workspaces = []
    try {
      const bindings = JSON.parse(await readFile(join(root, 'workspaces', 'bindings.json'), 'utf8'))
      workspaces = Array.isArray(bindings.workspaces) ? bindings.workspaces : []
    } catch {}
    const workspaceCounts = countVisibleProfileWorkspaces(workspaces, [unscopedWorkspacePath()])
    const visibleWorkspaces = filterVisibleProfileWorkspaces(workspaces, [unscopedWorkspacePath()])
    const resolveConversationWorkspaceId = conversation => {
      if (conversation.workspaceId) return conversation.workspaceId
      if (typeof conversation.workspacePath !== 'string') return undefined
      if (conversation.workspacePath.startsWith('fluxagent-unbound:')) return conversation.workspacePath.slice('fluxagent-unbound:'.length)
      return visibleWorkspaces.find(workspace => workspace.localPath && resolve(workspace.localPath) === resolve(conversation.workspacePath))?.id
    }
    const storage = await summarizeProfileDirectory(root)
    const device = profile.state === 'trashed' ? { bytes: 0, files: 0 } : await summarizeProfileDirectory(context.storage.deviceBoundRoot)
    return {
      id: profile.id,
      displayName: profile.displayName,
      avatar: profile.avatar,
      state: profile.state,
      active: profile.id === snapshot.activeProfileId,
      createdAt: profile.createdAt,
      updatedAt: profile.updatedAt,
      lastActivatedAt: profile.lastActivatedAt,
      imported: Boolean(profile.importedFrom),
      locked: profile.lock.kind !== 'none',
      conversationCount,
      boundWorkspaceCount: workspaceCounts.bound,
      unboundWorkspaceCount: workspaceCounts.unbound,
      workspaces: visibleWorkspaces
        .slice()
        .sort((left, right) => Number(right.updatedAt || 0) - Number(left.updatedAt || 0) || String(left.displayName || '').localeCompare(String(right.displayName || '')))
        .map(workspace => ({
          id: String(workspace.id || ''),
          displayName: String(workspace.displayName || workspace.sourceHint?.folderName || mainT('desktop.main.workspaceUnnamed')),
          state: workspace.state,
          locationName: workspace.localPath ? basename(workspace.localPath) : workspace.sourceHint?.folderName,
          conversationCount: conversations.filter(conversation => resolveConversationWorkspaceId(conversation) === workspace.id).length,
          updatedAt: typeof workspace.updatedAt === 'number' ? workspace.updatedAt : undefined,
        })),
      recentConversations: conversations.slice(0, 5).map(conversation => {
        const workspaceId = resolveConversationWorkspaceId(conversation)
        return {
          id: conversation.id,
          title: conversation.title,
          updatedAt: conversation.updatedAt,
          turnCount: conversation.turnCount,
          status: conversation.status,
          workspaceId,
          workspaceName: visibleWorkspaces.find(workspace => workspace.id === workspaceId)?.displayName,
        }
      }),
      storageBytes: storage.bytes,
      deviceStateCount: device.files,
    }
  }))
}

function recordDesktopUserActivity(event) {
  if (event.type !== 'conversation-event' || event.event.provenance !== 'live') return
  if (event.event.type !== 'usage.updated' && !(event.event.type === 'runtime.event' && event.event.payload.kind === 'subagent:progress')) return
  void getDesktopUserActivityStore().then(store => store.record(event)).catch(error => {
    console.error('Unable to record personal token activity:', error)
  })
}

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
          productModels: edition.accountEnabled ? await getDesktopProductModels() : undefined,
          registerSystemPlugins,
          registerWorkspaceManagement,
          profileStorage: profileContext.storage,
          onUsageEvent: edition.accountEnabled ? recordDesktopUserActivity : undefined,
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
          await remoteHostManager?.attachRuntime(host).catch(error => {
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
  const result = await dialog.showOpenDialog(mainWindow, {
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
    await remoteHostManager?.detachRuntime()
    if (current) await current.destroy()
    else if (pending) await pending.catch(() => undefined)
    destroyAllConversationSystems()
  })
  runtimeHostResetPromise = reset
  return reset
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

function profileLifecycleTransitionBlocker({ ownsProfileSwitch = false } = {}) {
  if (profileSwitchInProgress && !ownsProfileSwitch) return mainT('desktop.main.blocker.profileSwitching')
  const archiveBlocker = profileArchiveService?.transitionBlocker()
  if (archiveBlocker) return localizeTransitionBlocker(archiveBlocker)
  const runtimeBlocker = runtimeHost?.transitionBlocker()
  if (runtimeBlocker) return localizeTransitionBlocker(runtimeBlocker)
  if (terminalSystem?.list().some(session => session.status !== 'exited')) return mainT('desktop.main.blocker.terminalRunning')
  if (computerLeaseOwnerId) return mainT('desktop.main.blocker.computerBusy')
  if (remoteHostManager?.status().controlSession) return mainT('desktop.main.blocker.remoteControlRunning')
  return null
}

function applyActiveProfileContext(context) {

  activeProfileContext = context
  configureActiveProfilePaths({
    configRoot: context.storage.configRoot,
    conversationsRoot: context.storage.conversationsRoot,
    userSkillsRoot: context.storage.userSkillsRoot,
    globalMcpSettingsPath: context.storage.settingsPath,
  })
  profileArchiveService = null
  profileArchiveServiceProfileId = null
  profileArchivePathTokens.clear()
  desktopHostPreferences = loadDesktopHostPreferences(join(context.storage.configRoot, 'desktop-host.json'))

}

async function desktopHostPreferencesPath() {
  return join((await getActiveProfileContext()).storage.configRoot, 'desktop-host.json')
}

async function activateLocalProfile(profileId) {
  if (profileSwitchInProgress) throw new Error(mainT('desktop.main.blocker.profileSwitching'))
  profileSwitchInProgress = true
  try {
    const previous = await getActiveProfileContext()
    const target = profileRegistry.context(requireText(profileId, 'profileId'))
    return await switchDesktopProfile({
      previous,
      target,
      transitionBlocker: () => profileLifecycleTransitionBlocker({ ownsProfileSwitch: true }),
      beforeSwitch: async () => {},
      resetRuntime: resetRuntimeHost,
      destroyTerminal: async () => {
        await terminalSystem?.destroy()
        terminalSystem = null
      },
      closeRemote: closeRemoteHostManager,
      activate: id => profileRegistry.activate(id),
      applyContext: applyActiveProfileContext,
      startRuntime: getRuntimeHost,
      startRemote: async () => { await getRemoteHostManager() },
      broadcast: snapshot => broadcastRuntimeEvent({ type: 'snapshot', snapshot }),
    })
  } finally {
    profileSwitchInProgress = false
  }
}

async function shutdownDesktopApplication() {
  await profileInitializationPromise?.catch(() => undefined)
  await shutdownDesktopResources({
    runtime: () => resetRuntimeHost(),
    activity: async () => { await Promise.all([...desktopUserActivityStores.values()].map(pending => pending.then(store => store.snapshot()))) },
    terminals: async () => { await terminalSystem?.destroy(); terminalSystem = null },
    conversations: () => destroyAllConversationSystems(),
    overlay: () => { computerActivityOverlay?.destroy(); computerActivityOverlay = null },
    remote: () => closeRemoteHostManager(),
  })
  await desktopProductModelsPromise?.then(models => models.stop())
}

async function getRemoteHostManager() {
  if (remoteHostManager) return remoteHostManager
  if (!remoteHostManagerPromise) {
    remoteHostManagerPromise = (async () => {
      const profileContext = await getActiveProfileContext()
      const manager = new DesktopRemoteHostManager({
        userDataPath: profileContext.storage.deviceBoundRoot,
        displayName: `FluxAgent · ${hostname()}`,
        port: process.env.FLUXAGENT_REMOTE_PORT,
        publicEndpoint: process.env.FLUXAGENT_REMOTE_PUBLIC_ENDPOINT,
        clientUrl: process.env.FLUXAGENT_REMOTE_CLIENT_URL,
        mobileWebRoot: remoteMobileRoot,
      })
      await manager.initialize()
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

function assertRuntimeResetAllowed() {
  if (!runtimeHost) return
  const blocker = localizeTransitionBlocker(runtimeHost.transitionBlocker())
  if (blocker) throw new Error(blocker)
}

function requireText(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(mainT('desktop.main.error.requiredText'))
  return value.trim()
}

function requireTextArray(value, name, max = 200) {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) throw new Error(mainT('desktop.main.error.requiredList', { max }))
  return value.map((item, index) => requireText(item, `${name}[${index}]`))
}

function normalizeCapabilities(value) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.items)) return undefined
  const items = []
  const seen = new Set()
  for (const item of value.items.slice(0, 16)) {
    if (!item || typeof item !== 'object' || !['skill', 'mcp'].includes(item.type)) continue
    const id = typeof item.id === 'string' ? item.id.trim().slice(0, 160) : ''
    const name = typeof item.name === 'string' ? item.name.trim().slice(0, 160) : ''
    const key = `${item.type}:${id}`
    if (!id || !name || seen.has(key)) continue
    seen.add(key)
    items.push({ type: item.type, id, name })
  }
  return items.length > 0 ? { items } : undefined
}

function createWindow() {
  destroyAllConversationSystems()
  computerActivityOverlay?.destroy()
  mainWindow = new BrowserWindow({
    show: false,
    width: 1480,
    height: 940,
    minWidth: 1120,
    minHeight: 720,
    title: edition.productName,
    icon: productIconPath,
    backgroundColor: desktopWindowBackground(nativeTheme.shouldUseDarkColors ? 'dark' : 'light'),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: process.platform === 'darwin' ? { x: 18, y: 18 } : undefined,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: !hiddenQaWindow,
      offscreen: hiddenQaWindow && process.platform !== 'darwin',
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      preload: join(desktopDirectory, 'preload.cjs'),
      additionalArguments: [`--fluxagent-desktop-edition=${edition.id}`],
    },
  })
  mainWindow.on('page-title-updated', event => event.preventDefault())
  mainWindow.once('ready-to-show', () => {
    if (!hiddenQaWindow && mainWindow && !mainWindow.isDestroyed()) mainWindow.show()
  })
  const workbenchWindow = mainWindow

  if (devUrl) {
    mainWindow.loadURL(devUrl)
  } else {
    mainWindow.loadURL(pathToFileURL(rendererEntryPath).href)
  }
  computerActivityOverlay = new ComputerActivityOverlay(mainWindow)
  const guardWorkbenchNavigation = (event, url) => {
    if (isTrustedWorkbenchUrl(url)) return
    event.preventDefault()
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
  }
  mainWindow.webContents.on('will-frame-navigate', guardVisualizationNavigation)
  mainWindow.webContents.on('will-navigate', guardWorkbenchNavigation)
  mainWindow.webContents.on('will-redirect', guardWorkbenchNavigation)
  mainWindow.webContents.on('will-attach-webview', event => event.preventDefault())
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.session.setPermissionCheckHandler(() => false)
  mainWindow.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
  mainWindow.on('focus', () => {
    if (process.platform !== 'darwin') mainWindow?.flashFrame(false)
    void computerSystem?.refresh().catch(error => console.error('Failed to refresh Computer permissions:', error))
    syncComputerActivityOverlay()
  })
  mainWindow.on('blur', () => {
    syncComputerActivityOverlay()
  })
  mainWindow.on('close', event => {
    if (shutdownComplete || effectiveCloseWindowBehavior(desktopHostPreferences) === 'quit') return
    event.preventDefault()
    workbenchWindow.hide()
  })
  mainWindow.on('closed', () => {
    if (mainWindow !== workbenchWindow) return
    const closingTerminal = terminalSystem
    void closingTerminal?.destroy().then(() => {
      if (terminalSystem === closingTerminal) terminalSystem = null
    }).catch(error => console.error('Terminal shutdown incomplete:', error))
    destroyAllConversationSystems()
    computerActivityOverlay?.destroy()
    computerActivityOverlay = null
    mainWindow = null
  })
  runtimeHost?.setSystemPluginRegistrar(registerSystemPlugins)
}

function requireBrowserSystem() {
  if (!browserSystem) throw new Error(mainT('desktop.main.error.browserNotReady'))
  return browserSystem
}

function requireComputerSystem() {
  if (!computerSystem) throw new Error('Computer system is not ready')
  return computerSystem
}

function requireTerminalSystem() {
  if (!terminalSystem) terminalSystem = new DesktopTerminalSystem(broadcastTerminalEvent)
  return terminalSystem
}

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
  if (kind === 'screen-recording') return app.isPackaged ? 'FluxAgent' : 'Electron'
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

ipcMain.handle('desktop:child-session-read', async (_event, conversationId, agentId, cursor) =>
  (await getRuntimeHost()).readChildSession(requireText(conversationId, 'conversationId'), requireText(agentId, 'agentId'), Number.isFinite(cursor) ? cursor : 0))
ipcMain.handle('desktop:child-session-control', async (_event, input) => {
  if (!input || !['message', 'followup', 'interrupt', 'close', 'respond'].includes(input.action)) throw new Error('Invalid child session action')
  return (await getRuntimeHost()).controlChildSession({
    conversationId: requireText(input.conversationId, 'conversationId'), agentId: requireText(input.agentId, 'agentId'), action: input.action,
    message: typeof input.message === 'string' ? input.message.slice(0, 20000) : undefined,
    requestId: typeof input.requestId === 'string' ? input.requestId : undefined,
  })
})

ipcMain.handle('desktop:get-snapshot', async () => (await getRuntimeHost()).getSnapshot())
ipcMain.handle('desktop:profiles-list', async () => {
  requireProfileFeature('profileCenterV2')
  return {
    activeProfileId: (await getActiveProfileContext()).profile.id,
    profiles: await localProfileSummaries(),
    transitionBlocker: profileLifecycleTransitionBlocker(),
  }
})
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
    const selected = await dialog.showOpenDialog(mainWindow, {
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
// Keep the native window background aligned with the rendered workbench and welcome page.
ipcMain.handle('desktop:window-theme', (_event, theme) => {
  if (mainWindow && !mainWindow.isDestroyed() && ['light', 'dark'].includes(theme)) mainWindow.setBackgroundColor(desktopWindowBackground(theme))
})
ipcMain.handle('desktop:profile-create', async (_event, input) => {
  requireProfileFeature('profileCenterV2')
  const source = await getActiveProfileContext()
  const avatarColor = typeof input?.avatar?.value === 'string' && /^#[0-9a-f]{6}$/iu.test(input.avatar.value)
    ? input.avatar.value
    : undefined
  const created = profileRegistry.create({
    displayName: requireText(input?.displayName, 'displayName'),
    avatar: avatarColor ? { kind: 'color', value: avatarColor } : undefined,
  })
  try {
    if (input?.copyCurrentSettings === true) await copyNonSecretProfileSettings(source, created)
    if (input?.switchToNew === true) {
      const activated = await activateLocalProfile(created.profile.id)
      return { profile: activated.profile, snapshot: activated.snapshot, profiles: await localProfileSummaries() }
    }
    return { profile: created.profile, profiles: await localProfileSummaries() }
  } catch (error) {
    if (profileRegistry.snapshot().activeProfileId !== created.profile.id) {
      try { profileLifecycleCoordinator().trash(created.profile.id) } catch {}
    }
    throw error
  }
})
ipcMain.handle('desktop:profile-rename', async (_event, profileId, displayName) => {
  requireProfileFeature('profileCenterV2')
  await getActiveProfileContext()
  const profile = profileRegistry.rename(requireText(profileId, 'profileId'), requireText(displayName, 'displayName'))
  if (profile.id === activeProfileContext?.profile.id) activeProfileContext = profileRegistry.context(profile.id)
  return { profile, profiles: await localProfileSummaries() }
})
ipcMain.handle('desktop:profile-switch', async (_event, profileId) => {
  requireProfileFeature('profileCenterV2')
  const result = await activateLocalProfile(requireText(profileId, 'profileId'))
  return { ...result, profiles: await localProfileSummaries() }
})
ipcMain.handle('desktop:profile-trash', async (_event, profileId) => {
  requireProfileFeature('profileCenterV2')
  await getActiveProfileContext()
  const blocker = profileLifecycleTransitionBlocker()
  if (blocker) throw new Error(blocker)
  const profile = profileLifecycleCoordinator().trash(requireText(profileId, 'profileId'))
  return { profile, profiles: await localProfileSummaries() }
})
ipcMain.handle('desktop:profile-restore', async (_event, profileId) => {
  requireProfileFeature('profileCenterV2')
  await getActiveProfileContext()
  const blocker = profileLifecycleTransitionBlocker()
  if (blocker) throw new Error(blocker)
  const profile = profileLifecycleCoordinator().restore(requireText(profileId, 'profileId'))
  return { profile, profiles: await localProfileSummaries() }
})
ipcMain.handle('desktop:profile-export-options', async () => {
  requireProfileFeature('profileArchiveV2')
  const context = await getActiveProfileContext()
  return {
    profile: { id: context.profile.id, displayName: context.profile.displayName },
    components: ARCHIVE_COMPONENT_DEFINITIONS.map(component => ({ ...component })),
    format: { extension: '.fluxagent-profile', encryptedByDefault: true },
  }
})
ipcMain.handle('desktop:profile-estimate-export', async (_event, input) => {
  requireProfileFeature('profileArchiveV2')
  const context = await getActiveProfileContext()
  const components = Array.isArray(input?.components) ? input.components.filter(component => typeof component === 'string') : []
  const estimate = await (await getProfileArchiveService()).estimateExport({
    profileId: context.profile.id,
    components,
    conversationIds: Array.isArray(input?.conversationIds) ? input.conversationIds.filter(id => typeof id === 'string') : undefined,
    includeBlobs: input?.includeBlobs === true,
    encrypted: input?.encrypted === true,
  })
  const blocker = profileArchiveTransitionBlocker()
  if (blocker) estimate.blockers.push({ code: 'PROFILE_BUSY', message: blocker, action: mainT('desktop.main.action.profileOperationBlocked') })
  return estimate
})
ipcMain.handle('desktop:profile-choose-export-target', async () => {
  requireProfileFeature('profileArchiveV2')
  const context = await getActiveProfileContext()
  const safeName = context.profile.displayName.replace(/[\\/:*?"<>|]+/g, '-').slice(0, 60) || 'FluxAgent-profile'
  const qaPath = profileQaPathOverride(process.env, 'export')
  const result = qaPath ? { canceled: false, filePath: qaPath } : await dialog.showSaveDialog(mainWindow, {
    title: mainT('desktop.dialog.exportProfile'),
    defaultPath: `${safeName}-${new Date().toISOString().slice(0, 10)}.fluxagent-profile`,
    filters: [{ name: mainT('desktop.dialog.profilePackage'), extensions: ['fluxagent-profile'] }],
  })
  if (result.canceled || !result.filePath) return { canceled: true }
  const path = result.filePath.endsWith('.fluxagent-profile') ? result.filePath : `${result.filePath}.fluxagent-profile`
  return { canceled: false, displayName: basename(path), ...createProfileArchivePathToken(path, 'export') }
})
ipcMain.handle('desktop:profile-start-export', async (_event, input) => {
  requireProfileFeature('profileArchiveV2')
  const blocker = profileArchiveTransitionBlocker()
  if (blocker) throw new Error(mainT('desktop.main.error.profileExportBlocked', { blocker: `${blocker} ` }))
  const planId = requireText(input?.planId, 'planId')
  const targetPath = consumeProfileArchivePathToken(requireText(input?.pathToken, 'pathToken'), 'export')
  const password = typeof input?.password === 'string' && input.password.length > 0
    ? Buffer.from(input.password.slice(0, 1_024), 'utf8')
    : undefined
  try {
    return (await getProfileArchiveService()).startExport({ planId, targetPath, password })
  } finally {
    password?.fill(0)
  }
})
ipcMain.handle('desktop:profile-get-archive-operation', async (_event, operationId) => {
  requireProfileFeature('profileArchiveV2')
  const operation = (await getProfileArchiveService()).getOperation(requireText(operationId, 'operationId'))
  return operation.result ? { ...operation, result: { ...operation.result, path: undefined } } : operation
})
ipcMain.handle('desktop:profile-cancel-archive-operation', async (_event, operationId) => {
  requireProfileFeature('profileArchiveV2')
  return (await getProfileArchiveService()).cancelOperation(requireText(operationId, 'operationId'))
})
ipcMain.handle('desktop:profile-choose-import-source', async () => {
  requireProfileFeature('profileArchiveV2')
  await getActiveProfileContext()
  const qaPath = profileQaPathOverride(process.env, 'import')
  const result = qaPath ? { canceled: false, filePaths: [qaPath] } : await dialog.showOpenDialog(mainWindow, {
    title: mainT('desktop.dialog.importProfile'),
    properties: ['openFile'],
    filters: [{ name: mainT('desktop.dialog.profilePackage'), extensions: ['fluxagent-profile'] }],
  })
  const path = result.filePaths[0]
  if (result.canceled || !path) return { canceled: true }
  const envelope = await inspectProfileArchiveEnvelope(path)
  return { canceled: false, displayName: basename(path), encrypted: envelope.encrypted, physicalBytes: envelope.physicalBytes, ...createProfileArchivePathToken(path, 'import') }
})
ipcMain.handle('desktop:profile-inspect-import', async (_event, input) => {
  requireProfileFeature('profileArchiveV2')
  const sourcePath = resolveProfileArchivePathToken(requireText(input?.pathToken, 'pathToken'), 'import')
  const password = typeof input?.password === 'string' && input.password.length > 0
    ? Buffer.from(input.password.slice(0, 1_024), 'utf8')
    : undefined
  try {
    return await (await getProfileArchiveService()).inspectArchive(sourcePath, password)
  } finally {
    password?.fill(0)
  }
})
ipcMain.handle('desktop:profile-plan-import', async (_event, input) => {
  requireProfileFeature('profileArchiveV2')
  const token = requireText(input?.pathToken, 'pathToken')
  const sourcePath = resolveProfileArchivePathToken(token, 'import')
  const plan = (await getProfileArchiveService()).planImport(sourcePath, {
    archiveId: requireText(input?.archiveId, 'archiveId'),
    selectedComponents: Array.isArray(input?.selectedComponents)
      ? input.selectedComponents.filter(component => typeof component === 'string')
      : [],
    displayName: requireText(input?.displayName, 'displayName'),
  })
  consumeProfileArchivePathToken(token, 'import')
  const blocker = profileArchiveTransitionBlocker()
  if (blocker) plan.blockers.push({ code: 'PROFILE_BUSY', message: blocker, action: mainT('desktop.main.action.profileOperationBlocked') })
  return plan
})
ipcMain.handle('desktop:profile-start-import', async (_event, input) => {
  requireProfileFeature('profileArchiveV2')
  const blocker = profileArchiveTransitionBlocker()
  if (blocker) throw new Error(mainT('desktop.main.error.profileImportBlocked', { blocker: `${blocker} ` }))
  const password = typeof input?.password === 'string' && input.password.length > 0
    ? Buffer.from(input.password.slice(0, 1_024), 'utf8')
    : undefined
  try {
    return (await getProfileArchiveService()).startImport({
      planId: requireText(input?.planId, 'planId'),
      password,
    })
  } finally {
    password?.fill(0)
  }
})
ipcMain.handle('desktop:profile-import-rebind-state', async (_event, profileId) => {
  requireProfileFeature('profileArchiveV2')
  await getActiveProfileContext()
  const context = requireImportedProfileContext(profileId)
  const bindings = new WorkspaceBindingService(context.storage).list().workspaces
  const conversations = listImportedProfileConversations(context)
  const receiptPath = join(context.storage.profileRoot, 'import-receipt.json')
  const receipt = existsSync(receiptPath) ? JSON.parse(readFileSync(receiptPath, 'utf8')) : undefined
  return {
    profile: { id: context.profile.id, displayName: context.profile.displayName },
    workspaces: bindings.map(workspace => publicWorkspaceBinding(workspace, conversations.filter(conversation => (
      conversation.workspacePath === `fluxagent-unbound:${workspace.id}`
      || Boolean(workspace.localPath && resolve(conversation.workspacePath) === resolve(workspace.localPath))
    )).length)),
    conversations: conversations.map(conversation => ({
      id: conversation.id,
      title: conversation.title,
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
      turnCount: conversation.turnCount,
      workspaceId: conversation.workspacePath.startsWith('fluxagent-unbound:')
        ? conversation.workspacePath.slice('fluxagent-unbound:'.length)
        : bindings.find(workspace => workspace.localPath && resolve(workspace.localPath) === resolve(conversation.workspacePath))?.id,
    })),
    receipt: receipt ? {
      archiveId: receipt.archiveId,
      importedAt: receipt.importedAt,
      selectedComponents: receipt.selectedComponents,
      skippedComponents: receipt.skippedComponents,
      disabled: receipt.disabled,
      warnings: receipt.warnings,
    } : undefined,
  }
})
ipcMain.handle('desktop:profile-import-conversation', async (_event, profileId, conversationId) => {
  requireProfileFeature('profileArchiveV2')
  await getActiveProfileContext()
  const context = requireImportedProfileContext(profileId)
  const id = requireText(conversationId, 'conversationId')
  const repository = new ConversationRepositoryV2(context.storage.conversationsV2Root)
  const projection = repository.projection(id)
  const workspaceId = projection.conversation?.workspaceId
  const conversation = persistedConversationFromProjectionV2(
    projection,
    workspaceId ? `fluxagent-unbound:${workspaceId}` : unscopedWorkspacePath(),
  )
  if (!conversation) throw new Error(mainT('desktop.main.error.importedConversationMissing'))
  return conversation
})
ipcMain.handle('desktop:profile-choose-rebind-folder', async (_event, profileId, workspaceId) => {
  requireProfileFeature('profileArchiveV2')
  await getActiveProfileContext()
  const context = requireImportedProfileContext(profileId)
  const workspace = new WorkspaceBindingService(context.storage).get(requireText(workspaceId, 'workspaceId'))
  if (!workspace) throw new Error(mainT('desktop.main.error.importedWorkspaceMissing'))
  const qaPath = profileQaPathOverride(process.env, 'rebind')
  const result = qaPath ? { canceled: false, filePaths: [qaPath] } : await dialog.showOpenDialog(mainWindow, { title: mainT('desktop.dialog.chooseWorkspaceFolderFor', { name: workspace.displayName }), properties: ['openDirectory'] })
  const path = result.filePaths[0]
  if (result.canceled || !path) return { canceled: true }
  const kind = `rebind:${context.profile.id}:${workspace.id}`
  return {
    canceled: false,
    displayName: basename(path),
    mismatch: Boolean(workspace.sourceHint?.folderName && workspace.sourceHint.folderName !== basename(path)),
    ...createProfileArchivePathToken(path, kind),
  }
})
ipcMain.handle('desktop:profile-confirm-rebind', async (_event, input) => {
  requireProfileFeature('profileArchiveV2')
  await getActiveProfileContext()
  const context = requireImportedProfileContext(input?.profileId)
  const workspaceId = requireText(input?.workspaceId, 'workspaceId')
  const localPath = consumeProfileArchivePathToken(requireText(input?.pathToken, 'pathToken'), `rebind:${context.profile.id}:${workspaceId}`)
  const result = new ProfileWorkspaceRebindService(context.storage).rebind({
    workspaceId,
    localPath,
    acceptMismatch: input?.acceptMismatch === true,
  })
  return {
    ...result,
    workspace: publicWorkspaceBinding(result.workspace),
  }
})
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
ipcMain.handle('desktop:get-settings', async (_event, forceModels) => (
  (await getRuntimeHost()).getSettings(forceModels === true)
))
ipcMain.handle('desktop:preview-settings-models', async (_event, update) => (
  (await getRuntimeHost()).previewSettingsModels(update)
))
ipcMain.handle('desktop:save-settings', async (_event, update) => (
  (async () => {
    try {
      return await (await getRuntimeHost()).saveSettings(update)
    } finally {
      if (runtimeHost) reconcileConversationSystems(runtimeHost.getSnapshot())
    }
  })()
))
ipcMain.handle('desktop:get-host-preferences', async () => {
  await getActiveProfileContext()
  return desktopHostPreferences
})
ipcMain.handle('desktop:save-host-preferences', async (_event, preferences) => {
  desktopHostPreferences = saveDesktopHostPreferences(await desktopHostPreferencesPath(), preferences)
  return desktopHostPreferences
})
ipcMain.handle('desktop:list-commands', async () => (await getRuntimeHost()).listCommands())
ipcMain.handle('desktop:execute-command', async (_event, command, conversationId) => {
  const commandId = requireText(command, 'command')
  if (commandId === 'flow.export') {
    const result = await dialog.showSaveDialog({
    title: mainT('desktop.dialog.exportRecovery'),
      defaultPath: `fluxagent-recovery-${Date.now()}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    })
    if (result.canceled || !result.filePath) return { message: mainT('desktop.main.error.recoveryExportCancelled') }
    const path = (await getRuntimeHost()).exportRecoveryBundle(result.filePath)
    return { message: mainT('desktop.main.error.recoveryExported', { path }) }
  }
  const host = await getRuntimeHost()
  if (commandId === 'run.stop') {
    const stopped = await requestConversationStop(host, requireText(conversationId, 'conversationId'))
    return { message: mainT(stopped ? 'taskRun.phase.stopping' : 'command.run.stop.idle') }
  }
  return host.executeCommand(commandId)
})
ipcMain.handle('desktop:submit-prompt', async (_event, prompt, attachments, capabilities) => {
  const host = await getRuntimeHost()
  return host.submitPrompt(requireText(prompt, 'prompt'), await host.normalizeAttachments(attachments), normalizeCapabilities(capabilities))
})
ipcMain.handle('desktop:resend-from-turn', async (_event, turnId, prompt) => (
  (await getRuntimeHost()).resendFromTurn(requireText(turnId, 'turnId'), requireText(prompt, 'prompt'))
))
ipcMain.handle('desktop:record-draft', async (_event, draft) => (await getRuntimeHost()).recordDraft(draft && typeof draft === 'object' ? draft : typeof draft === 'string' ? draft : ''))
ipcMain.handle('desktop:open-external', async (_event, value) => {
  const target = requireText(value, 'url')
  const parsed = new URL(target)
  if (!['https:', 'http:', 'mailto:'].includes(parsed.protocol)) throw new Error(`Unsupported external URL protocol: ${parsed.protocol}`)
  await shell.openExternal(parsed.href)
  return true
})
ipcMain.handle('desktop:browser-get-state', async () => {
  await getRuntimeHost()
  return requireBrowserSystem().getSnapshot()
})
ipcMain.handle('desktop:browser-show', () => requireBrowserSystem().show())
ipcMain.handle('desktop:browser-hide', () => requireBrowserSystem().hide())
ipcMain.handle('desktop:browser-new-tab', async (_event, url) => requireBrowserSystem().createTab(typeof url === 'string' ? url : 'about:blank'))
ipcMain.handle('desktop:browser-activate-tab', (_event, tabId) => requireBrowserSystem().activateTab(requireText(tabId, 'tabId')))
ipcMain.handle('desktop:browser-close-tab', async (_event, tabId) => requireBrowserSystem().closeTab(typeof tabId === 'string' ? tabId : undefined))
ipcMain.handle('desktop:browser-navigate', async (_event, url, tabId) => requireBrowserSystem().navigate(requireText(url, 'url'), typeof tabId === 'string' ? tabId : undefined))
ipcMain.handle('desktop:browser-back', (_event, tabId) => requireBrowserSystem().goBack(typeof tabId === 'string' ? tabId : undefined))
ipcMain.handle('desktop:browser-forward', (_event, tabId) => requireBrowserSystem().goForward(typeof tabId === 'string' ? tabId : undefined))
ipcMain.handle('desktop:browser-reload', (_event, tabId) => requireBrowserSystem().reload(typeof tabId === 'string' ? tabId : undefined))
ipcMain.handle('desktop:browser-set-bounds', (_event, bounds) => {
  if (!bounds || typeof bounds !== 'object') throw new Error('Invalid browser bounds')
  return requireBrowserSystem().setBounds({
    x: Number(bounds.x) || 0,
    y: Number(bounds.y) || 0,
    width: Number(bounds.width) || 0,
    height: Number(bounds.height) || 0,
  })
})
async function terminalForCurrentLocation(sessionId) {
  const host = await getRuntimeHost()
  const system = requireTerminalSystem()
  const id = requireText(sessionId, 'sessionId')
  if (!system.list().some(session => session.id === id && session.workspaceId === host.activeVpsId)) {
    throw new Error(mainT('desktop.vps.terminalLocationChanged'))
  }
  return { system, id }
}

ipcMain.handle('desktop:terminal-list', async () => {
  const host = await getRuntimeHost()
  return requireTerminalSystem().list().filter(session => session.workspaceId === host.activeVpsId)
})
ipcMain.handle('desktop:terminal-create', async (_event, dimensions) => {
  const host = await getRuntimeHost()
  host.assertVpsAccess()
  const workspaceId = host.activeVpsId
  const remote = workspaceId ? host.vpsWorkspaces.terminal(workspaceId) : undefined
  return requireTerminalSystem().create({
    cwd: remote ? unscopedWorkspacePath() : host.activeWorkspacePath,
    remote,
    workspaceId,
    validate: () => {
      host.assertVpsAccess()
      if (host.activeVpsId !== workspaceId) throw new Error(mainT('desktop.vps.terminalLocationChanged'))
    },
    cols: dimensions?.cols,
    rows: dimensions?.rows,
  })
})
ipcMain.handle('desktop:terminal-read', async (_event, sessionId, sinceSeq) => {
  const { system, id } = await terminalForCurrentLocation(sessionId)
  return system.read(id, sinceSeq)
})
ipcMain.handle('desktop:terminal-write', async (_event, sessionId, data) => {
  const { system, id } = await terminalForCurrentLocation(sessionId)
  return system.write(id, typeof data === 'string' ? data : '')
})
ipcMain.handle('desktop:terminal-resize', async (_event, sessionId, cols, rows) => {
  const { system, id } = await terminalForCurrentLocation(sessionId)
  return system.resize(id, cols, rows)
})
ipcMain.handle('desktop:terminal-close', async (_event, sessionId) => {
  const { system, id } = await terminalForCurrentLocation(sessionId)
  return system.close(id)
})

async function takeComputerControl() {
  const conversationId = computerLeaseOwnerId || activeConversationId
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
  const conversationId = computerLeaseOwnerId || activeConversationId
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
ipcMain.handle('desktop:stop', async (_event, conversationId) => {
  const host = await getRuntimeHost()
  return requestConversationStop(host, requireText(conversationId, 'conversationId'))
})
ipcMain.handle('desktop:pause', async () => {
  const host = await getRuntimeHost()
  const conversationId = activeConversationId || host.getSnapshot().conversation.id
  const paused = host.pauseConversation(conversationId)
  browserSystems.get(conversationId)?.pauseForRuntime()
  computerSystems.get(conversationId)?.pauseForRuntime()
  return paused
})
ipcMain.handle('desktop:resume', async () => {
  const host = await getRuntimeHost()
  const conversationId = activeConversationId || host.getSnapshot().conversation.id
  const resumed = host.resumeConversation(conversationId)
  if (resumed) {
    browserSystems.get(conversationId)?.resumeForRuntime()
    computerSystems.get(conversationId)?.resumeForRuntime()
  }
  return resumed
})
ipcMain.handle('desktop:control-work-step', async (_event, taskId, action) => {
  const allowed = new Set(['retry', 'skip', 'cancel', 'resume'])
  if (!allowed.has(action)) throw new Error(`Unsupported work step action: ${String(action)}`)
  return (await getRuntimeHost()).controlWorkStep(requireText(taskId, 'taskId'), action)
})
ipcMain.handle('desktop:resolve-request', async (_event, requestId, response) => (
  resolveRuntimeRequest(requireText(requestId, 'requestId'), requireText(response, 'response'))
))
ipcMain.handle('desktop:new-conversation', async () => {
  return startNewConversation()
})
ipcMain.handle('desktop:new-project-conversation', async (_event, id) => {
  const host = await getRuntimeHost()
  try {
    const result = await host.newConversationInProject(requireText(id, 'projectId'))
    activateConversationSystems(result.id)
    return result
  } finally {
    reconcileConversationSystems(host.getSnapshot())
  }
})
ipcMain.handle('desktop:switch-conversation', async (_event, id) => {
  const result = await (await getRuntimeHost()).switchConversation(requireText(id, 'conversationId'), { publishSnapshot: false })
  activateConversationSystems(result.id, result.snapshot)
  return result
})
ipcMain.handle('desktop:delete-conversation', async (_event, id) => {
  const conversationId = requireText(id, 'conversationId')
  const host = await getRuntimeHost()
  const deleted = await host.deleteConversation(conversationId)
  if (deleted) destroyConversationSystems(conversationId)
  const snapshot = host.getSnapshot()
  activateConversationSystems(snapshot.conversation.id)
  return deleted
})
ipcMain.handle('desktop:rename-conversation', async (_event, id, title) => (
  (await getRuntimeHost()).renameConversation(requireText(id, 'conversationId'), requireText(title, 'title'))
))
async function localGitHost() {
  const host = await getRuntimeHost()
  if (host.activeVpsId) throw new Error(mainT('desktop.vps.gitThroughTerminal'))
  return host
}

ipcMain.handle('desktop:git-stage', async (_event, paths) => (
  (await localGitHost()).stageGit(requireTextArray(paths, 'paths'))
))
ipcMain.handle('desktop:git-unstage', async (_event, paths) => (
  (await localGitHost()).unstageGit(requireTextArray(paths, 'paths'))
))
ipcMain.handle('desktop:git-commit', async (_event, message, paths) => (
  (await localGitHost()).commitGit(requireText(message, 'message'), paths === undefined ? undefined : requireTextArray(paths, 'paths'))
))
ipcMain.handle('desktop:git-create-branch', async (_event, name, startPoint) => (
  (await localGitHost()).createGitBranch(requireText(name, 'name'), typeof startPoint === 'string' && startPoint.trim() ? startPoint.trim() : undefined)
))
ipcMain.handle('desktop:git-switch-branch', async (_event, name) => (
  (await localGitHost()).switchGitBranch(requireText(name, 'name'))
))
ipcMain.handle('desktop:git-restore', async (_event, paths, source) => (
  (await localGitHost()).restoreGit(requireTextArray(paths, 'paths'), typeof source === 'string' && source.trim() ? source.trim() : undefined)
))
ipcMain.handle('desktop:git-push', async (_event, remote, branch, setUpstream) => (
  (await localGitHost()).pushGit(
    typeof remote === 'string' && remote.trim() ? remote.trim() : undefined,
    typeof branch === 'string' && branch.trim() ? branch.trim() : undefined,
    setUpstream === true,
  )
))
ipcMain.handle('desktop:git-diff', async (_event, path, scope) => (
  (await localGitHost()).readGitDiff(
    typeof path === 'string' && path.trim() ? path.trim() : undefined,
    ['working', 'staged', 'all'].includes(scope) ? scope : 'working',
  )
))
ipcMain.handle('desktop:choose-project-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: mainT('desktop.dialog.chooseWorkspaceFolder'),
    buttonLabel: mainT('desktop.dialog.chooseFolder'),
    properties: ['openDirectory', 'createDirectory'],
  })
  if (result.canceled || !result.filePaths[0]) return null
  return resolveWorkspaceFolder(result.filePaths[0])
})
ipcMain.handle('desktop:add-project', async (_event, input) => {
  if (!input || typeof input !== 'object') throw new Error(mainT('desktop.main.error.workspaceNameAndFolderRequired'))
  const name = requireText(input.name, 'workspace name').trim()
  if (name.length > 120) throw new Error(mainT('desktop.main.error.workspaceNameTooLong'))
  const folder = await resolveWorkspaceFolder(requireText(input.path, 'workspace folder'))
  return (await getRuntimeHost()).addProject(folder.path, name)
})
ipcMain.handle('desktop:rename-project', async (_event, id, name) => (
  (await getRuntimeHost()).renameProject(requireText(id, 'workspace id'), requireText(name, 'workspace name'))
))
ipcMain.handle('desktop:remove-project', async (_event, id) => (
  (await getRuntimeHost()).removeProject(requireText(id, 'workspace id'))
))

function assertVpsToolSource(host, conversationId, signal) {
  signal?.throwIfAborted()
  if (runtimeHost !== host || host.activeConversationId !== conversationId) {
    throw new Error(mainT('desktop.vps.agentSourceChanged'))
  }
}

async function selectDesktopVpsWorkspace(host, id, options) {
  const snapshot = await host.selectVpsWorkspace(id, options)
  reconcileConversationSystems(snapshot)
  return snapshot
}

async function removeDesktopVpsWorkspace(host, id) {
  const terminals = terminalSystem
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

const workspaceTextFiles = new WorkspaceTextFiles()
ipcMain.handle('desktop:workspace-directory', async (_event, path) => {
  const host = await getRuntimeHost()
  const directory = requireText(path, 'path')
  return host.activeVpsId
    ? host.vpsWorkspaces.listFiles(host.activeVpsId, directory)
    : workspaceTextFiles.list(host.activeWorkspacePath, directory)
})
ipcMain.handle('desktop:text-file-external', async (_event, id) => {
  const host = await getRuntimeHost()
  if (host.activeVpsId) throw new Error(mainT('desktop.vps.remoteFile'))
  const path = await workspaceTextFiles.documentPath(host.activeWorkspacePath, requireText(id, 'documentId'))
  const error = await shell.openPath(path)
  if (error) throw new Error(error)
})
ipcMain.handle('desktop:text-file-reveal', async (_event, id) => {
  const host = await getRuntimeHost()
  if (host.activeVpsId) throw new Error(mainT('desktop.vps.remoteFile'))
  shell.showItemInFolder(await workspaceTextFiles.documentPath(host.activeWorkspacePath, requireText(id, 'documentId')))
})
ipcMain.handle('desktop:text-file-read', async (_event, path) => {
  const host = await getRuntimeHost()
  const file = requireText(path, 'path')
  return host.activeVpsId
    ? host.vpsWorkspaces.openDocument(host.activeVpsId, file)
    : workspaceTextFiles.read(host.activeWorkspacePath, file)
})
ipcMain.handle('desktop:text-file-save', async (_event, id, content, revision) => {
  const host = await getRuntimeHost()
  host.assertVpsAccess()
  const document = requireText(id, 'documentId')
  const expected = requireText(revision, 'revision')
  return host.activeVpsId
    ? host.vpsWorkspaces.saveDocument(host.activeVpsId, document, content, expected)
    : workspaceTextFiles.save(host.activeWorkspacePath, document, content, expected)
})
ipcMain.handle('desktop:text-file-close', (_event, id) => {
  const document = requireText(id, 'documentId')
  workspaceTextFiles.close(document)
  if (document.startsWith('vps-file-')) runtimeHost?.vpsWorkspaces?.closeDocument(document)
})
ipcMain.handle('desktop:preview-artifact', async (_event, id, purpose) => (
  (await getRuntimeHost()).previewArtifact(requireText(id, 'artifactId'), purpose === 'thumbnail' ? 'thumbnail' : 'full')
))
ipcMain.handle('desktop:preview-image-attachment', async (_event, filePath, purpose) => (
  (await getRuntimeHost()).previewImageAttachment(requireText(filePath, 'attachmentPath'), purpose === 'thumbnail' ? 'thumbnail' : 'full')
))
ipcMain.handle('desktop:open-artifact', async (_event, id) => {
  const artifact = (await getRuntimeHost()).getArtifact(requireText(id, 'artifactId'))
  if (!artifact?.available) throw new Error('Artifact is unavailable')
  const error = await shell.openPath(artifact.path)
  if (error) throw new Error(error)
  return true
})
ipcMain.handle('desktop:reveal-artifact', async (_event, id) => {
  const artifact = (await getRuntimeHost()).getArtifact(requireText(id, 'artifactId'))
  if (!artifact?.available) throw new Error('Artifact is unavailable')
  shell.showItemInFolder(artifact.path)
  return true
})
ipcMain.handle('desktop:export-artifact', async (_event, id) => {
  const artifact = (await getRuntimeHost()).getArtifact(requireText(id, 'artifactId'))
  if (!artifact?.available) throw new Error('Artifact is unavailable')
  const result = await dialog.showSaveDialog(mainWindow, { title: mainT('desktop.dialog.exportArtifact'), defaultPath: basename(artifact.path) })
  if (result.canceled || !result.filePath) return null
  await copyFile(artifact.path, result.filePath)
  return result.filePath
})
ipcMain.handle('desktop:export-image-attachment', async (_event, filePath) => {
  const attachment = await (await getRuntimeHost()).resolveImageAttachment(requireText(filePath, 'attachmentPath'))
  const result = await dialog.showSaveDialog(mainWindow, { title: mainT('desktop.dialog.exportImage'), defaultPath: attachment.filename })
  if (result.canceled || !result.filePath) return null
  await copyFile(attachment.path, result.filePath)
  return result.filePath
})
ipcMain.handle('desktop:remove-artifact', async (_event, id) => (
  (await getRuntimeHost()).removeArtifact(requireText(id, 'artifactId'))
))
ipcMain.handle('desktop:list-plugins', async () => (await getRuntimeHost()).listPlugins())
ipcMain.handle('desktop:retry-persistence', async () => (await getRuntimeHost()).retryPersistence())
ipcMain.handle('desktop:export-recovery', async () => {
  const result = await dialog.showSaveDialog({
    title: mainT('desktop.dialog.exportRecovery'),
    defaultPath: `fluxagent-recovery-${Date.now()}.json`,
    filters: [{ name: 'JSON', extensions: ['json'] }],
  })
  if (result.canceled || !result.filePath) return null
  return (await getRuntimeHost()).exportRecoveryBundle(result.filePath)
})
ipcMain.handle('desktop:list-work-packs', async () => (await getRuntimeHost()).listWorkPacks())
ipcMain.handle('desktop:refresh-work-packs', async () => (await getRuntimeHost()).refreshWorkPacks())
ipcMain.handle('desktop:install-local-plugin', async () => {
  const selection = await dialog.showOpenDialog(mainWindow, {
    title: mainT('desktop.dialog.choosePluginFolder'),
    properties: ['openDirectory'],
  })
  if (selection.canceled || !selection.filePaths[0]) return null
  const host = await getRuntimeHost()
  const inspected = await host.inspectPlugin(selection.filePaths[0])
  const permissions = inspected.manifest.permissions || []
  const confirmation = await dialog.showMessageBox(mainWindow, {
    type: inspected.manifest.main || permissions.length ? 'warning' : 'info',
    title: mainT('desktop.dialog.installPlugin', { name: inspected.manifest.name }),
    message: inspected.manifest.main ? mainT('desktop.plugin.codeSandboxed') : mainT('desktop.plugin.declarative'),
    detail: [
      mainT('desktop.plugin.publisher', { value: inspected.manifest.author.name }),
      mainT('desktop.plugin.version', { value: inspected.manifest.version }),
      mainT('desktop.plugin.source', { value: inspected.path }),
      permissions.length ? mainT('desktop.plugin.requestedPermissions', { permissions: permissions.join('\n') }) : mainT('desktop.plugin.noExtraPermissions'),
    ].join('\n\n'),
    buttons: [mainT('common.cancel'), permissions.length ? mainT('desktop.plugin.installAndAuthorize') : mainT('desktop.plugin.install')],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  })
  if (confirmation.response !== 1) return null
  return host.installLocalPlugin(inspected.path, permissions)
})
ipcMain.handle('desktop:set-work-pack-enabled', async (_event, workPackId, enabled) => (
  (await getRuntimeHost()).setWorkPackEnabled(requireText(workPackId, 'workPackId'), enabled === true)
))
ipcMain.handle('desktop:uninstall-work-pack', async (_event, workPackId) => (
  (await getRuntimeHost()).uninstallWorkPack(requireText(workPackId, 'workPackId'))
))
ipcMain.handle('desktop:reconnect-mcp', async (_event, name) => (
  (await getRuntimeHost()).reconnectMcp(requireText(name, 'serverName'))
))
ipcMain.handle('desktop:trust-project-mcp', async (_event, digest) => (
  (await getRuntimeHost()).trustProjectMcp(requireText(digest, 'digest'))
))
ipcMain.handle('desktop:acknowledge-notification', async (_event, id) => (
  (await getRuntimeHost()).acknowledgeNotification(requireText(id, 'notificationId'))
))
ipcMain.handle('desktop:list-memories', async (_event, filters, forceReload) => (
  (await getRuntimeHost()).listMemories(filters && typeof filters === 'object' ? filters : undefined, forceReload === true)
))
ipcMain.handle('desktop:remember-memory', async (_event, input) => {
  if (!input || typeof input !== 'object') throw new Error('memory input must be an object')
  return (await getRuntimeHost()).rememberMemory({ ...input, text: requireText(input.text, 'memory text') })
})
ipcMain.handle('desktop:update-memory', async (_event, id, update) => {
  if (!update || typeof update !== 'object') throw new Error('memory update must be an object')
  return (await getRuntimeHost()).updateMemory(requireText(id, 'memory id'), update)
})
ipcMain.handle('desktop:forget-memory', async (_event, id, reason) => (
  (await getRuntimeHost()).forgetMemory(requireText(id, 'memory id'), typeof reason === 'string' ? reason.slice(0, 240) : undefined)
))
ipcMain.handle('desktop:choose-files', async () => {
  const result = await dialog.showOpenDialog({
    title: mainT('desktop.dialog.addFiles'),
    properties: ['openFile', 'multiSelections'],
  })
  if (result.canceled) return []
  return (await getRuntimeHost()).importFiles(result.filePaths)
})
ipcMain.handle('desktop:import-files', async (_event, paths) => {
  if (!Array.isArray(paths)) return []
  return (await getRuntimeHost()).importFiles(paths.filter(path => typeof path === 'string'))
})
ipcMain.handle('desktop:import-clipboard-image', async (_event, base64, mime, filename) => (
  (await getRuntimeHost()).importClipboardImage(
    requireText(base64, 'imageData'),
    requireText(mime, 'mime'),
    typeof filename === 'string' && filename ? filename : 'clipboard.png',
  )
))
ipcMain.handle('desktop:choose-workspace', async () => {
  return chooseWorkspace()
})

function installProductMenu() {
  const template = [
    ...(process.platform === 'darwin' ? [{
      label: 'FluxAgent',
      submenu: [
        { role: 'about', label: mainT('desktop.menu.about') },
        { type: 'separator' },
        { role: 'services', label: mainT('desktop.menu.services') },
        { type: 'separator' },
        { role: 'hide', label: mainT('desktop.menu.hide') },
        { role: 'hideOthers', label: mainT('desktop.menu.hideOthers') },
        { role: 'unhide', label: mainT('desktop.menu.showAll') },
        { type: 'separator' },
        { role: 'quit', label: mainT('desktop.menu.quit') },
      ],
    }] : []),
    {
      label: mainT('desktop.menu.file'),
      submenu: [
        { label: mainT('desktop.menu.newConversation'), accelerator: 'CmdOrCtrl+N', click: () => void startNewConversation() },
        { label: mainT('desktop.menu.openFolder'), accelerator: 'CmdOrCtrl+O', click: () => void chooseWorkspace() },
        { type: 'separator' },
        { role: 'close', label: mainT('desktop.menu.closeWindow'), accelerator: 'CmdOrCtrl+W' },
      ],
    },
    { label: mainT('desktop.menu.edit'), submenu: [{ role: 'undo', label: mainT('desktop.menu.undo') }, { role: 'redo', label: mainT('desktop.menu.redo') }, { type: 'separator' }, { role: 'cut', label: mainT('desktop.menu.cut') }, { role: 'copy', label: mainT('common.copy') }, { role: 'paste', label: mainT('desktop.menu.paste') }, { role: 'selectAll', label: mainT('desktop.menu.selectAll') }] },
    { label: mainT('desktop.menu.view'), submenu: [{ role: 'reload', label: mainT('desktop.menu.reload') }, { role: 'togglefullscreen', label: mainT('desktop.menu.fullScreen') }] },
    { label: mainT('desktop.menu.window'), submenu: [{ role: 'minimize', label: mainT('desktop.menu.minimize') }, { role: 'zoom', label: mainT('desktop.menu.zoom') }, ...(process.platform === 'darwin' ? [{ type: 'separator' }, { role: 'front', label: mainT('desktop.menu.bringAllForward') }] : [])] },
    { label: mainT('desktop.menu.help'), submenu: [{ label: mainT('desktop.menu.officialSite'), click: () => void shell.openExternal('https://turbofluxai.com') }] },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function applyProductDockIcon() {
  if (process.platform !== 'darwin') return
  if (hiddenQaWindow) {
    app.dock.hide()
    return
  }
  if (!app.isPackaged) app.dock.setIcon(productIconPath)
  void app.dock.show()
}

if (ownsSingleInstanceLock) app.on('second-instance', () => {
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
  app.setAboutPanelOptions({ applicationName: 'FluxAgent', applicationVersion: app.getVersion(), copyright: 'FluxAgent' })
  installProductMenu()
  applyProductDockIcon()
  createWindow()
  app.on('activate', () => {
    applyProductDockIcon()
    void revealWorkbenchWindow()
  })
  try {
    await getActiveProfileContext()
    if (app.isPackaged && !shutdownPromise) await getRemoteHostManager()
  } catch (error) {
    console.error('Failed to initialize desktop profile:', error)
  }
})

app.on('window-all-closed', () => {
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
