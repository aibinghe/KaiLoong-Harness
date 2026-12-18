import type { LinearTaskFlowTool } from './linearTaskFlow'
import type { TaskFlowNode } from '@fluxagent/presentation'
import type { RetrievedResource } from '@kailoongos/contracts/retrievalTypes'
import { createBrandIcon } from './brandIcons'
import { formatNumber, t, type MessageKey } from '@fluxagent/i18n'
import { browserToolResultDetail, renderDiffPreview, renderMarkdown } from './richContent'
import { cleanResultText, createToolResultView } from './toolResultView'
import { toolActivityDefinition, toolActivityStatus, toolActivitySummary } from './toolActivityPresentation'

function textElement(tag: string, text: string, className: string): HTMLElement {
  const element = document.createElement(tag)
  element.className = className
  element.textContent = text
  return element
}

/** Titles and subjects accept human text, never serialized tool argument objects. */
function humanText(value: unknown): string {
  if (typeof value !== 'string') return ''
  const text = cleanResultText(value)
  if (/^[[{]/.test(text)) {
    try { if (typeof JSON.parse(text) === 'object') return '' } catch { /* Shell blocks and bracketed filenames are ordinary text. */ }
  }
  return text
}

export function toolLabel(tool: LinearTaskFlowTool): string {
  return humanText(tool.call.arguments.display_title) || toolActivityDefinition(tool.call.name).title
}

function toolSubject(tool: LinearTaskFlowTool): string {
  const { call, result } = tool
  const args = call.arguments
  const path = humanText(args.path) || humanText(args.file_path) || humanText(result?.retrieval?.scope)
  if (call.name === 'read_file') {
    const files = result?.retrieval?.resources.filter(resource => resource.kind === 'file') || []
    return files.length === 1 ? files[0].path : path
  }
  if (call.name === 'run_command' || result?.data?.kind === 'command') {
    return humanText(result?.data?.kind === 'command' ? result.data.command : undefined) || humanText(args.command)
  }
  if (['search_content', 'search_files', 'web_search', 'list_directory', 'code_navigation'].includes(call.name)) {
    return [...new Set([humanText(args.query) || humanText(args.pattern) || humanText(result?.retrieval?.query), path].filter(Boolean))].join(' · ')
  }
  if (call.name.startsWith('browser__')) {
    return humanText(browserToolResultDetail(call.name, result)) || humanText(args.url) || humanText(args.display_detail)
      || humanText(args.selector) || humanText(args.query)
  }
  if (result?.changeSummary) return result.changeSummary.path
  if (result?.data?.kind === 'patch') {
    return [...new Set([...result.data.committed, ...result.data.unknown, ...result.data.pending].map(effect => effect.displayPath))].join(' · ')
  }
  return path || humanText(args.query) || humanText(args.title) || humanText(args.display_detail) || humanText(args.url)
}

function notice(host: HTMLElement, message: string, severity?: 'error'): void {
  if (!message || Array.from(host.querySelectorAll('.execution-tool-notice')).some(element => element.textContent === message)) return
  const element = textElement('p', message, `execution-tool-notice${severity ? ` is-${severity}` : ''}`)
  if (severity === 'error') element.setAttribute('role', 'note')
  host.append(element)
}

function appendRetrievalOutcome(host: HTMLElement, tool: LinearTaskFlowTool, node: TaskFlowNode): void {
  const { result } = tool
  const status = toolActivityStatus(node, result)
  if (result?.isError) {
    notice(host, toolActivitySummary(tool.call, result, status), 'error')
    const error = cleanResultText(result.output)
    if (error) {
      const output = textElement('pre', error, 'execution-tool-error execution-tool-scroll')
      output.tabIndex = 0
      output.setAttribute('role', 'region')
      output.setAttribute('aria-label', t('toolResult.errorInfo'))
      host.append(output)
    }
  } else if (status === 'failed') notice(host, t('toolResult.operationFailedEmpty'), 'error')
  if (result?.interruption || status === 'cancelled' || status === 'interrupted') {
    notice(host, t(result?.interruption?.kind === 'pause' ? 'toolResult.operationStoppedPause' : 'toolResult.operationStopped'))
  } else if (status === 'paused') notice(host, t('toolResult.operationPaused'))
  else if (!result && (status === 'running' || status === 'waiting')) notice(host, t(status === 'waiting' ? 'toolResult.waiting' : 'toolResult.executing'))
}

function appendImages(host: HTMLElement, tool: LinearTaskFlowTool): void {
  for (const attachment of tool.result?.attachments || []) {
    if (attachment.type === 'image' && tool.createImagePreview) host.append(tool.createImagePreview(attachment))
  }
}

type ResourceTarget = Pick<RetrievedResource, 'path' | 'kind' | 'line' | 'column' | 'endLine' | 'endColumn'>
const basename = (path: string) => path.replaceAll('\\', '/').replace(/\/+$/, '').split('/').at(-1) || path

function resourceLocation(resource: ResourceTarget): string {
  const start = resource.line === undefined ? '' : `:${resource.line}${resource.column === undefined ? '' : `:${resource.column}`}`
  const end = resource.endLine === undefined ? '' : `–${resource.endLine}${resource.endColumn === undefined ? '' : `:${resource.endColumn}`}`
  return `${resource.path}${start}${end}`
}

function resourceLink(tool: LinearTaskFlowTool, resource: ResourceTarget, label: string): HTMLButtonElement {
  const file = document.createElement('button')
  file.type = 'button'
  file.className = 'execution-resource-link'
  file.title = resourceLocation(resource)
  file.setAttribute('aria-label', t('executionFlow.resource.open', { path: file.title }))
  file.disabled = !tool.onOpenResource
  file.onclick = () => tool.onOpenResource?.({ path: resource.path, line: resource.line, column: resource.column, endLine: resource.endLine, endColumn: resource.endColumn })
  file.append(textElement('span', label, 'execution-resource-filename'))
  return file
}

/** The main read record has one verb and one filename. Ranges remain in its
 * accessible location and callback, rather than repeating metadata in the row.
 */
function compactRead(tool: LinearTaskFlowTool, resource: ResourceTarget): HTMLElement {
  const row = document.createElement('div')
  row.className = 'execution-compact-resource'
  row.dataset.resourcePath = resource.path
  row.append(textElement('span', t('taskFlow.read.active'), 'execution-resource-verb'))
  const file = resourceLink(tool, resource, basename(resource.path))
  file.classList.add('retrieval-resource-header')
  file.prepend(tool.createResourceIcon?.(resource.path, false) || createBrandIcon('file', { width: 14, height: 14, 'aria-hidden': 'true' }))
  row.append(file)
  return row
}

function resultResource(tool: LinearTaskFlowTool, resource: ResourceTarget): HTMLElement {
  const row = document.createElement('div')
  row.className = 'execution-result-resource'
  row.dataset.resourcePath = resource.path
  const label = resource.path.replaceAll('\\', '/')
  if (resource.kind === 'directory') {
    const directory = textElement('span', `${label.replace(/\/+$/, '')}/`, 'execution-result-directory')
    directory.title = resourceLocation(resource)
    row.append(directory)
  } else row.append(resourceLink(tool, resource, label))
  return row
}

/** Keep captured content through its closing transition, then release it. */
function bindRetrievalDisclosure(details: HTMLDetailsElement, summary: HTMLElement, body: HTMLElement,
  render: () => void, clear: () => void, beforeOpen?: () => void): () => void {
  const clip = document.createElement('div')
  clip.className = 'execution-disclosure-clip'
  clip.append(body)
  details.append(summary, clip)
  let opened = false
  let releaseTimer: number | undefined
  const cancelRelease = () => { if (releaseTimer !== undefined) window.clearTimeout(releaseTimer); releaseTimer = undefined }
  const release = () => { cancelRelease(); if (!opened) clear() }
  const set = (value: boolean) => {
    if (value === opened) return
    cancelRelease()
    if (value) {
      beforeOpen?.()
      render()
      if (details.isConnected) void details.offsetHeight
    } else if (body.contains(document.activeElement)) summary.focus({ preventScroll: true })
    opened = value
    details.open = value
    summary.setAttribute('aria-expanded', String(value))
    clip.inert = !value
    clip.setAttribute('aria-hidden', String(!value))
    if (!value) {
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !details.isConnected) release()
      else releaseTimer = window.setTimeout(release, 220)
    }
  }
  summary.setAttribute('aria-expanded', 'false')
  clip.inert = true
  clip.setAttribute('aria-hidden', 'true')
  summary.addEventListener('click', event => { event.preventDefault(); set(!opened) })
  details.addEventListener('toggle', () => set(details.open))
  details.addEventListener('transitionend', event => {
    if (event.target === details && event.propertyName === 'grid-template-rows' && !opened) release()
  })
  return () => set(false)
}

/** A raw result is materialized only while its explicit disclosure is open. */
function rawOutput(tool: LinearTaskFlowTool): HTMLElement | undefined {
  const source = cleanResultText(tool.result?.output || '')
  if (!source || tool.result?.isError) return
  const details = document.createElement('details')
  details.className = 'execution-retrieval-raw-details'
  const summary = document.createElement('summary')
  summary.textContent = t('toolResult.rawOutput')
  const body = document.createElement('div')
  body.className = 'execution-retrieval-raw-content'
  bindRetrievalDisclosure(details, summary, body, () => {
    if (!body.hasChildNodes()) { const output = textElement('pre', source, 'execution-tool-scroll'); output.tabIndex = 0; body.append(output) }
  }, () => body.replaceChildren())
  return details
}

const RESOURCE_PAGE_SIZE = 20

/** Only a visible page owns resource rows. The immutable capture stays intact. */
function resourcePages(tool: LinearTaskFlowTool, node: TaskFlowNode, resources: readonly ResourceTarget[]) {
  const reading = tool.call.name === 'read_file'
  const body = document.createElement('div')
  body.className = 'execution-resource-page-body'
  const navigation = document.createElement('nav')
  navigation.className = 'execution-stage-pages execution-resource-pages'
  navigation.setAttribute('aria-label', t('executionFlow.resources.pagination'))
  const previous = document.createElement('button')
  previous.type = 'button'
  previous.className = 'ui-button execution-stage-page execution-resource-page'
  previous.dataset.resourcePage = 'previous'
  previous.textContent = t('executionFlow.resources.previous')
  const range = textElement('span', '', 'execution-stage-range')
  range.setAttribute('aria-live', 'polite')
  const next = document.createElement('button')
  next.type = 'button'
  next.className = 'ui-button execution-stage-page execution-resource-page'
  next.dataset.resourcePage = 'next'
  next.textContent = t('executionFlow.resources.next')
  navigation.append(previous, range, next)
  const rows = document.createElement('div')
  rows.className = 'execution-resource-page-rows'
  let start = 0
  const render = () => {
    const focused = document.activeElement
    const end = Math.min(resources.length, start + RESOURCE_PAGE_SIZE)
    previous.disabled = start === 0
    next.disabled = end >= resources.length
    navigation.hidden = resources.length <= RESOURCE_PAGE_SIZE
    range.textContent = t('executionFlow.pagination.range', { start: formatNumber(resources.length ? start + 1 : 0), end: formatNumber(end), total: formatNumber(resources.length) })
    if (navigation.parentElement !== body) {
      const typedWeb = !resources.length && (tool.result?.data?.kind === 'web_search' || tool.result?.data?.kind === 'web_fetch')
      if (reading) {
        // Reads navigate directly to their files; captured contents stay out of the transcript.
      } else if (typedWeb) {
        // Preserve typed page URLs, snippets, failures and captured page text even
        // when the provider did not also return a retrieval resource projection.
        body.append(createToolResultView(tool.call, tool.result, { renderMarkdown, renderDiffPreview,
          onPreviewDiff: tool.onPreviewDiff, onOpenBrowser: tool.onOpenBrowser, createImagePreview: tool.createImagePreview,
          onOpenResource: tool.onOpenResource, createResourceIcon: tool.createResourceIcon, status: node.status }))
      } else {
        appendRetrievalOutcome(body, tool, node)
        const retrieval = tool.result?.retrieval
        if (retrieval && !resources.length && !tool.result?.isError && retrieval.totalIsExact && !retrieval.truncated && !retrieval.incompleteReasons?.length
          && retrieval.navigation?.status !== 'unsupported' && !retrieval.navigation?.issues.length) {
          notice(body, t(retrieval.navigation?.operation === 'diagnostics' ? 'retrieval.noDiagnostics' : 'retrieval.noMatches'))
        }
        const source = cleanResultText(tool.result?.output || '')
        if (!resources.length && source && !tool.result?.isError) {
          const output = textElement('pre', source, 'execution-retrieval-raw-content execution-tool-scroll')
          output.tabIndex = 0
          body.append(output)
        }
        if (!resources.length && !tool.result?.retrieval && tool.result && !source && !tool.result.isError && !tool.result.interruption) notice(body, t('toolResult.operationCompleteEmpty'))
        appendImages(body, tool)
      }
      body.append(rows)
      if (!reading && resources.length) { const raw = rawOutput(tool); if (raw) body.append(raw) }
      body.append(navigation)
    }
    rows.replaceChildren(...resources.slice(start, end).map(resource => reading
      ? compactRead(tool, resource) : resultResource(tool, resource)))
    if (focused === next && next.disabled && !previous.disabled) previous.focus({ preventScroll: true })
    else if (focused === previous && previous.disabled && !next.disabled) next.focus({ preventScroll: true })
  }
  previous.addEventListener('click', () => { start = Math.max(0, start - RESOURCE_PAGE_SIZE); render() })
  next.addEventListener('click', () => { if (start + RESOURCE_PAGE_SIZE < resources.length) { start += RESOURCE_PAGE_SIZE; render() } })
  return { body, render, clear() { rows.replaceChildren(); body.replaceChildren() } }
}

const retrievalClosures = new WeakMap<HTMLDetailsElement, () => void>()

function retrievalDetails(tool: LinearTaskFlowTool, node: TaskFlowNode, resources: readonly RetrievedResource[], label: string, subject: string, fullSubject: string): HTMLDetailsElement {
  const details = document.createElement('details')
  details.className = 'execution-retrieval-details'
  const summary = document.createElement('summary')
  summary.className = 'execution-operation-summary'
  summary.title = fullSubject
  summary.dataset.status = toolActivityStatus(node, tool.result)
  summary.append(textElement('span', label, 'execution-operation-label'))
  if (subject) summary.append(textElement('span', subject, 'execution-operation-subject'))
  const page = resourcePages(tool, node, resources)
  const close = bindRetrievalDisclosure(details, summary, page.body, () => {
    if (!page.body.hasChildNodes()) page.render()
  }, page.clear, () => {
    const stage = details.closest('.execution-stage')
    for (const other of stage?.querySelectorAll<HTMLDetailsElement>('.execution-retrieval-details') || []) {
      if (other !== details && other.open) retrievalClosures.get(other)?.()
    }
  })
  retrievalClosures.set(details, close)
  return details
}

function createRetrievalContent(tool: LinearTaskFlowTool, node: TaskFlowNode): HTMLElement {
  const host = document.createElement('section')
  host.className = 'execution-tool-content execution-retrieval-content'
  host.dataset.status = toolActivityStatus(node, tool.result)
  const reading = tool.call.name === 'read_file'
  const retrieval = tool.result?.retrieval
  const resources = reading ? retrieval?.resources.filter(resource => resource.kind === 'file') || [] : retrieval?.resources || []
  const requestedPath = humanText(tool.call.arguments.path) || humanText(tool.call.arguments.file_path)
  if (reading) {
    const targets = resources.length ? resources : requestedPath ? [{ path: requestedPath, kind: 'file' as const }] : []
    if (targets.length <= RESOURCE_PAGE_SIZE) host.append(...targets.map(resource => compactRead(tool, resource)))
    else {
      const page = resourcePages(tool, node, targets)
      page.render()
      host.append(page.body)
    }
    if (tool.result?.isError) {
      notice(host, toolActivitySummary(tool.call, tool.result, host.dataset.status as TaskFlowNode['status']), 'error')
      notice(host, cleanResultText(tool.result.output), 'error')
    } else if (host.dataset.status === 'failed') notice(host, t('toolResult.operationFailedEmpty'), 'error')
    else if (!targets.length) appendRetrievalOutcome(host, tool, node)
    return host
  }
  const fullSubject = toolSubject(tool)
  const query = humanText(tool.call.arguments.query) || humanText(tool.call.arguments.pattern) || humanText(retrieval?.query)
  const subject = query || fullSubject
  const shortSubject = subject.replace(/\s+/g, ' ').trim()
  const title = [...new Set([humanText(tool.call.arguments.display_title), fullSubject].filter(Boolean))].join('\n')
  host.append(retrievalDetails(tool, node, resources, toolActivityDefinition(tool.call.name).title, shortSubject.length > 80 ? `${shortSubject.slice(0, 79)}…` : shortSubject, title))
  return host
}

function createDirectoryRecord(tool: LinearTaskFlowTool, node: TaskFlowNode): HTMLElement {
  const host = document.createElement('section')
  host.className = 'execution-tool-content execution-retrieval-content'
  const row = document.createElement('div')
  row.className = 'execution-directory-record'
  const path = humanText(tool.result?.retrieval?.scope) || humanText(tool.call.arguments.path) || '.'
  row.title = path
  row.append(textElement('span', toolActivityDefinition('list_directory').title, 'execution-operation-label'),
    textElement('span', basename(path), 'execution-operation-subject'))
  host.dataset.status = toolActivityStatus(node, tool.result)
  if (tool.result?.isError && tool.result.output) row.title += `\n${cleanResultText(tool.result.output)}`
  host.append(row)
  return host
}

const RETRIEVAL_TOOLS = new Set(['read_file', 'search_files', 'search_content', 'code_navigation', 'web_search', 'web_fetch', 'read_web_source'])

export function createExecutionToolContent(tool: LinearTaskFlowTool, node: TaskFlowNode): HTMLElement {
  if (tool.call.name === 'list_directory') return createDirectoryRecord(tool, node)
  if (RETRIEVAL_TOOLS.has(tool.call.name) || tool.result?.retrieval) return createRetrievalContent(tool, node)
  const host = document.createElement('section')
  host.className = 'execution-tool-content'
  // The shared view preserves command exit/termination evidence and browser screenshots.
  const content = createToolResultView(tool.call, tool.result, { renderMarkdown, renderDiffPreview,
    onPreviewDiff: tool.onPreviewDiff, onOpenBrowser: tool.onOpenBrowser, createImagePreview: tool.createImagePreview,
    onOpenResource: tool.onOpenResource, createResourceIcon: tool.createResourceIcon, status: node.status })
  host.append(content)
  // Persistence failure must keep the captured diff together with its error report. The change view already
  // mounts its own diff; its React content is not in the DOM yet, so test for the view rather than its output.
  if (tool.result?.changeSummary && !content.classList.contains('tool-change-result')) {
    const diff = document.createElement('div')
    diff.className = 'execution-captured-diff'
    renderDiffPreview(diff, tool.result.changeSummary)
    host.append(diff)
  }
  const submittedPatch = tool.call.name === 'apply_patch' && typeof tool.call.arguments.patch === 'string' ? tool.call.arguments.patch : ''
  if (submittedPatch.trim()) {
    // Render the exact submitted source literally; Markdown fences inside a patch are file contents.
    content.querySelector('.tool-patch-source')?.remove()
    const patch = document.createElement('section')
    patch.className = 'execution-submitted-patch'
    patch.append(textElement('strong', t('toolResult.patch'), 'execution-submitted-patch-label'))
    const source = textElement('pre', submittedPatch, 'execution-tool-scroll')
    source.tabIndex = 0
    source.setAttribute('role', 'region')
    source.setAttribute('aria-label', t('toolResult.patch'))
    patch.append(source)
    host.append(patch)
  }
  return host
}

function receiptState(tool: LinearTaskFlowTool, node: TaskFlowNode): string {
  const patch = tool.result?.data?.kind === 'patch' ? tool.result.data : undefined
  if (patch?.status === 'unknown' || patch?.unknown.length) return 'unconfirmed'
  const status = toolActivityStatus(node, tool.result)
  if (status === 'failed' || patch?.status === 'failed') return 'failed'
  if (status === 'paused' || status === 'cancelled' || status === 'interrupted') return status
  if (patch?.status === 'partial') return 'partial'
  return status
}

/** What a file-changing tool says about itself on its single collapsed row. */
export interface ExecutionFileFacts {
  /** The file to open when the name is clicked; absent when several files changed. */
  path?: string
  /** Number of files when more than one was touched. */
  count?: number
  added?: number
  removed?: number
  /** Non-success outcome that must stay visible while the row is collapsed. */
  stateKey?: MessageKey
}
const FILE_STATE_KEYS: Record<string, MessageKey> = { unconfirmed: 'toolResult.unknownOutcome', failed: 'toolResult.status.failed',
  partial: 'toolResult.patch.partial', paused: 'toolResult.operationPaused', cancelled: 'toolResult.operationStopped', interrupted: 'toolResult.operationStopped' }
export function executionFileFacts(tool: LinearTaskFlowTool, node: TaskFlowNode): ExecutionFileFacts | undefined {
  const change = tool.result?.changeSummary
  const patch = tool.result?.data?.kind === 'patch' ? tool.result.data : undefined
  if (!change && !patch) return undefined
  const stateKey = FILE_STATE_KEYS[receiptState(tool, node)]
  if (change) return { path: change.path, added: change.addedLines, removed: change.removedLines, stateKey }
  const paths = [...new Set([...patch!.unknown, ...patch!.committed, ...patch!.pending].map(effect => effect.displayPath || effect.path))]
  if (!paths.length && patch!.failure?.path) paths.push(patch!.failure.path)
  if (!paths.length) return stateKey ? { stateKey } : undefined
  return paths.length === 1 ? { path: paths[0], stateKey } : { count: paths.length, stateKey }
}
