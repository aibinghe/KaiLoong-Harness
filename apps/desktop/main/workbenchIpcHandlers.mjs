import { dialog, shell } from 'electron'
import { copyFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { DesktopTerminalSystem } from '../terminal/terminalSystem.ts'
import { resolveWorkspaceFolder } from '../workspaceFolders.ts'
import { WorkspaceTextFiles } from '../workspaceTextFiles.ts'

export function registerWorkbenchIpcHandlers({
  ipcMain,
  mainT,
  requireText,
  requireTextArray,
  normalizeCapabilities,
  unscopedWorkspacePath,
  getMainWindow,
  getRuntimeHost,
  getRuntimeHostInstance,
  startNewConversation,
  chooseWorkspace,
  browserSystems,
  computerSystems,
  getActiveConversationId,
  requireBrowserSystem,
  broadcastTerminalEvent,
  requestConversationStop,
  resolveRuntimeRequest,
  activateConversationSystems,
  destroyConversationSystems,
  reconcileConversationSystems,
}) {
  let terminalSystem = null
  const workspaceTextFiles = new WorkspaceTextFiles()

  function requireTerminalSystem() {
    if (!terminalSystem) terminalSystem = new DesktopTerminalSystem(broadcastTerminalEvent)
    return terminalSystem
  }

  async function terminalForCurrentLocation(sessionId) {
    const host = await getRuntimeHost()
    const system = requireTerminalSystem()
    const id = requireText(sessionId, 'sessionId')
    if (!system.list().some(session => session.id === id && session.workspaceId === host.activeVpsId)) {
      throw new Error(mainT('desktop.vps.terminalLocationChanged'))
    }
    return { system, id }
  }

  async function localGitHost() {
    const host = await getRuntimeHost()
    if (host.activeVpsId) throw new Error(mainT('desktop.vps.gitThroughTerminal'))
    return host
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
        const runtimeHost = getRuntimeHostInstance()
        if (runtimeHost) reconcileConversationSystems(runtimeHost.getSnapshot())
      }
    })()
  ))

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
  ipcMain.handle('desktop:resend-from-turn', async (_event, turnId, prompt, options) => (
    (await getRuntimeHost()).resendFromTurn(
      requireText(turnId, 'turnId'),
      requireText(prompt, 'prompt'),
      options && typeof options === 'object' ? { rewindFiles: options.rewindFiles === true } : undefined,
    )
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

  ipcMain.handle('desktop:stop', async (_event, conversationId) => {
    const host = await getRuntimeHost()
    return requestConversationStop(host, requireText(conversationId, 'conversationId'))
  })
  ipcMain.handle('desktop:pause', async () => {
    const host = await getRuntimeHost()
    const activeConversationId = getActiveConversationId()
    const conversationId = activeConversationId || host.getSnapshot().conversation.id
    const paused = host.pauseConversation(conversationId)
    browserSystems.get(conversationId)?.pauseForRuntime()
    computerSystems.get(conversationId)?.pauseForRuntime()
    return paused
  })
  ipcMain.handle('desktop:resume', async () => {
    const host = await getRuntimeHost()
    const activeConversationId = getActiveConversationId()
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

  ipcMain.handle('desktop:new-conversation', async () => startNewConversation())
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
    const result = await dialog.showOpenDialog(getMainWindow(), {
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
    if (document.startsWith('vps-file-')) getRuntimeHostInstance()?.vpsWorkspaces?.closeDocument(document)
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
    const result = await dialog.showSaveDialog(getMainWindow(), { title: mainT('desktop.dialog.exportArtifact'), defaultPath: basename(artifact.path) })
    if (result.canceled || !result.filePath) return null
    await copyFile(artifact.path, result.filePath)
    return result.filePath
  })
  ipcMain.handle('desktop:export-image-attachment', async (_event, filePath) => {
    const attachment = await (await getRuntimeHost()).resolveImageAttachment(requireText(filePath, 'attachmentPath'))
    const result = await dialog.showSaveDialog(getMainWindow(), { title: mainT('desktop.dialog.exportImage'), defaultPath: attachment.filename })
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
    const mainWindow = getMainWindow()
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
  ipcMain.handle('desktop:choose-workspace', async () => chooseWorkspace())

  return {
    getTerminalSystem: () => terminalSystem,
    clearTerminalSystemIfCurrent: candidate => {
      if (terminalSystem === candidate) terminalSystem = null
    },
    destroyTerminalSystem: async () => {
      await terminalSystem?.destroy()
      terminalSystem = null
    },
  }
}
