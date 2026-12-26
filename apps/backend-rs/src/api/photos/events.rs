//! The photo SSE stream and the `PhotoEvent` emit/match helpers behind it.
//!
//! Split out of the former single `api/photos.rs` (5,364 lines).

use crate::api::error::AppError;
use super::*;

/// The gallery's live updates, for its owner side or a share's visitor
/// (`PhotoAccess`; the share's stream is `shares::shared_gallery_events`).
pub async fn stream_photo_events(
    access: PhotoAccess,
    State(state): State<Arc<crate::api::ApiState>>,
    headers: axum::http::HeaderMap,
    Query(query): Query<PhotoEventsQuery>,
) -> axum::response::Response {
    if let Err(error) = access.require_gallery() {
        return error.into_response();
    }
    if let Some(gallery) = access.shared() {
        return crate::api::shares::shared_gallery_events(state.clone(), gallery, access.uid(), headers, query)
            .await
            .unwrap_or_else(IntoResponse::into_response);
    }
    let uid = access.uid();

    // A stream is a subscriber to every event of the process, and the cost of
    // judging each one for it is its own: how many one user keeps open is
    // bounded (SD-27).
    let slot = match take_photo_stream(&state.photo_streams, uid, PHOTO_STREAMS_PER_USER) {
        Ok(slot) => slot,
        Err(response) => return response,
    };
    let rx = state.event_tx.subscribe();
    let stream = photo_event_stream(state, uid, query, rx).map(move |item| {
        // Held for as long as the stream is.
        let _held = &slot;
        item
    });
    Sse::new(stream)
        .keep_alive(axum::response::sse::KeepAlive::default())
        .into_response()
}

/// How many photo event streams one signed-in user may have open at once: a
/// gallery in a few tabs, with room to spare.
const PHOTO_STREAMS_PER_USER: usize = 16;

/// A place for one more photo event stream of `uid` (SD-27), or the refusal.
fn take_photo_stream(
    open: &crate::api::open_counts::OpenCounts<u32>,
    uid: u32,
    limit: usize,
) -> Result<crate::api::open_counts::OpenSlot<u32>, axum::response::Response> {
    open.take(&[(uid, limit)]).ok_or_else(|| {
        AppError::new(StatusCode::TOO_MANY_REQUESTS, "Too many event streams are open; close one and retry").into_response()
    })
}

pub(crate) fn photo_event_stream(
    state: Arc<crate::api::ApiState>,
    uid: u32,
    query: PhotoEventsQuery,
    rx: tokio::sync::broadcast::Receiver<FsEvent>,
) -> impl Stream<Item = Result<Event, Infallible>> {
    let query = Arc::new(query);
    futures::StreamExt::filter_map(BroadcastStream::new(rx), move |res| {
        let (state, query) = (state.clone(), query.clone());
        async move {
            let event = match res {
                Ok(FsEvent::PhotoUpdate { event }) => event,
                Ok(_) => return None,
                // Fell behind the bus: the view reads everything again (live-sync-photos-2026-12-15.md P1).
                Err(_) => return Some(Ok(crate::api::util::resync_event())),
            };
            // Who hears it is asked of the database, for every open stream
            // and every event: on a thread that may block, in the stream's
            // order (project-review-fixes-2026-12-26.md).
            let heard = tokio::task::spawn_blocking(move || {
                if !photo_event_relevant(&state, uid, &query, &event) {
                    return None;
                }
                photo_event_as_seen_by(&state, uid, &query, event)
            })
            .await;
            let event = match heard {
                Ok(event) => event?,
                Err(error) => {
                    tracing::error!(%error, "a photo event could not be judged for a stream");
                    return None;
                }
            };
            photo_event_for_client(event).map(Ok::<Event, Infallible>)
        }
    })
}

