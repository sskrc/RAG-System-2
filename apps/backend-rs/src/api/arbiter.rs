//! The arbiter's routes, for the other processes on this node (the RAG
//! index worker): its media slots, under the workers' router
//! (`common::arbiter::protocol`). One queue and one bound for every ffmpeg /
//! ImageMagick job (PA-203). The GPU's order is AI-Router's, not served here
//! (ai-removed-from-rag-system-2026-11-01.md).

use crate::api::error::AppError;
use crate::common::arbiter::media::{self, MediaJobClass};
use crate::common::arbiter::protocol::{MediaLeaseGrant, MediaLeaseRef, MediaLeaseRequest};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;

/// Waits up to `LEASE_WAIT` for a media slot of the requested class; 204
/// when none came, and the borrower asks again.
pub async fn acquire_media(Json(request): Json<MediaLeaseRequest>) -> Response {
    let Some(class) = MediaJobClass::parse(&request.class) else {
        return AppError::bad_request("unknown media job class").into_response();
    };
    match media::leases().lend(class, media::LEASE_WAIT).await {
        Some(lease_id) => Json(MediaLeaseGrant { lease_id, ttl_seconds: media::LEASE_TTL.as_secs() }).into_response(),
        None => StatusCode::NO_CONTENT.into_response(),
    }
}

pub async fn renew_media(Json(lease): Json<MediaLeaseRef>) -> Response {
    if media::leases().renew(&lease.lease_id) {
        StatusCode::NO_CONTENT.into_response()
    } else {
        AppError::from(StatusCode::NOT_FOUND).into_response()
    }
}

pub async fn release_media(Json(lease): Json<MediaLeaseRef>) -> Response {
    media::leases().give_back(&lease.lease_id);
    StatusCode::NO_CONTENT.into_response()
}
