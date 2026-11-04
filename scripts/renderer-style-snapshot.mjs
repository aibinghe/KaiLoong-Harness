/**
 * Computed-style snapshot of the production workbench for refactoring CSS without changing pixels.
 *
 * Usage:
 *   node scripts/renderer-style-snapshot.mjs --output=<dir>           write a snapshot
 *   node scripts/renderer-style-snapshot.mjs --compare=<a> --to=<b>   diff two snapshots (exit 1 on any difference)
 *
 * Every element (and its ::before/::after when generated) is recorded for the visual properties below,
 * in light/dark themes and two accents, across the scenarios in SCENARIOS. Interactive elements are
 * additionally recorded with :hover, :focus-visible and :active forced through the DevTools protocol,
 * so a rule whose specificity or order changed shows up as a difference.
 */
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { repositoryRoot } from './workspace-packages.mjs'
import { buildWorkbenchFixture, runElectronScript } from './workbench-fixture.mjs'

const argument = name => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3)

const PROPERTIES = [
  'color', 'background-color', 'background-image', 'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
  'outline-color', 'box-shadow', 'fill', 'stroke', 'text-decoration-color', 'caret-color', 'opacity', 'filter', 'backdrop-filter',
  'scrollbar-color', 'accent-color', 'mask-image', 'text-shadow', 'border-top-style', 'border-top-width', 'visibility', 'display',
]

if (argument('compare')) {
  const left = resolve(argument('compare')), right = resolve(argument('to') || '')
  const names = (await readdir(left)).filter(name => name.endsWith('.json') && name !== 'summary.json')
  let different = 0, missing = 0
  for (const name of names) {
    let other
    try { other = JSON.parse(await readFile(join(right, name), 'utf8')) } catch { console.log(`missing in ${right}: ${name}`); missing++; continue }
    const base = JSON.parse(await readFile(join(left, name), 'utf8'))
    const keys = new Set([...Object.keys(base), ...Object.keys(other)])
    const changes = []
    for (const key of keys) if (base[key] !== other[key]) changes.push(key)
    if (changes.length) {
      different += changes.length
      console.log(`${name}: ${changes.length} differing entries`)
      for (const key of changes.slice(0, 6)) {
        const a = (base[key] ?? '(absent)').split('|'), b = (other[key] ?? '(absent)').split('|')
        const delta = a.map((value, index) => value === b[index] ? null : `${PROPERTIES[index] ?? index}: ${value} -> ${b[index]}`).filter(Boolean)
        console.log(`  ${key}\n    ${delta.slice(0, 4).join('\n    ')}`)
      }
    }
  }
  console.log(`compared ${names.length} snapshots: ${different} differing entries, ${missing} missing`)
  process.exit(different || missing ? 1 : 0)
}

const output = resolve(argument('output') || join(repositoryRoot, 'apps/desktop/generated/renderer-style-snapshot'))
await buildWorkbenchFixture(output)

// Runs inside the renderer for every scenario/appearance. Records one compact string per element.
const collect = String(function collect(properties, targets) {
  const cleanup = document.getElementById('style-snapshot-freeze')
  if (!cleanup) {
    const style = document.createElement('style')
    style.id = 'style-snapshot-freeze'
    style.textContent = '*,*::before,*::after{transition:none!important;animation:none!important;caret-color:currentColor!important}'
    document.head.append(style)
  }
  const pathOf = element => {
    const parts = []
    for (let node = element; node && node !== document.body; node = node.parentElement) {
      const siblings = node.parentElement ? [...node.parentElement.children].filter(child => child.tagName === node.tagName) : [node]
      const classes = [...node.classList].filter(name => !/^(is-|has-)/.test(name)).sort().join('.')
      parts.unshift(`${node.tagName.toLowerCase()}${node.id ? '#' + node.id : ''}${classes ? '.' + classes : ''}[${siblings.indexOf(node)}]`)
    }
    return parts.join('>')
  }
  const read = (element, pseudo) => {
    const style = getComputedStyle(element, pseudo)
    return properties.map(name => style.getPropertyValue(name)).join('|')
  }
  const out = {}
  let counter = 0
  for (const element of document.querySelectorAll('*')) {
    if (['SCRIPT', 'STYLE', 'META', 'LINK', 'HEAD', 'TITLE'].includes(element.tagName)) continue
    element.dataset.qaId = String(counter++)
    const path = pathOf(element)
    element.dataset.qaPath = path
    out[path] = read(element)
    for (const pseudo of ['::before', '::after']) {
      const content = getComputedStyle(element, pseudo).content
      if (content && content !== 'none' && content !== 'normal') out[path + pseudo] = read(element, pseudo)
    }
  }
  const candidates = []
  for (const element of document.querySelectorAll(targets)) {
    const rect = element.getBoundingClientRect(), style = getComputedStyle(element)
    if (rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.pointerEvents !== 'none') candidates.push({ qa: element.dataset.qaId, path: pathOf(element) })
  }
  return { out, candidates }
})