/// What goes out for an event a listener is to hear: the event without what the client is not to
/// read ([`redact_photo_event_for_client`]), or, for a change of who reads what, the word to read
/// everything again (live-sync-tail-2026-12-15.md T4).
pub(crate) fn photo_event_for_client(event: PhotoEvent) -> Option<Event> {
    if matches!(event, PhotoEvent::AccessChanged) {
        return Some(crate::api::util::resync_event());
    }
    Event::default().json_data(redact_photo_event_for_client(event)).ok()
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
            readers: Vec::new(),
        },
        PhotoEvent::AssetsMoved { count, .. } => PhotoEvent::AssetsMoved {
            old_path: String::new(),
            new_path: String::new(),
            count,
        },
        // The gallery reloads the people or the groups on these and reads
        // no id from them; the photo's id stays home (SR-62).
        PhotoEvent::PeopleChanged {
            person_ids,
            cluster_ids,
            reason,
            ..
        } => PhotoEvent::PeopleChanged {
            asset_id: None,
            person_ids,
            cluster_ids,
            reason,
            actor: None,
            also_told: Default::default(),
        },
        PhotoEvent::SimilarityChanged {
            group_id,
            status,
            reason,
            ..
        } => PhotoEvent::SimilarityChanged {
            asset_id: None,
            group_id,
            status,
            reason,
        },
        other => other,
    }
}

pub(crate) fn emit_photo_event(state: &crate::api::ApiState, event: PhotoEvent) {
    crate::common::event::send_photo_event(&state.event_tx, event);
}

pub(crate) fn emit_photo_asset_changed(state: &crate::api::ApiState, asset: &PhotoAsset, reason: crate::common::event::AssetChange) {
    emit_photo_event(state, asset.changed(reason));
}

pub(crate) fn emit_photo_people_changed_for_asset(
    state: &crate::api::ApiState,
    asset_id: Option<i64>,
    reason: &str,
    actor: Option<u32>,
) {
    let (person_ids, cluster_ids) = asset_id
        .map(|id| state.photo_store.face_scope_ids(id))
        .unwrap_or_default();
    emit_photo_event(
        state,
        PhotoEvent::PeopleChanged {
            asset_id,
            person_ids,
            cluster_ids,
            reason: reason.to_string(),
            actor,
            also_told: Default::default(),
        },
    );
}

