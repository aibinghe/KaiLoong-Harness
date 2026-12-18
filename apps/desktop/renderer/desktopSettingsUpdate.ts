import { normalizeSandboxConfig } from '@kailoongos/contracts'
import type { WorkbenchSettingsSnapshot, WorkbenchSettingsUpdate } from '@fluxagent/workbench'

export function createSettingsUpdate(snapshot: WorkbenchSettingsSnapshot): WorkbenchSettingsUpdate {
  return {
    memoryPolicy: snapshot.memoryPolicy ? { ...snapshot.memoryPolicy } : undefined,
    activeApiConfigId: snapshot.activeApiConfigId,
    approvalPolicy: snapshot.approvalPolicy,
    capabilityProfile: snapshot.capabilityProfile,
    sandbox: snapshot.sandbox ? normalizeSandboxConfig(snapshot.sandbox) : undefined,
    gitEnabled: snapshot.gitEnabled,
    apiProfiles: snapshot.apiProfiles.map(({ hasApiKey: _hasApiKey, apiKeyPreview: _preview, ...profile }) => ({
      ...profile,
      apiKey: '',
      reasoning: profile.reasoning ? { ...profile.reasoning } : undefined,
      ...(profile.subAgentModels ? { subAgentModels: { ...profile.subAgentModels } } : {}),
    })),
    profile: {},
  }
}
