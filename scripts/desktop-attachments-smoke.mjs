import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { createServer as createPortServer } from 'node:net'
import { mkdir, writeFile, readFile, symlink } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { WebSocket } from 'ws'
import { PNG } from 'pngjs'
import { repositoryRoot } from './workspace-packages.mjs'

const output = resolve(process.env.FLUXAGENT_RENDERER_QA_DIR || join(repositoryRoot, 'apps/desktop/generated/attachment-qa'))
const profile = join(output, `profile-${Date.now()}`)
const workspace = join(profile, 'workspace')
await mkdir(workspace, { recursive: true })
const require = createRequire(join(repositoryRoot, 'package.json'))
const packagedExecutable = process.env.FLUXAGENT_DESKTOP_QA_EXECUTABLE
const logs = [], errors = []
let child, connection, sequence = 0
const modelRequests = []
const provider = createServer(async (request, response) => {
  let body = ''; for await (const chunk of request) body += chunk
  const input = body ? JSON.parse(body) : {}
  if (request.url.endsWith('/models')) { response.end(JSON.stringify({ data: [{ id: 'attachment-qa-model', object: 'model' }] })); return }
  if (!input.stream) { response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '附件验证' } }] })); return }
  modelRequests.push(input)
  response.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const mode = input.tool_choice?.function?.name === 'set_response_mode'
  const delta = mode
    ? { tool_calls: [{ index: 0, id: `qa-mode-${modelRequests.length}`, type: 'function', function: { name: 'set_response_mode', arguments: '{"mode":"chat"}' } }] }
    : { content: '附件验证完成。' }
  response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`)
  response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: mode ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } })}\n\n`)
  response.end('data: [DONE]\n\n')
})
await new Promise(resolveListen => provider.listen(0, '127.0.0.1', resolveListen))
const ports = createPortServer(); await new Promise(resolveListen => ports.listen(0, '127.0.0.1', resolveListen))
const port = ports.address().port; await new Promise(resolveClose => ports.close(resolveClose))
const entry = join(output, 'launch.mjs')
await writeFile(entry, `void import(${JSON.stringify(join(repositoryRoot, 'apps/desktop/generated/main.mjs'))})\n`)

