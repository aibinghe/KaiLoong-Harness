/** Focused production-workbench regression: live rows crossing a virtualized history boundary. */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { repositoryRoot, workspaceSourceAliases } from './workspace-packages.mjs'

const output = resolve(process.argv.find(value => value.startsWith('--output='))?.slice('--output='.length)
  || join(repositoryRoot, 'apps/desktop/generated/transcript-virtual-history-qa'))
const navigationOnly = process.argv.includes('--navigation-only')
const rendererDirectoryArgument = process.argv.find(value => value.startsWith('--renderer='))?.slice('--renderer='.length)
const rendererDirectory = rendererDirectoryArgument ? resolve(rendererDirectoryArgument) : undefined
await mkdir(output, { recursive: true })
const hashes = {}, digest = value => createHash('sha256').update(value).digest('hex')
const tracked = /\/(?:apps\/desktop\/renderer\/(?:workbench|transcriptViewport|transcriptFollow)|packages\/renderer\/src\/(?:taskExecutionFlowReact|taskExecutionProjection|richContentReact))\.(?:tsx?|css)$/
await build({
  entryPoints: [join(repositoryRoot, 'scripts/transcript-stability-fixture.ts')],
  bundle: true, format: 'iife', platform: 'browser', outfile: join(output, 'fixture.js'),
  loader: { '.woff': 'file', '.wasm': 'file', '.webp': 'file', '.png': 'file' }, logLevel: 'warning',
  alias: Object.fromEntries(workspaceSourceAliases().map(entry => [entry.find, entry.replacement])),
  plugins: [{ name: 'focused-source-provenance', setup(builder) {
    if (rendererDirectory) builder.onLoad({ filter: /transcript-stability-fixture\.ts$/ }, async args => {
      const source = await readFile(args.path, 'utf8')
      const contents = source.replace(/^import (?!type\b).*\n/gm, '')
        .replace(/^initializeTheme\(\)\n/m, '').replace(/^initializeUiPreferences\(\)\n/m, '')
        .replace(/^const dispose = mountWorkbench\([^\n]+\n/m, 'const dispose = () => {}\n')
      assert.ok(!contents.includes('mountWorkbench') && !contents.includes('initializeTheme') && !contents.includes('initializeUiPreferences'), 'asset mode must not bundle a source renderer')
      return { contents, loader: 'ts', resolveDir: dirname(args.path) }
    })
    builder.onLoad({ filter: tracked }, async args => {
      const contents = await readFile(args.path, 'utf8')
      hashes[relative(repositoryRoot, args.path)] = digest(contents)
      return { contents, loader: args.path.endsWith('.css') ? 'css' : args.path.endsWith('.tsx') ? 'tsx' : 'ts', resolveDir: dirname(args.path) }
    })
    builder.onResolve({ filter: /\?worker&inline$/ }, args => ({ path: args.path, namespace: 'qa-unused-worker' }))
    builder.onLoad({ filter: /.*/, namespace: 'qa-unused-worker' }, () => ({ contents: 'export default class UnusedWorker {}', loader: 'js' }))
  } }],
})
const bootstrap = 'localStorage.setItem("fluxagent.interface-language","zh-CN");localStorage.setItem("fluxagent.desktop.ui",JSON.stringify({font:"times",completionSound:false}));'
let rendererManifest
if (rendererDirectory) {
  const filesIn = async directory => (await Promise.all((await readdir(directory, { withFileTypes: true }))
    .map(entry => entry.isDirectory() ? filesIn(join(directory, entry.name)) : [join(directory, entry.name)]))).flat()
  const files = (await filesIn(rendererDirectory)).sort()
  const originalHtml = await readFile(join(rendererDirectory, 'index.html'), 'utf8')
  assert.ok(/<script\b[^>]*type="module"/.test(originalHtml), 'asset index must load the production module')
  await writeFile(join(output, 'bootstrap.js'), bootstrap)
  const html = originalHtml.replace(/base-uri\s+'none';?\s*/g, '').replace(/<head>/i,
    `<head><base href="${pathToFileURL(rendererDirectory + '/').href}"><script src="${pathToFileURL(join(output, 'bootstrap.js')).href}"></script><script src="${pathToFileURL(join(output, 'fixture.js')).href}"></script>`)
  await writeFile(join(output, 'index.html'), html)
  rendererManifest = { directory: rendererDirectory, indexSha256: digest(originalHtml),
    files: Object.fromEntries(await Promise.all(files.map(async path => [relative(rendererDirectory, path), digest(await readFile(path))]))),
    wrapperAdjustment: 'Base URL loads the original asset files; only base-uri is removed from the isolated wrapper CSP. Product asset bytes stay unchanged.' }
} else {
  await writeFile(join(output, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="fixture.css"></head><body><div id="app"></div><script>' + bootstrap + '</script><script src="fixture.js"></script></body></html>')
}
await writeFile(join(output, 'manifest.json'), JSON.stringify({ createdAt: new Date().toISOString(), mode: rendererDirectory ? 'packaged-renderer' : 'source',
  ...(rendererDirectory ? { renderer: rendererManifest } : { sourceInputs: hashes }), bundleSha256: digest(await readFile(join(output, 'fixture.js'))), fixture: 'scripts/transcript-stability-fixture.ts' }, null, 2))
await Promise.all(['result.json', 'failure.json'].map(name => rm(join(output, name), { force: true })))
const launcher = join(output, 'launch.cjs')
await writeFile(launcher, `
const { app, BrowserWindow } = require('electron');
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
app.setPath('userData', ${JSON.stringify(join(output, 'profile'))});
const records = [], failures = [], errors = [];
let window;
app.whenReady().then(async () => {
  window = new BrowserWindow({ show: false, width: 1440, height: 900, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  window.webContents.on('console-message', event => { if (event.level === 'error' && !event.message.includes('Electron Security Warning')) errors.push(event.message) });
  await window.loadFile(${JSON.stringify(join(output, 'index.html'))});
  window.webContents.debugger.attach('1.3');
  const evaluate = expression => window.webContents.executeJavaScript(expression);
  const frames = async (count = 12) => { for (let i = 0; i < count; i++) await evaluate('new Promise(resolve => requestAnimationFrame(resolve))') };
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (predicate, label) => { const limit = Date.now() + 10000; while (Date.now() < limit) { if (await predicate()) return; await pause(25) } throw new Error('Timed out: ' + label) };
  const measure = () => evaluate('({...transcriptQa.measure(), virtualized:document.querySelector("#transcript").dataset.executionVirtualized, historyCount:Number(document.querySelector("#transcript").dataset.executionHistoryCount), mountedHistory:Number(document.querySelector("#transcript").dataset.executionMountedHistory)})');
  const row = (state, id) => state.rows.find(item => item.id === id);
  const check = (ok, label, detail) => { if (!ok) failures.push({ label, detail }) };
  const send = async () => {
    await evaluate('(()=>{const input=document.querySelector("#task-input");input.value="长历史中的最新用户输入";input.dispatchEvent(new Event("input",{bubbles:true}));document.querySelector("#run-button").click()})()');
    await until(() => evaluate('transcriptQa.pending().submit'), 'pending new input');
    await evaluate('transcriptQa.ack();transcriptQa.commitInput()'); await frames();
    await evaluate('transcriptQa.answer("最新助手回复应在运行、暂停、恢复、完成时保留同一条消息。")'); await frames();
  };
  const editorState = () => evaluate('(()=>{const original=window.__historyEditor,current=document.querySelector("[data-turn-id=new-user] textarea");return {same:current===original,connected:Boolean(original?.isConnected),focused:document.activeElement===original,value:current?.value,start:current?.selectionStart,end:current?.selectionEnd}})()');
  await until(() => evaluate('Boolean(window.transcriptQa&&document.querySelector("#run-button"))'), 'workbench');
  for (const width of ${navigationOnly ? '[]' : '[1440, 760]'}) for (const count of [21, 35]) {
    window.setContentSize(width, 900); await frames();
    for (const editing of [false, true]) {
      await evaluate('transcriptQa.reset(' + count + ')'); await frames(24);
      const initial = await measure();
      check(initial.virtualized === 'true' && initial.historyCount > 60, 'fixture really crosses the 60-item virtualization boundary', { width, count, initial });
      await send(); const streaming = await measure();
      const reference = { user: row(streaming, 'new-user')?.identity, answer: row(streaming, 'new-answer')?.identity };
      check(Boolean(reference.user && reference.answer), 'both live messages mount before the status transition', { width, count, streaming });
      const states = [{ status: 'streaming', state: streaming }];
      if (editing) {
        await evaluate('transcriptQa.status("completed")'); await frames();
        const completed = await measure();
        check(row(completed, 'new-user')?.identity === reference.user && row(completed, 'new-answer')?.identity === reference.answer,
          'completed messages retain identity before opening the editor', { width, count, reference, completed });
        const opened = await evaluate('(()=>{const row=document.querySelector("[data-turn-id=new-user]"),edit=row?.querySelectorAll(".message-action")[1];if(!edit)return false;edit.click();const input=row.querySelector("textarea");if(!input)return false;input.value="不可被虚拟历史状态更新覆盖的编辑草稿";input.focus({preventScroll:true});input.setSelectionRange(3,9);window.__historyEditor=input;return true})()');
        check(opened, 'latest historical input can be edited', { width, count, completed });
        if (opened) {
          await frames(); const beforeWheel = await measure();
          await window.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', x: beforeWheel.rect.x + beforeWheel.rect.width / 2, y: beforeWheel.rect.y + 160, deltaX: 0, deltaY: -900 });
          await pause(350); await frames();
        }
        for (const status of ['paused', 'running', 'completed']) {
          await evaluate('transcriptQa.status(' + JSON.stringify(status) + ');transcriptQa.replay()'); await frames(18);
          const state = await measure(), editor = await editorState(); states.push({ status, state, editor });
          check(editor.same && editor.connected && editor.focused && editor.value === '不可被虚拟历史状态更新覆盖的编辑草稿' && editor.start === 3 && editor.end === 9,
            'offscreen focused editor survives virtualized ' + status + ' and snapshot', { width, count, editor, state });
          check(row(state, 'new-user')?.identity === reference.user, 'editing input keeps its original message DOM in ' + status, { width, count, reference, state });
        }
      } else {
        for (const status of ['paused', 'running', 'completed']) {
          await evaluate('transcriptQa.status(' + JSON.stringify(status) + ');transcriptQa.replay()');
          const samples = [];
          for (let frame = 0; frame < 12; frame++) { await frames(1); samples.push(await measure()) }
          states.push({ status, state: samples.at(-1), samples });
          check(samples.every(state => row(state, 'new-user')?.identity === reference.user && row(state, 'new-answer')?.identity === reference.answer),
            'visible live messages retain DOM identity through virtualized ' + status, { width, count, reference, samples });
        }
      }
      records.push({ width, count, editing, initial, reference, states });
      writeFileSync(join(${JSON.stringify(output)}, width + '-' + count + '-' + (editing ? 'editor' : 'identity') + '.png'), (await window.webContents.capturePage()).toPNG());
    }
  }
  window.setContentSize(1440, 900); await frames();
  for (const targetIndex of [0, 7]) {
    await evaluate('(()=>{const t=document.querySelector("#transcript");window.__navigationWrites=[];let proto=t,descriptor;while(proto&&!descriptor){descriptor=Object.getOwnPropertyDescriptor(proto,"scrollTop");proto=Object.getPrototypeOf(proto)}Object.defineProperty(t,"scrollTop",{configurable:true,get(){return descriptor.get.call(t)},set(value){window.__navigationWrites.push({kind:"scrollTop",value,stack:new Error().stack});descriptor.set.call(t,value)}});const original=t.scrollTo;t.scrollTo=function(...args){window.__navigationWrites.push({kind:"scrollTo",args,stack:new Error().stack});return original.apply(t,args)}})()');
    await evaluate('transcriptQa.reset(35)'); await frames(24);
    const before = await measure();
    check(!row(before, 'user-' + targetIndex), 'navigation target begins outside the mounted virtual window', { targetIndex, before });
    const mountWrites = await evaluate('window.__navigationWrites');
    check(mountWrites.every(write => write.kind === 'scrollTop' && write.stack.includes('writeScroll')),
      'virtualizer mount leaves all position writes to TranscriptViewport', { targetIndex, mountWrites });
    await evaluate('window.__navigationWrites=[]');
    const immediate = await evaluate('(()=>{const t=document.querySelector("#transcript"),marker=document.querySelectorAll(".conversation-navigator-marker")[' + targetIndex + '];if(!marker)return{missingMarker:true};marker.click();const target=t.querySelector("[data-turn-id=user-' + targetIndex + ']");return{mounted:Boolean(target),top:target?target.getBoundingClientRect().top-t.getBoundingClientRect().top:null}})()');
    check(immediate.mounted && Math.abs(immediate.top - 12) <= 2, 'offscreen navigation synchronously mounts and positions its target', { targetIndex, immediate });
    const samples = [];
    for (let frame = 0; frame < 24; frame++) { await frames(1); samples.push(await measure()) }
    check(samples.every(state => { const target = row(state, 'user-' + targetIndex); return target && Math.abs(target.top - 12) <= 2 }),
      'virtual row measurement after navigation keeps the target at 12px', { targetIndex, samples });
    const writes = await evaluate('window.__navigationWrites');
    check(writes.length > 0 && writes.every(write => write.kind === 'scrollTop' && write.stack.includes('writeScroll')),
      'offscreen navigation has only TranscriptViewport position writes', { targetIndex, writes });
    records.push({ case: 'offscreen-navigation', targetIndex, before, mountWrites, immediate, samples, writes });
    await evaluate('delete document.querySelector("#transcript").scrollTop;delete document.querySelector("#transcript").scrollTo');
  }
  check(errors.length === 0, 'no renderer console errors', { errors });
  const report = { ok: failures.length === 0, mode: ${JSON.stringify(rendererDirectory ? 'packaged-renderer' : 'source')}, records, failures, errors,
    scope: ${JSON.stringify(rendererDirectory ? 'Original packaged renderer module and CSS; isolated deterministic bridge; native wheel; >60 historical ViewItems. Installed app process and live model behavior are separate.' : 'Real production workbench source and native wheel; isolated deterministic bridge; >60 historical ViewItems. Installed app and live model behavior are separate.')} };
  writeFileSync(join(${JSON.stringify(output)}, 'result.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ok: report.ok, records: records.length, failures: failures.map(item => item.label), errors, output: ${JSON.stringify(output)} }, null, 2));
  window.destroy(); app.exit(report.ok ? 0 : 1);
}).catch(async error => {
  writeFileSync(join(${JSON.stringify(output)}, 'failure.json'), JSON.stringify({ error: String(error.stack || error), records, failures, errors }, null, 2));
  if (window && !window.isDestroyed()) writeFileSync(join(${JSON.stringify(output)}, 'failure.png'), (await window.webContents.capturePage()).toPNG());
  console.error(error.stack || error); app.exit(1);
});
`)
const require = createRequire(import.meta.url), env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
let launchError
try { const run = await promisify(execFile)(require('electron'), [launcher], { env, timeout: 120_000, maxBuffer: 2 * 1024 * 1024 }); process.stdout.write(run.stdout) }
catch (error) { if (error.stdout) process.stdout.write(error.stdout); if (error.stderr) process.stderr.write(error.stderr); launchError = error }
const report = await readFile(join(output, 'result.json'), 'utf8').then(JSON.parse).catch(() => { throw launchError || new Error('No focused QA report') })
assert.ok(report.ok, `${report.failures.length} virtual-history assertions failed; see ${join(output, 'result.json')}`)
