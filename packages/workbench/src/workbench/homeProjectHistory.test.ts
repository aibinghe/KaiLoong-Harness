import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { FluxAgentConfig } from '@kailoongos/models/config'
import { WorkbenchRuntime } from './workbenchRuntime'

it('retrieves only current-project task history without switching the active task or draft', async () => {
  const root = mkdtempSync(join(tmpdir(), 'project-history-'))
  const previous = process.env.FLUXAGENT_CONVERSATIONS_DIR
  const store = join(root, 'conversations'); mkdirSync(store)
  process.env.FLUXAGENT_CONVERSATIONS_DIR = store
  const workspacePath = join(root, 'project-a'); mkdirSync(workspacePath)
  for (const [id, path] of [['same', workspacePath], ['other', join(root, 'project-b')]]) {
    const conversation = { id, title: id, workspacePath: path, createdAt: 1, updatedAt: 2, mode: 'vibe', model: 'test', provider: 'custom', turnCount: 2,
      turns: [{ id: 'u', role: 'user', content: id + '-request', timestamp: 1 }, { id: 'a', role: 'assistant', content: id + '-result', timestamp: 2 }] }
    writeFileSync(join(store, id + '.jsonl'), JSON.stringify({ version: 1, type: 'snapshot', timestamp: 2, conversation }) + '\n')
  }
  const config = { provider: 'custom', apiKey: '', baseUrl: '', model: '', contextWindow: 200_000, maxTokens: 4000, approvalPolicy: 'ask', capabilityProfile: 'workspace-write', gitEnabled: false, apiConfigs: [] } as FluxAgentConfig
  const runtime = new WorkbenchRuntime({ workspacePath, config })
  try {
    await runtime.initializePlatform()
    const before = runtime.getSnapshot()
    const history = await runtime.readProjectTaskHistory()
    expect(history.map(item => item.id)).toEqual(['same'])
    expect(history[0].turns.map(turn => turn.content)).toEqual(['same-request', 'same-result'])
    const after = runtime.getSnapshot()
    expect(after.conversation).toEqual(before.conversation)
    expect(after.draft).toEqual(before.draft)
  } finally {
    await runtime.destroy()
    if (previous === undefined) delete process.env.FLUXAGENT_CONVERSATIONS_DIR
    else process.env.FLUXAGENT_CONVERSATIONS_DIR = previous
    rmSync(root, { recursive: true, force: true })
  }
})

it('reads persisted profile V2 history and keeps other profiles isolated', async () => {
  const { createProfileStorageLayout, ensureProfileStorageLayout } = await import('@kailoongos/profiles/profileStorageLayout')
  const root = mkdtempSync(join(tmpdir(), 'home-history-v2-'))
  const workspacePath = join(root, 'workspace'); mkdirSync(workspacePath)
  const layout = createProfileStorageLayout(join(root, 'data'), join(root, 'device'), 'profile-a')
  const otherLayout = createProfileStorageLayout(join(root, 'data'), join(root, 'device'), 'profile-b')
  ensureProfileStorageLayout(layout); ensureProfileStorageLayout(otherLayout)
  const config = { provider: 'custom', apiKey: '', baseUrl: '', model: '', contextWindow: 200_000, maxTokens: 4000,
    approvalPolicy: 'ask', capabilityProfile: 'workspace-write', gitEnabled: false, apiConfigs: [] } as FluxAgentConfig
  const seed = new WorkbenchRuntime({ workspacePath, config, profileStorage: layout })
  const turn = { id: 'home-history-user', role: 'user' as const, content: 'Continue the template component', timestamp: Date.now() }
  seed.runtime.engine.restoreFromTurns([turn], { emitRunState: false, emitRuntimeEvents: false })
  seed.conversations.recordEvent({ type: 'turn:start', turn })
  await seed.destroy()
  const reopened = new WorkbenchRuntime({ workspacePath, config, profileStorage: layout })
  const other = new WorkbenchRuntime({ workspacePath, config, profileStorage: otherLayout })
  try {
    await reopened.initializePlatform(); await other.initializePlatform()
    const history = await reopened.readProjectTaskHistory()
    expect(history.flatMap(item => item.turns).map(turn => turn.content)).toContain('Continue the template component')
    expect(await other.readProjectTaskHistory()).toEqual([])
  } finally { await reopened.destroy(); await other.destroy(); rmSync(root, { recursive: true, force: true }) }
})