async function connect() {
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json())
  const target = targets.find(item => item.type === 'page' && item.url.includes('index.html'))
  if (!target) return false
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolveOpen, reject) => { socket.once('open', resolveOpen); socket.once('error', reject) })
  const pending = new Map()
  socket.on('message', raw => {
    const message = JSON.parse(raw)
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text)
    const item = pending.get(message.id)
    if (item) {
      pending.delete(message.id)
      clearTimeout(item.timer)
      if (message.error) item.reject(new Error(message.error.message))
      else item.resolve(message.result)
    }
  })
  connection = {
    socket,
    send(method, params = {}) {
      return new Promise((resolveResult, reject) => {
        const id = ++sequence
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)) }, 15_000)
        pending.set(id, { resolve: resolveResult, reject, timer }); socket.send(JSON.stringify({ id, method, params }))
      })
    },
  }
  await connection.send('Runtime.enable')
  return true
}
async function evaluate(expression) {
  const result = await connection.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
  return result.result.value
}
async function until(operation, label, timeout = 20_000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    try { if (await operation()) return } catch {}
    await new Promise(resolveWait => setTimeout(resolveWait, 100))
  }
  throw new Error(`Timed out: ${label}`)
}
const checks = []
try {
  child = spawn(packagedExecutable || require('electron'), [`--remote-debugging-port=${port}`, `--user-data-dir=${join(profile, 'electron')}`, ...(packagedExecutable ? [] : [entry])], {
    cwd: repositoryRoot, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, FLUXAGENT_CONFIG_DIR: join(profile, 'config'), FLUXAGENT_CONVERSATIONS_DIR: join(profile, 'conversations'), FLUXAGENT_DESKTOP_QA_HIDDEN: '1', FLUXAGENT_DESKTOP_URL: '' },
  })
  child.stdout.on('data', data => logs.push(String(data))); child.stderr.on('data', data => logs.push(String(data)))
  await until(connect, 'desktop window')
  await until(() => evaluate(`window.fluxAgentDesktop.getSnapshot().then(s => !!s.conversation.id)`), 'runtime ready')
  await until(() => evaluate(`!!document.querySelector('#task-input')`), 'composer ready')
  const image = new PNG({ width: 64, height: 48 })
  for (let pixel = 0; pixel < image.width * image.height; pixel++) {
    image.data.set([40 + pixel % image.width * 3, 100, 220, 255], pixel * 4)
  }
  const png = PNG.sync.write(image).toString('base64')
  async function pasteScreenshot() {
    await evaluate(`(() => {
      const transfer = new DataTransfer()
      transfer.items.add(new File([Uint8Array.from(atob(${JSON.stringify(png)}), c => c.charCodeAt(0))], 'screenshot.png', { type: 'image/png' }))
      const input = document.querySelector('#task-input'); input.focus()
      input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
    })()`)
    await until(() => evaluate(`!!document.querySelector('.draft-image-preview img')?.naturalWidth`), 'clipboard screenshot thumbnail')
    await until(() => evaluate(`window.fluxAgentDesktop.getSnapshot().then(s => s.draft.attachments.length === 1)`), 'screenshot draft saved')
  }
  await pasteScreenshot()
  await pasteScreenshot()
  assert.equal(await evaluate(`document.querySelectorAll('.draft-image-card').length`), 1)
  await evaluate(`document.querySelector('.draft-image-preview').click()`)
  await until(() => evaluate(`document.querySelector('.image-lightbox img')?.naturalWidth === 64`), 'full attachment preview')
  await evaluate(`document.querySelector('.image-lightbox [data-action="close"]').click()`)
  checks.push('clipboard screenshot imported into profile overlay', 'thumbnail and full image preview', 'duplicate screenshot deduplicated')

  for (let pixel = 0; pixel < image.width * image.height; pixel++) {
    image.data.set([230, 100 + pixel % image.width * 2, 50, 255], pixel * 4)
  }
  const imagePath = join(workspace, '粘贴图片.png')
  const documentPath = join(workspace, '粘贴文件.txt')
  const droppedPath = join(workspace, '拖入文件.md')
  await writeFile(imagePath, PNG.sync.write(image))
  await writeFile(documentPath, 'Clipboard attachment contents.\n')
  await writeFile(droppedPath, '# Dropped attachment contents.\n')
  await evaluate(`(() => { const file = document.createElement('input'); file.type = 'file'; file.id = 'qa-files'; file.multiple = true; file.hidden = true; document.body.append(file) })()`)
  const root = await connection.send('DOM.getDocument')
  const fileInput = await connection.send('DOM.querySelector', { nodeId: root.root.nodeId, selector: '#qa-files' })
  async function transferFiles(paths, eventType = 'paste') {
    await connection.send('DOM.setFileInputFiles', { nodeId: fileInput.nodeId, files: paths })
    return evaluate(`(() => {
      const transfer = new DataTransfer()
      for (const file of document.querySelector('#qa-files').files) transfer.items.add(file)
      const event = ${JSON.stringify(eventType)} === 'paste'
        ? new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true })
        : new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true })
      document.querySelector('#task-input').dispatchEvent(event)
      return event.defaultPrevented
    })()`)
  }
  assert.equal(await transferFiles([documentPath, imagePath]), true)
  await until(() => evaluate(`document.querySelector('.draft-chip.file')?.textContent.includes('粘贴文件.txt') && document.querySelectorAll('.draft-image-card').length === 2`), 'mixed file and image paste')
  assert.equal(await transferFiles([droppedPath], 'drop'), true)
  await until(() => evaluate(`document.querySelectorAll('.draft-chip.file').length === 2`), 'dropped file imported')
  await transferFiles([documentPath, imagePath])
  await until(() => evaluate(`window.fluxAgentDesktop.getSnapshot().then(s => s.draft.attachments.length === 2 && s.draft.files.length === 2)`), 'mixed attachments saved')
  const imported = await evaluate('window.fluxAgentDesktop.getSnapshot()')
  const attachmentList = [...imported.draft.attachments, ...imported.draft.files]
  assert.equal(attachmentList.length, 4)
  for (const file of attachmentList) {
    const original = file.filename === 'screenshot.png' ? Buffer.from(png, 'base64') : await readFile(join(workspace, file.filename))
    assert.deepEqual(await readFile(file.path), original, 'Import preserves exact attachment bytes')
    assert.ok(imported.artifacts.artifacts.some(artifact => artifact.path === file.path && artifact.source === 'import' && artifact.available))
  }
  checks.push('mixed local image and document paste', 'file drag and drop', 'attachment bytes and artifact records', 'draft persistence and deduplication')
  const linkedDirectory = join(dirname(attachmentList[0].path), 'outside-link')
  await symlink(workspace, linkedDirectory, process.platform === 'win32' ? 'junction' : 'dir')
  const linkedPath = join(linkedDirectory, '粘贴文件.txt')
  for (const path of [documentPath, linkedPath]) {
    const rejected = await evaluate(`window.fluxAgentDesktop.submitPrompt('blocked attachment', [{ path: ${JSON.stringify(path)}, filename: 'file.txt' }]).then(() => 'accepted', error => error.message)`)
    assert.match(rejected, /outside the KaiLoong Harness attachment store/)
  }
  assert.equal(modelRequests.length, 0)
  checks.push('submission rejects external and linked paths')
  const draftScreenshot = await connection.send('Page.captureScreenshot', { format: 'png' })
  await writeFile(join(output, 'attachment-draft.png'), Buffer.from(draftScreenshot.data, 'base64'))

  assert.equal(await evaluate(`(() => {
    const transfer = new DataTransfer(); transfer.setData('text/plain', '普通短文本')
    const event = new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true })
    document.querySelector('#task-input').dispatchEvent(event); return event.defaultPrevented
  })()`), false)
  await evaluate(`(() => {
    const transfer = new DataTransfer(); transfer.setData('text/plain', '长文本'.repeat(2000))
    document.querySelector('#task-input').dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
  })()`)
  assert.equal(await evaluate(`!!document.querySelector('.draft-chip.paste')`), true)
  await evaluate(`document.querySelector('.draft-chip.paste button').click()`)
  checks.push('plain text paste preserved')

  await evaluate(`(async () => {
    const bridge = window.fluxAgentDesktop, settings = await bridge.getSettings()
    await bridge.saveSettings({ approvalPolicy: 'full', capabilityProfile: 'workspace-write', gitEnabled: false, mcpServers: [], profile: settings.profile, activeApiConfigId: 'attachment-qa', apiProfiles: [{ id: 'attachment-qa', name: 'Attachment QA', provider: 'custom', baseUrl: 'http://127.0.0.1:${provider.address().port}/v1', model: 'attachment-qa-model', apiKey: 'local-test-only', contextWindow: 128000, maxTokens: 1024 }] })
    const input = document.querySelector('#task-input'); input.value = '检查这些图片和文件'
    input.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#run-button').click()
  })()`)
  await until(() => evaluate(`window.fluxAgentDesktop.getSnapshot().then(s => s.runtime.status === 'ready' && s.conversation.turns.some(t => t.role === 'assistant' && t.content.includes('附件验证完成')))`), 'attachment prompt completed')
  const completed = await evaluate('window.fluxAgentDesktop.getSnapshot()')
  const sent = completed.conversation.turns.find(turn => turn.role === 'user')
  assert.deepEqual(sent.metadata.attachments, attachmentList)
  const request = modelRequests.at(-1)
  const userContents = request.messages.filter(message => message.role === 'user').flatMap(message => Array.isArray(message.content) ? message.content : [{ type: 'text', text: message.content }])
  assert.equal(userContents.filter(part => part.type === 'image_url').length, 2)
  assert.ok(userContents.some(part => part.type === 'image_url' && part.image_url.url === `data:image/png;base64,${png}`))
  const text = userContents.filter(part => part.type === 'text').map(part => part.text).join('\n')
  assert.ok(text.includes('粘贴文件.txt') && text.includes('拖入文件.md'), 'Provider receives both file references')
  await until(() => evaluate(`Array.from(document.querySelectorAll('.message-row.user .message-image-thumbnail:not(.loading):not(.failed) img')).filter(image => image.naturalWidth > 0 && Number(getComputedStyle(image).opacity) === 1).length === 2`), 'sent image thumbnails')
  checks.push('image data and file references reach the model', 'sent attachments and thumbnails')
  await evaluate('window.fluxAgentDesktop.newConversation()')
  await until(() => evaluate(`!document.querySelector('#transcript .message-row')`), 'new conversation')
  await evaluate(`window.fluxAgentDesktop.switchConversation(${JSON.stringify(completed.conversation.id)})`)
  await until(() => evaluate(`document.querySelector('#transcript .message-attachments')?.textContent.includes('粘贴文件.txt') && Array.from(document.querySelectorAll('.message-row.user .message-image-thumbnail:not(.loading):not(.failed) img')).filter(image => image.naturalWidth > 0 && Number(getComputedStyle(image).opacity) === 1).length === 2`), 'attachment history replay')
  checks.push('attachments preserved in history')
  assert.deepEqual(errors, [])
  const screenshot = await connection.send('Page.captureScreenshot', { format: 'png' })
  await writeFile(join(output, 'attachment-history.png'), Buffer.from(screenshot.data, 'base64'))
  const report = { ok: true, executable: packagedExecutable || 'source-electron', checks, errors }
  await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
} catch (error) {
  if (connection) {
    try {
      const state = await evaluate(`({ toast: document.querySelector('.toast')?.textContent, files: Array.from(document.querySelectorAll('.draft-chip.file'), c => c.textContent), images: Array.from(document.querySelectorAll('.draft-image-preview'), p => ({ className: p.className, width: p.querySelector('img')?.naturalWidth })) })`)
      await writeFile(join(output, 'failure.json'), JSON.stringify({ error: String(error), state, errors }, null, 2))
    } catch {}
  }
  throw error
} finally {
  connection?.socket.close()
  if (child && child.exitCode === null) {
    const done = new Promise(resolveExit => child.once('exit', resolveExit)); child.kill('SIGTERM')
    const timer = setTimeout(() => child.kill('SIGKILL'), 4000); await done; clearTimeout(timer)
  }
  provider.closeAllConnections(); await new Promise(resolveClose => provider.close(resolveClose))
  await writeFile(join(output, 'desktop.log'), logs.join(''))
}
