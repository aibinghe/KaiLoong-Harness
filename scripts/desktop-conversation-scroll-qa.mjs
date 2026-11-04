/* eslint-disable no-await-in-loop -- Navigation and scroll frames are deliberately sequential. */
/** Full workbench source bundle, isolated bridge fixture, real Electron wheel/sidebar input.
 * node scripts/desktop-conversation-scroll-qa.mjs --output=apps/desktop/generated/scroll-delivery/qa
 * --baseline=apps/desktop/generated/scroll-delivery/baseline-workbench.ts compares pre-fix source.
 */
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { repositoryRoot, workspaceSourceAliases } from './workspace-packages.mjs'

const argument = name => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3)
const output = resolve(argument('output') || join(repositoryRoot, 'apps/desktop/generated/scroll-delivery/qa'))
const baseline = argument('baseline') && resolve(argument('baseline'))
await mkdir(output, { recursive: true })
const workbench = join(repositoryRoot, 'apps/desktop/renderer/workbench.ts')
const original = baseline ? await readFile(baseline, 'utf8') : null
const result = await build({ entryPoints: [join(repositoryRoot, 'scripts/fixtures/conversation-scroll.ts')], bundle: true, format: 'iife', globalName: 'scrollQa', platform: 'browser', write: true, metafile: true,
  outfile: join(output, 'fixture.js'), loader: { '.woff': 'file', '.wasm': 'file', '.webp': 'file', '.png': 'file' },
  alias: Object.fromEntries(workspaceSourceAliases().map(entry => [entry.find, entry.replacement])),
  plugins: [
    { name: 'unused-editor-worker', setup(build) {
      // Vite's inline-worker syntax is outside this source harness. Opening an
      // editor must fail explicitly rather than silently exercising a stub.
      build.onResolve({ filter: /\?worker&inline$/ }, args => ({ path: args.path, namespace: 'qa-unused-worker' }))
      build.onLoad({ filter: /.*/, namespace: 'qa-unused-worker' }, () => ({ contents: 'export default class UnusedEditorWorker { constructor() { throw new Error("Editor worker is outside conversation-scroll QA") } }', loader: 'js' }))
    } },
    ...(baseline ? [{ name: 'baseline-workbench', setup(build) { build.onLoad({ filter: /\/renderer\/workbench\.ts$/ }, async args => args.path === workbench ? { contents: original, loader: 'ts', resolveDir: join(repositoryRoot, 'apps/desktop/renderer') } : undefined) } }] : []),
  ],
})
const digest = contents => createHash('sha256').update(contents).digest('hex')
await writeFile(join(output, 'manifest.json'), JSON.stringify({ createdAt: new Date().toISOString(), baseline: baseline && basename(baseline), workbenchSha256: digest(original || await readFile(workbench)), bundleSha256: digest(await readFile(join(output, 'fixture.js'))), inputs: Object.fromEntries(await Promise.all(Object.keys(result.metafile.inputs).filter(path => !path.startsWith('qa-unused-worker:')).map(async path => [path, digest(path === 'apps/desktop/renderer/workbench.ts' && original ? original : await readFile(resolve(repositoryRoot, path)))]))) }, null, 2))
await writeFile(join(output, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="fixture.css"></head><body><div id="app"></div><script>localStorage.setItem("fluxagent.interface-language","zh-CN");localStorage.setItem("fluxagent.desktop.ui",JSON.stringify({font:"times",completionSound:false}));</script><script src="fixture.js"></script></body></html>')
const launcher = join(output, 'launch.cjs')
await writeFile(launcher, `
const assert=require('node:assert/strict');const{app,BrowserWindow}=require('electron');const{writeFileSync}=require('node:fs');const{join}=require('node:path');
app.setPath('userData',${JSON.stringify(join(output, 'profile'))});
let window;const records=[],errors=[];
app.whenReady().then(async()=>{
 window=new BrowserWindow({show:false,width:1440,height:900,webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}});
 window.webContents.on('console-message',event=>{if(event.level==='error')errors.push(event.message)});window.webContents.on('render-process-gone',(_event,details)=>errors.push(JSON.stringify(details)));
 await window.loadFile(${JSON.stringify(join(output, 'index.html'))});
 window.webContents.debugger.attach('1.3');const cdp=(method,params={})=>window.webContents.debugger.sendCommand(method,params);
 const evaluate=expression=>window.webContents.executeJavaScript(expression);
 const frames=async(count=3)=>{for(let i=0;i<count;i++)await evaluate('new Promise(resolve=>requestAnimationFrame(resolve))')};
 const measure=()=>evaluate('scrollQa.measure()');
 const capture=async name=>writeFileSync(join(${JSON.stringify(output)},name+'.png'),(await window.webContents.capturePage()).toPNG());
 const until=async(check,label)=>{const limit=Date.now()+10000;while(Date.now()<limit){if(await check())return;await new Promise(r=>setTimeout(r,30))}throw new Error('Timed out: '+label)};
 await until(()=>evaluate('document.querySelectorAll(".conversation[data-conversation-id]").length>=5 && !document.querySelector("#app").classList.contains("account-required")'),'complete workbench mount');await frames(8);
 const click=async point=>{await cdp('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...point});await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...point})};
 const switchTo=async id=>{await evaluate('if(!document.querySelector('+JSON.stringify('.conversation[data-conversation-id='+id+']')+'))document.querySelector(".workspace-task-overflow[aria-expanded=false]")?.click()');await frames(14);const point=await evaluate('scrollQa.sidebarButton('+JSON.stringify(id)+')');await click(point);await until(()=>evaluate('scrollQa.measure().selected==='+JSON.stringify(id)+' && document.querySelector(".conversation.active").dataset.conversationId==='+JSON.stringify(id)),'sidebar switch '+id);await frames(10);return measure()};
 const scrollUp=async()=>{const m=await measure();await cdp('Input.dispatchMouseEvent',{type:'mouseWheel',x:m.bounds.x+m.bounds.width/2,y:m.bounds.y+Math.min(220,m.bounds.height/2),deltaX:0,deltaY:-700});await frames(8);const scrolled=await measure();assert.ok(scrolled.distance>600,'user wheel moved above latest content');return scrolled};
 for(const width of [1440,760]){
  window.setContentSize(width,900);await frames(8);
  for(const status of ['partial','completed','failed','interrupted','running']){
   await switchTo('source');const before=await scrollUp();const opened=await switchTo(status);const record={width,status,before,opened};records.push(record);await capture(width+'-'+status+'-opened');
   assert.ok(opened.scrollHeight>opened.clientHeight+1000,'fixture must exceed viewport');assert.equal(opened.documentWidth,opened.viewport,'document horizontal bounds');
   if(!${Boolean(baseline)})assert.ok(opened.distance<=2,'new conversation opens at bottom: '+JSON.stringify(record));
   const up=await scrollUp();await evaluate('scrollQa.replayCurrentSnapshot()');await frames(8);const refreshed=await measure();record.userScrolled=up;record.refreshed=refreshed;
   assert.ok(Math.abs(refreshed.scrollTop-up.scrollTop)<=2,'same-conversation snapshot preserves user reading position');
   await switchTo('source');const reopened=await switchTo(status);record.reopened=reopened;
   if(!${Boolean(baseline)})assert.ok(reopened.distance<=2,'reopened conversation returns to latest content');
  }
 }
 if(!${Boolean(baseline)}){
  window.setContentSize(1440,900);await switchTo('source');await scrollUp();await switchTo('running');
  await evaluate('scrollQa.appendStream((String.fromCharCode(10,10)+"实时追加内容。").repeat(50))');await frames(8);const following=await measure();assert.ok(following.distance<=2,'reopened live stream follows latest content');
  const before=await scrollUp();await evaluate('scrollQa.appendStream((String.fromCharCode(10,10)+"用户正在阅读历史，新增内容不抢滚动。").repeat(50))');await frames(8);const after=await measure();assert.ok(Math.abs(before.scrollTop-after.scrollTop)<=2,'live stream does not move user after upward wheel');
  records.push({case:'live-stream',following,before,after});await capture('live-stream-preserves-reader');
  await switchTo('source');const restored=await switchTo('running');assert.ok(restored.distance<=2,'returning to running task resets follow');records.push({case:'running-return',restored});
 }
 assert.deepEqual(errors,[],'renderer errors');
 const report={ok:true,baseline:${Boolean(baseline)},records,errors,nativeCapture:true,versions:process.versions,note:'Complete product workbench source and CSS; isolated local bridge data; real Electron wheel/sidebar events; no model/API or user data calls. Does not establish installed-app provenance.'};
 writeFileSync(join(${JSON.stringify(output)},'result.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({ok:true,baseline:${Boolean(baseline)},records:records.length,failedOpenAtBottom:records.filter(r=>r.opened?.distance>2).length,output:${JSON.stringify(output)}}));window.destroy();app.exit(0);
}).catch(async error=>{if(window&&!window.isDestroyed()){writeFileSync(join(${JSON.stringify(output)},'failure.png'),(await window.webContents.capturePage()).toPNG());writeFileSync(join(${JSON.stringify(output)},'failure.json'),JSON.stringify({error:String(error.stack||error),errors,records,html:await window.webContents.executeJavaScript('document.body.innerHTML').catch(()=>null)},null,2))}console.error(error.stack||error);app.exit(1)});
`)
const require = createRequire(import.meta.url), env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
try { const run = await promisify(execFile)(require('electron'), [launcher], { env, timeout: 120000, maxBuffer: 4 * 1024 * 1024 }); process.stdout.write(run.stdout) }
catch (error) { if(error.stdout)process.stdout.write(error.stdout);if(error.stderr)process.stderr.write(error.stderr);throw error }
const report = JSON.parse(await readFile(join(output, 'result.json'), 'utf8'))
assert.ok(report.ok)
if (baseline) assert.ok(report.records.some(record => record.status === 'partial' && record.opened.distance > 2), 'pre-fix source must reproduce partial-task scroll failure')
