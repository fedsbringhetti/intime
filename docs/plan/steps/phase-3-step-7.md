# Phase 3, step 7: rules in the web app

Written on 2026-12-10, while the user was away: they asked to carry the remaining steps up to the deployment, locally, with no questions, each with a plan first. Decisions not covered by `phase-3.md` are taken here as the closest fit to what is already decided, and listed in the report for the user to confirm.

Scope (phase-3.md sections 5, 10, 11, 14): the rules list and the rule editor in the Notifiche tab (create, edit, pause, skip today, enable, test, delete), `POST /api/rules/{id}/test` for tracking rules, the "Tutti i giorni? Crea una regola" link in the "Avvisami" sheet, the log of sent notifications in Notifiche. Not in scope: health alerts (step 8), `/api/delays` and the history next to tracking rules (step 9).

## Verified facts

- The rules API is complete except `/test`: list, get, create, update (PATCH, `config` replaced whole, `kind` accepted only when unchanged), delete, pause (`until` optional), resume, runs (`src/api/rules.rs`; tests in `tests/rules.rs`; documented in `docs/user/api.md`).
- `POST /api/rules/{id}/test` sends summaries only; a tracking rule answers `422 not_a_summary` (`src/api/rules.rs:339`, `src/api/error.rs:37`, `tests/rules.rs:384`). The step 6 plan left it to step 7.
- Limits of tracking rules: tolerance 0–10 (default 2), watch from 10–120 (30), reminders up to 4 values of at most 60 (10, 5), delay threshold up to 30 (3) (`src/api/rules.rs:40-55`). Summary: window at least 5, max departures up to 20 (6).
- Tracking messages: `Notice::notification` uses tag `track-{rule_id}` and url `/corsa/{rule_id}` (`src/scheduler/tracking.rs:155`); the reminder title is `⏰ {line} passa tra …` (`tracking.rs:275`); the run of a recurring rule is the departure of the same line closest to `at` within the tolerance (`tracking.rs:388`).
- The web app has no rules client: `web/src/lib/api.ts` has stops, favorites, push and trackings only. Notifiche (`web/src/screens/Notifications.svelte`) has the device card, "Attiva notifiche" and "Corse seguite"; no rules and no log. Routes `/notifiche` and `/corsa/{id}` (`web/src/lib/router.ts`).
- The sheet (`web/src/lib/components/TrackSheet.svelte`) hides "Crea una regola" until this step (step 6 plan, item 20).
- `GET /api/notifications` exists (step 5), not shown in the web app.
- Stop search: `searchStops` in `api.ts` (`GET /api/stops/search`), as the Cerca screen uses it; a stop has `lines` (`src/stops/mod.rs:72`).
- The mockups (design canvas, rows "Fase 3", rule editor and Notifiche) could not be opened: the canvas needs the claude.ai login in the browser pane. The screens follow the description in `phase-3.md` section 11 and the components already on Notifiche and the sheet.

## Decisions

