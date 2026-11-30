//! A hit's file as it is now: whether the caller may see it, whether the
//! index is of its current bytes, and its current name and path (cached).

use super::*;

pub fn new_projection_cache() -> ProjectionCache {
    Arc::new(Mutex::new(HashMap::new()))
}

pub(super) fn resolve_current_projection_cached(
    state: &AppContext,
    uid: u32,
    file_uuid: &str,
    cache: &ProjectionCache,
) -> Option<(String, String)> {
    if let Some(cached) = cache
        .lock()
        .ok()
        .and_then(|guard| guard.get(file_uuid).cloned())
    {
        return cached;
    }
    let resolved = resolve_current_projection(state, uid, file_uuid);
    if let Ok(mut guard) = cache.lock() {
        guard.insert(file_uuid.to_string(), resolved.clone());
    }
    resolved
}

/// A point is the text of the file its payload names only if its id is the one
/// the index worker derives from that uuid, the unit's position and its type.
/// A payload that was made to name another file (a unit's own metadata
/// overriding `uuid`, or a point written by anything else) fails this, and is
/// dropped before it is resolved against the live tree: the visibility and
/// freshness checks would otherwise be made for the named file, not for the
/// file the text came from (security-review-fixes-2026-10-12.md SE-16).
pub(super) fn point_id_matches_payload(point: &Value, file_uuid: &str) -> bool {
    let Some(payload) = point.get("payload") else {
        return false;
    };
    let (Some(id), Some(index), Some(unit_type)) = (
        point.get("id").and_then(Value::as_str),
        payload.get("unit_index").and_then(Value::as_i64),
        payload.get("unit_type").and_then(Value::as_str),
    ) else {
        return false;
    };
    id == crate::common::qdrant::rag_point_id(file_uuid, index, unit_type)
}

fn resolve_current_projection(
    state: &AppContext,
    uid: u32,
    file_uuid: &str,
) -> Option<(String, String)> {
    let inode = state.metadata.get_inode_by_uuid(file_uuid).ok().flatten()?;
    if !check_visible(state, &inode, uid) {
        return None;
    }
    // Points made from bytes the file no longer has are not answered with:
    // their text may be what the owner overwrote, and a user given access
    // after the overwrite was never meant to read it
    // (security-review-fixes-2026-10-06.md SR-76).
    if !state.system.rag_index_is_current(&inode) {
        return None;
    }
    let path = state.metadata.full_path(inode.id).ok()?;
    Some((inode.name.clone(), path))
}
