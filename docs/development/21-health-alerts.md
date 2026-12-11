# 21. Health notifications

Phase 3, step 8. Plan: [../plan/steps/phase-3-step-8.md](../plan/steps/phase-3-step-8.md).

## Goal

When Muoversi a Torino, GTT's feeds, the stop sync or the GTT static data stop working, the phone is told once, and again when they work again. Until now a failure was visible only in `/api/status` and in the logs, which nobody reads while waiting for a bus.

## Decisions

| Decision | Why |
|----------|-----|
| **A task of its own**, every 30 seconds, not inside the scheduler tick | It shares no state with rules, and a slow probe must not delay a summary |
| **`failing_since`** in every health snapshot | "Down for 5 minutes" needs when the failures started, not how many there were: calls are irregular |
| **A probe** (`{ feeds { feedId } }`) after 5 quiet minutes | Without traffic (at night, no rules) the health would stay "ok" forever |
| **`UpstreamError::Schema`** for GraphQL `ValidationError` | A schema change needs a code fix: it is alerted at once and never retried |
| **24 hours of failures** for the stop sync and the static data, instead of "two nightly syncs" | Both retry every hour after a failure, so a whole day of failures spans the next nightly window; it needs no count of nights |
| **State in memory** | A table would cost a migration for a rare case: after a restart while still down the alert comes again |
| **Tag `health-{source}`** | The recovery replaces its alert on the phone |

## Files

| File | Role |
|------|------|
| `src/upstream/health.rs` | `failing_since` and `schema_error` in `HealthSnapshot` |
| `src/upstream/mod.rs`, `queries.rs` | `UpstreamError::Schema`, `UpstreamClient::probe`, `PROBE` |
| `src/health_alerts.rs` | `Monitor` (pure), the messages, `probe_due`, `tick`, `spawn` |
| `src/stops/sync.rs`, `src/main.rs` | `sync_attempt` records each stop sync into its own health; the task is spawned with every source |
| `src/config.rs`, `.env.example` | `UPSTREAM_DOWN_ALERT_MINUTES` |
| `tests/health_alerts.rs` | schema detection and no retry, the probe, a tick with a failing notifier and the real log |

## How the code works

Each source keeps a `State`: `Up`, `Down { since }` or `Schema { since }`. At every tick `Monitor::evaluate` compares it with the source's snapshot:

```rust
        match (snapshot.ok, state) {
            (Some(true), State::Down { since } | State::Schema { since }) => {
                let until = snapshot.last_success.unwrap_or(now);
                build(recovery(source, since, until), State::Up)
            }
```

A success after an alert gives the recovery; a schema error gives its alert at once; failures that span the threshold (the first one, and another at least the threshold later) give the "down" alert. Anything else (still down, already told, never alerted) gives nothing. `evaluate` only proposes a `Due`: `tick` sends it with `send_and_log` (kind `system`, no rule) and calls `commit` only when the send worked, so a failed send is tried again at the next tick.

## Tests

- Unit (`src/health_alerts.rs`): each source, threshold not reached, one alert per episode, recovery only after an alert, schema at once, GTT off.
- `tests/health_alerts.rs`: a `ValidationError` body (in `errorType` or `extensions.classification`) gives `Schema` with one request only; the probe's body; a tick whose notifier fails once, then succeeds: one row of kind `system` in the log; a successful probe does not clear a schema error; `sync_attempt` records a failure and a success.
- `failing_since` in `src/upstream/health.rs`; `/api/status` shows it (`tests/status.rs`).

## Check it by hand

Start on a copy of the data folder with unreachable sources and a short threshold:

```bash
DATA_DIR=/tmp/data-copy UPSTREAM_URL=http://127.0.0.1:9/graphql GTT_REALTIME_URL=http://127.0.0.1:9/rt UPSTREAM_DOWN_ALERT_MINUTES=1 cargo run
```

After about five minutes (the probe runs every five quiet minutes, and two failures must span the threshold) `curl -s localhost:8080/api/notifications` lists "⚠️ Orari non disponibili" and the GTT ones (kind `system`). Restart with the normal URLs: the state is in memory, so the recoveries are seen only without a restart (point a local proxy at the real service to try them).

## Pitfalls

- **One failure is not "down"**: GTT's trip updates are read only when someone looks at departures, so a single failure at night would have looked like five minutes of failures. The failures must span the threshold, so a source nobody uses never alerts (found in the review).
- **The probe does not end a schema episode**: it only reads `feeds`, which a schema change may not touch, so its success is not recorded while the last error is a schema error; a real query ends it (found in the review).
- The probe must not run every tick: only after 5 minutes with no call, so at most every 5 minutes.
- A source that turns from down to a schema error sends the schema alert too: the cause changed, and it needs a fix.
- The stop sync's errors that are not from the upstream (an empty answer, the database) are recorded as invalid responses, so they count as failures too.

## Later changes

None yet.
