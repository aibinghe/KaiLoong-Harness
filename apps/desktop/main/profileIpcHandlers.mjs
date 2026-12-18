import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { readModelConfiguration } from '@kailoongos/platform/modelConfigurationStorage'
import {
  ARCHIVE_COMPONENT_DEFINITIONS,
  configureActiveProfilePaths,
  ConversationRepositoryV2,
  copyNonSecretProfileSettings,
  inspectProfileArchiveEnvelope,
  InstallationProfileRegistry,
  persistedConversationFromProjectionV2,
  ProfileArchiveApplicationService,
  ProfileArchiveImporter,
  ProfileExportPlanner,
  ProfileLifecycleCoordinator,
  ProfileWorkspaceRebindService,
  WorkspaceBindingService,
} from '@fluxagent/workbench'
import { loadDesktopHostPreferences, saveDesktopHostPreferences } from '../desktopHostPreferences.ts'
import { profileQaPathOverride } from '../profileQaPathOverrides.ts'
import {
  countVisibleProfileConversations,
  countVisibleProfileWorkspaces,
  filterVisibleProfileWorkspaces,
  listVisibleProfileConversations,
  summarizeProfileDirectory,
} from '../profileSummary.ts'
import { switchDesktopProfile } from '../profileSwitchCoordinator.ts'

