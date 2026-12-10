import { describe, expect, it } from 'vitest'
import type { Delays } from './api'
import {
  describeRuleDelays,
  describeUsualDelay,
  formatMinutesSeconds,
  recentDays,
  scheduledTime,
} from './delays'

const base: Delays = {
  days: 12,
  average_seconds: 95,
  worst_seconds: 420,
  on_time_days: 8,
  recent: [],
}

describe('scheduledTime', () => {
  it('is the time of day in Turin whatever the offset', () => {
    expect(scheduledTime('2026-12-10T08:05:00+01:00')).toBe('08:05')
    expect(scheduledTime('2026-07-10T06:05:00Z')).toBe('08:05')
    expect(scheduledTime('2026-12-10T23:59:00+01:00')).toBe('23:59')
  })
})

describe('formatMinutesSeconds', () => {
  it('writes m:ss', () => {
    expect(formatMinutesSeconds(95)).toBe('1:35')
    expect(formatMinutesSeconds(600)).toBe('10:00')
    expect(formatMinutesSeconds(-65)).toBe('1:05')
  })
})

describe('describeUsualDelay', () => {
  it('shows the average and the worst day', () => {
    expect(describeUsualDelay(base)).toBe('In ritardo di 1:35 in media, al massimo 7 min · 12 giorni')
  })

  it('says puntuale when the average is under a minute or negative', () => {
    expect(describeUsualDelay({ ...base, average_seconds: 30, worst_seconds: 50 })).toBe(
      'Di solito puntuale · 12 giorni',
    )
    expect(describeUsualDelay({ ...base, average_seconds: -20, worst_seconds: 0 })).toBe(
      'Di solito puntuale · 12 giorni',
    )
  })

  it('says in anticipo when clearly early', () => {
    expect(describeUsualDelay({ ...base, average_seconds: -100, worst_seconds: 0 })).toBe(
      'In anticipo di 1:40 in media · 12 giorni',
    )
  })

  it('has few data under 3 days and nothing with none', () => {
    expect(describeUsualDelay({ ...base, days: 2 })).toBe('Ancora pochi dati (2 giorni)')
    expect(describeUsualDelay({ ...base, days: 1 })).toBe('Ancora pochi dati (1 giorno)')
    expect(
      describeUsualDelay({ ...base, days: 0, average_seconds: null, worst_seconds: null }),
    ).toBeNull()
  })
})

describe('describeRuleDelays', () => {
  it('is a short line from 3 days on', () => {
    expect(describeRuleDelays({ ...base, average_seconds: 130 })).toBe('di solito +2 min · 12 giorni')
    expect(describeRuleDelays({ ...base, average_seconds: 10 })).toBe('di solito puntuale · 12 giorni')
    expect(describeRuleDelays({ ...base, average_seconds: -130 })).toBe('di solito −2 min · 12 giorni')
  })

  it('is absent with too few days or no field', () => {
    expect(describeRuleDelays({ ...base, days: 2 })).toBeNull()
    expect(describeRuleDelays(undefined)).toBeNull()
  })
})

describe('recentDays', () => {
  it('describes each day and scales the bars', () => {
    const days = recentDays([
      { date: '2026-12-09', delay_seconds: 600, source: 'gtt' },
      { date: '2026-12-08', delay_seconds: 0, source: 'otp' },
      { date: '2026-12-07', delay_seconds: -120, source: 'gtt' },
    ])
    expect(days.map((d) => d.text)).toEqual(['9 dic: +10 min', '8 dic: puntuale', '7 dic: −2 min'])
    expect(days.map((d) => d.level)).toEqual(['very-late', 'on-time', 'early'])
    expect(days[0].height).toBe(1)
    expect(days[1].height).toBe(0.08)
  })

  it('is empty for no days', () => {
    expect(recentDays([])).toEqual([])
  })
})
