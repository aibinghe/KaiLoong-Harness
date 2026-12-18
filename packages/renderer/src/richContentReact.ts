import { createElement as h, Fragment, memo, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react'
import hljs from 'highlight.js/lib/common'
import { canComputeDiff, computeHunks, summarizeHunks } from '@kailoongos/presentation'
import { type ChangeSummary } from '@kailoongos/contracts/agentTypes'
import { formatNumber, t } from '@fluxagent/i18n'
import { createVisualization } from './visualization'
import { normalizeThinkingContent } from './thinkingContentText'
import { markdownBlockHtml, parseStreamingMarkdown, type MarkdownRenderBlock, type MarkdownSnapshot } from './streamingMarkdown'

const SAFE_TAGS = new Set(['A', 'BLOCKQUOTE', 'BR', 'CODE', 'DEL', 'EM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR', 'IMG', 'LI', 'MARK', 'OL', 'P', 'PRE', 'STRONG', 'TABLE', 'TBODY', 'TD', 'TH', 'THEAD', 'TR', 'UL'])
const DROP_TAGS = new Set(['BUTTON', 'EMBED', 'FORM', 'IFRAME', 'INPUT', 'LINK', 'MATH', 'META', 'OBJECT', 'SCRIPT', 'SELECT', 'STYLE', 'SVG', 'TEXTAREA'])
export const MAX_HIGHLIGHT_CHARACTERS = 32_768
const MAX_HIGHLIGHT_LINES = 800
const MAX_DIFF_PREVIEW_CHARACTERS = 24_000
const highlightCache = new Map<string, ReactNode[]>()
const MAX_HIGHLIGHT_CACHE_ENTRIES = 24

const LANGUAGE_ALIASES: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  py: 'python',
  sh: 'bash',
  zsh: 'bash',
  shell: 'bash',
  console: 'bash',
  yml: 'yaml',
  md: 'markdown',
  mdx: 'markdown',
  rs: 'rust',
  rb: 'ruby',
  kt: 'kotlin',
  cs: 'csharp',
  objc: 'objectivec',
  jsonc: 'json',
}

const INLINE_PATH_EXTENSIONS = new Set([
  'ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs',
  'css', 'scss', 'less', 'html', 'vue', 'svelte', 'astro',
  'json', 'jsonc', 'yaml', 'yml', 'toml', 'xml', 'sql', 'graphql', 'proto',
  'md', 'mdx', 'py', 'rs', 'go', 'swift', 'kt', 'java', 'rb', 'php', 'c', 'cc', 'cpp', 'h', 'hpp',
  'sh', 'bash', 'zsh',
])

const KNOWN_BARE_FILENAMES = new Set([
  'package.json', 'tsconfig.json', 'Cargo.toml', 'pyproject.toml', 'go.mod',
  'Dockerfile', 'Makefile', 'AGENTS.md', 'README.md', 'SKILL.md', 'CLAUDE.md',
])

export function resolveHighlightLanguage(raw?: string): string | undefined {
  if (!raw) return undefined
  const lower = raw.toLowerCase()
  const mapped = LANGUAGE_ALIASES[lower] || lower
  return hljs.getLanguage(mapped) ? mapped : undefined
}

export function resolvePathLanguage(filePath: string): string | undefined {
  const base = filePath.split(/[\\/]/).at(-1) || ''
  if (/^dockerfile$/i.test(base)) return resolveHighlightLanguage('dockerfile')
  if (/^makefile$/i.test(base)) return resolveHighlightLanguage('makefile')
  const ext = base.includes('.') ? base.split('.').at(-1) : undefined
  return resolveHighlightLanguage(ext)
}

