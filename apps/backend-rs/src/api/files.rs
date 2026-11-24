use crate::api::error::AppError;
use crate::common::inode::Permission;

use crate::fsops::staging::{Cap, Staged};
use axum::body::Body;
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    response::{
        sse::{Event, Sse},
        IntoResponse,
    },
    Json,
};
use futures::stream::{self, StreamExt};
use std::convert::Infallible;
use std::sync::Arc;
use tokio::fs::File;

use crate::common::archive::{
    archive_extract_max_bytes, extract_archive_entry, list_archive, ArchiveEntrySink, ARCHIVE_ENTRY_ENCRYPTED,
    ARCHIVE_ENTRY_TOO_LARGE, ARCHIVE_LIST_MAX_READ, ARCHIVE_SKIP_TOO_LARGE, ARCHIVE_SOLID_SKIP_MAX_BYTES,
    ARCHIVE_STREAM_CHUNKS_IN_FLIGHT,
};
use crate::common::rom::{detect_rom_from_zip_path, RomDetectionResponse};
use crate::services::access::check_visible;
use crate::common::inode::{Acl, FileKind, Inode};
use serde::{Deserialize, Serialize};

#[derive(Serialize)]
pub struct LinkStatusResponse {
    pub direct_shared: bool,
    pub inherited_shared: bool,
    pub direct_published: bool,
    pub inherited_published: bool,
}

#[derive(Serialize)]
pub struct InodeMetadataResponse {
    #[serde(flatten)]
    pub inode: Inode,
    pub virtual_path: String,
    /// How this blob was last indexed, when known. Lets the RAG worker skip a
    /// task whose file is unchanged since the last successful run
    /// (efficiency-fixes-2026-09-19.md 段 1).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rag_index_state: Option<crate::common::metadata::RagIndexState>,
}

/// Shape an inode for an API response.
///
/// This used to mint a directory's URL UUID here when it had none, which made
/// every read-only handler take `Database::writer()` — the same single mutex
/// FUSE writes through — and open a `BEGIN IMMEDIATE` transaction per listed
/// subdirectory. Directories are given their UUID where
/// they are created instead: FUSE `mkdir` was the only path that skipped it,
/// and migration 4 backfilled the ones created before that. The synthetic
/// mount-point directories of a multi-backend routing store still have none,
/// exactly as before — they are not persisted anywhere to mint one into.
///
/// `uid` is who the response is for: a folder's size counts the files that
/// uid can see, not the whole subtree (security-review-2026-10-12.md SE-4).
pub(crate) fn inode_for_response(
    state: &super::ApiState,
    inode_arc: &Arc<Inode>,
    uid: u32,
) -> Inode {
    let mut inode = inode_arc.as_ref().clone();
    if needs_recursive_size(&inode) {
        inode.size = recursive_sizes(state, &[inode.id], uid)
            .get(&inode.id)
            .copied()
            .unwrap_or(0);
    }
    inode
}

/// [`inode_for_response`] for one caller, who has passed `check_visible`. A
/// directory it sees only because something below it is visible comes
/// without its ACL (who else has rights there), its xattrs (WebDAV
/// properties, SMB attributes) and its subtree size, all of which describe
/// what the caller cannot read (security-review-fixes-2026-10-06.md SR-53).
pub(crate) fn inode_for_viewer(state: &super::ApiState, inode_arc: &Arc<Inode>, uid: u32) -> Inode {
    if !crate::services::access::seen_only_through_descendants(state, inode_arc, uid) {
        return inode_for_response(state, inode_arc, uid);
    }
    let mut inode = inode_arc.as_ref().clone();
    inode.acl = Acl::default();
    inode.xattrs.clear();
    inode
}

/// Whether this inode's reported size is the sum of its subtree.
fn needs_recursive_size(inode: &Inode) -> bool {
    inode.kind == FileKind::Directory
}

/// Recursive directory sizes, cached briefly.
///
/// A listing asks for one per subdirectory, and each answer used to be its own
/// subtree walk: 20 top-level directories of 100k files each meant 2 million
/// rows scanned per listing, with nothing cached.
///
/// Two changes, neither of which touches the write path. The store answers all
/// the directories in one query now, and this caches the result for
/// `DIR_SIZE_TTL`. A maintained aggregate table would make the numbers exact
/// and instant, but it would have to be updated in every transaction that
/// changes a size or the tree — including the FUSE write path, which already
/// contends on the single writer mutex (item 4). A displayed folder size being
/// a few seconds stale is the cheaper trade; the size a write is flushed with
/// is itself only refreshed once a second.
///
/// The size is the caller's: an admin's counts every file, anyone else's only
/// the files `check_visible` lets that uid see (SE-4). The cache is keyed by
/// that viewer as well as the directory, so one user's total is never served
/// to another.
fn recursive_sizes(
    state: &super::ApiState,
    inos: &[u64],
    uid: u32,
) -> std::collections::HashMap<u64, u64> {
    use std::collections::HashMap;
    let viewer = (!state.is_admin_uid(uid)).then_some(uid);
    let cache = &state.dir_sizes;
    let mut out = HashMap::with_capacity(inos.len());
    let mut missing = Vec::new();
    {
        let entries = cache.lock();
        for ino in inos {
            match entries.get(&(viewer, *ino)) {
                Some((computed_at, size)) if computed_at.elapsed() < DIR_SIZE_TTL => {
                    out.insert(*ino, *size);
                }
                _ => missing.push(*ino),
            }
        }
    }
    if missing.is_empty() {
        return out;
    }
    let fresh = match viewer {
        None => state.metadata.get_recursive_sizes(&missing),
        Some(uid) => state.metadata.get_recursive_sizes_visible_to(&missing, uid),
    }
    .unwrap_or_default();
    let now = std::time::Instant::now();
    let mut entries = cache.lock();
    if entries.len() > DIR_SIZE_CACHE_MAX {
        entries.retain(|_, (computed_at, _)| computed_at.elapsed() < DIR_SIZE_TTL);
    }
    for ino in missing {
        // Absent from the query means no descendants, which is a size of 0 and
        // worth caching too — an empty directory is the cheap case to repeat.
        let size = fresh.get(&ino).copied().unwrap_or(0);
        entries.insert((viewer, ino), (now, size));
        out.insert(ino, size);
    }
    out
}

/// Short enough that a folder size follows an upload within a refresh, long
/// enough that scrolling a directory does not recompute it.
const DIR_SIZE_TTL: std::time::Duration = std::time::Duration::from_secs(5);
/// Bounded so a walk of a huge tree cannot pin memory; pruned on insert.
const DIR_SIZE_CACHE_MAX: usize = 50_000;

/// The folder sizes [`recursive_sizes`] computed, by (viewer, folder), with
/// when. One is in the API's state.
pub type DirSizes = parking_lot::Mutex<std::collections::HashMap<(Option<u32>, u64), (std::time::Instant, u64)>>;

fn metadata_response(
    state: &super::ApiState,
    inode_arc: &Arc<Inode>,
    uid: u32,
) -> InodeMetadataResponse {
    let inode = inode_for_viewer(state, inode_arc, uid);
    let virtual_path = state.metadata.full_path(inode.id)
        .unwrap_or_else(|_| {
            if inode.name.is_empty() {
                "/".to_string()
            } else {
                format!("/{}", inode.name)
            }
        });
    let rag_index_state = state.system.get_rag_index_state(&inode.file_uuid).ok().flatten();
    InodeMetadataResponse {
        inode,
        virtual_path,
        rag_index_state,
    }
}

/// Content types that can carry executable script when opened as a top-level
/// document: HTML, and every XML MIME type (WHATWG: `text/xml`,
/// `application/xml`, or any subtype ending in `+xml` -- SVG, XHTML, RSS,
/// Atom, RDF, X3D...), because an XML document can declare the XHTML namespace
/// and run `<script>`. Raw user files of these types must not run with the
/// app's origin, otherwise a shared file becomes stored XSS against everyone
/// who can view it.
pub(crate) fn is_active_content_type(content_type: &str) -> bool {
    let base = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if matches!(base.as_str(), "text/html" | "text/xml" | "application/xml") {
        return true;
    }
    base.split_once('/')
        .is_some_and(|(_, subtype)| subtype.ends_with("+xml"))
}

/// Whether the browser is fetching this as the stylesheet of an XML document
/// on the app's own origin (`Sec-Fetch-Dest: xslt`, `Sec-Fetch-Site:
/// same-origin`). A stylesheet is code that rewrites the page it styles, and a
/// user's file of any XML type could be named by an `xml-stylesheet`
/// instruction of a page that is on this origin; nothing of the app loads one.
/// [`guard_user_content_with`] only sees the answer being built, not the
/// request, so the request side is refused for every route at once by
/// `middleware::refuse_xslt_fetch` (security-leftovers-fixes-2026-10-30.md
/// 47c). A browser that sends no fetch metadata is not refused.
pub(crate) fn fetched_as_xslt(headers: &axum::http::HeaderMap) -> bool {
    let header = |name: &str| {
        headers
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(|value| value.trim().to_ascii_lowercase())
    };
    header("sec-fetch-site").as_deref() == Some("same-origin") && header("sec-fetch-dest").as_deref() == Some("xslt")
}

/// The guard for raw user bytes served inline on the app origin. Every route
/// that answers with a user file's own bytes and a Content-Type derived from
/// its name goes through this (published pages through
/// [`guard_user_content_with`]); a route that builds its own response and
/// skips it serves stored XSS. `nosniff` stops browsers from upgrading e.g.
/// text/plain to HTML; for active content a `sandbox` CSP puts the document
/// in an opaque origin so its scripts cannot use the viewer's session cookie.
/// Has no effect on <img>/<video>/fetch uses.
pub(crate) fn guard_user_content(
    builder: axum::http::response::Builder,
    content_type: &str,
) -> axum::http::response::Builder {
    guard_user_content_with(builder, content_type, "sandbox")
}

/// [`guard_user_content`] with a caller-chosen sandbox policy. Published pages
/// pass one that still allows scripts and forms, just never `allow-same-origin`.
pub(crate) fn guard_user_content_with(
    builder: axum::http::response::Builder,
    content_type: &str,
    sandbox_csp: &str,
) -> axum::http::response::Builder {
    let builder = builder.header("X-Content-Type-Options", "nosniff");
    if is_active_content_type(content_type) {
        builder.header("Content-Security-Policy", sandbox_csp)
    } else {
        builder
    }
}

/// The type a user's file is served as on the app's own origin. Scripts go
/// out as text: with `nosniff` a browser then refuses to run them, so no page
/// of this origin can load a user's `.js` as a script — which is also what a
/// `script-src 'self'` policy would otherwise let through (PA-193). Published
/// pages, on their own sandboxed policy, still serve scripts as scripts.
pub(crate) fn served_content_type(mime_type: &str) -> String {
    let base = mime_type.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    let script = matches!(
        base.as_str(),
        "text/javascript"
            | "application/javascript"
            | "application/x-javascript"
            | "text/ecmascript"
            | "application/ecmascript"
    );
    if script {
        "text/plain; charset=utf-8".to_string()
    } else {
        utf8_content_type(mime_type)
    }
}

fn utf8_content_type(mime_type: &str) -> String {
    if mime_type.starts_with("text/")
        || mime_type == "application/json"
        || mime_type == "application/xml"
        || mime_type == "application/javascript"
    {
        format!("{mime_type}; charset=utf-8")
    } else {
        mime_type.to_string()
    }
}

pub async fn get_link_status(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(ino): Path<u64>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let inode = match state.metadata.get_inode(ino) {
        Ok(Some(i)) => i,
        Ok(None) => return AppError::not_found("File not found").into_response(),
        Err(e) => return AppError::internal(e.to_string()).into_response(),
    };
    // 404 like a missing inode: the number is sequential (SR-54).
    if !check_visible(&state, &inode, uid) {
        return AppError::not_found("File not found").into_response();
    }

    let allow_sharing = state
        .settings
        .current().allow_sharing;
    let allow_publishing = state
        .settings
        .current().allow_publishing;

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();

    // The inode and its ancestors, each with whether the caller sees it
    // for real (not only as a folder on the way to something visible below
    // it). A link on a folder the caller cannot read is not told of unless
    // the caller made it (SD-52).
    let admin = state.is_admin_uid(uid);
    let mut chain: Vec<(u64, bool)> = Vec::new();
    let mut cur = Some((*inode).clone());
    while let Some(node) = cur {
        let sees = check_visible(&state, &node, uid)
            && !crate::services::access::seen_only_through_descendants(&state, &node, uid);
        chain.push((node.id, sees));
        if node.parent_id == 0 || node.parent_id == node.id {
            break;
        }
        cur = match state.metadata.get_inode(node.parent_id) {
            Ok(Some(p)) => Some((*p).clone()),
            _ => None,
        };
    }

    let mut direct_shared = false;
    let mut inherited_shared = false;
    if allow_sharing {
        for (ancestor, sees) in &chain {
            let shares = state.system.list_shares_for_inode(*ancestor)
                .unwrap_or_default();
            let active = shares.iter().any(|s| {
                s.expires_at.map(|exp| exp > now).unwrap_or(true)
                    && (*sees || admin || s.created_by == uid)
            });
            if active {
                if *ancestor == ino {
                    direct_shared = true;
                } else {
                    inherited_shared = true;
                }
            }
        }
    }

    let mut direct_published = false;
    let mut inherited_published = false;
    if allow_publishing {
        let pages = state.system.list_pages().unwrap_or_default();
        for page in pages {
            let Some((_, sees)) = chain.iter().find(|(id, _)| *id == page.inode_id) else {
                continue;
            };
            if !(*sees || admin || page.owner_uid == uid) {
                continue;
            }
            if page.expires_at.map(|exp| exp > now).unwrap_or(true) {
                if page.inode_id == ino {
                    direct_published = true;
                } else {
                    inherited_published = true;
                }
            }
        }
    }

    Json(LinkStatusResponse {
        direct_shared,
        inherited_shared,
        direct_published,
        inherited_published,
    })
    .into_response()
}

#[cfg(test)]
mod children_paging_tests {
    use super::*;
    /// The JSON and SSE children handlers share one resolve now,
    /// and the JSON one pages. Paging has to happen
    /// *after* the visibility filter: slicing the raw children first would
    /// hand back short pages and skip entries at the boundaries, which is what
    /// `GET /photos/assets` was deleted for (W-5).
    #[test]
    fn children_paging_slices_after_the_visibility_filter() {
        // The slice arithmetic of `get_children`, over a list that has already
        // been filtered. Pulled out so the invariant is checked without an
        // ApiState and a live directory.
        fn page(total: usize, offset: Option<usize>, limit: Option<usize>) -> (usize, usize, bool) {
            let offset = offset.unwrap_or(0).min(total);
            let limit = limit.unwrap_or(DEFAULT_CHILDREN_LIMIT).max(1);
            let end = offset.saturating_add(limit).min(total);
            (offset, end, end < total)
        }

        // Whole list by default, and nothing claims there is more.
        assert_eq!(page(5, None, None), (0, 5, false));
        // Every page is full until the last one, so a client can page by
        // next_offset without losing or repeating an entry.
        assert_eq!(page(5, Some(0), Some(2)), (0, 2, true));
        assert_eq!(page(5, Some(2), Some(2)), (2, 4, true));
        assert_eq!(page(5, Some(4), Some(2)), (4, 5, false));
        // Past the end is empty, not a panic and not a wrap-around.
        assert_eq!(page(5, Some(9), Some(2)), (5, 5, false));
        // A zero or absurd limit must not produce an empty or out-of-range slice.
        assert_eq!(page(5, Some(0), Some(0)), (0, 1, true));
        assert_eq!(page(5, Some(0), Some(usize::MAX)), (0, 5, false));
        // An empty directory pages cleanly.
        assert_eq!(page(0, None, None), (0, 0, false));
        assert_eq!(page(0, Some(3), Some(10)), (0, 0, false));
    }

