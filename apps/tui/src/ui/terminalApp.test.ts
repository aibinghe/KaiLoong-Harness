import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import stripAnsi from 'strip-ansi'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setLocale } from '../i18n'
import { TerminalHost } from '../host/terminalHost'
import { FakeProvider } from '../testing/fakeProvider'
import { TerminalApp } from './terminalApp'

let root: string
let provider: FakeProvider
let baseUrl: string
const cleanups: Array<() => Promise<void> | void> = []

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function until(read: () => string | undefined, predicate: (frame: string) => boolean, timeoutMs = 15_000): Promise<string> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const frame = stripAnsi(read() ?? "")
    if (predicate(frame)) {
      await sleep(30)
      return frame
    }
    await sleep(25)
  }
  throw new Error(`Timed out. Last frame:\n${stripAnsi(read() ?? "")}`)
}

async function type(stdin: { write: (data: string) => void }, text: string) {
  for (const character of text) {
    stdin.write(character)
    await sleep(2)
  }
}

async function openHost(configure = true): Promise<TerminalHost> {
  const host = await TerminalHost.open({ workspacePath: join(root, 'workspace'), dataRoot: join(root, 'data'), connectMcp: false })
  cleanups.push(() => host.dispose())
  if (configure) host.saveModelConnection({ provider: 'custom', baseUrl, apiKey: 'local-test-only', model: 'fake-model' })
  return host
}

function mount(host: TerminalHost, startup: 'new' | 'continue' | 'resume' = 'new') {
  let frame = ''
  const app = new TerminalApp({ host, startup, columns: 100, rows: 36,
    onFrame: next => { frame = next.lines.join('\n') }, onExit: () => app.dispose() })
  app.start()
  cleanups.push(() => app.dispose())
  return { stdin: { write: (data: string) => app.write(data) }, lastFrame: () => frame, all: () => frame, app }
}

beforeEach(async () => {
  setLocale('zh-CN')
  root = mkdtempSync(join(tmpdir(), 'fluxagent-tui-app-'))
  mkdirSync(join(root, 'workspace'))
  provider = new FakeProvider()
  baseUrl = await provider.start()
})

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  await provider.stop()
  rmSync(root, { recursive: true, force: true })
})

