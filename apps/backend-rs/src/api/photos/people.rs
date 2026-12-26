//! People and person groups.
//!
//! Split out of the former single `api/photos.rs` (5,364 lines).

use crate::api::error::AppError;
use super::*;
use crate::common::event::AlsoTold;
use axum::response::Response;

/// `work`, a handler that reads and writes the library, on a thread that may
/// block: SQLite answers in its own time, and the writer is shared with the
/// whole server.
pub(crate) async fn off_the_runtime(work: impl FnOnce() -> Response + Send + 'static) -> Response {
    tokio::task::spawn_blocking(work)
        .await
        .unwrap_or_else(|error| AppError::internal(error.to_string()).into_response())
}

/// The people in the gallery, for its owner side or a share's visitor
/// (`PhotoAccess`). Through a share they are counted over the share's
/// photos, in the heavy-read gate (security-review-2026-10-07.md SC-10).
pub async fn list_people(
    access: PhotoAccess,
    State(state): State<Arc<crate::api::ApiState>>,
) -> Result<Json<Vec<PhotoPerson>>, AppError> {
    access.require_gallery()?;
    let (reading, uid, owner_side) = (state.clone(), access.uid(), access.shared().is_none());
    let people = tokio::task::spawn_blocking(move || {
        let people = reading.photo_store.list_people().map_err(|e| AppError::internal(e.to_string()))?;
        Ok::<_, AppError>(if owner_side { visible_people(&reading, people, uid) } else { people })
    })
    .await
    .map_err(|e| AppError::internal(e.to_string()))??;
    let Some(gallery) = access.shared() else {
        return Ok(Json(people));
    };
    let summaries = crate::api::shares::share_person_summaries(&state, &gallery.scope, access.uid()).await?;
    Ok(Json(
        people
            .into_iter()
            .filter_map(|person| {
                summaries
                    .get(&person.id)
                    .map(|summary| crate::api::shares::person_for_share_response(person, summary))
            })
            .collect(),
    ))
}

pub async fn list_person_groups(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    State(state): State<Arc<crate::api::ApiState>>,
) -> Response {
    off_the_runtime(move || {
        if let Err(response) = ensure_enabled(&state) {
            return response;
        }
        let people = match state.photo_store.list_people() {
            Ok(people) => people,
            Err(e) => return AppError::internal(e.to_string()).into_response(),
        };
        let visible_person_ids = visible_people(&state, people, uid)
            .into_iter()
            .map(|person| person.id)
            .collect::<HashSet<_>>();
        match state.photo_store.list_person_groups() {
            Ok(groups) => {
                let groups = groups
                    .into_iter()
                    .filter(|group| group_listed_for(group, &visible_person_ids))
                    .collect::<Vec<_>>();
                // The ids of a group's parents and children only where those
                // are listed too (SC-61).
                let listed = groups.iter().map(|group| group.id).collect::<HashSet<_>>();
                let groups = groups
                    .into_iter()
                    .map(|mut group| {
                        group
                            .members
                            .retain(|person_id| visible_person_ids.contains(person_id));
                        group.parent_group_ids.retain(|id| listed.contains(id));
                        group.child_group_ids.retain(|id| listed.contains(id));
                        group
                    })
                    .collect::<Vec<_>>();
                (StatusCode::OK, Json(groups)).into_response()
            }
            Err(e) => AppError::internal(e.to_string()).into_response(),
        }
    })
    .await
}

/// Who a change to person groups is news to: who sees one of the members of a group it touches,
/// before the change or after, and everyone when one of those groups has no one in it at either
/// time, which every user's list shows (`group_listed_for`). It used to name only the people the
/// request named: a rename named no one, and reached only its maker and the admins
/// (live-sync-tail-2026-12-15.md T1).
#[derive(Default)]
struct GroupNews {
    members: Vec<i64>,
    empty: bool,
}

impl GroupNews {
    /// The groups as they stand now; call it before the change and after.
    fn read(&mut self, state: &crate::api::ApiState, group_ids: impl IntoIterator<Item = i64>) {
        for group_id in group_ids {
            if let Ok(Some(group)) = state.photo_store.get_person_group(group_id) {
                self.empty |= group.members.is_empty();
                self.members.extend(group.members);
            }
        }
    }