    /// `inode_for_response` sits on every read handler that returns an inode.
    /// It used to mint a directory's URL UUID here, so `GET` took
    /// `Database::writer()` — the same single mutex FUSE writes through — once
    /// per listed subdirectory. Directories are given their
    /// UUID where they are created instead, and nothing on this path may write.
    #[test]
    fn shaping_an_inode_for_a_response_does_not_write() {
        let source = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/api/files.rs"),
        )
        .unwrap();
        let start = source
            .find("pub(crate) fn inode_for_response")
            .expect("inode_for_response moved");
        let body = &source[start..start + source[start..].find("\n}\n").unwrap()];
        assert!(
            body.contains("inode_arc"),
            "the function body was not sliced out correctly: {body}"
        );
        // Built at runtime so this test's own source does not match.
        for writer in [format!("save_{}(", "inode"), format!("{}()", "writer")] {
            assert!(
                !body.contains(&writer),
                "inode_for_response must not call {writer}: read handlers would take the write mutex"
            );
        }
    }
}

/// SE-4: a folder's size is the caller's, not the whole subtree's.
#[cfg(test)]
mod folder_size_viewer_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::{FileKind, Permission};
    use crate::common::metadata::ROOT_INODE;

    fn put(state: &Arc<super::super::ApiState>, inode: Inode) -> Arc<Inode> {
        let inode = Arc::new(inode);
        state.metadata.save_inode(inode.clone()).unwrap();
        state
            .metadata
            .link_child(inode.parent_id, &inode.name, inode.id)
            .unwrap();
        inode
    }

    fn file(id: u64, parent: u64, owner: u32, size: u64) -> Inode {
        let mut inode = make_inode(id, parent, &format!("f{id}"), FileKind::File, owner);
        inode.size = size;
        inode
    }

    /// /F (owner 1001) is shared with 1002 by an ACL Read. A file below it
    /// that 1002 cannot see stays out of the size 1002 is shown, however the
    /// size was reached first: the cache is not shared between callers.
    #[test]
    fn a_shared_folder_does_not_report_the_size_of_files_the_reader_cannot_see() {
        // Inos high enough not to meet another test's rows in the process-wide
        // size cache.
        let state = test_state();
        let mut dir = make_inode(910_001, ROOT_INODE, "F", FileKind::Directory, 1001);
        dir.acl.entries.insert("1002".to_string(), vec![Permission::Read]);
        let dir = put(&state, dir);
        let sub = put(
            &state,
            make_inode(910_002, dir.id, "sub", FileKind::Directory, 1001),
        );
        put(&state, file(910_003, dir.id, 1001, 1000));
        put(&state, file(910_004, sub.id, 1001, 7000));
        let mut shared = file(910_005, sub.id, 1001, 20);
        shared.acl.entries.insert("1002".to_string(), vec![Permission::Read]);
        put(&state, shared);
        put(&state, file(910_006, dir.id, 1002, 3));

        // The owner asks first, so a cache keyed by the folder alone would
        // hand the owner's total to the reader.
        assert_eq!(inode_for_viewer(&state, &dir, 1001).size, 1000 + 7000 + 20);
        assert_eq!(inode_for_viewer(&state, &dir, 1002).size, 20 + 3);
        // A folder seen only through what is below it keeps its own size.
        assert_eq!(inode_for_viewer(&state, &sub, 1002).size, 0);
        // An admin still sees everything, and asking again changes nothing.
        assert_eq!(inode_for_viewer(&state, &dir, 0).size, 1000 + 7000 + 20 + 3);
        assert_eq!(inode_for_viewer(&state, &dir, 1002).size, 20 + 3);
        // A stranger with no Read on the folder sees none of it.
        assert_eq!(recursive_sizes(&state, &[dir.id], 1003).get(&dir.id), Some(&0));
        // The listing's prefetch warms the same viewer's entry.
        let dirs = [dir.id, sub.id];
        let warmed = recursive_sizes(&state, &dirs, 1002);
        assert_eq!(warmed[&dir.id], 20 + 3);
        assert_eq!(warmed[&sub.id], 20);
    }
}

pub async fn get_metadata(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(ino): Path<u64>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    match state.metadata.get_inode(ino) {
        Ok(Some(inode_arc)) => {
            if check_visible(&state, &inode_arc, uid) {
                (StatusCode::OK, Json(metadata_response(&state, &inode_arc, uid))).into_response()
            } else {
                AppError::not_found("Inode not found").into_response()
            }
        }
        Ok(None) => AppError::not_found("Inode not found").into_response(),
        Err(e) => AppError::internal(e.to_string()).into_response(),
    }
}

pub async fn get_file_content(
    access: crate::api::file_access::FileAccess,
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    serve_file_content(&state, access.inode(), &headers).await
}

/// The same with the file's name as the last segment, for a consumer that
/// reads the extension off the URL.
pub async fn get_file_content_with_filename(
    access: crate::api::file_access::FileAccess,
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    serve_file_content(&state, access.inode(), &headers).await
}

/// How deep a single reference may reach. A texture path is a handful of
/// segments; anything longer is a malformed reference, not a deep folder.
const RELATIVE_PATH_MAX_STEPS: usize = 32;

#[derive(Deserialize)]
pub struct RelativeAssetQuery {
    pub path: String,
}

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
    state: &Arc<super::ApiState>,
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
    State(state): State<Arc<super::ApiState>>,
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
    state: &super::ApiState,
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

pub async fn list_archive_contents(
    access: crate::api::file_access::FileAccess,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let inode = access.inode().clone();

    // 2. Open physical file (as its backend opened it: SR-91)
    let Some(readable) = state.files.read(&inode).ok() else {
        return AppError::from(StatusCode::NOT_FOUND).into_response();
    };
    let path = readable.path().to_path_buf();

    let filename = inode.name.to_lowercase();

    // 3. Read entries based on extension, one of a few heavy reads at a time.
    // The slot goes into the thread that reads, not this future: a client
    // that hangs up drops the future, and the thread - up to 256 MiB of
    // decompression - used to run on with the slot already given back
    // (SD-1). It is told to stop instead.
    let Some(slot) = crate::common::heavy_read::enter().await else {
        return AppError::from(crate::common::heavy_read::Busy).into_response();
    };
    let cancel = crate::common::heavy_read::Cancel::default();
    let _stop_when_dropped = cancel.on_drop();
    let res = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        list_archive(&path, &filename, ARCHIVE_LIST_MAX_READ, &cancel)
    })
    .await;

    match res {
        Ok(Ok(listing)) if listing.truncated => (
            StatusCode::OK,
            [("X-Archive-Truncated", "true")],
            Json(listing.entries),
        )
            .into_response(),
        Ok(Ok(listing)) => (StatusCode::OK, Json(listing.entries)).into_response(),
        Ok(Err(e)) => AppError::internal(e).into_response(),
        Err(e) => AppError::internal(e.to_string()).into_response(),
    }
}

pub async fn detect_rom_type(
    access: crate::api::file_access::FileAccess,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let inode = access.inode().clone();

    let filename = inode.name.to_ascii_lowercase();
    if !filename.ends_with(".zip") {
        return (
            StatusCode::OK,
            Json(RomDetectionResponse {
                is_mame_rom: false,
                system: None,
                confidence: 0.0,
                reason: "Only .zip detection is supported".to_string(),
            }),
        )
            .into_response();
    }

    // As its backend opened it (security-review-fixes-2026-10-06.md SR-91).
    let Some(readable) = state.files.read(&inode).ok() else {
        return AppError::not_found("File not found in any storage pool").into_response();
    };
    let path = readable.path().to_path_buf();

    // Reads a ZIP's whole central directory, for whoever asks (a share link
    // reaches this without an account): one of a few heavy reads at a time,
    // the slot held by the thread that reads (SD-8).
    let Some(slot) = crate::common::heavy_read::enter().await else {
        return AppError::from(crate::common::heavy_read::Busy).into_response();
    };
    let result = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        detect_rom_from_zip_path(&path)
    })
    .await;
    match result {
        Ok(Ok(detection)) => (StatusCode::OK, Json(detection)).into_response(),
        Ok(Err(e)) => AppError::internal(e).into_response(),
        Err(e) => AppError::internal(e.to_string()).into_response(),
    }
}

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
    state: &Arc<super::ApiState>,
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

#[derive(Deserialize)]
pub struct ListChildrenQuery {
    pub limit: Option<usize>,
    pub offset: Option<usize>,
}

/// Children returned in one JSON response. A directory with 100k entries used
/// to serialize all of them — and `inode_for_response` runs a recursive size
/// query per subdirectory, so the cost was per entry, not per byte.
/// The cap is generous because this endpoint is only the
/// fallback for the SSE stream and the client virtualizes the list anyway.
const DEFAULT_CHILDREN_LIMIT: usize = 10_000;

pub async fn get_children(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(ino): Path<u64>,
    Query(query): Query<ListChildrenQuery>,
    State(state): State<Arc<super::ApiState>>,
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
    State(state): State<Arc<super::ApiState>>,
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
    Sse::new(stream).into_response()
}

pub async fn get_metadata_by_uuid(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    match state.metadata.get_inode_by_uuid(&uuid) {
        Ok(Some(inode_arc)) => {
            if check_visible(&state, &inode_arc, uid) {
                (StatusCode::OK, Json(metadata_response(&state, &inode_arc, uid))).into_response()
            } else {
                AppError::not_found("Inode not found").into_response()
            }
        }
        Ok(None) => AppError::not_found("Inode not found").into_response(),
        Err(e) => AppError::internal(e.to_string()).into_response(),
    }
}

#[derive(serde::Deserialize)]
pub struct UpdateFileRequest {
    pub content: String,
}

/// How many JSON saves of `PUT /files/:uuid` are parsed at once (SD-9): each
/// holds the text it makes, up to the JSON limit.
fn json_content_slots() -> &'static tokio::sync::Semaphore {
    static SLOTS: std::sync::OnceLock<tokio::sync::Semaphore> = std::sync::OnceLock::new();
    SLOTS.get_or_init(|| tokio::sync::Semaphore::new(4))
}

/// `PUT /files/:uuid` — replace a file's contents.
///
/// Accepts either the legacy JSON body `{"content": "<text>"}` (text editors,
/// draw.io) or, for any non-JSON `Content-Type` such as
/// `application/octet-stream`, the raw request body as the new file bytes
/// (binary editors such as the Scratch viewer saving an `.sb3`).
///
/// The body is read last, streamed to a temp file with a cap: a `Bytes`
/// argument collected up to 1 GiB in memory before the file or the caller's
/// Write was looked at, for any uuid, existing or not
/// (security-review-fixes-2026-10-06.md SR-88, the shape of SR-2).
pub async fn update_file_content(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid, headers: axum::http::HeaderMap,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
    request: axum::extract::Request,
) -> impl IntoResponse {

    let is_json = headers
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|ct| {
            ct.split(';')
                .next()
                .unwrap_or("")
                .trim()
                .eq_ignore_ascii_case("application/json")
        })
        .unwrap_or(false);

    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Web);
    let inode = match state.metadata.get_inode_by_uuid(&uuid) {
        Ok(Some(i)) => i,
        Ok(None) => return AppError::not_found("File not found").into_response(),
        Err(e) => return AppError::internal(e.to_string()).into_response(),
    };
    if let Err(error) = state.files.plan_replace(&ctx, inode.id) {
        return AppError::from(error).into_response();
    }

    // The JSON form is a text editor's save: the same size the editor opens
    // for (SD-9). It is parsed into a String, so a 1 GiB body of it held
    // about 2 GiB per request; the raw form is only copied from the file.
    let limit = if is_json {
        super::editor_collab::collab_save_body_limit()
    } else {
        super::BODY_LIMIT_FILE as u64
    };
    let declared = headers
        .get(axum::http::header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok());
    if declared.is_some_and(|length| length > limit) {
        return AppError::new(StatusCode::PAYLOAD_TOO_LARGE, "Request body is too large").into_response();
    }
    let staged = match Staged::receive(request.into_body().into_data_stream(), Cap::at_most(limit)).await {
        Ok(staged) => staged,
        Err(error) => return AppError::from(error).into_response(),
    };

    // The JSON form is parsed from the staged file off the async threads,
    // and only a few at once, each holding the text it makes until it is
    // written; the raw form is copied from the file into the blob in place.
    let _parse_slot = if is_json {
        match json_content_slots().acquire().await {
            Ok(permit) => Some(permit),
            Err(_) => return AppError::new(StatusCode::SERVICE_UNAVAILABLE, "Try again").into_response(),
        }
    } else {
        None
    };
    let contents = if is_json {
        let payload = staged.path().to_path_buf();
        let parsed = tokio::task::spawn_blocking(move || {
            // Read from the file as it is parsed: reading it whole first
            // held the body twice.
            let file = std::fs::File::open(&payload).map_err(|e| AppError::internal(e.to_string()))?;
            serde_json::from_reader::<_, UpdateFileRequest>(std::io::BufReader::new(file))
                .map_err(|e| AppError::bad_request(format!("Invalid JSON payload: {}", e)))
        })
        .await
        .unwrap_or_else(|e| Err(AppError::internal(e.to_string())));
        match parsed {
            Ok(parsed) => crate::fsops::Contents::Bytes(parsed.content.into_bytes()),
            Err(refusal) => return refusal.into_response(),
        }
    } else {
        crate::fsops::Contents::File(staged.path().to_path_buf())
    };
    // The collab watcher pulls the new content into any open editor
    // session on the FileModified this sends.
    let replaced = state.files.replace_contents(&ctx, inode.id, contents).await;
    staged.discard().await;
    if let Err(error) = replaced {
        return AppError::from(error).into_response();
    }

    (StatusCode::OK, "File updated successfully").into_response()
}
#[derive(serde::Deserialize)]
pub struct RotateFileRequest {
    pub delta_degrees: i32,
}

#[derive(serde::Serialize)]
pub struct RotateFileResponse {
    pub orientation_degrees: u16,
    pub rotated_at: i64,
}

pub async fn rotate_image_file(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<RotateFileRequest>,
) -> impl IntoResponse {

    let inode = match state.metadata.get_inode_by_uuid(&uuid) {
        Ok(Some(i)) => i,
        Ok(None) => return AppError::not_found("File not found").into_response(),
        Err(e) => return AppError::internal(e.to_string()).into_response(),
    };
    if !check_visible(&state, &inode, uid) {
        return AppError::not_found("File not found").into_response();
    }

    let ext = inode.name.rsplit('.').next().unwrap_or("").to_lowercase();
    if !crate::common::media_types::is_exif_rotatable_extension(&ext) {
        return AppError::new(StatusCode::UNSUPPORTED_MEDIA_TYPE, "This file format does not support EXIF rotation")
            .into_response();
    }

    // The tag is read and written in the file's turn, so rotations sent
    // together each count (PA-149). The date stays: a turn changes how the
    // picture is shown, and a photo with no capture time would move to today
    // in the timeline. The content version moves, so the thumbnail, the
    // previews, the caption and the index are made again from the turned
    // picture, as after any write.
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Web);
    let delta_degrees = payload.delta_degrees;
    let rotated = state
        .files
        .rewrite(&ctx, inode.id, crate::storage::native::Mtime::Keep, move |path| {
            use crate::common::exif_orientation as exif;
            let current = exif::orientation_to_degrees(exif::read_orientation_numeric(path));
            let turned = exif::degrees_to_orientation(exif::normalize_degrees(current as i32 + delta_degrees));
            exif::write_orientation(path, turned)?;
            Ok(turned)
        })
        .await;
    let new_orientation = match rotated {
        Ok((_, orientation)) => orientation,
        Err(error) => return AppError::from(error).into_response(),
    };
    // The listings read the orientation from the media row; the media worker
    // writes the same once it reads the file again.
    let _ = state.media_metadata_store.update_orientation(
        &uuid,
        crate::common::exif_orientation::numeric_to_orientation_string(new_orientation),
    );

    let rotated_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    (
        StatusCode::OK,
        Json(RotateFileResponse {
            orientation_degrees: crate::common::exif_orientation::orientation_to_degrees(new_orientation),
            rotated_at,
        }),
    )
        .into_response()
}

