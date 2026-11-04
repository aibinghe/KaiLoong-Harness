import { describe, expect, it } from 'vitest'
import { buildProfileSystemPromptSection, normalizeProfile } from '@fluxos/models/profile'
import { productPersonalization } from './personalization'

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
    expect(prompt).toContain('You are FluxAgent')
    expect(prompt).toContain('Japanese')
    expect(prompt).toContain('Keep responses concise.')
    expect(prompt).not.toContain('Old role')
    expect(prompt).not.toContain('product-builder')
  })

  it('keeps the product identity when no personal instructions are configured', () => {
    const prompt = buildProfileSystemPromptSection(productPersonalization({}))
    expect(prompt).toContain('You are FluxAgent')
    expect(prompt).not.toContain('engineer-professional')
    expect(prompt).not.toContain('custom_user_instructions')
  })
})

it('advertises the product visualization protocol to the model', () => {
  const prompt = buildProfileSystemPromptSection(productPersonalization({}))
  expect(prompt).toContain('language visualization')
  expect(prompt).toContain('Never invent measured values')
  expect(prompt).toContain('no network requests')
})
