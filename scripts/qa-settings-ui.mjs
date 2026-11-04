import { build } from 'esbuild'
import { spawnSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { repositoryRoot } from './workspace-packages.mjs'

const output = resolve(process.env.FLUXAGENT_SETTINGS_QA_DIR || resolve(repositoryRoot, 'apps/desktop/generated/settings-ui-qa'))
await mkdir(output, { recursive: true })
await build({ entryPoints: [resolve(repositoryRoot, 'scripts/settings-ui-qa.ts')], bundle: true, platform: 'browser', format: 'iife', outfile: resolve(output, 'qa.js'), loader: { '.png': 'dataurl', '.webp': 'dataurl', '.woff': 'file' }, logLevel: 'warning' })
await writeFile(resolve(output, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'self\'; style-src \'self\' \'unsafe-inline\'; img-src \'self\' data:"><title>FluxAgent 设置体验测试</title><link rel="stylesheet" href="qa.css"></head><body><div id="app"></div><script src="qa.js"></script></body></html>')
const require = createRequire(resolve(repositoryRoot, 'package.json'))
const result = spawnSync(require('electron'), [resolve(repositoryRoot, 'scripts/settings-ui-qa.mjs')], { cwd: repositoryRoot, env: { ...process.env, FLUXAGENT_SETTINGS_QA_DIR: output }, stdio: 'inherit', timeout: 60_000 })
if (result.error) throw result.error
process.exit(result.status || 0)
