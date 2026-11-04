/** Actual source-renderer motion checks, isolated from shared dist and profiles.
 * node scripts/renderer-motion-qa.mjs --output=apps/desktop/generated/renderer-motion
 */
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { repositoryRoot, workspaceSourceAliases } from './workspace-packages.mjs'

const output = resolve(process.argv.find(value => value.startsWith('--output='))?.slice(9) || join(repositoryRoot, 'apps/desktop/generated/renderer-motion'))
await mkdir(output, { recursive: true })
const bundle = await build({ entryPoints: [join(repositoryRoot, 'scripts/fixtures/execution-flow-motion.ts')], bundle: true,
  format: 'iife', globalName: 'motionFixture', platform: 'browser', write: true, metafile: true, outfile: join(output, 'fixture.js'), loader: { '.woff': 'file' },
  alias: Object.fromEntries(workspaceSourceAliases().map(entry => [entry.find, entry.replacement])), })
const digest = value => createHash('sha256').update(value).digest('hex')
await writeFile(join(output, 'manifest.json'), JSON.stringify({ createdAt: new Date().toISOString(),
  inputs: Object.fromEntries(await Promise.all(Object.keys(bundle.metafile.inputs).map(async path => [path, digest(await readFile(resolve(repositoryRoot, path)))]))),
  bundleSha256: digest(await readFile(join(output, 'fixture.js'))), cssSha256: digest(await readFile(join(output, 'fixture.css'))),
  note: 'Direct source bundle; isolated Electron source-renderer evidence, separate from installed-app and live-model verification.' }, null, 2))
