import { toolResultExecutionStatus } from '@kailoongos/contracts/toolResultData'
import type { ChildAgentDetail, ChildAgentSnapshot, ChildTranscriptItem } from '@kailoongos/contracts/childAgentTypes'
import type { SubAgentHandoffReceipt } from '@kailoongos/contracts/subAgentTypes'
import { childAgentAccessibleLabel } from '@kailoongos/contracts/childAgentTypes'
import { projectChildTranscript, type ChildConversationItem } from '@fluxagent/presentation'
import { ReactMarkdown, disposeRichContent } from '@fluxagent/renderer/richContent'
import { createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { revealNavigatedView } from './navigationMotion'
import { flushSync } from 'react-dom'
import { ChildAgentList, ChildAgentTranscript, childAgentColors, createChildTranscriptUiState, type ChildTranscriptUiState } from './childAgentPanelReact'
import { formatNumber, getLocale, t, type MessageKey } from '@fluxagent/i18n'
import { brandIcon } from '@fluxagent/renderer/brandIcons'

const arrow = brandIcon('back', { width: 20, height: 20 })
const activityIcon = brandIcon('tool', { width: 20, height: 20 })
function identity(agent: ChildAgentSnapshot): HTMLElement {
  const root = document.createElement('span'); root.className = 'child-agent-identity'; root.setAttribute('aria-label', childAgentAccessibleLabel(agent))
  const role = document.createElement('span'); role.className = 'child-agent-role'; role.textContent = agent.roleLabel
  const square = document.createElement('span'); square.className = 'child-agent-color'; square.style.backgroundColor = childAgentColors[agent.color]; square.setAttribute('aria-hidden', 'true')
  const name = document.createElement('strong'); name.textContent = agent.name
  root.append(role, square, name); return root
}
function status(agent: ChildAgentSnapshot): string {
  if (agent.pendingRequests.length) return t('child.status.waitingApproval')
  if (agent.state === 'closed') return t('child.status.closed')
  if (agent.state === 'running') return t('child.status.running')
  return t(({ completed: 'child.status.completed', partial: 'child.status.partial', failed: 'child.status.failed', interrupted: 'child.status.interrupted' } as const)[agent.lastOutcome || 'completed'])
}
function childToolSummary(tools: Extract<ChildConversationItem, { kind: 'tools' }>['tools']): string {
  const categoryFor = (name: string): MessageKey => ['read_file', 'list_directory', 'read_web_source'].includes(name) ? 'child.toolSummary.read'
    : ['search_files', 'search_content', 'web_search'].includes(name) ? 'child.toolSummary.search'
    : name === 'web_fetch' || name.startsWith('browser__') ? 'child.toolSummary.browse'
    : name.startsWith('computer__') ? 'child.toolSummary.computer'
    : name === 'run_command' ? 'child.toolSummary.command'
    : ['write_file', 'replace_file', 'edit_file', 'multi_edit', 'apply_patch'].includes(name) ? 'child.toolSummary.edit'
    : 'child.toolSummary.tools'
  const counts = new Map<MessageKey, number>()
  for (const tool of tools) {
    const key = categoryFor(tool.call.name)
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  const settled = tools.every(tool => tool.result)
  const summary = [...counts].map(([key, count]) => t('child.toolSummary.count', { action: t(key), count: formatNumber(count) }))
  const failures = tools.filter(tool => tool.result && toolResultExecutionStatus(tool.result) === 'failed').length
  return `${settled ? t('child.toolSummary.completed') : t('child.toolSummary.running')}${new Intl.ListFormat(getLocale(), { style: 'long', type: 'conjunction' }).format(summary)}${failures ? ` · ${t('child.toolSummary.failures', { count: formatNumber(failures) })}` : ''}`
}
const MAX_VISIBLE_RECEIPT_FILES = 6
const CHILD_RECEIPT_STYLE_ID = 'fluxagent-child-receipt-styles'
const CHILD_RECEIPT_CSS = `
.child-session-receipt-host { flex: 0 0 auto; border-bottom: 1px solid var(--line); background: color-mix(in srgb, var(--code-surface, var(--surface)) 72%, var(--surface)); }
.child-session-receipt { display: grid; gap: 6px; padding: 9px 18px; font-size: 11.5px; color: var(--muted); }
.child-receipt-badges { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }
.child-receipt-branch {
  display: inline-flex; align-items: center; gap: 5px; height: 21px; padding: 0 8px;
  border: 1px solid var(--line); border-radius: var(--radius-xs, 5px); background: var(--surface);
  color: var(--text); font-family: var(--font-mono); font-size: 10.5px; font-weight: 550; white-space: nowrap;
}
.child-receipt-branch > code { font-family: inherit; font-weight: 560; }
.child-receipt-branch > small { color: var(--muted); font-size: 10px; }
.child-receipt-branch > em { font-style: normal; color: var(--muted); font-size: 10px; }
.child-receipt-branch > em[data-worktree-clean="false"] { color: var(--warning, #b57614); }
.child-receipt-count { font-size: 11px; font-weight: 500; color: var(--text); }
.child-receipt-count.is-empty { color: var(--muted); font-size: 11px; }
.child-receipt-files { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; min-width: 0; }
.child-receipt-file {
  max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  padding: 1.5px 6px; border: 1px solid var(--line); border-radius: var(--radius-xs, 5px);
  background: var(--surface); color: var(--text); font-family: var(--font-mono); font-size: 10.5px;
}
button.child-receipt-file {
  cursor: pointer; appearance: none; line-height: inherit;
  transition: border-color .14s ease, background-color .14s ease, color .14s ease;
}
button.child-receipt-file:hover {
  border-color: var(--border-strong, var(--line));
  background: var(--surface-hover, var(--surface));
  color: var(--accent, var(--text));
}
button.child-receipt-file:focus-visible { outline: 2px solid var(--focus-ring, currentColor); outline-offset: 1px; }
.child-receipt-more { font-family: var(--font-mono); font-size: 10.5px; color: var(--muted); padding: 0 4px; }
`

function ensureChildReceiptStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(CHILD_RECEIPT_STYLE_ID)) return
  const style = document.createElement('style')
  style.id = CHILD_RECEIPT_STYLE_ID
  style.textContent = CHILD_RECEIPT_CSS
  document.head.append(style)
}

