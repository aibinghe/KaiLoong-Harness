import { BrowserWindow, Menu, nativeTheme, Notification, shell } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ComputerActivityOverlay } from '../computer/computerActivityOverlay.ts'
import { effectiveCloseWindowBehavior } from '../desktopHostPreferences.ts'
import { guardVisualizationNavigation } from '../visualizationProtocol.mjs'

export const desktopWindowBackground = theme => theme === 'dark' ? '#17181c' : '#f4f5f7'

export function createWindowAndMenu({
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
  getDesktopHostPreferences,
  isShutdownComplete,
  getRuntimeHostInstance,
  getComputerSystem,
  getTerminalSystem,
  clearTerminalSystemIfCurrent,
  destroyAllConversationSystems,
  syncComputerActivityOverlay,
  registerSystemPlugins,
  startNewConversation,
  chooseWorkspace,
}) {
  let mainWindow = null
  let computerActivityOverlay = null

  function systemNotificationsAvailable() {
    return !hiddenQaWindow && Notification.isSupported()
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
      const computerSystem = getComputerSystem()
      void computerSystem?.refresh().catch(error => console.error('Failed to refresh Computer permissions:', error))
      syncComputerActivityOverlay()
    })
    mainWindow.on('blur', () => {
      syncComputerActivityOverlay()
    })
    mainWindow.on('close', event => {
      const desktopHostPreferences = getDesktopHostPreferences()
      if (isShutdownComplete() || effectiveCloseWindowBehavior(desktopHostPreferences) === 'quit') return
      event.preventDefault()
      workbenchWindow.hide()
    })
    mainWindow.on('closed', () => {
      if (mainWindow !== workbenchWindow) return
      const closingTerminal = getTerminalSystem()
      void closingTerminal?.destroy().then(() => {
        clearTerminalSystemIfCurrent(closingTerminal)
      }).catch(error => console.error('Terminal shutdown incomplete:', error))
      destroyAllConversationSystems()
      computerActivityOverlay?.destroy()
      computerActivityOverlay = null
      mainWindow = null
    })
    getRuntimeHostInstance()?.setSystemPluginRegistrar(registerSystemPlugins)
  }

  // Keep the native window background aligned with the rendered workbench and welcome page.
  ipcMain.handle('desktop:window-theme', (_event, theme) => {
    if (mainWindow && !mainWindow.isDestroyed() && ['light', 'dark'].includes(theme)) {
      mainWindow.setBackgroundColor(desktopWindowBackground(theme))
    }
  })

  function installProductMenu() {
    const template = [
      ...(process.platform === 'darwin' ? [{
        label: 'KaiLoong Harness',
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

  return {
    getMainWindow: () => mainWindow,
    getComputerActivityOverlay: () => computerActivityOverlay,
    destroyOverlay() {
      computerActivityOverlay?.destroy()
      computerActivityOverlay = null
    },
    systemNotificationsAvailable,
    requestBackgroundAttention,
    revealWorkbenchWindow,
    createWindow,
    installProductMenu,
    applyProductDockIcon,
  }
}
