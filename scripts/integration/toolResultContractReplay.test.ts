import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentTurn, ToolCall, ToolResult } from '@kailoongos/contracts/agentTypes'
import type { AnyConversationEvent } from '@kailoongos/contracts/conversationEvent'
import type { ToolExecutor } from '@kailoongos/contracts/toolExecutor'
import { toolResultExecutionStatus } from '@kailoongos/contracts/toolResultData'
import { formatToolResultForModel } from '@kailoongos/models/modelMessages'
import { AgentEngine } from '@kailoongos/agent-runtime/agentEngine'
import { DefaultAgentStateProvider } from '@kailoongos/agent-runtime/runtime/stateProvider'
import { createAgentRunInterruption } from '@kailoongos/agent-runtime/runtime/runControl'
import { NodeToolExecutor } from '@kailoongos/tools/nodeToolExecutor'
import { ToolOperationStore } from '@kailoongos/tools/toolOperationStore'
import { toolCallSignature } from '@kailoongos/agent-runtime/toolExecutionLedger'
import { McpClient } from '@kailoongos/extensions/mcp/client'
import { ConversationRuntimeRepositoryV2 } from '@kailoongos/conversations/conversations/conversationRuntimeRepositoryV2'
import { ConversationRepositoryV2 } from '@kailoongos/conversations/conversations/conversationRepositoryV2'
import { WorkProjectionEngine } from '@fluxagent/presentation'

const roots: string[] = []
const engines: AgentEngine[] = []
afterEach(() => {
  engines.splice(0).forEach(engine => engine.destroy())
  roots.splice(0).forEach(root => {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    } catch (error) {
      if (process.platform !== 'win32') throw error
    }
  })
  vi.restoreAllMocks()
})

type Internals = { executeSingleTool(call: ToolCall, signal?: AbortSignal): Promise<ToolResult>; callModel(): Promise<AgentTurn> }
const scenarios = ['operation_committed', 'operation_replay', 'operation_unsettled', 'operation_storage_failure', 'command_cancel', 'command_timeout', 'literal_read', 'file_byte_range', 'large_output', 'mcp_error_image', 'command_exit7', 'command_blocked', 'cancelled_commit'] as const

