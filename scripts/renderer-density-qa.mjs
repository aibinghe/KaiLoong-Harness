/** Native source-renderer density screenshots. No shared dist build or model calls.
 * node scripts/renderer-density-qa.mjs --output=apps/desktop/generated/renderer-density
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

const outputArg = process.argv.find(value => value.startsWith('--output='))?.slice('--output='.length)
const output = resolve(outputArg || join(repositoryRoot, 'apps/desktop/generated/renderer-density'))
await mkdir(output, { recursive: true })
const buildResult = await build({ entryPoints: [join(repositoryRoot, 'scripts/fixtures/execution-flow-density.ts')],
  bundle: true, format: 'iife', globalName: 'densityFixture', platform: 'browser', write: true, metafile: true,
  outfile: join(output, 'fixture.js'), loader: { '.woff': 'file' },
  alias: Object.fromEntries(workspaceSourceAliases().map(entry => [entry.find, entry.replacement])),
})
const digest = contents => createHash('sha256').update(contents).digest('hex')
await writeFile(join(output, 'manifest.json'), JSON.stringify({ createdAt: new Date().toISOString(), sourceFixture: 'scripts/fixtures/execution-flow-density.ts',
  bundleSha256: digest(await readFile(join(output, 'fixture.js'))), cssSha256: digest(await readFile(join(output, 'fixture.css'))),
  inputs: Object.fromEntries(await Promise.all(Object.keys(buildResult.metafile.inputs).map(async path => [path, digest(await readFile(resolve(repositoryRoot, path)))]))),
  note: 'Direct source bundle and native Electron captures; this is separate from installed-app verification.' }, null, 2))
await writeFile(join(output, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="fixture.css"><style>body{margin:0}.density-scene{height:100vh;overflow:auto;padding:48px 24px}.density-scene>.transcript{width:min(900px,100%);max-width:100%;margin:0 auto}</style></head><body><script src="fixture.js"></script></body></html>')
const entry = join(output, 'launch.cjs')
await writeFile(entry, `
const assert=require('node:assert/strict');const{app,BrowserWindow}=require('electron');const{writeFileSync}=require('node:fs');const{join}=require('node:path');
app.setPath('userData',${JSON.stringify(join(output, 'profile'))});
let qaWindow;
app.whenReady().then(async()=>{
 const window=qaWindow=new BrowserWindow({show:false,width:1440,height:900,webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}});
 const errors=[];window.webContents.on('console-message',event=>{if(event.level==='error')errors.push(event.message)});
 await window.loadFile(${JSON.stringify(join(output, 'index.html'))});
 window.webContents.debugger.attach('1.3');const cdp=(method,params={})=>window.webContents.debugger.sendCommand(method,params);
 await cdp('DOM.enable');await cdp('CSS.enable');
 const evaluate=expression=>window.webContents.executeJavaScript(expression);
 const records=[];
 const checkBounds=report=>{assert.equal(report.documentWidth,report.viewport,'page horizontal bounds');assert.ok(report.stageScrollWidth<=Math.ceil(report.stage.width)+1,'stage horizontal bounds');assert.equal(report.overflow.length,0,'descendant horizontal bounds: '+JSON.stringify(report.overflow));assert.equal(report.metadata,0,'parent/line metadata removed')};
 const capture=async(name,report)=>{writeFileSync(join(${JSON.stringify(output)},name+'.png'),(await window.webContents.capturePage()).toPNG());const box=report.stage,crop={x:Math.max(0,Math.floor(box.left-12)),y:Math.max(0,Math.floor(box.top-12)),width:Math.ceil(box.width+24),height:Math.ceil(box.height+24)};writeFileSync(join(${JSON.stringify(output)},name+'-crop.png'),(await window.webContents.capturePage(crop)).toPNG())};
 for(const locale of ['en','zh-CN'])for(const theme of ['dark','light'])for(const font of ['system','times'])for(const layout of [{width:1440,rail:900,name:'1440'},{width:1440,rail:500,name:'1440-rail500'},{width:760,rail:900,name:'760'}]){
  const width=layout.width;
  window.setContentSize(width,900);
  await evaluate('document.documentElement.dataset.theme='+JSON.stringify(theme));
  await evaluate('document.documentElement.dataset.uiFont='+JSON.stringify(font));
  const initial=await evaluate('densityFixture.mountDensityScene('+JSON.stringify(locale)+','+layout.rail+')');checkBounds(initial);
  assert.equal(initial.entries.length,7);assert.equal(initial.directoryRecords,5);assert.equal(initial.directoryDisclosures,0);assert.equal(initial.mountedResultRows,0);
  const{root}=await cdp('DOM.getDocument',{depth:-1});
  const{nodeId}=await cdp('DOM.querySelector',{nodeId:root.nodeId,selector:'.execution-resource-link'});
  await cdp('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:['hover']});
  const hover=await evaluate('densityFixture.measureDensityScene()');
  assert.equal(hover.hover.buttonDecoration,'none');assert.equal(hover.hover.iconDecoration,'none');assert.equal(hover.hover.filenameDecoration,'underline');assert.equal(hover.hover.filenameThickness,'1px');assert.ok(hover.fontLoaded);assert.equal(hover.hover.iconFont,'FluxAgentSeti');
  const name=locale+'-'+theme+'-'+font+'-'+layout.name;
  await capture(name+'-seven-short-rows',hover);
  const hoverRect=hover.hover.rect;const crop={x:Math.max(0,Math.floor(hoverRect.left-42)),y:Math.max(0,Math.floor(hoverRect.top-8)),width:Math.ceil(hoverRect.width+64),height:60};
  writeFileSync(join(${JSON.stringify(output)},name+'-file-hover.png'),(await window.webContents.capturePage(crop)).toPNG());
  const clicked=await evaluate('densityFixture.checkStaticDirectoryRecords()');checkBounds(clicked);
  assert.equal(clicked.directoryDisclosures,0);assert.equal(clicked.mountedResultRows,0);
  await capture(name+'-static-directory-clicked',clicked);
  records.push({locale,theme,font,layout:layout.name,width,rail:layout.rail,initial,hover,clicked});
 }
 const result={ok:true,records,consoleErrors:errors,versions:process.versions,nativeCapture:true,notes:['Two read_file calls and five list_directory calls are all static records without a second-level disclosure. Thirty captured entries per directory and raw file output remain absent.','Screenshots use real product styles, the actual system/times preference and Seti font, captured directly by Electron without image modification.','The 500px source-renderer rail models the constrained conversation width beside a drawer; it is not full workbench or installed-drawer evidence.','Hover paint and information density require visual review of the screenshots in addition to the DOM assertions.']};
 writeFileSync(join(${JSON.stringify(output)},'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({ok:true,cases:records.length,checks:records.reduce((sum,test)=>sum+test.clicked.checks.length,0),errors,output:${JSON.stringify(output)}}));
 window.destroy();app.exit(errors.length?1:0);
}).catch(async error=>{if(qaWindow&&!qaWindow.isDestroyed()){writeFileSync(join(${JSON.stringify(output)},'failure.png'),(await qaWindow.webContents.capturePage()).toPNG());const failure=await qaWindow.webContents.executeJavaScript('({html:document.body.innerHTML,metrics:typeof densityFixture!=="undefined"?densityFixture.measureDensityScene():null})').catch(()=>null);writeFileSync(join(${JSON.stringify(output)},'failure.json'),JSON.stringify({error:String(error.stack||error),failure},null,2))}console.error(error.stack||error);app.exit(1)});
`)
const require = createRequire(import.meta.url), env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
try {
  const result = await promisify(execFile)(require('electron'), [entry], { env, timeout: 90_000, maxBuffer: 4 * 1024 * 1024 })
  process.stdout.write(result.stdout)
} catch (error) {
  if (error.stdout) process.stdout.write(error.stdout)
  if (error.stderr) process.stderr.write(error.stderr)
  throw error
}
const result = JSON.parse(await readFile(join(output, 'result.json'), 'utf8'))
assert.ok(result.ok)
assert.equal(result.records.length, 24)
