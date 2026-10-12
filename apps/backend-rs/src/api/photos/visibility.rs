//! The per-uid visibility gate every other module in here goes through.
//!
//! Split out of the former single `api/photos.rs` (5,364 lines).

use super::*;
use axum::response::Response;
use crate::stores::photo_store::PhotoPersonGroup;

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

/// What a listing for `uid` within `scope` may show, as SQL: its index
/// rules and visibility, and the photos on another backend that `allows`
/// lets in (SQL has no inode row to judge those by). Listings filtered in
/// Rust after the SQL page counted the rows they dropped in `next_offset`,
/// which told anyone how many of other users' photos matched a filter of
/// their choosing (security-review-2026-10-06.md SR-21).
pub(crate) fn asset_gate(
    state: &crate::api::ApiState,
    uid: u32,
    scope: CatalogScope,
    allows: impl Fn(&PhotoAsset) -> bool,
) -> AssetGate {
    let visibility = asset_visibility_filter(state, uid);
    // A failed query admits none of them rather than all.
    let visible_foreign = state
        .photo_store
        .foreign_catalog_assets(Some(uid), visibility, &scope)
        .unwrap_or_default()
        .into_iter()
        .filter(|asset| allows(asset))
        .map(|asset| asset.id)
        .collect();
    AssetGate {
        index_uid: Some(uid),
        visibility,
        visible_foreign,
        scope,
    }
}

/// [`asset_gate`] for a signed-in user's own library.
pub(crate) fn owner_asset_gate(state: &crate::api::ApiState, uid: u32) -> AssetGate {
    asset_gate(state, uid, CatalogScope::Everything, |asset| asset_visible(state, asset, uid))
}

pub(crate) fn asset_visible_in_photo_index(state: &crate::api::ApiState, asset: &PhotoAsset, uid: u32) -> bool {
    asset_visible(state, asset, uid)
        && state
            .photo_store
            .asset_index_visible_for_user(uid, asset)
            .unwrap_or(true)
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

/// Whether `uid` is an admin or the one who made person `person_id`: the
/// only ones a person with no cluster is for. It has no photo to ask "may you
/// see (or change) it", so who made it answers; one nobody recorded (made
/// outside the API) is an admin's alone. [`person_has_visible_assets`] and
/// [`visible_people`] (reading) and [`person_writable`] (changing) share it.
fn person_is_admins_or_creators(state: &crate::api::ApiState, person_id: i64, uid: u32) -> bool {
    state.is_admin_uid(uid) || state.photo_store.person_creator(person_id).ok().flatten() == Some(uid)
}

/// Whether `uid` sees `person`: through a photo of one of its clusters it
/// sees; a person with no cluster is its creator's and the admins' alone
/// (security-review-2026-10-12.md SE-1). It used to be everyone's, as the
/// empty shell a name is typed into before faces are assigned; but a person
/// loses its last cluster whenever its owner merges or moves clusters
/// (merge, assign, replace), and then its name and aliases, the names of its
/// groups, were in every user's list.
pub(crate) fn person_has_visible_assets(state: &crate::api::ApiState, person: &PhotoPerson, uid: u32) -> bool {
    if person.cluster_ids.is_empty() {
        return person_is_admins_or_creators(state, person.id, uid);
    }
    visible_person_ids(state, &[person.id], uid).contains(&person.id)
}

/// `people` without those `uid` cannot see ([`person_has_visible_assets`]
/// for the whole list in one query), each the way `uid` sees them
/// ([`people_as_seen_by`]).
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
    let people = people
        .into_iter()
        .filter(|person| {
            if person.cluster_ids.is_empty() {
                person_is_admins_or_creators(state, person.id, uid)
            } else {
                visible.contains(&person.id)
            }
        })
        .collect();
    people_as_seen_by(state, people, uid)
}

