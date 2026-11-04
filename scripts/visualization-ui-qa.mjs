import { build } from 'esbuild'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { workspaceSourceAliases } from './workspace-packages.mjs'
const output = resolve('apps/desktop/generated/visualization-review')
await mkdir(output, { recursive: true })
await build({ entryPoints: ['scripts/visualization-ui-qa.ts'], bundle: true, platform: 'browser', format: 'iife', outfile: resolve(output, 'preview.js'), alias: Object.fromEntries(workspaceSourceAliases().map(entry => [entry.find, entry.replacement])) })
const original = await readFile('apps/desktop/renderer/index.html', 'utf8')
const csp = original.match(/<meta http-equiv="Content-Security-Policy"[^>]+>/)[0]
await writeFile(resolve(output, 'index.html'), `<!doctype html><html><head><meta charset="utf-8">${csp}<title>FluxAgent 可视化验证</title><link rel="stylesheet" href="preview.css"></head><body><script src="preview.js"></script></body></html>`)
console.log(output)
