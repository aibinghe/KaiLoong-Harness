import type { ToolResult } from '@fluxos/presentation'
import { TranscriptIndex } from '@fluxos/presentation'
import { WorkProjectionEngine } from '@fluxos/presentation/workProjection'
import type { AnyConversationEvent } from '@fluxos/contracts/conversationEvent'
import { createToolResultView } from '@fluxagent/renderer/toolResultView'
import { createRetrievalView, type RetrievalFileTarget } from '@fluxagent/renderer/retrievalView'
import { formatDateTime, formatNumber, setLocalePreference } from '@fluxagent/i18n'

export function runToolResultContractChecks() {
  setLocalePreference('zh-CN')
  let checks = 0
  const assert = (condition: unknown, message: string) => { checks++; if (!condition) throw new Error(message) }
  const options = { renderMarkdown: (host: HTMLElement, text: string) => { host.textContent = text }, renderDiffPreview: () => {},
    createImagePreview: () => { const image = document.createElement('img'); image.dataset.evidence = 'true'; image.alt = 'fixture evidence'; return image } }
  const call = { id: 'call', name: 'fixture__verify', arguments: {} }
  const index = new TranscriptIndex()
  const events: AnyConversationEvent[] = []
  for (const turnId of ['first', 'second']) {
    const operationIdentity = { sessionId: 'session', turnId, callId: 'repeated' }
    const repeatedCall = { id: 'repeated', name: 'write_file', arguments: { path: turnId }, operationIdentity }
    const repeatedResult: ToolResult = { toolCallId: 'repeated', name: 'write_file', output: `${turnId} distinct result`, isError: false, operationIdentity }
    index.setCall(repeatedCall)
    index.setResult(repeatedResult)
    for (const [type, payload] of [['tool.proposed', { toolCall: repeatedCall }], ['tool.completed', { toolResult: repeatedResult }]] as const) {
      events.push({ schemaVersion: 1, eventId: `event-${events.length}`, conversationId: 'session', threadId: 'session', turnId, runId: 'run',
        seq: events.length + 1, at: events.length + 1, source: 'agent', provenance: 'live', type, payload } as AnyConversationEvent)
    }
  }
  const projection = new WorkProjectionEngine('session').replace(events)
  const repeatedNodes = Object.values(projection.nodes).filter(node => node.kind === 'tool')
  assert(repeatedNodes.length === 2, 'repeated provider IDs merged in live work projection')
  for (const node of repeatedNodes) {
    const resolvedCall = index.calls.get(node.invocationId!)!
    const view = createToolResultView(resolvedCall, index.results.get(node.invocationId!), options)
    assert(view.textContent?.includes(`${resolvedCall.arguments.path} distinct result`), 'transcript index selected another invocation result')
  }
  for (const state of ['settled', 'unsettled'] as const) {
    const replay = createToolResultView(call, { toolCallId: 'call', name: call.name, isError: true, output: 'Retained evidence',
      operation: { id: 'fixture', state, replay: 'blocked', persistence: 'persisted', coordination: 'host_process', effects: state === 'settled' ? 'committed' : 'unknown' },
      recovery: { effects: state === 'settled' ? 'committed' : 'unknown', retry: 'after_inspection' } }, options)
    assert(replay.dataset.operationReplay === 'blocked', 'operation replay fact missing')
    assert(replay.classList.contains('tool-result-error') && replay.textContent?.includes('Retained evidence'), 'replay failed to show the error and its original evidence')
    assert(replay.dataset.operationState === state && replay.dataset.toolEffects === (state === 'settled' ? 'committed' : 'unknown'), 'receipt state missing')
  }
  const unsaved = createToolResultView(call, { toolCallId: 'call', name: call.name, isError: true, output: 'Retained evidence',
    operation: { id: 'fixture', state: 'unsettled', replay: 'not_replayed', persistence: 'unconfirmed', coordination: 'host_process', effects: 'unknown' } }, options)
  assert(unsaved.dataset.operationState === 'unsettled', 'unsettled receipt missing')
  assert(unsaved.textContent?.includes('Retained evidence'), 'receipt save failure removed original evidence')
  const failed: ToolResult = { toolCallId: 'call', name: call.name, output: '断言未满足', isError: true, errorKind: 'execution',
    recovery: { effects: 'unknown', retry: 'after_inspection' },
    attachments: [{ id: 'evidence', type: 'image', path: '/fixture/image.png', mime: 'image/png' }] }
  const error = createToolResultView(call, failed, options)
  document.body.append(error)
  assert(error.textContent?.includes('断言未满足'), 'raw failure text missing')
  assert(error.dataset.toolEffects === 'unknown', 'unknown effects missing')
  assert(error.querySelectorAll('img[data-evidence]').length === 1, 'failed result lost or duplicated evidence')
  const success = createToolResultView(call, { ...failed, output: 'Error: 正常资料', isError: false, errorKind: undefined, recovery: undefined }, options)
  assert(!success.classList.contains('tool-result-error'), 'literal Error incorrectly marked failed')
  assert(success.textContent?.includes('Error: 正常资料'), 'literal success text lost')
  const partial: ToolResult = { toolCallId: 'task', name: 'create_tasks', output: 'Partial tasks', isError: true, errorKind: 'validation',
    recovery: { effects: 'partial', retry: 'after_inspection' }, data: { kind: 'tasks', status: 'partial',
      tasks: [{ id: 'kept', title: '<script>literal</script>', description: 'fixture', priority: 'major', status: 'pending', progress: 0, parentId: null, children: [], dependencies: [], order: 0, createdAt: 1, updatedAt: 1 }],
      failures: [{ index: 0, stage: 'dependency', errorKind: 'validation', message: 'Dependency not added: missing', taskId: 'kept' }] } }
  const task = createToolResultView({ id: 'task', name: 'create_tasks', arguments: {} }, partial, options)
  assert(task.dataset.taskMutationStatus === 'partial', 'task receipt status missing')
  assert(task.textContent?.includes('部分任务更新已提交'), 'partial task label missing')
  assert(task.textContent?.includes('<script>literal</script>') && !task.querySelector('script'), 'task title is not literal text')
  assert(task.textContent?.includes('Dependency not added: missing'), 'dependency failure detail missing')
  const cancelled = createToolResultView(call, { ...failed, errorKind: 'abort', recovery: { effects: 'committed', retry: 'after_inspection' }, interruption: { kind: 'stop', resumable: false } }, options)
  assert(cancelled.textContent?.includes('操作已停止'), 'stop state missing')
  assert(cancelled.dataset.toolEffects === 'committed', 'stop discarded committed facts')
  assert(cancelled.querySelectorAll('img[data-evidence]').length === 1, 'stop discarded evidence')
  for (const status of ['confirmed', 'unknown'] as const) {
    const raw = '命令原始输出\r\n<runtime_context>filtered</runtime_context>'
    const command = createToolResultView({ id: 'command', name: 'run_command', arguments: {} }, {
      toolCallId: 'command', name: 'run_command', isError: true, errorKind: 'abort', output: raw,
      recovery: { effects: 'unknown', retry: 'after_inspection' },
      data: { kind: 'command', stdout: raw, expectedExitCodes: [0], process: { state: 'aborted', exitCode: null,
        termination: { status, scope: 'owned_group_and_observed_descendants', escalated: true, ...(status === 'unknown' ? { error: '<script>denied</script>' } : {}) } } },
    }, options)
    assert(command.querySelector('.tool-command-log')?.textContent === '命令原始输出', 'cancelled command lost its visible output')
    assert(command.textContent?.includes(status === 'confirmed' ? '本机观测范围' : '本机进程终止尚未确认'), 'termination scope missing')
    assert(command.dataset.toolEffects === 'unknown', 'local exit was mistaken for side-effect rollback')
    assert(!command.querySelector('script, runtime_context'), 'process output/error interpreted as HTML')
  }
  const byteText = ' \uFEFF中🙂\r\n<script>literal</script> '
  const verification = createToolResultView({ id: 'check', name: 'run_command', arguments: {} }, {
    toolCallId: 'check', name: 'run_command', isError: true, output: 'raw reporter', data: {
      kind: 'command', stdout: 'raw reporter', process: { state: 'exited', exitCode: 1 }, expectedExitCodes: [0],
      verification: { runner: 'vitest', status: 'failed', counts: { total: 2, passed: 1, failed: 1, notRun: 0, failedSuites: 1 },
        testFiles: { total: 1, paths: ['tax.test.ts'] }, failures: [{ path: 'tax.test.ts', line: 7, message: 'Expected 120' }] },
    },
  }, options)
  assert(verification.querySelector('[data-verification-status="failed"]')?.textContent?.includes('tax.test.ts:7'), 'structured test failure hidden')
  assert(verification.querySelector('.tool-command-log')?.textContent === 'raw reporter', 'test summary removed the raw report')
  const stale = createToolResultView({ id: 'recheck', name: 'read_tool_result', arguments: {} }, {
    toolCallId: 'recheck', name: 'read_tool_result', output: 'historical log', isError: false,
    data: { kind: 'verification_check', logSource: 'command-log/old', recordedStatus: 'passed', status: 'stale', changedPaths: ['vitest.config.ts'], unavailablePaths: [] },
  }, options)
  assert(stale.dataset.verificationCheck === 'stale' && stale.textContent?.includes('vitest.config.ts'), 'stale inputs presented as current acceptance')
  let openedFile: RetrievalFileTarget | undefined
  const bytes = createRetrievalView({ operation: 'read_file', scope: 'long.txt', resources: [{ path: 'long.txt', kind: 'file', state: 'read', preview: byteText }],
    totalIsExact: true, truncated: true, byteRange: { version: 'version', offset: 0, endOffset: 4096, totalBytes: 100000, nextOffset: 4096 } }, { onOpenResource: target => { openedFile = target } })
  bytes.querySelector<HTMLButtonElement>('.retrieval-resource-header')!.click()
  assert(openedFile?.path === 'long.txt', 'file link did not open the editor target')
  assert(!bytes.querySelector('details, pre, .evidence-code'), 'file content expanded inside transcript')
  assert(bytes.textContent?.includes(`UTF-8 字节 0–${formatNumber(4096)} / ${formatNumber(100000)}`), 'byte range missing')
  assert(!bytes.querySelector('script'), 'byte source interpreted HTML')
  const search = createRetrievalView({ operation: 'search_content', scope: '.', resources: [], totalIsExact: false, truncated: true,
    snapshot: { id: 'capture', capturedAt: '2026-10-07T01:00:00.000Z', expiresAt: '2026-10-07T01:05:00.000Z', consistency: 'captured_results' }, incompleteReasons: ['capture_budget'] })
  assert(search.textContent?.includes('后续文件变化不包含在内'), 'captured results presented as live workspace')
  assert(['2026-10-07T01:00:00.000Z', '2026-10-07T01:05:00.000Z'].every(value => search.textContent?.includes(formatDateTime(value))), 'capture lifetime missing')
  assert(!search.querySelector('.retrieval-empty'), 'incomplete empty capture mistaken for absence')
  const rawText = '  <runtime_context>literal source evidence</runtime_context>\r\n{"id":"not a secret"}  '
  const source = createToolResultView({ id: 'source', name: 'read_tool_result', arguments: {} }, {
    toolCallId: 'source', name: 'read_tool_result', output: rawText, isError: false,
    outputSource: { id: 'id', toolName: 'fixture__read', unit: 'utf16', offset: 0, endOffset: rawText.length, nextOffset: rawText.length, totalChars: 100000, expiresAt: 1 },
  }, options)
  assert(source.querySelector('pre')?.textContent === rawText, 'saved output trimmed, parsed or filtered as internal context')
  const original = source.querySelector<HTMLDetailsElement>('[data-result-key="output-source"]')!
  original.open = true
  original.dispatchEvent(new Event('toggle'))
  assert(source.textContent?.includes('UTF-16'), 'saved-output offsets missing')
  assert(!source.querySelector('runtime_context'), 'saved output interpreted as markup')
  const navigation = createRetrievalView({ operation: 'code_navigation', scope: 'module.ts', total: 1, totalIsExact: true, truncated: false,
    resources: [{ path: 'module.ts', kind: 'file', state: 'found', line: 1, column: 14, endLine: 1, endColumn: 19, preview: 'const value=1', lines: [{ line: 1, text: 'const value=1' }], annotation: 'error TS2322: <script>literal diagnostic</script>' }],
    navigation: { workspaceRoot: '.', operation: 'diagnostics', status: 'semantic', language: 'typescript', path: 'module.ts', compilerVersion: '5.9.3', inferredProject: true, capturedAt: '2026-10-07', filesAnalyzed: 1, total: 1, totalIsExact: true, truncated: false, issues: [], warning: 'Captured positions' } })
  assert(navigation.textContent?.includes('1:14–1:19'), 'semantic columns missing')
  assert(navigation.textContent?.includes('推断项目'), 'inferred project scope missing')
  assert(navigation.querySelector<HTMLElement>('.retrieval-resource-header')?.title.includes('TS2322: <script>literal diagnostic</script>'), 'diagnostic evidence missing')
  assert(!navigation.querySelector('script'), 'compiler diagnostic interpreted as markup')
  const unsupported = createRetrievalView({ operation: 'code_navigation', scope: 'module.py', resources: [], total: 0, totalIsExact: false, truncated: false,
    navigation: { workspaceRoot: '.', operation: 'definition', status: 'unsupported', language: 'unsupported', path: 'module.py', inferredProject: false, capturedAt: '2026-10-07', filesAnalyzed: 0, total: 0, totalIsExact: false, truncated: false, issues: ['unsupported_language'], warning: 'Use text search' } })
  assert(!unsupported.querySelector('.retrieval-navigation, .retrieval-empty'), 'unsupported result implies semantic search ran')
  return { passed: true, checks, layer: 'real Electron DOM with source renderer bundle; not an installed app' }
}
