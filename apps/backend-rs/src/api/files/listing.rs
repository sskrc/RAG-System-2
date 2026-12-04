//! The children of a folder that the caller can see, as JSON in pages
//! or as a stream.

use super::*;

/// The children of `ino` that `uid` may see.
///
/// The JSON and SSE handlers below used to carry a copy of this each —
/// directory lookup, visibility check on the directory, child load, visibility
/// filter — so fixing one left the other behind.
///
/// Returns the inodes unshaped: `inode_for_response` is applied per item by the
/// caller, so the SSE version can shape lazily as it streams instead of
/// building the whole list first.
fn resolve_visible_children(
    state: &Arc<crate::api::ApiState>,
    ino: u64,
    uid: u32,
) -> Result<Vec<Arc<Inode>>, axum::response::Response> {
    let not_found = || AppError::not_found("Directory not found").into_response();
    let inode = match state.metadata.get_inode(ino) {
        Ok(Some(inode)) => inode,
        Ok(None) => return Err(not_found()),
        Err(e) => return Err(AppError::internal(e.to_string()).into_response()),
    };
    if !check_visible(state, &inode, uid) {
        return Err(not_found());
    }
    match state.metadata.get_children_metadata(ino) {
        Ok(children) => Ok(children
            .into_iter()
            .filter(|child| check_visible(state, child, uid))
            .collect()),
        Err(e) => Err(AppError::internal(e.to_string()).into_response()),
    }
}

/// Children returned in one JSON response. A directory with 100k entries used
/// to serialize all of them — and `inode_for_response` runs a recursive size
/// query per subdirectory, so the cost was per entry, not per byte.
/// The cap is generous because this endpoint is only the
/// fallback for the SSE stream and the client virtualizes the list anyway.
pub(super) const DEFAULT_CHILDREN_LIMIT: usize = 10_000;

pub async fn get_children(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(ino): Path<u64>,
    Query(query): Query<ListChildrenQuery>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    state.files.reconcile_before_listing_async(ino).await;
    let visible = match resolve_visible_children(&state, ino, uid) {
        Ok(visible) => visible,
        Err(response) => return response,
    };

    // Paged after the visibility filter, never before: slicing first would
    // hand back short pages and skip entries at the boundaries, which is the
    // mistake `GET /photos/assets` was deleted for.
    let total = visible.len();
    let offset = query.offset.unwrap_or(0).min(total);
    let limit = query.limit.unwrap_or(DEFAULT_CHILDREN_LIMIT).max(1);
    let end = offset.saturating_add(limit).min(total);
    // One query for the whole page's subdirectories, so `inode_for_response`
    // below finds every size already cached.
    let page = &visible[offset..end];
    let dirs: Vec<u64> = page
        .iter()
        .filter(|child| needs_recursive_size(child))
        .map(|child| child.id)
        .collect();
    recursive_sizes(&state, &dirs, uid);
    let children: Vec<_> = page
        .iter()
        .map(|child| inode_for_viewer(&state, child, uid))
        .collect();

    (
        StatusCode::OK,
        [
            ("X-Total-Count", total.to_string()),
            ("X-Has-More", (end < total).to_string()),
            ("X-Next-Offset", end.to_string()),
        ],
        Json(children),
    )
        .into_response()
}

pub async fn get_children_stream(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(ino): Path<u64>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    state.files.reconcile_before_listing_async(ino).await;
    let visible = match resolve_visible_children(&state, ino, uid) {
        Ok(visible) => visible,
        Err(response) => return response,
    };
    // Same prefetch as the JSON version: one query for every subdirectory,
    // then the stream shapes lazily.
    let dirs: Vec<u64> = visible
        .iter()
        .filter(|child| needs_recursive_size(child))
        .map(|child| child.id)
        .collect();
    recursive_sizes(&state, &dirs, uid);
    // Unpaged on purpose: the point of the stream is that the client starts
    // rendering before the last entry is shaped.
    let stream = stream::iter(visible)
        .map(move |child_arc| {
            let child = inode_for_viewer(&state, &child_arc, uid);
            Ok::<Event, Infallible>(Event::default().json_data(child).unwrap())
        })
        .chain(stream::once(async {
            Ok::<Event, Infallible>(Event::default().event("end").data("done"))
        }));
    // A proxy in front (nginx) is told not to hold the rows back until the
    // folder is complete: they arrived all at once (Issue #22,
    // github-issues-19-30-2026-12-04.md).
    ([("X-Accel-Buffering", "no")], Sse::new(stream)).into_response()
}
