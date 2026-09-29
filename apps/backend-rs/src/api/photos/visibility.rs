//! The per-uid visibility gate every other module in here goes through.
//!
//! Split out of the former single `api/photos.rs` (5,364 lines).

use super::*;

pub(crate) fn asset_visible(state: &crate::api::ApiState, asset: &PhotoAsset, uid: u32) -> bool {
    match state.metadata.get_inode(asset.ino) {
        Ok(Some(inode)) => check_visible(state, &inode, uid),
        _ => false,
    }
}

/// The SQL twin of [`asset_visible`], for the catalog-wide aggregates that
/// cannot afford one `get_inode()` per row. Resolves the two things the store
/// layer does not know: whether `uid` is an admin, and whether the
/// physical-storage ACL bypass is enabled.
pub(crate) fn asset_visibility_filter(
    state: &crate::api::ApiState,
    uid: u32,
) -> AssetVisibilityFilter {
    AssetVisibilityFilter {
        unrestricted: state.is_admin_uid(uid),
        uid,
        physical_storage_bypass: crate::api::util::physical_storage_acl_bypass_enabled(),
    }
}

pub(crate) fn asset_visible_in_photo_index(state: &crate::api::ApiState, asset: &PhotoAsset, uid: u32) -> bool {
    asset_visible(state, asset, uid)
        && state
            .photo_store
            .asset_index_visible_for_user(uid, asset)
            .unwrap_or(true)
}

pub(crate) fn face_visible(state: &crate::api::ApiState, face_id: i64, uid: u32) -> bool {
    let face = match state.photo_store.get_face(face_id) {
        Ok(Some(face)) => face,
        _ => return false,
    };
    match state.photo_store.get_asset(face.asset_id) {
        Ok(Some(asset)) => asset_visible_in_photo_index(state, &asset, uid),
        _ => false,
    }
}

pub(crate) fn clusters_visible(state: &crate::api::ApiState, cluster_ids: &[i64], uid: u32) -> bool {
    let visible = visible_cluster_ids(state, cluster_ids, uid);
    cluster_ids.iter().all(|cluster_id| visible.contains(cluster_id))
}

/// The ids of `cluster_ids` with a face on a photo `uid` can see (in its
/// photo index and by `check_visible`). One query for the whole list: this
/// used to list the newest 24 photos of each cluster and check those, which
/// hid a cluster whose visible photos were all older (PA-58).
pub(crate) fn visible_cluster_ids(
    state: &crate::api::ApiState,
    cluster_ids: &[i64],
    uid: u32,
) -> HashSet<i64> {
    let found = state.photo_store.clusters_with_visible_assets(
        cluster_ids,
        Some(uid),
        asset_visibility_filter(state, uid),
    );
    judge_foreign(state, uid, found)
}

/// [`visible_cluster_ids`] for people.
pub(crate) fn visible_person_ids(
    state: &crate::api::ApiState,
    person_ids: &[i64],
    uid: u32,
) -> HashSet<i64> {
    let found = state.photo_store.people_with_visible_assets(
        person_ids,
        Some(uid),
        asset_visibility_filter(state, uid),
    );
    judge_foreign(state, uid, found)
}

/// Add the ids SQL could not decide: those with a photo on another backend
/// that `check_visible` lets `uid` see (the index rules were applied in SQL).
/// A failed query hides everything rather than showing it.
fn judge_foreign(
    state: &crate::api::ApiState,
    uid: u32,
    found: Result<crate::stores::photo_store::VisibleIds, Box<dyn std::error::Error + Send + Sync>>,
) -> HashSet<i64> {
    let Ok(found) = found else {
        return HashSet::new();
    };
    let mut visible = found.visible;
    for (id, asset) in found.foreign {
        if !visible.contains(&id) && asset_visible(state, &asset, uid) {
            visible.insert(id);
        }
    }
    visible
}

/// A person with no cluster yet has no photo to hide behind, so everyone who
/// can use the people view sees it (it is the empty shell a name is typed
/// into before faces are assigned).
pub(crate) fn person_has_visible_assets(state: &crate::api::ApiState, person: &PhotoPerson, uid: u32) -> bool {
    person.cluster_ids.is_empty() || visible_person_ids(state, &[person.id], uid).contains(&person.id)
}

/// `people` without those `uid` cannot see ([`person_has_visible_assets`]
/// for the whole list in one query).
pub(crate) fn visible_people(
    state: &crate::api::ApiState,
    people: Vec<PhotoPerson>,
    uid: u32,
) -> Vec<PhotoPerson> {
    let with_clusters = people
        .iter()
        .filter(|person| !person.cluster_ids.is_empty())
        .map(|person| person.id)
        .collect::<Vec<_>>();
    let visible = visible_person_ids(state, &with_clusters, uid);
    people
        .into_iter()
        .filter(|person| person.cluster_ids.is_empty() || visible.contains(&person.id))
        .collect()
}

pub(crate) fn group_members_visible(state: &crate::api::ApiState, members: &[i64], uid: u32) -> bool {
    let requested = members.iter().copied().collect::<HashSet<_>>();
    if requested.is_empty() {
        return true;
    }
    match state.photo_store.list_people() {
        Ok(people) => {
            let requested_people = people
                .into_iter()
                .filter(|person| requested.contains(&person.id))
                .collect::<Vec<_>>();
            let visible = visible_people(state, requested_people, uid)
                .into_iter()
                .map(|person| person.id)
                .collect::<HashSet<_>>();
            requested == visible
        }
        Err(_) => false,
    }
}