/// Each person as `uid` sees them: only the clusters it can see (and their
/// keys), the primary one among them, and the photo and face counts and the
/// representative over the photos it can see. A shared person showed every
/// user's counts, the hidden clusters' ids and keys and a representative
/// from a photo the viewer could not open; uploading one photo of someone
/// told how often they appear in other users' private photos
/// (security-review-2026-10-06.md SR-63). An admin sees them as stored.
pub(crate) fn people_as_seen_by(
    state: &crate::api::ApiState,
    people: Vec<PhotoPerson>,
    uid: u32,
) -> Vec<PhotoPerson> {
    if state.is_admin_uid(uid) || people.is_empty() {
        return people;
    }
    let all_clusters = people
        .iter()
        .flat_map(|person| person.cluster_ids.iter().copied())
        .collect::<Vec<_>>();
    let visible_clusters = visible_cluster_ids(state, &all_clusters, uid);
    let ids = people.iter().map(|person| person.id).collect::<Vec<_>>();
    let seen = seen_faces(
        state.photo_store.seen_person_faces(
            &ids,
            Some(uid),
            asset_visibility_filter(state, uid),
            &CatalogScope::Everything,
        ),
        |asset| asset_visible(state, asset, uid),
    );
    people
        .into_iter()
        .map(|mut person| {
            let (cluster_ids, cluster_keys): (Vec<i64>, Vec<String>) = person
                .cluster_ids
                .iter()
                .copied()
                .zip(person.cluster_keys.iter().cloned())
                .filter(|(id, _)| visible_clusters.contains(id))
                .unzip();
            person.primary_cluster_id = person
                .primary_cluster_id
                .filter(|id| visible_clusters.contains(id))
                .or(cluster_ids.first().copied());
            person.cluster_ids = cluster_ids;
            person.cluster_keys = cluster_keys;
            let faces = seen.get(&person.id).cloned().unwrap_or_default();
            person.asset_count = faces.assets;
            person.face_count = faces.faces;
            person.representative_face_id = faces.representative_face_id;
            person
        })
        .collect()
}

/// [`people_as_seen_by`] for one person.
pub(crate) fn person_as_seen_by(state: &crate::api::ApiState, person: PhotoPerson, uid: u32) -> PhotoPerson {
    people_as_seen_by(state, vec![person], uid)
        .pop()
        .expect("one person in, one out")
}

/// Each cluster's counts and representative over the photos `uid` sees
/// within `scope` (SR-63). `allows` judges a photo on another backend
/// (the share's own rule for a share).
pub(crate) fn clusters_as_seen_by(
    state: &crate::api::ApiState,
    clusters: Vec<crate::stores::photo_store::PhotoFaceCluster>,
    uid: u32,
    scope: &CatalogScope,
    allows: impl Fn(&PhotoAsset) -> bool,
) -> Vec<crate::stores::photo_store::PhotoFaceCluster> {
    let scoped = !matches!(scope, CatalogScope::Everything);
    if clusters.is_empty() || (!scoped && state.is_admin_uid(uid)) {
        return clusters;
    }
    let ids = clusters.iter().map(|cluster| cluster.id).collect::<Vec<_>>();
    let seen = seen_faces(
        state.photo_store.seen_cluster_faces(
            &ids,
            Some(uid),
            asset_visibility_filter(state, uid),
            scope,
        ),
        allows,
    );
    clusters
        .into_iter()
        .map(|mut cluster| {
            let faces = seen.get(&cluster.id).cloned().unwrap_or_default();
            cluster.asset_count = faces.assets;
            cluster.face_count = faces.faces;
            cluster.representative_face_id = faces.representative_face_id;
            cluster.representative_asset_id = faces.representative_asset_id;
            cluster
        })
        .collect()
}

