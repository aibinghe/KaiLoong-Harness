import { Lexer, walkTokens } from 'marked'
import { getLocale, t } from '../i18n'
import { displayWidth, truncateAnsi, wrapAnsi } from '../terminal/index.js'
import { markdownBlockSeparator, renderMarkdown, theme } from './markdown'
import { isCompactRetrieval, resultDiff, sanitizeTerminalText, toolEvidenceOutput, toolResultSummary, toolTarget, toolTitle, type DiffPreviewLine } from './toolPresentation'
import type { Block, TranscriptState } from './transcript'

export interface TranscriptRow {
  id: string
  blockId: string
  kind: Block['kind'] | 'gap'
  text: string
  /** Semantic source position survives physical wrapping and terminal resizing. */
  sourceOffset: number
  sourceLine: number
  toggleable?: boolean
  expanded?: boolean
}
export interface TranscriptPresentationOptions {
  /** Usable terminal columns (the frame owner reserves the autowrap column). */
  width: number
  expanded?: ReadonlySet<string>
  selectedBlockId?: string
  now?: number
  spinnerFrame?: number
  previewLines?: number
}

type SourceChunk = { source: string; start: number; end: number; type: string; definitions: string[]; rendered?: { width: number; text: string } }
type MarkdownState = { source: string; streaming: boolean; chunks: SourceChunk[]; stableCount: number; references: string }
type CacheEntry = { block: Block; key: string; rows: TranscriptRow[]; markdown?: MarkdownState }
const ANSI_SGR = /\x1b\[[0-9;:]*m/g
const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
const en = () => getLocale() === 'en'
const plain = (value: string) => value.replace(ANSI_SGR, '')
const seconds = (value: number | undefined) => Math.max(0, Math.round((value ?? 0) / 1000))

/** Only complete semantic prefixes are retained. In particular, a paragraph
 * may still become a pipe table or setext heading, and an open fence stays one
 * mutable block. Tables use a fixed pipe presentation until canonical finish.
 * This is a rendering cache: the complete source always remains in Transcript.
 */
function markdownState(source: string, streaming: boolean, previous?: MarkdownState): MarkdownState {
  if (previous?.source === source && previous.streaming === streaming) return previous
  const append = streaming && previous?.streaming && source.startsWith(previous.source)
  let chunks = append ? previous.chunks.slice(0, previous.stableCount) : []
  let cursor = chunks.at(-1)?.end ?? 0
  const tail = source.slice(cursor)
  const tokens = new Lexer({ gfm: true }).lex(tail)
  let html = false
  for (const token of tokens) {
    const start = cursor
    cursor += token.raw.length
    if (token.type === 'space') continue
    const definitions: string[] = []
    walkTokens([token], item => { if (item.type === 'def') definitions.push(item.raw) })
    if (html) {
      const chunk = chunks.at(-1)!
      chunks[chunks.length - 1] = { ...chunk, source: source.slice(chunk.start, cursor), end: cursor, definitions: [...chunk.definitions, ...definitions], rendered: undefined }
      continue
    }
    html = token.type === 'html'
    const old = previous?.chunks.find(chunk => chunk.start === start && chunk.end === cursor && chunk.source === token.raw && chunk.type === token.type)
    chunks.push(old && streaming === previous?.streaming ? old : { source: token.raw, start, end: cursor, type: token.type, definitions })
  }
  // A definition is recognized by the actual Markdown grammar. Text inside a
  // code fence never becomes a global link, and multiline titles stay intact.
  const references = chunks.flatMap(chunk => chunk.definitions).join('\n')
  if (references !== previous?.references) chunks = chunks.map(chunk => ({ ...chunk, rendered: undefined }))
  const htmlAt = chunks.findIndex(chunk => chunk.type === 'html')
  const semantic = chunks.map((chunk, index) => ({ chunk, index })).filter(({ chunk }) => chunk.type !== 'def')
  const mutableStart = semantic[Math.max(0, semantic.length - 2)]?.index ?? 0
  return { source, streaming, chunks, references, stableCount: streaming ? Math.max(0, Math.min(mutableStart, htmlAt < 0 ? chunks.length : htmlAt)) : 0 }
}

function linesFor(block: Block, text: string, width: number, prefix = '', rest = ' '.repeat(displayWidth(prefix)), sourceStart = 0, sourceLineStart = 0, preserveIndent = false): TranscriptRow[] {
  const rows: TranscriptRow[] = []
  const logical = text.split('\n')
  let logicalOffset = 0
  for (let line = 0; line < logical.length; line++) {
    const value = logical[line]!
    const initial = line === 0 ? prefix : rest
    const leading = preserveIndent ? /^[ \t]+/.exec(value)?.[0] ?? '' : ''
    const afterLeading = value.slice(leading.length)
    const marker = preserveIndent ? /^(?:[•◦*-] |[0-9]+\. )/.exec(afterLeading)?.[0] ?? '' : ''
    const hanging = leading + ' '.repeat(displayWidth(marker))
    // Code and list continuations retain their own base, in addition to the
    // transcript gutter. Stripping the prefix before wrapping gives the first
    // line and every continuation the same usable content width.
    const maxIndent = Math.max(0, width - Math.max(displayWidth(initial), displayWidth(rest)) - 1)
    const indent = truncateAnsi(leading, maxIndent)
    const continuationIndent = truncateAnsi(hanging, maxIndent)
    const firstPrefix = initial + indent + marker
    const continuation = rest + continuationIndent
    const available = Math.max(1, width - Math.max(displayWidth(firstPrefix), displayWidth(continuation)))
    const wrapped = wrapAnsi(afterLeading.slice(marker.length), available)
    let offset = 0
    for (let part = 0; part < wrapped.length; part++) {
      const fragment = wrapped[part]!, character = part ? leading.length + marker.length + offset : 0
      const sourceOffset = sourceStart + logicalOffset + character
      rows.push({ id: `${block.id}:source:${sourceStart}:line:${line}:char:${character}`, blockId: block.id, kind: block.kind,
        text: truncateAnsi((part === 0 ? firstPrefix : continuation) + fragment, width), sourceOffset, sourceLine: sourceLineStart + line })
      offset += plain(fragment).length
    }
    logicalOffset += plain(value).length + 1
  }
  return rows
}

function markdownRows(block: Block, source: string, width: number, streaming: boolean, previous?: MarkdownState, prefix = '', rest = '  '): { rows: TranscriptRow[]; markdown: MarkdownState } {
  const markdown = markdownState(sanitizeTerminalText(source), streaming, previous)
  const rows: TranscriptRow[] = []
  let preceding: SourceChunk | undefined
  const contentWidth = Math.max(1, width - Math.max(displayWidth(prefix), displayWidth(rest)))
  for (const chunk of markdown.chunks) {
    if (!chunk.rendered || chunk.rendered.width !== contentWidth) {
      chunk.rendered = { width: contentWidth, text: renderMarkdown(chunk.source + (markdown.references ? `\n\n${markdown.references}` : ''), { width: contentWidth }) }
    }
    if (!plain(chunk.rendered.text).trim()) continue
    const between = preceding ? (preceding.source.match(/\n+$/)?.[0] ?? '') + markdown.source.slice(preceding.end, chunk.start) : ''
    if (preceding && markdownBlockSeparator(preceding.type, chunk.type, between) === '\n\n') rows.push({ id: `${block.id}:markdown-gap:${chunk.start}`, blockId: block.id, kind: 'gap', text: '', sourceOffset: chunk.start, sourceLine: markdown.source.slice(0, chunk.start).split('\n').length - 1 })
    const startLine = markdown.source.slice(0, chunk.start).split('\n').length - 1
    for (const row of linesFor(block, chunk.rendered.text, width, rows.length ? rest : prefix, rest, chunk.start, startLine, chunk.type === 'code' || chunk.type === 'list')) rows.push(row)
    preceding = chunk
  }
  return { rows, markdown }
}

/** `  12 + text`: the line number stays dim, the sign and text carry the change colour. */
function diffText(line: DiffPreviewLine): string {
  const value = sanitizeTerminalText(line.text)
  const number = theme.muted((line.line === undefined ? '' : String(line.line)).padStart(4))
  if (line.kind === 'add') return `${number} ${theme.add(`+ ${value}`)}`
  if (line.kind === 'remove') return `${number} ${theme.remove(`- ${value}`)}`
  return `${number} ${theme.muted(`  ${value}`)}`
}

function toolRows(block: Extract<Block, { kind: 'tool' }>, options: TranscriptPresentationOptions): TranscriptRow[] {
  const { width } = options, selected = options.selectedBlockId === block.id
  const requestedExpanded = options.expanded?.has(block.id) ?? false
  const title = toolTitle(block.call), target = sanitizeTerminalText(toolTarget(block.call)).replace(/\s+/g, ' ').trim()
  const result = block.result
  const summary = result ? toolResultSummary(block.call, result) : undefined
  const diff = result ? resultDiff(result, Infinity) : []
  const declined = result?.errorKind === 'permission'
  const output = result ? sanitizeTerminalText(declined ? result.output : toolEvidenceOutput(block.call, result)) : ''
  const command = result?.data?.kind === 'command' ? result.data : undefined
  const failed = block.status === 'failed' && !declined, interrupted = block.status === 'interrupted'
  // The bullet carries the outcome; the header text stays neutral.
  const marker = block.status === 'running' ? theme.muted(SPINNER[(options.spinnerFrame ?? 0) % SPINNER.length]!)
    : declined || interrupted ? theme.muted('●') : failed ? theme.error('●') : theme.ok('●')
  const exit = command?.process.state === 'exited' ? command.process.exitCode : undefined
  const status = declined ? (en() ? 'Denied' : '已拒绝') : interrupted ? (en() ? 'interrupted' : '已中断') : failed ? `${en() ? 'failed' : '失败'}${typeof exit === 'number' ? ` (${exit})` : ''}`
    : command?.process.state === 'running' ? (en() ? 'background' : '后台运行') : ''
  const statusPaint = declined ? theme.muted : failed ? theme.error : interrupted ? theme.warning : theme.muted
  const statusText = status ? statusPaint(status) : ''
  const verb = theme.heading(sanitizeTerminalText(title.verb))
  const metadata: string[] = []
  if (command?.cwd) metadata.push(`${en() ? 'cwd' : '目录'}: ${sanitizeTerminalText(command.cwd)}`)
  const buildFullRows = (context: string[]): TranscriptRow[] => {
    const rows: TranscriptRow[] = []
    let firstResult = true
    const appendEvidence = (value: string, section: string, paint = (text: string) => text) => {
      if (!value) return
      const rendered = linesFor(block, paint(value.replace(/\n$/, '')), width, firstResult ? theme.muted('  ⎿ ') : '    ', '    ')
      for (const row of rendered) rows.push({ ...row, id: `${block.id}:${section}:${row.id}` })
      firstResult = false
    }
    appendEvidence(context.join('\n'), 'metadata', theme.muted)
    appendEvidence(output, 'output', failed ? theme.error : (text: string) => text)
    diff.forEach((line, index) => appendEvidence(diffText(line), `diff:${index}`))
    if (result && !rows.length) appendEvidence(en() ? '(No output)' : '（无输出）', 'empty', theme.muted)
    return rows
  }
  let fullRows = buildFullRows(metadata)
  const changeRows = (limit: number): TranscriptRow[] => {
    const shown = diff.slice(0, limit)
    const rows = shown.flatMap((line, index) => linesFor(block, diffText(line), width, '    ', '    ').map(row => ({ ...row, id: `${block.id}:change:${index}:${row.id}` })))
    if (diff.length > shown.length) rows.push({ id: `${block.id}:change-more`, blockId: block.id, kind: 'tool',
      text: truncateAnsi(theme.muted(`    … ${diff.length - shown.length} ${en() ? 'more lines' : '行未展开'}`), width), sourceOffset: 0, sourceLine: 0 })
    return rows
  }

  const compactSummary = Boolean(result && !failed && !interrupted && (isCompactRetrieval(block.call) || result.changeSummary))
  let collapsed: TranscriptRow[] = []
  if (declined) {
    const label = en() ? 'You declined this operation.' : '你拒绝了这次操作。'
    collapsed = linesFor(block, theme.muted(label), width, theme.muted('  ⎿ '), '    ').map(row => ({ ...row, id: `${block.id}:declined:${row.id}` }))
  } else if (compactSummary) {
    const label = !output && !diff.length ? (en() ? '(No output)' : '（无输出）') : summary?.text || (en() ? 'Completed' : '已完成')
    collapsed = linesFor(block, theme.muted(label), width, theme.muted('  ⎿ '), '    ').map(row => ({ ...row, id: `${block.id}:summary:${row.id}` }))
    // Edits show what changed without being opened, like a reviewer's glance at the hunk.
    if (result?.changeSummary && diff.length) collapsed.push(...changeRows(6))
  } else if (result) {
    // Preview actual command evidence; command/cwd context is available when
    // expanded. Budget is two physical content rows plus one omission hint.
    const previewValue = output || (en() ? '(No output)' : '（无输出）')
    const evidence = linesFor(block, failed ? theme.error(previewValue.replace(/\n$/, '')) : previewValue.replace(/\n$/, ''), width, theme.muted('  ⎿ '), '    ')
      .map(row => ({ ...row, id: `${block.id}:preview:${row.id}` }))
    const budget = Math.max(0, options.previewLines ?? 3)
    if (evidence.length <= budget) collapsed = evidence
    else if (budget) {
      const shown = Math.min(2, Math.max(0, budget - 1))
      collapsed = evidence.slice(0, shown)
      collapsed.push({ id: `${block.id}:preview-more`, blockId: block.id, kind: 'tool',
        text: truncateAnsi(theme.muted(`    … ${evidence.length - shown} ${en() ? 'more lines' : '行未展开'}`), width), sourceOffset: evidence[shown]?.sourceOffset ?? 0, sourceLine: evidence[shown]?.sourceLine ?? 0 })
    }
  }
  const suffix = statusText ? `  ${statusText}` : ''
  const disclosureHint = (toggleable: boolean, open: boolean) => selected && toggleable
    ? theme.accent(width >= 70 ? `  ${open ? '▾' : '▸'} Ctrl+O` : ` ${open ? '▾' : '▸'}`) : ''
  const targetBudget = (toggleable: boolean) => Math.max(0, width - 2 - displayWidth(verb + suffix + disclosureHint(toggleable, requestedExpanded)) - 1)
  const multilineTarget = /\n/.test(toolTarget(block.call))
  let toggleable = Boolean(result && (declined || metadata.length || compactSummary && (output || diff.length) || fullRows.length > collapsed.length))
  if (result && (multilineTarget || displayWidth(target) > targetBudget(toggleable))) toggleable = true
  // Calculate source visibility from the exact header that will be drawn. A
  // focused shortcut can shorten its target; full evidence follows that fact.
  if (result && target && (multilineTarget || displayWidth(target) > targetBudget(toggleable))) {
    metadata.unshift(`${command ? '$ ' : ''}${sanitizeTerminalText(toolTarget(block.call))}`)
    fullRows = buildFullRows(metadata)
  }
  const expanded = requestedExpanded && toggleable
  const hint = disclosureHint(toggleable, expanded)
  const availableTarget = targetBudget(toggleable)
  const shownTarget = target && availableTarget > 0 ? ` ${truncateAnsi(target, availableTarget, '…')}` : ''
  const header: TranscriptRow = { id: `${block.id}:header`, blockId: block.id, kind: 'tool',
    text: truncateAnsi(`${marker} ${verb}${shownTarget}${suffix}${hint}`, width), sourceOffset: -1, sourceLine: -1, toggleable, expanded }
  return [header, ...(expanded ? fullRows : collapsed)]
}

function renderBlock(block: Block, options: TranscriptPresentationOptions, previous?: MarkdownState): { rows: TranscriptRow[]; markdown?: MarkdownState } {
  const width = Math.max(1, Math.floor(options.width)), expanded = options.expanded?.has(block.id) ?? false
  switch (block.kind) {
    case 'user': return { rows: linesFor(block, theme.user(sanitizeTerminalText(block.text)), width, theme.muted('› ')) }
    case 'assistant': return markdownRows(block, block.text, width, Boolean(block.streaming), previous, block.continuation ? '  ' : '● ')
    case 'thinking': {
      const duration = block.active && block.startedAt !== undefined ? (options.now ?? Date.now()) - block.startedAt : block.durationMs
      const label = block.active ? `${en() ? 'Thinking…' : '思考中…'} ${seconds(duration)}s` : block.durationMs === undefined ? (en() ? 'Thought' : '已思考') : t('thinking.done', { seconds: seconds(duration) })
      const interrupted = block.interrupted ? (en() ? ' · interrupted' : ' · 已中断') : ''
      const rows: TranscriptRow[] = [{ id: `${block.id}:header`, blockId: block.id, kind: 'thinking', text: truncateAnsi(theme.thinking(`∴ ${label}${interrupted}`) + (options.selectedBlockId === block.id ? theme.accent(`  ${expanded ? '▾' : '▸'} Ctrl+T`) : ''), width), sourceOffset: -1, sourceLine: -1, toggleable: true, expanded }]
      if (!expanded) return { rows }
      const rendered = markdownRows(block, block.text, width, Boolean(block.active), previous, '  ', '  ')
      return { rows: [...rows, ...rendered.rows.map(row => ({ ...row, text: theme.muted(row.text) }))], markdown: rendered.markdown }
    }
    case 'tool': return { rows: toolRows(block, { ...options, width }) }
    case 'notice': {
      const paint = block.tone === 'error' ? theme.error : block.tone === 'warning' ? theme.warning : block.tone === 'success' ? theme.ok : theme.muted
      const text = block.text === 'Guidance added to the current run.'
        ? (en() ? 'Guidance added to the current task.' : '说明已加入当前任务。') : block.text
      return { rows: linesFor(block, paint(sanitizeTerminalText(text)), width) }
    }
    case 'detail': return { rows: [...linesFor(block, theme.muted(`── ${sanitizeTerminalText(block.title)} ──`), width), ...linesFor(block, sanitizeTerminalText(block.text), width).map(row => ({ ...row, id: `${block.id}:detail:${row.id}` }))] }
    case 'divider': return { rows: linesFor(block, theme.muted(`── ${sanitizeTerminalText(block.text)} ──`), width) }
  }
}

/** Cached variants are owned weakly by immutable source blocks. Historical
 * blocks are not evicted merely because a spinner appends a newer row, while
 * replaced source and deleted conversations can be garbage collected.
 */
export function createTranscriptPresentation(maxVariants = 4) {
  let cache = new WeakMap<Block, Map<string, CacheEntry>>()
  const streamingMarkdown = new Map<string, MarkdownState>()
  return {
    render(state: TranscriptState, options: TranscriptPresentationOptions): TranscriptRow[] {
      const rows: TranscriptRow[] = []
      let previous: Block | undefined
      const activeMarkdownIds = new Set<string>()
      for (const block of state.blocks) {
        let variants = cache.get(block)
        if (!variants) { variants = new Map(); cache.set(block, variants) }
        const tick = block.kind === 'tool' && block.status === 'running' ? options.spinnerFrame ?? 0 : block.kind === 'thinking' && block.active ? Math.floor((options.now ?? Date.now()) / 1000) : 0
        const key = `${options.width}:${Boolean(options.expanded?.has(block.id))}:${options.selectedBlockId === block.id}:${options.previewLines ?? 3}:${tick}:${getLocale()}`
        let rendered = variants.get(key)
        if (!rendered) {
          rendered = { ...renderBlock(block, options, streamingMarkdown.get(block.id)), block, key }
          variants.set(key, rendered)
          while (variants.size > Math.max(1, Math.min(4, maxVariants))) variants.delete(variants.keys().next().value!)
        }
        const active = block.kind === 'assistant' && block.streaming || block.kind === 'thinking' && block.active
        if (active && rendered.markdown) { streamingMarkdown.set(block.id, rendered.markdown); activeMarkdownIds.add(block.id) }
        if (!rendered.rows.length || !rendered.rows.some(row => plain(row.text).trim())) continue
        // Separators belong to semantic boundaries, never empty cells or each
        // streamed fragment. Consecutive tools remain one compact activity.
        const separated = previous && !(previous.kind === 'tool' && block.kind === 'tool') && !(previous.kind === 'assistant' && block.kind === 'assistant' && block.continuation)
        if (separated && previous) rows.push({ id: `gap:${previous.id}:${block.id}`, blockId: block.id, kind: 'gap', text: '', sourceOffset: -2, sourceLine: -2 })
        for (const row of rendered.rows) rows.push(row)
        previous = block
      }
      for (const id of streamingMarkdown.keys()) if (!activeMarkdownIds.has(id)) streamingMarkdown.delete(id)
      return rows
    },
    clear() { cache = new WeakMap(); streamingMarkdown.clear() },
  }
}
const presentation = createTranscriptPresentation()
export function renderTranscript(state: TranscriptState, options: TranscriptPresentationOptions): TranscriptRow[] {
  return presentation.render(state, options)
}