await writeFile(join(output, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="fixture.css"><style>body{margin:0}.motion-scene{height:100vh;overflow:auto;padding:48px 24px}.motion-scene>.transcript{width:min(900px,100%);max-width:100%;margin:0 auto}</style></head><body><script src="fixture.js"></script></body></html>')
const launch = join(output, 'launch.cjs')
await writeFile(launch, `
const {app,BrowserWindow}=require('electron');const {writeFileSync}=require('node:fs');const {join}=require('node:path');
app.setPath('userData',${JSON.stringify(join(output, 'profile'))});
let qaWindow;const output=${JSON.stringify(output)};
app.whenReady().then(async()=>{
 const window=qaWindow=new BrowserWindow({show:false,width:1440,height:1000,webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}});
 const errors=[],failures=[],checks=[],records=[];window.webContents.on('console-message',event=>{if(event.level==='error')errors.push(event.message)});
 await window.loadFile(join(output,'index.html'));window.webContents.debugger.attach('1.3');
 const evaluate=expression=>window.webContents.executeJavaScript(expression);
 const check=(ok,label)=>{(ok?checks:failures).push(label)};
 const capture=async(name)=>writeFileSync(join(output,name+'.png'),(await window.webContents.capturePage()).toPNG());
 const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const motion=async(target,toggles,name)=>{const id=await evaluate('motionFixture.beginMotion('+JSON.stringify(target)+','+JSON.stringify(toggles)+')');await sleep(55);await capture(name+'-during');const samples=await evaluate('motionFixture.finishMotion('+id+')');records.push({name,target,toggles,samples});return samples};
 const intermediate=(samples,low,high)=>samples.filter(frame=>frame.height>low+1.5&&frame.height<high-1.5).length;
 const closeEnough=(a,b)=>Math.abs(a-b)<1.5;
 for(const layout of [{width:1440,rail:500},{width:760,rail:900}])for(const reduced of [false,true]){
  window.setContentSize(layout.width,1000);await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:reduced?'reduce':'no-preference'}]});
  await evaluate('document.documentElement.dataset.theme="dark";document.documentElement.dataset.uiFont="times"');
  const name=layout.width+'-'+(reduced?'reduce':'motion');
  const initial=await evaluate('motionFixture.mountMotionScene('+layout.rail+')');check(initial.reducedMotion===reduced,name+' media emulation applied');
  const opened=await motion('stage',[0],name+'-stage-open'),stageHeight=opened.at(-1).height,stageClosed=initial.stage.height;
  check(stageHeight>stageClosed+100,name+' stage opens to actual seven-row height');
  check(reduced?intermediate(opened,stageClosed,stageHeight)===0:intermediate(opened,stageClosed,stageHeight)>=2,name+' stage opening physical interpolation');
  const collapsed=await motion('stage',[0],name+'-stage-close');
  check(closeEnough(collapsed.at(-1).height,stageClosed)&&collapsed.at(-1).bodyChildren===0,name+' stage closes to original height and releases DOM');
  check(reduced?intermediate(collapsed,stageClosed,stageHeight)===0:intermediate(collapsed,stageClosed,stageHeight)>=2,name+' stage closing physical interpolation');
  const reversed=await motion('stage',[0,45,85],name+'-stage-reversal');check(closeEnough(reversed.at(-1).height,stageHeight)&&reversed.at(-1).open&&reversed.at(-1).bodyChildren>0,name+' stage rapid open-close-open converges without losing content');
  const staticReadsBefore=await evaluate('motionFixture.measureReadRecords()');
  const resource=await evaluate('motionFixture.openReadFilename()');
  const staticReadsAfter=await evaluate('motionFixture.measureReadRecords()');
  check(resource?.path==='FluxAgent/package.json'&&resource.line===1&&resource.endLine===40,name+' static read filename keeps exact path and captured range');
  check(staticReadsAfter.rows===2&&staticReadsAfter.nestedDisclosures===0&&JSON.stringify(staticReadsBefore)===JSON.stringify(staticReadsAfter),name+' read file navigation does not mount disclosure, raw body or change its row');
  for(const target of ['search']){
   const before=await evaluate('motionFixture.measure('+JSON.stringify(target)+')');
   const expanded=await motion(target,[0],name+'-'+target+'-open'),height=expanded.at(-1).height;
   check(height>before.height+60,name+' '+target+' opens actual content');
   check(reduced?intermediate(expanded,before.height,height)===0:intermediate(expanded,before.height,height)>=2,name+' '+target+' opening physical interpolation');
   const closed=await motion(target,[0],name+'-'+target+'-close');
   check(closeEnough(closed.at(-1).height,before.height)&&closed.at(-1).bodyChildren===0,name+' '+target+' closes to original height and releases DOM');
   check(reduced?intermediate(closed,before.height,height)===0:intermediate(closed,before.height,height)>=2,name+' '+target+' closing physical interpolation');
   const reverse=await motion(target,[0,45,85],name+'-'+target+'-reversal');check(reverse.at(-1).open&&reverse.at(-1).bodyChildren>0&&closeEnough(reverse.at(-1).height,height),name+' '+target+' reversal retains final content');
   await evaluate('motionFixture.click('+JSON.stringify(target)+');motionFixture.settle()');
  }
  await evaluate('motionFixture.click("search");motionFixture.settle()');
  const rawBefore=await evaluate('motionFixture.measure("raw")');
  const rawOpen=await motion('raw',[0],name+'-raw-open'),rawHeight=rawOpen.at(-1).height;
  check(rawHeight>rawBefore.height+60,name+' raw output opens actual text');check(reduced?intermediate(rawOpen,rawBefore.height,rawHeight)===0:intermediate(rawOpen,rawBefore.height,rawHeight)>=2,name+' raw opening physical interpolation');
  const rawClose=await motion('raw',[0],name+'-raw-close');check(closeEnough(rawClose.at(-1).height,rawBefore.height)&&rawClose.at(-1).bodyChildren===0,name+' raw closes and releases text');check(reduced?intermediate(rawClose,rawBefore.height,rawHeight)===0:intermediate(rawClose,rawBefore.height,rawHeight)>=2,name+' raw closing physical interpolation');
  const peer=await motion('secondSearch',[0],name+'-peer');check(peer.at(-1).open&&peer.at(-1).mountedRows===20&&peer.at(-1).stageMountedRows===20,name+' opening a peer releases prior result rows after its exit');check(Math.max(...peer.map(frame=>frame.stageMountedRows))<=40,name+' peer exit retains at most two bounded pages');
  await evaluate('motionFixture.click("secondSearch");motionFixture.settle()');
  for(let cycle=0;cycle<3;cycle++){
   const before=await evaluate('motionFixture.measure("thought")');
   if(cycle===1)await evaluate('motionFixture.streamThought()');
   const open=await motion('thought',[0],name+'-thought-'+cycle+'-open'),height=open.at(-1).height;
   check(open.at(-1).originalThought&&height>before.height+100,name+' thought cycle '+cycle+' restores complete original text');
   if(cycle>0)check(open.at(-1).streamedThought,name+' thought cycle '+cycle+' retains the update received while closed');
   check(reduced?intermediate(open,before.height,height)===0:intermediate(open,before.height,height)>=2,name+' thought cycle '+cycle+' opening physical interpolation');
   const close=await motion('thought',[0],name+'-thought-'+cycle+'-close');check(closeEnough(close.at(-1).height,before.height)&&close.at(-1).bodyChildren===0,name+' thought cycle '+cycle+' closes and releases text');
   check(reduced?intermediate(close,before.height,height)===0:intermediate(close,before.height,height)>=2,name+' thought cycle '+cycle+' closing physical interpolation');
  }
  const thoughtReverse=await motion('thought',[0,45,85],name+'-thought-reversal');check(thoughtReverse.at(-1).open&&thoughtReverse.at(-1).originalThought&&thoughtReverse.at(-1).streamedThought,name+' thought rapid reversal preserves latest complete text');
  await evaluate('motionFixture.click("thought");motionFixture.settle()');await evaluate('motionFixture.settle()');check((await evaluate('motionFixture.measure("thought")')).bodyChildren===0,name+' thought remains released after extra idle wait');
  await capture(name+'-final');
 }
 const result={ok:failures.length===0&&errors.length===0,checks,failures,consoleErrors:errors,records,versions:process.versions,nativeCapture:true,notes:['Actual rAF layout sizes, separate source bundle, no shared dist build and no model calls.','The narrow source rail models a conversation beside the work drawer; it is not installed-app evidence.','Intermediate and final screenshots need visual review; frame samples prove physical interpolation, not subjective smoothness.']};
 writeFileSync(join(output,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({ok:result.ok,checks:checks.length,failures,errors,records:records.length,output}));window.destroy();app.exit(result.ok?0:1);
}).catch(async error=>{if(qaWindow&&!qaWindow.isDestroyed())writeFileSync(join(output,'failure.png'),(await qaWindow.webContents.capturePage()).toPNG());console.error(error.stack||error);app.exit(1)});
`)
const require = createRequire(import.meta.url), env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
try {
  const result = await promisify(execFile)(require('electron'), [launch], { env, timeout: 110_000, maxBuffer: 4 * 1024 * 1024 })
  process.stdout.write(result.stdout)
} catch (error) {
  if (error.stdout) process.stdout.write(error.stdout)
  if (error.stderr) process.stderr.write(error.stderr)
  throw error
}
assert.ok(JSON.parse(await readFile(join(output, 'result.json'), 'utf8')).ok)