describe('TerminalApp', () => {
  it('sends a prompt and prints the streamed answer, folded thinking and status line', async () => {
    const host = await openHost()
    provider.enqueue({ thinking: '先想一想。', text: '你好，**终端**用户。' })
    const app = mount(host)
    await until(app.lastFrame, frame => frame.includes('输入问题开始'))
    expect(stripAnsi(app.lastFrame()!)).toContain('fake-model')
    await type(app.stdin, '你好')
    app.stdin.write('\r')
    const history = await until(app.all, frame => frame.includes('你好，终端用户。') && frame.includes('已思考'))
    expect(history).toContain('› 你好')
    expect(history).not.toContain('**')
  })

  it('shows an inline approval card, accepts a number key, and prints the tool summary', async () => {
    const host = await openHost()
    provider.enqueue({ toolCalls: [{ name: 'run_command', arguments: { command: 'echo card-ok' } }] }, { text: '完成。' })
    const app = mount(host)
    await until(app.lastFrame, frame => frame.includes('输入问题开始'))
    await type(app.stdin, '执行命令')
    app.stdin.write('\r')
    const card = await until(app.lastFrame, frame => frame.includes('需要你的批准'))
    expect(card).toContain('$ echo card-ok')
    expect(card).toContain('1. 允许一次')
    expect(card).toContain('本会话始终允许')
    expect(card.match(/echo card-ok/g)).toHaveLength(1)
    expect(card).not.toContain('输入问题开始')
    app.stdin.write('1')
    const history = await until(app.all, frame => frame.includes('完成。'))
    expect(history).toMatch(/执行 echo card-ok\s+退出码 0/)
  })

  it('denies with a reason typed on the card', async () => {
    const host = await openHost()
    provider.enqueue({ toolCalls: [{ name: 'run_command', arguments: { command: 'echo nope' } }], delayMs: 0 }, { text: '好的，不执行。' })
    const app = mount(host)
    await until(app.lastFrame, frame => frame.includes('输入问题开始'))
    await type(app.stdin, '跑一下')
    app.stdin.write('\r')
    await until(app.lastFrame, frame => frame.includes('需要你的批准'))
    app.stdin.write('4')
    await until(app.lastFrame, frame => frame.includes('告诉 FluxAgent 原因'))
    await type(app.stdin, '不需要')
    app.stdin.write('\r')
    await until(app.all, frame => frame.includes('好的，不执行。'))
    const results = host.turns().flatMap(turn => turn.toolResults ?? [])
    expect(results.some(result => result.isError && result.errorKind === 'permission')).toBe(true)
  })

  it('walks the first-run setup and saves the model connection', async () => {
    const host = await openHost(false)
    const app = mount(host)
    await until(app.lastFrame, frame => frame.includes('配置模型服务'))
    app.stdin.write('7')
    await until(app.lastFrame, frame => frame.includes('服务地址'))
    await type(app.stdin, baseUrl)
    app.stdin.write('\r')
    const keyFrame = await until(app.lastFrame, frame => frame.includes('API Key'))
    expect(keyFrame).not.toContain('secret')
    await type(app.stdin, 'local-secret')
    expect(stripAnsi(app.lastFrame()!)).not.toContain('local-secret')
    app.stdin.write('\r')
    await until(app.lastFrame, frame => frame.includes('fake-model-large'))
    app.stdin.write('\r')
    await until(app.lastFrame, frame => frame.includes('输入问题开始'))
    expect(host.config).toMatchObject({ provider: 'custom', baseUrl, model: 'fake-model', apiKey: 'local-secret', capabilityProfile: 'danger-full-access', approvalPolicy: 'ask' })
  })

  it('opens /resume, renames a conversation and switches to it', async () => {
    const first = await openHost()
    provider.enqueue({ text: '第一次的回答。' })
    const done = new Promise<void>(resolve => first.subscribe(event => { if (event.type === 'run' && event.status === 'settled') resolve() }))
    first.submit('第一次的问题')
    await done
    const id = first.conversationId
    await first.dispose()

    const host = await openHost(false)
    const app = mount(host)
    await until(app.lastFrame, frame => frame.includes('输入问题开始'))
    await type(app.stdin, '/resume')
    app.stdin.write('\r')
    await until(app.lastFrame, frame => frame.includes('历史会话') && frame.includes('第一次的问题'))
    app.stdin.write('r')
    await until(app.lastFrame, frame => frame.includes('新标题'))
    for (let index = 0; index < 20; index++) app.stdin.write('\x7f')
    await type(app.stdin, '改过的标题')
    app.stdin.write('\r')
    await until(app.lastFrame, frame => frame.includes('改过的标题'))
    app.stdin.write('\r')
    const history = await until(app.all, frame => frame.includes('已打开：改过的标题') && frame.includes('第一次的回答。'))
    expect(history).toContain('› 第一次的问题')
    expect(host.conversationId).toBe(id)
  })

  it('stops a running task with Esc and offers the input again', async () => {
    const host = await openHost()
    provider.enqueue({ text: '这是一段会持续输出很久的回答，'.repeat(20), delayMs: 30 })
    const app = mount(host)
    await until(app.lastFrame, frame => frame.includes('输入问题开始'))
    await type(app.stdin, '长回答')
    app.stdin.write('\r')
    await until(app.lastFrame, frame => frame.includes('这是一段会持续输出'))
    app.stdin.write('\x1b')
    await until(app.all, frame => frame.includes('已停止'))
    await until(app.lastFrame, frame => frame.includes('输入问题开始'))
    expect(host.status().busy).toBe(false)
  })
})

async function exchange(host: TerminalHost, prompt: string): Promise<void> {
  provider.enqueue({ text: `${prompt}的回答。` })
  const done = new Promise<void>(resolve => { const off = host.subscribe(event => { if (event.type === 'run' && event.status === 'settled') { off(); resolve() } }) })
  host.submit(prompt)
  await done
}

const task = (title: string) => ({ title, description: title, priority: 'medium', ref: null, parent_id: null, dependencies: null, order: null, metadata: null })

