import type { TerminalFrame } from './frame.js'

export interface TerminalOutput {
  write(text: string): boolean | void
  columns?: number
  rows?: number
  isTTY?: boolean
  once?(event: 'drain', listener: () => void): unknown
  on?(event: string, listener: () => void): unknown
  removeListener?(event: string, listener: () => void): unknown
}

/** Retained front/back frames, absolute row patches, and one latest pending frame. */
export class NativeTerminalRenderer {
  private front: TerminalFrame | null = null
  private pending: TerminalFrame | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private lastDraw = -Infinity
  private blocked = false
  private disposed = false
  private readonly interval: number
  private readonly drain = () => { this.blocked = false; this.schedule() }

  constructor(private readonly options: { output: TerminalOutput; fps?: number; synchronizedUpdates?: boolean }) {
    this.interval = 1000 / Math.max(1, Math.min(30, options.fps || 30))
  }

  render(frame: TerminalFrame): void { if (!this.disposed) { this.pending = frame; this.schedule() } }
  invalidate(): void { this.front = null }
  /** Approval input is enabled only after this exact frame reached an unblocked output. */
  isPresented(frame: TerminalFrame): boolean { return this.front === frame && !this.blocked }

  private schedule(): void {
    if (this.disposed || this.blocked || this.timer !== undefined || !this.pending) return
    this.timer = setTimeout(() => { this.timer = undefined; this.flush() }, Math.max(0, this.lastDraw + this.interval - performance.now()))
  }

  /** Flush is explicit for shutdown/tests; scheduled draws are capped at thirty per second. */
  flush(): void {
    if (this.disposed || this.blocked || !this.pending) return
    if (this.timer !== undefined) { clearTimeout(this.timer); this.timer = undefined }
    const next = this.pending
    this.pending = null
    const resized = !this.front || this.front.columns !== next.columns || this.front.rows !== next.rows
    let patch = ''
    if (resized) patch += '\x1b[0m\x1b[2J'
    for (let row = 0; row < next.rows; row++) {
      if (!resized && this.front?.lines[row] === next.lines[row]) continue
      // Reset before erasing so a previous background never colors the cleared tail.
      patch += `\x1b[${row + 1};1H\x1b[0m\x1b[2K${next.lines[row]}\x1b[0m`
    }
    const oldCursor = this.front?.cursor, cursor = next.cursor
    if (patch || oldCursor?.row !== cursor?.row || oldCursor?.column !== cursor?.column || oldCursor?.visible !== cursor?.visible) {
      patch = '\x1b[?25l' + patch
      if (cursor?.visible) patch += `\x1b[${cursor.row + 1};${cursor.column + 1}H\x1b[?25h`
    }
    if (patch) {
      if (this.options.synchronizedUpdates !== false) patch = '\x1b[?2026h' + patch + '\x1b[?2026l'
      const accepted = this.options.output.write(patch)
      if (accepted === false) { this.blocked = true; this.options.output.once?.('drain', this.drain) }
      this.lastDraw = performance.now()
    }
    this.front = next
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
    this.pending = null
    this.front = null
    this.options.output.removeListener?.('drain', this.drain)
  }
}
