import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import { createNodeDeviceIdentity } from './nodeCrypto'
import { type DevicePublicIdentity, type NodeDeviceIdentity, type RemoteCommandResult, type SignedCapabilityGrant } from './types'

export interface PersistedRemotePairing {
  device: DevicePublicIdentity
  grant: SignedCapabilityGrant
  pairedAt: number
}

export interface PersistedRemoteCommand {
  dedupeKey: string
  subjectDeviceId: string
  grantId: string
  commandId: string
  commandHash: string
  status: 'in_progress' | 'completed'
  startedAt: number
  expiresAt: number
  result?: RemoteCommandResult
}

export interface RemoteHostPersistentState {
  schemaVersion: 2
  identity: NodeDeviceIdentity
  pairings: PersistedRemotePairing[]
  commands: PersistedRemoteCommand[]
}

export class RemoteHostStateUnreadableError extends Error {
  readonly code = 'REMOTE_HOST_STATE_UNREADABLE'
  readonly cause: unknown

  constructor(readonly path: string, cause: unknown) {
    super('Remote host state could not be read')
    this.name = 'RemoteHostStateUnreadableError'
    this.cause = cause
  }
}

function parsePayload(value: Uint8Array): RemoteHostPersistentState {
  const parsed = JSON.parse(Buffer.from(value).toString('utf8')) as Partial<RemoteHostPersistentState>
  if (parsed.schemaVersion !== 2 || !parsed.identity?.publicIdentity?.deviceId || !Array.isArray(parsed.pairings) || !Array.isArray(parsed.commands)) {
    throw new Error('Remote host state payload is invalid')
  }
  return parsed as RemoteHostPersistentState
}

export interface RemoteStateStore {
  loadOrCreate(displayName: string, now?: number): Promise<RemoteHostPersistentState>
  save(state: RemoteHostPersistentState): Promise<void>
}

export class NodeRemoteStateStore implements RemoteStateStore {
  constructor(readonly path: string) {}

  async loadOrCreate(displayName: string, now = Date.now()): Promise<RemoteHostPersistentState> {
    try {
      return await this.load()
    } catch (error) {
      if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT') throw error
      const state: RemoteHostPersistentState = {
        schemaVersion: 2,
        identity: createNodeDeviceIdentity(displayName, now),
        pairings: [],
        commands: [],
      }
      await this.save(state)
      return state
    }
  }

  async load(): Promise<RemoteHostPersistentState> {
    const serialized = await readFile(this.path, 'utf8')
    try {
      return parsePayload(Buffer.from(serialized))
    } catch (error) {
      throw new RemoteHostStateUnreadableError(this.path, error)
    }
  }

  async save(state: RemoteHostPersistentState): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
    const temporaryPath = `${this.path}.${process.pid}.${randomUUID()}.tmp`
    let handle
    try {
      handle = await open(temporaryPath, 'wx', 0o600)
      await handle.writeFile(JSON.stringify(state, null, 2), { encoding: 'utf8' })
      await handle.sync()
      await handle.close()
      handle = undefined
      await rename(temporaryPath, this.path)
      await this.syncParentDirectory()
    } catch (error) {
      await handle?.close().catch(() => undefined)
      await unlink(temporaryPath).catch(() => undefined)
      throw error
    }
  }

  private async syncParentDirectory(): Promise<void> {
    let directory
    try {
      directory = await open(dirname(this.path), 'r')
      await directory.sync()
    } catch {} finally {
      await directory?.close().catch(() => undefined)
    }
  }
}
