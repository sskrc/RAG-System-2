//! The backend's media-job slots, lent to the other processes on this node
//! (the RAG index worker) so there is one queue and one bound for every
//! ffmpeg / ImageMagick job (PA-203). See `workers::media_jobs`.

use crate::api::error::AppError;
use crate::workers::media_jobs::{self, LeaseGrant, LeaseRef, LeaseRequest, MediaJobClass};
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use std::sync::Arc;

/// Waits up to `LEASE_WAIT` for a slot of the requested class; 204 when none
/// came, and the borrower asks again.
pub async fn acquire(
    headers: HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(request): Json<LeaseRequest>,
) -> Response {
    if let Err(rejection) = super::util::ensure_internal_request(&headers, &state) {
        return rejection;
    }
    let Some(class) = MediaJobClass::parse(&request.class) else {
        return AppError::bad_request("unknown media job class").into_response();
    };
    match media_jobs::leases().lend(class, media_jobs::LEASE_WAIT).await {
        Some(lease_id) => Json(LeaseGrant {
            lease_id,
            ttl_seconds: media_jobs::LEASE_TTL.as_secs(),
        })
        .into_response(),
        None => StatusCode::NO_CONTENT.into_response(),
    }
}

pub async fn heartbeat(
    headers: HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(lease): Json<LeaseRef>,
) -> Response {
    if let Err(rejection) = super::util::ensure_internal_request(&headers, &state) {
        return rejection;
    }
    if media_jobs::leases().renew(&lease.lease_id) {
        StatusCode::NO_CONTENT.into_response()
    } else {
        AppError::from(StatusCode::NOT_FOUND).into_response()
    }
}

pub async fn release(
    headers: HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(lease): Json<LeaseRef>,
) -> Response {
    if let Err(rejection) = super::util::ensure_internal_request(&headers, &state) {
        return rejection;
    }
    media_jobs::leases().give_back(&lease.lease_id);
    StatusCode::NO_CONTENT.into_response()
}
