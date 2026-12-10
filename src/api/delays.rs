use axum::{
    Json,
    extract::{Query, State, rejection::QueryRejection},
};
use serde::Deserialize;

use super::{AppState, error::ApiError, rules::find_stop, stops::check_range};
use crate::{
    delays::{self, DelayHistory},
    rules::hh_mm,
};

const DEFAULT_TOLERANCE_MINUTES: u32 = 2;
const MAX_TOLERANCE_MINUTES: u32 = 10;
const MAX_LINE_LEN: usize = 10;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DelaysParams {
    stop: String,
    line: String,
    time: String,
    tolerance: Option<u32>,
}

/// How late the run of a line at a stop, around a time of day, usually is.
pub async fn delays(
    State(state): State<AppState>,
    params: Result<Query<DelaysParams>, QueryRejection>,
) -> Result<Json<DelayHistory>, ApiError> {
    let Query(params) = params.map_err(|err| ApiError::InvalidRequest(err.body_text()))?;
    let time = hh_mm::parse(&params.time).ok_or_else(|| {
        ApiError::InvalidRequest(format!("invalid time {:?}, expected HH:MM", params.time))
    })?;
    let line = params.line.trim();
    if line.is_empty() || line.chars().count() > MAX_LINE_LEN {
        return Err(ApiError::InvalidRequest(format!(
            "line must have 1 to {MAX_LINE_LEN} characters"
        )));
    }
    let tolerance = check_range(
        "tolerance",
        params.tolerance.unwrap_or(DEFAULT_TOLERANCE_MINUTES),
        0,
        MAX_TOLERANCE_MINUTES,
    )?;
    let stop = find_stop(&state, &params.stop).await?;
    Ok(Json(
        delays::lookup(
            &state.scheduler,
            &stop.id,
            line,
            time,
            tolerance,
            state.clock.now(),
        )
        .await?,
    ))
}
