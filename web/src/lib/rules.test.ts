import { describe, expect, it } from 'vitest'
import { ApiError, type Rule, type StopInfo, type TrackConfig } from './api'
import {
  buildRuleInput,
  canResume,
  canSave,
  canSkipToday,
  ruleErrorText,
  emptyForm,
  formFromRule,
  formatDate,
  formatDays,
  formatLogTime,
  newRuleUrlFromDeparture,
  parsePrefill,
  prefillQuery,
  toggleDay,
  todayText,
} from './rules'

const stop: StopInfo = {
  id: 'gtt:39',
  feed: 'gtt',
  code: '39',
  name: 'PORTA NUOVA',
  description: null,
  lat: 0,
  lon: 0,
  mode: 'BUS',
  lines: [],
}

const base = {
  id: 1,
  name: 'Casa',
  enabled: true,
  stop_id: 'gtt:39',
  days: ['mon', 'tue', 'wed', 'thu', 'fri'] as Rule['days'],
  skip_holidays: true,
  paused_until: null,
  created_at: '2026-11-05T06:00:00Z',
  updated_at: '2026-11-05T06:00:00Z',
  stop,
  missing: false,
  today: { status: 'due', at: '2026-11-05T07:40:00+01:00', run: null },
  next: '2026-11-05T07:40:00+01:00',
} as const

const track: TrackConfig = {
  line: '9B',
  scheduled_time: '07:40',
  tolerance_minutes: 4,
  watch_from_minutes: 45,
  alert_before_minutes: [10, 5],
  delay_alert_minutes: 3,
}

const trackRule: Rule = { ...base, kind: 'track', config: track }
const summaryRule: Rule = {
  ...base,
  kind: 'summary',
  config: { time: '07:40', lines: ['9B'], window_minutes: 30, max_departures: 6 },
}

