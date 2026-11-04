/** Real workbench: a file write is one row (title, then the file and counts); the file opens the drawer editor; the diff is inline. */
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { repositoryRoot } from './workspace-packages.mjs'
import { buildWorkbenchFixture, runElectronScript } from './workbench-fixture.mjs'

const output = resolve(process.argv.find(value => value.startsWith('--output='))?.slice(9) || join(repositoryRoot, 'apps/desktop/generated/file-write-ui-qa'))
await mkdir(output, { recursive: true })
await buildWorkbenchFixture(output)
const launcher = join(output, 'launch.cjs')
await writeFile(launcher, `
const assert=require('node:assert/strict');const{app,BrowserWindow}=require('electron');const{writeFileSync}=require('node:fs');const{join}=require('node:path');
const output=${JSON.stringify(output)},report={checks:[],records:[]},errors=[];
app.setPath('userData',join(output,'profile-'+process.pid));
app.whenReady().then(async()=>{
 const window=new BrowserWindow({show:false,width:1180,height:860,webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}});
 const evaluate=e=>window.webContents.executeJavaScript(e,true);
 const frames=async(n=8)=>evaluate('new Promise(r=>{let k='+n+';const t=()=>--k?requestAnimationFrame(t):r();requestAnimationFrame(t)})');
 const until=async e=>{for(let i=0;i<200;i++){if(await evaluate(e))return;await new Promise(r=>setTimeout(r,30))}throw new Error('Timeout: '+e)};
 const settle=async()=>{await frames(10);await new Promise(r=>setTimeout(r,320));await frames(4)};
 window.webContents.on('console-message',e=>{if(e.level==='error'&&!e.message.includes('Electron Security Warning'))errors.push(e.message)});
 await window.loadFile(join(output,'index.html'));await until('Boolean(window.transcriptQa)');await frames(16);
 const shot=async name=>writeFileSync(join(output,name+'.png'),(await window.webContents.capturePage()).toPNG());
 for(const theme of ['light','dark']){
  window.setSize(1180,860);
  await evaluate('transcriptQa.appearance('+JSON.stringify(theme)+',"white")');
  await evaluate('transcriptQa.reset(1)');await frames(8);
  await evaluate('(()=>{const i=document.querySelector("#task-input");i.value="写入纹理模块";i.dispatchEvent(new Event("input",{bubbles:true}));document.querySelector("#run-button").click()})()');
  await until('transcriptQa.pending().submit');await evaluate('transcriptQa.ack();transcriptQa.commitInput()');await frames(8);
  await evaluate('transcriptQa.fileWrite(759)');await settle();
  const q=s=>'document.querySelector('+JSON.stringify(s)+')';
  const row=await evaluate('(()=>{const r=document.querySelector(".execution-action.execution-file-change");if(!r)return null;const line=r.querySelector(".execution-action-row"),t=r.querySelector(".execution-action-trigger"),f=r.querySelector(".execution-action-file");const b=e=>e&&e.getBoundingClientRect();return{rowHeight:Math.round(b(line).height),triggerTop:Math.round(b(t).top),fileTop:Math.round(b(f).top),fileLeft:Math.round(b(f).left),triggerRight:Math.round(b(t).right),text:line.textContent.replace(/\\\\s+/g," ").trim(),receipt:!!r.querySelector(".execution-file-receipt"),open:r.classList.contains("is-open"),totalHeight:Math.round(b(r).height)}})()');
  assert.ok(row,theme+': file-write row exists');
  report.records.push({theme,collapsed:row});
  assert.equal(row.receipt,false,theme+': no receipt card');
  assert.ok(Math.abs(row.triggerTop-row.fileTop)<=6,theme+': file shares the title line (trigger '+row.triggerTop+', file '+row.fileTop+')');
  assert.ok(row.fileLeft>=row.triggerRight,theme+': file follows the title');
  assert.ok(row.rowHeight<=32,theme+': one thin line, got '+row.rowHeight+'px');
  assert.ok(row.text.includes('textures.js')&&row.text.includes('+759')&&row.text.includes('−0'),theme+': row text '+row.text);
  await shot(theme+'-1-collapsed');
  await evaluate('document.querySelector(".execution-action.execution-file-change .execution-action-trigger").click()');await until('document.querySelectorAll(".execution-file-change .diff-line").length>0');await settle();
  const body=await evaluate('(()=>{const lines=document.querySelectorAll(".execution-file-change .diff-line");const fb=document.querySelector(".execution-file-change .diff-preview-fallback");const d=document.querySelector(".execution-file-change .diff-preview");return{lines:lines.length,fallback:!!fb,largeNotice:document.body.textContent.includes("文件较大"),scroll:d?getComputedStyle(d).overflowY:null,maxHeight:d?getComputedStyle(d).maxHeight:null,hasOpenButton:!![...document.querySelectorAll(".execution-file-change button")].find(b=>b.textContent.includes("查看文件差异")),highlighted:document.querySelectorAll(".execution-file-change .diff-line .hljs-keyword, .execution-file-change .diff-line .hljs-string").length}})()');
  report.records.push({theme,expanded:body});
  assert.ok(body.lines>=759,theme+': whole file is rendered inline ('+body.lines+' lines)');
  const once=await evaluate('({diffs:document.querySelectorAll(".execution-file-change .diff-preview").length,headers:document.querySelectorAll(".execution-file-change .diff-preview-header").length,captured:document.querySelectorAll(".execution-file-change .execution-captured-diff").length})');
  report.records.push({theme,once});
  assert.deepEqual(once,{diffs:1,headers:1,captured:0},theme+': the diff appears exactly once '+JSON.stringify(once));
  assert.equal(body.hasOpenButton,true,theme+': the view-file-diff button is present under the diff');
  assert.equal(body.fallback||body.largeNotice,false,theme+': no too-large downgrade');
  await evaluate('document.querySelector(".execution-file-change .diff-preview").scrollIntoView({block:"center"})');await frames(6);
  report.records.push({theme,diffViewport:await evaluate('(()=>{const d=document.querySelector(".execution-file-change .diff-preview"),r=d.getBoundingClientRect();return{height:Math.round(r.height),top:Math.round(r.top),visibleRows:[...d.querySelectorAll(".diff-line")].filter(e=>{const b=e.getBoundingClientRect();return b.bottom>r.top&&b.top<r.bottom}).length,sample:d.querySelector(".diff-line.add code")?.textContent}})()')});
  await shot(theme+'-2-expanded');
  await evaluate('document.querySelector(".execution-action.execution-file-change .execution-action-trigger").click()');await settle();
  await evaluate('window.__opened=null;document.querySelector(".execution-action.execution-file-change .execution-action-file").click()');await frames(6);
  const drawer=await evaluate('({inspectorOpen:document.querySelector(".desktop-shell").classList.contains("inspector-open"),tabs:[...document.querySelectorAll("#inspector-tabs [role=tab]")].map(t=>t.textContent.trim()),stillCollapsed:!document.querySelector(".execution-action.execution-file-change").classList.contains("is-open")})');
  report.records.push({theme,afterFileClick:drawer});
  assert.equal(drawer.stillCollapsed,true,theme+': clicking the file does not expand the row');
  await until('document.querySelector(".file-editor-panel .monaco-editor")||/not a function|Unknown fixture/.test(document.body.textContent)');await frames(10);await new Promise(r=>setTimeout(r,500));
  const editor=await evaluate('({monaco:!!document.querySelector(".file-editor-panel .monaco-editor"),text:document.querySelector(".file-editor-panel .view-lines")?.textContent.slice(0,80)||"",error:document.querySelector(".file-editor-panel")?.textContent.match(/not a function|Unknown fixture[^.]*/)?.[0]||null})');
  report.records.push({theme,editor});
  assert.ok(editor.monaco&&editor.text.includes("import")&&!editor.error,theme+': the drawer shows the built-in editor with the file content '+JSON.stringify(editor));
  await shot(theme+'-3-file-clicked');
 }
 assert.deepEqual(errors,[],'renderer console errors');
 report.ok=true;writeFileSync(join(output,'result.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,1));window.destroy();app.exit(0);
}).catch(async e=>{report.ok=false;report.error=String(e.stack||e);report.errors=errors;writeFileSync(join(output,'result.json'),JSON.stringify(report,null,2));console.error(e.stack||e);app.exit(1)});
`)
await runElectronScript(launcher, 300_000)
