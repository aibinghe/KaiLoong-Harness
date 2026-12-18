import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { join, sep } from 'node:path'
import { extractFile, getRawHeader, listPackage, statFile, uncache } from '@electron/asar'

import { desktopEdition } from '../apps/desktop/desktopEdition.mjs'

function invariant(condition, message) {
  if (!condition) throw new Error(`Desktop ASAR verification failed: ${message}`)
}

export function archiveLookupPath(entry, separator = sep) {
  return String(entry).split(/[\\/]+/u).filter(Boolean).join(separator)
}

export function verifyDesktopAsar(asarPath, expectedEdition) {
  // Re-read the index even if the same output path was checked before a rebuild.
  uncache(asarPath)
  const entries = listPackage(asarPath).map(entry => entry.replaceAll('\\', '/'))
  const payloadBytes = statSync(asarPath).size - 8 - getRawHeader(asarPath).headerSize
  for (const entry of entries) {
    // @electron/asar resolves entries with the host path implementation.
    // Keep reports portable, but use native separators for archive lookups.
    const name = archiveLookupPath(entry)
    const metadata = statFile(asarPath, name, false)
    // Native files are signed after packing; their unpacked bytes can change.
    if (metadata.files || metadata.link || metadata.unpacked) continue
    const offset = Number(metadata.offset)
    invariant(Number.isSafeInteger(offset) && offset >= 0
      && Number.isSafeInteger(metadata.size) && metadata.size >= 0
      && offset + metadata.size <= payloadBytes, `file exceeds archive payload: ${entry}`)
    invariant(metadata.integrity?.algorithm === 'SHA256', `missing SHA256 integrity: ${entry}`)
    const content = extractFile(asarPath, name)
    const hash = createHash('sha256').update(content).digest('hex')
    invariant(hash === metadata.integrity.hash, `content hash mismatch: ${entry}; a source file may have changed during packaging`)
  }
  for (const required of ['/package.json', '/generated/packagedBootstrap.mjs', '/generated/packagedBootstrapRuntime.mjs', '/generated/profileRecoveryWorker.mjs', '/generated/main.mjs', '/generated/edition.json', '/preload.cjs']) {
    invariant(entries.includes(required), `missing application entry: ${required}`)
  }
  const historyWorker = '/node_modules/@kailoongos/conversations/dist/conversations/conversationMemoryHistoryWorker.js'
  invariant(entries.includes(historyWorker), `missing conversation history worker: ${historyWorker}`)
  const contextBudgetWorker = '/node_modules/@kailoongos/models/dist/contextBudgetWorker.js'
  invariant(entries.includes(contextBudgetWorker), `missing context budget worker: ${contextBudgetWorker}`)
  let manifest
  try {
    manifest = JSON.parse(extractFile(asarPath, 'package.json').toString('utf8'))
  } catch {
    throw new Error('Desktop ASAR verification failed: invalid application package.json')
  }
  invariant(manifest?.name === '@fluxagent/desktop'
    && manifest.type === 'module'
    && manifest.main === 'generated/packagedBootstrap.mjs', 'invalid application startup manifest')
  let edition
  try {
    const descriptor = extractFile(asarPath, join('generated', 'edition.json')).toString('utf8')
    edition = desktopEdition(JSON.parse(descriptor).edition)
  } catch {
    throw new Error('Desktop ASAR verification failed: invalid desktop edition')
  }
  invariant(!expectedEdition || edition.id === expectedEdition, `expected ${expectedEdition} edition, found ${edition.id}`)
  return entries
}
