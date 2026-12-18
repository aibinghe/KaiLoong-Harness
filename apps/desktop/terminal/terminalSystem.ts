import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import type { IPty } from 'node-pty'
import { buildSanitizedChildEnv } from '@kailoongos/platform'
import { createProcessTerminator, type ProcessTerminationReceipt } from '@kailoongos/platform/process'
import type {
  DesktopTerminalBuffer,
  DesktopTerminalChunk,
  DesktopTerminalEvent,
  DesktopTerminalSession,
} from './terminalTypes'

const DEFAULT_COLS = 100
const DEFAULT_ROWS = 24
const MAX_SESSIONS = 12
const MAX_WRITE_LENGTH = 256 * 1024
const MAX_BUFFER_LENGTH = 1_500_000
const MAX_BUFFER_CHUNKS = 1000

interface TerminalPtyFactory {
  spawn(file: string, args: string[], options: {
    name: string
    cols: number
    rows: number
    cwd: string
    env: Record<string, string>
  }): IPty
}

interface ManagedTerminalSession {
  info: DesktopTerminalSession
  process: IPty
  chunks: DesktopTerminalChunk[]
  bufferLength: number
  nextSeq: number
  disposables: Array<{ dispose(): void }>
  omittedChars: number
  exited: boolean
  exitWaiters: Set<() => void>
  terminate: () => Promise<ProcessTerminationReceipt>
}

function boundedInteger(value: unknown, fallback: number, minimum: number, maximum: number): number {
  const numeric = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback
  return Math.min(maximum, Math.max(minimum, numeric))
}

function terminalEnvironment(): Record<string, string> {
  const sanitized = buildSanitizedChildEnv({ baseEnv: process.env })
  const environment = Object.fromEntries(
    Object.entries(sanitized).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  )
  for (const key of Object.keys(environment)) {
    const upper = key.toUpperCase()
    if (upper === 'ELECTRON_RUN_AS_NODE' || upper === 'NODE_OPTIONS') {
      delete environment[key]
    }
  }
  environment.TERM = 'xterm-256color'
  environment.COLORTERM = 'truecolor'
  environment.TERM_PROGRAM = 'KaiLoong Harness'
  return environment
}

export function desktopTerminalShell(platform: NodeJS.Platform = process.platform, environment: NodeJS.ProcessEnv = process.env): string {
  if (platform === 'win32') return environment.FLUXAGENT_POWERSHELL || environment.POWERSHELL || 'powershell.exe'
  return environment.SHELL || (platform === 'darwin' ? '/bin/zsh' : '/bin/bash')
}

export function desktopTerminalShellArguments(platform: NodeJS.Platform = process.platform): string[] {
  return platform === 'win32' ? ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass'] : ['-l']
}

function shellLabel(shell: string): string {
  return basename(shell).replace(/\.exe$/i, '') || 'shell'
}

function copySession(session: DesktopTerminalSession): DesktopTerminalSession {
  return { ...session }
}

export class DesktopTerminalSystem {
  private readonly sessions = new Map<string, ManagedTerminalSession>()
  private ptyFactory?: TerminalPtyFactory
  private readonly closing = new Map<string, Promise<boolean>>()
  private destroying?: Promise<void>
  private destroyed = false

  constructor(
    private readonly emit: (event: DesktopTerminalEvent) => void,
    ptyFactory?: TerminalPtyFactory,
    private readonly lifecycle: {
      terminate?: (pid: number) => Promise<ProcessTerminationReceipt>
      closeTimeoutMs?: number
    } = {},
  ) {
    this.ptyFactory = ptyFactory
  }

  list(): DesktopTerminalSession[] {
    return Array.from(this.sessions.values(), session => copySession(session.info))
  }

