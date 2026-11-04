/** Offline renderer benchmark. Freeze before edits; replay immutable bundles after edits.
 * node scripts/renderer-performance.mjs --label=baseline --source-overrides=apps/desktop/generated/renderer-performance/baseline-sources --freeze-only
 * node scripts/renderer-performance.mjs --label=baseline --run-only
 * node scripts/renderer-performance.mjs --label=optimized
 * node scripts/renderer-performance.mjs --compare=baseline,optimized
 * --frames=180 --tools=500,2000 --markdown=20000,100000 --locale=en|zh-CN --output=<directory> --hidden
 * Timing is machine dependent. Performance reports are not installed-app or live-model evidence.
 */
import { build } from 'esbuild'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { repositoryRoot, workspaceSourceAliases } from './workspace-packages.mjs'

const args = new Map(process.argv.slice(2).map(value => { const at = value.indexOf('='); return at < 0 ? [value, true] : [value.slice(0, at), value.slice(at + 1)] }))
const output = resolve(String(args.get('--output') || process.env.FLUXAGENT_RENDERER_PERF_DIR || join(repositoryRoot, 'apps/desktop/generated/renderer-performance')))
const label = String(args.get('--label') || 'optimized')
if (!/^[a-zA-Z0-9_-]+$/u.test(label)) throw new Error('label must be a simple filename')
const list = (value, fallback) => String(value || fallback).split(',').map(Number).filter(value => Number.isSafeInteger(value) && value > 0)
const frames = Number(args.get('--frames') || 180)
if (!Number.isSafeInteger(frames) || frames < 1) throw new Error('frames must be positive')
const locale = String(args.get('--locale') || 'zh-CN')
if (!['en', 'zh-CN'].includes(locale)) throw new Error('locale must be en or zh-CN')
const config = { label, frames, tools: list(args.get('--tools'), '500,2000'), markdownBytes: list(args.get('--markdown'), '20000,100000'), correctness: label !== 'baseline', locale }
if (!config.tools.length || !config.markdownBytes.length) throw new Error('tools and markdown must contain positive integers')
const directory = join(output, label)
const digest = data => createHash('sha256').update(data).digest('hex')
await mkdir(directory, { recursive: true })