/// `GET …/thumbnail[?whole=1]`.
#[derive(Debug, Default, serde::Deserialize)]
pub struct ThumbnailQuery {
    /// The whole picture in the thumbnail's box, not the square one: what a
    /// viewer shows in place of a file the browser cannot draw, and a video's
    /// poster (thumbnail-square-faces-2026-11-24.md).
    #[serde(default, deserialize_with = "crate::api::ai_chat::query_flag")]
    pub whole: bool,
}

pub async fn get_file_thumbnail(
    State(state): State<Arc<super::ApiState>>,
    access: crate::api::file_access::FileAccess,
    Query(query): Query<ThumbnailQuery>,
    headers: axum::http::HeaderMap,
) -> impl IntoResponse {
    let inode = access.inode();
    let uuid = inode.file_uuid.as_str();
    tracing::debug!(uuid, uid = access.uid(), "thumbnail requested");

    let ext = inode.name.rsplit('.').next().unwrap_or("").to_lowercase();
    let is_heic = matches!(ext.as_str(), "heic" | "heif");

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

#[derive(serde::Deserialize)]
pub struct CreateDirectoryRequest {
    pub parent_id: u64,
    pub name: String,
    pub overwrite: Option<bool>,
}

pub async fn create_directory(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<CreateDirectoryRequest>,
) -> axum::response::Response {
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Web);
    create_directory_as(&state, &ctx, payload).await
}

/// [`create_directory`] for `ctx` (a share's visitor makes folders with the
/// creator's rights).
pub(crate) async fn create_directory_as(
    state: &Arc<super::ApiState>,
    ctx: &crate::fsops::OpCtx,
    payload: CreateDirectoryRequest,
) -> axum::response::Response {
    let uid = ctx.actor.authority();
    if let Err(message) = crate::common::names::validate_component_name(&payload.name) {
        return AppError::bad_request(message).into_response();
    }
    if payload.overwrite.unwrap_or(false) {
        if let Err(error) = clear_name_for_folder(state, ctx, payload.parent_id, &payload.name).await {
            return error.into_response();
        }
    }
    match state.files.mkdir(ctx, payload.parent_id, &payload.name, None) {
        Ok(folder) => (StatusCode::CREATED, Json(inode_for_response(state, &folder, uid))).into_response(),
        Err(error) => AppError::from(error).into_response(),
    }
}

/// Overwriting with a folder deletes what holds the name, contents and all
/// (PA-8), with the same rights a delete asks for.
async fn clear_name_for_folder(
    state: &Arc<super::ApiState>,
    ctx: &crate::fsops::OpCtx,
    parent_id: u64,
    name: &str,
) -> Result<(), AppError> {
    let internal = |e: Box<dyn std::error::Error + Send + Sync>| AppError::internal(e.to_string());
    let Some(existing_ino) = state.metadata.lookup(parent_id, name).map_err(internal)? else {
        return Ok(());
    };
    let Some(existing) = state.metadata.get_inode(existing_ino).map_err(internal)? else {
        return Ok(());
    };
    let named = Inode { parent_id, name: name.to_string(), ..(*existing).clone() };
    Ok(state.files.delete(ctx, &named).await?)
}

#[derive(serde::Deserialize)]
pub struct UpdateAclRequest {
    pub entries: std::collections::HashMap<String, Vec<Permission>>,
    pub inherit: bool,
    pub inherit_owner: Option<bool>,
    pub recursive: Option<bool>,
    pub owner_uid: Option<u32>,
    pub owner_gid: Option<u32>,
    /// With `recursive`, also give everything below the new owner. Without
    /// it, a new owner is set on the target alone (PA-6).
    #[serde(default)]
    pub recursive_owner: Option<bool>,
}

#[derive(serde::Deserialize)]
pub struct RenameFileRequest {
    pub new_name: String,
}

#[derive(serde::Deserialize)]
pub struct BatchMoveRequest {
    pub inos: Vec<u64>,
    pub destination_parent_ino: u64,
}

#[derive(serde::Deserialize)]
pub struct BatchCopyRequest {
    pub inos: Vec<u64>,
    pub destination_parent_ino: u64,
}

#[derive(Serialize)]
pub struct BatchCopyResponse {
    pub copied_count: usize,
    pub copied: Vec<Inode>,
    pub skipped: Vec<u64>,
}

/// The Web's ACL editor: the change is FileOps' ([`crate::fsops::FileOps::change_access`]).
pub async fn update_acl(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    State(state): State<Arc<super::ApiState>>,
    Path(ino): Path<u64>,
    Json(payload): Json<UpdateAclRequest>,
) -> impl IntoResponse {
    let inode = match state.metadata.get_inode(ino) {
        Ok(Some(inode)) => inode,
        Ok(None) => return AppError::not_found("Inode not found").into_response(),
        Err(e) => return AppError::internal(e.to_string()).into_response(),
    };

    // A user name in the entries is resolved to its uid.
    let mut entries = std::collections::HashMap::new();
    for (key, perms) in payload.entries {
        let principal = if key == "*" || key.parse::<u32>().is_ok() {
            key
        } else {
            match users::get_user_by_name(&key) {
                Some(user) => user.uid().to_string(),
                None => return AppError::bad_request(format!("User '{}' not found", key)).into_response(),
            }
        };
        entries.insert(principal, perms);
    }

    // The owner fields count only when they change: the ACL editor sends the
    // current owner every time, and a recursive update used to write it over
    // everything below - every other user's file became the target owner's
    // (PA-6).
    let change = crate::fsops::attributes::AccessChange {
        acl: crate::common::inode::Acl {
            entries,
            inherit: payload.inherit,
            inherit_owner: payload.inherit_owner.unwrap_or(inode.acl.inherit_owner),
        },
        owner_uid: payload.owner_uid.filter(|new_uid| *new_uid != inode.owner_uid),
        owner_gid: payload.owner_gid.filter(|new_gid| *new_gid != inode.owner_gid),
        recursive: payload.recursive.unwrap_or(false),
        owner_below: payload.recursive_owner.unwrap_or(false),
    };
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Web);
    let files = state.files.clone();
    match tokio::task::spawn_blocking(move || files.change_access(&ctx, ino, &change)).await {
        Ok(Ok(outcome)) => {
            (StatusCode::OK, Json(serde_json::json!({ "status": "updated", "skipped": outcome.skipped }))).into_response()
        }
        Ok(Err(crate::common::fs_error::FsError::NotFound)) => AppError::not_found("Inode not found").into_response(),
        Ok(Err(crate::common::fs_error::FsError::NotPermitted(_))) => {
            AppError::forbidden("Only system administrators can change ownership").into_response()
        }
        Ok(Err(error)) => AppError::from(error).into_response(),
        Err(error) => AppError::internal(error.to_string()).into_response(),
    }
}

pub async fn delete_file(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(ino): Path<u64>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Web);
    let inode = match state.metadata.get_inode(ino) {
        Ok(Some(i)) => i,
        Ok(None) => return AppError::not_found("Inode not found").into_response(),
        Err(e) => return AppError::internal(e.to_string()).into_response(),
    };
    delete_named_inode(&state, &ctx, &inode).await
}

/// [`delete_file`] for `inode` under its `parent_id` and `name`: the name that
/// is taken out. An inode read from the store carries its first name, so a
/// caller that reached the entry by another name (a public share's walk, SE-2)
/// passes a copy with that name set.
pub(crate) async fn delete_named_inode(
    state: &Arc<super::ApiState>,
    ctx: &crate::fsops::OpCtx,
    inode: &Inode,
) -> axum::response::Response {
    match state.files.delete(ctx, inode).await {
        Ok(()) => (StatusCode::OK, "Deleted").into_response(),
        Err(error) => AppError::from(error).into_response(),
    }
}

/// How many entries one batch copy takes. Every entry is a whole copy of a
/// file's bytes, or of a folder's tree, from one small request.
pub const MAX_BATCH_COPY_INOS: usize = 1000;

/// How many entries one batch move takes. A move is a rename in the tree,
/// cheap on its own, but a request of the default 16 MiB body named about two
/// million of them, and ran them on an async thread (github-issues-2-13-2026-11-24.md A4).
/// The screen sends a larger selection in parts (`batchCopy.ts`).
pub const MAX_BATCH_MOVE_INOS: usize = 1000;

pub async fn rename_file(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(ino): Path<u64>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<RenameFileRequest>,
) -> impl IntoResponse {
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Web);
    let inode = match state.metadata.get_inode(ino) {
        Ok(Some(i)) => i,
        _ => return AppError::not_found("File not found").into_response(),
    };
    rename_named_inode(&state, &ctx, &inode, &payload.new_name)
}

/// [`rename_file`] for `inode` under its `parent_id` and `name`: the name
/// that is renamed. A caller that reached the entry by a name other than the
/// first one the store keeps (a public share's walk, SE-2) passes a copy with
/// that name set.
pub(crate) fn rename_named_inode(
    state: &Arc<super::ApiState>,
    ctx: &crate::fsops::OpCtx,
    inode: &Inode,
    new_name: &str,
) -> axum::response::Response {
    match state.files.rename(ctx, inode, inode.parent_id, new_name) {
        Ok(()) => StatusCode::OK.into_response(),
        Err(error) => AppError::from(error).into_response(),
    }
}

pub async fn batch_move_files(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<BatchMoveRequest>,
) -> impl IntoResponse {
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Web);
    let dest_parent_ino = payload.destination_parent_ino;
    // The destination as a whole: one the caller cannot see is as invalid
    // as a missing one (SR-54). Each item is asked again by the move.
    match state.files.inode(dest_parent_ino) {
        Ok(dest) if dest.kind == crate::common::inode::FileKind::Directory => {
            match state.files.policy().require_write(&dest, ctx.actor.authority()) {
                Ok(()) => {}
                Err(crate::common::fs_error::FsError::Denied(_)) => {
                    return AppError::forbidden("Destination forbidden").into_response()
                }
                Err(_) => return AppError::bad_request("Invalid destination").into_response(),
            }
        }
        _ => return AppError::bad_request("Invalid destination").into_response(),
    }

    if payload.inos.len() > MAX_BATCH_MOVE_INOS {
        return AppError::new(StatusCode::PAYLOAD_TOO_LARGE, format!("At most {MAX_BATCH_MOVE_INOS} items can be moved at once"))
            .into_response();
    }

    // An item that cannot go is left where it is (not visible, not the
    // caller's to take out, a taken name, a folder into itself). The tree and
    // the disk are written synchronously, so the loop runs off the async threads.
    let inos = payload.inos;
    let moved = {
        let state = state.clone();
        tokio::task::spawn_blocking(move || {
            let mut moved_count = 0;
            for ino in inos {
                let Ok(Some(inode)) = state.metadata.get_inode(ino) else {
                    continue;
                };
                if inode.parent_id == dest_parent_ino {
                    continue;
                }
                if state.files.rename(&ctx, &inode, dest_parent_ino, &inode.name).is_ok() {
                    moved_count += 1;
                }
            }
            moved_count
        })
        .await
    };
    let Ok(moved_count) = moved else {
        return AppError::internal("the move did not finish").into_response();
    };

    (
        StatusCode::OK,
        Json(serde_json::json!({ "moved_count": moved_count })),
    )
        .into_response()
}

pub async fn batch_copy_files(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<BatchCopyRequest>,
) -> impl IntoResponse {
    let dest_parent_ino = payload.destination_parent_ino;

    let dest_parent_arc = match state.metadata.get_inode(dest_parent_ino) {
        Ok(Some(i)) if i.kind == crate::common::inode::FileKind::Directory => i,
        _ => return AppError::bad_request("Invalid destination").into_response(),
    };

    match super::util::write_denial(&state, &dest_parent_arc, uid) {
        None => {}
        Some(StatusCode::FORBIDDEN) => {
            return AppError::forbidden("Destination forbidden").into_response()
        }
        Some(_) => return AppError::bad_request("Invalid destination").into_response(),
    }

    // One copy of each: the same ino named again was copied again under
    // another name, so a request of a few bytes made as many copies as it
    // had room for, and the number of entries is held (SE-59).
    if payload.inos.len() > MAX_BATCH_COPY_INOS {
        return AppError::new(StatusCode::PAYLOAD_TOO_LARGE, format!("At most {MAX_BATCH_COPY_INOS} items can be copied at once"))
            .into_response();
    }
    let inos: Vec<u64> = {
        let mut seen = std::collections::HashSet::new();
        payload.inos.iter().copied().filter(|ino| seen.insert(*ino)).collect()
    };

    // Each copy runs off the async threads (PA-43), one after another. An
    // item that cannot be copied is skipped (not visible, the root, a folder
    // into itself); once the disk is at its floor the rest would be refused
    // too, and measuring again for each is no use.
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Web);
    let mut copied = Vec::new();
    let mut skipped = Vec::new();
    let mut full = false;
    let mut pending = inos.into_iter();
    while let Some(ino) = pending.next() {
        use crate::common::fs_error::FsError;
        match state
            .files
            .copy(&ctx, ino, dest_parent_ino, crate::fsops::CopyName::Free, crate::fsops::CopyDepth::Tree)
            .await
        {
            Ok(inode) => copied.push(inode_for_response(&state, &inode, uid)),
            Err(FsError::NoSpace) => {
                full = true;
                skipped.push(ino);
                skipped.extend(pending.by_ref());
            }
            Err(FsError::NotFound | FsError::IntoItself | FsError::Denied(_)) => skipped.push(ino),
            Err(error) => {
                crate::api::util::log_api_error(ino, None, None, &format!("Batch copy skipped inode {ino}: {error}"));
                skipped.push(ino);
            }
        }
    }
    // Nothing was copied because the disk is at its floor: say so, instead
    // of a 200 that skipped every entry. A batch that copied some answers
    // with what it copied, and the rest is in `skipped`.
    if full && copied.is_empty() {
        return AppError::new(StatusCode::INSUFFICIENT_STORAGE, "Not enough free disk space to copy").into_response();
    }

    (
        StatusCode::OK,
        Json(BatchCopyResponse {
            copied_count: copied.len(),
            copied,
            skipped,
        }),
    )
        .into_response()
}
pub async fn get_archive_file_content(
    access: crate::api::file_access::FileAccess,
    axum::extract::Query(params): axum::extract::Query<std::collections::HashMap<String, String>>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let target_path = match params.get("path") {
        Some(p) => p.clone(),
        None => return AppError::bad_request("Missing path parameter").into_response(),
    };
    let inode = access.inode().clone();

    // 2. Open physical file
    // Held while the archive is read (a host folder's file is read through
    // its descriptor).
    let readable = match state.files.read(&inode) {
        Ok(readable) => readable,
        Err(_) => return AppError::from(StatusCode::NOT_FOUND).into_response(),
    };
    let physical_path = readable.path().to_path_buf();

    let filename = inode.name.to_lowercase();

    // 3. Extract content (bounded: see archive_extract_max_bytes), one of a
    // few heavy reads at a time, streamed out as it is decompressed (SC-2).
    let Some(slot) = crate::common::heavy_read::enter().await else {
        return AppError::from(crate::common::heavy_read::Busy).into_response();
    };
    let target_path_for_mime = target_path.clone();
    let limit = archive_extract_max_bytes();
    let (head_tx, head_rx) = tokio::sync::oneshot::channel();
    let (outlet, chunk_rx) =
        crate::common::heavy_read::outlet(ARCHIVE_STREAM_CHUNKS_IN_FLIGHT, crate::common::heavy_read::stall_limit());
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        let mut sink = ArchiveEntrySink { head: Some(head_tx), chunks: outlet, limit };
        let result = extract_archive_entry(&physical_path, &filename, &target_path, &mut sink);
        sink.finish(result);
    });
    let res = head_rx.await;

    match res {
        Ok(Ok(())) => {
            let mime = served_content_type(&crate::common::media_types::content_type_for_name(
                &target_path_for_mime,
            ));
            // Also reached anonymously through a public share's
            // /archive/extract, so an HTML entry inside a zip is exactly the
            // stored-XSS case the guard exists for.
            guard_user_content(axum::response::Response::builder(), &mime)
                .header("Content-Type", mime)
                .body(Body::from_stream(chunk_rx))
                .unwrap()
                .into_response()
        }
        Ok(Err(e)) => {
            if e == ARCHIVE_SKIP_TOO_LARGE {
                AppError::new(StatusCode::PAYLOAD_TOO_LARGE, format!(
                        "This solid archive would have to be decompressed past {} bytes to reach the entry",
                        ARCHIVE_SOLID_SKIP_MAX_BYTES
                    ))
                    .into_response()
            } else if e.starts_with("FILE_NOT_FOUND:") {
                AppError::not_found(e).into_response()
            } else if e == ARCHIVE_ENTRY_ENCRYPTED {
                AppError::new(StatusCode::UNPROCESSABLE_ENTITY, "Archive entry is encrypted; opening it needs a password")
                    .into_response()
            } else if e == ARCHIVE_ENTRY_TOO_LARGE {
                AppError::new(StatusCode::PAYLOAD_TOO_LARGE, format!(
                        "Archive entry exceeds the preview limit of {} bytes",
                        limit
                    ))
                    .into_response()
            } else {
                AppError::internal(e).into_response()
            }
        }
        Err(e) => AppError::internal(e.to_string()).into_response(),
    }
}

