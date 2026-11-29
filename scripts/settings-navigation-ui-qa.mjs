/** Cold settings exit paths, real pointer/keyboard input, isolated settings bridge. */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { build } from 'esbuild'
import { repositoryRoot, workspaceSourceAliases } from './workspace-packages.mjs'

const argument = name => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3)
const output = resolve(argument('output') || join(repositoryRoot, 'apps/desktop/generated/settings-navigation-ui-qa/source'))
const connections = argument('connections') && resolve(argument('connections'))
const baseline = process.argv.includes('--baseline')
const connectionsPath = join(repositoryRoot, 'apps/desktop/renderer/customApiConnections.ts')
const settingsFixture = join(repositoryRoot, 'scripts/settings-ui-qa.ts')
const sourceInputs = {}, hash = content => createHash('sha256').update(content).digest('hex')
await mkdir(output, { recursive: true })
const entry = `
import './settings-ui-qa'
document.documentElement.dataset.cornerStyle='rounded'
settingsQa.setSidebarAppearance('dark','white')
const bridge=(window as any).settingsNavigationBridge
const reads: unknown[]=[]
const getSettings=bridge.getSettings.bind(bridge)
bridge.getSettings=async(...args: unknown[])=>{reads.push({at:performance.now(),args});return getSettings(...args)}
Object.assign(window,{settingsNavigationQa:{reads,pointerEvents:[]}})
document.addEventListener('pointerdown',event=>{
 const target=event.target instanceof Element?event.target:null
 ;(window as any).settingsNavigationQa.pointerEvents.push({tag:target?.tagName,button:target?.closest('button')?.className})
},true)
`
const built = await build({ stdin: { contents: entry, resolveDir: join(repositoryRoot, 'scripts'), sourcefile: 'settings-navigation-fixture.ts', loader: 'ts' },
  outfile: join(output, 'fixture.js'), bundle: true, format: 'iife', platform: 'browser', logLevel: 'warning', metafile: true,
  alias: Object.fromEntries(workspaceSourceAliases().map(item => [item.find, item.replacement])),
  loader: { '.png': 'dataurl', '.webp': 'dataurl', '.woff': 'file', '.wasm': 'file' },
  plugins: [{ name: 'settings-navigation-source', setup(builder) {
    builder.onLoad({ filter: /\/(?:settings-ui-qa|customApiConnections|settingsCenter)\.ts$/ }, async args => {
      let contents = await readFile(args.path === connectionsPath && connections ? connections : args.path, 'utf8')
      sourceInputs[relative(repositoryRoot, args.path)] = hash(contents)
      if (args.path === settingsFixture) contents += '\nObject.assign(window,{settingsNavigationBridge:bridge})\n'
      return { contents, loader: 'ts', resolveDir: dirname(args.path) }
    }) } }],
})
await writeFile(join(output, 'index.html'), '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>FluxAgent settings navigation QA</title><link rel="stylesheet" href="fixture.css"></head><body><div id="app"></div><script src="fixture.js"></script></body></html>')
await writeFile(join(output, 'manifest.json'), JSON.stringify({ createdAt: new Date().toISOString(), connections, baseline, sourceInputs,
  bundleSha256: hash(await readFile(join(output, 'fixture.js'))), inputs: Object.keys(built.metafile.inputs) }, null, 2))

