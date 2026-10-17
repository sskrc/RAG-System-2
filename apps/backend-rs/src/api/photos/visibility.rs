//! The per-uid visibility gate every other module in here goes through.
//!
//! Split out of the former single `api/photos.rs` (5,364 lines).

use crate::api::error::AppError;
use super::*;
use axum::response::Response;
use crate::stores::photo_store::PhotoPersonGroup;

fn not_found(what: &'static str) -> Response {
    AppError::not_found(what).into_response()
}

fn store_error(error: Box<dyn std::error::Error + Send + Sync>) -> Response {
    AppError::internal(error.to_string()).into_response()
}

/// The person `person_id` if `uid` can see it ([`person_has_visible_assets`]),
/// else the same 404 as a missing one. Handlers that take a person id call
/// this first, before reading or changing anything (PA-22, PA-56).
pub(crate) fn require_person_visible(
    state: &crate::api::ApiState,
    person_id: i64,
    uid: u32,
) -> Result<PhotoPerson, Response> {
    match state.photo_store.get_person(person_id) {
        Ok(Some(person)) if person_has_visible_assets(state, &person, uid) => Ok(person),
        Ok(_) => Err(not_found("Person not found")),
        Err(e) => Err(store_error(e)),
    }
}

/// The person group `group_id` if `uid` may change it: every member is a
/// person `uid` can see (an empty group is anyone's). The rule
/// delete_person_group already had; renaming or moving people into a group
/// asked nothing (PA-60). Listing is looser: see [`group_listed_for`].
pub(crate) fn require_person_group_visible(
    state: &crate::api::ApiState,
    group_id: i64,
    uid: u32,
) -> Result<PhotoPersonGroup, Response> {
    match state.photo_store.get_person_group(group_id) {
        Ok(Some(group)) if group_members_visible(state, &group.members, uid) => Ok(group),
        Ok(_) => Err(not_found("Person group not found")),
        Err(e) => Err(store_error(e)),
    }
}

/// [`require_person_group_visible`] (404), then [`person_group_writable`]
/// (403).
pub(crate) fn require_person_group_writable(
    state: &crate::api::ApiState,
    group_id: i64,
    uid: u32,
) -> Result<PhotoPersonGroup, Response> {
    let group = require_person_group_visible(state, group_id, uid)?;
    if person_group_writable(state, &group, uid) {
        Ok(group)
    } else {
        Err(write_denied())
    }
}

/// Every group in `group_ids` must be one `uid` may change: a group made a
/// parent gains a child (SC-61).
pub(crate) fn require_person_groups_writable(
    state: &crate::api::ApiState,
    group_ids: &[i64],
    uid: u32,
) -> Result<(), Response> {
    for group_id in group_ids {
        require_person_group_writable(state, *group_id, uid)?;
    }
    Ok(())
}

/// The groups holding one of `person_ids` that `uid` may change: what a move
/// or an unassign takes them out of (SC-61).
pub(crate) fn person_groups_to_leave(
    state: &crate::api::ApiState,
    person_ids: &[i64],
    uid: u32,
) -> Result<HashSet<i64>, Response> {
    let people = person_ids.iter().copied().collect::<HashSet<_>>();
    Ok(state
        .photo_store
        .list_person_groups()
        .map_err(store_error)?
        .into_iter()
        .filter(|group| group.members.iter().any(|id| people.contains(id)))
        .filter(|group| person_group_writable(state, group, uid))
        .map(|group| group.id)
        .collect())
}

fn write_denied() -> Response {
    AppError::forbidden("Write access denied").into_response()
}

/// [`require_person_visible`] (404), then [`person_writable`] (403).
pub(crate) fn require_person_writable(
    state: &crate::api::ApiState,
    person_id: i64,
    uid: u32,
) -> Result<PhotoPerson, Response> {
    let person = require_person_visible(state, person_id, uid)?;
    if person_writable(state, &person, uid) {
        Ok(person)
    } else {
        Err(write_denied())
    }
}

/// The clusters must be visible (else 404) and writable (else 403).
pub(crate) fn require_clusters_writable(
    state: &crate::api::ApiState,
    cluster_ids: &[i64],
    uid: u32,
) -> Result<(), Response> {
    if !clusters_visible(state, cluster_ids, uid) {
        return Err(not_found("Face cluster not found"));
    }
    if clusters_writable(state, cluster_ids, uid) {
        Ok(())
    } else {
        Err(write_denied())
    }
}

/// A face may be moved, split off or marked by whoever may write its photo
/// (else 403), once the photo is visible (else 404): seeing it was enough
/// to take someone else's face out of their person (SR-22).
pub(crate) fn require_face_writable(
    state: &crate::api::ApiState,
    face_id: i64,
    uid: u32,
) -> Result<(), Response> {
    let asset = match state.photo_store.get_face(face_id) {
        Ok(Some(face)) => match state.photo_store.get_asset(face.asset_id) {
            Ok(Some(asset)) => asset,
            Ok(None) => return Err(not_found("Face not found")),
            Err(e) => return Err(store_error(e)),
        },
        Ok(None) => return Err(not_found("Face not found")),
        Err(e) => return Err(store_error(e)),
    };
    if !asset_visible_in_photo_index(state, &asset, uid) {
        return Err(not_found("Face not found"));
    }
    if asset_writable_by(state, &asset, uid) {
        Ok(())
    } else {
        Err(write_denied())
    }
}

/// The refusal for an album share that would hold a photo its creator may
/// only read: a share of a file or a folder needs Write on it, and an album
/// share asked nothing past seeing each photo (security-review-2026-10-06.md
/// SR-57). The code lets the screen say why.
pub(crate) fn album_photo_not_writable() -> Response {
    AppError::coded(
        StatusCode::FORBIDDEN,
        crate::api::error::ErrorCode::AlbumPhotoNotWritable,
        "A shared album can hold only photos its owner may write",
    )
    .into_response()
}

/// For a request that throws away or rebuilds what was derived from a photo
/// (the preview, the index): `uid` sees it (else 404) and may change it:
/// Write on the file, its owner or an admin (else 403). Seeing it was
/// enough, so anyone a photo was shared with read-only could make the
/// server re-transcode it and redo its faces as often as they liked
/// (PA-204).
pub(crate) fn require_asset_writable(
    state: &crate::api::ApiState,
    asset: &PhotoAsset,
    uid: u32,
) -> Result<(), Response> {
    if !asset_visible_in_photo_index(state, asset, uid) {
        return Err(not_found("Photo asset not found"));
    }
    match state.metadata.get_inode(asset.ino) {
        Ok(Some(inode))
            if inode.owner_uid == uid || crate::services::access::check_writable(state, &inode, uid) =>
        {
            Ok(())
        }
        Ok(_) => Err(AppError::forbidden("Write access denied").into_response()),
        Err(e) => Err(store_error(e)),
    }
}
