import type {
  DevicePublicIdentity, EncryptedRemoteEnvelope, NodeDeviceIdentity,
  RemoteCapability, RemoteWireMessage, SignedCapabilityGrant,
  SignedPairingInvite, SignedPairingResponse,
} from './types'

/** Platform cryptography; protocol, command IDs and retry semantics remain shared. */
export interface RemoteClientCrypto {
  randomUUID(): string
  createDeviceIdentity(displayName: string, now?: number): Promise<NodeDeviceIdentity>
  decodePairingInvite(code: string, now?: number): Promise<SignedPairingInvite>
  createPairingResponse(identity: NodeDeviceIdentity, invite: SignedPairingInvite, capabilities: readonly RemoteCapability[], now?: number): Promise<SignedPairingResponse>
  verifyCapabilityGrant(grant: SignedCapabilityGrant, host: DevicePublicIdentity, client: DevicePublicIdentity, now?: number): Promise<boolean>
  sealRemoteMessage(sender: NodeDeviceIdentity, recipient: DevicePublicIdentity, message: RemoteWireMessage, options?: { now?: number; messageId?: string }): Promise<EncryptedRemoteEnvelope>
  openRemoteMessage(recipient: NodeDeviceIdentity, sender: DevicePublicIdentity, envelope: EncryptedRemoteEnvelope, options?: { now?: number; maxClockSkewMs?: number }): Promise<RemoteWireMessage>
}
