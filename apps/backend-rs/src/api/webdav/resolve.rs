//! A request's path: its segments under `/dav`, and the inode, the parent
//! and name, or the parent of a new name it leads to as the caller sees it.

use super::*;

pub(super) fn dav_segments_from_uri(path: &str) -> Result<Vec<String>, DavError> {
    let Some(rest) = path.strip_prefix("/dav") else {
        return Err(DavError::new(
            StatusCode::NOT_FOUND,
            "WebDAV path not found",
        ));
    };
    normalize_dav_path(rest)
}

pub(super) fn normalize_dav_path(path: &str) -> Result<Vec<String>, DavError> {
    let trimmed = path.trim_start_matches('/');
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }

    let mut segments = Vec::new();
    for raw_segment in trimmed.split('/') {
        if raw_segment.is_empty() {
            continue;
        }
        let segment = percent_decode(raw_segment)?;
        if segment == "." || segment == ".." || segment.contains('/') || segment.contains('\0') {
            return Err(DavError::new(
                StatusCode::BAD_REQUEST,
                "Invalid WebDAV path segment",
            ));
        }
        segments.push(segment);
    }
    Ok(segments)
}

/// A path segment's text: a broken `%XX` or bytes that are not UTF-8 are
/// a 400.
fn percent_decode(input: &str) -> Result<String, DavError> {
    crate::common::encoding::percent_decode(input)
        .ok_or_else(|| DavError::new(StatusCode::BAD_REQUEST, "Invalid percent encoding in the path"))
}

pub(super) fn resolve_existing(
    state: &Arc<crate::api::ApiState>,
    segments: &[String],
    uid: u32,
) -> Result<Arc<Inode>, DavError> {
    let mut current = state
        .metadata
        .get_inode(crate::common::metadata::ROOT_INODE)
        .map_err(|e| DavError::internal(e.to_string()))?
        .ok_or_else(|| DavError::new(StatusCode::NOT_FOUND, "Root directory not found"))?;

    if !check_visible(state, &current, uid) {
        return Err(DavError::new(StatusCode::NOT_FOUND, "Path not found"));
    }

    for segment in segments {
        if current.kind != FileKind::Directory {
            return Err(DavError::new(StatusCode::NOT_FOUND, "Path not found"));
        }
        let child_ino = state
            .metadata
            .lookup(current.id, segment)
            .map_err(|e| DavError::internal(e.to_string()))?
            .ok_or_else(|| DavError::new(StatusCode::NOT_FOUND, "Path not found"))?;
        current = state
            .metadata
            .get_inode(child_ino)
            .map_err(|e| DavError::internal(e.to_string()))?
            .ok_or_else(|| DavError::new(StatusCode::NOT_FOUND, "Path not found"))?;
        if !check_visible(state, &current, uid) {
            return Err(DavError::new(StatusCode::NOT_FOUND, "Path not found"));
        }
    }

    Ok(current)
}

/// The entry a request names, with the directory the name is in: an inode
/// with hard links has a name in each of several directories, and
/// `parent_id` / `name` hold only the first. A DELETE or MOVE of another
/// name checked and removed that first name instead (another user's,
/// perhaps), not the one asked for (security-review-2026-10-06.md SR-59).
/// `segments` is not empty (the root has no parent).
pub(super) fn resolve_with_parent(
    state: &Arc<crate::api::ApiState>,
    segments: &[String],
    uid: u32,
) -> Result<(Arc<Inode>, Arc<Inode>), DavError> {
    let Some((name, parent_segments)) = segments.split_last() else {
        return Err(DavError::new(StatusCode::METHOD_NOT_ALLOWED, "Cannot modify WebDAV root"));
    };
    let parent = resolve_existing(state, parent_segments, uid)?;
    if parent.kind != FileKind::Directory {
        return Err(DavError::new(StatusCode::NOT_FOUND, "Path not found"));
    }
    let not_found = || DavError::new(StatusCode::NOT_FOUND, "Path not found");
    let ino = state
        .metadata
        .lookup(parent.id, name)
        .map_err(|e| DavError::internal(e.to_string()))?
        .ok_or_else(not_found)?;
    let target = state
        .metadata
        .get_inode(ino)
        .map_err(|e| DavError::internal(e.to_string()))?
        .ok_or_else(not_found)?;
    if !check_visible(state, &target, uid) {
        return Err(not_found());
    }
    Ok((parent, target))
}

pub(super) fn resolve_parent(
    state: &Arc<crate::api::ApiState>,
    segments: &[String],
    uid: u32,
) -> Result<(Arc<Inode>, String), DavError> {
    let Some(name) = segments.last().cloned() else {
        return Err(DavError::new(
            StatusCode::METHOD_NOT_ALLOWED,
            "Cannot modify WebDAV root",
        ));
    };
    // Only the names WebDAV creates come through here (PUT of a new file,
    // MKCOL, the COPY / MOVE destination), and they follow the rule every
    // other entrance does (names.rs). `normalize_dav_path` alone let in
    // backslashes, control characters and names FUSE cannot list (PA-48).
    crate::common::names::validate_component_name(&name)
        .map_err(|message| DavError::new(StatusCode::BAD_REQUEST, message))?;
    let parent = resolve_existing(state, &segments[..segments.len() - 1], uid)?;
    if parent.kind != FileKind::Directory {
        return Err(DavError::new(
            StatusCode::CONFLICT,
            "Parent is not a directory",
        ));
    }
    Ok((parent, name))
}
