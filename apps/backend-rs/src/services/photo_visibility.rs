//! Which photos, people, face clusters and person groups a user is shown,
//! and which of them the user may change: the photo library's visibility
//! rules, as predicates (and, for the catalog's queries, as SQL gates). The
//! API answers 404 or 403 from them (`api::photos::visibility`); the search,
//! the chat and the workers ask them too.

use crate::services::access::check_visible;
use crate::services::context::AppContext;
use crate::stores::photo_store::{
    AssetGate, AssetVisibilityFilter, CatalogScope, PhotoAsset, PhotoPerson, PhotoPersonGroup,
};
use std::collections::{HashMap, HashSet};

pub fn asset_visible(state: &AppContext, asset: &PhotoAsset, uid: u32) -> bool {
    match state.metadata.get_inode(asset.ino) {
        Ok(Some(inode)) => check_visible(state, &inode, uid),
        _ => false,
    }
}

/// The SQL twin of [`asset_visible`], for the catalog-wide aggregates that
/// cannot afford one `get_inode()` per row. Resolves the two things the store
/// layer does not know: whether `uid` is an admin.
pub fn asset_visibility_filter(
    state: &AppContext,
    uid: u32,
) -> AssetVisibilityFilter {
    AssetVisibilityFilter {
        unrestricted: state.is_admin_uid(uid),
        uid,
    }
}

/// What a listing for `uid` within `scope` may show, as SQL: its index
/// rules and visibility. Listings filtered in Rust after the SQL page
/// counted the rows they dropped in `next_offset`, which told anyone how
/// many of other users' photos matched a filter of their choosing
/// (security-review-fixes-2026-10-06.md SR-21).
pub fn asset_gate(state: &AppContext, uid: u32, scope: CatalogScope) -> AssetGate {
    AssetGate {
        index_uid: Some(uid),
        visibility: asset_visibility_filter(state, uid),
        scope,
    }
}

/// [`asset_gate`] for a signed-in user's own library.
pub fn owner_asset_gate(state: &AppContext, uid: u32) -> AssetGate {
    asset_gate(state, uid, CatalogScope::Everything)
}

pub fn asset_visible_in_photo_index(state: &AppContext, asset: &PhotoAsset, uid: u32) -> bool {
    asset_visible(state, asset, uid)
        && state
            .photo_store
            .asset_index_visible_for_user(uid, asset)
            .unwrap_or(true)
}

pub fn clusters_visible(state: &AppContext, cluster_ids: &[i64], uid: u32) -> bool {
    let visible = visible_cluster_ids(state, cluster_ids, uid);
    cluster_ids.iter().all(|cluster_id| visible.contains(cluster_id))
}

/// The ids of `cluster_ids` with a face on a photo `uid` can see (in its
/// photo index and by `check_visible`). One query for the whole list: this
/// used to list the newest 24 photos of each cluster and check those, which
/// hid a cluster whose visible photos were all older (PA-58). A failed query
/// hides everything rather than showing it.
pub fn visible_cluster_ids(
    state: &AppContext,
    cluster_ids: &[i64],
    uid: u32,
) -> HashSet<i64> {
    state
        .photo_store
        .clusters_with_visible_assets(cluster_ids, Some(uid), asset_visibility_filter(state, uid))
        .unwrap_or_default()
}

/// [`visible_cluster_ids`] for people.
pub fn visible_person_ids(
    state: &AppContext,
    person_ids: &[i64],
    uid: u32,
) -> HashSet<i64> {
    state
        .photo_store
        .people_with_visible_assets(person_ids, Some(uid), asset_visibility_filter(state, uid))
        .unwrap_or_default()
}

/// Whether `uid` is an admin or the one who made person `person_id`: the
/// only ones a person with no cluster is for. It has no photo to ask "may you
/// see (or change) it", so who made it answers; one nobody recorded (made
/// outside the API) is an admin's alone. [`person_has_visible_assets`] and
/// [`visible_people`] (reading) and [`person_writable`] (changing) share it.
fn person_is_admins_or_creators(state: &AppContext, person_id: i64, uid: u32) -> bool {
    state.is_admin_uid(uid) || state.photo_store.person_creator(person_id).ok().flatten() == Some(uid)
}

