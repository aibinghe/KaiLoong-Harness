import { activityDateKey } from '../apps/desktop/renderer/profileActivityView'
import { initializeUiPreferences } from '../apps/desktop/renderer/desktopUiPreferences'
import '../apps/desktop/renderer/workbenchHome.css'
import '../apps/desktop/renderer/styles.css'
import { createSettingsCenter } from '../apps/desktop/renderer/settingsCenter'
import { createProfileMenu } from '../apps/desktop/renderer/profileMenu'
import { createUserProfile } from '../apps/desktop/renderer/userProfile'
import { initializeTheme, setThemePreference } from '../apps/desktop/renderer/theme'
import { applyAccentPreference } from '../apps/desktop/renderer/accent'
import { DEFAULT_SANDBOX_CONFIG, normalizeSandboxConfig } from '@kailoongos/contracts'
import type { WorkbenchSettingsSnapshot, WorkbenchSettingsUpdate } from '@fluxagent/workbench'
import type { AccountSnapshot } from '../apps/desktop/accountTypes'

import { openWorkspaceDialog } from '../apps/desktop/renderer/workspaceDialog'
import { createFileIcon } from '../apps/desktop/renderer/fileIcons'
import type { WorkbenchSnapshot } from '@fluxagent/workbench'
import { icon } from '../apps/desktop/renderer/workbenchIcons'
import { createComposerModelPicker } from '../apps/desktop/renderer/composerModelPicker'

