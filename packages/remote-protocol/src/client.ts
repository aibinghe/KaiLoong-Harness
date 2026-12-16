import { toJsonValue, type JsonValue } from './canonical'
import type { RemoteClientCrypto } from './clientCrypto'
import { type RemoteClientTransport } from './browserTransport'
import {
  REMOTE_PROTOCOL_VERSION,
  type DevicePublicIdentity,
  type NodeDeviceIdentity,
  type RemoteCapability,
  type RemoteCommand,
  type RemoteCommandResult,
  type RemoteControlSessionSummary,
  type RemoteEventWindow,
  type SignedCapabilityGrant,
} from './types'

type RemoteCommandInput = RemoteCommand extends infer Command
  ? Command extends RemoteCommand
    ? Omit<Command, 'protocolVersion' | 'commandId' | 'clientInstanceId' | 'createdAt'>
    : never
  : never

export interface PairedRemoteClientState {
  schemaVersion: 1
  identity: NodeDeviceIdentity
  host: DevicePublicIdentity
  grant: SignedCapabilityGrant
}

export interface PairRemoteClientOptions {
  crypto: RemoteClientCrypto
  identity?: NodeDeviceIdentity
  displayName?: string
  capabilities?: readonly RemoteCapability[]
  now?: number | (() => number)
  clientInstanceId?: string
}

export class RemoteCommandError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'RemoteCommandError'
  }
}

export class RemoteClient {
  protected constructor(
    readonly state: PairedRemoteClientState,
    private readonly transport: RemoteClientTransport,
    readonly clientInstanceId: string,
    private readonly cryptography: RemoteClientCrypto,
  ) {}

  static async pairWithCrypto(code: string, transport: RemoteClientTransport, options: PairRemoteClientOptions): Promise<RemoteClient> {
    const now = typeof options.now === 'function' ? options.now() : options.now ?? Date.now()
    const invite = await options.crypto.decodePairingInvite(code, now)
    const identity = options.identity ?? await options.crypto.createDeviceIdentity(options.displayName ?? 'KaiLoong Harness mobile', now)
    const requested = options.capabilities ?? invite.payload.offeredCapabilities
    const response = await options.crypto.createPairingResponse(identity, invite, requested, now)
    const grant = await transport.pair(response)
    const verificationTime = typeof options.now === 'function' ? options.now() : options.now ?? Date.now()
    if (!await options.crypto.verifyCapabilityGrant(grant, invite.payload.host, identity.publicIdentity, verificationTime)) throw new Error('Remote host returned an invalid capability grant')
    return new RemoteClient({ schemaVersion: 1, identity, host: invite.payload.host, grant }, transport, options.clientInstanceId ?? options.crypto.randomUUID(), options.crypto)
  }

  static async restoreWithCrypto(state: PairedRemoteClientState, transport: RemoteClientTransport, cryptography: RemoteClientCrypto, now = Date.now(), clientInstanceId = cryptography.randomUUID()): Promise<RemoteClient> {
    try {
      if (state?.schemaVersion !== 1 || !state.identity?.publicIdentity
        || typeof state.identity.signingPrivateKey !== 'string' || !state.identity.signingPrivateKey
        || typeof state.identity.exchangePrivateKey !== 'string' || !state.identity.exchangePrivateKey
        || !await cryptography.verifyCapabilityGrant(state.grant, state.host, state.identity.publicIdentity, now)) {
        throw new Error('Missing credentials or invalid capability grant')
      }
    } catch (cause) {
      throw new Error('Saved remote pairing is invalid or expired', { cause })
    }
    return new RemoteClient(JSON.parse(JSON.stringify(state)) as PairedRemoteClientState, transport, clientInstanceId, cryptography)
  }

  async claimControl(takeover = false): Promise<RemoteControlSessionSummary> {
    return this.expectData(await this.execute(this.command({ type: 'control.claim', takeover }))) as unknown as RemoteControlSessionSummary
  }

