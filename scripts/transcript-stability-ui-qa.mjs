/** Real production workbench DOM, deterministic bridge timing, native wheel input. */
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { repositoryRoot, workspaceSourceAliases } from './workspace-packages.mjs'

const argument = name => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3)
const baseline = argument('baseline') && resolve(argument('baseline'))
const rendererDirectory = argument('renderer') && resolve(argument('renderer'))
const selectedScenario = argument('only') || ''
assert.ok(!selectedScenario || ['send','continuation','focus','font-reflow','spacing'].includes(selectedScenario), '--only supports send, continuation, focus, font-reflow, or spacing')
assert.ok(!(baseline && rendererDirectory), '--baseline and --renderer select different validation modes')
const output = resolve(argument('output') || '/Users/apple/Documents/Codex/fluxagent-transcript-viewport-v3-20261026/evidence/source-qa')
await mkdir(output, { recursive: true })
const workbench = join(repositoryRoot, 'apps/desktop/renderer/workbench.ts')
const original = baseline ? await readFile(baseline, 'utf8') : null
const fixture = join(repositoryRoot, 'scripts/transcript-stability-fixture.ts')
const digest = contents => createHash('sha256').update(contents).digest('hex')
const sourceInputs = {}
const trackedSources = new Set([
  ...['workbench.ts', 'transcriptViewport.ts', 'transcriptViewport.css', 'transcriptFollow.ts'].map(name => join(repositoryRoot, 'apps/desktop/renderer', name)),
  ...['taskExecutionFlowReact.tsx', 'taskExecutionProjection.ts', 'richContentReact.ts'].map(name => join(repositoryRoot, 'packages/renderer/src', name)),
])
const result = await build({ entryPoints: [join(repositoryRoot, 'scripts/transcript-stability-fixture.ts')], bundle: true, format: 'iife', platform: 'browser', write: true, metafile: true,
  outfile: join(output, 'fixture.js'), loader: { '.woff': 'file', '.wasm': 'file', '.webp': 'file', '.png': 'file' }, logLevel: 'warning',
  alias: Object.fromEntries(workspaceSourceAliases().map(entry => [entry.find, entry.replacement])),
  plugins: [
    { name: 'viewport-source-provenance', setup(build) {
      build.onLoad({ filter: /\/(?:renderer\/(?:workbench|transcriptViewport|transcriptFollow)|src\/(?:taskExecutionFlowReact|taskExecutionProjection|richContentReact))\.(?:tsx?|css)$/ }, async args => {
        if (!trackedSources.has(args.path)) return undefined
        const contents = args.path === workbench && original ? original : await readFile(args.path, 'utf8')
        sourceInputs[relative(repositoryRoot, args.path)] = digest(contents)
        return { contents, loader: args.path.endsWith('.css') ? 'css' : args.path.endsWith('.tsx') ? 'tsx' : 'ts', resolveDir: dirname(args.path) }
      })
    } },
    ...(rendererDirectory ? [{ name: 'packaged-renderer-bridge-fixture', setup(build) {
      build.onLoad({ filter: /transcript-stability-fixture\.ts$/ }, async args => {
        if (args.path !== fixture) return undefined
        const source = await readFile(fixture, 'utf8')
        const contents = source.replace(/^import (?!type\b).*\n/gm, '')
          .replace(/^initializeTheme\(\)\n/m, '')
          .replace(/^initializeUiPreferences\(\)\n/m, '')
          .replace(/^const dispose = mountWorkbench\([^\n]+\n/m, 'const dispose = () => {}\n')
        assert.ok(!contents.includes('mountWorkbench') && !contents.includes('initializeTheme') && !contents.includes('initializeUiPreferences'), 'packaged mode must load only the bridge fixture, not source renderer code')
        return { contents, loader: 'ts', resolveDir: dirname(fixture) }
      })
    } }] : []),
    { name: 'unused-editor-worker', setup(build) {
      build.onResolve({ filter: /\?worker&inline$/ }, args => ({ path: args.path, namespace: 'qa-unused-worker' }))
      build.onLoad({ filter: /.*/, namespace: 'qa-unused-worker' }, () => ({ contents: 'export default class UnusedEditorWorker { constructor() { throw new Error("Editor is outside transcript QA") } }', loader: 'js' }))
    } },
    ...(baseline ? [{ name: 'baseline-workbench', setup(build) { build.onLoad({ filter: /\/renderer\/workbench\.ts$/ }, args => args.path === workbench ? { contents: original, loader: 'ts', resolveDir: dirname(workbench) } : undefined) } }] : []),
  ],
})
const bootstrap = 'localStorage.setItem("fluxagent.interface-language","zh-CN");localStorage.setItem("fluxagent.desktop.ui",JSON.stringify({font:"times",completionSound:false}));const error=console.error;console.error=(...args)=>error(...args.map(value=>value?.stack||value));'
let rendererManifest
if (rendererDirectory) {
  const list = async directory => (await Promise.all((await readdir(directory, { withFileTypes: true })).map(entry => entry.isDirectory() ? list(join(directory, entry.name)) : [join(directory, entry.name)]))).flat()
  const files = (await list(rendererDirectory)).sort()
  const originalHtml = await readFile(join(rendererDirectory, 'index.html'), 'utf8')
  assert.ok(/<script\b[^>]*type="module"/.test(originalHtml), 'renderer index must have the production module entry')
  await writeFile(join(output, 'bootstrap.js'), bootstrap)
  // The wrapper may point at read-only installed assets. Its sole CSP change
  // permits that base URL; scripts, styles and all product bytes stay original.
  const html = originalHtml.replace(/base-uri\s+'none';?\s*/g, '').replace(/<head>/i, `<head><base href="${pathToFileURL(rendererDirectory + '/').href}"><script src="${pathToFileURL(join(output, 'bootstrap.js')).href}"></script><script src="${pathToFileURL(join(output, 'fixture.js')).href}"></script>`)
  await writeFile(join(output, 'index.html'), html)
  rendererManifest = { directory: rendererDirectory, indexSha256: digest(originalHtml), files: Object.fromEntries(await Promise.all(files.map(async path => [relative(rendererDirectory, path), digest(await readFile(path))]))), wrapperAdjustment: 'base URL permits loading the original renderer assets from this isolated harness; only the base-uri CSP directive is removed from the wrapper' }
} else {
  await writeFile(join(output, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="fixture.css"></head><body><div id="app"></div><script>' + bootstrap + '</script><script src="fixture.js"></script></body></html>')
}
await writeFile(join(output, 'manifest.json'), JSON.stringify({ createdAt: new Date().toISOString(), mode: rendererDirectory ? 'packaged-renderer' : 'source', baseline, ...(rendererDirectory ? { renderer: rendererManifest } : { workbenchSha256: sourceInputs[relative(repositoryRoot, workbench)], sourceInputs }), bundleSha256: digest(await readFile(join(output, 'fixture.js'))), inputs: Object.keys(result.metafile.inputs) }, null, 2))
const launcher = join(output, 'launch.cjs')
await writeFile(launcher, `
const assert=require('node:assert/strict');const{app,BrowserWindow}=require('electron');const{writeFileSync}=require('node:fs');const{join}=require('node:path');
const output=${JSON.stringify(output)},selectedScenario=${JSON.stringify(selectedScenario)};app.setPath('userData',join(output,'profile'));
let window;const records=[],errors=[],failures=[],traces=[];
app.whenReady().then(async()=>{
 window=new BrowserWindow({show:false,width:1440,height:900,webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}});
 window.webContents.on('console-message',event=>{if(event.level==='error'&&!event.message.includes('Electron Security Warning'))errors.push(event.message)});
 await window.loadFile(join(output,'index.html'));window.webContents.debugger.attach('1.3');
 const cdp=(method,params={})=>window.webContents.debugger.sendCommand(method,params),evaluate=expression=>window.webContents.executeJavaScript(expression);
 const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms)),measure=()=>evaluate('transcriptQa.measure()');
 const frames=async(count=10)=>{for(let i=0;i<count;i++)await evaluate('new Promise(resolve=>requestAnimationFrame(resolve))')};
 const until=async(check,label)=>{const end=Date.now()+10000;while(Date.now()<end){if(await check())return;await pause(30)}throw new Error('Timed out: '+label)};
 const check=(condition,label,detail)=>{if(!condition)failures.push({label,detail})};
 const row=(m,id)=>m.rows.find(r=>r.id===id)||m.rows.find(r=>r.optimistic);
 const shot=async name=>writeFileSync(join(output,name+'.png'),(await window.webContents.capturePage()).toPNG());
 const reset=async(count,mode='task')=>{await evaluate('transcriptQa.reset('+count+','+JSON.stringify(mode)+')');await frames(14)};
 const stage=async(label,expression)=>{
  await evaluate('transcriptQa.startTrace('+JSON.stringify(label)+')');await evaluate('(async()=>{try{'+(expression||'')+'}finally{transcriptQa.markTraceAction()}})()');
  await frames(16);const trace=await evaluate('transcriptQa.stopTrace()');traces.push(trace);const final=await measure();
  writeFileSync(join(output,'progress.json'),JSON.stringify({label,records:records.length,failures:failures.length,recentFailures:failures.slice(-4).map(f=>f.label),errors,mode:final.viewportMode,activeElement:final.activeElement,focusEvents:final.focusEvents},null,2));
  return {label,samples:trace.samples,final};
 };
 const actionSamples=stage=>stage.samples.filter(sample=>sample.afterAction);
 const steady=(stage,select,expected,label,tolerance=2)=>{const measured=actionSamples(stage).map(select),first=measured.findIndex(Number.isFinite),values=first<0?[]:measured.slice(first);check(values.length>0&&values.every(value=>Number.isFinite(value)&&Math.abs(value-expected)<=tolerance),label,{stage:stage.label,expected,values})};
 const thoughtLabels=(stage,expected,minimumCount,waitForExpected=false)=>{const matches=m=>JSON.stringify(m.geometry.thoughts.slice(-expected.length).map(t=>t.label?.text))===JSON.stringify(expected),samples=actionSamples(stage),first=samples.findIndex(m=>m.geometry.thoughts.length>=minimumCount&&(!waitForExpected||matches(m))),visible=first<0?[]:samples.slice(first);check(visible.length>0,'thinking timing cases are actually rendered',{stage:stage.label});check(visible.every(matches),'thinking labels reflect explicit known or unknown timing facts in every presented frame',{stage:stage.label,expected,labels:visible.map(m=>m.geometry.thoughts.slice(-expected.length).map(t=>t.label?.text))});return visible};
 const natural=(m,label)=>{
  const reserve=m.spacers.filter(s=>s.className.includes('transcript-viewport-reserve')).reduce((sum,s)=>sum+s.height,0);
  const expected=Math.max(0,m.naturalContentBottom-m.clientHeight);
  check(reserve<=2,label+' has no artificial tail reserve',{reserve,m});check(Math.abs(m.scrollTop-expected)<=2,label+' follows the natural content bottom',{scrollTop:m.scrollTop,expected,m});
 };
 const send=async(prompt='消息位置测试：正常发送')=>{await evaluate('(()=>{const i=document.querySelector("#task-input");i.value='+JSON.stringify(prompt)+';i.dispatchEvent(new Event("input",{bubbles:true}));document.querySelector("#run-button").click()})()');await until(()=>evaluate('transcriptQa.pending().submit'),'pending submission')};
 const commit=async()=>{await evaluate('transcriptQa.ack()');await evaluate('transcriptQa.commitInput()');await frames()};
 const edit=async(id,text)=>{await evaluate('(()=>{const r=document.querySelector('+JSON.stringify('[data-turn-id="'+id+'"]')+');r.querySelectorAll(".message-action")[1].click();r.querySelector("textarea").value='+JSON.stringify(text)+'})()')};
 const pressResend=()=>evaluate('document.querySelector(".message-editor-send").click()');
 const wheel=async delta=>{const m=await measure();await cdp('Input.dispatchMouseEvent',{type:'mouseWheel',x:m.rect.x+m.rect.width/2,y:m.rect.y+Math.min(160,m.rect.height/2),deltaX:0,deltaY:delta});await pause(350);await frames();return measure()};
 const selectTurn=async(id,offset=180)=>{const m=await measure(),target=row(m,id);await wheel(target.documentTop-offset-m.scrollTop);const chosen=await measure();check(row(chosen,id).top+row(chosen,id).height>0&&row(chosen,id).top<chosen.clientHeight,'edit target is actually visible',{id,chosen});return chosen};
 const switchScope=async id=>{await evaluate('document.querySelector('+JSON.stringify('.conversation[data-conversation-id="'+id+'"]')+').click()');await until(()=>evaluate('document.querySelector(".conversation.active")?.dataset.conversationId==='+JSON.stringify(id)),'sidebar switch');await frames(12)};
 const captureParagraph=()=>evaluate('(()=>{const t=document.querySelector("#transcript"),v=t.getBoundingClientRect();for(const r of t.querySelectorAll("[data-turn-id]")){const c=r.querySelector(".message-content");if(!c)continue;for(let i=0;i<c.children.length;i++){const e=c.children[i],b=e.getBoundingClientRect();if(b.bottom>v.top+6&&b.top<v.bottom){window.__qaParagraph={id:r.dataset.turnId,index:i};return{...window.__qaParagraph,top:b.top-v.top,text:e.textContent.slice(0,100)}}}}return null})()');
 const paragraph=()=>evaluate('(()=>{const a=window.__qaParagraph;if(!a)return null;const t=document.querySelector("#transcript"),r=Array.from(t.querySelectorAll("[data-turn-id]")).find(r=>r.dataset.turnId===a.id),e=r?.querySelector(".message-content")?.children[a.index];return e?{...a,top:e.getBoundingClientRect().top-t.getBoundingClientRect().top,text:e.textContent.slice(0,100)}:null})()');
 const runHeldReflow=async width=>{await reset(4);const holdReflowBefore=await selectTurn('user-1');await edit('user-1','编辑锚点在窗口和字体变化时保留');await pressResend();await until(()=>evaluate('transcriptQa.pending().rewrite'),'reflow pending');await evaluate('transcriptQa.commitRewrite()');await frames();const heldOffset=row(await measure(),'user-1').top;window.setContentSize(width===1440?1100:900,760);const resized=await stage(width+' held input width resize');steady(resized,m=>row(m,'user-1')?.top,heldOffset,'held edit survives a viewport resize');const fontHeld=await stage(width+' held input font change','transcriptQa.font("mono","large")');steady(fontHeld,m=>row(m,'user-1')?.top,heldOffset,'held edit survives font reflow');window.setContentSize(width,900);await evaluate('transcriptQa.font("times","default")');await evaluate('transcriptQa.status("completed")');return {case:'held-edit-reflow',width,holdReflowBefore,resized,fontHeld};};
 await until(()=>evaluate('Boolean(window.transcriptQa)&&document.querySelectorAll("#transcript [data-turn-id]").length>=8'),'mount complete');await frames(14);
 if(!selectedScenario||selectedScenario==='send')for(const width of [1440,760]){
  window.setContentSize(width,900);
  for(const count of [0,4]){
   await reset(count);
   const empty=await measure();
   const prompt=Array.from({length:20},(_,index)=>'第 '+(index+1)+' 行草稿').join(String.fromCharCode(10));
   await evaluate('(()=>{const i=document.querySelector("#task-input");i.focus();i.value='+JSON.stringify(prompt)+';i.dispatchEvent(new Event("input",{bubbles:true}))})()');await frames();
   const draft=await measure();
   check(draft.geometry.composerInput.height===220&&await evaluate('document.querySelector("#task-input").scrollHeight>220'),'long drafts stop expanding at 220px and remain scrollable',{width,count});
   if(count===0)check(Math.abs(draft.geometry.composerStack.bottom-empty.geometry.composerStack.bottom)<=1,'long home drafts expand upwards from the bottom dock',{width});
   const sent=await stage(width+' send multiline draft with '+count+' prior turns','document.querySelector("#run-button").click()');
   check(await evaluate('transcriptQa.pending().submit'),'submission reaches the bridge',{width,count});
   const composerAfterSend=count===0?sent.final.geometry.composer:empty.geometry.composer;
   if(count===0)check(sent.final.geometry.conversationMode&&Math.abs(sent.final.geometry.composerStack.bottom-empty.geometry.composerStack.bottom)<=1,'first send enters conversation mode with the composer still docked',{width,composerAfterSend});
   for(const edge of ['left','right','bottom']) steady(sent,m=>m.geometry.composer[edge],composerAfterSend[edge],'conversation composer '+edge+' stays fixed after sending');
   steady(sent,m=>m.geometry.composerInput.height,38,'the input collapses to one line on the first presented frame');
   check(sent.final.activeElement.id==='task-input','sending preserves input focus',{width,count});
   if(count===0){
    const rejected=await stage(width+' restore rejected first draft','transcriptQa.rejectSubmission()');
    check(!rejected.final.geometry.conversationMode&&await evaluate('document.querySelector("#task-input").value')===prompt,
      'failed first send restores the draft and home mode',{width});
   }else{
    await commit();
    const partial=await stage(width+' stream a partial DSML closing tag','transcriptQa.phase();transcriptQa.think("检查输入框位置");transcriptQa.answer("回复开始。</ | | DSML | | para")');
    check(partial.final.rows.some(row=>row.text?.trim()==='回复开始。'),'a partial DSML closing tag stays out of the visible reply',{width});
    const streamed=await stage(width+' stream after multiline send','transcriptQa.answer("meter></｜｜DSML｜｜invoke></｜｜DSML｜｜calls>这是后续内容。")');
    steady(streamed,m=>m.geometry.composer.bottom,sent.final.geometry.composer.bottom,'waiting and reply share the same composer baseline');
    check(streamed.final.rows.some(row=>row.text?.trim()==='回复开始。这是后续内容。'),'ordered deltas reach the visible reply',{width});
    await shot(width+'-sent-multiline');
    const settled=await stage(width+' settle and replay the reply','transcriptQa.streamEnded("answer");transcriptQa.status("completed")');
    check(settled.final.rows.some(row=>row.text?.trim()==='回复开始。这是后续内容。'),'the settled reply stays clean on replay',{width});
   }
   records.push({case:'send-multiline-draft',width,count,empty,draft,sent});
  }
 }
 if(!selectedScenario){
 for(const width of [1440,1040,760]){
  window.setContentSize(width,900);await reset(0);const home=await stage(width+' empty home');const g=home.final.geometry;
  check(!g.conversationMode&&g.transcriptDisplay==='none',width+' empty home is not a conversation',{g});
  check(g.welcome.height>0&&g.welcome.bottom<g.composerStack.top&&Math.abs((g.composerStack.left+g.composerStack.right-g.main.left-g.main.right)/2)<=1&&g.main.bottom-g.composerStack.bottom<=24,width+' empty home shows the welcome above the bottom dock',{g});
  records.push({case:'empty-home',width,home});await shot(width+'-empty-home');
 }
 for(const width of [1440,760]){
  window.setContentSize(width,900);await evaluate('transcriptQa.font("times","default")');await frames();
  for(const count of [0,1,4]){
   await reset(count);await evaluate('transcriptQa.startTrace("send-click-'+width+'-'+count+'")');await send();await frames(12);const clickTrace=await evaluate('transcriptQa.stopTrace()');traces.push(clickTrace);
   const pending=await stage(width+' new-'+count+' optimistic');natural(pending.final,width+' new-'+count+' optimistic');const optimistic=row(pending.final,'new-user');await shot(width+'-new-'+count+'-waiting');
   const ack=await stage(width+' new-'+count+' ack','transcriptQa.ack()');steady(ack,m=>row(m,'new-user')?.documentTop,optimistic.documentTop,'acknowledgement preserves natural input document position');
   const committed=await stage(width+' new-'+count+' commit','transcriptQa.commitInput()');natural(committed.final,'committed input');steady(committed,m=>row(m,'new-user')?.documentTop,optimistic.documentTop,'commit preserves natural input document position');
   check(row(committed.final,'new-user').identity===optimistic.identity,'commit adopts the optimistic DOM',{optimistic,committed:row(committed.final,'new-user')});
   const first=await stage(width+' new-'+count+' first answer','transcriptQa.answer("第一段简短回复。")');natural(first.final,'first answer');steady(first,m=>row(m,'new-user')?.documentTop,optimistic.documentTop,'first reply cannot move the user message in the document');
   const done=await stage(width+' new-'+count+' completion','transcriptQa.status("completed")');natural(done.final,'completion');records.push({case:'natural-new-message',width,count,pending,ack,committed,first,done});
  }
  for(const index of [0,1,3]){
   await reset(4);const id='user-'+index,before=await selectTurn(id);const offset=row(before,id).top;
   const opening=await stage(width+' edit-'+index+' opening','(()=>{const r=document.querySelector('+JSON.stringify('[data-turn-id="'+id+'"]')+');r.querySelectorAll(".message-action")[1].click();r.querySelector("textarea").value="编辑后的新问题"})()');steady(opening,m=>row(m,id)?.top,offset,'opening an editor preserves the clicked row position');
   const pending=await stage(width+' edit-'+index+' resend','document.querySelector(".message-editor-send").click()');await until(()=>evaluate('transcriptQa.pending().rewrite'),'pending rewrite');steady(pending,m=>row(m,id)?.top,offset,'edited resend keeps its visible click position');
   const committed=await stage(width+' edit-'+index+' commit','transcriptQa.commitRewrite()');steady(committed,m=>row(m,id)?.top,offset,'edited commit keeps its visible click position');
   const waiting=await stage(width+' edit-'+index+' waiting','transcriptQa.phase()');steady(waiting,m=>row(m,id)?.top,offset,'waiting preserves the edited input position');
   const thinking=await stage(width+' edit-'+index+' thought','transcriptQa.think("检查当前问题。")');steady(thinking,m=>row(m,id)?.top,offset,'thinking preserves the edited input position');
   const answer=await stage(width+' edit-'+index+' first reply','transcriptQa.answer("一段简短回答。")');steady(answer,m=>row(m,id)?.top,offset,'short edited reply preserves the input position');
   const done=await stage(width+' edit-'+index+' done','transcriptQa.status("completed")');steady(done,m=>row(m,id)?.top,offset,'completion preserves the edited input position');records.push({case:'visible-edit-offset',width,index,offset,before,opening,pending,committed,waiting,thinking,answer,done});await shot(width+'-edited-'+index);
  }
  await reset(4);const beforeAway=await selectTurn('user-1'),awayOffset=row(beforeAway,'user-1').top;await edit('user-1','滚离编辑框后仍使用开始编辑时的位置');await wheel(900);
  const afterAway=await stage(width+' editor scrolled away submit','document.querySelector(".message-editor-send").click()');steady(afterAway,m=>row(m,'user-1')?.top,awayOffset,'offscreen editor submit restores the original click position');await evaluate('transcriptQa.commitRewrite()');await frames();await evaluate('transcriptQa.status("completed")');records.push({case:'editor-offscreen-submit',width,awayOffset,beforeAway,afterAway});
  await reset(0);await send('检查等待、思考、完成和页脚的连续几何');await commit();
  const waiting=await stage(width+' phase waiting','transcriptQa.phase()');const waitSlot=waiting.final.geometry.waiting.at(-1),header=waiting.final.geometry.headers.at(-1);
  check(Boolean(waitSlot),'real waiting placeholder exists',{waiting});if(waitSlot&&header){check(Math.abs(waitSlot.row.height-24)<=2,'waiting status row reserves the same 24px as thought',{waitSlot});check(Math.abs(waitSlot.row.documentTop-(header.documentTop+header.height)-10)<=2,'header to status gap is 10px',{waitSlot,header})}
  const thought=await stage(width+' phase first thought','transcriptQa.think("逐步检查消息渲染链路。")');const thoughtSlot=thought.final.geometry.thoughts.at(-1);
  if(waitSlot){steady(thought,m=>m.geometry.thoughts.at(-1)?.trigger?.documentTop,waitSlot.row.documentTop,'waiting to actual thought keeps its document line');steady(thought,m=>m.geometry.thoughts.at(-1)?.trigger?.top,waitSlot.row.top,'waiting to actual thought keeps its viewport line')}
  const thoughtMore=await stage(width+' phase more thought','transcriptQa.think("继续核实状态切换。")');if(thoughtSlot){steady(thoughtMore,m=>m.geometry.thoughts.at(-1)?.trigger?.documentTop,thoughtSlot.trigger.documentTop,'thinking deltas preserve the trigger line')}
  const thoughtEnded=await stage(width+' thought stream ended before answer','transcriptQa.streamEnded("thinking")');check(actionSamples(thoughtEnded).every(m=>m.geometry.waiting.length===0),'stale phase cannot resurrect waiting after thought ends',{width});
  const body=await stage(width+' phase first body','transcriptQa.answer("最终答复正文。")');const bodyBox=body.final.geometry.bodies.at(-1),footer=bodyBox?.footer;
  check(Boolean(footer)&&Math.abs(footer.height-24)<=2,'last streaming answer has a 24px footer slot',{bodyBox});
  const answerEnded=await stage(width+' answer stream ended before completion','transcriptQa.streamEnded("answer")');check(actionSamples(answerEnded).every(m=>m.geometry.waiting.length===0),'stale phase cannot resurrect waiting after the answer ends',{width});
  const done=await stage(width+' phase terminal','transcriptQa.status("completed")');if(bodyBox){steady(done,m=>m.geometry.bodies.at(-1)?.documentTop,bodyBox.documentTop,'completion does not pull the body upward in the document');steady(done,m=>m.geometry.bodies.at(-1)?.top,bodyBox.top,'completion does not pull the body upward in the viewport')}if(footer){steady(done,m=>m.geometry.bodies.at(-1)?.footer?.documentTop,footer.documentTop,'completion seconds/actions keep the footer document line');steady(done,m=>m.geometry.bodies.at(-1)?.footer?.top,footer.top,'completion seconds/actions keep the footer viewport line')}if(thoughtSlot){steady(done,m=>m.geometry.thoughts.at(-1)?.trigger?.documentTop,thoughtSlot.trigger.documentTop,'completion keeps the thought seconds on the same document line');steady(done,m=>m.geometry.thoughts.at(-1)?.trigger?.top,thoughtSlot.trigger.top,'completion keeps the thought seconds on the same viewport line')}await shot(width+'-stage-geometry');
  const durationExpected=[4,12,11,11,24],durationRecorded=await stage(width+' recorded thought duration boundary','transcriptQa.recordedThinkingSamples([4,12,11,11,24])');
  const durationReplay=await stage(width+' recorded thought duration replay','transcriptQa.replay()');
  for(const durationStage of [durationRecorded,durationReplay]){const samples=actionSamples(durationStage),first=samples.findIndex(m=>m.geometry.thoughts.length>=durationExpected.length+1),visible=first<0?[]:samples.slice(first);check(visible.length>0,'recorded thinking duration samples are rendered',{width,label:durationStage.label});check(visible.every(m=>JSON.stringify(m.geometry.thoughts.slice(-durationExpected.length).map(t=>Number(t.label.text.match(/([0-9]+)\\s*秒/)?.[1])))===JSON.stringify(durationExpected)),'real thinking duration never regresses at an earlier answer boundary or snapshot',{width,expected:durationExpected,label:durationStage.label,labels:visible.map(m=>m.geometry.thoughts.slice(-durationExpected.length).map(t=>t.label.text))})}
  const timingUnknown=await stage(width+' legacy V2 unknown and explicit zero subsecond timing','transcriptQa.thinkingTimingCases()'),timingEvidenceBefore=await evaluate('transcriptQa.thinkingTimingEvidence()');
  const timingMinimum=durationReplay.final.geometry.thoughts.length+4,timingExpected=['已思考','思考了 1 秒','思考了 1 秒','已思考'];
  const timingFrames=thoughtLabels(timingUnknown,timingExpected,timingMinimum),timingRows=timingUnknown.final.geometry.thoughts.slice(-4);
  check(timingFrames.every(m=>m.geometry.thoughts.slice(-4).every(t=>Math.abs(t.trigger.height-24)<=2)),'known and unknown thinking labels share the same 24px row',{width});
  const timingLate=await stage(width+' late metadata duration arrives on unchanged canonical nodes','transcriptQa.lateThinkingDuration(12000)'),timingReplay=await stage(width+' known duration survives same snapshot replay','transcriptQa.replay()'),timingEvidenceAfter=await evaluate('transcriptQa.thinkingTimingEvidence()');
  for(const timingStage of [timingLate,timingReplay]){thoughtLabels(timingStage,['已思考','思考了 1 秒','思考了 1 秒','思考了 12 秒'],timingMinimum,timingStage===timingLate);for(let i=0;i<4;i++){steady(timingStage,m=>m.geometry.thoughts.slice(-4)[i]?.trigger?.documentTop,timingRows[i].trigger.documentTop,'late thinking metadata preserves each trigger document baseline');steady(timingStage,m=>m.geometry.thoughts.slice(-4)[i]?.trigger?.top,timingRows[i].trigger.top,'late thinking metadata preserves each trigger viewport baseline');steady(timingStage,m=>m.geometry.thoughts.slice(-4)[i]?.trigger?.height,24,'late thinking metadata preserves the 24px trigger height');check(timingStage.final.geometry.thoughts.slice(-4)[i]?.trigger?.identity===timingRows[i].trigger.identity,'late thinking metadata preserves each disclosure DOM identity',{width,index:i,stage:timingStage.label})}}
  records.push({case:'waiting-thought-footer-geometry',width,waiting,thought,thoughtMore,body,done,durationExpected,durationRecorded,durationReplay,timingExpected,timingUnknown,timingLate,timingReplay,timingEvidenceBefore,timingEvidenceAfter});await shot(width+'-recorded-thought-durations');
  await reset(0);await send('检查正文到下一工具行的间距');await commit();await stage(width+' tool phase','transcriptQa.phase()');
  const progress=await stage(width+' progress body','transcriptQa.answer("先读取当前文件。","progress-answer")');
  const tool=await stage(width+' next tool','transcriptQa.toolStarted()');const gaps=tool.final.geometry.bodyToolGaps;
  check(gaps.length>0,'body and its next tool are both actually rendered',{tool});for(const gap of gaps){check(Math.abs(gap.gap-10)<=2,'intermediate body to next tool is one compact 10px gap',{gap});check(gap.footerCount===0,'intermediate body has no empty footer DOM',{gap})}
  const toolDone=await stage(width+' tool completed','transcriptQa.toolCompleted()');for(const gap of toolDone.final.geometry.bodyToolGaps)check(Math.abs(gap.gap-10)<=2,'tool completion preserves compact body to tool spacing',{gap});
  const finalBody=await stage(width+' answer after tool','transcriptQa.answer("读取后给出的最终答复。","final-answer")'),finalBox=finalBody.final.geometry.bodies.find(b=>b.turnId==='final-answer');
  const terminal=await stage(width+' tool run terminal','transcriptQa.status("completed")');
  const completedFinal=terminal.final.geometry.bodies.find(b=>b.turnId==='final-answer'),completedProcess=terminal.final.geometry.flowRows.find(r=>r.className.includes('execution-process'));
  check(Boolean(completedProcess)&&!completedProcess.className.includes('is-open')&&completedFinal?.identity===finalBox?.identity&&completedFinal.height>0&&Math.abs(completedFinal.top-completedProcess.bottom-18)<=2,'completion collapses prior work and keeps the same final answer visibly after it',{width,finalBox,completedFinal,completedProcess});natural(terminal.final,'completed process with final answer');
  records.push({case:'body-next-tool-geometry',width,progress,tool,toolDone,finalBody,terminal});await shot(width+'-body-next-tool');
  await reset(4);await send('长输出阅读和字体重排');await commit();await evaluate('transcriptQa.answer('+JSON.stringify('\\n\\n长回答中的可见段落与滚动阅读位置。'.repeat(65))+')');await frames(14);const tail=await measure();natural(tail,'long reply follows its natural bottom');await wheel(-550);const reading=await captureParagraph();
  const appended=await stage(width+' reader append','transcriptQa.answer('+JSON.stringify('\\n\\n阅读期间新增内容。'.repeat(20))+')');const afterAppend=await paragraph();check(Boolean(reading&&afterAppend)&&Math.abs(afterAppend.top-reading.top)<=2,'streaming preserves the visible paragraph',{reading,afterAppend});
  await evaluate('transcriptQa.font("mono","large")');await frames(14);const reflow=await paragraph();check(Boolean(reading&&reflow)&&Math.abs(reflow.top-reading.top)<=2,'font reflow preserves the visible paragraph',{reading,reflow});await evaluate('transcriptQa.font("times","default")');await evaluate('transcriptQa.status("completed")');await frames();records.push({case:'reading-paragraph',width,tail,reading,appended,afterAppend,reflow});
  await reset(2,'chat');const original=await measure();await edit('user-1','提交会失败的修改');await pressResend();await until(()=>evaluate('transcriptQa.pending().rewrite'),'rejected rewrite');const request=await evaluate('transcriptQa.rewriteRequestId()');await evaluate('transcriptQa.finishRewriteRequest('+request+',"reject")');await frames(18);const restored=await measure();check(JSON.stringify(restored.rows.map(r=>[r.id,r.text]))===JSON.stringify(original.rows.map(r=>[r.id,r.text])),'rejected chat rewrite restores the original branch',{original,restored});records.push({case:'chat-rejection',width,original,restored});
  for(const outcome of ['reject','resolve']){const scopes=await evaluate('transcriptQa.setupScopeRace()');await frames();await edit('user-0','过期编辑');await pressResend();await until(()=>evaluate('transcriptQa.pending().rewrite'),'old pending rewrite');const request=await evaluate('transcriptQa.rewriteRequestId()');await switchScope(scopes.b);await switchScope(scopes.a);await send('返回会话后的新输入');await commit();const fresh=await measure();await evaluate('(()=>{const i=document.querySelector("#task-input");i.value="需要保留的新草稿";i.dispatchEvent(new Event("input",{bubbles:true}))})()');await evaluate('transcriptQa.finishRewriteRequest('+request+','+JSON.stringify(outcome)+')');await frames(18);const after=await measure();check(row(after,'new-user')?.identity===row(fresh,'new-user')?.identity&&Math.abs(row(after,'new-user').top-row(fresh,'new-user').top)<=2,'stale '+outcome+' cannot move the fresh input',{fresh,after});check(await evaluate('document.querySelector("#task-input").value==="需要保留的新草稿"'),'stale '+outcome+' keeps the fresh draft',{});await evaluate('transcriptQa.status("completed")');records.push({case:'scope-race',width,outcome,fresh,after})}

  await reset(4);const originalSame=await measure();await send('消息稳定性检查 1');const samePending=await measure();await stage(width+' same text old snapshot','transcriptQa.replay()');const sameBeforeCommit=await measure();check(sameBeforeCommit.rows.some(r=>r.optimistic)&&row(sameBeforeCommit,'user-0').identity===row(originalSame,'user-0').identity,'historical same-text input cannot consume the pending input',{width});
  const earlyCommit=await stage(width+' snapshot before acknowledgement','transcriptQa.commitInput(true)');const lateAck=await stage(width+' late acknowledgement','transcriptQa.ack()');check(row(earlyCommit.final,'new-user')?.identity===samePending.rows.find(r=>r.optimistic)?.identity&&row(lateAck.final,'new-user')?.identity===row(earlyCommit.final,'new-user')?.identity,'snapshot before ACK adopts exactly one stable input',{width,earlyCommit,lateAck});check(lateAck.final.rows.filter(r=>r.id==='new-user').length===1&&!lateAck.final.rows.some(r=>r.optimistic),'late ACK cannot duplicate the input',{width});await evaluate('transcriptQa.status("completed")');records.push({case:'snapshot-first-and-same-text',width,samePending,earlyCommit,lateAck});
  await reset(4);await send('编辑框在状态更新期间保留');await commit();await evaluate('transcriptQa.answer("需要保留编辑状态的答复。")');await evaluate('transcriptQa.status("completed")');await frames();await selectTurn('new-user');await edit('new-user','尚未提交的编辑草稿');
  await evaluate('(()=>{const i=document.querySelector(".message-editor textarea");i.focus({preventScroll:true});i.setSelectionRange(2,7);window.__qaEditor=i})()');const editStates=[];
  for(const status of ['paused','running']){const step=await stage(width+' editor '+status+' snapshot','transcriptQa.status('+JSON.stringify(status)+');transcriptQa.replay()');const state=await evaluate('(()=>{const i=window.__qaEditor,c=document.querySelector(".message-editor textarea");return{same:c===i,focused:document.activeElement===i,value:c?.value,start:c?.selectionStart,end:c?.selectionEnd}})()');check(state.same&&state.focused&&state.value==='尚未提交的编辑草稿'&&state.start===2&&state.end===7,'editor DOM focus draft selection survives runtime snapshots',{width,status,state});editStates.push({step,state})}
  await wheel(-420);const cancelReading=await captureParagraph(),cancelBefore=await measure();await stage(width+' cancel editor at reading position','document.querySelector(".message-editor-cancel").click()');const cancelAfter=await measure(),cancelParagraph=await paragraph();check(cancelReading&&cancelParagraph?Math.abs(cancelParagraph.top-cancelReading.top)<=2:Math.abs(cancelAfter.scrollTop-cancelBefore.scrollTop)<=2,'cancel editing retains the current reading position',{width,cancelReading,cancelParagraph});check(row(cancelAfter,'new-user').text==='编辑框在状态更新期间保留','cancel editing restores the original text',{width});await evaluate('transcriptQa.status("completed")');records.push({case:'editor-focus-draft-selection-cancel',width,editStates,cancelBefore,cancelAfter});
  await reset(4);const retainedRows=(await measure()).rows.filter(r=>r.id==='user-0'||r.id==='answer-0'),repeated=[];
  for(let attempt=0;attempt<3;attempt++){const before=await selectTurn('user-1');await edit('user-1','连续第'+(attempt+1)+'次重发');await pressResend();await until(()=>evaluate('transcriptQa.pending().rewrite'),'repeated rewrite');const pending=await measure();await evaluate('transcriptQa.commitRewrite()');await frames();await evaluate('transcriptQa.answer("本次重发的新回答。")');await evaluate('transcriptQa.status("completed")');await frames();const after=await measure();check(retainedRows.every(r=>row(after,r.id)?.identity===r.identity),'repeated editing retains earlier message DOM',{width,attempt});check(after.rows.filter(r=>r.id==='user-1').length===1&&JSON.stringify(after.rows.slice(0,3).map(r=>r.id))===JSON.stringify(['user-0','answer-0','user-1']),'repeated editing retains canonical order without duplicates',{width,attempt});repeated.push({before,pending,after})}records.push({case:'repeated-edit-retained-history',width,repeated});
  await reset(4);await send('提交失败要恢复草稿');const rejectedPending=await measure();await stage(width+' submission rejects','transcriptQa.rejectSubmission()');const rejected=await measure();check(!rejected.rows.some(r=>r.optimistic)&&await evaluate('document.querySelector("#task-input").value.includes("提交失败要恢复草稿")'),'submission rejection removes pending row and restores the draft',{width,rejected});await send('恢复后再次发送');await commit();const recovered=await measure();natural(recovered,'recovered submission returns to natural tail');check(recovered.rows.filter(r=>r.id==='new-user-2').length===1,'a rejected submission can be retried once',{width,recovered});await evaluate('transcriptQa.status("completed")');records.push({case:'submission-rejection-recovery',width,rejectedPending,rejected,recovered});
  await reset(4);await send('失败后的重试不丢分支');await commit();await evaluate('transcriptQa.status("failed","Deterministic upstream failure")');await frames();await until(()=>evaluate('Boolean(document.querySelector(".conversation-failure-actions button"))'),'failure retry button');const failed=await measure();await stage(width+' failure retry click','document.querySelector(".conversation-failure-actions button").click()');await until(()=>evaluate('transcriptQa.pending().rewrite'),'failure retry pending');await evaluate('transcriptQa.commitRewrite()');await frames();await evaluate('transcriptQa.answer("重试后成功回复。")');await evaluate('transcriptQa.status("completed")');await frames();const retryDone=await measure();check(retryDone.rows.filter(r=>r.id==='new-user').length===1&&!await evaluate('Boolean(document.querySelector(".conversation-failure"))'),'failure retry keeps one input and clears the old failure',{width,retryDone});records.push({case:'failed-run-retry',width,failed,retryDone});
  await reset(4);await send('确认返回但未持久化就导航');await stage(width+' acknowledge before navigation','transcriptQa.ack()');const beforeNavigate=await measure();await reset(1);const afterNavigate=await measure();check(!afterNavigate.rows.some(r=>r.optimistic||r.text==='确认返回但未持久化就导航'),'conversation navigation clears the abandoned optimistic input',{width,afterNavigate});await send('新会话可以再次发送');await commit();await evaluate('transcriptQa.status("completed")');records.push({case:'navigate-during-pending-commit',width,beforeNavigate,afterNavigate});
  const runtime=[];for(const terminal of ['completed','failed','cancelled']){await reset(4);await send('仅状态变化不改变消息几何');await commit();await evaluate('transcriptQa.answer("固定的短回复。")');await frames();const before=await measure();if(terminal==='completed'){await stage(width+' runtime paused','transcriptQa.status("paused")');await stage(width+' runtime resumed','transcriptQa.status("running")')}const after=await stage(width+' runtime '+terminal,'transcriptQa.status('+JSON.stringify(terminal)+')');check(row(after.final,'new-answer')?.identity===row(before,'new-answer')?.identity,'runtime status retains the assistant DOM',{width,terminal});steady(after,m=>row(m,'new-user')?.documentTop,row(before,'new-user').documentTop,'runtime status retains user document position');runtime.push({terminal,before,after})}records.push({case:'runtime-outcomes-and-paused-resume',width,runtime});
  records.push(await runHeldReflow(width));
  for(const input of ['down-wheel','End']){await reset(4);await send('末批输出的滚动意图');await commit();await evaluate('transcriptQa.answer('+JSON.stringify('\\n\\n长回答内容。'.repeat(55))+')');await frames();const before=await measure();if(input==='down-wheel')await wheel(180);else{await evaluate('(()=>{const t=document.querySelector("#transcript");t.tabIndex=-1;t.focus({preventScroll:true})})()');await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'End',code:'End',windowsVirtualKeyCode:35});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'End',code:'End',windowsVirtualKeyCode:35})}const last=await stage(width+' final chunk after '+input,'transcriptQa.answer('+JSON.stringify('\\n\\n最终追加的一批内容。'.repeat(18))+');transcriptQa.status("completed")');await pause(350);const after=await measure();check(after.bottom<=2,'last chunk after '+input+' stays at the bottom without more events',{before,last,after});records.push({case:'tail-final-input',width,input,before,last,after})}
 }
 }
 if(!selectedScenario||selectedScenario==='continuation')for(const width of [1440,760])for(const overflow of [false,true]){
  window.setContentSize(width,900);await reset(overflow?4:0);await send('连续两轮中的第一轮');await commit();await stage('continuation phase','transcriptQa.phase()');await stage('continuation thought','transcriptQa.think("先核查项目。")');
  await stage('continuation commentary','transcriptQa.answer('+JSON.stringify(overflow?'中途说明。'.repeat(15):'中途说明。')+',"progress-answer")');await stage('continuation tool','transcriptQa.toolStarted()');await stage('continuation tool complete','transcriptQa.toolCompleted()');
  await stage('continuation final body','transcriptQa.answer('+JSON.stringify(overflow?'\\n\\n最终答复中的一个段落。'.repeat(25):'最后一段答复。')+',"final-answer")');const completed=await stage('continuation completed tree','transcriptQa.status("completed")');
  check(completed.final.geometry.flowRows.some(r=>r.className.includes('execution-process')&&!r.className.includes('is-open')),'completion immediately collapses the current process while retaining the final answer',{width,overflow,rows:completed.final.geometry.flowRows});
  await send('同会话立即发送第二轮');const optimistic=await stage(width+' continuation-'+overflow+' optimistic'),id='new-user-2',input=row(optimistic.final,id),offset=input.top;
  const ack=await stage(width+' continuation-'+overflow+' ack','transcriptQa.ack()');steady(ack,m=>row(m,id)?.top,offset,'continuation ACK preserves the new user viewport position');
  const canonical=await stage(width+' continuation-'+overflow+' canonical','transcriptQa.commitInput()');steady(canonical,m=>row(m,id)?.top,offset,'the already folded old run cannot move the second user message');
  check(row(canonical.final,id)?.identity===input.identity,'continuation adopts the same second user DOM',{width,overflow,optimistic:input,canonical:row(canonical.final,id)});
  records.push({case:'continuous-next-input-fold',width,overflow,completed,optimistic,ack,canonical});await shot(width+'-continuation-'+overflow);
 }

 if(selectedScenario==='font-reflow')for(const width of [1440,760]){window.setContentSize(width,900);records.push(await runHeldReflow(width))}
 if(!selectedScenario||selectedScenario==='focus')for(const width of [1440,760]){
  window.setContentSize(width,900);
  const setupTail=async()=>{await reset(4);await send('滚动焦点归因测试');await commit();return measure()};
  const actionSelector='[data-turn-id="new-user"] .message-action:last-child';
  const focusAction='document.querySelector('+JSON.stringify(actionSelector)+').focus({preventScroll:true})';
  const tailBefore=await setupTail(),tailFocused=await stage(width+' tail programmatic focus',focusAction);
  check(actionSamples(tailFocused).every(m=>m.viewportMode==='follow-tail'),'programmatic focus does not take tail ownership',{width,tailBefore,tailFocused});
  await evaluate('transcriptQa.answer("状态更新之后保持程序焦点。")');const tailStatus=await stage(width+' tail restore focus after status','transcriptQa.status("completed");'+focusAction);
  check(actionSamples(tailStatus).every(m=>m.viewportMode==='follow-tail'),'state restoration focus does not take tail ownership',{width,tailStatus});records.push({case:'programmatic-focus-tail',width,tailBefore,tailFocused,tailStatus});
  await reset(4);const holdBefore=await selectTurn('user-1');await edit('user-1','保持点击位置的编辑');await pressResend();await until(()=>evaluate('transcriptQa.pending().rewrite'),'focus hold rewrite');await evaluate('transcriptQa.commitRewrite()');await frames();const held=await measure(),heldOffset=row(held,'user-1').top;
  const holdFocused=await stage(width+' held input programmatic focus','document.querySelector("[data-turn-id=user-1] .message-action:last-child").focus({preventScroll:true})');
  check(actionSamples(holdFocused).every(m=>m.viewportMode==='hold-turn'),'programmatic focus does not cancel the held input anchor',{width,held,holdFocused});steady(holdFocused,m=>row(m,'user-1')?.top,heldOffset,'programmatic focus keeps the held pixel offset');await evaluate('transcriptQa.status("completed")');records.push({case:'programmatic-focus-hold',width,holdBefore,held,holdFocused});
  await setupTail();const point=await evaluate('(()=>{const b=document.querySelector('+JSON.stringify(actionSelector)+'),r=b.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2}})()');
  await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',...point});await cdp('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...point});
  const pointerBefore=await measure();const pointer=await stage(width+' native pointer focus','transcriptQa.answer("真实点击后追加回复以检验阅读权。")');check(pointer.final.viewportMode==='reading','native pointer focus takes reading ownership for the next output',{width,pointer});await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,x:point.x-80,y:point.y});records.push({case:'native-pointer-focus',width,pointer});
  await setupTail();await evaluate('document.querySelector("#inspector-toggle").focus({preventScroll:true})');let entered=false;
  for(let step=0;step<40;step++){await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});await frames(2);entered=await evaluate('document.querySelector("#transcript").contains(document.activeElement)');if(entered)break}
  const tabEntered=await stage(width+' real Tab enters transcript','transcriptQa.answer("真实Tab后追加回复以检验阅读权。")');check(entered&&tabEntered.final.viewportMode==='reading','native Tab into transcript takes reading ownership',{width,entered,tabEntered});
  await setupTail();await evaluate(focusAction);await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  const outside=await evaluate('!document.querySelector("#transcript").contains(document.activeElement)');const returned=await stage(width+' Tab outside then program focus returns',focusAction);
  check(outside&&actionSamples(returned).every(m=>m.viewportMode==='follow-tail'),'a Tab consumed outside cannot misclassify later programmatic focus',{width,outside,returned});records.push({case:'native-tab-focus-attribution',width,tabEntered,outside,returned});
  const beforeReset=await setupTail();await cdp('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,x:beforeReset.rect.right-15,y:beforeReset.rect.top+20});await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,x:beforeReset.rect.right-15,y:beforeReset.rect.top+20});await reset(4);
  const resetFocus=await stage(width+' reset clears old focus intent','document.querySelector("[data-turn-id=user-3] .message-action:last-child").focus({preventScroll:true})');check(actionSamples(resetFocus).every(m=>m.viewportMode==='follow-tail'),'scope reset cannot reuse an old pointer focus window',{width,resetFocus});records.push({case:'focus-window-reset',width,resetFocus});
 }
 if(!selectedScenario||selectedScenario==='spacing')for(const width of [1440,760]){
  window.setContentSize(width,900);await reset(4);await send('消息底部到输入框的间距回归');await commit();
  const spacing=m=>({gap:m.geometry.composer.top-m.geometry.transcript.top-m.geometry.tail.bottom,reserve:m.spacers.filter(s=>s.className.includes('transcript-viewport-reserve')).reduce((sum,s)=>sum+s.height,0),mode:m.viewportMode,bottom:m.bottom,tail:m.geometry.tail,composer:m.geometry.composer,composerInput:m.geometry.composerInput});
  const initial=await measure(),expectedGap=spacing(initial).gap,steps=[];
  check(Math.abs(expectedGap-24)<=2,'overflowing conversation keeps a compact 24px last-row to composer gap',{width,expectedGap,targetGap:24});
  check(initial.scrollHeight>initial.clientHeight+500,'spacing fixture overflows before any output',{width,initial});
  const stableTail=(value,label)=>{
   const samples=actionSamples(value).filter(m=>m.geometry.tail&&m.geometry.composer),measured=samples.map(spacing),last=spacing(value.final);
   check(samples.length>0&&measured.every(m=>Math.abs(m.gap-expectedGap)<=2),label+' keeps the last row to composer gap',{width,expectedGap,measured,last});
   check(samples.length>0&&measured.every(m=>m.reserve<=2),label+' has no artificial tail reserve',{width,measured,last});
   steps.push({label,expectedGap,measured,last});return last;
  };
  stableTail(await stage(width+' spacing committed user'),'committed user');
  stableTail(await stage(width+' spacing waiting','transcriptQa.phase()'),'waiting phase');
  stableTail(await stage(width+' spacing thought','transcriptQa.think("核对执行记录与底部间距。")'),'thought stream');
  const processText=Array.from({length:22},(_,index)=>'执行过程第 '+(index+1)+' 段：展开查看时保留触发器位置，不强制追随末尾。').join(String.fromCharCode(10,10));
  stableTail(await stage(width+' spacing progress','transcriptQa.answer('+JSON.stringify(processText)+',"progress-answer")'),'assistant progress stream');
  stableTail(await stage(width+' spacing tool','transcriptQa.toolStarted()'),'tool start');
  stableTail(await stage(width+' spacing tool complete','transcriptQa.toolCompleted()'),'tool completion');
  stableTail(await stage(width+' spacing final stream','transcriptQa.answer("最终答复保持一小段正文，已完成过程的展开按钮应在视口内。","final-answer")'),'assistant final stream');
  stableTail(await stage(width+' spacing terminal','transcriptQa.status("completed")'),'assistant stream to completed');
  const processPoint=()=>evaluate('(()=>{const t=document.querySelector("#transcript"),v=t.getBoundingClientRect(),e=[...t.querySelectorAll(".execution-process-trigger")].at(-1);if(!e)throw new Error("No completed process trigger");const r=e.getBoundingClientRect();return{x:r.x+Math.min(r.width/2,120),y:r.y+r.height/2,top:r.top-v.top,bottom:r.bottom-v.top,visible:r.top>=v.top&&r.bottom<=v.bottom,expanded:e.getAttribute("aria-expanded")==="true"}})()');
  const toggleProcess=async label=>{
   const point=await processPoint();check(point.visible,label+' uses a visible process trigger',{width,point});
   assert.ok(point.visible,'The native pointer must hit the visible process trigger');
   await evaluate('transcriptQa.startTrace('+JSON.stringify(label)+')');
   await cdp('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,x:point.x,y:point.y});await frames(2);
   const pointerDown=await measure();
   await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,x:point.x,y:point.y});
   await evaluate('transcriptQa.markTraceAction()');await frames(24);
   const trace=await evaluate('transcriptQa.stopTrace()');traces.push(trace);const final=await measure(),after=await processPoint();
   check(after.expanded!==point.expanded,label+' toggles the completed process through native mouse input',{width,point,after});
   return{label,samples:trace.samples,final,pointerDown,point,after};
  };
  // Expanding a completed process is an explicit reading action. Its trigger
  // stays visible while the final answer may move below the viewport.
  const processTop=m=>m.geometry.flowRows.filter(r=>r.className.includes('execution-process')).at(-1)?.top;
  const opened=await toggleProcess(width+' spacing native process expand');
  steady(opened,processTop,opened.point.top,'expansion keeps the clicked process line');
  check(opened.after.visible&&opened.final.viewportMode==='reading'&&opened.final.geometry.tail.bottom>opened.final.clientHeight,'large process expansion keeps its trigger visible and suspends tail following',{width,opened});
  check(actionSamples(opened).every(m=>spacing(m).reserve<=2),'process expansion reads natural content without an artificial tail reserve',{width,opened});
  const closed=await toggleProcess(width+' spacing native process collapse'),closedSpacing=spacing(closed.final);
  check(closedSpacing.mode==='follow-tail'&&Math.abs(closedSpacing.gap-expectedGap)<=2&&closedSpacing.reserve<=2&&closedSpacing.bottom<=2,'collapse naturally returns to the tail and restores its composer gap',{width,expectedGap,closedSpacing});
  steps.push({label:'native process collapse returns to tail',expectedGap,measured:actionSamples(closed).map(spacing),last:closedSpacing});
  check(opened.pointerDown.activeElement.className.includes('execution-process-trigger')&&opened.pointerDown.focusEvents.some(event=>event.type==='focusin'&&event.trusted&&event.inTranscript),'native pointer focuses the process before its click handler runs',{width,opened:opened.pointerDown,closed:closed.pointerDown});
  stableTail(await stage(width+' spacing same snapshot','transcriptQa.replay()'),'same snapshot replay');
  const setDraft=text=>'(()=>{const i=document.querySelector("#task-input");i.value='+JSON.stringify(text)+';i.dispatchEvent(new Event("input",{bubbles:true}))})()';
  const beforeDraft=await measure(),multiline=await stage(width+' spacing multiline draft',setDraft(Array.from({length:8},(_,index)=>'多行草稿第 '+(index+1)+' 行。').join(String.fromCharCode(10))));
  stableTail(multiline,'multiline composer growth');check(multiline.final.geometry.composerInput.height>beforeDraft.geometry.composerInput.height+40,'multiline draft actually grows the input',{width,before:beforeDraft.geometry.composerInput,after:multiline.final.geometry.composerInput});
  stableTail(await stage(width+' spacing clear draft',setDraft('')),'composer clear');
  await evaluate('transcriptQa.startTrace("spacing-height-resize")');window.setContentSize(width,700);await evaluate('transcriptQa.markTraceAction()');await frames(24);const shorterTrace=await evaluate('transcriptQa.stopTrace()');traces.push(shorterTrace);stableTail({samples:shorterTrace.samples,final:await measure()},'window height reduction');
  window.setContentSize(width,900);stableTail(await stage(width+' spacing window height restored'),'window height restoration');
  await shot(width+'-spacing-tail');
  // A real upward wheel takes reading ownership. A disclosure click must keep
  // its clicked line in place; subsequent layout changes retain its paragraph.
  const tailBeforeReading=await measure(),triggerBeforeReading=await processPoint(),readingDelta=Math.min(120,Math.floor(tailBeforeReading.clientHeight-triggerBeforeReading.bottom-16));
  assert.ok(readingDelta>20,'The fixture must allow an upward wheel while leaving 16px below the process trigger');
  await wheel(-readingDelta);const readingBefore=await measure();check(readingBefore.viewportMode==='reading'&&readingBefore.bottom>Math.max(20,readingDelta-2),'upward wheel actually leaves the tail',{width,readingDelta,triggerBeforeReading,readingBefore});
  const readingOpen=await toggleProcess(width+' spacing reading process expand');steady(readingOpen,processTop,readingOpen.point.top,'reading expansion keeps the clicked process line');
  const readingClosed=await toggleProcess(width+' spacing reading process collapse');steady(readingClosed,processTop,readingClosed.point.top,'reading collapse keeps the clicked process line');
  const anchor=await captureParagraph(),readingReplay=await stage(width+' spacing reading replay','transcriptQa.replay()'),afterReplay=await paragraph();check(Boolean(anchor&&afterReplay)&&Math.abs(afterReplay.top-anchor.top)<=2,'same snapshot preserves the reading paragraph',{width,anchor,afterReplay});
  const readingDraft=await stage(width+' spacing reading composer growth',setDraft(Array.from({length:5},()=> '上翻后调整输入框。').join(String.fromCharCode(10)))),afterDraft=await paragraph();check(Boolean(anchor&&afterDraft)&&Math.abs(afterDraft.top-anchor.top)<=2,'composer reflow preserves the reading paragraph',{width,anchor,afterDraft});
  const readingClear=await stage(width+' spacing reading composer clear',setDraft('')),afterClear=await paragraph();check(Boolean(anchor&&afterClear)&&Math.abs(afterClear.top-anchor.top)<=2,'composer clear preserves the reading paragraph',{width,anchor,afterClear});
  records.push({case:'composer-tail-spacing',width,expectedGap,steps,opened,closed,readingDelta,triggerBeforeReading,readingBefore,readingOpen,readingClosed,anchor,readingReplay,afterReplay,readingDraft,afterDraft,readingClear,afterClear});await shot(width+'-spacing-reading');
  if(width===1440){
   const navigation=await stage(width+' spacing navigate near end','(()=>{const marker=[...document.querySelectorAll(".conversation-navigator-marker")].at(-1);if(!marker)throw new Error("Missing near-end navigation marker");marker.click()})()'),navigationRow=row(navigation.final,'new-user'),navigationSpacing=spacing(navigation.final);
   check(navigation.final.viewportMode==='reading'&&navigationRow.top>14&&navigationSpacing.bottom<=2&&navigationSpacing.reserve<=2,'near-end navigation clamps to natural content while retaining reading ownership',{width,navigationRow,navigationSpacing});
   const navigationReplay=await stage(width+' spacing near-end navigation replay','transcriptQa.replay()');steady(navigationReplay,m=>row(m,'new-user')?.top,navigationRow.top,'near-end navigation replay keeps its actual clamped position');
   check(navigationReplay.final.viewportMode==='reading','snapshot replay does not turn near-end navigation into following',{width,navigationReplay});
   const shrunk=await stage(width+' spacing reading content shrinks','transcriptQa.font("times","small")'),shrunkRow=row(shrunk.final,'new-user'),shrunkSpacing=spacing(shrunk.final);
   check(shrunk.final.viewportMode==='reading'&&shrunkSpacing.reserve<=2&&shrunkSpacing.bottom<=2,'content shrink stays within the natural end without taking reading ownership',{width,shrunkSpacing,shrunkRow});
   const grown=await stage(width+' spacing reading content grows again','transcriptQa.font("times","default")');steady(grown,m=>row(m,'new-user')?.top,shrunkRow.top,'growth keeps the rebased visible position instead of revisiting an obsolete anchor');
   check(grown.final.viewportMode==='reading'&&spacing(grown.final).reserve<=2,'growth after a reading clamp remains reading without a reserve',{width,grown:spacing(grown.final)});
   records.push({case:'near-end-navigation-and-reading-reflow',width,navigation,navigationRow,navigationSpacing,navigationReplay,shrunk,shrunkRow,shrunkSpacing,grown});
  }
  await reset(0);await send('短对话保持顶部排列');await commit();await stage(width+' spacing short answer','transcriptQa.answer("简短回复。");transcriptQa.status("completed")');
  const short=await measure(),firstShort=row(short,'new-user'),shortSpacing=spacing(short);
  check(short.scrollHeight<=short.clientHeight+2&&short.scrollTop<=2&&Math.abs(firstShort.top-short.paddingTop-32)<=2,'short conversation keeps its first message at the top with the 32px first-row gap',{width,short,firstShort});
  check(shortSpacing.reserve<=2&&shortSpacing.gap>expectedGap+80,'short conversation leaves natural free space instead of bottom alignment',{width,expectedGap,shortSpacing});
  records.push({case:'short-conversation-top-alignment',width,short,firstShort,shortSpacing});await shot(width+'-spacing-short-top');
 }
 check(errors.length===0,'renderer console errors',errors);
 const report={ok:failures.length===0,contract:'v3 natural send; preserve visible edit click offset; unchanged waiting/thought/footer lines; compact body-to-tool flow',mode:${JSON.stringify(rendererDirectory ? 'packaged-renderer' : 'source')},records,traces,failures,errors,nativeCapture:true};
 writeFileSync(join(output,'result.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({ok:report.ok,cases:records.length,failures:failures.length,firstFailures:failures.slice(0,18).map(f=>f.label),consoleErrors:errors,output},null,2));window.destroy();app.exit(report.ok?0:1);
}).catch(async error=>{try{if(window&&!window.isDestroyed()){writeFileSync(join(output,'failure.png'),(await window.webContents.capturePage()).toPNG());writeFileSync(join(output,'failure.json'),JSON.stringify({error:String(error.stack||error),records,failures,errors,traces,html:await window.webContents.executeJavaScript('document.body.innerHTML').catch(()=>null)},null,2))}}catch(reportError){console.error('Could not persist QA failure evidence:',reportError)}finally{console.error(error.stack||error);app.exit(1)}});
`)

const require = createRequire(import.meta.url), env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
await rm(join(output, 'result.json'), { force: true })
let launchError
try { const run = await promisify(execFile)(require('electron'), [launcher], { env, timeout: 180_000, maxBuffer: 8 * 1024 * 1024 }); process.stdout.write(run.stdout) }
catch (error) { if (error.stdout) process.stdout.write(error.stdout); if (error.stderr) process.stderr.write(error.stderr); launchError = error }
const report = await readFile(join(output, 'result.json'), 'utf8').then(JSON.parse).catch(() => { throw launchError || new Error('The renderer did not write a QA result') })
if (report.ok) await Promise.all(['failure.json', 'failure.png'].map(name => rm(join(output, name), { force: true })))
if (!baseline) assert.ok(report.ok, `${report.failures.length} viewport assertions failed; see ${join(output, 'result.json')}`)
