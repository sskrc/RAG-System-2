//! The record of whose vectors the RAG collection holds, and the way to make
//! the index again when AI-Router's embedding is another model
//! (`services::index_router`, ai-router-2026-11-01.md section 9).

use crate::api::error::AppError;
use crate::api::util::AuthUid;
use crate::api::ApiState;
use crate::services::index_router::{self, EmbeddingRecord};
use axum::{extract::State, http::StatusCode, response::IntoResponse, response::Response, Json};
use serde_json::json;
use std::sync::Arc;

/// `GET /api/v1/worker/embedding/record`: what the index worker holds its
/// vectors to.
pub async fn worker_record(State(state): State<Arc<ApiState>>) -> Response {
    Json(json!({ "record": index_router::recorded(&state) })).into_response()
}

/// `POST /api/v1/worker/embedding/record`: the index worker records the first
/// vectors it made. A record that is already there and says something else
/// is not overwritten (409): only [`reindex`] changes what the index holds.
pub async fn worker_write_record(State(state): State<Arc<ApiState>>, Json(record): Json<EmbeddingRecord>) -> Response {
    if record.model.trim().is_empty() || record.dimension == 0 {
        return AppError::bad_request("a record names a model and a size").into_response();
    }
    match index_router::recorded(&state) {
        Some(existing) if existing != record => AppError::conflict("the index holds the vectors of another model").into_response(),
        Some(_) => StatusCode::NO_CONTENT.into_response(),
        None => match index_router::write_record(&state, &record) {
            Ok(()) => StatusCode::NO_CONTENT.into_response(),
            Err(error) => AppError::internal(error).into_response(),
        },
    }
}

/// `POST /api/fs/ai/embedding/reindex`: the administrator's answer to a model
/// that changed. The router's embedding is asked for a vector, the RAG
/// collection is made again with its size, no file counts as indexed (the
/// reconcile queues them all; what the models read of a file is kept, so the
/// captions, the text and the words are embedded again, not read again), and
/// the record says the new model. Admin only.
pub async fn reindex(AuthUid(uid): AuthUid, State(state): State<Arc<ApiState>>) -> Response {
    if !state.is_admin_uid(uid) {
        return AppError::forbidden("Admin privileges required").into_response();
    }
    let settings = state.settings.current();
    let Some(client) = crate::services::ai_router::router_client(&state.clients, &settings.ai_router_url, &settings.ai_router_token) else {
        return AppError::conflict("AI-Router is not set").into_response();
    };
    let Some(row) = index_router::current_row(&state) else {
        return AppError::conflict("AI-Router has no embedding for this token").into_response();
    };
    let options = ai_router_client::CallOptions::class(ai_router_client::LeaseClass::Interactive);
    let made = match index_router::embed(&client, &row, &["dimension".to_string()], &options).await {
        Ok(made) => made,
        Err(failure) => return AppError::new(StatusCode::SERVICE_UNAVAILABLE, failure.to_string()).into_response(),
    };
    let Some(record) = index_router::record_of(&made) else {
        return AppError::new(StatusCode::SERVICE_UNAVAILABLE, "AI-Router's embedding made no vector").into_response();
    };
    if let Err(error) = state.qdrant.recreate_collection(state.qdrant.rag_collection(), record.dimension, crate::common::qdrant::RAG_PAYLOAD_INDEXES).await {
        return AppError::new(StatusCode::SERVICE_UNAVAILABLE, error).into_response();
    }
    let (clearing, new_record) = (state.clone(), record.clone());
    let cleared = tokio::task::spawn_blocking(move || {
        let cleared = clearing.system.clear_all_rag_index_state().map_err(|error| error.to_string())?;
        index_router::write_record(&clearing, &new_record)?;
        // Their words are made again with them.
        clearing.system.clear_all_rag_lexical().map_err(|error| error.to_string())?;
        Ok::<_, String>(cleared)
    })
    .await
    .unwrap_or_else(|error| Err(error.to_string()));
    let cleared = match cleared {
        Ok(cleared) => cleared,
        Err(error) => return AppError::internal(error).into_response(),
    };
    state.catch_ups.rag.request();
    tracing::warn!(model = record.model, dimension = record.dimension, files = cleared, "the RAG index is made again for another embedding model");
    Json(json!({ "model": record.model, "dimension": record.dimension, "files": cleared })).into_response()
}
