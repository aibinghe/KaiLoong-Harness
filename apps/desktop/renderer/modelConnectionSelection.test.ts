import { describe, expect, it } from 'vitest'
import type { WorkbenchSettingsSnapshot } from '@fluxagent/workbench'
import { createSettingsUpdate } from './desktopSettingsUpdate'
import { connectionModelChoices, modelForConnection, selectConnectionModel } from './modelConnectionSelection'

function settings(): WorkbenchSettingsSnapshot {
  return {
    schemaVersion: 1, activeApiConfigId: 'fluxagent-managed', approvalPolicy: 'ask', capabilityProfile: 'workspace-write', gitEnabled: true,
    apiProfiles: [
      { id: 'fluxagent-managed', name: 'FluxAgent', provider: 'openai', baseUrl: '', model: 'shared-model', contextWindow: 128000, maxTokens: 8192, hasApiKey: false },
      { id: 'custom-first', name: 'My gateway', provider: 'custom', baseUrl: 'https://gateway.test/v1', model: 'shared-model', contextWindow: 64000, maxTokens: 4096, modelCapabilities: { tools: true }, reasoning: { enabled: true, effort: 'high' }, hasApiKey: true },
      { id: 'custom-second', name: 'Another gateway', provider: 'openai', baseUrl: 'https://other.test/v1', model: 'shared-model', contextWindow: 32000, maxTokens: 2048, hasApiKey: true },
    ],
    models: [
      { id: 'shared-model', model: 'shared-model', name: 'Managed model', provider: 'openai', contextWindow: 128000, maxTokens: 8192, reasoningCapabilities: null },
      { id: 'fast-model', model: 'fast-model', name: 'Fast model', provider: 'openai', contextWindow: 48000, maxTokens: 3072, reasoningCapabilities: null, capabilities: { tools: true, vision: false } },
    ],
    modelDiscovery: { source: 'network', stale: false, fetchedAt: 1 }, profile: {} as WorkbenchSettingsSnapshot['profile'], skills: [], mcpServers: [], plugins: {} as WorkbenchSettingsSnapshot['plugins'],
  }
}

describe('connection model selection', () => {
  it('keeps the same model ID distinct across managed and custom connections', () => {
    const snapshot = settings()
    const choices = connectionModelChoices(snapshot)
    expect(choices.map(choice => [choice.apiConfigId, choice.model])).toEqual([
      ['fluxagent-managed', 'shared-model'], ['fluxagent-managed', 'fast-model'],
      ['custom-first', 'shared-model'], ['custom-second', 'shared-model'],
    ])
    const draft = createSettingsUpdate(snapshot)
    expect(selectConnectionModel(draft, choices[2])).toBe(true)
    expect(draft.activeApiConfigId).toBe('custom-first')
    expect(draft.apiProfiles[1]).toMatchObject({ model: 'shared-model', contextWindow: 64000, maxTokens: 4096, reasoning: { enabled: true, effort: 'high' }, modelCapabilities: { tools: true }, apiKey: '' })
    expect(draft.apiProfiles[0].model).toBe('shared-model')
  })

  it('only applies model metadata from discovery for its owning connection', () => {
    const snapshot = settings()
    expect(modelForConnection(snapshot, 'custom-first', 'shared-model')).toBeUndefined()
    expect(modelForConnection(snapshot, 'fluxagent-managed', 'shared-model')?.name).toBe('Managed model')
    const draft = createSettingsUpdate(snapshot)
    const fast = connectionModelChoices(snapshot).find(choice => choice.model === 'fast-model')!
    expect(selectConnectionModel(draft, fast)).toBe(true)
    expect(draft.apiProfiles[0]).toMatchObject({ model: 'fast-model', contextWindow: 48000, maxTokens: 3072, modelCapabilities: { tools: true, vision: false } })
    expect(draft.apiProfiles[1].contextWindow).toBe(64000)
  })

  it('retains connection switching when active model discovery fails', () => {
    const snapshot = settings()
    snapshot.models = []
    snapshot.modelDiscovery = { source: 'cache', stale: true, fetchedAt: 1, error: 'offline' }
    const choices = connectionModelChoices(snapshot)
    expect(choices).toHaveLength(3)
    const draft = createSettingsUpdate(snapshot)
    expect(selectConnectionModel(draft, choices[0])).toBe(false)
    expect(selectConnectionModel(draft, choices[2])).toBe(true)
    expect(draft.activeApiConfigId).toBe('custom-second')
  })

  it('returns from a custom connection without copying its discovered metadata to managed models', () => {
    const snapshot = settings()
    snapshot.activeApiConfigId = 'custom-first'
    snapshot.models = [{ ...snapshot.models[0], name: 'Custom model', contextWindow: 64000, maxTokens: 4096 }]
    const choices = connectionModelChoices(snapshot)
    expect(choices.find(choice => choice.apiConfigId === 'fluxagent-managed')?.option).toBeUndefined()
    expect(choices.find(choice => choice.apiConfigId === 'custom-first')?.option?.name).toBe('Custom model')
    const draft = createSettingsUpdate(snapshot)
    expect(selectConnectionModel(draft, choices[0])).toBe(true)
    expect(draft.activeApiConfigId).toBe('fluxagent-managed')
    expect(draft.apiProfiles[0]).toMatchObject({ contextWindow: 128000, maxTokens: 8192 })
  })

  it('does not accept choices for a connection that was deleted', () => {
    const snapshot = settings()
    const choice = connectionModelChoices(snapshot).find(item => item.apiConfigId === 'custom-first')!
    const draft = createSettingsUpdate(snapshot)
    draft.apiProfiles = draft.apiProfiles.filter(profile => profile.id !== choice.apiConfigId)
    expect(selectConnectionModel(draft, choice)).toBe(false)
    expect(draft.activeApiConfigId).toBe('fluxagent-managed')
  })
})
