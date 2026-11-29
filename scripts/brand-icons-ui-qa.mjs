/** Brand icon geometry and real settings/menu interactions in an isolated renderer. */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { build } from 'esbuild'
import { repositoryRoot, workspaceSourceAliases } from './workspace-packages.mjs'

const argument = name => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3)
const output = resolve(argument('output') || join(repositoryRoot, 'apps/desktop/generated/brand-icons-ui-qa'))
const iconSource = argument('icons-source') && resolve(argument('icons-source'))
await mkdir(output, { recursive: true })
const sourceInputs = {}
const hash = content => createHash('sha256').update(content).digest('hex')
const entry = `
import './settings-ui-qa'
import { brandIcon, brandIconNames, createBrandIcon } from '@fluxagent/renderer/brandIcons'
import { modelProviderMark } from '../apps/desktop/renderer/modelPresentation'
import { profileAvatarMarkup } from '../apps/desktop/renderer/profileIdentity'
document.documentElement.dataset.cornerStyle = 'rounded'
const sheet = document.createElement('section')
sheet.id = 'brand-icon-sheet'; sheet.hidden = true
sheet.innerHTML = '<header><strong>FluxAgent</strong><span>Product icon family · 14 / 16 / 20 / 24 px</span></header><div class="brand-icon-grid">' + brandIconNames.map(name => '<article data-icon-name="'+name+'"><div class="brand-icon-samples">'+[14,16,20,24].map(size => brandIcon(name,{width:size,height:size,'data-size':size})).join('')+'</div><span>'+name+'</span></article>').join('')+'</div>'
document.body.append(sheet)
const focusNames = ['terminal','browser','image','table','layout','panel','sidebarCollapse','sidebarExpand','computer','preview','keyboard','chat','camera','search','info','question','bell','globe','compass','history']
const focusSheet = document.createElement('section')
focusSheet.id = 'brand-icon-focus-sheet'; focusSheet.hidden = true
focusSheet.innerHTML = '<header><strong>Contours</strong><span>Frames and circular forms · 14 / 16 / 20 / 24 px + 72 px detail</span></header><div class="brand-icon-focus-grid">' + focusNames.map(name => '<article data-icon-name="'+name+'">'+brandIcon(name,{width:72,height:72,'data-size':72})+'<div class="brand-icon-samples">'+[14,16,20,24].map(size => brandIcon(name,{width:size,height:size,'data-size':size})).join('')+'</div><span>'+name+'</span></article>').join('')+'</div>'
document.body.append(focusSheet)
const style = document.createElement('style')
style.textContent = '#brand-icon-sheet[hidden]{display:none}#brand-icon-sheet{position:absolute;inset:0;min-height:100vh;padding:32px 44px;background:var(--surface);color:var(--text);font:13px/1.4 -apple-system,BlinkMacSystemFont,sans-serif}#brand-icon-sheet header{display:flex;justify-content:space-between;align-items:baseline;margin-bottom:24px}#brand-icon-sheet header strong{font-size:23px}#brand-icon-sheet header span{color:var(--muted)}.brand-icon-grid{display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:12px}.brand-icon-grid article{min-width:0;height:74px;border:1px solid var(--line);border-radius:12px;padding:12px 8px 8px;text-align:center}.brand-icon-samples{height:27px;display:flex;align-items:center;justify-content:center;gap:13px}.brand-icon-grid article>span{display:block;font-size:10px;color:var(--muted);margin-top:9px}'
style.textContent += '#brand-icon-focus-sheet[hidden]{display:none}#brand-icon-focus-sheet{position:absolute;inset:0;min-height:100vh;padding:32px 44px;background:var(--surface);color:var(--text);font:13px/1.4 -apple-system,BlinkMacSystemFont,sans-serif}#brand-icon-focus-sheet header{display:flex;justify-content:space-between;align-items:baseline;margin-bottom:24px}#brand-icon-focus-sheet header strong{font-size:23px}#brand-icon-focus-sheet header span{color:var(--muted)}.brand-icon-focus-grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:14px}.brand-icon-focus-grid article{min-width:0;height:166px;padding:12px;border:1px solid var(--line);border-radius:12px;text-align:center}.brand-icon-focus-grid article>svg{display:block;margin:0 auto 10px}.brand-icon-focus-grid article>span{display:block;font-size:11px;color:var(--muted);margin-top:8px}'
document.head.append(style)
Object.assign(window,{brandIconsQa:{
 names:brandIconNames,
 focusNames,
 showSheet(){ document.querySelector('#app').setAttribute('hidden','');focusSheet.hidden=true;sheet.hidden=false },
 showFocusSheet(){ document.querySelector('#app').setAttribute('hidden','');sheet.hidden=true;focusSheet.hidden=false },
 hideSheet(){ sheet.hidden=true;focusSheet.hidden=true;document.querySelector('#app').removeAttribute('hidden') },
 factoryChecks(){return brandIconNames.map(name=>{const svg=createBrandIcon(name);return {name,namespace:svg.namespaceURI,marker:svg.dataset.fluxIcon,viewBox:svg.getAttribute('viewBox'),children:svg.childElementCount}})},
 providerMarks:[modelProviderMark('deepseek','DeepSeek-Flash'),modelProviderMark('openai','gpt-qa-model')],
 avatarMarkup:profileAvatarMarkup({displayName:'Brand QA',avatarDataUrl:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='}),
}})
`
const result = await build({ stdin: { contents: entry, resolveDir: join(repositoryRoot, 'scripts'), sourcefile: 'brand-icons-fixture.ts', loader: 'ts' }, outfile: join(output, 'fixture.js'),
  bundle: true, format: 'iife', platform: 'browser', metafile: true, logLevel: 'warning',
  alias: Object.fromEntries(workspaceSourceAliases().map(item => [item.find, item.replacement])),
  loader: { '.png': 'dataurl', '.webp': 'dataurl', '.woff': 'file', '.wasm': 'file' },
  plugins: [{ name: 'brand-source-provenance', setup(builder) {
    builder.onLoad({ filter: /\/(?:brandIcons|settingsUi|workbenchIcons|profileMenu)\.ts$/ }, async args => {
      const contents = await readFile(iconSource && args.path === join(repositoryRoot, 'packages/renderer/src/brandIcons.ts') ? iconSource : args.path, 'utf8'); sourceInputs[relative(repositoryRoot, args.path)] = hash(contents)
      return { contents, loader: 'ts', resolveDir: dirname(args.path) }
    }) } }],
})
await writeFile(join(output, 'index.html'), '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>FluxAgent brand icons QA</title><link rel="stylesheet" href="fixture.css"></head><body><div id="app"></div><script src="fixture.js"></script></body></html>')
await writeFile(join(output, 'manifest.json'), JSON.stringify({ createdAt: new Date().toISOString(), iconSource: iconSource || 'packages/renderer/src/brandIcons.ts', sourceInputs, fixtureSha256: hash(await readFile(join(output, 'fixture.js'))), inputs: Object.keys(result.metafile.inputs) }, null, 2))

