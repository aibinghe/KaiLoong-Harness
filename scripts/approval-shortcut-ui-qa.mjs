/** Real workbench approval-menu interactions with an isolated, in-memory settings bridge. */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { build } from 'esbuild'
import { repositoryRoot, workspaceSourceAliases } from './workspace-packages.mjs'

const argument = name => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3)
const renderer = argument('renderer') && resolve(argument('renderer'))
const baseline = process.argv.includes('--baseline')
const output = resolve(argument('output') || join(repositoryRoot, 'apps/desktop/generated/approval-shortcut-qa'))
await mkdir(output, { recursive: true })
const fixture = join(repositoryRoot, 'scripts/transcript-stability-fixture.ts')
const sourceInputs = {}
const hash = source => createHash('sha256').update(source).digest('hex')
const injection = `
const approvalSettings = { schemaVersion: 1, approvalPolicy: 'full', capabilityProfile: 'danger-full-access', gitEnabled: false, activeApiConfigId: 'offline', apiProfiles: [], models: [], profile: {}, skills: [], mcpServers: [], plugins: { plugins: [], warnings: [] } }
const approvalCalls: unknown[] = []
let approvalSaveDelay = 0
let rejectNextSave = false
Object.assign(bridge, {
  getSettings: async () => clone(approvalSettings),
  saveSettings: async (update: any) => {
    approvalCalls.push(clone(update))
    if (approvalSaveDelay) await new Promise(resolve => setTimeout(resolve, approvalSaveDelay))
    if (rejectNextSave) { rejectNextSave = false; throw new Error('Approval test save failed') }
    Object.assign(approvalSettings, update)
    snapshot.runtime.approvalPolicy = update.approvalPolicy
    snapshot.runtime.capabilityProfile = update.capabilityProfile
    replay()
    return { settings: clone(approvalSettings), snapshot: clone(snapshot) }
  },
})
Object.assign(window, { approvalQa: {
  calls: approvalCalls,
  keyEvents: [],
  delay(value: number) { approvalSaveDelay = value },
  failNext() { rejectNextSave = true },
  reset() { approvalCalls.length = 0; approvalSettings.approvalPolicy = 'full'; snapshot.runtime.approvalPolicy = 'full'; replay() },
} })
`
await build({ entryPoints: [fixture], outfile: join(output, 'fixture.js'), bundle: true, format: 'iife', platform: 'browser', logLevel: 'warning',
  alias: Object.fromEntries(workspaceSourceAliases().map(entry => [entry.find, entry.replacement])),
  loader: { '.woff': 'file', '.wasm': 'file', '.webp': 'file', '.png': 'file' },
  plugins: [{ name: 'isolated-approval-bridge', setup(builder) {
    builder.onLoad({ filter: /transcript-stability-fixture\.ts$/ }, async args => {
      if (args.path !== fixture) return undefined
      let source = await readFile(fixture, 'utf8')
      source = source.replace('window.fluxAgentDesktop = bridge', injection + '\nwindow.fluxAgentDesktop = bridge')
      if (renderer) source = source.replace(/^import (?!type\b).*\n/gm, '')
        .replace(/^initializeTheme\(\)\n/m, '').replace(/^initializeUiPreferences\(\)\n/m, '')
        .replace(/^const dispose = mountWorkbench\([^\n]+\n/m, 'const dispose = () => {}\n')
      return { contents: source, loader: 'ts', resolveDir: dirname(fixture) }
    })
  } }, { name: 'source-provenance', setup(builder) {
    builder.onLoad({ filter: /\/(?:workbench|workbenchShell)\.ts$/ }, async args => {
      const source = await readFile(args.path, 'utf8')
      sourceInputs[relative(repositoryRoot, args.path)] = hash(source)
      return { contents: source, loader: 'ts', resolveDir: dirname(args.path) }
    })
  } }, { name: 'unused-editor-worker', setup(builder) {
    builder.onResolve({ filter: /\?worker&inline$/ }, args => ({ path: args.path, namespace: 'unused-worker' }))
    builder.onLoad({ filter: /.*/, namespace: 'unused-worker' }, () => ({ contents: 'export default class UnusedEditorWorker {}', loader: 'js' }))
  } }],
})
const bootstrap = 'localStorage.setItem("fluxagent.interface-language","zh-CN");localStorage.setItem("fluxagent.desktop.ui",JSON.stringify({completionSound:false}));'
let rendererFiles
if (renderer) {
  const walk = async root => (await Promise.all((await readdir(root, { withFileTypes: true })).map(entry => entry.isDirectory() ? walk(join(root, entry.name)) : [join(root, entry.name)]))).flat()
  rendererFiles = Object.fromEntries(await Promise.all((await walk(renderer)).map(async path => [relative(renderer, path), hash(await readFile(path))])))
  const html = (await readFile(join(renderer, 'index.html'), 'utf8')).replace(/base-uri\s+'none';?\s*/g, '')
    .replace(/<head>/i, `<head><base href="${pathToFileURL(renderer + '/').href}"><script>${bootstrap}</script><script src="${pathToFileURL(join(output, 'fixture.js')).href}"></script>`)
  await writeFile(join(output, 'index.html'), html)
} else await writeFile(join(output, 'index.html'), `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="fixture.css"></head><body><div id="app"></div><script>${bootstrap}</script><script src="fixture.js"></script></body></html>`)
await writeFile(join(output, 'manifest.json'), JSON.stringify({ mode: renderer ? 'installed-renderer' : 'source', renderer, rendererFiles, sourceInputs, fixtureSha256: hash(await readFile(join(output, 'fixture.js'))) }, null, 2))

async function runKeyboardChecks() {
  const { app, BrowserWindow } = require('electron')
  const { writeFileSync } = require('node:fs')
  const { join } = require('node:path')
  app.setPath('userData', join(output, 'profile-' + Date.now()))
  const records = [], failures = [], errors = []
  let window
  const check = (condition, label, detail) => { if (!condition) failures.push({ label, detail }) }
  try {
    await app.whenReady()
    window = new BrowserWindow({ show: false, width: 1440, height: 900, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } })
    window.webContents.on('console-message', event => { if (event.level === 'error' && !event.message.includes('Electron Security Warning')) errors.push(event.message) })
    await window.loadFile(join(output, 'index.html'))
    window.webContents.debugger.attach('1.3')
    const evaluate = source => window.webContents.executeJavaScript(source)
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
    const until = async (source, label) => { const end = Date.now() + 10000; while (Date.now() < end) { if (await evaluate(source)) return; await pause(25) } throw new Error('Timed out: ' + label) }
    const key = async (modifiers = 8, autoRepeat = false) => {
      await window.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers, autoRepeat })
      await window.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers })
      await pause(35)
    }
    const state = () => evaluate(`({policy:document.querySelector('#approval-pill').dataset.policy,calls:approvalQa.calls.length,focus:document.activeElement?.id||document.activeElement?.className,key:approvalQa.keyEvents.at(-1)})`)
    const focus = async selector => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.tabIndex=-1;e.focus({preventScroll:true});window.approvalFocus=e;return true})()`)
    await until(`Boolean(window.approvalQa&&document.querySelector('#approval-pill')?.dataset.policy==='full')`, 'initial workbench')
    await evaluate(`window.addEventListener('keydown',e=>setTimeout(()=>approvalQa.keyEvents.push({key:e.key,prevented:e.defaultPrevented,repeat:e.repeat,trusted:e.isTrusted,target:e.target?.id}),0),true);`)
    for (const selector of ['#task-input', '#approval-pill', '#transcript .message-content', '#new-task']) {
      await evaluate('approvalQa.reset()')
      await until(`document.querySelector('#approval-pill').dataset.policy==='full'`, 'policy reset')
      const steps = []
      for (const expected of ['ask', 'agent', 'full']) {
        await focus(selector)
        await key()
        await pause(50)
        const after = await state()
        const retained = await evaluate('document.activeElement===window.approvalFocus')
        check(after.policy === expected, 'Shift+Tab cycles approval from ' + selector, { expected, after })
        check(retained && after.key?.prevented, 'Shift+Tab preserves focus from ' + selector, { expected, retained, after })
        steps.push(after)
      }
      check((await state()).calls === 3, 'one settings write per shortcut from ' + selector, await state())
      records.push({ case: 'focus-independent-cycle', selector, steps })
    }
    await evaluate('approvalQa.reset()'); await focus('#task-input')
    await key(0)
    const ordinary = await state()
    check(ordinary.calls === 0 && !ordinary.key.prevented && await evaluate('document.activeElement!==window.approvalFocus'), 'ordinary Tab keeps native focus navigation', ordinary)
    records.push({ case: 'ordinary-tab', after: ordinary })
    for (const modifiers of [8 | 1, 8 | 2, 8 | 4]) {
      await focus('#task-input'); await key(modifiers)
      const after = await state()
      check(after.calls === 0 && !after.key.prevented, 'additional modifier does not switch approval', { modifiers, after })
      records.push({ case: 'modified-tab', modifiers, after })
    }
    await focus('#task-input'); await evaluate('approvalQa.delay(180)')
    await key(); await key(8, true); await pause(220)
    const repeated = await state()
    check(repeated.calls === 1 && repeated.policy === 'ask' && repeated.key.prevented && await evaluate('document.activeElement===window.approvalFocus'), 'key repeat is consumed without extra writes or focus movement', repeated)
    records.push({ case: 'repeat-while-saving', after: repeated }); await evaluate('approvalQa.delay(0);approvalQa.reset()')
    await evaluate(`(()=>{const d=document.createElement('dialog');d.id='approval-test-dialog';d.innerHTML='<button id="dialog-first">first</button><button id="dialog-last">last</button>';document.body.append(d);d.showModal();document.querySelector('#dialog-first').focus()})()`)
    await key()
    const modal = await state()
    check(modal.calls === 0 && !modal.key.prevented && modal.focus === 'dialog-last', 'modal Shift+Tab keeps native focus containment without settings writes', modal)
    records.push({ case: 'native-modal', after: modal })
    await evaluate(`document.querySelector('#approval-test-dialog').close();document.querySelector('#approval-test-dialog').remove()`)
    await evaluate(`(()=>{const d=document.createElement('section');d.setAttribute('role','dialog');d.setAttribute('aria-modal','true');d.id='approval-aria-dialog';d.innerHTML='<button id="aria-dialog-button">modal control</button>';document.body.append(d);document.querySelector('#aria-dialog-button').focus()})()`)
    await key()
    const ariaModal = await state()
    check(ariaModal.calls === 0 && !ariaModal.key.prevented, 'ARIA modal excludes approval shortcut', ariaModal)
    records.push({ case: 'aria-modal', after: ariaModal }); await evaluate(`document.querySelector('#approval-aria-dialog').remove()`)
    const mouse = async (selector, click = true) => {
      const point = await evaluate(`(() => {const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {x:r.x+r.width/2, y:r.y+r.height/2}})()`)
      const dispatch = (type, extra) => window.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...point, ...extra })
      await dispatch('mouseMoved')
      if (click) {
        await dispatch('mousePressed', { button: 'left', clickCount: 1 })
        await dispatch('mouseReleased', { button: 'left', clickCount: 1 })
      }
    }
    const trigger = '#approval-pill'
    const menu = '#approval-menu'
    const row = policy => menu + ' [data-policy="' + policy + '"]'
    await until(`!document.querySelector('#toast').classList.contains('visible')`, 'shortcut feedback settled')
    await evaluate(`document.documentElement.dataset.cornerStyle='rounded';
      document.addEventListener('click', event => {
        const menu = document.querySelector('#approval-menu')
        approvalQa.lastClick = {trusted:event.isTrusted, hidden:menu.getClientRects().length === 0,
          expanded:document.querySelector('#approval-pill').ariaExpanded, animations:menu.getAnimations({subtree:true}).length}
      })`)
    const closedOnClick = async label => {
      const close = await evaluate('approvalQa.lastClick')
      check(close.trusted && close.hidden && close.expanded === 'false' && close.animations === 0, label, close)
      records.push({ case: label, ...close })
    }
    for (const theme of ['dark', 'light']) {
      await evaluate(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`)
      await mouse(trigger)
      await mouse(row('agent'), false)
      const layout = await evaluate(`(() => {
        const menu = document.querySelector('#approval-menu'), rect = menu.getBoundingClientRect()
        const pill = document.querySelector('#approval-pill'), anchor = pill.getBoundingClientRect()
        const rows = [...menu.querySelectorAll('[role="menuitemradio"]')]
        const full = rows.find(row => row.ariaChecked === 'true')
        return {width:rect.width, height:rect.height, gap:anchor.top-rect.bottom, align:rect.left-anchor.left,
          stacked:rows.length===3 && rows.every(row => row.querySelector('strong').getBoundingClientRect().bottom <= row.querySelector('small').getBoundingClientRect().top),
          active:full?.dataset.policy, mark:full && getComputedStyle(full.querySelector('i')).color===getComputedStyle(pill).color && !!full.querySelector('i svg'),
          hover:getComputedStyle(rows[1]).backgroundColor !== getComputedStyle(full).backgroundColor,
          transform:getComputedStyle(menu).transform, blur:getComputedStyle(menu).backdropFilter,
          clip:{x:Math.floor(rect.left)-9,y:Math.floor(rect.top)-9,width:Math.ceil(rect.width)+18,height:Math.ceil(anchor.bottom-rect.top)+18}}
      })()`)
      check(layout.width === 320 && layout.height > 130 && Math.abs(layout.align) < 2 && layout.gap >= 3 && layout.gap <= 6 && layout.stacked && layout.active === 'full' && layout.mark && layout.hover && layout.transform === 'none' && layout.blur === 'none', 'anchored two-line approval menu in ' + theme, layout)
      writeFileSync(join(output, 'approval-menu-' + theme + '.png'), (await window.webContents.capturePage(layout.clip)).toPNG())
      if (theme === 'dark') writeFileSync(join(output, 'approval-menu.png'), (await window.webContents.capturePage()).toPNG())
      records.push({ case: theme + '-menu', ...layout })
      await mouse(trigger)
      await closedOnClick('immediate trigger dismissal in ' + theme)
      if (theme === 'dark') {
        await pause(450)
        const hintVisible = `(() => {const tip=document.querySelector('#approval-tooltip'), css=getComputedStyle(tip);return tip.getClientRects().length>0 && css.visibility==='visible' && Number(css.opacity)>.99})()`
        check(!await evaluate(hintVisible), 'closing under a stationary pointer keeps the shortcut hint hidden')
        await mouse('#task-input', false)
        await mouse(trigger, false)
        await until(hintVisible, 'shortcut hint on a fresh hover')
        records.push({ case: 'shortcut hint after fresh hover' })
      }
    }
    await mouse(trigger); await mouse(row('full'))
    await closedOnClick('reselecting the current mode dismisses immediately')
    check((await state()).calls === 0, 'reselecting the current mode avoids a settings write', await state())
    await mouse(trigger); await mouse('#task-input')
    await closedOnClick('outside click dismisses immediately')
    check((await state()).focus === 'task-input', 'outside click retains the destination focus', await state())
    await mouse(trigger)
    await window.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27 })
    check(await evaluate(`!document.querySelector('#approval-menu').getClientRects().length && document.activeElement.id==='approval-pill'`), 'Escape dismisses and restores trigger focus')
    await evaluate('approvalQa.delay(350)')
    await mouse(trigger); await mouse(row('ask'))
    await closedOnClick('selection dismisses before settings finish saving')
    await mouse('#composer-add')
    await until(`document.querySelector('#approval-pill').dataset.policy==='ask'`, 'persisted mode')
    check(await evaluate(`document.querySelector('#composer-menu').classList.contains('visible') && !document.querySelector('#toast').classList.contains('visible') && !document.querySelector('#approval-pill').getAnimations({subtree:true}).length`), 'save completion leaves the next menu open without replaying feedback')
    records.push({ case:'save-completion', ...(await state()) })
    await mouse('#composer-add')
    await evaluate('approvalQa.delay(0); approvalQa.failNext()')
    await mouse(trigger); await mouse(row('agent'))
    await closedOnClick('failed selection dismisses immediately')
    await until(`document.querySelector('#toast').textContent.includes('Approval test save failed')`, 'save error is visible')
    check((await state()).policy === 'ask', 'failed save keeps the previous mode', await state())
    window.setContentSize(710, 800)
    await until(`getComputedStyle(document.querySelector('#approval-name')).display==='none'`, 'compact composer')
    await mouse(trigger)
    const compact = await evaluate(`(() => {const r=document.querySelector('#approval-menu').getBoundingClientRect(), icon=document.querySelector('#approval-icon').getBoundingClientRect();return {left:r.left,right:r.right,width:innerWidth,icon:icon.width,rows:document.querySelectorAll('#approval-menu [aria-checked="true"]').length}})()`)
    check(compact.left>=0 && compact.right<=compact.width && compact.icon>0 && compact.rows===1, 'compact menu stays inside the window with a visible trigger', compact)
    records.push({ case:'compact-menu', ...compact })
    check(errors.length === 0, 'renderer console errors', errors)
    const report = { ok: failures.length === 0, mode, records, failures, errors, nativeKeyboardEvents: true }
    writeFileSync(join(output, 'result.json'), JSON.stringify(report, null, 2))
    console.log(JSON.stringify({ ok: report.ok, cases: records.length, failures: failures.length, firstFailures: failures.slice(0, 6).map(item => item.label), errors, output }, null, 2))
    window.destroy(); app.exit(report.ok ? 0 : 1)
  } catch (error) {
    if (window && !window.isDestroyed()) writeFileSync(join(output, 'failure.png'), (await window.webContents.capturePage()).toPNG())
    writeFileSync(join(output, 'failure.json'), JSON.stringify({ error: String(error.stack || error), records, failures, errors }, null, 2))
    console.error(error.stack || error); app.exit(1)
  }
}
const launcher = join(output, 'launch.cjs')
await writeFile(launcher, `const output=${JSON.stringify(output)},mode=${JSON.stringify(renderer ? 'installed-renderer' : 'source')};(${runKeyboardChecks.toString()})()`)
const require = createRequire(import.meta.url), env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
await rm(join(output, 'result.json'), { force: true })
let error
try { const result = await promisify(execFile)(require('electron'), [launcher], { env, timeout: 90000, maxBuffer: 4 * 1024 * 1024 }); process.stdout.write(result.stdout) }
catch (failure) { if (failure.stdout) process.stdout.write(failure.stdout); if (failure.stderr) process.stderr.write(failure.stderr); error = failure }
const report = await readFile(join(output, 'result.json'), 'utf8').then(JSON.parse).catch(() => { throw error || new Error('Keyboard QA did not produce a report') })
if (!baseline) assert.ok(report.ok, `${report.failures.length} keyboard assertions failed; see ${join(output, 'result.json')}`)
