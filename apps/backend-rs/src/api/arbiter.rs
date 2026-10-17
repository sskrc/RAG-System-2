//! The arbiter's routes, for the other processes on this node (the RAG
//! index worker): its media slots and its GPU groups, under the workers'
//! router (`common::arbiter::protocol`). One queue and one bound for every
//! ffmpeg / ImageMagick job (PA-203), and one holder per GPU group whatever
//! process asks.

use crate::api::error::AppError;
use crate::common::arbiter::media::{self, MediaJobClass};
use crate::common::arbiter::protocol::{
    GpuClaims, GpuClaimsQuery, GpuClient, GpuFree, GpuFreeRequest, GpuGrant, GpuReleaseRequest, GpuRenewRequest,
    GpuRenewed, GpuRequest, GpuYieldRequest, MediaLeaseGrant, MediaLeaseRef, MediaLeaseRequest, ReleaseHolderRequest,
};
use crate::common::arbiter::arbiter;
use axum::extract::Query;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;

fn answer<T: serde::Serialize>(result: Result<T, String>) -> Response {
    match result {
        Ok(value) => Json(value).into_response(),
        Err(error) => AppError::internal(error).into_response(),
    }
}

fn done(result: Result<(), String>) -> Response {
    match result {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(error) => AppError::internal(error).into_response(),
    }
}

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

pub async fn acquire_gpu(Json(request): Json<GpuRequest>) -> Response {
    answer(arbiter().gpu.acquire_gpu(&request).await.map(|granted| GpuGrant { granted }))
}

pub async fn renew_gpu(Json(request): Json<GpuRenewRequest>) -> Response {
    answer(arbiter().gpu.renew_gpu(&request.group, &request.holder, request.lease_seconds).await.map(|renewed| GpuRenewed { renewed }))
}

pub async fn release_gpu(Json(request): Json<GpuReleaseRequest>) -> Response {
    done(arbiter().gpu.release_gpu(&request.group, &request.holder).await)
}

pub async fn wait_gpu_free(Json(request): Json<GpuFreeRequest>) -> Response {
    answer(GpuClient::wait_free(&arbiter().gpu, &request.groups, request.wait_seconds).await.map(|free| GpuFree { free }))
}

/// A batch paused for a chat claim, or going on again: the chat's turn waits
/// for the mark.
pub async fn set_gpu_yielded(Json(request): Json<GpuYieldRequest>) -> Response {
    done(GpuClient::set_yielded(&arbiter().gpu, &request.group, &request.holder, request.yielded).await)
}

/// Whether a chat claim is live on the group; a paused batch waits here for
/// it to end.
pub async fn gpu_claims(Query(query): Query<GpuClaimsQuery>) -> Response {
    answer(GpuClient::wait_claims_over(&arbiter().gpu, &query.group, query.wait_seconds).await.map(|claimed| GpuClaims { claimed }))
}

/// A worker that starts again gives back what its last run held.
pub async fn release_holder(Json(request): Json<ReleaseHolderRequest>) -> Response {
    done(GpuClient::release_holder(&arbiter().gpu, &request.holder).await)
}
