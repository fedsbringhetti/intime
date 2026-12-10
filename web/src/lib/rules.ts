/** Pure helpers of the rules screens (list and editor), tested without a browser. */

import {
  ApiError,
  errorText,
  type Departure,
  type NotificationRecord,
  type Rule,
  type RuleInput,
  type RuleKind,
  type StopInfo,
  type Weekday,
} from './api'
import { formatTime } from './format'
import { DEFAULT_DELAY, DEFAULT_REMINDERS, DELAY_MAX, DELAY_MIN, clampDelay } from './tracking'

export const NEW_RULE_PATH = '/notifiche/regole/nuova'

export const WEEKDAYS: { id: Weekday; short: string; long: string }[] = [
  { id: 'mon', short: 'Lun', long: 'Lunedì' },
  { id: 'tue', short: 'Mar', long: 'Martedì' },
  { id: 'wed', short: 'Mer', long: 'Mercoledì' },
  { id: 'thu', short: 'Gio', long: 'Giovedì' },
  { id: 'fri', short: 'Ven', long: 'Venerdì' },
  { id: 'sat', short: 'Sab', long: 'Sabato' },
  { id: 'sun', short: 'Dom', long: 'Domenica' },
]
export const WORKING_DAYS: Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri']
export const ALL_DAYS: Weekday[] = WEEKDAYS.map((day) => day.id)

/** Limits and defaults of the editor (`src/api/rules.rs`). */
export const WINDOW_MIN = 5
export const WINDOW_MAX = 120
export const WINDOW_DEFAULT = 30
export const WINDOW_STEP = 5
export const MAX_DEPARTURES_MIN = 1
export const MAX_DEPARTURES_MAX = 20
export const MAX_DEPARTURES_DEFAULT = 6
export const DEFAULT_TOLERANCE = 2
export const DEFAULT_WATCH_FROM = 30
/** The editor allows the server's whole range; the sheet stays within 1–15. */
export const RULE_DELAY_MAX = 30

export function clampRuleDelay(minutes: number): number {
  return Math.min(RULE_DELAY_MAX, Math.max(DELAY_MIN, Math.round(minutes)))
}

/** What went wrong in the editor: the server's own message for a refused rule. */
export function ruleErrorText(error: unknown): string {
  if (error instanceof ApiError && error.code === 'invalid_request') return error.message
  return errorText(error)
}

export function clampWindow(minutes: number): number {
  return Math.min(WINDOW_MAX, Math.max(WINDOW_MIN, Math.round(minutes)))
}

export function clampMaxDepartures(count: number): number {
  return Math.min(MAX_DEPARTURES_MAX, Math.max(MAX_DEPARTURES_MIN, Math.round(count)))
}

export function kindLabel(kind: RuleKind): string {
  return kind === 'summary' ? 'Riepilogo' : 'Segui una corsa'
}

/**
 * The days of a rule: "Tutti i giorni", "Lun–Ven", "Lun, Mer, Sab". Three or more days in a
 * row are a range; Monday and Sunday are not joined.
 */
export function formatDays(days: readonly Weekday[]): string {
  const indexes = WEEKDAYS.flatMap((day, index) => (days.includes(day.id) ? [index] : []))
  if (indexes.length === 7) return 'Tutti i giorni'
  const parts: string[] = []
  for (let i = 0; i < indexes.length; ) {
    let end = i
    while (end + 1 < indexes.length && indexes[end + 1] === indexes[end] + 1) end++
    if (end - i >= 2) {
      parts.push(`${WEEKDAYS[indexes[i]].short}–${WEEKDAYS[indexes[end]].short}`)
    } else {
      for (let k = i; k <= end; k++) parts.push(WEEKDAYS[indexes[k]].short)
    }
    i = end + 1
  }
  return parts.join(', ')
}

const MONTHS = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic']

/** `2026-12-03` → `3 dic`. */
export function formatDate(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!match) return date
  return `${Number(match[3])} ${MONTHS[Number(match[2]) - 1] ?? ''}`.trim()
}

/** Today's date in Europe/Rome, `YYYY-MM-DD`. */
export function romeToday(now: Date = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' })
}

/**
 * "da domani" when the next occurrence is tomorrow, otherwise "dal 14 dic"; `null` when the
 * rule will not run again.
 */
function fromNext(next: string | null, now: Date): string | null {
  if (!next) return null
  const day = romeToday(new Date(next))
  const tomorrow = romeToday(new Date(now.getTime() + 24 * 3600 * 1000))
  return day === tomorrow ? 'da domani' : `dal ${formatDate(day)}`
}

