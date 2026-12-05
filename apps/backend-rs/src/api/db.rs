use crate::api::error::AppError;
use axum::{
    extract::{Path, State},
    http::StatusCode,
    response::IntoResponse,
    Json,
};
use std::sync::Arc;

use crate::common::sqlite_preview::PreviewError;

/// The database file the request may read, as its backend opened it
/// (security-review-fixes-2026-10-06.md SR-91).
fn readable_db(
    access: &crate::api::file_access::FileAccess,
    state: &super::ApiState,
) -> Result<crate::storage::local_read::LocalRead, axum::response::Response> {
    state.files.read(access.inode()).ok()
        .ok_or_else(|| AppError::not_found("File not found").into_response())
}

/// A preview's failure as a response: the file would not open (400), there
/// is no such table (404), the uploader's SQL ran out of its budget or built
/// a value too large (422: the uploader's file, not the server), else 500.
fn preview_error(error: PreviewError) -> axum::response::Response {
    match error {
        PreviewError::Open(why) => AppError::bad_request(format!("Failed to open database: {why}")).into_response(),
        PreviewError::NoSuchTable => AppError::not_found("No such table").into_response(),
        PreviewError::TookTooLong => {
            AppError::new(StatusCode::UNPROCESSABLE_ENTITY, "The query took too long and was stopped").into_response()
        }
        PreviewError::ValueTooLarge => {
            AppError::new(StatusCode::UNPROCESSABLE_ENTITY, "A value in the table is too large to preview").into_response()
        }
        PreviewError::Other(why) => AppError::internal(why).into_response(),
    }
}

/// Run `work` (a parse of the user's database, in the parser helper) on a
/// blocking thread, in one of the few heavy-read slots (SC-7): held by the
/// thread that reads, so a client that goes away does not free the slot early.
async fn with_user_database<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, PreviewError> + Send + 'static,
) -> Result<T, axum::response::Response> {
    let Some(slot) = crate::common::heavy_read::enter().await else {
        return Err(AppError::from(crate::common::heavy_read::Busy).into_response());
    };
    let task = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        work()
    });
    match task.await {
        Ok(Ok(answer)) => Ok(answer),
        Ok(Err(error)) => Err(preview_error(error)),
        Err(error) => Err(AppError::internal(format!("database preview failed: {error}")).into_response()),
    }
}

pub async fn list_tables(
    access: crate::api::file_access::FileAccess,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let db = match readable_db(&access, &state) {
        Ok(db) => db,
        Err(response) => return response,
    };
    let path = db.path().to_path_buf();
    match with_user_database(move || crate::common::parse_helper::sqlite_tables(&path)).await {
        Ok(tables) => (StatusCode::OK, Json(tables)).into_response(),
        Err(response) => response,
    }
}

/// The decks and first notes of an Anki package, read in the parser helper
/// like a SQLite file.
pub async fn anki_cards(
    access: crate::api::file_access::FileAccess,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let package = match readable_db(&access, &state) {
        Ok(package) => package,
        Err(response) => return response,
    };
    let path = package.path().to_path_buf();
    let limit = crate::common::archive::archive_extract_max_bytes();
    match with_user_database(move || crate::common::parse_helper::anki_cards(&path, limit)).await {
        Ok(cards) => (StatusCode::OK, Json(cards)).into_response(),
        Err(response) => response,
    }
}

pub async fn get_table_data(
    access: crate::api::file_access::FileAccess,
    Path(params): Path<std::collections::HashMap<String, String>>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let table = params.get("table").cloned().unwrap_or_default();
    let db = match readable_db(&access, &state) {
        Ok(db) => db,
        Err(response) => return response,
    };
    if table.is_empty() || table.contains('\0') {
        return AppError::bad_request("Invalid table name").into_response();
    }
    let path = db.path().to_path_buf();
    match with_user_database(move || crate::common::parse_helper::sqlite_table(&path, &table)).await {
        Ok(content) => (StatusCode::OK, Json(content)).into_response(),
        Err(response) => response,
    }
}
