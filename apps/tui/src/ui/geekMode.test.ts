import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import chalk from 'chalk'
import stripAnsi from 'strip-ansi'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isRedConversationId } from '@fluxos/geek'
import { setLocale } from '../i18n'
import { TerminalHost, type TerminalHostOptions } from '../host/terminalHost'
import { FakeProvider } from '../testing/fakeProvider'
import { FLUX_MARK_RED_COMPACT } from './brandMark'
import { activePalette, getThemeFlavor } from './theme'
import { TerminalApp } from './terminalApp'

let root: string
let provider: FakeProvider
let baseUrl: string
const originalLevel = chalk.level
const cleanups: Array<() => Promise<void> | void> = []

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function until(read: () => string | undefined, predicate: (plain: string, raw: string) => boolean, timeoutMs = 15_000): Promise<{ plain: string; raw: string }> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const raw = read() ?? ''
    const plain = stripAnsi(raw)
    if (predicate(plain, raw)) {
      await sleep(25)
      const latestRaw = read() ?? ''
      return { plain: stripAnsi(latestRaw), raw: latestRaw }
    }
    await sleep(20)
  }
  throw new Error(`Timed out. Last frame:\n${stripAnsi(read() ?? '')}`)
}

async function type(stdin: { write: (data: string) => void }, text: string) {
  for (const ch of text) {
    stdin.write(ch)
    await sleep(2)
  }
}

async function openHost(options: Partial<TerminalHostOptions> = {}): Promise<TerminalHost> {
  const host = await TerminalHost.open({ workspacePath: join(root, 'workspace'), dataRoot: join(root, 'data'), connectMcp: false, ...options })
  cleanups.push(() => host.dispose())
  host.saveModelConnection({ provider: 'custom', baseUrl, apiKey: 'local-test-only', model: 'fake-model' })
  return host
}

function mount(host: TerminalHost) {
  let frame = ''
  const app = new TerminalApp({
    host,
    startup: 'new',
    version: '1.0.1',
    columns: 112,
    rows: 36,
    onFrame: next => { frame = next.lines.join('\n') },
    onExit: () => app.dispose(),
  })
  app.start()
  cleanups.push(() => app.dispose())
  return { stdin: { write: (data: string) => app.write(data) }, lastFrame: () => frame, app }
}

beforeEach(async () => {
  setLocale('zh-CN')
  chalk.level = 3
  root = mkdtempSync(join(tmpdir(), 'fluxagent-geek-mode-'))
  mkdirSync(join(root, 'workspace'))
  provider = new FakeProvider()
  baseUrl = await provider.start()
})

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  chalk.level = originalLevel
  await provider.stop()
  rmSync(root, { recursive: true, force: true })
})

