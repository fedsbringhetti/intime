//! Notifications when an upstream source keeps failing, recovers or changes its schema.
//!
//! [`Monitor`] is the pure part: it takes `now` and a health snapshot per source and says which
//! notification is due. The background task ([`spawn`]) is a thin loop around it.

use std::{collections::HashMap, sync::Arc, time::Duration};

use chrono::{DateTime, TimeDelta, Utc};

use crate::{
    notify::{Notification, Notifier},
    scheduler::{self, store::SchedulerStore},
    time::{Clock, TIME_ZONE},
    upstream::{UpstreamClient, health::HealthSnapshot, health::UpstreamHealth},
};

/// How often the monitor looks at the health of every source.
const TICK: Duration = Duration::from_secs(30);
/// The OpenTripPlanner probe is sent when no call happened for this long.
const PROBE_AFTER: TimeDelta = TimeDelta::minutes(5);
/// Stop sync and GTT static data must fail for this long before an alert.
const SLOW_SOURCE_THRESHOLD: TimeDelta = TimeDelta::hours(24);
const MAX_ERROR_CHARS: usize = 160;
const KIND: &str = "system";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Source {
    OpenTripPlanner,
    GttTripUpdates,
    GttAlerts,
    StopSync,
    GttStatic,
}

impl Source {
    fn tag(self) -> &'static str {
        match self {
            Self::OpenTripPlanner => "health-opentripplanner",
            Self::GttTripUpdates => "health-gtt-trip-updates",
            Self::GttAlerts => "health-gtt-alerts",
            Self::StopSync => "health-stop-sync",
            Self::GttStatic => "health-gtt-static",
        }
    }

    fn threshold(self, quick: TimeDelta) -> TimeDelta {
        match self {
            Self::OpenTripPlanner | Self::GttTripUpdates | Self::GttAlerts => quick,
            Self::StopSync | Self::GttStatic => SLOW_SOURCE_THRESHOLD,
        }
    }
}

/// What the monitor knows about a source after the last alert it sent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum State {
    #[default]
    Up,
    /// A "down" alert was sent; `since` is when the failures started.
    Down { since: DateTime<Utc> },
    /// A schema alert was sent.
    Schema { since: DateTime<Utc> },
}

/// A notification due, with the state to remember once it has been sent.
#[derive(Debug, Clone, PartialEq)]
pub struct Due {
    pub source: Source,
    pub notification: Notification,
    pub next: State,
}

#[derive(Debug)]
pub struct Monitor {
    /// Failing time before OpenTripPlanner and GTT feeds are reported.
    down_after: TimeDelta,
    states: HashMap<Source, State>,
}

impl Monitor {
    pub fn new(down_after: Duration) -> Self {
        Self {
            down_after: TimeDelta::from_std(down_after).unwrap_or(TimeDelta::minutes(5)),
            states: HashMap::new(),
        }
    }

    pub fn state(&self, source: Source) -> State {
        self.states.get(&source).copied().unwrap_or_default()
    }

    /// Remembers `due` as sent. Not called when sending failed, so the next tick retries.
    pub fn commit(&mut self, due: &Due) {
        self.states.insert(due.source, due.next);
    }

    /// The notification due for `source`, if any (one alert per episode, recovery only after an
    /// alert).
    pub fn evaluate(
        &self,
        source: Source,
        snapshot: &HealthSnapshot,
        now: DateTime<Utc>,
    ) -> Option<Due> {
        let state = self.state(source);
        let failing_since = snapshot.failing_since;
        let build = |notification, next| {
            Some(Due {
                source,
                notification: Notification {
                    url: "/info".to_owned(),
                    tag: Some(source.tag().to_owned()),
                    ..notification
                },
                next,
            })
        };

        match (snapshot.ok, state) {
            (Some(true), State::Down { since } | State::Schema { since }) => {
                let until = snapshot.last_success.unwrap_or(now);
                build(recovery(source, since, until), State::Up)
            }
            (Some(false), State::Up | State::Down { .. })
                if source == Source::OpenTripPlanner && snapshot.schema_error =>
            {
                let since = failing_since.unwrap_or(now);
                build(
                    schema_alert(snapshot.last_error.as_deref()),
                    State::Schema { since },
                )
            }
            (Some(false), State::Up) => {
                let since = failing_since?;
                let threshold = source.threshold(self.down_after);
                // The failures must span the threshold: one old failure and nothing since
                // proves nothing.
                if since > now - threshold || snapshot.last_failure? - since < threshold {
                    return None;
                }
                build(down_alert(source, since), State::Down { since })
            }
            _ => None,
        }
    }
}

fn local_time(at: DateTime<Utc>) -> String {
    at.with_timezone(&TIME_ZONE).format("%-H:%M").to_string()
}

