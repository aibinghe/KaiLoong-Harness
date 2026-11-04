import assert from 'node:assert/strict'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { repositoryRoot, workspaceSourceAliases } from './workspace-packages.mjs'

const output = resolve(repositoryRoot, 'apps/desktop/generated/reasoning-fade-ui-qa')
if (!process.versions.electron) {
  const { build } = await import('esbuild')
  await mkdir(output, { recursive: true })
  await build({ entryPoints: [resolve(repositoryRoot, 'scripts/fixtures/reasoning-fade.ts')], bundle: true, platform: 'browser', format: 'iife',
    outfile: resolve(output, 'qa.js'), logLevel: 'warning', alias: Object.fromEntries(workspaceSourceAliases().map(entry => [entry.find, entry.replacement])) })
  await writeFile(resolve(output, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><title>FluxAgent 思考区渐隐验收</title><link rel="stylesheet" href="qa.css"></head><body><div id="app"></div><script src="qa.js"></script></body></html>')
  const require = createRequire(resolve(repositoryRoot, 'package.json'))
  const result = spawnSync(require('electron'), [fileURLToPath(import.meta.url)], { cwd: repositoryRoot, env: { ...process.env }, stdio: 'inherit', timeout: 60_000 })
  if (result.error) throw result.error
  process.exit(result.status ?? 1)
} else {
  const { app, BrowserWindow } = await import('electron')
  app.setPath('userData', resolve(output, `profile-${process.pid}`))
  app.whenReady().then(async () => {
    const window = new BrowserWindow({ width: 1440, height: 900, show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } })
    const evaluate = expression => window.webContents.executeJavaScript(expression, true)
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
    const checks = [], snapshots = [], errors = []
    window.webContents.on('console-message', event => { if (event.level === 'error' && !event.message.includes('Electron Security Warning')) errors.push(event.message) })
    const metrics = () => evaluate(`(()=>{const b=document.querySelector('.execution-thought-body'),r=b.getBoundingClientRect(),s=getComputedStyle(b);return{top:b.scrollTop,height:b.clientHeight,scrollHeight:b.scrollHeight,bottom:b.scrollHeight-b.clientHeight-b.scrollTop,overflow:b.classList.contains('has-overflow'),up:b.classList.contains('can-scroll-up'),down:b.classList.contains('can-scroll-down'),mask:s.maskImage,rect:r.toJSON(),horizontal:b.scrollWidth-b.clientWidth,expanded:document.querySelector('.execution-thought-trigger').getAttribute('aria-expanded')}})()`)
    const wait = async (test, label) => {
      for (let i = 0; i < 80; i++) { const value = await metrics(); if (test(value)) return value; await pause(20) }
      throw new Error(`${label}: ${JSON.stringify(await metrics())}`)
    }
    const scroll = async position => {
      await evaluate(`(()=>{const b=document.querySelector('.execution-thought-body');b.scrollTop=${position === 'top' ? '0' : position === 'bottom' ? 'b.scrollHeight' : '(b.scrollHeight-b.clientHeight)/2'}})()`)
      const value = await wait(m => m.overflow && m.up === (position !== 'top') && m.down === (position !== 'bottom'), `scroll ${position}`)
      assert.ok(value.height > 0 && value.scrollHeight > value.height + 1)
      assert.ok(value.mask.includes('linear-gradient'), JSON.stringify(value))
      assert.ok(value.horizontal <= 1, JSON.stringify(value))
      return value
    }
    const shot = async name => {
      await pause(80)
      await writeFile(resolve(output, `${name}.png`), (await window.webContents.capturePage()).toPNG())
      const crop = await evaluate(`(()=>{const r=document.querySelector('.execution-thought').getBoundingClientRect();return{x:Math.max(0,Math.floor(r.x)-6),y:Math.max(0,Math.floor(r.y)-6),width:Math.min(innerWidth-Math.max(0,Math.floor(r.x)-6),Math.ceil(r.width)+12),height:Math.min(innerHeight-Math.max(0,Math.floor(r.y)-6),Math.ceil(r.height)+12)}})()`)
      await writeFile(resolve(output, `${name}-detail.png`), (await window.webContents.capturePage(crop)).toPNG())
    }
    const toggle = async () => { await evaluate(`document.querySelector('.execution-thought-trigger').click()`); await pause(260) }
    try {
      await window.loadFile(resolve(output, 'index.html'))
      await pause(450)
      await toggle()
      await wait(m => m.overflow && m.height > 0, 'long thought open')
      for (const theme of ['light', 'dark']) {
        await evaluate(`reasoningFadeQa.theme('${theme}')`)
        const masks = []
        for (const position of ['top', 'middle', 'bottom']) {
          const value = await scroll(position)
          masks.push(value.mask)
          snapshots.push({ theme, position, width: 1440, ...value })
          await shot(`reasoning-${theme}-${position}-1440`)
        }
        assert.equal(new Set(masks).size, 3, 'computed masks must differ at the top, middle and bottom')
      }
      checks.push('real scroll geometry sets bottom-only fade at the top, both fades in the middle, and top-only fade at the bottom, in light/dark themes')
      await toggle()
      assert.equal((await metrics()).expanded, 'false')
      await evaluate(`reasoningFadeQa.scene('short')`)
      await pause(100)
      await toggle()
      const short = await wait(m => m.height > 0 && !m.overflow && !m.up && !m.down, 'short thought has no scroll edges')
      assert.equal(short.mask, 'none')
      assert.ok(short.scrollHeight <= short.height + 1)
      snapshots.push({ scene: 'short', ...short })
      await shot('reasoning-short-dark')
      await pause(100)
      await evaluate(`reasoningFadeQa.scene('long')`)
      await wait(m => m.overflow, 'content growth refreshes overflow')
      await scroll('bottom')
      await pause(100)
      await evaluate(`reasoningFadeQa.append()`)
      const followed = await wait(m => m.bottom <= 2 && m.up && !m.down, 'stream appends follow the bottom')
      snapshots.push({ scene: 'stream-follow', ...followed })
      const rect = followed.rect
      const point = { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) }
      window.webContents.focus()
      window.webContents.sendInputEvent({ type: 'mouseMove', ...point })
      window.webContents.sendInputEvent({ type: 'mouseWheel', ...point, deltaY: 180, deltaX: 0, canScroll: true })
      await wait(m => m.up && m.down && m.bottom > 40, 'native wheel scrolls within thought')
      // Chromium animates native wheel scrolling. Compare the settled viewport,
      // rather than interpreting the remaining wheel motion as a stream jump.
      await pause(300)
      const browsing = await metrics()
      await pause(100)
      await evaluate(`reasoningFadeQa.append()`)
      await pause(150)
      const preserved = await metrics()
      assert.ok(Math.abs(preserved.top - browsing.top) <= 2, JSON.stringify({ browsing, preserved }))
      assert.ok(preserved.up && preserved.down)
      snapshots.push({ scene: 'manual-scroll-preserved', ...preserved })
      checks.push('collapse/reopen and content replacement recompute masks; short content has no mask; streaming follows the end while native wheel browsing keeps its position')
      window.setContentSize(720, 800)
      await pause(180)
      await evaluate(`reasoningFadeQa.scene('resize')`)
      await wait(m => m.overflow, 'narrow text wraps and overflows')
      const narrow = await scroll('middle')
      snapshots.push({ scene: 'narrow', ...narrow })
      await shot('reasoning-dark-middle-720')
      window.setContentSize(1440, 900)
      const expanded = await wait(m => !m.overflow && !m.up && !m.down, 'widening removes overflow without a content update')
      assert.equal(expanded.mask, 'none')
      snapshots.push({ scene: 'resized-to-fit', ...expanded })
      await shot('reasoning-resized-to-fit-dark')
      checks.push('ResizeObserver clears edge classes and mask when wider layout fits the same content; narrow layout retains readable text without horizontal overflow')
      await evaluate(`reasoningFadeQa.clear()`)
      await pause(80)
      assert.equal(await evaluate(`document.querySelectorAll('.execution-thought').length`), 0)
      assert.deepEqual(errors, [])
      await writeFile(resolve(output, 'report.json'), JSON.stringify({ ok: true, checks, snapshots, consoleErrors: errors,
        note: 'Actual source renderer and native Electron screenshots in an isolated profile; installed-app and real-model checks are separate.' }, null, 2))
      await Promise.all(['failure.json', 'failure.png'].map(name => rm(resolve(output, name), { force: true })))
      console.log(JSON.stringify({ ok: true, checks, output }, null, 2))
      app.exit(0)
    } catch (error) {
      await writeFile(resolve(output, 'failure.png'), (await window.webContents.capturePage()).toPNG()).catch(() => {})
      await writeFile(resolve(output, 'failure.json'), JSON.stringify({ error: String(error.stack || error), checks, snapshots, consoleErrors: errors }, null, 2))
      console.error(error)
      app.exit(1)
    }
  }).catch(error => { console.error(error); app.exit(1) })
}
