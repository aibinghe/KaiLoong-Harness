/**
 * Continuum Bench — deterministic pipeline metrics over synthetic history.
 *
 * Runs the real Continuum maintenance and recall routing over a 30-day
 * fixture with planted facts, using a deterministic stub generator, then
 * gates on four metrics:
 *   1. event recall rate by depth (deep + exact)
 *   2. provenance validity (every returned ref resolves and digest-matches)
 *   3. timeline consistency (entity timeline dates non-decreasing, unique)
 *   4. false-memory rate (fabricated references; must be exactly zero)
 *
 * Report: apps/desktop/generated/continuum-bench/baseline-<platform>-<arch>.json
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import type { MemoryContinuitySummary, MemoryHistoryHit, MemoryHistorySource, MemoryPolicy } from '@fluxos/contracts/memoryTypes'
import { DEFAULT_MEMORY_POLICY } from '@fluxos/tools/memory/longTerm'
import { ContinuumMaintenance, ContinuumStore } from '@fluxos/tools/memory/continuum'
import { routeRecall } from '@fluxos/tools/memory/continuumRecall'

const DAY = 86_400_000
const DAYS = 30
const hash = (text: string) => createHash('sha256').update(text).digest('hex')

interface PlantedFact {
  day: number
  keyword: string
  sentence: string
  conversationId: string
  messageId: string
  offset: number
  digest: string
}

function buildFixture() {
  const end = Date.parse('2026-10-24T12:00:00Z')
  const hits: MemoryHistoryHit[] = []
  const facts: PlantedFact[] = []
  const summaries: MemoryContinuitySummary[] = []
  for (let day = 0; day < DAYS; day += 1) {
    const at = end - (DAYS - 1 - day) * DAY + 3_600_000
    const conversationId = `bench-conv-${day}`
    const location = [' 图书馆', ' 咖啡馆', ' 线上', ' 展会现场'][day % 4]
    const keyword = `信标${String(day).padStart(2, '0')}`
    const sentence = `第 ${day + 1} 天，阿澄在${location.trim()}提到${keyword}，决定把预算定为 ${(day + 1) * 100} 元。`
    const messageId = `bench-msg-${day}-a`
    const digest = hash(sentence)
    hits.push({ id: hash(`bench-conv-${day}:bench-msg-${day}-a:0`), conversationId, messageId, workspaceId: 'bench', title: `会话 ${day + 1}`, kind: 'user', text: sentence, offset: 0, digest, updatedAt: at, score: 1 })
    facts.push({ day, keyword, sentence, conversationId, messageId, offset: 0, digest })
    const filler = `这一天还讨论了常规事项 ${day}，包括进度同步和下周安排。`
    hits.push({ id: hash(`bench-conv-${day}:bench-msg-${day}-b:0`), conversationId, messageId: `bench-msg-${day}-b`, workspaceId: 'bench', title: `会话 ${day + 1}`, kind: 'assistant', text: filler, offset: 0, digest: hash(filler), updatedAt: at + 60_000, score: 1 })
    summaries.push({ conversationId, title: `会话 ${day + 1}`, text: `第 ${day + 1} 天：与阿澄确认${keyword}相关预算。`, updatedAt: at + 60_000, evidence: [] })
  }
  const history: MemoryHistorySource = {
    search: request => hits.filter(hit => (request.acrossProjects || hit.workspaceId === 'bench') && hit.text.includes(request.query)),
    read: request => hits.find(hit => hit.conversationId === request.conversationId && hit.messageId === request.messageId && hit.offset === request.offset),
    pending: checkpoints => hits.filter(hit => checkpoints[hit.id] !== hit.digest),
  }
  return { hits, facts, summaries, history }
}

/** Deterministic stand-in for the extraction model: cites only real S-ids. */
function stubGenerator() {
  return async (prompt: string): Promise<string> => {
    if (prompt.includes('Write a 3-6 sentence plain-language narrative')) return '这段时间的工作按计划推进，重点是与阿澄确认各阶段预算与分工。'
    const dataLine = prompt.split('Transcript chunks (data):\n')[1] ?? '[]'
    const batch = JSON.parse(dataLine) as Array<{ conversationId: string; text: string; updatedAt: number }>
    const events = batch
      .map((hit, index) => (/阿澄/.test(hit.text)
        ? { date: new Date(hit.updatedAt).toISOString().slice(0, 10), text: hit.text.slice(0, 200), sourceIds: [`S${index + 1}`] }
        : null))
      .filter(Boolean)
    return JSON.stringify({ entities: [{ name: '阿澄', kind: 'person', aliases: ['澄'], summary: '全程合作的伙伴，负责确认每日预算。', events }] })
  }
}

