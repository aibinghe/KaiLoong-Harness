/* eslint-disable no-await-in-loop -- UI state changes and viewport captures are deliberately sequential. */
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repositoryRoot = fileURLToPath(new URL('..', import.meta.url))
const output = resolve(repositoryRoot, 'apps/desktop/generated/overlays-ui-qa')
if (!process.versions.electron) {
  const { build } = await import('esbuild')
  const { spawnSync } = await import('node:child_process')
  await mkdir(output, { recursive: true })
  await build({ entryPoints: [resolve(repositoryRoot, 'scripts/overlays-ui-qa.ts')], bundle: true, platform: 'browser', format: 'iife', outfile: resolve(output, 'qa.js'), loader: { '.woff': 'file', '.webp': 'dataurl', '.png': 'dataurl' }, logLevel: 'warning' })
  await writeFile(resolve(output, 'index.html'), '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>FluxAgent 浮层交互验收</title><link rel="stylesheet" href="qa.css"></head><body><div id="app"></div><script src="qa.js"></script></body></html>')
  const require = createRequire(import.meta.url)
  const child = spawnSync(require('electron'), [fileURLToPath(import.meta.url)], { cwd: repositoryRoot, stdio: 'inherit', timeout: 60_000 })
  if (child.error) throw child.error
  process.exit(child.status ?? 1)
}

