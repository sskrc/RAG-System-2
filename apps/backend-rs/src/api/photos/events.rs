//! The photo SSE stream and the `PhotoEvent` emit/match helpers behind it.
//!
//! Split out of the former single `api/photos.rs` (5,364 lines).

use super::*;

pub async fn stream_photo_events(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<crate::api::ApiState>>,
    Query(query): Query<PhotoEventsQuery>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }

    let uid = extract_uid(&headers);
    let rx = state.event_tx.subscribe();
    let stream = photo_event_stream(state, uid, query, rx);
    Sse::new(stream)
        .keep_alive(axum::response::sse::KeepAlive::default())
        .into_response()
}

pub(crate) fn photo_event_stream(
    state: Arc<crate::api::ApiState>,
    uid: u32,
    query: PhotoEventsQuery,
    rx: tokio::sync::broadcast::Receiver<FsEvent>,
) -> impl Stream<Item = Result<Event, Infallible>> {
    BroadcastStream::new(rx).filter_map(move |res| {
        let state = state.clone();
        let query = query.clone();
        let Ok(FsEvent::PhotoUpdate { event }) = res else {
            return None;
        };
        if !photo_event_relevant(&state, uid, &query, &event) {
            return None;
        }
        Event::default()
            .json_data(redact_photo_event_for_client(event))
            .ok()
            .map(Ok::<Event, Infallible>)
    })
}

/// What leaves the server on a photo SSE stream. The gallery acts on ids and
/// event kinds only (drop this asset, reload the listing); paths and uuids
/// are matched on above and then removed, so an event that is relevant to a
/// subscriber -- a deletion, a folder move -- does not also tell them where
/// the file lived.
pub(crate) fn redact_photo_event_for_client(event: PhotoEvent) -> PhotoEvent {
    match event {
        PhotoEvent::AssetChanged {
            asset_id,
            ino,
            media_type,
            status,
            reason,
            ..
        } => PhotoEvent::AssetChanged {
            asset_id,
            ino,
            file_uuid: String::new(),
            virtual_path: String::new(),
            media_type,
            status,
            reason,
        },
        PhotoEvent::AssetDeleted {
            asset_id,
            ino,
            media_type,
            ..
        } => PhotoEvent::AssetDeleted {
            asset_id,
            ino,
            file_uuid: String::new(),
            virtual_path: String::new(),
            media_type,
        },
        PhotoEvent::AssetsMoved { count, .. } => PhotoEvent::AssetsMoved {
            old_path: String::new(),
            new_path: String::new(),
            count,
        },
        other => other,
    }
}

pub(crate) fn emit_photo_event(state: &crate::api::ApiState, event: PhotoEvent) {
    let _ = state.event_tx.send(FsEvent::PhotoUpdate { event });
}

pub(crate) fn emit_photo_asset_changed(state: &crate::api::ApiState, asset: &PhotoAsset, reason: &str) {
    emit_photo_event(state, photo_asset_changed_event(asset, reason));
}

pub(crate) fn emit_photo_asset_deleted(state: &crate::api::ApiState, asset: &PhotoAsset) {
    emit_photo_event(
        state,
        PhotoEvent::AssetDeleted {
            asset_id: asset.id,
            ino: asset.ino,
            file_uuid: asset.file_uuid.clone(),
            virtual_path: asset.virtual_path.clone(),
            media_type: asset.media_type.clone(),
        },
    );
}

pub(crate) fn photo_asset_changed_event(asset: &PhotoAsset, reason: &str) -> PhotoEvent {
    PhotoEvent::AssetChanged {
        asset_id: asset.id,
        ino: asset.ino,
        file_uuid: asset.file_uuid.clone(),
        virtual_path: asset.virtual_path.clone(),
        media_type: asset.media_type.clone(),
        status: asset.photo_index_status.clone(),
        reason: reason.to_string(),
    }
}

pub(crate) fn emit_photo_people_changed_for_asset(
    state: &crate::api::ApiState,
    asset_id: Option<i64>,
    reason: &str,
) {
    let (person_ids, cluster_ids) = asset_id
        .map(|id| photo_face_scope_ids(state, id))
        .unwrap_or_default();
    emit_photo_event(
        state,
        PhotoEvent::PeopleChanged {
            asset_id,
            person_ids,
            cluster_ids,
            reason: reason.to_string(),
        },
    );
}

