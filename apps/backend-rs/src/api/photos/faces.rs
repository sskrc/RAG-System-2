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

pub async fn list_cluster_faces(
    headers: axum::http::HeaderMap,
    Path(cluster_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
    Query(query): Query<ListAssetsQuery>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if !clusters_visible(&state, &[cluster_id], uid) {
        return (StatusCode::NOT_FOUND, "Face cluster not found").into_response();
    }

    // Cut in SQL from the faces on photos the caller sees (SD-24).
    let gate = owner_asset_gate(&state, uid);
    let faces = match state.photo_store.list_faces_for_cluster(
        cluster_id,
        &gate,
        query.limit.unwrap_or(300),
        query.offset.unwrap_or(0),
    ) {
        Ok(faces) => faces,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };

    let mut visible_faces = Vec::new();
    for face in faces {
        let asset = match state.photo_store.get_asset(face.asset_id) {
            Ok(Some(asset)) => asset,
            Ok(None) => continue,
            Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
        };
        // The gate already holds the page to these; kept as the second
        // look the other listings have.
        if asset_visible_in_photo_index(&state, &asset, uid) {
            visible_faces.push(PhotoClusterFaceResponse {
                face,
                asset: asset_response(asset),
            });
        }
    }

    (
        StatusCode::OK,
        Json(PhotoClusterFacesResponse {
            faces: visible_faces,
        }),
    )
        .into_response()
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

pub async fn ignore_face(
    headers: axum::http::HeaderMap,
    Path(face_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<FaceActionRequest>,
) -> impl IntoResponse {
    face_status_action(headers, face_id, state, "ignored", payload.note).await
}

pub async fn mark_not_a_face(
    headers: axum::http::HeaderMap,
    Path(face_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<FaceActionRequest>,
) -> impl IntoResponse {
    face_status_action(headers, face_id, state, "not_a_face", payload.note).await
}

pub async fn confirm_face(
    headers: axum::http::HeaderMap,
    Path(face_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<FaceActionRequest>,
) -> impl IntoResponse {
    face_status_action(headers, face_id, state, "confirmed", payload.note).await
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

pub async fn merge_face_clusters(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<MergeClustersRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let mut cluster_ids = payload.source_cluster_ids.clone();
    cluster_ids.push(payload.target_cluster_id);
    // Every face of the sources moves, so every photo they are on is
    // touched (SR-22).
    if let Err(response) = require_clusters_writable(&state, &cluster_ids, uid) {
        return response;
    }
    let target_cluster_id_for_event = payload.target_cluster_id;
    let source_cluster_ids_for_event = payload.source_cluster_ids.clone();
    match state.photo_store.merge_clusters(
        payload.target_cluster_id,
        payload.source_cluster_ids,
        uid,
        payload.note,
    ) {
        Ok(Some(cluster)) => {
            let mut cluster_ids = vec![cluster.id];
            cluster_ids.push(target_cluster_id_for_event);
            cluster_ids.extend(source_cluster_ids_for_event);
            cluster_ids.sort_unstable();
            cluster_ids.dedup();
            emit_photo_event(
                &state,
                PhotoEvent::PeopleChanged {
                    asset_id: None,
                    person_ids: cluster.person_id.into_iter().collect(),
                    cluster_ids,
                    reason: "clusters_merged".to_string(),
                },
            );
            (StatusCode::OK, Json(cluster_as_seen_by(&state, cluster, uid))).into_response()
        }
        Ok(None) => (StatusCode::NOT_FOUND, "Face cluster not found").into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

pub async fn split_faces(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<SplitFacesRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if payload.face_ids.is_empty() {
        return (StatusCode::NOT_FOUND, "Face not found").into_response();
    }
    for face_id in &payload.face_ids {
        if let Err(response) = require_face_writable(&state, *face_id, uid) {
            return response;
        }
    }
    match state
        .photo_store
        .split_faces(payload.face_ids, uid, payload.note)
    {
        Ok(Some(cluster)) => {
            emit_photo_event(
                &state,
                PhotoEvent::PeopleChanged {
                    asset_id: None,
                    person_ids: cluster.person_id.into_iter().collect(),
                    cluster_ids: vec![cluster.id],
                    reason: "faces_split".to_string(),
                },
            );
            (StatusCode::OK, Json(cluster_as_seen_by(&state, cluster, uid))).into_response()
        }
        Ok(None) => (StatusCode::BAD_REQUEST, "No faces selected").into_response(),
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

pub async fn patch_similarity_group(
    headers: axum::http::HeaderMap,
    Path(group_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<PatchSimilarityGroupRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    // Before the write: this used to change the status and only then find
    // that the caller could see none of the photos (PA-57).
    if let Err(response) = require_similarity_group_writable(&state, group_id, uid) {
        return response;
    }
    match state
        .photo_store
        .update_similarity_group_status(group_id, payload.status)
    {
        Ok(Some(mut group)) => {
            emit_photo_event(
                &state,
                PhotoEvent::SimilarityChanged {
                    asset_id: group.representative_asset_id,
                    group_id: Some(group.id),
                    status: Some(group.status.clone()),
                    reason: "similarity_status_changed".to_string(),
                },
            );
            group
                .items
                .retain(|item| asset_visible_in_photo_index(&state, &item.asset, uid));
            if group.items.len() < 2 {
                (StatusCode::NOT_FOUND, "Similarity group not found").into_response()
            } else {
                (StatusCode::OK, Json(similarity_group_response(group))).into_response()
            }
        }
        Ok(None) => (StatusCode::NOT_FOUND, "Similarity group not found").into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

/// A cluster a change answered with, counted over what `uid` sees (SR-63).
fn cluster_as_seen_by(
    state: &crate::api::ApiState,
    cluster: crate::stores::photo_store::PhotoFaceCluster,
    uid: u32,
) -> crate::stores::photo_store::PhotoFaceCluster {
    clusters_as_seen_by(state, vec![cluster], uid, &CatalogScope::Everything, |asset| {
        asset_visible(state, asset, uid)
    })
    .pop()
    .expect("one cluster in, one out")
}
