/** Production task-list/CSS folding QA in an isolated Electron profile. */
import { build } from 'esbuild'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { repositoryRoot, workspaceSourceAliases } from './workspace-packages.mjs'

const argument = name => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3)
const output = resolve(argument('output') || join(repositoryRoot, 'apps/desktop/generated/workspace-folding'))
const baseline = argument('baseline') && resolve(argument('baseline'))
const renderer = argument('renderer') && resolve(argument('renderer'))
const only = argument('only')
if (only && !['normal', 'reduced'].includes(only)) throw new Error('--only must be normal or reduced')
await mkdir(output, { recursive: true })
const taskList = join(repositoryRoot, 'apps/desktop/renderer/workspaceTaskList.tsx')
const bundled = await build({ entryPoints: [join(repositoryRoot, 'scripts/fixtures/workspace-react-qa.tsx')], bundle: true, platform: 'browser', format: 'iife',
  outfile: join(output, 'fixture.js'), write: false, metafile: true, alias: Object.fromEntries(workspaceSourceAliases().map(entry => [entry.find, entry.replacement])),
  plugins: baseline ? [{ name: 'baseline-task-list', setup(build) {
    build.onLoad({ filter: /workspaceTaskList\.tsx$/ }, async args => args.path === taskList
      ? { contents: await readFile(baseline, 'utf8'), loader: 'tsx', resolveDir: dirname(taskList) } : undefined)
  } }] : [],
})
const script = bundled.outputFiles.find(file => file.path.endsWith('.js')).text
let css, stylesheetMarkup, rendererStyles
if (renderer) {
  const html = await readFile(join(renderer, 'index.html'), 'utf8')
  const paths = [...html.matchAll(/<link\b[^>]*>/g)].map(match => match[0]).filter(tag => /\brel=["']stylesheet["']/.test(tag))
    .map(tag => tag.match(/\bhref=["']([^"']+)["']/)?.[1]).filter(Boolean).map(path => resolve(renderer, path))
  if (!paths.length) throw new Error('Installed renderer has no stylesheet links')
  const contents = await Promise.all(paths.map(path => readFile(path, 'utf8')))
  css = contents.join('\n')
  rendererStyles = Object.fromEntries(paths.map((path, index) => [path, createHash('sha256').update(contents[index]).digest('hex')]))
  stylesheetMarkup = paths.map(path => `<link rel="stylesheet" href="${pathToFileURL(path).href}">`).join('')
} else {
  const styles = await build({ entryPoints: [join(repositoryRoot, 'apps/desktop/renderer/styles.css')], bundle: true, write: false, outfile: join(output, 'styles.css') })
  css = styles.outputFiles.find(file => file.path.endsWith('.css')).text
  stylesheetMarkup = '<link rel="stylesheet" href="styles.css">'
}
await writeFile(join(output, 'fixture.js'), script)
await writeFile(join(output, 'styles.css'), css)
await writeFile(join(output, 'index.html'), '<!doctype html><html><head><meta charset="utf-8">'+stylesheetMarkup+'<title>FluxAgent 工作区折叠验证</title></head><body><main id="transcript"></main></body></html>')
await writeFile(join(output, 'manifest.json'), JSON.stringify({ baseline, renderer, mode: renderer ? 'source-component-installed-styles' : 'source', rendererStyles,
  bundleSha256: createHash('sha256').update(script).digest('hex'), cssSha256: createHash('sha256').update(css).digest('hex'), inputs: Object.keys(bundled.metafile.inputs) }, null, 2))
const require = createRequire(import.meta.url), env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
const reports = []
for (const mode of only ? [only] : ['normal', 'reduced']) {
  const launcher = join(output, `launch-${mode}.cjs`), report = join(output, `${mode}.json`)
  await writeFile(launcher, `
const {app,BrowserWindow}=require('electron');const {readFileSync,writeFileSync}=require('node:fs');
app.setPath('userData',${JSON.stringify(join(output, `profile-${mode}`))});
let window;const errors=[];
app.whenReady().then(async()=>{
 window=new BrowserWindow({show:false,width:1000,height:900,webPreferences:{sandbox:true,contextIsolation:true,backgroundThrottling:false}});
 window.webContents.on('console-message',event=>{if(event.level==='error'&&!event.message.includes('Electron Security Warning'))errors.push(event.message)});
 await window.loadFile(${JSON.stringify(join(output, 'index.html'))});window.showInactive();
 window.webContents.debugger.attach('1.3');
 await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:${JSON.stringify(mode === 'reduced' ? 'reduce' : 'no-preference')}}]});
 const reduced=await window.webContents.executeJavaScript('matchMedia("(prefers-reduced-motion: reduce)").matches');
 if(reduced!==${JSON.stringify(mode === 'reduced')})throw new Error('Requested motion mode was not applied: '+reduced);
 await window.webContents.executeJavaScript(readFileSync(${JSON.stringify(join(output, 'fixture.js'))},'utf8'));
 const result=await Promise.race([window.webContents.executeJavaScript('window.qaResult'),new Promise((_,reject)=>setTimeout(()=>reject(new Error('Workspace folding QA timed out')),30000))]);
 writeFileSync(${JSON.stringify(join(output, `${mode}.png`))},(await window.webContents.capturePage()).toPNG());
 result.folderComparisons=[];
 const check=(condition,label,detail)=>{result.checks.push(label);if(!condition){result.ok=false;(result.folderFailures??=[]).push({label,detail})}};
 for(const theme of ['light','dark']){
  const comparison=await window.webContents.executeJavaScript('workspaceFolderQa.comparison('+JSON.stringify(theme)+')');
  for(const state of comparison.states){
   const expanded=state.label==='展开';
   check(state.actions===1&&state.expanded===expanded,'real '+theme+' '+state.label+' row reaches its state through one product toggle',state);
   check(expanded?state.openOpacity>.99&&state.closedOpacity<.01:state.closedOpacity>.99&&state.openOpacity<.01,'real '+theme+' '+state.label+' row has only the matching folder SVG visible',state);
   check(state.visibleIcon===(expanded?'folderOpen':'folder')&&Math.abs(state.width-16)<.1&&Math.abs(state.height-16)<.1,'real '+theme+' '+state.label+' row uses distinct production 16px folder geometry',state);
  }
  const path=${JSON.stringify(output)}+'/'+${JSON.stringify(mode)}+'-folders-'+theme+'.png';
  writeFileSync(path,(await window.webContents.capturePage(comparison.bounds)).toPNG());result.folderComparisons.push({...comparison,screenshot:path});
 }
 result.consoleErrors=errors;result.mode=${JSON.stringify(mode)};result.styleMode=${JSON.stringify(renderer ? 'installed-renderer-styles' : 'source-styles')};if(errors.length)result.ok=false;
 writeFileSync(${JSON.stringify(report)},JSON.stringify(result,null,2));
 console.log(JSON.stringify({ok:result.ok,mode:result.mode,checks:result.checks.length,motions:result.motions.length}));window.destroy();app.exit(result.ok?0:1);
}).catch(async error=>{const failure={ok:false,error:String(error.stack||error),errors};writeFileSync(${JSON.stringify(report)},JSON.stringify(failure,null,2));if(window&&!window.isDestroyed())writeFileSync(${JSON.stringify(join(output, `${mode}-failure.png`))},(await window.webContents.capturePage()).toPNG());console.error(error.stack||error);app.exit(1)});
`)
  try {
    const result = await promisify(execFile)(require('electron'), [...(process.platform === 'linux' ? ['--no-sandbox'] : []), launcher], { cwd: repositoryRoot, env, timeout: 45_000, maxBuffer: 2 * 1024 * 1024 })
    process.stdout.write(result.stdout)
  } catch (error) {
    if (error.stdout) process.stdout.write(error.stdout)
    if (error.stderr) process.stderr.write(error.stderr)
    throw error
  }
  reports.push(JSON.parse(await readFile(report, 'utf8')))
}
await writeFile(join(output, 'result.json'), JSON.stringify({ ok: reports.every(report => report.ok), baseline, renderer, reports }, null, 2))
console.log(JSON.stringify({ ok: true, output }))
