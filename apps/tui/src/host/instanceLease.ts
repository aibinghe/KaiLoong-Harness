import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

/**
 * Several terminal windows can share one data directory. Kernel recovery marks
 * every unfinished run as interrupted, so it may only run when no other live
 * terminal process owns conversations, and one conversation has one owner.
 */

function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

interface LeaseOwner {
  pid: number
  token: string
}

function readOwner(path: string): LeaseOwner | null {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8')) as { pid?: unknown; token?: unknown }
    return typeof value.pid === 'number' && typeof value.token === 'string' ? { pid: value.pid, token: value.token } : null
  } catch {
    return null
  }
}

function createExclusive(path: string, token: string): boolean {
  let descriptor: number
  try {
    descriptor = openSync(path, 'wx', 0o600)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
  try {
    writeSync(descriptor, JSON.stringify({ pid: process.pid, token, startedAt: Date.now() }))
  } finally {
    closeSync(descriptor)
  }
  return true
}

class LeaseConflictError extends Error {
  constructor(readonly ownerPid: number) {
    super(`This conversation is open in another FluxAgent terminal (pid ${ownerPid})`)
    this.name = 'LeaseConflictError'
  }
}

export class InstanceLeases {
  private readonly instancesRoot: string
  private readonly conversationsRoot: string
  private readonly held = new Set<string>()
  private readonly instancePath: string
  private readonly token = randomUUID()

  constructor(dataRoot: string) {
    this.instancesRoot = join(dataRoot, 'terminal-instances')
    this.conversationsRoot = join(dataRoot, 'terminal-leases')
    this.instancePath = join(this.instancesRoot, `${process.pid}-${this.token}.json`)
    mkdirSync(this.instancesRoot, { recursive: true, mode: 0o700 })
    mkdirSync(this.conversationsRoot, { recursive: true, mode: 0o700 })
  }

  /** Registers this process and reports whether it is the only live terminal. */
  register(): { sole: boolean } {
    let others = 0
    for (const name of readdirSync(this.instancesRoot)) {
      const path = join(this.instancesRoot, name)
      if (path === this.instancePath) continue
      const owner = readOwner(path)
      if (owner !== null && processAlive(owner.pid)) others++
      else rmSync(path, { force: true })
    }
    createExclusive(this.instancePath, this.token)
    return { sole: others === 0 }
  }

  acquire(conversationId: string): void {
    if (this.held.has(conversationId)) return
    const path = this.leasePath(conversationId)
    for (let attempt = 0; attempt < 2; attempt++) {
      if (createExclusive(path, this.token)) {
        this.held.add(conversationId)
        return
      }
      const owner = readOwner(path)
      if (owner?.token === this.token) {
        this.held.add(conversationId)
        return
      }
      if (owner !== null && processAlive(owner.pid)) throw new LeaseConflictError(owner.pid)
      rmSync(path, { force: true })
    }
    throw new Error(`Could not acquire the conversation lease for ${conversationId}`)
  }

  isHeldElsewhere(conversationId: string): boolean {
    if (this.held.has(conversationId)) return false
    const owner = readOwner(this.leasePath(conversationId))
    return owner !== null && owner.token !== this.token && processAlive(owner.pid)
  }

  release(conversationId: string): void {
    if (!this.held.delete(conversationId)) return
    rmSync(this.leasePath(conversationId), { force: true })
  }

  releaseAll(): void {
    for (const id of [...this.held]) this.release(id)
    rmSync(this.instancePath, { force: true })
  }

  private leasePath(conversationId: string): string {
    return join(this.conversationsRoot, `${encodeURIComponent(conversationId)}.json`)
  }
}
