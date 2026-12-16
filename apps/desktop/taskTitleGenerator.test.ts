import { describe, expect, it, vi } from 'vitest'
import type { FluxAgentConfig } from '@fluxagent/workbench'
import { generateTaskTitle } from './taskTitleGenerator'

const config: FluxAgentConfig = {
  provider: 'custom', apiKey: 'custom-secret', baseUrl: 'https://gateway.test', model: 'private-model',
  contextWindow: 32000, maxTokens: 2048, approvalPolicy: 'ask', gitEnabled: false,
}
const input = { currentTitle: '新的任务', prompts: ['为桌面应用增加自定义 API 连接'] }
const output = JSON.stringify({ title: '支持自定义 API 连接' })

describe('task title generation with configured API connections', () => {
  it.each([
    { endpoint: 'chat/completions', provider: 'custom' as const, response: { choices: [{ message: { content: output } }] } },
    { endpoint: 'responses', provider: 'custom' as const, response: { output: [{ type: 'message', content: [{ type: 'output_text', text: output }] }] } },
    { endpoint: 'messages', provider: 'anthropic' as const, response: { content: [{ type: 'text', text: output }] } },
  ])('uses the configured $endpoint protocol, response shape and credentials', async ({ endpoint, provider, response }) => {
    const request = vi.fn(async (_url: string | URL | Request, _options?: RequestInit) => Response.json(response))
    const result = await generateTaskTitle({ ...config, provider, modelCapabilities: { supportedEndpoints: [endpoint] } }, input, request)
    expect(result).toBe('支持自定义 API 连接')
    expect(request).toHaveBeenCalledTimes(1)
    const [url, options] = request.mock.calls[0]
    expect(url).toBe(`https://gateway.test/v1/${endpoint}`)
    const headers = new Headers(options?.headers)
    expect(headers.get(endpoint === 'messages' ? 'x-api-key' : 'authorization')).toBe(endpoint === 'messages' ? config.apiKey : `Bearer ${config.apiKey}`)
    expect(options?.signal).toBeInstanceOf(AbortSignal)
    expect(options?.redirect).toBe('error')
    const body = JSON.parse(String(options?.body))
    expect(body.model).toBe(config.model)
    expect(body.tools).toBeUndefined()
    if (endpoint === 'responses') {
      expect(body.input[0].content).toContain(input.prompts[0])
      expect(body.instructions).toContain('KaiLoong Harness')
      expect(body.max_output_tokens).toBe(96)
      expect(body.messages).toBeUndefined()
    } else {
      expect(body.messages.at(-1).content).toContain(input.prompts[0])
      expect(body.max_tokens).toBe(96)
    }
  })

  it('reads Responses SSE through the protocol adapter and rejects incomplete output', async () => {
    const configured = { ...config, modelCapabilities: { supportedEndpoints: ['responses'] } }
    const delta = `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: output })}\n\n`
    const complete = `data: ${JSON.stringify({ type: 'response.completed', response: { id: 'title-response', status: 'completed' } })}\n\n`
    const request = vi.fn(async () => new Response(delta + complete, { headers: { 'content-type': 'text/event-stream' } }))
    expect(await generateTaskTitle(configured, input, request)).toBe('支持自定义 API 连接')
    await expect(generateTaskTitle(configured, input, async () => new Response(delta))).rejects.toThrow('incomplete')
  })

  it('keeps a Responses-only failure on its configured endpoint without exposing the upstream error body', async () => {
    const request = vi.fn(async () => Response.json({ error: { message: `key ${config.apiKey} rejected` } }, { status: 404 }))
    const result = generateTaskTitle({ ...config, modelCapabilities: { supportedEndpoints: ['responses'] } }, input, request)
    await expect(result).rejects.toThrow('Task title request failed (404)')
    await expect(result).rejects.not.toThrow(config.apiKey)
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('respects a configured output limit and skips requests without user prompts', async () => {
    const request = vi.fn(async (_url: string | URL | Request, _options?: RequestInit) => Response.json({ choices: [{ message: { content: output } }] }))
    const configured = { ...config, maxOutputTokens: 40, modelCapabilities: { supportedEndpoints: ['chat/completions'] } }
    await generateTaskTitle(configured, input, request)
    expect(JSON.parse(String(request.mock.calls[0][1]?.body)).max_tokens).toBe(40)
    request.mockClear()
    expect(await generateTaskTitle(configured, { currentTitle: '保持已有标题', prompts: ['  '] }, request)).toBe('保持已有标题')
    expect(request).not.toHaveBeenCalled()
  })
})
