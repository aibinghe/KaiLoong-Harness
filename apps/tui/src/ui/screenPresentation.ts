import { isAbsolute, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Lexer, walkTokens } from 'marked'
import type { ToolCall } from '@fluxos/contracts/agentTypes'
import { getLocale, t } from '../i18n'
import { displayWidth, stripAnsi, truncateAnsi, wrapAnsi } from '../terminal/index.js'
import { markdownBlockSeparator, renderMarkdown } from './markdown.js'
import { runningToolBullet } from './motion.js'
import { highlightCodeLine, inferLanguageFromPath } from './syntax.js'
import { getThemeFlavor, glyphs, isGeekTheme, osc8Link, theme } from './theme.js'
import {
  isCompactRetrieval,
  isExplorationTool,
  resultDiff,
  sanitizeTerminalText,
  toolEvidenceOutput,
  toolResultSummary,
  toolTarget,
  toolTitle,
  type DiffPreviewLine,
} from './toolPresentation.js'
import type { Block, TranscriptState } from './transcript.js'

export interface TranscriptRow {
  id: string
  blockId: string
  kind: Block['kind'] | 'gap'
  text: string
  sourceOffset: number
  sourceLine: number
  toggleable?: boolean
  expanded?: boolean
}

export interface TranscriptPresentationOptions {
  width: number
  expanded?: ReadonlySet<string>
  selectedBlockId?: string
  now?: number
  spinnerFrame?: number
  reducedMotion?: boolean
  previewLines?: number
  workspacePath?: string
  pendingToolCallId?: string
}

type SourceChunk = {
  source: string
  start: number
  end: number
  type: string
  definitions: string[]
  rendered?: { width: number; text: string }
}

type MarkdownState = {
  source: string
  streaming: boolean
  chunks: SourceChunk[]
  stableCount: number
  references: string
}

type CacheEntry = {
  block: Block
  key: string
  rows: TranscriptRow[]
  markdown?: MarkdownState
}

const en = () => getLocale() === 'en'
const seconds = (value: number | undefined) => Math.max(0, Math.round((value ?? 0) / 1_000))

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
      chunks[chunks.length - 1] = {
        ...chunk,
        source: source.slice(chunk.start, cursor),
        end: cursor,
        definitions: [...chunk.definitions, ...definitions],
        rendered: undefined,
      }
      continue
    }
    html = token.type === 'html'
    const old = previous?.chunks.find(
      chunk => chunk.start === start && chunk.end === cursor && chunk.source === token.raw && chunk.type === token.type,
    )
    chunks.push(old && streaming === previous?.streaming ? old : { source: token.raw, start, end: cursor, type: token.type, definitions })
  }
  const references = chunks.flatMap(chunk => chunk.definitions).join('\n')
  if (references !== previous?.references) chunks = chunks.map(chunk => ({ ...chunk, rendered: undefined }))
  const htmlAt = chunks.findIndex(chunk => chunk.type === 'html')
  const semantic = chunks.map((chunk, index) => ({ chunk, index })).filter(({ chunk }) => chunk.type !== 'def')
  const mutableStart = semantic[Math.max(0, semantic.length - 2)]?.index ?? 0
  return {
    source,
    streaming,
    chunks,
    references,
    stableCount: streaming ? Math.max(0, Math.min(mutableStart, htmlAt < 0 ? chunks.length : htmlAt)) : 0,
  }
}

