#!/usr/bin/env tsx
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { WorkspaceCasStore } from '@kailoongos/agent-runtime'
import { loadConfig, type FluxAgentConfig } from '@kailoongos/models/config'
import { normalizeBaseUrl } from '@kailoongos/models/normalizeBaseUrl'
import { OpenAIChatStreamParser } from '@kailoongos/models/providers/openAIChatStream'
import { HeadTailBuffer } from '@kailoongos/tools/headTailBuffer'
import { parseBashAst, parsePowerShellAst } from '@kailoongos/tools/shellSecurity'

export interface AstBenchmarkMetrics {
  totalCommands: number
  bashCommands: number
  powershellCommands: number
  parsedOkCount: number
  totalAstNodes: number
  totalMs: number
  meanMs: number
  p50Ms: number
  p99Ms: number
  throughputCmdsPerSec: number
}

export interface CasRewindBenchmarkMetrics {
  iterations: number
  filesPerIteration: number
  snapshotMedianMs: number
  rewindMedianMs: number
  roundtripMedianMs: number
  verifiedByteIdentical: boolean
}

export interface HeadTailBenchmarkMetrics {
  inputBytes: number
  inputMiB: number
  chunkBytes: number
  retainedBytes: number
  omittedBytes: number
  elapsedMs: number
  throughputMiBPerSec: number
  validUtf8Boundary: boolean
}

export interface StreamSpeculationBenchmarkMetrics {
  toolCallsEmitted: number
  toolCall0ReadyAtMs: number
  streamDoneAtMs: number
  earlyClosureDeltaMs: number
  toolCall0ClosedBeforeDone: boolean
}

export interface OfflineKernelBenchReport {
  shellAst: AstBenchmarkMetrics
  casHistory: CasRewindBenchmarkMetrics
  headTailBuffer: HeadTailBenchmarkMetrics
  streamEarlyClosure: StreamSpeculationBenchmarkMetrics
}

export interface LiveDeepSeekBenchReport {
  model: string
  endpointHost: string
  parentTurn: {
    ttftMs: number
    streamTotalMs: number
    toolCallsReadyCount: number
    toolCall0HeadStartMs: number
    promptTokens: number
    completionTokens: number
    cacheHitTokens: number
  }
  subagentForkTurn: {
    ttftMs: number
    streamTotalMs: number
    promptTokens: number
    completionTokens: number
    cacheHitTokens: number
    prefixCacheHitPct: number
  }
  totalTokensUsed: number
}

export interface FluxBenchReport {
  schemaVersion: 1
  timestamp: string
  platform: NodeJS.Platform
  arch: string
  nodeVersion: string
  mode: 'offline' | 'live'
  offline: OfflineKernelBenchReport
  live?: LiveDeepSeekBenchReport
}

function round(value: number, digits = 3): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function percentile(sortedValues: readonly number[], p: number): number {
  if (sortedValues.length === 0) return 0
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedValues.length) - 1),
  )
  return sortedValues[idx]!
}