/** What the rule does today, in Italian, for the list. */
export function todayText(
  rule: Pick<Rule, 'today' | 'enabled' | 'missing' | 'created_at' | 'updated_at' | 'next'>,
  now: Date = new Date(),
): string {
  const today = rule.today
  switch (today.status) {
    case 'due':
      switch (today.run?.status) {
        case 'sent':
          return `inviato alle ${formatTime(today.run.updated_at)}`
        case 'skipped': {
          // Created, or moved, after today's time: the scheduler skips today, but the user did not.
          const at = new Date(today.at).getTime()
          const changedAfter =
            new Date(rule.created_at).getTime() > at || new Date(rule.updated_at).getTime() > at
          return (changedAfter && fromNext(rule.next, now)) || 'saltato oggi'
        }
        case 'failed':
          return 'invio non riuscito'
        case 'searching':
        case 'tracking':
          return 'la sto seguendo'
        case 'done':
          return 'fatto per oggi'
        case 'cancelled':
          return 'corsa soppressa oggi'
        case 'not_found':
          return 'corsa non trovata oggi'
        case 'stopped':
          return 'non più seguita oggi'
        default:
          return `oggi alle ${formatTime(today.at)}`
      }
    case 'not_scheduled':
      return 'oggi non è previsto'
    case 'holiday':
      return 'oggi festivo'
    case 'paused':
      if (today.until === romeToday(now)) return 'salta oggi'
      return `in pausa fino al ${formatDate(today.until)}`
    case 'disabled':
      return 'spenta'
  }
}

/**
 * The rule can be skipped for today: it is on, today is one of its days, and today's
 * occurrence has not started. Once it has (a summary sent, a run being followed), skipping
 * would change nothing, or leave a followed run behind (see the backlog).
 */
export function canSkipToday(rule: Pick<Rule, 'today'>, now: Date = new Date()): boolean {
  const today = rule.today
  return today.status === 'due' && today.run === null && new Date(today.at).getTime() > now.getTime()
}

/** A rule paused or turned off can be resumed. */
export function canResume(rule: Pick<Rule, 'today' | 'enabled' | 'paused_until'>): boolean {
  return !rule.enabled || rule.today.status === 'paused'
}

/** The time of the rule, `HH:MM`, whatever its kind. */
export function ruleTime(rule: Rule): string {
  return rule.kind === 'summary' ? rule.config.time : rule.config.scheduled_time
}

/** Notification log time: "oggi 07:40", "ieri 18:02", "05/11 07:40", in Turin's time. */
export function formatLogTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso)
  const time = formatTime(iso)
  const day = romeToday(date)
  if (day === romeToday(now)) return `oggi ${time}`
  if (day === romeToday(new Date(now.getTime() - 24 * 60 * 60 * 1000))) return `ieri ${time}`
  return `${day.slice(8)}/${day.slice(5, 7)} ${time}`
}

/** No device was reached by this notification. */
export function notDelivered(record: Pick<NotificationRecord, 'sent'>): boolean {
  return record.sent === 0
}

// ---- Editor form ----

export interface RuleForm {
  kind: RuleKind
  name: string
  stop: StopInfo | null
  days: Weekday[]
  /** `HH:MM`: the summary's time, or the run's scheduled time. */
  time: string
  skipHolidays: boolean
  /** Summary: lines to show, empty for all. */
  lines: string[]
  windowMinutes: number
  maxDepartures: number
  /** Tracking: the line followed. */
  line: string
  reminders: number[]
  delay: number
}

export function emptyForm(kind: RuleKind = 'summary'): RuleForm {
  return {
    kind,
    name: '',
    stop: null,
    days: [...WORKING_DAYS],
    time: '',
    skipHolidays: true,
    lines: [],
    windowMinutes: WINDOW_DEFAULT,
    maxDepartures: MAX_DEPARTURES_DEFAULT,
    line: '',
    reminders: [...DEFAULT_REMINDERS],
    delay: DEFAULT_DELAY,
  }
}

/** The form of a saved rule. */
export function formFromRule(rule: Rule): RuleForm {
  const form: RuleForm = {
    ...emptyForm(rule.kind),
    name: rule.name,
    stop: rule.stop,
    days: [...rule.days],
    skipHolidays: rule.skip_holidays,
  }
  if (rule.kind === 'summary') {
    form.time = rule.config.time
    form.lines = [...rule.config.lines]
    form.windowMinutes = rule.config.window_minutes
    form.maxDepartures = rule.config.max_departures
  } else {
    form.time = rule.config.scheduled_time
    form.line = rule.config.line
    form.reminders = [...rule.config.alert_before_minutes]
    form.delay = rule.config.delay_alert_minutes
  }
  return form
}

/** `07:40` or `7:40`-less: exactly two digits each, in range. */
export function isValidTime(time: string): boolean {
  const match = /^(\d{2}):(\d{2})$/.exec(time)
  return match !== null && Number(match[1]) < 24 && Number(match[2]) < 60
}

/** Enables "Salva"; the server stays the authority. */
export function canSave(form: RuleForm): boolean {
  return (
    form.name.trim() !== '' &&
    form.stop !== null &&
    form.days.length > 0 &&
    isValidTime(form.time) &&
    (form.kind === 'summary' || form.line !== '')
  )
}

/**
 * The body of the create or update call. `config` is replaced whole by the server, so the
 * fields the editor does not show (tolerance, watch from) are kept from the loaded rule.
 */
