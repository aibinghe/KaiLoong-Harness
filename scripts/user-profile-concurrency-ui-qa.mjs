import { build } from 'esbuild'
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { workspaceSourceAliases } from './workspace-packages.mjs'

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const output = join(repositoryRoot, 'apps/desktop/generated/user-profile-concurrency-qa')
await mkdir(output, { recursive: true })
await build({ entryPoints: [join(repositoryRoot, 'scripts/fixtures/user-profile-concurrency.ts')], outfile: join(output, 'fixture.js'), bundle: true, format: 'iife', platform: 'browser', logLevel: 'warning', alias: Object.fromEntries(workspaceSourceAliases().map(item => [item.find, item.replacement])) })
await build({ entryPoints: [join(repositoryRoot, 'scripts/fixtures/sidebar-account-concurrency.ts')], outfile: join(output, 'sidebar.js'), bundle: true, format: 'iife', platform: 'browser', logLevel: 'warning', loader: { '.woff': 'file', '.wasm': 'file', '.png': 'file' }, alias: Object.fromEntries(workspaceSourceAliases().map(item => [item.find, item.replacement])), plugins: [{ name: 'unused-editor-worker', setup(builder) {
  builder.onResolve({ filter: /\?worker&inline$/ }, args => ({ path: args.path, namespace: 'qa-unused-worker' }))
  builder.onLoad({ filter: /.*/, namespace: 'qa-unused-worker' }, () => ({ contents: 'export default class UnusedEditorWorker { constructor() { throw new Error("Editor is outside account QA") } }', loader: 'js' }))
} }] })
await writeFile(join(output, 'index.html'), '<!doctype html><html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"><link rel="stylesheet" href="fixture.css"></head><body><script src="fixture.js"></script></body></html>')
await writeFile(join(output, 'sidebar.html'), '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="sidebar.css"></head><body><div id="app"></div><script src="sidebar.js"></script></body></html>')
function runChecks() {
  const { app, BrowserWindow } = require('electron')
  const { writeFileSync } = require('node:fs')
  const { join } = require('node:path')
  app.setPath('userData', join(output, 'isolated-profile'))
  const failures = [], results = {}, errors = []
  let window
  const check = (condition, label, detail) => { if (!condition) failures.push({ label, detail }) }
  ;(async () => {
    try {
      await app.whenReady()
      window = new BrowserWindow({ show: false, width: 1100, height: 900, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } })
      window.webContents.on('console-message', event => { if (event.level === 'error') errors.push(event.message) })
      await window.loadFile(join(output, 'index.html'))
      const evaluate = source => window.webContents.executeJavaScript(source, true)
      results.name = await evaluate('profileConcurrencyQa.staleNameRefresh()')
      check(results.name.name === 'After save', 'An older account refresh preserves a saved name', results.name)
      results.signout = await evaluate('profileConcurrencyQa.staleSignoutRefresh()')
      check(results.signout.welcome && results.signout.open && results.signout.identity === null, 'An older account refresh preserves sign-out', results.signout)
      results.login = await evaluate('profileConcurrencyQa.cancelledLoginResult()')
      check(results.login.open && results.login.identity === null && results.login.pending, 'A cancelled login poll cannot complete a new login attempt', results.login)
      check(!results.login.currentAttempt.open && results.login.currentAttempt.identity === 'Before save', 'The current login attempt still completes normally', results.login.currentAttempt)
      results.dispose = await evaluate('profileConcurrencyQa.disposeDuringInitialize()')
      check(results.dispose.identities === 0 && !results.dispose.open && !results.dispose.gated, 'Initialization cannot revive a disposed profile', results.dispose)
      results.geometry = await evaluate('profileConcurrencyQa.screenshot()')
      check(results.geometry.width > 0 && results.geometry.width <= results.geometry.viewportWidth && results.geometry.height > 0 && results.geometry.height <= results.geometry.viewportHeight, 'The real profile dialog fits the viewport', results.geometry)
      await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      writeFileSync(join(output, 'profile.png'), (await window.webContents.capturePage()).toPNG())
      await window.loadFile(join(output, 'sidebar.html'))
      results.sidebarCurrent = await evaluate('sidebarAccountQa.currentRefresh()')
      check(results.sidebarCurrent === 'Current account refresh', 'A current settlement refresh still updates the sidebar', results.sidebarCurrent)
      await window.loadFile(join(output, 'sidebar.html'))
      results.sidebarSignout = await evaluate('sidebarAccountQa.staleSignout()')
      check(results.sidebarSignout.afterSignout === results.sidebarSignout.afterStaleRefresh && results.sidebarSignout.afterSignout !== 'Sidebar QA', 'A settlement refresh cannot restore a signed-out sidebar identity', results.sidebarSignout)
      await window.loadFile(join(output, 'sidebar.html'))
      results.sidebarDispose = await evaluate('sidebarAccountQa.staleDispose()')
      check(results.sidebarDispose.afterDispose === results.sidebarDispose.afterStaleRefresh, 'A settlement refresh cannot repaint a disposed workbench', results.sidebarDispose)
      check(errors.length === 0, 'No renderer errors', errors)
    } catch (error) { failures.push({ label: 'QA runner', detail: error.stack || String(error) }) }
    writeFileSync(join(output, 'report.json'), JSON.stringify({ passed: !failures.length, results, errors, failures }, null, 2))
    process.stdout.write(JSON.stringify({ passed: !failures.length, failures, report: join(output, 'report.json') }) + '\n')
    window?.destroy()
    app.exit(failures.length ? 1 : 0)
  })()
}
await writeFile(join(output, 'runner.cjs'), `const output=${JSON.stringify(output)};(${runChecks.toString()})();`)
const require = createRequire(import.meta.url)
const environment = { ...process.env }; delete environment.ELECTRON_RUN_AS_NODE
const child = spawn(require('electron'), ['--use-mock-keychain', join(output, 'runner.cjs')], { stdio: 'inherit', env: environment })
process.exitCode = await new Promise((done, reject) => { child.once('error', reject); child.once('exit', code => done(code ?? 1)) })