if (args.has('--compare')) {
  const labels = String(args.get('--compare')).split(',')
  if (labels.length !== 2) throw new Error('compare requires two labels')
  const [before, after] = await Promise.all(labels.map(async name => JSON.parse(await readFile(join(output, name, 'result.json'), 'utf8'))))
  for (const runtime of ['electron', 'chrome', 'v8']) if (before.versions[runtime] !== after.versions[runtime]) throw new Error(`Comparison runtime differs: ${runtime}`)
  const ratios = before.cases.map(entry => {
    const next = after.cases.find(candidate => candidate.case === entry.case)
    if (!next) throw new Error(`Comparison case is missing: ${entry.case}`)
    for (const property of ['frames', 'tools', 'inputBytes', 'outputBytesPerTool']) if (entry[property] !== next[property]) throw new Error(`Case inputs differ: ${entry.case}.${property}`)
    const metrics = value => ({ initialMs: value.initialMs, settlementMs: value.settlementMs, updateP95Ms: value.update.p95Ms, frameP95Ms: value.frame.p95Ms,
      maxFrameMs: value.frame.maxMs, domNodes: value.domNodes, expandedDomNodes: value.expandedDomNodes, expansionMs: value.expansionMs,
      longTaskCount: value.longTaskCount, longTaskTotalMs: value.longTaskTotalMs, heapUsedBytes: value.heapUsedBytes,
      historicalMutations: value.historicalMutations, resolveToolCalls: value.resolveToolCalls })
    return { case: entry.case, before: metrics(entry), after: metrics(next), updateP95ReductionPercent: entry.update.p95Ms ? (1 - next.update.p95Ms / entry.update.p95Ms) * 100 : null }
  })
  const report = { before: labels[0], after: labels[1], beforeBundleSha256: before.bundleSha256, afterBundleSha256: after.bundleSha256, cases: ratios, note: 'Same deterministic input and Electron runtime. This is isolated source-renderer evidence, not installed application or IPC/runtime end-to-end evidence.' }
  await writeFile(join(output, 'comparison.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
  process.exit(0)
}

if (!args.has('--run-only')) {
  const overrides = args.get('--source-overrides') ? resolve(String(args.get('--source-overrides'))) : undefined
  const overrideMap = new Map([
    ['packages/renderer/src/richContent.ts', 'richContent.ts'], ['packages/renderer/src/scheduler.ts', 'scheduler.ts'],
    ['apps/desktop/renderer/executionFlow.ts', 'executionFlow.ts'], ['apps/desktop/renderer/executionFlowModel.ts', 'executionFlowModel.ts'], ['apps/desktop/renderer/executionToolContent.ts', 'executionToolContent.ts'],
    ['packages/renderer/src/taskExecutionFlow.ts', 'taskExecutionFlow.ts'], ['packages/renderer/src/taskExecutionFlowModel.ts', 'taskExecutionFlowModel.ts'], ['packages/renderer/src/taskExecutionToolContent.ts', 'taskExecutionToolContent.ts'],
  ].map(([source, basename]) => [resolve(repositoryRoot, source), overrides && join(overrides, basename)]))
  const inputs = {}
  const bundle = await build({ entryPoints: [join(repositoryRoot, 'scripts/fixtures/renderer-performance.ts')], bundle: true, format: 'iife', platform: 'browser', write: false, metafile: true, outfile: join(directory, 'fixture.js'),
    alias: Object.fromEntries(workspaceSourceAliases().map(entry => [entry.find, entry.replacement])),
    plugins: [{ name: 'freeze-source-inputs', setup(builder) {
      builder.onLoad({ filter: /\.(?:[mc]?js|tsx?|css)$/ }, async ({ path }) => {
        const alternate = overrideMap.get(path), actual = alternate && existsSync(alternate) ? alternate : path
        const contents = await readFile(actual, 'utf8')
        inputs[relative(repositoryRoot, path)] = { sha256: digest(contents), ...(actual !== path ? { override: relative(repositoryRoot, actual) } : {}) }
        return { contents, resolveDir: dirname(path), loader: path.endsWith('.css') ? 'css' : path.endsWith('.tsx') ? 'tsx' : path.endsWith('.ts') ? 'ts' : 'js' }
      })
    } }],
  })
  const styles = await build({ entryPoints: [join(repositoryRoot, 'apps/desktop/renderer/styles.css')], bundle: true, write: false, outfile: join(directory, 'styles.css') })
  const code = bundle.outputFiles.find(file => file.path.endsWith('.js')).text
  const css = [...styles.outputFiles, ...bundle.outputFiles.filter(file => file.path.endsWith('.css'))].map(file => file.text).join('\n')
  await writeFile(join(directory, 'fixture.js'), code)
  await writeFile(join(directory, 'styles.css'), css)
  await writeFile(join(directory, 'manifest.json'), JSON.stringify({ frozenAt: new Date().toISOString(), config, bundleSha256: digest(code), cssSha256: digest(css), inputs }, null, 2))
  await writeFile(join(directory, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="styles.css"><style>body{margin:0}.main-scroll{height:100vh;overflow:auto;padding:48px 24px}.transcript{max-width:900px;margin:0 auto}</style></head><body><main class="main-scroll conversation-mode"><div class="transcript" id="transcript"></div></main></body></html>')
  console.log(`Frozen ${label}: ${digest(code)}`)
}
if (args.has('--freeze-only')) process.exit(0)

const manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'))
const code = await readFile(join(directory, 'fixture.js'), 'utf8')
if (digest(code) !== manifest.bundleSha256) throw new Error('Frozen bundle changed since capture')
if (digest(await readFile(join(directory, 'styles.css'))) !== manifest.cssSha256) throw new Error('Frozen CSS changed since capture')
const launcher = join(directory, 'launch.cjs')
await writeFile(launcher, `
const { app, BrowserWindow } = require('electron')
const { readFileSync, writeFileSync } = require('node:fs')
app.setPath('userData', ${JSON.stringify(join(directory, 'profile'))})
app.commandLine.appendSwitch('js-flags', '--expose-gc')
app.commandLine.appendSwitch('enable-precise-memory-info')
let window
app.whenReady().then(async () => {
 window = new BrowserWindow({show:false,width:1280,height:900,webPreferences:{sandbox:true,contextIsolation:true,backgroundThrottling:false}})
 const errors=[]
 window.webContents.on('render-process-gone', (_, info) => { console.error(info); app.exit(1) })
 window.webContents.on('console-message', event => { if (event.level === 'error') errors.push(event.message) })
 await window.loadFile(${JSON.stringify(join(directory, 'index.html'))})
 if (!${JSON.stringify(args.has('--hidden'))}) window.showInactive()
 await window.webContents.executeJavaScript('window.rendererPerformanceConfig = ' + ${JSON.stringify(JSON.stringify(manifest.config))})
 await window.webContents.executeJavaScript(readFileSync(${JSON.stringify(join(directory, 'fixture.js'))}, 'utf8'))
 const result = await Promise.race([window.webContents.executeJavaScript('window.rendererPerformanceResult'), new Promise((_,reject)=>setTimeout(()=>reject(new Error('Performance replay timed out')), 300000))])
 result.bundleSha256=${JSON.stringify(manifest.bundleSha256)}; result.versions=process.versions; result.consoleErrors=errors
 writeFileSync(${JSON.stringify(join(directory, 'result.json'))}, JSON.stringify(result,null,2))
 writeFileSync(${JSON.stringify(join(directory, 'renderer.png'))}, (await window.webContents.capturePage()).toPNG())
 console.log(JSON.stringify(result))
 window.destroy(); app.exit(errors.length ? 1 : 0)
}).catch(async error=>{if(window&&!window.isDestroyed()){writeFileSync(${JSON.stringify(join(directory, 'failure.png'))},(await window.webContents.capturePage()).toPNG());writeFileSync(${JSON.stringify(join(directory, 'failure-dom.json'))},JSON.stringify(await window.webContents.executeJavaScript('({html:document.body.innerHTML,partial:window.rendererPerformancePartial,lastCase:window.rendererPerformanceLastCase})').catch(()=>null),null,2))}console.error(error.stack);app.exit(1)})
`)
const require = createRequire(import.meta.url), env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const child = await promisify(execFile)(require('electron'), [...(process.platform === 'linux' ? ['--no-sandbox'] : []), launcher], { cwd: repositoryRoot, env, timeout: 330_000, maxBuffer: 4 * 1024 * 1024 }).catch(async error => {
  await writeFile(join(directory, 'failure.json'), JSON.stringify({ error: String(error.stack || error), stdout: error.stdout || '', stderr: error.stderr || '', bundleSha256: manifest.bundleSha256 }, null, 2))
  if (error.stdout) process.stdout.write(error.stdout); if (error.stderr) process.stderr.write(error.stderr); throw error
})
process.stdout.write(child.stdout)
