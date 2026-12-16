import { describe, expect, it } from 'vitest'
import { modelProviderMark, normalizedModelProvider } from './modelPresentation'

describe('model presentation', () => {
  it('recognizes managed model providers even when the runtime provider is custom', () => {
    expect(normalizedModelProvider('custom', 'deepseek-v4-flash')).toBe('deepseek')
    expect(normalizedModelProvider('custom', 'gpt-5.6-sol')).toBe('openai')
    expect(normalizedModelProvider('custom', 'o1-pro')).toBe('openai')
    expect(normalizedModelProvider('custom', 'o3-mini')).toBe('openai')
    expect(normalizedModelProvider('custom', 'openai/o4-mini')).toBe('openai')
    expect(normalizedModelProvider('custom', 'codex-mini-latest')).toBe('openai')
    expect(normalizedModelProvider('openrouter', 'google/gemini-2.5-pro')).toBe('google')
    expect(normalizedModelProvider('custom', 'gemini-2.5-flash')).toBe('google')
  })

  it('renders real provider marks', () => {
    expect(modelProviderMark('deepseek')).toContain('aria-label="DeepSeek"')
    expect(modelProviderMark('openai')).toContain('aria-label="OpenAI"')
  })

  it('shows the model brand when served through a different provider', () => {
    expect(normalizedModelProvider('openai', 'claude-opus-5-5')).toBe('claude')
    expect(modelProviderMark('openai', 'claude-opus-5-5')).toContain('aria-label="Claude"')
    expect(normalizedModelProvider('openai', 'kimi-k2')).toBe('kimi')
    expect(normalizedModelProvider('openrouter', 'anthropic/claude-opus-5-5')).toBe('claude')
    expect(normalizedModelProvider('anthropic', 'gpt-5.6-sol')).toBe('openai')
    expect(normalizedModelProvider('openai', 'glm-5')).toBe('zhipu')
  })

  it.each(['deepseek', 'openai', 'anthropic', 'openrouter', 'custom'])('does not assign the %s connection brand to Auto or unknown models', provider => {
    for (const model of ['Auto', 'auto', 'private-model']) {
      expect(normalizedModelProvider(provider, model)).toBe('generic')
      expect(modelProviderMark(provider, model)).not.toContain('aria-label="DeepSeek"')
      expect(modelProviderMark(provider, model)).not.toContain('role="img"')
    }
  })

  it('keeps mixed gateway models independent of the connection and current selection', () => {
    const models = ['DeepSeek-Flash', 'Auto', 'gpt-5.6-sol', 'claude-opus-5-5', 'private-model']
    expect(models.map(model => normalizedModelProvider('deepseek', model))).toEqual(['deepseek', 'generic', 'openai', 'claude', 'generic'])
    expect(modelProviderMark('deepseek', 'DeepSeek-Flash')).toContain('aria-label="DeepSeek"')
  })

  it('still renders a provider identity when no model is supplied', () => {
    expect(normalizedModelProvider('anthropic')).toBe('anthropic')
    expect(normalizedModelProvider('openrouter')).toBe('openrouter')
    expect(normalizedModelProvider('deepseek', '   ')).toBe('deepseek')
  })

  it.each([
    ['Qwen3.8-Max', 'qwen', 'Qwen'],
    ['alibaba/Qwen3.7-Flash', 'qwen', 'Qwen'],
    ['通义千问', 'qwen', 'Qwen'],
    ['MiniMax-M2.7', 'minimax', 'MiniMax'],
    ['minimax/minimax-m2.7', 'minimax', 'MiniMax'],
    ['GLM-5.3', 'zhipu', 'Zhipu'],
    ['openrouter/z-ai/glm-5.3', 'zhipu', 'Zhipu'],
    ['智谱 GLM', 'zhipu', 'Zhipu'],
  ])('renders the actual brand symbol for %s through a gateway', (model, brand, label) => {
    expect(normalizedModelProvider('deepseek', model)).toBe(brand)
    const mark = modelProviderMark('deepseek', model)
    expect(mark).toContain(`aria-label="${label}"`)
    expect(mark).toContain('role="img"')
    expect(mark).not.toContain('aria-label="DeepSeek"')
    expect(mark).not.toContain('M12 3.5 20 8v8')
  })
})
