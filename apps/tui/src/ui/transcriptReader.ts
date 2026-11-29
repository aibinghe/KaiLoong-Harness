import { getLocale, t } from '../i18n'
import {
  createFrame,
  displayWidth,
  splitGraphemes,
  stripAnsi,
  TranscriptViewportModel,
  truncateAnsi,
} from '../terminal/index.js'
import { editInput } from './editorInput.js'
import { emptyEditor, type EditorState } from './editorModel.js'
import { formatByteSize } from './format.js'
import type { InputKey } from './input.js'
import { fittingHint, horizontalRule, indentRow, pairedLine } from './layout.js'
import { createTranscriptPresentation, type TranscriptRow } from './screenPresentation.js'
import { glyphs, theme } from './theme.js'
import type { TranscriptState } from './transcript.js'

const plainTrimmed = (value: string) => stripAnsi(value).trimStart()

/**
 * Full-screen expanded conversation reader (`/transcript` or `Alt+O`),
 * modelled on Claude Code's verbose transcript view with live `/` search,
 * `n`/`N` match navigation, and `{`/`}` user-prompt jumping.
 */
export class TranscriptReader {
  private readonly viewport = new TranscriptViewportModel()
  private readonly presentation = createTranscriptPresentation()
  private rows: TranscriptRow[] = []
  private prompts: number[] = []
  private searchLines: Array<{ key: string; row: number; text: string }> = []
  private search: EditorState | undefined
  private query = ''
  private matches: number[] = []
  private selected = -1

  handle(key: InputKey): 'close' | 'continue' {
    if (this.search) {
      if (key.name === 'escape' || (key.ctrl && key.name === 'c')) this.search = undefined
      else if (key.name === 'enter' && !key.shift && !key.alt) {
        this.query = this.search.value.trim()
        this.search = undefined
        this.selected = -1
        this.findMatches()
        this.jumpMatch(1)
      } else {
        this.search = editInput(this.search, key, 200)
      }
      return 'continue'
    }
    if (key.paste) return 'continue'
    if (key.name === 'escape' || (key.ctrl && key.name === 'c') || (key.alt && key.text === 'o') || key.text === 'q') return 'close'
    if (key.text === '/') this.search = emptyEditor(this.query)
    else if (key.text === 'n' || key.text === 'N') this.jumpMatch(key.text === 'n' ? 1 : -1)
    else if (key.text === '{' || key.text === '}') this.jumpPrompt(key.text === '{' ? -1 : 1)
    else if (key.name === 'end') this.viewport.followTail()
    else if (key.name === 'home') this.viewport.scroll(-this.viewport.total)
    else if (key.name === 'pageup' || key.name === 'pagedown') {
      this.viewport.scroll((key.name === 'pageup' ? -1 : 1) * Math.max(1, this.viewport.height - 1))
    } else if (key.name === 'up' || key.name === 'down') {
      this.viewport.scroll(key.name === 'up' ? -1 : 1)
    } else if (key.name === 'wheelup' || key.name === 'wheeldown') {
      this.viewport.scroll(key.name === 'wheelup' ? -3 : 3)
    }
    return 'continue'
  }

