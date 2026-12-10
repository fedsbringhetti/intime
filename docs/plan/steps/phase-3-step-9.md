# Phase 3, step 9: delay history

Written on 2026-12-10 while the user was away (see the step 7 plan): decisions not covered by `phase-3.md` are taken here and listed in the report for the user to confirm.

Scope (phase-3.md sections 10, 11, 14, decisions L and AY): `GET /api/delays`, the past delays on the live page `/corsa/{id}` and next to tracking rules in the Notifiche list. Last step of Phase 3; the `v0.3.0` release is left to the user (releases only when asked).

## Verified facts

- `observed_delays` (migration `0007`): `service_date`, `trip_id`, `stop_id`, `line`, `scheduled`, `final_expected`, `delay_seconds`, `source`; key `(service_date, trip_id, stop_id)` (`migrations/0007_tracking.sql`).
- Written once per tracked run when it ends, by `record_observed_delay` (`src/scheduler/mod.rs:775`), only when trip, scheduled, expected, delay and source are all known; upsert in `src/scheduler/store.rs:466`. A cancelled or never-found run writes nothing.
- `source` is `gtt`, `otp` or `scheduled`; with `scheduled` the delay is 0 by construction (no real-time data).
- A recurring rule matches its run by line, stop and scheduled time within `tolerance_minutes` (`src/scheduler/tracking.rs:388`); trip ids change between days, so the history of "the 8:05 of line 4" must be found by line, stop and local time, never by trip.
- The tracking detail has `scheduled` (Europe/Rome) and the rule's stop and line (`src/api/trackings.rs:72`). The live page is `web/src/screens/Tracking.svelte`; the rules list is on `web/src/screens/Notifications.svelte` (step 7).
- The user's `data/gtt.db` is not migrated past `0006` (no `observed_delays` table): it was last opened by an older build. Nothing to do here; the migration runs at the next start.

## Decisions

1. **`GET /api/delays?stop=&line=&time=`**: `stop` as everywhere (code or gtfsId), `line` a string, `time` `HH:MM` Europe/Rome; optional `tolerance` in minutes (0–10, default 2, as the rule default). Rows of that stop and line from the last 90 days, whose `scheduled` in Europe/Rome is within the tolerance of `time`, excluding `source = 'scheduled'`. Filtering by local time is done in Rust (SQLite has no time zones). Errors: `400` for a bad `time`, `line` or `tolerance`, `404 stop_not_found` as the other endpoints.
2. **Response**: `{ "days": 12, "average_seconds": 95, "worst_seconds": 420, "on_time_days": 8, "recent": [{ "date": "2026-12-09", "delay_seconds": 60, "source": "gtt" }, …] }`. `on_time_days` counts delays under 60 seconds (early runs count as on time); `recent` the last 10, newest first. With no rows: `days: 0`, averages `null`, `recent` empty. Two rows of the same day (two trips within the tolerance) both count: it is rare and each is a real run.
3. **Rules list**: each tracking rule in `GET /api/rules` and `GET /api/rules/{id}` gets `delays` with the same object (no `recent`), computed with the rule's own `tolerance_minutes`; summaries have no field. One request for the list instead of one per rule.
4. **Live page**: a section "Di solito" after "Avvisi": "In ritardo di 1:35 in media, al massimo 7 min · 12 giorni" and a row of the last 10 days as small bars or values (newest first); with fewer than 3 days, "Ancora pochi dati (2 giorni)"; with none, the section is hidden. Data from `/api/delays` with the run's stop, line and scheduled time, loaded once (not polled).
5. **Rules list card** (tracking): one more line "di solito +2 min · 12 giorni" when `days >= 3`.
6. **Retention**: rows older than 365 days are deleted by the scheduler's daily purge (the table otherwise grows forever; one row per tracked run is small, so a year is kept for comparisons across seasons).
7. No new migration: an index on `(stop_id, line)` would help but the table stays small (one row per tracked run); left for later if needed.

## Pitfalls

- Local time across daylight saving: compare times of day in Europe/Rome, including the 60 minutes that repeat in October; a tolerance across midnight (23:59 vs 00:01) is a real case for night lines: compare on a circular day.
- Average and worst in seconds; the web formats them (`1:35`, `7 min`).
- `delays` in the rules list must not make the list slow: one query per tracking rule, bounded by 90 days.

## Done criteria

- Unit tests: local-time matching (tolerance, DST days, midnight), stats (empty, early runs, `scheduled` excluded, 90-day window).
- API tests: `/api/delays` happy path, bad params, unknown stop; `delays` on tracking rules only.
- Purge of rows older than a year, tested with the fake clock.
- Web: `api.ts` client and pure formatting helpers with Vitest; the section on the live page and the line on the rule card.
- `just check` passes. Docs: `docs/user/api.md`, `docs/architecture.md` if needed, chapter `docs/development/22-delay-history.md`, `phase-3.md` step 9 marked done and the phase's definition of done reviewed.

## Agent tasks (Sonnet, effort medium)

1. Backend: decisions 1–3 and 6 with tests and `docs/user/api.md`. Files: a new `src/delays.rs` (pure matching and stats, queries), `src/api/delays.rs`, `src/api/mod.rs`, `src/api/rules.rs`, `src/scheduler/store.rs` and the purge in `src/scheduler/mod.rs`, `src/lib.rs`, `tests/`.
2. Web: decisions 4–5. Files under `web/src/` only.

The two have no file in common and run in parallel; the web task follows the response shape of decision 2.

## Commit split (proposed)

| Type and scope | Subject | Covers |
|---|---|---|
| `docs(plan)` | plan phase 3 step 9, delay history | this file |
| `feat(api)` | delay history of tracked runs | task 1, its docs |
| `feat(web)` | past delays on the live page and on tracking rules | task 2, chapter 22, phase-3.md |

## Report (2026-12-10)

**Built.** `src/delays.rs` (matching by time of day in Rome on a circular day, statistics), `GET /api/delays`, `delays` on tracking rules, the yearly purge, "Di solito" on the live page and the line on tracking rule cards. Checked: `just check`; by hand on a copy of the data folder with recorded rows: `/api/delays`, the rule card ("di solito +2 min · 13 giorni", including a real run tracked during the step 7 check) and the live page with its bars. One Opus review: no defect; two small points taken (a history error must not fail the rules list; the card and the page may differ, now documented), one found by hand (bars all the same height, a CSS class clash).

**Where the plan was wrong.**
- The live page cannot use the rule's tolerance (the tracking detail does not carry it): it uses the default, and the difference is documented.
- `/api/delays` answers `503 index_not_ready` before the first stop sync, as every endpoint that resolves a stop.

**For the next work.** Phase 3's definition of done can now be checked as a whole; the `v0.3.0` release is the user's call. "oggi alle 11:01" stayed on a tracking rule's card after its run ended: fixed on 2026-12-10 in step 7 ("fatto per oggi").