export interface ChildAgentReceiptBannerProps {
  receipt?: SubAgentHandoffReceipt
  worktreeBranch?: string
  onOpenFile?: (filePath: string) => void
}

export function ChildAgentReceiptBanner({ receipt, worktreeBranch, onOpenFile }: ChildAgentReceiptBannerProps): ReactElement | null {
  const branchName = receipt?.worktree?.branchName?.trim() || worktreeBranch?.trim() || ''
  if (!receipt && !branchName) return null
  const changedFiles = receipt?.changedFiles ?? []
  const visibleFiles = changedFiles.slice(0, MAX_VISIBLE_RECEIPT_FILES)
  const hiddenFiles = changedFiles.slice(MAX_VISIBLE_RECEIPT_FILES)
  return h('section', { className: 'child-session-receipt', 'aria-label': t('child.receipt.label') },
    h('div', { className: 'child-receipt-badges' },
      branchName
        ? h('span', {
          className: 'child-receipt-branch',
          'data-worktree-branch': branchName,
          title: receipt?.worktree?.worktreePath || branchName,
        },
        h('code', null, branchName),
        receipt?.worktree?.headSha ? h('small', null, receipt.worktree.headSha.slice(0, 7)) : null,
        receipt?.worktree
          ? h('em', { 'data-worktree-clean': String(receipt.worktree.clean) }, t(receipt.worktree.clean ? 'child.receipt.worktreeClean' : 'child.receipt.worktreeDirty'))
          : null)
        : null,
      receipt
        ? h('span', {
          className: `child-receipt-count${changedFiles.length === 0 ? ' is-empty' : ''}`,
          'data-changed-files-count': String(changedFiles.length),
        }, changedFiles.length > 0
          ? t('child.receipt.changedCount', { count: formatNumber(changedFiles.length) })
          : t('child.receipt.noChanges'))
        : null),
    visibleFiles.length > 0
      ? h('div', { className: 'child-receipt-files' },
        ...visibleFiles.map((filePath, index) => onOpenFile
          ? h('button', {
            key: `${filePath}:${index}`,
            type: 'button',
            className: 'child-receipt-file is-interactive',
            'data-file-path': filePath,
            title: filePath,
            'aria-label': t('child.receipt.openFile', { path: filePath }),
            onClick: () => onOpenFile(filePath),
          }, filePath)
          : h('code', { key: `${filePath}:${index}`, className: 'child-receipt-file', title: filePath }, filePath)),
        hiddenFiles.length > 0
          ? h('span', { key: '__more__', className: 'child-receipt-more', title: hiddenFiles.join('\n') }, t('child.receipt.moreFiles', { count: formatNumber(hiddenFiles.length) }))
          : null)
      : null)
}

