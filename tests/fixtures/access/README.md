# Test keys for Cloudflare Access tests

`test-key-*.pem` are RSA keys generated with `openssl genrsa 2048` only to sign fake
Access tokens in `tests/auth.rs`. **They are test keys: never used anywhere else, never
real secrets.** `test-jwk-a.json` is the public half of key `a` as a JWK (served by the fake
key server). `a` is the key the verifier knows; `b` signs tokens the verifier must refuse.
