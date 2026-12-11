# 23. Authorization

Phase 4, step 1. Plan: [../plan/steps/phase-4-step-1.md](../plan/steps/phase-4-step-1.md).

## Goal

Online, the service sits behind Cloudflare Access: only the allowed emails get past Cloudflare's login. This step makes the backend check it too, so a request that reaches port 8100 some other way is refused: `/api/*` needs a valid Cloudflare Access token or the `API_TOKEN` bearer token. The web app learns what to do when the Access session expires. Deployment itself is step 2.

## Decisions

| Decision | Why |
|----------|-----|
| **`jsonwebtoken` 12 with the `aws_lc_rs` backend**, no default features | `aws-lc-rs` is already in the build through rustls, so no new crypto library; RS256 and JWK support. PEM only in the tests |
| **RS256 only, `kid` required**, issuer `https://<team domain>`, audience the AUD tag (a list or a string), `exp` required with 60 s of leeway, `nbf` checked | What Cloudflare signs; anything else (`none`, HS256 with the public key as a secret) is refused before looking at the signature |
| **Keys loaded in the background**, every hour, sooner after a failure (1, 5, 15 minutes), and at most once a minute for an unknown `kid` | Startup never depends on Cloudflare; a key rotation is picked up at once; a stream of made-up `kid`s cannot flood Cloudflare |
| **Until keys are loaded, Access tokens are refused**; the bearer token always works | Fail closed; scripts keep working |
| **`CF_ACCESS_TEAM_DOMAIN` must end with `.cloudflareaccess.com`**, with no scheme, port or path | The keys are fetched from it: a typo must not point the check at another host |
| **`/accesso`**: an open route answering `303` to `/` | When the Access session expires, Cloudflare answers API calls with a redirect to its login, which `fetch` cannot follow. Reloading the page is not enough: the service worker answers every page from its cache, so the browser never reaches Cloudflare. `/accesso` is left to the network by the service worker; Cloudflare shows its login there, then the server sends the browser back to the app. Always to `/`, so it cannot be used as an open redirect |
| **A flag in `sessionStorage`** stops a second trip; without `sessionStorage` the app shows "Accesso scaduto: ricarica la pagina" at once | A redirect loop must never reload forever |

## Files

| File | Role |
|------|------|
| `src/api/access.rs` | `AccessVerifier`: key store, background loader, `verify` |
| `src/api/auth.rs` | `Authorizer` and the `authorize` middleware (bearer token or Access JWT) |
| `src/api/mod.rs` | the layer on `/api/*` when either is configured; `/accesso` |
| `src/config.rs`, `src/main.rs`, `.env.example` | `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`; the verifier started at boot; the warning when nothing is configured |
| `tests/auth.rs`, `tests/fixtures/access/` | a fake key server (`wiremock`) and test-only RSA keys |
| `web/src/lib/api.ts`, `web/src/lib/swRoutes.ts`, `web/src/sw.ts` | `redirect: 'manual'`, the trip to `/accesso`, the paths the service worker leaves to the network |

## How the code works

The middleware tries the bearer token first (a constant-time comparison, as before), then the Access header:

```rust
    let authorized = bearer
        || match (&authorizer.access, request.headers().get(ACCESS_HEADER)) {
            (Some(access), Some(value)) => match value.to_str() {
                Ok(jwt) => access.verify(jwt.trim()).await,
                Err(_) => false,
            },
            _ => false,
        };
```

`verify` reads the token's header without trusting it: the algorithm must be RS256 and the `kid` must name a key loaded from Cloudflare. An unknown `kid` triggers one refresh, if none ran in the last minute. The keys live behind a lock that is taken only to read or to swap the whole set: the HTTP request to Cloudflare runs without it, so requests never wait on the network while holding it.

In the web app, every call uses `redirect: 'manual'`. A response of type `opaqueredirect` is not an error of the server and not "offline": it means Access wants a login.

**Rust concept: `async` in a middleware.** `authorize` is an `async fn` that axum turns into a layer with `middleware::from_fn_with_state`; the state (`Authorizer`) is cloned for each request, so it holds `Arc`s, not the key store itself.

## Tests

`tests/auth.rs` signs tokens with test keys and serves the public key from `wiremock`: valid token (`aud` as a list and as a string), expired, within the leeway, wrong audience, wrong issuer, `nbf` in the future, no `exp`, no `kid`, another key, `alg: none`, HS256 signed with the public key, garbage, a header that is not text, an unknown `kid` (one refresh), keys never loaded, bearer fallback, `/health`, the web app and `/accesso` open. Config tests refuse one setting without the other and domains that are not Cloudflare's. Vitest covers the trip to `/accesso`, the loop guard, a browser without `sessionStorage` and the service worker's exclusions.

## Check it by hand

```bash
API_TOKEN=local-test-token CF_ACCESS_TEAM_DOMAIN=example.cloudflareaccess.com CF_ACCESS_AUD=local-test-aud cargo run
```

`curl -s -o /dev/null -w '%{http_code}' localhost:8080/api/status` gives `401`, with `-H 'Authorization: Bearer local-test-token'` `200`, with a made-up `Cf-Access-Jwt-Assertion` `401`; `/health` and `/` stay `200`; `curl -si localhost:8080/accesso` answers `303` to `/`. A real Access token can only be tried after the deployment (step 2).

## Pitfalls

- **The service worker hides the network.** The first version reloaded the page; in the installed app the reload was answered from the cache and never reached Cloudflare (found in the review).
- **The test keys are private keys in the repository**: they are under `tests/fixtures/access/` with a README saying they are for tests only, and nothing outside the tests reads them. A secret scanner may still flag them.

## Later changes

None yet.