const readState = String(function readState(properties, qa) {
  const root = document.querySelector(`[data-qa-id="${qa}"]`)
  const result = {}
  const visit = (element, depth) => {
    const style = getComputedStyle(element)
    result[element.dataset.qaPath] = properties.map(name => style.getPropertyValue(name)).join('|')
    if (depth < 3) for (const child of element.children) visit(child, depth + 1)
  }
  visit(root, 0)
  return result
})

const launcher = join(output, 'launch.cjs')
await writeFile(launcher, `
const{app,BrowserWindow}=require('electron');const{writeFileSync}=require('node:fs');const{join}=require('node:path');
const output=${JSON.stringify(output)},PROPERTIES=${JSON.stringify(PROPERTIES)},collect=${JSON.stringify(collect)},readState=${JSON.stringify(readState)};
const TARGETS='button,a[href],[role="menuitem"],[role="tab"],[role="switch"],.conversation-row,.composer-menu-row,input,textarea,summary,[tabindex="0"]';
const APPEARANCES=[['light','white'],['dark','white'],['light','blue'],['dark','blue']];
const summary={scenarios:{},skipped:[]};
app.setPath('userData',join(output,'profile-'+process.pid));
app.whenReady().then(async()=>{
 const window=new BrowserWindow({show:false,width:1100,height:820,webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}});
 const evaluate=expression=>window.webContents.executeJavaScript(expression,true);
 const frames=async(count=8)=>evaluate('new Promise(resolve=>{let remaining='+count+';const tick=()=>--remaining?requestAnimationFrame(tick):resolve();requestAnimationFrame(tick)})');
 const until=async expression=>{for(let i=0;i<150;i++){if(await evaluate(expression))return;await new Promise(resolve=>setTimeout(resolve,30))}throw new Error('Timeout: '+expression)};
 const settle=async()=>{await frames(10);await new Promise(resolve=>setTimeout(resolve,260));await frames(4)};
 const click=selector=>evaluate('(()=>{const e=document.querySelector('+JSON.stringify(selector)+');if(!e)throw new Error("missing element");e.click()})()');
 await window.loadFile(join(output,'index.html'));await until('Boolean(window.transcriptQa)');await frames(16);
 const debuggerApi=window.webContents.debugger;debuggerApi.attach('1.3');
 const send=(method,params)=>debuggerApi.sendCommand(method,params);
 await send('DOM.enable');await send('CSS.enable');await send('Page.enable');
 const submit=async prompt=>{
  await evaluate('(()=>{const input=document.querySelector("#task-input");input.value='+JSON.stringify(prompt)+';input.dispatchEvent(new Event("input",{bubbles:true}));document.querySelector("#run-button").click()})()');
  await until('transcriptQa.pending().submit');await evaluate('transcriptQa.ack();transcriptQa.commitInput()');await frames(8);
 };
 const closeOverlays=async()=>{for(let i=0;i<2;i++){window.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'});window.webContents.sendInputEvent({type:'keyUp',keyCode:'Escape'});await frames(3)}};
 const SCENARIOS={
  home:async()=>{await evaluate('transcriptQa.reset(0)')},
  history:async()=>{await evaluate('transcriptQa.reset(4)')},
  streaming:async()=>{await evaluate('transcriptQa.reset(2)');await frames(8);await submit('检查样式');await evaluate('transcriptQa.think("先看输入区。");transcriptQa.answer("正在核对，")')},
  commands:async()=>{await evaluate('transcriptQa.reset(1)');await frames(8);await submit('运行命令');await evaluate('transcriptQa.commands(6)');await settle();
   await evaluate('(()=>{const t=[...document.querySelectorAll(".execution-stage-trigger:not(.execution-process-trigger)")].at(-1);if(t&&t.getAttribute("aria-expanded")!=="true")t.click()})()')},
  approval:async()=>{await evaluate('transcriptQa.reset(1)');await frames(8);await submit('运行测试');await evaluate('transcriptQa.approval()')},
  composerMenu:async()=>{await evaluate('transcriptQa.reset(2)');await settle();await click('#composer-add')},
  approvalMenu:async()=>{await evaluate('transcriptQa.reset(2)');await settle();await click('#approval-pill')},
  modelMenu:async()=>{await evaluate('transcriptQa.reset(2)');await settle();await click('#model-pill')},
  reasoningMenu:async()=>{await evaluate('transcriptQa.reset(2)');await settle();await click('#reasoning-tab')},
  inspector:async()=>{await evaluate('transcriptQa.reset(2)');await settle();await click('#inspector-toggle')},
  profileMenu:async()=>{await evaluate('transcriptQa.reset(2)');await settle();await click('#profile-center-button')},
 };
 const record=async(name,map)=>{summary.scenarios[name]=Object.keys(map).length;writeFileSync(join(output,name+'.json'),JSON.stringify(map))};
 for(const [scenario,setup] of Object.entries(SCENARIOS)){
  for(const [theme,accent] of APPEARANCES){
   const name=[scenario,theme,accent].join('-');
   try{
    await evaluate('transcriptQa.appearance("light","white")');
    await closeOverlays();
    await setup();await settle();
    await evaluate('transcriptQa.appearance('+JSON.stringify(theme)+','+JSON.stringify(accent)+')');await settle();
    const {out,candidates}=await evaluate('('+collect+')('+JSON.stringify(PROPERTIES)+','+JSON.stringify(TARGETS)+')');
    const map=Object.assign({},out);
    const documentNode=await send('DOM.getDocument',{depth:-1,pierce:true});
    const found=await send('DOM.querySelectorAll',{nodeId:documentNode.root.nodeId,selector:'[data-qa-id]'});
    const nodeByQa=new Map();
    for(const nodeId of found.nodeIds){const attributes=(await send('DOM.getAttributes',{nodeId})).attributes;nodeByQa.set(attributes[attributes.indexOf('data-qa-id')+1],nodeId)}
    for(const item of candidates.slice(0,70)){
     const chain=await evaluate('(()=>{const ids=[];for(let e=document.querySelector(\\'[data-qa-id="'+item.qa+'"]\\');e&&e!==document.documentElement;e=e.parentElement)ids.push(e.dataset.qaId);return ids})()');
     for(const state of ['hover','focus-visible','active']){
      const forced=state==='hover'||state==='active'?chain:[item.qa];
      for(const qa of forced){const nodeId=nodeByQa.get(qa);if(nodeId)await send('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:state==='hover'?['hover']:state==='active'?['active','hover']:['focus','focus-visible']})}
      const values=await evaluate('('+readState+')('+JSON.stringify(PROPERTIES)+','+JSON.stringify(item.qa)+')');
      for(const [path,value] of Object.entries(values)) map[':'+state+' '+item.path+' > '+path]=value;
      for(const qa of forced){const nodeId=nodeByQa.get(qa);if(nodeId)await send('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:[]})}
     }
    }
    await record(name,map);
   }catch(error){summary.skipped.push({name,reason:String(error.message||error)})}
  }
 }
 writeFileSync(join(output,'summary.json'),JSON.stringify(summary,null,2));
 console.log(JSON.stringify({ok:true,snapshots:Object.keys(summary.scenarios).length,skipped:summary.skipped.length,output},null,2));
 window.destroy();app.exit(0);
}).catch(error=>{console.error(error.stack||error);app.exit(1)});
`)
await runElectronScript(launcher, 1_500_000)
