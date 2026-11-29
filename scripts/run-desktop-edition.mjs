import { spawnSync } from 'node:child_process'
import { desktopEdition } from '../apps/desktop/desktopEdition.mjs'

const [editionId, script, ...args] = process.argv.slice(2)
const edition = desktopEdition(editionId)
if (!process.env.npm_execpath || !script) throw new Error('Run the Desktop edition through its npm script.')
const result = spawnSync(process.execPath, [process.env.npm_execpath, 'run', script, ...args], {
  stdio: 'inherit',
  env: { ...process.env, FLUXAGENT_DESKTOP_BUILD_EDITION: edition.id },
})
if (result.error) throw result.error
process.exitCode = result.status ?? 1