  async create(options: {
    cwd: string
    cols?: number
    rows?: number
    workspaceId?: string
    remote?: { file: string; args: string[]; label: string; cwd: string }
    validate?: () => void
  }): Promise<DesktopTerminalSession> {
    if (this.destroyed) throw new Error('Terminal system is shutting down')
    if (this.sessions.size >= MAX_SESSIONS) throw new Error(`最多同时打开 ${MAX_SESSIONS} 个终端`)
    if (!options.cwd || typeof options.cwd !== 'string') throw new Error('Terminal workspace is required')
    if (!this.ptyFactory) this.ptyFactory = await import('node-pty')
    if (this.destroyed) throw new Error('Terminal system is shutting down')
    if (this.sessions.size >= MAX_SESSIONS) throw new Error(`最多同时打开 ${MAX_SESSIONS} 个终端`)

    options.validate?.()
    const shell = options.remote?.file ?? desktopTerminalShell()
    const label = options.remote?.label ?? shellLabel(shell)
    const cols = boundedInteger(options.cols, DEFAULT_COLS, 20, 400)
    const rows = boundedInteger(options.rows, DEFAULT_ROWS, 5, 200)
    const processHandle = this.ptyFactory.spawn(shell, options.remote?.args ?? desktopTerminalShellArguments(), {
      name: 'xterm-256color',
      cols,
      rows,
      cwd: options.cwd,
      env: terminalEnvironment(),
    })
    const now = Date.now()
    const info: DesktopTerminalSession = {
      id: `terminal-${randomUUID()}`,
      pid: processHandle.pid,
      title: this.nextTitle(),
      shell: label,
      cwd: options.remote?.cwd ?? options.cwd,
      ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}),
      status: 'running',
      cols,
      rows,
      createdAt: now,
      updatedAt: now,
    }
    const managed: ManagedTerminalSession = {
      info,
      process: processHandle,
      chunks: [],
      bufferLength: 0,
      nextSeq: 0,
      disposables: [],
      omittedChars: 0,
      exited: false,
      exitWaiters: new Set(),
      terminate: () => Promise.reject(new Error('Terminal ownership not initialized')),
    }
    managed.terminate = this.lifecycle.terminate
      ? () => this.lifecycle.terminate!(info.pid)
      : createProcessTerminator(info.pid, () => managed.exited)
    this.sessions.set(info.id, managed)
    managed.disposables.push(processHandle.onData(data => this.handleData(info.id, data)))
    managed.disposables.push(processHandle.onExit(event => this.handleExit(info.id, event.exitCode, event.signal)))
    this.emit({ type: 'status', session: copySession(info) })
    return copySession(info)
  }

  read(sessionId: string, sinceSeq = 0): DesktopTerminalBuffer {
    const session = this.requireSession(sessionId)
    const cursor = boundedInteger(sinceSeq, 0, 0, Number.MAX_SAFE_INTEGER)
    return {
      session: copySession(session.info),
      chunks: session.chunks.filter(chunk => chunk.seq > cursor).map(chunk => ({ ...chunk })),
      omittedChars: cursor < (session.chunks[0]?.seq ?? session.nextSeq + 1) ? session.omittedChars : 0,
    }
  }

  write(sessionId: string, data: string): DesktopTerminalSession {
    const session = this.requireSession(sessionId)
    if (session.info.status !== 'running') throw new Error('这个终端已经结束')
    if (typeof data !== 'string' || data.length === 0) return copySession(session.info)
    if (data.length > MAX_WRITE_LENGTH) throw new Error('一次写入的内容过大')
    session.process.write(data)
    session.info.updatedAt = Date.now()
    return copySession(session.info)
  }

  resize(sessionId: string, cols: number, rows: number): DesktopTerminalSession {
    const session = this.requireSession(sessionId)
    const nextCols = boundedInteger(cols, session.info.cols, 20, 400)
    const nextRows = boundedInteger(rows, session.info.rows, 5, 200)
    if (nextCols === session.info.cols && nextRows === session.info.rows) return copySession(session.info)
    if (session.info.status === 'running') session.process.resize(nextCols, nextRows)
    session.info.cols = nextCols
    session.info.rows = nextRows
    session.info.updatedAt = Date.now()
    return copySession(session.info)
  }

  close(sessionId: string): Promise<boolean> {
    const existing = this.closing.get(sessionId)
    if (existing) return existing
    const session = this.sessions.get(sessionId)
    if (!session) return Promise.resolve(false)
    const pending = Promise.resolve().then(async () => {
      try {
        // An exited PTY may still own surviving background process groups.
        session.info.status = session.exited ? 'exited' : 'stopping'
        this.emit({ type: 'status', session: copySession(session.info) })
        const receipt = await session.terminate()
        if (receipt.status !== 'confirmed') throw new Error(`Terminal termination unconfirmed: ${receipt.error || 'unknown'}`)
        if (!session.exited) {
          session.process.kill()
          if (!session.exited) await new Promise<void>((resolve, reject) => {
            const done = () => { clearTimeout(timer); session.exitWaiters.delete(done); resolve() }
            const timer = setTimeout(() => {
              session.exitWaiters.delete(done)
              reject(new Error('Terminal exit acknowledgement unconfirmed'))
            }, this.lifecycle.closeTimeoutMs ?? 2000)
            session.exitWaiters.add(done)
          })
        }
        const failures: unknown[] = []
        for (const disposable of session.disposables) {
          try { disposable.dispose() } catch (error) { failures.push(error) }
        }
        if (failures.length) throw new AggregateError(failures, 'Terminal listener disposal incomplete')
        this.sessions.delete(sessionId)
        this.emit({ type: 'removed', sessionId })
        return true
      } catch (error) {
        session.info.status = 'error'
        session.info.error = error instanceof Error ? error.message : String(error)
        this.emit({ type: 'status', session: copySession(session.info) })
        throw error
      }
    }).finally(() => { this.closing.delete(sessionId) })
    this.closing.set(sessionId, pending)
    return pending
  }

  destroy(): Promise<void> {
    if (this.destroying) return this.destroying
    this.destroyed = true
    this.destroying = Promise.allSettled(Array.from(this.sessions.keys(), id => this.close(id))).then(results => {
      const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (errors.length) throw new AggregateError(errors, `Terminal shutdown unconfirmed for ${errors.length} session(s)`)
    }).finally(() => { this.destroying = undefined })
    return this.destroying
  }

  private nextTitle(): string {
    const titles = new Set(Array.from(this.sessions.values(), session => session.info.title))
    let index = 1
    while (titles.has(`会话 ${index}`)) index += 1
    return `会话 ${index}`
  }

  private handleData(sessionId: string, data: string): void {
    const session = this.sessions.get(sessionId)
    if (!session || !data) return
    const chunk = { seq: ++session.nextSeq, data }
    session.chunks.push(chunk)
    session.bufferLength += data.length
    while ((session.bufferLength > MAX_BUFFER_LENGTH || session.chunks.length > MAX_BUFFER_CHUNKS) && session.chunks.length > 1) {
      const removed = session.chunks.shift()
      if (removed) { session.bufferLength -= removed.data.length; session.omittedChars += removed.data.length }
    }
    if (session.bufferLength > MAX_BUFFER_LENGTH) {
      let cut = session.chunks[0].data.length - MAX_BUFFER_LENGTH
      if (/^[\uDC00-\uDFFF]$/.test(session.chunks[0].data[cut] || '')) cut++
      session.chunks[0].data = session.chunks[0].data.slice(cut)
      session.bufferLength -= cut
      session.omittedChars += cut
    }
    session.info.updatedAt = Date.now()
    this.emit({ type: 'data', sessionId, ...chunk })
  }

  private handleExit(sessionId: string, exitCode: number, signal?: number): void {
    const session = this.sessions.get(sessionId)
    if (!session) return
    session.exited = true
    session.info.status = 'exited'
    session.info.exitCode = exitCode
    session.info.exitSignal = signal
    session.info.updatedAt = Date.now()
    for (const resolve of session.exitWaiters) resolve()
    this.emit({ type: 'status', session: copySession(session.info) })
  }

  private requireSession(sessionId: string): ManagedTerminalSession {
    if (!sessionId || typeof sessionId !== 'string') throw new Error('Terminal session is required')
    const session = this.sessions.get(sessionId)
    if (!session) throw new Error('找不到这个终端')
    return session
  }
}
