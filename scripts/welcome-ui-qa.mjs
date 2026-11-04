/**
 * Signed-out welcome page, rendered by the real createUserProfile with a stub bridge in a real Electron window.
 * The page is one calm column: mark, title, one sentence, a sign-in button and a create-account link.
 * It must not grow decoration back (orbits, floating labels, mascot, dotted stage), in either theme or at the window sizes
 * the native welcome window uses.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { join, resolve } from 'node:path'
import { repositoryRoot, workspaceSourceAliases } from './workspace-packages.mjs'
import { runElectronScript } from './workbench-fixture.mjs'

const output = resolve(process.argv.find(value => value.startsWith('--output='))?.slice(9) || join(repositoryRoot, 'apps/desktop/generated/welcome-ui-qa'))
await mkdir(output, { recursive: true })
await writeFile(join(output, 'fixture.ts'), `
import '${join(repositoryRoot, 'apps/desktop/renderer/styles.css').replace(/\\/g, '/')}'
import { createUserProfile } from '${join(repositoryRoot, 'apps/desktop/renderer/userProfile').replace(/\\/g, '/')}'
import { initializeTheme } from '${join(repositoryRoot, 'apps/desktop/renderer/theme').replace(/\\/g, '/')}'
const calls: string[] = []
const signedOut = { configured: true, methods: { email: true, github: false }, user: null, credits: null }
const bridge: any = {
  getLocalAccount: async () => signedOut, getAccount: async () => signedOut, getUserActivity: async () => ({ recordedSince: 0, days: {} }),
  setAccountWindowMode: async (mode: string) => { calls.push('window:' + mode) },
  startBrowserLogin: async (mode: string) => { calls.push('login:' + mode) },
  pollBrowserLogin: async () => signedOut, cancelBrowserLogin: async () => { calls.push('cancel') },
  startGithubLogin: async () => {}, pollGithubLogin: async () => signedOut, cancelGithubLogin: async () => {}, signOutAllAccounts: async () => {},
}
document.body.innerHTML = '<div id="app" class="account-required"><div class="desktop-shell"></div></div>'
initializeTheme()
const app = document.querySelector('#app') as HTMLElement
const controller = createUserProfile(app, bridge, { showToast: () => {}, onIdentityChanged: () => {}, onOpen: () => {}, onClose: () => {} })
;(window as any).__calls = calls
void controller.initialize().then(() => { (window as any).__ready = true })
`)
await build({ entryPoints: [join(output, 'fixture.ts')], bundle: true, format: 'iife', platform: 'browser', outfile: join(output, 'fixture.js'),
  loader: { '.woff': 'file', '.wasm': 'file', '.webp': 'file', '.png': 'file' },
  alias: Object.fromEntries(workspaceSourceAliases().map(entry => [entry.find, entry.replacement])), logLevel: 'error',
  plugins: [{ name: 'unused-editor-worker', setup(b) {
    b.onResolve({ filter: /\?worker&inline$/ }, args => ({ path: args.path, namespace: 'welcome-qa-worker' }))
    b.onLoad({ filter: /.*/, namespace: 'welcome-qa-worker' }, () => ({ contents: 'export default class W {}', loader: 'js' }))
  } }] })
