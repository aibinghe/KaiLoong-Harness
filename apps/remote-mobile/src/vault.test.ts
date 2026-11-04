import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearConnection, loadConnection, saveConnection, type SavedRemoteConnection } from './vault'
import { shouldInvalidateSavedPairing } from './recoveryPolicy'

// A fresh in-memory database for every test; no browser profile or real keys.
beforeEach(() => vi.stubGlobal('indexedDB', new IDBFactory()))
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

const fixture: SavedRemoteConnection = {
  endpoint: 'http://127.0.0.1:4180',
  state: {
    schemaVersion: 1,
    identity: {
      publicIdentity: { protocolVersion: 1, deviceId: 'fixture-phone', displayName: '测试手机', signingPublicKey: 'fake-public-sign', exchangePublicKey: 'fake-public-exchange', createdAt: 1 },
      signingPrivateKey: 'fake-private-sign', exchangePrivateKey: 'fake-private-exchange',
    },
    host: { protocolVersion: 1, deviceId: 'fixture-host', displayName: '测试电脑', signingPublicKey: 'fake-host-sign', exchangePublicKey: 'fake-host-exchange', createdAt: 1 },
    grant: { payload: { protocolVersion: 1, grantId: 'fixture-grant', issuerDeviceId: 'fixture-host', subjectDeviceId: 'fixture-phone', capabilities: ['session.read'], workspaceIds: ['fixture-workspace'], issuedAt: 1, expiresAt: 2 }, signature: 'fake-signature' },
  },
}

async function storage(operation: (store: IDBObjectStore) => IDBRequest, mode: IDBTransactionMode = 'readonly'): Promise<unknown> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('fluxagent-remote', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('private-state')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('private-state', mode)
      const request = operation(tx.objectStore('private-state'))
      tx.oncomplete = () => resolve(request.result)
      tx.onabort = () => reject(tx.error)
      tx.onerror = () => reject(tx.error)
    })
  } finally { db.close() }
}
const read = (key = 'active-connection') => storage(store => store.get(key))
const seed = (value: unknown) => storage(store => store.put(value, 'active-connection'), 'readwrite')