pub(crate) fn photo_face_scope_ids(state: &crate::api::ApiState, asset_id: i64) -> (Vec<i64>, Vec<i64>) {
    let faces = state
        .photo_store
        .list_asset_faces(asset_id)
        .unwrap_or_default();
    let mut person_ids = faces
        .iter()
        .filter_map(|face| face.person_id)
        .collect::<Vec<_>>();
    person_ids.sort_unstable();
    person_ids.dedup();

    let mut cluster_ids = faces
        .iter()
        .filter(|face| face.manual_status != "not_a_face" && face.manual_status != "ignored")
        .filter_map(|face| face.effective_cluster_id.or(face.cluster_id))
        .collect::<Vec<_>>();
    cluster_ids.sort_unstable();
    cluster_ids.dedup();
    (person_ids, cluster_ids)
}

pub(crate) fn photo_event_relevant(
    state: &crate::api::ApiState,
    uid: u32,
    query: &PhotoEventsQuery,
    event: &PhotoEvent,
) -> bool {
    match event {
        PhotoEvent::ScanCompleted { .. } => true,
        // Directory moves are rare and rewrite many paths at once; every
        // listener reloads rather than reasoning about old/new prefixes here
        // -- except a scoped (public share) listener, who only hears about
        // moves inside its own subtree.
        PhotoEvent::AssetsMoved {
            old_path, new_path, ..
        } => query.scope_root.as_deref().is_none_or(|root| {
            path_is_under(old_path, root) || path_is_under(new_path, root)
        }),
        // Same shape: every asset's derivative status changed at once.
        PhotoEvent::DerivativesInvalidated { .. } => true,
        PhotoEvent::AssetChanged {
            asset_id,
            virtual_path,
            media_type,
            ..
        } => photo_asset_event_matches(state, uid, query, *asset_id, virtual_path, media_type),
        PhotoEvent::AssetDeleted {
            virtual_path,
            media_type,
            ..
        } => photo_basic_event_matches(query, virtual_path, media_type),
        PhotoEvent::PeopleChanged {
            person_ids,
            cluster_ids,
            ..
        } => {
            let tab = query.tab.as_deref().unwrap_or_default();
            if tab != "people" && query.person_id.is_none() && query.cluster_id.is_none() {
                return true;
            }
            if let Some(person_id) = query.person_id {
                if !person_ids.is_empty() && !person_ids.contains(&person_id) {
                    return false;
                }
            }
            if let Some(cluster_id) = query.cluster_id {
                if !cluster_ids.is_empty() && !cluster_ids.contains(&cluster_id) {
                    return false;
                }
            }
            true
        }
        PhotoEvent::SimilarityChanged { .. } => {
            !query.tab.as_deref().is_some_and(|tab| tab != "similar")
        }
    }
}

pub(crate) fn photo_asset_event_matches(
    state: &crate::api::ApiState,
    uid: u32,
    query: &PhotoEventsQuery,
    asset_id: i64,
    virtual_path: &str,
    media_type: &str,
) -> bool {
    let tab = query.tab.as_deref().unwrap_or_default();
    if matches!(tab, "people" | "similar")
        && query.person_id.is_none()
        && query.cluster_id.is_none()
    {
        return false;
    }
    if !photo_basic_event_matches(query, virtual_path, media_type) {
        return false;
    }

    if let Some(person_id) = query.person_id {
        let faces = state
            .photo_store
            .list_asset_faces(asset_id)
            .unwrap_or_default();
        if !faces.iter().any(|face| {
            face.manual_status != "not_a_face"
                && face.manual_status != "ignored"
                && face.person_id == Some(person_id)
        }) {
            return false;
        }
    }

    if let Some(cluster_id) = query.cluster_id {
        let faces = state
            .photo_store
            .list_asset_faces(asset_id)
            .unwrap_or_default();
        if !faces.iter().any(|face| {
            face.manual_status != "not_a_face"
                && face.manual_status != "ignored"
                && face.effective_cluster_id.or(face.cluster_id) == Some(cluster_id)
        }) {
            return false;
        }
    }

    state
        .photo_store
        .get_asset(asset_id)
        .ok()
        .flatten()
        .is_some_and(|asset| asset_visible_in_photo_index(state, &asset, uid))
}

