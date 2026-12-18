import { createBrandIcon } from './brandIcons'
import type { RetrievalResult, RetrievedResource } from '@kailoongos/contracts/retrievalTypes'
import { formatDateTime, formatNumber, getLocale, t } from '@fluxagent/i18n'
import { copyContentButton } from './sourceView'
import { restoreToolResultDisclosures } from './toolResultDisclosure'

export interface RetrievalFileTarget {
  path: string
  line?: number
  column?: number
  endLine?: number
  endColumn?: number
}

export interface RetrievalViewOptions {
  onOpenResource?: (target: RetrievalFileTarget) => void
  createResourceIcon?: (path: string, directory: boolean) => HTMLElement
}

export function createRetrievalResources(resources: RetrievedResource[], options: RetrievalViewOptions = {}): HTMLElement {
  const host = document.createElement('div')
  host.className = 'retrieval-resources'
  const files = new Map<string, RetrievedResource[]>()
  for (const resource of resources) {
    const entries = files.get(resource.path) || []
    entries.push(resource)
    files.set(resource.path, entries)
  }
  for (const [path, entries] of files) {
    const directory = entries[0].kind === 'directory'
    const root = document.createElement('div')
    root.className = 'retrieval-resource'
    root.dataset.resourcePath = path
    const header = document.createElement(directory ? 'div' : 'button')
    header.className = 'retrieval-resource-header'
    if (header instanceof HTMLButtonElement) {
      header.type = 'button'
      header.setAttribute('aria-label', t('retrieval.openInEditor', { path }))
      header.disabled = !options.onOpenResource
      header.addEventListener('click', () => {
        const entry = entries.find(item => item.line !== undefined) || entries[0]
        options.onOpenResource?.({ path, line: entry.line, column: entry.column, endLine: entry.endLine, endColumn: entry.endColumn })
      })
    }
    header.append(options.createResourceIcon?.(path, directory) || createBrandIcon(directory ? 'folderOpen' : 'file', { width: 15, height: 15, 'aria-hidden': 'true' }))
    const name = document.createElement('span')
    name.className = 'retrieval-resource-name'
    const filename = document.createElement('strong')
    const parts = path.replaceAll('\\', '/').split('/')
    filename.textContent = parts.pop() || path
    const parent = document.createElement('span')
    parent.className = 'retrieval-resource-parent'
    parent.textContent = parts.join('/')
    name.append(filename, parent)
    name.title = path
    const state = document.createElement('span')
    state.className = 'retrieval-resource-state'
    const ranges = [...new Set(entries.filter(entry => entry.state === 'read' && entry.line)
      .map(entry => `${formatNumber(entry.line!)}${entry.endLine && entry.endLine !== entry.line ? `-${formatNumber(entry.endLine)}` : ''}`))]
    const positions = entries.filter(entry => entry.column !== undefined).map(entry => `${formatNumber(entry.line!)}:${formatNumber(entry.column!)}–${formatNumber(entry.endLine!)}:${formatNumber(entry.endColumn!)}`)
    const separator = getLocale() === 'zh-CN' ? '、' : ', '
    state.textContent = positions.length ? positions.join(separator) : ranges.length ? t('retrieval.lines', { ranges: ranges.join(separator) }) : ''
    state.title = state.textContent
    header.append(name, state)
    const diagnostic = entries.flatMap(entry => entry.annotation ? [entry.annotation] : []).join(getLocale() === 'zh-CN' ? '；' : '; ')
    header.title = [path, diagnostic].filter(Boolean).join('\n')
    root.append(header, copyContentButton(path, t('retrieval.copyPath', { path })))
    host.append(root)
  }
  return host
}

export function createRetrievalView(result: RetrievalResult, options: RetrievalViewOptions = {}): HTMLElement {
  return createRetrievalGroupView([result], options)
}

export function createRetrievalGroupView(results: RetrievalResult[], options: RetrievalViewOptions = {}): HTMLElement {
  const host = document.createElement('section')
  host.className = 'linear-tool-results'
  host.append(createRetrievalResources(results.flatMap(result => result.resources), options))
  for (const result of results) {
    if (result.navigation && result.navigation.status !== 'unsupported') {
      const info = result.navigation
      const note = document.createElement('p')
      note.className = 'retrieval-navigation'
      note.textContent = `${info.compilerVersion ? `TypeScript ${info.compilerVersion} · ` : ''}${info.inferredProject ? t('retrieval.inferredProject') : info.projectPath} · ${t('retrieval.navigationHint')}`
      host.append(note)
    }
    if (result.snapshot) {
      const note = document.createElement('p')
      note.className = 'retrieval-snapshot'
      note.textContent = `${t('retrieval.captured')} · ${formatDateTime(result.snapshot.capturedAt)} · ${t('retrieval.cursorValid')} ${formatDateTime(result.snapshot.expiresAt)}. ${t('retrieval.snapshotNote')}`
      host.append(note)
    }
    if (!result.byteRange) continue
    const range = result.byteRange
    const note = document.createElement('p')
    note.className = 'retrieval-partial'
    note.textContent = `${result.scope} · ${t('retrieval.byteRange', { start: formatNumber(range.offset), end: formatNumber(range.endOffset), total: formatNumber(range.totalBytes) })}`
    host.append(note)
  }
  if (results.length && results.every(result => !result.resources.length && result.totalIsExact && !result.truncated
    && !result.incompleteReasons?.length && result.navigation?.status !== 'unsupported' && !result.navigation?.issues.length)) {
    const empty = document.createElement('p')
    empty.className = 'retrieval-empty'
    empty.textContent = results.every(result => result.navigation?.operation === 'diagnostics') ? t('retrieval.noDiagnostics') : t('retrieval.noMatches')
    host.append(empty)
  }
  return host
}

export function replaceRetrievalView(previous: HTMLElement, next: HTMLElement): void {
  const active = previous.contains(document.activeElement) ? document.activeElement : null
  const focusedPath = active?.closest<HTMLElement>('[data-resource-path]')?.dataset.resourcePath
  const focusSelector = active?.classList.contains('evidence-code') ? '.evidence-code'
    : active?.classList.contains('evidence-icon-button') ? '.evidence-icon-button' : '.retrieval-resource-header'
  const scrollHost = previous.closest<HTMLElement>('.linear-tool-body, .linear-tool-group-body, .tool-activity-body-inner')
  const top = scrollHost?.scrollTop || 0
  const detailFocus = restoreToolResultDisclosures(previous, next)
  previous.replaceWith(next)
  detailFocus?.focus({ preventScroll: true })
  if (focusedPath) {
    for (const resource of next.querySelectorAll<HTMLElement>('[data-resource-path]')) {
      if (focusedPath === resource.dataset.resourcePath) resource.querySelector<HTMLElement>(focusSelector)?.focus({ preventScroll: true })
    }
  }
  if (scrollHost) scrollHost.scrollTop = top
}
