import './toolResultView.css'
import { createBrandIcon } from './brandIcons'
import type { AgentAttachment, ChangeSummary, TaskFlowNode, ToolCall, ToolResult, ToolResultData } from '@fluxos/presentation'
import { toolResultExecutionStatus } from '@fluxos/presentation'
import { t, type MessageKey } from '@fluxagent/i18n'
import { copyContentButton } from './sourceView'
import { createRetrievalView, type RetrievalViewOptions } from './retrievalView'
import { commandProcessLabel, toolActivityStatus, toolActivitySummary } from './toolActivityPresentation'
import { createToolResultDisclosure, restoreToolResultDisclosures } from './toolResultDisclosure'
import { scrollFadeEdges } from './scrollFade'

export interface ToolResultViewOptions extends RetrievalViewOptions {
  renderMarkdown(host: HTMLElement, source: string): void
  renderDiffPreview(host: HTMLElement, change: ChangeSummary): void
  onPreviewDiff?: (change: ChangeSummary) => void
  onOpenBrowser?: () => void
  createImagePreview?: (attachment: AgentAttachment) => HTMLElement
  status?: TaskFlowNode['status']
}

function textElement(tag: string, text: string, className = ''): HTMLElement {
  const element = document.createElement(tag)
  element.className = className
  element.textContent = text
  return element
}

function safeUrl(value: string): string | undefined {
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) ? url.href : undefined
  } catch { return undefined }
}

function link(title: string, url: string): HTMLElement {
  const href = safeUrl(url)
  if (!href) return textElement('span', title)
  const anchor = document.createElement('a')
  anchor.href = href
  anchor.target = '_blank'
  anchor.rel = 'noopener noreferrer'
  anchor.title = href
  anchor.textContent = title || new URL(href).hostname
  anchor.append(createBrandIcon('external', { width: 12, height: 12, 'aria-hidden': 'true' }))
  return anchor
}

export function cleanResultText(value: string): string {
  return value
    .replace(/<\s*(tool_retry_hint|runtime_context|additional_instructions|recent_files)\b[^>]*>[\s\S]*?(?:<\s*\/\s*\1\s*>|$)/gi, '')
    .replace(/\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001B\\))/g, '')
    .trim()
}

const STATUS_LABELS: Record<string, MessageKey> = {
  running: 'toolResult.status.running', completed: 'toolResult.status.completed', failed: 'toolResult.status.failed',
  exited: 'toolResult.status.exited', waiting: 'toolResult.status.waiting', pending: 'toolResult.status.pending',
  paused: 'toolResult.status.paused', cancelled: 'toolResult.status.cancelled', interrupted: 'toolResult.status.interrupted',
  stopped: 'toolResult.status.stopped',
}

const FIELD_LABELS: Record<string, MessageKey> = {
  title: 'toolResult.field.name', name: 'toolResult.field.name', description: 'toolResult.field.description',
  path: 'toolResult.field.path', url: 'toolResult.field.url', status: 'toolResult.field.status',
  message: 'toolResult.field.message', text: 'toolResult.field.text', content: 'toolResult.field.content',
  summary: 'toolResult.field.summary', detail: 'toolResult.field.detail', error: 'toolResult.field.error',
  reason: 'toolResult.field.reason', source: 'toolResult.field.source', query: 'toolResult.field.query',
  count: 'toolResult.field.count', total: 'toolResult.field.total', label: 'toolResult.field.label',
  files: 'toolResult.field.files', items: 'toolResult.field.items', results: 'toolResult.field.results',
  tasks: 'toolResult.field.tasks', tools: 'toolResult.field.tools', matches: 'toolResult.field.matches',
  branch: 'toolResult.field.branch', author: 'toolResult.field.author', subject: 'toolResult.field.subject',
  createdAt: 'toolResult.field.createdAt', updatedAt: 'toolResult.field.updatedAt', objective: 'toolResult.field.objective',
  progress: 'toolResult.field.progress', success: 'toolResult.field.success', ok: 'toolResult.field.ok', selected: 'toolResult.field.selected',
}
const INTERNAL_FIELDS = new Set(['id', 'callid', 'toolcallid', 'sessionid', 'tabid', 'schemaversion', 'inputschema', 'metadata', 'debug', 'diagnostics', 'token', 'apikey', 'authorization', 'requestid', 'observationid', 'runid', 'turnid', 'conversationid', 'traceid', 'createdat', 'updatedat', 'elapsedms', 'durationms'])