  async releaseControl(): Promise<void> {
    this.expectData(await this.execute(this.command({ type: 'control.release' })))
  }

  async execute(command: RemoteCommand): Promise<RemoteCommandResult> {
    const request = await this.cryptography.sealRemoteMessage(this.state.identity, this.state.host, {
      kind: 'command',
      grantId: this.state.grant.payload.grantId,
      command,
    })
    let responseEnvelope
    try {
      responseEnvelope = await this.transport.exchange(request)
    } catch {
      responseEnvelope = await this.transport.exchange(request)
    }
    const response = await this.cryptography.openRemoteMessage(this.state.identity, this.state.host, responseEnvelope)
    if (response.kind !== 'result') throw new Error('Remote client expected a command result')
    if (response.result.commandId !== command.commandId) throw new Error('Remote result does not match its command')
    return response.result
  }

  async snapshot(): Promise<JsonValue> {
    return this.expectData(await this.execute(this.command({ type: 'sync.snapshot' })))
  }

  async events(afterSeq: number): Promise<RemoteEventWindow> {
    return this.expectData(await this.execute(this.command({ type: 'sync.events', afterSeq }))) as unknown as RemoteEventWindow
  }

  async submit(adapterId: string, sessionId: string, prompt: string, mode: 'turn' | 'queue' | 'steer' = 'turn'): Promise<JsonValue> {
    return this.submitPrepared(this.prepareSubmit(adapterId, sessionId, prompt, mode))
  }

  prepareSubmit(adapterId: string, sessionId: string, prompt: string, mode: 'turn' | 'queue' | 'steer' = 'turn'): Extract<RemoteCommand, { type: 'session.submit' }> {
    return this.command({ type: 'session.submit', adapterId, sessionId, prompt, mode }) as Extract<RemoteCommand, { type: 'session.submit' }>
  }

  async submitPrepared(command: Extract<RemoteCommand, { type: 'session.submit' }>): Promise<JsonValue> {
    return this.expectData(await this.execute(command))
  }

  async createSession(adapterId: string, workspaceId?: string, title?: string): Promise<JsonValue> {
    return this.expectData(await this.execute(this.command({ type: 'session.create', adapterId, workspaceId, title })))
  }

  async activateSession(adapterId: string, sessionId: string): Promise<JsonValue> {
    return this.expectData(await this.execute(this.command({ type: 'session.activate', adapterId, sessionId })))
  }

  async control(adapterId: string, sessionId: string, action: 'pause' | 'resume' | 'stop'): Promise<JsonValue> {
    return this.expectData(await this.execute(this.command({ type: 'session.control', adapterId, sessionId, action })))
  }

  async resolveApproval(adapterId: string, sessionId: string, requestId: string, response: string): Promise<JsonValue> {
    return this.expectData(await this.execute(this.command({ type: 'approval.resolve', adapterId, sessionId, requestId, response })))
  }

  async listArtifacts(adapterId: string, sessionId?: string): Promise<JsonValue> {
    return this.expectData(await this.execute(this.command({ type: 'artifact.list', adapterId, sessionId })))
  }

  async readArtifact(adapterId: string, artifactId: string, offset = 0, length?: number): Promise<JsonValue> {
    return this.expectData(await this.execute(this.command({ type: 'artifact.read', adapterId, artifactId, offset, length })))
  }

  close(): Promise<void> | void {
    return this.transport.close?.()
  }

  private command(value: RemoteCommandInput): RemoteCommand {
    return {
      ...value,
      protocolVersion: REMOTE_PROTOCOL_VERSION,
      commandId: this.cryptography.randomUUID(),
      clientInstanceId: this.clientInstanceId,
      createdAt: Date.now(),
    } as RemoteCommand
  }

  private expectData(result: RemoteCommandResult): JsonValue {
    if (!result.ok) throw new RemoteCommandError(result.error?.code || 'remote_command_failed', result.error?.message || 'Remote command failed')
    return result.data ?? toJsonValue(null)
  }
}
