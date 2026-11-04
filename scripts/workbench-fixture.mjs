/** Shared by the production-workbench QA scripts: bundle the deterministic bridge fixture and run it in Electron. */
import { build } from 'esbuild'
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { repositoryRoot, workspaceSourceAliases } from './workspace-packages.mjs'

export async function buildWorkbenchFixture(output) {
  await mkdir(output, { recursive: true })
  await build({
    entryPoints: [join(repositoryRoot, 'scripts/transcript-stability-fixture.ts')], bundle: true, format: 'iife', platform: 'browser',
    outfile: join(output, 'fixture.js'), loader: { '.woff': 'file', '.wasm': 'file', '.webp': 'file', '.png': 'file' },
    alias: Object.fromEntries(workspaceSourceAliases().map(entry => [entry.find, entry.replacement])), logLevel: 'warning',
    plugins: [{ name: 'unused-editor-worker', setup(build) {
      build.onResolve({ filter: /\?worker&inline$/ }, args => ({ path: args.path, namespace: 'workbench-fixture-unused-worker' }))
      build.onLoad({ filter: /.*/, namespace: 'workbench-fixture-unused-worker' }, () => ({ contents: 'export default class UnusedEditorWorker {}', loader: 'js' }))
    } }],
  })
  await writeFile(join(output, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="fixture.css"></head><body><div id="app"></div><script>localStorage.setItem("fluxagent.interface-language","zh-CN");localStorage.setItem("fluxagent.desktop.ui",JSON.stringify({completionSound:false}));</script><script src="fixture.js"></script></body></html>')
}

/** Runs an Electron main-process script; resolves with its stdout and rethrows with output on failure. */
export async function runElectronScript(launcher, timeout = 600_000) {
  const require = createRequire(import.meta.url), env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const run = await promisify(execFile)(require('electron'), [launcher], { env, timeout, maxBuffer: 8 * 1024 * 1024 }).catch(error => {
    if (error.stdout) process.stdout.write(error.stdout)
    if (error.stderr) process.stderr.write(error.stderr)
    throw error
  })
  process.stdout.write(run.stdout)
}
