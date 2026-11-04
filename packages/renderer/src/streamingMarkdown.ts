import { marked, type Token, type TokensList } from 'marked'

export interface MarkdownRenderBlock {
  readonly key: string
  readonly signature: string
  readonly tokens: TokensList
  readonly end: number
  readonly html: boolean
  readonly decorationSensitive: boolean
}
export interface MarkdownSnapshot {
  readonly source: string
  readonly streaming: boolean
  readonly blocks: readonly MarkdownRenderBlock[]
  readonly links: TokensList['links']
  readonly linksSignature: string
  readonly stableCount: number
  readonly stableOffset: number
  readonly stableLinks: TokensList['links']
  readonly referenceScanBlocks: number
  /** Number of source characters passed to the lexer in this update. */
  readonly parsedCharacters: number
}

const lexerOptions = { breaks: true, gfm: true }
function lex(source: string, links: TokensList['links'] = {}): TokensList {
  const lexer = new marked.Lexer(lexerOptions)
  Object.assign(lexer.tokens.links, links)
  return lexer.lex(source)
}
function extendStableLinks(base: TokensList['links'], blocks: readonly MarkdownRenderBlock[]): TokensList['links'] {
  let links = base
  for (const block of blocks) marked.walkTokens(block.tokens, token => {
    if (token.type !== 'def' || token.tag in links) return
    if (links === base) links = Object.assign(Object.create(null), base)
    links[token.tag] = { href: token.href, title: token.title }
  })
  return links
}
function decorationSensitive(tokens: Token[]): boolean {
  let sensitive = false
  marked.walkTokens(tokens, token => {
    if (token.type === 'code' || token.type === 'html' && /<(?:pre|code)\b/i.test(token.raw)) sensitive = true
  })
  return sensitive
}

/**
 * Markdown is not line-oriented: the last paragraph may become a table/setext
 * heading, lists may continue, and an open fence consumes every following line.
 * Keep the last two semantic blocks mutable, plus every HTML block after its
 * first opening tag. Only immutable prefixes are reused. A changed definition
 * table invalidates earlier inline reference tokens; settlement always performs
 * one canonical full lex, including the final chunk.
 */
export function parseStreamingMarkdown(source: string, streaming: boolean, previous?: MarkdownSnapshot): MarkdownSnapshot {
  const normalized = source.replace(/\r\n?/g, '\n')
  if (previous?.source === normalized && previous.streaming === streaming) return previous
  const append = streaming && previous?.streaming && normalized.startsWith(previous.source)
  let retained = append ? previous.blocks.slice(0, previous.stableCount) : []
  let offset = append ? previous.stableOffset : 0
  let stableLinks = append ? previous.stableLinks : Object.create(null) as TokensList['links']
  let tokens = lex(normalized.slice(offset), stableLinks)
  let linksSignature = JSON.stringify(tokens.links)
  let parsedCharacters = normalized.length - offset
  // Reference definitions can resolve an earlier [label] or change its target.
  // Re-lex the complete document whenever that global semantic table changes.
  if (retained.length && linksSignature !== previous?.linksSignature) {
    retained = []
    offset = 0
    stableLinks = Object.create(null)
    tokens = lex(normalized)
    linksSignature = JSON.stringify(tokens.links)
    parsedCharacters += normalized.length
  }
  const blocks: MarkdownRenderBlock[] = [...retained]
  const htmlIndex = tokens.findIndex(token => token.type === 'html')
  const groups: Token[][] = []
  for (let index = 0; index < tokens.length; index++) {
    if (index === htmlIndex) { groups.push(tokens.slice(index)); break }
    groups.push([tokens[index]])
  }
  let cursor = offset
  let exactOffsets = true
  for (const group of groups) {
    const raw = group.map(token => token.raw).join('')
    const found = normalized.indexOf(raw, cursor)
    if (found < 0) exactOffsets = false
    cursor = found < 0 ? cursor + raw.length : found + raw.length
    const first = group[0]
    const signature = raw + '\u0000' + linksSignature
    const index = blocks.length
    const old = previous?.blocks[index]
    if (old?.signature === signature && old.end === cursor) { blocks.push(old); continue }
    const grouped = [...group] as TokensList
    grouped.links = tokens.links
    blocks.push({ key: `${index}:${first?.type || 'space'}`, signature, tokens: grouped, end: cursor, html: group.some(token => token.type === 'html'), decorationSensitive: decorationSensitive(group) })
  }
  let stableCount = 0
  if (streaming && exactOffsets) {
    const semantic = blocks.map((block, index) => ({ block, index }))
      .filter(({ block }) => block.tokens.some(token => token.type !== 'space'))
    const tailIndex = semantic[Math.max(0, semantic.length - 2)]?.index ?? 0
    const firstHtml = blocks.findIndex(block => block.html)
    stableCount = firstHtml < 0 ? tailIndex : Math.min(tailIndex, firstHtml)
  }
  const newlyStable = blocks.slice(retained.length, stableCount)
  stableLinks = extendStableLinks(stableLinks, newlyStable)
  return {
    source: normalized, streaming, blocks, links: tokens.links, linksSignature,
    stableCount, stableOffset: stableCount ? blocks[stableCount - 1].end : 0, stableLinks, referenceScanBlocks: newlyStable.length,
    parsedCharacters,
  }
}

export function markdownBlockHtml(block: MarkdownRenderBlock): string {
  return marked.parser(block.tokens, { ...lexerOptions, async: false }) as string
}