1. **`/test` on a tracking rule** sends, now, the reminder the rule would send for the run it means: today's run if it is in the stop's departures (same matching as the scheduler, with today's `scheduled_time` as `at`), otherwise the next departure of the line. Title and body as a real reminder (`⏰ 4 passa tra 7 min`, the stop and the expected time); with no departure of the line, `🔕 Nessun passaggio della linea 4` and the stop. Ignores days, pause and `enabled` like a summary test; writes no run, no tracking state; logged in `notifications` with kind `reminder`, tag `track-{id}`, url `/notifiche/regole/{id}`. `not_a_summary` is removed (no kind can reach it). Why: it shows what the phone will receive, with real data, without starting a tracking.
2. **Routes**: `/notifiche/regole/nuova` (with optional query `kind`, `stop`, `line`, `time` to prefill, used by the sheet) and `/notifiche/regole/{id}`. Back goes to `/notifiche`.
3. **Rules list on Notifiche**, a section "Regole" after "Corse seguite": one card per rule with name, kind ("Riepilogo" / "Segui una corsa"), stop, days and time, today's state in Italian (from `today`: "oggi alle 7:40", "inviato alle 7:40", "salta oggi", "in pausa fino al 3 dic", "spenta", "oggi festivo"), an enabled switch; tapping opens the editor. Actions on the card's menu: "Salta oggi" (pause until today), "Riprendi" when paused. "Nuova regola" button at the end. Empty state: one line and the button.
4. **Editor** (one screen for both): kind (segmented, only when creating), name, stop (search field as in Cerca, results below, the chosen stop shown as a row), days (seven chips, Lun–Dom; presets "Feriali" and "Tutti"), time; summary: lines (chips from the stop's lines, none = all), window (stepper 5–120, 30) and max departures (stepper 1–20, 6); tracking: line (chips from the stop's lines, one), scheduled time, reminders (chips 15/10/5/2 as in the sheet), delay threshold (stepper 1–15 as in the sheet), tolerance and "inizia a seguire" left at their defaults (not shown; kept when editing). "Salta i festivi" switch. Buttons: "Salva", "Prova adesso" (saved rules only; shows the title and body sent, or the error), "Elimina" with a confirm. Errors of the API shown under the form (`errorText`).
5. **Validation in the web app** only to enable "Salva" (name, stop, at least one day, time, a line for tracking); the server stays the authority and its message is shown.
6. **Sheet link**: "Tutti i giorni? Crea una regola" opens the editor prefilled with kind tracking, the stop, the line and the departure's scheduled time (Europe/Rome `HH:MM`), reminders and delay as chosen in the sheet; the sheet closes.
7. **Log** ("Inviate", last section of Notifiche): the last 20 from `GET /api/notifications?limit=20`, title, body, time ("oggi 7:40", "ieri 18:02", date otherwise), a mark when none was delivered (`sent` 0). No paging.
8. **No new migration**, no new setting.

## Pitfalls

- Times are Europe/Rome everywhere: the prefill from a departure must convert, never take the UTC hour.
- `PATCH` replaces `config` whole: the editor sends the full config, keeping fields it does not show (tolerance, watch from) from the loaded rule.
- `kind` cannot change on edit: the segmented control is not shown for a saved rule.
- One-off trackings are not rules: they must not appear in the list (the API already hides them).
- The rule list must refresh after every action (toggle, skip, delete) from the response, not by guessing.
- `/test` for tracking must not create a `tracking` row or touch `rule_runs` (`tests/rules.rs` checks it).

## Done criteria

- `/test` on a tracking rule: run found, next departure of the line, no departure; logged; no run written. API tests in `tests/rules.rs`.
- Web: `api.ts` rules and notifications client with Vitest; pure helpers (today's state text, days text, prefill from a departure, query of the new-rule route) tested; router tests for the two routes.
- By hand in the browser pane on a copy of the data folder: create a summary and a tracking rule, edit, skip today, resume, toggle off, test both, delete; the sheet link prefills the editor; the log lists the tests.
- `just check` passes. Docs: `docs/user/api.md` (`/test` for tracking, web app section), `docs/architecture.md` if the web app section lists screens, chapter `docs/development/20-rule-editor.md`, `phase-3.md` step 7 marked done.

## Agent tasks (Sonnet, effort medium)

1. Backend: decision 1 with tests; docs/user/api.md for `/test`. Files: `src/api/rules.rs`, `src/api/error.rs`, `src/scheduler/tracking.rs` (a pure function building the test message), `tests/rules.rs`.
2. Web: decisions 2–7. Files under `web/src/` only. Reads this plan, `Notifications.svelte`, `TrackSheet.svelte`, `Search.svelte`, `api.ts`, `router.ts`, `docs/user/api.md` (rules section).

The two have no file in common and run in parallel. Docs chapter and the rest of the docs after both, by the session.

## Commit split (proposed)

| Type and scope | Subject | Covers |
|---|---|---|
| `docs(plan)` | plan phase 3 step 7, rules in the web app | this file |
| `feat(api)` | test tracking rules | task 1, its docs |
| `feat(web)` | rules list and editor, notifications log | task 2, chapter 20, user docs, phase-3.md |

## Report (2026-12-10)

**Built.** `/test` for tracking rules (`test_message`, `track_test_notification`; `not_a_summary` removed), the "Regole" and "Inviate" sections of Notifiche, `RuleEditor.svelte` at `/notifiche/regole/nuova` and `/notifiche/regole/{id}`, "Crea una regola" in the sheet, `lib/rules.ts` with its tests. Checked: `just check`; by hand in the browser pane on a copy of the data folder (summary created, skipped today, tested, deleted; a tracking rule created from the sheet, tested with `curl`, tracked by the scheduler with its delay alert in "Inviate"). One Opus review: four small findings (delay threshold clamped to 15 on edit, server messages shown on every screen, "salta oggi" read as a pause, a stale comment), fixed with three found by hand (line breaks in bodies, two unlabeled fields, card padding). No second round: nothing could lose data or crash.

**Where the plan was wrong.**
- The mockups could not be opened (the design canvas needs the claude.ai login): the screens follow the textual description and need the user's look.
- The prefill also carries `reminders` and `delay`, and the card actions are two buttons, not a menu.
- The fallback title of the test drops "delle HH:MM", and the texts reuse the real reminder's wording ("Il 4 delle 8:05 passa tra 7 minuti").

**For the next work.** The editor shows "inviato" and similar texts from `today.run`; step 9 adds the delays line to tracking cards. A service worker update kept the old assets until reload during the manual check: expected PWA behavior (the update banner), worth remembering when checking by hand.
