# Phase 3, step 8: health alerts

Written on 2026-12-10 while the user was away (see the step 7 plan): decisions not covered by `phase-3.md` are taken here and listed in the report for the user to confirm.

Scope (phase-3.md sections 8, 12, 14): notifications when OpenTripPlanner is down, recovers or changes its schema; when GTT's real-time feeds are down and recover; when the nightly stop sync or the GTT static data check keeps failing. Not in scope: delay history (step 9), any change on the Info screen.

## Verified facts

- `UpstreamHealth` (`src/upstream/health.rs`) keeps `ok`, `last_success`, `last_failure`, `last_error`, `consecutive_failures`; no "failing since". One instance per source: OpenTripPlanner (`UpstreamClient::health`, `src/upstream/mod.rs:89`), GTT trip updates and GTT alerts (`src/gtt/mod.rs:92,97`), GTT static data (`src/gtt/static_data.rs:94`). `/api/status` shows the OpenTripPlanner one (`src/api/status.rs:92`).
- Every OpenTripPlanner call goes through `query_with_timeout`, which records the outcome after one retry of transient failures (`src/upstream/mod.rs:130-150`).
- GraphQL errors become `UpstreamError::GraphQl(String)` (`src/upstream/mod.rs:31,175`). A schema problem answers `errorType: "ValidationError"`: checked on 2026-12-10 against the real endpoint with `{ feeds { nope } }`.
- A light probe works: `query Probe { feeds { feedId } }` answers `{"data":{"feeds":[{"feedId":"2"},…,{"feedId":"gtt"}]}}` (checked 2026-12-10).
- The stop sync retries forever with delays 5 min, 15 min, then every hour (`src/stops/sync.rs:44-88,118`); it records nothing apart from the upstream health shared with departures. The static data check has the same retry loop and its own health (`src/gtt/static_data.rs:126,299`).
- `send_and_log` sends and writes the `notifications` log with `rule_id` optional and a `kind` (`src/scheduler/mod.rs:285`); `system` was reserved as a kind in step 5 (`docs/plan/steps/phase-3-step-5.md`, item 6).
- `UPSTREAM_DOWN_ALERT_MINUTES` (default 5) is in the phase plan (section 12) but not in `src/config.rs`.

## Decisions

1. **A health monitor of its own**, `src/health_alerts.rs` (pure evaluation) plus a background task spawned in `main.rs`, ticking every 30 seconds. Not inside the scheduler tick: it shares no state with rules, and a slow probe must not delay rules.
2. **`failing_since`** added to `HealthSnapshot`: the time of the first failure after the last success, cleared on success. "Down" means `ok == false` and `failing_since <= now - UPSTREAM_DOWN_ALERT_MINUTES`.
3. **Probe**: when the last OpenTripPlanner call (success or failure) is older than 5 minutes, the monitor sends `query Probe { feeds { feedId } }` through the client, so its outcome is recorded like any call. No probe for GTT feeds: the alerts feed is read every 5 minutes, and trip updates only matter when used.
4. **Schema changed**: GraphQL errors with `errorType` (or `extensions.classification`) `ValidationError` become a new `UpstreamError::Schema(String)`, not retried. The monitor alerts at once when the last OpenTripPlanner error is a schema error, once until a success.
5. **Sources and thresholds**: OpenTripPlanner (down after 5 minutes, recovered, schema); GTT trip updates and GTT alerts (down after 5 minutes, recovered; informative, since departures fall back to OpenTripPlanner); stop sync and GTT static data (failing for 24 hours in a row, then recovered). "Two nightly syncs in a row" of the phase plan becomes "24 hours of failures": with retries every hour, a whole day of failures spans the next nightly window. The stop sync gets its own `UpstreamHealth`, written by its loop.
6. **One alert per episode**: per source the monitor remembers `Up`, `Down` (alert sent) or `Schema` (alert sent); a recovery is sent only after an alert. Kept in memory: after a restart while a source is still down, the alert is sent again once the threshold passes (simple; the alternative, a table, costs a migration for a rare case).
7. **Messages** (Italian, decision J), kind `system`, `rule_id` empty, url `/info`, tag `health-{source}` so a recovery replaces its alert:
   - OpenTripPlanner down: `⚠️ Orari non disponibili` / `Muoversi a Torino non risponde dalle 7:42: partenze, riepiloghi e corse seguite sono fermi.`; recovered: `✅ Orari di nuovo disponibili` / `Muoversi a Torino risponde di nuovo (fermo dalle 7:42 alle 8:10).`
   - Schema: `🛠️ Muoversi a Torino è cambiato` / `Le richieste vengono rifiutate: il servizio va aggiornato.` plus the first error message, cut to fit.
   - GTT trip updates: `ℹ️ Previsioni GTT non disponibili` / `Dalle 7:42 si usano gli orari di Muoversi a Torino.`; recovered `ℹ️ Previsioni GTT di nuovo disponibili`.
   - GTT alerts: `ℹ️ Avvisi GTT non disponibili` / `Dalle 7:42 gli avvisi di servizio non si aggiornano.`; recovered `ℹ️ Avvisi GTT di nuovo disponibili`.
   - Stop sync: `⚠️ Aggiornamento fermate non riuscito` / `Fallisce da un giorno: fermate nuove o cambiate potrebbero mancare.`; recovered `✅ Fermate aggiornate`.
   - GTT static data: `ℹ️ Dati GTT non aggiornati` / `Il controllo dei dati statici fallisce da un giorno: gli avvisi delle fermate nuove potrebbero mancare.`; recovered `ℹ️ Dati GTT aggiornati`.