export function parseInlineFileReference(raw: string): { path: string; line?: number; column?: number } | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 220 || /\s/.test(trimmed)) return null
  if (/^(?:https?:|mailto:|file:|data:|--|\$|@)/i.test(trimmed) || trimmed.includes('..') || trimmed.includes('://')) return null
  let pathPart = trimmed
  let line: number | undefined
  let column: number | undefined
  const hashMatch = pathPart.match(/^(.*?)#L(\d+)(?:C(\d+))?(?:-L?\d+)?$/i)
  if (hashMatch) {
    pathPart = hashMatch[1]!
    line = Number(hashMatch[2])
    column = hashMatch[3] ? Number(hashMatch[3]) : undefined
  } else {
    const colonMatch = pathPart.match(/^(.*?):(\d+)(?::(\d+))?$/)
    if (colonMatch) {
      pathPart = colonMatch[1]!
      line = Number(colonMatch[2])
      column = colonMatch[3] ? Number(colonMatch[3]) : undefined
    }
  }
  if (!pathPart || pathPart.endsWith('/')) return null
  const basename = pathPart.split('/').at(-1) || ''
  if (!basename) return null
  const hasSlash = pathPart.includes('/')
  if (!hasSlash && KNOWN_BARE_FILENAMES.has(basename)) return { path: pathPart, line, column }
  const dotIndex = basename.lastIndexOf('.')
  if (dotIndex <= 0 || dotIndex === basename.length - 1) return null
  const ext = basename.slice(dotIndex + 1).toLowerCase()
  if (!INLINE_PATH_EXTENSIONS.has(ext)) return null
  if (!hasSlash) {
    // Avoid tagging library names such as `Node.js` or `highlight.js` in prose.
    if (ext === 'js') return null
    const stem = basename.slice(0, dotIndex)
    if (stem.includes('.') && !/\.(?:test|spec|config|d)$/i.test(stem)) return null
  }
  if (!/^[A-Za-z0-9_./~+-]+$/.test(pathPart)) return null
  return { path: pathPart, line, column }
}

/** Idle work is still main-thread work: strict size bounds protect each job. */
function scheduleRichContentWork(work: () => void): () => void {
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(work, { timeout: 300 })
    return () => window.cancelIdleCallback(id)
  }
  const id = window.setTimeout(work, 0)
  return () => window.clearTimeout(id)
}
export function canHighlightCode(source: string): boolean {
  return source.length <= MAX_HIGHLIGHT_CHARACTERS && source.split('\n', MAX_HIGHLIGHT_LINES + 1).length <= MAX_HIGHLIGHT_LINES
}

function safeUrl(value: string, image: boolean): string | undefined {
  if (!value) return undefined
  if (value.startsWith('#') && !image) return value
  if (image && /^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(value)) return value
  try {
    const parsed = new URL(value, window.location.href)
    return (image ? parsed.protocol === 'https:' : ['http:', 'https:', 'mailto:'].includes(parsed.protocol)) ? parsed.href : undefined
  } catch { return undefined }
}

