import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'
import { repositoryRoot, workspaceSourceAliases } from './workspace-packages.mjs'

const output = resolve(repositoryRoot, 'apps/desktop/generated/terminal-detail-fade-ui-qa')
if (!process.versions.electron) {
  const { build } = await import('esbuild')
  await mkdir(output, { recursive: true })
  await build({ entryPoints: [resolve(repositoryRoot, 'scripts/fixtures/terminal-detail-fade.ts')], bundle: true, platform: 'browser', format: 'iife',
    outfile: resolve(output, 'qa.js'), logLevel: 'warning', alias: Object.fromEntries(workspaceSourceAliases().map(entry => [entry.find, entry.replacement])) })
  await writeFile(resolve(output, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><title>FluxAgent 终端详情渐隐验收</title><link rel="stylesheet" href="qa.css"></head><body><div id="app"></div><script src="qa.js"></script></body></html>')
  const profile = await mkdtemp(join(tmpdir(), 'fluxagent-terminal-detail-qa-'))
  try {
    const require = createRequire(resolve(repositoryRoot, 'package.json'))
    const env = { ...process.env, FLUXAGENT_TERMINAL_DETAIL_QA_PROFILE: profile }
    delete env.ELECTRON_RUN_AS_NODE
    const result = spawnSync(require('electron'), [fileURLToPath(import.meta.url)], { cwd: repositoryRoot, env, stdio: 'inherit', timeout: 60_000 })
    if (result.error) throw result.error
    process.exitCode = result.status ?? 1
  } finally {
    await rm(profile, { recursive: true, force: true })
  }
} else {
  const { app, BrowserWindow } = await import('electron')
  if (!process.env.FLUXAGENT_TERMINAL_DETAIL_QA_PROFILE) throw new Error('Run this QA with Node so it uses an isolated temporary profile')
  app.setPath('userData', process.env.FLUXAGENT_TERMINAL_DETAIL_QA_PROFILE)
  app.whenReady().then(async () => {
    const window = new BrowserWindow({ width: 1440, height: 900, show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } })
    const evaluate = expression => window.webContents.executeJavaScript(expression, true)
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
    const checks = [], snapshots = [], errors = []
    window.webContents.on('console-message', event => { if (event.level === 'error' && !event.message.includes('Electron Security Warning')) errors.push(event.message) })
    const metrics = () => evaluate(`(()=>{
      const b=document.querySelector('.execution-terminal-body')||document.querySelector('.tool-command-panel'),r=b.getBoundingClientRect(),s=getComputedStyle(b),host=document.querySelector('#terminal-detail-fixture');
      const shell=b.closest('.execution-disclosure-content')?.getBoundingClientRect(),clip=b.closest('.execution-disclosure-clip')?.getBoundingClientRect();
      const descendants=[...b.querySelectorAll('*')];
      return {top:b.scrollTop,height:b.clientHeight,rectHeight:r.height,scrollHeight:b.scrollHeight,bottom:b.scrollHeight-b.clientHeight-b.scrollTop,
        overflow:b.classList.contains('has-overflow'),up:b.classList.contains('can-scroll-up'),down:b.classList.contains('can-scroll-down'),mask:s.maskImage,
        horizontal:b.scrollWidth-b.clientWidth,pageHorizontal:document.documentElement.scrollWidth-innerWidth,
        hostHorizontal:host.scrollWidth-host.clientWidth,rect:r.toJSON(),panels:host.querySelectorAll('.execution-terminal-body').length||host.querySelectorAll('.tool-command-panel').length,
        commandPanels:host.querySelectorAll('.tool-command-panel').length,stage:Boolean(b.classList.contains('execution-terminal-body')),
        shellHeight:shell?.height??null,clipHeight:clip?.height??null,
        bodyVisibleHeight:Math.max(0,Math.min(r.bottom,shell?.bottom??r.bottom,clip?.bottom??r.bottom,innerHeight)-Math.max(r.top,shell?.top??r.top,clip?.top??r.top,0)),
        nestedScrollers:descendants.filter(e=>{const s=getComputedStyle(e);return /(auto|scroll)/.test(s.overflowY)&&e.scrollHeight>e.clientHeight+1}).length,
        pre:[...b.querySelectorAll('pre')].map(e=>({overflow:getComputedStyle(e).overflowY,maxHeight:getComputedStyle(e).maxHeight})),
        command:b.querySelector('.tool-command-source')?.textContent,stdout:b.textContent.includes('标准输出末尾标记'),stderr:b.textContent.includes('错误输出末尾标记')};
    })()`)
    const verifyGeometry = value => {
      assert.ok(Math.abs(value.rectHeight - 250) <= 0.5, `terminal detail height must remain 250px: ${JSON.stringify(value)}`)
      assert.equal(value.panels, 1)
      assert.equal(value.nestedScrollers, 0, 'the command panel must be the only vertical scroll container')
      if (value.stage) {
        assert.ok(value.shellHeight >= 249.5 && value.clipHeight >= 249.5, `the expanded shell must show the full terminal body: ${JSON.stringify(value)}`)
        assert.ok(Math.abs(value.bodyVisibleHeight - value.rectHeight) <= 0.5, `the fixed terminal body must not remain clipped by its opening animation: ${JSON.stringify(value)}`)
      }
      assert.ok(value.pre.length >= 2)
      assert.ok(value.pre.every(pre => pre.overflow === 'visible' && pre.maxHeight === 'none'), JSON.stringify(value.pre))
      assert.ok(value.horizontal <= 1 && value.pageHorizontal <= 1 && value.hostHorizontal <= 1, JSON.stringify(value))
    }
    const wait = async (test, label) => {
      for (let i = 0; i < 80; i++) { const value = await metrics(); if (test(value)) return value; await pause(20) }
      throw new Error(`${label}: ${JSON.stringify(await metrics())}`)
    }
    const scroll = async position => {
      await evaluate(`(()=>{const b=document.querySelector('.execution-terminal-body')||document.querySelector('.tool-command-panel');b.scrollTop=${position === 'top' ? '0' : position === 'bottom' ? 'b.scrollHeight' : '(b.scrollHeight-b.clientHeight)/2'};b.dispatchEvent(new Event('scroll'));})()`)
      const value = await wait(m => m.overflow && m.up === (position !== 'top') && m.down === (position !== 'bottom')
        && (!m.stage || (m.shellHeight >= 249.5 && m.clipHeight >= 249.5 && Math.abs(m.bodyVisibleHeight - m.rectHeight) <= 0.5)), `scroll ${position}`)
      verifyGeometry(value)
      assert.ok(value.scrollHeight > value.height + 1)
      assert.ok(value.mask.includes('linear-gradient'))
      return value
    }
    const shot = async name => {
      await pause(280)
      verifyGeometry(await metrics())
      await writeFile(resolve(output, `${name}.png`), (await window.webContents.capturePage()).toPNG())
      const crop = await evaluate(`(()=>{const r=(document.querySelector('.execution-terminal-body')||document.querySelector('.tool-command-panel')).getBoundingClientRect();return{x:Math.max(0,Math.floor(r.x)-6),y:Math.max(0,Math.floor(r.y)-6),width:Math.min(innerWidth-Math.max(0,Math.floor(r.x)-6),Math.ceil(r.width)+12),height:Math.min(innerHeight-Math.max(0,Math.floor(r.y)-6),Math.ceil(r.height)+12)}})()`)
      await writeFile(resolve(output, `${name}-detail.png`), (await window.webContents.capturePage(crop)).toPNG())
    }
    try {
      await window.loadFile(resolve(output, 'index.html'))
      await wait(m => m.overflow && m.height > 0, 'long terminal detail mounts')
      for (const theme of ['light', 'dark']) {
        await evaluate(`terminalDetailFadeQa.theme('${theme}')`)
        const masks = []
        for (const position of ['top', 'middle', 'bottom']) {
          const value = await scroll(position)
          assert.ok(value.command.includes('--report reports/terminal-detail-validation.json') && value.stdout && value.stderr, 'the full command, stdout and stderr remain in the same detail panel')
          masks.push(value.mask)
          snapshots.push({ theme, position, width: 1440, ...value })
          await shot(`terminal-${theme}-${position}-1440`)
        }
        assert.equal(new Set(masks).size, 3, 'computed masks must differ at the top, middle and bottom')
      }
      checks.push('the 250px command panel is the only scroll container; command, stdout and stderr remain complete; top/middle/bottom masks and edge flags match in light and dark themes')
      await evaluate(`terminalDetailFadeQa.scene('short')`)
      const short = await wait(m => m.height > 0 && !m.overflow && !m.up && !m.down, 'short terminal content has no overflow')
      verifyGeometry(short)
      assert.equal(short.mask, 'none')
      assert.ok(short.scrollHeight <= short.height + 1)
      snapshots.push({ scene: 'short', ...short })
      await shot('terminal-short-dark')
      checks.push('short command output retains the same fixed height without an edge mask or nested scrollbar')
      await evaluate(`terminalDetailFadeQa.scene('long')`)
      await wait(m => m.overflow, 'long content refreshes overflow')
      await scroll('bottom')
      await evaluate(`terminalDetailFadeQa.append()`)
      const followed = await wait(m => m.bottom <= 2 && m.up && !m.down, 'stream appends follow the bottom')
      verifyGeometry(followed)
      snapshots.push({ scene: 'stream-follow', ...followed })
      const browsing = await scroll('middle')
      await evaluate(`terminalDetailFadeQa.append()`)
      const preserved = await wait(m => m.up && m.down && Math.abs(m.top - browsing.top) <= 2, 'stream appends preserve manual reading position')
      verifyGeometry(preserved)
      snapshots.push({ scene: 'manual-scroll-preserved', beforeTop: browsing.top, ...preserved })
      await shot('terminal-stream-manual-dark')
      checks.push('stream result replacement follows the bottom and preserves a manually selected middle position using the production restoreToolResultViewState path')
      window.setContentSize(720, 800)
      await pause(120)
      const narrow = await scroll('middle')
      snapshots.push({ scene: 'narrow', width: 720, ...narrow })
      await shot('terminal-dark-middle-720')
      checks.push('the 720px window keeps a 250px detail panel and wraps long command/output lines without horizontal overflow')
      window.setContentSize(1440, 900)
      await evaluate(`terminalDetailFadeQa.stage()`)
      await wait(m => m.stage && m.overflow, 'the production execution stage opens long command details')
      const stageMasks = []
      for (const position of ['top', 'middle', 'bottom']) {
        const value = await scroll(position)
        assert.equal(value.stage, true)
        assert.equal(value.commandPanels, 1)
        stageMasks.push(value.mask)
        snapshots.push({ scene: 'execution-stage', position, width: 1440, ...value })
        await shot(`terminal-stage-dark-${position}-1440`)
      }
      assert.equal(new Set(stageMasks).size, 3)
      await evaluate(`terminalDetailFadeQa.append()`)
      const stageFollowed = await wait(m => m.bottom <= 2 && m.up && !m.down, 'production stage follows appended output at the end')
      verifyGeometry(stageFollowed)
      const stageBrowsing = await scroll('middle')
      await evaluate(`terminalDetailFadeQa.append()`)
      const stagePreserved = await wait(m => m.up && m.down && Math.abs(m.top - stageBrowsing.top) <= 2, 'production stage preserves the selected reading position')
      verifyGeometry(stagePreserved)
      snapshots.push({ scene: 'execution-stage-stream-follow', ...stageFollowed }, { scene: 'execution-stage-manual-scroll-preserved', beforeTop: stageBrowsing.top, ...stagePreserved })
      await evaluate(`terminalDetailFadeQa.stage(2)`)
      await wait(m => m.stage && m.commandPanels === 2 && m.overflow, 'a grouped command stage mounts two result panels')
      const grouped = await scroll('middle')
      snapshots.push({ scene: 'execution-stage-grouped', width: 1440, ...grouped })
      await shot('terminal-stage-grouped-dark-middle-1440')
      window.setContentSize(720, 800)
      await pause(120)
      const narrowStage = await scroll('middle')
      snapshots.push({ scene: 'execution-stage-grouped-narrow', width: 720, ...narrowStage })
      await shot('terminal-stage-grouped-dark-middle-720')
      checks.push('the production task execution renderer keeps single and grouped command stages at 250px with one outer scroll container, three edge masks, preserved streaming position and no nested scrolling at wide/narrow sizes')
      await evaluate(`terminalDetailFadeQa.clear()`)
      assert.equal(await evaluate(`document.querySelectorAll('.tool-command-panel').length`), 0)
      assert.deepEqual(errors, [])
      const report = { ok: true, checks, snapshots, consoleErrors: errors, output,
        note: 'Actual source tool-result renderer and Electron screenshots in an isolated temporary profile; installed-app and real-model checks are separate.' }
      await writeFile(resolve(output, 'report.json'), JSON.stringify(report, null, 2))
      await Promise.all(['failure.json', 'failure.png'].map(name => rm(resolve(output, name), { force: true })))
      console.log(JSON.stringify({ ok: true, checks, output }, null, 2))
      app.exit(0)
    } catch (error) {
      await writeFile(resolve(output, 'failure.png'), (await window.webContents.capturePage()).toPNG()).catch(() => {})
      const report = { ok: false, error: String(error.stack || error), checks, snapshots, consoleErrors: errors, output }
      await writeFile(resolve(output, 'failure.json'), JSON.stringify(report, null, 2))
      console.error(JSON.stringify(report, null, 2))
      app.exit(1)
    }
  }).catch(error => { console.error(error); app.exit(1) })
}
