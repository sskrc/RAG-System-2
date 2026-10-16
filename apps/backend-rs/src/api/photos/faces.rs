//! Face clusters, the actions that reshape them, and the similarity groups.
//!
//! Split out of the former single `api/photos.rs` (5,364 lines).

use super::*;

pub async fn list_face_clusters(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<crate::api::ApiState>>,
    Query(query): Query<ListAssetsQuery>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let page_size = query
        .limit
        .unwrap_or(200)
        .clamp(1, crate::stores::photo_store::FACE_CLUSTERS_PAGE_MAX);
    // Cut in SQL from the clusters the caller sees, so the offsets count no
    // one else's (SR-21).
    let gate = owner_asset_gate(&state, uid);
    let page = fill_page(
        query.offset.unwrap_or(0),
        page_size,
        |offset, limit| state.photo_store.list_visible_face_clusters(limit, offset, &gate),
        |clusters| {
            let ids = clusters.iter().map(|cluster| cluster.id).collect::<Vec<_>>();
            let visible = visible_cluster_ids(&state, &ids, uid);
            let keep = clusters
                .iter()
                .map(|cluster| visible.contains(&cluster.id))
                .collect::<Vec<_>>();
            // Counted over what the caller sees (SR-63).
            let mut shown = clusters_as_seen_by(
                &state,
                clusters.into_iter().filter(|cluster| visible.contains(&cluster.id)).collect(),
                uid,
                &CatalogScope::Everything,
                |asset| asset_visible(&state, asset, uid),
            )
            .into_iter();
            keep.into_iter()
                .map(|kept| if kept { shown.next() } else { None })
                .collect()
        },
    );
    match page {
        Ok((clusters, next_offset, has_more)) => (
            StatusCode::OK,
            Json(FaceClusterPage {
                clusters,
                next_offset,
                has_more,
            }),
        )
            .into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

pub async fn assign_cluster_to_person(
    headers: axum::http::HeaderMap,
    Path(cluster_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<AssignClusterRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    // Seen was not enough: the cluster and the person it goes to are both
    // changed (SR-22).
    if let Err(response) = require_clusters_writable(&state, &[cluster_id], uid) {
        return response;
    }
    // The person it goes to as well: one visible cluster let anyone attach
    // it to any person and read that person back (PA-56).
    if let Err(response) = require_person_writable(&state, payload.person_id, uid) {
        return response;
    }
    match state.photo_store.assign_cluster_to_person(
        payload.person_id,
        cluster_id,
        payload.relation.as_deref().unwrap_or("confirmed"),
    ) {
        Ok(Some(person)) => {
            emit_photo_event(
                &state,
                PhotoEvent::PeopleChanged {
                    asset_id: None,
                    person_ids: vec![person.id],
                    cluster_ids: vec![cluster_id],
                    reason: "cluster_assigned".to_string(),
                },
            );
            (StatusCode::OK, Json(person_as_seen_by(&state, person, uid))).into_response()
        }
        Ok(None) => (StatusCode::NOT_FOUND, "Person not found").into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

pub async fn move_face(
    headers: axum::http::HeaderMap,
    Path(face_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<FaceMoveRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if let Err(response) = require_face_writable(&state, face_id, uid) {
        return response;
    }
    // Into a cluster the caller may write, as a merge or an assignment asks:
    // a face of the caller's own in a cluster it only sees took the cluster
    // out of its owner's hands (security-review-2026-10-07.md SC-63).
    if let Some(cluster_id) = payload.target_cluster_id {
        if let Err(response) = require_clusters_writable(&state, &[cluster_id], uid) {
            return response;
        }
    }
    match state.photo_store.move_face_to_cluster(
        face_id,
        payload.target_cluster_id,
        uid,
        payload.note,
    ) {
        Ok(Some(face)) => {
            emit_photo_people_changed_for_asset(&state, Some(face.asset_id), "face_moved");
            (StatusCode::OK, Json(face)).into_response()
        }
        Ok(None) => (StatusCode::NOT_FOUND, "Face not found").into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

pub async fn mark_not_a_face(
    headers: axum::http::HeaderMap,
    Path(face_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<FaceActionRequest>,
) -> impl IntoResponse {
    face_status_action(headers, face_id, state, "not_a_face", payload.note).await
}

pub(crate) async fn face_status_action(
    headers: axum::http::HeaderMap,
    face_id: i64,
    state: Arc<crate::api::ApiState>,
    status: &str,
    note: Option<String>,
) -> axum::response::Response {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if let Err(response) = require_face_writable(&state, face_id, uid) {
        return response;
    }
    match state
        .photo_store
        .set_face_manual_status(face_id, status, uid, note)
    {
        Ok(Some(face)) => {
            emit_photo_people_changed_for_asset(&state, Some(face.asset_id), "face_status_changed");
            (StatusCode::OK, Json(face)).into_response()
        }
        Ok(None) => (StatusCode::NOT_FOUND, "Face not found").into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

pub async fn list_similarity_groups(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<crate::api::ApiState>>,
    Query(query): Query<SimilarityQuery>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    if !crate::workers::photo_similarity_worker::similarity_enabled(&state.config_store) {
        return (StatusCode::OK, Json(SimilarityGroupPage::<PhotoSimilarityGroupResponse>::disabled()))
            .into_response();
    }
    let uid = extract_uid(&headers);
    let page_size = query
        .limit
        .unwrap_or(50)
        .clamp(1, crate::stores::photo_store::SIMILARITY_GROUPS_PAGE_MAX);
    // Cut in SQL from the groups the caller sees two photos of (SR-21).
    let gate = owner_asset_gate(&state, uid);
    let page = fill_page(
        query.offset.unwrap_or(0),
        page_size,
        |offset, limit| {
            state
                .photo_store
                .list_visible_similarity_groups(query.status.clone(), limit, offset, &gate)
        },
        |groups| {
            groups
                .into_iter()
                .map(|mut group| {
                    group
                        .items
                        .retain(|item| asset_visible_in_photo_index(&state, &item.asset, uid));
                    (group.items.len() >= 2).then(|| similarity_group_response(group))
                })
                .collect()
        },
    );
    match page {
        Ok((groups, next_offset, has_more)) => (
            StatusCode::OK,
            Json(SimilarityGroupPage {
                groups,
                next_offset,
                has_more,
                enabled: true,
            }),
        )
            .into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}
