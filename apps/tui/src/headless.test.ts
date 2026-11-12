import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runHeadless } from './headless'
import { setLocale } from './i18n'
import { TerminalHost } from './host/terminalHost'
import { FakeProvider } from './testing/fakeProvider'

let root: string
let provider: FakeProvider
let baseUrl: string
const hosts: TerminalHost[] = []

function sink() {
  let text = ''
  return { write: (chunk: string) => { text += chunk }, get text() { return text } }
}

async function openHost(configure = true): Promise<TerminalHost> {
  const host = await TerminalHost.open({ workspacePath: join(root, 'workspace'), dataRoot: join(root, 'data'), connectMcp: false })
  hosts.push(host)
  if (configure) host.saveModelConnection({ provider: 'custom', baseUrl, apiKey: 'local-test-only', model: 'fake-model' })
  return host
}

beforeEach(async () => {
  setLocale('zh-CN')
  root = mkdtempSync(join(tmpdir(), 'fluxagent-tui-print-'))
  mkdirSync(join(root, 'workspace'))
  provider = new FakeProvider()
  baseUrl = await provider.start()
})

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.dispose()
  await provider.stop()
  rmSync(root, { recursive: true, force: true })
})

describe('print mode', () => {
  it('prints only the final answer as text', async () => {
    const host = await openHost()
    provider.enqueue({ thinking: '想一想', text: '最终回答。' })
    const stdout = sink(), stderr = sink()
    const code = await runHeadless({ host, prompt: '问一下', format: 'text', continueLatest: false, stdout, stderr })
    expect(code).toBe(0)
    expect(stdout.text).toBe('最终回答。\n')
    expect(stderr.text).toBe('')
  })

  it('reports the run as one JSON object', async () => {
    const host = await openHost()
    provider.enqueue({ text: 'JSON 回答' })
    const stdout = sink()
    const code = await runHeadless({ host, prompt: '问', format: 'json', continueLatest: false, stdout, stderr: sink() })
    const result = JSON.parse(stdout.text)
    expect(code).toBe(0)
    expect(result).toMatchObject({ type: 'result', outcome: 'completed', result: 'JSON 回答', conversationId: host.conversationId, model: 'fake-model' })
    expect(result.usage.input).toBeGreaterThan(0)
  })

  it('denies approval requests by default and continues', async () => {
    const host = await openHost()
    provider.enqueue({ toolCalls: [{ name: 'run_command', arguments: { command: 'echo print-denied' } }] }, { text: '没有执行。' })
    const stdout = sink(), stderr = sink()
    const code = await runHeadless({ host, prompt: '跑一下', format: 'text', continueLatest: false, stdout, stderr })
    expect(code).toBe(0)
    expect(stderr.text).toContain('已拒绝：echo print-denied')
    expect(stdout.text).toBe('没有执行。\n')
    expect(host.turns().flatMap(turn => turn.toolResults ?? []).some(result => result.errorKind === 'permission')).toBe(true)
  })

  it('runs approved tools with --approval full', async () => {
    const host = await openHost()
    provider.enqueue({ toolCalls: [{ name: 'run_command', arguments: { command: 'echo print-allowed' } }] }, { text: '执行完了。' })
    const stderr = sink()
    const code = await runHeadless({ host, prompt: '跑', format: 'text', continueLatest: false, approval: 'full', stdout: sink(), stderr })
    expect(code).toBe(0)
    expect(stderr.text).toBe('')
    const output = host.turns().flatMap(turn => turn.toolResults ?? []).map(result => result.output).join('\n')
    expect(output).toContain('print-allowed')
    expect(host.config.approvalPolicy).toBe('ask')
  })

  it('fails without a configured model', async () => {
    const host = await openHost(false)
    const stderr = sink()
    expect(await runHeadless({ host, prompt: '问', format: 'text', continueLatest: false, stdout: sink(), stderr })).toBe(1)
    expect(stderr.text).toContain('还没有配置模型')
  })
})
