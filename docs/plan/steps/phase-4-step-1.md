# Phase 4, step 1: authorization

Written on 2026-12-10 while the user was away: they asked to carry every step up to the deployment, locally, with no questions, each with a plan first. That request is taken as the start of Phase 4 for this step only; the deployment (step 2) and the checks on real phones (step 3) wait for the user. Decisions not covered by `phase-4.md` are taken here and listed in the report.

Scope (phase-4.md sections 4, 6, 7): the backend accepts `/api/*` with a valid Cloudflare Access JWT or `API_TOKEN`; settings `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD`; the web app reloads when the Access session has expired. Hostname and Access policy (decision T) stay for the deployment step.

## Verified facts

- Today: `require_token` (`src/api/auth.rs`) checks `Authorization: Bearer` in constant time; installed with `route_layer` on `/api/*` only when `API_TOKEN` is set (`src/api/mod.rs:105`); `/health` and static files stay open (`tests/auth.rs`). Startup warning when `API_TOKEN` is missing (`src/main.rs:174`). `401 unauthorized` from `ApiError::Unauthorized`.
- Crypto already in the build: `aws-lc-rs` (through `rustls`, `cargo tree -i aws-lc-rs`), so it builds in Docker and CI today; `ring` is not used. `p256` is used for VAPID.
- `jsonwebtoken` 12.0.0 (crates.io, checked 2026-12-10) verifies RS256 and reads JWKs; features `aws_lc_rs` or `rust_crypto`, default `use_pem`.
- `wiremock` is a dev-dependency (`Cargo.toml`).
- The web app calls the API through one `request` function with `fetch` (`web/src/lib/api.ts:175`).
- Cloudflare Access (public documentation): the header `Cf-Access-Jwt-Assertion`; keys at `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs` as `{"keys": [JWK…]}`; claims `aud` (a list), `iss` `https://<team>.cloudflareaccess.com`, `exp`, `iat`, `email`. Not verifiable from here without an Access application: the tests use a key made for them.

## Decisions

1. **`jsonwebtoken` 12 with `aws_lc_rs`, `default-features = false`**: no new crypto library in the build (aws-lc is already there through rustls), maintained, RS256 and JWK support. Rejected: `rust_crypto` (adds `rsa` and friends), hand-written RS256 over `aws-lc-rs` (more code to get right).
2. **Settings**: `CF_ACCESS_TEAM_DOMAIN` (e.g. `myteam.cloudflareaccess.com`, no scheme; a scheme or a path is refused at startup) and `CF_ACCESS_AUD` (the AUD tag). Both or neither: one without the other stops the startup with a clear error. Optional `CF_ACCESS_CERTS_URL` is **not** added: tests build the verifier with a base URL directly.
3. **Key store** (`src/api/access.rs`): fetched at startup in the background (startup never waits or fails on it), refreshed every hour, and at once when a token names an unknown `kid` (at most once a minute, so bad tokens cannot flood Cloudflare). Until keys are available, Access tokens are refused; `API_TOKEN` still works (phase-4.md risks).
4. **Check**: RS256 only; `kid` must match a key; `iss` = `https://<team domain>`; `aud` contains `CF_ACCESS_AUD`; `exp` in the future with 60 seconds of leeway; `nbf` if present. The email is logged at debug level only.
5. **Middleware** `authorize` replaces `require_token`: allowed with a valid `Cf-Access-Jwt-Assertion` header **or** a valid bearer token; otherwise the same `401 unauthorized`. The Access cookie `CF_Authorization` is not read: Cloudflare always adds the header behind the tunnel. Installed when at least one of the two is configured; with neither, the API stays open and the startup warning names both.
6. **Web app**: `request` uses `redirect: 'manual'`; a response of type `opaqueredirect` (Access sending the expired session to its login) reloads the page once, so the browser shows the Access login. *Changed after the review (2026-12-10): a reload never reaches Cloudflare in the installed app, because the service worker answers every page from its cache; the app goes to `/accesso` instead, a path the service worker leaves to the network, which the server answers with `303` to `/` (Cloudflare shows its login there first when the session expired). Without `sessionStorage` the app does not navigate at all and shows the error.* Guarded by a `sessionStorage` flag so a redirect loop cannot reload forever (second time: the error card "Accesso scaduto: ricarica la pagina").
7. **Docs**: `docs/user/configuration` (or the file that lists variables), `docs/user/deploy.md` (`.env` gains the two variables), `.env.example`, `docs/architecture.md`, chapter `docs/development/23-authorization.md`, `phase-4.md` step 1 marked done. ADR not needed: decision S was taken in the plan.

