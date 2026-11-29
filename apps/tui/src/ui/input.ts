/* eslint-disable no-control-regex -- Terminal input decoding intentionally parses escape and OSC control bytes. */
import { setDetectedColorScheme } from './theme.js'

export interface InputKey {
  name: string
  text?: string
  ctrl?: boolean
  alt?: boolean
  shift?: boolean
  paste?: boolean
  row?: number
  column?: number
}

const CSI_KEYS: Record<string, string> = { A: 'up', B: 'down', C: 'right', D: 'left', H: 'home', F: 'end', Z: 'tab' }
const TILDE_KEYS: Record<string, string> = { '1': 'home', '2': 'insert', '3': 'delete', '4': 'end', '5': 'pageup', '6': 'pagedown', '7': 'home', '8': 'end' }

/** Decode complete terminal sequences before dispatch. Paste is one edit, never a series of commands. */
export class InputDecoder {
  private pending = ''
  private pasted: string | null = null
  private escapeTimer?: ReturnType<typeof setTimeout>

  constructor(private readonly emit: (key: InputKey) => void) {}

  discardPendingEscape(): void {
    if (this.pending !== '\x1b') return
    clearTimeout(this.escapeTimer)
    this.pending = ''
  }

  write(data: string): void {
    clearTimeout(this.escapeTimer)
    this.pending += data
    while (this.pending) {
      if (this.pasted !== null) {
        const end = this.pending.indexOf('\x1b[201~')
        if (end < 0) {
          // Retain a possible split closing marker, even when its bytes arrive separately.
          let suffix = 0
          for (let size = 1; size < 6; size++) if (this.pending.endsWith('\x1b[201~'.slice(0, size))) suffix = size
          this.pasted += this.pending.slice(0, this.pending.length - suffix)
          this.pending = this.pending.slice(this.pending.length - suffix)
          return
        }
        const text = this.pasted + this.pending.slice(0, end)
        this.pasted = null
        this.pending = this.pending.slice(end + 6)
        this.emit({ name: 'text', text, paste: true })
        continue
      }
      if (this.pending.startsWith('\x1b[200~')) {
        this.pasted = ''
        this.pending = this.pending.slice(6)
        continue
      }
      if (this.pending[0] === '\x1b') {
        const osc = /^\x1b\]([^\x07\x1b]*)(?:\x07|\x1b\\)/.exec(this.pending)
        if (osc) {
          this.pending = this.pending.slice(osc[0].length)
          const bgMatch = /^11;rgb:([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})/i.exec(osc[1] ?? '')
          if (bgMatch) {
            const norm = (hex: string) => parseInt(hex, 16) / (16 ** hex.length - 1)
            const luminance = 0.299 * norm(bgMatch[1]!) + 0.587 * norm(bgMatch[2]!) + 0.114 * norm(bgMatch[3]!)
            setDetectedColorScheme(luminance > 0.55 ? 'light' : 'dark')
            this.emit({ name: 'themechange' })
          }
          continue
        }
        if (/^\x1b\][^\x07\x1b]*\x1b?$/.test(this.pending)) {
          this.escapeTimer = setTimeout(() => { this.pending = '' }, 50)
          return
        }
        const mouse = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/.exec(this.pending)
        if (mouse) {
          this.pending = this.pending.slice(mouse[0].length)
          const code = Number(mouse[1])
          const name = code & 64 ? (code & 1 ? 'wheeldown' : 'wheelup') : mouse[4] === 'M' && (code & 3) === 0 ? 'click' : 'mouse'
          this.emit({ name, column: Number(mouse[2]) - 1, row: Number(mouse[3]) - 1, shift: Boolean(code & 4), alt: Boolean(code & 8), ctrl: Boolean(code & 16) })
          continue
        }
        const csi = /^\x1b\[([0-?]*)([ -/]*)([@-~])/.exec(this.pending)
        if (csi) {
          this.pending = this.pending.slice(csi[0].length)
          const args = csi[1]!.split(';')
          const final = csi[3]!
          if (csi[2]) continue
          const modifier = Number((args[1] ?? '1').split(':')[0]) - 1
          const flags = { shift: Boolean(modifier & 1), alt: Boolean(modifier & 2), ctrl: Boolean(modifier & 4) }
          const name = final === '~' ? TILDE_KEYS[args[0]!] : CSI_KEYS[final]
          // Kitty keyboard / modifyOtherKeys (common Shift+Enter encodings).
          if (final === 'u' || (final === '~' && args[0] === '27')) {
            if (args[1]?.split(':')[1] === '3') continue // Kitty key release.
            const code = Number(final === 'u' ? args[0] : args[2])
            const key = code === 13 ? 'enter' : code === 27 ? 'escape' : code === 9 ? 'tab' : code === 127 ? 'backspace' : flags.ctrl && code >= 65 && code <= 122 ? String.fromCodePoint(code).toLowerCase() : 'text'
            if (Number.isInteger(code) && code > 0 && code <= 0x10ffff) this.emit({ name: key, text: key === 'text' ? String.fromCodePoint(code) : undefined, ...flags })
          } else if (name) this.emit({ name, ...flags, shift: final === 'Z' || flags.shift })
          // Unknown terminal replies and control sequences are consumed, never inserted.
          continue
        }
        const ss3 = /^\x1bO([A-DFH])/.exec(this.pending)
        if (ss3) {
          this.pending = this.pending.slice(3)
          this.emit({ name: CSI_KEYS[ss3[1]!]! })
          continue
        }
        if (this.pending === '\x1b' || /^\x1b(?:\[[0-?]*[ -/]*|O)$/.test(this.pending)) {
          this.escapeTimer = setTimeout(() => {
            if (this.pending === '\x1b') this.emit({ name: 'escape' })
            this.pending = ''
          }, 40)
          return
        }
        const afterEscape = this.pending.length > 1 ? String.fromCodePoint(this.pending.codePointAt(1)!) : undefined
        if (afterEscape) {
          this.pending = this.pending.slice(1 + afterEscape.length)
          this.emit({ name: afterEscape === '\r' || afterEscape === '\n' ? 'enter' : afterEscape === '\x7f' ? 'backspace' : 'text', text: afterEscape, alt: true })
        } else this.pending = ''
        continue
      }
      const character = String.fromCodePoint(this.pending.codePointAt(0)!)
      this.pending = this.pending.slice(character.length)
      const code = character.charCodeAt(0)
      if (character === '\r') {
        if (this.pending.startsWith('\n')) this.pending = this.pending.slice(1)
        this.emit({ name: 'enter' })
      } else if (character === '\n') this.emit({ name: 'j', ctrl: true })
      else if (character === '\t') this.emit({ name: 'tab' })
      else if (character === '\x7f' || character === '\b') this.emit({ name: 'backspace' })
      else if (code > 0 && code < 27) this.emit({ name: String.fromCharCode(code + 96), ctrl: true })
      else if (code >= 32) this.emit({ name: 'text', text: character })
    }
  }

  dispose(): void {
    clearTimeout(this.escapeTimer)
    this.pending = ''
    this.pasted = null
  }
}