describe('Geek Mode (/new red chat) CLI exclusivity, boot effects, theme, and kernel toolkits', () => {
  it('blocks in-place switching in a normal session and enforces /new red chat creation only', async () => {
    const host = await openHost()
    const initialId = host.conversationId
    expect(host.sessionFlavor).toBe('standard')

    const app = mount(host)
    await until(app.lastFrame, plain => plain.includes('输入问题开始'))

    await type(app.stdin, '/red')
    app.stdin.write('\r')
    await until(app.lastFrame, plain => plain.includes('极客模式只能在新建会话时启动'))
    expect(host.conversationId).toBe(initialId)
    expect(host.sessionFlavor).toBe('standard')
    expect(getThemeFlavor()).toBe('standard')

    await type(app.stdin, '/geek')
    app.stdin.write('\r')
    await until(app.lastFrame, plain => plain.includes('不支持在当前会话中切换'))
    expect(host.conversationId).toBe(initialId)

    await type(app.stdin, '/new invalid-mode')
    app.stdin.write('\r')
    await until(app.lastFrame, plain => plain.includes('用法：/new 新建普通会话，或 /new red chat 新建极客模式会话'))
    app.stdin.write('\x15')
    expect(host.conversationId).toBe(initialId)
    expect(host.sessionFlavor).toBe('standard')

    await type(app.stdin, '/arsenal')
    app.stdin.write('\r')
    await until(app.lastFrame, plain => plain.includes('当前为普通会话'))
  })

  it('launches a brand-new red session via /new red chat with rich boot animation, distinct crimson theme, prompt injection, and redkit tools', async () => {
    const host = await openHost()
    const normalId = host.conversationId
    const app = mount(host)
    await until(app.lastFrame, plain => plain.includes('输入问题开始'))

    // Offer /new red chat in autocomplete menu when typing /new r
    await type(app.stdin, '/new r')
    await until(app.lastFrame, plain => plain.includes('/new red chat'))
    app.stdin.write('\r')

    // Verify new red-<uuid> conversation + boot overlay + crimson ANSI palette (TrueColor or ANSI-256 204)
    const bootFrame = await until(app.lastFrame, plain =>
      isRedConversationId(host.conversationId) && (plain.includes('GEEK KERNEL') || plain.includes('RED // GEEK')),
    )
    expect(host.conversationId).not.toBe(normalId)
    expect(isRedConversationId(host.conversationId)).toBe(true)
    expect(host.sessionFlavor).toBe('red')
    expect(getThemeFlavor()).toBe('red')
    expect(activePalette().brand).toEqual([255, 46, 84])
    expect(bootFrame.raw).toMatch(/38;(?:2;255;46;84|5;204)/)

    // Dismiss boot animation with Escape (or wait out) and inspect Geek Mode HUD
    app.stdin.write('\x1b')
    const hudFrame = await until(app.lastFrame, plain =>
      plain.includes('◈ RED CHAT') && plain.includes('◈ RED // GEEK') && plain.includes('极客武器库'),
    )
    expect(hudFrame.plain).toContain(FLUX_MARK_RED_COMPACT.rows[0]!)
    expect(hudFrame.plain).toContain('⫸ ')
    expect(hudFrame.plain).toContain('◈ RED · ')

    // Run /arsenal command in Geek Mode
    await type(app.stdin, '/arsenal')
    app.stdin.write('\r')
    await until(app.lastFrame, plain =>
      plain.includes('内置 RedKit 安全探针')
      && plain.includes('redkit__cyber_codec')
      && plain.includes('binary-elf-macho-triage')
      && plain.includes('/sec-web-audit')
      && plain.includes('/kb-triage'),
    )

    // Execute a model turn that searches and invokes a built-in redkit tool, verifying prompt injection & tool execution
    host.setApprovalPolicy('full')
    provider.enqueue(
      { toolCalls: [{ name: 'tool_search', arguments: { query: 'redkit cyber_codec' } }] },
      {
        toolCalls: [{
          name: 'call_tool',
          arguments: {
            name: 'redkit__cyber_codec',
            arguments_json: JSON.stringify({ input: 'ZmxhZ3tyZWRfY2hhdF9vayF9', operation: 'base64_decode' }),
          },
        }],
      },
      { text: '解码完成：flag{red_chat_ok!}' },
    )
    await type(app.stdin, '解码这段载荷')
    app.stdin.write('\r')
    await until(app.lastFrame, plain => plain.includes('解码完成：flag{red_chat_ok!}'))

    const wirePayload = JSON.stringify(provider.requests.at(-1))
    expect(wirePayload).toContain('codename=\\"RED_CHAT\\"')
    expect(wirePayload).toContain('@fluxos/geek')
    expect(wirePayload).toContain('redkit__code_sec_scan')
    expect(wirePayload).toContain('/sec-recon')
    expect(wirePayload).toContain('flag{red_chat_ok!}')

    const redSessionId = host.conversationId

    // Plain /new returns cleanly to a standard session and standard palette
    await type(app.stdin, '/new')
    app.stdin.write('\r')
    await until(app.lastFrame, plain => plain.includes('已新建会话') && !plain.includes('◈ RED // GEEK'))
    expect(host.sessionFlavor).toBe('standard')
    expect(getThemeFlavor()).toBe('standard')

    // /resume shows ◈ RED badge on saved Geek Mode conversation and restores Geek Mode when reopened
    await type(app.stdin, '/resume')
    app.stdin.write('\r')
    await until(app.lastFrame, plain => plain.includes('历史会话') && plain.includes('◈ RED'))
    app.stdin.write('\r')
    await until(app.lastFrame, plain => plain.includes('flag{red_chat_ok!}') && plain.includes('◈ RED // GEEK'))
    expect(host.conversationId).toBe(redSessionId)
    expect(host.sessionFlavor).toBe('red')
    expect(getThemeFlavor()).toBe('red')
  })
})