initializeUiPreferences()
const app = document.querySelector<HTMLDivElement>('#app')!
app.innerHTML = '<div class="desktop-shell" style="opacity:1"><aside class="sidebar"><div class="sidebar-section sidebar-history" style="flex:1"></div><div class="sidebar-footer"><button id="profile-center-button" class="sidebar-profile-identity"><span class="sidebar-profile-avatar">测</span><span class="sidebar-profile-copy"><strong>设置体验测试</strong><small>qa@example.test</small></span></button></div></aside><main class="main-panel"><div class="main-scroll"><section class="welcome-block"><h1>FluxAgent</h1></section><section class="transcript"><p class="message-content">设置界面测试工作台</p></section></div></main></div><div class="toast" id="toast"></div>'
document.querySelector('.sidebar-history')!.innerHTML = `<div class="workspace-task-group"><div class="workspace-task-group-header"><button class="workspace-task-group-toggle">${icon('workspace')}<strong>工作区</strong></button></div><div class="workspace-task-group-conversations expanded"><div class="workspace-task-group-conversations-inner">${[true, false].map(active => `<div class="conversation-row${active ? ' active' : ''}"><button class="conversation${active ? ' active' : ''}"${active ? ' aria-current="page"' : ''}><span class="conversation-copy"><strong>${active ? '你好' : '另一项任务'}</strong></span></button><div class="conversation-actions"><button class="sidebar-action" aria-label="重命名">${icon('edit')}</button><button class="sidebar-action danger" aria-label="删除">${icon('trash')}</button></div></div>`).join('')}</div></div></div>`
initializeTheme()
const now = Date.now()
let account: AccountSnapshot = { configured: true, methods: { email: true, github: true }, credits: { enabled: true, balanceMicros: 4820500000, availableMicros: 4810500000, heldMicros: 10000000, expiringMicros: 800000000, nextExpiryAt: now + 3 * 86400000, unitScale: 1000000, plan: { id: 'plus', name: 'Plus', cycle: 'month', paidUntil: now + 20 * 86400000, window: { usedMicros: 300000000, limitMicros: 1250000000, resetAt: null, windowMs: 18000000 } }, modelRates: [{ modelId: 'qa-model', multiplierMicros: 1200000, offpeakPercent: 50, version: 1, effectiveAt: now }, { modelId: 'qa-fast', multiplierMicros: 300000, offpeakPercent: 100, version: 1, effectiveAt: now }] }, user: { id: 'qa-account', displayName: '设置体验测试', email: 'qa@example.test', providers: ['email'], createdAt: now, updatedAt: now } }
let settings: WorkbenchSettingsSnapshot = {
  memoryPolicy: { referenceHistory: true, crossProjectHistory: false, backgroundConsolidation: true, maxCallsPerDay: 20, maxInputCharacters: 24000, maxOutputTokens: 2000 },
  schemaVersion: 1, activeApiConfigId: 'fluxagent-managed', approvalPolicy: 'ask', capabilityProfile: 'workspace-write', gitEnabled: true,
  sandbox: normalizeSandboxConfig(DEFAULT_SANDBOX_CONFIG),
  sandboxStatus: { available: true, backend: 'macos-seatbelt', networkProxyActive: false },
  apiProfiles: [
    { id: 'fluxagent-managed', name: 'FluxAgent', provider: 'openai', baseUrl: '', model: 'qa-model', contextWindow: 128000, maxTokens: 8192, hasApiKey: false, createdAt: now, updatedAt: now },
    { id: 'qa-gateway', name: '已有网关', provider: 'custom', baseUrl: 'https://gateway.example.test/v1', model: 'qa-model', contextWindow: 96000, maxTokens: 4096, hasApiKey: true, createdAt: now, updatedAt: now, modelCapabilities: { tools: true, vision: false, reasoning: false, supportedEndpoints: ['chat/completions'] } },
  ],
  models: [{ id: 'qa-model', model: 'qa-model', name: '工作模型', description: '适用于日常开发与项目协作', provider: 'openai', contextWindow: 128000, maxTokens: 8192, reasoningCapabilities: null, capabilities: { tools: true, vision: true, reasoning: false } }, { id: 'qa-fast', model: 'qa-fast', name: '快速模型', description: '适用于简短任务', provider: 'openai', contextWindow: 64000, maxTokens: 8192, reasoningCapabilities: null }],
  modelDiscovery: { source: 'network', stale: false, fetchedAt: now },
  profile: { version: 1, interfaceLanguage: 'zh-CN', aiOutputLanguage: 'follow-user', customAiOutputLanguage: '', enabledPersonaIds: ['default'], defaultPersonaId: 'custom', customPersonaName: 'FluxAgent', customPersonaPrompt: 'You are FluxAgent.', customInstructions: '默认中文，先阅读相关文件。', updatedAt: '' },
  skills: [{ id: 'skill-review', name: '代码审查规范', description: '变更前检索调用链与影响面校验', enabled: true, scope: 'workspace' as const, source: 'local' as const }], mcpServers: [{ name: 'qa-tools', displayName: '项目工具', description: '为当前项目提供工作区与符号检索工具', system: false, enabled: true, status: 'connected', command: 'npx', args: ['-y', '@fluxagent/mcp-workspace'], envKeys: ['WORKSPACE_ROOT'], headerKeys: [], tools: [{ name: 'read_file', description: '读取工作区文件', serverName: 'qa-tools' }, { name: 'search_symbols', description: '检索代码符号定义', serverName: 'qa-tools' }, { name: 'git_diff_summary', description: '统计当前分支差异', serverName: 'qa-tools' }] }], projectMcp: { untrusted: [], digest: null, errors: [] }, plugins: { plugins: [], warnings: [] },
}
let host = { schemaVersion: 1 as const, closeWindowBehavior: 'platform-default' as const,  }
let remote = { available: true, enabled: false, active: false, port: 0, endpointUrls: [], pairedDevices: [], pendingPairings: [], recoveryRequired: false }
let memoryItems: any[] = [{ id: 'memory-1', scope: 'workspace_private', kind: 'preference', text: '提交改动前先检查影响范围。', pinned: false, status: 'active', createdAt: now, updatedAt: now, tags: [], evidence: [], confidence: 'asserted', source: 'user', reviewState: 'user_approved' }]
let failingSave = false
let readDelay = 0
let discoveryError = ''
const calls: any[] = []
const managedModels = structuredClone(settings.models)
const secrets = new Map([['qa-gateway', 'fixture-existing-secret']])
let beforeModelBranding: WorkbenchSettingsSnapshot | undefined
function modelCatalog(profile: WorkbenchSettingsUpdate['apiProfiles'][number]) {
  if (profile.id === 'fluxagent-managed') return structuredClone(managedModels)
  if (profile.id === 'qa-qoder') return ['DeepSeek-Flash', 'Auto', 'private-model', 'gpt-qa-model', 'claude-qa-model', 'Qwen3.8-Max', 'MiniMax-M2.7', 'GLM-5.3'].map(model => ({
    id: model, model, name: model, provider: profile.provider, baseUrl: profile.baseUrl, contextWindow: 96000, maxTokens: 4096,
    capabilities: { tools: true, supportedEndpoints: ['chat/completions'] }, metadataSources: ['api' as const], reasoningCapabilities: null,
  }))
  return [{ id: 'qa-model', model: 'qa-model', name: '网关工作模型', provider: profile.provider, baseUrl: profile.baseUrl, contextWindow: 96000, maxTokens: 4096,
    maxOutputTokens: 4096, capabilities: { tools: true, vision: true, reasoning: false, supportedEndpoints: profile.modelCapabilities?.supportedEndpoints || ['chat/completions'] },
    metadataSources: ['api' as const], reasoningCapabilities: null },
  { id: 'qa-extra', model: 'qa-extra', name: '网关快速模型', provider: profile.provider, baseUrl: profile.baseUrl, contextWindow: 32000, maxTokens: 2048,
    capabilities: { tools: true, supportedEndpoints: profile.modelCapabilities?.supportedEndpoints || ['chat/completions'] }, metadataSources: ['api' as const], reasoningCapabilities: null }]
}
function settingsForUpdate(update: WorkbenchSettingsUpdate): WorkbenchSettingsSnapshot {
  const active = update.apiProfiles.find(profile => profile.id === update.activeApiConfigId)!
  const nextSandbox = update.sandbox
    ? normalizeSandboxConfig({
        ...settings.sandbox!,
        ...update.sandbox,
        filesystem: { ...settings.sandbox!.filesystem, ...update.sandbox.filesystem },
        network: { ...settings.sandbox!.network, ...update.sandbox.network },
      })
    : settings.sandbox
  return { ...settings, ...update, sandbox: nextSandbox, mcpServers: settings.mcpServers, apiProfiles: update.apiProfiles.map(({ apiKey, ...profile }) => ({ ...profile, hasApiKey: Boolean(apiKey || secrets.get(profile.id)), createdAt: now, updatedAt: now })),
    profile: { ...settings.profile, ...update.profile }, models: discoveryError ? [] : modelCatalog(active),
    modelDiscovery: { source: 'network', stale: Boolean(discoveryError), fetchedAt: Date.now(), ...(discoveryError ? { error: discoveryError } : {}) } }
}
const memories = (query = '') => ({ maintenance: { policy: settings.memoryPolicy!, callsToday: 2, summaries: [{ conversationId: 'qa-conversation', title: '项目部署与验证', text: '已确定部署端口 43891。发布前检查构建；界面验收尚未完成。', updatedAt: now, evidence: [{ kind: 'conversation', conversationId: 'qa-conversation', messageId: 'qa-message', quote: '部署端口使用 43891，发布前先检查构建。' }] }] }, history: query.includes('43891') ? [{ id: 'qa-hit', conversationId: 'qa-conversation', messageId: 'qa-message', workspaceId: 'qa-workspace', title: '部署记录', kind: 'user', text: '部署端口使用 43891，发布前先检查构建。', offset: 0, digest: 'qa-digest', updatedAt: now, score: 7 }] : [], schemaVersion: 1, workspacePath: '/qa/workspace', totalCount: memoryItems.length, injectionTokens: 20, warnings: [], builtAt: now, items: structuredClone(memoryItems) })
const permissions = { screenRecording: { kind: 'screen-recording', state: 'granted', canRequest: false }, accessibility: { kind: 'accessibility', state: 'denied', canRequest: false }, postEvent: { kind: 'post-event', state: 'prompt', canRequest: true } }
const bridge = {
  edition: 'official',
  getSettings: async () => { if (readDelay) await new Promise(resolve => setTimeout(resolve, readDelay)); return structuredClone(settings) },
  saveSettings: async (update: WorkbenchSettingsUpdate) => {
    calls.push({ type: 'settings', update: structuredClone(update) }); await new Promise(resolve => setTimeout(resolve, 25)); if (failingSave) throw new Error('测试保存失败')
    for (const profile of update.apiProfiles) if (profile.apiKey) secrets.set(profile.id, profile.apiKey)
    for (const id of secrets.keys()) if (!update.apiProfiles.some(profile => profile.id === id)) secrets.delete(id)
    settings = settingsForUpdate(update)
    return { settings: structuredClone(settings), snapshot: {} }
  },
  previewSettingsModels: async (update: WorkbenchSettingsUpdate) => { calls.push({ type: 'preview', update: structuredClone(update) }); return structuredClone(settingsForUpdate(update)) },
  getHostPreferences: async () => structuredClone(host), saveHostPreferences: async (next: any) => { host = next; calls.push({ type: 'host', next }); return structuredClone(host) },
  getLocalAccount: async () => structuredClone(account), getAccount: async () => structuredClone(account),
  setWindowTheme: async () => {}, cancelBrowserLogin: async () => {}, cancelGithubLogin: async () => {},
  getUserActivity: async () => ({ recordedSince: new Date(new Date().getFullYear() - 1, 0, 1).getTime(), days: { [activityDateKey(new Date())]: 4560 } }),
  updateAccount: async ({ displayName }: any) => { account.user!.displayName = displayName; return structuredClone(account) },
  chooseAccountAvatar: async () => null,
  signOutAccount: async () => { account.user = null; return structuredClone(account) },
  signOutAllAccounts: async () => { account.user = null; return structuredClone(account) }, openAccountResetPage: async () => {}, openAccountPage: async () => {},
  listMemories: async (filters: any) => memories(filters?.query), rememberMemory: async (input: any) => { memoryItems.push({ ...memoryItems[0], ...input, id: `memory-${memoryItems.length + 1}`, status: 'active' }); return memories() }, updateMemory: async (id: string, patch: any) => { Object.assign(memoryItems.find(item => item.id === id), patch); return memories() }, forgetMemory: async (id: string) => { memoryItems.find(item => item.id === id).status = 'rejected'; return memories() },
  listWorkPacks: async () => ({ schemaVersion: 1, warnings: [], entries: [], installed: [{ id: 'qa-plugin', name: '项目助手', description: '项目中使用的技能与工具', publisher: '本地', version: '1.0.0', enabled: true, supportsToggle: true }] }),
  setWorkPackEnabled: async (id: string, enabled: boolean) => { calls.push({ type: 'pack', id, enabled }); return {} }, installLocalPlugin: async () => null, reconnectMcp: async () => structuredClone(settings),
  computerRefresh: async () => ({ platform: 'darwin', available: true, paused: false, handoffActive: false, sessionActive: false, permissions: structuredClone(permissions), displays: [] }), computerOpenPermissionSettings: async () => true, computerRequestPermission: async () => {},
  getRemoteStatus: async () => structuredClone(remote), setRemoteEnabled: async (enabled: boolean) => { remote.enabled = enabled; return structuredClone(remote) },
  createRemotePairing: async () => ({ code: '123456', qrDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', expiresAt: Date.now() + 120000, endpointUrls: [], workspaceId: 'qa', capabilities: [] }),
  setRemoteClientUrl: async () => structuredClone(remote), setRemotePublicEndpoint: async () => structuredClone(remote), stopRemoteControl: async () => structuredClone(remote),
  openExternal: async () => true,
  listLocalProfiles: async () => ({ schemaVersion: 1, activeProfileId: 'local-qa', profiles: [{ id: 'local-qa', displayName: '默认资料', active: true, state: 'ready', locked: false, imported: false, createdAt: now, updatedAt: now, lastActivatedAt: now, storageBytes: 1024, conversationCount: 0, projectCount: 0, workspaceCount: 0, unboundWorkspaceCount: 0, artifactCount: 0,  memoryCount: 0, workspaces: [] }], trashedProfiles: [] }),
  getProfileExportOptions: async () => ({ profile: { id: 'local-qa', displayName: '默认资料' }, components: [], format: { extension: '.fluxagent-profile', encryptedByDefault: true } }),
} as unknown as FluxAgentDesktopBridge
function showToast(message: string) { document.querySelector('#toast')!.textContent = message }
const accountController = createUserProfile(app, bridge, { showToast, onIdentityChanged: snapshot => { menu.update(snapshot); if (!snapshot.user) settingsController.close(true) }, onOpen: () => {}, onClose: () => {} })
const settingsController = createSettingsCenter(app, bridge, { showToast, onSnapshot: () => {}, onOpen: () => {}, onClose: () => {}, account: accountController })
const pickerAnchor = document.createElement('button')
pickerAnchor.id = 'model-pill'; pickerAnchor.className = 'ui-button'; pickerAnchor.textContent = '选择模型'
pickerAnchor.style.cssText = 'position:fixed;left:360px;bottom:40px'
app.querySelector('.desktop-shell')!.append(pickerAnchor)
const picker = createComposerModelPicker(app, bridge, { showToast, onSnapshot: () => {} })
const menu = createProfileMenu(app, bridge, { showToast, openSettings: section => void settingsController.open(section), onSignedOut: () => accountController.initialize() })
menu.update(account)
void accountController.initialize()
Object.assign(window, { settingsQa: {
  settings: settingsController, menu, calls,
  async openPicker() { picker.handleSettingsUpdate(structuredClone(settings)); await picker.openModelPicker(pickerAnchor, true) },
  setSidebarAppearance(theme: 'light' | 'dark', accent: Parameters<typeof applyAccentPreference>[0] | null) { setThemePreference(theme); applyAccentPreference(accent || 'graphite'); if (!accent) delete document.documentElement.dataset.accent },
  setFailure(value: boolean) { failingSave = value }, setDelay(value: number) { readDelay = value }, getSettings: () => settings, getHost: () => host,
  setDiscoveryError(value: string) { discoveryError = value; settings.modelDiscovery = { ...settings.modelDiscovery, error: value || undefined, stale: Boolean(value) }; if (value) settings.models = []; else settings.models = modelCatalog(settings.apiProfiles.find(profile => profile.id === settings.activeApiConfigId)!) },
  hasSavedKey(id: string, expected: string) { return secrets.get(id) === expected },
  beginModelBranding() {
    beforeModelBranding = structuredClone(settings)
    const profile = { ...settings.apiProfiles[1], id: 'qa-qoder', name: 'Qoder 网关', provider: 'deepseek' as const, model: 'DeepSeek-Flash' }
    settings.apiProfiles.push(profile); settings.activeApiConfigId = profile.id; settings.models = modelCatalog(profile)
    secrets.set(profile.id, 'fixture-branding-secret')
  },
  setModelBrandingProvider(provider: 'deepseek' | 'openai') { const profile = settings.apiProfiles.find(profile => profile.id === 'qa-qoder')!; profile.provider = provider; settings.models = modelCatalog(profile) },
  endModelBranding() { if (beforeModelBranding) settings = beforeModelBranding; beforeModelBranding = undefined; secrets.delete('qa-qoder') },
  
  showWorkspace() { void openWorkspaceDialog({ chooseProjectFolder: async () => null, addProject: async () => ({ projects: [], selectedId: undefined }) } as unknown as Parameters<typeof openWorkspaceDialog>[0], () => []) },
  dispose() { settingsController.dispose(); picker.dispose(); menu.dispose(); accountController.dispose() },
} })