describe('TerminalApp batch 1', () => {
  it('cycles approval and plan modes with Shift+Tab without saving them', async () => {
    const host = await openHost()
    const app = mount(host)
    await until(app.lastFrame, frame => frame.includes('输入问题开始'))
    app.stdin.write('\x1b[Z')
    expect(host.status()).toMatchObject({ mode: 'vibe', approvalPolicy: 'agent' })
    await until(app.lastFrame, frame => frame.includes('智能确认'))
    app.stdin.write('\x1b[Z')
    expect(host.status().mode).toBe('plan')
    app.stdin.write('\x1b[Z')
    expect(host.status()).toMatchObject({ mode: 'vibe', approvalPolicy: 'ask' })
    app.stdin.write('\x1b[Z')
    await host.newConversation()
    expect(host.status().approvalPolicy).toBe('agent')
    expect(host.config.approvalPolicy).toBe('ask')
  })

  it('saves an approval policy with /permissions', async () => {
    const host = await openHost()
    const app = mount(host)
    await until(app.lastFrame, frame => frame.includes('输入问题开始'))
    await type(app.stdin, '/permissions full')
    app.stdin.write('\r')
    await until(app.lastFrame, frame => frame.includes('审批策略已改为：完全放行'))
    expect(host.config.approvalPolicy).toBe('full')
    expect(host.status().approvalPolicy).toBe('full')
  })

  it('switches the model from the /model picker', async () => {
    const host = await openHost()
    const app = mount(host)
    await until(app.lastFrame, frame => frame.includes('输入问题开始'))
    await type(app.stdin, '/model')
    app.stdin.write('\r')
    await until(app.lastFrame, frame => frame.includes('选择模型') && frame.includes('fake-model-large'))
    await type(app.stdin, 'large')
    app.stdin.write('\r')
    await until(app.all, frame => frame.includes('已切换到 fake-model-large'))
    expect(host.config.model).toBe('fake-model-large')
    expect(host.status().model).toBe('fake-model-large')
  })

  it('docks the task list above the composer while a task runs', async () => {
    const host = await openHost()
    provider.enqueue(
      { toolCalls: [{ name: 'create_tasks', arguments: { tasks: [task('读取配置'), task('修改解析')] } }] },
      { text: '这是一段会持续输出很久的回答，'.repeat(20), delayMs: 30 },
    )
    const app = mount(host)
    await until(app.lastFrame, frame => frame.includes('输入问题开始'))
    await type(app.stdin, '做两件事')
    app.stdin.write('\r')
    const frame = await until(app.lastFrame, frame => frame.includes('任务 0/2'))
    expect(frame).toMatch(/◼ 读取配置[\s\S]*☐ 修改解析/)
    app.stdin.write('\x1b')
    await until(app.lastFrame, frame => frame.includes('输入问题开始') && !frame.includes('任务 0/2'))
    await type(app.stdin, '/todos')
    app.stdin.write('\r')
    await until(app.all, frame => frame.includes('── 任务 0/2 ──'))
  })

  it('completes an @ mention from workspace files and attaches the file', async () => {
    writeFileSync(join(root, 'workspace', 'notes-alpha.md'), '# alpha')
    const host = await openHost()
    provider.enqueue({ text: '看到了。' })
    const app = mount(host)
    await until(app.lastFrame, frame => frame.includes('输入问题开始'))
    await type(app.stdin, '看看 @notes-al')
    await until(app.lastFrame, frame => frame.includes('› @notes-alpha.md'))
    app.stdin.write('\t')
    await until(app.lastFrame, frame => frame.includes('看看 @notes-alpha.md'))
    app.stdin.write('\r')
    await until(app.all, frame => frame.includes('看到了。'))
    const request = JSON.stringify(provider.requests.at(-1))
    expect(request).toContain('notes-alpha.md')
    expect(request).toContain('workspace_path')
  })

  it('reports a conversation too short to compact', async () => {
    const host = await openHost()
    await exchange(host, '你好')
    const app = mount(host)
    await until(app.lastFrame, frame => frame.includes('输入问题开始'))
    await type(app.stdin, '/compact')
    app.stdin.write('\r')
    await until(app.all, frame => frame.includes('对话还很短，没有可压缩的内容'))
  })

  it('compacts older turns on /compact and keeps the conversation usable', async () => {
    const host = await openHost()
    for (let index = 0; index < 6; index++) await exchange(host, `问题 ${index}`)
    const app = mount(host)
    await until(app.lastFrame, frame => frame.includes('输入问题开始'))
    await type(app.stdin, '/compact')
    app.stdin.write('\r')
    await until(app.all, frame => frame.includes('已压缩上下文'))
    expect(host.status().busy).toBe(false)
    provider.enqueue({ text: '压缩后的回答。' })
    await type(app.stdin, '继续')
    app.stdin.write('\r')
    await until(app.all, frame => frame.includes('压缩后的回答。'))
  })
})
