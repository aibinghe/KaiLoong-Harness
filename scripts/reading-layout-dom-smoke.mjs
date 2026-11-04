import { build } from 'esbuild'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { repositoryRoot, workspaceSourceAliases } from './workspace-packages.mjs'

const evidence = join(repositoryRoot, 'apps/desktop/generated/reading-layout-review')
await mkdir(evidence, { recursive: true })
const root = await mkdtemp(join(tmpdir(), 'fluxagent-reading-dom-'))
const require = createRequire(import.meta.url)
const packaged = process.argv.includes('--packaged')
const packagedAssets = join(repositoryRoot, 'release/mac-arm64/FluxAgent.app/Contents/Resources/renderer/assets')
const afterStyles = packaged
  ? join(packagedAssets, (await readdir(packagedAssets)).find(name => /^index-.*\.css$/.test(name)))
  : join(repositoryRoot, 'apps/desktop/renderer/styles.css')
const evidencePrefix = packaged ? 'packaged-' : ''
try {
  const bundle = await build({ entryPoints: [join(repositoryRoot, 'scripts/fixtures/reading-layout-dom.ts')],
    bundle: true, format: 'iife', globalName: 'readingFixture', platform: 'browser', write: false, outfile: join(root, 'fixture.js'),
    alias: Object.fromEntries(workspaceSourceAliases().map(entry => [entry.find, entry.replacement])) })
  const fixture = join(root, 'fixture.js')
  await writeFile(fixture, bundle.outputFiles.find(file => file.path.endsWith('.js')).text)
  await writeFile(join(root, 'execution.css'), bundle.outputFiles.filter(file => file.path.endsWith('.css')).map(file => file.text).join('\n'))
  const entry = join(root, 'main.cjs')
  await writeFile(entry, `
const { app, BrowserWindow } = require('electron')
const { readFileSync, writeFileSync } = require('node:fs')
app.setPath('userData', ${JSON.stringify(join(root, 'profile'))})
app.commandLine.appendSwitch('disable-gpu')
app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, width: 1440, height: 1000, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } })
  await window.loadURL('data:text/html,<meta charset="utf-8"><body></body>')
  await window.webContents.executeJavaScript(readFileSync(${JSON.stringify(fixture)}, 'utf8'))
  await window.webContents.insertCSS(readFileSync(${JSON.stringify(join(root, 'execution.css'))}, 'utf8'))
  const checks = await window.webContents.executeJavaScript('readingFixture.runReadingContentChecks()')
  const results = []
  for (const [version, theme, width, sample] of [
    ['before', 'dark', 1440, 'dense'], ['after', 'dark', 1440, 'dense'],
    ['after', 'dark', 1440, 'structured'], ['after', 'light', 1440, 'structured'],
    ['after', 'dark', 960, 'structured']
  ]) {
    window.setSize(width, 1000)
    await window.webContents.executeJavaScript("document.documentElement.dataset.theme = '" + theme + "'; readingFixture.createReadingReview('" + sample + "')")
    const css = await window.webContents.insertCSS(readFileSync(version === 'before' ? ${JSON.stringify(join(evidence, 'before.css'))} : ${JSON.stringify(afterStyles)}, 'utf8'))
    const stable = await window.webContents.insertCSS('.desktop-shell {opacity:1;animation:none;transition:none;} .linear-flow-entering {animation:none!important;}')
    const metrics = await window.webContents.executeJavaScript(\`(async () => {
      await new Promise(resolve => setTimeout(resolve, 450))
      const host = document.querySelector('.transcript'), final = document.querySelector('[data-task-flow-node-id="final"][data-final-delivery="true"]')
      host.scrollTop = final.offsetTop - host.offsetTop
      const composer = document.querySelector('.composer-stack'), content = final.querySelector('.message-content'), heading = content.querySelector('h3')
      const transcriptBox = host.getBoundingClientRect(), composerBox = composer.getBoundingClientRect()
      const code = content.querySelector('p code') || content.querySelector('li code')
      const table = content.querySelector('table'), plaintext = content.querySelector('.code-block-plaintext')
      return { width:innerWidth, scrollWidth:document.documentElement.scrollWidth,
        rail:transcriptBox.width, composer:composerBox.width,
        leftDifference:Math.abs(transcriptBox.left + parseFloat(getComputedStyle(host).paddingLeft) - composerBox.left),
        headingSize:getComputedStyle(heading).fontSize, headingMargin:getComputedStyle(heading).marginTop,
        bodySize:getComputedStyle(content).fontSize, proseCodeBackground:getComputedStyle(code).backgroundColor,
        sidebarBackground:getComputedStyle(document.querySelector('.sidebar')).backgroundColor,
        finalText:content.textContent, tableContained:!table || table.closest('.markdown-table').getBoundingClientRect().right <= transcriptBox.right,
        plaintextContained:!plaintext || plaintext.getBoundingClientRect().right <= transcriptBox.right,
        plaintextBorder:plaintext ? getComputedStyle(plaintext).borderTopWidth : null,
        plaintextBorderStyle:plaintext ? getComputedStyle(plaintext).borderTopStyle : null }
    })()\`)
    if (version === 'after' && (metrics.scrollWidth > metrics.width || metrics.rail > 760 || (width === 1440 && metrics.rail !== 760) || metrics.leftDifference > 1 || metrics.headingSize !== '15px' || metrics.proseCodeBackground !== 'rgba(0, 0, 0, 0)' || !metrics.tableContained || !metrics.plaintextContained || (metrics.plaintextBorder !== null && (metrics.plaintextBorder !== '1px' || metrics.plaintextBorderStyle !== 'solid')))) throw Error('Reading layout failed: ' + JSON.stringify(metrics))
    results.push({version, theme, sample, ...metrics})
    writeFileSync(${JSON.stringify(evidence)} + '/' + ${JSON.stringify(evidencePrefix)} + version + '-' + sample + '-' + theme + '-' + width + '.png', (await window.webContents.capturePage()).toPNG())
    await window.webContents.removeInsertedCSS(stable)
    await window.webContents.removeInsertedCSS(css)
  }
  if (results[0].finalText !== results[1].finalText) throw Error('Same-content comparison changed answer text')
  const welcomeResults = []
  for (const [width, height] of [[1440, 1000], [960, 560]]) {
    window.setSize(width, height)
    await window.webContents.executeJavaScript("readingFixture.createWelcomeReview(); document.documentElement.dataset.theme = 'dark'")
    const css = await window.webContents.insertCSS(readFileSync(${JSON.stringify(afterStyles)}, 'utf8'))
    const stable = await window.webContents.insertCSS('.desktop-shell {opacity:1;animation:none;transition:none;}')
    const metrics = await window.webContents.executeJavaScript(\`(async () => {
      await new Promise(resolve => setTimeout(resolve, 450))
      const main = document.querySelector('.main-scroll'), card = document.querySelector('.composer-card'), brand = document.querySelector('.welcome-block')
      const mainBox = main.getBoundingClientRect(), cardBox = card.getBoundingClientRect(), brandBox = brand.getBoundingClientRect()
      const center = box => (box.top + box.bottom) / 2
      brand.style.display = 'none'
      const withoutBrand = card.getBoundingClientRect()
      brand.style.removeProperty('display')
      main.hidden = true
      const hiddenDisplay = getComputedStyle(main).display
      main.hidden = false
      return {width:innerWidth, height:innerHeight, centeredDifference:Math.abs(center(mainBox) - center(cardBox)), brandInfluence:Math.abs(cardBox.top - withoutBrand.top), brandGap:cardBox.top - brandBox.bottom, brandTop:brandBox.top - mainBox.top, scrollWidth:document.documentElement.scrollWidth, hiddenDisplay}
    })()\`)
    if (metrics.centeredDifference > 1 || metrics.brandInfluence > 1 || metrics.brandGap < 0 || metrics.brandTop < 0 || metrics.scrollWidth > metrics.width || metrics.hiddenDisplay !== 'none') throw Error('Welcome composer alignment failed: ' + JSON.stringify(metrics))
    welcomeResults.push(metrics)
    writeFileSync(${JSON.stringify(evidence)} + '/' + ${JSON.stringify(evidencePrefix)} + 'welcome-' + width + '-' + height + '.png', (await window.webContents.capturePage()).toPNG())
    await window.webContents.removeInsertedCSS(stable)
    await window.webContents.removeInsertedCSS(css)
  }
  writeFileSync(${JSON.stringify(join(evidence, packaged ? 'packaged-dom.json' : 'source-dom.json'))}, JSON.stringify({checks, results, welcomeResults}, null, 2))
  console.log(JSON.stringify({checks, results:results.map(({finalText,...result})=>result), welcomeResults}))
  window.destroy(); app.quit()
}).catch(error => { console.error(error.stack); app.exit(1) })
`)
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const result = await promisify(execFile)(require('electron'), [entry], { env, timeout: 45_000, maxBuffer: 2 * 1024 * 1024 })
  process.stdout.write(result.stdout)
} finally {
  await rm(root, {recursive:true, force:true})
}