describe('current encrypted remote vault', () => {
  it('keeps concurrent first saves decryptable when encryption finishes out of order', async () => {
    const generate = crypto.subtle.generateKey.bind(crypto.subtle)
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle)
    let generated = 0, encryptions = 0
    let bothGenerating!: () => void, releaseFirst!: () => void
    const generationBarrier = new Promise<void>(resolve => { bothGenerating = resolve })
    const encryptionBarrier = new Promise<void>(resolve => { releaseFirst = resolve })
    vi.spyOn(crypto.subtle, 'generateKey').mockImplementation(async (...args) => {
      if (++generated === 2) bothGenerating()
      await generationBarrier
      return generate(...args as Parameters<typeof generate>)
    })
    vi.spyOn(crypto.subtle, 'encrypt').mockImplementation(async (...args) => {
      if (++encryptions === 1) await encryptionBarrier
      else releaseFirst()
      return encrypt(...args)
    })
    await Promise.all([saveConnection(fixture), saveConnection({ ...fixture, endpoint: 'http://127.0.0.1:4181' })])
    expect((await loadConnection())?.state).toEqual(fixture.state)
  })

  it('does not leave an envelope without its key when clearing during encryption', async () => {
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle)
    let started!: () => void, release!: () => void
    const entered = new Promise<void>(resolve => { started = resolve })
    const barrier = new Promise<void>(resolve => { release = resolve })
    vi.spyOn(crypto.subtle, 'encrypt').mockImplementation(async (...args) => {
      started(); await barrier; return encrypt(...args)
    })
    const saving = saveConnection(fixture)
    await entered
    const clearing = clearConnection()
    const cancelled = expect(saving).rejects.toThrow('cleared while saving')
    release()
    await Promise.all([cancelled, clearing])
    expect(await loadConnection()).toBeUndefined()
    expect(await read('local-wrapping-key')).toBeUndefined()
  })

  it('returns undefined only when no connection is stored and does not generate a key', async () => {
    expect(await loadConnection()).toBeUndefined()
    expect(await read('local-wrapping-key')).toBeUndefined()
  })

  it.each([
    ['plaintext', fixture],
    ['old envelope', { schemaVersion: 1, iv: 'fake', ciphertext: 'fake' }],
    ['future envelope', { schemaVersion: 3, iv: 'fake', ciphertext: 'fake' }],
    ['plaintext mixed with invalid envelope', { ...fixture, schemaVersion: 3 }],
    ['null', null], ['false', false], ['zero', 0], ['empty string', ''], ['array', []],
    ['missing ciphertext', { schemaVersion: 2, iv: 'fake' }],
  ])('rejects %s without upgrading or rewriting storage', async (_label, value) => {
    await seed(value)
    await expect(loadConnection()).rejects.toThrow('Saved remote connection has an unsupported format')
    expect(await read()).toEqual(value)
    expect(await read('local-wrapping-key')).toBeUndefined()
  })

  it('roundtrips current data with a non-exportable AES-GCM key and ciphertext-only envelope', async () => {
    await saveConnection(fixture)
    const stored = await read() as { schemaVersion: number; iv: string; ciphertext: string }
    expect(Object.keys(stored).sort()).toEqual(['ciphertext', 'iv', 'schemaVersion'])
    expect(stored.schemaVersion).toBe(2)
    expect(Buffer.from(stored.iv, 'base64url')).toHaveLength(12)
    expect(JSON.stringify(stored)).not.toContain('fake-private-sign')
    const key = await read('local-wrapping-key') as CryptoKey
    expect(key.extractable).toBe(false)
    expect(key.algorithm).toEqual({ name: 'AES-GCM', length: 256 })
    await expect(crypto.subtle.exportKey('raw', key)).rejects.toThrow()
    expect(await loadConnection()).toEqual(fixture)
    const loaded = (await loadConnection())!
    loaded.state.identity.signingPrivateKey = 'modified in memory'
    expect(await loadConnection()).toEqual(fixture)
  })

  it('uses a new IV when replacing the saved connection', async () => {
    await saveConnection(fixture)
    const first = await read() as { iv: string }
    const next = { ...fixture, endpoint: 'http://127.0.0.1:4181' }
    await saveConnection(next)
    expect((await read() as { iv: string }).iv).not.toBe(first.iv)
    expect(await loadConnection()).toEqual(next)
  })

  it('deletes both the envelope and local wrapping key, including repeated clears', async () => {
    await saveConnection(fixture)
    await clearConnection()
    await clearConnection()
    expect(await loadConnection()).toBeUndefined()
    expect(await read('local-wrapping-key')).toBeUndefined()
  })

  it('does not silently replace a missing decryption key', async () => {
    await saveConnection(fixture)
    const before = await read()
    await storage(store => store.delete('local-wrapping-key'), 'readwrite')
    await expect(loadConnection()).rejects.toThrow('Saved remote connection is invalid')
    expect(await read()).toEqual(before)
    expect(await read('local-wrapping-key')).toBeUndefined()
  })

  it('rejects authenticated ciphertext damage without rewriting it', async () => {
    await saveConnection(fixture)
    const damaged = await read() as { ciphertext: string }
    const bytes = Buffer.from(damaged.ciphertext, 'base64url')
    bytes[0] = bytes[0]! ^ 1
    damaged.ciphertext = bytes.toString('base64url')
    await seed(damaged)
    const failure = await loadConnection().catch(error => error)
    expect(failure).toBeInstanceOf(Error)
    expect(shouldInvalidateSavedPairing(failure)).toBe(true)
    expect(await read()).toEqual(damaged)
  })

  it('classifies malformed encrypted data as invalid pairing while preserving database failures', async () => {
    await saveConnection(fixture)
    const damaged = { ...(await read() as object), iv: '!invalid-base64!' }
    await seed(damaged)
    expect(shouldInvalidateSavedPairing(await loadConnection().catch(error => error))).toBe(true)
    vi.spyOn(indexedDB, 'open').mockImplementationOnce(() => { throw new Error('storage unavailable') })
    const failure = await loadConnection().catch(error => error)
    expect(failure.message).toBe('storage unavailable')
    expect(shouldInvalidateSavedPairing(failure)).toBe(false)
  })

  it('classifies authenticated but non-JSON plaintext as an invalid saved connection', async () => {
    await saveConnection(fixture)
    const key = await read('local-wrapping-key') as CryptoKey
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode('{broken json'))
    await seed({ schemaVersion: 2, iv: Buffer.from(iv).toString('base64url'), ciphertext: Buffer.from(ciphertext).toString('base64url') })
    expect(shouldInvalidateSavedPairing(await loadConnection().catch(error => error))).toBe(true)
  })

  it('still validates decrypted payloads rather than trusting the envelope version', async () => {
    await saveConnection({ ...fixture, state: { ...fixture.state, schemaVersion: 999 } } as unknown as SavedRemoteConnection)
    await expect(loadConnection()).rejects.toThrow('Saved remote connection is invalid')
  })
})
