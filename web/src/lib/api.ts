/**
 * Calls to the backend API (docs/user/api.md). The types mirror the Rust structs that the
 * server serializes: `StopInfo` and `LineRef` in `src/stops/mod.rs`, `DeparturesResponse`
 * in `src/api/stops.rs`, `Departure` in `src/departures.rs`, `Alert` in `src/gtt/alerts.rs`.
 */

export interface LineRef {
  id: string
  /** As people know it: `4`, `9B`, `M1`. Always a string. */
  name: string
  mode: string | null
}

export interface StopInfo {
  /** Full id, the key everywhere: `gtt:39`. */
  id: string
  feed: string
  code: string
  name: string
  description: string | null
  lat: number
  lon: number
  mode: string | null
  lines: LineRef[]
}

/** A stop of `GET /api/stops/nearby` (`NearbyStop` in `src/stops/search.rs`). */
export interface NearbyStop extends StopInfo {
  /** Straight-line distance in meters. */
  distance_m: number
}

export interface Departure {
  line: string
  mode: string | null
  headsign: string | null
  /** ISO 8601 with the Rome offset, e.g. `2026-10-29T17:24:00+01:00`. */
  scheduled: string
  /** The time to rely on; equals `scheduled` when `realtime` is false. */
  expected: string
  /** Negative when early. */
  delay_seconds: number
  realtime: boolean
  canceled: boolean
  trip_id: string
  /** Where `expected` comes from: GTT's own prediction, OpenTripPlanner's, or the timetable. */
  source: 'gtt' | 'otp' | 'scheduled'
  /** Whole minutes until `expected`, never negative, as of `generated_at`. */
  minutes: number
}

/** A GTT service alert: a detour, a limited line, a suspended stop. Texts are GTT's own. */
export interface Alert {
  id: string
  title: string
  description: string | null
  /** GTT's page about it, `http` or `https` only. */
  url: string | null
  /** The lines it names, sorted; empty when it names none. */
  lines: LineRef[]
  /** The active period that includes now; `null` when open-ended. */
  start: string | null
  end: string | null
}

export interface DeparturesResponse {
  stop: { id: string; code: string; name: string }
  generated_at: string
  /** When the server received the data from the upstream. */
  fetched_at: string
  /** The upstream is failing and these are the last good data. */
  stale: boolean
  departures: Departure[]
  /** GTT's active alerts for the stop, whatever the line filter. Missing in data saved
   * offline by versions before 0.3.0. */
  alerts?: Alert[]
}

/** A favorite as `GET /api/favorites` returns it (`FavoriteView` in `src/api/favorites.rs`). */
export interface Favorite {
  id: number
  stop_id: string
  /** The name chosen by the user; `null` shows the stop name. */
  label: string | null
  /** Lines to show; empty for all. */
  lines: string[]
  position: number
  created_at: string
  /** `null` when the stop is not in the index (see `missing`). */
  stop: StopInfo | null
  /** A sync removed the stop. */
  missing: boolean
}

export interface FavoriteDepartures extends Favorite {
  departures: Departure[]
  stale: boolean
  /** Why this favorite has no departures; the others are not affected. */
  error: { code: string; message: string } | null
}

/** Response of `GET /api/status` (`StatusResponse` in `src/api/status.rs`). */
export interface Status {
  version: string
  time: string
  upstream: {
    /** `null` before the first call to the upstream. */
    ok: boolean | null
    last_success: string | null
    last_failure: string | null
    last_error: string | null
    consecutive_failures: number
  }
  /** `null` until the first stop sync. */
  stop_index: { synced_at: string; count: number } | null
  /** GTT's real-time data; `null` when the server has it disabled. */
  gtt: {
    trip_updates: Status['upstream']
    /** The last trip updates read; `null` until the first success. */
    feed: { runs: number; newest_update: string | null } | null
    /** Today's comparison with OpenTripPlanner, one entry per run and stop. */
    comparison: {
      date: string
      used: number
      mismatches: number
      compared: number
      median_difference_seconds: number | null
    }
    alerts: {
      feed: Status['upstream']
      /** The last alerts read; `null` until the first success. */
      read: { read_at: string; alerts: number; unknown_stops: number } | null
    }
    /** GTT's static data (`stops.txt`); `null` when the server has it disabled. */
    static_data: {
      download: Status['upstream']
      /** `null` until the first download. */
      data: {
        checked_at: string
        /** The archive's `Last-Modified`: when GTT built it. */
        version: string | null
        stops: number
      } | null
    } | null
  } | null
}

