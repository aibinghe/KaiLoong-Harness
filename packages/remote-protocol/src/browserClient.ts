import {
  createBrowserDeviceIdentity, createPairingResponseBrowser, decodePairingInviteBrowser,
  openRemoteMessageBrowser, sealRemoteMessageBrowser, verifyCapabilityGrantBrowser,
} from './browserCrypto'
import { RemoteClient, type PairedRemoteClientState, type PairRemoteClientOptions as ClientOptions } from './client'
import type { RemoteClientCrypto } from './clientCrypto'
import type { RemoteClientTransport } from './browserTransport'

export { RemoteCommandError, type PairedRemoteClientState } from './client'
export type PairRemoteClientOptions = Omit<ClientOptions, 'crypto'>

const browserCryptography: RemoteClientCrypto = {
  randomUUID: () => crypto.randomUUID(),
  createDeviceIdentity: createBrowserDeviceIdentity,
  decodePairingInvite: decodePairingInviteBrowser,
  createPairingResponse: createPairingResponseBrowser,
  verifyCapabilityGrant: verifyCapabilityGrantBrowser,
  sealRemoteMessage: sealRemoteMessageBrowser,
  openRemoteMessage: openRemoteMessageBrowser,
}

// Preserve the browser constructor identity and static API.
export class RemoteBrowserClient extends RemoteClient {
  static async pair(code: string, transport: RemoteClientTransport, options: PairRemoteClientOptions = {}): Promise<RemoteBrowserClient> {
    const client = await RemoteClient.pairWithCrypto(code, transport, { ...options, crypto: browserCryptography })
    return new RemoteBrowserClient(client.state, transport, client.clientInstanceId, browserCryptography)
  }
  static async restore(state: PairedRemoteClientState, transport: RemoteClientTransport, now = Date.now(), clientInstanceId?: string): Promise<RemoteBrowserClient> {
    const client = await RemoteClient.restoreWithCrypto(state, transport, browserCryptography, now, clientInstanceId)
    return new RemoteBrowserClient(client.state, transport, client.clientInstanceId, browserCryptography)
  }
}
