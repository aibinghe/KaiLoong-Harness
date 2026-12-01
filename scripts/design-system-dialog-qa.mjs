import assert from 'node:assert/strict'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { repositoryRoot } from './workspace-packages.mjs'

const output = resolve(repositoryRoot, 'apps/desktop/generated/design-system-dialog')
const script = fileURLToPath(import.meta.url)

if (!process.versions.electron) {
  const { build } = await import('esbuild')
  await mkdir(output, { recursive: true })
  await build({ entryPoints: [resolve(repositoryRoot, 'scripts/fixtures/design-system-dialog.ts')], bundle: true,
    platform: 'browser', format: 'iife', outfile: resolve(output, 'qa.js'), logLevel: 'warning',
    alias: { '@fluxagent/i18n': resolve(repositoryRoot, 'packages/i18n/src/index.ts') } })
  await writeFile(resolve(output, 'index.html'), `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' 'unsafe-inline'"><title>FluxAgent 对话框源码验收</title><link rel="stylesheet" href="qa.css"><style>.dialog-qa-background{padding:40px;color:var(--text)}.dialog-qa-background h1{font-size:24px}.dialog-qa-background p{color:var(--muted)}.dialog-qa-background .ui-button{margin-right:12px}</style></head><body><div id="app"></div><script src="qa.js"></script></body></html>`)
  const require = createRequire(resolve(repositoryRoot, 'package.json'))
  const result = spawnSync(require('electron'), [script], { cwd: repositoryRoot, env: { ...process.env }, stdio: 'inherit', timeout: 60_000 })
  if (result.error) throw result.error
  process.exit(result.status ?? 1)
} else {
  const { app, BrowserWindow } = await import('electron')
  console.log('Dialog QA: starting isolated Electron runtime')
  app.setPath('userData', resolve(output, `profile-${process.pid}`))
  app.whenReady().then(async () => {
  const window = new BrowserWindow({ title: 'FluxAgent 对话框源码验收', width: 1000, height: 720, show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } })
  const evaluate = expression => window.webContents.executeJavaScript(expression, true)
  const errors = [], checks = [], geometry = []
  window.webContents.on('console-message', event => { if (event.level === 'error' && !event.message.includes('Electron Security Warning')) errors.push(event.message) })
  const wait = async expression => {
    for (let i = 0; i < 80; i++) {
      if (await evaluate(`Boolean(${expression})`)) return
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    throw new Error(`Timed out: ${expression}`)
  }
  const key = async (keyCode, modifiers = []) => {
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
    if (keyCode === 'Enter') window.webContents.sendInputEvent({ type: 'char', keyCode: '\r', modifiers })
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
    await new Promise(resolve => setTimeout(resolve, 40))
  }
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`)
  const setInput = value => evaluate(`(()=>{const input=document.querySelector('.workbench-dialog input');input.value=${JSON.stringify(value)};input.dispatchEvent(new Event('input',{bubbles:true}))})()`)
  const open = async kind => {
    await evaluate(`document.querySelector('#launch').focus();dialogQa.open(${JSON.stringify(kind)})`)
    await wait(`document.querySelector('.workbench-dialog-overlay')?.matches(':modal')`)
  }
  const shot = async name => {
    await new Promise(resolve => setTimeout(resolve, 180))
    await writeFile(resolve(output, `${name}.png`), (await window.webContents.capturePage()).toPNG())
  }
  try {
    await window.loadFile(resolve(output, 'index.html'))
    console.log('Dialog QA: source fixture loaded')
    await open('rename')
    console.log('Dialog QA: native modal opened')
    assert.equal(await evaluate(`document.activeElement.matches('.workbench-dialog input')`), true)
    await evaluate(`document.querySelector('#background-action').focus()`)
    assert.equal(await evaluate(`document.activeElement.closest('dialog')!==null`), true)
    const background = await evaluate(`(()=>{const r=document.querySelector('#background-action').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`)
    window.webContents.sendInputEvent({ type: 'mouseDown', ...background, button: 'left', clickCount: 1 })
    window.webContents.sendInputEvent({ type: 'mouseUp', ...background, button: 'left', clickCount: 1 })
    await new Promise(resolve => setTimeout(resolve, 40))
    assert.equal(await evaluate('dialogQa.backgroundClicks()'), 0)
    assert.equal(await evaluate(`document.querySelectorAll('dialog[open]').length`), 1)
    for (let i = 0; i < 12; i++) {
      await key('Tab', i < 6 ? [] : ['shift'])
      assert.equal(await evaluate(`document.activeElement.closest('dialog')!==null`), true)
    }
    checks.push('native :modal blocks pointer/focus access to the background; keyboard focus stays inside; backdrop clicks do not close it')
    await setInput('保留正在编辑的名称')
    await key('Escape')
    await wait(`document.querySelector('.workbench-dialog h3').textContent==='放弃未保存的更改？'`)
    assert.equal(await evaluate(`document.activeElement.matches('.dialog-secondary')`), true)
    await shot('unsaved-changes-light')
    await click('.dialog-secondary')
    assert.equal(await evaluate(`document.querySelector('.workbench-dialog input').value`), '保留正在编辑的名称')
    assert.equal(await evaluate(`document.activeElement.matches('.workbench-dialog input')`), true)
    await click('.dialog-secondary')
    await wait(`document.querySelector('.workbench-dialog input').hidden`)
    await key('Escape')
    assert.equal(await evaluate(`document.querySelector('.workbench-dialog input').value`), '保留正在编辑的名称')
    assert.equal(await evaluate(`document.querySelector('.workbench-dialog input').hidden`), false)
    await key('Escape')
    await click('.dialog-primary')
    await wait(`!document.querySelector('dialog')`)
    assert.deepEqual(await evaluate('dialogQa.outcomes'), [null])
    assert.equal(await evaluate(`document.activeElement.id`), 'launch')
    checks.push('cancel and Escape request discard confirmation; continue editing and Escape preserve the value; explicit discard resolves null and restores the trigger focus')
    await open('rename')
    await setInput('   ')
    assert.equal(await evaluate(`document.querySelector('.dialog-primary').disabled`), true)
    await key('Enter')
    assert.equal(await evaluate(`document.querySelector('dialog').open`), true)
    await setInput('输入法确认中的名称')
    await evaluate(`document.querySelector('.workbench-dialog input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true}))`)
    assert.equal(await evaluate(`document.querySelector('dialog').open`), true)
    await key('Enter')
    await wait(`!document.querySelector('dialog')`)
    assert.deepEqual(await evaluate('dialogQa.outcomes'), [null, '输入法确认中的名称'])
    checks.push('blank names cannot submit; composition Enter leaves the dialog open; regular Enter confirms the current name')
    await open('danger')
    assert.equal(await evaluate(`document.querySelector('dialog').getAttribute('role')`), 'alertdialog')
    assert.equal(await evaluate(`document.activeElement.matches('.dialog-secondary')`), true)
    await shot('danger-confirm-light')
    await key('Enter')
    await wait(`!document.querySelector('dialog')`)
    assert.equal(await evaluate('dialogQa.outcomes.at(-1)'), null)
    await open('danger')
    await click('.dialog-primary')
    await wait(`!document.querySelector('dialog')`)
    assert.equal(await evaluate('dialogQa.outcomes.at(-1)'), true)
    assert.equal(await evaluate(`document.activeElement.id`), 'launch')
    checks.push('danger confirmation uses alertdialog semantics, focuses Cancel by default, and only explicit confirmation returns true')
    for (const theme of ['light', 'dark']) for (const corners of ['compact', 'rounded']) for (const [width, height] of [[1000, 720], [480, 360], [320, 320]]) {
      window.setContentSize(width, height)
      await evaluate(`dialogQa.setAppearance(${JSON.stringify(theme)},${JSON.stringify(corners)})`)
      await open('rename')
      const metrics = await evaluate(`(()=>{const overlay=document.querySelector('dialog'),panel=overlay.querySelector('.workbench-dialog'),r=panel.getBoundingClientRect(),input=panel.querySelector('input'),buttons=[...panel.querySelectorAll('button')];return{viewport:[innerWidth,innerHeight],panel:r.toJSON(),overlayOverflow:overlay.scrollWidth-overlay.clientWidth,panelOverflow:panel.scrollWidth-panel.clientWidth,radius:getComputedStyle(panel).borderRadius,inputHeight:input.getBoundingClientRect().height,buttons:buttons.map(e=>e.getBoundingClientRect().toJSON())}})()`)
      assert.ok(metrics.panel.left >= 0 && metrics.panel.right <= width + 1, JSON.stringify(metrics))
      assert.ok(metrics.panel.top >= 0 && metrics.panel.bottom <= height + 1, JSON.stringify(metrics))
      assert.ok(metrics.overlayOverflow <= 1 && metrics.panelOverflow <= 1, JSON.stringify(metrics))
      assert.ok(metrics.buttons.every(button => button.width >= 44 && button.height >= 32 && button.bottom <= height), JSON.stringify(metrics))
      assert.ok(metrics.inputHeight >= 34, JSON.stringify(metrics))
      assert.equal(parseFloat(metrics.radius), corners === 'rounded' ? 10 : 8)
      geometry.push({ theme, corners, width, height, ...metrics })
      await shot(`rename-${theme}-${corners}-${width}x${height}`)
      await key('Escape')
      await wait(`!document.querySelector('dialog')`)
    }
    checks.push('12 light/dark, compact/rounded, full/narrow/short layouts preserve visible panels, readable controls, user corner preferences and no horizontal overflow')
    assert.deepEqual(errors, [])
    await writeFile(resolve(output, 'report.json'), JSON.stringify({ ok: true, checks, geometry, consoleErrors: errors, note: 'Native Electron renders the real source dialog component in an isolated test profile. This does not replace installed-app verification.' }, null, 2))
    await Promise.all(['failure.json', 'failure.png'].map(name => rm(resolve(output, name), { force: true })))
    console.log(JSON.stringify({ ok: true, checks, output }, null, 2))
    app.quit()
  } catch (error) {
    await shot('failure').catch(() => {})
    await writeFile(resolve(output, 'failure.json'), JSON.stringify({ error: String(error.stack || error), checks, geometry, consoleErrors: errors }, null, 2))
    console.error(error)
    app.exit(1)
  }
  }).catch(error => { console.error(error); app.exit(1) })
}
