import type { WorkbenchApiConfigInput, WorkbenchModelOption } from '@fluxagent/workbench'

export function applyManagedModelCapabilities(profile: WorkbenchApiConfigInput, model?: WorkbenchModelOption): void {
  profile.modelCapabilities = model?.capabilities ? structuredClone(model.capabilities) : undefined
  profile.modelMetadataSources = model?.metadataSources ? [...model.metadataSources] : undefined
}

export function applyManagedModel(profile: WorkbenchApiConfigInput, id: string, model?: WorkbenchModelOption): void {
  profile.model = id.trim()
  profile.reasoning = model?.reasoning ? { ...model.reasoning } : undefined
  applyManagedModelCapabilities(profile, model)
  if (!model) return
  profile.contextWindow = model.contextWindow
  profile.maxTokens = model.maxTokens
  profile.maxOutputTokens = model.maxOutputTokens
}
