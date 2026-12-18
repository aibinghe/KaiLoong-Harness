import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createPackageWithOptions, statFile } from '@electron/asar'

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const root = await mkdtemp(join(tmpdir(), 'fluxagent-navigation-asar-'))
async function packageRoot(name, from) {
  let path = dirname(from.resolve(name))
  for (;;) {
    try { if (JSON.parse(await readFile(join(path, 'package.json'), 'utf8')).name === name) return path } catch {}
    if (dirname(path) === path) throw new Error(`Cannot locate ${name}`)
    path = dirname(path)
  }
}
try {
  const stage = join(root, 'stage'); await mkdir(stage)
  const toolsRoot = resolve(repository, '../KaiLoongOs/packages/tools')
  const toolsRequire = createRequire(join(toolsRoot, 'package.json'))
  const destination = join(stage, 'node_modules/@kailoongos/tools'); await mkdir(destination, { recursive: true })
  await cp(join(toolsRoot, 'package.json'), join(destination, 'package.json'))
  await cp(join(toolsRoot, 'dist'), join(destination, 'dist'), { recursive: true })
  const packages = ['typescript', 'minimatch', 'brace-expansion', 'balanced-match']
  for (const name of packages) await cp(await packageRoot(name, toolsRequire), join(stage, 'node_modules', name), { recursive: true, dereference: true })
  const layout = await readFile(join(repository, 'apps/desktop/electron-builder.yml'), 'utf8')
  const patterns = layout.split('asarUnpack:\n')[1].split(/^\S/m)[0].split('\n').map(line => line.trim()).filter(line => line.startsWith('- ')).map(line => line.slice(2))
  for (const name of ['@kailoongos/tools', ...packages]) {
    if (!patterns.includes(`node_modules/${name}/**/*`)) throw new Error(`Missing worker unpack rule: ${name}`)
  }
  const archive = join(root, 'app.asar')
  await createPackageWithOptions(stage, archive, { unpack: `**/{${patterns.join(',')}}` })
  if (!statFile(archive, 'node_modules/@kailoongos/tools/dist/codeNavigationWorker.js').unpacked) throw new Error('Worker was not unpacked by product patterns')
  const workspace = join(root, 'workspace'); await mkdir(workspace)
  await writeFile(join(workspace, 'module.ts'), 'export const value: string = 123\n')
  const entry = join(root, 'main.cjs')
  await writeFile(entry, `
const { app } = require('electron')
const assert = require('node:assert/strict')
const { writeFileSync } = require('node:fs')
const { pathToFileURL } = require('node:url')
app.setName('FluxAgent')
app.setPath('userData', ${JSON.stringify(join(root, 'profile'))})
app.whenReady().then(async () => {
  app.dock?.hide()
  const { CodeNavigationService } = await import(pathToFileURL(${JSON.stringify(join(archive, 'node_modules/@kailoongos/tools/dist/codeNavigation.js'))}).href)
  const service = new CodeNavigationService()
  const query = { operation: 'diagnostics', path: ${JSON.stringify(join(workspace, 'module.ts'))} }
  const first = await service.run(${JSON.stringify(workspace)}, query)
  assert.equal(first.success, true, first.error)
  assert.ok(first.data.locations.some(item => item.code === 2322 && item.line === 1 && item.column === 14))
  writeFileSync(query.path, '\\nexport const value: string = "ok"\\n')
  const stale = await service.run(${JSON.stringify(workspace)}, { ...query, sourceVersion: first.data.sourceVersion })
  assert.equal(stale.success, false); assert.equal(stale.errorKind, 'validation')
  const refreshed = await service.run(${JSON.stringify(workspace)}, query)
  assert.equal(refreshed.success, true, refreshed.error); assert.equal(refreshed.data.locations.length, 0)
  assert.notEqual(refreshed.data.sourceVersion, first.data.sourceVersion)
  console.log(JSON.stringify({ passed: true, checks: 7, compilerVersion: first.data.compilerVersion,
    layer: 'Real Electron with compiled worker and dependencies in a temporary ASAR using product unpack rules; not an installed or signed application' }))
  app.quit()
}).catch(error => { console.error(error.stack); app.exit(1) })
`)
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
  const result = await promisify(execFile)(require('electron'), [entry], { env, timeout: 30_000, maxBuffer: 2 * 1024 * 1024 })
  process.stdout.write(result.stdout)
} finally { await rm(root, { recursive: true, force: true }) }
