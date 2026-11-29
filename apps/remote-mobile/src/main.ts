import {
  HttpRemoteTransport,
  RemoteBrowserClient,
  RemoteCommandError,
  decodePairingInviteBrowser,
  httpEndpointFromHints,
  type RemoteAdapterDescriptor,
  type RemoteAgentSnapshot,
  type RemoteApprovalRequest,
  type RemoteArtifactManifest,
  type RemoteMessage,
  type RemoteCommand,
  type RemoteSessionSummary,
} from '@fluxagent/remote-protocol/browser'
import { clearConnection, loadConnection, saveConnection } from './vault'
import { pairingCodeFromUrl } from './pairingLocation'
import { shouldInvalidateSavedPairing, terminalAuthorizationFailure } from './recoveryPolicy'
import { applyTranslations, formatDate, formatNumber, getLocale, getLocalePreference, initializeI18n, setLocalePreference, t, type LocalePreference, type MessageKey } from '@fluxagent/i18n'
import { artifactIconName, createBrandIcon, type BrandIconName } from '@fluxagent/renderer/brandIcons'
import './styles.css'

initializeI18n()
applyTranslations(document)
document.querySelector<HTMLLinkElement>('link[rel="manifest"]')?.setAttribute('href', getLocale() === 'zh-CN' ? '/manifest.zh-CN.webmanifest' : '/manifest.webmanifest')
document.querySelectorAll<HTMLSelectElement>('.locale-select').forEach(select => { select.value = getLocalePreference() })

interface SnapshotPayload {
  capturedAt: number
  adapters: RemoteAdapterDescriptor[]
  snapshots: RemoteAgentSnapshot[]
}

interface ArtifactChunk {
  offset: number
  nextOffset: number
  eof: boolean
  encoding: 'base64url'
  data: string
}

const element = <T extends HTMLElement>(id: string) => {
  const value = document.getElementById(id)
  if (!value) throw new Error(`Missing interface element: ${id}`)
  return value as T
}

const chromeIcons = {
  'sessions-toggle': 'list',
  'sync-button': 'refresh',
  'disconnect-button': 'disconnect',
  'privacy-icon': 'shield',
  'send-button': 'sendUp',
} satisfies Record<string, BrandIconName>
for (const [id, name] of Object.entries(chromeIcons)) element(id).replaceChildren(createBrandIcon(name))

const pairView = element<HTMLElement>('pair-view')
const takeoverView = element<HTMLElement>('takeover-view')
const shellView = element<HTMLElement>('shell-view')
const pairStatus = element<HTMLElement>('pair-status')
const pairButton = element<HTMLButtonElement>('pair-button')
const pairError = element<HTMLElement>('pair-error')
const takeoverMessage = element<HTMLElement>('takeover-message')
const takeoverButton = element<HTMLButtonElement>('takeover-button')
const hostName = element<HTMLElement>('host-name')
const connectionDot = element<HTMLElement>('connection-dot')
const connectionLabel = element<HTMLElement>('connection-label')
const sessionList = element<HTMLElement>('session-list')
const sessionCount = element<HTMLElement>('session-count')
const sessionPanel = element<HTMLElement>('session-panel')
const sessionScrim = element<HTMLElement>('session-scrim')
const emptyState = element<HTMLElement>('empty-state')
const conversationView = element<HTMLElement>('conversation-view')
const sessionTitle = element<HTMLElement>('session-title')
const sessionMeta = element<HTMLElement>('session-meta')
const messageList = element<HTMLElement>('message-list')
const approvalList = element<HTMLElement>('approval-list')
const artifactSection = element<HTMLElement>('artifact-section')
const artifactList = element<HTMLElement>('artifact-list')
const artifactCount = element<HTMLElement>('artifact-count')
const composer = element<HTMLFormElement>('composer')
const promptInput = element<HTMLTextAreaElement>('prompt-input')
const steerMode = element<HTMLInputElement>('steer-mode')
const sendButton = element<HTMLButtonElement>('send-button')
const toast = element<HTMLElement>('toast')

document.querySelectorAll<HTMLSelectElement>('.locale-select').forEach(select => select.addEventListener('change', () => {
  try {
    setLocalePreference(select.value as LocalePreference)
    window.location.reload()
  } catch {
    notify(t('remote.languageSaveFailed'))
  }
}))

