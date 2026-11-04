import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertSameSources, captureSources, prepareDesktopProvenance } from './desktop-source-provenance.mjs'

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

export function desktopSigningEnvironment(environment = process.env, options = {}) {
  if ((options.platform ?? process.platform) !== 'darwin' || environment.CSC_NAME?.trim() || environment.FLUXAGENT_REQUIRE_SIGNING === '1') return { ...environment }
  const path = options.configurationPath ?? join(homedir(), '.config', 'fluxagent', 'signing', 'identity.json')
  let configuration
  try { configuration = JSON.parse(readFileSync(path, 'utf8')) }
  catch { throw new Error('Stable local signing identity is missing. Run node scripts/setup-local-signing.mjs first.') }
  if (!/^[A-F0-9]{40}$/.test(configuration.identity ?? '')) throw new Error('Invalid local signing identity configuration')
  return { ...environment, CSC_NAME: configuration.identity, FLUXAGENT_LOCAL_SIGNING: '1' }
}

export function desktopPackageArguments(targets, options = {}) {
  const platform = options.platform ?? process.platform
  const environment = options.environment ?? process.env
  const args = ['--config', 'electron-builder.yml', ...targets]
  if (platform !== 'darwin') return args

  const identity = environment.CSC_NAME?.trim()
  if (environment.FLUXAGENT_REQUIRE_SIGNING === '1' && (!identity || identity === '-')) {
    throw new Error('CSC_NAME must specify a signing certificate for a signed FluxAgent release')
  }
  if (!identity || identity === '-') throw new Error('A stable signing certificate is required for local macOS packages; run node scripts/setup-local-signing.mjs')
  if (environment.FLUXAGENT_LOCAL_SIGNING === '1' && environment.FLUXAGENT_REQUIRE_SIGNING === '1') throw new Error('Local signing cannot be used for a signed FluxAgent release')
  args.push(`--config.mac.identity=${identity}`)
  if (environment.FLUXAGENT_LOCAL_SIGNING === '1') args.push('--config.mac.timestamp=none')
  return args
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const sources = prepareDesktopProvenance()
  const environment = desktopSigningEnvironment()
  const result = spawnSync(process.execPath, [require.resolve('electron-builder/cli.js'), ...desktopPackageArguments(process.argv.slice(2), { environment })], {
    cwd: join(repositoryRoot, 'apps', 'desktop'),
    stdio: 'inherit',
    env: environment,
  })
  if (result.error) throw result.error
  if (result.status === 0) assertSameSources(sources, captureSources())
  process.exitCode = result.status ?? 1
}
