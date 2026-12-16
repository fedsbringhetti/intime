# intime

Personal service for real-time GTT public transport departures in Turin: stop search by name and position, real-time departures with line filters, favorite stops, and a web app for the phone, installable as "InTime". A Rust backend with SQLite, packaged as a Docker image for an Orange Pi 5.
Inspired by [madbob/gtt-pirate-api](https://github.com/madbob/gtt-pirate-api).

**Status**: Phase 1 (core backend), Phase 2 (web app, installable as "InTime") and Phase 3 (GTT open data, rules, trip tracking and Web Push notifications) done, released as `v0.1.0`, `v0.2.0` and `v0.3.0`. Phase 4 adds Cloudflare Access and the first deployment; the pre-release `v0.4.0-rc1` is the first deployment candidate. See [PLAN.md](PLAN.md).

## Quick start

From source (the first command builds the web app; without it `cargo run` serves the API only):

```bash
cd web && npm ci && npm run build && cd ..
```

```bash
cargo run
```

The web app is then on `http://localhost:8080`; the API examples:

```bash
curl -s 'http://localhost:8080/api/stops?q=porta%20nuova&limit=3'
```

```bash
curl -s 'http://localhost:8080/api/stops/39/departures?limit=5'
```

With Docker (local testing):

```bash
scripts/build-image.sh
```

```bash
cp .env.example .env
```

```bash
docker compose up -d
```

The service is then on `http://localhost:8100`; requests need `Authorization: Bearer <API_TOKEN from .env>`.

Development commands (checks, dev servers, image, cleaning the build folder) are recipes in the `justfile`: run `just` to list them, and see [docs/development/README.md](docs/development/README.md#workflow).

## Documentation

Start at [docs/README.md](docs/README.md).

| Topic | Document |
|-------|----------|
| Every endpoint, with examples | [docs/user/api.md](docs/user/api.md) |
| Environment variables | [docs/user/configuration.md](docs/user/configuration.md) |
| Docker image and deployment | [docs/user/deploy.md](docs/user/deploy.md) |
| How it works, code map, limits | [docs/architecture.md](docs/architecture.md) |
| How it was built, step by step | [docs/development/](docs/development/README.md) |

## Checks

```bash
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```

```bash
cd web && npm run check && npm test && npm run build
```

## License

The code is under the [MIT license](LICENSE) ([ADR 0003](docs/adr/0003-mit-license.md)). Transit data from GTT and Muoversi a Torino is not covered: it keeps its providers' own terms.
