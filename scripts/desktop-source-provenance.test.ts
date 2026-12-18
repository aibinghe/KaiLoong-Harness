import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { assertSameSources, captureRepository } from './desktop-source-provenance.mjs'

const directories = []
afterEach(() => directories.splice(0).forEach(path => rmSync(path, { recursive: true, force: true })))
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'desktop-provenance-')); directories.push(root)
  execFileSync('git', ['init', '-q', root])
  writeFileSync(join(root, 'package.json'), '{}')
  execFileSync('git', ['add', '.'], { cwd: root })
  execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@localhost', 'commit', '-qm', 'fixture'], { cwd: root })
  mkdirSync(join(root, 'packages/core'), { recursive: true })
  mkdirSync(join(root, 'apps/desktop/generated'), { recursive: true })
  return root
}
it('binds dirty/untracked sources, dependency locks and licenses, excluding generated build outputs', () => {
  const root = fixture(), initial = captureRepository(root)
  writeFileSync(join(root, 'apps/desktop/generated/main.mjs'), 'generated')
  expect(captureRepository(root).digest).toBe(initial.digest)
  writeFileSync(join(root, 'packages/core/runtime.ts'), 'source')
  const dirty = captureRepository(root)
  expect(dirty.digest).not.toBe(initial.digest)
  writeFileSync(join(root, 'package-lock.json'), '{"lockfileVersion":3}')
  expect(captureRepository(root).digest).not.toBe(dirty.digest)
  for (const filename of ['LICENSE', 'NOTICE', 'LICENSE.legacy-MIT']) {
    const before = captureRepository(root)
    writeFileSync(join(root, filename), 'license notice')
    expect(captureRepository(root).digest, filename).not.toBe(before.digest)
    const added = captureRepository(root)
    writeFileSync(join(root, filename), 'changed license notice')
    expect(() => assertSameSources({ FluxAgent: added }, { FluxAgent: captureRepository(root) })).toThrow('sources changed')
  }
})
it('rejects changed sources, missing repositories and changed commits', () => {
  const root = fixture(), value = captureRepository(root)
  expect(() => assertSameSources({ KaiLoongOs: value }, { KaiLoongOs: value })).not.toThrow()
  expect(() => assertSameSources({ KaiLoongOs: value }, {})).toThrow('sources changed')
  expect(() => assertSameSources({ KaiLoongOs: value }, { KaiLoongOs: { ...value, commit: 'changed' } })).toThrow('sources changed')
  writeFileSync(join(root, 'package.json'), '{"changed":true}')
  expect(() => assertSameSources({ FluxAgent: value }, { FluxAgent: captureRepository(root) })).toThrow('sources changed')
})
