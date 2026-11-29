import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { desktopBuildEdition } from '../apps/desktop/desktopEdition.mjs'

const scriptsDirectory = dirname(fileURLToPath(import.meta.url))
const repositoryRoot = resolve(scriptsDirectory, '..')
const desktopRoot = join(repositoryRoot, 'apps', 'desktop')
const outputDirectory = join(desktopRoot, 'generated')
const edition = desktopBuildEdition()

await mkdir(outputDirectory, { recursive: true })
await Promise.all([
  'packagedBootstrap.mjs',
  'packagedBootstrapRuntime.mjs',
  'profileRecoveryWorker.mjs',
].map(filename => copyFile(join(desktopRoot, filename), join(outputDirectory, filename))))
await build({
  entryPoints: [join(desktopRoot, 'main.mjs')],
  outfile: join(outputDirectory, 'main.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  packages: 'external',
  external: ['electron'],
  logLevel: 'info',
})
await writeFile(join(outputDirectory, 'edition.json'), JSON.stringify({ edition: edition.id }) + '\n')