function linesFor(
  block: Block,
  text: string,
  width: number,
  prefix = '',
  rest = ' '.repeat(displayWidth(prefix)),
  sourceStart = 0,
  sourceLineStart = 0,
  preserveIndent = false,
): TranscriptRow[] {
  const rows: TranscriptRow[] = []
  const logical = text.split('\n')
  let logicalOffset = 0
  const railPattern = new RegExp(`^(?:\\x1b\\[[0-9;:]*m)*  ${glyphs.quoteBar} (?:\\x1b\\[[0-9;:]*m)*`)

  for (let line = 0; line < logical.length; line++) {
    const value = logical[line]!
    const initial = line === 0 ? prefix : rest

    let codeRail = ''
    let remainder = value
    if (preserveIndent) {
      const match = railPattern.exec(value)
      if (match) {
        codeRail = match[0]
        remainder = value.slice(codeRail.length)
      }
    }

    const plainRemainder = stripAnsi(remainder)
    const leadingSpaces = preserveIndent ? (/^[ \t]+/.exec(plainRemainder)?.[0] ?? '') : ''
    const afterLeadingPlain = plainRemainder.slice(leadingSpaces.length)
    const listMarker = preserveIndent ? (/^(?:[•◦*-] |[0-9]+\. )/.exec(afterLeadingPlain)?.[0] ?? '') : ''

    // Extract styled body after leading indent & list marker when preserving hanging indent.
    const bodyText = preserveIndent && !codeRail && (leadingSpaces || listMarker)
      ? sliceAnsiAfterPrefix(remainder, leadingSpaces.length + listMarker.length)
      : codeRail && leadingSpaces
        ? sliceAnsiAfterPrefix(remainder, leadingSpaces.length)
        : remainder

    const maxIndent = Math.max(0, width - Math.max(displayWidth(initial), displayWidth(rest)) - displayWidth(codeRail) - 2)
    const safeLeading = truncateAnsi(leadingSpaces, maxIndent)
    const safeHanging = truncateAnsi(leadingSpaces + ' '.repeat(displayWidth(listMarker)), maxIndent)

    const firstPrefix = initial + codeRail + safeLeading + listMarker
    const continuation = rest + codeRail + safeHanging
    const available = Math.max(1, width - Math.max(displayWidth(firstPrefix), displayWidth(continuation)))
    const wrapped = wrapAnsi(bodyText, available)

    let offset = 0
    for (let part = 0; part < wrapped.length; part++) {
      const fragment = wrapped[part]!
      const character = part ? leadingSpaces.length + listMarker.length + offset : 0
      const sourceOffset = sourceStart + logicalOffset + character
      rows.push({
        id: `${block.id}:source:${sourceStart}:line:${line}:char:${character}`,
        blockId: block.id,
        kind: block.kind,
        text: truncateAnsi((part === 0 ? firstPrefix : continuation) + fragment, width),
        sourceOffset,
        sourceLine: sourceLineStart + line,
      })
      offset += stripAnsi(fragment).length
    }
    logicalOffset += stripAnsi(value).length + 1
  }
  return rows
}