    fn event(mut self, people: Vec<i64>, reason: &str, actor: u32) -> PhotoEvent {
        self.members.extend(people);
        self.members.sort_unstable();
        self.members.dedup();
        PhotoEvent::PeopleChanged {
            asset_id: None,
            person_ids: self.members,
            cluster_ids: Vec::new(),
            reason: reason.to_string(),
            actor: Some(actor),
            also_told: if self.empty { AlsoTold::Everyone } else { AlsoTold::Nobody },
        }
    }
}

pub async fn create_person_group(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<CreatePersonGroupRequest>,
) -> Response {
    off_the_runtime(move || {
        if let Err(response) = ensure_enabled(&state) {
            return response;
        }
        if !group_members_visible(&state, &payload.members, uid) {
            return AppError::not_found("Person not found").into_response();
        }
        if let Err(response) = require_person_groups_writable(&state, &payload.parent_group_ids, uid) {
            return response;
        }
        let member_person_ids = payload.members.clone();
        let leaving = if payload.exclusive_members {
            match person_groups_to_leave(&state, &payload.members, uid) {
                Ok(leaving) => Some(leaving),
                Err(response) => return response,
            }
        } else {
            None
        };
        let mut news = GroupNews::default();
        let left = leaving.iter().flatten().copied().collect::<Vec<_>>();
        news.read(&state, left.iter().copied());
        // Recorded as the caller's: it may change the group whoever joins it.
        let result = state.photo_store.create_person_group_by(
            uid,
            payload.name,
            payload.description,
            payload.parent_group_ids,
            payload.members,
            leaving.as_ref().map(GroupsToLeave::Only),
        );
        match result {
            Ok(group) => {
                news.read(&state, left.into_iter().chain([group.id]));
                emit_photo_event(&state, news.event(member_person_ids, "person_group_created", uid));
                (StatusCode::CREATED, Json(group)).into_response()
            }
            Err(e) => AppError::bad_request(e.to_string()).into_response(),
        }
    })
    .await
}

