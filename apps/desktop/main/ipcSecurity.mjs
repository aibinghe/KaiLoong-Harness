import { fileURLToPath } from 'node:url'

export function createIpcSecurity({
  electronIpcMain,
  devUrl,
  rendererEntryPath,
  getMainWindow,
  getComputerActivityOverlay,
  onSetInterfaceLocale,
  handleComputerOverlayAction,
  mainT,
}) {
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
    const mainWindow = getMainWindow()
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
    return onSetInterfaceLocale(locale)
  })

  electronIpcMain.handle('desktop:computer-overlay-action', async (event, action, payload) => {
    const computerActivityOverlay = getComputerActivityOverlay()
    if (!computerActivityOverlay?.ownsWebContents(event.sender)) {
      throw new Error('Rejected Computer overlay action from an untrusted window')
    }
    return handleComputerOverlayAction(action, payload)
  })

  function requireText(value, _name) {
    if (typeof value !== 'string' || !value.trim()) throw new Error(mainT('desktop.main.error.requiredText'))
    return value.trim()
  }

  function requireTextArray(value, name, max = 200) {
    if (!Array.isArray(value) || value.length === 0 || value.length > max) {
      throw new Error(mainT('desktop.main.error.requiredList', { max }))
    }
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

  return {
    ipcMain,
    isTrustedWorkbenchUrl,
    assertTrustedIpcSender,
    requireText,
    requireTextArray,
    normalizeCapabilities,
  }
}