/** How far ahead the stop screen looks, and how many rows it shows at most. */
export const DEPARTURES_MINUTES = 60
export const DEPARTURES_LIMIT = 30

/**
 * A failed call. `code` is the API's error code (`stop_not_found`, `upstream_timeout`, ...),
 * or `network` when the server could not be reached at all.
 */
export class ApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  /** Sent as JSON. */
  body?: unknown
  signal?: AbortSignal
}

const ACCESS_RELOAD_KEY = 'accessReloaded'

/** The "already redirected once" flag; returns whether storage worked (`get`: whether set). */
function accessFlag(action: 'get' | 'set' | 'clear'): boolean {
  try {
    if (action === 'set') sessionStorage.setItem(ACCESS_RELOAD_KEY, '1')
    else if (action === 'clear') sessionStorage.removeItem(ACCESS_RELOAD_KEY)
    else return sessionStorage.getItem(ACCESS_RELOAD_KEY) !== null
    return true
  } catch {
    return false
  }
}

async function request<T>(
  path: string,
  { method = 'GET', body, signal }: RequestOptions = {},
): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  let response: Response
  try {
    response = await fetch(path, {
      method,
      signal,
      headers,
      // Cloudflare Access answers an expired session with a redirect to its login.
      redirect: 'manual',
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch (error) {
    // An aborted call is not a failure: the caller asked for it and ignores it.
    if (signal?.aborted) throw error
    throw new ApiError(0, 'network', 'Server non raggiungibile')
  }
  if (response.type === 'opaqueredirect') {
    // Not "offline": go once to `/accesso` (the server answers 303 to `/`; the service worker
    // does not cache it) so Access shows its login. A second one in a row, or storage that
    // cannot hold the flag, means no navigation: say so instead of looping.
    if (!accessFlag('get') && accessFlag('set')) {
      location.assign('/accesso')
      return new Promise<T>(() => {})
    }
    throw new ApiError(0, 'access_expired', 'Accesso scaduto')
  }
  if (response.ok) accessFlag('clear')
  if (!response.ok) {
    // Errors are `{"error": {"code", "message"}}`; anything else (a proxy's HTML page) is
    // reported by its status alone.
    const answer = await response.json().catch(() => null)
    const error = answer?.error
    throw new ApiError(
      response.status,
      typeof error?.code === 'string' ? error.code : 'http_error',
      typeof error?.message === 'string' ? error.message : `HTTP ${response.status}`,
    )
  }
  // 204 No Content (a delete) has no body to read.
  return response.status === 204 ? (undefined as T) : response.json()
}

function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  return request(path, { signal })
}

export async function searchStops(query: string, signal?: AbortSignal): Promise<StopInfo[]> {
  const params = new URLSearchParams({ q: query, limit: '20' })
  const response = await get<{ stops: StopInfo[] }>(`/api/stops?${params}`, signal)
  return response.stops
}

/** Stops within `radius` meters of a point, nearest first. */
export async function nearbyStops(
  position: { lat: number; lon: number },
  radius: number,
  signal?: AbortSignal,
): Promise<NearbyStop[]> {
  const params = new URLSearchParams({
    lat: String(position.lat),
    lon: String(position.lon),
    radius: String(radius),
  })
  return (await get<{ stops: NearbyStop[] }>(`/api/stops/nearby?${params}`, signal)).stops
}

export function getStop(stop: string, signal?: AbortSignal): Promise<StopInfo> {
  return get(`/api/stops/${encodeURIComponent(stop)}`, signal)
}

export function getDepartures(stop: string, signal?: AbortSignal): Promise<DeparturesResponse> {
  const params = new URLSearchParams({
    minutes: String(DEPARTURES_MINUTES),
    limit: String(DEPARTURES_LIMIT),
  })
  return get(`/api/stops/${encodeURIComponent(stop)}/departures?${params}`, signal)
}

export function getStatus(signal?: AbortSignal): Promise<Status> {
  return get('/api/status', signal)
}

/** Departures per favorite on the home screen. */
export const HOME_DEPARTURES = 3

export async function getFavorites(signal?: AbortSignal): Promise<Favorite[]> {
  return (await get<{ favorites: Favorite[] }>('/api/favorites', signal)).favorites
}

export async function getFavoritesDepartures(signal?: AbortSignal) {
  const params = new URLSearchParams({ limit: String(HOME_DEPARTURES) })
  return get<{ generated_at: string; favorites: FavoriteDepartures[] }>(
    `/api/favorites/departures?${params}`,
    signal,
  )
}

export function addFavorite(stop: string, lines: string[]): Promise<Favorite> {
  return request('/api/favorites', { method: 'POST', body: { stop, lines } })
}

/** Changes only the fields given; `label: null` goes back to the stop name. */
export function updateFavorite(
  id: number,
  changes: { label?: string | null; lines?: string[]; position?: number },
): Promise<Favorite> {
  return request(`/api/favorites/${id}`, { method: 'PATCH', body: changes })
}

export function removeFavorite(id: number): Promise<void> {
  return request(`/api/favorites/${id}`, { method: 'DELETE' })
}

/** The browser's `PushSubscription.toJSON()`, as `POST /api/push/subscriptions` takes it. */
export interface PushSubscriptionBody {
  endpoint: string
  expirationTime?: number | null
  keys: { p256dh: string; auth: string }
}

/** Response of `POST /api/notifications/test` (`SendReport` plus the channel in use). */
export interface TestNotificationResult {
  /** `webpush`, or `log` when the server has no VAPID key. */
  channel: 'webpush' | 'log'
  sent: number
  removed: number
  failed: number
}

/** The server's VAPID public key (base64url); `push_disabled` (503) when it has none. */
export async function getPushKey(signal?: AbortSignal): Promise<string> {
  return (await get<{ public_key: string }>('/api/push/key', signal)).public_key
}

/** Saves this device's subscription; sending the same endpoint again updates it. */
export function savePushSubscription(subscription: PushSubscriptionBody): Promise<unknown> {
  return request('/api/push/subscriptions', { method: 'POST', body: subscription })
}

/** Forgets a subscription; the server answers 204 also when it does not know it. */
export function deletePushSubscription(endpoint: string): Promise<void> {
  return request('/api/push/subscriptions', { method: 'DELETE', body: { endpoint } })
}

/** Sends a test notification to every subscribed device. */
export function sendTestNotification(): Promise<TestNotificationResult> {
  return request('/api/notifications/test', { method: 'POST' })
}

export type TrackingSource = 'gtt' | 'otp' | 'scheduled'

/** A row of `GET /api/trackings`. `id` is the id of the underlying rule. */
export interface TrackingSummary {
  id: number
  line: string
  headsign: string | null
  stop: { id: string; code: string; name: string }
  scheduled: string | null
  expected: string | null
  delay_seconds: number | null
  source: TrackingSource | null
  phase: 'searching' | 'tracking'
  recurring: boolean
}

export type TrackingPhase =
  | 'waiting'
  | 'searching'
  | 'tracking'
  | 'done'
  | 'cancelled'
  | 'not_found'
  | 'stopped'
  | 'failed'

export interface TrackingEvent {
  kind: 'reminder' | 'delay' | 'cancelled' | 'not_found'
  minutes: number | null
  text: string
  sent_at: string
}

/** `GET /api/trackings/{id}`. */
export interface TrackingDetail {
  id: number
  recurring: boolean
  phase: TrackingPhase
  line: string
  headsign: string | null
  stop: { id: string; code: string; name: string }
  scheduled: string | null
  expected: string | null
  delay_seconds: number | null
  source: TrackingSource | null
  checked_at: string | null
  vehicle: { label: string; stops_away: number | null; updated_at: string } | null
  events: TrackingEvent[]
  /** Reminder thresholds not yet sent, descending. */
  planned_reminders: number[]
  delay_alert_minutes: number
}

/** Body of `POST /api/trackings`. */
export interface TrackRequest {
  stop: string
  trip_id: string
  alert_before_minutes?: number[]
  delay_alert_minutes?: number
}

export async function getTrackings(signal?: AbortSignal): Promise<TrackingSummary[]> {
  return (await get<{ trackings: TrackingSummary[] }>('/api/trackings', signal)).trackings
}

export function getTracking(id: number | string, signal?: AbortSignal): Promise<TrackingDetail> {
  return get(`/api/trackings/${encodeURIComponent(String(id))}`, signal)
}

/** Follows a run; 201 when new, 200 when it replaced an earlier one for the same run. */
export function createTracking(body: TrackRequest): Promise<TrackingDetail> {
  return request('/api/trackings', { method: 'POST', body })
}

export function deleteTracking(id: number | string): Promise<void> {
  return request(`/api/trackings/${encodeURIComponent(String(id))}`, { method: 'DELETE' })
}

/** Delays of the last 90 days for a line at a stop, around a scheduled time (`HH:MM`, Rome). */
export function getDelays(
  stop: string,
  line: string,
  time: string,
  signal?: AbortSignal,
): Promise<Delays> {
  const params = new URLSearchParams({ stop, line, time })
  return get(`/api/delays?${params}`, signal)
}

export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'
export type RuleKind = 'summary' | 'track'

/** `config` of a summary rule (`SummaryConfig` in `src/rules/mod.rs`). */
export interface SummaryConfig {
  /** `HH:MM`, Europe/Rome. */
  time: string
  /** Empty means all lines. */
  lines: string[]
  window_minutes: number
  max_departures: number
}

/** `config` of a tracking rule (`TrackConfig` in `src/rules/mod.rs`). */
export interface TrackConfig {
  line: string
  /** `HH:MM`, Europe/Rome. */
  scheduled_time: string
  tolerance_minutes: number
  watch_from_minutes: number
  /** Longest first. */
  alert_before_minutes: number[]
  delay_alert_minutes: number
  /** One-off trackings only; never sent back. */
  trip_id?: string
}

/** What a rule does today (`Day` in `src/rules/schedule.rs`). */
export type RuleDay =
  | { status: 'due'; at: string }
  | { status: 'not_scheduled' }
  | { status: 'holiday'; holiday: string }
  /** `until` is a date `YYYY-MM-DD`, that day included. */
  | { status: 'paused'; until: string }
  | { status: 'disabled' }

export type RuleToday = RuleDay & {
  /** `null` while today has no run yet. */
  run: { status: RunStatus; updated_at: string } | null
}

/**
 * A run's status as the scheduler wrote it: a summary's (`running`, `pending`, `sent`) or a
 * tracking's (`searching`, `tracking`, `done`, `cancelled`, `not_found`, `stopped`), and
 * `skipped` or `failed` for both.
 */
export type RunStatus =
  | 'running'
  | 'pending'
  | 'sent'
  | 'searching'
  | 'tracking'
  | 'done'
  | 'cancelled'
  | 'not_found'
  | 'stopped'
  | 'skipped'
  | 'failed'

interface RuleBase {
  id: number
  name: string
  enabled: boolean
  stop_id: string
  days: Weekday[]
  skip_holidays: boolean
  /** Date `YYYY-MM-DD`, that day included. */
  paused_until: string | null
  created_at: string
  updated_at: string
  /** `null` when the stop is not in the index (see `missing`). */
  stop: StopInfo | null
  missing: boolean
  today: RuleToday
  /** Next occurrence; `null` when the rule is off. */
  next: string | null
}

/** Past delays of a run at a stop (`GET /api/delays`); the averages are `null` with no days. */
export interface Delays {
  days: number
  average_seconds: number | null
  worst_seconds: number | null
  /** Days with a delay under a minute, early runs included. */
  on_time_days: number
  /** Last 10 days, newest first; only on `/api/delays`, not on rules. */
  recent: { date: string; delay_seconds: number; source: TrackingSource }[]
}

/** A rule as `GET /api/rules` returns it (`RuleView` in `src/api/rules.rs`). */
export type Rule = RuleBase &
  (
    | { kind: 'summary'; config: SummaryConfig }
    /** `delays` has no `recent` here. */
    | { kind: 'track'; config: TrackConfig; delays?: Omit<Delays, 'recent'> }
  )

/** Body of `POST /api/rules`, and of `PATCH /api/rules/{id}` (which replaces `config` whole). */
export type RuleInput = {
  name: string
  /** Code (`39`) or full id (`gtt:39`). */
  stop: string
  days: Weekday[]
  skip_holidays: boolean
} & (
  | { kind: 'summary'; config: SummaryConfig }
  | { kind: 'track'; config: Omit<TrackConfig, 'trip_id'> }
)

/** Response of `POST /api/rules/{id}/test`: the notification test plus what was sent. */
export interface RuleTestResult extends TestNotificationResult {
  title: string
  body: string
}

/** A row of `GET /api/notifications` (the log of what was sent). */
export interface NotificationRecord {
  id: number
  /** `null` when the rule was deleted. */
  rule_id: number | null
  rule_name: string | null
  kind: string
  title: string
  body: string
  url: string
  channel: string
  /** Devices reached; 0 means none was. */
  sent: number
  removed: number
  failed: number
  sent_at: string
}

export async function getRules(signal?: AbortSignal): Promise<Rule[]> {
  return (await get<{ rules: Rule[] }>('/api/rules', signal)).rules
}

export function getRule(id: number | string, signal?: AbortSignal): Promise<Rule> {
  return get(`/api/rules/${encodeURIComponent(String(id))}`, signal)
}

export function createRule(body: RuleInput): Promise<Rule> {
  return request('/api/rules', { method: 'POST', body })
}

export function updateRule(id: number | string, body: RuleInput): Promise<Rule> {
  return request(`/api/rules/${encodeURIComponent(String(id))}`, { method: 'PATCH', body })
}

/** Turns a rule on or off. */
export function setRuleEnabled(id: number | string, enabled: boolean): Promise<Rule> {
  return request(`/api/rules/${encodeURIComponent(String(id))}`, {
    method: 'PATCH',
    body: { enabled },
  })
}

export function deleteRule(id: number | string): Promise<void> {
  return request(`/api/rules/${encodeURIComponent(String(id))}`, { method: 'DELETE' })
}

/** Skips the rule up to `until` (`YYYY-MM-DD`, included); without it the rule is turned off. */
export function pauseRule(id: number | string, until?: string): Promise<Rule> {
  return request(`/api/rules/${encodeURIComponent(String(id))}/pause`, {
    method: 'POST',
    body: until === undefined ? undefined : { until },
  })
}

/** Turns the rule on and ends its pause. */
export function resumeRule(id: number | string): Promise<Rule> {
  return request(`/api/rules/${encodeURIComponent(String(id))}/resume`, { method: 'POST' })
}

/** Sends the rule's notification now, whatever its days or pause. */
export function testRule(id: number | string): Promise<RuleTestResult> {
  return request(`/api/rules/${encodeURIComponent(String(id))}/test`, { method: 'POST' })
}

/** The log of sent notifications, newest first. */
export async function getNotificationLog(
  limit: number,
  signal?: AbortSignal,
): Promise<NotificationRecord[]> {
  const params = new URLSearchParams({ limit: String(limit) })
  return (
    await get<{ notifications: NotificationRecord[] }>(`/api/notifications?${params}`, signal)
  ).notifications
}

/**
 * How a stop is written in the app's paths: the bare code for GTT (`/fermata/39`), the
 * full id for other companies, whose codes would clash with GTT's.
 */
export function stopParam(stop: Pick<StopInfo, 'id' | 'feed' | 'code'>): string {
  return stop.feed === 'gtt' ? stop.code : stop.id
}

/** The same from the full id alone (`gtt:39` → `39`), for a stop no longer in the index. */
export function stopParamFromId(id: string): string {
  return id.startsWith('gtt:') ? id.slice('gtt:'.length) : id
}

/**
 * The server could not be reached at all: no network, or a proxy in front of it answered
 * instead (a 502–504 without the API's error format: Vite in development, Nginx once
 * deployed). Screens then show the last data they kept.
 */
export function isUnreachable(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false
  if (error.code === 'network') return true
  return error.code === 'http_error' && error.status >= 502 && error.status <= 504
}

/** What to tell the user about a failed call, in Italian. */
export function errorText(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Qualcosa non ha funzionato. Riprova.'
  if (error.code !== 'network' && isUnreachable(error)) {
    return 'Server non raggiungibile. Riprova tra poco.'
  }
  switch (error.code) {
    case 'network':
      return 'Server non raggiungibile: controlla la connessione.'
    case 'stop_not_found':
      return 'Questa fermata non esiste.'
    case 'index_not_ready':
      return "L'elenco delle fermate si sta scaricando: riprova tra un minuto."
    case 'upstream_timeout':
      return 'Il servizio degli orari è lento a rispondere. Riprova.'
    case 'upstream_error':
      return 'Il servizio degli orari non risponde. Riprova tra poco.'
    case 'access_expired':
      return 'Accesso scaduto: ricarica la pagina'
    case 'trip_not_found':
      return 'Questa corsa non si trova più.'
    case 'push_disabled':
      return 'Le notifiche non sono attive sul server.'
    case 'rule_not_found':
      return 'Questa regola non esiste più.'
    default:
      return `Qualcosa non ha funzionato (${error.status || error.code}). Riprova.`
  }
}
