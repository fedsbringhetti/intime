/** Pure helpers for the past delays of a run, tested without a browser. */

import type { Delays } from './api'

/** Fewer days than this are too few to say anything. */
export const MIN_DAYS = 3

/** Under a minute counts as on time, as on the server. */
const ON_TIME_SECONDS = 60

const timeFormat = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'Europe/Rome',
})

/** `2026-10-29T17:24:00+01:00` → `17:24` in Turin: the `time` that `/api/delays` takes. */
export function scheduledTime(iso: string): string {
  return timeFormat.format(new Date(iso))
}

/** Seconds as `m:ss`: 95 → `1:35`. */
export function formatMinutesSeconds(seconds: number): string {
  const total = Math.round(Math.abs(seconds))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

/** Whole minutes, at least 1: 420 → `7 min`. */
export function formatWholeMinutes(seconds: number): string {
  return `${Math.max(1, Math.round(Math.abs(seconds) / 60))} min`
}

export function formatDayCount(days: number): string {
  return days === 1 ? '1 giorno' : `${days} giorni`
}

/** `+2 min`, `−1 min` or `puntuale` for a short card line. */
function shortDelay(seconds: number): string {
  if (Math.abs(seconds) < ON_TIME_SECONDS) return 'puntuale'
  const minutes = Math.round(Math.abs(seconds) / 60)
  return `${seconds > 0 ? '+' : '−'}${minutes} min`
}

/** Enough days to show a summary. */
export function hasEnoughDays(delays: Pick<Delays, 'days'>): boolean {
  return delays.days >= MIN_DAYS
}

/**
 * The line of the "Di solito" section, or `null` with no data at all:
 * "In ritardo di 1:35 in media, al massimo 7 min · 12 giorni".
 */
export function describeUsualDelay(delays: Delays): string | null {
  if (delays.days === 0 || delays.average_seconds === null) return null
  const days = formatDayCount(delays.days)
  if (!hasEnoughDays(delays)) return `Ancora pochi dati (${days})`
  const average = delays.average_seconds
  let text: string
  if (Math.abs(average) < ON_TIME_SECONDS) text = 'Di solito puntuale'
  else if (average > 0) text = `In ritardo di ${formatMinutesSeconds(average)} in media`
  else text = `In anticipo di ${formatMinutesSeconds(average)} in media`
  if (delays.worst_seconds !== null && delays.worst_seconds >= ON_TIME_SECONDS) {
    text += `, al massimo ${formatWholeMinutes(delays.worst_seconds)}`
  }
  return `${text} · ${days}`
}

/** The line on a tracking rule card, or `null` under 3 days: "di solito +2 min · 12 giorni". */
export function describeRuleDelays(delays: Omit<Delays, 'recent'> | undefined): string | null {
  if (!delays || delays.average_seconds === null || !hasEnoughDays(delays)) return null
  return `di solito ${shortDelay(delays.average_seconds)} · ${formatDayCount(delays.days)}`
}

export interface RecentDay {
  /** `9 dic`. */
  label: string
  /** `+1 min`, `puntuale`, `−2 min`. */
  value: string
  /** Same wording for the accessible name: "9 dic: +1 min". */
  text: string
  level: 'on-time' | 'late' | 'very-late' | 'early'
  /** Bar height, 0 to 1 of the tallest bar. */
  height: number
}

const dayFormat = new Intl.DateTimeFormat('it-IT', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
})

/** The last days as bars, newest first, scaled to the worst of them (at least 5 minutes). */
export function recentDays(recent: Delays['recent']): RecentDay[] {
  const scale = Math.max(300, ...recent.map((r) => Math.abs(r.delay_seconds)))
  return recent.map((r) => {
    const seconds = r.delay_seconds
    const label = dayFormat.format(new Date(`${r.date}T12:00:00Z`)).replace('.', '')
    const value = shortDelay(seconds)
    const level =
      Math.abs(seconds) < ON_TIME_SECONDS
        ? 'on-time'
        : seconds < 0
          ? 'early'
          : seconds < 300
            ? 'late'
            : 'very-late'
    return {
      label,
      value,
      text: `${label}: ${value}`,
      level,
      height: Math.max(0.08, Math.abs(seconds) / scale),
    }
  })
}