8. **Setting** `UPSTREAM_DOWN_ALERT_MINUTES` (default 5, from 1 to 120) in `src/config.rs`. With GTT disabled (`GTT_REALTIME_URL` or `GTT_GTFS_URL` empty) its sources are not watched.
9. With no device subscribed the notifier still logs (as today): the log is how the alerts are seen on the Mac.

## Pitfalls

- Times in messages are Europe/Rome.
- The probe must not count as "traffic" forever: it is sent only after 5 quiet minutes, so at most once every 5 minutes.
- `Schema` must not be retried (it is not transient) and must still mark the source as failing.
- A send failure (`NotifyError`) must not flip the state: the alert is retried at the next tick.
- Tests must not sleep: the monitor takes `now` and snapshots; the task is a thin loop.

## Done criteria

- Unit tests of the pure evaluation: each source, threshold not reached, down once, recovery only after an alert, schema at once, send failure retried, GTT off.
- `UpstreamClient` test (`wiremock`): a `ValidationError` body gives `UpstreamError::Schema`, not retried; probe query.
- `failing_since` covered in `health.rs` tests; the stop sync loop records into its health.
- `just check` passes. Docs: `docs/user/` (configuration variable, the notifications list), `docs/architecture.md`, chapter `docs/development/21-health-alerts.md`, `phase-3.md` step 8 marked done.
- By hand: with `UPSTREAM_URL` pointed at a closed port on a data copy, the alert appears in `GET /api/notifications` after the threshold, and the recovery after pointing it back (restart with a short threshold).

## Agent tasks (Sonnet, effort medium)

1. Everything above in one task (the parts share `health.rs` and `main.rs`): files `src/upstream/{mod,health}.rs`, `src/health_alerts.rs`, `src/lib.rs`, `src/main.rs`, `src/config.rs`, `src/stops/sync.rs`, tests. Docs by the session.

## Commit split (proposed)

| Type and scope | Subject | Covers |
|---|---|---|
| `docs(plan)` | plan phase 3 step 8, health alerts | this file |
| `feat(health)` | notify when upstreams fail and recover | code, tests, docs, chapter 21, phase-3.md |

## Report (2026-12-10)

**Built.** `failing_since` and `schema_error` in `HealthSnapshot`, `UpstreamError::Schema`, the probe, `src/health_alerts.rs` (pure `Monitor`, messages, task every 30 s), `sync_attempt` with the stop sync's own health, `UPSTREAM_DOWN_ALERT_MINUTES`. Checked: `just check`; by hand on a copy of the data folder with unreachable `UPSTREAM_URL` and `GTT_REALTIME_URL` and a 1-minute threshold: "⚠️ Orari non disponibili" and "ℹ️ Previsioni GTT non disponibili" logged once each, kind `system`, url `/info`, times in Rome. One Opus review found a real defect (a single failure counted as "down": GTT's trip updates are read only on demand) and a false recovery during a schema episode (the probe's success); fixed with a missing test for the stop sync; a second round on the fixes found them correct and one rare edge, now in the backlog.

**Where the plan was wrong.**
- "Down" needs failures that span the threshold, not only a first failure older than it.
- The probe's success must not end a schema episode.
- Recovery messages needed bodies, not only titles (short Italian bodies added by the implementer).

**For the next work.** Recoveries cannot be tried by hand without a proxy in front of the real service (the state is in memory). The rare schema edge is in `docs/backlog.md`.
