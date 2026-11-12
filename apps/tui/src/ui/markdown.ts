import chalk from 'chalk'
import { Lexer, type Token, type Tokens } from 'marked'
import { displayWidth, wrapAnsi } from '../terminal/index.js'

/** Default terminal foreground carries ordinary content. Color marks intent or evidence. */
export const theme = {
  accent: chalk.cyan,
  user: (value: string) => value,
  muted: chalk.dim,
  thinking: chalk.dim.italic,
  ok: chalk.green,
  error: chalk.red,
  warning: chalk.yellow,
  code: (value: string) => value,
  heading: chalk.bold,
  link: chalk.underline,
  add: chalk.green,
  remove: chalk.red,
}

function inline(tokens: Token[] | undefined): string {
  if (!tokens) return ''
  return tokens.map(token => {
    switch (token.type) {
      case 'strong': return chalk.bold(inline((token as Tokens.Strong).tokens))
      case 'em': return chalk.italic(inline((token as Tokens.Em).tokens))
      case 'del': return chalk.strikethrough(inline((token as Tokens.Del).tokens))
      case 'codespan': return theme.code((token as Tokens.Codespan).text)
      case 'br': return '\n'
      case 'link': {
        const link = token as Tokens.Link, label = inline(link.tokens)
        return link.href && link.href !== link.text ? `${theme.link(label)} ${theme.muted(`(${link.href})`)}` : theme.link(label)
      }
      case 'image': return theme.muted(`[${(token as Tokens.Image).text || 'image'}]`)
      case 'escape': case 'text': {
        const text = token as Tokens.Text
        return text.tokens ? inline(text.tokens) : decode(text.text)
      }
      case 'html': return decode((token as Tokens.HTML).text)
      default: return 'raw' in token ? String(token.raw) : ''
    }
  }).join('')
}

function decode(text: string): string {
  return text.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
}

function indent(text: string, prefix: string, rest = ' '.repeat(displayWidth(prefix))): string {
  return text.split('\n').map((line, index) => (index === 0 ? prefix : rest) + line).join('\n')
}

/** Space is determined by the relationship between blocks, rather than every
 * Markdown token receiving an independent top margin. A heading introduces its
 * following body; an introductory paragraph introduces its list on the next line.
 */
export function markdownBlockSeparator(previousType: string, nextType: string, sourceBetween = ''): string {
  if (previousType === 'heading' || nextType === 'list' && previousType === 'paragraph') return '\n'
  if (nextType === 'heading' || [previousType, nextType].some(type => ['code', 'table', 'hr'].includes(type))) return '\n\n'
  if (previousType === 'paragraph' && nextType === 'paragraph' || previousType === 'list' || /\n[ \t]*\n/.test(sourceBetween)) return '\n\n'
  return '\n'
}

function list(token: Tokens.List, depth: number, width: number): string {
  return token.items.map((item, index) => {
    const marker = token.ordered ? `${Number(token.start || 1) + index}.` : depth % 2 === 0 ? '•' : '◦'
    const checkbox = item.task ? (item.checked ? '[x] ' : '[ ] ') : ''
    const body = item.tokens.map(child => {
      if (child.type === 'list') return list(child as Tokens.List, depth + 1, Math.max(1, width - marker.length - 1))
      if (child.type === 'text') return inline((child as Tokens.Text).tokens ?? [child])
      return block(child, depth + 1, Math.max(1, width - marker.length - 1))
    }).filter(Boolean).join('\n')
    return indent(`${checkbox}${body}`, `${marker} `)
  }).join('\n')
}

/** Fit table columns before rendering. A narrow terminal uses labeled records,
 * so neither wrapping nor clipping can hide a distant column's evidence.
 */
