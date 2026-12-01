import { t } from '@fluxagent/i18n'

export type AccentPreference = 'graphite' | 'stone' | 'cobalt' | 'emerald'

export const ACCENT_STORAGE_KEY = 'fluxagent.appearance.accent'
export const ACCENT_CHOICES: ReadonlyArray<{ id: AccentPreference; title: string; swatch: string }> = [
  { id: 'graphite', title: t('accent.graphite'), swatch: '#181a1f' },
  { id: 'stone', title: t('accent.stone'), swatch: '#c65d3d' },
  { id: 'cobalt', title: t('accent.cobalt'), swatch: '#2563eb' },
  { id: 'emerald', title: t('accent.emerald'), swatch: '#167951' },
]

export function normalizeAccentPreference(value: unknown): AccentPreference {
  return ACCENT_CHOICES.some(choice => choice.id === value) ? value as AccentPreference : 'graphite'
}

export function currentAccentPreference(): AccentPreference {
  const selected = document.documentElement.dataset.accent
  if (selected) return normalizeAccentPreference(selected)
  try { return normalizeAccentPreference(window.localStorage.getItem(ACCENT_STORAGE_KEY)) } catch { return 'graphite' }
}

export function applyAccentPreference(preference: AccentPreference): void {
  document.documentElement.dataset.accent = normalizeAccentPreference(preference)
}

export function setAccentPreference(preference: AccentPreference): void {
  const normalized = normalizeAccentPreference(preference)
  try { window.localStorage.setItem(ACCENT_STORAGE_KEY, normalized) } catch {}
  applyAccentPreference(normalized)
  window.dispatchEvent(new CustomEvent('fluxagent:accent-change', { detail: { preference: normalized } }))
}
