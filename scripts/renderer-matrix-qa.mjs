/**
 * Production workbench layout matrix: real Electron geometry and screenshots
 * across widths, themes, accents and transcript scenarios.
 *
 * Usage: node scripts/renderer-matrix-qa.mjs [--output=<dir>] [--strict]
 * --strict fails when any layout issue is found; without it the report is a baseline.
 */
import { writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { repositoryRoot } from './workspace-packages.mjs'
import { buildWorkbenchFixture, runElectronScript } from './workbench-fixture.mjs'
const argument = name => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3)
const output = resolve(argument('output') || join(repositoryRoot, 'apps/desktop/generated/renderer-matrix-qa'))
const strict = process.argv.includes('--strict')
await buildWorkbenchFixture(output)

// Runs inside the renderer. Returns geometry facts and layout issues for the visible workbench.
const inspectLayout = String(() => {
  const issues = []
  const visible = element => {
    const rect = element.getBoundingClientRect(), style = getComputedStyle(element)
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && !element.closest('[hidden],[aria-hidden="true"]:not(#conversation-navigator)')
  }
  const lineCount = element => {
    const tops = new Set(), walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim() || !node.parentElement || !visible(node.parentElement)) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      for (const rect of range.getClientRects()) if (rect.width > 0) tops.add(Math.round(rect.top))
    }
    return tops.size
  }
  const label = element => element.id ? `#${element.id}` : `.${String(element.className).trim().split(/\s+/).join('.')}`
  const card = document.querySelector('#composer-card'), cardRect = card.getBoundingClientRect()
  const mainScroll = document.querySelector('#main-scroll')
  const tools = document.querySelector('#conversation-tools')
  if (!mainScroll.classList.contains('conversation-mode')) {
    const surface = mainScroll.getBoundingClientRect()
    const stack = card.parentElement.getBoundingClientRect()
    const welcome = document.querySelector('#welcome-block').getBoundingClientRect()
    const workspace = document.querySelector('#composer-start-context').getBoundingClientRect()
    const mainStyle = getComputedStyle(mainScroll)
    const horizontalOffset = (stack.left + stack.right - surface.left - surface.right) / 2
    const welcomeOffset = (welcome.top + welcome.bottom - surface.top - parseFloat(mainStyle.paddingTop) - stack.top) / 2
    const dockOffset = surface.bottom - parseFloat(mainStyle.paddingBottom) - stack.bottom
    const workspaceAboveCard = workspace.top < cardRect.top && workspace.bottom >= cardRect.top
    const workspaceInset = workspace.left > cardRect.left && workspace.right < cardRect.right
    if (surface.width >= 1100 && cardRect.width < 700) {
      issues.push({ kind: 'home-composer-too-narrow', target: '#composer-card', width: cardRect.width, availableWidth: surface.width })
    }
    if (Math.abs(horizontalOffset) > 1 || Math.abs(welcomeOffset) > 1 || Math.abs(dockOffset) > 1 || welcome.height === 0 || welcome.bottom >= workspace.top || !workspaceAboveCard || !workspaceInset || tools.getBoundingClientRect().width !== 0) {
      issues.push({ kind: 'home-composer-position', target: '#composer-card', horizontalOffset, welcomeOffset, dockOffset })
    }
  } else {
    const transcript = document.querySelector('#transcript')
    const transcriptRect = transcript.getBoundingClientRect()
    const transcriptStyle = getComputedStyle(transcript)
    const messageLeft = transcriptRect.left + parseFloat(transcriptStyle.paddingLeft)
    const messageRight = transcriptRect.right - parseFloat(transcriptStyle.paddingRight)
    const mainRect = mainScroll.getBoundingClientRect()
    const expectedLeft = mainRect.left + parseFloat(getComputedStyle(mainScroll).paddingLeft)
    if (Math.abs(cardRect.left - messageLeft) > 1 || Math.abs(cardRect.right - messageRight) > 1 || Math.abs(transcriptRect.left - expectedLeft) > 1) {
      issues.push({ kind: 'conversation-edges-misaligned', target: '#transcript' })
    }
    const leftGap = cardRect.left - mainRect.left
    const rightGap = tools.querySelector('.conversation-tool > .icon').getBoundingClientRect().left - cardRect.right
    if (!visible(tools) || Math.abs(leftGap - rightGap) > 1) {
      issues.push({ kind: 'conversation-tool-spacing', target: '#conversation-tools', leftGap, rightGap })
    }
  }
  const controls = [...card.querySelectorAll('.composer-bottom button')].filter(visible)
  for (const control of controls) {
    const lines = lineCount(control)
    if (lines > 1) issues.push({ kind: 'wrapped-control', target: label(control), lines })
    const rect = control.getBoundingClientRect()
    if (rect.left < cardRect.left - .5 || rect.right > cardRect.right + .5) issues.push({ kind: 'control-outside-composer', target: label(control) })
  }
  for (let i = 0; i < controls.length; i++) for (let j = i + 1; j < controls.length; j++) {
    const a = controls[i].getBoundingClientRect(), b = controls[j].getBoundingClientRect()
    const width = Math.min(a.right, b.right) - Math.max(a.left, b.left), height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
    if (width > 1 && height > 1) issues.push({ kind: 'overlapping-controls', target: `${label(controls[i])} × ${label(controls[j])}` })
  }
  const bottomRows = new Set(controls.map(control => Math.round(control.getBoundingClientRect().top + control.getBoundingClientRect().height / 2)))
  const scrollers = [...document.querySelectorAll('#main-panel *')].filter(element => {
    // Terminal and reasoning panes are deliberate bounded viewers (terminal-detail-fade and reasoning-fade QA).
    if (element.tagName === 'TEXTAREA' || element.matches('.execution-terminal-body, .execution-thought-body') || !visible(element)) return false
    const overflow = getComputedStyle(element).overflowY
    return (overflow === 'auto' || overflow === 'scroll') && element.scrollHeight > element.clientHeight + 1
  }).map(label)
  if (scrollers.length > 1) issues.push({ kind: 'nested-vertical-scroll', target: scrollers.join(' > ') })
  for (const element of card.querySelectorAll('.composer-bottom *')) {
    if (!visible(element) || element.children.length) continue
    const style = getComputedStyle(element)
    if (element.scrollWidth > element.clientWidth + 1 && style.textOverflow !== 'ellipsis' && style.overflow !== 'visible') issues.push({ kind: 'clipped-text', target: label(element) })
  }
  const main = document.querySelector('#main-panel').getBoundingClientRect()
  return { mainWidth: Math.round(main.width), composerWidth: Math.round(cardRect.width), controlRows: bottomRows.size, scrollers, issues }
})

