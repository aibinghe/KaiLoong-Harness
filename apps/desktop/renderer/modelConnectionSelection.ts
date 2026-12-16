import type { WorkbenchApiConfigInput, WorkbenchModelOption, WorkbenchSettingsSnapshot, WorkbenchSettingsUpdate } from '@fluxagent/workbench'
import { applyManagedModel } from './managedModelSelection'

export const MANAGED_API_CONFIG_ID = 'fluxagent-managed'

export interface ConnectionModelChoice {
  apiConfigId: string
  connectionName: string
  model: string
  name: string
  provider: WorkbenchApiConfigInput['provider']
  option?: WorkbenchModelOption
}

export function selectedApiProfile(draft: Pick<WorkbenchSettingsUpdate, 'activeApiConfigId' | 'apiProfiles'>): WorkbenchApiConfigInput | undefined {
  return draft.apiProfiles.find(profile => profile.id === draft.activeApiConfigId)
}

/** Model discovery belongs to the active connection, even when another uses the same model ID. */
export function modelForConnection(settings: WorkbenchSettingsSnapshot, apiConfigId: string, modelId: string): WorkbenchModelOption | undefined {
  if (settings.activeApiConfigId !== apiConfigId) return undefined
  return settings.models.find(model => model.model === modelId || model.id === modelId)
}

export function connectionModelChoices(settings: WorkbenchSettingsSnapshot): ConnectionModelChoice[] {
  return settings.apiProfiles.flatMap(profile => {
    const models = profile.id === settings.activeApiConfigId ? settings.models : []
    const choices: ConnectionModelChoice[] = models.map(option => ({
      apiConfigId: profile.id, connectionName: profile.name, model: option.model, name: option.name,
      provider: profile.provider, option,
    }))
    if (profile.model && !choices.some(choice => choice.model === profile.model)) {
      choices.unshift({ apiConfigId: profile.id, connectionName: profile.name, model: profile.model, name: profile.model, provider: profile.provider })
    }
    return choices
  })
}

export function selectConnectionModel(draft: WorkbenchSettingsUpdate, choice: ConnectionModelChoice): boolean {
  const profile = draft.apiProfiles.find(item => item.id === choice.apiConfigId)
  if (!profile) return false
  if (draft.activeApiConfigId === profile.id && profile.model === choice.model) return false
  // An inactive connection already owns its capacity, capabilities and reasoning settings.
  // Only a model discovered for this connection can replace those settings.
  if (choice.option) applyManagedModel(profile, choice.model, choice.option)
  else if (profile.model !== choice.model) return false
  draft.activeApiConfigId = profile.id
  return true
}
