import { spawnSync } from 'node:child_process'
import { coreRepositoryRoot } from './workspace-packages.mjs'
const npmCli = process.env.npm_execpath
if (!npmCli) throw new Error('Run npm run build:core from FluxAgent')
const result = spawnSync(process.execPath, [npmCli, 'run', 'build'], { cwd: coreRepositoryRoot, stdio: 'inherit' })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