function resultFields(value: Record<string, unknown>): Array<[string, unknown]> {
  return Object.entries(value).filter(([key, content]) => content !== undefined && content !== null
    && !INTERNAL_FIELDS.has(key.replaceAll('_', '').toLowerCase())
    && !(['ok', 'success'].includes(key) && content === true))
}

function longResultText(text: string): boolean {
  return text.length > 480 || text.split('\n').length > 6 || text.includes('```')
}

function scrollable(element: HTMLElement, label: string): HTMLElement {
  element.classList.add('tool-result-scroll')
  element.tabIndex = 0
  element.setAttribute('role', 'region')
  element.setAttribute('aria-label', label)
  return element
}

function appendResultText(host: HTMLElement, text: string, options: ToolResultViewOptions): void {
  const cleaned = cleanResultText(text)
  if (!cleaned) return
  const content = document.createElement('div')
  content.className = 'tool-result-prose'
  options.renderMarkdown(content, cleaned)
  host.append(scrollable(content, t('toolResult.resultRegion')))
}

/** Unknown tool payloads stay available without turning their internal schema into UI. */
function appendRawResult(host: HTMLElement, value: unknown): void {
  const raw = JSON.stringify(value, (key, entry: unknown) => {
    if (/^(token|api_?key|authorization|password|secret|access_?token|refresh_?token)$/i.test(key)) return t('toolResult.hidden')
    return typeof entry === 'string' ? cleanResultText(entry) : entry
  }, 2)
  if (!raw) return
  const disclosure = createToolResultDisclosure('raw-result', t('toolResult.rawResult'), body => {
    body.append(scrollable(textElement('pre', raw, 'tool-result-raw'), t('toolResult.rawResult')))
  })
  disclosure.classList.add('tool-result-raw-disclosure')
  host.append(disclosure)
}

function renderStructured(host: HTMLElement, value: unknown, options: ToolResultViewOptions, depth = 0): void {
  if (typeof value === 'string') {
    const content = document.createElement('div')
    content.className = 'tool-result-prose'
    options.renderMarkdown(content, value)
    host.append(content)
    return
  }
  if (Array.isArray(value)) {
    if (!value.length) { host.append(textElement('p', t('toolResult.noResults'), 'tool-result-empty')); return }
    const list = document.createElement('ul')
    list.className = 'tool-result-items'
    for (const item of value) {
      const row = document.createElement('li')
      renderStructured(row, item, options, depth + 1)
      list.append(row)
    }
    host.append(list)
    return
  }
  if (value && typeof value === 'object') {
    const fields = resultFields(value as Record<string, unknown>)
    const list = document.createElement('dl')
    list.className = 'tool-result-fields'
    for (const [key, content] of fields) {
      if (content === undefined || content === null || depth > 4) continue
      const label = textElement('dt', FIELD_LABELS[key] ? t(FIELD_LABELS[key]) : key.replaceAll('_', ' '))
      const detail = document.createElement('dd')
      if (typeof content === 'boolean') detail.append(textElement('span', content ? t('toolResult.yes') : t('toolResult.no')))
      else if (key === 'status' && typeof content === 'string') detail.append(textElement('span', STATUS_LABELS[content] ? t(STATUS_LABELS[content]) : content))
      else if (key === 'url' && typeof content === 'string') detail.append(link(content, content))
      else renderStructured(detail, content, options, depth + 1)
      list.append(label, detail)
    }
    host.append(list)
    return
  }
  if (value !== undefined && value !== null) host.append(textElement('span', String(value)))
}

