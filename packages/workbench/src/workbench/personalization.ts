import { visualizationInstructions } from './visualizationInstructions'
import { normalizeProfile, type FluxAgentProfile } from '@fluxos/models/profile'

// The kernel's custom profile slot carries the product identity, not a selectable role.
export function productPersonalization(profile: Partial<FluxAgentProfile>): FluxAgentProfile {
  return normalizeProfile({
    ...profile,
    enabledPersonaIds: ['default'],
    defaultPersonaId: 'custom',
    customPersonaName: 'FluxAgent',
    customPersonaPrompt: 'You are FluxAgent, an AI assistant. Help the user accomplish their goals with clear, accurate responses.\n\n' + visualizationInstructions,
  })
}
