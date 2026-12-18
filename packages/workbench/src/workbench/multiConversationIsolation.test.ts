import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { NodeToolExecutor } from '@kailoongos/tools/nodeToolExecutor'
import { WorkbenchRuntime } from './workbenchRuntime'

it('runs independent roots concurrently and switching the visible task does not stop or mix either run', async () => {
  const workspacePath = mkdtempSync(join(tmpdir(), 'tf-two-roots-'))
  const runtime = new WorkbenchRuntime({ workspacePath, config: {
    provider: 'custom', apiKey: 'fixture', baseUrl: 'http://example.test', model: 'test-model',
    contextWindow: 100000, maxTokens: 4096, gitEnabled: false, approvalPolicy: 'full', apiConfigs: [],
  } })
  const releases = new Map<string, () => void>()
  const stream = vi.spyOn(NodeToolExecutor.prototype, 'streamMessage').mockImplementation(async (_url, _headers, body, onLine) => {
    const input = JSON.parse(body)
    const mode = input.tool_choice?.function?.name === 'set_response_mode'
    const label = JSON.stringify(input.messages).includes('ROOT_ALPHA') ? 'ALPHA' : 'BETA'
    if (!mode) await new Promise<void>(resolve => { releases.set(label, resolve) })
    onLine('data: ' + JSON.stringify({ choices: [{ delta: mode ? { tool_calls: [{ id: 'mode-' + label, index: 0, type: 'function', function: { name: 'set_response_mode', arguments: '{"mode":"task"}' } }] } : { content: label + '_RESULT' }, finish_reason: mode ? 'tool_calls' : 'stop' }] }))
    onLine('data: [DONE]')
    return { success: true, data: '' }
  })
  try {
    const alpha = runtime.getSnapshot().conversation.id
    runtime.submitPrompt('ROOT_ALPHA')
    await vi.waitFor(() => expect(releases.has('ALPHA')).toBe(true))
    const beta = (await runtime.newConversation()).id
    runtime.submitPrompt('ROOT_BETA')
    await vi.waitFor(() => expect(releases.has('BETA')).toBe(true))
    expect(runtime.getSnapshot().conversationRuntimes.filter(slot => slot.status === 'running')).toHaveLength(2)
    await runtime.switchConversation(alpha)
    expect(runtime.getSnapshot().runtime.status).toBe('running')
    releases.get('BETA')!()
    await vi.waitFor(() => expect(runtime.getSnapshot().conversationRuntimes.find(slot => slot.conversationId === beta)?.status).toBe('ready'))
    expect(runtime.getSnapshot().runtime.status).toBe('running')
    expect(runtime.getSnapshot().conversation.turns.some(turn => turn.content.includes('BETA_RESULT'))).toBe(false)
    releases.get('ALPHA')!()
    await vi.waitFor(() => expect(runtime.getSnapshot().runtime.status).toBe('ready'))
    expect(runtime.getSnapshot().conversation.turns.at(-1)?.content).toBe('ALPHA_RESULT')
    await runtime.switchConversation(beta)
    expect(runtime.getSnapshot().conversation.turns.at(-1)?.content).toBe('BETA_RESULT')
    expect(runtime.getSnapshot().conversation.turns.some(turn => turn.content.includes('ALPHA_RESULT'))).toBe(false)
  } finally {
    for (const release of releases.values()) release()
    await runtime.destroy(); stream.mockRestore(); rmSync(workspacePath, { recursive: true, force: true })
  }
})
