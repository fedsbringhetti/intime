import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ApiError,
  addFavorite,
  errorText,
  deletePushSubscription,
  getDelays,
  getDepartures,
  getPushKey,
  savePushSubscription,
  sendTestNotification,
  getStop,
  nearbyStops,
  removeFavorite,
  searchStops,
  stopParam,
  stopParamFromId,
  isUnreachable,
  updateFavorite,
  createTracking,
  deleteTracking,
  getTracking,
  getTrackings,
  createRule,
  deleteRule,
  getNotificationLog,
  getRule,
  getRules,
  pauseRule,
  resumeRule,
  setRuleEnabled,
  testRule,
  updateRule,
  type RuleInput,
} from './api'

function respond(status: number, body: unknown) {
  // A 204 response must have no body at all, not even an empty one.
  const text = status === 204 ? null : typeof body === 'string' ? body : JSON.stringify(body)
  const fetch = vi.fn().mockResolvedValue(new Response(text, { status }))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('requests', () => {
  it('encodes the search query', async () => {
    const fetch = respond(200, { stops: [] })
    await searchStops("c.so sant'anna & co")
    expect(fetch.mock.calls[0][0]).toBe("/api/stops?q=c.so+sant%27anna+%26+co&limit=20")
  })

  it('sends the position and radius of a nearby search', async () => {
    const fetch = respond(200, { stops: [] })
    await nearbyStops({ lat: 45.0626, lon: 7.679 }, 500)
    expect(fetch.mock.calls[0][0]).toBe('/api/stops/nearby?lat=45.0626&lon=7.679&radius=500')
  })

  it('encodes a full stop id in the path', async () => {
    const fetch = respond(200, { departures: [] })
    await getDepartures('2:S00219')
    expect(fetch.mock.calls[0][0]).toBe('/api/stops/2%3AS00219/departures?minutes=60&limit=30')
  })
})

describe('favorites', () => {
  it('sends changes as JSON', async () => {
    const fetch = respond(201, { id: 1 })
    await addFavorite('39', ['4', '15'])
    const [path, init] = fetch.mock.calls[0]
    expect(path).toBe('/api/favorites')
    expect(init).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'application/json' } })
    expect(JSON.parse(init.body)).toEqual({ stop: '39', lines: ['4', '15'] })
  })

  it('sends null to clear a label', async () => {
    const fetch = respond(200, { id: 1 })
    await updateFavorite(1, { label: null })
    expect(fetch.mock.calls[0][1]).toMatchObject({ method: 'PATCH', body: '{"label":null}' })
  })

  it('accepts an empty answer to a delete', async () => {
    respond(204, '')
    await expect(removeFavorite(1)).resolves.toBeUndefined()
  })
})

describe('push', () => {
  it('reads the public key', async () => {
    const fetch = respond(200, { public_key: 'BKey' })
    expect(await getPushKey()).toBe('BKey')
    expect(fetch.mock.calls[0][0]).toBe('/api/push/key')
  })

  it('reports a server without a key', async () => {
    respond(503, { error: { code: 'push_disabled', message: 'off' } })
    await expect(getPushKey()).rejects.toMatchObject({ status: 503, code: 'push_disabled' })
  })

  it('sends the subscription as the browser gives it', async () => {
    const fetch = respond(201, { id: 1 })
    const body = { endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'p', auth: 'a' } }
    await savePushSubscription(body)
    expect(fetch.mock.calls[0][0]).toBe('/api/push/subscriptions')
    expect(fetch.mock.calls[0][1]).toMatchObject({ method: 'POST', body: JSON.stringify(body) })
  })

  it('deletes by endpoint and sends the test without a body', async () => {
    const fetch = respond(204, null)
    await deletePushSubscription('https://e')
    expect(fetch.mock.calls[0][1]).toMatchObject({
      method: 'DELETE',
      body: JSON.stringify({ endpoint: 'https://e' }),
    })
    const test = respond(200, { channel: 'log', sent: 1, removed: 0, failed: 0 })
    expect((await sendTestNotification()).channel).toBe('log')
    expect(test.mock.calls[0][1]).toMatchObject({ method: 'POST', body: undefined })
  })
})