/** Convert an inert parse tree to React elements. React owns the visible DOM. */
function reactFromHtml(html: string, streaming: boolean, decorate: boolean, highlight = false): ReactNode[] {
  const template = document.createElement('template')
  template.innerHTML = html
  function convert(node: Node, key: string): ReactNode {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent
    if (node.nodeType !== Node.ELEMENT_NODE) return null
    const element = node as HTMLElement
    const tag = element.tagName
    if (DROP_TAGS.has(tag)) return null
    // Marked emits formatting newlines inside table structures. HTML parsers
    // allow them, but React correctly rejects text children in these positions.
    const structuralTable = ['TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'COLGROUP'].includes(tag)
    const children = Array.from(element.childNodes)
      .filter(child => !structuralTable || child.nodeType !== Node.TEXT_NODE || /\S/.test(child.textContent || ''))
      .map((child, index) => convert(child, `${key}.${index}`))
    if (highlight && tag === 'SPAN') return h('span', { key, className: Array.from(element.classList).filter(value => /^[a-z0-9_-]+$/i.test(value)).join(' ') }, children)
    if (!SAFE_TAGS.has(tag)) return h(Fragment, { key }, children)
    const props: Record<string, unknown> = { key }
    if (tag === 'A') {
      props.href = safeUrl(element.getAttribute('href') || '', false)
      props.target = '_blank'; props.rel = 'noreferrer noopener'
    }
    if (tag === 'IMG') {
      props.src = safeUrl(element.getAttribute('src') || '', true)
      if (!props.src) return null
      props.alt = element.getAttribute('alt') || ''
      props.loading = 'lazy'; props.referrerPolicy = 'no-referrer'
    }
    if (tag === 'CODE') {
      props.className = Array.from(element.classList).find(value => /^language-[a-z0-9_+-]+$/i.test(value))
      if (decorate && !element.closest('a')) {
        const ref = parseInlineFileReference(element.textContent || '')
        if (ref) {
          props['data-inline-code-kind'] = 'path'
          props['data-file-path'] = ref.path
          if (ref.line) props['data-file-line'] = String(ref.line)
          if (ref.column) props['data-file-column'] = String(ref.column)
        }
      }
    }
    if (tag === 'OL' && element.hasAttribute('start')) props.start = Number(element.getAttribute('start')) || 1
    if (tag === 'PRE' && element.children.length === 1 && element.firstElementChild?.tagName === 'CODE') {
      const code = element.firstElementChild as HTMLElement
      const language = code.className.match(/language-([\w+-]+)/)?.[1]
      return h(ReactCodeBlock, { key, source: code.textContent || '', language, streaming, decorate })
    }
    const child = h(tag.toLowerCase(), props, children.length ? children : undefined)
    if (tag === 'TABLE') return h('div', { key, className: 'markdown-table', tabIndex: 0, role: 'region', 'aria-label': t('rich.table') }, child)
    return child
  }
  return Array.from(template.content.childNodes, (node, index) => convert(node, String(index)))
}

const ReactCodeBlock = memo(function ReactCodeBlock({ source, language, streaming, decorate }: { source: string; language?: string; streaming: boolean; decorate: boolean }): ReactElement {
  const [highlighted, setHighlighted] = useState<{ source: string; language: string; nodes: ReactNode[] } | null>(null)
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const visualizationHost = useRef<HTMLDivElement>(null)
  const [visualizationReady, setVisualizationReady] = useState(false)
  const visualization = decorate && !streaming && !!language && /^(visualization|svg)$/i.test(language)
  const resolvedLanguage = useMemo(() => resolveHighlightLanguage(language), [language])
  useEffect(() => {
    if (streaming || !decorate || !resolvedLanguage || !canHighlightCode(source)) return
    return scheduleRichContentWork(() => {
      try {
        const key = resolvedLanguage + '\u0000' + source
        let nodes = highlightCache.get(key)
        if (!nodes) {
          nodes = reactFromHtml(hljs.highlight(source, { language: resolvedLanguage, ignoreIllegals: true }).value, false, false, true)
          highlightCache.set(key, nodes)
          if (highlightCache.size > MAX_HIGHLIGHT_CACHE_ENTRIES) highlightCache.delete(highlightCache.keys().next().value!)
        }
        setHighlighted({ source, language: resolvedLanguage, nodes })
      } catch { /* Keep safe plaintext on unsupported syntax. */ }
    })
  }, [source, resolvedLanguage, streaming, decorate])
  useEffect(() => {
    if (!visualization || !visualizationHost.current) return
    const host = visualizationHost.current
    setVisualizationReady(false)
    const cancel = scheduleRichContentWork(() => {
      host.replaceChildren(createVisualization(source, language?.toLowerCase() === 'svg' ? 'svg' : 'html'))
      setVisualizationReady(true)
    })
    return () => { cancel(); host.replaceChildren() }
  }, [visualization, source, language])
  useEffect(() => () => { if (copyTimer.current !== undefined) clearTimeout(copyTimer.current) }, [])
  const highlightedNodes = !streaming && decorate && resolvedLanguage && highlighted?.source === source && highlighted.language === resolvedLanguage ? highlighted.nodes : null
  const pre = h('pre', null, h('code', { className: `${language ? `language-${language}` : ''}${highlightedNodes ? ' hljs' : ''}`.trim() }, highlightedNodes || source))
  if (!decorate || streaming) return pre
  if (visualization) return h(Fragment, null, h('div', { ref: visualizationHost, className: 'markdown-visualization-host' }), visualizationReady ? null : pre)
  const isShell = !!language && /^(?:sh|bash|zsh|shell|console)$/i.test(language)
  return h('div', {
    className: `code-block${!language || /^(text|txt|plaintext)$/i.test(language) ? ' code-block-plaintext' : ''}`,
    'data-code-kind': isShell ? 'shell' : undefined,
  },
    h('div', { className: 'code-toolbar' }, h('span', null, language || 'text'), h('button', {
      type: 'button', 'aria-label': t('rich.copyContent'), onClick: async () => {
        await navigator.clipboard.writeText(source)
        setCopied(true)
        if (copyTimer.current !== undefined) clearTimeout(copyTimer.current)
        copyTimer.current = setTimeout(() => setCopied(false), 1200)
      },
    }, t(copied ? 'source.copied' : 'rich.copy'))), pre)
})

const ReactMarkdownBlock = memo(function ReactMarkdownBlock({ block, streaming, decorate }: { block: MarkdownRenderBlock; streaming: boolean; decorate: boolean }): ReactElement {
  const nodes = useMemo(() => reactFromHtml(markdownBlockHtml(block), streaming, decorate), [block, streaming, decorate])
  return h(Fragment, null, nodes)
}, (left, right) => left.block === right.block && (!right.block.decorationSensitive || left.streaming === right.streaming && left.decorate === right.decorate))
export interface ReactMarkdownProps { source: string; streaming?: boolean; decorate?: boolean }
export function ReactMarkdown({ source, streaming = false, decorate = true }: ReactMarkdownProps): ReactElement {
  const previous = useRef<MarkdownSnapshot | undefined>(undefined)
  const snapshot = parseStreamingMarkdown(source, streaming, previous.current)
  previous.current = snapshot
  return h(Fragment, null, snapshot.blocks.map(block => h(ReactMarkdownBlock, { key: block.key, block, streaming, decorate })))
}
export interface ReactThinkingContentProps { source: string; streaming?: boolean; expanded?: boolean }
export function ReactThinkingContent({ source, streaming = false, expanded = true }: ReactThinkingContentProps): ReactElement | null {
  // A collapsed disclosure performs neither Markdown nor normalization work.
  const normalized = useMemo(() => expanded ? normalizeThinkingContent(source) : '', [source, expanded])
  if (!expanded) return null
  const paragraphs = (normalized || (streaming ? t('rich.thinkingContent') : '')).split(/\n[\t ]*\n/)
  return h(Fragment, null, paragraphs.map((paragraph, index) => h(Fragment, { key: index }, index ? '\n\n' : null, h('p', { className: 'thinking-paragraph' }, paragraph))))
}

interface HighlightSegment { text: string; className?: string }

function tokenizeHighlightedLines(source: string, language?: string): HighlightSegment[][] | null {
  if (!language || !canHighlightCode(source) || typeof document === 'undefined') return null
  try {
    const template = document.createElement('template')
    template.innerHTML = hljs.highlight(source, { language, ignoreIllegals: true }).value
    const lines: HighlightSegment[][] = [[]]
    const walk = (node: Node, inherited?: string) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const parts = (node.textContent || '').split('\n')
        parts.forEach((part, index) => {
          if (index > 0) lines.push([])
          if (part) lines[lines.length - 1]!.push({ text: part, className: inherited })
        })
        return
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return
      const el = node as HTMLElement
      const own = Array.from(el.classList).filter(value => /^[a-z0-9_-]+$/i.test(value)).join(' ')
      const next = [inherited, own].filter(Boolean).join(' ') || undefined
      for (const child of Array.from(el.childNodes)) walk(child, next)
    }
    for (const child of Array.from(template.content.childNodes)) walk(child)
    return lines
  } catch {
    return null
  }
}