function commandSection(host: HTMLElement, label: string): { section: HTMLElement; header: HTMLElement } {
  const section = document.createElement('section')
  section.className = 'tool-command-section'
  const header = document.createElement('div')
  header.className = 'tool-command-heading'
  header.append(textElement('span', label, 'tool-command-label'))
  section.append(header)
  host.append(section)
  return { section, header }
}

function commandPanel(host: HTMLElement): HTMLElement {
  const panel = document.createElement('div')
  panel.className = 'tool-command-panel'
  panel.tabIndex = 0
  panel.setAttribute('role', 'region')
  panel.setAttribute('aria-label', t('toolResult.commandDetails'))
  const content = document.createElement('div')
  content.className = 'tool-command-panel-content'
  panel.append(content)
  host.append(panel)
  const sync = () => {
    const edges = scrollFadeEdges(panel)
    panel.classList.toggle('has-overflow', edges.top || edges.bottom)
    panel.classList.toggle('can-scroll-up', edges.top)
    panel.classList.toggle('can-scroll-down', edges.bottom)
  }
  panel.addEventListener('scroll', sync, { passive: true })
  if (typeof window !== 'undefined') {
    let frame: number | undefined
    const schedule = () => {
      if (frame !== undefined) return
      frame = window.requestAnimationFrame(() => { frame = undefined; sync() })
    }
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => {
      if (!panel.isConnected) {
        observer?.disconnect()
        if (frame !== undefined) window.cancelAnimationFrame(frame)
        frame = undefined
      } else schedule()
    })
    observer?.observe(panel)
    observer?.observe(content)
    schedule()
  }
  return content
}

/** Preserve the selected command and its reading position when results stream in. */
export function restoreToolResultViewState(previous: HTMLElement, next: HTMLElement): HTMLElement | undefined {
  let focus = restoreToolResultDisclosures(previous, next)
  const before = previous.querySelector<HTMLElement>('.tool-command-panel')
  const after = next.querySelector<HTMLElement>('.tool-command-panel')
  if (before && after) {
    const top = before.scrollTop
    const follow = before.scrollHeight - top - before.clientHeight <= 2
    if (document.activeElement === before) focus = after
    window.requestAnimationFrame(() => {
      if (!after.isConnected) return
      after.scrollTop = follow ? after.scrollHeight : top
      after.dispatchEvent(new Event('scroll'))
    })
  }
  return focus
}

function appendCommandSource(host: HTMLElement, command: string): void {
  const { section, header } = commandSection(host, t('toolResult.executedCommand'))
  header.append(copyContentButton(command, t('toolResult.copyCommand')))
  section.append(textElement('pre', `$ ${cleanResultText(command)}`, 'tool-command-source'))
}

