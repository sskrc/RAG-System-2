//! `/system/services`: whether each service answers, as the background
//! rounds found it (`services::liveness`). Nothing is probed here, so the
//! answer never waits on a server (ai-liveness-polling-2026-10-16.md).
//!
//! The monitored set follows the endpoint table (`common::config`) plus the
//! fixed infrastructure, so a service added to the table is monitored, and
//! shown, without touching this file or the dashboard.

use crate::api::ApiState;
use axum::{extract::State, response::IntoResponse, Json};
use std::sync::Arc;

/// GET /api/fs/system/services: the last round, when it finished, and this
/// backend's version.
pub async fn get_service_health(State(state): State<Arc<ApiState>>) -> impl IntoResponse {
    let snapshot = state.liveness.snapshot();
    Json(serde_json::json!({
        "core": { "version": env!("CARGO_PKG_VERSION") },
        "checked_at": snapshot.checked_at,
        "services": snapshot.services,
    }))
}
