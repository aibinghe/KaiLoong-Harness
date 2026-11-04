import type { PairedRemoteClientState } from '@fluxagent/remote-protocol/browser'

export interface SavedRemoteConnection {
  state: PairedRemoteClientState
  endpoint: string
}

interface EncryptedRemoteConnection {
  schemaVersion: 2
  iv: string
  ciphertext: string
}

const DATABASE_NAME = 'fluxagent-remote'
const STORE_NAME = 'private-state'
const CONNECTION_KEY = 'active-connection'
const WRAPPING_KEY = 'local-wrapping-key'
const CLEAR_MARKER_KEY = 'connection-clear-marker'

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function readValues(keys: string[]): Promise<unknown[]> {
  const db = await database()
  try {
    return await new Promise<unknown[]>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readonly')
      const store = transaction.objectStore(STORE_NAME)
      const requests = keys.map(key => store.get(key))
      transaction.oncomplete = () => resolve(requests.map(request => request.result))
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error ?? new Error('Remote key read transaction was aborted'))
    })
  } finally {
    db.close()
  }
}

async function writeConnection(key: CryptoKey, value: EncryptedRemoteConnection, clearMarker: unknown): Promise<void> {
  const db = await database()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readwrite')
      const store = transaction.objectStore(STORE_NAME)
      const marker = store.get(CLEAR_MARKER_KEY)
      marker.onsuccess = () => {
        if (marker.result !== clearMarker) {
          reject(new Error('Remote connection was cleared while saving'))
          transaction.abort()
          return
        }
        // Keep a ciphertext and its key atomic, including saves from other tabs.
        store.put(key, WRAPPING_KEY)
        store.put(value, CONNECTION_KEY)
      }
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error ?? new Error('Remote key storage transaction was aborted'))
    })
  } finally {
    db.close()
  }
}

function encodeBase64Url(value: Uint8Array): string {
  let binary = ''
  for (const byte of value) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/gu, '')
}

function decodeBase64Url(value: string): ArrayBuffer {
  const padded = value.replace(/-/gu, '+').replace(/_/gu, '/').padEnd(Math.ceil(value.length / 4) * 4, '=')
  const binary = atob(padded)
  return Uint8Array.from(binary, character => character.charCodeAt(0)).buffer
}

function isConnection(value: unknown): value is SavedRemoteConnection {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<SavedRemoteConnection>
  return typeof candidate.endpoint === 'string' && candidate.state?.schemaVersion === 1
}

export async function loadConnection(): Promise<SavedRemoteConnection | undefined> {
  const [stored, key] = await readValues([CONNECTION_KEY, WRAPPING_KEY]) as [unknown, CryptoKey | undefined]
  if (stored === undefined) return undefined
  if (!stored || typeof stored !== 'object'
    || !('schemaVersion' in stored) || stored.schemaVersion !== 2
    || !('iv' in stored) || typeof stored.iv !== 'string'
    || !('ciphertext' in stored) || typeof stored.ciphertext !== 'string') {
    throw new Error('Saved remote connection has an unsupported format')
  }
  // Loading never creates a replacement key for an undecryptable envelope.
  if (!key) throw new Error('Saved remote connection is invalid: local wrapping key is missing')
  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: decodeBase64Url(stored.iv) },
      key,
      decodeBase64Url(stored.ciphertext),
    )
    const connection: unknown = JSON.parse(new TextDecoder().decode(plaintext))
    if (!isConnection(connection)) throw new Error('Invalid connection payload')
    return connection
  } catch (cause) {
    // Storage failures above remain retryable; an unreadable saved envelope
    // needs a new pairing rather than an endless network-retry prompt.
    throw new Error('Saved remote connection is invalid', { cause })
  }
}

export async function saveConnection(connection: SavedRemoteConnection): Promise<void> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const [existingKey, clearMarker] = await readValues([WRAPPING_KEY, CLEAR_MARKER_KEY]) as [CryptoKey | undefined, unknown]
  const key = existingKey ?? await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(JSON.stringify(connection)),
  )
  await writeConnection(key, {
    schemaVersion: 2,
    iv: encodeBase64Url(iv),
    ciphertext: encodeBase64Url(new Uint8Array(ciphertext)),
  } satisfies EncryptedRemoteConnection, clearMarker)
}

export async function clearConnection(): Promise<void> {
  const db = await database()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readwrite')
      const store = transaction.objectStore(STORE_NAME)
      store.delete(CONNECTION_KEY)
      store.delete(WRAPPING_KEY)
      store.put(crypto.randomUUID(), CLEAR_MARKER_KEY)
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error ?? new Error('Remote key deletion was aborted'))
    })
  } finally {
    db.close()
  }
}