#[cfg(test)]
mod relative_reference_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::metadata::ROOT_INODE;

    /// ```text
    /// root(1) -> project(2, dir) -> model.obj(3)
    ///                            -> textures(4, dir) -> body.png(5)
    ///                            -> nested(6, dir) -> deep(7, dir) -> x.png(8)
    ///                            -> hidden.png(11, owned by 2000)
    ///         -> private(9, dir owned by 2000) -> secret.png(10, owned by 2000)
    /// ```
    fn seed(state: &Arc<super::super::ApiState>) {
        for (id, parent, name, kind, uid) in [
            (2u64, ROOT_INODE, "project", FileKind::Directory, 1000u32),
            (3, 2, "model.obj", FileKind::File, 1000),
            (4, 2, "textures", FileKind::Directory, 1000),
            (5, 4, "body.png", FileKind::File, 1000),
            (6, 2, "nested", FileKind::Directory, 1000),
            (7, 6, "deep", FileKind::Directory, 1000),
            (8, 7, "x.png", FileKind::File, 1000),
            (9, ROOT_INODE, "private", FileKind::Directory, 2000),
            (10, 9, "secret.png", FileKind::File, 2000),
            (11, 2, "hidden.png", FileKind::File, 2000),
        ] {
            state
                .metadata
                .save_inode(Arc::new(make_inode(id, parent, name, kind, uid)))
                .unwrap();
            state.metadata.link_child(parent, name, id).unwrap();
        }
    }

    fn resolve(
        state: &Arc<super::super::ApiState>,
        start: u64,
        relative: &str,
    ) -> Result<Arc<Inode>, AppError> {
        resolve_relative_inode(state, start, relative, &[1000], |parent, name| {
            state
                .metadata
                .lookup(parent.id, name)
                .map_err(|e| AppError::internal(e.to_string()))
        })
    }

    #[test]
    fn a_reference_into_a_subfolder_resolves_in_one_walk() {
        let state = test_state();
        seed(&state);

        // What the old sibling listing could only do by recursing into every
        // subdirectory, capped at depth 3.
        assert_eq!(resolve(&state, 2, "textures/body.png").unwrap().id, 5);
        assert_eq!(resolve(&state, 2, "nested/deep/x.png").unwrap().id, 8);
        assert_eq!(resolve(&state, 2, "./nested/./deep/x.png").unwrap().id, 8);
        assert_eq!(resolve(&state, 2, "model.obj").unwrap().id, 3);
    }

    /// OBJ/MTL and PMX really do write `..\tex\body.png`, so the walk allows
    /// `..` and leans on `check_visible` at every step instead.
    #[test]
    fn climbing_up_is_allowed_and_still_permission_checked() {
        let state = test_state();
        seed(&state);

        assert_eq!(resolve(&state, 4, "../nested/deep/x.png").unwrap().id, 8);
        assert_eq!(resolve(&state, 7, "../../textures/body.png").unwrap().id, 5);

        // Another user's file is not visible, whether it is reached directly
        // or through their directory.
        for attempt in ["hidden.png", "../private/secret.png"] {
            let err = resolve(&state, 2, attempt)
                .err()
                .unwrap_or_else(|| panic!("{attempt} must not resolve"));
            assert_eq!(err.status(), StatusCode::NOT_FOUND, "{attempt}");
        }

        // Past the top there is nowhere to go.
        let err = resolve(&state, 2, "../../../../x.png").expect_err("no such file");
        assert_eq!(err.status(), StatusCode::NOT_FOUND);
    }

    /// PA-38: `report.html` written by 2000 and shared with 1000. Resolved for
    /// 1000 alone, `textures/body.png` (1000's own file, which 2000 cannot
    /// read) would come back and be embedded where 2000's script runs. With
    /// the author as a second viewer, only what the author could read resolves.
    #[test]
    fn a_reference_resolves_only_to_what_its_author_can_read_too() {
        let state = test_state();
        seed(&state);
        for (id, name) in [(12u64, "report.html"), (13, "shared.png")] {
            let mut inode = make_inode(id, 2, name, FileKind::File, 2000);
            inode
                .acl
                .entries
                .insert("1000".to_string(), vec![crate::common::inode::Permission::Read]);
            state.metadata.save_inode(Arc::new(inode)).unwrap();
            state.metadata.link_child(2, name, id).unwrap();
            // What the upload path does: 2000 now sees `project` through them.
        }
        let resolve_as = |viewers: &[u32], relative: &str| {
            resolve_relative_inode(&state, 2, relative, viewers, |parent, name| {
                state
                    .metadata
                    .lookup(parent.id, name)
                    .map_err(|e| AppError::internal(e.to_string()))
            })
        };

        assert_eq!(resolve_as(&[1000], "textures/body.png").unwrap().id, 5);
        let err = resolve_as(&[1000, 2000], "textures/body.png").expect_err("the author cannot read it");
        assert_eq!(err.status(), StatusCode::NOT_FOUND);
        assert_eq!(resolve_as(&[1000, 2000], "shared.png").unwrap().id, 13);
    }

    #[test]
    fn malformed_references_are_refused_rather_than_guessed() {
        let state = test_state();
        seed(&state);

        // Root-absolute: only the caller knows what its root is.
        assert_eq!(
            resolve(&state, 2, "/textures/body.png").err().unwrap().status(),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(resolve(&state, 2, "   ").err().unwrap().status(), StatusCode::BAD_REQUEST);
        // A file is not a directory.
        assert_eq!(
            resolve(&state, 2, "model.obj/body.png").err().unwrap().status(),
            StatusCode::BAD_REQUEST
        );
        // A handful of segments is a texture path; hundreds is a malformed
        // reference, not a deep folder.
        let deep = vec!["a"; RELATIVE_PATH_MAX_STEPS + 1].join("/");
        assert_eq!(resolve(&state, 2, &deep).err().unwrap().status(), StatusCode::BAD_REQUEST);
        // A name that is simply not there.
        assert_eq!(
            resolve(&state, 2, "textures/missing.png").err().unwrap().status(),
            StatusCode::NOT_FOUND
        );
    }
}

#[cfg(test)]
mod content_guard_tests {
    use super::*;

    #[test]
    fn every_xml_mime_type_is_active_content() {
        for ct in [
            "text/html",
            "text/html; charset=utf-8",
            "TEXT/HTML",
            "text/xml",
            "application/xml",
            "application/xhtml+xml",
            "image/svg+xml",
            "application/rss+xml",
            "application/atom+xml",
            "application/rdf+xml",
            "model/x3d+xml",
            "model/vnd.collada+xml",
        ] {
            assert!(is_active_content_type(ct), "{ct} should be sandboxed");
        }
        for ct in [
            "text/plain",
            "image/png",
            "application/json",
            "application/pdf",
            "video/mp4",
            "application/octet-stream",
            "application/xml-dtd",
        ] {
            assert!(!is_active_content_type(ct), "{ct} is not a document that runs script");
        }
    }

    #[test]
    fn the_guard_adds_nosniff_always_and_the_sandbox_only_to_active_content() {
        let html = guard_user_content(axum::response::Response::builder(), "application/rss+xml")
            .body(())
            .unwrap();
        assert_eq!(html.headers()["X-Content-Type-Options"], "nosniff");
        assert_eq!(html.headers()["Content-Security-Policy"], "sandbox");

        let png = guard_user_content(axum::response::Response::builder(), "image/png")
            .body(())
            .unwrap();
        assert_eq!(png.headers()["X-Content-Type-Options"], "nosniff");
        assert!(png.headers().get("Content-Security-Policy").is_none());
    }
}

#[cfg(test)]
mod rename_move_authz_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::Permission;
    use crate::common::metadata::ROOT_INODE;

    fn as_user(uid: u32) -> crate::api::util::AuthUid {
        crate::api::util::AuthUid(uid)
    }

    /// 1001's folder, which 1002 may read but not write, holding a file 1002
    /// was given Write on. Taking the file out of the folder needs the
    /// folder's Write (PA-42): the file's own Write used to be enough.
    fn seed() -> Arc<super::super::ApiState> {
        let state = test_state();
        let mut folder = make_inode(2, ROOT_INODE, "alice", FileKind::Directory, 1001);
        folder.acl.entries.insert("1002".to_string(), vec![Permission::Read, Permission::Execute]);
        let mut file = make_inode(3, 2, "shared.txt", FileKind::File, 1001);
        file.acl.entries.insert("1002".to_string(), vec![Permission::Read, Permission::Write]);
        let mut drop_box = make_inode(4, ROOT_INODE, "bob", FileKind::Directory, 1002);
        drop_box.mode = 0o755;
        for inode in [folder, file, drop_box] {
            state.metadata.save_inode(Arc::new(inode.clone())).unwrap();
            state.metadata.link_child(inode.parent_id, &inode.name, inode.id).unwrap();
        }
        state
    }

    #[tokio::test]
    async fn renaming_needs_the_folders_write_not_the_files() {
        let state = seed();
        let rename = |uid: u32| {
            let state = state.clone();
            async move {
                rename_file(as_user(uid), Path(3), State(state), Json(RenameFileRequest { new_name: "renamed.txt".to_string() }))
                    .await
                    .into_response()
                    .status()
            }
        };
        assert_eq!(rename(1002).await, StatusCode::FORBIDDEN);
        assert_eq!(rename(1001).await, StatusCode::OK);
    }

    #[tokio::test]
    async fn moving_out_needs_the_old_folders_write() {
        let state = seed();
        let moved = |uid: u32| {
            let state = state.clone();
            async move {
                let response = batch_move_files(
                    as_user(uid),
                    State(state),
                    Json(BatchMoveRequest { inos: vec![3], destination_parent_ino: 4 }),
                )
                .await
                .into_response();
                let body = axum::body::to_bytes(response.into_body(), 1024).await.unwrap();
                serde_json::from_slice::<serde_json::Value>(&body).unwrap()["moved_count"].as_u64()
            }
        };
        assert_eq!(moved(1002).await, Some(0), "1002 cannot take the file out of alice's folder");
        assert_eq!(state.metadata.lookup(2, "shared.txt").unwrap(), Some(3));
    }
}

