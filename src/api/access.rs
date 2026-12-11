//! Cloudflare Access: checks the JWT in `Cf-Access-Jwt-Assertion` against the team's public keys.
//!
//! The keys (`https://<team>/cdn-cgi/access/certs`) are fetched in the background: at startup,
//! every hour, and when a token names an unknown `kid` (at most once a minute, so bad tokens
//! cannot make the service flood Cloudflare). Until a fetch succeeds, Access tokens are refused.
//! No lock is held while the HTTP request runs. Tokens are never logged.

use std::{
    collections::HashMap,
    fmt,
    sync::{Arc, Mutex, RwLock},
    time::{Duration, Instant},
};

use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode, decode_header, jwk::Jwk};
use serde::Deserialize;

const REFRESH_EVERY: Duration = Duration::from_secs(3600);
const UNKNOWN_KID_REFRESH_EVERY: Duration = Duration::from_secs(60);
const FETCH_TIMEOUT: Duration = Duration::from_secs(10);
/// Waits after consecutive failed fetches: 1, 5, 15 minutes, then the hourly rhythm.
const RETRY_BACKOFF: [Duration; 3] = [
    Duration::from_secs(60),
    Duration::from_secs(300),
    Duration::from_secs(900),
];
const LEEWAY_SECS: u64 = 60;
const CERTS_PATH: &str = "cdn-cgi/access/certs";

/// Time to wait before the next background fetch, given the failures in a row.
fn next_refresh(failures: usize) -> Duration {
    match failures {
        0 => REFRESH_EVERY,
        n => RETRY_BACKOFF.get(n - 1).copied().unwrap_or(REFRESH_EVERY),
    }
}

#[derive(Debug, Deserialize)]
struct Claims {
    email: Option<String>,
}

pub struct AccessVerifier {
    certs_url: reqwest::Url,
    http: reqwest::Client,
    validation: Validation,
    keys: RwLock<HashMap<String, Arc<DecodingKey>>>,
    /// When a fetch was last started because of an unknown `kid`.
    last_kid_refresh: Mutex<Option<Instant>>,
}

impl fmt::Debug for AccessVerifier {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AccessVerifier")
            .field("certs_url", &self.certs_url.as_str())
            .finish_non_exhaustive()
    }
}

impl AccessVerifier {
    /// `team_domain` has no scheme (`myteam.cloudflareaccess.com`); keys are read from
    /// `base_url` (`https://<team_domain>` in production, a fake server in tests).
    pub fn new(team_domain: &str, aud: &str, base_url: &reqwest::Url) -> Result<Self, String> {
        let certs_url = base_url
            .join(CERTS_PATH)
            .map_err(|err| format!("invalid keys URL: {err}"))?;
        let http = reqwest::Client::builder()
            .timeout(FETCH_TIMEOUT)
            .build()
            .map_err(|err| format!("cannot build the HTTP client: {err}"))?;
        let mut validation = Validation::new(Algorithm::RS256);
        validation.leeway = LEEWAY_SECS;
        validation.validate_nbf = true;
        validation.set_audience(&[aud]);
        validation.set_issuer(&[format!("https://{team_domain}")]);
        validation.set_required_spec_claims(&["exp", "iss", "aud"]);
        Ok(Self {
            certs_url,
            http,
            validation,
            keys: RwLock::new(HashMap::new()),
            last_kid_refresh: Mutex::new(None),
        })
    }

    /// Production verifier for a team domain.
    pub fn for_team(team_domain: &str, aud: &str) -> Result<Self, String> {
        let base = reqwest::Url::parse(&format!("https://{team_domain}/"))
            .map_err(|err| format!("invalid team domain: {err}"))?;
        Self::new(team_domain, aud, &base)
    }

    /// Fetches the keys now and replaces the stored ones. Nothing changes on failure.
    pub async fn refresh(&self) -> Result<usize, String> {
        let response = self
            .http
            .get(self.certs_url.clone())
            .send()
            .await
            .and_then(|response| response.error_for_status())
            .map_err(|err| err.without_url().to_string())?;
        let body: serde_json::Value = response
            .json()
            .await
            .map_err(|err| err.without_url().to_string())?;
        let mut keys = HashMap::new();
        for raw in body["keys"].as_array().into_iter().flatten() {
            let Ok(jwk) = serde_json::from_value::<Jwk>(raw.clone()) else {
                continue;
            };
            let Some(kid) = jwk.common.key_id.clone() else {
                continue;
            };
            if let Ok(key) = DecodingKey::from_jwk(&jwk) {
                keys.insert(kid, Arc::new(key));
            }
        }
        if keys.is_empty() {
            return Err("the response holds no usable key".to_owned());
        }
        let count = keys.len();
        *self.keys.write().unwrap_or_else(|e| e.into_inner()) = keys;
        Ok(count)
    }

    /// Loads the keys now and every hour, without blocking the caller.
    pub fn spawn(self: &Arc<Self>) {
        let verifier = self.clone();
        tokio::spawn(async move {
            let mut failures = 0usize;
            loop {
                match verifier.refresh().await {
                    Ok(count) => {
                        failures = 0;
                        tracing::info!("Cloudflare Access keys loaded ({count})");
                    }
                    Err(err) => {
                        failures += 1;
                        tracing::warn!("cannot load Cloudflare Access keys: {err}");
                    }
                }
                tokio::time::sleep(next_refresh(failures)).await;
            }
        });
    }

    fn key(&self, kid: &str) -> Option<Arc<DecodingKey>> {
        self.keys
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(kid)
            .cloned()
    }

    /// True at most once a minute.
    fn may_refresh_for_unknown_kid(&self) -> bool {
        let mut last = self
            .last_kid_refresh
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if last.is_some_and(|at| at.elapsed() < UNKNOWN_KID_REFRESH_EVERY) {
            return false;
        }
        *last = Some(Instant::now());
        true
    }

    /// Whether `token` is a valid Access JWT for this team and application.
    pub async fn verify(&self, token: &str) -> bool {
        let Ok(header) = decode_header(token) else {
            return false;
        };
        if header.alg != Algorithm::RS256 {
            return false;
        }
        let Some(kid) = header.kid else {
            return false;
        };
        let mut key = self.key(&kid);
        if key.is_none() && self.may_refresh_for_unknown_kid() {
            if let Err(err) = self.refresh().await {
                tracing::warn!("cannot refresh Cloudflare Access keys: {err}");
            }
            key = self.key(&kid);
        }
        let Some(key) = key else {
            return false;
        };
        match decode::<Claims>(token, &key, &self.validation) {
            Ok(data) => {
                if let Some(email) = data.claims.email {
                    tracing::debug!("Cloudflare Access login of {email}");
                }
                true
            }
            Err(err) => {
                tracing::debug!("Cloudflare Access token refused: {:?}", err.kind());
                false
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retries_sooner_after_failures_and_resets_after_success() {
        let secs = |n| next_refresh(n).as_secs();
        assert_eq!(secs(0), 3600);
        assert_eq!(secs(1), 60);
        assert_eq!(secs(2), 300);
        assert_eq!(secs(3), 900);
        assert_eq!(secs(4), 3600);
        assert_eq!(secs(40), 3600);
    }
}
