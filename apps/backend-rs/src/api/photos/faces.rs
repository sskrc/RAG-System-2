//! Face clusters, the actions that reshape them, and the similarity groups.
//!
//! Split out of the former single `api/photos.rs` (5,364 lines).

use crate::api::error::AppError;
use super::*;

/// The gallery's face clusters, a page at a time, for its owner side or a
/// share's visitor (`PhotoAccess`). Cut in SQL from the clusters the reader
/// sees, so the offsets count no one else's (SR-21), and counted over what
/// the reader sees (SR-63): through a share, over the share's photos, in the
/// heavy-read gate (SD-29). The share's gate is its whole rule, so a cluster
/// it returns has a photo the share shows; the owner side asks each
/// cluster's visibility again.
pub async fn list_face_clusters(
    access: PhotoAccess,
    State(state): State<Arc<crate::api::ApiState>>,
    Query(query): Query<PageQuery>,
) -> Result<Json<FaceClusterPage<crate::stores::photo_store::PhotoFaceCluster>>, AppError> {
    access.require_gallery()?;
    let page_size = query
        .limit
        .unwrap_or(200)
        .clamp(1, crate::stores::photo_store::FACE_CLUSTERS_PAGE_MAX);
    let offset = query.offset.unwrap_or(0);
    let access = Arc::new(access);
    let reader = access.clone();
    let (clusters, next_offset, has_more) = access
        .heavy(move || {
            let uid = reader.uid();
            let gate = reader.gate(&state);
            let scope = reader.catalog_scope();
            fill_page(
                offset,
                page_size,
                |offset, limit| state.photo_store.list_visible_face_clusters(limit, offset, &gate),
                |clusters| {
                    let visible = if reader.shared().is_some() {
                        clusters.iter().map(|cluster| cluster.id).collect::<HashSet<_>>()
                    } else {
                        let ids = clusters.iter().map(|cluster| cluster.id).collect::<Vec<_>>();
                        visible_cluster_ids(&state, &ids, uid)
                    };
                    let keep = clusters.iter().map(|cluster| visible.contains(&cluster.id)).collect::<Vec<_>>();
                    let mut shown = clusters_as_seen_by(
                        &state,
                        clusters.into_iter().filter(|cluster| visible.contains(&cluster.id)).collect(),
                        uid,
                        &scope,
                    )
                    .into_iter();
                    keep.into_iter().map(|kept| if kept { shown.next() } else { None }).collect()
                },
            )
            .map_err(|e| AppError::internal(e.to_string()))
        })
        .await?;
    Ok(Json(FaceClusterPage { clusters, next_offset, has_more }))
}

pub async fn assign_cluster_to_person(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(cluster_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<AssignClusterRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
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
        payload.primary,
    ) {
        Ok(Some(person)) => {
            emit_photo_event(
                &state,
                PhotoEvent::PeopleChanged {
                    asset_id: None,
                    person_ids: vec![person.id],
                    cluster_ids: vec![cluster_id],
                    reason: "cluster_assigned".to_string(),
                    actor: Some(uid),
                    also_told: Default::default(),
                },
            );
            (StatusCode::OK, Json(person_as_seen_by(&state, person, uid))).into_response()
        }
        Ok(None) => AppError::not_found("Person not found").into_response(),
        Err(e) => AppError::bad_request(e.to_string()).into_response(),
    }
}

pub async fn move_face(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(face_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<FaceMoveRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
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
    match state.photo_store.move_face_to_cluster(face_id, payload.target_cluster_id) {
        Ok(Some(face)) => {
            emit_photo_people_changed_for_asset(&state, Some(face.asset_id), "face_moved", Some(uid));
            (StatusCode::OK, Json(face)).into_response()
        }
        Ok(None) => AppError::not_found("Face not found").into_response(),
        Err(e) => AppError::bad_request(e.to_string()).into_response(),
    }
}

pub async fn mark_not_a_face(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(face_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> axum::response::Response {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    if let Err(response) = require_face_writable(&state, face_id, uid) {
        return response;
    }
    match state
        .photo_store
        .set_face_manual_status(face_id, crate::stores::photo_store::ManualStatus::NotAFace)
    {
        Ok(Some(face)) => {
            emit_photo_people_changed_for_asset(&state, Some(face.asset_id), "face_status_changed", Some(uid));
            (StatusCode::OK, Json(face)).into_response()
        }
        Ok(None) => AppError::not_found("Face not found").into_response(),
        Err(e) => AppError::bad_request(e.to_string()).into_response(),
    }
}

/// The gallery's groups of similar photos, a page at a time, for its owner
/// side or a share's visitor. Cut in SQL from the groups the reader sees two
/// photos of (SR-21); the key and score are made from the photos the reader
/// sees (SC-62). It scans the photos the reader sees, so it runs in
/// the heavy-read gate (SE-69, as SD-29).
pub async fn list_similarity_groups(
    access: PhotoAccess,
    State(state): State<Arc<crate::api::ApiState>>,
    Query(query): Query<SimilarityQuery>,
) -> Result<Json<SimilarityGroupPage<PhotoSimilarityGroupResponse>>, AppError> {
    access.require_gallery()?;
    if !crate::workers::photo_similarity_worker::similarity_enabled(&state.settings) {
        return Ok(Json(SimilarityGroupPage::disabled()));
    }
    let page_size = query
        .limit
        .unwrap_or(50)
        .clamp(1, crate::stores::photo_store::SIMILARITY_GROUPS_PAGE_MAX);
    let offset = query.offset.unwrap_or(0);
    let status = query.status;
    let access = Arc::new(access);
    let reader = access.clone();
    let (groups, next_offset, has_more) = access
        .heavy(move || {
            let gate = reader.gate(&state);
            fill_page(
                offset,
                page_size,
                |offset, limit| state.photo_store.list_visible_similarity_groups(status.clone(), limit, offset, &gate),
                |groups| {
                    groups
                        .into_iter()
                        .map(|mut group| {
                            group.items.retain(|item| reader.sees(&state, &item.asset));
                            (group.items.len() >= 2).then(|| similarity_group_response(&reader, group))
                        })
                        .collect()
                },
            )
            .map_err(|e| AppError::internal(e.to_string()))
        })
        .await?;
    Ok(Json(SimilarityGroupPage { groups, next_offset, has_more, enabled: true }))
}