interface ViewState {
  records: Map<number, ChildTranscriptItem>
  cursor: number
  more: boolean
  revision: number
  draft: string
  scrollTop: number
  loading: boolean
  failure: string
  projected: ChildConversationItem[]
  projectionDirty: boolean
  receipt?: SubAgentHandoffReceipt
  ui: ChildTranscriptUiState
}
export interface ChildPanelHost {
  open(): void
  openFile?(path: string): void
}

/** A conversation inspector, not a modal over the root transcript. Mounting,
 * hiding and switching this view never changes agent execution ownership.
 */
export function createChildAgentPanel(root: HTMLElement, bridge: FluxAgentDesktopBridge, host: ChildPanelHost) {
  ensureChildReceiptStyles()
  const strip = document.createElement('section'); strip.className = 'child-agent-strip'; strip.hidden = true
  strip.setAttribute('aria-label', t('child.strip'))
  const entry = document.createElement('button'); entry.type = 'button'; entry.className = 'child-agent-summary'; entry.innerHTML = activityIcon + '<span></span><span class="child-entry-arrow" aria-hidden="true">' + brandIcon('chevron', { width: 14, height: 14 }) + '</span>'
  strip.append(entry); root.querySelector('#transcript')!.insertAdjacentElement('beforebegin', strip)
  const panel = document.createElement('section'); panel.className = 'child-session-panel'; panel.setAttribute('aria-label', t('child.session'))
  panel.innerHTML = `<div class="child-session-list"><header><h2>${t('child.title')}</h2><span data-count></span></header><div data-agent-list></div></div><div class="child-session-detail" hidden><header class="child-session-heading"><button type="button" data-back aria-label="${t('child.back')}">${arrow}</button><div data-title></div><small data-model></small><details class="child-session-menu"><summary aria-label="${t('child.options')}">${brandIcon('more', { width: 16, height: 16 })}</summary><div><p data-mode></p><p data-status></p><button type="button" data-stop>${t('child.interrupt')}</button><button type="button" data-shutdown>${t('child.close')}</button></div></details></header><div class="child-session-receipt-host" data-receipt hidden></div><div class="child-session-scroll"><div class="child-session-transcript linear-task-flow"></div><article class="message-row assistant streaming child-session-stream" hidden><div class="message-content"></div></article><div class="child-session-load"><button type="button" data-more>${t('child.loadMore')}</button><span data-loading hidden>${t('child.reading')}</span></div></div><div class="child-session-requests"></div><p class="child-session-error" role="status" hidden></p><form class="child-session-composer"><textarea rows="1" aria-label="${t('child.followupLabel')}" placeholder="${t('child.followupPlaceholder')}"></textarea><button type="submit" data-send aria-label="${t('child.send')}">${brandIcon('sendUp', { width: 20, height: 20 })}</button></form></div>`
  const list = panel.querySelector<HTMLElement>('.child-session-list')!
  const listRows = panel.querySelector<HTMLElement>('[data-agent-list]')!
  const detail = panel.querySelector<HTMLElement>('.child-session-detail')!
  const receiptHost = panel.querySelector<HTMLElement>('[data-receipt]')!
  const scroll = panel.querySelector<HTMLElement>('.child-session-scroll')!
  const body = panel.querySelector<HTMLElement>('.child-session-transcript')!
  const stream = panel.querySelector<HTMLElement>('.child-session-stream')!
  const streamContent = stream.querySelector<HTMLElement>('.message-content')!
  const title = panel.querySelector<HTMLElement>('[data-title]')!
  const model = panel.querySelector<HTMLElement>('[data-model]')!
  const error = panel.querySelector<HTMLElement>('.child-session-error')!
  const textarea = panel.querySelector<HTMLTextAreaElement>('textarea')!
  const composer = panel.querySelector<HTMLFormElement>('form')!
  const toolbar = panel.querySelector<HTMLElement>('.child-session-requests')!
  const more = panel.querySelector<HTMLButtonElement>('[data-more]')!
  const loading = panel.querySelector<HTMLElement>('[data-loading]')!
  const menu = panel.querySelector<HTMLDetailsElement>('.child-session-menu')!
  const views = new Map<string, ViewState>()
  const listRoot = createRoot(listRows)
  const receiptRoot = createRoot(receiptHost)
  const transcriptRoot = createRoot(body)
  const streamRoot = createRoot(streamContent)
  let receiptPaint: string | undefined
  let transcriptPaint: { key: string; items: readonly ChildConversationItem[]; resultText: string } | undefined
  let streamPaint: string | undefined
  const commit = (target: Root, content: ReactNode) => flushSync(() => target.render(content))
  let conversationId = '', selected = '', disposed = false, visible = false, busy = false
  let agents: ChildAgentSnapshot[] = [], listVersion = '', headerVersion = '', approvalsVersion = '', renderKey = ''
  const keyFor = (owner = conversationId, agent = selected) => owner + '\0' + agent
  const active = () => agents.find(agent => agent.agentId === selected)
  const viewFor = (key = keyFor()): ViewState => {
    let state = views.get(key)
    if (!state) { state = { records: new Map(), cursor: 0, more: false, revision: -1, draft: '', scrollTop: 0, loading: false, failure: '', projected: [], projectionDirty: false, ui: createChildTranscriptUiState() }; views.set(key, state) }
    return state
  }
  const button = (text: string, action: () => void) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.onclick = action; return b }
  const saveView = () => { if (selected && visible) { const v = viewFor(); v.draft = textarea.value; v.scrollTop = scroll.scrollTop } }
  const fail = (message: string) => { error.textContent = message; error.hidden = !message }
  const openReceiptFile = (filePath: string) => {
    const cleaned = filePath.trim()
    if (!cleaned) return
    if (host.openFile) {
      host.openFile(cleaned)
      return
    }
    const openEvent = new CustomEvent('fluxagent:open-file', {
      bubbles: true,
      cancelable: true,
      detail: { path: cleaned },
    })
    receiptHost.dispatchEvent(openEvent)
    if (openEvent.defaultPrevented) return
    const transcriptHost = root.querySelector<HTMLElement>('#transcript')
    if (!transcriptHost) return
    const proxyCode = document.createElement('code')
    proxyCode.hidden = true
    proxyCode.dataset.inlineCodeKind = 'path'
    proxyCode.dataset.filePath = cleaned
    transcriptHost.append(proxyCode)
    try {
      proxyCode.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    } finally {
      proxyCode.remove()
    }
  }

  function renderList() {
    if (!visible || list.hidden) return
    const rows = agents.map(agent => ({ agentId: agent.agentId, name: agent.name, roleLabel: agent.roleLabel, color: agent.color, status: status(agent), running: agent.state === 'running' || agent.pendingRequests.length > 0 }))
    const signature = JSON.stringify([getLocale(), rows])
    if (signature === listVersion) return
    listVersion = signature
    panel.querySelector('[data-count]')!.textContent = agents.length ? String(agents.length) : ''
    commit(listRoot, h(ChildAgentList, { rows, onSelect: select }))
  }
  function clearDetailPaint() {
    // Direct React content releases its own effects; native tool islands also
    // detach complete subtrees before their nested rich roots finish cleanup.
    disposeRichContent(body)
    disposeRichContent(streamContent)
    commit(receiptRoot, null)
    commit(transcriptRoot, null)
    commit(streamRoot, null)
    receiptPaint = undefined
    transcriptPaint = undefined
    streamPaint = undefined
    receiptHost.hidden = true
    stream.hidden = true
  }
  function paintTranscript(state: ViewState, agent = active()) {
    if (!visible || detail.hidden || !selected) return
    const follow = scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 90
    if (state.projectionDirty) {
      state.projected = projectChildTranscript([...state.records.values()].sort((a, b) => a.sequence - b.sequence))
      state.projectionDirty = false
    }
    const resultText = agent && agent.state !== 'running' ? agent.finalText?.trim() || (agent.error ? t('child.incomplete', { error: agent.error }) : '') : ''
    const key = keyFor()
    if (!transcriptPaint || transcriptPaint.key !== key || transcriptPaint.items !== state.projected || transcriptPaint.resultText !== resultText) {
      transcriptPaint = { key, items: state.projected, resultText }
      commit(transcriptRoot, h(ChildAgentTranscript, { key, items: state.projected, resultText, summarize: childToolSummary, ui: state.ui }))
    }
    more.hidden = !state.more; more.disabled = state.loading; loading.hidden = !state.loading
    if (follow) scroll.scrollTop = scroll.scrollHeight
  }
  function syncComposer(agent: ChildAgentSnapshot) {
    if (!visible || detail.hidden) return
    composer.hidden = agent.state === 'closed'
    textarea.placeholder = agent.state === 'running' ? t('child.followupRunning', { name: agent.name }) : t('child.followupStopped', { name: agent.name })
    panel.querySelector<HTMLButtonElement>('[data-send]')!.disabled = busy || !textarea.value.trim()
  }
  function paintAgent(agent: ChildAgentSnapshot) {
    if (!visible || detail.hidden || !selected) return
    const signature = JSON.stringify([agent.agentId, agent.name, agent.roleLabel, agent.color, agent.mode, agent.model, agent.reasoning, status(agent)])
    if (signature !== headerVersion) {
      headerVersion = signature; title.replaceChildren(identity(agent))
      model.textContent = agent.model + (agent.reasoning?.effort ? ' · ' + agent.reasoning.effort : '')
      model.title = model.textContent
      panel.querySelector('[data-mode]')!.textContent = agent.mode === 'read_only' ? t('child.mode.readOnly') : t('child.mode.inherited')
      panel.querySelector('[data-status]')!.textContent = status(agent)
    }
    panel.querySelector<HTMLButtonElement>('[data-stop]')!.hidden = agent.state !== 'running'
    panel.querySelector<HTMLButtonElement>('[data-shutdown]')!.hidden = agent.state === 'closed'
    syncComposer(agent)
    const state = viewFor()
    const receipt = agent.receipt ?? state.receipt
    const worktreeBranch = receipt?.worktree?.branchName || (agent.isolation === 'worktree' ? agent.worktreeBranch : undefined)
    if (receipt || worktreeBranch) {
      receiptHost.hidden = false
      const nextReceiptPaint = JSON.stringify([getLocale(), receipt, worktreeBranch])
      if (receiptPaint !== nextReceiptPaint) {
        receiptPaint = nextReceiptPaint
        commit(receiptRoot, h(ChildAgentReceiptBanner, { receipt, worktreeBranch, onOpenFile: openReceiptFile }))
      }
    } else {
      receiptHost.hidden = true
      if (receiptPaint !== undefined) {
        receiptPaint = undefined
        commit(receiptRoot, null)
      }
    }
    const followStream = scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 90
    const streamingText = agent.streamingText || ''
    stream.hidden = !streamingText
    if (streamPaint !== streamingText) {
      streamPaint = streamingText
      commit(streamRoot, streamingText ? h(ReactMarkdown, { key: keyFor(), source: streamingText, streaming: true }) : null)
    }
    paintTranscript(state, agent)
    if (followStream) scroll.scrollTop = scroll.scrollHeight
    const requests = JSON.stringify(agent.pendingRequests)
    if (requests !== approvalsVersion) {
      approvalsVersion = requests; toolbar.replaceChildren()
      for (const request of agent.pendingRequests) {
        const row = document.createElement('div'), text = document.createElement('p'); text.textContent = request.question; row.append(text)
        for (const choice of request.options || ['allow-once', 'deny']) {
          const label = ({ 'allow-once': t('child.allowOnce'), 'allow-run': t('child.allowRun'), 'allow-session': t('child.allowSession'), deny: t('child.deny') } as Record<string, string>)[choice] || choice
          row.append(button(label, () => void action('respond', choice, request.id)))
        }
        toolbar.append(row)
      }
    }
  }
  async function refresh() {
    if (!selected || disposed || !visible) return
    const owner = conversationId, target = selected, key = keyFor(owner, target), state = viewFor(key)
    if (state.loading) return
    state.loading = true; state.failure = ''; loading.hidden = false; more.disabled = true
    try {
      const result: ChildAgentDetail = await bridge.readChildSession(owner, target, state.cursor)
      if (disposed) return
      const externalReceipt = (result as ChildAgentDetail & { result?: { receipt?: SubAgentHandoffReceipt } }).result?.receipt
      if (externalReceipt) state.receipt = externalReceipt
      else if (result.agent.receipt) state.receipt = result.agent.receipt
      for (const item of result.items) state.records.set(item.sequence, item)
      if (result.items.length) state.projectionDirty = true
      state.cursor = result.items.length ? Math.max(state.cursor, ...result.items.map(item => item.sequence + 1)) : state.cursor
      state.more = result.nextCursor !== undefined; state.revision = result.agent.revision
      if (key !== keyFor() || !visible) return
      fail(''); paintAgent(active() && active()!.revision > result.agent.revision ? active()! : result.agent)
    } catch (failure) {
      state.failure = failure instanceof Error ? failure.message : String(failure)
      if (key === keyFor()) fail(state.failure)
    } finally {
      state.loading = false
      if (!disposed && key === keyFor() && visible) {
        loading.hidden = true; more.disabled = false
        // Coalesce snapshots received while fetching. Loading more history is
        // explicit; a newer live revision must not be dropped by an old fetch.
        if (!state.failure && active() && active()!.revision > state.revision) queueMicrotask(() => void refresh())
      }
    }
  }
  function showList() {
    saveView(); selected = ''; renderKey = ''; list.hidden = false; detail.hidden = true; menu.open = false
    if (visible) { clearDetailPaint(); renderList() }
  }
  function select(agentId: string, restoring = false) {
    const changed = visible && !restoring && selected !== agentId
    if (!restoring) saveView()
    selected = agentId; list.hidden = true; detail.hidden = false; menu.open = false
    const state = viewFor(), key = keyFor()
    if (renderKey !== key) { renderKey = key; clearDetailPaint() }
    textarea.value = state.draft; fail(state.failure); headerVersion = ''; approvalsVersion = ''
    const agent = active(); if (agent) paintAgent(agent)
    paintTranscript(state); scroll.scrollTop = state.scrollTop
    if (changed) revealNavigatedView(detail)
    if (visible) void refresh()
  }
  async function action(kind: 'followup' | 'interrupt' | 'close' | 'respond', message?: string, requestId?: string) {
    if (!selected || busy) return
    const owner = conversationId, target = selected, key = keyFor(), sentDraft = textarea.value
    busy = true; menu.open = false; fail('')
    try {
      const result = await bridge.controlChildSession({ conversationId: owner, agentId: target, action: kind, message, requestId })
      if (disposed) return
      agents = agents.map(agent => agent.agentId === result.agentId ? result : agent)
      if (kind === 'followup' && viewFor(key).draft === sentDraft) viewFor(key).draft = ''
      if (key === keyFor()) {
        if (kind === 'followup' && textarea.value === sentDraft) textarea.value = ''
        paintAgent(result); await refresh()
      }
    } catch (failure) { if (!disposed && key === keyFor()) fail(failure instanceof Error ? failure.message : String(failure)) }
    finally { busy = false; if (!disposed && active()) paintAgent(active()!) }
  }
  function backToList() {
    const changed = visible && Boolean(selected)
    showList()
    if (changed) revealNavigatedView(list)
  }
  entry.onclick = () => { backToList(); host.open() }
  panel.querySelector<HTMLButtonElement>('[data-back]')!.onclick = backToList
  panel.querySelector<HTMLButtonElement>('[data-stop]')!.onclick = () => void action('interrupt')
  panel.querySelector<HTMLButtonElement>('[data-shutdown]')!.onclick = () => void action('close')
  more.onclick = () => void refresh()
  textarea.oninput = () => { viewFor().draft = textarea.value; textarea.style.height = 'auto'; textarea.style.height = Math.min(100, textarea.scrollHeight) + 'px'; if (active()) syncComposer(active()!) }
  textarea.onkeydown = event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); composer.requestSubmit() } }
  composer.onsubmit = event => { event.preventDefault(); if (textarea.value.trim()) void action('followup', textarea.value.trim()) }
  return {
    mount(container: HTMLElement) {
      if (disposed) return
      const returning = !visible || panel.parentElement !== container
      visible = true
      if (panel.parentElement !== container) {
        for (const child of Array.from(container.childNodes)) { disposeRichContent(child); child.remove() }
        container.append(panel)
      }
      if (returning) { if (selected) select(selected, true); else showList() }
    },
    hide() {
      if (!visible) return
      saveView(); visible = false
      // Unmount rich children once to cancel pending idle work. Subsequent
      // hidden snapshots only update data; reopening paints the current view.
      clearDetailPaint()
    },
    update(owner: string, snapshots: ChildAgentSnapshot[]) {
      if (disposed) return
      if (owner !== conversationId) {
        saveView(); selected = ''; renderKey = ''; listVersion = ''; headerVersion = ''; approvalsVersion = ''; list.hidden = false; detail.hidden = true
        if (visible) clearDetailPaint()
      }
      conversationId = owner; agents = snapshots; strip.hidden = !snapshots.length
      const running = snapshots.filter(agent => agent.state === 'running').length
      entry.querySelector('span')!.textContent = running
        ? t('child.countRunning', { count: formatNumber(snapshots.length), running: formatNumber(running) })
        : `${t('child.count', { count: formatNumber(snapshots.length) })} · ${t('child.viewActivity')}`
      if (selected && !active()) showList()
      renderList()
      const agent = active()
      if (agent && visible) { paintAgent(agent); if (agent.revision !== viewFor().revision) void refresh() }
    },
    destroy() {
      if (disposed) return
      disposed = true; visible = false
      disposeRichContent(panel)
      // Keep detached root containers intact until React releases its children.
      strip.remove(); panel.remove(); views.clear()
      queueMicrotask(() => { listRoot.unmount(); receiptRoot.unmount(); transcriptRoot.unmount(); streamRoot.unmount() })
    },
  }
}
