import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: {
    app: { type: 'string' }, scratch: { type: 'string' }, output: { type: 'string' },
    model: { type: 'string' }, task: { type: 'string' },
  },
})
if (!values.app || !values.scratch || !values.output || !values.model || !values.task) {
  throw new Error('Provide --app <signed .app> --scratch <new directory> --output <new directory> --model <id> --task <id>')
}
const bundle = resolve(values.app)
const packageRoot = resolve(values.scratch)
const output = resolve(values.output)
if (packageRoot === output || existsSync(packageRoot) || existsSync(output)) {
  throw new Error('Scratch and output must be distinct new directories')
}
const signature = spawnSync('codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'inherit' })
if (signature.error) throw signature.error
if (signature.status !== 0) throw new Error('App signature verification failed')

const runner = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const { extractAll } = require('@electron/asar')
const archive = join(bundle, 'Contents/Resources/app.asar')
mkdirSync(packageRoot)
extractAll(archive, packageRoot)
const unpackedRoot = archive + '.unpacked'
if (existsSync(unpackedRoot)) {
  for (const path of readdirSync(unpackedRoot, { recursive: true })) {
    const original = lstatSync(join(unpackedRoot, path))
    if (!original.isFile() || !(original.mode & 0o111)) continue
    const extracted = join(packageRoot, path)
    if (lstatSync(extracted).isFile()) chmodSync(extracted, original.mode & 0o777)
  }
}

const scripts = join(packageRoot, 'scripts')
const driver = join(scripts, 'kernel-benchmark')
mkdirSync(driver, { recursive: true })
const inspector = join(runner, '../kernel-benchmark.ts')
const verifiers = readdirSync(runner).filter(file => /^verify-[\w-]+\.(?:mjs|py)$/.test(file)).sort()
const sources = ['electron.mjs', 'tasks.ts', ...verifiers]
for (const file of sources) copyFileSync(join(runner, file), join(driver, file))
copyFileSync(inspector, join(scripts, 'kernel-benchmark.ts'))
const livePath = join(runner, 'live.ts')
const live = readFileSync(livePath, 'utf8')
const packagedLive = live.replaceAll(
  /\.\.\/KaiLoongOs\/packages\/(agent-runtime|conversations)\/src\/([^']+)\.ts/g,
  'node_modules/@kailoongos/$1/dist/$2.js',
)
if (packagedLive === live) throw new Error('Expected source fingerprints were not mapped to packaged modules')
writeFileSync(join(driver, 'live.ts'), packagedLive)
writeFileSync(join(packageRoot, 'tsconfig.open-source.json'), JSON.stringify({ compilerOptions: { module: 'NodeNext' } }))
const tsx = join(packageRoot, 'node_modules/tsx')
if (!existsSync(tsx)) symlinkSync(dirname(require.resolve('tsx/package.json')), tsx)

const packageInfo = {
  archive,
  asarSha256: createHash('sha256').update(readFileSync(archive)).digest('hex'),
  driverSha256: createHash('sha256').update(
    JSON.stringify([livePath, inspector, ...sources.map(file => join(runner, file))].map(path => (
      createHash('sha256').update(readFileSync(path)).digest('hex')
    ))),
  ).digest('hex'),
  packageRoot,
  model: values.model,
  task: values.task,
}
writeFileSync(join(packageRoot, 'benchmark-package.json'), JSON.stringify(packageInfo, null, 2))
console.log(JSON.stringify(packageInfo))
const child = spawnSync(require('electron'), [
  join(driver, 'electron.mjs'), '--task', values.task, '--output', output, '--model', values.model,
], { cwd: packageRoot, stdio: 'inherit' })
if (child.error) throw child.error
process.exitCode = child.status ?? 1
