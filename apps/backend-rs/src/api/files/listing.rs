//! The children of a folder that the caller can see, as JSON in pages
//! or as a stream.

use super::*;
use axum::response::sse::KeepAlive;

/// The children of `ino` that `uid` may see.
///
/// The JSON and SSE handlers below used to carry a copy of this each —
/// directory lookup, visibility check on the directory, child load, visibility
/// filter — so fixing one left the other behind.
///
/// Returns the inodes unshaped: the caller shapes them, the SSE version
/// lazily as it streams instead of building the whole list first. The
/// folders seen only through what is below them are asked about together
/// (`visible_among`), not a query each.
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
        Ok(children) => Ok(crate::services::access::visible_among(state, children, uid)),
        Err(e) => Err(AppError::internal(e.to_string()).into_response()),
    }
}

/// [`resolve_visible_children`] after the folder is compared with its source,
/// off the async threads: a folder of 100k entries is loaded and filtered
/// here, and the workers serve every other request meanwhile.
async fn visible_children(
    state: &Arc<crate::api::ApiState>,
    ino: u64,
    uid: u32,
) -> Result<Vec<Arc<Inode>>, axum::response::Response> {
    state.files.reconcile_before_listing_async(ino).await;
    let state = state.clone();
    tokio::task::spawn_blocking(move || resolve_visible_children(&state, ino, uid))
        .await
        .unwrap_or_else(|e| Err(AppError::internal(e.to_string()).into_response()))
}

/// `children` shaped for `uid`, the folders' sizes counted in one pass.
fn shape_with_sizes(state: &crate::api::ApiState, children: &[Arc<Inode>], uid: u32) -> Vec<Inode> {
    let shaped: Vec<(Inode, bool)> = children
        .iter()
        .map(|child| shape_for_viewer(state, child, uid))
        .collect();
    let dirs: Vec<u64> = shaped
        .iter()
        .filter(|(_, sized)| *sized)
        .map(|(inode, _)| inode.id)
        .collect();
    let sizes = recursive_sizes(state, &dirs, uid);
    shaped
        .into_iter()
        .map(|(mut inode, sized)| {
            if sized {
                inode.size = sizes.get(&inode.id).copied().unwrap_or(0);
            }
            inode
        })
        .collect()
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
    let visible = match visible_children(&state, ino, uid).await {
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
    let children = match tokio::task::spawn_blocking(move || shape_with_sizes(&state, &visible[offset..end], uid)).await {
        Ok(children) => children,
        Err(e) => return AppError::internal(e.to_string()).into_response(),
    };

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

/// Folders per `sizes` event of the stream.
const SIZES_PER_EVENT: usize = 100;

/// The children as a stream: one row per message, then `listed` once every
/// row is out, then the folders' sizes as `sizes` events (`{"<ino>": bytes}`),
/// then `end`.
///
/// The rows go first. A folder's size is the sum of its subtree, and the
/// listing used to count every subfolder's before the first row went out:
/// at the root, the whole tree, so the list stayed empty for as long as
/// that took (explorer-huge-folders-2026-12-11.md). A folder row carries
/// size 0 until its `sizes` event; a folder seen only through what is below
/// it gets none (SR-53). The counting runs off the async threads, a chunk
/// at a time, and stops when the client goes.
pub async fn get_children_stream(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(ino): Path<u64>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    let visible = match visible_children(&state, ino, uid).await {
        Ok(visible) => visible,
        Err(response) => return response,
    };
    // Shaped off the async threads too: 100k clones are not free.
    let shaping = state.clone();
    let shaped = tokio::task::spawn_blocking(move || {
        let mut sized = Vec::new();
        let rows: Vec<Inode> = visible
            .into_iter()
            .map(|child| {
                let (mut row, counted) = shape_for_viewer(&shaping, &child, uid);
                if counted {
                    row.size = 0;
                    sized.push(row.id);
                }
                row
            })
            .collect();
        (rows, sized)
    })
    .await;
    let (rows, sized) = match shaped {
        Ok(shaped) => shaped,
        Err(e) => return AppError::internal(e.to_string()).into_response(),
    };
    let rows = stream::iter(rows).map(|row| Ok::<Event, Infallible>(Event::default().json_data(row).unwrap()));
    let listed = stream::once(async { Ok::<Event, Infallible>(Event::default().event("listed").data("done")) });
    let chunks: Vec<Vec<u64>> = sized.chunks(SIZES_PER_EVENT).map(<[u64]>::to_vec).collect();
    let sizes = stream::iter(chunks)
        .then(move |chunk| {
            let state = state.clone();
            async move {
                tokio::task::spawn_blocking(move || recursive_sizes(&state, &chunk, uid))
                    .await
                    .unwrap_or_default()
            }
        })
        .filter(|sizes| futures::future::ready(!sizes.is_empty()))
        .map(|sizes| Ok::<Event, Infallible>(Event::default().event("sizes").json_data(sizes).unwrap()));
    let end = stream::once(async { Ok::<Event, Infallible>(Event::default().event("end").data("done")) });
    // A proxy in front (nginx) is told not to hold the rows back until the
    // folder is complete: they arrived all at once (Issue #22,
    // github-issues-19-30-2026-12-04.md). The keep-alive comments carry the
    // connection through a long count of sizes.
    (
        [("X-Accel-Buffering", "no")],
        Sse::new(rows.chain(listed).chain(sizes).chain(end)).keep_alive(KeepAlive::default()),
    )
        .into_response()
}
