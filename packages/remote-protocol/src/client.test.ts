import { describe, expect, it, vi } from 'vitest'
import { RemoteClient, type PairedRemoteClientState } from './client'
import type { RemoteClientTransport } from './browserTransport'
import type { RemoteClientCrypto } from './clientCrypto'

const state = {
  schemaVersion: 1,
  identity: { publicIdentity: { deviceId: 'phone' }, signingPrivateKey: 'signing-key', exchangePrivateKey: 'exchange-key' },
  host: { deviceId: 'host' },
  grant: { payload: { grantId: 'grant' }, signature: 'signature' },
} as PairedRemoteClientState
const transport = {} as RemoteClientTransport
const cryptoFixture = () => ({ randomUUID: () => 'instance', verifyCapabilityGrant: vi.fn(async () => true) }) as unknown as RemoteClientCrypto

describe('saved remote client restoration', () => {
  it.each([
    null,
    { ...state, identity: undefined },
    { ...state, identity: { ...state.identity, signingPrivateKey: undefined } },
    { ...state, identity: { ...state.identity, exchangePrivateKey: '' } },
  ])('classifies missing credentials as invalid saved pairing: %j', value => {
    return expect(RemoteClient.restoreWithCrypto(value as PairedRemoteClientState, transport, cryptoFixture())).rejects.toThrow('Saved remote pairing is invalid or expired')
  })

  it('classifies cryptographic decoding failures as invalid saved pairing and preserves their cause', async () => {
    const cryptography = cryptoFixture()
    const cause = new Error('Invalid key encoding')
    vi.mocked(cryptography.verifyCapabilityGrant).mockRejectedValueOnce(cause)
    await expect(RemoteClient.restoreWithCrypto(state, transport, cryptography)).rejects.toMatchObject({ message: 'Saved remote pairing is invalid or expired', cause })
  })

  it('restores valid state without sharing the caller-owned object', async () => {
    const client = await RemoteClient.restoreWithCrypto(state, transport, cryptoFixture())
    expect(client.state).toEqual(state)
    expect(client.state).not.toBe(state)
    expect(client.state.identity).not.toBe(state.identity)
  })
})
