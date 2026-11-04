import { normalizeWorkbenchMode, resolveWorkbenchTheme, resolveWorkbenchThemeColor } from './workbenchMode'
import { ACCENT_STORAGE_KEY, applyAccentPreference, normalizeAccentPreference } from './accent'
import { applyUiPreferences } from './desktopUiPreferences'
import { getLocale, initializeI18n } from '@fluxagent/i18n'

initializeI18n()
void window.fluxAgentDesktop?.setInterfaceLocale(getLocale()).catch(() => undefined)
try {
  const stored = localStorage.getItem('fluxagent.appearance.theme')
  const preference = stored === 'light' || stored === 'dark' ? stored : 'system'
  const theme = preference === 'system'
    ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : preference
  const workbenchMode = normalizeWorkbenchMode(localStorage.getItem('fluxagent.appearance.workbench-mode'))
  document.documentElement.dataset.themePreference = preference
  document.documentElement.dataset.baseTheme = theme
  document.documentElement.dataset.workbenchMode = workbenchMode
  document.documentElement.dataset.theme = resolveWorkbenchTheme(workbenchMode, theme)
  document.documentElement.style.colorScheme = resolveWorkbenchTheme(workbenchMode, theme)
  applyAccentPreference(normalizeAccentPreference(localStorage.getItem(ACCENT_STORAGE_KEY)))
  applyUiPreferences()
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolveWorkbenchThemeColor(workbenchMode, theme))
} catch {}
