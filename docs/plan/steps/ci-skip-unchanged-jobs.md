# CI: skip unchanged jobs, cancel superseded runs

Small item, planned on 2026-12-10 at the user's request after PR #32.

## Facts

- `.github/workflows/ci.yml` runs two jobs on every PR and every push to `main`: `rust` (docs check, fmt, clippy, test) and `frontend` (install, type check, test, build).
- A docs-only PR still runs both: PR #31 (`PLAN.md`, `phase-3.md`, `launch.json`) took 3 min 9 s, mostly Rust (`gh run list`).
- `main` has no branch protection (`gh api .../branches/main/protection`: 404), so a skipped job blocks nothing.
- The docs check (`check_docs.py`) needs only Python and compares code excerpts in `docs/` with `src/`, `web/src/` and `tests/`: it must run whenever docs or code change.
- The web app is not used by the Rust tests (comment in `ci.yml`; they use a fixture folder).

## Decisions

| Decision | Why |
|----------|-----|
| A `changes` job reads the changed files with `git diff` and sets two outputs, `rust` and `web` | No third-party action: a few lines of shell |
| The docs check moves to its own job, `docs`, that always runs | Seconds, no toolchain; it guards excerpts of both code bases |
| `rust` runs when `src/`, `tests/`, `migrations/`, `tools/`, `Cargo.toml`, `Cargo.lock` or the workflow change; `frontend` when `web/` or the workflow changes | The files each job reads |
| The diff is against the PR base on `pull_request`, against the previous commit of `main` (`github.event.before`) on `push`; everything runs when the range is unknown (new branch, forced push) or on `workflow_dispatch` | Never skip a check because the range could not be computed |
| `concurrency` per PR with `cancel-in-progress` only for `pull_request` | A new push to a PR cancels its old run; runs on `main` always finish |

## Pitfalls

- `actions/checkout` fetches one commit by default: `git diff` needs the base, so `fetch-depth: 0` in `changes`.
- A skipped job shows as "skipped", not "passed": fine without branch protection; with required checks later, it would need a gate job.

## Done when

- The workflow parses (`actionlint` if available, otherwise a YAML parse), the filter script gives the right answer for a docs-only, a web-only, a Rust-only and an empty range, tested locally.
- Docs updated: `docs/development/README.md` (CI paragraph and docs tooling row), a later-changes line in chapter 1.
- After the PR opens, the run shows only the jobs the change needs (this PR touches the workflow, so all of them; the next docs-only PR will show it).

## Report (2026-12-10)

**Built.** `scripts/ci-changes.sh` and the `changes`, `docs`, `rust`, `frontend` jobs with `concurrency`. Checked locally: the workflow parses as YAML (no `actionlint` on the Mac); the script on real ranges gives `rust=false web=false` for the docs-only commit of PR #31 and for `launch.json`, `web` only for the step 7 fix, `rust` only for the step 7 API commit, everything for the merge of PR #32 and for an empty, all-zero or unknown base.

**Where the plan was wrong.** The filter is a script in `scripts/` instead of inline shell, so it can be tried locally.

**For the next work.** The Docker build check belongs to the deployment plan (Phase 4, step 2). If `main` gets required checks, skipped jobs need a gate job.
