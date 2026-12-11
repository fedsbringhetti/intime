# Phase 4, step 2 — Deployment: plan

Written on 2026-12-11. Size: **medium** (CI job, release script, pre-release, three external systems). Builds on step 1 ([phase-4-step-1.md](phase-4-step-1.md), merged in PR #38) and section 5 of [../phase-4.md](../phase-4.md). Done together with the user, one step at a time, explaining each.

## Decisions from the user (2026-12-11)

| # | Topic | Answer |
|---|-------|--------|
| T1 | Hostname | A subdomain of the user's own domain (proposal: `intime.`). The real name stays out of this public repository: docs write `<subdomain>` |
| T2 | Who and how | Several allowed emails, **One-time PIN** login only (it stays inside the installed app; a Google login may open Safari and keep the cookie there). The emails never go in the repository |
| T3 | Session length | **1 month** (the phase proposal) |
| U | Docker check in CI | **arm64, native** (`ubuntu-24.04-arm`, free for public repos): build, start, `/health`; runs when the `rust` or `frontend` job runs or `Dockerfile`/`.dockerignore` change |

## Verified facts

- The repository is public (`gh repo view`: `PUBLIC`): GitHub's arm64 runners are free, and nothing private (domain, emails, AUD tag) goes in it.
- `scripts/build-image.sh` always tags both `<version>` and `latest`: a pre-release would move `latest`.
- `Cargo.toml` is at `0.3.0`; tags are `v0.1.0`–`v0.3.0`, no pre-release yet. The `v0.3.0` bump (commit `8178523`) touched `Cargo.toml`, `Cargo.lock`, `PLAN.md`, `README.md`, `docker-compose.yml`, `docs/development/06-docker.md`, `docs/user/api.md`.
- `docker-compose.yml`: `image: …:0.3.0`, ports `"8100:8080"` (all host interfaces, so the LAN reaches 8100 directly), `env_file: .env`, `mem_limit: 128m`, `restart: unless-stopped`.
- `Dockerfile`: `rust:1.95-slim-bookworm`, `cargo build --release --locked`, Node stage on `$BUILDPLATFORM`; `HEALTHCHECK` runs `intime healthcheck`. CI's `rust` job uses `stable` and `Cargo.toml` has no `rust-version`: only a Docker build shows code that 1.95 cannot compile.
- `.github/workflows/ci.yml`: jobs `changes`, `docs`, `rust`, `frontend`; no Docker job. `scripts/ci-changes.sh` prints `rust=` and `web=`; CI is documented in `docs/development/README.md` (line 67).
- `src/api/auth.rs:61`: header `cf-access-jwt-assertion`. `src/config.rs:187-218`: `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` both or neither; the domain must be bare and end in `.cloudflareaccess.com`. `src/api/access.rs:135`: logs `Cloudflare Access keys loaded (N)`, or a warning.
- `src/api/mod.rs:123`: `/accesso` answers `303` to `/` with `no-store`.
- `src/config.rs:231-248`: `VAPID_SUBJECT` (`mailto:`/`https:`) required with `VAPID_PRIVATE_KEY`; `.env.example`: the key must never change later.
- `web/vite.config.ts` has no `useCredentials`: browsers fetch the web manifest **without cookies**, so Access may redirect it to the login.
- `src/web.rs:95-97`: hashed assets `immutable`, everything else `no-cache`: Cloudflare's edge cache respects it.
- Notifications go to every subscribed device (`docs/user/api.md:464`) and the data (favorites, rules) are shared: the service is single-user.
- `docs/user/deploy.md` still opens with "Not deployed yet" and says idle memory under **50 MB**; the phase's definition of done says **60 MB**.

## Decisions

1. **Access application** (user's hands, Zero Trust dashboard): self-hosted, domain `<subdomain>`, one Allow policy with the emails (T2), login method One-time PIN only, session duration 1 month (T3). Note the **AUD tag** (application overview) and the **team domain** (`<team>.cloudflareaccess.com`, Zero Trust settings). The tunnel's own "Protect with Access" stays off: the backend checks the JWT itself (step 1).
2. **Tunnel public hostname** (user's hands): `<subdomain>` → Nginx Proxy Manager, the same service URL the existing hostnames use.
3. **NPM proxy host** (user's hands, NPM UI): `<subdomain>` → `http://192.168.1.13:8100`, set up like the existing hosts; no NPM access list. Nginx forwards request headers with hyphens as they are.
4. **Port 8100 stays on all interfaces**: NPM runs in Docker and reaches the host by its LAN address. Protection is the backend's 401, which check 3 below proves.
5. **Server `.env`** (user's hands, SSH), created on the server so no secret leaves it: `API_TOKEN` (the existing `openssl rand` command), `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, `VAPID_PRIVATE_KEY` from `docker run --rm federicosbringhetti/intime:0.4.0-rc1 vapid-keys` run on the server, `VAPID_SUBJECT=mailto:<the user's email>`. `chmod 600`. The VAPID key is generated once and never changed.
6. **Pre-release `v0.4.0-rc1`**: `Cargo.toml` version `0.4.0-rc1` (valid semver), compose pinned to `0.4.0-rc1`, the same files as the `v0.3.0` bump. `build-image.sh` adds `latest` only for versions without `-`. Built and pushed from the Mac with `just image --push` (arm64 is native there); tag `v0.4.0-rc1` on `main` after the release PR, only when the user says so.
7. **CI Docker job** (decision U): `docker` job on `ubuntu-24.04-arm`, `needs: changes`, `if` rust, web or docker output is true; `scripts/ci-changes.sh` gains `docker=` (`workflow|^Dockerfile$|^\.dockerignore$|` plus the rust and web patterns). Steps: `docker/setup-buildx-action`, `docker/build-push-action` with `platforms: linux/arm64`, `load: true`, `push: false`, `cache-from/to: type=gha` (`mode=max`, so the cargo-chef dependency layer is reused); then run the image with `API_TOKEN=test`, wait for `healthy`, `curl` `/health` (200) and `/api/status` without a token (401). No push, no Docker Hub secret in CI: publishing stays on the Mac.
8. **Several people** (T2): they share favorites and rules and every phone receives every notification. Accepted for now; multiple users stay out of scope (phase-4 section 8).

## Checks (on the server, recorded in the report)

1. `timedatectl`: `System clock synchronized: yes` (JWT `exp`/`nbf`, scheduler).
2. Logs: `listening on 0.0.0.0:8080`, `stop index synced`, `Cloudflare Access keys loaded`; container `healthy`.
3. From the LAN, `curl -i http://192.168.1.13:8100/api/status` → `401`; with the wrong bearer → `401`; with `API_TOKEN` → `200`. `curl http://192.168.1.13:8100/health` → `200`.
4. From outside (phone on mobile data): `https://<subdomain>` shows the Access login; after the PIN the app loads data. The browser holds no token, so `200` from `/api/*` proves the real `Cf-Access-Jwt-Assertion` crossed Tunnel and NPM and matched the AUD tag.
5. Manifest: desktop Chrome DevTools → Application → Manifest loads, no redirect. If it fails, fix with `useCredentials: true` in `web/vite.config.ts` in a `fix/...` branch.
6. Expired session: in Access revoke the user's session (or delete the `CF_Authorization` cookie in a desktop browser), use the app: it goes through `/accesso`, shows the login, comes back.
7. `docker compose restart`, and a reboot of the Orange Pi if the user agrees: back `healthy`, data kept.
8. `docker stats --no-stream intime` at idle after the first sync: under 60 MB; the value goes into `deploy.md`.
9. The morning after the first nightly sync (04:00, 04:10): `docker inspect -f '{{.State.OOMKilled}} {{.RestartCount}}' intime` gives `false 0` (128 MB limit); logs rotate (`logging` in the compose, added after the server pre-check of 2026-12-11).

## Pitfalls

- AUD tag is the application's, not the team's; the team domain without `https://` (config refuses it at startup).
- `./data` must be chowned to 10001 before the first start (`deploy.md` section 2).
- iPhone: the installed app has its own cookies, separate from Safari: log in inside the installed app (step 3 checks it, with the PIN read from Mail).
- The arm64 runner label or the `gha` cache may behave differently than expected: the first CI run is the proof; if the cold build passes 20 minutes, report before changing the trigger.
- Never touch `data/gtt.db` on the Mac; the server starts with an empty `./data`.

## Agent tasks (Sonnet, effort medium)

1. CI: decision 7. Files: `.github/workflows/ci.yml`, `scripts/ci-changes.sh`. Check locally with `scripts/ci-changes.sh main HEAD` and, for the job steps, `docker build` + the same `curl` checks on the Mac.

Small items done by the session: `build-image.sh` (decision 6), the version bump, the docs. Review: one Opus review of the CI job and script diff.

## Docs

- `docs/development/README.md`: the `docker` job in the CI paragraph (with task 1).
- `docs/user/deploy.md`: drop "Not deployed yet"; Cloudflare Access, Tunnel and NPM steps with `<subdomain>`; `.env` with the CF and VAPID lines; pre-releases do not move `latest`; measured memory and the 60 MB threshold (after the deployment).
- Chapter `docs/development/24-deployment.md`; `../phase-4.md` sections 5 and 7; this file's report.

## Done criteria

- CI: the `docker` job passes on its PR and is skipped on a docs-only change; `just check` passes.
- `federicosbringhetti/intime:0.4.0-rc1` on Docker Hub, `latest` still `0.3.0`.
- Checks 1–9 pass; results in the report. Then step 3 (real phones).

## Commit split (proposed)

| Branch | Type and scope | Subject | Covers |
|---|---|---|---|
| `docs/phase-4-step-2-plan` | `docs(plan)` | plan phase 4 step 2, deployment | this file; phase-4.md section 7 (step 1 merged) |
| `ci/docker-build` | `ci` | build and smoke-test the arm64 image | task 1, dev README |
| same | `chore(scripts)` | tag latest only for releases | `build-image.sh`, `deploy.md` |
| `release/v0.4.0-rc1` | `chore(release)` | bump the version to 0.4.0-rc1 | the bump files |
| `docs/first-deployment` | `docs(deploy)` | document the first deployment | `deploy.md`, chapter 24, phase-4.md, report |