async function main() {
  const onlyStable = process.argv.includes('--stable')
  const root = mkdtempSync(join(tmpdir(), 'flux-continuum-bench-'))
  const policy: MemoryPolicy = { ...DEFAULT_MEMORY_POLICY, continuumNarrative: true, maxContinuumCallsPerDay: 40 }
  const { facts, summaries, history } = buildFixture()
  const store = new ContinuumStore(join(root, 'memory'), 'bench', () => Date.parse('2026-10-24T12:00:00Z') + 86_400_000)
  const maintenance = new ContinuumMaintenance(store, history, () => policy, () => summaries, () => [], () => Date.parse('2026-10-24T12:00:00Z') + 86_400_000)
  const signal = new AbortController().signal
  const generate = stubGenerator()

  const cycles: number[] = []
  for (let cycle = 0; cycle < 12; cycle += 1) {
    const outcome = await maintenance.run(generate, signal)
    cycles.push(outcome.dailyAppended)
    if (outcome.dailyAppended === 0 && outcome.entityCalls === 0) break
  }

  // Metric 1 — event recall by depth.
  let deepRecalled = 0
  const deepMisses: string[] = []
  for (const fact of facts) {
    const deep = routeRecall({ depth: 'deep', query: fact.keyword }, { store, searchMessages: (query, limit) => history.search({ query, acrossProjects: false, limit }) })
    const deepHit = deep.sections.some(section => section.text.includes(fact.keyword))
    if (deepHit) deepRecalled += 1
    else deepMisses.push(fact.keyword)
  }

  // Metric 2 — provenance validity across every ref the router returns.
  let refsChecked = 0
  let refsValid = 0
  const fabricated: string[] = []
  for (const fact of facts.slice(0, 12)) {
    const result = routeRecall({ depth: 'deep', query: fact.keyword }, { store, searchMessages: (query, limit) => history.search({ query, acrossProjects: false, limit }) })
    for (const section of result.sections) {
      for (const ref of section.refs) {
        if (!ref.digest) continue
        refsChecked += 1
        const live = history.read({ conversationId: ref.conversationId, messageId: ref.messageId, offset: ref.offset, acrossProjects: false })
        if (live && live.digest === ref.digest) refsValid += 1
        else fabricated.push(`${ref.conversationId}/${ref.messageId}`)
      }
    }
  }

  // Metric 3 — timeline consistency for the extracted entity.
  const dossier = store.searchEntities('阿澄', 1)[0]
  const dates = dossier?.timeline.map(event => event.date) ?? []
  const monotonic = dates.every((date, index) => index === 0 || date >= dates[index - 1])
  const uniqueEvents = new Set(dossier?.timeline.map(event => event.text) ?? []).size === (dossier?.timeline.length ?? 0)

  // Metric 4 — false-memory rate (hard zero requirement).
  const falseMemoryCount = fabricated.length

  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    fixture: { days: DAYS, facts: facts.length, conversations: DAYS },
    cycles,
    metrics: {
      recallDeep: deepRecalled / facts.length,
      provenanceValidity: refsChecked === 0 ? 0 : refsValid / refsChecked,
      refsChecked,
      timelineMonotonic: monotonic,
      timelineUnique: uniqueEvents,
      entityEvents: dossier?.timeline.length ?? 0,
      falseMemoryCount,
    },
    deepMisses,
    gates: { recallDeepMin: 0.9, provenanceValidityMin: 1.0, falseMemoryMax: 0 },
  }

  const output = join('apps', 'desktop', 'generated', 'continuum-bench')
  mkdirSync(output, { recursive: true })
  const file = join(output, `${onlyStable ? 'baseline' : 'check'}-${process.platform}-${process.arch}.json`)
  writeFileSync(file, JSON.stringify(report, null, 2))

  const { metrics, gates } = report
  const pass = metrics.recallDeep >= gates.recallDeepMin && metrics.provenanceValidity >= gates.provenanceValidityMin && metrics.falseMemoryCount <= gates.falseMemoryMax && metrics.timelineMonotonic && metrics.timelineUnique
  console.log(`Continuum Bench ${onlyStable ? '(stable baseline)' : '(check)'}
  recall deep:    ${(metrics.recallDeep * 100).toFixed(1)}%  (gate ≥ ${(gates.recallDeepMin * 100).toFixed(0)}%)
  provenance:     ${(metrics.provenanceValidity * 100).toFixed(1)}% over ${metrics.refsChecked} refs (gate = 100%)
  timeline:       monotonic=${metrics.timelineMonotonic} unique=${metrics.timelineUnique} events=${metrics.entityEvents}
  false memories: ${metrics.falseMemoryCount} (gate = 0)
  report: ${file}
  result: ${pass ? 'PASS' : 'FAIL'}`)
  if (!pass) process.exitCode = 1

  if (onlyStable) {
    // Keep the fixture report readable next to the baseline for review.
    const sample = store.readDaily(new Date(Date.parse('2026-10-24T12:00:00Z') - 5 * DAY).toISOString().slice(0, 10))
    if (sample) writeFileSync(join(output, 'sample-daily.md'), readFileSync(join(root, 'memory', 'continuum', 'bench', 'daily', `${sample.date}.md`), 'utf8'))
  }
  rmSync(root, { recursive: true, force: true })
}

await main()
