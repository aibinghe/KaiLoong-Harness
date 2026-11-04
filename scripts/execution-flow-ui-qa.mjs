import { build } from 'esbuild'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { workspaceSourceAliases } from './workspace-packages.mjs'
const output = resolve('apps/desktop/generated/execution-flow-review/preview')
await mkdir(output, { recursive: true })
await build({ entryPoints: ['scripts/execution-flow-ui-qa.ts'], bundle: true, platform: 'browser', format: 'iife', outfile: resolve(output, 'preview.js'), alias: Object.fromEntries(workspaceSourceAliases().map(entry => [entry.find, entry.replacement])) })
await writeFile(resolve(output, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><title>FluxAgent 执行流检查</title><link rel="stylesheet" href="preview.css"></head><body><div id="app"></div><script src="preview.js"></script></body></html>')
console.log(output)
