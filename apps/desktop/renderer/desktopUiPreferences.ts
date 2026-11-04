import { t, type MessageKey } from '@fluxagent/i18n'

const UI_FONT_VALUES = ['system', 'arial', 'helvetica', 'avenir', 'georgia', 'times', 'sans', 'serif', 'kai', 'rounded', 'mono'] as const
export type UiFont = typeof UI_FONT_VALUES[number]

const FONT_LABEL_KEYS: Record<UiFont, MessageKey> = {
  system: 'settings.fontChoice.system', arial: 'settings.fontChoice.arial', helvetica: 'settings.fontChoice.helvetica',
  avenir: 'settings.fontChoice.avenir', georgia: 'settings.fontChoice.georgia', times: 'settings.fontChoice.times',
  sans: 'settings.fontChoice.sans', serif: 'settings.fontChoice.serif', kai: 'settings.fontChoice.kai',
  rounded: 'settings.fontChoice.rounded', mono: 'settings.fontChoice.mono',
}

export function localizedUiFontChoices(): [UiFont, string][] {
  return UI_FONT_VALUES.map(value => [value, t(FONT_LABEL_KEYS[value])])
}

export interface DesktopUiPreferences {
  font: UiFont
  textSize: 'small' | 'default' | 'large'
  contentWidth: 'standard' | 'wide'
  completionSound: boolean
  cornerStyle: 'square' | 'rounded'
}

export const UI_PREFERENCES_KEY = 'fluxagent.desktop.ui'
export function readUiPreferences(): DesktopUiPreferences {
  let value: Partial<DesktopUiPreferences> = {}
  try { value = JSON.parse(localStorage.getItem(UI_PREFERENCES_KEY) || '{}') || {} } catch {}
  return {
    font: UI_FONT_VALUES.some(font => font === value.font) ? value.font! : 'system',
    textSize: value.textSize === 'small' || value.textSize === 'large' ? value.textSize : 'default',
    contentWidth: value.contentWidth === 'wide' ? 'wide' : 'standard',
    completionSound: value.completionSound !== false,
    cornerStyle: value.cornerStyle === 'rounded' ? 'rounded' : 'square',
  }
}

export function applyUiPreferences(preferences = readUiPreferences()): void {
  const root = document.documentElement
  root.dataset.uiFont = preferences.font
  root.dataset.contentWidth = preferences.contentWidth
  root.dataset.cornerStyle = preferences.cornerStyle
  const size = ({ small: 13, default: 14, large: 16 } as const)[preferences.textSize]
  root.style.setProperty('--type-content', `${size}px`)
  root.style.setProperty('--type-body', `${size}px`)
}

export function saveUiPreferences(patch: Partial<DesktopUiPreferences>): DesktopUiPreferences {
  const next = { ...readUiPreferences(), ...patch }
  // Report persistence failures to the settings page instead of promising a save.
  localStorage.setItem(UI_PREFERENCES_KEY, JSON.stringify(next))
  applyUiPreferences(next)
  window.dispatchEvent(new CustomEvent('fluxagent:ui-preferences-change'))
  return next
}

export function initializeUiPreferences(): () => void {
  applyUiPreferences()
  const onStorage = (event: StorageEvent) => {
    if (event.storageArea === localStorage && (event.key === UI_PREFERENCES_KEY || event.key === null)) applyUiPreferences()
  }
  window.addEventListener('storage', onStorage)
  return () => window.removeEventListener('storage', onStorage)
}
