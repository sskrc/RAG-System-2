//! A file's bytes: by uuid, by a reference written inside another file,
//! and its thumbnail.

use super::*;

pub async fn get_file_content(
    access: crate::api::file_access::FileAccess,
    headers: axum::http::HeaderMap,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    serve_file_content(&state, access.inode(), &headers).await
}

/// The same with the file's name as the last segment, for a consumer that
/// reads the extension off the URL.
pub async fn get_file_content_with_filename(
    access: crate::api::file_access::FileAccess,
    headers: axum::http::HeaderMap,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    serve_file_content(&state, access.inode(), &headers).await
}

/// How deep a single reference may reach. A texture path is a handful of
/// segments; anything longer is a malformed reference, not a deep folder.
pub(super) const RELATIVE_PATH_MAX_STEPS: usize = 32;

/// The steps of a reference, checked for the shape alone: empty, root-absolute
/// and too-long references are refused here, before any walk, so the answer
/// does not depend on what the walk would have found. `.` and empty segments
/// are dropped; `..` stays for the caller to apply.
pub(crate) fn relative_steps(relative: &str) -> Result<Vec<&str>, AppError> {
    if relative.trim().is_empty() {
        return Err(AppError::bad_request("Empty path".to_string()));
    }
    // A root-absolute reference has no meaning here: only the caller knows what
    // its root is, so it sends a path relative to the base file.
    if relative.starts_with('/') {
        return Err(AppError::bad_request("Path must be relative".to_string()));
    }

    // Counted before walking, so "this reference is malformed" does not depend
    // on where in the tree it would have run out of directories.
    let steps: Vec<&str> = relative
        .split('/')
        .filter(|part| !part.is_empty() && *part != ".")
        .collect();
    if steps.is_empty() {
        return Err(AppError::bad_request("Empty path".to_string()));
    }
    if steps.len() > RELATIVE_PATH_MAX_STEPS {
        return Err(AppError::bad_request("Path too deep".to_string()));
    }
    Ok(steps)
}

/// Walk `relative` from the directory `start_ino`, checking visibility at every
/// step. `lookup` resolves one name inside one directory.
///
/// A public share does not use this walk: `..` here goes by the folder's
/// `parent_id` with no floor, which is right for a reader of their own tree and
/// wrong for a share. It walks with the share root as the floor
/// (`resolve_shared_relative` in shares.rs, SE-36).
///
/// `..` is allowed on purpose: OBJ/MTL and PMX really do write `..\tex\body.png`.
/// What keeps the walk inside the caller's world is the `check_visible` on every
/// step.
/// Every uid in `viewers` has to see every step: the reader, and for a file the
/// reader did not write, whoever did (see `get_file_relative_content`).
/// Segments are split on `/` only; a backslash is a legal filename byte here, so
/// normalizing `tex\body.png` is the client's job.
pub(crate) fn resolve_relative_inode<F>(
    state: &Arc<crate::api::ApiState>,
    start_ino: u64,
    relative: &str,
    viewers: &[u32],
    mut lookup: F,
) -> Result<Arc<Inode>, AppError>
where
    F: FnMut(&Inode, &str) -> Result<Option<u64>, AppError>,
{
    let missing = || AppError::not_found("File not found".to_string());
    let visible = |inode: &Inode| viewers.iter().all(|uid| check_visible(state, inode, *uid));
    let load = |ino: u64| -> Result<Arc<Inode>, AppError> {
        state
            .metadata
            .get_inode(ino)
            .map_err(|e| AppError::internal(e.to_string()))?
            .ok_or_else(missing)
    };

    let steps = relative_steps(relative)?;

    let mut current = load(start_ino)?;
    if !visible(&current) {
        return Err(missing());
    }

    for part in steps {
        if part == ".." {
            if current.parent_id == 0 || current.parent_id == current.id {
                return Err(missing());
            }
            current = load(current.parent_id)?;
            if !visible(&current) {
                return Err(missing());
            }
            continue;
        }

        if current.kind != FileKind::Directory {
            return Err(AppError::bad_request("Cannot navigate into a file".to_string()));
        }
        let child_ino = lookup(&current, part)?.ok_or_else(missing)?;
        let child = load(child_ino)?;
        if !visible(&child) {
            return Err(missing());
        }
        current = child;
    }

    Ok(current)
}

