import { t } from '@fluxagent/i18n'

export type AccentPreference = 'white' | 'blue' | 'black' | 'pink' | 'orange'

export const ACCENT_STORAGE_KEY = 'fluxagent.appearance.accent'
export const ACCENT_CHOICES: ReadonlyArray<{ id: AccentPreference; title: string; swatch: string }> = [
  { id: 'white', title: t('accent.white'), swatch: '#ffffff' },
  { id: 'blue', title: t('accent.blue'), swatch: '#3b82f6' },
  { id: 'black', title: t('accent.black'), swatch: '#171717' },
  { id: 'pink', title: t('accent.pink'), swatch: '#ec4899' },
  { id: 'orange', title: t('accent.orange'), swatch: '#f97316' },
]

// Solid controls preserve the chosen color; text and focus indicators stay readable
// against the current theme, including white on light and black on dark.
const PALETTES = {
  white: { light: ['#ffffff', '#f0f0f0', '#242424', '#595959', '#b8b8b8'], dark: ['#ffffff', '#e5e5e5', '#171717', '#ffffff', '#ffffff'] },
  blue: { light: ['#2563eb', '#1d4ed8', '#ffffff', '#1d4ed8', '#2563eb'], dark: ['#60a5fa', '#93c5fd', '#101828', '#93c5fd', '#60a5fa'] },
  black: { light: ['#171717', '#333333', '#ffffff', '#171717', '#171717'], dark: ['#171717', '#333333', '#ffffff', '#d4d4d4', '#808080'] },
  pink: { light: ['#db2777', '#be185d', '#ffffff', '#be185d', '#db2777'], dark: ['#f472b6', '#f9a8d4', '#27101c', '#f9a8d4', '#f472b6'] },
  orange: { light: ['#c2410c', '#9a3412', '#ffffff', '#9a3412', '#c2410c'], dark: ['#fb923c', '#fdba74', '#281509', '#fdba74', '#fb923c'] },
} as const

export function normalizeAccentPreference(value: unknown): AccentPreference {
  return ACCENT_CHOICES.some(choice => choice.id === value) ? value as AccentPreference : 'white'
}

export function currentAccentPreference(): AccentPreference {
  const selected = document.documentElement.dataset.accent
  if (selected) return normalizeAccentPreference(selected)
  try { return normalizeAccentPreference(window.localStorage.getItem(ACCENT_STORAGE_KEY)) } catch { return 'white' }
}

export function applyAccentPreference(preference: AccentPreference): void {
  const root = document.documentElement
  const theme = root.dataset.theme === 'dark' ? 'dark' : 'light'
  const [solid, hover, contrast, foreground, border] = PALETTES[preference][theme]
  root.dataset.accent = preference
  for (const [name, value] of Object.entries({
    '--accent': foreground, '--accent-solid': solid, '--accent-hover': hover,
    '--accent-contrast': contrast, '--accent-border': border,
    '--accent-soft': `color-mix(in srgb, ${foreground} 12%, var(--surface))`,
    '--send-accent': solid, '--send-accent-hover': hover,
  })) root.style.setProperty(name, value)
}

export function setAccentPreference(preference: AccentPreference): void {
  try { window.localStorage.setItem(ACCENT_STORAGE_KEY, preference) } catch {}
  applyAccentPreference(preference)
  window.dispatchEvent(new CustomEvent('fluxagent:accent-change', { detail: { preference } }))
}
