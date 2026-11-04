/** Full production workbench: an empty React timeline must retain the centered home. */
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
 const measure=()=>evaluate('(()=>{const main=document.querySelector("#main-scroll"),welcome=document.querySelector(".welcome-block"),composer=document.querySelector("#composer-card"),suggestions=document.querySelector("#home-task-starters"),input=document.querySelector("#task-input"),transcript=document.querySelector("#transcript"),control=transcript.querySelector("[data-execution-react-root]");const shown=e=>Boolean(e&&!e.hidden&&getComputedStyle(e).display!=="none"&&e.getBoundingClientRect().height>0);return{conversation:main.classList.contains("conversation-mode"),main:main.getBoundingClientRect().toJSON(),welcome:welcome.getBoundingClientRect().toJSON(),composer:composer.getBoundingClientRect().toJSON(),input:input.getBoundingClientRect().toJSON(),suggestions:suggestions.getBoundingClientRect().toJSON(),welcomeVisible:shown(welcome),suggestionsVisible:shown(suggestions),templateCount:suggestions.querySelectorAll("[data-home-task]").length,controlHidden:Boolean(control?.hidden),messageCount:transcript.querySelectorAll("[data-turn-id]").length,transcriptDisplay:getComputedStyle(transcript).display}})()');
 const checkHome=(state,label)=>{
  assert.equal(state.conversation,false,label+': empty task stays on home');
  assert.equal(state.welcomeVisible,true,label+': welcome is visible');
  assert.equal(state.suggestionsVisible,true,label+': default suggestions are visible');
  assert.equal(state.templateCount,1,label+': one current default suggestion');
  assert.equal(state.controlHidden,true,label+': React control remains mounted and hidden');
  assert.equal(state.messageCount,0,label+': no messages');
  assert.ok(state.composer.top>state.main.top+state.main.height*.15,label+': composer is below the top region');
  assert.ok(state.composer.bottom<state.main.bottom-state.main.height*.1,label+': composer is centered rather than docked at the bottom');
  assert.ok(Math.abs(state.input.top+state.input.height/2-(state.main.top+state.main.height/2))<state.main.height*.25,label+': input is in the middle region');
 };
 window.webContents.on('console-message',event=>{if(event.level==='error'&&!event.message.includes('Electron Security Warning'))errors.push(event.message)});
 await window.loadFile(join(output,'index.html'));await until('Boolean(window.transcriptQa)');await frames(16);
 const initial=await measure();checkHome(initial,'initial empty task');records.push({case:'initial-empty',state:initial});
 for(const theme of ['light','dark'])for(const [width,height]of [[1440,900],[1000,740],[760,820]]){
  window.setSize(width,height);await evaluate('document.documentElement.dataset.theme='+JSON.stringify(theme));await frames(12);
  await evaluate('transcriptQa.reset(0)');await frames(12);const empty=await measure();checkHome(empty,theme+' '+width);records.push({case:'empty-home',theme,width,height,state:empty});
  await writeFileSync(join(output,theme+'-'+width+'-empty-home.png'),(await window.webContents.capturePage()).toPNG());
 }
 window.setSize(1440,900);await evaluate('document.documentElement.dataset.theme="light";transcriptQa.reset(0)');await frames(12);
 // Internal DOM ownership is independent from product content, including virtual spacers.
 await evaluate('(()=>{const spacer=document.createElement("div");spacer.dataset.executionOwned="true";spacer.dataset.executionSpacer="before";spacer.id="empty-home-qa-spacer";spacer.style.height="200px";document.querySelector("#transcript").append(spacer);transcriptQa.reset(0)})()');await frames(12);const internal=await measure();checkHome(internal,'internal spacer');records.push({case:'internal-spacer-is-not-content',state:internal});await evaluate('document.querySelector("#empty-home-qa-spacer").remove()');
 await evaluate('document.querySelector("[data-home-task]").click()');await frames();
 assert.ok(await evaluate('document.querySelector("#task-input").value.trim().length>0'),'suggestion fills the centered input');
 assert.equal(await evaluate('document.querySelector("#main-scroll").classList.contains("conversation-mode")'),false,'filling a draft does not open conversation mode');
 await evaluate('(()=>{const input=document.querySelector("#task-input");input.value="空首页切换验证";input.dispatchEvent(new Event("input",{bubbles:true}));document.querySelector("#run-button").click()})()');
 await until('transcriptQa.pending().submit');await frames();assert.equal((await measure()).conversation,true,'optimistic input is real content');
 await evaluate('transcriptQa.ack();transcriptQa.commitInput()');await frames(12);await evaluate('transcriptQa.answer("收到");transcriptQa.status("completed")');await frames(12);
 const conversation=await measure();assert.equal(conversation.conversation,true,'canonical messages retain conversation mode');assert.equal(conversation.suggestionsVisible,false,'suggestions hide during conversation');records.push({case:'conversation-mode',state:conversation});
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