#[cfg(test)]
mod recursive_acl_owner_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::Permission;
    use crate::common::metadata::ROOT_INODE;

    fn as_user(uid: u32) -> crate::api::util::AuthUid {
        crate::api::util::AuthUid(uid)
    }

    /// dir(2, owned by `dir_owner`) -> a.txt(3, 1001), b.txt(4, 1002)
    fn seed(dir_owner: u32) -> Arc<super::super::ApiState> {
        let state = test_state();
        for inode in [
            make_inode(2, ROOT_INODE, "projects", FileKind::Directory, dir_owner),
            make_inode(3, 2, "a.txt", FileKind::File, 1001),
            make_inode(4, 2, "b.txt", FileKind::File, 1002),
        ] {
            state.metadata.save_inode(Arc::new(inode.clone())).unwrap();
            state.metadata.link_child(inode.parent_id, &inode.name, inode.id).unwrap();
        }
        state
    }

    fn request(owner_uid: Option<u32>, recursive_owner: bool) -> UpdateAclRequest {
        let mut entries = std::collections::HashMap::new();
        entries.insert("1005".to_string(), vec![Permission::Read]);
        UpdateAclRequest {
            entries,
            inherit: false,
            inherit_owner: None,
            recursive: Some(true),
            owner_uid,
            owner_gid: None,
            recursive_owner: Some(recursive_owner),
        }
    }

    async fn update(state: &Arc<super::super::ApiState>, uid: u32, req: UpdateAclRequest) -> (StatusCode, serde_json::Value) {
        let response = update_acl(as_user(uid), State(state.clone()), Path(2), Json(req)).await.into_response();
        let status = response.status();
        let body = axum::body::to_bytes(response.into_body(), 4096).await.unwrap();
        (status, serde_json::from_slice(&body).unwrap_or(serde_json::Value::Null))
    }

    fn owner_of(state: &Arc<super::super::ApiState>, ino: u64) -> u32 {
        state.metadata.get_inode(ino).unwrap().unwrap().owner_uid
    }

    /// The audit's first case: the editor sends the current owner (0) with
    /// every save, and a recursive "give 1005 Read" made every file root's.
    #[tokio::test]
    async fn an_admins_recursive_acl_keeps_everyones_ownership() {
        let state = seed(0);
        let (status, body) = update(&state, 0, request(Some(0), false)).await;
        assert_eq!((status, body["skipped"].as_u64()), (StatusCode::OK, Some(0)));
        assert_eq!((owner_of(&state, 3), owner_of(&state, 4)), (1001, 1002));
        let b = state.metadata.get_inode(4).unwrap().unwrap();
        assert_eq!(b.acl.entries.get("1005"), Some(&vec![Permission::Read]), "the ACL itself still goes down");
    }

    /// The audit's second case: 1001 owns the folder; 1002 keeps a file in
    /// it. 1001 could take it over by "changing" the owner to itself.
    #[tokio::test]
    async fn a_folder_owner_cannot_take_over_or_rewrite_other_users_files() {
        let state = seed(1001);
        let before = state.metadata.get_inode(4).unwrap().unwrap().acl.clone();
        let (status, body) = update(&state, 1001, request(Some(1001), true)).await;
        assert_eq!((status, body["skipped"].as_u64()), (StatusCode::OK, Some(1)));
        assert_eq!(owner_of(&state, 4), 1002);
        assert_eq!(state.metadata.get_inode(4).unwrap().unwrap().acl.entries, before.entries);
        // Its own file below did get the ACL.
        let a = state.metadata.get_inode(3).unwrap().unwrap();
        assert_eq!(a.acl.entries.get("1005"), Some(&vec![Permission::Read]));
    }

    /// Giving everything below a new owner is still possible, on purpose.
    #[tokio::test]
    async fn an_admin_can_still_hand_a_whole_tree_over_when_asked() {
        let state = seed(0);
        let (status, _) = update(&state, 0, request(Some(1003), false)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!((owner_of(&state, 2), owner_of(&state, 3), owner_of(&state, 4)), (1003, 1001, 1002));
        let (status, _) = update(&state, 0, request(Some(1004), true)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!((owner_of(&state, 2), owner_of(&state, 3), owner_of(&state, 4)), (1004, 1004, 1004));
    }
}

#[cfg(test)]
mod delete_name_tests {
    use super::*;
    use crate::api::test_support::test_state_with_pool;
    use crate::common::inode::Acl;
    use crate::common::metadata::ROOT_INODE;

    /// PA-7: the Web delete takes out one name. A file hard-linked into
    /// another folder (`ln`, or `git clone` over FUSE) keeps its bytes and
    /// its other name; the inode and blob go with the last name.
    #[tokio::test]
    async fn a_hard_link_survives_deleting_the_folder_with_its_other_name() {
        let (state, pool) = test_state_with_pool();
        let dir = |name: &str| {
            state
                .files.sources().native()
                .create_directory(ROOT_INODE, name, 10000, 10000, 0o755, Acl::default())
                .unwrap()
                .id
        };
        let (repo, clone) = (dir("repo"), dir("clone"));
        let source = pool.join("object");
        std::fs::write(&source, b"git object").unwrap();
        let object = state
            .files.sources().native()
            .import_file(repo, "object", &source, 10000, 10000, 0o644, Acl::default())
            .unwrap();
        state.metadata.link_child(clone, "object", object.id).unwrap();
        let blob = pool.join(&object.file_uuid);

        state.files.remove_name(&crate::fsops::OpCtx::user(10000, crate::fsops::Source::Web), ROOT_INODE, "repo", repo).unwrap();
        assert_eq!(state.metadata.lookup(ROOT_INODE, "repo").unwrap(), None);
        assert_eq!(state.metadata.lookup(clone, "object").unwrap(), Some(object.id));
        assert_eq!(std::fs::read(&blob).unwrap(), b"git object");

        state.files.remove_name(&crate::fsops::OpCtx::user(10000, crate::fsops::Source::Web), clone, "object", object.id).unwrap();
        state.files.lifecycle().settle();
        assert!(state.metadata.get_inode(object.id).unwrap().is_none());
        assert!(!blob.exists(), "the last name took the bytes");
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SE-19: the delete was authorized for the folder `x` named, `a`. A
    /// move that puts another user's folder under that name in between must
    /// not make the delete empty it.
    #[tokio::test]
    async fn a_name_swapped_after_the_check_is_not_deleted() {
        let (state, pool) = test_state_with_pool();
        let dir = |parent: u64, name: &str, owner: u32| {
            state
                .files.sources().native()
                .create_directory(parent, name, owner, owner, 0o755, Acl::default())
                .unwrap()
                .id
        };
        let source = pool.join("secret");
        std::fs::write(&source, b"not yours").unwrap();
        let shared = dir(ROOT_INODE, "shared", 10001);
        let a = dir(shared, "x", 10001);
        let theirs = dir(shared, "d", 10002);
        let secret = state
            .files.sources().native()
            .import_file(theirs, "secret", &source, 10002, 10002, 0o600, Acl::default())
            .unwrap();
        // The move the delete races with: `a` steps aside, `theirs` takes its name.
        state.metadata.rename_entry(shared, "x", shared, "y").unwrap();
        state.metadata.rename_entry(shared, "d", shared, "x").unwrap();

        let result = state.files.remove_name(&crate::fsops::OpCtx::user(10001, crate::fsops::Source::Web), shared, "x", a);

        assert_eq!(result, Err(crate::common::fs_error::FsError::Changed), "the name is not the folder that was authorized");
        assert_eq!(state.metadata.lookup(shared, "x").unwrap(), Some(theirs));
        assert_eq!(state.metadata.lookup(theirs, "secret").unwrap(), Some(secret.id));
        assert!(state.metadata.get_inode(secret.id).unwrap().is_some());
        assert_eq!(state.metadata.lookup(shared, "y").unwrap(), Some(a));
        let _ = std::fs::remove_dir_all(&pool);
    }

    fn put(state: &Arc<crate::api::ApiState>, inode: crate::common::inode::Inode) -> crate::common::inode::Inode {
        state.metadata.save_inode(Arc::new(inode.clone())).unwrap();
        state.metadata.link_child(inode.parent_id, &inode.name, inode.id).unwrap();
        inode
    }

    /// A shared folder everyone may write, and in it the caller's `D` (a file
    /// and an empty subfolder `z`) and the caller's folder `M`: the state a
    /// delete is authorized in (SE-20).
    fn shared_with_two_folders(state: &Arc<crate::api::ApiState>) -> u64 {
        use crate::api::test_support::make_inode;
        use crate::common::inode::{FileKind, Permission};
        let mut shared = make_inode(2, ROOT_INODE, "shared", FileKind::Directory, 0);
        shared.mode = 0o777;
        shared
            .acl
            .entries
            .insert("*".to_string(), vec![Permission::Read, Permission::Write, Permission::Execute]);
        put(state, shared);
        put(state, make_inode(3, 2, "D", FileKind::Directory, 10002));
        put(state, make_inode(4, 3, "a.txt", FileKind::File, 10002));
        put(state, make_inode(5, 3, "z", FileKind::Directory, 10002));
        put(state, make_inode(6, 2, "M", FileKind::Directory, 10002));
        3
    }

    /// SE-20: `authorize_unlink` looked at what was under `D` once. A folder
    /// moved into `D` afterwards (moving a folder does not look inside it)
    /// brought another user's file the caller cannot see, and the walk took it
    /// out unchecked. FUSE's `rm -rf` asks again for each entry; so does this.
    #[tokio::test]
    async fn an_entry_that_arrived_after_the_check_and_is_not_the_callers_to_see_stays() {
        let (state, pool) = test_state_with_pool();
        let d = shared_with_two_folders(&state);
        put(&state, crate::api::test_support::make_inode(7, 6, "theirs.txt", crate::common::inode::FileKind::File, 10001));
        let shared = state.metadata.get_inode(2).unwrap().unwrap();
        let d_inode = state.metadata.get_inode(d).unwrap().unwrap();
        assert!(state.files.policy().authorize_unlink(&shared, &d_inode, 10002, true).is_ok());
        // The move: `M` (with the other user's file) goes into `D/z`.
        state.metadata.rename_entry(2, "M", 5, "M").unwrap();
        assert!(
            state.files.policy().authorize_unlink(&shared, &d_inode, 10002, true).is_err(),
            "asked again, the delete is refused"
        );

        let result = state.files.remove_name(&crate::fsops::OpCtx::user(10002, crate::fsops::Source::Web), 2, "D", d);

        let error = result.expect_err("a delete that reaches what it may not see is refused");
        assert_eq!(AppError::from(error.clone()).status(), StatusCode::FORBIDDEN, "{error}");
        assert!(state.metadata.get_inode(7).unwrap().is_some(), "the file the caller cannot see");
        assert_eq!(state.metadata.lookup(5, "M").unwrap(), Some(6));
        assert_eq!(state.metadata.lookup(3, "z").unwrap(), Some(5), "its ancestors stay");
        assert_eq!(state.metadata.lookup(2, "D").unwrap(), Some(d));
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// The other shape: the caller sees the arrived folder and its file but
    /// has no Write on the folder, so FUSE could not take the file out.
    #[tokio::test]
    async fn an_entry_in_a_folder_the_caller_cannot_write_stays() {
        use crate::api::test_support::make_inode;
        use crate::common::inode::{FileKind, Permission};
        let (state, pool) = test_state_with_pool();
        let d = shared_with_two_folders(&state);
        // `M` is another user's, readable by everyone; so is its file.
        let mut theirs_folder = make_inode(6, 2, "M", FileKind::Directory, 10001);
        theirs_folder.acl.entries.insert("*".to_string(), vec![Permission::Read]);
        state.metadata.save_inode(Arc::new(theirs_folder)).unwrap();
        let mut theirs = make_inode(7, 6, "theirs.txt", FileKind::File, 10001);
        theirs.acl.entries.insert("*".to_string(), vec![Permission::Read]);
        put(&state, theirs);
        state.metadata.rename_entry(2, "M", 5, "M").unwrap();

        let result = state.files.remove_name(&crate::fsops::OpCtx::user(10002, crate::fsops::Source::Web), 2, "D", d);

        let error = result.expect_err("a delete FUSE would refuse is refused");
        assert_eq!(AppError::from(error.clone()).status(), StatusCode::FORBIDDEN, "{error}");
        assert!(state.metadata.get_inode(7).unwrap().is_some());
        assert_eq!(state.metadata.lookup(6, "theirs.txt").unwrap(), Some(7));
        assert_eq!(state.metadata.lookup(2, "D").unwrap(), Some(d));
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// What the caller may take is still taken: the check is per entry, not a
    /// refusal of every recursive delete.
    #[tokio::test]
    async fn a_folder_of_the_callers_own_is_deleted_whole() {
        use crate::api::test_support::make_inode;
        let (state, pool) = test_state_with_pool();
        let d = shared_with_two_folders(&state);
        put(&state, make_inode(7, 6, "mine.txt", crate::common::inode::FileKind::File, 10002));
        state.metadata.rename_entry(2, "M", 5, "M").unwrap();

        state.files.remove_name(&crate::fsops::OpCtx::user(10002, crate::fsops::Source::Web), 2, "D", d).unwrap();

        for ino in [3, 4, 5, 6, 7] {
            assert!(state.metadata.get_inode(ino).unwrap().is_none(), "ino {ino}");
        }
        let _ = std::fs::remove_dir_all(&pool);
    }
}

#[cfg(test)]
mod batch_copy_tests {
    use super::*;
    use crate::common::inode::Acl;
    use crate::common::metadata::ROOT_INODE;

    /// PA-43: the copy runs off the async threads and still answers with
    /// what it copied.
    #[tokio::test]
    async fn a_batch_copy_copies_the_bytes() {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let source = pool.join("upload");
        std::fs::write(&source, b"copy me").unwrap();
        let file = state
            .files.sources().native()
            .import_file(ROOT_INODE, "a.txt", &source, 0, 0, 0o644, Acl::default())
            .unwrap();
        let dest = state
            .files.sources().native()
            .create_directory(ROOT_INODE, "dest", 0, 0, 0o755, Acl::default())
            .unwrap();
        let response = batch_copy_files(
            crate::api::util::AuthUid(0),
            State(state.clone()),
            Json(BatchCopyRequest { inos: vec![file.id], destination_parent_ino: dest.id }),
        )
        .await
        .into_response();
        assert_eq!(response.status(), StatusCode::OK);
        let copy = state.metadata.lookup(dest.id, "a.txt").unwrap().unwrap();
        let copy = state.metadata.get_inode(copy).unwrap().unwrap();
        assert_ne!(copy.file_uuid, file.file_uuid);
        let path = state.files.read(&copy).unwrap().path().to_path_buf();
        assert_eq!(std::fs::read(path).unwrap(), b"copy me");
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// A pool with `a.txt` (4 KiB) in the root and an empty `dest`.
    fn a_file_and_a_destination() -> (Arc<crate::api::ApiState>, std::path::PathBuf, Inode, Inode) {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let source = pool.join("upload");
        std::fs::write(&source, vec![b'x'; 4096]).unwrap();
        let file = state
            .files.sources().native()
            .import_file(ROOT_INODE, "a.txt", &source, 0, 0, 0o644, Acl::default())
            .unwrap();
        let dest = state
            .files.sources().native()
            .create_directory(ROOT_INODE, "dest", 0, 0, 0o755, Acl::default())
            .unwrap();
        (state, pool, (*file).clone(), (*dest).clone())
    }

    async fn batch_copy(
        state: &Arc<crate::api::ApiState>,
        inos: Vec<u64>,
        destination_parent_ino: u64,
    ) -> axum::response::Response {
        batch_copy_files(
            crate::api::util::AuthUid(0),
            State(state.clone()),
            Json(BatchCopyRequest { inos, destination_parent_ino }),
        )
        .await
        .into_response()
    }

    fn blob_count(pool: &std::path::Path) -> usize {
        std::fs::read_dir(pool)
            .unwrap()
            .flatten()
            .filter(|entry| uuid::Uuid::parse_str(&entry.file_name().to_string_lossy()).is_ok())
            .count()
    }

    /// SE-59: a batch copy is held to the free-space floor: 507, and no
    /// inode and no blob, however many times the same ino is named.
    #[tokio::test]
    async fn a_batch_copy_keeps_the_free_space_floor() {
        let (state, pool, file, dest) = a_file_and_a_destination();
        let blobs = blob_count(&pool);
        let _floor = crate::common::disk_floor::FloorUnderForTest::set(&pool, 1 << 60);

        let response = batch_copy(&state, vec![file.id; 3], dest.id).await;

        assert_eq!(response.status(), StatusCode::INSUFFICIENT_STORAGE);
        assert!(state.metadata.readdir(dest.id).unwrap().is_empty(), "no inode was made");
        assert_eq!(blob_count(&pool), blobs, "no blob was written");
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SE-59: the same ino named again is copied once, and a request names
    /// only so many.
    #[tokio::test]
    async fn a_batch_copy_takes_each_ino_once_and_only_so_many() {
        let (state, pool, file, dest) = a_file_and_a_destination();
        let _floor = crate::common::disk_floor::FloorUnderForTest::set(&pool, 0);

        let response = batch_copy(&state, vec![file.id; 3], dest.id).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(state.metadata.readdir(dest.id).unwrap().len(), 1, "one copy, not three");

        let response = batch_copy(&state, vec![file.id; MAX_BATCH_COPY_INOS + 1], dest.id).await;
        assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(state.metadata.readdir(dest.id).unwrap().len(), 1, "a request over the limit copies nothing");
        // The limit is on what is sent, not on what is distinct.
        let response = batch_copy(&state, vec![file.id; MAX_BATCH_COPY_INOS], dest.id).await;
        assert_eq!(response.status(), StatusCode::OK);
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// A batch move names only so many, and moves what it names
    /// (github-issues-2-13-2026-11-24.md A4).
    #[tokio::test]
    async fn a_batch_move_takes_only_so_many() {
        let (state, pool, file, dest) = a_file_and_a_destination();
        let moved = |inos: Vec<u64>| {
            let state = state.clone();
            async move {
                batch_move_files(
                    crate::api::util::AuthUid(0),
                    State(state),
                    Json(BatchMoveRequest { inos, destination_parent_ino: dest.id }),
                )
                .await
                .into_response()
            }
        };
        let response = moved(vec![file.id; MAX_BATCH_MOVE_INOS + 1]).await;
        assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
        assert!(state.metadata.readdir(dest.id).unwrap().is_empty(), "a request over the limit moves nothing");
        let response = moved(vec![file.id]).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(state.metadata.readdir(dest.id).unwrap().len(), 1);
        let _ = std::fs::remove_dir_all(&pool);
    }
}

#[cfg(test)]
mod served_type_tests {
    use super::*;

    /// PA-193: a user's script is served as text on the app's origin, with
    /// `nosniff`, so no page of the origin can run it; other types keep
    /// their own.
    #[test]
    fn scripts_are_served_as_text() {
        for mime in ["text/javascript", "application/javascript", "application/x-javascript; charset=utf-8"] {
            assert_eq!(served_content_type(mime), "text/plain; charset=utf-8", "{mime}");
        }
        assert_eq!(served_content_type("text/css"), "text/css; charset=utf-8");
        assert_eq!(served_content_type("image/png"), "image/png");
        let mjs = crate::common::media_types::content_type_for_name("app.mjs");
        assert_eq!(served_content_type(&mjs), "text/plain; charset=utf-8", "{mjs}");
        let response = guard_user_content(axum::response::Response::builder(), &served_content_type("text/javascript"))
            .body(())
            .unwrap();
        assert_eq!(response.headers()["X-Content-Type-Options"], "nosniff");
    }
}

#[cfg(test)]
mod rotation_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state_with_pool};
    use crate::common::metadata::ROOT_INODE;

    fn as_user(uid: u32) -> crate::api::util::AuthUid {
        crate::api::util::AuthUid(uid)
    }

    /// PA-149: rotations of one file that arrive together each count. They
    /// used to read the same old orientation, so all but one were lost.
    #[tokio::test]
    async fn rotations_sent_together_all_count() {
        let (state, pool) = test_state_with_pool();
        let mut photo = make_inode(2, ROOT_INODE, "photo.jpg", FileKind::File, 1000);
        photo.file_uuid = "rotate-me".to_string();
        state.metadata.save_inode(Arc::new(photo.clone())).unwrap();
        state.metadata.link_child(ROOT_INODE, &photo.name, photo.id).unwrap();
        let target = state.storage.allocate_write_paths("rotate-me").remove(0);
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        let jpeg = pool.join("source.jpg");
        let made = std::process::Command::new("ffmpeg")
            .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=red:s=32x16", "-frames:v", "1"])
            .arg(&jpeg)
            .status()
            .unwrap();
        assert!(made.success());
        std::fs::copy(&jpeg, &target).unwrap();

        let rotate = || {
            let state = state.clone();
            async move {
                rotate_image_file(
                    as_user(1000),
                    Path("rotate-me".to_string()),
                    State(state),
                    Json(RotateFileRequest { delta_degrees: 90 }),
                )
                .await
                .into_response()
                .status()
            }
        };
        let dated = state.metadata.get_inode(2).unwrap().unwrap().mtime;
        let statuses = tokio::join!(rotate(), rotate(), rotate());
        assert_eq!(statuses, (StatusCode::OK, StatusCode::OK, StatusCode::OK));
        // Three quarter turns: 270 degrees, EXIF orientation 8.
        assert_eq!(crate::common::exif_orientation::read_orientation_numeric(&target), 8);
        // Three writes of the content, and the date as it was.
        let rotated = state.metadata.get_inode(2).unwrap().unwrap();
        assert_eq!((rotated.content_version, rotated.mtime), (3, dated));
        let _ = std::fs::remove_dir_all(&pool);
    }
}

#[cfg(test)]
mod unseen_inode_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::Permission;
    use crate::common::metadata::ROOT_INODE;

    fn as_user(uid: u32) -> crate::api::util::AuthUid {
        crate::api::util::AuthUid(uid)
    }

    /// 1001's tree as 1002 meets it:
    /// - 2 `private/` holding 3 `secret.txt`: nothing 1002 can see;
    /// - 4 `projects/`, shared with 1003 and carrying a WebDAV property,
    ///   holding 5 `plan.txt` that 1002 may read: 1002 sees the folder only
    ///   through the file (ghost traversal);
    /// - 6 `readme.txt`, which 1002 may read but not write;
    /// - 7, a file with no name (unlinked while open).
    fn seed() -> Arc<super::super::ApiState> {
        let state = test_state();
        let mut private = make_inode(2, ROOT_INODE, "private", FileKind::Directory, 1001);
        private.mode = 0o700;
        let secret = make_inode(3, 2, "secret.txt", FileKind::File, 1001);
        let mut projects = make_inode(4, ROOT_INODE, "projects", FileKind::Directory, 1001);
        projects.mode = 0o700;
        projects
            .acl
            .entries
            .insert("1003".to_string(), vec![Permission::Read, Permission::Write]);
        projects
            .xattrs
            .insert("user.webdav.prop.owner-note".to_string(), b"bonus list".to_vec());
        let mut plan = make_inode(5, 4, "plan.txt", FileKind::File, 1001);
        plan.acl.entries.insert("1002".to_string(), vec![Permission::Read]);
        let mut readme = make_inode(6, ROOT_INODE, "readme.txt", FileKind::File, 1001);
        readme.acl.entries.insert("1002".to_string(), vec![Permission::Read]);
        for inode in [private, secret, projects, plan, readme] {
            state.metadata.save_inode(Arc::new(inode.clone())).unwrap();
            state.metadata.link_child(inode.parent_id, &inode.name, inode.id).unwrap();
        }
        state
            .metadata
            .save_inode(Arc::new(make_inode(7, 0, "", FileKind::File, 1001)))
            .unwrap();
        state
    }

    async fn status(response: impl IntoResponse) -> StatusCode {
        response.into_response().status()
    }

    async fn json(response: impl IntoResponse) -> serde_json::Value {
        let body = axum::body::to_bytes(response.into_response().into_body(), usize::MAX)
            .await
            .unwrap();
        serde_json::from_slice(&body).unwrap()
    }

    /// SR-54: what a caller cannot see answers like what does not exist; 403
    /// is left for what it sees but may not change.
    #[tokio::test]
    async fn an_unseen_inode_answers_404_and_a_seen_one_403() {
        let state = seed();
        let link_status = |ino: u64| get_link_status(as_user(1002), Path(ino), State(state.clone()));
        assert_eq!(status(link_status(3).await).await, StatusCode::NOT_FOUND);
        assert_eq!(status(link_status(999).await).await, StatusCode::NOT_FOUND);
        assert_eq!(status(link_status(6).await).await, StatusCode::OK);

        let put = |uuid: &str| {
            update_file_content(
                as_user(1002),
                axum::http::HeaderMap::new(),
                Path(uuid.to_string()),
                State(state.clone()),
                axum::http::Request::new(axum::body::Body::from("changed")),
            )
        };
        assert_eq!(status(put("uuid-3").await).await, StatusCode::NOT_FOUND);
        assert_eq!(status(put("uuid-6").await).await, StatusCode::FORBIDDEN);

        let mkdir = |parent_id: u64| {
            create_directory(
                as_user(1002),
                State(state.clone()),
                Json(CreateDirectoryRequest {
                    parent_id,
                    name: "new".to_string(),
                    overwrite: None,
                }),
            )
        };
        assert_eq!(status(mkdir(2).await).await, StatusCode::NOT_FOUND);
        assert_eq!(status(mkdir(3).await).await, StatusCode::NOT_FOUND, "a file, unseen");
        assert_eq!(status(mkdir(4).await).await, StatusCode::FORBIDDEN);

        let acl = |ino: u64| {
            update_acl(
                as_user(1002),
                State(state.clone()),
                Path(ino),
                Json(UpdateAclRequest {
                    entries: Default::default(),
                    inherit: false,
                    inherit_owner: None,
                    recursive: None,
                    owner_uid: None,
                    owner_gid: None,
                    recursive_owner: None,
                }),
            )
        };
        assert_eq!(status(acl(3).await).await, StatusCode::NOT_FOUND);
        assert_eq!(status(acl(6).await).await, StatusCode::FORBIDDEN);

        // What 1002 cannot see is not found, by any of the file's routes
        // (`FileAccess`, which the thumbnail takes).
        let unseen = crate::api::file_access::FileAccess::for_owner(&state, 1002, "uuid-3");
        assert_eq!(unseen.err().map(|e| e.status()), Some(StatusCode::NOT_FOUND));
    }

    /// SR-50: an inode with no name has no folder to decide who may remove
    /// it; only an admin may, and anyone else cannot tell it exists.
    #[tokio::test]
    async fn only_an_admin_deletes_an_unnamed_inode() {
        let state = seed();
        let delete = |uid: u32| delete_file(as_user(uid), Path(7), State(state.clone()));
        assert_eq!(status(delete(1002).await).await, StatusCode::NOT_FOUND);
        assert_eq!(status(delete(1001).await).await, StatusCode::FORBIDDEN, "even its owner");
        assert!(state.metadata.get_inode(7).unwrap().is_some());

        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        state.set_oidc_admin_uid(20_001, true, now + 600);
        assert_eq!(status(delete(20_001).await).await, StatusCode::OK);
    }

    /// SR-53: a folder seen only through something below it comes without
    /// its ACL and xattrs; its owner still gets them.
    #[tokio::test]
    async fn a_folder_seen_through_its_contents_hides_its_acl_and_xattrs() {
        let state = seed();
        let ghost = json(get_metadata(as_user(1002), Path(4), State(state.clone())).await).await;
        assert_eq!(ghost["name"], "projects");
        assert_eq!(ghost["acl"]["entries"], serde_json::json!({}), "{ghost}");
        assert_eq!(ghost["xattrs"], serde_json::json!({}), "{ghost}");

        let owner = json(get_metadata(as_user(1001), Path(4), State(state.clone())).await).await;
        assert!(owner["acl"]["entries"]["1003"].is_array(), "{owner}");
        assert!(owner["xattrs"]["user.webdav.prop.owner-note"].is_array(), "{owner}");

        let listing = json(
            get_children(
                as_user(1002),
                Path(ROOT_INODE),
                Query(ListChildrenQuery { limit: None, offset: None }),
                State(state.clone()),
            )
            .await,
        )
        .await;
        let projects = listing
            .as_array()
            .unwrap()
            .iter()
            .find(|child| child["name"] == "projects")
            .expect("1002 sees projects through plan.txt");
        assert_eq!(projects["acl"]["entries"], serde_json::json!({}));
        assert_eq!(projects["xattrs"], serde_json::json!({}));
        let readme = listing
            .as_array()
            .unwrap()
            .iter()
            .find(|child| child["name"] == "readme.txt")
            .unwrap();
        assert!(readme["acl"]["entries"]["1002"].is_array(), "a file it reads keeps its ACL");
    }
}

#[cfg(test)]
mod relative_author_tests {
    use super::*;
    use crate::api::test_support::test_state_with_pool;
    use crate::common::inode::Permission;
    use crate::common::metadata::ROOT_INODE;

    fn as_user(uid: u32) -> crate::api::util::AuthUid {
        crate::api::util::AuthUid(uid)
    }

    fn acl(entries: &[(&str, &[Permission])]) -> Acl {
        let mut acl = Acl::default();
        for (who, permissions) in entries {
            acl.entries.insert(who.to_string(), permissions.to_vec());
        }
        acl
    }

    /// SR-12: 1001's `top/shared/report.html`, which 1002 may write, and
    /// 1001's `top/private/secret.txt`, which 1002 cannot see. Once 1002 has
    /// written the page, a reference in it resolves for 1001 only to what
    /// 1002 can read too; once 1001 writes it again, to what 1001 can.
    #[tokio::test]
    async fn a_reference_resolves_only_to_what_its_last_writer_can_read_too() {
        let (state, pool) = test_state_with_pool();
        let read = [Permission::Read, Permission::Execute];
        let write = [Permission::Read, Permission::Write, Permission::Execute];
        let dir = |parent: u64, name: &str, acl: Acl| {
            state
                .files.sources().native()
                .create_directory(parent, name, 1001, 1001, 0o750, acl)
                .unwrap()
                .id
        };
        let top = dir(ROOT_INODE, "top", acl(&[("1002", &read)]));
        let shared = dir(top, "shared", acl(&[("1002", &write)]));
        let private = dir(top, "private", Acl::default());
        let file = |parent: u64, name: &str, body: &[u8], acl: Acl| {
            let source = pool.join(format!("src-{name}"));
            std::fs::write(&source, body).unwrap();
            state
                .files.sources().native()
                .import_file(parent, name, &source, 1001, 1001, 0o640, acl)
                .unwrap()
        };
        let report = file(shared, "report.html", b"<img src=../private/secret.txt>", acl(&[("1002", &write)]));
        file(shared, "logo.png", b"png", acl(&[("1002", &read)]));
        file(private, "secret.txt", b"salary", Acl::default());
        let uuid = report.file_uuid.clone();

        let fetch = |path: &str| {
            get_file_relative_content(
                crate::api::file_access::FileAccess::for_owner(&state, 1001, &uuid).unwrap(),
                axum::http::HeaderMap::new(),
                Query(RelativeAssetQuery { path: path.to_string() }),
                State(state.clone()),
            )
        };
        let put = |uid: u32| {
            update_file_content(
                as_user(uid),
                axum::http::HeaderMap::new(),
                Path(uuid.clone()),
                State(state.clone()),
                axum::http::Request::new(axum::body::Body::from("<img src=../private/secret.txt>")),
            )
        };
        let status = |response: axum::response::Response| response.status();

        // Nobody recorded yet: the owner stands in, as before.
        assert_eq!(status(fetch("../private/secret.txt").await.into_response()), StatusCode::OK);

        assert_eq!(status(put(1002).await.into_response()), StatusCode::OK);
        assert_eq!(state.metadata.get_content_writer(report.id).unwrap(), Some(1002));
        assert_eq!(
            status(fetch("../private/secret.txt").await.into_response()),
            StatusCode::NOT_FOUND,
            "1002 wrote the page and cannot read the secret"
        );
        assert_eq!(status(fetch("logo.png").await.into_response()), StatusCode::OK);

        assert_eq!(status(put(1001).await.into_response()), StatusCode::OK);
        assert_eq!(status(fetch("../private/secret.txt").await.into_response()), StatusCode::OK);

        // An upload records who sent the bytes, not who the file goes to:
        // here 1002 into a folder that hands its files to 1001.
        state
            .metadata
            .update_inode(shared, &crate::common::metadata::InodeUpdate {
                acl: Some(Acl { inherit_owner: true, ..acl(&[("1002", &write)]) }),
                ..Default::default()
            })
            .unwrap();
        let source = pool.join("upload");
        std::fs::write(&source, b"<script></script>").unwrap();
        let ctx = crate::fsops::OpCtx::user(1002, crate::fsops::Source::Web);
        let plan = state.files.plan_create(&ctx, shared, "page.html", false).unwrap();
        let uploaded = state.files.commit_create(&ctx, &plan, crate::fsops::Origin::Spent(&source)).await.unwrap().inode;
        assert_eq!(uploaded.owner_uid, 1001);
        assert_eq!(state.metadata.get_content_writer(uploaded.id).unwrap(), Some(1002));
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SE-17: a page a visitor without an account uploaded is written by
    /// `NOBODY_UID`, and no reference in it resolves (shares.rs). The `*` of
    /// an ACL speaks for the app's users, not for nobody: a folder that is
    /// visible through `*` (its own Read, or one below it) must not let the
    /// page's `../..` reach a file outside the share that `*` can read.
    #[tokio::test]
    async fn a_page_written_by_nobody_resolves_nothing_through_a_wildcard() {
        use crate::fsops::policy::NOBODY_UID;
        let (state, pool) = test_state_with_pool();
        let everyone = [Permission::Read, Permission::Execute];
        let dir = |parent: u64, name: &str, owner: u32, acl: Acl| {
            state
                .files.sources().native()
                .create_directory(parent, name, owner, owner, 0o750, acl)
                .unwrap()
                .id
        };
        let alice = dir(ROOT_INODE, "alice", 10001, Acl::default());
        let drop_dir = dir(alice, "drop", 10001, acl(&[("*", &everyone)]));
        let private = dir(alice, "private", 10001, Acl::default());
        let team = dir(ROOT_INODE, "team", 12000, Acl::default());
        let file = |parent: u64, name: &str, owner: u32, acl: Acl| {
            let source = pool.join(format!("src-{name}"));
            std::fs::write(&source, b"body").unwrap();
            state
                .files.sources().native()
                .import_file(parent, name, &source, owner, owner, 0o644, acl)
                .unwrap()
        };
        file(private, "secret.txt", 10001, Acl::default());
        file(drop_dir, "logo.png", 10001, acl(&[("*", &[Permission::Read])]));
        file(team, "roster.csv", 12000, acl(&[("*", &[Permission::Read])]));
        let source = pool.join("upload");
        std::fs::write(&source, b"<img src=../../team/roster.csv>").unwrap();
        let visitor = crate::fsops::OpCtx::new(
            crate::fsops::Actor::ShareVisitor { creator: 10001, token: "t".to_string() },
            crate::fsops::Source::Share,
        );
        let plan = state.files.plan_create(&visitor, drop_dir, "page.html", false).unwrap();
        let page = state.files.commit_create(&visitor, &plan, crate::fsops::Origin::Spent(&source)).await.unwrap().inode;
        assert_eq!(state.metadata.get_content_writer(page.id).unwrap(), Some(NOBODY_UID));
        let uuid = page.file_uuid.clone();

        let fetch = |reader: u32, path: &str| {
            get_file_relative_content(
                crate::api::file_access::FileAccess::for_owner(&state, reader, &uuid).unwrap(),
                axum::http::HeaderMap::new(),
                Query(RelativeAssetQuery { path: path.to_string() }),
                State(state.clone()),
            )
        };
        for path in ["../../team/roster.csv", "../private/secret.txt", "logo.png", "../.."] {
            assert_eq!(
                fetch(10001, path).await.into_response().status(),
                StatusCode::NOT_FOUND,
                "{path} must not resolve for a page nobody wrote"
            );
        }
        // The same page written by an account does resolve what both can read.
        state.metadata.note_content_writer(page.id, 10001).unwrap();
        assert_eq!(fetch(10001, "logo.png").await.into_response().status(), StatusCode::OK);
        assert_eq!(fetch(10001, "../../team/roster.csv").await.into_response().status(), StatusCode::OK);

        // `nobody` is not a reader of `*` anywhere, ghost traversal included.
        let team_dir = state.metadata.get_inode(team).unwrap().unwrap();
        let roster = state.metadata.lookup(team, "roster.csv").unwrap().unwrap();
        let roster = state.metadata.get_inode(roster).unwrap().unwrap();
        for inode in [&team_dir, &roster, &state.metadata.get_inode(ROOT_INODE).unwrap().unwrap()] {
            assert!(!check_visible(&state, inode, NOBODY_UID), "ino {}", inode.id);
            assert!(check_visible(&state, inode, 10002) || inode.id == team, "ino {}", inode.id);
        }
        let _ = std::fs::remove_dir_all(&pool);
    }
}

#[cfg(test)]
mod put_body_tests {
    use super::*;
    use crate::common::inode::{Acl, Permission};
    use crate::common::metadata::ROOT_INODE;
    use std::sync::atomic::{AtomicBool, Ordering};

    fn as_user(uid: u32) -> crate::api::util::AuthUid {
        crate::api::util::AuthUid(uid)
    }

    /// A body that records whether anything read it.
    fn watched(read: &Arc<AtomicBool>, bytes: &'static [u8]) -> axum::extract::Request {
        let read = read.clone();
        let body = axum::body::Body::from_stream(futures::stream::once(async move {
            read.store(true, Ordering::SeqCst);
            Ok::<_, std::io::Error>(axum::body::Bytes::from_static(bytes))
        }));
        axum::http::Request::put("/").body(body).unwrap()
    }

    /// SR-88: PUT files/:uuid answers a missing, unseen or unwritable file
    /// and a body declared past the cap before it reads the body; one that
    /// passes is staged and replaces the file in place, as raw bytes or as
    /// the JSON form.
    #[tokio::test]
    async fn a_put_is_refused_before_its_body_is_read() {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let source = pool.join("upload");
        std::fs::write(&source, b"old").unwrap();
        let import = |name: &str, acl: Acl| {
            state
                .files.sources().native()
                .import_file(ROOT_INODE, name, &source, 1001, 1001, 0o644, acl)
                .unwrap()
        };
        let private = import("private.txt", Acl::default());
        let readable = import(
            "readable.txt",
            Acl {
                entries: [("1002".to_string(), vec![Permission::Read])].into(),
                ..Acl::default()
            },
        );
        let put = |uid: u32, uuid: String, headers: Option<(&'static str, String)>, bytes: &'static [u8]| {
            let state = state.clone();
            async move {
                let read = Arc::new(AtomicBool::new(false));
                let mut header_map = axum::http::HeaderMap::new();
                if let Some((name, value)) = headers {
                    header_map.insert(name, value.parse().unwrap());
                }
                let status = update_file_content(as_user(uid), header_map, Path(uuid), State(state), watched(&read, bytes))
                    .await
                    .into_response()
                    .status();
                (status, read.load(Ordering::SeqCst))
            }
        };
        let uuid = |inode: &Arc<Inode>| inode.file_uuid.clone();

        assert_eq!(put(1002, "no-such-uuid".into(), None, b"x").await, (StatusCode::NOT_FOUND, false));
        assert_eq!(put(1002, uuid(&private), None, b"x").await, (StatusCode::NOT_FOUND, false));
        assert_eq!(put(1002, uuid(&readable), None, b"x").await, (StatusCode::FORBIDDEN, false));
        let too_large = (super::super::BODY_LIMIT_FILE as u64 + 1).to_string();
        assert_eq!(
            put(1001, uuid(&private), Some(("content-length", too_large)), b"x").await,
            (StatusCode::PAYLOAD_TOO_LARGE, false)
        );
        assert_eq!(std::fs::read(pool.join(uuid(&private))).unwrap(), b"old");

        // The owner: raw bytes, then the JSON form, then a broken one.
        assert_eq!(put(1001, uuid(&private), None, b"raw bytes").await, (StatusCode::OK, true));
        assert_eq!(std::fs::read(pool.join(uuid(&private))).unwrap(), b"raw bytes");
        let json = Some(("content-type", "application/json".to_string()));
        assert_eq!(
            put(1001, uuid(&private), json.clone(), br#"{"content":"from json"}"#).await,
            (StatusCode::OK, true)
        );
        assert_eq!(std::fs::read(pool.join(uuid(&private))).unwrap(), b"from json");
        assert_eq!(put(1001, uuid(&private), json, b"{not json").await, (StatusCode::BAD_REQUEST, true));
        assert_eq!(std::fs::read(pool.join(uuid(&private))).unwrap(), b"from json");
        assert_eq!(state.metadata.get_inode_by_uuid(&uuid(&private)).unwrap().unwrap().id, private.id);
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SD-9: the JSON form is held to the size the editor opens for (it was
    /// the 1 GiB of a raw body, parsed into a String); the raw form keeps its
    /// larger cap, and both are checked while the body is read, not only by
    /// the declared length.
    #[tokio::test]
    async fn a_json_save_is_held_to_the_editors_size() {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let source = pool.join("upload");
        std::fs::write(&source, b"old").unwrap();
        let file = state
            .files.sources().native()
            .import_file(ROOT_INODE, "doc.txt", &source, 1001, 1001, 0o644, Acl::default())
            .unwrap();
        let uuid = file.file_uuid.clone();
        let limit = crate::api::editor_collab::collab_save_body_limit();
        assert!(limit < super::super::BODY_LIMIT_FILE as u64);

        let put = |json: bool, declared: Option<u64>, body: Vec<u8>| {
            let (state, uuid) = (state.clone(), uuid.clone());
            async move {
                let mut headers = axum::http::HeaderMap::new();
                if json {
                    headers.insert("content-type", "application/json".parse().unwrap());
                }
                if let Some(declared) = declared {
                    headers.insert("content-length", declared.to_string().parse().unwrap());
                }
                let request = axum::http::Request::put("/").body(axum::body::Body::from(body)).unwrap();
                update_file_content(as_user(1001), headers, Path(uuid), State(state), request).await.into_response().status()
            }
        };
        // Declared past the JSON limit: refused. The raw form takes the same.
        assert_eq!(put(true, Some(limit + 1), b"{}".to_vec()).await, StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(put(false, Some(limit + 1), b"raw".to_vec()).await, StatusCode::OK);
        // Not declared: refused while it is written.
        let mut body = br#"{"content":""#.to_vec();
        body.resize(limit as usize + 1, b'x');
        assert_eq!(put(true, None, body).await, StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(std::fs::read(pool.join(&uuid)).unwrap(), b"raw", "a refused save changes nothing");
        // Up to the limit it is parsed and saved.
        let mut body = br#"{"content":""#.to_vec();
        body.resize(limit as usize - 2, b'x');
        body.extend_from_slice(b"\"}");
        assert_eq!(put(true, None, body).await, StatusCode::OK);
        assert_eq!(std::fs::read(pool.join(&uuid)).unwrap().len(), limit as usize - 14);
        let _ = std::fs::remove_dir_all(&pool);
    }
}

#[cfg(test)]
mod archive_extract_tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    fn zip_with(entries: &[(&str, &[u8])]) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("rag-extract-{}.zip", uuid::Uuid::new_v4()));
        let mut writer = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
        for (name, data) in entries {
            writer.start_file(*name, SimpleFileOptions::default()).unwrap();
            writer.write_all(data).unwrap();
        }
        writer.finish().unwrap();
        path
    }

    struct Extracted {
        head: Result<(), String>,
        body: Vec<u8>,
        broken: Option<String>,
    }

    /// Run the extraction the way the handler does - on its own thread, the
    /// reader on this one.
    fn extract(path: &std::path::Path, entry: &str, limit: u64) -> Extracted {
        let (head_tx, head_rx) = tokio::sync::oneshot::channel();
        let (outlet, mut chunk_rx) =
            crate::common::heavy_read::outlet(ARCHIVE_STREAM_CHUNKS_IN_FLIGHT, std::time::Duration::from_secs(30));
        let (path, entry) = (path.to_path_buf(), entry.to_string());
        let worker = std::thread::spawn(move || {
            let mut sink = ArchiveEntrySink { head: Some(head_tx), chunks: outlet, limit };
            let result = extract_archive_entry(&path, "a.zip", &entry, &mut sink);
            sink.finish(result);
        });
        let head = head_rx.blocking_recv().unwrap();
        let (mut body, mut broken) = (Vec::new(), None);
        while let Some(chunk) = futures::executor::block_on(futures::StreamExt::next(&mut chunk_rx)) {
            match chunk {
                Ok(bytes) => body.extend_from_slice(&bytes),
                Err(error) => broken = Some(error.to_string()),
            }
        }
        worker.join().unwrap();
        Extracted { head, body, broken }
    }

    /// security-review-2026-10-07.md SC-2: an entry goes out in chunks, and
    /// the refusals that can be known first are statuses.
    #[test]
    fn an_entry_streams_out_and_what_does_not_fit_is_refused_first() {
        let big: Vec<u8> = (0..300 * 1024).map(|i| (i % 251) as u8).collect();
        let path = zip_with(&[("big.bin", &big), ("small.txt", b"hello")]);

        let whole = extract(&path, "big.bin", 1024 * 1024);
        assert_eq!(whole.head, Ok(()));
        assert!(whole.broken.is_none());
        assert_eq!(whole.body, big);

        let refused = extract(&path, "big.bin", 100 * 1024);
        assert_eq!(refused.head, Err(ARCHIVE_ENTRY_TOO_LARGE.to_string()));
        assert!(refused.body.is_empty());

        let missing = extract(&path, "nope.txt", 1024);
        assert!(missing.head.unwrap_err().starts_with("FILE_NOT_FOUND:"));

        let empty = zip_with(&[("empty.txt", b"")]);
        let nothing = extract(&empty, "empty.txt", 1024);
        assert_eq!(nothing.head, Ok(()));
        assert!(nothing.body.is_empty() && nothing.broken.is_none());
        let _ = std::fs::remove_file(path);
        let _ = std::fs::remove_file(empty);
    }

    /// An entry larger than it says is cut at the limit, and the stream is
    /// broken rather than ended, so the client does not take a short file
    /// for the whole one.
    #[test]
    fn an_entry_larger_than_declared_breaks_the_stream_at_the_limit() {
        let (head_tx, head_rx) = tokio::sync::oneshot::channel();
        let (outlet, mut chunk_rx) = crate::common::heavy_read::outlet(64, std::time::Duration::from_secs(30));
        let limit = 100 * 1024;
        let mut sink = ArchiveEntrySink { head: Some(head_tx), chunks: outlet, limit };
        let data = vec![7u8; 300 * 1024];
        let result = sink.send(std::io::Cursor::new(data), Some(10));
        assert_eq!(result, Err(ARCHIVE_ENTRY_TOO_LARGE.to_string()));
        sink.finish(result);
        assert_eq!(head_rx.blocking_recv().unwrap(), Ok(()));
        let (mut sent, mut broken) = (0usize, false);
        while let Some(chunk) = futures::executor::block_on(futures::StreamExt::next(&mut chunk_rx)) {
            match chunk {
                Ok(bytes) => sent += bytes.len(),
                Err(_) => broken = true,
            }
        }
        assert!(broken);
        assert!(sent as u64 <= limit, "{sent}");
    }

    /// A client that goes away stops the reading.
    #[test]
    fn a_client_that_goes_away_stops_the_reader() {
        let (head_tx, head_rx) = tokio::sync::oneshot::channel();
        let (outlet, chunk_rx) = crate::common::heavy_read::outlet(1, std::time::Duration::from_secs(30));
        drop(chunk_rx);
        let mut sink = ArchiveEntrySink { head: Some(head_tx), chunks: outlet, limit: u64::MAX };
        let endless = std::io::repeat(1);
        assert_eq!(sink.send(endless, None), Ok(()));
        assert_eq!(head_rx.blocking_recv().unwrap(), Ok(()));
    }

    /// SD-6: a client that holds the connection and reads nothing frees the
    /// thread (and so the heavy-read slot) after the stall limit, and the
    /// body is broken rather than ended.
    #[test]
    fn a_client_that_reads_nothing_does_not_hold_the_reader_for_ever() {
        let (head_tx, head_rx) = tokio::sync::oneshot::channel();
        let (outlet, mut chunk_rx) = crate::common::heavy_read::outlet(1, std::time::Duration::from_millis(100));
        let mut sink = ArchiveEntrySink { head: Some(head_tx), chunks: outlet, limit: u64::MAX };
        let started = std::time::Instant::now();
        assert_eq!(sink.send(std::io::repeat(1), None), Ok(()));
        assert!(started.elapsed() < std::time::Duration::from_secs(10));
        assert_eq!(head_rx.blocking_recv().unwrap(), Ok(()));
        drop(sink);
        let mut broken = false;
        while let Some(chunk) = futures::executor::block_on(futures::StreamExt::next(&mut chunk_rx)) {
            broken |= chunk.is_err();
        }
        assert!(broken);
    }
}

#[cfg(test)]
mod link_status_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::Permission;
    use crate::common::metadata::{PublishedPage, Share, ROOT_INODE};

    fn as_user(uid: u32) -> crate::api::util::AuthUid {
        crate::api::util::AuthUid(uid)
    }

    async fn status(state: &Arc<super::super::ApiState>, uid: u32, ino: u64) -> serde_json::Value {
        let response = get_link_status(as_user(uid), Path(ino), State(state.clone())).await.into_response();
        assert_eq!(response.status(), StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        serde_json::from_slice(&body).unwrap()
    }

    /// 1000 owns /team and /team/docs/plan.txt, and has a link and a page on
    /// /team. 2000 may read only the file (so sees /team and /team/docs as
    /// folders on the way to it), 3000 may read /team, and 4000 made a link
    /// of their own on the file.
    fn seed(state: &Arc<super::super::ApiState>) {
        let mut team = make_inode(2, ROOT_INODE, "team", FileKind::Directory, 1000);
        team.acl.entries.insert("3000".into(), vec![Permission::Read]);
        let docs = make_inode(3, 2, "docs", FileKind::Directory, 1000);
        let mut plan = make_inode(4, 3, "plan.txt", FileKind::File, 1000);
        plan.acl.entries.insert("2000".into(), vec![Permission::Read]);
        plan.acl.entries.insert("3000".into(), vec![Permission::Read]);
        plan.acl.entries.insert("4000".into(), vec![Permission::Read]);
        for (inode, parent) in [(team, ROOT_INODE), (docs, 2), (plan, 3)] {
            let (id, name) = (inode.id, inode.name.clone());
            state.metadata.save_inode(Arc::new(inode)).unwrap();
            state.metadata.link_child(parent, &name, id).unwrap();
        }
        let share = |token: &str, ino: u64, by: u32| Share {
            token: token.into(),
            target: crate::common::metadata::ShareTarget::Tree(ino),
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: by,
            allow_write: false,
            allow_photo_mode: false,
        };
        state.system.create_share(share("team-link", 2, 1000)).unwrap();
        state.system.create_share(share("mine-on-file", 4, 4000)).unwrap();
        state.system.upsert_page(PublishedPage {
                slug: "team-page".into(),
                inode_id: 2,
                is_dir: true,
                owner_uid: 1000,
                password_hash: None,
                expires_at: None,
            })
            .unwrap();
    }

    #[tokio::test]
    async fn a_link_on_a_folder_the_caller_cannot_read_is_not_told_of() {
        let state = test_state();
        seed(&state);
        // The owner sees everything of theirs.
        let owner = status(&state, 1000, 4).await;
        assert_eq!(owner["inherited_shared"], true);
        assert_eq!(owner["inherited_published"], true);
        assert_eq!(owner["direct_shared"], true, "4000's link on the file is a link on the file");
        // 2000 reads the file, and /team only as a way to it: nothing of
        // /team's link or page, nor 4000's link on the file.
        let reader = status(&state, 2000, 4).await;
        assert_eq!(reader["inherited_shared"], false);
        assert_eq!(reader["inherited_published"], false);
        // 3000 reads /team: its link and page are told of.
        let team_reader = status(&state, 3000, 4).await;
        assert_eq!(team_reader["inherited_shared"], true);
        assert_eq!(team_reader["inherited_published"], true);
        // 4000's own link on the file is theirs to know of, and /team's is not.
        let maker = status(&state, 4000, 4).await;
        assert_eq!(maker["direct_shared"], true);
        assert_eq!(maker["inherited_shared"], false);
    }
}

/// SE-54: the folder trees a move leaves are as deep as the paths that were
/// allowed, and what walks them must not take a call per level.
#[cfg(test)]
mod deep_tree_tests {
    use super::*;
    use crate::api::test_support::{folder_chain, make_inode, test_state_with_pool};
    use crate::common::metadata::ROOT_INODE;

    /// Deep enough that a call per level does not fit the 2 MiB of a test
    /// thread (or of a tokio worker).
    const DEEP: usize = 6000;

    fn as_root() -> crate::api::util::AuthUid {
        crate::api::util::AuthUid(0)
    }

    fn put_file(state: &Arc<super::super::ApiState>, id: u64, parent: u64, name: &str, size: u64) {
        let mut file = make_inode(id, parent, name, FileKind::File, 0);
        file.size = size;
        state.metadata.save_inode(Arc::new(file)).unwrap();
        state.metadata.link_child(parent, name, id).unwrap();
    }

    /// How many folders deep the chain of `name` under `parent` goes.
    fn depth_of(state: &Arc<super::super::ApiState>, parent: u64, name: &str) -> usize {
        let mut depth = 0;
        let mut cursor = parent;
        while let Some(next) = state.metadata.lookup(cursor, name).unwrap() {
            depth += 1;
            cursor = next;
        }
        depth
    }

    #[tokio::test]
    async fn a_very_deep_folder_is_deleted_whole() {
        let (state, pool) = test_state_with_pool();
        let chain = folder_chain(&state, ROOT_INODE, "a", DEEP);
        let deepest = *chain.last().unwrap();
        put_file(&state, 9_000_000, deepest, "f.txt", 3);

        state.files.remove_name(&crate::fsops::OpCtx::user(0, crate::fsops::Source::Web), ROOT_INODE, "a", chain[0]).unwrap();

        assert_eq!(state.metadata.lookup(ROOT_INODE, "a").unwrap(), None);
        assert!(state.metadata.get_inode(deepest).unwrap().is_none());
        assert!(state.metadata.get_inode(9_000_000).unwrap().is_none());
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// The folders are taken out deepest first, as the call per level did,
    /// and a file's name goes before its folder's.
    #[tokio::test]
    async fn a_folder_is_deleted_deepest_first() {
        let (state, pool) = test_state_with_pool();
        let top = folder_chain(&state, ROOT_INODE, "t", 1)[0];
        let inner = folder_chain(&state, top, "i", 1)[0];
        put_file(&state, 9_000_001, inner, "x.txt", 1);
        put_file(&state, 9_000_002, top, "y.txt", 1);
        let mut events = state.event_tx.subscribe();

        state.files.remove_name(&crate::fsops::OpCtx::user(0, crate::fsops::Source::Web), ROOT_INODE, "t", top).unwrap();

        let mut order = Vec::new();
        while let Ok(event) = events.try_recv() {
            if let crate::common::event::FsEvent::FileDeleted { name, .. } = event {
                order.push(name);
            }
        }
        assert_eq!(order, vec!["x.txt".to_string(), "y.txt".to_string()]);
        assert!(state.metadata.get_inode(top).unwrap().is_none());
        assert!(state.metadata.get_inode(inner).unwrap().is_none());
        let _ = std::fs::remove_dir_all(&pool);
    }

    #[tokio::test]
    async fn a_batch_copy_copies_a_deep_folder_whole() {
        let (state, pool) = test_state_with_pool();
        // "/a copy" and 1,199 more "/a" is 2,405 bytes: inside the limit. (Each
        // folder's copy asks whether it lands in its own source, one step per
        // level above it: a deeper tree makes this test slow.)
        let chain = folder_chain(&state, ROOT_INODE, "a", 1200);
        put_file(&state, 9_000_003, *chain.last().unwrap(), "f.txt", 3);

        let response = batch_copy_files(
            as_root(),
            State(state.clone()),
            Json(BatchCopyRequest { inos: vec![chain[0]], destination_parent_ino: ROOT_INODE }),
        )
        .await
        .into_response();

        assert_eq!(response.status(), StatusCode::OK);
        let copy = state.metadata.lookup(ROOT_INODE, "a copy").unwrap().expect("the copy");
        assert_ne!(copy, chain[0]);
        assert_eq!(depth_of(&state, copy, "a") + 1, 1200);
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// The copy of a tree is measured before anything is made: a copy that
    /// would put a folder past the limit makes nothing at all.
    #[tokio::test]
    async fn a_batch_copy_that_would_pass_the_path_limit_makes_nothing() {
        let (state, pool) = test_state_with_pool();
        let source = folder_chain(&state, ROOT_INODE, "a", 2000);
        let bottom = *folder_chain(&state, ROOT_INODE, "b", 1000).last().unwrap();

        let response = batch_copy_files(
            as_root(),
            State(state.clone()),
            Json(BatchCopyRequest { inos: vec![source[0]], destination_parent_ino: bottom }),
        )
        .await
        .into_response();

        assert_eq!(response.status(), StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let body: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(body["copied_count"], 0);
        assert_eq!(body["skipped"], serde_json::json!([source[0]]));
        assert!(state.metadata.readdir(bottom).unwrap().is_empty(), "not even the top folder");
        let _ = std::fs::remove_dir_all(&pool);
    }

    #[tokio::test]
    async fn a_batch_move_that_would_pass_the_path_limit_moves_nothing() {
        let (state, pool) = test_state_with_pool();
        let tall = folder_chain(&state, ROOT_INODE, "a", 2000);
        let bottom = *folder_chain(&state, ROOT_INODE, "b", 1000).last().unwrap();
        let small = folder_chain(&state, ROOT_INODE, "s", 1)[0];

        let moved = |inos: Vec<u64>| {
            let state = state.clone();
            async move {
                let response = batch_move_files(
                    as_root(),
                    State(state),
                    Json(BatchMoveRequest { inos, destination_parent_ino: bottom }),
                )
                .await
                .into_response();
                let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
                serde_json::from_slice::<serde_json::Value>(&body).unwrap()["moved_count"].as_u64()
            }
        };
        assert_eq!(moved(vec![tall[0]]).await, Some(0));
        assert_eq!(state.metadata.lookup(ROOT_INODE, "a").unwrap(), Some(tall[0]));
        assert!(state.metadata.readdir(bottom).unwrap().is_empty());
        // A folder that fits still moves.
        assert_eq!(moved(vec![small]).await, Some(1));
        assert_eq!(state.metadata.lookup(bottom, "s").unwrap(), Some(small));
        let _ = std::fs::remove_dir_all(&pool);
    }

    #[tokio::test]
    async fn a_rename_that_would_pass_the_path_limit_is_refused() {
        let (state, pool) = test_state_with_pool();
        // "/a" and 1,999 more "/a": 4,000 bytes.
        let first = folder_chain(&state, ROOT_INODE, "a", 2000)[0];

        let rename = |new_name: &str| {
            let state = state.clone();
            let new_name = new_name.to_string();
            async move {
                rename_file(as_root(), Path(first), State(state), Json(RenameFileRequest { new_name }))
                    .await
                    .into_response()
                    .status()
            }
        };
        assert_eq!(rename(&"x".repeat(200)).await, StatusCode::BAD_REQUEST);
        assert_eq!(state.metadata.lookup(ROOT_INODE, "a").unwrap(), Some(first));
        assert_eq!(rename("bb").await, StatusCode::OK, "4,001 bytes");
        assert_eq!(state.metadata.lookup(ROOT_INODE, "bb").unwrap(), Some(first));
        let _ = std::fs::remove_dir_all(&pool);
    }

    #[test]
    fn a_very_deep_folder_is_walked_for_a_zip() {
        let (state, pool) = test_state_with_pool();
        let chain = folder_chain(&state, ROOT_INODE, "a", DEEP);
        put_file(&state, 9_000_004, *chain.last().unwrap(), "f.txt", 3);
        let mut walked = crate::services::zip::ZipCollection { entries: Vec::new(), bytes: 0, max_files: 10, max_bytes: 100 };

        crate::services::zip::walk_directory(&state, ROOT_INODE, "top", 0, &mut walked).unwrap();

        assert_eq!(walked.entries.len(), 1);
        assert!(walked.entries[0].0.ends_with("/a/f.txt"), "{}", walked.entries[0].0);
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// The walk's order is the order of the entries, a folder's whole tree
    /// where the folder is listed.
    #[test]
    fn a_zip_walk_keeps_the_order_of_the_entries() {
        let (state, pool) = test_state_with_pool();
        let z = folder_chain(&state, ROOT_INODE, "z", 1)[0];
        let two = folder_chain(&state, z, "2", 1)[0];
        put_file(&state, 9_000_005, z, "1.jpg", 1);
        put_file(&state, 9_000_006, two, "x.jpg", 1);
        put_file(&state, 9_000_007, z, "3.jpg", 1);
        let mut walked = crate::services::zip::ZipCollection { entries: Vec::new(), bytes: 0, max_files: 10, max_bytes: 100 };

        crate::services::zip::walk_directory(&state, z, "z", 0, &mut walked).unwrap();

        let paths: Vec<&str> = walked.entries.iter().map(|(path, _)| path.as_str()).collect();
        assert_eq!(paths, ["z/1.jpg", "z/2/x.jpg", "z/3.jpg"]);
        let _ = std::fs::remove_dir_all(&pool);
    }
}

#[cfg(test)]
mod rom_detection_tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    fn write_zip(entries: &[(&str, &[u8])]) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!(
            "rag-rom-detect-{}-{}.zip",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let file = std::fs::File::create(&path).unwrap();
        let mut zip = zip::ZipWriter::new(file);
        for (name, bytes) in entries {
            zip.start_file(*name, SimpleFileOptions::default()).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
        path
    }

    #[test]
    fn does_not_guess_mame_from_plain_zip_names() {
        let path = write_zip(&[("pacman.6e", &[1, 2, 3])]);
        let detection = detect_rom_from_zip_path(&path).unwrap();
        let _ = std::fs::remove_file(&path);

        assert!(!detection.is_mame_rom, "{}", detection.reason);
        assert_eq!(detection.system.as_deref(), None);
    }

    #[test]
    fn detects_single_standard_rom_inside_zip() {
        let path = write_zip(&[("game.gba", &[1, 2, 3])]);
        let detection = detect_rom_from_zip_path(&path).unwrap();
        let _ = std::fs::remove_file(&path);

        assert!(!detection.is_mame_rom);
        assert_eq!(detection.system.as_deref(), Some("mgba"));
    }

    /// A ZIP with one ZipCrypto entry next to a plain one.
    fn zip_with_encrypted_entry(encrypted_name: &str) -> Vec<u8> {
        use zip::unstable::write::FileOptionsExt;
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        zip.start_file("readme.txt", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"plain").unwrap();
        let locked = SimpleFileOptions::default()
            .with_deprecated_encryption(b"secret")
            .unwrap();
        zip.start_file(encrypted_name, locked).unwrap();
        zip.write_all(b"locked content").unwrap();
        zip.finish().unwrap().into_inner()
    }

    #[test]
    fn an_encrypted_entry_is_listed_and_marked() {
        let bytes = zip_with_encrypted_entry("secret.txt");
        let mut listing = crate::common::archive::ArchiveListing::default();
        crate::common::archive::list_zip_entries(std::io::Cursor::new(bytes), &mut listing).unwrap();
        let entries = listing.entries;
        let summary: Vec<(&str, u64, bool)> = entries
            .iter()
            .map(|e| (e.name.as_str(), e.size, e.encrypted))
            .collect();
        assert_eq!(
            summary,
            vec![("readme.txt", 5, false), ("secret.txt", 14, true)]
        );
        // Only the encrypted entry carries the flag on the wire.
        let json = serde_json::to_value(&entries).unwrap();
        assert!(json[0].get("encrypted").is_none());
        assert_eq!(json[1]["encrypted"], true);
    }

    #[test]
    fn extracting_an_encrypted_entry_reports_the_password() {
        // The extract handler maps exactly this error to 422.
        let bytes = zip_with_encrypted_entry("secret.txt");
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
        match archive.by_name("secret.txt") {
            Err(zip::result::ZipError::UnsupportedArchive(reason)) => {
                assert_eq!(reason, zip::result::ZipError::PASSWORD_REQUIRED)
            }
            Err(other) => panic!("unexpected error: {other}"),
            Ok(_) => panic!("an encrypted entry opened without a password"),
        };
    }

    /// SD-8: the endpoint goes through the heavy-read gate and still answers.
    #[tokio::test]
    async fn the_endpoint_reads_the_zip_inside_a_heavy_read_slot() {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let source = pool.join("upload");
        let zipped = write_zip(&[("game.gba", b"rom")]);
        std::fs::copy(&zipped, &source).unwrap();
        let _ = std::fs::remove_file(&zipped);
        let inode = state
            .files.sources().native()
            .import_file(
                crate::common::metadata::ROOT_INODE,
                "game.zip",
                &source,
                1000,
                1000,
                0o644,
                crate::common::inode::Acl::default())
            .unwrap();
        let access = crate::api::file_access::FileAccess::for_owner(&state, 1000, &inode.file_uuid).unwrap();
        let response = detect_rom_type(access, State(state))
            .await
            .into_response();
        assert_eq!(response.status(), StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), 1 << 20).await.unwrap();
        let detection: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(detection["system"], "mgba");
        let _ = std::fs::remove_dir_all(&pool);
    }

    #[test]
    fn an_encrypted_rom_is_not_offered_to_the_emulator() {
        let path = std::env::temp_dir().join(format!(
            "rag-rom-detect-locked-{}-{}.zip",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        std::fs::write(&path, zip_with_encrypted_entry("game.gba")).unwrap();
        let detection = detect_rom_from_zip_path(&path);
        let _ = std::fs::remove_file(&path);

        let detection = detection.unwrap();
        assert_eq!(detection.system.as_deref(), None, "{}", detection.reason);
    }
}