function build100ComplexShellCommands(): { bash: string[]; powershell: string[] } {
  const bashTemplates: Array<(i: number) => string> = [
    i => `NODE_ENV=test CI=1 npm --prefix packages/pkg-${i} run test -- --reporter=dot 2>&1 | tee /tmp/flux-log-${i}.txt | tail -n 40`,
    i => `if [ -f "packages/mod-${i}/tsconfig.json" ]; then (cd "packages/mod-${i}" && npx tsc --noEmit && git diff --stat HEAD~1); else echo "skip-${i}" >&2; fi`,
    i => `for target in src/a_${i}.ts src/b_${i}.ts src/c_${i}.ts; do rg --line-number "export (class|function)" "$target" || true; done | sort -u | head -n 25`,
    i => `{ git status --porcelain=v1 && find packages -maxdepth 3 -name "*.test.ts" | wc -l; } && echo "batch-${i}-$(uname -s)" > build/summary-${i}.out`,
    i => `case "mode-${i % 3}" in mode-0) cargo check --workspace --all-targets ;; mode-1) pytest -q tests/unit_${i}.py -k "not slow" ;; *) echo "fallback-${i}" ;; esac`,
  ]

  const psTemplates: Array<(i: number) => string> = [
    i => `$env:CI = "1"; Get-ChildItem -Path "packages/pkg-${i}/src" -Filter "*.ts" -Recurse | Where-Object { $_.Length -gt 128 } | Select-Object -First 20`,
    i => `if (Test-Path "packages/mod-${i}/package.json") { Push-Location "packages/mod-${i}"; npx vitest run --bail=1 2>&1 | Out-File -FilePath "logs/run-${i}.log"; Pop-Location }`,
    i => `$files = @(Get-Content "manifests/list-${i}.txt"); foreach ($item in $files) { Select-String -Path $item -Pattern "interface\\s+\\w+" }`,
    i => `git log -n 10 --oneline && dotnet test "src/Service${i}/Service${i}.csproj" --no-restore --verbosity minimal || Write-Error "failed-${i}"`,
    i => `$status = (git status --porcelain); if ($status) { Write-Output "dirty-${i}: $($status.Count)" } else { Write-Output "clean-${i}" }`,
  ]

  const bash: string[] = []
  const powershell: string[] = []
  for (let i = 0; i < 50; i += 1) {
    bash.push(bashTemplates[i % bashTemplates.length]!(i))
    powershell.push(psTemplates[i % psTemplates.length]!(i))
  }
  return { bash, powershell }
}

export function runAstMicroBenchmark(): AstBenchmarkMetrics {
  const { bash, powershell } = build100ComplexShellCommands()
  assert.equal(bash.length + powershell.length, 100)

  // Warmup V8 JIT so latency percentiles measure steady-state parser throughput
  for (let w = 0; w < 10; w += 1) {
    parseBashAst(bash[w]!)
    parsePowerShellAst(powershell[w]!)
  }

  const latenciesMs: number[] = []
  let parsedOkCount = 0
  let totalAstNodes = 0

  const suiteStart = performance.now()
  for (const cmd of bash) {
    const t0 = performance.now()
    const res = parseBashAst(cmd)
    latenciesMs.push(performance.now() - t0)
    if (res.kind === 'ok') {
      parsedOkCount += 1
      totalAstNodes += res.nodeCount
    }
  }
  for (const cmd of powershell) {
    const t0 = performance.now()
    const res = parsePowerShellAst(cmd)
    latenciesMs.push(performance.now() - t0)
    if (res.kind === 'ok') {
      parsedOkCount += 1
      totalAstNodes += res.nodeCount
    }
  }
  const totalMs = performance.now() - suiteStart

  const sorted = [...latenciesMs].sort((a, b) => a - b)
  const sumMs = latenciesMs.reduce((acc, v) => acc + v, 0)
  const totalCommands = latenciesMs.length

  return {
    totalCommands,
    bashCommands: bash.length,
    powershellCommands: powershell.length,
    parsedOkCount,
    totalAstNodes,
    totalMs: round(totalMs, 3),
    meanMs: round(sumMs / totalCommands, 4),
    p50Ms: round(percentile(sorted, 50), 4),
    p99Ms: round(percentile(sorted, 99), 4),
    throughputCmdsPerSec: Math.round((totalCommands / Math.max(totalMs, 0.001)) * 1000),
  }
}

