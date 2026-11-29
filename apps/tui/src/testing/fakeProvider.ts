import { createServer, type Server } from 'node:http'

interface FakeToolCall {
  name: string
  arguments: Record<string, unknown>
}

export interface FakeReply {
  thinking?: string
  text?: string
  toolCalls?: FakeToolCall[]
  delayMs?: number
  beforeFinish?: Promise<void>
}

/** OpenAI-compatible chat-completions stream used only by local tests and smoke runs. */
export class FakeProvider {
  readonly requests: Array<Record<string, unknown>> = []
  private readonly replies: FakeReply[] = []
  private server: Server | null = null
  private sequence = 0

  enqueue(...replies: FakeReply[]): void {
    this.replies.push(...replies)
  }

  async start(): Promise<string> {
    this.server = createServer(async (request, response) => {
      let raw = ''
      for await (const chunk of request) raw += chunk
      const input = raw ? JSON.parse(raw) as Record<string, unknown> : {}
      if (request.url?.endsWith('/models')) {
        response.setHeader('Content-Type', 'application/json')
        // Complete metadata keeps model discovery from falling back to the public models.dev registry.
        const limits = { context_length: 128_000, max_completion_tokens: 8_192 }
        response.end(JSON.stringify({ data: [{ id: 'fake-model', ...limits }, { id: 'fake-model-large', ...limits }] }))
        return
      }
      if (!input.stream) {
        response.setHeader('Content-Type', 'application/json')
        response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }))
        return
      }
      const forcedMode = (input.tool_choice as { function?: { name?: string } } | undefined)?.function?.name === 'set_response_mode'
      if (!forcedMode) this.requests.push(input)
      const reply = forcedMode
        ? { toolCalls: [{ name: 'set_response_mode', arguments: { mode: 'task' } }] }
        : this.isGeekBootHandshake(input)
          ? { text: 'OK' }
          : this.replies.shift() ?? { text: 'Done.' }
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const send = (delta: unknown) => response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`)
      const pause = () => new Promise(resolve => setTimeout(resolve, reply.delayMs ?? 0))
      if (reply.thinking) {
        for (const part of reply.thinking.match(/.{1,12}/gsu) ?? []) {
          send({ reasoning_content: part })
          await pause()
        }
      }
      if (reply.text) {
        for (const part of reply.text.match(/.{1,8}/gsu) ?? []) {
          send({ content: part })
          await pause()
        }
      }
      reply.toolCalls?.forEach((call, index) => {
        send({ tool_calls: [{ index, id: `call-${++this.sequence}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } }] })
      })
      await reply.beforeFinish
      const finish = reply.toolCalls?.length ? 'tool_calls' : 'stop'
      response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: finish }], usage: { prompt_tokens: 1200, completion_tokens: 40, total_tokens: 1240 } })}\n\n`)
      response.end('data: [DONE]\n\n')
    })
    await new Promise<void>(resolve => this.server!.listen(0, '127.0.0.1', resolve))
    const address = this.server.address() as { port: number }
    return `http://127.0.0.1:${address.port}/v1`
  }

  /**
   * The RED CHAT boot handshake asks for a single `OK` token. Tests that do not care about the
   * handshake still need it to complete, so it is answered without consuming a queued reply.
   */
  private isGeekBootHandshake(input: Record<string, unknown>): boolean {
    const messages = input.messages
    if (!Array.isArray(messages) || messages.length === 0) return false
    const last = messages[messages.length - 1] as { role?: string; content?: unknown }
    if (last?.role !== 'user' || typeof last.content !== 'string') return false
    return last.content.includes('<geek_boot_handshake>')
  }

  async stop(): Promise<void> {
    if (!this.server) return
    this.server.closeAllConnections()
    await new Promise<void>(resolve => this.server!.close(() => resolve()))
    this.server = null
  }
}