let client: RemoteBrowserClient | undefined
let endpoint = ''
let payload: SnapshotPayload | undefined
let adapter: RemoteAdapterDescriptor | undefined
let snapshot: RemoteAgentSnapshot | undefined
let selectedSessionId: string | undefined
let lastEventSeq = 0
let pollTimer: number | undefined
let syncInFlight = false
let consecutiveFailures = 0
let toastTimer: number | undefined
let pendingSubmit: {
  fingerprint: string
  command: Extract<RemoteCommand, { type: 'session.submit' }>
} | undefined
let pendingPairingCode: string | undefined

function assertSecureBrowserRuntime(): void {
  if (!window.isSecureContext || !globalThis.crypto?.subtle) {
    throw new Error(t('remote.secureContextRequired'))
  }
}

function controlSessionConflict(error: unknown): boolean {
  return error instanceof RemoteCommandError && ['control_session_in_use', 'control_session_replaced', 'control_session_required'].includes(error.code)
}

function controlSessionNeedsClaim(error: unknown): boolean {
  return error instanceof RemoteCommandError && error.code === 'control_session_required'
}

function pairingCodeFromLocation(): string | undefined {
  const result = pairingCodeFromUrl(window.location.href)
  window.history.replaceState(null, '', result.sanitizedPath)
  if (result.queryPairingRejected) pairError.textContent = t('remote.pairingCodeRejected')
  return result.code
}

function showTakeover(error: unknown): void {
  if (pollTimer) window.clearInterval(pollTimer)
  pollTimer = undefined
  pairView.hidden = true
  shellView.hidden = true
  takeoverView.hidden = false
  takeoverMessage.textContent = error instanceof RemoteCommandError && error.code === 'control_session_replaced'
    ? t('remote.replacedPage')
    : t('remote.controlConflict')
}

async function openControlSession(takeover = false): Promise<boolean> {
  if (!client) return false
  try {
    takeoverButton.disabled = true
    await client.claimControl(takeover)
    takeoverView.hidden = true
    pairView.hidden = true
    shellView.hidden = false
    await sync(true)
    startPolling()
    return true
  } catch (error) {
    if (controlSessionConflict(error)) {
      showTakeover(error)
      return false
    }
    throw error
  } finally {
    takeoverButton.disabled = false
  }
}

async function recoverControlSession(error: unknown, retry: () => void): Promise<boolean> {
  if (!controlSessionConflict(error)) return false
  if (!controlSessionNeedsClaim(error) || !client) {
    showTakeover(error)
    return true
  }
  try {
    await client.claimControl()
    window.setTimeout(retry, 0)
  } catch (claimError) {
    if (controlSessionConflict(claimError)) showTakeover(claimError)
    else setConnection('offline', t('remote.connectionCannotRecover'))
  }
  return true
}

async function invalidateSavedPairing(message: string): Promise<void> {
  await client?.close()
  client = undefined
  endpoint = ''
  payload = undefined
  adapter = undefined
  snapshot = undefined
  selectedSessionId = undefined
  pendingSubmit = undefined
  if (pollTimer) window.clearInterval(pollTimer)
  pollTimer = undefined
  await clearConnection()
  shellView.hidden = true
  takeoverView.hidden = true
  pairView.hidden = false
  pairError.textContent = message
}

function setConnection(state: 'online' | 'syncing' | 'offline', label: string): void {
  connectionDot.className = state
  connectionLabel.textContent = label
}

function notify(message: string): void {
  toast.textContent = message
  toast.classList.add('visible')
  if (toastTimer) window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => toast.classList.remove('visible'), 2_500)
}

function button(label: string, className = ''): HTMLButtonElement {
  const value = document.createElement('button')
  value.type = 'button'
  value.textContent = label
  value.className = className
  return value
}

function statusLabel(status: RemoteSessionSummary['status']): string {
  return ({ ready: t('remote.ready'), running: t('remote.status.running'), paused: t('remote.status.paused'), 'awaiting-action': t('remote.status.awaiting'), error: t('remote.status.error'), offline: t('remote.status.offline') })[status]
}

function formatTime(timestamp: number): string {
  return formatDate(timestamp, { hour: '2-digit', minute: '2-digit' })
}