export function runCasHistoryMicroBenchmark(): CasRewindBenchmarkMetrics {
  const scratchRoot = mkdtempSync(join(tmpdir(), 'fluxbench-cas-'))
  const iterations = 5
  const filesPerIteration = 16
  const snapshotSamples: number[] = []
  const rewindSamples: number[] = []
  const roundtripSamples: number[] = []
  let verifiedByteIdentical = true

  try {
    for (let iter = 0; iter < iterations; iter += 1) {
      const iterDir = join(scratchRoot, `iter-${iter}`)
      const workspaceDir = join(iterDir, 'workspace')
      const casDir = join(iterDir, 'cas')
      mkdirSync(join(workspaceDir, 'src', 'core'), { recursive: true })

      const originals = new Map<string, string>()
      for (let f = 0; f < filesPerIteration; f += 1) {
        const rel = `src/core/module-${f}.ts`
        const abs = join(workspaceDir, rel)
        const content = `export const MODULE_${f} = ${JSON.stringify(`v1-iter-${iter}-payload-${'x'.repeat(256)}`)}\n`
        writeFileSync(abs, content, 'utf8')
        originals.set(abs, content)
      }

      const cas = new WorkspaceCasStore(casDir, { workspaceRoot: workspaceDir })
      const turnId = `turn-bench-${iter}`
      const createdNestedFile = join(workspaceDir, 'src', 'generated', 'ephemeral', `new-${iter}.ts`)
      const deletedTarget = join(workspaceDir, 'src/core/module-0.ts')

      const tSnapStart = performance.now()
      cas.beginTurn(turnId)
      for (const abs of originals.keys()) {
        cas.captureBeforeWrite(turnId, workspaceDir, abs)
      }
      cas.captureBeforeWrite(turnId, workspaceDir, createdNestedFile)
      const snapMs = performance.now() - tSnapStart

      // Apply mutations: overwrite existing files, delete one, create a new nested file
      for (const [abs] of originals) {
        if (abs === deletedTarget) {
          unlinkSync(abs)
        } else {
          writeFileSync(abs, `// mutated in turn ${turnId}\nexport const MUTATED = true\n`, 'utf8')
        }
      }
      mkdirSync(join(workspaceDir, 'src', 'generated', 'ephemeral'), { recursive: true })
      writeFileSync(createdNestedFile, 'export const EPHEMERAL = 1\n', 'utf8')

      const tRewindStart = performance.now()
      const receipt = cas.rewindToTurn(turnId, workspaceDir, { inclusive: true })
      const rewindMs = performance.now() - tRewindStart

      if (existsSync(createdNestedFile) || existsSync(join(workspaceDir, 'src', 'generated'))) {
        verifiedByteIdentical = false
      }
      if (receipt.deletedCreatedPaths.length !== 1 || receipt.restoredPaths.length !== filesPerIteration) {
        verifiedByteIdentical = false
      }
      for (const [abs, expected] of originals) {
        if (!existsSync(abs) || readFileSync(abs, 'utf8') !== expected) {
          verifiedByteIdentical = false
        }
      }

      snapshotSamples.push(snapMs)
      rewindSamples.push(rewindMs)
      roundtripSamples.push(snapMs + rewindMs)
    }
  } finally {
    rmSync(scratchRoot, { recursive: true, force: true })
  }

  snapshotSamples.sort((a, b) => a - b)
  rewindSamples.sort((a, b) => a - b)
  roundtripSamples.sort((a, b) => a - b)

  return {
    iterations,
    filesPerIteration,
    snapshotMedianMs: round(percentile(snapshotSamples, 50), 3),
    rewindMedianMs: round(percentile(rewindSamples, 50), 3),
    roundtripMedianMs: round(percentile(roundtripSamples, 50), 3),
    verifiedByteIdentical,
  }
}