function isWordChar(ch: string | undefined): boolean {
  return !!ch && /[A-Za-z0-9_]/.test(ch)
}

function computeIntralineRanges(oldText: string, newText: string): { remove?: [number, number]; add?: [number, number] } {
  if (!oldText || !newText || oldText === newText || oldText.length > 400 || newText.length > 400) return {}
  let prefix = 0
  const maxPrefix = Math.min(oldText.length, newText.length)
  while (prefix < maxPrefix && oldText[prefix] === newText[prefix]) prefix++
  let suffix = 0
  const maxSuffix = Math.min(oldText.length - prefix, newText.length - prefix)
  while (suffix < maxSuffix && oldText[oldText.length - 1 - suffix] === newText[newText.length - 1 - suffix]) suffix++
  if (prefix + suffix < Math.min(oldText.length, newText.length) * 0.22) return {}
  let snappedPrefix = prefix
  while (snappedPrefix > 0 && isWordChar(oldText[snappedPrefix - 1]) && (isWordChar(oldText[snappedPrefix]) || isWordChar(newText[snappedPrefix]))) snappedPrefix--
  let snappedSuffix = suffix
  while (
    snappedSuffix > 0
    && isWordChar(oldText[oldText.length - snappedSuffix])
    && (isWordChar(oldText[oldText.length - 1 - snappedSuffix]) || isWordChar(newText[newText.length - 1 - snappedSuffix]))
  ) snappedSuffix--
  if (snappedPrefix + snappedSuffix > 0) {
    prefix = snappedPrefix
    suffix = snappedSuffix
  }
  const remEnd = oldText.length - suffix
  const addEnd = newText.length - suffix
  return {
    remove: prefix < remEnd ? [prefix, remEnd] : undefined,
    add: prefix < addEnd ? [prefix, addEnd] : undefined,
  }
}