async function runChecks() {
  const { app, BrowserWindow } = require('electron')
  const { writeFileSync } = require('node:fs')
  const { join } = require('node:path')
  app.setPath('userData', join(output, 'isolated-profile-' + Date.now()))
  const records = [], checks = [], failures = [], errors = [], screenshots = []
  let window
  const check = (condition, label, detail) => { checks.push(label); if (!condition) failures.push({ label, detail }) }
  try {
    await app.whenReady()
    window = new BrowserWindow({ show: false, width: 1440, height: 900, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } })
    window.webContents.on('console-message', event => { if (event.level === 'error' && !event.message.includes('Electron Security Warning')) errors.push(event.message) })
    const evaluate = source => window.webContents.executeJavaScript(source, true)
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
    const until = async (source, label) => { const end = Date.now() + 10000; while (Date.now() < end) { if (await evaluate(source)) return; await pause(20) } throw new Error('Timed out: ' + label) }
    const frames = () => evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
    const shot = async name => { await frames(); await pause(160); const path = join(output, name + '.png'); writeFileSync(path, (await window.webContents.capturePage()).toPNG()); screenshots.push(path) }
    const state = () => evaluate(`(()=>{const overlay=document.querySelector('.preferences-surface'),shell=document.querySelector('.desktop-shell'),content=document.querySelector('.preferences-content');return{open:settingsQa.settings.isOpen(),hidden:overlay?.hidden,shellInert:shell?.inert,focused:document.activeElement?.id||document.activeElement?.className,section:content?.dataset.section,busy:content?.hasAttribute('aria-busy'),reads:settingsNavigationQa.reads.length,pointer:settingsNavigationQa.pointerEvents.at(-1)}})()`)
    const click = async selector => {
      const point = await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw new Error('Missing target');const r=e.getBoundingClientRect();return{x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),width:r.width,height:r.height}})()`)
      if (!point.width || !point.height) throw new Error('Invisible target: ' + selector)
      window.webContents.sendInputEvent({ type: 'mouseMove', x: point.x, y: point.y })
      window.webContents.sendInputEvent({ type: 'mouseDown', x: point.x, y: point.y, button: 'left', clickCount: 1 })
      window.webContents.sendInputEvent({ type: 'mouseUp', x: point.x, y: point.y, button: 'left', clickCount: 1 })
      await pause(60)
    }
    const escape = async () => {
      await window.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await window.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await pause(60)
    }
    const fresh = async () => {
      await window.loadFile(join(output, 'index.html'))
      await until('Boolean(window.settingsQa&&window.settingsNavigationQa&&document.querySelector("#profile-center-button"))', 'fresh fixture')
      await frames()
    }
    const open = async section => {
      if (section === 'general' || section === 'account') {
        await click('#profile-center-button')
        await until(`document.querySelector('#account-menu').classList.contains('is-open')`, 'account menu opens')
        await pause(150)
        await click('[data-menu-action="' + (section === 'general' ? 'general' : 'account') + '"]')
      } else await evaluate(`settingsQa.settings.open(${JSON.stringify(section)})`)
      await until(`settingsQa.settings.isOpen()&&document.querySelector('.preferences-content').dataset.section===${JSON.stringify(section)}&&!document.querySelector('.preferences-content').hasAttribute('aria-busy')`, 'settings ' + section + ' ready')
      await frames()
    }
    const close = async action => {
      if (action === 'back') await click('.preferences-back svg')
      else if (action === 'close') await click('.preferences-close svg')
      else await escape()
    }
    const assertClosed = (after, label) => {
      check(!after.open && after.hidden === true && after.shellInert === false, label + ': settings closes and workbench is no longer inert', after)
      check(after.focused === 'profile-center-button', label + ': focus returns to the workbench trigger', after)
    }
    window.webContents.debugger.attach('1.3')
    for (const section of ['general', 'appearance', 'account']) for (const action of ['back', 'close', 'escape']) {
      await fresh(); const errorStart = errors.length
      await open(section); const before = await state()
      check(before.open && before.shellInert, 'cold ' + section + '/' + action + ': settings owns focus while open', before)
      if (section !== 'account') check(before.reads === 0, 'cold ' + section + '/' + action + ': no model connection draft has been initialized', before)
      if (section === 'general' && action === 'back') await shot('cold-general-back-before')
      await close(action); await frames(); const after = await state()
      assertClosed(after, 'cold ' + section + '/' + action)
      if (action !== 'escape') check(['svg', 'path'].includes(after.pointer?.tag?.toLowerCase()), 'cold ' + section + '/' + action + ': native pointer targets the nested SVG', after.pointer)
      if (section === 'general' && action === 'back') await shot('cold-general-back-after')
      records.push({ case: 'cold-non-model-exit', section, action, before, after, errors: errors.slice(errorStart) })
    }
    for (const action of ['back', 'close', 'escape']) {
      await fresh(); await open('models'); const before = await state()
      check(before.reads > 0, 'models/' + action + ': model draft state is initialized', before)
      await close(action); await frames(); const after = await state()
      assertClosed(after, 'models/' + action); records.push({ case: 'initialized-model-exit', action, before, after })
    }
    await fresh()
    const repeats = []
    for (const section of ['general', 'appearance', 'account', 'general']) {
      await open(section); const before = await state(); await close('back'); await frames(); const after = await state()
      assertClosed(after, 'repeat ' + section); repeats.push({ section, before, after })
      if (after.open) break
    }
    check(repeats.length === 4, 'settings can repeatedly open and close without warming the models page', repeats)
    records.push({ case: 'repeated-non-model-exit', repeats })

    await fresh(); await evaluate('settingsQa.setDelay(450);void settingsQa.settings.open("models")')
    await until(`settingsQa.settings.isOpen()&&document.querySelector('.preferences-content').hasAttribute('aria-busy')&&settingsNavigationQa.reads.length>0`, 'model request remains pending')
    const pending = await state(); await close('close'); await frames(); const closed = await state()
    assertClosed(closed, 'close while loading')
    await pause(600); const afterLateRead = await state()
    assertClosed(afterLateRead, 'late model read after close')
    check(afterLateRead.open === false, 'a late settings response cannot reopen the closed overlay', afterLateRead)
    records.push({ case: 'close-during-delayed-load', pending, closed, afterLateRead })
    await shot('after-delayed-load-exit')
    if (!baseline) {
      await fresh()
      await open('general')
      const motionPreference = value => window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value }],
      })
      await motionPreference('no-preference')
      await evaluate(`(() => {
        settingsNavigationQa.reveals = []
        const animate = Element.prototype.animate
        Element.prototype.animate = function (frames, timing) {
          const animation = animate.call(this, frames, timing)
          if (animation.id === 'fluxagent-view-change') settingsNavigationQa.reveals.push({
            section: this.dataset.section, target: this.className, duration: timing.duration,
            opacity: frames.map(frame => frame.opacity), moves: frames.some(frame => 'transform' in frame),
          })
          return animation
        }
      })()`)
      await evaluate('settingsQa.setDelay(450)')
      await click('.preferences-sidebar [data-section="models"]')
      await click('.preferences-sidebar [data-section="appearance"]')
      await until("document.querySelector('.preferences-content').dataset.section === 'appearance'", 'newest settings selection')
      await click('.preferences-sidebar [data-section="appearance"]')
      await pause(500)
      const reveals = await evaluate('settingsNavigationQa.reveals')
      const first = reveals[0]
      check(reveals.length === 1 && first?.section === 'appearance' && first.target === 'preferences-content'
        && first.duration === 120 && first.opacity[0] > .8 && first.opacity[1] === 1 && !first.moves,
      'only the latest selected contents fade, including after reselect and a late model response', reveals)
      await motionPreference('reduce')
      await click('.preferences-sidebar [data-section="about"]')
      const reduced = await state()
      check(reduced.section === 'about' && await evaluate('settingsNavigationQa.reveals.length') === 1,
        'reduced motion changes settings pages immediately', reduced)
      records.push({ case: 'selection-motion', reveals, reduced })
    }
    check(errors.length === 0, 'renderer has no unhandled close errors', errors)
    const report = { ok: failures.length === 0, cases: records.length, checks, failures, errors, records, screenshots, realPointerClicks: true, nativeEscapeKey: true }
    writeFileSync(join(output, 'result.json'), JSON.stringify(report, null, 2))
    console.log(JSON.stringify({ ok: report.ok, cases: records.length, checks: checks.length, failures: failures.length, firstFailures: failures.slice(0, 6), errors, screenshots, output }, null, 2))
    window.destroy(); app.exit(report.ok || baseline ? 0 : 1)
  } catch (error) {
    if (window && !window.isDestroyed()) writeFileSync(join(output, 'failure.png'), (await window.webContents.capturePage()).toPNG())
    writeFileSync(join(output, 'failure.json'), JSON.stringify({ error: String(error.stack || error), records, checks, failures, errors, screenshots }, null, 2))
    console.error(error.stack || error); app.exit(1)
  }
}
const launcher = join(output, 'launch.cjs')
await writeFile(launcher, `const output=${JSON.stringify(output)},baseline=${JSON.stringify(baseline)};(${runChecks.toString()})()`)
const require = createRequire(import.meta.url), env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
await rm(join(output, 'result.json'), { force: true })
let failure
try { const run = await promisify(execFile)(require('electron'), [launcher], { env, timeout: 120000, maxBuffer: 4 * 1024 * 1024 }); process.stdout.write(run.stdout) }
catch (error) { if (error.stdout) process.stdout.write(error.stdout); if (error.stderr) process.stderr.write(error.stderr); failure = error }
const report = await readFile(join(output, 'result.json'), 'utf8').then(JSON.parse).catch(() => { throw failure || new Error('Settings navigation QA did not produce a report') })
if (!baseline) assert.ok(report.ok, `${report.failures.length} settings navigation assertions failed; see ${join(output, 'result.json')}`)