const { app, BrowserWindow } = await import('electron')
app.setPath('userData', resolve(output, `profile-${process.pid}`))
app.whenReady().then(async () => {
const window = new BrowserWindow({ width: 1100, height: 800, show: false, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } })
const evaluate = expression => window.webContents.executeJavaScript(expression, true)
const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`)
const waitFor = async expression => {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await evaluate(`Boolean(${expression})`)) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error('Timed out: ' + expression)
}
const capture = async name => {
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
  await writeFile(resolve(output, `${name}.png`), (await window.webContents.capturePage()).toPNG())
}
const checks = []
const luminance = color => {
  const channels = color.match(/[\d.]+/g).slice(0, 3).map(Number).map(value => value / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
  return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722
}
try {
  await window.loadFile(resolve(output, 'index.html'))
  await evaluate(`document.querySelector('#open-workspace').focus()`)
  await click('#open-workspace')
  await evaluate(`document.querySelector('#workspace-create-name').value = '未保存名称'; document.querySelector('#workspace-create-name').dispatchEvent(new Event('input', {bubbles:true})); document.querySelector('.workspace-create-dialog').dispatchEvent(new Event('cancel', {cancelable:true}))`)
  assert.equal(await evaluate(`document.activeElement.classList.contains('workspace-create-keep')`), true)
  await click('.workspace-create-keep')
  assert.equal(await evaluate(`document.querySelector('#workspace-create-name').value`), '未保存名称')
  assert.equal(await evaluate(`document.querySelector('.workspace-create-dialog').open`), true)
  checks.push('Escape asks before discarding input, focuses the safe choice and preserves the draft when editing continues')
  await click('.workspace-create-folder')
  assert.equal(await evaluate(`document.querySelector('.workspace-create-close').disabled && document.querySelector('.workspace-create-cancel').disabled`), true)
  await evaluate('overlayQa.chooseFolder()')
  await waitFor(`!document.querySelector('.workspace-create-submit').disabled`)
  await evaluate(`document.querySelector('.workspace-create-form').requestSubmit()`)
  assert.equal(await evaluate('overlayQa.addCalls()'), 1)
  await evaluate(`document.querySelector('.workspace-create-form').requestSubmit(); document.querySelector('.workspace-create-dialog').dispatchEvent(new Event('cancel', {cancelable:true}))`)
  assert.equal(await evaluate('overlayQa.addCalls()'), 1)
  assert.equal(await evaluate(`document.querySelector('.workspace-create-dialog').open`), true)
  await evaluate('overlayQa.failSave()')
  await waitFor(`!document.querySelector('.workspace-create-error').hidden`)
  assert.equal(await evaluate(`document.activeElement.id`), 'workspace-create-error')
  checks.push('Choosing and saving lock close controls; repeated submit does not duplicate writes; save errors receive accessible focus')
  const dimensions = []
  for (const theme of ['light', 'dark']) {
    await evaluate(`document.documentElement.dataset.theme = '${theme}'`)
    for (const [width, height] of [[1100, 800], [360, 280]]) {
      window.setContentSize(width, height)
      const size = await evaluate(`(() => { const dialog = document.querySelector('.workspace-create-dialog').getBoundingClientRect(); const footer = document.querySelector('.workspace-create-footer').getBoundingClientRect(); const header = document.querySelector('.workspace-create-header').getBoundingClientRect(); return {width:innerWidth,height:innerHeight,x:dialog.x,y:dialog.y,right:dialog.right,bottom:dialog.bottom,footerBottom:footer.bottom,headerY:header.y}; })()`)
      assert.ok(size.x >= 0 && size.y >= 0 && size.right <= size.width && size.bottom <= size.height, JSON.stringify(size))
      assert.ok(size.footerBottom <= size.height && size.headerY >= 0, JSON.stringify(size))
      dimensions.push({ theme, ...size })
      await capture(`workspace-error-${theme}-${width}`)
    }
  }
  checks.push('Native dialog header and actions stay inside normal and short narrow viewports in light and dark themes')
  await evaluate(`document.querySelector('.workspace-create-form').requestSubmit(); overlayQa.saveWorkspace()`)
  await waitFor(`!document.querySelector('.workspace-create-dialog')`)
  assert.equal(await evaluate('overlayQa.result().id'), 'test-project')
  assert.equal(await evaluate('document.activeElement.id'), 'open-workspace')
  window.setContentSize(1100, 800)
  await click('#open-workspace')
  await evaluate(`document.querySelector('#workspace-create-name').value = '新名称'; document.querySelector('#workspace-create-name').dispatchEvent(new Event('input', {bubbles:true}))`)
  await click('.workspace-create-cancel')
  await capture('workspace-discard-dark')
  await click('.workspace-create-discard-confirm')
  await waitFor(`!document.querySelector('.workspace-create-dialog')`)
  assert.equal(await evaluate('overlayQa.result()'), null)
  await evaluate(`document.querySelector('#open-image').focus()`)
  await click('#open-image')
  await waitFor(`document.querySelector('.image-lightbox-error')`)
  await waitFor(`document.activeElement.dataset.action === 'close'`)
  assert.equal(await evaluate(`document.querySelector('.image-lightbox-canvas').getAttribute('aria-busy')`), 'false')
  assert.equal(await evaluate(`document.querySelector('#app').inert`), true)
  await evaluate(`document.querySelector('.image-lightbox [data-action=zoom-in]').focus(); window.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true}))`)
  assert.equal(await evaluate(`document.activeElement.dataset.action`), 'download')
  await evaluate('overlayQa.retryImage()')
  await click('.image-lightbox [data-action=retry]')
  await waitFor(`document.querySelector('.image-lightbox-canvas img')`)
  await evaluate('overlayQa.reopenImage()')
  await new Promise(resolve => setTimeout(resolve, 240))
  assert.equal(await evaluate(`document.querySelector('.image-lightbox').hidden`), false)
  assert.equal(await evaluate(`Boolean(document.querySelector('.image-lightbox-canvas img'))`), true)
  // A hidden QA window has no OS keyboard modality. Force only this pseudo-state
  // to inspect the real Chromium focus-ring paint; focus traversal is tested above.
  window.webContents.debugger.attach('1.3')
  await window.webContents.debugger.sendCommand('DOM.enable')
  await window.webContents.debugger.sendCommand('CSS.enable')
  const { root: documentNode } = await window.webContents.debugger.sendCommand('DOM.getDocument')
  const { nodeId: zoomNodeId } = await window.webContents.debugger.sendCommand('DOM.querySelector', { nodeId: documentNode.nodeId, selector: '.image-lightbox [data-action=zoom-in]' })
  await window.webContents.debugger.sendCommand('CSS.forcePseudoState', { nodeId: zoomNodeId, forcedPseudoClasses: ['focus-visible'] })
  const imageControls = []
  for (const theme of ['light', 'dark']) {
    await evaluate(`document.documentElement.dataset.theme = '${theme}'; document.querySelector('.image-lightbox [data-action=reset]').focus()`)
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' })
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' })
    await waitFor(`document.activeElement.dataset.action === 'zoom-in'`)
    await evaluate(`Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => undefined)))`)
    const controls = await evaluate(`Array.from(document.querySelectorAll('.image-lightbox-zoom button')).map(button => { const rect=button.getBoundingClientRect(); const style=getComputedStyle(button); return {action:button.dataset.action,color:style.color,background:style.backgroundColor,left:rect.left,top:rect.top,right:rect.right,bottom:rect.bottom,width:innerWidth,height:innerHeight,outline:style.outlineStyle,outlineWidth:style.outlineWidth,focused:button===document.activeElement}; })`)
    for (const control of controls) {
      const foreground = luminance(control.color), background = luminance(control.background)
      control.contrast = (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05)
      assert.ok(control.contrast >= 4.5, JSON.stringify({ theme, ...control }))
      assert.ok(control.left >= 5 && control.top >= 5 && control.right + 5 <= control.width && control.bottom + 5 <= control.height, JSON.stringify({ theme, ...control }))
      if (control.focused) assert.equal(control.outline, 'solid')
    }
    imageControls.push({ theme, controls })
    await capture(`image-controls-${theme}`)
  }
  await capture('image-preview-reopened-dark')
  checks.push('Light and dark zoom controls exceed 4.5:1 text contrast; keyboard focus rings and button bounds stay inside the viewport')
  checks.push('Non-image previews show retry; retry succeeds; focus stays inside viewer; reopening cancels stale close cleanup')
  await evaluate('overlayQa.closeImage()')
  await waitFor(`document.querySelector('.image-lightbox').hidden`)
  assert.equal(await evaluate(`document.querySelector('#app').inert`), false)
  assert.equal(await evaluate('document.activeElement.id'), 'open-image')
  await click('#open-image')
  await evaluate('overlayQa.disposeImage()')
  assert.equal(await evaluate(`document.querySelector('#app').inert`), false)
  checks.push('Closing and disposing restore background interactivity and the invoking control focus')
  await writeFile(resolve(output, 'report.json'), JSON.stringify({ ok: true, checks, dimensions, imageControls }, null, 2))
  console.log(JSON.stringify({ ok: true, checks, output }, null, 2))
  app.exit(0)
} catch (error) {
  await capture('failure')
  await writeFile(resolve(output, 'failure.json'), JSON.stringify({ error: String(error.stack || error), html: await evaluate('document.body.innerHTML') }, null, 2))
  console.error(error)
  app.exit(1)
}
}).catch(error => { console.error(error); app.exit(1) })
