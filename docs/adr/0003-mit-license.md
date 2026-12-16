# 0003. MIT license for the code

Date: 2026-12-16 · Status: accepted

## Context
The repository and the Docker image `federicosbringhetti/intime` are public, but until now there was no license: no `LICENSE` file and no `license` field in `Cargo.toml` or `web/package.json`. Without one the code is all rights reserved: anyone can read it, but nobody may reuse, change or redistribute it. Nearly all dependencies are under MIT or Apache-2.0, so any common license is compatible with them.

## Decision
The code is under the MIT license: `LICENSE` at the root, `license = "MIT"` in `Cargo.toml` and `"license": "MIT"` in `web/package.json`. The license covers this repository's code only. Transit data from GTT and Muoversi a Torino keeps its providers' own terms.

## Consequences
Anyone may use, change and redistribute the code, keeping the copyright notice. A license cannot really be withdrawn: versions already published stay under MIT even if a later ADR changes it.

Rejected: `MIT OR Apache-2.0`, the Rust convention, because its explicit patent grant matters little for a single-user personal project and two licenses add text to maintain; AGPL-3.0, because there is no reason to require derived services to publish their changes.
