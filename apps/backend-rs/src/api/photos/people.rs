//! People and person groups.
//!
//! Split out of the former single `api/photos.rs` (5,364 lines).

use super::*;

pub async fn list_people(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    match state.photo_store.list_people() {
        Ok(people) => {
            let visible = people
                .into_iter()
                .filter(|person| person_has_visible_assets(&state, person, uid))
                .collect::<Vec<_>>();
            (StatusCode::OK, Json(visible)).into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

pub async fn list_person_groups(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let people = match state.photo_store.list_people() {
        Ok(people) => people,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    let visible_person_ids = people
        .iter()
        .filter(|person| person_has_visible_assets(&state, person, uid))
        .map(|person| person.id)
        .collect::<HashSet<_>>();
    match state.photo_store.list_person_groups() {
        Ok(mut groups) => {
            for group in &mut groups {
                group
                    .members
                    .retain(|person_id| visible_person_ids.contains(person_id));
            }
            (StatusCode::OK, Json(groups)).into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

pub async fn create_person_group(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<CreatePersonGroupRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if !group_members_visible(&state, &payload.members, uid) {
        return (StatusCode::NOT_FOUND, "Person not found").into_response();
    }
    let member_person_ids = payload.members.clone();
    let result = if payload.exclusive_members {
        state
            .photo_store
            .create_person_group_with_exclusive_members(
                payload.name,
                payload.description,
                payload.parent_group_ids,
                payload.members,
            )
    } else {
        state.photo_store.create_person_group(
            payload.name,
            payload.description,
            payload.parent_group_ids,
            payload.members,
        )
    };
    match result {
        Ok(group) => {
            emit_photo_event(
                &state,
                PhotoEvent::PeopleChanged {
                    asset_id: None,
                    person_ids: member_person_ids,
                    cluster_ids: Vec::new(),
                    reason: "person_group_created".to_string(),
                },
            );
            (StatusCode::CREATED, Json(group)).into_response()
        }
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

pub async fn move_people_to_person_group(
    headers: axum::http::HeaderMap,
    Path(group_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<MovePeopleToPersonGroupRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if !group_members_visible(&state, &payload.person_ids, uid) {
        return (StatusCode::NOT_FOUND, "Person not found").into_response();
    }
    match state
        .photo_store
        .move_people_to_person_group(group_id, payload.person_ids.clone())
    {
        Ok(Some(group)) => {
            emit_photo_event(
                &state,
                PhotoEvent::PeopleChanged {
                    asset_id: None,
                    person_ids: payload.person_ids,
                    cluster_ids: Vec::new(),
                    reason: "person_group_members_moved".to_string(),
                },
            );
            (StatusCode::OK, Json(group)).into_response()
        }
        Ok(None) => (StatusCode::NOT_FOUND, "Person group not found").into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

pub async fn unassign_people_from_person_groups(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<MovePeopleToPersonGroupRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if !group_members_visible(&state, &payload.person_ids, uid) {
        return (StatusCode::NOT_FOUND, "Person not found").into_response();
    }
    match state
        .photo_store
        .unassign_people_from_person_groups(payload.person_ids.clone())
    {
        Ok(()) => {
            emit_photo_event(
                &state,
                PhotoEvent::PeopleChanged {
                    asset_id: None,
                    person_ids: payload.person_ids,
                    cluster_ids: Vec::new(),
                    reason: "person_group_members_unassigned".to_string(),
                },
            );
            StatusCode::NO_CONTENT.into_response()
        }
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

pub async fn patch_person_group(
    headers: axum::http::HeaderMap,
    Path(group_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<PatchPersonGroupRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if let Some(members) = payload.members.as_ref() {
        if !group_members_visible(&state, members, uid) {
            return (StatusCode::NOT_FOUND, "Person not found").into_response();
        }
    }
    let member_person_ids = payload.members.as_ref().cloned().unwrap_or_default();
    let result = if payload.exclusive_members {
        state
            .photo_store
            .update_person_group_with_exclusive_members(
                group_id,
                payload.name,
                payload.description,
                payload.parent_group_ids,
                payload.members,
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
            emit_photo_event(
                &state,
                PhotoEvent::PeopleChanged {
                    asset_id: None,
                    person_ids: member_person_ids,
                    cluster_ids: Vec::new(),
                    reason: "person_group_updated".to_string(),
                },
            );
            (StatusCode::OK, Json(group)).into_response()
        }
        Ok(None) => (StatusCode::NOT_FOUND, "Person group not found").into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

pub async fn delete_person_group(
    headers: axum::http::HeaderMap,
    Path(group_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    // Same rule as patch_person_group: the caller must be able to see the
    // people in the group, otherwise the group does not exist for them.
    let uid = extract_uid(&headers);
    let group = match state.photo_store.list_person_groups() {
        Ok(groups) => groups.into_iter().find(|group| group.id == group_id),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    let Some(group) = group else {
        return (StatusCode::NOT_FOUND, "Person group not found").into_response();
    };
    if !group_members_visible(&state, &group.members, uid) {
        return (StatusCode::NOT_FOUND, "Person group not found").into_response();
    }
    match state.photo_store.delete_person_group(group_id) {
        Ok(true) => {
            emit_photo_event(
                &state,
                PhotoEvent::PeopleChanged {
                    asset_id: None,
                    person_ids: Vec::new(),
                    cluster_ids: Vec::new(),
                    reason: "person_group_deleted".to_string(),
                },
            );
            StatusCode::NO_CONTENT.into_response()
        }
        Ok(false) => (StatusCode::NOT_FOUND, "Person group not found").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

pub async fn create_person(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<CreatePersonRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if !clusters_visible(&state, &payload.cluster_ids, uid) {
        return (StatusCode::NOT_FOUND, "Face cluster not found").into_response();
    }
    let result = if payload.is_unnamed {
        state.photo_store.create_unnamed_person(
            payload.display_name,
            payload.aliases,
            payload.cluster_ids,
        )
    } else {
        state
            .photo_store
            .create_person(payload.display_name, payload.aliases, payload.cluster_ids)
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
                },
            );
            (StatusCode::CREATED, Json(person)).into_response()
        }
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

pub async fn patch_person(
    headers: axum::http::HeaderMap,
    Path(person_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<PatchPersonRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if let Some(cluster_ids) = payload.cluster_ids.as_ref() {
        if !clusters_visible(&state, cluster_ids, uid) {
            return (StatusCode::NOT_FOUND, "Face cluster not found").into_response();
        }
    }
    match state.photo_store.update_person(
        person_id,
        payload.display_name,
        payload.aliases,
        payload.primary_cluster_id,
        payload.cluster_ids,
    ) {
        Ok(Some(person)) => {
            emit_photo_event(
                &state,
                PhotoEvent::PeopleChanged {
                    asset_id: None,
                    person_ids: vec![person.id],
                    cluster_ids: person.cluster_ids.clone(),
                    reason: "person_updated".to_string(),
                },
            );
            (StatusCode::OK, Json(person)).into_response()
        }
        Ok(None) => (StatusCode::NOT_FOUND, "Person not found").into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

pub async fn merge_person(
    headers: axum::http::HeaderMap,
    Path(source_person_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<MergePersonRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let people = match state.photo_store.list_people() {
        Ok(people) => people,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    let Some(source_person) = people
        .iter()
        .find(|person| person.id == source_person_id)
        .cloned()
    else {
        return (StatusCode::NOT_FOUND, "Person not found").into_response();
    };
    let Some(target_person) = people
        .iter()
        .find(|person| person.id == payload.target_person_id)
        .cloned()
    else {
        return (StatusCode::NOT_FOUND, "Person not found").into_response();
    };
    if !person_has_visible_assets(&state, &source_person, uid)
        || !person_has_visible_assets(&state, &target_person, uid)
    {
        return (StatusCode::NOT_FOUND, "Person not found").into_response();
    }

    match state
        .photo_store
        .merge_people(source_person_id, payload.target_person_id)
    {
        Ok(Some(person)) => {
            emit_photo_event(
                &state,
                PhotoEvent::PeopleChanged {
                    asset_id: None,
                    person_ids: vec![source_person_id, person.id],
                    cluster_ids: person.cluster_ids.clone(),
                    reason: "people_merged".to_string(),
                },
            );
            (StatusCode::OK, Json(person)).into_response()
        }
        Ok(None) => (StatusCode::NOT_FOUND, "Person not found").into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}