const launcher = join(output, 'launch.cjs')
await writeFile(launcher, `
const assert=require('node:assert/strict');const{app,BrowserWindow}=require('electron');const{writeFileSync}=require('node:fs');const{join}=require('node:path');
const output=${JSON.stringify(output)},strict=${strict},records=[],errors=[];let window,currentScenario='load';
const WIDTHS=[660,720,800,1000,1280,1680],APPEARANCES=[['light','graphite'],['dark','graphite'],['light','cobalt'],['dark','cobalt']];
app.setPath('userData',join(output,'profile-'+process.pid));
app.whenReady().then(async()=>{
 window=new BrowserWindow({show:false,width:1440,height:900,webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}});
 const evaluate=expression=>window.webContents.executeJavaScript(expression,true);
 const frames=async(count=8)=>evaluate('new Promise(resolve=>{let remaining='+count+';const tick=()=>--remaining?requestAnimationFrame(tick):resolve();requestAnimationFrame(tick)})');
 const until=async expression=>{for(let i=0;i<150;i++){if(await evaluate(expression))return;await new Promise(resolve=>setTimeout(resolve,30))}throw new Error('Timeout: '+expression)};
 const settle=async()=>{await frames(10);await new Promise(resolve=>setTimeout(resolve,260));await frames(4)};
 window.webContents.on('console-message',event=>{if(event.level==='error'&&!event.message.includes('Electron Security Warning'))errors.push({scenario:currentScenario,message:event.message,source:event.sourceId+':'+event.lineNumber})});
 await window.loadFile(join(output,'index.html'));await until('Boolean(window.transcriptQa)');await frames(16);
 const submit=async prompt=>{
  await evaluate('(()=>{const input=document.querySelector("#task-input");input.value='+JSON.stringify(prompt)+';input.dispatchEvent(new Event("input",{bubbles:true}));document.querySelector("#run-button").click()})()');
  await until('transcriptQa.pending().submit');await evaluate('transcriptQa.ack();transcriptQa.commitInput()');await frames(8);
 };
 const SCENARIOS={
  home:async()=>{await evaluate('transcriptQa.reset(0)')},
  history:async()=>{await evaluate('transcriptQa.reset(4)')},
  streaming:async()=>{await evaluate('transcriptQa.reset(2)');await frames(8);await submit('整理当前渲染层的布局问题');await evaluate('transcriptQa.think("先检查输入区与执行流的宽度约束。");transcriptQa.answer("正在核对输入区在不同宽度下的排布，")')},
  commands:async()=>{await evaluate('transcriptQa.reset(1)');await frames(8);await submit('运行一组验证命令');await evaluate('transcriptQa.commands(25)');await settle();
   await evaluate('(()=>{const trigger=[...document.querySelectorAll(".execution-stage-trigger:not(.execution-process-trigger)")].at(-1);if(trigger&&trigger.getAttribute("aria-expanded")!=="true")trigger.click()})()')},
  approval:async()=>{await evaluate('transcriptQa.reset(1)');await frames(8);await submit('运行测试');await evaluate('transcriptQa.approval()')},
 };
 for(const [scenario,setup] of Object.entries(SCENARIOS)){
  currentScenario=scenario;window.setSize(1440,900);await evaluate('transcriptQa.appearance("light","graphite")');await setup();await settle();
  for(const [theme,accent] of APPEARANCES){
   await evaluate('transcriptQa.appearance('+JSON.stringify(theme)+','+JSON.stringify(accent)+')');
   for(const width of WIDTHS){
    window.setSize(width,900);await settle();
    const layout=await evaluate('('+${JSON.stringify(inspectLayout)}+')()');
    const name=[scenario,theme,accent,width].join('-');
    writeFileSync(join(output,name+'.png'),(await window.webContents.capturePage()).toPNG());
    records.push({scenario,theme,accent,windowWidth:width,...layout});
   }
  }
 }
 const issues=records.flatMap(record=>record.issues.map(issue=>({scenario:record.scenario,theme:record.theme,accent:record.accent,windowWidth:record.windowWidth,mainWidth:record.mainWidth,...issue})));
 const report={ok:errors.length===0&&(!strict||issues.length===0),strict,issueCount:issues.length,issues,errors,records,note:'Production workbench with a deterministic bridge; real Electron geometry. No live model or user data.'};
 writeFileSync(join(output,'result.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify({ok:report.ok,records:records.length,issueCount:issues.length,errors:errors.length,output},null,2));
 window.destroy();app.exit(report.ok?0:1);
}).catch(async error=>{if(window&&!window.isDestroyed())writeFileSync(join(output,'failure.png'),(await window.webContents.capturePage()).toPNG());writeFileSync(join(output,'result.json'),JSON.stringify({ok:false,error:String(error.stack||error),records,errors},null,2));console.error(error.stack||error);app.exit(1)});
`)
await runElectronScript(launcher)
