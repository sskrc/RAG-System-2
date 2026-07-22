use axum::{response::IntoResponse, Json};

pub async fn get_capabilities() -> impl IntoResponse {
    Json(crate::common::media_types::media_capabilities())
}
