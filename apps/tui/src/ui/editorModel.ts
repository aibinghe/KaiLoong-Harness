import stringWidth from 'string-width'

/** Cursor positions are UTF-16 offsets that always sit on grapheme boundaries. */
export interface EditorState {
  value: string
  cursor: number
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const wordSegmenter = new Intl.Segmenter(undefined, { granularity: 'word' })

function boundaries(value: string): number[] {
  const points = [0]
  for (const { index, segment } of segmenter.segment(value)) points.push(index + segment.length)
  return points
}

export const emptyEditor = (value = ''): EditorState => ({ value, cursor: value.length })

export function insert(state: EditorState, text: string): EditorState {
  const clean = text.replace(/\r\n?/g, '\n').replace(/\t/g, '  ')
  return { value: state.value.slice(0, state.cursor) + clean + state.value.slice(state.cursor), cursor: state.cursor + clean.length }
}

export function moveLeft(state: EditorState): EditorState {
  const points = boundaries(state.value)
  const previous = [...points].reverse().find(point => point < state.cursor) ?? 0
  return { ...state, cursor: previous }
}

export function moveRight(state: EditorState): EditorState {
  const next = boundaries(state.value).find(point => point > state.cursor) ?? state.value.length
  return { ...state, cursor: next }
}

export function backspace(state: EditorState): EditorState {
  if (state.cursor === 0) return state
  const { cursor } = moveLeft(state)
  return { value: state.value.slice(0, cursor) + state.value.slice(state.cursor), cursor }
}

export function deleteForward(state: EditorState): EditorState {
  if (state.cursor >= state.value.length) return state
  const { cursor } = moveRight(state)
  return { value: state.value.slice(0, state.cursor) + state.value.slice(cursor), cursor: state.cursor }
}

function lineStart(state: EditorState): number {
  if (state.cursor === 0) return 0
  return state.value.lastIndexOf('\n', state.cursor - 1) + 1
}

function lineEnd(state: EditorState): number {
  const end = state.value.indexOf('\n', state.cursor)
  return end === -1 ? state.value.length : end
}

export const home = (state: EditorState): EditorState => ({ ...state, cursor: lineStart(state) })
export const end = (state: EditorState): EditorState => ({ ...state, cursor: lineEnd(state) })

export function killToStart(state: EditorState): EditorState {
  const start = lineStart(state)
  const from = start === state.cursor && start > 0 ? start - 1 : start
  return { value: state.value.slice(0, from) + state.value.slice(state.cursor), cursor: from }
}

export function killToEnd(state: EditorState): EditorState {
  const stop = lineEnd(state)
  const to = stop === state.cursor && stop < state.value.length ? stop + 1 : stop
  return { value: state.value.slice(0, state.cursor) + state.value.slice(to), cursor: state.cursor }
}

export function deleteWordBackward(state: EditorState): EditorState {
  const before = state.value.slice(0, state.cursor)
  let start = 0
  for (const { index, segment, isWordLike } of wordSegmenter.segment(before)) {
    if (isWordLike || segment.trim()) start = index
  }
  const trimmed = before.slice(0, start).replace(/\s+$/u, '')
  const from = before.slice(start).trim() ? start : trimmed.length
  return { value: state.value.slice(0, from) + state.value.slice(state.cursor), cursor: from }
}

export interface VisualLine {
  text: string
  start: number
  end: number
}

/** Hard-wraps by display width so the hardware cursor lands where the text is drawn. */
export function layout(value: string, width: number): VisualLine[] {
  const max = Math.max(1, width)
  const lines: VisualLine[] = []
  let offset = 0
  for (const logical of value.split('\n')) {
    let start = offset
    let current = ''
    let currentWidth = 0
    for (const { segment, index } of segmenter.segment(logical)) {
      const segmentWidth = stringWidth(segment)
      if (currentWidth + segmentWidth > max && current) {
        lines.push({ text: current, start, end: offset + index })
        start = offset + index
        current = ''
        currentWidth = 0
      }
      current += segment
      currentWidth += segmentWidth
    }
    lines.push({ text: current, start, end: offset + logical.length })
    offset += logical.length + 1
  }
  // The insertion cell belongs to the next visual row when the final line
  // fills its width. Drawing and vertical navigation use this same layout.
  const last = lines.at(-1)!
  if (stringWidth(last.text) === max) lines.push({ text: '', start: value.length, end: value.length })
  return lines
}

export function cursorPosition(lines: VisualLine[], cursor: number): { row: number; column: number } {
  for (let row = 0; row < lines.length; row++) {
    const line = lines[row]!
    const nextStartsHere = lines[row + 1]?.start === cursor && line.end === cursor
    if (cursor >= line.start && cursor <= line.end && !nextStartsHere) {
      return { row, column: stringWidth(line.text.slice(0, cursor - line.start)) }
    }
  }
  const last = lines.at(-1)!
  return { row: lines.length - 1, column: stringWidth(last.text) }
}

function offsetAtColumn(line: VisualLine, column: number): number {
  let width = 0
  for (const { segment, index } of segmenter.segment(line.text)) {
    const next = width + stringWidth(segment)
    if (next > column) return line.start + index
    width = next
  }
  return line.end
}

/** Moves between visual rows; returns null at the first/last row so the caller can browse history. */
export function moveVertical(state: EditorState, width: number, direction: -1 | 1): EditorState | null {
  const lines = layout(state.value, width)
  const { row, column } = cursorPosition(lines, state.cursor)
  const target = lines[row + direction]
  if (!target) return null
  return { ...state, cursor: offsetAtColumn(target, column) }
}
