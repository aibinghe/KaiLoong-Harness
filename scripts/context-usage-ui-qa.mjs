/* eslint-disable no-await-in-loop -- UI state and screenshot verification are intentionally sequential. */
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { repositoryRoot, workspaceSourceAliases } from './workspace-packages.mjs'

const output = resolve(repositoryRoot, 'apps/desktop/generated/context-usage-ui-qa')
if (!process.versions.electron) {
  const { build } = await import('esbuild')
  const { spawnSync } = await import('node:child_process')
  await mkdir(output, { recursive: true })
  const options = { bundle: true, platform: 'browser', format: 'iife', loader: { '.woff': 'file', '.webp': 'dataurl', '.png': 'dataurl' }, logLevel: 'warning', alias: Object.fromEntries(workspaceSourceAliases().map(entry => [entry.find, entry.replacement])) }
  await build({ ...options, entryPoints: [resolve(repositoryRoot, 'scripts/context-usage-ui-qa.ts')], outfile: resolve(output, 'qa.js') })
  await build({ ...options, stdin: {
    contents: `import {setLocalePreference} from '@fluxagent/i18n'; import {createContextUsagePopover} from '${resolve(repositoryRoot, 'apps/desktop/renderer/contextUsagePopover.ts')}'; setLocalePreference('zh-CN'); const host=document.querySelector('#app'); const anchor=document.createElement('button'); anchor.id='standalone-context'; anchor.className='composer-context'; anchor.innerHTML='<span class="composer-context-ring"></span>'; anchor.style.cssText='position:fixed;bottom:30px;right:180px'; host.append(anchor); const card=createContextUsagePopover(host,anchor,{compact:async()=>{},onError:()=>{}}); card.update({context:{usage:{input:160000,output:8000,total:168000,cached:80000,source:'provider'},contextWindow:1000000,segments:[],compaction:null},runtime:{status:'ready'},conversation:{id:'standalone',turns:[{}]}}); anchor.click();`,
    resolveDir: repositoryRoot, loader: 'ts',
  }, outfile: resolve(output, 'standalone.js') })
  for (const [name, title] of [['qa', 'FluxAgent 上下文悬浮卡验收'], ['standalone', 'FluxAgent 上下文独立挂载验收']]) {
    await writeFile(resolve(output, `${name}.html`), `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title><link rel="stylesheet" href="${name}.css"></head><body><div id="app"></div><script src="${name}.js"></script></body></html>`)
  }
  const require = createRequire(import.meta.url)
  const child = spawnSync(require('electron'), [fileURLToPath(import.meta.url)], { cwd: repositoryRoot, stdio: 'inherit', timeout: 90_000 })
  if (child.error) throw child.error
  process.exit(child.status ?? 1)
}

