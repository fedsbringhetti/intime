//! Schema detection in the upstream client, the probe, and the monitor tick with a real log.

use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use chrono::{DateTime, Utc};
use intime::{
    db,
    health_alerts::{self, Monitor, Sources, State},
    notify::{BoxFuture, Notification, Notifier, NotifyError, SendReport},
    scheduler::store::SchedulerStore,
    upstream::{UpstreamClient, UpstreamError},
};
use serde_json::json;
use wiremock::{
    Mock, MockServer, ResponseTemplate,
    matchers::{body_string_contains, method},
};

fn client(server: &MockServer) -> UpstreamClient {
    UpstreamClient::new(server.uri().parse().unwrap(), Duration::from_secs(2)).unwrap()
}

#[tokio::test]
async fn validation_error_is_a_schema_error_and_is_not_retried() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(500).set_body_json(json!({
            "errors": [{
                "message": "Validation error of type FieldUndefined: Field 'nope' undefined",
                "errorType": "ValidationError"
            }]
        })))
        .expect(1)
        .mount(&server)
        .await;
    let upstream = client(&server);

    let err = upstream.probe().await.unwrap_err();

    assert!(matches!(err, UpstreamError::Schema(_)), "{err:?}");
    let snapshot = upstream.health().snapshot();
    assert_eq!(snapshot.ok, Some(false));
    assert!(snapshot.schema_error);
    assert!(snapshot.failing_since.is_some());
}

#[tokio::test]
async fn classification_extension_also_counts_and_other_errors_do_not() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(body_string_contains("Probe"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "errors": [{ "message": "bad", "extensions": { "classification": "ValidationError" } }]
        })))
        .mount(&server)
        .await;
    let err = client(&server).probe().await.unwrap_err();
    assert!(matches!(err, UpstreamError::Schema(_)));

    let other = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "errors": [{ "message": "boom", "errorType": "DataFetchingException" }]
        })))
        .mount(&other)
        .await;
    let err = client(&other).probe().await.unwrap_err();
    assert!(matches!(err, UpstreamError::GraphQl(_)));
}

#[tokio::test]
async fn probe_sends_the_light_query_and_records_success() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(body_string_contains("query Probe { feeds { feedId } }"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "data": { "feeds": [{ "feedId": "gtt" }] }
        })))
        .expect(1)
        .mount(&server)
        .await;
    let upstream = client(&server);

    upstream.probe().await.unwrap();

    assert_eq!(upstream.health().snapshot().ok, Some(true));
}

struct Flaky {
    fail: AtomicBool,
    sent: Mutex<Vec<Notification>>,
}

impl Notifier for Flaky {
    fn channel(&self) -> &'static str {
        "test"
    }
    fn send<'a>(
        &'a self,
        notification: &'a Notification,
    ) -> BoxFuture<'a, Result<SendReport, NotifyError>> {
        let result = if self.fail.load(Ordering::SeqCst) {
            Err(NotifyError::PayloadTooLarge(0))
        } else {
            self.sent.lock().unwrap().push(notification.clone());
            Ok(SendReport {
                sent: 1,
                removed: 0,
                failed: 0,
            })
        };
        Box::pin(async move { result })
    }
}