function renderSessions(): void {
  sessionList.replaceChildren()
  const sessions = snapshot?.sessions ?? []
  sessionCount.textContent = String(sessions.length)
  for (const session of sessions) {
    const item = button('', `session-item${session.id === selectedSessionId ? ' active' : ''}`)
    const top = document.createElement('span')
    top.className = 'session-item-top'
    const title = document.createElement('strong')
    title.textContent = session.title || t('remote.notNamedTask')
    const dot = document.createElement('i')
    dot.className = `status-${session.status}`
    top.append(title, dot)
    const meta = document.createElement('span')
    meta.className = 'session-item-meta'
    meta.textContent = `${statusLabel(session.status)} · ${session.workspaceName || t('remote.workspace')}`
    item.append(top, meta)
    item.addEventListener('click', () => void activateSession(session.id))
    sessionList.append(item)
  }
}

function renderMessages(messages: RemoteMessage[]): void {
  messageList.replaceChildren()
  if (messages.length === 0) {
    const placeholder = document.createElement('p')
    placeholder.className = 'message-placeholder'
    placeholder.textContent = t('remote.noConversation')
    messageList.append(placeholder)
    return
  }
  for (const message of messages) {
    const row = document.createElement('article')
    row.className = `message-row ${message.role}`
    const heading = document.createElement('div')
    heading.className = 'message-heading'
    const author = document.createElement('strong')
    author.textContent = message.role === 'user' ? t('remote.you') : message.role === 'tool' ? t('remote.toolResult') : 'FluxAgent'
    const time = document.createElement('span')
    time.textContent = formatTime(message.createdAt)
    heading.append(author, time)
    const content = document.createElement('p')
    content.textContent = message.text
    row.append(heading, content)
    messageList.append(row)
  }
  requestAnimationFrame(() => messageList.lastElementChild?.scrollIntoView({ block: 'nearest' }))
}

function approvalOptionValues(request: RemoteApprovalRequest): Array<{ label: string; value: string }> {
  if (request.options?.length) return request.options.map(option => ({
    label: ({ 'allow-once': t('remote.onlyAllowOnce'), 'allow-run': t('remote.allowThisRun'), 'allow-session': t('remote.allowSession'), deny: t('remote.deny') } as Record<string, string>)[option] || option,
    value: option,
  }))
  return request.kind === 'permission'
    ? [{ label: t('remote.allow'), value: 'allow' }, { label: t('remote.deny'), value: 'deny' }]
    : [{ label: t('remote.enterReply'), value: '' }]
}

function renderApprovals(): void {
  approvalList.replaceChildren()
  const requests = (snapshot?.pendingApprovals ?? []).filter(request => request.sessionId === selectedSessionId)
  for (const request of requests) {
    const card = document.createElement('article')
    card.className = 'approval-card'
    const eyebrow = document.createElement('span')
    eyebrow.textContent = request.kind === 'permission' ? t('remote.waitingForApproval') : t('remote.waitingForReply')
    const question = document.createElement('h2')
    question.textContent = request.question
    card.append(eyebrow, question)

    if (request.reason) {
      const reason = document.createElement('p')
      reason.textContent = request.reason
      card.append(reason)
    }
    const actions = document.createElement('div')
    actions.className = 'approval-actions'
    for (const option of approvalOptionValues(request)) {
      const action = button(option.label, option.value === 'deny' ? 'approval-deny' : '')
      action.addEventListener('click', () => void resolveApproval(request, option.value))
      actions.append(action)
    }
    card.append(actions)
    approvalList.append(card)
  }
}

function artifactKindLabel(kind: string): string {
  const keys: Record<string, MessageKey> = {
    image: 'remote.artifactKind.image', pdf: 'remote.artifactKind.pdf', document: 'remote.artifactKind.document',
    presentation: 'remote.artifactKind.presentation', spreadsheet: 'remote.artifactKind.spreadsheet',
  }
  return keys[kind] ? t(keys[kind]) : t('remote.artifactKind.file')
}

function formatBytes(size: number): string {
  if (size < 1024) return `${formatNumber(size)} B`
  if (size < 1024 * 1024) return `${formatNumber(size / 1024, { maximumFractionDigits: 1 })} KB`
  return `${formatNumber(size / 1024 / 1024, { maximumFractionDigits: 1 })} MB`
}