pub async fn move_people_to_person_group(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(group_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<MovePeopleToPersonGroupRequest>,
) -> Response {
    off_the_runtime(move || {
        if let Err(response) = ensure_enabled(&state) {
            return response;
        }
        if let Err(response) = require_person_group_writable(&state, group_id, uid) {
            return response;
        }
        if !group_members_visible(&state, &payload.person_ids, uid) {
            return AppError::not_found("Person not found").into_response();
        }
        let leaving = match person_groups_to_leave(&state, &payload.person_ids, uid) {
            Ok(leaving) => leaving,
            Err(response) => return response,
        };
        let touched = leaving.iter().copied().chain([group_id]).collect::<Vec<_>>();
        let mut news = GroupNews::default();
        news.read(&state, touched.iter().copied());
        match state.photo_store.move_people_to_person_group(
            group_id,
            payload.person_ids.clone(),
            GroupsToLeave::Only(&leaving),
        ) {
            Ok(Some(group)) => {
                news.read(&state, touched);
                emit_photo_event(&state, news.event(payload.person_ids, "person_group_members_moved", uid));
                (StatusCode::OK, Json(group)).into_response()
            }
            Ok(None) => AppError::not_found("Person group not found").into_response(),
            Err(e) => AppError::bad_request(e.to_string()).into_response(),
        }
    })
    .await
}

pub async fn unassign_people_from_person_groups(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<MovePeopleToPersonGroupRequest>,
) -> Response {
    off_the_runtime(move || {
        if let Err(response) = ensure_enabled(&state) {
            return response;
        }
        if !group_members_visible(&state, &payload.person_ids, uid) {
            return AppError::not_found("Person not found").into_response();
        }
        let leaving = match person_groups_to_leave(&state, &payload.person_ids, uid) {
            Ok(leaving) => leaving,
            Err(response) => return response,
        };
        let mut news = GroupNews::default();
        news.read(&state, leaving.iter().copied());
        match state
            .photo_store
            .unassign_people_from_person_groups(payload.person_ids.clone(), GroupsToLeave::Only(&leaving))
        {
            Ok(()) => {
                news.read(&state, leaving.iter().copied());
                emit_photo_event(&state, news.event(payload.person_ids, "person_group_members_unassigned", uid));
                StatusCode::NO_CONTENT.into_response()
            }
            Err(e) => AppError::bad_request(e.to_string()).into_response(),
        }
    })
    .await
}

pub async fn patch_person_group(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(group_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<PatchPersonGroupRequest>,
) -> Response {
    off_the_runtime(move || {
        if let Err(response) = ensure_enabled(&state) {
            return response;
        }
        // The group, not only the new members: a rename asked nothing (PA-60),
        // and seeing its members was not enough (SC-61).
        if let Err(response) = require_person_group_writable(&state, group_id, uid) {
            return response;
        }
        if let Some(members) = payload.members.as_ref() {
            if !group_members_visible(&state, members, uid) {
                return AppError::not_found("Person not found").into_response();
            }
        }
        if let Some(parents) = payload.parent_group_ids.as_ref() {
            if let Err(response) = require_person_groups_writable(&state, parents, uid) {
                return response;
            }
        }
        let member_person_ids = payload.members.as_ref().cloned().unwrap_or_default();
        let leaving = if payload.exclusive_members {
            match person_groups_to_leave(&state, &member_person_ids, uid) {
                Ok(leaving) => Some(leaving),
                Err(response) => return response,
            }
        } else {
            None
        };
        let touched = leaving.iter().flatten().copied().chain([group_id]).collect::<Vec<_>>();
        let mut news = GroupNews::default();
        news.read(&state, touched.iter().copied());
        let result = if let Some(leaving) = leaving.as_ref() {
            state
                .photo_store
                .update_person_group_with_exclusive_members(
                    group_id,
                    payload.name,
                    payload.description,
                    payload.parent_group_ids,
                    payload.members,
                    GroupsToLeave::Only(leaving),
                )
        } else {
            state.photo_store.update_person_group(
                group_id,
                payload.name,
                payload.description,
                payload.parent_group_ids,
                payload.members,
            )
        };
        match result {
            Ok(Some(group)) => {
                news.read(&state, touched);
                emit_photo_event(&state, news.event(member_person_ids, "person_group_updated", uid));
                (StatusCode::OK, Json(group)).into_response()
            }
            Ok(None) => AppError::not_found("Person group not found").into_response(),
            Err(e) => AppError::bad_request(e.to_string()).into_response(),
        }
    })
    .await
}

pub async fn delete_person_group(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(group_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> Response {
    off_the_runtime(move || {
        if let Err(response) = ensure_enabled(&state) {
            return response;
        }
        // Same rule as patch_person_group: the caller must be able to see the
        // people in the group, otherwise the group does not exist for them.
        let group = match require_person_group_writable(&state, group_id, uid) {
            Ok(group) => group,
            Err(response) => return response,
        };
        // Who sees one of its members hears of it, as of the group's other changes; everyone, when it
        // had no one in it (`GroupNews`).
        let news = GroupNews { empty: group.members.is_empty(), members: group.members };
        match state.photo_store.delete_person_group(group_id) {
            Ok(true) => {
                emit_photo_event(&state, news.event(Vec::new(), "person_group_deleted", uid));
                StatusCode::NO_CONTENT.into_response()
            }
            Ok(false) => AppError::not_found("Person group not found").into_response(),
            Err(e) => AppError::internal(e.to_string()).into_response(),
        }
    })
    .await
}

/// The answer to a person whose name another person of the same creator has
/// (0009): the same 409, with the same words, whether the name was found by
/// asking first (among the people `uid` can see) or by the store's unique
/// index, so a refusal says nothing of anyone else's people (SD-26).
fn name_taken() -> axum::response::Response {
    AppError::conflict("A person with that name already exists").into_response()
}

/// Whether `creator` has a person named `display_name` (other than `except`)
/// that `uid` can see. Decided over those only: the people the caller cannot
/// see are not a reason to refuse.
fn person_name_taken(
    state: &crate::api::ApiState,
    creator: Option<u32>,
    display_name: &str,
    except: Option<i64>,
    uid: u32,
) -> bool {
    state
        .photo_store
        .people_named_by(creator, display_name, except)
        .unwrap_or_default()
        .iter()
        .any(|person| person_has_visible_assets(state, person, uid))
}

/// An error of the store's, as the answer to the request: a name that is
/// taken as [`name_taken`], a cluster that went since the screen was read as
/// the 404 of one that is not there, anything else as the 400 it always was.
fn person_store_error(error: Box<dyn std::error::Error + Send + Sync>) -> axum::response::Response {
    use crate::stores::photo_store::PhotoStoreError;
    if PhotoStoreError::is(&*error, PhotoStoreError::PersonNameTaken) {
        return name_taken();
    }
    if PhotoStoreError::is(&*error, PhotoStoreError::ClusterGone) {
        return AppError::not_found("Face cluster not found").into_response();
    }
    AppError::bad_request(error.to_string()).into_response()
}

pub async fn create_person(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<CreatePersonRequest>,
) -> Response {
    off_the_runtime(move || {
        if let Err(response) = ensure_enabled(&state) {
            return response;
        }
        // Taking a cluster changes it and the person who had it (SR-22).
        if let Err(response) = require_clusters_writable(&state, &payload.cluster_ids, uid) {
            return response;
        }
        if person_name_taken(&state, Some(uid), &payload.display_name, None, uid) {
            return name_taken();
        }
        // Recorded with the person: who may change it while it has no cluster
        // (SR-22), and whose people its name has to differ from (SD-26).
        let result = if payload.is_unnamed {
            state.photo_store.create_unnamed_person_as(
                Some(uid),
                payload.display_name,
                payload.aliases,
                payload.cluster_ids,
            )
        } else {
            state.photo_store.create_person_as(
                Some(uid),
                payload.display_name,
                payload.aliases,
                payload.cluster_ids,
            )
        };
        match result {
            Ok(person) => {
                emit_photo_event(
                    &state,
                    PhotoEvent::PeopleChanged {
                        asset_id: None,
                        person_ids: vec![person.id],
                        cluster_ids: person.cluster_ids.clone(),
                        reason: "person_created".to_string(),
                        actor: Some(uid),
                        also_told: Default::default(),
                    },
                );
                (StatusCode::CREATED, Json(person_as_seen_by(&state, person, uid))).into_response()
            }
            Err(e) => person_store_error(e),
        }
    })
    .await
}

pub async fn patch_person(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(person_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<PatchPersonRequest>,
) -> Response {
    off_the_runtime(move || {
        if let Err(response) = ensure_enabled(&state) {
            return response;
        }
        // The person itself first: this answered with, and changed, anyone's
        // person by id (PA-22), and then anyone's who shared one photo with it
        // (SR-22).
        let person = match require_person_writable(&state, person_id, uid) {
            Ok(person) => person,
            Err(response) => return response,
        };
        // Every cluster the update touches, the primary one too: making a
        // cluster primary takes it away from whichever person had it.
        let touched_clusters = payload
            .cluster_ids
            .iter()
            .flatten()
            .copied()
            .chain(payload.primary_cluster_id)
            .collect::<Vec<_>>();
        if let Err(response) = require_clusters_writable(&state, &touched_clusters, uid) {
            return response;
        }
        // A new cluster list replaces only what the caller can see: the person's
        // clusters on other users' photos stay, instead of being cut off by
        // `cluster_ids: []`.
        let cluster_ids = payload.cluster_ids.map(|mut requested| {
            let visible = visible_cluster_ids(&state, &person.cluster_ids, uid);
            requested.extend(
                person
                    .cluster_ids
                    .iter()
                    .filter(|id| !visible.contains(id) && !requested.contains(id))
                    .copied()
                    .collect::<Vec<_>>(),
            );
            requested
        });
        if let Some(name) = payload.display_name.as_deref().filter(|name| !name.trim().is_empty()) {
            let creator = state.photo_store.person_creator(person_id).ok().flatten();
            if person_name_taken(&state, creator, name, Some(person_id), uid) {
                return name_taken();
            }
        }
        match state.photo_store.update_person(
            person_id,
            payload.display_name,
            payload.aliases,
            payload.primary_cluster_id,
            cluster_ids,
        ) {
            Ok(Some(person)) => {
                emit_photo_event(
                    &state,
                    PhotoEvent::PeopleChanged {
                        asset_id: None,
                        person_ids: vec![person.id],
                        cluster_ids: person.cluster_ids.clone(),
                        reason: "person_updated".to_string(),
                        actor: Some(uid),
                        also_told: Default::default(),
                    },
                );
                (StatusCode::OK, Json(person_as_seen_by(&state, person, uid))).into_response()
            }
            Ok(None) => AppError::not_found("Person not found").into_response(),
            Err(e) => person_store_error(e),
        }
    })
    .await
}

/// `DELETE /api/fs/photos/people/:id`: a person with no face cluster left, as
/// a merge or a move of clusters leaves it, goes. Only its creator or an admin
/// sees such a person at all (SE-1), and the same two may change it; anyone
/// else gets the 404 of a person that is not there. A person with faces is
/// refused (409): it goes by being merged into another, not by a delete that
/// would drop its name from the photos (46d).
/// Who, besides the admins, sees `person` only because they made it: its creator, while it has no
/// face (SE-1). The news of its going is theirs too (live-sync-tail-2026-12-15.md T1).
fn who_sees_only_by_creation(state: &crate::api::ApiState, person: &PhotoPerson) -> AlsoTold {
    if !person.cluster_ids.is_empty() {
        return AlsoTold::Nobody;
    }
    match state.photo_store.person_creator(person.id).ok().flatten() {
        Some(creator) => AlsoTold::Users(vec![creator]),
        None => AlsoTold::Nobody,
    }
}

pub async fn delete_person(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(person_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> Response {
    off_the_runtime(move || {
        if let Err(response) = ensure_enabled(&state) {
            return response;
        }
        let person = match require_person_writable(&state, person_id, uid) {
            Ok(person) => person,
            Err(response) => return response,
        };
        // Read before it goes: then nothing is left to say who saw it.
        let also_told = who_sees_only_by_creation(&state, &person);
        match state.photo_store.delete_empty_person(person_id) {
            Ok(Some(true)) => {
                emit_photo_event(
                    &state,
                    PhotoEvent::PeopleChanged {
                        asset_id: None,
                        person_ids: vec![person_id],
                        cluster_ids: Vec::new(),
                        reason: "person_deleted".to_string(),
                        actor: Some(uid),
                        also_told,
                    },
                );
                StatusCode::NO_CONTENT.into_response()
            }
            Ok(Some(false)) => AppError::conflict("The person still has faces").into_response(),
            Ok(None) => AppError::not_found("Person not found").into_response(),
            Err(e) => AppError::internal(e.to_string()).into_response(),
        }
    })
    .await
}

pub async fn merge_person(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(source_person_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<MergePersonRequest>,
) -> Response {
    off_the_runtime(move || {
        if let Err(response) = ensure_enabled(&state) {
            return response;
        }
        // Both are changed: the source goes, the target takes its clusters and
        // name (SR-22).
        let mut people = Vec::new();
        for person_id in [source_person_id, payload.target_person_id] {
            match require_person_writable(&state, person_id, uid) {
                Ok(person) => people.push(person),
                Err(response) => return response,
            }
        }
        // Only the clusters the caller sees move; the rest stay with the source
        // (SR-22). A whole merge when that is all of them.
        let source = &people[0];
        let visible = visible_cluster_ids(&state, &source.cluster_ids, uid);
        let moving = source
            .cluster_ids
            .iter()
            .copied()
            .filter(|id| visible.contains(id))
            .collect::<Vec<_>>();
        let moving = (moving.len() < source.cluster_ids.len()).then_some(moving);
        // A source with no face goes whole; who saw it, its creator, may see nothing of the target.
        let also_told = who_sees_only_by_creation(&state, source);

        match state
            .photo_store
            .merge_people_moving(source_person_id, payload.target_person_id, moving.as_deref())
        {
            Ok(Some(person)) => {
                emit_photo_event(
                    &state,
                    PhotoEvent::PeopleChanged {
                        asset_id: None,
                        person_ids: vec![source_person_id, person.id],
                        cluster_ids: person.cluster_ids.clone(),
                        reason: "people_merged".to_string(),
                        actor: Some(uid),
                        also_told,
                    },
                );
                (StatusCode::OK, Json(person_as_seen_by(&state, person, uid))).into_response()
            }
            Ok(None) => AppError::not_found("Person not found").into_response(),
            Err(e) => AppError::bad_request(e.to_string()).into_response(),
        }
    })
    .await
}