function table(token: Tokens.Table, width: number): string {
  const headings = token.header.map(cell => inline(cell.tokens))
  const values = token.rows.map(row => row.map(cell => inline(cell.tokens)))
  const count = headings.length
  if (!count) return ''
  const available = Math.max(1, width - 2 * (count - 1))
  const compact = headings.map(heading => /^(?:status|state|状态)$/i.test(heading.replace(/\x1b\[[0-9;:]*m/g, '').trim()))
  const flexible = compact.flatMap((fixed, index) => fixed ? [] : [index])
  const minimum = compact.filter(Boolean).length * 8 + flexible.length * 12
  if (available < minimum) {
    const records = values.length ? values : [headings.map(() => '')]
    return records.map(row => headings.map((heading, column) => {
      const label = `${theme.heading(heading)}: `
      return wrapAnsi(label + (row[column] ?? ''), width).join('\n')
    }).join('\n')).join('\n\n')
  }
  // Column tracks depend on headers and the available viewport, never on a
  // newly streamed row. Long cell content wraps inside those stable tracks.
  const tracks = flexible.length ? flexible : headings.map((_, index) => index)
  const fixedBudget = flexible.length ? compact.filter(Boolean).length * 8 : 0
  const share = Math.max(1, Math.floor((available - fixedBudget) / tracks.length))
  const widths = headings.map((_, column) => flexible.length && compact[column] ? 8 : share)
  const remainder = available - widths.reduce((sum, value) => sum + value, 0)
  for (let column = 0; column < remainder; column++) widths[tracks[column % tracks.length]!]!++
  const render = (row: string[]) => {
    const cells = headings.map((_, column) => wrapAnsi(row[column] ?? '', widths[column]!))
    const height = Math.max(1, ...cells.map(cell => cell.length))
    return Array.from({ length: height }, (_, line) => cells.map((cell, column) => {
      const value = cell[line] ?? ''
      return value + (column < count - 1 ? ' '.repeat(Math.max(0, widths[column]! - displayWidth(value))) : '')
    }).join('  ').trimEnd()).join('\n')
  }
  const rule = theme.muted(widths.map(value => '─'.repeat(value)).join('  '))
  return [render(headings.map(heading => theme.heading(heading))), rule, ...values.map(render)].join('\n')
}

function block(token: Token, depth: number, width: number): string {
  switch (token.type) {
    case 'heading': return theme.heading(inline((token as Tokens.Heading).tokens))
    case 'paragraph': return inline((token as Tokens.Paragraph).tokens)
    case 'text': return inline((token as Tokens.Text).tokens ?? [token])
    case 'code': {
      const code = token as Tokens.Code
      const label = code.lang ? theme.muted(code.lang) + '\n' : ''
      return label + code.text.split('\n').map(line => '  ' + line).join('\n')
    }
    case 'blockquote': return (token as Tokens.Blockquote).tokens.map(child => block(child, depth, Math.max(1, width - 2))).join('\n')
      .split('\n').map(line => theme.muted('› ') + chalk.italic(line)).join('\n')
    case 'list': return list(token as Tokens.List, depth, width)
    case 'table': return table(token as Tokens.Table, width)
    case 'hr': return theme.muted('─'.repeat(Math.max(1, Math.min(width, 24))))
    case 'html': return decode((token as Tokens.HTML).text).trimEnd()
    case 'space': case 'def': return ''
    default: return 'raw' in token ? String(token.raw).trimEnd() : ''
  }
}

export function renderMarkdown(source: string, options: { width?: number } = {}): string {
  const width = Math.max(1, Math.floor(options.width ?? 80))
  const tokens = new Lexer({ gfm: true }).lex(source)
  let output = '', previousType = '', between = ''
  for (const token of tokens) {
    const rendered = block(token, 0, width)
    if (!rendered) { between += token.raw; continue }
    if (output) output += markdownBlockSeparator(previousType, token.type, between)
    output += rendered
    previousType = token.type
    between = token.raw.match(/\n+$/)?.[0] ?? ''
  }
  return output.replace(/\n+$/, '')
}