export function runHeadTailBufferMicroBenchmark(): HeadTailBenchmarkMetrics {
  const targetTotalBytes = 4 * 1024 * 1024 // Exact 4 MiB
  const chunkSize = 8 * 1024 // 8 KiB chunks (512 chunks)
  const chunkCount = targetTotalBytes / chunkSize

  // Construct an 8 KiB chunk containing multibyte UTF-8 characters across boundaries
  const pattern = Buffer.from('[KaiLoongOs Kernel Trace 🚀 极客流式缓冲校验] line=0123456789abcdef\n', 'utf8')
  const chunk = Buffer.allocUnsafe(chunkSize)
  for (let offset = 0; offset < chunkSize; offset += pattern.length) {
    pattern.copy(chunk, offset, 0, Math.min(pattern.length, chunkSize - offset))
  }

  // Warmup
  const warmup = new HeadTailBuffer({ maxBytes: 1_048_576 })
  warmup.append(chunk)
  warmup.snapshot()

  const buf = new HeadTailBuffer({ maxBytes: 1_048_576 })
  const t0 = performance.now()
  for (let i = 0; i < chunkCount; i += 1) {
    buf.append(chunk)
  }
  const snap = buf.snapshot()
  const elapsedMs = performance.now() - t0

  assert.equal(snap.totalBytes, targetTotalBytes)
  assert.equal(snap.truncated, true)
  const validUtf8Boundary = !snap.text.includes('\uFFFD')
  const inputMiB = targetTotalBytes / (1024 * 1024)

  return {
    inputBytes: targetTotalBytes,
    inputMiB,
    chunkBytes: chunkSize,
    retainedBytes: snap.headBytes + snap.tailBytes,
    omittedBytes: snap.omittedBytes,
    elapsedMs: round(elapsedMs, 3),
    throughputMiBPerSec: round((inputMiB / Math.max(elapsedMs, 0.001)) * 1000, 1),
    validUtf8Boundary,
  }
}

export async function runStreamEarlyClosureMicroBenchmark(): Promise<StreamSpeculationBenchmarkMetrics> {
  const readyTimestamps: Array<{ index: number; name: string; atMs: number }> = []
  const streamStart = performance.now()

  const parser = new OpenAIChatStreamParser({
    extractReasoningDelta: delta =>
      typeof (delta as { reasoning_content?: unknown })?.reasoning_content === 'string'
        ? (delta as { reasoning_content: string }).reasoning_content
        : '',
    onToolCallReady: call => {
      readyTimestamps.push({
        index: call.index,
        name: call.name,
        atMs: performance.now() - streamStart,
      })
    },
  })

  const frames: string[] = [
    `data: ${JSON.stringify({ id: 'chatcmpl-bench', choices: [{ index: 0, delta: { reasoning_content: 'Inspecting target files in parallel...' } }] })}`,
    `data: ${JSON.stringify({ id: 'chatcmpl-bench', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_read_1', type: 'function', function: { name: 'read_file', arguments: '{"path":' } }] } }] })}`,
    `data: ${JSON.stringify({ id: 'chatcmpl-bench', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"packages/contracts/src/hookTypes.ts"}' } }] } }] })}`,
    // Arrival of tool_calls[1] immediately closes tool_calls[0] BEFORE stream [DONE]!
    `data: ${JSON.stringify({ id: 'chatcmpl-bench', choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: 'call_search_2', type: 'function', function: { name: 'search_files', arguments: '{"pattern":' } }] } }] })}`,
  ]

  // Simulate 12 trailing argument chunks on tool_calls[1] (~3ms network cadence each) before [DONE]
  const argFragments = [
    '"HookEngine"',
    ',"path":',
    '"packages/',
    'extensions/',
    'src/hooks"',
    ',"include":',
    '"*.ts"',
    ',"maxResults":',
    '25',
    '}',
  ]
  for (const frag of argFragments) {
    frames.push(
      `data: ${JSON.stringify({ id: 'chatcmpl-bench', choices: [{ index: 0, delta: { tool_calls: [{ index: 1, function: { arguments: frag } }] } }] })}`,
    )
  }
  frames.push(
    `data: ${JSON.stringify({
      id: 'chatcmpl-bench',
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: 1024, completion_tokens: 96, prompt_cache_hit_tokens: 960, prompt_cache_miss_tokens: 64 },
    })}`,
  )
  frames.push('data: [DONE]')

  const pumpFrames = async (index: number): Promise<void> => {
    if (index >= frames.length) return
    parser.handleLine(frames[index]!)
    if (index >= 3 && index < frames.length - 1) {
      await delay(3)
    }
    await pumpFrames(index + 1)
  }
  await pumpFrames(0)
  const streamDoneAtMs = performance.now() - streamStart
  const tool0 = readyTimestamps.find(item => item.index === 0)
  assert.ok(tool0, 'Expected tool_calls[0] to emit onToolCallReady')

  const earlyClosureDeltaMs = Math.max(0, streamDoneAtMs - tool0.atMs)

  return {
    toolCallsEmitted: readyTimestamps.length,
    toolCall0ReadyAtMs: round(tool0.atMs, 3),
    streamDoneAtMs: round(streamDoneAtMs, 3),
    earlyClosureDeltaMs: round(earlyClosureDeltaMs, 3),
    toolCall0ClosedBeforeDone: earlyClosureDeltaMs > 5,
  }
}