function renderCommand(host: HTMLElement, data: Extract<ToolResultData, { kind: 'command' }>, failed: boolean): void {
  host.classList.add('tool-command')
  host = commandPanel(host)
  if (data.command) appendCommandSource(host, data.command)
  const verification = data.verification
  if (verification) {
    const { section } = commandSection(host, t(`toolResult.verification.${verification.status}`))
    section.dataset.verificationStatus = verification.status
    if (verification.counts) {
      const counts = verification.testFiles
        ? t('toolResult.verification.counts', { ...verification.counts, files: verification.testFiles.total })
        : t('toolResult.verification.assertionCounts', verification.counts)
      section.append(textElement('p', counts, 'tool-result-note'))
      if (verification.runner === 'pytest' && verification.counts.failedSuites) {
        section.append(textElement('p', t('toolResult.verification.collectionErrors', {
          count: verification.counts.failedSuites,
        }), 'tool-result-note'))
      }
    }
    if (verification.sources?.length) {
      section.append(textElement('p', t('toolResult.verification.observed', { observed: verification.sources.map(source => source.path).join(' · ') }), 'tool-result-note'))
    }
    for (const failure of verification.failures ?? []) {
      const location = failure.path ? `${failure.path}${failure.line ? `:${failure.line}` : ''}` : undefined
      section.append(textElement('p', [location, failure.name].filter(Boolean).join(' · '), 'tool-command-stream-label'))
      if (failure.message) section.append(textElement('pre', cleanResultText(failure.message), 'tool-command-error'))
    }
  }
  const { section: output, header } = commandSection(host, t('toolResult.commandOutput'))
  const state = { label: commandProcessLabel(data), failed: data.process.state !== 'running' && data.process.state !== 'exited' }
  header.append(textElement('small', state.label, failed || state.failed ? 'is-error' : ''))
  if ((data.process.state === 'aborted' || data.process.state === 'timed_out') && data.process.termination) {
    const receipt = data.process.termination
    output.append(textElement('p', receipt.status === 'confirmed'
      ? t('toolResult.terminationConfirmed')
      : t('toolResult.terminationUnknown', { error: cleanResultText(receipt.error || 'unknown') }), 'tool-result-note'))
  }
  const stdout = cleanResultText(data.stdout)
  const stderr = cleanResultText(data.stderr || '')
  const error = cleanResultText(data.error || '')
  if (stdout) output.append(textElement('pre', stdout, 'tool-command-log'))
  if (stderr) {
    output.append(textElement('span', t('toolResult.stderr'), 'tool-command-stream-label'))
    output.append(textElement('pre', stderr, 'tool-command-log tool-command-stderr'))
  }
  if (error && error !== stdout && error !== stderr) {
    output.append(textElement('span', t('toolResult.errorInfo'), 'tool-command-stream-label'))
    output.append(textElement('pre', error, 'tool-command-error'))
  }
  if (!stdout && !stderr && !error) output.append(textElement('p', t(data.process.state === 'running' ? 'toolResult.waitingForOutput' : 'toolResult.emptyCommandOutput'), 'tool-command-empty'))
  if (data.truncated) output.append(textElement('p', t('toolResult.partialLog'), 'tool-result-note'))
}

function renderBrowser(host: HTMLElement, value: Record<string, unknown>, options: ToolResultViewOptions): void {
  if (typeof value.url === 'string') host.append(link(String(value.title || value.url), value.url))
  const tabs = Array.isArray(value.tabs) ? value.tabs : []
  for (const tab of tabs) {
    if (!tab || typeof tab !== 'object' || typeof tab.url !== 'string') continue
    const row = document.createElement('article')
    row.className = 'tool-result-item'
    row.append(link(String(tab.title || tab.url), tab.url))
    if (tab.id === value.activeTabId) row.append(textElement('span', t('toolResult.currentPage')))
    host.append(row)
  }
  if (typeof value.text === 'string') {
    const text = value.text
    if (text.trim()) host.append(createToolResultDisclosure('browser-text', t('toolResult.pageContent'), body => {
      // Browser observations are visible page text, not Markdown instructions.
      body.append(textElement('p', text, 'tool-browser-text'))
    }))
  }
  const elements = Array.isArray(value.matches) ? value.matches : Array.isArray(value.elements) ? value.elements : undefined
  if (elements?.length) host.append(createToolResultDisclosure('browser-elements', value.matches ? t('toolResult.matchedControls') : t('toolResult.pageControls'), body => {
    const list = document.createElement('div')
    list.className = 'tool-browser-elements'
    const roles: Record<string, MessageKey> = { button: 'toolResult.control.button', link: 'toolResult.control.link', textbox: 'toolResult.control.textbox', checkbox: 'toolResult.control.checkbox', radio: 'toolResult.control.radio', combobox: 'toolResult.control.combobox', heading: 'toolResult.control.heading', tab: 'toolResult.control.tab', menuitem: 'toolResult.control.menuitem', option: 'toolResult.control.option', img: 'toolResult.control.img' }
    for (const element of elements) {
      if (!element || typeof element !== 'object') continue
      const row = document.createElement('div')
      row.append(textElement('small', t(roles[element.role] || 'toolResult.control.other')))
      row.append(textElement('span', String(element.name || element.description || t('toolResult.unnamed'))))
      if (element.disabled) row.append(textElement('small', t('toolResult.unavailable')))
      else if (typeof element.checked === 'boolean') row.append(textElement('small', element.checked ? t('toolResult.selected') : t('toolResult.notSelected')))
      list.append(row)
    }
    body.append(list)
  }))
  if (value.passed === false) host.append(textElement('p', t('toolResult.checkFailed'), 'tool-command-error'))
  if (value.truncated === true) host.append(textElement('p', t('toolResult.partialPage'), 'tool-result-note'))
  for (const [key, messageKey] of [['console', 'toolResult.console'], ['network', 'toolResult.network']] as const) {
    const entries = value[key]
    if (Array.isArray(entries) && entries.length) host.append(createToolResultDisclosure(`browser-${key}`, t(messageKey), body => renderStructured(body, entries, options)))
  }
  if (options.onOpenBrowser) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'tool-result-open'
    button.append(createBrandIcon('external', { width: 14, height: 14, 'aria-hidden': 'true' }), document.createTextNode(t('toolResult.openPage')))
    button.onclick = options.onOpenBrowser
    host.append(button)
  }
}

