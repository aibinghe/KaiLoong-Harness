import { build } from 'esbuild'
import { spawnSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
const output = resolve('apps/desktop/generated/home-tasks-ui-qa')
await mkdir(output, { recursive: true })
await build({ entryPoints: ['scripts/home-tasks-ui-qa.ts'], bundle: true, platform:'browser', format:'iife', outfile:resolve(output,'qa.js'), logLevel:'warning' })
await writeFile(resolve(output,'index.html'), '<!doctype html><html><head><meta charset="utf-8"><title>FluxAgent 项目模板预览</title><link rel="stylesheet" href="qa.css"></head><body><div id="app"></div><script src="qa.js"></script></body></html>')
const require = createRequire(import.meta.url)
const result = spawnSync(require('electron'), ['scripts/home-tasks-ui-qa.mjs'], {stdio:'inherit',timeout:60000})
if (result.error) throw result.error
process.exit(result.status || 0)
