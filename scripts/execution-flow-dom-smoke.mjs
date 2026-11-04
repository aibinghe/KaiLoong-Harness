import { build } from 'esbuild'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { repositoryRoot, workspaceSourceAliases } from './workspace-packages.mjs'

const evidence = resolve(process.env.FLUXAGENT_EXECUTION_QA_DIR || join(repositoryRoot, 'apps/desktop/generated/execution-flow-dom'))
const spacingBaseline = process.env.FLUXAGENT_EXECUTION_SPACING_BASELINE === '1'
await mkdir(evidence, { recursive: true })
const root = await mkdtemp(join(tmpdir(), 'fluxagent-execution-dom-'))
const require = createRequire(import.meta.url)
try {
  const bundle = await build({ entryPoints: [join(repositoryRoot, 'scripts/fixtures/execution-flow-dom.ts')],
    bundle: true, format: 'iife', globalName: 'executionFixture', platform: 'browser', write: false, outfile: join(root, 'fixture.js'),
    alias: Object.fromEntries(workspaceSourceAliases().map(entry => [entry.find, entry.replacement])),
  })
  const styles = await build({ entryPoints: [join(repositoryRoot, 'apps/desktop/renderer/styles.css')], bundle: true, write: false, outfile: join(root, 'styles.css') })
  const css = [...styles.outputFiles, ...bundle.outputFiles.filter(file => file.path.endsWith('.css'))].map(file => file.text).join('\n')
  await writeFile(join(root, 'flow.css'), css)
  await writeFile(join(root, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>')
  await writeFile(join(root, 'fixture.js'), `${bundle.outputFiles.find(file => file.path.endsWith('.js')).text}\nexecutionFixture.runExecutionFlowChecks()`)
  const entry = join(root, 'main.cjs')
  await writeFile(entry, `
const { app, BrowserWindow } = require('electron')
const { readFileSync, writeFileSync } = require('node:fs')
app.setPath('userData', ${JSON.stringify(join(root, 'profile'))})
app.commandLine.appendSwitch('disable-gpu')
app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, width: 1440, height: 1000, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } })
  await window.loadFile(${JSON.stringify(join(root, 'index.html'))})
  await window.webContents.insertCSS(readFileSync(${JSON.stringify(join(root, 'flow.css'))}, 'utf8'))
  await window.webContents.insertCSS('body { margin:0; } .main-scroll { height:100vh; width:100%; padding:48px 24px; overflow:auto; } .transcript { width:min(900px, 100%); margin:0 auto; }')
  const result = await window.webContents.executeJavaScript(readFileSync(${JSON.stringify(join(root, 'fixture.js'))}, 'utf8'))
  const layouts = []
  for (const [theme, width] of [['dark', 1440], ['light', 1440], ['dark', 760]]) {
    window.setSize(width, 1000)
    const metrics = await window.webContents.executeJavaScript(\`(async () => {
      document.documentElement.dataset.theme = '\${theme}'
      await new Promise(resolve => setTimeout(resolve, 250))
      const host = document.querySelector('#verification-flow')
      return { width:innerWidth, scrollWidth:document.documentElement.scrollWidth, hostWidth:host.getBoundingClientRect().width,
        hostScrollWidth:host.scrollWidth, collapsedHeights:[...document.querySelectorAll('.execution-disclosure-content')].map(el => el.getBoundingClientRect().height),
        triggerHeights:[...document.querySelectorAll('.execution-stage-trigger, .execution-thought-trigger, .execution-action-trigger')].map(el => el.getBoundingClientRect().height) }
    })()\`)
    layouts.push({ theme, ...metrics })
    if (metrics.scrollWidth > metrics.width || metrics.hostScrollWidth > Math.ceil(metrics.hostWidth) + 1 || metrics.collapsedHeights.some(height => height > .5)) result.failures.push('collapsed geometry within viewport: ' + JSON.stringify({ theme, ...metrics }))
    writeFileSync(${JSON.stringify(evidence)} + '/execution-' + theme + '-' + width + '.png', (await window.webContents.capturePage()).toPNG())
  }
  const completionLayouts = []
  for (const [theme, width] of [['dark', 1440], ['light', 1440], ['dark', 760]]) {
    window.setSize(width, 1000)
    for (const expanded of [false, true]) {
      const metrics = await window.webContents.executeJavaScript(\`(async () => {
        document.documentElement.dataset.theme = '\${theme}'
        executionFixture.renderCompletionScene(\${expanded})
        document.querySelector('.main-scroll').scrollTop = 0
        await new Promise(resolve => setTimeout(resolve, 250))
        const host = document.querySelector('#verification-flow')
        const process = host.querySelector(':scope > .execution-process')
        const trigger = process?.querySelector(':scope > .execution-process-trigger')
        const shell = process?.querySelector(':scope > .execution-disclosure-content')
        const answer = host.querySelector(':scope > [data-execution-key="node:completion-final"]')
        return { width: innerWidth, scrollWidth: document.documentElement.scrollWidth,
          hostWidth: host.getBoundingClientRect().width, hostScrollWidth: host.scrollWidth,
          processes: host.querySelectorAll('.execution-process').length,
          expanded: trigger?.getAttribute('aria-expanded') === 'true', triggerHeight: trigger?.getBoundingClientRect().height,
          processBodyHeight: shell?.getBoundingClientRect().height, processHidden: shell?.getAttribute('aria-hidden'),
          processInert: shell?.inert,
          childKeys: Array.from(process?.querySelector('.execution-process-body')?.children || []).map(element => element.dataset.executionKey),
          answerOutsideProcess: Boolean(answer && !answer.closest('.execution-process')),
          finalText: answer?.textContent, finalHeight: answer?.getBoundingClientRect().height,
          finalTop: answer?.getBoundingClientRect().top, finalBottom: answer?.getBoundingClientRect().bottom }
      })()\`)
      completionLayouts.push({ theme, width, expectedExpanded: expanded, ...metrics })
      if (metrics.processes !== 1 || metrics.expanded !== expanded || metrics.triggerHeight < 24
        || metrics.childKeys.join(',') !== 'node:completion-progress,node:completion-thought,work:read,work:cmd1,node:edit'
        || !metrics.answerOutsideProcess || !metrics.finalText?.includes('最终总结保持直接可见') || metrics.finalHeight <= 0
        || metrics.scrollWidth > metrics.width || metrics.hostScrollWidth > Math.ceil(metrics.hostWidth) + 1
        || (expanded ? metrics.processBodyHeight <= 0 || metrics.processHidden !== 'false' || metrics.processInert
          : metrics.processBodyHeight > .5 || metrics.processHidden !== 'true' || !metrics.processInert)) {
        result.failures.push('completed process folding geometry and final delivery: ' + JSON.stringify({ theme, width, expectedExpanded: expanded, ...metrics }))
      }
      writeFileSync(${JSON.stringify(evidence)} + '/completion-' + (expanded ? 'expanded' : 'collapsed') + '-' + theme + '-' + width + '.png', (await window.webContents.capturePage()).toPNG())
    }
  }
  result.checks.push('completed task process has zero collapsed height, retains its ordered children and expands under dark, light and narrow layouts while the final summary stays outside')
  const identity = await window.webContents.executeJavaScript('executionFixture.runAssistantIdentityChecks()')
  result.checks.push(...identity.checks)
  result.failures.push(...identity.failures)
  const identityLayouts = []
  for (const [scene, theme, width] of [
    ['chat-awaiting', 'dark', 1440], ['chat-streaming', 'dark', 1440],
    ['chat-completed', 'light', 1440], ['chat-completed', 'dark', 1440], ['chat-completed', 'dark', 760],
    ['history', 'light', 1440], ['history', 'dark', 760], ['task', 'dark', 1440],
  ]) {
    window.setSize(width, 1000)
    const metrics = await window.webContents.executeJavaScript(\`(async () => {
      document.documentElement.dataset.theme = '\${theme}'
      executionFixture.renderAssistantIdentityScene('\${scene}')
      document.querySelector('.main-scroll').scrollTop = 0
      await new Promise(resolve => setTimeout(resolve, 120))
      const host = document.querySelector('#verification-identity')
      const palette = document.createElement('span'); palette.style.color = 'var(--text)'; palette.style.backgroundColor = 'var(--surface)'; host.append(palette)
      const expectedHead = getComputedStyle(palette).color, expectedEyes = getComputedStyle(palette).backgroundColor; palette.remove()
      return { width: innerWidth, scrollWidth: document.documentElement.scrollWidth, hostWidth: host.getBoundingClientRect().width, hostScrollWidth: host.scrollWidth,
        headers: host.querySelectorAll('.execution-run-header').length,
        durations: Array.from(host.querySelectorAll('.execution-run-duration')).filter(element => !element.hidden && getComputedStyle(element).display !== 'none' && element.textContent.trim()).length,
        avatars: Array.from(host.querySelectorAll('.execution-run-header .fluxbot-avatar')).map(avatar => { const rect = avatar.getBoundingClientRect(); return { width: rect.width, height: rect.height, top: rect.top, bottom: rect.bottom,
          eyes: avatar.querySelectorAll('[data-bot-eye]').length, head: getComputedStyle(avatar.querySelector('[data-bot-head]')).fill,
          eyeFill: getComputedStyle(avatar.querySelector('[data-bot-eye]')).fill, expectedHead, expectedEyes } }) }
    })()\`)
    identityLayouts.push({ scene, theme, ...metrics })
    const expected = scene === 'history' ? 2 : 1
    if (metrics.headers !== expected || metrics.avatars.length !== expected || metrics.durations !== (scene === 'task' ? 1 : 0)) result.failures.push('assistant identity count and timing: ' + JSON.stringify({ scene, theme, ...metrics }))
    if (metrics.scrollWidth > metrics.width || metrics.hostScrollWidth > Math.ceil(metrics.hostWidth) + 1
      || metrics.avatars.some(avatar => avatar.width !== 24 || avatar.height !== 24 || avatar.eyes !== 2 || avatar.head !== avatar.expectedHead || avatar.eyeFill !== avatar.expectedEyes || avatar.top < 0 || avatar.bottom > 1000)) result.failures.push('assistant orb geometry and palette: ' + JSON.stringify({ scene, theme, ...metrics }))
    writeFileSync(${JSON.stringify(evidence)} + '/identity-' + scene + '-' + theme + '-' + width + '.png', (await window.webContents.capturePage()).toPNG())
  }
  const replySpacing = []
  for (const [theme, width] of [['light', 1440], ['dark', 1440], ['dark', 760]]) {
    window.setSize(width, 1000)
    const samples = {}
    for (const scene of ['chat-thinking-streaming', 'chat-thinking-completed', 'chat-completed']) {
      const metrics = await window.webContents.executeJavaScript(\`(async () => {
        document.documentElement.dataset.theme = '\${theme}'
        executionFixture.renderAssistantIdentityScene('\${scene}')
        document.querySelector('.main-scroll').scrollTop = 0
        await new Promise(resolve => setTimeout(resolve, 120))
        return executionFixture.measureAssistantReplySpacing()
      })()\`)
      samples[scene] = metrics
      replySpacing.push({ scene, theme, width, ...metrics })
      const thoughtIdentity = metrics.thoughtIdentity
      if ((scene.includes('thinking') && !thoughtIdentity) || (thoughtIdentity && (thoughtIdentity.brainIcons !== 0 || thoughtIdentity.svgCount !== 1 || thoughtIdentity.chevrons !== 1
        || Math.abs(thoughtIdentity.labelLeft - thoughtIdentity.headerLeft) > .1 || Math.abs(thoughtIdentity.labelLeft - thoughtIdentity.contentLeft) > .1))) result.failures.push('thought label has only one chevron and aligns with the reply content rail: ' + JSON.stringify({ scene, theme, width, thoughtIdentity }))
      if (!${JSON.stringify(spacingBaseline)}) {
        const gaps = metrics.headerToThought === null ? [metrics.headerToContent] : [metrics.headerToThought, metrics.thoughtToContent]
        if (gaps.some(gap => Math.abs(gap - 10) > .1) || (metrics.triggerHeight !== null && Math.abs(metrics.triggerHeight - 24) > .1)) result.failures.push('uniform 10 pixel assistant reply spacing and 24 pixel thought trigger: ' + JSON.stringify({ scene, theme, width, ...metrics }))
      }
      if (metrics.collapsedBodyHeight !== null && metrics.collapsedBodyHeight > .5) result.failures.push('collapsed thought body occupies space: ' + JSON.stringify({ scene, theme, width, ...metrics }))
      writeFileSync(${JSON.stringify(evidence)} + '/spacing-' + scene + '-' + theme + '-' + width + '.png', (await window.webContents.capturePage()).toPNG())
      if (scene === 'chat-thinking-completed') {
        const toggled = await window.webContents.executeJavaScript(\`(async () => {
          executionFixture.toggleAssistantIdentityThought()
          await new Promise(resolve => setTimeout(resolve, 250))
          const expanded = executionFixture.measureAssistantReplySpacing()
          executionFixture.toggleAssistantIdentityThought()
          await new Promise(resolve => setTimeout(resolve, 250))
          return { expanded, collapsed: executionFixture.measureAssistantReplySpacing() }
        })()\`)
        replySpacing.push({ scene: 'thought-expanded-and-restored', theme, width, ...toggled })
        if (!toggled.expanded.thoughtExpanded || toggled.expanded.collapsedBodyHeight <= 0 || toggled.collapsed.thoughtExpanded || toggled.collapsed.collapsedBodyHeight > .5
          || Math.abs(toggled.collapsed.headerToThought - metrics.headerToThought) > .1 || Math.abs(toggled.collapsed.thoughtToContent - metrics.thoughtToContent) > .1) result.failures.push('thought expansion restores reply spacing: ' + JSON.stringify({ theme, width, ...toggled }))
      }
    }
    const streamed = samples['chat-thinking-streaming'], completed = samples['chat-thinking-completed']
    if (!${JSON.stringify(spacingBaseline)} && (Math.abs(streamed.thoughtToContent - completed.thoughtToContent) > .1 || Math.abs(streamed.content.top - completed.content.top) > .1)) result.failures.push('reply completion adds blank space: ' + JSON.stringify({ theme, width, streamed, completed }))
    const taskDelivery = await window.webContents.executeJavaScript(\`(async () => {
      executionFixture.renderAssistantIdentityScene('task')
      await new Promise(resolve => setTimeout(resolve, 120))
      return executionFixture.measureAssistantReplySpacing()
    })()\`)
    replySpacing.push({ scene: 'task-stage-final-delivery', theme, width, ...taskDelivery })
    if (Math.abs(taskDelivery.previousToContent - 18) > .1) result.failures.push('task stage retains 18 pixel final delivery gap: ' + JSON.stringify({ theme, width, ...taskDelivery }))
  }
  result.checks.push(${JSON.stringify(spacingBaseline ? 'assistant reply spacing baseline is recorded before the visual fix' : 'assistant reply spacing stays uniform through streaming, completion, direct replies and thought expansion')})
  result.checks.push('thought headers have no brain icon, one chevron, and text aligned with the identity and answer content rail')
  await window.webContents.executeJavaScript('executionFixture.clearAssistantIdentityScene()')
  writeFileSync(${JSON.stringify(join(evidence, 'source-dom.json'))}, JSON.stringify({ ...result, layouts, completionLayouts, assistantIdentity: { ...identity, layouts: identityLayouts }, replySpacing, spacingBaseline: ${JSON.stringify(spacingBaseline)} }, null, 2))
  console.log(JSON.stringify({ passed: result.checks.length, failed: result.failures.length, failures: result.failures, layouts, completionLayouts, identityLayouts, replySpacing, evidence: ${JSON.stringify(evidence)} }))
  window.destroy()
  if (result.failures.length) app.exit(1)
  else app.quit()
}).catch(error => { console.error(error.stack); app.exit(1) })
`)
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const result = await promisify(execFile)(require('electron'), [entry], { env, timeout: 30_000, maxBuffer: 2 * 1024 * 1024 })
    process.stdout.write(result.stdout)
  } catch (error) {
    if (error.stdout) process.stdout.write(error.stdout)
    if (error.stderr) process.stderr.write(error.stderr)
    process.exitCode = 1
  }
} finally {
  await rm(root, { recursive: true, force: true })
}