function renderDiffLineNodes(segments: ReadonlyArray<HighlightSegment> | undefined, fallbackText: string, wordRange?: [number, number]): ReactNode {
  const sourceSegments = segments && segments.length ? segments : fallbackText ? [{ text: fallbackText }] : []
  if (!sourceSegments.length) return ' '
  let offset = 0
  let keyIndex = 0
  const nodes: ReactNode[] = []
  for (const seg of sourceSegments) {
    const start = offset
    const end = offset + seg.text.length
    offset = end
    const wrapSpan = (txt: string, key: number) => seg.className ? h('span', { key, className: seg.className }, txt) : txt
    if (!wordRange || end <= wordRange[0] || start >= wordRange[1]) {
      nodes.push(wrapSpan(seg.text, keyIndex++))
      continue
    }
    const preLen = Math.max(0, wordRange[0] - start)
    const markEnd = Math.min(seg.text.length, wordRange[1] - start)
    const pre = seg.text.slice(0, preLen)
    const mid = seg.text.slice(preLen, markEnd)
    const post = seg.text.slice(markEnd)
    if (pre) nodes.push(wrapSpan(pre, keyIndex++))
    if (mid) nodes.push(h('mark', { key: keyIndex++, className: 'diff-word-change' }, seg.className ? h('span', { className: seg.className }, mid) : mid))
    if (post) nodes.push(wrapSpan(post, keyIndex++))
  }
  return nodes.length ? nodes : ' '
}

interface ComputedDiffState {
  before: string
  after: string
  path: string
  hunks: ReturnType<typeof computeHunks>
  oldTokens: HighlightSegment[][] | null
  newTokens: HighlightSegment[][] | null
  wordRanges: Map<string, [number, number]>
}