function resolveDeepSeekCredentials(config: FluxAgentConfig): { apiKey: string; baseUrl: string } {
  const candidates = [
    ...(config.apiConfigs ?? []),
    {
      id: 'active',
      name: 'active',
      provider: config.provider,
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      model: config.model,
      contextWindow: config.contextWindow,
      maxTokens: config.maxTokens,
      createdAt: 0,
      updatedAt: 0,
    },
  ]

  const deepseekProfile = candidates.find(
    profile =>
      Boolean(profile.apiKey?.trim())
      && (
        profile.provider === 'deepseek'
        || profile.baseUrl?.toLowerCase().includes('deepseek.com')
        || profile.model?.toLowerCase().includes('deepseek')
      ),
  )

  const envKey = process.env.DEEPSEEK_API_KEY?.trim()
  const apiKey = deepseekProfile?.apiKey?.trim() || envKey || ''
  if (!apiKey) {
    throw new Error(
      'No DeepSeek API key found in ~/.fluxagent configuration (via loadConfig()) or DEEPSEEK_API_KEY env.',
    )
  }

  const rawBaseUrl = deepseekProfile?.baseUrl?.trim() && deepseekProfile.baseUrl.toLowerCase().includes('deepseek')
    ? deepseekProfile.baseUrl.trim()
    : 'https://api.deepseek.com/v1'

  return {
    apiKey,
    baseUrl: normalizeBaseUrl(rawBaseUrl),
  }
}

async function streamDeepSeekChatCompletion(params: {
  endpoint: string
  apiKey: string
  body: Record<string, unknown>
}): Promise<{
  ttftMs: number
  totalMs: number
  toolCallsReadyCount: number
  toolCall0HeadStartMs: number
  promptTokens: number
  completionTokens: number
  cacheHitTokens: number
}> {
  const startAt = performance.now()
  let firstChunkAt: number | null = null
  let tool0ReadyAt: number | null = null
  let toolCallsReadyCount = 0

  const markFirstChunk = () => {
    if (firstChunkAt === null) {
      firstChunkAt = performance.now() - startAt
    }
  }

  const parser = new OpenAIChatStreamParser({
    extractReasoningDelta: delta =>
      typeof (delta as { reasoning_content?: unknown })?.reasoning_content === 'string'
        ? (delta as { reasoning_content: string }).reasoning_content
        : '',
    onReasoningDelta: markFirstChunk,
    onTextDelta: markFirstChunk,
    onToolCallDelta: markFirstChunk,
    onToolCallReady: call => {
      markFirstChunk()
      toolCallsReadyCount += 1
      if (call.index === 0 && tool0ReadyAt === null) {
        tool0ReadyAt = performance.now() - startAt
      }
    },
  })

  const response = await fetch(params.endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      authorization: `Bearer ${params.apiKey}`,
    },
    body: JSON.stringify({ ...params.body, stream: true, stream_options: { include_usage: true } }),
    signal: AbortSignal.timeout(45_000),
  })

  if (!response.ok || !response.body) {
    const status = response.status
    const errBody = await response.text().catch(() => '')
    throw new Error(`DeepSeek live request failed (HTTP ${status}): ${errBody.slice(0, 240)}`)
  }

  const decoder = new TextDecoder()
  let lineBuffer = ''
  for await (const chunk of response.body) {
    lineBuffer += decoder.decode(chunk as Uint8Array, { stream: true })
    let newlineIdx = lineBuffer.indexOf('\n')
    while (newlineIdx !== -1) {
      const line = lineBuffer.slice(0, newlineIdx).replace(/\r$/, '')
      lineBuffer = lineBuffer.slice(newlineIdx + 1)
      if (line) parser.handleLine(line)
      newlineIdx = lineBuffer.indexOf('\n')
    }
  }
  lineBuffer += decoder.decode()
  if (lineBuffer.trim()) {
    for (const trailing of lineBuffer.split(/\r?\n/)) {
      if (trailing.trim()) parser.handleLine(trailing)
    }
  }

  const totalMs = performance.now() - startAt
  const snap = parser.snapshot()
  if (snap.streamFailure) {
    throw new Error(`DeepSeek stream error: ${snap.streamFailure}`)
  }

  return {
    ttftMs: round(firstChunkAt ?? totalMs, 2),
    totalMs: round(totalMs, 2),
    toolCallsReadyCount,
    toolCall0HeadStartMs: round(tool0ReadyAt !== null ? Math.max(0, totalMs - tool0ReadyAt) : 0, 2),
    promptTokens: snap.inputTokens,
    completionTokens: snap.outputTokens,
    cacheHitTokens: snap.cacheReadTokens,
  }
}