fn note(title: &str, body: String) -> Notification {
    Notification {
        title: title.to_owned(),
        body,
        url: String::new(),
        tag: None,
    }
}

fn down_alert(source: Source, since: DateTime<Utc>) -> Notification {
    let from = local_time(since);
    match source {
        Source::OpenTripPlanner => note(
            "⚠️ Orari non disponibili",
            format!(
                "Muoversi a Torino non risponde dalle {from}: partenze, riepiloghi e corse seguite sono fermi."
            ),
        ),
        Source::GttTripUpdates => note(
            "ℹ️ Previsioni GTT non disponibili",
            format!("Dalle {from} si usano gli orari di Muoversi a Torino."),
        ),
        Source::GttAlerts => note(
            "ℹ️ Avvisi GTT non disponibili",
            format!("Dalle {from} gli avvisi di servizio non si aggiornano."),
        ),
        Source::StopSync => note(
            "⚠️ Aggiornamento fermate non riuscito",
            "Fallisce da un giorno: fermate nuove o cambiate potrebbero mancare.".to_owned(),
        ),
        Source::GttStatic => note(
            "ℹ️ Dati GTT non aggiornati",
            "Il controllo dei dati statici fallisce da un giorno: gli avvisi delle fermate nuove potrebbero mancare.".to_owned(),
        ),
    }
}

fn schema_alert(error: Option<&str>) -> Notification {
    let mut body = "Le richieste vengono rifiutate: il servizio va aggiornato.".to_owned();
    if let Some(error) = error {
        let cut: String = error.chars().take(MAX_ERROR_CHARS).collect();
        body.push('\n');
        body.push_str(&cut);
    }
    note("🛠️ Muoversi a Torino è cambiato", body)
}

fn recovery(source: Source, since: DateTime<Utc>, until: DateTime<Utc>) -> Notification {
    match source {
        Source::OpenTripPlanner => note(
            "✅ Orari di nuovo disponibili",
            format!(
                "Muoversi a Torino risponde di nuovo (fermo dalle {} alle {}).",
                local_time(since),
                local_time(until)
            ),
        ),
        Source::GttTripUpdates => note(
            "ℹ️ Previsioni GTT di nuovo disponibili",
            "Le previsioni GTT tornano a essere usate.".to_owned(),
        ),
        Source::GttAlerts => note(
            "ℹ️ Avvisi GTT di nuovo disponibili",
            "Gli avvisi di servizio si aggiornano di nuovo.".to_owned(),
        ),
        Source::StopSync => note(
            "✅ Fermate aggiornate",
            "L'elenco delle fermate è di nuovo aggiornato.".to_owned(),
        ),
        Source::GttStatic => note(
            "ℹ️ Dati GTT aggiornati",
            "Il controllo dei dati statici funziona di nuovo.".to_owned(),
        ),
    }
}

/// Whether the OpenTripPlanner probe is due: no call, success or failure, for 5 minutes.
pub fn probe_due(snapshot: &HealthSnapshot, now: DateTime<Utc>) -> bool {
    let last = snapshot.last_success.max(snapshot.last_failure);
    last.is_none_or(|at| now - at >= PROBE_AFTER)
}

/// The health of every watched source. GTT sources are `None` when GTT is disabled.
pub struct Sources {
    pub upstream: UpstreamClient,
    pub stop_sync: Arc<UpstreamHealth>,
    pub gtt_trip_updates: Option<Arc<UpstreamHealth>>,
    pub gtt_alerts: Option<Arc<UpstreamHealth>>,
    pub gtt_static: Option<Arc<UpstreamHealth>>,
}

impl Sources {
    fn snapshots(&self) -> Vec<(Source, HealthSnapshot)> {
        let mut all = vec![
            (Source::OpenTripPlanner, self.upstream.health().snapshot()),
            (Source::StopSync, self.stop_sync.snapshot()),
        ];
        for (source, health) in [
            (Source::GttTripUpdates, &self.gtt_trip_updates),
            (Source::GttAlerts, &self.gtt_alerts),
            (Source::GttStatic, &self.gtt_static),
        ] {
            if let Some(health) = health {
                all.push((source, health.snapshot()));
            }
        }
        all
    }
}

/// One pass: probe when quiet, evaluate every source, send what is due.
pub async fn tick(
    monitor: &mut Monitor,
    sources: &Sources,
    notifier: &dyn Notifier,
    store: &SchedulerStore,
    now: DateTime<Utc>,
) {
    if probe_due(&sources.upstream.health().snapshot(), now) {
        // The outcome is recorded in the health.
        let _ = sources.upstream.probe().await;
    }
    for (source, snapshot) in sources.snapshots() {
        let Some(due) = monitor.evaluate(source, &snapshot, now) else {
            continue;
        };
        match scheduler::send_and_log(notifier, store, None, KIND, due.notification.clone(), now)
            .await
        {
            Ok(_) => monitor.commit(&due),
            Err(err) => tracing::warn!("cannot send the health alert {:?}: {err}", source),
        }
    }
}

