import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { expect, it } from 'vitest'
import { ConversationRepositoryV2 } from '@kailoongos/conversations/conversations/conversationRepositoryV2'

it('exports persisted metrics without content and rejects corrupt journals or overwriting results', () => {
  const root = mkdtempSync(join(tmpdir(), 'fluxagent-metrics-export-'))
  try {
    const repository = new ConversationRepositoryV2(root)
    const common = { profileId: 'profile', conversationId: 'conversation', workspaceId: 'workspace', source: 'agent' as const, provenance: 'live' as const }
    repository.append([
      { ...common, eventId: 'created', type: 'conversation.created', at: 1, payload: { record: {
        schemaVersion: 2, id: 'conversation', profileId: 'profile', workspaceId: 'workspace', title: 'SECRET TITLE', titleSource: 'custom',
        mode: 'vibe', provider: 'test', model: 'fixed', status: 'idle', createdAt: 1, updatedAt: 1, lastEventSeq: 0, turnCount: 0, runCount: 0, tags: [],
      } } },
      { ...common, runId: 'run', eventId: 'start', type: 'run.started', at: 10, payload: { run: {
        id: 'run', conversationId: 'conversation', workspaceId: 'workspace', objective: 'SECRET PROMPT', status: 'running', startedAt: 10, updatedAt: 10,
      } } },
      { ...common, runId: 'run', eventId: 'request', type: 'model.request_updated', at: 110, payload: { request: {
        id: 'attempt', requestId: 'request', runId: 'run', purpose: 'turn', status: 'completed', startedAt: 20, updatedAt: 110, durationMs: 90,
        outputTiming: { firstOutputChunkMs: 15, firstAnswerChunkMs: 15 }, requestSettings: { reasoningEffort: 'high', maxOutputTokens: 100 },
        usage: { source: 'provider', input: 50, output: 5 }, usageFinal: true,
      } } },
      { ...common, runId: 'run', eventId: 'end', type: 'run.completed', at: 120, payload: { status: 'completed', completedAt: 120 } },
    ])
    const journal = join(root, 'events', 'conversation.jsonl')
    const original = readFileSync(journal, 'utf8')
    const output = join(root, 'report.json')
    const invoke = (source = journal) => spawnSync(process.execPath, ['--import', 'tsx', resolve('scripts/export-agent-metrics.ts'), '--journal', source, '--output', output], {
      encoding: 'utf8', env: { ...process.env, TSX_TSCONFIG_PATH: resolve('tsconfig.open-source.json') }, timeout: 10000,
    })
    const result = invoke()
    expect(result.status, result.stderr).toBe(0)
    const report = JSON.parse(readFileSync(output, 'utf8'))
    expect(report.runs[0]).toMatchObject({ wallDurationMs: 110, firstAnswerChunkMs: 25, model: { attempts: 1, totals: { input: 50, output: 5 } } })
    expect(JSON.stringify(report)).not.toContain('SECRET')
    expect(readFileSync(journal, 'utf8')).toBe(original)
    const before = readFileSync(output, 'utf8')
    expect(invoke().status).not.toBe(0)
    expect(readFileSync(output, 'utf8')).toBe(before)
    const broken = join(root, 'broken.jsonl')
    writeFileSync(broken, original + '{bad json}\n')
    const corrupt = invoke(broken)
    expect(corrupt.status).not.toBe(0)
    expect(corrupt.stderr).toContain('Invalid journal entry')
  } finally { rmSync(root, { recursive: true, force: true }) }
}, 15000)
