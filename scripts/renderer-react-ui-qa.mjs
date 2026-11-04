/** Isolated source React timeline, virtual history, rich content and focus QA. */
import { build } from 'esbuild'
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { repositoryRoot, workspaceSourceAliases } from './workspace-packages.mjs'

const output = resolve(process.env.FLUXAGENT_RENDERER_REACT_QA_DIR || join(repositoryRoot, 'apps/desktop/generated/renderer-react-ui-qa'))
await mkdir(output, { recursive: true })
const bundle = await build({ entryPoints: [join(repositoryRoot, 'scripts/renderer-long-session-qa.ts')], bundle: true, platform: 'browser', format: 'iife',
  outfile: join(output, 'fixture.js'), write: false, metafile: true, alias: Object.fromEntries(workspaceSourceAliases().map(entry => [entry.find, entry.replacement])) })
const styles = await build({ entryPoints: [join(repositoryRoot, 'apps/desktop/renderer/styles.css')], bundle: true, write: false, outfile: join(output, 'styles.css') })
const script = bundle.outputFiles.find(file => file.path.endsWith('.js')).text
const css = [...styles.outputFiles, ...bundle.outputFiles.filter(file => file.path.endsWith('.css'))].map(file => file.text).join('\n')
await writeFile(join(output, 'fixture.js'), script)
await writeFile(join(output, 'styles.css'), css)
await writeFile(join(output, 'manifest.json'), JSON.stringify({ frozenAt: new Date().toISOString(), bundleSha256: createHash('sha256').update(script).digest('hex'), inputs: Object.keys(bundle.metafile.inputs) }, null, 2))
await writeFile(join(output, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="styles.css"><style>body{margin:0;padding:24px}.main-scroll{display:block!important;height:auto!important;overflow:visible!important}</style></head><body></body></html>')
const launcher = join(output, 'launch.cjs')
await writeFile(launcher, `
const {app,BrowserWindow}=require('electron');const {readFileSync,writeFileSync}=require('node:fs');const {join}=require('node:path');
app.setPath('userData',${JSON.stringify(join(output, 'profile'))});
let window;const errors=[];
app.whenReady().then(async()=>{
 window=new BrowserWindow({show:false,width:1280,height:900,webPreferences:{sandbox:true,contextIsolation:true,backgroundThrottling:false}});
 window.webContents.on('console-message',event=>{if(event.level==='error')errors.push(event.message)});
 await window.loadFile(${JSON.stringify(join(output, 'index.html'))});window.showInactive();
 await window.webContents.executeJavaScript(readFileSync(${JSON.stringify(join(output, 'fixture.js'))},'utf8'));
 const result=await Promise.race([window.webContents.executeJavaScript('window.qaResult'),new Promise((_,reject)=>setTimeout(()=>reject(new Error('React timeline QA timed out')),120000))]);
 result.consoleErrors=errors;result.versions=process.versions;if(errors.length)result.ok=false;
 writeFileSync(${JSON.stringify(join(output, 'result.json'))},JSON.stringify(result,null,2));
 writeFileSync(${JSON.stringify(join(output, 'renderer.png'))},(await window.webContents.capturePage()).toPNG());
 await window.webContents.executeJavaScript('rendererQaScreenshots.history(); new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
 writeFileSync(${JSON.stringify(join(output, 'history.png'))},(await window.webContents.capturePage()).toPNG());
 console.log(JSON.stringify(result));window.destroy();app.exit(result.ok?0:1);
}).catch(async error=>{if(window&&!window.isDestroyed()){writeFileSync(${JSON.stringify(join(output, 'failure.png'))},(await window.webContents.capturePage()).toPNG());writeFileSync(${JSON.stringify(join(output, 'failure.json'))},JSON.stringify({error:String(error.stack||error),errors,html:await window.webContents.executeJavaScript('document.body.innerHTML').catch(()=>null)},null,2))}console.error(error.stack||error);app.exit(1)});
`)
const require = createRequire(import.meta.url), env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
try {
  const result = await promisify(execFile)(require('electron'), [...(process.platform === 'linux' ? ['--no-sandbox'] : []), launcher], { cwd: repositoryRoot, env, timeout: 150_000, maxBuffer: 4 * 1024 * 1024 })
  process.stdout.write(result.stdout)
} catch (error) {
  if (error.stdout) process.stdout.write(error.stdout)
  if (error.stderr) process.stderr.write(error.stderr)
  throw error
}
const report = JSON.parse(await readFile(join(output, 'result.json'), 'utf8'))
if (!report.ok) throw new Error('React source renderer assertions failed')
await Promise.all(['failure.json', 'failure.png'].map(name => rm(join(output, name), { force: true })))