pub(crate) fn photo_event_relevant(
    state: &crate::api::ApiState,
    uid: u32,
    query: &PhotoEventsQuery,
    event: &PhotoEvent,
) -> bool {
    match event {
        // Who reads what changed: every listener reads again, a share's too (a share shows what its
        // maker reads). It says nothing but that (live-sync-tail-2026-12-15.md T4).
        PhotoEvent::AccessChanged => true,
        // News of the whole library: not to a public share's listener, which
        // sees its own part only (security-review-2026-10-07.md SC-39). Who
        // signed in hears it without the numbers ([`photo_event_as_seen_by`]).
        PhotoEvent::ScanCompleted { .. } | PhotoEvent::DerivativesInvalidated { .. } => {
            query.scope_root.is_none()
        }
        // Directory moves are rare and rewrite many paths at once; every
        // listener reloads rather than reasoning about old/new prefixes here
        // -- except a scoped (public share) listener, who only hears about
        // moves inside its own subtree. What it hears is the signal and no
        // number ([`photo_event_as_seen_by`]).
        PhotoEvent::AssetsMoved {
            old_path, new_path, ..
        } => query.scope_root.as_deref().is_none_or(|root| {
            path_is_under(old_path, root) || path_is_under(new_path, root)
        }),
        PhotoEvent::AssetChanged {
            asset_id,
            virtual_path,
            media_type,
            ..
        } => photo_asset_event_matches(state, uid, query, *asset_id, virtual_path, media_type),
        // Only to whoever could see the photo: that it was there, and when it
        // went, was news to anyone else, and a prefix of their choosing
        // turned it into a test of someone's folder names (SR-62).
        PhotoEvent::AssetDeleted {
            virtual_path,
            media_type,
            readers,
            ..
        } => {
            photo_basic_event_matches(query, virtual_path, media_type)
                && deleted_photo_was_seen_by(state, uid, readers)
        }
        // Whoever made a people change hears it on their own screens, even when they see none of
        // the people it names any more: a person they deleted, a folder with no one in it
        // (live-sync-photos-2026-12-15.md P3). So does whoever else it is for (`AlsoTold`: who saw a
        // person it removed, everyone for a group with no one in it; live-sync-tail-2026-12-15.md T1).
        // Not on a share's stream.
        PhotoEvent::PeopleChanged { actor, also_told, .. }
            if (*actor == Some(uid) || also_told.tells(uid)) && query.scope_root.is_none() =>
        {
            true
        }
        // A share's listener hears of its own photos only: the share's maker
        // seeing the photo was the whole test (SC-39). A similarity change
        // no photo is behind says nothing of the share.
        PhotoEvent::PeopleChanged {
            asset_id: Some(asset_id),
            ..
        }
        | PhotoEvent::SimilarityChanged {
            asset_id: Some(asset_id),
            ..
        } if query
            .scope_root
            .as_deref()
            .is_some_and(|root| !photo_is_under(state, *asset_id, root)) =>
        {
            false
        }
        PhotoEvent::SimilarityChanged { asset_id: None, .. } if query.scope_root.is_some() => false,
        // The same news, one event later, for a photo that is gone; one
        // that is still there, only to who sees it.
        PhotoEvent::PeopleChanged {
            asset_id: Some(asset_id),
            ..
        }
        | PhotoEvent::SimilarityChanged {
            asset_id: Some(asset_id),
            ..
        } if !photo_still_seen_by(state, uid, *asset_id) => false,
        // A change no photo is behind (a person named, renamed or merged, a
        // cluster assigned, a group changed) went to every subscriber with
        // every id in it (security-review-2026-10-06.md SR-94). Only to an
        // admin, and to who sees one of the people or clusters it names. A
        // public share's listener sees only what is inside the share, which
        // these ids say nothing about, so not to it: whoever made the share,
        // an admin too. The share is heard as its maker, so this comes
        // before the admin's pass (SE-37).
        PhotoEvent::PeopleChanged { asset_id: None, .. } if query.scope_root.is_some() => false,
        PhotoEvent::PeopleChanged {
            asset_id: None,
            person_ids,
            cluster_ids,
            ..
        } if !state.is_admin_uid(uid)
            && seen_people_and_clusters(state, uid, person_ids, cluster_ids) == (Vec::new(), Vec::new()) =>
        {
            false
        }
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
            query.tab.as_deref().is_none_or(|tab| tab == "similar")
        }
    }
}

/// The ids among `person_ids` and `cluster_ids` that `uid` sees: a cluster
/// with a face on a photo it sees, a person with such a cluster, or a person
/// with no cluster that it made (an admin sees them all), as
/// `person_has_visible_assets` says (SE-1).
fn seen_people_and_clusters(
    state: &crate::api::ApiState,
    uid: u32,
    person_ids: &[i64],
    cluster_ids: &[i64],
) -> (Vec<i64>, Vec<i64>) {
    let clusters = if cluster_ids.is_empty() {
        HashSet::new()
    } else {
        visible_cluster_ids(state, cluster_ids, uid)
    };
    let people = person_ids
        .iter()
        .copied()
        .filter(|id| match state.photo_store.get_person(*id) {
            Ok(Some(person)) => person_has_visible_assets(state, &person, uid),
            _ => false,
        })
        .collect();
    let clusters = cluster_ids.iter().copied().filter(|id| clusters.contains(id)).collect();
    (people, clusters)
}

