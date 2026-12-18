import { verifyReleaseBoundary } from './release-boundary.mjs'
import { readWorkspaces } from './workspace-packages.mjs'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
const failures = verifyReleaseBoundary()
for (const { directory } of readWorkspaces()) {
  for (const name of ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml']) {
    if (existsSync(join(directory, name))) failures.push(`Nested lockfile: ${join(directory, name)}`)
  }
}
if (failures.length) { console.error(`FluxAgent release boundary failed:\n${failures.join('\n')}`); process.exitCode = 1 }
else console.log('FluxAgent Apache-2.0 product / KaiLoongOs MIT kernel boundary passed.')