describe('trackings', () => {
  it('lists, reads, creates and deletes', async () => {
    const list = respond(200, { trackings: [{ id: 3, line: '4' }] })
    expect((await getTrackings())[0].id).toBe(3)
    expect(list.mock.calls[0][0]).toBe('/api/trackings')

    const one = respond(200, { id: 3, phase: 'tracking' })
    expect((await getTracking(3)).phase).toBe('tracking')
    expect(one.mock.calls[0][0]).toBe('/api/trackings/3')

    const create = respond(201, { id: 4, phase: 'waiting' })
    const body = { stop: 'gtt:39', trip_id: 'gtt:abc', alert_before_minutes: [10, 5], delay_alert_minutes: 3 }
    expect((await createTracking(body)).id).toBe(4)
    expect(create.mock.calls[0][0]).toBe('/api/trackings')
    expect(create.mock.calls[0][1]).toMatchObject({ method: 'POST', body: JSON.stringify(body) })

    const del = respond(204, null)
    await deleteTracking(4)
    expect(del.mock.calls[0][0]).toBe('/api/trackings/4')
    expect(del.mock.calls[0][1]).toMatchObject({ method: 'DELETE' })
  })

  it('reports a 404 as an ApiError', async () => {
    respond(404, { error: { code: 'not_found', message: 'gone' } })
    await expect(getTracking(9)).rejects.toMatchObject({ status: 404 })
  })
})

describe('errors', () => {
  it('reads the API error code and message', async () => {
    respond(404, { error: { code: 'stop_not_found', message: 'Stop gtt:999999 not found' } })
    const error = await getStop('999999').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 404, code: 'stop_not_found' })
  })

  it('copes with a body that is not the API format', async () => {
    respond(502, '<html>Bad gateway</html>')
    await expect(getStop('39')).rejects.toMatchObject({ status: 502, code: 'http_error' })
  })

  it('reports an unreachable server as a network error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    await expect(getStop('39')).rejects.toMatchObject({ status: 0, code: 'network' })
  })

  it('lets an aborted call through as it is', async () => {
    const abort = new DOMException('Aborted', 'AbortError')
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(abort))
    const controller = new AbortController()
    controller.abort()
    await expect(searchStops('porta', controller.signal)).rejects.toBe(abort)
  })
})

describe('stopParam', () => {
  it('uses the bare code for GTT and the full id otherwise', () => {
    expect(stopParam({ id: 'gtt:39', feed: 'gtt', code: '39' })).toBe('39')
    expect(stopParam({ id: '2:S00219', feed: '2', code: 'S00219' })).toBe('2:S00219')
    expect(stopParamFromId('gtt:39')).toBe('39')
    expect(stopParamFromId('2:S00219')).toBe('2:S00219')
  })
})

describe('isUnreachable', () => {
  it('is true without network or behind a failing proxy', () => {
    expect(isUnreachable(new ApiError(0, 'network', ''))).toBe(true)
    expect(isUnreachable(new ApiError(502, 'http_error', ''))).toBe(true)
    expect(isUnreachable(new ApiError(504, 'http_error', ''))).toBe(true)
  })

  it('is false when the server itself answered', () => {
    expect(isUnreachable(new ApiError(502, 'upstream_error', ''))).toBe(false)
    expect(isUnreachable(new ApiError(500, 'http_error', ''))).toBe(false)
    expect(isUnreachable(new Error('boom'))).toBe(false)
  })
})

describe('errorText', () => {
  it('explains the errors the screens can meet', () => {
    expect(errorText(new ApiError(0, 'network', ''))).toMatch(/connessione/)
    expect(errorText(new ApiError(503, 'index_not_ready', ''))).toMatch(/si sta scaricando/)
    expect(errorText(new ApiError(500, 'internal_error', ''))).toBe(
      'Qualcosa non ha funzionato (500). Riprova.',
    )
    expect(errorText(new Error('boom'))).toBe('Qualcosa non ha funzionato. Riprova.')
  })

  it('reads a proxy failure as an unreachable server', () => {
    expect(errorText(new ApiError(502, 'http_error', ''))).toBe(
      'Server non raggiungibile. Riprova tra poco.',
    )
    expect(errorText(new ApiError(502, 'upstream_error', ''))).toMatch(/orari non risponde/)
  })
})

describe('delays', () => {
  it('sends stop, line and time as query parameters', async () => {
    const body = { days: 0, average_seconds: null, worst_seconds: null, on_time_days: 0, recent: [] }
    const fetch = respond(200, body)
    expect(await getDelays('39', '9B', '08:05')).toEqual(body)
    expect(fetch.mock.calls[0][0]).toBe('/api/delays?stop=39&line=9B&time=08%3A05')
  })

  it('encodes a full stop id and a line with a plus', async () => {
    const fetch = respond(200, {})
    await getDelays('gtt:39', '68+', '23:59')
    expect(fetch.mock.calls[0][0]).toBe('/api/delays?stop=gtt%3A39&line=68%2B&time=23%3A59')
  })
})