describe('formatDays', () => {
  it('writes every day, ranges and lists', () => {
    expect(formatDays(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'])).toBe('Tutti i giorni')
    expect(formatDays(['mon', 'tue', 'wed', 'thu', 'fri'])).toBe('Lun–Ven')
    expect(formatDays(['mon', 'wed', 'sat'])).toBe('Lun, Mer, Sab')
    expect(formatDays(['sat', 'sun'])).toBe('Sab, Dom')
    expect(formatDays(['mon', 'tue', 'sat', 'sun'])).toBe('Lun, Mar, Sab, Dom')
    expect(formatDays(['fri', 'sat', 'sun'])).toBe('Ven–Dom')
  })

  it('does not depend on the order given', () => {
    expect(formatDays(['fri', 'mon', 'wed', 'tue', 'thu'])).toBe('Lun–Ven')
  })
})

describe('todayText', () => {
  it('says what the rule does today', () => {
    expect(todayText(summaryRule)).toBe('oggi alle 07:40')
    expect(
      todayText({
        ...summaryRule,
        today: { status: 'due', at: base.today.at, run: { status: 'sent', updated_at: '2026-11-05T06:40:02Z' } },
      }),
    ).toBe('inviato alle 07:40')
    expect(todayText({ ...summaryRule, today: { status: 'paused', until: '2026-12-03', run: null } })).toBe(
      'in pausa fino al 3 dic',
    )
    expect(todayText({ ...summaryRule, today: { status: 'holiday', holiday: 'Natale', run: null } })).toBe(
      'oggi festivo',
    )
    expect(todayText({ ...summaryRule, enabled: false, today: { status: 'disabled', run: null } })).toBe(
      'spenta',
    )
    expect(todayText({ ...summaryRule, today: { status: 'not_scheduled', run: null } })).toBe(
      'oggi non è previsto',
    )
  })

  it('tells a skipped or failed run', () => {
    const run = (status: 'skipped' | 'failed') => ({
      ...summaryRule,
      today: { status: 'due' as const, at: base.today.at, run: { status, updated_at: base.created_at } },
    })
    expect(todayText(run('skipped'))).toBe('saltato oggi')
    expect(todayText(run('failed'))).toBe('invio non riuscito')
  })

  it('says from when a rule created after its time runs', () => {
    const late = {
      ...summaryRule,
      created_at: '2026-11-05T15:37:00Z',
      updated_at: '2026-11-05T15:37:00Z',
      next: '2026-11-06T07:40:00+01:00',
      today: { status: 'due' as const, at: base.today.at, run: { status: 'skipped' as const, updated_at: '2026-11-05T15:38:00Z' } },
    }
    const now = new Date('2026-11-05T15:40:00Z')
    expect(todayText(late, now)).toBe('da domani')
    // On a Friday the next occurrence is Monday.
    expect(todayText({ ...late, next: '2026-11-09T07:40:00+01:00' }, now)).toBe('dal 9 nov')
    // Skipped for another reason (the server was off at 07:40): it says so.
    expect(todayText({ ...late, created_at: base.created_at, updated_at: base.updated_at }, now)).toBe('saltato oggi')
  })

  it('tells how a tracking rule went today', () => {
    const run = (status: 'searching' | 'tracking' | 'done' | 'cancelled' | 'not_found' | 'stopped') => ({
      ...trackRule,
      today: { status: 'due' as const, at: base.today.at, run: { status, updated_at: base.created_at } },
    })
    expect(todayText(run('searching'))).toBe('la sto seguendo')
    expect(todayText(run('tracking'))).toBe('la sto seguendo')
    expect(todayText(run('done'))).toBe('fatto per oggi')
    expect(todayText(run('cancelled'))).toBe('corsa soppressa oggi')
    expect(todayText(run('not_found'))).toBe('corsa non trovata oggi')
    expect(todayText(run('stopped'))).toBe('non più seguita oggi')
  })

  it('offers "Salta oggi" only before today\'s occurrence starts', () => {
    const before = new Date('2026-11-05T06:00:00Z')
    const after = new Date('2026-11-05T07:00:00Z')
    expect(canSkipToday(summaryRule, before)).toBe(true)
    expect(canSkipToday(summaryRule, after)).toBe(false)
    const withRun = (status: 'sent' | 'skipped' | 'done' | 'searching' | 'tracking') => ({
      ...trackRule,
      today: { status: 'due' as const, at: base.today.at, run: { status, updated_at: base.created_at } },
    })
    for (const status of ['sent', 'skipped', 'done', 'searching', 'tracking'] as const)
      expect(canSkipToday(withRun(status), before)).toBe(false)
  })

  it('decides which actions are offered', () => {
    expect(canSkipToday(summaryRule, new Date('2026-11-05T06:00:00Z'))).toBe(true)
    expect(canResume(summaryRule)).toBe(false)
    const paused = { ...summaryRule, today: { status: 'paused' as const, until: '2026-12-03', run: null } }
    expect(canSkipToday(paused)).toBe(false)
    expect(canResume(paused)).toBe(true)
    expect(canResume({ ...summaryRule, enabled: false })).toBe(true)
  })
})

describe('paused until today', () => {
  it('says "salta oggi"', () => {
    const rule = { ...summaryRule, today: { status: 'paused' as const, until: '2026-12-10', run: null } }
    expect(todayText(rule, new Date('2026-12-10T09:00:00Z'))).toBe('salta oggi')
    expect(todayText(rule, new Date('2026-12-09T09:00:00Z'))).toBe('in pausa fino al 10 dic')
  })
})

describe('delay of a loaded tracking rule', () => {
  it('keeps a stored value above 15', () => {
    const rule: Rule = { ...trackRule, config: { ...track, delay_alert_minutes: 25 } }
    expect(buildRuleInput(formFromRule(rule), rule).config).toMatchObject({ delay_alert_minutes: 25 })
    const form = { ...formFromRule(rule), delay: 99 }
    expect(buildRuleInput(form, rule).config).toMatchObject({ delay_alert_minutes: 30 })
  })
})

describe('ruleErrorText', () => {
  it('shows the server message only for a refused rule', () => {
    expect(ruleErrorText(new ApiError(400, 'invalid_request', 'line 9 does not serve the stop'))).toBe(
      'line 9 does not serve the stop',
    )
    expect(ruleErrorText(new ApiError(500, 'internal_error', 'x'))).toBe(
      'Qualcosa non ha funzionato (500). Riprova.',
    )
  })
})

describe('formatDate', () => {
  it('writes day and month', () => {
    expect(formatDate('2026-12-03')).toBe('3 dic')
    expect(formatDate('2027-01-15')).toBe('15 gen')
  })
})

describe('formatLogTime', () => {
  const now = new Date('2026-11-05T12:00:00Z')
  it('writes today, yesterday and older days in Turin time', () => {
    expect(formatLogTime('2026-11-05T06:40:02Z', now)).toBe('oggi 07:40')
    expect(formatLogTime('2026-11-04T17:02:00Z', now)).toBe('ieri 18:02')
    expect(formatLogTime('2026-10-31T06:40:00Z', now)).toBe('31/10 07:40')
  })

  it('uses the Rome day, not the UTC one', () => {
    // 23:30 UTC on the 4th is already the 5th in Rome.
    expect(formatLogTime('2026-11-04T23:30:00Z', now)).toBe('oggi 00:30')
  })
})

describe('form', () => {
  it('needs name, stop, a day, a valid time and a line for tracking', () => {
    const form = { ...emptyForm('summary'), name: 'Casa', stop, time: '07:40' }
    expect(canSave(form)).toBe(true)
    expect(canSave({ ...form, name: '  ' })).toBe(false)
    expect(canSave({ ...form, stop: null })).toBe(false)
    expect(canSave({ ...form, days: [] })).toBe(false)
    expect(canSave({ ...form, time: '' })).toBe(false)
    expect(canSave({ ...form, time: '25:00' })).toBe(false)
    expect(canSave({ ...form, kind: 'track' })).toBe(false)
    expect(canSave({ ...form, kind: 'track', line: '9B' })).toBe(true)
  })

  it('toggles days keeping the week order', () => {
    expect(toggleDay(['mon', 'fri'], 'wed')).toEqual(['mon', 'wed', 'fri'])
    expect(toggleDay(['mon', 'fri'], 'mon')).toEqual(['fri'])
  })

  it('builds a summary body', () => {
    const form = { ...formFromRule(summaryRule), name: ' Casa 2 ' }
    expect(buildRuleInput(form, summaryRule)).toEqual({
      name: 'Casa 2',
      kind: 'summary',
      stop: 'gtt:39',
      days: ['mon', 'tue', 'wed', 'thu', 'fri'],
      skip_holidays: true,
      config: { time: '07:40', lines: ['9B'], window_minutes: 30, max_departures: 6 },
    })
  })

  it('keeps the hidden fields of a loaded tracking rule', () => {
    const form = { ...formFromRule(trackRule), reminders: [5, 10], delay: 20 }
    const body = buildRuleInput(form, trackRule)
    expect(body.kind).toBe('track')
    expect(body.config).toEqual({
      line: '9B',
      scheduled_time: '07:40',
      tolerance_minutes: 4,
      watch_from_minutes: 45,
      alert_before_minutes: [10, 5],
      delay_alert_minutes: 20,
    })
  })

  it('uses the defaults for a new tracking rule', () => {
    const form = { ...emptyForm('track'), name: 'x', stop, time: '08:05', line: '67' }
    expect(buildRuleInput(form).config).toMatchObject({
      tolerance_minutes: 2,
      watch_from_minutes: 30,
      alert_before_minutes: [10, 5],
      delay_alert_minutes: 3,
    })
  })
})

describe('prefill', () => {
  it('reads valid values and drops the rest', () => {
    expect(parsePrefill('?kind=track&stop=gtt:39&line=9B&time=07:40&reminders=5,10,5&delay=3')).toEqual({
      kind: 'track',
      stop: 'gtt:39',
      line: '9B',
      time: '07:40',
      reminders: [10, 5],
      delay: 3,
    })
    expect(parsePrefill('?kind=other&time=7:40&delay=99&reminders=x,70')).toEqual({ reminders: [] })
    expect(parsePrefill('')).toEqual({})
  })

  it('writes the query back', () => {
    expect(prefillQuery({})).toBe('')
    expect(prefillQuery({ kind: 'track', stop: 'gtt:39', time: '07:40', reminders: [10, 5] })).toBe(
      '?kind=track&stop=gtt:39&time=07:40&reminders=10,5',
    )
  })

  it('builds the new-rule address from a departure in Turin time', () => {
    // 05:40 UTC is 06:40 in Rome in winter, 07:40 in summer.
    const winter = { line: '9B', scheduled: '2026-11-05T06:40:00+01:00' }
    expect(newRuleUrlFromDeparture(winter, 'gtt:39', [5, 10], 3)).toBe(
      '/notifiche/regole/nuova?kind=track&stop=gtt:39&line=9B&time=06:40&reminders=10,5&delay=3',
    )
    const summer = { line: '4', scheduled: '2026-07-05T05:40:00Z' }
    expect(newRuleUrlFromDeparture(summer, 'gtt:39', [], 3)).toContain('time=07:40&reminders=&delay=3')
  })
})