## Pitfalls

- Never log the token or the JWT.
- The key refresh must not hold a lock across the HTTP request.
- `aud` in Cloudflare's tokens is a list; `jsonwebtoken`'s `Validation::set_audience` handles both forms: test with a list.
- The middleware stays a `route_layer` on `/api/*`: `/health` must stay open for Docker's healthcheck.
- The fake key server in tests serves a JWK built from a test RSA key committed under `tests/fixtures/` (a test key, generated for this purpose, never used elsewhere).

## Done criteria

- Tests (`tests/auth.rs`, `wiremock` key server): valid token; expired; wrong audience; wrong issuer; unknown `kid` (refresh tried once, still refused); missing header with and without `API_TOKEN`; bearer fallback with Access configured; keys not yet loaded; `/health` and the web app open; config errors for one of the two settings.
- Web: Vitest for the redirect handling in `api.test.ts`.
- `just check` passes; the Docker image still builds (`just image` if it builds for the local platform quickly, otherwise `cargo build --release`).

## Agent tasks (Sonnet, effort medium)

1. Backend: decisions 1–5, tests, `.env.example`. Files: `Cargo.toml`, `Cargo.lock`, `src/api/{auth,access,mod}.rs`, `src/config.rs`, `src/main.rs`, `tests/auth.rs`, `tests/fixtures/`.
2. Web: decision 6. Files: `web/src/lib/api.ts`, `web/src/lib/api.test.ts`, the error text if needed.

No file in common: in parallel. Docs by the session.

## Commit split (proposed)

| Type and scope | Subject | Covers |
|---|---|---|
| `docs(plan)` | plan phase 4 step 1, authorization | this file |
| `feat(api)` | accept Cloudflare Access tokens | task 1, docs, chapter 23, phase-4.md |
| `feat(web)` | reload when the Access session expires | task 2 |

## Report (2026-12-10)

**Built.** `AccessVerifier` (`src/api/access.rs`: keys from Cloudflare in the background, refresh every hour, sooner after failures, at most once a minute for an unknown `kid`; RS256, `kid`, issuer, audience, `exp`, `nbf`), the `authorize` middleware, `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD`, the open `/accesso`, the web app's handling of an expired session. Checked: `just check`, `cargo build --release`; by hand with `API_TOKEN` and a made-up team (`example.cloudflareaccess.com`, whose keys Cloudflare does serve): 401 without or with a wrong credential, 200 with the bearer token, `/health` and `/` open, `/accesso` 303 to `/`. One Opus review focused on security: no way through; it found that the reload could never reach Cloudflare in the installed app (service worker), a reload loop without `sessionStorage`, a slow retry after a failed key fetch and missing tests; all fixed. No second round: none could let a request through.

**Where the plan was wrong.**
- Reloading the page does not reach Cloudflare: the service worker serves every page from its cache. `/accesso` replaces it.
- The team domain is now required to be Cloudflare's (`.cloudflareaccess.com`).

**For the next work (step 2, deployment).** Check with a real Access application: the header reaches the container through Nginx Proxy Manager, the AUD tag, an expired session going through `/accesso`. Add `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` to the server's `.env`. The test keys under `tests/fixtures/access/` may be flagged by a secret scanner.