#[tokio::test]
async fn tick_probes_alerts_retries_after_a_send_failure_and_logs_as_system() {
    // Closed port: every call fails.
    let upstream = UpstreamClient::new(
        "http://127.0.0.1:9/".parse().unwrap(),
        Duration::from_secs(1),
    )
    .unwrap();
    let sources = Sources {
        upstream: upstream.clone(),
        stop_sync: Arc::default(),
        gtt_trip_updates: None,
        gtt_alerts: None,
        gtt_static: None,
    };
    let pool = db::connect_in_memory().await.unwrap();
    let store = SchedulerStore::new(pool);
    let notifier = Flaky {
        fail: AtomicBool::new(true),
        sent: Mutex::default(),
    };
    let mut monitor = Monitor::new(Duration::from_secs(300));
    let t0 = DateTime::from_timestamp(1_796_882_400, 0).unwrap();
    let min = chrono::TimeDelta::minutes;

    // No call so far: the first tick probes (closed port) and records a failure, no alert yet.
    health_alerts::tick(&mut monitor, &sources, &notifier, &store, Utc::now()).await;
    assert_eq!(upstream.health().snapshot().ok, Some(false));
    assert_eq!(
        monitor.state(health_alerts::Source::OpenTripPlanner),
        State::Up
    );

    // Failures spanning the threshold (recorded with chosen times): the alert is due but
    // sending fails, so the state stays and nothing is logged.
    let health = upstream.health();
    health.record_success(t0);
    let error = UpstreamError::Timeout;
    health.record_failure(t0 + min(1), &error);
    health.record_failure(t0 + min(7), &error);
    let later = t0 + min(8);
    health_alerts::tick(&mut monitor, &sources, &notifier, &store, later).await;
    assert_eq!(
        monitor.state(health_alerts::Source::OpenTripPlanner),
        State::Up
    );
    assert!(store.list_notifications(10).await.unwrap().is_empty());

    // The next tick retries and succeeds.
    notifier.fail.store(false, Ordering::SeqCst);
    health_alerts::tick(&mut monitor, &sources, &notifier, &store, later).await;
    assert!(matches!(
        monitor.state(health_alerts::Source::OpenTripPlanner),
        State::Down { .. }
    ));
    let log = store.list_notifications(10).await.unwrap();
    assert_eq!(log.len(), 1);
    assert_eq!(log[0].kind, "system");
    assert_eq!(log[0].rule_id, None);
    assert_eq!(log[0].title, "⚠️ Orari non disponibili");

    // And only once.
    health_alerts::tick(&mut monitor, &sources, &notifier, &store, later).await;
    assert_eq!(store.list_notifications(10).await.unwrap().len(), 1);
}

#[tokio::test]
async fn a_successful_probe_does_not_clear_a_schema_error_but_a_real_query_does() {
    let server = MockServer::start().await;
    let upstream = client(&server);
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(500).set_body_json(json!({
            "errors": [{ "message": "bad", "errorType": "ValidationError" }]
        })))
        .mount(&server)
        .await;
    upstream.probe().await.unwrap_err();
    assert!(upstream.health().snapshot().schema_error);

    server.reset().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "data": { "feeds": [{ "feedId": "gtt" }], "stop": null }
        })))
        .mount(&server)
        .await;
    upstream.probe().await.unwrap();
    let snapshot = upstream.health().snapshot();
    assert_eq!(snapshot.ok, Some(false));
    assert!(snapshot.schema_error);

    upstream
        .stop_departures("gtt:1", Duration::from_secs(60), 1)
        .await
        .unwrap();
    let snapshot = upstream.health().snapshot();
    assert_eq!(snapshot.ok, Some(true));
    assert!(!snapshot.schema_error);
}

#[tokio::test]
async fn a_stop_sync_attempt_records_into_its_health() {
    let server = MockServer::start().await;
    let upstream = client(&server);
    let index = intime::stops::StopIndex::new(db::connect_in_memory().await.unwrap());
    let health = intime::upstream::health::UpstreamHealth::default();
    let at = |secs| DateTime::from_timestamp(secs, 0).unwrap();

    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "data": { "stops": [] } })))
        .mount(&server)
        .await;
    intime::stops::sync::sync_attempt(&index, &upstream, at(100), &health)
        .await
        .unwrap_err();
    let snapshot = health.snapshot();
    assert_eq!(snapshot.ok, Some(false));
    assert_eq!(snapshot.failing_since, Some(at(100)));

    server.reset().await;
    let fixture: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/all_stops.json"
        ))
        .unwrap(),
    )
    .unwrap();
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_body_json(fixture))
        .mount(&server)
        .await;
    intime::stops::sync::sync_attempt(&index, &upstream, at(200), &health)
        .await
        .unwrap();
    let snapshot = health.snapshot();
    assert_eq!(snapshot.ok, Some(true));
    assert_eq!(snapshot.last_success, Some(at(200)));
    assert_eq!(snapshot.failing_since, None);
}
