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
    for cluster_id in cluster_ids {
        let cluster = match state.photo_store.get_face_cluster(*cluster_id) {
            Ok(Some(cluster)) => cluster,
            _ => return false,
        };
        if !cluster_has_visible_assets(state, cluster.id, uid) {
            return false;
        }
    }
    true
}

pub(crate) fn cluster_has_visible_assets(state: &crate::api::ApiState, cluster_id: i64, uid: u32) -> bool {
    let assets = state.photo_store.list_assets(PhotoAssetQuery {
        media_type: None,
        q: None,
        file_uuids: Vec::new(),
        inos: Vec::new(),
        labels: Vec::new(),
        label_match_all: false,
        camera: None,
        cameras: Vec::new(),
        camera_match_all: false,
        place: None,
        places: Vec::new(),
        place_match_all: false,
        gps_bounds: None,
        date_from: None,
        date_to: None,
        dir_prefixes: Vec::new(),
        person_ids: Vec::new(),
        person_match_all: false,
        person_id_groups: Vec::new(),
        cluster_ids: vec![cluster_id],
        cluster_keys: Vec::new(),
        album_id: None,
        album_owner_uid: None,
        index_uid: Some(uid),
        limit: 24,
        offset: 0,
    });
    match assets {
        Ok(assets) => assets
            .iter()
            .any(|asset| asset_visible_in_photo_index(state, asset, uid)),
        Err(_) => false,
    }
}

pub(crate) fn person_has_visible_assets(state: &crate::api::ApiState, person: &PhotoPerson, uid: u32) -> bool {
    if person.cluster_ids.is_empty() {
        return true;
    }
    let assets = state.photo_store.list_assets(PhotoAssetQuery {
        media_type: None,
        q: None,
        file_uuids: Vec::new(),
        inos: Vec::new(),
        labels: Vec::new(),
        label_match_all: false,
        camera: None,
        cameras: Vec::new(),
        camera_match_all: false,
        place: None,
        places: Vec::new(),
        place_match_all: false,
        gps_bounds: None,
        date_from: None,
        date_to: None,
        dir_prefixes: Vec::new(),
        person_ids: vec![person.id],
        person_match_all: false,
        person_id_groups: Vec::new(),
        cluster_ids: Vec::new(),
        cluster_keys: Vec::new(),
        album_id: None,
        album_owner_uid: None,
        index_uid: Some(uid),
        limit: 24,
        offset: 0,
    });
    match assets {
        Ok(assets) => assets
            .iter()
            .any(|asset| asset_visible_in_photo_index(state, asset, uid)),
        Err(_) => false,
    }
}

pub(crate) fn group_members_visible(state: &crate::api::ApiState, members: &[i64], uid: u32) -> bool {
    let requested = members.iter().copied().collect::<HashSet<_>>();
    if requested.is_empty() {
        return true;
    }
    match state.photo_store.list_people() {
        Ok(people) => {
            let visible = people
                .iter()
                .filter(|person| {
                    requested.contains(&person.id) && person_has_visible_assets(state, person, uid)
                })
                .map(|person| person.id)
                .collect::<HashSet<_>>();
            requested == visible
        }
        Err(_) => false,
    }
}