function renderPatch(host: HTMLElement, data: Extract<ToolResultData, { kind: 'patch' }>): void {
  host.dataset.patchStatus = data.status
  const label = t(`toolResult.patch.${data.status}` as MessageKey)
  const detail = t('toolResult.patch.detail', { committed: data.committed.length, pending: data.pending.length, unknown: data.unknown.length })
  host.append(textElement('strong', label), textElement('p', detail, 'tool-result-note'))
  if (data.failure) {
    host.append(textElement('p', `${t(`toolResult.patch.stage.${data.failure.stage}` as MessageKey)}: ${data.failure.message}`, 'tool-command-error'))
    host.append(textElement('p', t('toolResult.patchRetained'), 'tool-result-note'))
  }
  for (const [key, labelKey, effects] of [['unknown', 'toolResult.unknownOutcome', data.unknown], ['committed', 'toolResult.committed', data.committed], ['pending', 'toolResult.notCommitted', data.pending]] as const) {
    if (!effects.length) continue
    const group = document.createElement('section')
    group.dataset.patchEffects = key
    group.append(textElement('strong', `${t(labelKey)} (${effects.length})`))
    for (const effect of effects) {
      const row = document.createElement('div')
      row.className = 'tool-result-item'
      row.append(textElement('span', effect.action === 'write' ? t('toolResult.write') : t('toolResult.delete')), textElement('code', effect.displayPath))
      row.title = effect.path
      group.append(row)
    }
    host.append(group)
  }
}

export function createToolResultView(call: ToolCall, result: ToolResult | undefined, options: ToolResultViewOptions): HTMLElement {
  options = { ...options, status: toolActivityStatus({ status: options.status || 'running', settled: false }, result) }
  const host = createToolResultContent(call, result, options)
  host.dataset.resultCallId = call.id
  if (result?.operation) {
    const receipt = result.operation
    host.dataset.operationState = receipt.state
    host.dataset.operationReplay = receipt.replay
  }
  if (result?.outputSource) {
    const source = result.outputSource
    host.append(createToolResultDisclosure('output-source', t('toolResult.rawRecord'), body => {
      body.append(textElement('p', t('toolResult.outputRange', { start: source.offset, end: source.endOffset, total: source.totalChars }), 'tool-result-note'))
    }))
  }
  if (result?.recovery) {
    host.dataset.toolEffects = result.recovery.effects
  }
  // Evidence belongs to the result, including failed/partial/command outcomes.
  const previews = (result?.attachments || []).flatMap(attachment => attachment.type === 'image' && options.createImagePreview
    ? [options.createImagePreview(attachment)] : [])
  if (previews.length) host.append(...previews)
  if (result?.interruption) {
    const status = result.interruption.kind === 'pause' ? t('toolResult.operationStoppedPause') : t('toolResult.operationStopped')
    host.prepend(textElement('p', status, 'tool-result-note'))
  }
  return host
}