await writeFile(join(output, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="fixture.css"></head><body></body><script src="fixture.js"></script></html>')
const launcher = join(output, 'launch.cjs')
await writeFile(launcher, `
const assert = require('node:assert/strict'); const { app, BrowserWindow } = require('electron'); const { writeFileSync } = require('node:fs'); const { join } = require('node:path')
const output = ${JSON.stringify(output)}, report = { records: [] }, errors = []
app.setPath('userData', join(output, 'profile-' + process.pid))
app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, width: 760, height: 500, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } })
  window.webContents.on('console-message', e => { if (e.level === 'error' && !e.message.includes('Electron Security Warning')) errors.push(e.message) })
  const run = e => window.webContents.executeJavaScript(e, true), wait = ms => new Promise(r => setTimeout(r, ms))
  for (const theme of ['light', 'dark']) for (const [width, height] of [[760, 500], [440, 560]]) {
    window.setContentSize(width, height)
    await window.loadFile(join(output, 'index.html'))
    for (let i = 0; i < 200 && !(await run('window.__ready === true')); i++) await wait(30)
    await run('document.documentElement.dataset.theme = ' + JSON.stringify(theme)); await wait(400)
    const name = theme + '-' + width + 'x' + height
    const facts = await run(\`(() => {
      const q = s => document.querySelector(s), box = e => { if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), r: Math.round(r.right), b: Math.round(r.bottom) } }
      const panel = q('.account-welcome-panel'), root = q('.account-welcome')
      return {
        visible: !!root && root.getClientRects().length > 0,
        title: q('#account-welcome-title')?.textContent, description: q('.account-welcome-message p')?.textContent,
        login: q('[data-welcome-login] span')?.textContent, register: q('[data-welcome-register]')?.textContent,
        decoration: ['.account-welcome-stage', '.account-welcome-orbit', '.account-welcome-satellite', '.account-welcome-chip', '.account-welcome-rings', '.account-welcome-bot', '.account-welcome-maker', '.fluxbot-avatar', 'svg[class*=ring]'].filter(s => q(s)),
        animated: [...document.querySelectorAll('.account-welcome *')].filter(e => { const a = getComputedStyle(e).animationName; return a && a !== 'none' }).map(e => e.className.toString()),
        window: { w: innerWidth, h: innerHeight }, panel: box(panel), message: box(q('.account-welcome-message')), primary: box(q('[data-welcome-login]')), line: box(q('.account-welcome-line')),
        overflowX: root ? root.scrollWidth > root.clientWidth + 1 : null, overflowY: root ? root.scrollHeight > root.clientHeight + 1 : null,
        centered: panel ? Math.abs((panel.getBoundingClientRect().left + panel.getBoundingClientRect().right) / 2 - innerWidth / 2) <= 1 : null,
      }
    })()\`)
    report.records.push({ name, facts })
    assert.ok(facts.visible, name + ': welcome is visible')
    assert.equal(facts.title, '登录 FluxAgent', name + ': direct title')
    assert.deepEqual(facts.decoration, [], name + ': no decoration ' + JSON.stringify(facts.decoration))
    assert.deepEqual(facts.animated, [], name + ': nothing animates on the idle page ' + JSON.stringify(facts.animated))
    assert.ok(facts.centered, name + ': content column is centred')
    assert.ok(!facts.overflowX && !facts.overflowY, name + ': no overflow')
    assert.ok(facts.primary.b <= facts.window.h, name + ': sign-in button is inside the window')
    writeFileSync(join(output, name + '-1-idle.png'), (await window.webContents.capturePage()).toPNG())
    if (width === 760) {
      await run("document.querySelector('[data-welcome-register]').click()"); await wait(500)
      const pending = await run(\`({ state: document.querySelector('.account-welcome').dataset.state, entryHidden: document.querySelector('.account-welcome-entry').hidden, statusShown: !document.querySelector('.account-browser-status').hidden, text: document.querySelector('[data-browser-status-text]').textContent, calls: window.__calls, panelTop: Math.round(document.querySelector('.account-welcome-panel').getBoundingClientRect().top) })\`)
      report.records.push({ name: name + ' pending', pending })
      assert.equal(pending.state, 'pending', name + ': waiting state')
      assert.ok(pending.entryHidden && pending.statusShown && pending.text.length > 0, name + ': browser wait is shown instead of the entry')
      assert.ok(pending.calls.includes('login:register'), name + ': create account starts browser registration ' + JSON.stringify(pending.calls))
      writeFileSync(join(output, name + '-2-pending.png'), (await window.webContents.capturePage()).toPNG())
      await run("document.querySelector('[data-browser-cancel]').click()"); await wait(300)
      assert.equal(await run("document.querySelector('.account-welcome').dataset.state"), 'idle', name + ': cancel returns to the entry')
    }
  }
  window.destroy()
  assert.deepEqual(errors, [], 'renderer console errors')
  report.ok = true; writeFileSync(join(output, 'result.json'), JSON.stringify(report, null, 1)); console.log(JSON.stringify(report.records.map(r => r.name + (r.facts ? ' ok' : ' ok')), null, 0)); app.quit()
}).catch(e => { report.ok = false; report.error = String(e.stack || e); report.errors = errors; writeFileSync(join(output, 'result.json'), JSON.stringify(report, null, 1)); console.error(e.stack || e); app.exit(1) })
`)
await runElectronScript(launcher, 300_000)