/// Whether `uid` sees `person`: through a photo of one of its clusters it
/// sees; a person with no cluster is its creator's and the admins' alone
/// (security-review-2026-10-12.md SE-1). It used to be everyone's, as the
/// empty shell a name is typed into before faces are assigned; but a person
/// loses its last cluster whenever its owner merges or moves clusters
/// (merge, assign, replace), and then its name and aliases, the names of its
/// groups, were in every user's list.
pub fn person_has_visible_assets(state: &AppContext, person: &PhotoPerson, uid: u32) -> bool {
    if person.cluster_ids.is_empty() {
        return person_is_admins_or_creators(state, person.id, uid);
    }
    visible_person_ids(state, &[person.id], uid).contains(&person.id)
}

/// `people` without those `uid` cannot see ([`person_has_visible_assets`]
/// for the whole list in one query), each the way `uid` sees them
/// ([`people_as_seen_by`]).
pub fn visible_people(
    state: &AppContext,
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

/// The people `text` names among those `uid` sees
/// ([`crate::stores::photo_store::PhotoStore::people_named`]), each the way
/// `uid` sees them: the gallery's search and the chat's photo_search ask
/// this. A failed read names nobody.
pub fn people_named(state: &AppContext, text: &str, uid: u32) -> Vec<PhotoPerson> {
    let mut seen = HashMap::new();
    let ids = state
        .photo_store
        .people_named(text, |ids| {
            let people = ids
                .iter()
                .filter_map(|id| state.photo_store.get_person(*id).ok().flatten())
                .collect();
            seen = visible_people(state, people, uid)
                .into_iter()
                .map(|person| (person.id, person))
                .collect();
            seen.keys().copied().collect()
        })
        .unwrap_or_default();
    ids.into_iter().filter_map(|id| seen.remove(&id)).collect()
}

/// Each person as `uid` sees them: only the clusters it can see (and their
/// keys), the primary one among them, and the photo and face counts and the
/// representative over the photos it can see. A shared person showed every
/// user's counts, the hidden clusters' ids and keys and a representative
/// from a photo the viewer could not open; uploading one photo of someone
/// told how often they appear in other users' private photos
/// (security-review-2026-10-06.md SR-63). An admin sees them as stored.
pub fn people_as_seen_by(
    state: &AppContext,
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
    // A failed query counts nothing.
    let seen = state
        .photo_store
        .seen_person_faces(&ids, Some(uid), asset_visibility_filter(state, uid), &CatalogScope::Everything)
        .unwrap_or_default();
    people
        .into_iter()
        .map(|mut person| {
            let cluster_ids: Vec<i64> = person.cluster_ids.iter().copied().filter(|id| visible_clusters.contains(id)).collect();
            person.primary_cluster_id = person
                .primary_cluster_id
                .filter(|id| visible_clusters.contains(id))
                .or(cluster_ids.first().copied());
            person.cluster_ids = cluster_ids;
            let faces = seen.get(&person.id).cloned().unwrap_or_default();
            person.asset_count = faces.assets;
            person.face_count = faces.faces;
            person.representative_face_id = faces.representative_face_id;
            person
        })
        .collect()
}

/// [`people_as_seen_by`] for one person.
pub fn person_as_seen_by(state: &AppContext, person: PhotoPerson, uid: u32) -> PhotoPerson {
    people_as_seen_by(state, vec![person], uid)
        .pop()
        .expect("one person in, one out")
}

/// Each cluster's counts and representative over the photos `uid` sees
/// within `scope` (SR-63). A failed query counts nothing.
pub fn clusters_as_seen_by(
    state: &AppContext,
    clusters: Vec<crate::stores::photo_store::PhotoFaceCluster>,
    uid: u32,
    scope: &CatalogScope,
) -> Vec<crate::stores::photo_store::PhotoFaceCluster> {
    let scoped = !matches!(scope, CatalogScope::Everything);
    if clusters.is_empty() || (!scoped && state.is_admin_uid(uid)) {
        return clusters;
    }
    let ids = clusters.iter().map(|cluster| cluster.id).collect::<Vec<_>>();
    let seen = state
        .photo_store
        .seen_cluster_faces(&ids, Some(uid), asset_visibility_filter(state, uid), scope)
        .unwrap_or_default();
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

pub fn group_members_visible(state: &AppContext, members: &[i64], uid: u32) -> bool {
    let requested = members.iter().copied().collect::<HashSet<_>>();
    if requested.is_empty() {
        return true;
    }
    // Only the ones asked about: reading everyone ran four queries a person
    // (project-review-fixes-2026-12-26.md). One that is missing, or cannot be
    // read, is not visible.
    let people = requested
        .iter()
        .filter_map(|id| state.photo_store.get_person(*id).ok().flatten())
        .collect::<Vec<_>>();
    if people.len() < requested.len() {
        return false;
    }
    let visible = visible_people(state, people, uid)
        .into_iter()
        .map(|person| person.id)
        .collect::<HashSet<_>>();
    requested == visible
}

/// Whether `uid` may change `group` (its name, members, parents, or delete
/// it): an admin; whoever made it; or one who may change every member
/// ([`person_writable`]). An empty group made by someone else (or outside
/// the API) has no member to ask, so only its maker and admins: the rule of
/// a person with no cluster. Seeing every member was enough, and a
/// read-only share showed them (security-review-2026-10-07.md SC-61).
pub fn person_group_writable(state: &AppContext, group: &PhotoPersonGroup, uid: u32) -> bool {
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

/// Whether the group list shows `group` to someone who sees `visible_people`:
/// when one of its members is among them, or it has none. A group of only
/// other users' people is left out, name and all (PA-60).
pub fn group_listed_for(group: &PhotoPersonGroup, visible_people: &HashSet<i64>) -> bool {
    group.members.is_empty() || group.members.iter().any(|id| visible_people.contains(id))
}

/// Whether `uid` may write the file behind `asset`
/// ([`crate::fsops::Policy::may_write`], the rule [`require_asset_writable`]
/// answers with).
pub fn asset_writable_by(state: &AppContext, asset: &PhotoAsset, uid: u32) -> bool {
    match state.metadata.get_inode(asset.ino) {
        Ok(Some(inode)) => crate::services::access::check_writable(state, &inode, uid),
        _ => false,
    }
}

/// Whether `uid` may change the clusters `cluster_ids`: write every photo
/// with a face in them (an admin, anything). A cluster gathers matching faces
/// from every user's photos, so seeing one of them let anyone rename, merge
/// or empty someone else's (security-review-2026-10-06.md SR-22). A failed
/// query changes nothing.
pub fn clusters_writable(state: &AppContext, cluster_ids: &[i64], uid: u32) -> bool {
    if cluster_ids.is_empty() || state.is_admin_uid(uid) {
        return true;
    }
    state
        .photo_store
        .clusters_with_unwritable_assets(cluster_ids, asset_visibility_filter(state, uid))
        .is_ok_and(|unwritable| unwritable.is_empty())
}

/// Whether `uid` may change `person` (its name, its clusters, a merge either
/// way): an admin; whoever created it; or anyone who may write every photo
/// of its clusters. A person with no cluster has no photo to ask, so only
/// its creator and admins (SR-22).
pub fn person_writable(state: &AppContext, person: &PhotoPerson, uid: u32) -> bool {
    if person_is_admins_or_creators(state, person.id, uid) {
        return true;
    }
    if person.cluster_ids.is_empty() {
        return false;
    }
    state
        .photo_store
        .people_with_unwritable_assets(&[person.id], asset_visibility_filter(state, uid))
        .is_ok_and(|unwritable| unwritable.is_empty())
}