function createToolResultContent(call: ToolCall, result: ToolResult | undefined, options: ToolResultViewOptions): HTMLElement {
  const host = document.createElement('section')
  host.className = 'tool-result-view'
  const output = cleanResultText(result?.output || '')
  const data = result?.data
  if (!result) {
    const command = call.name === 'run_command' && typeof call.arguments.command === 'string' ? call.arguments.command : ''
    const target = String(call.arguments.path || call.arguments.command || call.arguments.query || call.arguments.pattern || call.arguments.url || '')
    if (command) {
      host.classList.add('tool-command')
    } else if (target) host.append(textElement('p', target, 'tool-result-target'))
    const commandContent = command ? commandPanel(host) : host
    if (command) appendCommandSource(commandContent, command)
    const message = options.status === 'completed' ? t('toolResult.operationCompleteEmpty')
      : options.status === 'failed' ? t('toolResult.operationFailedEmpty')
        : options.status === 'cancelled' || options.status === 'interrupted' ? t('toolResult.operationStopped')
          : options.status === 'paused' ? t('toolResult.operationPaused')
            : options.status === 'waiting' ? t('toolResult.waiting') : t('toolResult.executing')
    const output = command ? commandSection(commandContent, t('toolResult.commandOutput')).section : host
    output.append(textElement('p', message, 'tool-result-empty'))
    return host
  }
  if (data?.kind === 'command') { renderCommand(host, data, Boolean(result && toolResultExecutionStatus(result) === 'failed')); return host }
  if (data?.kind === 'verification_check') {
    host.dataset.verificationCheck = data.status
    host.append(textElement('p', t(`toolResult.verification.check.${data.status}`), 'tool-result-note'))
    const paths = [...data.changedPaths, ...data.unavailablePaths]
    if (paths.length) host.append(textElement('p', paths.join(' · '), 'tool-result-target'))
    if (result.output) host.append(createToolResultDisclosure('verification-log', t('toolResult.rawRecord'), body => {
      body.append(textElement('pre', result.output, 'tool-command-log'))
    }))
    return host
  }
  if (call.name === 'run_command' && result.isError && !data) {
    host.classList.add('tool-command')
    const content = commandPanel(host)
    if (typeof call.arguments.command === 'string' && call.arguments.command) appendCommandSource(content, call.arguments.command)
    const { section, header } = commandSection(content, t('toolResult.commandOutput'))
    if (options.status && STATUS_LABELS[options.status]) header.append(textElement('small', t(STATUS_LABELS[options.status]), result.isError ? 'is-error' : ''))
    if (output) section.append(textElement('pre', output, 'tool-command-log tool-command-stderr'))
    else section.append(textElement('p', t('toolResult.emptyCommandOutput'), 'tool-command-empty'))
    return host
  }
  if (data?.kind === 'patch') {
    renderPatch(host, data)
    if (typeof call.arguments.patch === 'string' && call.arguments.patch.trim()) {
      const patch = document.createElement('div')
      patch.className = 'tool-patch-source tool-result-scroll'
      patch.setAttribute('aria-label', t('toolResult.patch'))
      patch.tabIndex = 0
      options.renderMarkdown(patch, '```diff\n' + call.arguments.patch + '\n```')
      host.append(patch)
    }
    return host
  }
  if (data?.kind === 'tasks') {
    host.dataset.taskMutationStatus = data.status
    host.append(textElement('strong', toolActivitySummary(call, result)))
    renderStructured(host, data.tasks.map(task => ({ title: task.title, status: task.status, progress: task.progress })), options)
    for (const failure of data.failures) host.append(textElement('p', t('toolResult.taskFailure', { index: failure.index + 1, message: failure.message }), 'tool-command-error'))
    return host
  }
  if (result?.isError && !result.interruption) {
    host.classList.add('tool-result-error')
    host.append(createBrandIcon('alert', { width: 16, height: 16, 'aria-hidden': 'true' }))
    const copy = document.createElement('div')
    copy.append(textElement('strong', toolActivitySummary(call, result)))
    const location = String(call.arguments.path || call.arguments.query || call.arguments.pattern || '')
    if (location) copy.append(textElement('code', location))
    const message = output.replace(/^Error:\s*/i, '')
    copy.append(scrollable(textElement('p', message), t('toolResult.errorScroll')))
    host.append(copy)
    return host
  }
  if (call.name === 'read_tool_result' && result.outputSource) {
    host.append(textElement('pre', result.output, 'tool-command-log'), copyContentButton(result.output, t('toolResult.copySnippet')))
    return host
  }
  if (call.name.startsWith('browser__') && result) {
    let value: unknown
    try { value = JSON.parse(output) } catch { /* Historical operations can return plain text. */ }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      renderBrowser(host, value as Record<string, unknown>, options)
      if (!host.childElementCount && !result.interruption) host.append(textElement('p', t('toolResult.operationComplete'), 'tool-result-empty'))
      return host
    }
  }
  if (result?.retrieval) { host.append(createRetrievalView(result.retrieval, options)); return host }
  if (result?.changeSummary) {
    host.classList.add('tool-change-result')
    const change = result.changeSummary
    // The diff mounts its own React root; sharing the host would let that root replace the sibling controls.
    const diff = document.createElement('div')
    diff.className = 'tool-change-diff'
    host.append(diff)
    options.renderDiffPreview(diff, change)
    if (options.onPreviewDiff) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'tool-result-open'
      button.append(createBrandIcon('external', { width: 14, height: 14, 'aria-hidden': 'true' }), document.createTextNode(t('toolResult.diffPreview')))
      button.onclick = () => options.onPreviewDiff?.(result.changeSummary!)
      host.append(button)
    }
    return host
  }
  if (data?.kind === 'repository') {
    const snapshot = data.snapshot
    const header = document.createElement('div')
    header.className = 'tool-repository-heading'
    header.append(createBrandIcon('git', { width: 15, height: 15, 'aria-hidden': 'true' }), textElement('strong', snapshot.branch || t('activity.summary.repositoryDetached')))
    if (snapshot.clean) header.append(textElement('span', t('toolResult.repositoryClean')))
    host.append(header)
    const list = document.createElement('div')
    list.className = 'tool-repository-files'
    for (const file of snapshot.files) {
      const row = document.createElement('div')
      const path = textElement('code', file.path)
      path.title = file.path
      row.append(options.createResourceIcon?.(file.path, false) || createBrandIcon('file', { width: 14, height: 14, 'aria-hidden': 'true' }), path)
      const statusKey = file.conflicted ? 'toolResult.repositoryConflict' : file.untracked ? 'toolResult.repositoryUntracked' : file.staged && file.unstaged ? 'toolResult.repositoryPartiallyStaged' : file.staged ? 'toolResult.repositoryStaged' : 'toolResult.repositoryModified'
      row.append(textElement('span', t(statusKey)))
      list.append(row)
    }
    host.append(list)
    return host
  }
  if (data?.kind === 'web_search') {
    const list = document.createElement('div')
    list.className = 'tool-web-sources'
    for (const [index, source] of data.response.results.entries()) {
      const article = document.createElement('article')
      const title = link(source.title || source.url, source.url)
      if (source.snippet) article.append(createToolResultDisclosure(`web-source:${index}:${source.url}`, title, body => body.append(textElement('p', source.snippet!))))
      else article.append(title)
      list.append(article)
    }
    host.append(list)
    if (!data.response.results.length) host.append(textElement('p', t('toolResult.noWebPages'), 'tool-result-empty'))
    if (data.response.partial) host.append(textElement('p', t('toolResult.partialSearch'), 'tool-result-note'))
    return host
  }
  if (data?.kind === 'web_fetch') {
    for (const [index, page] of data.response.pages.entries()) {
      const article = document.createElement('article')
      article.className = 'tool-web-page'
      article.append(createToolResultDisclosure(`web-page:${index}:${page.url}`, link(page.title || page.url, page.finalUrl || page.url), body => {
        const text = document.createElement('div')
        text.className = 'tool-web-page-text'
        options.renderMarkdown(text, page.text)
        body.append(text)
        if (page.truncated) body.append(textElement('small', t('toolResult.partialWebpage')))
      }))
      host.append(article)
    }
    for (const failure of data.response.failures) host.append(textElement('p', `${failure.url}：${failure.error}`, 'tool-result-note'))
    return host
  }
  if (data?.kind === 'items') {
    if (!data.items.length) host.append(textElement('p', t('toolResult.noResults'), 'tool-result-empty'))
    for (const [index, item] of data.items.entries()) {
      const row = document.createElement('article')
      row.className = 'tool-result-item'
      const longTitle = item.title.length > 120 || longResultText(item.title)
      if (item.description || longTitle) {
        const detail = createToolResultDisclosure(`item:${index}:${item.path || item.title.slice(0, 80)}`, item.title.replace(/\s+/g, ' ').trim(), body => {
          if (longTitle) {
            const title = document.createElement('div')
            title.className = 'tool-result-prose'
            options.renderMarkdown(title, item.title)
            body.append(title)
          }
          if (item.description) {
            const description = document.createElement('div')
            description.className = 'tool-result-prose'
            options.renderMarkdown(description, item.description)
            body.append(description)
          }
        })
        if (item.status) detail.querySelector('summary')!.append(textElement('small', STATUS_LABELS[item.status] ? t(STATUS_LABELS[item.status]) : item.status))
        row.append(detail)
      } else {
        row.append(textElement('strong', item.title))
        if (item.status) row.append(textElement('span', STATUS_LABELS[item.status] ? t(STATUS_LABELS[item.status]) : item.status))
      }
      if (item.path) row.title = item.path
      host.append(row)
    }
    return host
  }
  if ((call.name === 'remember' || call.name === 'notify_user') && !result?.interruption) {
    appendResultText(host, String(call.arguments.text || call.arguments.message || output), options)
    return host
  }
  let value: unknown = output
  try { value = JSON.parse(output) } catch { /* Text results render directly. */ }
  if (typeof value === 'string') {
    if (call.name === 'git_diff' || call.name === 'git_show') {
      host.append(scrollable(textElement('pre', value, 'tool-result-raw'), t('toolResult.diff')))
    } else appendResultText(host, value, options)
  } else if (value && typeof value === 'object') {
    const record = !Array.isArray(value) ? value as Record<string, unknown> : undefined
    const primary = record && ['error', 'warning', 'message', 'summary', 'text', 'content', 'title']
      .map(key => record[key]).find(entry => typeof entry === 'string' && cleanResultText(entry))
    if (typeof primary === 'string') appendResultText(host, primary, options)
    appendRawResult(host, value)
  } else if (value !== undefined && value !== null) host.append(textElement('span', String(value)))
  if (!host.childElementCount) host.append(textElement('p', t('toolResult.operationComplete'), 'tool-result-empty'))
  if (options.onOpenBrowser) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'tool-result-open'
    button.append(createBrandIcon('external', { width: 14, height: 14, 'aria-hidden': 'true' }), document.createTextNode(t('toolResult.openPage')))
    button.onclick = options.onOpenBrowser
    host.append(button)
  }
  return host
}
