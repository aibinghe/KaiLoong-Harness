import { visualizationInstructions } from './visualizationInstructions'
import { normalizeProfile, type FluxAgentProfile } from '@kailoongos/models/profile'

// The kernel's custom profile slot carries the desktop visualization protocol, not a selectable role.
export function productPersonalization(profile: Partial<FluxAgentProfile>): FluxAgentProfile {
  return normalizeProfile({
    ...profile,
    enabledPersonaIds: ['default'],
    defaultPersonaId: 'custom',
    customPersonaName: 'KaiLoong Harness',
    customPersonaPrompt: visualizationInstructions,
  })
}