function renderArtifacts(): void {
  artifactList.replaceChildren()
  const artifacts = (snapshot?.artifacts ?? []).filter(item => !item.sessionId || item.sessionId === selectedSessionId)
  artifactSection.hidden = artifacts.length === 0
  artifactCount.textContent = String(artifacts.length)
  for (const artifact of artifacts) {
    const card = button('', 'artifact-card')
    const icon = document.createElement('span')
    icon.className = 'artifact-icon'
    icon.append(createBrandIcon(artifactIconName(artifact.kind)))
    const copy = document.createElement('span')
    copy.className = 'artifact-copy'
    const name = document.createElement('strong')
    name.textContent = artifact.name
    const size = document.createElement('small')
    size.textContent = `${artifactKindLabel(artifact.kind)} · ${formatBytes(artifact.size)}`
    copy.append(name, size)
    const download = document.createElement('span')
    download.className = 'artifact-download'
    download.append(createBrandIcon('download'))
    card.append(icon, copy, download)
    card.disabled = !artifact.available
    card.addEventListener('click', () => void downloadArtifact(artifact))
    artifactList.append(card)
  }
}

function render(): void {
  const sessions = snapshot?.sessions ?? []
  if (!selectedSessionId || !sessions.some(session => session.id === selectedSessionId)) selectedSessionId = snapshot?.activeSessionId ?? sessions[0]?.id
  renderSessions()
  const selected = sessions.find(session => session.id === selectedSessionId)
  emptyState.hidden = Boolean(selected)
  conversationView.hidden = !selected
  composer.hidden = !selected
  if (!selected) return
  sessionTitle.textContent = selected.title || t('remote.session')
  sessionMeta.textContent = `${statusLabel(selected.status)} · ${selected.workspaceName || t('remote.workspace')} · ${formatTime(selected.updatedAt)}`
  renderMessages((snapshot?.messages ?? []).filter(message => message.sessionId === selected.id))
  renderApprovals()
  renderArtifacts()
}

function parseSnapshot(value: unknown): SnapshotPayload {
  if (!value || typeof value !== 'object') throw new Error(t('remote.invalidSnapshot'))
  const candidate = value as SnapshotPayload
  if (!Array.isArray(candidate.adapters) || !Array.isArray(candidate.snapshots)) throw new Error(t('remote.unsupportedSnapshot'))
  return candidate
}

async function sync(showActivity = false): Promise<void> {
  if (!client || syncInFlight) return
  syncInFlight = true
  if (showActivity) setConnection('syncing', t('remote.syncing'))
  try {
    payload = parseSnapshot(await client.snapshot())
    snapshot = payload.snapshots[0]
    adapter = payload.adapters.find(item => item.id === snapshot?.adapterId) ?? payload.adapters[0]
    consecutiveFailures = 0
    setConnection('online', t('remote.connectedEndToEnd'))
    render()
  } catch (error) {
    consecutiveFailures += 1
    if (terminalAuthorizationFailure(error)) {
      await invalidateSavedPairing(t('remote.pairingExpired'))
      return
    }
    if (await recoverControlSession(error, () => void sync())) return
    if (consecutiveFailures >= 2) setConnection('offline', t('remote.connectionInterruptedRetrying'))
    if (showActivity) notify(error instanceof Error ? error.message : String(error))
  } finally {
    syncInFlight = false
  }
}

async function pollEvents(): Promise<void> {
  if (!client || document.hidden || syncInFlight) return
  try {
    const eventWindow = await client.events(lastEventSeq)
    for (const envelope of eventWindow.events) {
      if (envelope.event.type === 'notification' && envelope.event.message) notify(envelope.event.message)
    }
    if (eventWindow.hasGap || eventWindow.events.length > 0) await sync()
    lastEventSeq = eventWindow.lastSeq
    consecutiveFailures = 0
  } catch (error) {
    consecutiveFailures += 1
    if (terminalAuthorizationFailure(error)) {
      await invalidateSavedPairing(t('remote.pairingExpired'))
      return
    }
    if (await recoverControlSession(error, () => void pollEvents())) return
    if (consecutiveFailures >= 2) setConnection('offline', t('remote.connectionInterruptedRetrying'))
  }
}