  draw(transcript: TranscriptState, columns: number, height: number) {
    const safeCols = Math.max(2, Math.floor(columns || 80))
    const safeHeight = Math.max(1, Math.floor(height || 24))
    const usable = Math.max(1, safeCols - 1)
    const margin = usable >= 35 ? 1 : 0
    const width = Math.max(1, usable - margin)

    const hasTopRule = safeHeight >= 8
    const headerRows = safeHeight >= 3 ? (hasTopRule ? 2 : 1) : 0
    const hasBottomRule = safeHeight >= 9
    const footerRows = safeHeight >= 2 ? (hasBottomRule ? 2 : 1) : 1

    const rendered = this.presentation.render(transcript, {
      width: Math.max(1, width - 2),
      now: 0,
      spinnerFrame: 0,
      reducedMotion: true,
      expanded: new Set(transcript.blocks.map(block => block.id)),
    })

    const anchor = this.viewport.following ? undefined : this.rows[this.viewport.offset]
    const selectedId = this.rows[this.matches[this.selected] ?? -1]?.id
    this.viewport.resize(Math.max(0, safeHeight - headerRows - footerRows))

    if (rendered !== this.rows) {
      this.rows = rendered
      this.prompts = []
      this.searchLines = []
      this.rows.forEach((row, index) => {
        if (row.kind === 'user' && row.blockId !== this.rows[index - 1]?.blockId) this.prompts.push(index)
        if (row.kind === 'gap') return
        const key = row.id.replace(/:char:\d+$/, '')
        const previous = this.searchLines.at(-1)
        const text = plainTrimmed(row.text).toLocaleLowerCase()
        if (previous?.key === key) previous.text += text
        else this.searchLines.push({ key, row: index, text })
      })
      this.viewport.setRows(this.rows.map(row => ({ key: row.id })))
      if (anchor && !this.rows.some(row => row.id === anchor.id)) {
        const index = this.rows.findLastIndex(row => row.blockId === anchor.blockId && row.sourceOffset <= anchor.sourceOffset)
        if (index >= 0) this.reveal(index)
      }
      this.findMatches(selectedId)
    }

    const lines = Array<string>(safeHeight).fill('')
    if (headerRows >= 1) {
      const zh = getLocale() === 'zh-CN'
      const totalBytes = transcript.blocks.reduce(
        (sum, b) => sum + Buffer.byteLength('text' in b ? b.text : b.kind === 'tool' ? (b.result?.output ?? '') : '', 'utf8'),
        0,
      )
      const statsParts = [
        width >= 56 && this.prompts.length ? (zh ? `${this.prompts.length} 轮` : `${this.prompts.length} turns`) : '',
        width >= 68 && totalBytes > 0 ? formatByteSize(totalBytes) : '',
        `${Math.min(Math.max(1, this.rows.length), this.viewport.offset + 1)}/${Math.max(1, this.rows.length)}`,
      ].filter(Boolean)
      const right = this.search ? t('reader.searchKeys') : statsParts.join(' · ')
      const queryBadge = this.query && !this.search ? theme.muted(` · "${this.query}"`) : ''
      lines[0] = indentRow(margin, pairedLine(theme.focusBold(t('reader.title')) + queryBadge, theme.muted(right), width), usable)
      if (hasTopRule) lines[1] = indentRow(margin, horizontalRule(width, theme.muted), usable)
    }

    const { start, end } = this.viewport.range
    const selectedRow = this.matches[this.selected]
    for (let index = start; index < end; index++) {
      const line = this.rows[index]!.text
      const pointer = index === selectedRow ? theme.focus(`${glyphs.prompt} `) : '  '
      lines[headerRows + index - start] = indentRow(margin, `${pointer}${line}`, usable)
    }
    if (!this.rows.length && this.viewport.height > 0) {
      lines[headerRows] = indentRow(margin, truncateAnsi(theme.muted(`  ${t('reader.empty')}`), width), usable)
    }

    const footerRow = safeHeight - 1
    if (hasBottomRule && footerRow - 1 >= headerRows) {
      lines[footerRow - 1] = indentRow(margin, horizontalRule(width, theme.muted), usable)
    }

    if (!this.search) {
      const matchBadge = this.query
        ? (this.matches.length ? theme.focus(`${Math.max(0, this.selected + 1)}/${this.matches.length}`) : theme.warning(t('reader.noMatch')))
        : ''
      const fullKeys = fittingHint([t('reader.keys'), t('reader.keysCompact'), 'Esc'], width)
      const left = matchBadge || theme.muted(fullKeys)
      const right = matchBadge ? theme.muted(fittingHint([t('reader.keysCompact'), 'Esc'], Math.max(0, width - displayWidth(matchBadge) - 3))) : ''
      lines[footerRow] = indentRow(margin, pairedLine(left, right, width), usable)
      return createFrame({ columns: safeCols, rows: safeHeight, lines, cursor: null })
    }

    const prefixPlain = `${t('reader.find')} ${glyphs.prompt} `
    const prefix = truncateAnsi(prefixPlain, Math.max(0, width - 3))
    const prefixWidth = displayWidth(prefix)
    const searchWidth = Math.max(0, width - prefixWidth)
    let cursorWidth = displayWidth(this.search.value.slice(0, this.search.cursor))
    let startOffset = 0
    const beforeCursor = this.search.value.slice(0, this.search.cursor)
    let offsetTracker = 0
    for (const segment of splitGraphemes(beforeCursor)) {
      if (cursorWidth < searchWidth) break
      offsetTracker += segment.length
      startOffset = offsetTracker
      cursorWidth -= displayWidth(segment)
    }
    lines[footerRow] = indentRow(margin, `${theme.focus(prefix)}${truncateAnsi(this.search.value.slice(startOffset), searchWidth)}`, usable)
    const column = Math.min(safeCols - 1, margin + prefixWidth + cursorWidth)
    return createFrame({ columns: safeCols, rows: safeHeight, lines, cursor: { row: footerRow, column, visible: true } })
  }

  private findMatches(selectedId?: string): void {
    const needle = this.query.toLocaleLowerCase()
    this.matches = needle ? this.searchLines.flatMap(line => line.text.includes(needle) ? [line.row] : []) : []
    if (selectedId) this.selected = this.matches.findIndex(index => this.rows[index]?.id === selectedId)
    else if (this.selected >= this.matches.length) this.selected = -1
  }

  private reveal(index: number): void {
    this.viewport.scroll(index - this.viewport.offset, false)
  }

  private jumpMatch(direction: 1 | -1): void {
    if (!this.matches.length) return
    const count = this.matches.length
    this.selected = this.selected < 0
      ? (direction > 0 ? 0 : count - 1)
      : (this.selected + direction + count) % count
    this.reveal(this.matches[this.selected]!)
  }

  private jumpPrompt(direction: 1 | -1): void {
    const offset = this.viewport.offset
    const next = direction > 0
      ? this.prompts.find(index => index > offset)
      : this.prompts.findLast(index => index < offset)
    if (next !== undefined) this.reveal(next)
  }
}