export const knownTransitionBlockers = new Map([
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

export function createProfileSwitchEntrypoints({
  mainT,
  requireText,
  getProfileArchiveServiceInstance,
  getRuntimeHostInstance,
  getTerminalSystem,
  destroyTerminalSystem,
  getComputerLeaseOwnerId,
  getRemoteHostManagerInstance,
  getActiveProfileContext,
  getProfileRegistry,
  resetRuntimeHost,
  closeRemoteHostManager,
  applyActiveProfileContext,
  getRuntimeHost,
  getRemoteHostManager,
  broadcastRuntimeEvent,
}) {
  let profileSwitchInProgress = false

  function localizeTransitionBlocker(message) {
    if (!message) return null
    const messageKey = knownTransitionBlockers.get(message)
    return messageKey ? mainT(messageKey) : message
  }

  function profileLifecycleTransitionBlocker({ ownsProfileSwitch = false } = {}) {
    if (profileSwitchInProgress && !ownsProfileSwitch) return mainT('desktop.main.blocker.profileSwitching')
    const archiveBlocker = getProfileArchiveServiceInstance()?.transitionBlocker()
    if (archiveBlocker) return localizeTransitionBlocker(archiveBlocker)
    const runtimeHost = getRuntimeHostInstance()
    const runtimeBlocker = runtimeHost?.transitionBlocker()
    if (runtimeBlocker) return localizeTransitionBlocker(runtimeBlocker)
    if (getTerminalSystem()?.list().some(session => session.status !== 'exited')) return mainT('desktop.main.blocker.terminalRunning')
    const computerLeaseOwnerId = getComputerLeaseOwnerId()
    if (computerLeaseOwnerId) return mainT('desktop.main.blocker.computerBusy')
    if (getRemoteHostManagerInstance()?.status().controlSession) return mainT('desktop.main.blocker.remoteControlRunning')
    return null
  }

  async function activateLocalProfile(profileId) {
    if (profileSwitchInProgress) throw new Error(mainT('desktop.main.blocker.profileSwitching'))
    profileSwitchInProgress = true
    try {
      const previous = await getActiveProfileContext()
      const profileRegistry = getProfileRegistry()
      const target = profileRegistry.context(requireText(profileId, 'profileId'))
      return await switchDesktopProfile({
        previous,
        target,
        transitionBlocker: () => profileLifecycleTransitionBlocker({ ownsProfileSwitch: true }),
        beforeSwitch: async () => {},
        resetRuntime: resetRuntimeHost,
        destroyTerminal: destroyTerminalSystem,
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

  return {
    isProfileSwitchInProgress: () => profileSwitchInProgress,
    localizeTransitionBlocker,
    profileLifecycleTransitionBlocker,
    activateLocalProfile,
  }
}

export function createProfileIpcHandlers({
  ipcMain,
  dialog,
  getAppVersion,
  desktopDirectory,
  configRoot,
  userDataPath,
  profileFeatureFlags,
  unscopedWorkspacePath,
  mainT,
  requireText,
  getMainWindow,
  getRuntimeHost,
  getRuntimeHostInstance,
  resetRuntimeHost,
  getTerminalSystem,
  destroyTerminalSystem,
  getComputerLeaseOwnerId,
  getRemoteHostManager,
  getRemoteHostManagerInstance,
  closeRemoteHostManager,
  broadcastRuntimeEvent,
}) {
  let profileRegistry
  let activeProfileContext
  let profileInitializationPromise
  let profileArchiveService
  let profileArchiveServiceProfileId
  const profileArchivePathTokens = new Map()
  let desktopHostPreferences = loadDesktopHostPreferences('/nonexistent/fluxagent-desktop-host.json')

  function requireProfileFeature(feature) {
    if (profileFeatureFlags[feature]) return
    const messageKey = feature === 'conversationDataV2'
      ? 'desktop.main.feature.conversationDataDisabled'
      : feature === 'profileCenterV2'
        ? 'desktop.main.feature.profileCenterDisabled'
        : 'desktop.main.feature.profileArchiveDisabled'
    throw new Error(mainT(messageKey))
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
    const version = getAppVersion()
    profileArchiveService = new ProfileArchiveApplicationService({
      planner: new ProfileExportPlanner({
        profile: context.profile,
        layout: context.storage,
        conversationDataVersion: 2,
        excludedWorkspacePaths: [unscopedWorkspacePath()],
        appVersion: version,
        coreVersion: version,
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

  function profileLifecycleCoordinator() {
    if (!profileRegistry) throw new Error(mainT('desktop.main.error.profileRegistryUnavailable'))
    return new ProfileLifecycleCoordinator({ registry: profileRegistry })
  }

  const switchEntrypoints = createProfileSwitchEntrypoints({
    mainT,
    requireText,
    getProfileArchiveServiceInstance: () => profileArchiveService,
    getRuntimeHostInstance,
    getTerminalSystem,
    destroyTerminalSystem,
    getComputerLeaseOwnerId,
    getRemoteHostManagerInstance,
    getActiveProfileContext,
    getProfileRegistry: () => profileRegistry,
    resetRuntimeHost,
    closeRemoteHostManager,
    applyActiveProfileContext,
    getRuntimeHost,
    getRemoteHostManager,
    broadcastRuntimeEvent,
  })
  const { localizeTransitionBlocker, profileLifecycleTransitionBlocker, activateLocalProfile } = switchEntrypoints

  function profileArchiveTransitionBlocker() {
    return localizeTransitionBlocker(profileArchiveService?.transitionBlocker() || getRuntimeHostInstance()?.transitionBlocker() || null)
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

  async function desktopHostPreferencesPath() {
    return join((await getActiveProfileContext()).storage.configRoot, 'desktop-host.json')
  }

  ipcMain.handle('desktop:profiles-list', async () => {
    requireProfileFeature('profileCenterV2')
    return {
      activeProfileId: (await getActiveProfileContext()).profile.id,
      profiles: await localProfileSummaries(),
      transitionBlocker: profileLifecycleTransitionBlocker(),
    }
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
    const safeName = context.profile.displayName.replace(/[\\/:*?"<>|]+/g, '-').slice(0, 60) || 'KaiLoong-Harness-profile'
    const qaPath = profileQaPathOverride(process.env, 'export')
    const result = qaPath ? { canceled: false, filePath: qaPath } : await dialog.showSaveDialog(getMainWindow(), {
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
    const result = qaPath ? { canceled: false, filePaths: [qaPath] } : await dialog.showOpenDialog(getMainWindow(), {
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
    const result = qaPath ? { canceled: false, filePaths: [qaPath] } : await dialog.showOpenDialog(getMainWindow(), { title: mainT('desktop.dialog.chooseWorkspaceFolderFor', { name: workspace.displayName }), properties: ['openDirectory'] })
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
  ipcMain.handle('desktop:get-host-preferences', async () => {
    await getActiveProfileContext()
    return desktopHostPreferences
  })
  ipcMain.handle('desktop:save-host-preferences', async (_event, preferences) => {
    desktopHostPreferences = saveDesktopHostPreferences(await desktopHostPreferencesPath(), preferences)
    return desktopHostPreferences
  })

  return {
    getActiveProfileContext,
    awaitInitializationSettled: () => profileInitializationPromise?.catch(() => undefined),
    getDesktopHostPreferences: () => desktopHostPreferences,
    localizeTransitionBlocker,
    profileLifecycleTransitionBlocker,
    activateLocalProfile,
  }
}
