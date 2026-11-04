import { build } from 'esbuild'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { repositoryRoot, workspaceSourceAliases } from './workspace-packages.mjs'

const evidence = join(repositoryRoot, 'apps/desktop/generated/execution-flow-i18n')
await mkdir(evidence, { recursive: true })
const root = await mkdtemp(join(tmpdir(), 'fluxagent-execution-i18n-'))
const require = createRequire(import.meta.url)
try {
  const bundle = await build({ entryPoints: [join(repositoryRoot, 'scripts/fixtures/execution-flow-i18n-dom.ts')],
    bundle: true, format: 'iife', globalName: 'localeFixture', platform: 'browser', write: false, outfile: join(root, 'fixture.js'),
    alias: Object.fromEntries(workspaceSourceAliases().map(entry => [entry.find, entry.replacement])),
  })
  const css = bundle.outputFiles.filter(file => file.path.endsWith('.css')).map(file => file.text).join('\n')
  await writeFile(join(root, 'index.html'), '<!doctype html><meta charset="utf-8"><body></body>')
  const source = bundle.outputFiles.find(file => file.path.endsWith('.js')).text
  const entry = join(root, 'main.cjs')
  await writeFile(entry, `
const { app, BrowserWindow } = require('electron')
const { writeFileSync } = require('node:fs')
app.setPath('userData', ${JSON.stringify(join(root, 'profile'))})
app.commandLine.appendSwitch('disable-gpu')
app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } })
  await window.loadFile(${JSON.stringify(join(root, 'index.html'))})
  await window.webContents.insertCSS(${JSON.stringify(css)})
  await window.webContents.executeJavaScript(${JSON.stringify(source)})
  const result = await window.webContents.executeJavaScript('localeFixture.runExecutionFlowI18nChecks()')
  writeFileSync(${JSON.stringify(join(evidence, 'source-dom.json'))}, JSON.stringify(result, null, 2))
  console.log(JSON.stringify({ passed: result.checks.length, failed: result.failures.length, failures: result.failures, locales: result.locales, evidence: ${JSON.stringify(evidence)} }))
  window.destroy()
  app.exit(result.failures.length ? 1 : 0)
}).catch(error => { console.error(error.stack); app.exit(1) })
`)
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const result = await promisify(execFile)(require('electron'), [entry], { env, timeout: 30_000, maxBuffer: 1024 * 1024 })
    process.stdout.write(result.stdout)
  } catch (error) {
    if (error.stdout) process.stdout.write(error.stdout)
    if (error.stderr) process.stderr.write(error.stderr)
    process.exitCode = 1
  }
} finally {
  await rm(root, { recursive: true, force: true })
}
