/* eslint-disable no-control-regex -- Terminal protocol parsing intentionally matches control bytes. */
import stringWidth from 'string-width'

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const RESET = '\x1b[0m'
const SGR = /^\x1b\[[0-9;:]*m$/

function updateStyle(state: Map<string, string>, token: string): string {
  const parts = token.slice(2, -1).split(';')
  for (let index = 0; index < parts.length; index++) {
    const parameter = parts[index] || '0', code = Number(parameter.split(':')[0])
    if (!code) { state.clear(); continue }
    if (code === 22) { state.delete('1'); state.delete('2'); continue }
    const reset: Record<number, string[]> = { 23: ['3', '20'], 24: ['4'], 25: ['5'], 27: ['7'], 28: ['8'], 29: ['9'], 39: ['fg'], 49: ['bg'], 54: ['frame'], 55: ['53'], 59: ['under-color'] }
    if (reset[code]) { reset[code]!.forEach(key => state.delete(key)); continue }
    let key = String(code), value = parameter
    if (code >= 30 && code <= 37 || code >= 90 && code <= 97 || code === 38) key = 'fg'
    else if (code >= 40 && code <= 47 || code >= 100 && code <= 107 || code === 48) key = 'bg'
    else if (code === 58) key = 'under-color'
    else if (code === 51 || code === 52) key = 'frame'
    else if (code === 6) key = '5'
    else if (code === 21) { key = '4'; value = '4:2' }
    else if (code >= 10 && code <= 19) key = 'font'
    if ([38, 48, 58].includes(code) && !parameter.includes(':')) {
      const count = parts[index + 1] === '2' ? 4 : parts[index + 1] === '5' ? 2 : 0
      if (!count || index + count >= parts.length) continue
      value = parts.slice(index, index + count + 1).join(';'); index += count
    }
    // Unknown SGR parameters are harmless, but do not grow replay state without bound.
    if (code > 107) continue
    if (code === 10 || parameter === '4:0') state.delete(key)
    else state.set(key, value)
  }
  return state.size ? `\x1b[${[...state.values()].join(';')}m` : ''
}

/** Only SGR is carried into a framebuffer: model output cannot move the cursor. */
function tokens(source: string): string[] {
  const result: string[] = []
  let plain = ''
  const flush = () => { for (const { segment } of segmenter.segment(plain)) result.push(segment); plain = '' }
  for (let index = 0; index < source.length;) {
    const code = source.charCodeAt(index)
    if (code === 0x1b || code === 0x9b || code === 0x9d) {
      flush()
      const rest = source.slice(index)
      const sequence = /^(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/.exec(rest)?.[0]
        || /^(?:\x1b\]|\x9d)[^\x07\x1b]*(?:\x07|\x1b\\|$)/.exec(rest)?.[0]
        || /^\x1b[PX^_][\s\S]*?(?:\x1b\\|$)/.exec(rest)?.[0]
        || /^\x1b[ -/]*[@-~]/.exec(rest)?.[0]
      if (sequence) { if (SGR.test(sequence)) result.push(sequence); index += sequence.length }
      else { index++; while (index < source.length && '[0123456789;:?'.includes(source[index]!)) index++ }
      continue
    }
    if (code === 9) { flush(); result.push(' ', ' '); index++; continue }
    if (code === 10 || code === 13) { flush(); if (code === 10 || source.charCodeAt(index + 1) !== 10) result.push('\n'); index++; continue }
    if (code < 32 || code >= 0x7f && code < 0xa0) { index++; continue }
    const point = source.codePointAt(index)!
    plain += String.fromCodePoint(point)
    index += point > 0xffff ? 2 : 1
  }
  flush()
  return result
}

export function sanitizeText(text: string): string { return tokens(text).join('') }

export function displayWidth(text: string): number {
  return tokens(text).reduce((sum, token) => sum + (SGR.test(token) || token === '\n' ? 0 : stringWidth(token)), 0)
}

/** Graphemes remain whole, and styles are reset at every physical row boundary. */
export function wrapAnsi(text: string, width: number): string[] {
  const limit = Math.max(0, Number.isFinite(width) ? Math.floor(width) : 0)
  if (!limit) return ['']
  const rows: string[] = []
  let row = '', occupied = 0, styles = ''
  const style = new Map<string, string>()
  const emit = () => { rows.push(row + (styles ? RESET : '')); row = styles; occupied = 0 }
  for (const token of tokens(text)) {
    if (SGR.test(token)) {
      styles = updateStyle(style, token)
      row += token
      continue
    }
    if (token === '\n') { emit(); continue }
    const cells = stringWidth(token)
    if (cells > limit) { if (occupied) emit(); row += '�'; occupied++; continue }
    if (occupied + cells > limit) emit()
    row += token
    occupied += cells
  }
  rows.push(row + (styles ? RESET : ''))
  return rows
}

export function truncateAnsi(text: string, width: number, ellipsis = ''): string {
  const limit = Math.max(0, Number.isFinite(width) ? Math.floor(width) : 0)
  const all = tokens(text), newline = all.indexOf('\n')
  const first = all.slice(0, newline < 0 ? undefined : newline)
  if (!limit) return ''
  const total = first.reduce((sum, token) => sum + (SGR.test(token) ? 0 : stringWidth(token)), 0)
  const suffix = total > limit ? truncateAnsi(ellipsis, limit) : ''
  const available = limit - displayWidth(suffix)
  let result = '', occupied = 0, styled = false
  for (const token of first) {
    if (SGR.test(token)) { result += token; styled = true; continue }
    const cells = stringWidth(token)
    if (occupied + cells > available) break
    result += token; occupied += cells
  }
  return result + (styled ? RESET : '') + suffix
}
