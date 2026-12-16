import { en, type MessageKey } from './locales/en/index'
import { zhCN } from './locales/zh-CN/index'

export type Locale = 'zh-CN' | 'en'
export type LocalePreference = 'system' | Locale
export type { MessageKey }

export const LOCALE_PREFERENCE_KEY = 'fluxagent.interface-language'

const resources: Record<Locale, Record<MessageKey, string>> = { en, 'zh-CN': zhCN }

export function normalizeLocalePreference(value: unknown): LocalePreference {
  return value === 'zh-CN' || value === 'en' || value === 'system' ? value : 'system'
}

export function resolveLocale(preference: LocalePreference, systemLocale = typeof navigator === 'undefined' ? 'en' : navigator.language): Locale {
  if (preference !== 'system') return preference
  return /^zh(?:-|$)/i.test(systemLocale) ? 'zh-CN' : 'en'
}

export function readLocalePreference(): LocalePreference {
  try {
    return normalizeLocalePreference(globalThis.localStorage?.getItem(LOCALE_PREFERENCE_KEY))
  } catch {
    return 'system'
  }
}

export function getLocalePreference(): LocalePreference {
  return readLocalePreference()
}

let activeLocale: Locale = resolveLocale(readLocalePreference())

export function getLocale(): Locale {
  return activeLocale
}

export function setLocalePreference(preference: LocalePreference): Locale {
  const normalized = normalizeLocalePreference(preference)
  globalThis.localStorage?.setItem(LOCALE_PREFERENCE_KEY, normalized)
  activeLocale = resolveLocale(normalized)
  if (typeof document !== 'undefined') document.documentElement.lang = activeLocale
  return activeLocale
}

export function initializeI18n(): Locale {
  activeLocale = resolveLocale(readLocalePreference())
  if (typeof document !== 'undefined') document.documentElement.lang = activeLocale
  return activeLocale
}

export function translateForLocale(locale: Locale, key: MessageKey, values: Record<string, string | number> = {}): string {
  const message = resources[locale][key] ?? en[key] ?? String(key)
  return message.replace(/\{([^{}]+)\}/g, (placeholder, name: string) => Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : placeholder)
}

export function t(key: MessageKey, values: Record<string, string | number> = {}): string {
  return translateForLocale(activeLocale, key, values)
}

const I18N_ATTRIBUTES = ['aria-label', 'aria-description', 'placeholder', 'title', 'content'] as const

/** Apply catalog messages only to elements explicitly marked with `data-i18n-*` keys. */
export function applyTranslations(root: ParentNode = document): void {
  const elements = root.querySelectorAll<HTMLElement>('[data-i18n], [data-i18n-aria-label], [data-i18n-aria-description], [data-i18n-placeholder], [data-i18n-title], [data-i18n-content]')
  for (const element of elements) {
    const textKey = element.getAttribute('data-i18n')
    if (textKey) element.textContent = t(textKey as MessageKey)
    for (const attribute of I18N_ATTRIBUTES) {
      const key = element.getAttribute(`data-i18n-${attribute}`)
      if (key) element.setAttribute(attribute, t(key as MessageKey))
    }
  }
}

export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(activeLocale, options).format(value)
}

export function formatDate(value: Date | number | string, options?: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(activeLocale, options).format(value instanceof Date ? value : new Date(value))
}

export function formatDateTime(value: Date | number | string, options?: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(activeLocale, { dateStyle: 'medium', timeStyle: 'short', ...options }).format(value instanceof Date ? value : new Date(value))
}

export function formatRelativeTime(value: Date | number, now = Date.now()): string {
  const delta = (value instanceof Date ? value.getTime() : value) - now
  if (Math.abs(delta) < 30_000) return t('time.now')
  const unit = Math.abs(delta) < 60 * 60_000 ? 'minute' : Math.abs(delta) < 24 * 60 * 60_000 ? 'hour' : 'day'
  const divisor = unit === 'minute' ? 60_000 : unit === 'hour' ? 60 * 60_000 : 24 * 60 * 60_000
  return new Intl.RelativeTimeFormat(activeLocale, { numeric: 'auto' }).format(Math.round(delta / divisor), unit)
}
