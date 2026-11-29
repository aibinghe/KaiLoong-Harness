import { currentWorkbenchMode, resolveWorkbenchTheme, resolveWorkbenchThemeColor } from './workbenchMode'
import { ACCENT_STORAGE_KEY, applyAccentPreference, currentAccentPreference, normalizeAccentPreference } from './accent'

export type ThemePreference = 'system' | 'light' | 'dark'
export type ResolvedTheme = 'light' | 'dark'

const THEME_STORAGE_KEY = 'fluxagent.appearance.theme'

let themeTransitionTimer: ReturnType<typeof setTimeout> | undefined

export function normalizeThemePreference(value: unknown): ThemePreference {
  return value === 'light' || value === 'dark' ? value : 'system'
}

export function resolveThemePreference(preference: ThemePreference, systemDark: boolean): ResolvedTheme {
  return preference === 'system' ? (systemDark ? 'dark' : 'light') : preference
}

export function currentThemePreference(): ThemePreference {
  const datasetPreference = document.documentElement.dataset.themePreference
  if (datasetPreference) return normalizeThemePreference(datasetPreference)
  try {
    return normalizeThemePreference(window.localStorage.getItem(THEME_STORAGE_KEY))
  } catch {
    return 'system'
  }
}

function applyTheme(preference: ThemePreference, animate = false): ResolvedTheme {
  const resolved = resolveThemePreference(preference, window.matchMedia('(prefers-color-scheme: dark)').matches)
  const mode = currentWorkbenchMode()
  const workbenchTheme = resolveWorkbenchTheme(mode, resolved)
  const root = document.documentElement
  if (animate && root.dataset.theme !== workbenchTheme && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    if (themeTransitionTimer) clearTimeout(themeTransitionTimer)
    root.setAttribute('data-theme-transition', '')
    // Commit the transition rule while the previous theme is still rendered.
    void root.offsetWidth
    themeTransitionTimer = setTimeout(() => {
      root.removeAttribute('data-theme-transition')
      themeTransitionTimer = undefined
    }, 300)
  }
  document.documentElement.dataset.themePreference = preference
  document.documentElement.dataset.baseTheme = resolved
  document.documentElement.dataset.theme = workbenchTheme
  document.documentElement.style.colorScheme = workbenchTheme
  applyAccentPreference(currentAccentPreference())
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute('content', resolveWorkbenchThemeColor(mode, resolved))
  void window.fluxAgentDesktop?.setWindowTheme?.(resolved).catch(() => undefined)
  window.dispatchEvent(new CustomEvent('fluxagent:theme-change', { detail: { preference, resolved } }))
  return resolved
}

export function setThemePreference(preference: ThemePreference): ResolvedTheme {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, preference)
  } catch {}
  return applyTheme(preference, true)
}

export function initializeTheme(): () => void {
  const media = window.matchMedia('(prefers-color-scheme: dark)')
  applyTheme(currentThemePreference())
  const handleSystemTheme = () => {
    if (currentThemePreference() === 'system') applyTheme('system', true)
  }
  const handleStorage = (event: StorageEvent) => {
    if (event.key === THEME_STORAGE_KEY) applyTheme(normalizeThemePreference(event.newValue), true)
    if (event.key === ACCENT_STORAGE_KEY) {
      const preference = normalizeAccentPreference(event.newValue)
      applyAccentPreference(preference)
      window.dispatchEvent(new CustomEvent('fluxagent:accent-change', { detail: { preference } }))
    }
  }
  media.addEventListener('change', handleSystemTheme)
  window.addEventListener('storage', handleStorage)
  return () => {
    media.removeEventListener('change', handleSystemTheme)
    window.removeEventListener('storage', handleStorage)
  }
}
