import { build } from 'esbuild'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { repositoryRoot, workspaceSourceAliases } from './workspace-packages.mjs'

const root = await mkdtemp(join(tmpdir(), 'fluxagent-tool-result-dom-'))
const require = createRequire(import.meta.url)
try {
  const bundle = await build({
    entryPoints: [join(repositoryRoot, 'scripts/fixtures/tool-result-contract-dom.ts')],
    bundle: true, format: 'iife', globalName: 'toolResultFixture', platform: 'browser', write: false,
    alias: Object.fromEntries(workspaceSourceAliases().map(entry => [entry.find, entry.replacement])),
  })
  const fixture = join(root, 'fixture.js')
  await writeFile(fixture, `${bundle.outputFiles[0].text}\ntoolResultFixture.runToolResultContractChecks()`)
  const entry = join(root, 'main.cjs')
  await writeFile(entry, `
const { app, BrowserWindow } = require('electron')
const { readFileSync } = require('node:fs')
app.setPath('userData', ${JSON.stringify(join(root, 'profile'))})
app.commandLine.appendSwitch('disable-gpu')
app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } })
  await window.loadURL('data:text/html,<meta charset="utf-8"><body></body>')
  const result = await window.webContents.executeJavaScript(readFileSync(${JSON.stringify(fixture)}, 'utf8'))
  console.log(JSON.stringify(result))
  window.destroy()
  app.quit()
}).catch(error => { console.error(error.stack); app.exit(1) })
`)
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const result = await promisify(execFile)(require('electron'), [entry], { env, timeout: 30_000, maxBuffer: 2 * 1024 * 1024 })
  process.stdout.write(result.stdout)
} finally { await rm(root, { recursive: true, force: true }) }
