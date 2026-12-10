# 22. Delay history

Phase 3, step 9. Plan: [../plan/steps/phase-3-step-9.md](../plan/steps/phase-3-step-9.md).

## Goal

Since step 6 every tracked run writes its final delay to `observed_delays`. This step reads it back: `GET /api/delays` tells how late "the 8:05 of line 4 at Porta Nuova" usually is, tracking rules carry the same figures, the live page shows them under "Di solito" and the rule cards in one line. Last step of Phase 3.

## Decisions

| Decision | Why |
|----------|-----|
| **Runs matched by stop, line and time of day in Rome**, within a tolerance (2 minutes by default) | Trip ids change between days and timetables, as for recurring rules (decision in step 6) |
| **The time of day compared on a circular day** | A night run at 23:59 and one at 00:01 are two minutes apart, not a whole day |
| **Filtering by time in Rust**, after an SQL filter on stop, line, date and source | SQLite has no time zones; the rows of one stop and line in 90 days are few |
| **Runs with `source = scheduled` left out** | Without real-time data their delay is 0 by construction |
| **On time = under one minute late**, early runs included | The same idea as the departures' colors: a minute early is not a problem for someone already at the stop |
| **`delays` on tracking rules**, with the rule's own tolerance | One request for the whole list instead of one per rule |
| **The live page asks `/api/delays` with the run's time and the default tolerance** | The tracking detail has no rule tolerance; the two figures can differ slightly, documented in the API guide |
| **Rows deleted after a year**, by the scheduler's daily purge | One row per tracked run is small; a year allows comparing seasons |
| **A failure reading the history leaves `delays` `null`** | The history is a detail: it must not hide the rules (found in the review) |

## Files

| File | Role |
|------|------|
| `src/delays.rs` | `matches_time`, `stats`, `history`, `lookup` |
| `src/api/delays.rs`, `src/api/mod.rs` | `GET /api/delays` |
| `src/api/rules.rs` | `delays` on tracking rules |
| `src/scheduler/store.rs`, `src/scheduler/mod.rs` | reading the rows; the yearly purge |
| `tests/delays.rs`, `tests/rules.rs`, `src/scheduler/tests.rs` | API, rules and purge tests |
| `web/src/lib/delays.ts`, `web/src/lib/api.ts` | texts and bars; the client |
| `web/src/screens/Tracking.svelte`, `web/src/screens/Notifications.svelte` | "Di solito"; the line on the rule card |

## How the code works

The comparison takes the scheduled time in Rome and measures the distance from `time` on a circle of 86,400 seconds:

```rust
pub fn matches_time(scheduled: DateTime<Utc>, time: NaiveTime, tolerance_minutes: u32) -> bool {
    let local = scheduled.with_timezone(&TIME_ZONE).time();
    let diff = (i64::from(local.num_seconds_from_midnight())
        - i64::from(time.num_seconds_from_midnight()))
    .abs();
    diff.min(DAY_SECONDS - diff) <= i64::from(tolerance_minutes) * 60
}
```

Wall-clock times need no special case for daylight saving: on the October night when 2:30 happens twice, both runs read 2:30 and both match. `lookup` reads the rows of the last 90 days of the stop and line, `history` keeps the matching ones and computes `days`, `average_seconds`, `worst_seconds`, `on_time_days` and the last 10.

On the web, `delays.ts` turns seconds into "In ritardo di 1:35 in media" or "Di solito puntuale", and gives each of the last days a bar whose height is relative to the worst one (at least 5 minutes, so small delays do not look large).

## Tests

- Unit (`src/delays.rs`): tolerance in winter and summer, midnight, both daylight saving days, statistics (empty, early, rounding), `scheduled` rows left out, `recent` capped at 10.
- API (`tests/delays.rs`): figures, tolerance, no data, bad parameters, unknown stop, rows too old or of another line left out; `tests/rules.rs`: `delays` on tracking rules only, without `recent`.
- Purge (`src/scheduler/tests.rs`): a row older than a year is deleted, the one on the boundary is kept.
- Web: `delays.test.ts` (texts, bars, Rome time), `api.test.ts` (the request).

## Check it by hand

On a copy of the data folder, add a few rows to `observed_delays` for stop `gtt:39`, line `9`, at the time of a coming departure on earlier days, track that departure and open its page: "Di solito" shows the average, the worst and the bars. `curl -s 'localhost:8080/api/delays?stop=39&line=9&time=11:29'` returns the same figures.

## Pitfalls

- **A class name already in use**: the bars were first called `.bar`, a class the live page already used for its header with a minimum height of 44 px, so every bar looked the same. Svelte scopes styles to the component, not to the element: two rules with the same class in one component both apply.
- `service_date` and `scheduled` are stored as text by sqlx (`YYYY-MM-DD` and RFC 3339 in UTC), so comparing dates as text is correct.

## Later changes

None yet.