function startPolling(): void {
  if (pollTimer) window.clearInterval(pollTimer)
  pollTimer = window.setInterval(() => void pollEvents(), 2_500)
}

async function activateSession(sessionId: string): Promise<void> {
  closeSessionDrawer()
  if (!client || !adapter || sessionId === snapshot?.activeSessionId) {
    selectedSessionId = sessionId
    render()
    return
  }
  try {
    setConnection('syncing', t('remote.switchingTask'))
    await client.activateSession(adapter.id, sessionId)
    selectedSessionId = sessionId
    await sync()
  } catch (error) {
    notify(error instanceof Error ? error.message : String(error))
  }
}

async function resolveApproval(request: RemoteApprovalRequest, suggested: string): Promise<void> {
  if (!client || !adapter) return
  const response = suggested || window.prompt(request.question) || ''
  if (!response) return
  try {
    await client.resolveApproval(adapter.id, request.sessionId, request.id, response)
    notify(t('remote.confirmationSent'))
    await sync()
  } catch (error) {
    notify(error instanceof Error ? error.message : String(error))
  }
}

function decodeBase64Url(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=')
  const binary = atob(padded)
  return Uint8Array.from(binary, character => character.charCodeAt(0))
}

async function downloadArtifact(artifact: RemoteArtifactManifest): Promise<void> {
  if (!client || !adapter || !artifact.available) return
  if (artifact.size > 100 * 1024 * 1024 && !window.confirm(t('remote.confirmLargeDownload', { size: formatBytes(artifact.size) }))) return
  const chunks: Uint8Array[] = []
  let offset = 0
  try {
    notify(t('remote.downloadingArtifact'))
    while (offset < artifact.size) {
      const result = await client.readArtifact(adapter.id, artifact.id, offset, 512 * 1024) as unknown as ArtifactChunk
      chunks.push(decodeBase64Url(result.data))
      if (result.nextOffset <= offset || result.eof) break
      offset = result.nextOffset
    }
    const blob = new Blob(chunks.map(chunk => {
      const copy = new Uint8Array(chunk.byteLength)
      copy.set(chunk)
      return copy.buffer
    }), { type: artifact.mime })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = artifact.name.replace(/[\\/:*?"<>|]/g, '-')
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 5_000)
    notify(t('remote.artifactDownloaded'))
  } catch (error) {
    notify(error instanceof Error ? error.message : String(error))
  }
}

async function pairSecure(code: string): Promise<void> {
  pendingPairingCode = code
  pairError.textContent = ''
  pairStatus.textContent = t('remote.pairingVerified')
  pairButton.hidden = false
  pairButton.disabled = true
  pairButton.textContent = t('remote.creatingKey')
  try {
    assertSecureBrowserRuntime()
    const invite = await decodePairingInviteBrowser(code)
    const remoteEndpoint = httpEndpointFromHints(invite.payload.endpointHints)
    if (!remoteEndpoint) throw new Error(t('remote.noSupportedEndpoint'))
    const nextClient = await RemoteBrowserClient.pair(code, new HttpRemoteTransport(remoteEndpoint, undefined, {
      onStatus: status => {
        pairButton.textContent = status.status === 'pending' ? t('remote.confirmOnComputer') : status.status === 'approved' ? t('remote.computerApproved') : t('remote.pairingIncomplete')
      },
    }), { displayName: navigator.userAgent.includes('iPhone') ? 'iPhone' : 'Mobile browser' })
    client = nextClient
    endpoint = remoteEndpoint
    await saveConnection({ state: nextClient.state, endpoint })
    hostName.textContent = nextClient.state.host.displayName
    await openControlSession()
  } catch (error) {
    pairError.textContent = error instanceof Error ? error.message : String(error)
  } finally {
    pairButton.disabled = false
    pairButton.textContent = t('remote.secureConnect')
  }
}

async function restoreSecure(): Promise<boolean> {
  try {
    assertSecureBrowserRuntime()
    const saved = await loadConnection()
    if (!saved) return false
    client = await RemoteBrowserClient.restore(saved.state, new HttpRemoteTransport(saved.endpoint))
    endpoint = saved.endpoint
    hostName.textContent = saved.state.host.displayName
    await openControlSession()
    return true
  } catch (error) {
    if (shouldInvalidateSavedPairing(error)) {
      await clearConnection().catch(() => undefined)
      pairError.textContent = t('remote.pairingExpiredShort')
    } else {
      pairError.textContent = t('remote.connectionTemporarilyUnavailable')
    }
    return false
  }
}

async function disconnect(): Promise<void> {
  if (!window.confirm(t('remote.disconnectConfirm'))) return
  await client?.releaseControl().catch(() => undefined)
  await clearLocalConnection()
}

async function clearLocalConnection(): Promise<void> {
  await client?.close()
  client = undefined
  endpoint = ''
  payload = undefined
  adapter = undefined
  snapshot = undefined
  selectedSessionId = undefined
  pendingSubmit = undefined
  if (pollTimer) window.clearInterval(pollTimer)
  pollTimer = undefined
  lastEventSeq = 0
  consecutiveFailures = 0
  await clearConnection().catch(() => undefined)
  shellView.hidden = true
  takeoverView.hidden = true
  pairView.hidden = false
  pairStatus.textContent = t('remote.disconnectedInstructions')
  pairButton.hidden = true
}

async function submitPrompt(): Promise<void> {
  const prompt = promptInput.value.trim()
  if (!prompt || !client || !adapter || !selectedSessionId) return
  const mode = steerMode.checked ? 'steer' : 'turn'
  const fingerprint = JSON.stringify([adapter.id, selectedSessionId, prompt, mode])
  if (pendingSubmit?.fingerprint !== fingerprint) {
    pendingSubmit = {
      fingerprint,
      command: client.prepareSubmit(adapter.id, selectedSessionId, prompt, mode),
    }
  }
  sendButton.disabled = true
  try {
    await client.submitPrepared(pendingSubmit.command)
    pendingSubmit = undefined
    promptInput.value = ''
    promptInput.style.height = ''
    notify(steerMode.checked ? t('remote.correctionSent') : t('remote.instructionSent'))
    await sync()
  } catch (error) {
    notify(error instanceof Error ? error.message : String(error))
  } finally {
    sendButton.disabled = false
  }
}

async function control(action: 'pause' | 'resume' | 'stop'): Promise<void> {
  if (!client || !adapter || !selectedSessionId) return
  try {
    await client.control(adapter.id, selectedSessionId, action)
    notify(action === 'pause' ? t('remote.requestedPause') : action === 'resume' ? t('remote.requestedResume') : t('remote.requestedStop'))
    await sync()
  } catch (error) {
    notify(error instanceof Error ? error.message : String(error))
  }
}

function openSessionDrawer(): void {
  sessionPanel.classList.add('open')
  sessionScrim.hidden = false
}

function closeSessionDrawer(): void {
  sessionPanel.classList.remove('open')
  sessionScrim.hidden = true
}

pairButton.addEventListener('click', () => { if (pendingPairingCode) void pairSecure(pendingPairingCode) })
element('sync-button').addEventListener('click', () => void sync(true))
element('disconnect-button').addEventListener('click', () => void disconnect())
takeoverButton.addEventListener('click', () => void openControlSession(true))
element('takeover-cancel').addEventListener('click', () => void clearLocalConnection())
element('sessions-toggle').addEventListener('click', openSessionDrawer)
sessionScrim.addEventListener('click', closeSessionDrawer)
element('pause-button').addEventListener('click', () => void control('pause'))
element('resume-button').addEventListener('click', () => void control('resume'))
element('stop-button').addEventListener('click', () => void control('stop'))
composer.addEventListener('submit', event => { event.preventDefault(); void submitPrompt() })
promptInput.addEventListener('input', () => {
  promptInput.style.height = 'auto'
  promptInput.style.height = `${Math.min(160, promptInput.scrollHeight)}px`
})
promptInput.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    void submitPrompt()
  }
})
document.addEventListener('visibilitychange', () => { if (!document.hidden) void sync() })

if ('serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js')
sessionStorage.removeItem('fluxagent-lan-pending')
sessionStorage.removeItem('fluxagent-lan-session')
const initialPairingCode = pairingCodeFromLocation()
if (initialPairingCode) {
  void pairSecure(initialPairingCode)
} else {
  void restoreSecure().then(restored => {
    if (restored) return
    if (pairError.textContent) return
    pairStatus.textContent = t('remote.scanPairingQr')
    pairButton.hidden = true
  })
}