const { app, BrowserWindow } = await import('electron')
app.setPath('userData', resolve(output, `profile-${process.pid}`))
app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 1100, height: 800, show: false, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } })
  const evaluate = expression => window.webContents.executeJavaScript(expression, true)
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`)
  const pointer = (selector, type) => evaluate(`document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new PointerEvent(${JSON.stringify(type)}, {bubbles:${type === 'pointerdown'},pointerType:'mouse'}))`)
  const waitFor = async expression => {
    for (let attempt = 0; attempt < 120; attempt++) {
      if (await evaluate(`Boolean(${expression})`)) return
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    throw new Error('Timed out: ' + expression)
  }
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
  const capture = async name => {
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    await writeFile(resolve(output, `${name}.png`), (await window.webContents.capturePage()).toPNG())
  }
  const checks = [], dimensions = [], stateDimensions = [], consoleErrors = []
  const luminance = color => {
    const components = color.match(/[\d.]+/g).slice(0, 3).map(Number).map(value => value / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
    return components[0] * .2126 + components[1] * .7152 + components[2] * .0722
  }
  window.webContents.on('console-message', event => { if (event.level === 'error' && !event.message.includes('Electron Security Warning')) consoleErrors.push(event.message) })
  const shown = `!document.querySelector('.context-usage-popover').hidden`
  const hidden = `document.querySelector('.context-usage-popover').hidden`
  try {
    await window.loadFile(resolve(output, 'qa.html'))
    assert.equal(await evaluate(hidden), true)
    assert.equal(await evaluate(`document.querySelector('#composer-context').hasAttribute('data-tooltip')`), false)
    assert.equal(await evaluate(`document.querySelector('.context-usage-popover').getAttribute('role')`), 'dialog')
    assert.equal(await evaluate(`Boolean(document.querySelector('.context-usage-compact svg'))`), true)
    await pointer('#composer-context', 'pointerenter')
    await waitFor(shown)
    assert.equal(await evaluate(`document.querySelector('[data-context-percent]').textContent`), '16.8%')
    assert.equal(await evaluate(`document.querySelector('[data-context-count="input"]').textContent`), '160K')
    assert.equal(await evaluate(`document.querySelector('[data-context-share="remaining"]').textContent`), '83.2%')
    const initialSize = await evaluate(`(() => { const card=document.querySelector('.context-usage-popover'),r=card.getBoundingClientRect(),description=card.querySelector('.context-usage-description'); return {width:r.width,height:r.height,percentFont:getComputedStyle(card.querySelector('[data-context-percent]')).fontSize,visibleDescription:Boolean(description && description.getBoundingClientRect().height>0)} })()`)
    assert.equal(initialSize.width, 280)
    assert.ok(initialSize.height <= 250, JSON.stringify(initialSize))
    assert.equal(initialSize.percentFont, '20px')
    assert.equal(initialSize.visibleDescription, false)
    stateDimensions.push({state:'idle',...initialSize})
    const segmentWidths = await evaluate(`Array.from(document.querySelectorAll('[data-context-part]')).map(e=>parseFloat(e.style.width))`)
    assert.deepEqual(segmentWidths, [16, .8, 0])
    assert.match(await evaluate(`document.querySelector('[data-context-cache]').textContent`), /80K.*已包含在输入/)
    await pointer('#composer-context', 'pointerleave')
    await pause(80)
    await pointer('.context-usage-popover', 'pointerenter')
    await pause(240)
    assert.equal(await evaluate(shown), true)
    await pointer('.context-usage-popover', 'pointerleave')
    await waitFor(hidden)
    checks.push('Hover opens the real card; crossing the anchor gap into it keeps it open; leaving dismisses it. Cache hits are not counted twice.')

    await click('#composer-context')
    await pointer('#composer-context', 'pointerleave')
    await pause(240)
    assert.equal(await evaluate(shown), true)
    await click('#composer-context')
    assert.equal(await evaluate(hidden), true)
    await click('#composer-context')
    await pointer('#context-qa-outside', 'pointerdown')
    assert.equal(await evaluate(hidden), true)
    checks.push('Click pins the card, a second click unpins and closes it, and outside pointer-down dismisses it.')

    await evaluate(`document.querySelector('#composer-context').focus(); document.querySelector('#composer-context').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}))`)
    assert.equal(await evaluate(`document.activeElement.className`), 'context-usage-close')
    await evaluate(`document.querySelector('.context-usage-compact').focus(); contextQa.update({context:{usage:{input:161000,output:9000,total:170000,cached:80000,source:'provider'}}})`)
    assert.equal(await evaluate(`document.activeElement.classList.contains('context-usage-compact')`), true)
    assert.equal(await evaluate(`document.querySelector('[data-context-percent]').textContent`), '17%')
    await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))`)
    assert.equal(await evaluate(hidden), true)
    assert.equal(await evaluate(`document.activeElement.id`), 'composer-context')
    await pause(180)
    assert.equal(await evaluate(hidden), true)
    await evaluate(`document.querySelector('#context-qa-outside').focus(); document.querySelector('#composer-context').focus(); document.querySelector('#context-qa-outside').focus()`)
    assert.equal(await evaluate(hidden), true)
    checks.push('ArrowDown enters the card; live usage updates preserve focus; Escape closes and restores focus without reopening; moving focus outside closes it.')

    await evaluate(`contextQa.reset(); document.querySelector('#composer-context').click(); document.querySelector('.context-usage-compact').focus()`)
    await click('.context-usage-compact')
    assert.equal(await evaluate(`document.querySelector('.context-usage-compact').disabled`), true)
    assert.equal(await evaluate(`document.activeElement.classList.contains('context-usage-close')`), true)
    await click('.context-usage-compact')
    assert.equal(await evaluate(`contextQa.calls()`), 1)
    await evaluate(`contextQa.update({context:{compaction:{phase:'summarizing',progress:34,detail:'正在整理早期对话'}}})`)
    assert.match(await evaluate(`document.querySelector('.context-usage-status').textContent`), /34%/)
    await evaluate(`contextQa.success()`)
    await waitFor(`!document.querySelector('.context-usage-compact').disabled`)
    assert.equal(await evaluate(`document.querySelector('[data-context-percent]').textContent`), '5%')
    await click('.context-usage-compact')
    await evaluate(`contextQa.fail()`)
    await waitFor(`contextQa.errors().length===1 && !document.querySelector('.context-usage-compact').disabled`)
    await click('.context-usage-compact')
    assert.equal(await evaluate(`contextQa.calls()`), 3)
    await evaluate(`contextQa.success()`)
    await waitFor(`!document.querySelector('.context-usage-compact').disabled`)
    checks.push('Compaction is guarded against duplicate requests, keeps focus inside the card when disabling the action, shows progress, refreshes usage, and allows retry after failure.')

    for (const [name, patch] of [
      ['running', `{runtime:{status:'running'}}`],
      ['empty', `{runtime:{status:'ready'},conversation:{turns:[]}}`],
      ['compacting', `{conversation:{turns:[{}]},context:{compaction:{phase:'committing',progress:90}}}`],
    ]) {
      await evaluate(`contextQa.reset(); contextQa.update(${patch})`)
      assert.equal(await evaluate(`document.querySelector('.context-usage-compact').disabled`), true, name)
      if (name !== 'compacting') {
        const size = await evaluate(`(() => {const card=document.querySelector('.context-usage-popover'),r=card.getBoundingClientRect(),action=card.querySelector('.context-usage-compact');return {width:r.width,height:r.height,statusHidden:card.querySelector('.context-usage-status').hidden,actionTitle:action.title}})()`)
        assert.equal(size.width, 280)
        assert.ok(size.height <= 250, JSON.stringify({name,...size}))
        assert.equal(size.statusHidden, true)
        assert.ok(size.actionTitle.length > 0)
        stateDimensions.push({state:name,...size})
      }
    }
    await evaluate(`contextQa.update({runtime:{status:'ready'},context:{compaction:{phase:'failed',error:'摘要暂时失败'}}})`)
    assert.equal(await evaluate(`document.querySelector('.context-usage-compact').disabled`), false)
    assert.match(await evaluate(`document.querySelector('.context-usage-status').textContent`), /摘要暂时失败/)
    await evaluate(`contextQa.close(); document.querySelector('#composer-context').click(); contextQa.update({conversation:{id:'another'}})`)
    assert.equal(await evaluate(hidden), true)
    checks.push('Running tasks, empty conversations and active compaction disable the action; terminal compaction failure is retryable; switching conversations closes the card.')

    await evaluate(`contextQa.reset(); contextQa.update({context:{usage:{source:'unknown'}}}); document.querySelector('#composer-context').click()`)
    assert.equal(await evaluate(`document.querySelector('[data-context-percent]').textContent`), '—')
    assert.equal(await evaluate(`document.querySelector('.context-usage-meter').hasAttribute('aria-valuenow')`), false)
    assert.ok(await evaluate(`document.querySelector('.context-usage-compact').title.length > 0`))
    await capture('unknown-light')
    await evaluate(`contextQa.update({context:{usage:{total:170000,source:'provider'}}})`)
    assert.equal(await evaluate(`document.querySelector('[data-context-row="other"]').hidden`), false)
    assert.equal(await evaluate(`document.querySelector('[data-context-count="other"]').textContent`), '170K')
    await evaluate(`contextQa.update({context:{usage:{input:1050000,output:50000,total:1100000,cached:500000,source:'provider'}}})`)
    assert.equal(await evaluate(`document.querySelector('[data-context-percent]').textContent`), '110%')
    assert.equal(await evaluate(`document.querySelector('.context-usage-meter').getAttribute('aria-valuenow')`), '100')
    assert.equal(await evaluate(`document.querySelector('[data-context-count="remaining"]').textContent`), '0')
    assert.equal(await evaluate(`document.querySelector('#composer-context').dataset.level`), 'critical')
    await capture('over-capacity-light')
    checks.push('Unknown usage stays unmeasured; total-only usage receives its own truthful category; over-capacity usage remains visible while meter geometry stays bounded.')

    await evaluate(`contextQa.reset(); contextQa.close(); document.querySelector('#context-qa-outside').focus()`)
    for (const theme of ['light', 'dark']) {
      await evaluate(`document.documentElement.dataset.theme='${theme}'`)
      for (const [width, height] of [[1100, 800], [720, 600], [352, 700], [352, 280]]) {
        window.setContentSize(width, height)
        await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
        await evaluate(`contextQa.close(); document.querySelector('#composer-context').focus(); document.querySelector('#composer-context').click()`)
        await waitFor(shown)
        const geometry = await evaluate(`(() => {const card=document.querySelector('.context-usage-popover'),r=card.getBoundingClientRect(),ring=document.querySelector('.composer-context-ring').getBoundingClientRect(),style=getComputedStyle(card),action=getComputedStyle(document.querySelector('.context-usage-compact'));return {width:innerWidth,height:innerHeight,card:r.toJSON(),overflow:card.scrollWidth-card.clientWidth,scroll:card.scrollHeight-card.clientHeight,ring:ring.toJSON(),borderRadius:style.borderRadius,padding:style.padding,foreground:style.color,background:style.backgroundColor,actionForeground:action.color,actionBackground:action.backgroundColor}})()`)
        const actionForeground = luminance(geometry.actionForeground), actionBackground = luminance(geometry.actionBackground)
        geometry.actionContrast = (Math.max(actionForeground, actionBackground) + .05) / (Math.min(actionForeground, actionBackground) + .05)
        assert.ok(geometry.actionContrast >= 4.5, JSON.stringify(geometry))
        assert.ok(geometry.card.x >= 0 && geometry.card.y >= 0 && geometry.card.right <= geometry.width + 1 && geometry.card.bottom <= geometry.height + 1, JSON.stringify(geometry))
        assert.ok(geometry.overflow <= 1, JSON.stringify(geometry))
        assert.equal(geometry.ring.width, 17)
        assert.equal(geometry.ring.height, 17)
        assert.equal(geometry.borderRadius, '18px')
        assert.equal(geometry.card.width, 280)
        assert.ok(geometry.card.height <= 250, JSON.stringify(geometry))
        if (height >= 600) assert.equal(geometry.scroll, 0)
        dimensions.push({theme, ...geometry})
        await capture(`context-${theme}-${width}x${height}`)
        if (height === 280) {
          await evaluate(`document.querySelector('.context-usage-compact').focus()`)
          const action = await evaluate(`document.querySelector('.context-usage-compact').getBoundingClientRect().toJSON()`)
          assert.ok(action.top >= 0 && action.bottom <= height, JSON.stringify(action))
        }
      }
    }
    checks.push('Compact cards stay 280px wide and at most 250px tall in idle, running and empty states; long explanations are hidden from the card and disabled reasons use the action tooltip.')
    checks.push('Light and dark cards fit normal, narrow and short windows; 17px rings remain circular; short windows scroll to the keyboard-focused action; normal cards have no internal overflow.')
    window.setContentSize(1100, 800)
    await evaluate(`document.documentElement.dataset.theme='dark'; contextQa.close(); document.querySelector('#composer-context').click()`)
    const detail = await evaluate(`(() => {const r=document.querySelector('.context-usage-popover').getBoundingClientRect();return {x:Math.max(0,Math.floor(r.x)-16),y:Math.max(0,Math.floor(r.y)-16),width:Math.ceil(r.width)+32,height:Math.ceil(r.height)+32}})()`)
    await writeFile(resolve(output, 'context-detail-dark.png'), (await window.webContents.capturePage(detail)).toPNG())
    await evaluate(`contextQa.dispose()`)
    assert.equal(await evaluate(`document.querySelector('.context-usage-popover')===null`), true)
    await pointer('#composer-context', 'pointerenter')
    await pause(180)
    assert.equal(await evaluate(`document.querySelector('.context-usage-popover')===null`), true)
    checks.push('Disposal removes the card and its listeners.')

    await window.loadFile(resolve(output, 'standalone.html'))
    await waitFor(shown)
    const standalone = await evaluate(`(() => {const p=document.querySelector('.context-usage-popover'),s=getComputedStyle(p),r=document.querySelector('.composer-context-ring').getBoundingClientRect(),button=document.querySelector('.context-usage-compact').getBoundingClientRect();return {position:s.position,padding:s.padding,border:s.borderTopWidth,fontSize:s.fontSize,ringWidth:r.width,ringHeight:r.height,buttonHeight:button.height}})()`)
    assert.equal(standalone.position, 'fixed')
    assert.equal(standalone.padding, '12px')
    assert.equal(standalone.border, '1px')
    assert.equal(standalone.ringWidth, 17)
    assert.equal(standalone.ringHeight, 17)
    assert.ok(standalone.buttonHeight >= 28)
    await capture('standalone-light')
    checks.push('Standalone mounting loads component styles and shared controls without importing the workbench stylesheet.')
    assert.deepEqual(consoleErrors, [])
    const report = { ok: true, checks, dimensions, stateDimensions, standalone, output }
    await writeFile(resolve(output, 'report.json'), JSON.stringify(report, null, 2))
    console.log(JSON.stringify(report, null, 2))
    app.exit(0)
  } catch (error) {
    await capture('failure')
    await writeFile(resolve(output, 'failure.json'), JSON.stringify({ error: String(error.stack || error), html: await evaluate('document.body.innerHTML') }, null, 2))
    console.error(error)
    app.exit(1)
  }
}).catch(error => { console.error(error); app.exit(1) })