/// Runs forever in the background.
pub fn spawn(
    sources: Sources,
    notifier: Arc<dyn Notifier>,
    store: SchedulerStore,
    clock: Arc<dyn Clock>,
    down_after: Duration,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut monitor = Monitor::new(down_after);
        let mut interval = tokio::time::interval(TICK);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            interval.tick().await;
            tick(
                &mut monitor,
                &sources,
                notifier.as_ref(),
                &store,
                clock.now(),
            )
            .await;
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(minutes: i64) -> DateTime<Utc> {
        // 2026-12-10 06:00 UTC = 07:00 in Rome.
        DateTime::from_timestamp(1_796_882_400, 0).unwrap() + TimeDelta::minutes(minutes)
    }

    fn failing(since: i64) -> HealthSnapshot {
        HealthSnapshot {
            ok: Some(false),
            last_failure: Some(t(since)),
            last_error: Some("upstream timed out".into()),
            consecutive_failures: 3,
            failing_since: Some(t(since)),
            ..Default::default()
        }
    }

    /// Failing since `since`, last failure at `last`.
    fn failing_until(since: i64, last: i64) -> HealthSnapshot {
        HealthSnapshot {
            last_failure: Some(t(last)),
            ..failing(since)
        }
    }

    fn healthy(at: i64) -> HealthSnapshot {
        HealthSnapshot {
            ok: Some(true),
            last_success: Some(t(at)),
            ..Default::default()
        }
    }

    fn monitor() -> Monitor {
        Monitor::new(Duration::from_secs(300))
    }

    #[test]
    fn nothing_before_the_threshold_or_before_any_call() {
        let m = monitor();
        let s = Source::OpenTripPlanner;
        assert!(m.evaluate(s, &HealthSnapshot::default(), t(0)).is_none());
        assert!(m.evaluate(s, &failing(0), t(4)).is_none());
        assert!(m.evaluate(s, &healthy(0), t(10)).is_none());
    }

    #[test]
    fn one_old_failure_is_not_enough() {
        let m = monitor();
        // First failure at 0, nothing since: 10 minutes later still no alert.
        assert!(
            m.evaluate(Source::OpenTripPlanner, &failing(0), t(10))
                .is_none()
        );
        // Failures spanning less than the threshold.
        assert!(
            m.evaluate(Source::OpenTripPlanner, &failing_until(0, 4), t(10))
                .is_none()
        );
        // Spanning exactly the threshold.
        assert!(
            m.evaluate(Source::OpenTripPlanner, &failing_until(0, 5), t(10))
                .is_some()
        );
    }

    #[test]
    fn down_is_sent_once_then_recovery_once() {
        let mut m = monitor();
        let s = Source::OpenTripPlanner;
        let due = m
            .evaluate(s, &failing_until(42, 47), t(47))
            .expect("down alert");
        assert_eq!(due.notification.title, "⚠️ Orari non disponibili");
        assert_eq!(
            due.notification.body,
            "Muoversi a Torino non risponde dalle 7:42: partenze, riepiloghi e corse seguite sono fermi."
        );
        assert_eq!(due.notification.url, "/info");
        assert_eq!(
            due.notification.tag.as_deref(),
            Some("health-opentripplanner")
        );
        m.commit(&due);
        assert!(
            m.evaluate(s, &failing(42), t(60)).is_none(),
            "once per episode"
        );

        let rec = m.evaluate(s, &healthy(70), t(71)).expect("recovery");
        assert_eq!(rec.notification.title, "✅ Orari di nuovo disponibili");
        assert_eq!(
            rec.notification.body,
            "Muoversi a Torino risponde di nuovo (fermo dalle 7:42 alle 8:10)."
        );
        m.commit(&rec);
        assert_eq!(m.state(s), State::Up);
        assert!(m.evaluate(s, &healthy(70), t(80)).is_none());
    }

    #[test]
    fn recovery_only_follows_an_alert() {
        let m = monitor();
        // Failed for 3 minutes (below the threshold) then recovered: silence.
        assert!(
            m.evaluate(Source::OpenTripPlanner, &healthy(3), t(4))
                .is_none()
        );
    }

    #[test]
    fn schema_error_alerts_at_once_and_only_once() {
        let mut m = monitor();
        let s = Source::OpenTripPlanner;
        let mut snap = failing(0);
        snap.schema_error = true;
        snap.last_error = Some("upstream schema error: Field 'nope' undefined".into());
        let due = m.evaluate(s, &snap, t(0)).expect("schema alert");
        assert_eq!(due.notification.title, "🛠️ Muoversi a Torino è cambiato");
        assert!(
            due.notification
                .body
                .starts_with("Le richieste vengono rifiutate: il servizio va aggiornato.\n")
        );
        assert!(due.notification.body.contains("Field 'nope' undefined"));
        m.commit(&due);
        assert!(m.evaluate(s, &snap, t(30)).is_none());
        // Still failing, not a schema error anymore: no extra alert until success.
        assert!(m.evaluate(s, &failing(0), t(30)).is_none());
        assert!(m.evaluate(s, &healthy(31), t(32)).is_some());
    }

    #[test]
    fn schema_after_down_alert_sends_the_schema_alert() {
        let mut m = monitor();
        let s = Source::OpenTripPlanner;
        let down = m.evaluate(s, &failing_until(0, 6), t(6)).unwrap();
        m.commit(&down);
        let mut snap = failing(0);
        snap.schema_error = true;
        let due = m.evaluate(s, &snap, t(7)).unwrap();
        assert!(matches!(due.next, State::Schema { .. }));
    }

    #[test]
    fn schema_flag_is_ignored_for_other_sources() {
        let m = monitor();
        let mut snap = failing(0);
        snap.schema_error = true;
        assert!(m.evaluate(Source::GttAlerts, &snap, t(1)).is_none());
    }

    #[test]
    fn gtt_sources_use_the_quick_threshold_and_their_texts() {
        let m = monitor();
        let due = m
            .evaluate(Source::GttTripUpdates, &failing_until(42, 48), t(48))
            .unwrap();
        assert_eq!(due.notification.title, "ℹ️ Previsioni GTT non disponibili");
        assert_eq!(
            due.notification.body,
            "Dalle 7:42 si usano gli orari di Muoversi a Torino."
        );
        let due = m
            .evaluate(Source::GttAlerts, &failing_until(42, 48), t(48))
            .unwrap();
        assert_eq!(due.notification.title, "ℹ️ Avvisi GTT non disponibili");
        assert_eq!(
            due.notification.body,
            "Dalle 7:42 gli avvisi di servizio non si aggiornano."
        );
    }

    #[test]
    fn slow_sources_wait_a_day_then_recover() {
        let mut m = monitor();
        for source in [Source::StopSync, Source::GttStatic] {
            assert!(m.evaluate(source, &failing(0), t(23 * 60 + 59)).is_none());
            let due = m
                .evaluate(source, &failing_until(0, 24 * 60), t(24 * 60))
                .expect("down after 24 hours");
            m.commit(&due);
            let rec = m
                .evaluate(source, &healthy(25 * 60), t(25 * 60 + 1))
                .unwrap();
            assert_eq!(rec.next, State::Up);
        }
        let due = monitor()
            .evaluate(Source::StopSync, &failing_until(0, 24 * 60), t(24 * 60))
            .unwrap();
        assert_eq!(
            due.notification.title,
            "⚠️ Aggiornamento fermate non riuscito"
        );
    }

    #[test]
    fn a_send_failure_leaves_the_state_so_the_alert_is_retried() {
        let m = monitor();
        let first = m.evaluate(Source::OpenTripPlanner, &failing_until(0, 6), t(6));
        // Not committed: the next tick yields the same alert.
        let second = m.evaluate(Source::OpenTripPlanner, &failing_until(0, 7), t(7));
        assert_eq!(first.map(|d| d.next), second.map(|d| d.next));
        assert_eq!(m.state(Source::OpenTripPlanner), State::Up);
    }

    #[test]
    fn probe_is_due_after_five_quiet_minutes() {
        assert!(probe_due(&HealthSnapshot::default(), t(0)));
        assert!(!probe_due(&healthy(0), t(4)));
        assert!(probe_due(&healthy(0), t(5)));
        assert!(
            !probe_due(&failing(3), t(7)),
            "last call counts, failure or not"
        );
    }

    #[test]
    fn disabled_gtt_sources_are_not_watched() {
        let sources = Sources {
            upstream: UpstreamClient::new(
                "http://127.0.0.1:9/".parse().unwrap(),
                Duration::from_secs(1),
            )
            .unwrap(),
            stop_sync: Arc::default(),
            gtt_trip_updates: None,
            gtt_alerts: None,
            gtt_static: None,
        };
        let watched: Vec<Source> = sources.snapshots().into_iter().map(|(s, _)| s).collect();
        assert_eq!(watched, vec![Source::OpenTripPlanner, Source::StopSync]);
    }
}
