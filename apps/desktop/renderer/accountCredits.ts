import type { AccountCredits, AccountModelRate } from '../accountTypes'
import { getLocale, t } from '@fluxagent/i18n'

/** Whole credits with up to two decimals; amounts arrive in micros. */
export function formatCredits(micros: number, unitScale = 1_000_000): string {
  return new Intl.NumberFormat(getLocale(), { maximumFractionDigits: 2 }).format(micros / unitScale)
}

/** "0.3×" style multiplier. */
function formatMultiplier(micros: number): string {
  return `${new Intl.NumberFormat(getLocale(), { maximumFractionDigits: 3 }).format(micros / 1_000_000)}×`
}

export function modelRate(credits: AccountCredits | null | undefined, modelId: string): AccountModelRate | undefined {
  return credits?.modelRates.find(rate => rate.modelId === modelId)
}

/** Picker caption for a managed model: its multiplier and, when discounted, the off-peak multiplier. */
export function modelRateCaption(rate: AccountModelRate | undefined): string {
  if (!rate) return ''
  if (!rate.multiplierMicros) return t('modelPicker.free')
  const base = t('modelPicker.rate', { rate: formatMultiplier(rate.multiplierMicros) })
  return rate.offpeakPercent < 100 ? `${base} · ${t('modelPicker.offpeakRate', { rate: formatMultiplier(Math.round(rate.multiplierMicros * rate.offpeakPercent / 100)) })}` : base
}

/** "Pro · 1,234 积分" for the sidebar and the personal menu. */
export function planCreditsLabel(credits: AccountCredits, key: 'profileMenu.credits' | 'workbench.account.planCredits'): string {
  return t(key, { plan: credits.plan.name, amount: formatCredits(credits.balanceMicros, credits.unitScale) })
}