async function runChecks() {
  const { app, BrowserWindow } = require('electron')
  const { writeFileSync } = require('node:fs')
  const { join } = require('node:path')
  app.setPath('userData', join(output, 'isolated-profile-' + Date.now()))
  const checks = [], failures = [], errors = [], geometries = [], screenshots = []
  let window
  const check = (condition, label, detail) => { checks.push(label); if (!condition) failures.push({ label, detail }) }
  try {
    await app.whenReady()
    window = new BrowserWindow({ show: false, width: 1440, height: 1000, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } })
    window.webContents.on('console-message', event => { if (event.level === 'error' && !event.message.includes('Electron Security Warning')) errors.push(event.message) })
    const evaluate = source => window.webContents.executeJavaScript(source, true)
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
    const until = async (source, label) => { const end = Date.now() + 10000; while (Date.now() < end) { if (await evaluate(source)) return; await pause(25) } throw new Error('Timed out: ' + label) }
    const settle = async () => { await evaluate('document.fonts.ready.then(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))'); await pause(220) }
    const click = async selector => {
      const point = await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw new Error('Missing click target');const r=e.getBoundingClientRect();return{x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),width:r.width,height:r.height}})()`)
      if (point.width <= 0 || point.height <= 0) throw new Error('Invisible click target: ' + selector)
      window.webContents.sendInputEvent({ type: 'mouseMove', x: point.x, y: point.y })
      window.webContents.sendInputEvent({ type: 'mouseDown', x: point.x, y: point.y, button: 'left', clickCount: 1 })
      window.webContents.sendInputEvent({ type: 'mouseUp', x: point.x, y: point.y, button: 'left', clickCount: 1 })
      await pause(50)
    }
    const shot = async (name, rect) => { await settle(); const path = join(output, name + '.png'); writeFileSync(path, (await window.webContents.capturePage(rect)).toPNG()); screenshots.push(path) }
    const menuFacts = () => evaluate(`(()=>{const m=document.querySelector('#account-menu'),r=m.getBoundingClientRect(),s=getComputedStyle(m);return{open:m.classList.contains('is-open'),opacity:Number(s.opacity),width:r.width,height:r.height,left:r.left,right:r.right,top:r.top,bottom:r.bottom,viewportWidth:innerWidth,viewportHeight:innerHeight,legacy:m.querySelectorAll('[class*="lucide"]').length,icons:[...m.querySelectorAll('svg')].map(e=>({name:e.dataset.fluxIcon,namespace:e.namespaceURI,width:e.getBoundingClientRect().width,height:e.getBoundingClientRect().height}))}})()`)
    await window.loadFile(join(output, 'index.html'))
    await until('Boolean(window.settingsQa&&window.brandIconsQa)', 'fixture ready')
    const names = await evaluate('brandIconsQa.names')
    check(names.length > 50 && new Set(names).size === names.length, 'brand catalog contains unique named product icons', { count: names.length })
    const factories = await evaluate('brandIconsQa.factoryChecks()')
    check(factories.every(item => item.namespace === 'http://www.w3.org/2000/svg' && item.marker === item.name && item.viewBox === '0 0 24 24' && item.children > 0), 'DOM factory preserves SVG namespace, viewBox and icon identity', factories)
    check(await evaluate(`brandIconsQa.providerMarks[0].includes('aria-label="DeepSeek"')&&brandIconsQa.providerMarks[1].includes('aria-label="OpenAI"')&&!brandIconsQa.providerMarks.some(mark=>mark.includes('data-flux-icon'))`), 'recognized provider marks retain their independent brand identity')
    check(await evaluate(`brandIconsQa.avatarMarkup.startsWith('<img ')&&!brandIconsQa.avatarMarkup.includes('data-flux-icon')`), 'user supplied avatar remains an image')
    // This general-purpose fixture initializes connection drafts lazily on the
    // models page; prime that isolated state before testing settings close.
    await evaluate(`settingsQa.settings.open('models')`)
    await until(`document.querySelector('.preferences-content')?.dataset.section==='models'&&!document.querySelector('.preferences-content').hasAttribute('aria-busy')`, 'fixture connection state initialized')
    await evaluate('settingsQa.settings.close(true)')

    for (const theme of ['light', 'dark']) {
      await evaluate(`settingsQa.setSidebarAppearance(${JSON.stringify(theme)},'white');brandIconsQa.showSheet()`)
      window.setContentSize(1440, Math.ceil(names.length / 8) * 86 + 110)
      await settle()
      const sheet = await evaluate(`(()=>{const icons=[...document.querySelectorAll('#brand-icon-sheet svg')];return{count:icons.length,overflow:document.documentElement.scrollWidth-innerWidth,icons:icons.map(e=>{const r=e.getBoundingClientRect(),b=e.getBBox();return{name:e.dataset.fluxIcon,size:Number(e.dataset.size),width:r.width,height:r.height,bounds:{x:b.x,y:b.y,width:b.width,height:b.height},namespace:e.namespaceURI,viewBox:e.getAttribute('viewBox'),stroke:e.getAttribute('stroke'),colors:[...e.querySelectorAll('[fill],[stroke]')].flatMap(c=>['fill','stroke'].map(a=>c.getAttribute(a))).filter(Boolean),hidden:e.getAttribute('aria-hidden'),focusable:e.getAttribute('focusable')}})}})()`)
      geometries.push({ theme, surface: 'contact-sheet', ...sheet })
      check(sheet.count === names.length * 4 && sheet.overflow <= 1, theme + ' contact sheet renders all icons at four sizes without page overflow', { count: sheet.count, overflow: sheet.overflow })
      check(names.every(name => [14,16,20,24].every(size => sheet.icons.some(icon => icon.name === name && icon.size === size))), theme + ' every icon includes its 14, 16, 20 and 24px samples')
      for (const icon of sheet.icons) {
        check(icon.namespace === 'http://www.w3.org/2000/svg' && icon.viewBox === '0 0 24 24' && icon.stroke === 'currentColor' && icon.colors.every(color => ['none', 'currentColor'].includes(color)) && icon.hidden === 'true' && icon.focusable === 'false', theme + ' SVG semantics and inherited color: ' + icon.name + '/' + icon.size, icon)
        check(Math.abs(icon.width - icon.size) < .1 && Math.abs(icon.height - icon.size) < .1 && (icon.bounds.width > 0 || icon.bounds.height > 0) && icon.bounds.x >= -.2 && icon.bounds.y >= -.2 && icon.bounds.x + icon.bounds.width <= 24.2 && icon.bounds.y + icon.bounds.height <= 24.2, theme + ' rendered icon bounds: ' + icon.name + '/' + icon.size, icon)
      }
      await shot('icon-contact-sheet-' + theme)
      await evaluate('brandIconsQa.showFocusSheet()'); window.setContentSize(1440, 850); await settle()
      const focus = await evaluate(`(()=>{const icons=[...document.querySelectorAll('#brand-icon-focus-sheet svg')];return{names:brandIconsQa.focusNames,dpr:devicePixelRatio,count:icons.length,overflow:document.documentElement.scrollWidth-innerWidth,icons:icons.map(e=>{const r=e.getBoundingClientRect();return{name:e.dataset.fluxIcon,size:Number(e.dataset.size),width:r.width,height:r.height}})}})()`)
      geometries.push({ theme, surface: 'contour-focus-sheet', ...focus })
      check(focus.count === focus.names.length * 5 && focus.overflow <= 1 && focus.names.every(name => [14,16,20,24,72].every(size => focus.icons.some(icon => icon.name === name && icon.size === size && Math.abs(icon.width-size)<.1 && Math.abs(icon.height-size)<.1))), theme + ' frame and circular icons render actual-size samples and enlarged detail', focus)
      await shot('icon-contour-focus-' + theme)
      await evaluate('brandIconsQa.hideSheet()'); window.setContentSize(1440, 1000); await settle()
      await click('#profile-center-button')
      await until(`document.querySelector('#account-menu').classList.contains('is-open')`, 'account menu open')
      await settle()
      const menu = await menuFacts(); geometries.push({ theme, surface: 'account-menu', ...menu })
      check(menu.open && menu.opacity === 1 && menu.width > 180 && menu.height > 150 && menu.left >= 0 && menu.right <= menu.viewportWidth && menu.top >= 0 && menu.bottom <= menu.viewportHeight, theme + ' account menu has visible bounded geometry', menu)
      check(menu.legacy === 0 && menu.icons.length >= 8 && menu.icons.every(icon => icon.name && icon.namespace === 'http://www.w3.org/2000/svg' && icon.width > 0 && icon.height > 0), theme + ' account menu uses branded SVG icons throughout', menu)
      const menuItems = await evaluate(`['general','theme','personalization','shortcuts','about','signout','copy'].map(name=>({name,icon:document.querySelector('[data-menu-action="'+name+'"] svg')?.dataset.fluxIcon}))`)
      check(menuItems.every(item => item.icon), theme + ' every icon-bearing account action has a brand glyph', menuItems)
      check(menuItems.find(item => item.name === 'theme')?.icon === 'appearance'
        && menuItems.find(item => item.name === 'personalization')?.icon === 'personalization',
      theme + ' account menu uses the appearance and personalization drawings', menuItems)
      await shot('account-menu-' + theme)
      await shot('account-menu-detail-' + theme, { x: Math.max(0, Math.floor(menu.left) - 12), y: Math.max(0, Math.floor(menu.top) - 12), width: Math.ceil(menu.width) + 24, height: Math.ceil(menu.height) + 24 })
      await click('[data-menu-action="theme"]')
      await until(`Boolean(document.querySelector('.account-theme-menu'))`, 'appearance submenu')
      check(await evaluate(`document.querySelector('[data-menu-action="back-theme"] svg')?.dataset.fluxIcon==='back'&&Boolean(document.querySelector('.account-theme-menu svg[data-flux-icon="check"]'))`), theme + ' appearance submenu retains branded navigation and selected-state check')
      await shot('appearance-submenu-' + theme)
      await click('[data-menu-action="back-theme"]')
      await click('[data-menu-action="general"]')
      await until(`document.querySelector('.preferences-content')?.dataset.section==='general'&&!document.querySelector('.preferences-content').hasAttribute('aria-busy')`, 'settings opens from account menu')
      const settings = await evaluate(`(()=>{const n=document.querySelector('.preferences-sidebar nav'),p=document.querySelector('.preferences-main');return{items:[...n.querySelectorAll('[data-section]')].map(e=>({section:e.dataset.section,icon:e.querySelector('svg')?.dataset.fluxIcon,width:e.querySelector('svg')?.getBoundingClientRect().width})),legacy:n.querySelectorAll('[class*="lucide"]').length,overflow:p.scrollWidth-p.clientWidth}})()`)
      geometries.push({ theme, surface: 'settings', ...settings })
      check(settings.items.length === 12 && settings.items.every(item => item.icon && item.width > 0) && settings.legacy === 0 && settings.overflow <= 1, theme + ' all twelve settings sections have brand icons and no horizontal overflow', settings)
      check(await evaluate(`['appearance','personalization'].every(name=>document.querySelector('[data-section="'+name+'"] svg')?.dataset.fluxIcon===name)`),
        theme + ' settings sidebar uses the same appearance and personalization drawings')
      await shot('settings-general-' + theme)
      await click('[data-section="appearance"]')
      await until(`document.querySelector('.preferences-content').dataset.section==='appearance'`, 'settings appearance navigation')
      await shot('settings-appearance-' + theme)
      await evaluate('settingsQa.settings.close(true)'); await settle()
    }
    check(errors.length === 0, 'renderer console remains free of errors', errors)
    const report = { ok: failures.length === 0, iconCount: names.length, checks, failures, errors, geometries, screenshots }
    writeFileSync(join(output, 'result.json'), JSON.stringify(report, null, 2))
    console.log(JSON.stringify({ ok: report.ok, iconCount: names.length, checks: checks.length, failures: failures.length, firstFailures: failures.slice(0, 8), errors, screenshots, output }, null, 2))
    window.destroy(); app.exit(report.ok ? 0 : 1)
  } catch (error) {
    if (window && !window.isDestroyed()) writeFileSync(join(output, 'failure.png'), (await window.webContents.capturePage()).toPNG())
    writeFileSync(join(output, 'failure.json'), JSON.stringify({ error: String(error.stack || error), checks, failures, errors, geometries, screenshots }, null, 2))
    console.error(error.stack || error); app.exit(1)
  }
}
const launcher = join(output, 'launch.cjs')
await writeFile(launcher, `const output=${JSON.stringify(output)};(${runChecks.toString()})()`)
const require = createRequire(import.meta.url), env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
let failure
try { const run = await promisify(execFile)(require('electron'), [launcher], { env, timeout: 120000, maxBuffer: 4 * 1024 * 1024 }); process.stdout.write(run.stdout) }
catch (error) { if (error.stdout) process.stdout.write(error.stdout); if (error.stderr) process.stderr.write(error.stderr); failure = error }
const report = await readFile(join(output, 'result.json'), 'utf8').then(JSON.parse).catch(() => { throw failure || new Error('Brand icon QA did not produce a report') })
assert.ok(report.ok, `${report.failures.length} brand icon assertions failed; see ${join(output, 'result.json')}`)