describe('typed tool outcome from actual producer through durable replay to model wire', () => {
  // Each protocol runs the full 19-scenario matrix, including real child
  // processes and durable receipt/replay I/O. Let the matrix settle under load.
  it.each(['chat/completions', 'responses', 'messages'])('preserves every scenario on %s', async protocol => {
    const wireEvidence: unknown[] = []
    for (const scenario of scenarios) {
      const root = mkdtempSync(join(tmpdir(), 'fluxagent-tool-result-'))
      roots.push(root)
      const executor = new NodeToolExecutor(root, {
        capabilityProfile: ['command_exit7', 'command_cancel', 'command_timeout'].includes(scenario) ? 'danger-full-access' : 'workspace-write',
        ...(scenario === 'command_blocked' ? { sandbox: { enabled: false, failIfUnavailable: true } } : {}),
        memoryRoot: join(root, 'memory'),
        runtimeLogsRoot: join(root, 'logs'),
      })
      const requests: Array<Record<string, any>> = []
      executor.streamMessage = vi.fn<NonNullable<ToolExecutor['streamMessage']>>(async (_url, _headers, body, onLine) => {
        requests.push(JSON.parse(body))
        const event = (value: unknown) => onLine(`data: ${JSON.stringify(value)}`)
        if (protocol === 'messages') {
          event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
          event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'fixture' } })
          event({ type: 'message_stop' })
        } else if (protocol === 'responses') {
          event({ type: 'response.completed', response: { output: [{ type: 'message', content: [{ type: 'output_text', text: 'fixture' }] }] } })
        } else {
          event({ choices: [{ delta: { content: 'fixture' }, finish_reason: 'stop' }] })
          onLine('data: [DONE]')
        }
        return { success: true, data: '' }
      })
      const operations = new ToolOperationStore(join(root, 'operations'))
      const engine = new AgentEngine({ mode: 'vibe', approvalPolicy: 'full', gitEnabled: false, workspacePath: root, conversationId: 'conversation' }, executor,
        new DefaultAgentStateProvider({ provider: protocol === 'messages' ? 'anthropic' : 'openai', apiKey: 'fixture', baseUrl: 'http://fixture.invalid/v1', model: 'fixture', contextWindow: 100_000, maxTokens: 4096, modelCapabilities: { supportedEndpoints: [`/${protocol}`], vision: true } }, root), undefined,
        { store: operations, memoryRoot: join(root, 'memory') })
      engines.push(engine)
      const internal = engine as unknown as Internals
      let call: ToolCall
      const controller = new AbortController()
      if (scenario.startsWith('operation_')) {
        call = { id: 'call', name: 'write_file', arguments: { path: 'committed.txt', content: 'agent version' } }
        if (scenario === 'operation_unsettled') operations.begin({ sessionId: 'conversation', turnId: 'turn', callId: 'call' }, toolCallSignature(call))
        if (scenario === 'operation_storage_failure') vi.spyOn(operations, 'settle').mockImplementationOnce(() => { throw new Error('fixture disk failure') })
      } else if (scenario === 'command_cancel' || scenario === 'command_timeout') {
        writeFileSync(join(root, 'process.cjs'), "const fs=require('node:fs'); fs.appendFileSync('executions','1\\n'); process.stdout.write('partial evidence'); fs.writeFileSync('ready','ready'); setInterval(()=>{},1000)")
        call = { id: 'call', name: 'run_command', arguments: { command: 'node process.cjs', run_in_background: false, timeout: scenario === 'command_timeout' ? (process.platform === 'win32' ? 2500 : 300) : (process.platform === 'win32' ? 15_000 : 5000) } }
        if (scenario === 'command_cancel') {
          const run = executor.runCommand.bind(executor)
          vi.spyOn(executor, 'runCommand').mockImplementation(async (...args) => {
            const timer = setInterval(() => { if (existsSync(join(root, 'ready'))) controller.abort(createAgentRunInterruption('stop')) }, 10)
            try { return await run(...args) } finally { clearInterval(timer) }
          })
        }
      } else if (scenario === 'literal_read') {
        writeFileSync(join(root, 'text.txt'), 'Error: 正常文件内容\nUnknown tool: 引用日志')
        call = { id: 'call', name: 'read_file', arguments: { path: 'text.txt', limit: 2000 } }
      } else if (scenario === 'file_byte_range') {
        writeFileSync(join(root, 'text.txt'), '\uFEFF' + '长🙂\r\n'.repeat(20_000))
        call = { id: 'call', name: 'read_file', arguments: { path: 'text.txt', byte_offset: 0, byte_limit: 4097 } }
      } else if (scenario === 'large_output') {
        const client = new McpClient()
        client.registerLocalServer({ name: 'fixture', tools: [{ name: 'read', description: 'Large fixture', inputSchema: { type: 'object' } }], handler: async () => 'Error: ordinary output🙂\n'.repeat(6000) })
        engine.setMcpClient(client)
        call = { id: 'call', name: 'fixture__read', arguments: {} }
      } else if (scenario === 'mcp_error_image') {
        const imagePath = join(root, 'evidence.png')
        writeFileSync(imagePath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aKq0AAAAASUVORK5CYII=', 'base64'))
        const client = new McpClient()
        client.registerLocalServer({ name: 'fixture', tools: [{ name: 'verify', description: 'Fixture verify', inputSchema: { type: 'object' } }],
          handler: async () => ({ kind: 'local_tool_result', isError: true, content: '断言未满足；附带证据',
            attachments: [{ id: 'evidence', type: 'image', path: imagePath, mime: 'image/png', filename: 'evidence.png', size: 68 }] }) })
        engine.setMcpClient(client)
        call = { id: 'call', name: 'fixture__verify', arguments: {} }
      } else if (scenario === 'command_exit7' || scenario === 'command_blocked') {
        call = { id: 'call', name: 'run_command', arguments: { command: 'node -e "process.stdout.write(\'captured\'); process.exit(7)"', run_in_background: false } }
      } else {
        const write = executor.writeFile.bind(executor)
        vi.spyOn(executor, 'writeFile').mockImplementation(async (path, content, options) => {
          const result = await write(path, content, options)
          controller.abort(createAgentRunInterruption('stop'))
          return result
        })
        call = { id: 'call', name: 'write_file', arguments: { path: 'committed.txt', content: 'already committed' } }
      }
      engine.getSession().turns.push({ id: 'turn', role: 'assistant', content: '', timestamp: 1, toolCalls: [call] })
      if (scenario === 'operation_replay') {
        expect(await internal.executeSingleTool(call)).toMatchObject({ isError: false, operation: { effects: 'committed' } })
        writeFileSync(join(root, 'committed.txt'), 'user revision')
      }
      const writeObservation = scenario.startsWith('operation_') ? vi.spyOn(executor, 'writeFile') : undefined
      const result = await internal.executeSingleTool(call, controller.signal)
      const expectedStatus = ['operation_committed', 'literal_read', 'file_byte_range', 'large_output'].includes(scenario) ? 'completed' : ['cancelled_commit', 'command_cancel'].includes(scenario) ? 'cancelled' : 'failed'
      expect(toolResultExecutionStatus(result), scenario).toBe(expectedStatus)
      if (scenario === 'operation_replay' || scenario === 'operation_unsettled') {
        expect(writeObservation).not.toHaveBeenCalled()
        expect(result.operation?.replay).toBe('blocked')
      }
      if (scenario === 'operation_storage_failure') expect(result.operation).toMatchObject({ state: 'unsettled', persistence: 'unconfirmed' })
      if (scenario === 'command_cancel' || scenario === 'command_timeout') {
        expect(result, JSON.stringify(result)).toMatchObject({ recovery: { effects: 'unknown', retry: 'after_inspection' },
          data: { kind: 'command', stdout: 'partial evidence', process: { state: scenario === 'command_cancel' ? 'aborted' : 'timed_out', termination: { status: 'confirmed' } } } })
        expect(readFileSync(join(root, 'executions'), 'utf8')).toBe('1\n')
      }
      if (scenario === 'command_exit7') expect(result, JSON.stringify(result)).toMatchObject({ isError: false, data: { process: { state: 'exited', exitCode: 7 } } })
      if (scenario === 'command_blocked') expect(result).toMatchObject({ isError: true, errorKind: 'permission', recovery: { effects: 'none', retry: 'after_permission' } })
      if (scenario === 'cancelled_commit') {
        expect(result).toMatchObject({ recovery: { effects: 'committed', retry: 'after_inspection' } })
        expect(readFileSync(join(root, 'committed.txt'), 'utf8')).toBe('already committed')
      }

      const context = { id: 'conversation', title: 'Tool result fixture', createdAt: 1, updatedAt: 10, mode: 'vibe' as const, provider: 'custom', model: 'fixture' }
      const storage = join(root, 'journal')
      const repo = new ConversationRuntimeRepositoryV2(storage, 'profile', 'workspace', root)
      let seq = 0
      const append = (type: AnyConversationEvent['type'], payload: unknown) => repo.appendCanonical({ schemaVersion: 1,
        eventId: `event-${++seq}`, conversationId: context.id, threadId: context.id, runId: 'run', turnId: 'turn', seq, at: seq,
        source: 'agent', provenance: 'live', type, payload,
      } as AnyConversationEvent, context)
      append('run.started', { objective: 'Fixture' })
      append('turn.started', { turn: { id: 'turn', role: 'assistant', content: '', timestamp: 1 } })
      append('tool.proposed', { toolCall: call })
      append('tool.completed', { toolResult: result })
      const loaded = new ConversationRuntimeRepositoryV2(storage, 'profile', 'workspace', root).load(context.id)!
      const restored = loaded.turns.flatMap(turn => turn.toolResults ?? [])[0]!
      expect(restored).toEqual({ ...result, toolCallId: loaded.turns.flatMap(turn => turn.toolCalls ?? [])[0]!.id })
      const item = new ConversationRepositoryV2(storage).projection(context.id).items.find(item => item.kind === 'tool_result')!
      expect(item.status).toBe(expectedStatus)
      expect(item.payload).toMatchObject({ output: result.output, ...(result.recovery ? { recovery: result.recovery } : {}) })
      const projection = new WorkProjectionEngine(context.id, context.id).replace(loaded.canonicalEvents!)
      expect(Object.values(projection.nodes).find(node => node.kind === 'tool')?.status).toBe(expectedStatus)

      engine.restoreFromTurns(loaded.turns)
      const runtimeResult = engine.getSession().turns.flatMap(turn => turn.toolResults ?? [])[0]!
      expect(runtimeResult).toEqual(restored)
      if (scenario === 'operation_replay') {
        const restoredCall = engine.getSession().turns.flatMap(turn => turn.toolCalls ?? [])[0]!
        expect(await internal.executeSingleTool(restoredCall)).toMatchObject({ operation: { replay: 'blocked' }, isError: true })
        expect(writeObservation).not.toHaveBeenCalled()
        expect(readFileSync(join(root, 'committed.txt'), 'utf8')).toBe('user revision')
      }
      await internal.callModel()
      const request = requests.at(-1)!
      let output: string
      if (protocol === 'messages') {
        const block = request.messages.flatMap((message: any) => Array.isArray(message.content) ? message.content : []).find((block: any) => block.type === 'tool_result')
        expect(block.is_error).toBe(expectedStatus !== 'completed')
        output = typeof block.content === 'string' ? block.content : block.content.find((part: any) => part.type === 'text').text
        if (scenario === 'mcp_error_image') expect(block.content.some((part: any) => part.type === 'image')).toBe(true)
      } else if (protocol === 'responses') {
        output = request.input.find((entry: any) => entry.type === 'function_call_output').output
        if (scenario === 'mcp_error_image') expect(JSON.stringify(request.input)).toContain('data:image/png;base64,')
      } else {
        output = request.messages.find((message: any) => message.role === 'tool').content
        if (scenario === 'mcp_error_image') expect(JSON.stringify(request.messages)).toContain('data:image/png;base64,')
      }
      // Wire output is clean raw UTF-8 text (zero JSON wrapper/escaping), while
      // structured receipts, retrieval, navigation, and outputSource stay intact on restored/runtimeResult.
      expect(output).toBe(formatToolResultForModel(runtimeResult))
      expect(output.trim().startsWith('{"status":')).toBe(false)
      if (result.isError) {
        expect(output.startsWith('Error:') || output.startsWith('[error]')).toBe(true)
      }
      if (result.recovery?.guidance) {
        expect(output).toContain(result.recovery.guidance.trim())
      }
      if (result.operation) expect(restored.operation).toEqual(result.operation)
      if (scenario === 'literal_read') {
        expect(output).toContain('Error: 正常文件内容')
        expect(output).toContain('Unknown tool: 引用日志')
        expect(output).not.toContain('\\"')
        if (restored.retrieval?.resources[0]?.sourceVersion) {
          expect(output).not.toContain(restored.retrieval.resources[0].sourceVersion)
        }
      }
      if (scenario === 'command_cancel' || scenario === 'command_timeout') {
        expect(restored.data?.kind === 'command' ? restored.data.process : undefined).toEqual(
          result.data?.kind === 'command' ? result.data.process : undefined,
        )
        expect(readFileSync(join(root, 'executions'), 'utf8')).toBe('1\n')
      }
      if (scenario === 'command_exit7') expect(restored.data).toMatchObject({ process: { state: 'exited', exitCode: 7 }, expectedExitCodes: [0] })
      if (scenario === 'file_byte_range') expect(restored.retrieval!.byteRange).toEqual(result.retrieval!.byteRange)
      if (scenario === 'large_output') {
        expect(restored.outputSource).toEqual(result.outputSource)
        expect(restored.outputSource!.totalChars).toBeGreaterThan(100_000)
        if (restored.outputSource?.spillPath) {
          expect(existsSync(restored.outputSource.spillPath)).toBe(true)
        }
      }
      wireEvidence.push({ scenario, status: expectedStatus, modelToolPayload: output, evidenceImageRetained: scenario === 'mcp_error_image' })
    }
    const directory = process.env.FLUXAGENT_TOOL_RESULT_METRICS_DIR
    if (directory) writeFileSync(join(directory, `T026-wire-${protocol.replace('/', '-')}.json`), `${JSON.stringify({ protocol, cases: wireEvidence, limit: 'Actual serialized Engine requests with local fixtures; no remote model or installed application acceptance.' }, null, 2)}\n`)
  }, 30_000)
})