pub(crate) fn photo_basic_event_matches(
    query: &PhotoEventsQuery,
    virtual_path: &str,
    media_type: &str,
) -> bool {
    if query
        .media_type
        .as_deref()
        .is_some_and(|current_media_type| {
            current_media_type != "all" && current_media_type != media_type
        })
    {
        return false;
    }

    // The server-set scope is an AND over everything else: the prefixes a
    // client sends may narrow a public share's stream, never widen it.
    if let Some(root) = query.scope_root.as_deref() {
        if !path_is_under(virtual_path, root) {
            return false;
        }
    }

    let dir_prefixes = photo_event_dir_prefixes(query);
    if dir_prefixes.is_empty() || dir_prefixes.iter().any(|prefix| prefix == "/") {
        return true;
    }
    dir_prefixes
        .iter()
        .any(|prefix| path_is_under(virtual_path, prefix))
}

fn path_is_under(virtual_path: &str, prefix: &str) -> bool {
    let prefix = prefix.trim_end_matches('/');
    prefix.is_empty()
        || virtual_path == prefix
        || virtual_path.starts_with(&format!("{prefix}/"))
}

pub(crate) fn photo_event_dir_prefixes(query: &PhotoEventsQuery) -> Vec<String> {
    let mut values = Vec::new();
    if let Some(prefix) = query.dir_prefix.as_deref() {
        values.push(prefix.to_string());
    }
    if let Some(prefixes) = query.dir_prefixes.as_deref() {
        values.extend(
            prefixes
                .split(',')
                .map(|part| part.trim().to_string())
                .filter(|part| !part.is_empty()),
        );
    }
    values
}

#[cfg(test)]
mod scope_tests {
    use super::*;

    fn query(prefixes: &str, scope_root: Option<&str>) -> PhotoEventsQuery {
        let mut query: PhotoEventsQuery =
            serde_json::from_value(serde_json::json!({ "dir_prefixes": prefixes })).unwrap();
        query.scope_root = scope_root.map(str::to_string);
        query
    }

    #[test]
    fn client_prefixes_cannot_widen_a_scoped_stream() {
        let scoped = query("/", Some("/home/alice/trips"));
        assert!(photo_basic_event_matches(&scoped, "/home/alice/trips/a.jpg", "image"));
        assert!(!photo_basic_event_matches(&scoped, "/home/bob/private/b.jpg", "image"));
        assert!(!photo_basic_event_matches(&scoped, "/home/alice/tripsX/c.jpg", "image"));
        // Unscoped (a signed-in user's own gallery) keeps the old meaning.
        assert!(photo_basic_event_matches(&query("/", None), "/home/bob/b.jpg", "image"));
    }

    #[test]
    fn a_scoped_stream_hears_only_moves_inside_its_subtree() {
        let state = crate::api::test_support::test_state();
        let scoped = query("", Some("/home/alice/trips"));
        let moved = |old: &str, new: &str| PhotoEvent::AssetsMoved {
            old_path: old.into(),
            new_path: new.into(),
            count: 3,
        };
        assert!(!photo_event_relevant(&state, 1000, &scoped, &moved("/home/bob/old", "/home/bob/new")));
        assert!(photo_event_relevant(&state, 1000, &scoped, &moved("/home/alice/trips/a", "/home/alice/trips/b")));
    }

    #[test]
    fn events_leave_without_paths_or_uuids() {
        for event in [
            PhotoEvent::AssetDeleted {
                asset_id: 1,
                ino: 2,
                file_uuid: "uuid-secret".into(),
                virtual_path: "/home/bob/hospital/x.jpg".into(),
                media_type: "image".into(),
            },
            PhotoEvent::AssetsMoved {
                old_path: "/home/bob/hospital".into(),
                new_path: "/home/bob/clinic".into(),
                count: 1,
            },
        ] {
            let json = serde_json::to_string(&redact_photo_event_for_client(event)).unwrap();
            assert!(!json.contains("/home/bob") && !json.contains("uuid-secret"), "{json}");
        }
    }
}
