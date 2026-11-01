//! The words of the RAG index's units, kept by the backend for the lexical
//! search (`rag_unit_texts`, ai-router-2026-11-01.md C2b). The index worker
//! writes them along with the vectors, over the worker API, and the search
//! reads them in the backend.

use crate::api::error::AppError;
use crate::api::ApiState;
use crate::stores::system_store::RagLexicalUnit;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use std::sync::Arc;

/// The most one request carries.
pub const BODY_LIMIT: usize = 16 << 20;

#[derive(Deserialize)]
pub struct Units {
    pub units: Vec<RagLexicalUnit>,
    /// The file's earlier units go (the first request of an index made again);
    /// otherwise only the units with these indexes are replaced.
    #[serde(default)]
    pub replace_all: bool,
}

/// `POST /api/v1/worker/files/:uuid/lexical`: the units' words. 404: the file has
/// no inode any more.
pub async fn worker_write(State(state): State<Arc<ApiState>>, Path(uuid): Path<String>, Json(body): Json<Units>) -> Response {
    let system = state.system.clone();
    let written = tokio::task::spawn_blocking(move || system.replace_rag_lexical(&uuid, &body.units, body.replace_all)).await;
    match written {
        Ok(Ok(true)) => StatusCode::NO_CONTENT.into_response(),
        Ok(Ok(false)) => AppError::not_found("the file is gone").into_response(),
        Ok(Err(error)) => AppError::internal(error.to_string()).into_response(),
        Err(error) => AppError::internal(error.to_string()).into_response(),
    }
}

/// `DELETE /api/v1/worker/files/:uuid/lexical`: the words of a file whose vectors were deleted.
pub async fn worker_delete(State(state): State<Arc<ApiState>>, Path(uuid): Path<String>) -> Response {
    let system = state.system.clone();
    match tokio::task::spawn_blocking(move || system.delete_rag_lexical(&uuid)).await {
        Ok(Ok(())) => StatusCode::NO_CONTENT.into_response(),
        Ok(Err(error)) => AppError::internal(error.to_string()).into_response(),
        Err(error) => AppError::internal(error.to_string()).into_response(),
    }
}
