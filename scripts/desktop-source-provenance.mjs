import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { lstatSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const productRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const checkpointPath = join(productRoot, 'apps/desktop/generated/source-provenance-begin.json')
const manifestPath = join(productRoot, 'apps/desktop/generated/source-provenance.json')
const hash = value => createHash('sha256').update(value).digest('hex')

export function captureRepository(root) {
  const paths = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, maxBuffer: 16 * 1024 * 1024 })
    .toString().split('\0').filter(Boolean)
  const inputs = [...new Set(paths)].filter(path =>
    /^(packages\/|scripts\/|apps\/|[^/]+\.(json|mjs|cjs|yaml|yml)|(?:LICENSE|NOTICE)(?:\.[^/]+)?$)/.test(path)
    && !/(^|\/)(node_modules|generated|dist|dist-desktop|release|coverage|artifacts|\.git)(\/|$)/.test(path))
    .sort().flatMap(path => {
      let info
      try { info = lstatSync(join(root, path)) } catch (error) { if (error.code === 'ENOENT') return []; throw error }
      if (!info.isFile() && !info.isSymbolicLink()) return []
      return [{ path, sha256: hash(info.isSymbolicLink() ? readlinkSync(join(root, path)) : readFileSync(join(root, path))) }]
    })
  return {
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root }).toString().trim(),
    digest: hash(JSON.stringify(inputs)), inputs,
  }
}

export function captureSources(roots = { FluxAgent: productRoot, KaiLoongOs: resolve(productRoot, '../KaiLoongOs') }) {
  return Object.fromEntries(Object.entries(roots).map(([name, root]) => [name, captureRepository(root)]))
}

export function assertSameSources(expected, actual) {
  for (const name of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
    if (!expected[name] || !actual[name] || expected[name].commit !== actual[name].commit || expected[name].digest !== actual[name].digest) {
      throw new Error(`${name} sources changed during desktop build/package; rebuild before distributing this package`)
    }
  }
}

export function beginDesktopBuild() {
  mkdirSync(dirname(checkpointPath), { recursive: true })
  writeFileSync(checkpointPath, JSON.stringify({ schemaVersion: 1, startedAt: new Date().toISOString(), repositories: captureSources() }, null, 2))
}

export function prepareDesktopProvenance() {
  const checkpoint = JSON.parse(readFileSync(checkpointPath, 'utf8'))
  if (checkpoint.schemaVersion !== 1) throw new Error('Invalid desktop build source checkpoint')
  assertSameSources(checkpoint.repositories, captureSources())
  const toolchain = Object.fromEntries(['electron', 'electron-builder', 'typescript', 'esbuild', 'vite'].map(name =>
    [name, JSON.parse(readFileSync(join(productRoot, 'node_modules', name, 'package.json'), 'utf8')).version]))
  const manifest = { ...checkpoint, packagedAt: new Date().toISOString(), platform: process.platform, arch: process.arch, node: process.version, toolchain }
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
  return checkpoint.repositories
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] !== '--begin') throw new Error('Expected --begin before building desktop packages')
  beginDesktopBuild()
}
