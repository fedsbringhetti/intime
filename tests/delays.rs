mod common;

use axum::http::StatusCode;
use chrono::{DateTime, NaiveDate, Utc};
use serde_json::json;

use common::{get, synced_app_at};
use intime::scheduler::store::ObservedDelay;

fn at(text: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(text).unwrap().to_utc()
}

/// Thursday 2026-12-10, 09:00 in Rome.
const NOW: &str = "2026-12-10T08:00:00Z";

fn row(date: &str, scheduled: &str, delay: i64, source: &str, line: &str) -> ObservedDelay {
    let scheduled = at(scheduled);
    ObservedDelay {
        service_date: date.parse::<NaiveDate>().unwrap(),
        trip_id: format!("trip-{date}-{line}-{scheduled}"),
        stop_id: "gtt:39".into(),
        line: line.into(),
        scheduled,
        final_expected: scheduled + chrono::Duration::seconds(delay),
        delay_seconds: delay,
        source: source.into(),
    }
}

async fn app() -> (common::TestApp, wiremock::MockServer) {
    let (app, server) = synced_app_at(at(NOW)).await;
    let rows = [
        // 08:05 in Rome (07:05Z in winter).
        row("2026-12-09", "2026-12-09T07:05:00Z", 59, "gtt", "67"),
        row("2026-12-08", "2026-12-08T07:06:00Z", 420, "otp", "67"),
        row("2026-12-07", "2026-12-07T07:04:00Z", -30, "gtt", "67"),
        // Not counted: scheduled source, other time, other line, older than 90 days.
        row("2026-12-06", "2026-12-06T07:05:00Z", 0, "scheduled", "67"),
        row("2026-12-05", "2026-12-05T07:30:00Z", 900, "gtt", "67"),
        row("2026-12-04", "2026-12-04T07:05:00Z", 300, "gtt", "9"),
        row("2026-08-01", "2026-08-01T06:05:00Z", 300, "gtt", "67"),
    ];
    for r in &rows {
        app.scheduler.upsert_observed_delay(r).await.unwrap();
    }
    (app, server)
}

#[tokio::test]
async fn answers_with_the_history_of_the_run() {
    let (app, _server) = app().await;

    let (status, body) = get(&app.router, "/api/delays?stop=39&line=67&time=08:05").await;

    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(
        body,
        json!({
            "days": 3, "average_seconds": 150, "worst_seconds": 420, "on_time_days": 2,
            "recent": [
                {"date": "2026-12-09", "delay_seconds": 59, "source": "gtt"},
                {"date": "2026-12-08", "delay_seconds": 420, "source": "otp"},
                {"date": "2026-12-07", "delay_seconds": -30, "source": "gtt"},
            ]
        })
    );
}

#[tokio::test]
async fn tolerance_narrows_and_widens_the_match() {
    let (app, _server) = app().await;

    let (_, narrow) = get(
        &app.router,
        "/api/delays?stop=gtt:39&line=67&time=08:05&tolerance=0",
    )
    .await;
    let (_, wide) = get(
        &app.router,
        "/api/delays?stop=39&line=67&time=08:10&tolerance=10",
    )
    .await;

    assert_eq!(narrow["days"], 1);
    assert_eq!(wide["days"], 3);
}

#[tokio::test]
async fn no_data_gives_null_averages() {
    let (app, _server) = app().await;

    let (status, body) = get(&app.router, "/api/delays?stop=39&line=35&time=08:05").await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body,
        json!({"days": 0, "average_seconds": null, "worst_seconds": null,
               "on_time_days": 0, "recent": []})
    );
}

#[tokio::test]
async fn bad_parameters_and_unknown_stops_are_refused() {
    let (app, _server) = app().await;
    for uri in [
        "/api/delays?stop=39&line=67&time=8:05",
        "/api/delays?stop=39&line=67&time=25:00",
        "/api/delays?stop=39&line=%20&time=08:05",
        "/api/delays?stop=39&line=67&time=08:05&tolerance=11",
        "/api/delays?stop=39&line=67&time=08:05&tolerance=x",
        "/api/delays?stop=39&time=08:05",
        "/api/delays?line=67&time=08:05",
        "/api/delays?stop=a%20b&line=67&time=08:05",
    ] {
        let (status, body) = get(&app.router, uri).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{uri}: {body}");
        assert_eq!(body["error"]["code"], "invalid_request", "{uri}");
    }

    let (status, body) = get(&app.router, "/api/delays?stop=99999&line=67&time=08:05").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"]["code"], "stop_not_found");
}
