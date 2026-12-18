import { describe, expect, it } from 'vitest'
import { buildProfileSystemPromptSection, normalizeProfile } from '@kailoongos/models/profile'
import { countTextTokens } from '@kailoongos/models/tokenCounter'
import { productPersonalization } from './personalization'
import { visualizationInstructions } from './visualizationInstructions'

describe('FluxAgent personalization', () => {
  it('replaces role prompts while preserving language and personal instructions', () => {
    const profile = productPersonalization(normalizeProfile({
      defaultPersonaId: 'product-builder',
      customPersonaName: 'Old role',
      customPersonaPrompt: 'Act as an old role',
      aiOutputLanguage: 'ja',
      customInstructions: 'Keep responses concise.',
    }))
    const prompt = buildProfileSystemPromptSection(profile)
    expect(profile.defaultPersonaId).toBe('custom')
    expect(profile.enabledPersonaIds).toEqual(['default'])
    expect(prompt).toContain('language visualization')
    expect(prompt).toContain('Japanese')
    expect(prompt).toContain('Keep responses concise.')
    expect(prompt).not.toContain('Old role')
    expect(prompt).not.toContain('product-builder')
  })

  it('keeps only the visualization protocol when no personal instructions are configured', () => {
    const prompt = buildProfileSystemPromptSection(productPersonalization({}))
    expect(prompt).toContain('language visualization')
    expect(prompt).not.toContain('engineer-professional')
    expect(prompt).not.toContain('custom_user_instructions')
  })

  it('advertises the on-demand visualization anchor without injecting a 300KB HTML wall', () => {
    const profile = productPersonalization({})
    const prompt = buildProfileSystemPromptSection(profile)
    expect(prompt).toContain('language visualization')
    expect(prompt).toContain('never invent measured values')
    expect(prompt).toContain('no network requests')
    expect(prompt).not.toContain('300000 characters')
    expect(countTextTokens(visualizationInstructions).tokens).toBeLessThanOrEqual(60)
    expect(countTextTokens(profile.customPersonaPrompt).tokens).toBeLessThanOrEqual(80)
  })
})
