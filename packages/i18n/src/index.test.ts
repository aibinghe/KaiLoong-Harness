import { describe, expect, it } from 'vitest'
import {
  LOCALE_PREFERENCE_KEY,
  formatRelativeTime,
  getLocale,
  normalizeLocalePreference,
  resolveLocale,
  setLocalePreference,
  t,
  translateForLocale,
  type MessageKey,
} from './index'
import { en } from './locales/en/index'
import { zhCN } from './locales/zh-CN/index'

describe('@fluxagent/i18n modular catalogs', () => {
  it('maintains exact 1:1 key parity between en and zh-CN catalogs', () => {
    const enKeys = Object.keys(en).sort()
    const zhKeys = Object.keys(zhCN).sort()
    expect(enKeys.length).toBeGreaterThanOrEqual(2236)
    expect(zhKeys).toEqual(enKeys)
    for (const key of enKeys as MessageKey[]) {
      expect(typeof en[key]).toBe('string')
      expect(typeof zhCN[key]).toBe('string')
    }
  })

  it('normalizes and resolves locale preferences and interpolates placeholders', () => {
    expect(LOCALE_PREFERENCE_KEY).toBe('fluxagent.interface-language')
    expect(normalizeLocalePreference('zh-CN')).toBe('zh-CN')
    expect(normalizeLocalePreference('en')).toBe('en')
    expect(normalizeLocalePreference('invalid')).toBe('system')
    expect(resolveLocale('system', 'zh-Hans-CN')).toBe('zh-CN')
    expect(resolveLocale('system', 'en-US')).toBe('en')

    expect(translateForLocale('en', 'apiConnections.discoveredModels', { count: 7 })).toContain('7')
    expect(translateForLocale('zh-CN', 'apiConnections.discoveredModels', { count: 7 })).toContain('7')

    const prev = getLocale()
    try {
      setLocalePreference('en')
      expect(getLocale()).toBe('en')
      expect(t('common.cancel')).toBe('Cancel')
      expect(formatRelativeTime(1_000, 1_000)).toBe(en['time.now'])
    } finally {
      setLocalePreference(prev)
    }
  })
})
