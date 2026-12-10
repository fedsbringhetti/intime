# 20. Rules in the web app

Phase 3, step 7. Plan: [../plan/steps/phase-3-step-7.md](../plan/steps/phase-3-step-7.md).

## Goal

Rules could be managed only with `curl` until now. This step puts them in the web app: a list on the Notifiche screen with today's state, an editor for summaries and tracking rules, "Crea una regola" from the "Avvisami" sheet, and the log of what was sent. `POST /api/rules/{id}/test` now also works for tracking rules.

## Decisions

| Decision | Why |
|----------|-----|
| **`/test` on a tracking rule sends the reminder of today's run**, found as the scheduler finds it; if that run is not in the list, the next departure of the line; with none, "Nessun passaggio della linea N" | It shows what the phone will receive, with real data, without starting a tracking or writing a run |
| **One editor screen** for both kinds, the kind chosen only when creating | The API refuses a change of kind; most fields are shared |
| **Fields the editor does not show** (tolerance, start of tracking) are sent back as loaded | `PATCH` replaces `config` whole: leaving them out would reset them to the defaults |
| **The prefill travels in the URL** (`/notifiche/regole/nuova?kind=track&stop=…&line=…&time=…&reminders=…&delay=…`) | The editor works after a reload and the sheet needs no shared state with it |
| **"Salta oggi" and "Riprendi" as buttons on the card**, not a menu | No menu component exists; two actions fit on the card |
| **The log shows the last 20 notifications**, no paging | Enough to check that something was sent; the API has `limit` for more |
| **The server's message is shown for validation errors in the editor only** | Elsewhere the generic Italian text stays; in the editor the server knows best what is wrong with the form |

The mockups of the rule editor (design canvas, step 0) could not be opened in this session: the screens follow the description in the phase plan (section 11) and the components already on Notifiche and the sheet.

## Files

| File | Role |
|------|------|
| `src/scheduler/tracking.rs` | `test_message`: title and body of a tracking rule's test; `reminder_body` shared with real reminders |
| `src/scheduler/mod.rs` | `track_test_notification`: departures and stop label as for summaries, tag `track-{id}`, url of the rule |
| `src/api/rules.rs`, `src/api/error.rs` | `/test` for both kinds; `not_a_summary` removed |
| `tests/rules.rs` | the three outcomes of a tracking test, with the log row and no run or tracking written |
| `web/src/lib/api.ts` | rules and notifications log client |
| `web/src/lib/rules.ts` | texts (days, today's state, log time), the form and the body it sends, the prefill |
| `web/src/screens/RuleEditor.svelte` | the editor |
| `web/src/screens/Notifications.svelte` | the "Regole" and "Inviate" sections |
| `web/src/lib/components/TrackSheet.svelte` | the "Tutti i giorni? Crea una regola" link |
| `web/src/lib/router.ts`, `web/src/App.svelte` | the two routes, both under the Notifiche tab |

## How the code works

**The test of a tracking rule.** The API computes today's `at` (the rule's `scheduled_time` on today's date in Rome), reads the stop's departures through the same cache as the scheduler and calls a pure function:

```rust
pub fn test_message(
    config: &TrackConfig,
    at: DateTime<Utc>,
    stop: &str,
    departures: &[Departure],
    now: DateTime<Utc>,
) -> (String, String) {
    let usable = |departure: &&Departure| !departure.canceled && departure.expected.to_utc() >= now;
    let todays = search(config, at, departures).filter(usable);
```

`search` is the scheduler's own matching (same line, within the tolerance, closest to `at`), so the test finds the run the rule will follow. When there is none, the next usable departure of the line is used, and the title drops "delle HH:MM" so it does not name a time the run does not have. The body comes from `reminder_body`, the function real reminders use.

**The editor.** `formFromRule` turns a rule into the form, `buildRuleInput` turns the form back into the body of `POST` or `PATCH`, keeping what the form does not show from the loaded rule. Both are pure and tested in `rules.test.ts`. The stop search uses the same endpoint as Cerca, with a debounce and an `AbortController` so a late answer never replaces a newer one.

**The list.** Every action (switch, "Salta oggi", "Riprendi") replaces the card with the rule the server returns, so the state shown is the server's, not a guess. `todayText` reads today's run: a run `skipped` because the rule was created or changed after its time says "da domani" (from `next`), and a tracking rule's statuses (`searching`, `done`, `cancelled`…) have their own words. `canSkipToday` offers "Salta oggi" only while today's time is ahead and no run exists: once a run is followed, pausing would leave it `searching` (a backlog item).

## Tests

- Rust: `tests/rules.rs` covers run found, fallback to the next departure, no departure of the line, unknown rule and upstream failure; each checks the log row and that no run or tracking was written.
- Web: `rules.test.ts` (texts, form, body, prefill), `api.test.ts` (requests), `router.test.ts` (routes).

## Check it by hand

On a copy of the data folder (`DATA_DIR=/tmp/data-copy cargo run`), open `/notifiche`, "Nuova regola": a summary on stop 39, then "Prova adesso"; from the stop page tap a departure, "Tutti i giorni? Crea una regola", save, and `curl -s -X POST localhost:8080/api/rules/2/test`. "Inviate" lists both tests.

## Pitfalls

- The sheet allows a delay threshold up to 15 minutes, the API up to 30: the editor must not clamp a stored value it did not change.
- Pausing "until today" is how the API skips today, so the card has to read it as "salta oggi", not as a pause.
- Summary bodies have one departure per line: the log and the test result keep the line breaks.
- The scheduler records today as `skipped` for a rule created after its time: read as is, a new rule said "saltato oggi" as if the user had skipped it (found looking at the screens, 2026-12-10).

## Later changes

None yet.