/// An event [`photo_event_relevant`] let through, as `uid` hears it, or
/// nothing. The counts of a scan and of dropped derivatives are the whole
/// library's, and a move's count was every photo below the folder, whoever's
/// (security-review-2026-10-07.md SC-64): an admin hears the scan's and the
/// invalidation's; anyone else hears them without. A move is heard as the
/// signal alone, for everyone. Counting what each listener sees below the
/// folder made every rename a scan of the photo catalog for each open stream,
/// on the thread that serves the web API, and anyone could cause it by
/// renaming a folder of their own (SD-27). The gallery reloads on the signal
/// and reads no number from it.
pub(crate) fn photo_event_as_seen_by(
    state: &crate::api::ApiState,
    uid: u32,
    query: &PhotoEventsQuery,
    event: PhotoEvent,
) -> Option<PhotoEvent> {
    let admin = state.is_admin_uid(uid) && query.scope_root.is_none();
    match event {
        PhotoEvent::ScanCompleted { .. } if !admin => Some(PhotoEvent::ScanCompleted { scanned: 0, changed: 0, removed: 0 }),
        PhotoEvent::DerivativesInvalidated { reason, .. } if !admin => {
            Some(PhotoEvent::DerivativesInvalidated { count: 0, reason })
        }
        PhotoEvent::AssetsMoved {
            old_path,
            new_path,
            ..
        } => Some(PhotoEvent::AssetsMoved {
            old_path,
            new_path,
            count: 0,
        }),
        // Never a share's listener, whoever made the share
        // ([`photo_event_relevant`] drops it first; SE-37).
        PhotoEvent::PeopleChanged { asset_id: None, .. } if query.scope_root.is_some() => None,
        other => Some(people_event_as_seen_by(state, uid, other)),
    }
}

/// Whether photo `asset_id` lies at or below `root`.
fn photo_is_under(state: &crate::api::ApiState, asset_id: i64, root: &str) -> bool {
    matches!(state.photo_store.get_asset(asset_id), Ok(Some(asset)) if path_is_under(&asset.virtual_path, root))
}

/// A people change no photo is behind, as `uid` hears it: with only the ids
/// it sees (SR-94). An admin, and every other event, as it is.
pub(crate) fn people_event_as_seen_by(
    state: &crate::api::ApiState,
    uid: u32,
    event: PhotoEvent,
) -> PhotoEvent {
    match event {
        PhotoEvent::PeopleChanged {
            asset_id: None,
            person_ids,
            cluster_ids,
            reason,
            actor,
            also_told,
        } if !state.is_admin_uid(uid) => {
            let (person_ids, cluster_ids) =
                seen_people_and_clusters(state, uid, &person_ids, &cluster_ids);
            PhotoEvent::PeopleChanged {
                asset_id: None,
                person_ids,
                cluster_ids,
                reason,
                actor,
                also_told,
            }
        }
        other => other,
    }
}

/// Whether `uid` could see a photo that is gone, from the readers its file's
/// deletion named: an admin always; anyone else when a name of theirs is
/// among them (`common::acl`). Nothing named: admins only.
fn deleted_photo_was_seen_by(state: &crate::api::ApiState, uid: u32, readers: &[String]) -> bool {
    state.is_admin_uid(uid) || crate::common::acl::names_any(readers, crate::common::acl::Subject::of(uid))
}

