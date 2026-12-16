/** Verify the new-task welcome and bottom composer across the first send. */
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { repositoryRoot, workspaceSourceAliases } from './workspace-packages.mjs'

const output = resolve(process.argv.find(value => value.startsWith('--output='))?.slice(9)
  || join(repositoryRoot, 'apps/desktop/generated/empty-home-ui-qa'))
const fixture = join(repositoryRoot, 'scripts/transcript-stability-fixture.ts')
await mkdir(output, { recursive: true })
await build({
  entryPoints: [fixture], bundle: true, format: 'iife', platform: 'browser',
  outfile: join(output, 'fixture.js'), loader: { '.woff': 'file', '.wasm': 'file', '.webp': 'file', '.png': 'file' },
  alias: Object.fromEntries(workspaceSourceAliases().map(entry => [entry.find, entry.replacement])), logLevel: 'warning',
  plugins: [{ name: 'start-with-empty-session', setup(build) {
    build.onLoad({ filter: /transcript-stability-fixture\.ts$/ }, async args => {
      if (args.path !== fixture) return undefined
      const source = await readFile(fixture, 'utf8')
      const contents = source.replace("snapshot = buildSnapshot('transcript-0', 4)", "snapshot = buildSnapshot('transcript-0', 0)")
      assert.notEqual(contents, source, 'the deterministic bridge must start with an empty session')
      return { contents, loader: 'ts', resolveDir: dirname(fixture) }
    })
  } }, { name: 'unused-editor-worker', setup(build) {
    build.onResolve({ filter: /\?worker&inline$/ }, args => ({ path: args.path, namespace: 'home-qa-unused-worker' }))
    build.onLoad({ filter: /.*/, namespace: 'home-qa-unused-worker' }, () => ({ contents: 'export default class UnusedEditorWorker {}', loader: 'js' }))
  } }],
})
await writeFile(join(output, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="fixture.css"></head><body><div id="app"></div><script>localStorage.setItem("fluxagent.interface-language","zh-CN");localStorage.setItem("fluxagent.desktop.ui",JSON.stringify({completionSound:false}));</script><script src="fixture.js"></script></body></html>')
const launcher = join(output, 'launch.cjs')
await writeFile(launcher, `
const assert=require('node:assert/strict');const{app,BrowserWindow}=require('electron');const{writeFileSync}=require('node:fs');const{join}=require('node:path');
const output=${JSON.stringify(output)},records=[],errors=[];let window;
app.setPath('userData',join(output,'profile-'+process.pid));
app.whenReady().then(async()=>{
 window=new BrowserWindow({show:false,width:1440,height:900,webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}});
 const evaluate=expression=>window.webContents.executeJavaScript(expression,true);
 const frames=async(count=8)=>evaluate('new Promise(resolve=>{let remaining='+count+';const tick=()=>--remaining?requestAnimationFrame(tick):resolve();requestAnimationFrame(tick)})');
 const until=async expression=>{for(let i=0;i<100;i++){if(await evaluate(expression))return;await new Promise(resolve=>setTimeout(resolve,30))}throw new Error('Timeout: '+expression)};
 const measure=()=>evaluate('(()=>{const q=s=>document.querySelector(s),box=s=>q(s).getBoundingClientRect().toJSON(),transcript=q("#transcript"),mainStyle=getComputedStyle(q("#main-scroll"));return{conversation:q("#main-scroll").classList.contains("conversation-mode"),main:box("#main-scroll"),mainPaddingTop:parseFloat(mainStyle.paddingTop),mainPaddingBottom:parseFloat(mainStyle.paddingBottom),workspace:box("#composer-start-context"),stack:box(".composer-stack"),composer:box("#composer-card"),input:box("#task-input"),tools:box("#conversation-tools"),welcome:box("#welcome-block"),mark:box(".welcome-brand-mark"),title:box(".welcome-product-name"),description:box(".welcome-description"),templateElements:document.querySelectorAll("#home-task-starters, #fluxbot-toggle, [data-home-task]").length,controlHidden:Boolean(transcript.querySelector("[data-execution-react-root]")?.hidden),messageCount:transcript.querySelectorAll("[data-turn-id]").length,transcriptDisplay:getComputedStyle(transcript).display}})()');
 const checkHome=(state,label)=>{
  assert.equal(state.conversation,false,label+': empty task stays on home');
  assert.ok(state.mark.width>=48&&state.mark.height>=48&&state.mark.bottom<=state.title.top,label+': brand icon is centered above the product name');
  assert.ok(state.title.height>0&&state.description.height>0&&state.welcome.bottom<state.workspace.top,label+': title and description are above the composer group');
  assert.equal(state.templateElements,0,label+': template card and toolbar switch are absent from the DOM');
  assert.equal(state.controlHidden,true,label+': React control remains mounted and hidden');
  assert.equal(state.messageCount,0,label+': no messages');
  assert.ok(state.workspace.top<state.composer.top&&state.workspace.bottom>=state.composer.top,label+': execution and workspace toolbar joins the top of the composer');
  assert.ok(state.workspace.left>state.composer.left&&state.workspace.right<state.composer.right,label+': toolbar is inset on both sides');
  assert.ok(Math.abs((state.stack.left+state.stack.right-state.main.left-state.main.right)/2)<=1,label+': composer group is horizontally centered');
  assert.ok(Math.abs((state.welcome.top+state.welcome.bottom-state.main.top-state.mainPaddingTop-state.stack.top)/2)<=1,label+': welcome is centered above the composer');
  assert.ok(Math.abs(state.main.bottom-state.mainPaddingBottom-state.stack.bottom)<=1,label+': homepage composer is docked at the bottom');
  assert.equal(state.tools.width,0,label+': hidden conversation tools take up no space');
 };
 const checkDock=(state,label)=>{
  assert.equal(state.conversation,true,label+': submitted task uses conversation mode');
  assert.equal(state.welcome.height,0,label+': welcome is hidden in conversation mode');
  assert.ok(state.tools.width>0,label+': conversation tools now occupy the right rail');
  assert.equal(state.workspace.height,0,label+': the execution location and workspace toolbar is hidden');
  assert.ok(state.main.bottom-state.stack.bottom<=24,label+': composer is docked at the bottom');
 };
 window.webContents.on('console-message',event=>{if(event.level==='error'&&!event.message.includes('Electron Security Warning'))errors.push(event.message)});
 await window.loadFile(join(output,'index.html'));await until('Boolean(window.transcriptQa)');await frames(16);
 const singleLineHeight=await evaluate('(()=>{const style=getComputedStyle(document.querySelector("#task-input"));return parseFloat(style.lineHeight)+parseFloat(style.paddingTop)+parseFloat(style.paddingBottom)})()');
 const checkSingleLine=(state,label)=>{
  assert.ok(Math.abs(state.input.height-singleLineHeight)<=1,label+': input fits one line');
  assert.ok(state.composer.height>=96&&state.composer.height<=104,label+': home card leaves room between text and controls');
 };
 const initial=await measure();checkHome(initial,'initial empty task');checkSingleLine(initial,'initial empty task');records.push({case:'initial-empty',state:initial});
 for(const theme of ['light','dark'])for(const [width,height]of [[1440,900],[1000,740],[760,820]]){
  window.setSize(width,height);await evaluate('document.documentElement.dataset.theme='+JSON.stringify(theme));await frames(12);
  await evaluate('transcriptQa.reset(0)');await frames(12);const empty=await measure();checkHome(empty,theme+' '+width);checkSingleLine(empty,theme+' '+width);records.push({case:'empty-home',theme,width,height,state:empty});
  await writeFileSync(join(output,theme+'-'+width+'-empty-home.png'),(await window.webContents.capturePage()).toPNG());
 }
 window.setSize(1440,900);await evaluate('document.documentElement.dataset.theme="light";transcriptQa.reset(0)');await frames(12);
 // Internal DOM ownership is independent from product content, including virtual spacers.
 await evaluate('(()=>{const spacer=document.createElement("div");spacer.dataset.executionOwned="true";spacer.dataset.executionSpacer="before";spacer.id="empty-home-qa-spacer";spacer.style.height="200px";document.querySelector("#transcript").append(spacer);transcriptQa.reset(0)})()');await frames(12);const internal=await measure();checkHome(internal,'internal spacer');records.push({case:'internal-spacer-is-not-content',state:internal});await evaluate('document.querySelector("#empty-home-qa-spacer").remove()');
 const setDraft=text=>evaluate('(()=>{const input=document.querySelector("#task-input");input.focus();input.value='+JSON.stringify(text)+';input.dispatchEvent(new Event("input",{bubbles:true}))})()');
 await setDraft(['空首页切换验证','第二行'].join(String.fromCharCode(10)));await frames();
 const multiline=await measure();checkHome(multiline,'typing two lines');
 assert.ok(multiline.input.height>singleLineHeight*1.8,'two lines expand the home input');
 records.push({case:'multiline-home-draft',state:multiline});
 await setDraft('空首页切换验证');await frames();
 const draft=await measure();checkHome(draft,'editing back to one line');checkSingleLine(draft,'editing back to one line');records.push({case:'draft-stays-on-home',state:draft});
 await evaluate('document.querySelector("#run-button").click()');
 await until('transcriptQa.pending().submit');await frames();const sending=await measure();checkDock(sending,'optimistic first send');records.push({case:'first-send-pending',state:sending});
 await evaluate('transcriptQa.ack();transcriptQa.commitInput()');await frames(12);await evaluate('transcriptQa.answer("收到");transcriptQa.status("completed")');await frames(12);
 const conversation=await measure();checkDock(conversation,'canonical messages');assert.equal(conversation.templateElements,0,'template card and toolbar switch stay absent during conversation');records.push({case:'conversation-mode',state:conversation});
 await writeFileSync(join(output,'conversation-mode.png'),(await window.webContents.capturePage()).toPNG());
 await evaluate('transcriptQa.reset(0)');await frames(16);const returned=await measure();checkHome(returned,'return to empty task');records.push({case:'return-to-empty',state:returned});
 await writeFileSync(join(output,'returned-empty-home.png'),(await window.webContents.capturePage()).toPNG());
 assert.deepEqual(errors,[],'renderer console errors');
 const report={ok:true,records,errors,note:'Complete production workbench and React timeline with an isolated deterministic bridge; actual Electron geometry and screenshots. No live model or user data.'};
 writeFileSync(join(output,'result.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({ok:true,records:records.length,output},null,2));window.destroy();app.exit(0);
}).catch(async error=>{if(window&&!window.isDestroyed())writeFileSync(join(output,'failure.png'),(await window.webContents.capturePage()).toPNG());writeFileSync(join(output,'result.json'),JSON.stringify({ok:false,error:String(error.stack||error),records,errors},null,2));console.error(error.stack||error);app.exit(1)});
`)
const require = createRequire(import.meta.url), env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const run = await promisify(execFile)(require('electron'), [launcher], { env, timeout: 90_000, maxBuffer: 1024 * 1024 }).catch(error => {
  if (error.stdout) process.stdout.write(error.stdout)
  if (error.stderr) process.stderr.write(error.stderr)
  throw error
})
process.stdout.write(run.stdout)
