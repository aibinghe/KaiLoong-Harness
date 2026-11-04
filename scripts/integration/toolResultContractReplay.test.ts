import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentTurn, ToolCall, ToolResult } from '@fluxos/contracts/agentTypes'
import type { AnyConversationEvent } from '@fluxos/contracts/conversationEvent'
import type { ToolExecutor } from '@fluxos/contracts/toolExecutor'
import { toolResultExecutionStatus } from '@fluxos/contracts/toolResultData'
import { AgentEngine } from '@fluxos/agent-runtime/agentEngine'
import { DefaultAgentStateProvider } from '@fluxos/agent-runtime/runtime/stateProvider'
import { createAgentRunInterruption } from '@fluxos/agent-runtime/runtime/runControl'
import { NodeToolExecutor } from '@fluxos/tools/nodeToolExecutor'
import { ToolOperationStore } from '@fluxos/tools/toolOperationStore'
import { toolCallSignature } from '@fluxos/agent-runtime/toolExecutionLedger'
import { McpClient } from '@fluxos/extensions/mcp/client'
import { ConversationRuntimeRepositoryV2 } from '@fluxos/conversations/conversations/conversationRuntimeRepositoryV2'
import { ConversationRepositoryV2 } from '@fluxos/conversations/conversations/conversationRepositoryV2'
import { WorkProjectionEngine } from '@fluxos/presentation/workProjection'

const roots: string[] = []
const engines: AgentEngine[] = []
afterEach(() => {
  engines.splice(0).forEach(engine => engine.destroy())
  roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true }))
  vi.restoreAllMocks()
})

type Internals = { executeSingleTool(call: ToolCall, signal?: AbortSignal): Promise<ToolResult>; callModel(): Promise<AgentTurn> }
const scenarios = ['operation_committed', 'operation_replay', 'operation_unsettled', 'operation_storage_failure', 'command_cancel', 'command_timeout', 'code_navigation', 'navigation_unsupported', 'search_capture', 'literal_read', 'file_byte_range', 'large_output', 'mcp_error_image', 'task_partial', 'task_observer', 'command_exit7', 'command_blocked', 'patch_partial', 'cancelled_commit'] as const