export function buildRuleInput(form: RuleForm, original: Rule | null = null): RuleInput {
  const common = {
    name: form.name.trim(),
    stop: form.stop?.id ?? '',
    days: WEEKDAYS.filter((day) => form.days.includes(day.id)).map((day) => day.id),
    skip_holidays: form.skipHolidays,
  }
  if (form.kind === 'summary') {
    return {
      ...common,
      kind: 'summary',
      config: {
        time: form.time,
        lines: [...form.lines],
        window_minutes: clampWindow(form.windowMinutes),
        max_departures: clampMaxDepartures(form.maxDepartures),
      },
    }
  }
  const kept = original?.kind === 'track' ? original.config : null
  return {
    ...common,
    kind: 'track',
    config: {
      line: form.line,
      scheduled_time: form.time,
      tolerance_minutes: kept?.tolerance_minutes ?? DEFAULT_TOLERANCE,
      watch_from_minutes: kept?.watch_from_minutes ?? DEFAULT_WATCH_FROM,
      alert_before_minutes: [...form.reminders].sort((a, b) => b - a),
      delay_alert_minutes: clampRuleDelay(form.delay),
    },
  }
}

export function toggleDay(days: readonly Weekday[], day: Weekday): Weekday[] {
  const next = days.includes(day) ? days.filter((d) => d !== day) : [...days, day]
  return WEEKDAYS.filter((d) => next.includes(d.id)).map((d) => d.id)
}

export function toggleLineChoice(lines: readonly string[], line: string): string[] {
  return lines.includes(line) ? lines.filter((l) => l !== line) : [...lines, line]
}

// ---- Prefill of the new-rule screen (`?kind=track&stop=gtt:39&line=4&time=07:40`) ----

export interface RulePrefill {
  kind?: RuleKind
  /** Full id or code of the stop. */
  stop?: string
  line?: string
  /** `HH:MM`. */
  time?: string
  reminders?: number[]
  delay?: number
}

/** Reads the query of the new-rule route; invalid values are dropped. */
export function parsePrefill(search: string): RulePrefill {
  const params = new URLSearchParams(search)
  const prefill: RulePrefill = {}
  const kind = params.get('kind')
  if (kind === 'summary' || kind === 'track') prefill.kind = kind
  const stop = params.get('stop')?.trim()
  if (stop) prefill.stop = stop
  const line = params.get('line')?.trim()
  if (line) prefill.line = line
  const time = params.get('time')
  if (time && isValidTime(time)) prefill.time = time
  const reminders = params.get('reminders')
  if (reminders !== null) {
    const values = reminders
      .split(',')
      .filter((value) => /^\d+$/.test(value))
      .map(Number)
      .filter((value) => value >= 1 && value <= 60)
    prefill.reminders = [...new Set(values)].sort((a, b) => b - a).slice(0, 4)
  }
  const delay = params.get('delay')
  if (delay !== null && /^\d+$/.test(delay)) {
    const value = Number(delay)
    if (value >= DELAY_MIN && value <= DELAY_MAX) prefill.delay = value
  }
  return prefill
}

/** The query string of a prefill, `?kind=...`, or `''` when it is empty. */
export function prefillQuery(prefill: RulePrefill): string {
  const params = new URLSearchParams()
  if (prefill.kind) params.set('kind', prefill.kind)
  if (prefill.stop) params.set('stop', prefill.stop)
  if (prefill.line) params.set('line', prefill.line)
  if (prefill.time) params.set('time', prefill.time)
  if (prefill.reminders) params.set('reminders', prefill.reminders.join(','))
  if (prefill.delay !== undefined) params.set('delay', String(prefill.delay))
  const query = params.toString()
  // Commas stay readable in the address, as for the line filter of a stop.
  return query ? `?${query.replaceAll('%2C', ',').replaceAll('%3A', ':')}` : ''
}

/** Applies a prefill to a new form; the stop itself is looked up by the screen. */
export function applyPrefill(form: RuleForm, prefill: RulePrefill): RuleForm {
  const next = { ...form }
  if (prefill.kind) next.kind = prefill.kind
  if (prefill.time) next.time = prefill.time
  if (prefill.line) next.line = prefill.line
  if (prefill.reminders) next.reminders = prefill.reminders
  if (prefill.delay !== undefined) next.delay = prefill.delay
  return next
}

/**
 * The new-rule address for "Tutti i giorni? Crea una regola" in the sheet: a tracking rule
 * for the departure's line and scheduled time (Turin's time, never the phone's zone).
 */
export function newRuleUrlFromDeparture(
  departure: Pick<Departure, 'line' | 'scheduled'>,
  stop: string,
  reminders: readonly number[],
  delay: number,
): string {
  return (
    NEW_RULE_PATH +
    prefillQuery({
      kind: 'track',
      stop,
      line: departure.line,
      time: formatTime(departure.scheduled),
      reminders: [...reminders].sort((a, b) => b - a),
      delay: clampDelay(delay),
    })
  )
}
