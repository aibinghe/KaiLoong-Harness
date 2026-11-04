import { registerVisualizationScheme, installVisualizationProtocol, guardVisualizationNavigation } from '../apps/desktop/visualizationProtocol.mjs'
import { app, BrowserWindow, protocol } from 'electron'
import assert from 'node:assert/strict'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
const output = resolve('apps/desktop/generated/visualization-review')
registerVisualizationScheme(protocol)
app.setPath('userData', resolve(output, 'qa-profile'))
app.whenReady().then(async () => {
installVisualizationProtocol(protocol)
const win = new BrowserWindow({ width: 1080, height: 1100, show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } })
win.webContents.on('will-frame-navigate', guardVisualizationNavigation)
const checks = []
try {
  await win.loadFile(resolve(output, 'index.html'))
  const js = code => win.webContents.executeJavaScript(code)
  assert.equal(await js('document.querySelectorAll(".visualization iframe").length'), 2)
  const frame = win.webContents.mainFrame.frames.find(f => f.url.startsWith('fluxagent-visualization:'))
  assert.ok(frame)
  assert.equal(await frame.executeJavaScript('document.querySelector("#result").textContent'), '12')
  await frame.executeJavaScript('document.querySelector("#hours").value="9";document.querySelector("#hours").dispatchEvent(new Event("input"))')
  assert.equal(await frame.executeJavaScript('document.querySelector("#result").textContent'), '18')
  checks.push('interactive slider changes output: 12 -> 18')
  const exported = new Promise((resolveDownload, reject) => {
    win.webContents.session.once('will-download', (_event,item) => {
      item.setSavePath(resolve(output,'exported.html'))
      item.once('done', (_event,state)=>state==='completed'?resolveDownload():reject(new Error(state)))
    })
  })
  await js('document.querySelectorAll(".visualization-button")[3].click()')
  await exported
  assert.ok((await readFile(resolve(output,'exported.html'),'utf8')).includes('Content-Security-Policy'))
  checks.push('HTML export downloaded with offline CSP')
  assert.equal(await frame.executeJavaScript('typeof window.fluxagent'), 'undefined')
  assert.equal(await frame.executeJavaScript('typeof require'), 'undefined')
  assert.equal(await frame.executeJavaScript('try { parent.document.body; false } catch { true }'), true)
  assert.equal(await frame.executeJavaScript('fetch("https://example.com").then(()=>false,()=>true)'), true)
  checks.push('no desktop bridge, Node, parent access, or fetch')
  await js('document.querySelector(".visualization-button").click()')
  assert.equal(await js('document.querySelector(".visualization-source").hidden'), false)
  await js('document.querySelector(".visualization-button").click()')
  await js('window.visualizationTranscript.scrollTop=140')
  const inline = await js('({height:document.querySelector(".visualization").getBoundingClientRect().height,scroll:window.visualizationTranscript.scrollTop})')
  assert.ok(inline.scroll>0, 'exercise expansion from a scrolled transcript')
  const geometryOfExpanded = `(()=>{
    const panel=document.querySelector(".visualization-panel:modal");
    if(!panel) return null;
    const r=panel.getBoundingClientRect(), p=panel.querySelector(".visualization-preview").getBoundingClientRect();
    const close=panel.querySelectorAll("button")[2], c=close.getBoundingClientRect();
    return {x:r.x,y:r.y,width:r.width,height:r.height,previewHeight:p.height,viewport:{width:innerWidth,height:innerHeight},closeVisible:document.elementFromPoint(c.x+c.width/2,c.y+c.height/2)===close,placeholderHeight:document.querySelector(".visualization").getBoundingClientRect().height,scroll:window.visualizationTranscript.scrollTop}
  })()`
  const expandedGeometry = []
  for (let attempt=0; attempt<3; attempt++) {
    await js('document.querySelectorAll(".visualization-button")[2].click()')
    const geometry = await js(geometryOfExpanded)
    assert.ok(geometry, 'enlarged visualization must be a native top-layer modal')
    assert.equal(geometry.x, 24)
    assert.equal(geometry.y, 56)
    assert.equal(geometry.width, geometry.viewport.width-48)
    assert.equal(geometry.height, geometry.viewport.height-80)
    assert.ok(geometry.previewHeight > geometry.height-160, 'preview fills enlarged dialog')
    assert.equal(geometry.closeVisible, true, 'close control remains visible above transcript clipping')
    assert.equal(geometry.placeholderHeight, inline.height, 'inline layout remains occupied')
    assert.equal(geometry.scroll, inline.scroll, 'opening does not move transcript')
    assert.equal(await frame.executeJavaScript('document.querySelector("#result").textContent'), '18')
    expandedGeometry.push(geometry)
    if (attempt === 0) {
      win.showInactive()
      await js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
      await writeFile(resolve(output,'expanded-after-fix.png'),(await win.webContents.capturePage()).toPNG())
      // Source can be explored without losing the modal's dimensions.
      await js('document.querySelector(".visualization-button").click()')
      assert.equal(await js('document.querySelector(".visualization-source").getBoundingClientRect().height > 400'), true)
      await js('document.querySelector(".visualization-button").click()')
      // Native cancel bubbles from Escape even when focus is inside the iframe.
      await frame.executeJavaScript('document.querySelector("#hours").focus()')
      win.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'})
      win.webContents.sendInputEvent({type:'keyUp',keyCode:'Escape'})
      for(let count=0; count<40 && await js('Boolean(document.querySelector("dialog:modal"))'); count++) await new Promise(resolve=>setTimeout(resolve,25))
    } else {
      await js('document.querySelectorAll(".visualization-button")[2].click()')
    }
    assert.equal(await js('Boolean(document.querySelector("dialog:modal"))'), false)
    assert.equal(await js('document.querySelector(".visualization-panel").open'), true)
    assert.equal(await js('document.querySelector(".visualization").getBoundingClientRect().height'), inline.height)
    assert.equal(await js('window.visualizationTranscript.scrollTop'), inline.scroll)
    assert.equal(await frame.executeJavaScript('document.querySelector("#result").textContent'), '18')
  }
  checks.push('top-layer expansion escapes transformed/masked transcript; three open/close cycles preserve slider and scroll; Escape from iframe closes')
  await js('document.querySelectorAll(".visualization")[1].querySelectorAll("button")[2].click()')
  const svgExpanded = await js('(()=>{const p=document.querySelector("dialog:modal");const r=p.querySelector(".visualization-preview").getBoundingClientRect();return {height:r.height,width:r.width,svg:p.querySelector(".visualization-preview-svg")!==null}})()')
  assert.equal(svgExpanded.svg,true)
  assert.ok(svgExpanded.height>500)
  await js('document.querySelectorAll(".visualization")[1].querySelectorAll("button")[2].click()')
  checks.push('SVG preview also fills the enlarged modal')

  await js('window.streamVisualization()')
  assert.equal(await js('document.querySelectorAll(".visualization").length'), 0)
  await js('window.finishVisualization()')
  assert.equal(await js('document.querySelectorAll(".visualization").length'), 2)
  checks.push('no script execution while streaming, complete answer renders both blocks')
  const geometry = await js('Array.from(document.querySelectorAll(".visualization")).map(e=>{const r=e.getBoundingClientRect();return {width:r.width,height:r.height,scroll:e.scrollWidth,client:e.clientWidth}})')
  assert.ok(geometry.every(g=>g.width>500 && g.scroll<=g.client))
  await mkdir(output, { recursive: true })
  for (let attempt=0; attempt<40; attempt++) {
    const ready = win.webContents.mainFrame.frames.find(f=>f.url.startsWith('fluxagent-visualization:'))
    if (ready && await ready.executeJavaScript('document.readyState === "complete" && Boolean(document.querySelector("#result"))').catch(()=>false)) break
    await new Promise(resolve=>setTimeout(resolve,50))
  }
  win.showInactive()
  await js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
  await writeFile(resolve(output, 'preview.png'), (await win.webContents.capturePage()).toPNG())
  await win.setSize(440, 900)
  // Electron resize is asynchronous; wait for the actual renderer viewport.
  for(let count=0; count<40 && await js('innerWidth')!==440; count++) await new Promise(resolve=>setTimeout(resolve,25))
  const mobile = await js('({scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth})')
  assert.equal(mobile.client,440)
  await js('document.querySelectorAll(".visualization-button")[2].click()')
  const narrowExpanded = await js(geometryOfExpanded)
  assert.equal(narrowExpanded.x,8)
  assert.equal(narrowExpanded.width,424)
  assert.equal(narrowExpanded.closeVisible,true)
  assert.ok(narrowExpanded.previewHeight>200)
  await js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
  const narrowFrame = win.webContents.mainFrame.frames.find(f=>f.url.startsWith('fluxagent-visualization:'))
  assert.equal(await narrowFrame.executeJavaScript('innerWidth'),422)
  await narrowFrame.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
  await writeFile(resolve(output,'expanded-narrow.png'),(await win.webContents.capturePage()).toPNG())
  await js('document.querySelectorAll(".visualization-button")[2].click()')
  // Remove an expanded answer as a task switch would: native top layer must be released.
  await js('document.querySelectorAll(".visualization-button")[2].click();window.streamVisualization()')
  assert.equal(await js('document.querySelectorAll("dialog:modal").length'),0)
  checks.push('narrow modal remains in viewport; replacing expanded answer releases modal')
  assert.ok(mobile.scroll<=mobile.client)
  checks.push('desktop and narrow layout have no horizontal overflow')
  await writeFile(resolve(output,'checks.json'), JSON.stringify({checks,geometry,mobile,expandedGeometry,narrowExpanded},null,2))
  console.log(JSON.stringify({checks,geometry,mobile,expandedGeometry,narrowExpanded}))
} finally { win.destroy(); app.quit() }

}).catch(error => { console.error(error); app.exit(1) })