/* eslint-disable no-control-regex -- Skip SGR codes when slicing plain prefix chars. */
function sliceAnsiAfterPrefix(styled: string, plainCharsToSkip: number): string {
  if (plainCharsToSkip <= 0) return styled
  let skipped = 0
  let index = 0
  let prefixSgr = ''
  while (index < styled.length && skipped < plainCharsToSkip) {
    if (styled.charCodeAt(index) === 0x1b) {
      const sgr = /^\x1b\[[0-9;:]*m/.exec(styled.slice(index))?.[0]
      if (sgr) {
        prefixSgr += sgr
        index += sgr.length
        continue
      }
    }
    const point = styled.codePointAt(index)!
    const step = point > 0xffff ? 2 : 1
    skipped += step
    index += step
  }
  return prefixSgr + styled.slice(index)
}
/* eslint-enable no-control-regex */

function markdownRows(
  block: Block,
  source: string,
  width: number,
  streaming: boolean,
  previous?: MarkdownState,
  prefix = '',
  rest = '  ',
): { rows: TranscriptRow[]; markdown: MarkdownState } {
  const markdown = markdownState(sanitizeTerminalText(source), streaming, previous)
  const rows: TranscriptRow[] = []
  let preceding: SourceChunk | undefined
  const contentWidth = Math.max(1, width - Math.max(displayWidth(prefix), displayWidth(rest)))

  for (const chunk of markdown.chunks) {
    if (!chunk.rendered || chunk.rendered.width !== contentWidth) {
      chunk.rendered = {
        width: contentWidth,
        text: renderMarkdown(chunk.source + (markdown.references ? `\n\n${markdown.references}` : ''), { width: contentWidth }),
      }
    }
    if (!stripAnsi(chunk.rendered.text).trim()) continue
    const between = preceding ? (preceding.source.match(/\n+$/)?.[0] ?? '') + markdown.source.slice(preceding.end, chunk.start) : ''
    if (preceding && markdownBlockSeparator(preceding.type, chunk.type, between) === '\n\n') {
      rows.push({
        id: `${block.id}:markdown-gap:${chunk.start}`,
        blockId: block.id,
        kind: 'gap',
        text: '',
        sourceOffset: chunk.start,
        sourceLine: markdown.source.slice(0, chunk.start).split('\n').length - 1,
      })
    }
    const startLine = markdown.source.slice(0, chunk.start).split('\n').length - 1
    const preserve = chunk.type === 'code' || chunk.type === 'list'
    for (const row of linesFor(block, chunk.rendered.text, width, rows.length ? rest : prefix, rest, chunk.start, startLine, preserve)) {
      rows.push(row)
    }
    preceding = chunk
  }
  return { rows, markdown }
}

/** Formats a structured diff line with padded line numbers, syntax coloring, word-level spans, and row background tint. */
export function renderDiffLine(line: DiffPreviewLine, availableWidth: number, lang?: string): string {
  if (line.kind === 'gap') return theme.muted('    ⋯')
  const numberText = (line.line === undefined ? '' : String(line.line)).padStart(4)
  if (line.kind === 'context') {
    const raw = sanitizeTerminalText(line.text)
    const colored = lang ? highlightCodeLine(raw, lang) : raw
    return truncateAnsi(`${theme.muted(numberText)}   ${theme.muted(colored)}`, availableWidth, '…')
  }
  const isAdd = line.kind === 'add'
  const sign = isAdd ? '+' : '-'
  const paintFg = isAdd ? theme.add : theme.remove
  const paintWord = isAdd ? theme.diffAddWord : theme.diffRemoveWord
  const paintRow = isAdd ? theme.diffAddSurface : theme.diffRemoveSurface
  const diffMode = isAdd ? 'add' : 'remove'

  const body = line.spans
    ? line.spans.map(span => {
        const safe = sanitizeTerminalText(span.text)
        if (span.highlight) return paintWord(paintFg(safe))
        return paintFg(lang ? highlightCodeLine(safe, lang, { onDiffSurface: diffMode }) : safe)
      }).join('')
    : paintFg(
        lang
          ? highlightCodeLine(sanitizeTerminalText(line.text), lang, { onDiffSurface: diffMode })
          : sanitizeTerminalText(line.text),
      )

  const content = `${theme.muted(numberText)} ${paintFg(sign)} ${body}`
  return paintRow(content, Math.max(1, availableWidth))
}

const FILE_LINK_TOOLS = new Set([
  'read_file', 'write_file', 'replace_file', 'edit_file', 'multi_edit', 'apply_patch', 'list_directory',
])

function linkToolTarget(call: ToolCall, shownText: string, workspacePath?: string): string {
  if (!shownText || !FILE_LINK_TOOLS.has(call.name)) return shownText
  const rawPath = typeof call.arguments.path === 'string' ? call.arguments.path.trim() : ''
  if (!rawPath || rawPath.includes('\n')) return shownText
  const resolved = isAbsolute(rawPath) ? rawPath : workspacePath ? resolve(workspacePath, rawPath) : ''
  if (!resolved) return shownText
  try {
    return osc8Link(shownText, pathToFileURL(resolved).href)
  } catch {
    return shownText
  }
}

function toolRows(block: Extract<Block, { kind: 'tool' }>, options: TranscriptPresentationOptions): TranscriptRow[] {
  const { width } = options
  const selected = options.selectedBlockId === block.id
  const requestedExpanded = options.expanded?.has(block.id) ?? false
  const title = toolTitle(block.call)
  const target = sanitizeTerminalText(toolTarget(block.call)).replace(/\s+/g, ' ').trim()
  const result = block.result
  const summary = result ? toolResultSummary(block.call, result) : undefined
  const diff = result ? resultDiff(result, Infinity) : []
  const declined = result?.errorKind === 'permission'
  const output = result ? sanitizeTerminalText(declined ? result.output : toolEvidenceOutput(block.call, result)) : ''
  const command = result?.data?.kind === 'command' ? result.data : undefined
  const failed = block.status === 'failed' && !declined
  const interrupted = block.status === 'interrupted'

  const elapsedMs = (options.spinnerFrame ?? 0) * 50
  const marker = block.status === 'running'
    ? runningToolBullet(elapsedMs, options.reducedMotion)
    : declined || interrupted
      ? theme.muted(glyphs.bullet)
      : failed
        ? theme.error(glyphs.bullet)
        : theme.ok(glyphs.bullet)

  const exit = command?.process.state === 'exited' ? command.process.exitCode : undefined
  const status = declined
    ? (en() ? 'Denied' : '已拒绝')
    : interrupted
      ? (en() ? 'Interrupted' : '已中断')
      : failed
        ? `${en() ? 'failed' : '失败'}${typeof exit === 'number' ? ` (${exit})` : ''}`
        : command?.process.state === 'running'
          ? (en() ? 'background' : '后台运行')
          : ''
  const statusPaint = declined ? theme.muted : failed ? theme.error : interrupted ? theme.warning : theme.muted
  const statusText = status ? statusPaint(status) : ''
  const verb = theme.heading(sanitizeTerminalText(title.verb))

  const connector = theme.muted(glyphs.connector)
  const indent = glyphs.connectorIndent
  const evidenceWidth = Math.max(1, width - displayWidth(indent))

  const metadata: string[] = []
  if (command?.cwd) metadata.push(`${en() ? 'cwd' : '目录'}: ${sanitizeTerminalText(command.cwd)}`)

  const diffLang = inferLanguageFromPath(
    result?.changeSummary?.path ?? (typeof block.call.arguments.path === 'string' ? block.call.arguments.path : undefined),
  )

  const buildFullRows = (context: string[]): TranscriptRow[] => {
    const rows: TranscriptRow[] = []
    let firstResult = true
    const appendEvidence = (value: string, section: string, paint = (text: string) => text) => {
      if (!value) return
      const rendered = linesFor(block, paint(value.replace(/\n$/, '')), width, firstResult ? connector : indent, indent)
      for (const row of rendered) rows.push({ ...row, id: `${block.id}:${section}:${row.id}` })
      firstResult = false
    }
    appendEvidence(context.join('\n'), 'metadata', theme.muted)
    appendEvidence(output, 'output', failed ? theme.error : text => text)
    diff.forEach((line, index) => {
      const prefix = firstResult ? connector : indent
      firstResult = false
      rows.push({
        id: `${block.id}:diff:${index}`,
        blockId: block.id,
        kind: 'tool',
        text: prefix + renderDiffLine(line, evidenceWidth, diffLang),
        sourceOffset: 0,
        sourceLine: index,
      })
    })
    if (result && !rows.length) appendEvidence(en() ? '(No output)' : '（无输出）', 'empty', theme.muted)
    return rows
  }

  let fullRows = buildFullRows(metadata)

  const changeRows = (limit: number): TranscriptRow[] => {
    const shown = diff.slice(0, limit)
    const rows: TranscriptRow[] = shown.map((line, index) => ({
      id: `${block.id}:change:${index}`,
      blockId: block.id,
      kind: 'tool',
      text: indent + renderDiffLine(line, evidenceWidth, diffLang),
      sourceOffset: 0,
      sourceLine: index,
    }))
    if (diff.length > shown.length) {
      const moreLabel = en()
        ? `${indent}… +${diff.length - shown.length} more lines (ctrl+o to expand)`
        : `${indent}… 还有 ${diff.length - shown.length} 行未展开 (ctrl+o 展开)`
      rows.push({
        id: `${block.id}:change-more`,
        blockId: block.id,
        kind: 'tool',
        text: truncateAnsi(theme.muted(moreLabel), width, '…'),
        sourceOffset: 0,
        sourceLine: 0,
        toggleable: true,
        expanded: false,
      })
    }
    return rows
  }

  const compactSummary = Boolean(result && !failed && !interrupted && (isCompactRetrieval(block.call) || result.changeSummary))
  let collapsed: TranscriptRow[] = []
  if (declined) {
    const label = en() ? 'You declined this operation.' : '你拒绝了这次操作。'
    collapsed = linesFor(block, theme.muted(label), width, connector, indent).map(row => ({ ...row, id: `${block.id}:declined:${row.id}` }))
  } else if (compactSummary) {
    const label = !output && !diff.length ? (en() ? '(No output)' : '（无输出）') : summary?.text || (en() ? 'Completed' : '已完成')
    collapsed = linesFor(block, theme.muted(label), width, connector, indent).map(row => ({ ...row, id: `${block.id}:summary:${row.id}` }))
    if (result?.changeSummary && diff.length) collapsed.push(...changeRows(6))
  } else if (result) {
    const previewValue = output || (en() ? '(No output)' : '（无输出）')
    const painted = failed ? theme.error(previewValue.replace(/\n$/, '')) : previewValue.replace(/\n$/, '')
    const evidence = linesFor(block, painted, width, connector, indent).map(row => ({ ...row, id: `${block.id}:preview:${row.id}` }))
    const explicitBudget = options.previewLines
    // Smart 4-line rule from Claude Code `OutputLine.tsx`: when default previewLines is active,
    // never replace a single 4th line with "... +1 line"; only fold when >= 5 visual lines.
    const budget = explicitBudget !== undefined ? Math.max(0, explicitBudget) : (evidence.length === 4 ? 4 : 3)
    if (evidence.length <= budget) {
      collapsed = evidence
    } else if (budget > 0) {
      const shown = Math.max(1, budget - 1)
      collapsed = evidence.slice(0, shown)
      const hiddenCount = evidence.length - shown
      const moreText = en()
        ? `${indent}… +${hiddenCount} more lines (${theme.mutedBold('ctrl+o')} to expand)`
        : `${indent}… ${hiddenCount} 行未展开 (${theme.mutedBold('ctrl+o')} 展开)`
      collapsed.push({
        id: `${block.id}:preview-more`,
        blockId: block.id,
        kind: 'tool',
        text: truncateAnsi(theme.muted(moreText), width, '…'),
        sourceOffset: evidence[shown]?.sourceOffset ?? 0,
        sourceLine: evidence[shown]?.sourceLine ?? 0,
        toggleable: true,
        expanded: false,
      })
    }
  }

  const suffix = statusText ? `  ${statusText}` : ''
  const disclosureHint = (toggleable: boolean, open: boolean) =>
    selected && toggleable
      ? theme.focus(width >= 68 ? `  ${open ? glyphs.collapse : glyphs.expand} Ctrl+O` : ` ${open ? glyphs.collapse : glyphs.expand}`)
      : ''

  const targetBudget = (toggleable: boolean) =>
    Math.max(0, width - 2 - displayWidth(verb + suffix + disclosureHint(toggleable, requestedExpanded)) - 1)

  const multilineTarget = /\n/.test(toolTarget(block.call))
  let toggleable = Boolean(result && (declined || metadata.length || (compactSummary && (output || diff.length)) || fullRows.length > collapsed.length))
  if (result && (multilineTarget || displayWidth(target) > targetBudget(toggleable))) toggleable = true
  if (result && target && (multilineTarget || displayWidth(target) > targetBudget(toggleable))) {
    metadata.unshift(`${command ? '$ ' : ''}${sanitizeTerminalText(toolTarget(block.call))}`)
    fullRows = buildFullRows(metadata)
  }

  const expanded = requestedExpanded && toggleable
  const hint = disclosureHint(toggleable, expanded)
  const availableTarget = targetBudget(toggleable)
  const truncatedTarget = target && availableTarget > 0 ? truncateAnsi(target, availableTarget, '…') : ''
  const linkedTarget = truncatedTarget
    ? (command ? highlightCodeLine(truncatedTarget, 'sh') : linkToolTarget(block.call, truncatedTarget, options.workspacePath))
    : ''
  const shownTarget = linkedTarget ? ` ${linkedTarget}` : ''

  const header: TranscriptRow = {
    id: `${block.id}:header`,
    blockId: block.id,
    kind: 'tool',
    text: truncateAnsi(`${marker} ${verb}${shownTarget}${suffix}${hint}`, width),
    sourceOffset: -1,
    sourceLine: -1,
    toggleable,
    expanded,
  }
  return [header, ...(expanded ? fullRows : collapsed)]
}

type ToolBlock = Extract<Block, { kind: 'tool' }>

function isGroupableExploration(block: Block | undefined, pendingToolCallId?: string): block is ToolBlock {
  if (!block || block.kind !== 'tool') return false
  if (!isExplorationTool(block.call.name)) return false
  if (pendingToolCallId && block.call.id === pendingToolCallId) return false
  if (block.status === 'failed' || block.status === 'interrupted') return false
  if (block.result?.isError || block.result?.errorKind === 'permission' || block.result?.changeSummary) return false
  return true
}

/**
 * Consecutive read-only exploration rollup modelled on Claude Code `GroupedToolUse`
 * and Antigravity CLI's exploration summary: collapses >= 2 back-to-back reads/searches
 * into one compact summary block expandable via `Ctrl+O` or mouse click.
 */
function explorationGroupRows(group: readonly ToolBlock[], options: TranscriptPresentationOptions): TranscriptRow[] {
  const width = Math.max(1, Math.floor(options.width))
  const lead = group[0]!
  const anyRunning = group.some(item => item.status === 'running')
  const selected = group.some(item => item.id === options.selectedBlockId)
  const expanded = group.some(item => options.expanded?.has(item.id))
  const elapsedMs = (options.spinnerFrame ?? 0) * 50
  const marker = anyRunning ? runningToolBullet(elapsedMs, options.reducedMotion) : theme.ok(glyphs.bullet)

  let reads = 0
  let searches = 0
  let lists = 0
  const shortTargets: string[] = []

  for (const item of group) {
    if (item.call.name === 'read_file') reads++
    else if (item.call.name === 'list_directory') lists++
    else searches++
    const raw = sanitizeTerminalText(toolTarget(item.call)).replace(/\s+/g, ' ').trim()
    if (raw) {
      const compact = item.call.name === 'search_content'
        ? `"${truncateAnsi(raw, 20, '…')}"`
        : (raw.split(/[\\/]/).pop() || raw)
      if (!shortTargets.includes(compact) && shortTargets.length < 5) shortTargets.push(compact)
    }
  }

  const counts = en()
    ? [
        reads ? `${reads === 1 ? 'Read 1 file' : `Read ${reads} files`}` : '',
        searches ? `${searches} ${searches === 1 ? 'search' : 'searches'}` : '',
        lists ? `listed ${lists} ${lists === 1 ? 'dir' : 'dirs'}` : '',
      ].filter(Boolean).join(', ')
    : [
        reads ? `读取 ${reads} 个文件` : '',
        searches ? `搜索 ${searches} 处` : '',
        lists ? `列出 ${lists} 个目录` : '',
      ].filter(Boolean).join('，')

  const groupVerb = theme.heading(anyRunning ? (en() ? 'Exploring' : '正在探索') : (en() ? 'Explored' : '已探索'))
  const hint = selected
    ? theme.focus(width >= 68 ? `  ${expanded ? glyphs.collapse : glyphs.expand} Ctrl+O` : ` ${expanded ? glyphs.collapse : glyphs.expand}`)
    : ''
  const headerContent = counts ? `${marker} ${groupVerb} ${theme.muted('·')} ${counts}${hint}` : `${marker} ${groupVerb}${hint}`

  const header: TranscriptRow = {
    id: `${lead.id}:group-header`,
    blockId: lead.id,
    kind: 'tool',
    text: truncateAnsi(headerContent, width, '…'),
    sourceOffset: -1,
    sourceLine: -1,
    toggleable: true,
    expanded,
  }

  const connector = theme.muted(glyphs.connector)
  const indent = glyphs.connectorIndent

  if (!expanded) {
    const expandTag = en() ? `(${theme.mutedBold('ctrl+o')} to expand)` : `(${theme.mutedBold('ctrl+o')} 展开)`
    const trailBudget = Math.max(8, width - displayWidth(indent) - displayWidth(stripAnsi(expandTag)) - 2)
    const trail = truncateAnsi(shortTargets.join(' · '), trailBudget, '…')
    const subText = trail ? `${connector}${theme.muted(trail)} ${theme.muted(expandTag)}` : `${connector}${theme.muted(expandTag)}`
    return [
      header,
      {
        id: `${lead.id}:group-trail`,
        blockId: lead.id,
        kind: 'tool',
        text: truncateAnsi(subText, width, '…'),
        sourceOffset: 0,
        sourceLine: 0,
        toggleable: true,
        expanded: false,
      },
    ]
  }

  const detailRows: TranscriptRow[] = []
  group.forEach((item, idx) => {
    const itemTitle = toolTitle(item.call)
    const rawTarget = sanitizeTerminalText(itemTitle.target)
    const linked = linkToolTarget(item.call, rawTarget, options.workspacePath)
    const summaryText = item.result ? toolResultSummary(item.call, item.result).text : (en() ? 'running…' : '进行中…')
    const linePrefix = idx === 0 ? connector : indent
    const lineContent = `${theme.heading(sanitizeTerminalText(itemTitle.verb))}${linked ? ` ${linked}` : ''}${summaryText ? theme.muted(` · ${summaryText}`) : ''}`
    detailRows.push({
      id: `${lead.id}:group-item:${item.id}`,
      blockId: lead.id,
      kind: 'tool',
      text: truncateAnsi(linePrefix + lineContent, width, '…'),
      sourceOffset: 0,
      sourceLine: idx,
      toggleable: true,
      expanded: true,
    })
  })
  return [header, ...detailRows]
}

function renderSingleBlock(
  block: Block,
  options: TranscriptPresentationOptions,
  previous?: MarkdownState,
): { rows: TranscriptRow[]; markdown?: MarkdownState } {
  const width = Math.max(1, Math.floor(options.width))
  const expanded = options.expanded?.has(block.id) ?? false

  switch (block.kind) {
    case 'user': {
      const prefix = isGeekTheme() ? theme.brandBold('⫸ ') : theme.muted(`${glyphs.prompt} `)
      const rawRows = linesFor(block, sanitizeTerminalText(block.text), Math.max(1, width - 1), prefix, '  ')
      if (rawRows.length > 8 && !expanded) {
        const shown = rawRows.slice(0, 3).map(row => ({
          ...row,
          text: theme.userSurface(row.text, width),
          toggleable: true,
          expanded: false,
        }))
        const hiddenCount = rawRows.length - 3
        const morePrompt = en()
          ? `  … +${hiddenCount} more input lines (click to expand)`
          : `  … 还有 ${hiddenCount} 行输入内容 (点击展开)`
        shown.push({
          id: `${block.id}:user-more`,
          blockId: block.id,
          kind: 'user',
          text: theme.userSurface(theme.muted(truncateAnsi(morePrompt, Math.max(1, width - 1), '…')), width),
          sourceOffset: rawRows[3]?.sourceOffset ?? 0,
          sourceLine: rawRows[3]?.sourceLine ?? 0,
          toggleable: true,
          expanded: false,
        })
        return { rows: shown }
      }
      const toggleable = rawRows.length > 8
      return {
        rows: rawRows.map(row => ({
          ...row,
          text: theme.userSurface(row.text, width),
          ...(toggleable ? { toggleable: true, expanded: true } : {}),
        })),
      }
    }
    case 'assistant': {
      const marker = block.continuation ? '  ' : `${glyphs.bullet} `
      const rendered = markdownRows(block, block.text, width, Boolean(block.streaming), previous, marker, '  ')
      if (!block.interrupted || !rendered.rows.length) return rendered
      return {
        ...rendered,
        rows: [
          ...rendered.rows,
          {
            id: `${block.id}:interrupted`,
            blockId: block.id,
            kind: 'assistant',
            text: truncateAnsi(`${theme.muted(glyphs.connector)}${theme.warning(t('reply.interrupted'))}`, width),
            sourceOffset: -1,
            sourceLine: -1,
          },
        ],
      }
    }
    case 'thinking': {
      const duration = block.active && block.startedAt !== undefined ? (options.now ?? Date.now()) - block.startedAt : block.durationMs
      const secs = seconds(duration)
      const label = block.active
        ? `${en() ? 'Thinking…' : '思考中…'} ${secs}s`
        : block.durationMs === undefined || secs === 0
          ? (en() ? 'Thought' : '已思考')
          : t('thinking.done', { seconds: secs })
      const interrupted = block.interrupted ? (en() ? ' · interrupted' : ' · 已中断') : ''
      const focusHint = options.selectedBlockId === block.id
        ? theme.focus(`  ${expanded ? glyphs.collapse : glyphs.expand} Ctrl+T`)
        : ''
      const headerRow: TranscriptRow = {
        id: `${block.id}:header`,
        blockId: block.id,
        kind: 'thinking',
        text: truncateAnsi(theme.thinking(`${glyphs.thinking} ${label}${interrupted}`) + focusHint, width),
        sourceOffset: -1,
        sourceLine: -1,
        toggleable: true,
        expanded,
      }
      if (!expanded) return { rows: [headerRow] }
      const rail = theme.muted(`  ${glyphs.quoteBar} `)
      const rendered = markdownRows(block, block.text, width, Boolean(block.active), previous, rail, rail)
      const gapRow: TranscriptRow = {
        id: `${block.id}:thinking-gap`,
        blockId: block.id,
        kind: 'gap',
        text: '',
        sourceOffset: -1,
        sourceLine: -1,
      }
      return {
        rows: [headerRow, gapRow, ...rendered.rows.map(row => ({ ...row, text: theme.muted(row.text) }))],
        markdown: rendered.markdown,
      }
    }
    case 'tool':
      return { rows: toolRows(block, { ...options, width }) }
    case 'notice': {
      const icon = block.tone === 'error' ? glyphs.cross : block.tone === 'warning' ? glyphs.warn : block.tone === 'success' ? glyphs.tick : glyphs.system
      const paint = block.tone === 'error' ? theme.error : block.tone === 'warning' ? theme.warning : block.tone === 'success' ? theme.ok : theme.muted
      const localized = block.text === 'Guidance added to the current run.'
        ? (en() ? 'Guidance added to the current task.' : '说明已加入当前任务。')
        : block.text
      return {
        rows: linesFor(block, paint(sanitizeTerminalText(localized)), width, paint(`${icon} `), '  '),
      }
    }
    case 'detail': {
      const cleanTitle = sanitizeTerminalText(block.title)
      const isShell = cleanTitle.startsWith('! ')
      if (isShell) {
        const header = theme.shellSurface(theme.shell(cleanTitle), width)
        const headRow: TranscriptRow = {
          id: `${block.id}:shell-head`,
          blockId: block.id,
          kind: 'detail',
          text: header,
          sourceOffset: 0,
          sourceLine: 0,
        }
        const bodyRows = linesFor(block, sanitizeTerminalText(block.text), width, theme.muted(glyphs.connector), glyphs.connectorIndent)
          .map(row => ({ ...row, id: `${block.id}:detail:${row.id}` }))
        return { rows: [headRow, ...bodyRows] }
      }
      const ruleTail = glyphs.rule.repeat(Math.max(2, Math.min(24, width - displayWidth(cleanTitle) - 5)))
      const titleLine = `${theme.muted('── ')}${theme.focusBold(cleanTitle)}${theme.muted(` ${ruleTail}`)}`
      return {
        rows: [
          ...linesFor(block, titleLine, width),
          ...linesFor(block, sanitizeTerminalText(block.text), width).map(row => ({ ...row, id: `${block.id}:detail:${row.id}` })),
        ],
      }
    }
    case 'divider': {
      const cleanText = sanitizeTerminalText(block.text)
      return { rows: linesFor(block, theme.muted(`── ${cleanText} ──`), width) }
    }
  }
}

export function createTranscriptPresentation(maxVariants = 4) {
  let cache = new WeakMap<Block, Map<string, CacheEntry>>()
  const streamingMarkdown = new Map<string, MarkdownState>()
  let last: { blocks: TranscriptState['blocks']; timed: boolean; spinning: boolean; key: string; rows: TranscriptRow[] } | undefined

  return {
    render(state: TranscriptState, options: TranscriptPresentationOptions): TranscriptRow[] {
      const timed = last?.blocks === state.blocks ? last.timed : state.blocks.some(block => block.kind === 'thinking' && block.active)
      const spinning = last?.blocks === state.blocks ? last.spinning : state.blocks.some(block => block.kind === 'tool' && block.status === 'running')
      const clock = options.now ?? Date.now()
      const blinkBucket = spinning && !options.reducedMotion ? Math.floor(((options.spinnerFrame ?? 0) * 50) / 600) : null
      const globalKey = JSON.stringify([
        options.width,
        options.selectedBlockId,
        options.previewLines,
        options.reducedMotion,
        options.workspacePath,
        options.pendingToolCallId,
        getLocale(),
        getThemeFlavor(),
        [...(options.expanded ?? [])],
        timed ? Math.floor(clock / 1_000) : null,
        blinkBucket,
      ])
      if (last?.blocks === state.blocks && last.key === globalKey) return last.rows

      const rows: TranscriptRow[] = []
      let previous: Block | undefined
      const activeMarkdownIds = new Set<string>()

      for (let index = 0; index < state.blocks.length; index++) {
        const block = state.blocks[index]!

        if (isGroupableExploration(block, options.pendingToolCallId)) {
          let end = index + 1
          while (end < state.blocks.length && isGroupableExploration(state.blocks[end], options.pendingToolCallId)) end++
          if (end - index >= 2) {
            const group = state.blocks.slice(index, end) as ToolBlock[]
            let variants = cache.get(block)
            if (!variants) { variants = new Map(); cache.set(block, variants) }
            const anyRunning = group.some(item => item.status === 'running')
            const groupExpanded = group.some(item => options.expanded?.has(item.id))
            const groupSelected = group.some(item => item.id === options.selectedBlockId)
            const groupSig = group.map(item => `${item.id}:${item.status}:${Boolean(item.result)}`).join('|')
            const groupKey = `group:${options.width}:${groupExpanded}:${groupSelected}:${Boolean(options.reducedMotion)}:${anyRunning ? (blinkBucket ?? 0) : 0}:${options.workspacePath ?? ''}:${getLocale()}:${getThemeFlavor()}:${groupSig}`
            let rendered = variants.get(groupKey)
            if (!rendered) {
              rendered = { rows: explorationGroupRows(group, options), block, key: groupKey }
              variants.set(groupKey, rendered)
              while (variants.size > Math.max(1, Math.min(4, maxVariants))) variants.delete(variants.keys().next().value!)
            }
            const separated = previous && previous.kind !== 'tool'
            if (separated && previous) {
              rows.push({ id: `gap:${previous.id}:${block.id}`, blockId: block.id, kind: 'gap', text: '', sourceOffset: -2, sourceLine: -2 })
            }
            for (const row of rendered.rows) rows.push(row)
            previous = group.at(-1)
            index = end - 1
            continue
          }
        }

        let variants = cache.get(block)
        if (!variants) { variants = new Map(); cache.set(block, variants) }
        const tick = block.kind === 'tool' && block.status === 'running'
          ? (blinkBucket ?? 0)
          : block.kind === 'thinking' && block.active
            ? Math.floor(clock / 1_000)
            : 0
        const variantKey = `${options.width}:${Boolean(options.expanded?.has(block.id))}:${options.selectedBlockId === block.id}:${options.previewLines ?? 'auto'}:${Boolean(options.reducedMotion)}:${tick}:${options.workspacePath ?? ''}:${getLocale()}:${getThemeFlavor()}`
        let rendered = variants.get(variantKey)
        if (!rendered) {
          rendered = { ...renderSingleBlock(block, options, streamingMarkdown.get(block.id)), block, key: variantKey }
          variants.set(variantKey, rendered)
          while (variants.size > Math.max(1, Math.min(4, maxVariants))) variants.delete(variants.keys().next().value!)
        }
        const active = (block.kind === 'assistant' && block.streaming) || (block.kind === 'thinking' && block.active)
        if (active && rendered.markdown) {
          streamingMarkdown.set(block.id, rendered.markdown)
          activeMarkdownIds.add(block.id)
        }
        if (!rendered.rows.length || !rendered.rows.some(row => stripAnsi(row.text).trim())) continue

        const separated = previous
          && !(previous.kind === 'tool' && block.kind === 'tool')
          && !(previous.kind === 'assistant' && block.kind === 'assistant' && block.continuation)
        if (separated && previous) {
          rows.push({ id: `gap:${previous.id}:${block.id}`, blockId: block.id, kind: 'gap', text: '', sourceOffset: -2, sourceLine: -2 })
        }
        for (const row of rendered.rows) rows.push(row)
        previous = block
      }

      for (const id of streamingMarkdown.keys()) {
        if (!activeMarkdownIds.has(id)) streamingMarkdown.delete(id)
      }
      last = { blocks: state.blocks, timed, spinning, key: globalKey, rows }
      return rows
    },
    clear() {
      cache = new WeakMap()
      streamingMarkdown.clear()
      last = undefined
    },
  }
}

const defaultPresentation = createTranscriptPresentation()
export function renderTranscript(state: TranscriptState, options: TranscriptPresentationOptions): TranscriptRow[] {
  return defaultPresentation.render(state, options)
}
