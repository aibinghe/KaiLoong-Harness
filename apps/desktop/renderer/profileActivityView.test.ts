import { getLocalePreference, setLocalePreference } from '@fluxagent/i18n'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { activityDayLabel, profileActivityMarkup, profileActivityOverview } from './profileActivityView'
import { profileAvatarMarkup } from './profileIdentity'

// These presentation fixtures assert the Chinese catalog explicitly.
const previousLocale = getLocalePreference()
beforeAll(() => { setLocalePreference('zh-CN') })
afterAll(() => { setLocalePreference(previousLocale) })

describe('personal activity calendar and identity', () => {
  it('summarizes actual usage across years and calendar gaps without future or invalid values', () => {
    const activity = { recordedSince: 1, days: { '2023-12-30': 100, '2023-12-31': 200, '2024-01-01': 300,
      '2024-02-28': 50, '2024-02-29': 150, '2024-03-01': 0, '2024-03-02': 9999, '2024-02-30': 9999, '2024-01-20': -5 } }
    expect(profileActivityOverview(activity, new Date(2024, 2, 1, 12))).toEqual({ totalTokens: 800,
      activeDays: 5, longestStreak: 3, currentStreak: 2, peakTokens: 300, averageTokens: 160 })
    expect(profileActivityOverview(activity, new Date(2024, 2, 4, 12)).currentStreak).toBe(0)
  })
  it('counts today in the current streak and handles empty activity', () => {
    const now = new Date(2024, 2, 1, 12)
    expect(profileActivityOverview({ recordedSince: 1, days: { '2024-02-29': 1, '2024-03-01': 2 } }, now).currentStreak).toBe(2)
    expect(profileActivityOverview({ recordedSince: 1, days: {} }, now)).toEqual({ totalTokens: 0,
      activeDays: 0, longestStreak: 0, currentStreak: 0, peakTokens: 0, averageTokens: 0 })
  })
  it('renders every leap-year day exactly once and disables future days', () => {
    const markup = profileActivityMarkup({ recordedSince: 1, days: { '2024-02-29': 1200, '2024-03-01': 1 } }, 2024, new Date(2024, 2, 1, 12))
    const dates = [...markup.matchAll(/data-day="([^"]+)"/g)].map(match => match[1])
    expect(dates).toHaveLength(366)
    expect(new Set(dates).size).toBe(366)
    expect(markup).toMatch(/data-day="2024-02-29" data-tokens="1200" data-level="4"/)
    expect(markup).toMatch(/data-day="2024-03-01" data-tokens="1" data-level="1"/)
    expect(markup).toMatch(/data-day="2024-03-02"[^>]+disabled/)
    expect(markup).toContain('活跃 2 天')
    expect(activityDayLabel('2024-02-29', 1200)).toBe('2024年2月29日 · 1,200 Token')
  })
  it('keeps initials and images, using the profile icon for pictographic initials', () => {
    expect(profileAvatarMarkup({ displayName: '<script>' })).toBe('&lt;')
    expect(profileAvatarMarkup({ displayName: '小明', avatarDataUrl: 'https://example.com/avatar' })).toBe('小')
    expect(profileAvatarMarkup({ displayName: '2号' })).toBe('2')
    expect(profileAvatarMarkup({ displayName: '🙂' })).toContain('data-flux-icon="user"')
    expect(profileAvatarMarkup({ displayName: '🇨🇳小明' })).toContain('data-flux-icon="user"')
    expect(profileAvatarMarkup({ displayName: '1️⃣用户' })).toContain('data-flux-icon="user"')
  })
  it('renders a complete year in one grid for wide account pages', () => {
    const markup = profileActivityMarkup({ recordedSince: 1, days: {} }, 2024, new Date(2024, 11, 31, 12), 'year')
    const dates = [...markup.matchAll(/data-day="([^"]+)"/g)].map(match => match[1])
    expect(dates).toHaveLength(366)
    expect(new Set(dates).size).toBe(366)
    expect(markup.match(/class="profile-activity-half"/g)).toHaveLength(1)
    expect(markup).toContain('2024年一月至十二月 Token 活动')
  })
})
