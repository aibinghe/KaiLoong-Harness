import { type ChangeSummary } from '@kailoongos/contracts/agentTypes'
import { type ToolResult } from '@kailoongos/contracts/agentTypes'
import { toolActivityDefinition } from './toolActivityPresentation'
import { getLocale, t, type MessageKey } from '@fluxagent/i18n'
import { createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { ReactMarkdown, ReactThinkingContent, ReactDiffPreview } from './richContentReact'
export { ReactMarkdown, ReactThinkingContent, ReactDiffPreview } from './richContentReact'
export { normalizeThinkingContent } from './thinkingContentText'

const INTERNAL_RUNTIME_TOOLS = new Set([
  'set_response_mode',
  'start_background_command', 'read_terminal', 'write_terminal',
  'kill_terminal', 'list_terminals',
])

export function isInternalRuntimeTool(name: string): boolean {
  return INTERNAL_RUNTIME_TOOLS.has(name)
}

interface MountedRichContent { root: Root; generation: number; disposed: boolean }
const richContentRoots = new WeakMap<Node, MountedRichContent>()
let deferredMountDepth = 0

/** Native tool islands created inside a React effect must not recursively flush. */
export function withDeferredRichContentMounts<T>(work: () => T): T {
  deferredMountDepth++
  try { return work() } finally { deferredMountDepth-- }
}
function mountRichContent(container: HTMLElement, content: ReactNode): void {
  let mounted = richContentRoots.get(container)
  if (!mounted) {
    container.replaceChildren()
    mounted = { root: createRoot(container), generation: 0, disposed: false }
    richContentRoots.set(container, mounted)
  }
  mounted.generation++
  mounted.disposed = false
  const render = () => mounted!.root.render(content)
  if (deferredMountDepth) render()
  else flushSync(render)
}
/** Idempotent, including roots hosted by descendants of a removed tool island. */
export function disposeRichContent(root: Node): void {
  const visit = (node: Node): void => {
    const mounted = richContentRoots.get(node)
    if (mounted && !mounted.disposed) {
      mounted.disposed = true
      const generation = ++mounted.generation
      // Unmounting a nested root during its parent's React cleanup is unsafe.
      // Defer cleanup; a same-tick remount reuses this root and cancels disposal.
      queueMicrotask(() => {
        if (mounted.disposed && mounted.generation === generation) {
          mounted.root.unmount()
          richContentRoots.delete(node)
        }
      })
    }
    for (const child of Array.from(node.childNodes || [])) visit(child)
  }
  visit(root)
}
export function renderMarkdown(container: HTMLElement, source: string, streaming = false, decorate = true): void {
  container.classList.add('markdown-body')
  container.classList.toggle('markdown-streaming', streaming)
  mountRichContent(container, createElement(ReactMarkdown, { source, streaming, decorate }))
}
export function renderThinkingContent(container: HTMLElement, source: string, streaming = false): void {
  container.classList.toggle('thinking-content-streaming', streaming)
  container.classList.remove('markdown-body', 'markdown-streaming')
  mountRichContent(container, createElement(ReactThinkingContent, { source, streaming }))
}
export function browserToolResultDetail(name: string, result?: ToolResult): string | undefined {
  if (!name.startsWith('browser__') || !result?.output || result.isError) return undefined
  let value: Record<string, unknown>
  try {
    value = JSON.parse(result.output) as Record<string, unknown>
  } catch {
    return undefined
  }
  const operation = name.slice('browser__'.length)
  if (operation === 'find' && Array.isArray(value.matches)) return value.matches.length ? t('rich.browser.findFound') : t('rich.browser.findEmpty')
  if (operation === 'click' && typeof value.clicked === 'string') {
    return t('rich.browser.clicked', { target: value.clicked.slice(0, 48) })
  }
  if (operation === 'type' && typeof value.filled === 'string') return t('rich.browser.filled', { target: value.filled.slice(0, 48), submitted: value.submitted === true ? t('rich.browser.submitted') : '' })
  if (operation === 'press' && typeof value.key === 'string') return t('rich.browser.pressed', { key: value.key })
  if (operation === 'select_option' && Array.isArray(value.selected)) return value.selected.length ? t('rich.browser.selected', { items: value.selected.join(getLocale() === 'zh-CN' ? '、' : ', ').slice(0, 48) }) : t('rich.browser.selectEmpty')
  if (operation === 'set_checked' && typeof value.checked === 'boolean') return t(value.checked ? 'rich.browser.checked' : 'rich.browser.unchecked')
  if (operation === 'hover' && typeof value.hovered === 'string') return t('rich.browser.hovered', { target: value.hovered.slice(0, 48) })
  if (operation === 'scroll' && typeof value.direction === 'string') {
    const directionKey = ({ up: 'rich.direction.up', down: 'rich.direction.down', left: 'rich.direction.left', right: 'rich.direction.right' } as Record<string, MessageKey>)[value.direction]
    return t('rich.browser.scrolled', { direction: directionKey ? t(directionKey) : value.direction })
  }
  if (operation === 'drag') return t('rich.browser.dragged')
  if (operation === 'click_at') return t('rich.browser.clickedAt')
  return undefined
}

export function browserToolActionTitle(name: string): string | undefined {
  if (!name.startsWith('browser__')) return undefined
  const operation = name.slice('browser__'.length)
  const key = ({ activate: 'browser.action.activate', tabs: 'browser.action.tabs', open: 'browser.action.open', navigate: 'browser.action.navigate',
    wait: 'browser.action.wait', observe: 'browser.action.observe', visual_observe: 'browser.action.visual_observe', screenshot: 'browser.action.screenshot',
    diagnostics: 'browser.action.diagnostics', find: 'browser.action.find', click: 'browser.action.click', click_at: 'browser.action.click_at',
    type: 'browser.action.type', press: 'browser.action.press', select_option: 'browser.action.select_option', set_checked: 'browser.action.set_checked',
    hover: 'browser.action.hover', scroll: 'browser.action.scroll', drag: 'browser.action.drag', upload_file: 'browser.action.upload_file',
    assert: 'browser.action.assert', back: 'browser.action.back', forward: 'browser.action.forward', reload: 'browser.action.reload',
    set_layout: 'browser.action.set_layout', close: 'browser.action.close' } as Record<string, MessageKey>)[operation]
  return key ? t(key) : undefined
}

export function renderDiffPreview(container: HTMLElement, change: ChangeSummary): void {
  mountRichContent(container, createElement(ReactDiffPreview, { change }))
}

export function toolDisplayName(name: string): string {
  return toolActivityDefinition(name).title
}