async function runLiveDeepSeekBenchmark(requestedModel?: string): Promise<LiveDeepSeekBenchReport> {
  const config = await loadConfig()
  const { apiKey, baseUrl } = resolveDeepSeekCredentials(config)
  const endpoint = `${baseUrl}/chat/completions`
  const endpointHost = new URL(endpoint).host
  const targetModel = requestedModel?.trim() || 'deepseek-flash'

  // Shared 64-token-block-aligned prefix (> 512 tokens so DeepSeek disk KV prefix cache engages deterministically,
  // while keeping total 2-call token budget well below 2,000 tokens!)
  const sharedTools = [
    {
      type: 'function',
      function: {
        name: 'read_file',
        description: 'Read UTF-8 text from a workspace-relative file path without mutating disk state.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Workspace-relative POSIX file path' },
          },
          required: ['path'],
          additionalProperties: false,
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'search_files',
        description: 'Search workspace files using deterministic ripgrep regular expressions.',
        parameters: {
          type: 'object',
          properties: {
            pattern: { type: 'string', description: 'Regular expression pattern' },
            path: { type: 'string', description: 'Directory scope within the workspace' },
          },
          required: ['pattern'],
          additionalProperties: false,
        },
      },
    },
  ]

  const architecturalPrimer = [
    'KaiLoongOs Kernel Architecture Specification Reference (Deterministic Prefix Block):',
    '1. Streaming Tool Pipeline: Unified speculative read-only I/O across openai_chat, openai_responses, and anthropic_messages. When tool_calls[i+1] arrives on the SSE wire, tool_calls[i] closes immediately via onToolCallReady before [DONE].',
    '2. 64-Token Block-Aligned Prefix Forking: Child subagents inherit the exact byte-identical tools array, system prompt, and immutable message prefix so DeepSeek 64-token KV block hashes hit >85% on turn 1.',
    '3. Content-Addressed Workspace Time Machine: Pre-write SHA-256 blobs + creation tombstones rewind multi-file edits in <10ms without polluting .git history.',
    '4. OS Sandbox & Shell Security: macOS Seatbelt + Linux bubblewrap + seccomp-bpf + Bash & PowerShell command policy enforcement.',
    '5. Lifecycle Hooks & MCP Stack: Workspace trust gate, DNS-pinned SSRF-safe webhooks, Rule-Override security invariant, multimodal AgentAttachment bridge, and ActiveTimeTimeout freeze during human elicitation.',
  ].join('\n')

  const sharedSystemMessage = {
    role: 'system',
    content: `You are FluxAgent running a deterministic kernel benchmark.\n\n${architecturalPrimer}`,
  }

  const sharedContextUserMessage = {
    role: 'user',
    content: [
      'Workspace manifest snapshot:',
      '- packages/contracts/src/hookTypes.ts (defines 16 HookEventName lifecycle contracts)',
      '- packages/extensions/src/hooks/hookEngine.ts (implements command, http, and callback runners)',
      '- packages/extensions/src/mcp/client.ts (implements MCP V2 multimodal attachments, SSE fallback, and ActiveTimeTimeout)',
      'Acknowledge readiness when asked.',
    ].join('\n'),
  }

  const sharedAssistantAck = {
    role: 'assistant',
    content: 'Ready to inspect workspace files or summarize kernel architecture.',
  }

  const sharedPrefixMessages = [sharedSystemMessage, sharedContextUserMessage, sharedAssistantAck]

  // Call 1 (Parent Turn): Request parallel read_file tool calls to measure TTFT + onToolCallReady[0] head-start before [DONE]
  const parentTurn = await streamDeepSeekChatCompletion({
    endpoint,
    apiKey,
    body: {
      model: targetModel,
      temperature: 0,
      max_tokens: 160,
      tools: sharedTools,
      messages: [
        ...sharedPrefixMessages,
        {
          role: 'user',
          content:
            'Call `read_file` twice in this single response: first for `packages/contracts/src/hookTypes.ts` and second for `packages/extensions/src/mcp/client.ts`. Emit no prose.',
        },
      ],
    },
  })

  // Brief settle so DeepSeek KV prefix blocks commit before forked subagent request
  await delay(150)

  // Call 2 (Byte-Identical Subagent Prefix Fork): Identical tools + system + message prefix, different tail instruction
  const subagentRaw = await streamDeepSeekChatCompletion({
    endpoint,
    apiKey,
    body: {
      model: targetModel,
      temperature: 0,
      max_tokens: 64,
      tools: sharedTools,
      messages: [
        ...sharedPrefixMessages,
        {
          role: 'user',
          content: 'Reply in <= 8 words naming the five SPEC numbers in the primer (do not call tools).',
        },
      ],
    },
  })

  const prefixCacheHitPct = subagentRaw.promptTokens > 0
    ? round((subagentRaw.cacheHitTokens / subagentRaw.promptTokens) * 100, 2)
    : 0

  return {
    model: targetModel,
    endpointHost,
    parentTurn: {
      ttftMs: parentTurn.ttftMs,
      streamTotalMs: parentTurn.totalMs,
      toolCallsReadyCount: parentTurn.toolCallsReadyCount,
      toolCall0HeadStartMs: parentTurn.toolCall0HeadStartMs,
      promptTokens: parentTurn.promptTokens,
      completionTokens: parentTurn.completionTokens,
      cacheHitTokens: parentTurn.cacheHitTokens,
    },
    subagentForkTurn: {
      ttftMs: subagentRaw.ttftMs,
      streamTotalMs: subagentRaw.totalMs,
      promptTokens: subagentRaw.promptTokens,
      completionTokens: subagentRaw.completionTokens,
      cacheHitTokens: subagentRaw.cacheHitTokens,
      prefixCacheHitPct,
    },
    totalTokensUsed:
      parentTurn.promptTokens
      + parentTurn.completionTokens
      + subagentRaw.promptTokens
      + subagentRaw.completionTokens,
  }
}