export function ReactDiffPreview({ change }: { change: ChangeSummary }): ReactElement {
  const eligible = canComputeDiff(change.before, change.after)
  const [computed, setComputed] = useState<ComputedDiffState | null>(null)
  useEffect(() => {
    if (!eligible) return
    return scheduleRichContentWork(() => {
      const before = change.before!
      const after = change.after!
      const hunks = computeHunks(before, after)
      const language = resolvePathLanguage(change.path)
      const oldTokens = tokenizeHighlightedLines(before, language)
      const newTokens = tokenizeHighlightedLines(after, language)
      const wordRanges = new Map<string, [number, number]>()
      hunks.forEach((hunk, hunkIdx) => {
        let i = 0
        while (i < hunk.lines.length) {
          if (hunk.lines[i]!.kind !== 'remove') { i++; continue }
          const remStart = i
          while (i < hunk.lines.length && hunk.lines[i]!.kind === 'remove') i++
          const addStart = i
          while (i < hunk.lines.length && hunk.lines[i]!.kind === 'add') i++
          const pairs = Math.min(addStart - remStart, i - addStart)
          for (let p = 0; p < pairs; p++) {
            const remIdx = remStart + p
            const addIdx = addStart + p
            const ranges = computeIntralineRanges(hunk.lines[remIdx]!.text, hunk.lines[addIdx]!.text)
            if (ranges.remove) wordRanges.set(`${hunkIdx}:${remIdx}`, ranges.remove)
            if (ranges.add) wordRanges.set(`${hunkIdx}:${addIdx}`, ranges.add)
          }
        }
      })
      setComputed({ before, after, path: change.path, hunks, oldTokens, newTokens, wordRanges })
    })
  }, [eligible, change.before, change.after, change.path])
  const ready = eligible && computed && computed.before === change.before && computed.after === change.after && computed.path === change.path ? computed : undefined
  const hunks = ready?.hunks
  const stats = hunks ? summarizeHunks(hunks) : { added: change.addedLines ?? 0, removed: change.removedLines ?? 0 }
  const header = h('div', { className: 'diff-preview-header' }, h('strong', null, change.path), h('span', { className: 'diff-preview-stats' }, `+${stats.added}  −${stats.removed}`))
  // A diff that can be computed is still being computed here; painting a plain preview first would flash.
  if (!hunks && eligible) return h(Fragment, null, header)
  if (!hunks) return h(Fragment, null, header, h('div', { className: 'diff-preview-fallback' },
    h('p', null, t(change.diffStatus === 'snapshot-too-large' || typeof change.before === 'string' && typeof change.after === 'string' ? 'rich.diff.largeFile' : 'rich.diff.noSnapshots')),
    h('pre', null, (change.preview || change.oldPreview || change.after || '').slice(0, MAX_DIFF_PREVIEW_CHARACTERS))))
  return h(Fragment, null, header, h('div', { className: 'diff-preview' }, hunks.length ? hunks.map((hunk, hunkIdx) => h('section', { key: hunkIdx, className: 'diff-hunk' },
    h('div', { className: 'diff-hunk-header' }, `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`),
    hunk.lines.map((line, lineIndex) => {
      const segments = line.kind === 'remove'
        ? (line.oldLine && ready?.oldTokens ? ready.oldTokens[line.oldLine - 1] : undefined)
        : (line.newLine && ready?.newTokens ? ready.newTokens[line.newLine - 1] : undefined)
      const wordRange = ready?.wordRanges.get(`${hunkIdx}:${lineIndex}`)
      return h('div', { key: lineIndex, className: `diff-line ${line.kind}` },
        h('span', null, line.oldLine ? formatNumber(line.oldLine) : ''),
        h('span', null, line.newLine ? formatNumber(line.newLine) : ''),
        h('span', null, line.kind === 'add' ? '+' : line.kind === 'remove' ? '−' : ' '),
        h('code', null, renderDiffLineNodes(segments, line.text, wordRange)))
    }))) : h('div', { className: 'diff-preview-empty' }, t('rich.diff.unchanged'))))
}