describe('typed tool outcome from actual producer through durable replay to model wire', () => {
  // Each protocol runs the full 19-scenario matrix, including real child
  // processes and durable receipt/replay I/O. Let the matrix settle under load.
  it.each(['chat/completions', 'responses', 'messages'])('preserves every scenario on %s', async protocol => {
    const wireEvidence: unknown[] = []
    for (const scenario of scenarios) {
      const root = mkdtempSync(join(tmpdir(), 'fluxagent-tool-result-'))
      roots.push(root)
      const executor = new NodeToolExecutor(root, { capabilityProfile: ['command_exit7', 'command_cancel', 'command_timeout'].includes(scenario) ? 'danger-full-access' : 'workspace-write', memoryRoot: join(root, 'memory'), runtimeLogsRoot: join(root, 'logs') })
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
      let unsubscribe: (() => void) | undefined
      const controller = new AbortController()
      if (scenario.startsWith('operation_')) {
        call = { id: 'call', name: 'write_file', arguments: { path: 'committed.txt', content: 'agent version' } }
        if (scenario === 'operation_unsettled') operations.begin({ sessionId: 'conversation', turnId: 'turn', callId: 'call' }, toolCallSignature(call))
        if (scenario === 'operation_storage_failure') vi.spyOn(operations, 'settle').mockImplementationOnce(() => { throw new Error('fixture disk failure') })
      } else if (scenario === 'command_cancel' || scenario === 'command_timeout') {
        writeFileSync(join(root, 'process.cjs'), "const fs=require('node:fs'); fs.appendFileSync('executions','1\\n'); process.stdout.write('partial evidence'); fs.writeFileSync('ready','ready'); setInterval(()=>{},1000)")
        call = { id: 'call', name: 'run_command', arguments: { command: 'node process.cjs', run_in_background: false, timeout: scenario === 'command_timeout' ? 300 : 5000 } }
        if (scenario === 'command_cancel') {
          const run = executor.runCommand.bind(executor)
          vi.spyOn(executor, 'runCommand').mockImplementation(async (...args) => {
            const timer = setInterval(() => { if (existsSync(join(root, 'ready'))) controller.abort(createAgentRunInterruption('stop')) }, 10)
            try { return await run(...args) } finally { clearInterval(timer) }
          })
        }
      } else if (scenario === 'code_navigation') {
        writeFileSync(join(root, 'module.ts'), 'export const value: string = 123\n')
        call = { id: 'call', name: 'code_navigation', arguments: { operation: 'diagnostics', path: 'module.ts', line: null, column: null } }
      } else if (scenario === 'navigation_unsupported') {
        writeFileSync(join(root, 'module.py'), 'def value(): return 123\n')
        call = { id: 'call', name: 'code_navigation', arguments: { operation: 'definition', path: 'module.py', line: 1, column: 5 } }
      } else if (scenario === 'search_capture') {
        writeFileSync(join(root, 'a.ts'), 'needle a'); writeFileSync(join(root, 'b.ts'), 'needle b')
        call = { id: 'call', name: 'search_content', arguments: { pattern: 'needle', path: '.', head_limit: 1 } }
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
      } else if (scenario === 'task_partial') {
        call = { id: 'call', name: 'create_tasks', arguments: { tasks: [{ title: 'Keep node', description: 'Retain actual effects', priority: 'major', dependencies: ['missing'] }] } }
      } else if (scenario === 'task_observer') {
        unsubscribe = engine.getTaskManager().subscribe(event => { if (event.type === 'task:created') throw new Error('fixture observer failed after commit') })
        call = { id: 'call', name: 'create_tasks', arguments: { tasks: [
          { title: 'Committed', description: 'Keep actual node', priority: 'major' },
          { title: 'Unattempted', description: 'Do not invent node on recovery', priority: 'major' },
        ] } }
      } else if (scenario === 'command_exit7' || scenario === 'command_blocked') {
        call = { id: 'call', name: 'run_command', arguments: { command: 'node -e "process.stdout.write(\'captured\'); process.exit(7)"', run_in_background: false } }
      } else if (scenario === 'patch_partial') {
        for (const file of ['first.txt', 'second.txt']) writeFileSync(join(root, file), 'old\n')
        const write = executor.writeFile.bind(executor)
        vi.spyOn(executor, 'writeFile').mockImplementation((path, content, options) => path.endsWith('second.txt')
          ? Promise.resolve({ success: false, mutation: 'not_committed', error: 'fixture rejected second file' }) : write(path, content, options))
        call = { id: 'call', name: 'apply_patch', arguments: { patch: '*** Begin Patch\n*** Update File: first.txt\n@@\n-old\n+new\n*** Update File: second.txt\n@@\n-old\n+new\n*** End Patch' } }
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
      unsubscribe?.()
      const expectedStatus = ['operation_committed', 'code_navigation', 'navigation_unsupported', 'search_capture', 'literal_read', 'file_byte_range', 'large_output'].includes(scenario) ? 'completed' : ['cancelled_commit', 'command_cancel'].includes(scenario) ? 'cancelled' : 'failed'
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
      if (scenario === 'task_observer') {
        expect(result).toMatchObject({ isError: true, errorKind: 'execution', recovery: { effects: 'partial', retry: 'after_inspection' },
          data: { kind: 'tasks', tasks: [expect.objectContaining({ title: 'Committed' })] } })
        expect(engine.getTaskManager().getAllTasks()).toHaveLength(1)
      }
      if (scenario === 'patch_partial') {
        expect(result).toMatchObject({ recovery: { effects: 'partial', retry: 'after_inspection' }, data: { status: 'partial' } })
        expect(readFileSync(join(root, 'first.txt'), 'utf8')).toBe('new\n')
        expect(readFileSync(join(root, 'second.txt'), 'utf8')).toBe('old\n')
      }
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
      if (scenario === 'task_observer') expect(engine.getTaskManager().getAllTasks()).toEqual([expect.objectContaining({ title: 'Committed' })])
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
      const payload = JSON.parse(output)
      expect(payload).toMatchObject({ status: expectedStatus, isError: result.isError, output: result.output,
        ...(result.errorKind ? { errorKind: result.errorKind } : {}), ...(result.recovery ? { recovery: result.recovery } : {}) })
      if (result.operation) expect(payload.operation).toEqual(result.operation)
      if (scenario === 'command_cancel' || scenario === 'command_timeout') {
        expect(payload.process).toEqual(result.data?.kind === 'command' ? result.data.process : undefined)
        expect(readFileSync(join(root, 'executions'), 'utf8')).toBe('1\n')
      }
      if (scenario === 'command_exit7') expect(payload).toMatchObject({ process: { state: 'exited', exitCode: 7 }, expectedExitCodes: [0] })
      if (scenario === 'patch_partial') expect(payload.receipt).toEqual({ kind: 'patch', status: 'partial', counts: { committed: 1, pending: 1, unknown: 0 }, failureStage: 'write' })
      if (scenario === 'task_partial' || scenario === 'task_observer') expect(payload.receipt).toEqual({ kind: 'tasks', status: 'partial', acknowledgedTasks: 1, failures: 1 })
      if (scenario === 'code_navigation') {
        writeFileSync(join(root, 'module.ts'), 'export const value: string = 123\n')
        call = { id: 'call', name: 'code_navigation', arguments: { operation: 'diagnostics', path: 'module.ts', line: null, column: null } }
      } else if (scenario === 'navigation_unsupported') {
        writeFileSync(join(root, 'module.py'), 'def value(): return 123\n')
        call = { id: 'call', name: 'code_navigation', arguments: { operation: 'definition', path: 'module.py', line: 1, column: 5 } }
      } else if (scenario === 'search_capture') {
        expect(payload.search).toEqual({ snapshot: result.retrieval!.snapshot, nextCursor: result.retrieval!.nextCursor,
          total: result.retrieval!.total, totalIsExact: true, truncated: true, incompleteReasons: [] })
        const reopenedExecutor = new NodeToolExecutor(root, { memoryRoot: join(root, 'reopened-memory'), runtimeLogsRoot: join(root, 'reopened-logs') })
        expect(await reopenedExecutor.searchContentPage('needle', root, undefined, true, { cursor: result.retrieval!.nextCursor })).toMatchObject({ success: false, errorKind: 'validation' })
      }
      if (scenario === 'code_navigation' || scenario === 'navigation_unsupported') {
        expect(payload.navigation).toEqual(result.retrieval!.navigation)
        expect(payload.navigation.status).toBe(scenario === 'code_navigation' ? 'semantic' : 'unsupported')
        if (scenario === 'code_navigation') {
          expect(restored.retrieval!.resources).toContainEqual(expect.objectContaining({ path: 'module.ts', line: 1, column: 14, endColumn: 19 }))
          expect(payload.output).toContain('TS2322')
        } else expect(payload.navigation.fallback).toEqual({ tool: 'search_content', path: 'module.py', semantic: false })
      }
      if (scenario === 'file_byte_range') expect(payload.byteRange).toEqual(result.retrieval!.byteRange)
      if (scenario === 'large_output') {
        expect(payload.outputSource).toEqual(result.outputSource)
        expect(payload.outputSource.totalChars).toBeGreaterThan(100_000)
        expect(await internal.executeSingleTool({ id: 'expired-source', name: 'read_tool_result', arguments: { source_id: result.outputSource!.id } }))
          .toMatchObject({ isError: true, errorKind: 'environment' })
      }
      wireEvidence.push({ scenario, status: expectedStatus, modelToolPayload: payload, evidenceImageRetained: scenario === 'mcp_error_image' })
    }
    const directory = process.env.FLUXAGENT_TOOL_RESULT_METRICS_DIR
    if (directory) writeFileSync(join(directory, `T026-wire-${protocol.replace('/', '-')}.json`), `${JSON.stringify({ protocol, cases: wireEvidence, limit: 'Actual serialized Engine requests with local fixtures; no remote model or installed application acceptance.' }, null, 2)}\n`)
  }, 30_000)
})