/// A reference written inside a document - `tex/body.png` in a PMX, `map_Kd
/// textures/body.png` in an MTL, `images/a.png` in a markdown file - resolved
/// against the directory holding the file `uuid`, and served like any other
/// content (same ETag, Range and Content-Type path).
///
/// Viewers used to do this with `metadata/:ino/children`: list the parent,
/// index it by name, rewrite the reference to `files/:uuid`. A listing API
/// standing in for a path lookup cost the whole folder's metadata plus a
/// recursive size per subdirectory *per texture*, capped the depth at 3, and
/// matched by basename, so `tex/body.png` and `spa/body.png` collided
/// (viewer-external-asset-api-2026-09-21.md).
pub async fn get_file_relative_content(
    access: crate::api::file_access::FileAccess,
    headers: axum::http::HeaderMap,
    Query(query): Query<RelativeAssetQuery>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> axum::response::Response {
    let uid = access.uid();
    let base = access.inode().clone();
    // Through a share, the walk stays inside it and starts at the album for
    // an album share (shares.rs `resolve_shared_relative`, SE-36).
    if let Some(shared) = access.shared() {
        return match crate::api::shares::resolve_shared_relative(&state, &shared.root, &base.file_uuid, &query.path, uid) {
            Ok(target) => serve_file_content(&state, &target, &headers).await,
            Err(error) => error.into_response(),
        };
    }

    // References are relative to the directory *holding* the base file.
    let start = if base.kind == FileKind::Directory {
        base.id
    } else {
        base.parent_id
    };
    if start == 0 {
        return AppError::not_found("File not found").into_response();
    }

    // The reference was written by whoever last wrote the base file, and the
    // reader fetches it with their own session. Checked against the reader
    // alone, a `report.html` someone else put in a shared folder could name
    // `../../private/secret.txt`, and the HTML preview would embed the reader's
    // file into a frame where the author's script runs (PA-38). Asking the
    // author too keeps a reference to what its author could have read anyway.
    // The author is the last writer, not the owner: someone given Write on the
    // reader's own file, or uploading into an `inherit_owner` folder, writes
    // a file the reader owns (SR-12). Where no writer was recorded, the owner
    // stands in.
    let author = state
        .metadata
        .get_content_writer(base.id)
        .ok()
        .flatten()
        .unwrap_or(base.owner_uid);
    let viewers = if author == uid {
        vec![uid]
    } else {
        vec![uid, author]
    };
    let target = match resolve_relative_inode(&state, start, &query.path, &viewers, |parent, name| {
        state
            .metadata
            .lookup(parent.id, name)
            .map_err(|e| AppError::internal(e.to_string()))
    }) {
        Ok(inode) => inode,
        Err(error) => return error.into_response(),
    };

    serve_file_content(&state, &target, &headers).await
}

/// The bytes of `inode`, which the caller has already decided may be read
/// (`api::serve::serve_ranged`).
pub(crate) async fn serve_file_content(
    state: &crate::api::ApiState,
    inode: &crate::common::inode::Inode,
    headers: &axum::http::HeaderMap,
) -> axum::response::Response {
    let mime_type = crate::common::media_types::content_type_for_name(&inode.name);
    // The file its backend opened, not a path to open again (SR-91): this
    // serves the downloads, the previews and the index worker's reads.
    let Ok(readable) = state.files.read(inode) else {
        return AppError::not_found("File not found in any storage pool").into_response();
    };
    let file = match File::open(readable.path()).await {
        Ok(file) => file,
        Err(e) => return AppError::internal(e.to_string()).into_response(),
    };
    let content_type = served_content_type(&mime_type);
    let base = guard_user_content(
        axum::response::Response::builder().header("Content-Type", &content_type),
        &content_type,
    );
    crate::api::serve::serve_ranged(file, headers, false, base).await
}

pub async fn get_file_thumbnail(
    State(state): State<Arc<crate::api::ApiState>>,
    access: crate::api::file_access::FileAccess,
    Query(query): Query<ThumbnailQuery>,
    headers: axum::http::HeaderMap,
) -> impl IntoResponse {
    let inode = access.inode();
    let uuid = inode.file_uuid.as_str();
    tracing::debug!(uuid, uid = access.uid(), "thumbnail requested");

    let ext = inode.name.rsplit('.').next().unwrap_or("").to_lowercase();
    let is_heic = crate::common::media_types::is_heif_extension(&ext);

    // Thumbnails can be replaced in place (after an EXIF rotation), so they
    // are served to be revalidated: the ETag of the file's time and size,
    // and `no-cache` so a browser asks again (a cheap 304 while unchanged,
    // the new bytes as soon as the thumbnail is made again). The kind asked for
    // first, then the other: a file whose square one the reconcile has not made
    // yet shows the whole one it had, and the other way round.
    let (asked, other) = (state.storage.get_thumbnail_paths(uuid), state.storage.get_whole_thumbnail_paths(uuid));
    let paths = if query.whole { other.into_iter().chain(asked) } else { asked.into_iter().chain(other) };
    for path in paths {
        if !path.exists() {
            continue;
        }
        if is_heic && !crate::common::thumbnail::heic_primary_cache_marker_path(&path).exists() {
            continue;
        }
        if let Ok(file) = File::open(&path).await {
            tracing::debug!(uuid, "serving cached thumbnail");
            let base = axum::response::Response::builder()
                .header("Content-Type", "image/webp")
                .header("Cache-Control", "private, no-cache");
            return crate::api::serve::serve_ranged(file, &headers, false, base).await;
        }
    }

    if !crate::common::thumbnail_maker::is_thumbnail_supported_ext(&ext) {
        return AppError::from(StatusCode::UNSUPPORTED_MEDIA_TYPE).into_response();
    }

    // Nothing cached yet. Thumbnails are produced by `thumbnail_worker` as part
    // of the upload pipeline, never by the request that happens to ask first:
    // generating here turned every client retry into another decode of the same
    // file (media-job-queue-2026-09-16.md).
    tracing::debug!(uuid, "cached thumbnail not ready");
    axum::response::Response::builder()
        .status(StatusCode::NOT_FOUND)
        .header("Cache-Control", "no-store")
        .body(Body::empty())
        .unwrap()
        .into_response()
}