/// The counts SQL made, with the faces on another backend's photos that
/// `allows` lets in added. A failed query counts nothing.
fn seen_faces(
    found: Result<crate::stores::photo_store::SeenFaceCounts, Box<dyn std::error::Error + Send + Sync>>,
    allows: impl Fn(&PhotoAsset) -> bool,
) -> HashMap<i64, crate::stores::photo_store::SeenFaces> {
    let Ok(found) = found else {
        return HashMap::new();
    };
    let mut counts = found.counts;
    let mut foreign_assets: HashMap<i64, HashSet<i64>> = HashMap::new();
    for (id, face_id, asset) in found.foreign {
        if !allows(&asset) {
            continue;
        }
        let entry = counts.entry(id).or_default();
        entry.faces += 1;
        if foreign_assets.entry(id).or_default().insert(asset.id) {
            entry.assets += 1;
        }
        if entry.representative_face_id.is_none() {
            entry.representative_face_id = Some(face_id);
            entry.representative_asset_id = Some(asset.id);
        }
    }
    counts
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

fn not_found(what: &'static str) -> Response {
    (StatusCode::NOT_FOUND, what).into_response()
}

fn store_error(error: Box<dyn std::error::Error + Send + Sync>) -> Response {
    (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response()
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

/// Whether `uid` may change `group` (its name, members, parents, or delete
/// it): an admin; whoever made it; or one who may change every member
/// ([`person_writable`]). An empty group made by someone else (or outside
/// the API) has no member to ask, so only its maker and admins: the rule of
/// a person with no cluster. Seeing every member was enough, and a
/// read-only share showed them (security-review-2026-10-07.md SC-61).
pub(crate) fn person_group_writable(state: &crate::api::ApiState, group: &PhotoPersonGroup, uid: u32) -> bool {
    if state.is_admin_uid(uid)
        || state.photo_store.person_group_creator(group.id).ok().flatten() == Some(uid)
    {
        return true;
    }
    !group.members.is_empty()
        && group.members.iter().all(|person_id| {
            matches!(state.photo_store.get_person(*person_id), Ok(Some(person)) if person_writable(state, &person, uid))
        })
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

/// Whether the group list shows `group` to someone who sees `visible_people`:
/// when one of its members is among them, or it has none. A group of only
/// other users' people is left out, name and all (PA-60).
pub(crate) fn group_listed_for(group: &PhotoPersonGroup, visible_people: &HashSet<i64>) -> bool {
    group.members.is_empty() || group.members.iter().any(|id| visible_people.contains(id))
}

/// The similarity group `group_id` with only the photos `uid` can see, when
/// `uid` may change its status. A group is made from every user's photos
/// and its status is everyone's: seeing one of its photos was enough to
/// change it, and the answer told whether a private photo was in it
/// (security-review-2026-10-07.md SC-62). As in the list, a group of fewer
/// than two photos the caller sees is not there (404); one with a photo the
/// caller may not write is not theirs to change (403). Checked before the
/// status is changed: the PATCH used to write first and look afterwards
/// (PA-57).
pub(crate) fn require_similarity_group_writable(
    state: &crate::api::ApiState,
    group_id: i64,
    uid: u32,
) -> Result<PhotoSimilarityGroup, Response> {
    let mut group = match state.photo_store.get_similarity_group(group_id) {
        Ok(Some(group)) => group,
        Ok(None) => return Err(not_found("Similarity group not found")),
        Err(e) => return Err(store_error(e)),
    };
    let writable = state.is_admin_uid(uid)
        || group.items.iter().all(|item| asset_writable_by(state, &item.asset, uid));
    group
        .items
        .retain(|item| asset_visible_in_photo_index(state, &item.asset, uid));
    if group.items.len() < 2 {
        return Err(not_found("Similarity group not found"));
    }
    if !writable {
        return Err(write_denied());
    }
    Ok(group)
}

/// Whether `uid` may write the file behind `asset`: its owner, Write by its
/// ACL, or an admin (the rule [`require_asset_writable`] answers with).
pub(crate) fn asset_writable_by(state: &crate::api::ApiState, asset: &PhotoAsset, uid: u32) -> bool {
    match state.metadata.get_inode(asset.ino) {
        Ok(Some(inode)) => inode.owner_uid == uid || crate::api::util::check_writable(state, &inode, uid),
        _ => false,
    }
}

/// Whether `uid` may change the clusters `cluster_ids`: write every photo
/// with a face in them (an admin, anything). A cluster gathers matching faces
/// from every user's photos, so seeing one of them let anyone rename, merge
/// or empty someone else's (security-review-2026-10-06.md SR-22). A failed
/// query changes nothing.
pub(crate) fn clusters_writable(state: &crate::api::ApiState, cluster_ids: &[i64], uid: u32) -> bool {
    if cluster_ids.is_empty() || state.is_admin_uid(uid) {
        return true;
    }
    state
        .photo_store
        .clusters_with_unwritable_assets(cluster_ids, asset_visibility_filter(state, uid))
        .is_ok_and(|found| {
            found.visible.is_empty()
                && found.foreign.iter().all(|(_, asset)| asset_writable_by(state, asset, uid))
        })
}

/// Whether `uid` may change `person` (its name, its clusters, a merge either
/// way): an admin; whoever created it; or anyone who may write every photo
/// of its clusters. A person with no cluster has no photo to ask, so only
/// its creator and admins (SR-22).
pub(crate) fn person_writable(state: &crate::api::ApiState, person: &PhotoPerson, uid: u32) -> bool {
    if person_is_admins_or_creators(state, person.id, uid) {
        return true;
    }
    if person.cluster_ids.is_empty() {
        return false;
    }
    state
        .photo_store
        .people_with_unwritable_assets(&[person.id], asset_visibility_filter(state, uid))
        .is_ok_and(|found| {
            found.visible.is_empty()
                && found.foreign.iter().all(|(_, asset)| asset_writable_by(state, asset, uid))
        })
}

fn write_denied() -> Response {
    (StatusCode::FORBIDDEN, "Write access denied").into_response()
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
    (
        StatusCode::FORBIDDEN,
        axum::Json(serde_json::json!({
            "error": "album_photo_not_writable",
            "detail": "A shared album can hold only photos its owner may write",
        })),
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
            if inode.owner_uid == uid || crate::api::util::check_writable(state, &inode, uid) =>
        {
            Ok(())
        }
        Ok(_) => Err((StatusCode::FORBIDDEN, "Write access denied").into_response()),
        Err(e) => Err(store_error(e)),
    }
}
