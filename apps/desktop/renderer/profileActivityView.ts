import type { DesktopUserActivity } from '../desktopTypes'
import { formatDate, formatNumber, getLocale, t } from '@fluxagent/i18n'

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

export function activityDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function activityLevel(tokens: number, maximum: number): number {
  if (tokens <= 0) return 0
  return Math.min(4, Math.max(1, Math.ceil(Math.sqrt(tokens / Math.max(1, maximum)) * 4)))
}

export function activityDayLabel(date: string, tokens: number): string {
  const [year, month, day] = date.split('-').map(Number)
  const dateLabel = formatDate(new Date(year, month - 1, day, 12), { year: 'numeric', month: 'long', day: 'numeric' })
  return t('profile.activity.day', { date: dateLabel, count: formatNumber(tokens) })
}

/** Overview uses all recorded local calendar days, independently of the selected year. */
export function profileActivityOverview(activity: DesktopUserActivity, now = new Date()) {
  const today = activityDateKey(now)
  const counts = Object.entries(activity.days).filter(([day, count]) =>
    /^\d{4}-\d{2}-\d{2}$/u.test(day) && day <= today && Number.isSafeInteger(count) && count > 0
    && activityDateKey(new Date(`${day}T12:00:00`)) === day).sort(([a], [b]) => a.localeCompare(b))
  const active = new Set(counts.map(([day]) => day))
  const shiftDay = (day: string, offset: number) => {
    const date = new Date(`${day}T12:00:00`)
    date.setDate(date.getDate() + offset)
    return activityDateKey(date)
  }
  let longestStreak = 0
  let streak = 0
  let previous = ''
  for (const [day] of counts) {
    streak = previous && shiftDay(previous, 1) === day ? streak + 1 : 1
    longestStreak = Math.max(longestStreak, streak)
    previous = day
  }
  let cursor = active.has(today) ? today : shiftDay(today, -1)
  let currentStreak = 0
  while (active.has(cursor)) { currentStreak++; cursor = shiftDay(cursor, -1) }
  const totalTokens = counts.reduce((sum, [, count]) => sum + count, 0)
  return { totalTokens, activeDays: counts.length, longestStreak, currentStreak,
    peakTokens: Math.max(0, ...counts.map(([, count]) => count)),
    averageTokens: counts.length ? Math.round(totalTokens / counts.length) : 0 }
}

export function profileActivityMarkup(activity: DesktopUserActivity, year: number, now = new Date(), layout: 'halves' | 'year' = 'halves'): string {
  const today = activityDateKey(now)
  const counts = Object.entries(activity.days).filter(([day]) => day.startsWith(`${year}-`) && day <= today)
  const maximum = Math.max(1, ...counts.map(([, count]) => count))
  const activeDays = counts.filter(([, count]) => count > 0).length
  const total = counts.reduce((sum, [, count]) => sum + count, 0)
  const monthsPerGroup = layout === 'year' ? 12 : 6
  const halves = (layout === 'year' ? [0] : [0, 6]).map(startMonth => {
    const first = new Date(year, startMonth, 1, 12)
    const last = new Date(year, startMonth + monthsPerGroup, 0, 12)
    const start = new Date(first)
    start.setDate(start.getDate() - start.getDay())
    const weeks: string[] = []
    const months: string[] = []
    const cursor = new Date(start)
    while (cursor <= last) {
      let monthLabel = ''
      const cells: string[] = []
      for (let weekday = 0; weekday < 7; weekday += 1) {
        const inRange = cursor >= first && cursor <= last
        const date = activityDateKey(cursor)
        if (inRange && cursor.getDate() === 1) monthLabel = new Intl.DateTimeFormat(getLocale(), { month: 'short' }).format(cursor)
        const count = activity.days[date] || 0
        const future = date > today
        const label = activityDayLabel(date, future ? 0 : count)
        const accessibleLabel = future ? t('profile.activity.futureDay', { day: label }) : label
        cells.push(inRange
          ? `<button type="button" class="profile-activity-day${date === today ? ' is-today' : ''}" data-day="${date}" data-tokens="${future ? 0 : count}" data-level="${future ? 0 : activityLevel(count, maximum)}" tabindex="${date === today || (year < now.getFullYear() && date === `${year}-12-31`) ? '0' : '-1'}" aria-label="${escapeHtml(accessibleLabel)}" ${future ? 'disabled' : ''}></button>`
          : '<span class="profile-activity-spacer" aria-hidden="true"></span>')
        cursor.setDate(cursor.getDate() + 1)
      }
      months.push(`<span>${monthLabel}</span>`)
      weeks.push(`<div class="profile-activity-week">${cells.join('')}</div>`)
    }
    const weekday = (day: number) => new Intl.DateTimeFormat(getLocale(), { weekday: 'short' }).format(new Date(Date.UTC(2024, 0, 7 + day)))
    const startLabel = new Intl.DateTimeFormat(getLocale(), { month: 'long' }).format(first)
    const endLabel = new Intl.DateTimeFormat(getLocale(), { month: 'long' }).format(last)
    const groupLabel = t('profile.activity.yearRange', { year: String(year), start: startLabel, end: endLabel })
    return `<div class="profile-activity-half"><div class="profile-activity-months" style="--weeks:${weeks.length}">${months.join('')}</div><div class="profile-activity-calendar"><div class="profile-activity-weekdays" aria-hidden="true"><span></span><span>${weekday(1)}</span><span></span><span>${weekday(3)}</span><span></span><span>${weekday(5)}</span><span></span></div><div class="profile-activity-weeks" style="--weeks:${weeks.length}" role="group" aria-label="${groupLabel}">${weeks.join('')}</div></div></div>`
  }).join('')
  return `<div class="profile-activity-summary"><span>${t('profile.activity.activeDays', { count: formatNumber(activeDays) })}</span><span>${t('profile.activity.totalTokens', { count: formatNumber(total) })}</span></div>${halves}<div class="profile-activity-legend"><div aria-label="${t('profile.activity.legend')}"><span>${t('profile.activity.less')}</span>${[0, 1, 2, 3, 4].map(level => `<i data-level="${level}"></i>`).join('')}<span>${t('profile.activity.more')}</span></div></div>`
}