describe('rules', () => {
  const input: RuleInput = {
    name: 'Casa',
    kind: 'summary',
    stop: 'gtt:39',
    days: ['mon', 'fri'],
    skip_holidays: true,
    config: { time: '07:40', lines: [], window_minutes: 30, max_departures: 6 },
  }

  it('lists and reads rules', async () => {
    let fetch = respond(200, { rules: [{ id: 1 }] })
    expect(await getRules()).toEqual([{ id: 1 }])
    expect(fetch.mock.calls[0][0]).toBe('/api/rules')
    fetch = respond(200, { id: 3 })
    await getRule(3)
    expect(fetch.mock.calls[0][0]).toBe('/api/rules/3')
  })

  it('creates and updates with the whole body', async () => {
    let fetch = respond(201, { id: 1 })
    await createRule(input)
    expect(fetch.mock.calls[0][0]).toBe('/api/rules')
    expect(fetch.mock.calls[0][1].method).toBe('POST')
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual(input)
    fetch = respond(200, { id: 1 })
    await updateRule(1, input)
    expect(fetch.mock.calls[0][0]).toBe('/api/rules/1')
    expect(fetch.mock.calls[0][1].method).toBe('PATCH')
  })

  it('turns a rule on or off', async () => {
    const fetch = respond(200, { id: 1 })
    await setRuleEnabled(1, false)
    expect(fetch.mock.calls[0][1].method).toBe('PATCH')
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ enabled: false })
  })

  it('pauses until a date, or without a body', async () => {
    let fetch = respond(200, { id: 1 })
    await pauseRule(1, '2026-12-10')
    expect(fetch.mock.calls[0][0]).toBe('/api/rules/1/pause')
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ until: '2026-12-10' })
    fetch = respond(200, { id: 1 })
    await pauseRule(1)
    expect(fetch.mock.calls[0][1].body).toBeUndefined()
  })

  it('resumes, tests and deletes', async () => {
    let fetch = respond(200, { id: 1 })
    await resumeRule(1)
    expect(fetch.mock.calls[0][0]).toBe('/api/rules/1/resume')
    expect(fetch.mock.calls[0][1].method).toBe('POST')

    fetch = respond(200, { channel: 'log', sent: 0, removed: 0, failed: 0, title: 't', body: 'b' })
    expect((await testRule(1)).title).toBe('t')
    expect(fetch.mock.calls[0][0]).toBe('/api/rules/1/test')

    fetch = respond(204, null)
    await expect(deleteRule(1)).resolves.toBeUndefined()
    expect(fetch.mock.calls[0][1].method).toBe('DELETE')
  })

  it('explains an unknown rule', async () => {
    respond(404, { error: { code: 'rule_not_found', message: 'no' } })
    const error = await getRule(9).catch((e: unknown) => e)
    expect(errorText(error)).toBe('Questa regola non esiste più.')
  })

})

describe('notification log', () => {
  it('asks for the last rows', async () => {
    const fetch = respond(200, { notifications: [{ id: 7 }] })
    expect(await getNotificationLog(20)).toEqual([{ id: 7 }])
    expect(fetch.mock.calls[0][0]).toBe('/api/notifications?limit=20')
  })
})

describe('expired Access session', () => {
  function stubOpaqueRedirect() {
    const fetch = vi.fn().mockResolvedValue({ type: 'opaqueredirect', ok: false, status: 0 })
    vi.stubGlobal('fetch', fetch)
    const store = new Map<string, string>()
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    })
    const assign = vi.fn()
    vi.stubGlobal('location', { assign })
    return { fetch, store, assign }
  }

  it('asks fetch not to follow redirects', async () => {
    const fetch = respond(200, { stops: [] })
    await searchStops('a')
    expect(fetch.mock.calls[0][1].redirect).toBe('manual')
  })

  it('goes to /accesso once, then reports the expired access', async () => {
    const { assign, store } = stubOpaqueRedirect()
    void getStop('39') // never settles: the page is reloading
    await new Promise((r) => setTimeout(r, 0))
    expect(assign).toHaveBeenCalledWith('/accesso')
    expect(assign).toHaveBeenCalledTimes(1)
    expect(store.size).toBe(1)

    const error = await getStop('39').catch((e) => e)
    expect(assign).toHaveBeenCalledTimes(1)
    expect(error).toBeInstanceOf(ApiError)
    expect(isUnreachable(error)).toBe(false)
    expect(errorText(error)).toBe('Accesso scaduto: ricarica la pagina')
  })

  it('does not navigate when sessionStorage throws', async () => {
    const { assign } = stubOpaqueRedirect()
    const broken = () => {
      throw new Error('denied')
    }
    vi.stubGlobal('sessionStorage', { getItem: broken, setItem: broken, removeItem: broken })
    const error = await getStop('39').catch((e) => e)
    expect(assign).not.toHaveBeenCalled()
    expect(errorText(error)).toBe('Accesso scaduto: ricarica la pagina')
  })

  it('clears the flag after a successful response', async () => {
    const { store } = stubOpaqueRedirect()
    store.set('accessReloaded', '1')
    respond(200, { stops: [] })
    await searchStops('a')
    expect(store.size).toBe(0)
  })
})