/// Whether the photo behind an event is there and `uid` sees it; one that is
/// gone, only an admin (the deletion itself told whoever saw it).
fn photo_still_seen_by(state: &crate::api::ApiState, uid: u32, asset_id: i64) -> bool {
    match state.photo_store.get_asset(asset_id) {
        Ok(Some(asset)) => asset_visible_in_photo_index(state, &asset, uid),
        _ => state.is_admin_uid(uid),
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
            face.counted && face.person_id == Some(person_id)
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
            face.counted && face.effective_cluster_id == Some(cluster_id)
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

    /// security-review-fixes-2026-10-06.md SR-62: a photo's deletion reaches only
    /// who could see it, as its file's deletion named them, and the events
    /// that follow it carry no photo id and reach no one else either.
    #[test]
    fn a_deletion_reaches_only_who_could_see_the_photo() {
        let state = crate::api::test_support::test_state();
        let everywhere = query("/", None);
        let deleted = |readers: &[&str]| PhotoEvent::AssetDeleted {
            asset_id: 5,
            ino: 5,
            file_uuid: "uuid-5".into(),
            virtual_path: "/home/bob/hospital/x.jpg".into(),
            media_type: "image".into(),
            readers: readers.iter().map(|reader| reader.to_string()).collect(),
        };
        let heard = |uid: u32, event: &PhotoEvent| photo_event_relevant(&state, uid, &everywhere, event);
        assert!(heard(20_001, &deleted(&["20001"])), "the owner");
        assert!(!heard(20_002, &deleted(&["20001"])), "someone else, with a prefix of /");
        assert!(!heard(20_002, &deleted(&[])), "nobody named");
        assert!(heard(20_002, &deleted(&["20001", "*"])), "shared with every user");

        // The people and groups that follow: the photo is gone, so no one
        // but an admin; one still there, only who sees it.
        let people = |asset_id: Option<i64>| PhotoEvent::PeopleChanged {
            asset_id,
            person_ids: Vec::new(),
            cluster_ids: Vec::new(),
            reason: "asset_deleted".into(),
            actor: None,
            also_told: Default::default(),
        };
        assert!(!heard(20_002, &people(Some(5))));
        // A change to no photo that names no one: admins only (SR-94).
        assert!(!heard(20_002, &people(None)), "a change that names no one");
        assert!(heard(0, &people(None)));
        crate::api::test_support::seed_photo_asset(&state, 6, "kept.jpg", "image", None);
        let mut kept = (*state.metadata.get_inode(6).unwrap().unwrap()).clone();
        kept.owner_uid = 20_001;
        state.metadata.save_inode(Arc::new(kept)).unwrap();
        let similar = PhotoEvent::SimilarityChanged {
            asset_id: Some(6),
            group_id: None,
            status: None,
            reason: "x".into(),
        };
        assert!(heard(20_001, &similar));
        assert!(!heard(20_002, &similar));
        let sent = serde_json::to_value(redact_photo_event_for_client(similar)).unwrap();
        assert!(sent["asset_id"].is_null(), "{sent}");
        let sent = serde_json::to_value(redact_photo_event_for_client(people(Some(5)))).unwrap();
        assert!(sent["asset_id"].is_null(), "{sent}");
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
                readers: vec!["20002".into()],
            },
            PhotoEvent::AssetsMoved {
                old_path: "/home/bob/hospital".into(),
                new_path: "/home/bob/clinic".into(),
                count: 1,
            },
        ] {
            let json = serde_json::to_string(&redact_photo_event_for_client(event)).unwrap();
            assert!(!json.contains("/home/bob") && !json.contains("uuid-secret"), "{json}");
            assert!(!json.contains("readers") && !json.contains("20002"), "{json}");
        }
    }
}

#[cfg(test)]
mod stream_slot_tests {
    use super::*;

    /// SD-27: one user keeps a bounded number of photo event streams open,
    /// and a closed one gives its place back.
    #[test]
    fn a_user_keeps_a_bounded_number_of_streams() {
        let open = crate::api::open_counts::OpenCounts::default();
        let uid = 4_000_001;
        let first = take_photo_stream(&open, uid, 2).unwrap();
        let second = take_photo_stream(&open, uid, 2).unwrap();
        let refused = take_photo_stream(&open, uid, 2).err().expect("a third is refused");
        assert_eq!(refused.status(), StatusCode::TOO_MANY_REQUESTS);
        // Another user is not held to it.
        let _other = take_photo_stream(&open, uid + 1, 2).unwrap();
        drop(first);
        let third = take_photo_stream(&open, uid, 2).unwrap();
        drop((second, third));
        assert!(open.holds_none(&uid), "nothing left behind");
    }

    /// A stream that fell behind the bus says so first, so the view reads everything again
    /// (live-sync-photos-2026-12-15.md P1); what follows is heard as before.
    #[tokio::test]
    async fn a_stream_that_fell_behind_says_read_everything_again() {
        let state = crate::api::test_support::test_state();
        let (tx, rx) = tokio::sync::broadcast::channel(1);
        let scan = || FsEvent::PhotoUpdate { event: PhotoEvent::ScanCompleted { scanned: 0, changed: 0, removed: 0 } };
        for _ in 0..3 {
            tx.send(scan()).unwrap();
        }
        let query: PhotoEventsQuery = serde_json::from_value(serde_json::json!({})).unwrap();
        let mut stream = Box::pin(photo_event_stream(state, 0, query, rx));
        let first = futures::StreamExt::next(&mut stream).await.unwrap().unwrap();
        assert!(format!("{first:?}").contains("resync"), "{first:?}");
        let next = futures::StreamExt::next(&mut stream).await.unwrap().unwrap();
        assert!(format!("{next:?}").contains("scan_completed"), "{next:?}");
    }
}