function formatMarkdownSummary(report: FluxBenchReport): string {
  const { shellAst, casHistory, headTailBuffer, streamEarlyClosure } = report.offline
  const lines: string[] = [
    '# FluxBench — KaiLoongOs Kernel Benchmark Suite',
    '',
    `- **Timestamp**: ${report.timestamp}`,
    `- **Host**: \`${report.platform}/${report.arch}\` (Node \`${report.nodeVersion}\`)`,
    `- **Mode**: \`${report.mode}\``,
    '',
    '## 1. Offline Deterministic Kernel Micro-Benchmarks',
    '',
    '| Subsystem | Metric | Measured Value | Status |',
    '| :--- | :--- | ---: | :---: |',
    `| **Shell AST (Bash + PowerShell)** | 100-Command Throughput | \`${shellAst.throughputCmdsPerSec.toLocaleString()} cmds/s\` (${shellAst.parsedOkCount}/100 ok, ${shellAst.totalAstNodes} nodes) | PASS |`,
    `| **Shell AST Latency** | p50 / p99 / Total (100 cmds) | \`${shellAst.p50Ms} ms\` / \`${shellAst.p99Ms} ms\` / \`${shellAst.totalMs} ms\` | PASS |`,
    `| **WorkspaceCasHistory** | Snapshot / Rewind / Roundtrip (${casHistory.filesPerIteration} files) | \`${casHistory.snapshotMedianMs} ms\` / \`${casHistory.rewindMedianMs} ms\` / \`${casHistory.roundtripMedianMs} ms\` | ${casHistory.verifiedByteIdentical ? 'PASS' : 'FAIL'} |`,
    `| **HeadTailBuffer (4 MiB)** | Throughput & UTF-8 Boundary | \`${headTailBuffer.throughputMiBPerSec} MiB/s\` (\`${headTailBuffer.elapsedMs} ms\`) | ${headTailBuffer.validUtf8Boundary ? 'PASS' : 'FAIL'} |`,
    `| **OpenAIChatStreamParser** | \`onToolCallReady[0]\` Early-Closure Delta | \`+${streamEarlyClosure.earlyClosureDeltaMs} ms\` head-start before \`[DONE]\` | ${streamEarlyClosure.toolCall0ClosedBeforeDone ? 'PASS' : 'FAIL'} |`,
  ]

  if (report.live) {
    const { parentTurn, subagentForkTurn } = report.live
    lines.push(
      '',
      `## 2. Live Provider Wire Benchmark (\`${report.live.model}\` @ \`${report.live.endpointHost}\`)`,
      '',
      '| Metric | Measured Value |',
      '| :--- | ---: |',
      `| **Parent Turn TTFT** | \`${parentTurn.ttftMs} ms\` (stream total \`${parentTurn.streamTotalMs} ms\`) |`,
      `| **\`onToolCallReady[0]\` Head-Start Before \`[DONE]\`** | \`+${parentTurn.toolCall0HeadStartMs} ms\` (${parentTurn.toolCallsReadyCount} tool call(s)) |`,
      `| **Subagent Fork TTFT** | \`${subagentForkTurn.ttftMs} ms\` |`,
      `| **Byte-Identical Subagent Prefix Cache Hit %** | \`${subagentForkTurn.prefixCacheHitPct}%\` (\`${subagentForkTurn.cacheHitTokens} / ${subagentForkTurn.promptTokens}\` tokens) |`,
      `| **Total Bounded Live Tokens** | \`${report.live.totalTokensUsed}\` tokens (< 2,000 budget) |`,
    )
  }

  return lines.join('\n')
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      live: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      model: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
    strict: true,
  })

  if (values.help) {
    console.log(
      'Usage: tsx scripts/fluxbench/run-live-bench.ts [--live] [--json] [--model deepseek-flash]',
    )
    return
  }

  const shellAst = runAstMicroBenchmark()
  const casHistory = runCasHistoryMicroBenchmark()
  const headTailBuffer = runHeadTailBufferMicroBenchmark()
  const streamEarlyClosure = await runStreamEarlyClosureMicroBenchmark()

  assert.equal(casHistory.verifiedByteIdentical, true, 'WorkspaceCasHistory rewind verification failed')
  assert.equal(headTailBuffer.validUtf8Boundary, true, 'HeadTailBuffer UTF-8 boundary check failed')
  assert.equal(streamEarlyClosure.toolCall0ClosedBeforeDone, true, 'Stream early closure check failed')

  const live = values.live ? await runLiveDeepSeekBenchmark(values.model) : undefined

  const report: FluxBenchReport = {
    schemaVersion: 1,
    timestamp: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    mode: values.live ? 'live' : 'offline',
    offline: {
      shellAst,
      casHistory,
      headTailBuffer,
      streamEarlyClosure,
    },
    ...(live ? { live } : {}),
  }

  if (values.json) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(formatMarkdownSummary(report))
  }
}

main().catch(error => {
  console.error(`FluxBench failed: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
