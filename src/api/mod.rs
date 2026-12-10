use std::sync::Arc;

use axum::{
    Router, middleware,
    routing::{get, patch, post},
};

use crate::{
    departures::DeparturesService,
    favorites::FavoriteStore,
    gtt::{GttRealtime, alerts::AlertsService, static_data::GttStatic},
    notify::Notifier,
    push::{EndpointPolicy, SubscriptionStore},
    rules::RuleStore,
    scheduler::store::SchedulerStore,
    stops::{Feeds, StopIndex},
    time::Clock,
    upstream::health::UpstreamHealth,
    web::{self, WebAssets},
};

pub mod access;
mod alerts;
pub mod auth;
mod delays;
mod error;
mod favorites;
mod health;
mod notifications;
mod push;
mod rules;
mod status;
mod stops;
mod trackings;

#[derive(Clone)]
pub struct AppState {
    pub departures: Arc<DeparturesService>,
    pub stops: StopIndex,
    pub favorites: FavoriteStore,
    pub rules: RuleStore,
    /// Runs of the rules and the log of notifications.
    pub scheduler: SchedulerStore,
    pub subscriptions: SubscriptionStore,
    /// Delivers notifications: Web Push, or the log without VAPID keys.
    pub notifier: Arc<dyn Notifier>,
    /// The VAPID public key the browsers subscribe with; `None` without a VAPID key.
    pub vapid_public_key: Option<Arc<str>>,
    /// Which push services subscriptions may point to.
    pub push_endpoints: EndpointPolicy,
    pub default_feeds: Feeds,
    pub upstream_health: Arc<UpstreamHealth>,
    /// GTT's real-time data, for `/api/status`; `None` when disabled.
    pub gtt: Option<Arc<GttRealtime>>,
    /// GTT's alerts; `None` when GTT's data is disabled.
    pub alerts: Option<Arc<AlertsService>>,
    /// GTT's static data, for `/api/status`; `None` when disabled.
    pub gtt_static: Option<GttStatic>,
    /// When set, `/api/*` accepts it as a bearer token.
    pub api_token: Option<auth::ApiToken>,
    /// When set, `/api/*` accepts a valid Cloudflare Access JWT.
    pub access: Option<Arc<access::AccessVerifier>>,
    pub clock: Arc<dyn Clock>,
    /// The web app, served for every GET that is not an API route.
    pub web: WebAssets,
}

pub fn router(state: AppState) -> Router {
    let mut api = Router::new()
        .route("/api/status", get(status::status))
        .route("/api/alerts", get(alerts::alerts))
        .route("/api/stops", get(stops::search))
        .route("/api/stops/nearby", get(stops::nearby))
        .route("/api/stops/{stop}", get(stops::details))
        .route("/api/stops/{stop}/departures", get(stops::departures))
        .route(
            "/api/favorites",
            get(favorites::list).post(favorites::create),
        )
        .route("/api/favorites/departures", get(favorites::departures))
        .route(
            "/api/favorites/{id}",
            patch(favorites::update).delete(favorites::delete),
        )
        .route("/api/rules", get(rules::list).post(rules::create))
        .route(
            "/api/rules/{id}",
            get(rules::get).patch(rules::update).delete(rules::delete),
        )
        .route("/api/rules/{id}/pause", post(rules::pause))
        .route("/api/rules/{id}/resume", post(rules::resume))
        .route("/api/rules/{id}/test", post(rules::test))
        .route("/api/rules/{id}/runs", get(rules::runs))
        .route(
            "/api/trackings",
            get(trackings::list).post(trackings::create),
        )
        .route(
            "/api/trackings/{id}",
            get(trackings::get).delete(trackings::delete),
        )
        .route("/api/delays", get(delays::delays))
        .route("/api/push/key", get(push::public_key))
        .route(
            "/api/push/subscriptions",
            post(push::subscribe).delete(push::unsubscribe),
        )
        .route("/api/notifications", get(notifications::list))
        .route("/api/notifications/test", post(notifications::test));
    if state.api_token.is_some() || state.access.is_some() {
        let authorizer = auth::Authorizer {
            token: state.api_token.clone(),
            access: state.access.clone(),
        };
        api = api.route_layer(middleware::from_fn_with_state(authorizer, auth::authorize));
    }

    // `/health` stays open: the Docker health check has no token. The web app is open too: it
    // holds no data, and every API call it makes goes through the check above.
    let web = state.web;
    Router::new()
        .route("/health", get(health::health))
        .route("/accesso", get(access_login))
        .merge(api)
        .with_state(state)
        .fallback_service(get(web::serve).with_state(web))
}

/// Where the web app sends the browser when Cloudflare Access redirects an API call (expired
/// session). Cloudflare intercepts this path at the edge and shows its login; afterwards the
/// browser lands here and goes back to the app. Always `/`: no parameter, so no open redirect.
async fn access_login() -> impl axum::response::IntoResponse {
    (
        axum::http::StatusCode::SEE_OTHER,
        [
            (axum::http::header::LOCATION, "/"),
            (axum::http::header::CACHE_CONTROL, "no-store"),
        ],
    )
}
