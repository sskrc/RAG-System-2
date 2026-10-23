//! A video's storyboard for the seek bar (`services::storyboards`): the
//! layout as JSON and the picture, for the owner and a share's visitor alike
//! (`file_routes`). Served when the worker has made one for the file's
//! current content; 404 meanwhile, never made here.

use crate::services::storyboards;
use axum::body::Body;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use std::sync::Arc;

/// Not (yet) made: the player shows the time alone and asks again later.
fn not_made() -> Response {
    Response::builder()
        .status(StatusCode::NOT_FOUND)
        .header("Cache-Control", "no-store")
        .body(Body::empty())
        .unwrap()
        .into_response()
}

/// What `servable` finds, off the runtime's threads (small reads).
async fn find(
    state: &Arc<super::ApiState>,
    access: &crate::api::file_access::FileAccess,
) -> Option<(storyboards::StoryboardLayout, std::path::PathBuf)> {
    let (storage, inode) = (state.storage.clone(), access.inode().clone());
    tokio::task::spawn_blocking(move || storyboards::servable(&storage, &inode)).await.ok().flatten()
}

/// `GET files/:uuid/storyboard`: where the frames are in the picture.
pub async fn get_file_storyboard(
    State(state): State<Arc<super::ApiState>>,
    access: crate::api::file_access::FileAccess,
) -> Response {
    match find(&state, &access).await {
        Some((layout, _)) => {
            ([("Cache-Control", "private, no-cache")], axum::Json(layout)).into_response()
        }
        None => not_made(),
    }
}

/// `GET files/:uuid/storyboard/image`: the frames as one JPEG. Revalidated
/// like the thumbnails: the content may be written again and the picture
/// made again in place.
pub async fn get_file_storyboard_image(
    State(state): State<Arc<super::ApiState>>,
    access: crate::api::file_access::FileAccess,
    headers: axum::http::HeaderMap,
) -> Response {
    let Some((_, picture)) = find(&state, &access).await else {
        return not_made();
    };
    let Ok(file) = tokio::fs::File::open(&picture).await else {
        return not_made();
    };
    let base = Response::builder().header("Content-Type", "image/jpeg").header("Cache-Control", "private, no-cache");
    crate::api::serve::serve_ranged(file, &headers, false, base).await.into_response()
}
