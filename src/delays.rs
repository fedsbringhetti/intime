//! Delay history (Phase 3, step 9): what a run "usually" does, from the delays recorded when
//! tracked runs end. A run is found by stop, line and local time of day, never by trip id:
//! trip ids change between days.

use chrono::{DateTime, Duration, NaiveDate, NaiveTime, Timelike, Utc};
use serde::Serialize;

use crate::{
    rules::schedule::local_date,
    scheduler::store::{ObservedDelay, SchedulerStore, SchedulerStoreError},
    time::TIME_ZONE,
};

/// How far back the history looks.
pub const WINDOW_DAYS: i64 = 90;
/// A delay under this many seconds counts as on time (early runs included).
const ON_TIME_SECONDS: i64 = 60;
/// How many days `recent` lists.
const RECENT: usize = 10;

const DAY_SECONDS: i64 = 86_400;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DelayStats {
    pub days: usize,
    /// Rounded; `None` without data.
    pub average_seconds: Option<i64>,
    pub worst_seconds: Option<i64>,
    pub on_time_days: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RecentDelay {
    pub date: NaiveDate,
    pub delay_seconds: i64,
    pub source: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DelayHistory {
    #[serde(flatten)]
    pub stats: DelayStats,
    pub recent: Vec<RecentDelay>,
}

/// Whether the local time of day of `scheduled` is within `tolerance_minutes` of `time`.
/// Compared on a circular day, so 23:59 and 00:01 are two minutes apart. Wall-clock time is
/// used, so daylight saving days need no special case: 02:30 means 02:30 whichever of the two
/// that day has.
pub fn matches_time(scheduled: DateTime<Utc>, time: NaiveTime, tolerance_minutes: u32) -> bool {
    let local = scheduled.with_timezone(&TIME_ZONE).time();
    let diff = (i64::from(local.num_seconds_from_midnight())
        - i64::from(time.num_seconds_from_midnight()))
    .abs();
    diff.min(DAY_SECONDS - diff) <= i64::from(tolerance_minutes) * 60
}

/// Statistics of delays in seconds.
pub fn stats(delays: &[i64]) -> DelayStats {
    let days = delays.len();
    if days == 0 {
        return DelayStats {
            days,
            average_seconds: None,
            worst_seconds: None,
            on_time_days: 0,
        };
    }
    let sum: i64 = delays.iter().sum();
    DelayStats {
        days,
        average_seconds: Some((sum as f64 / days as f64).round() as i64),
        worst_seconds: delays.iter().copied().max(),
        on_time_days: delays.iter().filter(|d| **d < ON_TIME_SECONDS).count(),
    }
}

/// The history of a run from rows already filtered by stop and line, newest first.
pub fn history(rows: &[ObservedDelay], time: NaiveTime, tolerance_minutes: u32) -> DelayHistory {
    let matching: Vec<&ObservedDelay> = rows
        .iter()
        .filter(|row| {
            row.source != "scheduled" && matches_time(row.scheduled, time, tolerance_minutes)
        })
        .collect();
    let delays: Vec<i64> = matching.iter().map(|row| row.delay_seconds).collect();
    DelayHistory {
        stats: stats(&delays),
        recent: matching
            .iter()
            .take(RECENT)
            .map(|row| RecentDelay {
                date: row.service_date,
                delay_seconds: row.delay_seconds,
                source: row.source.clone(),
            })
            .collect(),
    }
}

/// The history of the run of `line` at `stop_id` around `time` (Europe/Rome), over the last
/// [`WINDOW_DAYS`] days.
pub async fn lookup(
    store: &SchedulerStore,
    stop_id: &str,
    line: &str,
    time: NaiveTime,
    tolerance_minutes: u32,
    now: DateTime<Utc>,
) -> Result<DelayHistory, SchedulerStoreError> {
    let since = local_date(now) - Duration::days(WINDOW_DAYS);
    let rows = store.observed_delays(stop_id, line, since).await?;
    Ok(history(&rows, time, tolerance_minutes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn utc(text: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(text).unwrap().to_utc()
    }

    fn time(h: u32, m: u32) -> NaiveTime {
        NaiveTime::from_hms_opt(h, m, 0).unwrap()
    }

    #[test]
    fn matches_within_the_tolerance_in_local_time() {
        // 07:05Z is 08:05 in Rome in winter, 09:05 in summer.
        assert!(matches_time(utc("2026-12-01T07:05:00Z"), time(8, 5), 0));
        assert!(matches_time(utc("2026-12-01T07:07:00Z"), time(8, 5), 2));
        assert!(!matches_time(utc("2026-12-01T07:08:00Z"), time(8, 5), 2));
        assert!(matches_time(utc("2026-07-01T07:05:00Z"), time(9, 5), 0));
        assert!(!matches_time(utc("2026-07-01T07:05:00Z"), time(8, 5), 2));
    }

    #[test]
    fn matches_around_midnight() {
        // 22:59Z is 23:59 in Rome in winter; 23:01Z is 00:01 the day after.
        assert!(matches_time(utc("2026-12-01T22:59:00Z"), time(0, 1), 2));
        assert!(matches_time(utc("2026-12-01T23:01:00Z"), time(23, 59), 2));
        assert!(!matches_time(utc("2026-12-01T23:03:00Z"), time(23, 59), 2));
    }

    #[test]
    fn matches_on_daylight_saving_days() {
        // 2026-03-29: clocks go 02:00 -> 03:00. 01:30Z is 03:30 local, 00:30Z is 01:30.
        assert!(matches_time(utc("2026-03-29T01:30:00Z"), time(3, 30), 0));
        assert!(matches_time(utc("2026-03-29T00:30:00Z"), time(1, 30), 0));
        // 2026-10-25: 02:00 -> 03:00 back to 02:00; 02:30 happens twice (00:30Z and 01:30Z).
        assert!(matches_time(utc("2026-10-25T00:30:00Z"), time(2, 30), 0));
        assert!(matches_time(utc("2026-10-25T01:30:00Z"), time(2, 30), 0));
        // Across the change an hour apart in UTC is not "close" in wall time.
        assert!(!matches_time(utc("2026-10-25T01:30:00Z"), time(3, 30), 2));
        let _ = chrono::Utc.timestamp_opt(0, 0);
    }

    #[test]
    fn stats_cover_empty_early_and_late_runs() {
        let empty = stats(&[]);
        assert_eq!(empty.days, 0);
        assert_eq!(empty.average_seconds, None);
        assert_eq!(empty.worst_seconds, None);
        assert_eq!(empty.on_time_days, 0);

        let some = stats(&[-30, 59, 60, 420]);
        assert_eq!(some.days, 4);
        assert_eq!(some.average_seconds, Some(127)); // 509 / 4 = 127.25
        assert_eq!(some.worst_seconds, Some(420));
        assert_eq!(some.on_time_days, 2);
    }

    fn row(date: (i32, u32, u32), scheduled: &str, delay: i64, source: &str) -> ObservedDelay {
        let scheduled = utc(scheduled);
        ObservedDelay {
            service_date: NaiveDate::from_ymd_opt(date.0, date.1, date.2).unwrap(),
            trip_id: format!("trip-{}-{}", date.1, date.2),
            stop_id: "gtt:39".into(),
            line: "4".into(),
            scheduled,
            final_expected: scheduled + Duration::seconds(delay),
            delay_seconds: delay,
            source: source.into(),
        }
    }

    #[test]
    fn history_skips_scheduled_source_and_other_times() {
        let rows = vec![
            row((2026, 12, 3), "2026-12-03T07:06:00Z", 120, "gtt"),
            row((2026, 12, 2), "2026-12-02T07:05:00Z", 0, "scheduled"),
            row((2026, 12, 1), "2026-12-01T07:30:00Z", 900, "gtt"),
            row((2026, 11, 30), "2026-11-30T07:05:00Z", 60, "otp"),
        ];
        let result = history(&rows, time(8, 5), 2);
        assert_eq!(result.stats.days, 2);
        assert_eq!(result.stats.average_seconds, Some(90));
        assert_eq!(result.recent.len(), 2);
        assert_eq!(result.recent[0].delay_seconds, 120);
        assert_eq!(result.recent[0].source, "gtt");
    }

    #[test]
    fn recent_lists_at_most_ten_days() {
        let rows: Vec<ObservedDelay> = (1..=12)
            .rev()
            .map(|d| {
                row(
                    (2026, 11, d),
                    &format!("2026-11-{d:02}T07:05:00Z"),
                    10,
                    "gtt",
                )
            })
            .collect();
        let result = history(&rows, time(8, 5), 2);
        assert_eq!(result.stats.days, 12);
        assert_eq!(result.recent.len(), 10);
        assert_eq!(
            result.recent[0].date,
            NaiveDate::from_ymd_opt(2026, 11, 12).unwrap()
        );
    }
}
