/**
 * Signed-out welcome page, rendered by the real createUserProfile with a stub bridge in a real Electron window.
 * The page is one centred card over a still colour field: app icon tile, title, one sentence, a sign-in button and a
 * create-account button, with the local-data note at the bottom of the window. The page fills the normal app window. The field never animates, and no
 * decoration (orbits, floating labels, mascot, dotted stage) comes back, in either theme or at the welcome window sizes.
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
  setWindowTheme: async (theme: string) => { calls.push('theme:' + theme) },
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
  const window = new BrowserWindow({ show: false, width: 1480, height: 940, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } })
  window.webContents.on('console-message', e => { if (e.level === 'error' && !e.message.includes('Electron Security Warning')) errors.push(e.message) })
  const run = e => window.webContents.executeJavaScript(e, true), wait = ms => new Promise(r => setTimeout(r, ms))
  for (const theme of ['light', 'dark']) for (const corner of ['compact', 'rounded']) for (const [width, height] of [[1480, 940], [1120, 720]]) {
    window.setContentSize(width, height)
    await window.loadFile(join(output, 'index.html'))
    for (let i = 0; i < 200 && !(await run('window.__ready === true')); i++) await wait(30)
    await run('document.documentElement.dataset.theme = ' + JSON.stringify(theme) + '; document.documentElement.dataset.cornerStyle = ' + JSON.stringify(corner)); await wait(400)
    const name = theme + '-' + corner + '-' + width + 'x' + height
    const facts = await run(\`(() => {
      const q = s => document.querySelector(s), box = e => { if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), r: Math.round(r.right), b: Math.round(r.bottom) } }
      const panel = q('.account-welcome-panel'), root = q('.account-welcome')
      return {
        visible: !!root && root.getClientRects().length > 0,
        title: q('#account-welcome-title')?.textContent, description: q('.account-welcome-message p')?.textContent,
        login: q('[data-welcome-login] span')?.textContent, register: q('[data-welcome-register] span')?.textContent, note: q('.account-welcome-note')?.textContent,
        field: getComputedStyle(root).backgroundImage.includes('gradient'), card: getComputedStyle(panel).backgroundColor,
        decoration: ['.account-welcome-stage', '.account-welcome-orbit', '.account-welcome-satellite', '.account-welcome-chip', '.account-welcome-rings', '.account-welcome-bot', '.account-welcome-maker', '.fluxbot-avatar', 'svg[class*=ring]'].filter(s => q(s)),
        animated: [...document.querySelectorAll('.account-welcome *')].filter(e => { const a = getComputedStyle(e).animationName; return a && a !== 'none' }).map(e => e.className.toString()),
        window: { w: innerWidth, h: innerHeight }, panel: box(panel), message: box(q('.account-welcome-message')), primary: box(q('[data-welcome-login]')), secondary: box(q('[data-welcome-register]')), noteBox: box(q('.account-welcome-note')),
        overflowX: root ? root.scrollWidth > root.clientWidth + 1 : null, overflowY: root ? root.scrollHeight > root.clientHeight + 1 : null,
        centered: panel ? Math.abs((panel.getBoundingClientRect().left + panel.getBoundingClientRect().right) / 2 - innerWidth / 2) <= 1 : null,
        middle: panel ? Math.abs((panel.getBoundingClientRect().top + panel.getBoundingClientRect().bottom) / 2 - innerHeight / 2) : null,
      }
    })()\`)
    report.records.push({ name, facts })
    assert.ok(facts.visible, name + ': welcome is visible')
    assert.equal(facts.title, '欢迎来到 KaiLoong Harness', name + ': welcome title')
    assert.equal(facts.login, '在浏览器中登录', name + ': sign-in entry')
    assert.equal(facts.register, '创建账号', name + ': create-account entry')
    assert.ok(facts.field, name + ': colour field behind the card')
    assert.ok(facts.middle <= 12, name + ': card is vertically centred ' + facts.middle)
    assert.ok(facts.primary.w === facts.secondary.w && facts.secondary.y > facts.primary.b, name + ': entries stack at the same width')
    assert.ok(facts.noteBox.y >= facts.panel.b + 8 && facts.noteBox.b <= facts.window.h, name + ': note sits below the card inside the window')
    assert.deepEqual(facts.decoration, [], name + ': no decoration ' + JSON.stringify(facts.decoration))
    assert.deepEqual(facts.animated, [], name + ': nothing animates on the idle page ' + JSON.stringify(facts.animated))
    assert.ok(facts.centered, name + ': card is centred')
    assert.ok(!facts.overflowX && !facts.overflowY, name + ': no overflow')
    assert.ok(facts.primary.b <= facts.window.h, name + ': sign-in button is inside the window')
    writeFileSync(join(output, name + '-1-idle.png'), (await window.webContents.capturePage()).toPNG())
    if (width === 1480) {
      await run("document.querySelector('[data-welcome-register]').click()"); await wait(500)
      const pending = await run(\`({ state: document.querySelector('.account-welcome').dataset.state, entryHidden: document.querySelector('.account-welcome-entry').hidden, statusShown: !document.querySelector('.account-browser-status').hidden, text: document.querySelector('[data-browser-status-text]').textContent, calls: window.__calls, panelTop: Math.round(document.querySelector('.account-welcome-panel').getBoundingClientRect().top), panelHeight: Math.round(document.querySelector('.account-welcome-panel').getBoundingClientRect().height) })\`)
      report.records.push({ name: name + ' pending', pending })
      assert.equal(pending.state, 'pending', name + ': waiting state')
      assert.ok(pending.entryHidden && pending.statusShown && pending.text.length > 0, name + ': browser wait is shown instead of the entry')
      assert.ok(pending.calls.includes('login:register'), name + ': create account starts browser registration ' + JSON.stringify(pending.calls))
      assert.ok(pending.panelTop === facts.panel.y && pending.panelHeight === facts.panel.h, name + ': card keeps its place and size while waiting ' + JSON.stringify([facts.panel, pending.panelTop, pending.panelHeight]))
      writeFileSync(join(output, name + '-2-pending.png'), (await window.webContents.capturePage()).toPNG())
      await run("document.querySelector('[data-browser-cancel]').click()"); await wait(300)
      assert.equal(await run("document.querySelector('.account-welcome').dataset.state"), 'idle', name + ': cancel returns to the entry')
      const withError = await run(\`(() => { const f = document.querySelector('.is-welcome .user-profile-feedback'); f.textContent = '网络连接失败，请稍后重试'; const r = document.querySelector('.account-welcome-panel').getBoundingClientRect(); const out = { top: Math.round(r.top), height: Math.round(r.height) }; f.textContent = ''; return out })()\`)
      assert.ok(withError.top === facts.panel.y && withError.height === facts.panel.h, name + ': an error line keeps the card in place ' + JSON.stringify(withError))
    }
  }
  window.destroy()
  assert.deepEqual(errors, [], 'renderer console errors')
  report.ok = true; writeFileSync(join(output, 'result.json'), JSON.stringify(report, null, 1)); console.log(JSON.stringify(report.records.map(r => r.name + (r.facts ? ' ok' : ' ok')), null, 0)); app.quit()
}).catch(e => { report.ok = false; report.error = String(e.stack || e); report.errors = errors; writeFileSync(join(output, 'result.json'), JSON.stringify(report, null, 1)); console.error(e.stack || e); app.exit(1) })
`)
await runElectronScript(launcher, 300_000)
