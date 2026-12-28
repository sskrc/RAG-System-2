//! A share's photo view: its scope, the people and faces it shows, and the
//! public photo event streams.

use super::*;
use tokio_stream::wrappers::errors::BroadcastStreamRecvError;

/// A folder filter that no stored path is at or below.
pub(super) const NO_SUCH_FOLDER: &str = "/\0";

/// The scope of a share's root. A root whose path cannot be read has no
/// scope at all: `/` here means the creator's whole library, so it is the
/// answer for the root folder only, never for "no path" and never a guess
/// from the inode's own name (SE-24).
pub(super) fn share_photo_scope_for_inode(
    state: &Arc<ApiState>,
    inode: &crate::common::inode::Inode,
) -> Result<SharePhotoScope, AppError> {
    let virtual_path = share_root_path(state, inode.id)?.ok_or(AppError::not_found("Target file not found or deleted".to_string()))?;
    Ok(SharePhotoScope::Directory { virtual_path })
}

pub(super) fn ensure_photo_feature_enabled(state: &ApiState) -> Result<(), AppError> {
    let enabled = state
        .settings
        .current().photo_explorer_enabled;
    if enabled {
        Ok(())
    } else {
        Err(AppError::not_found("Photo Explorer is disabled".to_string()))
    }
}

// Scope resolution shared by photo-mode endpoints and per-asset detail endpoints.
// Accepts any share kind: album shares scope to album assets, directory shares to
// the subtree, and single-file shares to the file itself (its full path).
pub(crate) fn ensure_photo_share_asset_context(
    state: &Arc<ApiState>,
    token: &str,
    headers: &axum::http::HeaderMap,
) -> Result<(Share, SharePhotoScope), AppError> {
    ensure_photo_feature_enabled(state)?;
    let (share, root) = load_public_share(state, token, Some(headers))?;
    let scope = match root {
        ShareNode::Album(album) => {
            let asset_ids = state
                .photo_store
                .list_album_asset_ids(album.id, album.owner)
                .map_err(|e| AppError::internal(e.to_string()))?
                .into_iter()
                .collect::<HashSet<_>>();
            SharePhotoScope::Album {
                album_id: album.id,
                owner_uid: album.owner,
                asset_ids: Arc::new(asset_ids),
            }
        }
        ShareNode::Inode(inode) => share_photo_scope_for_inode(state, &inode)?,
        ShareNode::Chat(_) => return Err(AppError::not_found("Photo not found".to_string())),
    };
    Ok((share, scope))
}

pub(crate) fn share_relative_photo_path(root: &SharePhotoScope, asset: &PhotoAsset) -> String {
    let Some(directory_path) = root.directory_path() else {
        return asset.filename.clone();
    };
    let root_path = directory_path.trim_end_matches('/');
    let asset_path = asset.virtual_path.as_str();
    if root_path.is_empty() || root_path == "/" {
        return asset_path.trim_start_matches('/').to_string();
    }
    if asset_path == root_path {
        return asset.filename.clone();
    }
    // An asset whose path is not below the root (a hard link's first name)
    // is shown by its file name, never by the path that names the creator's
    // folders.
    asset_path
        .strip_prefix(&format!("{root_path}/"))
        .map(|inside| inside.trim_start_matches('/').to_string())
        .unwrap_or_else(|| asset.filename.clone())
}

/// A shared file's photo preview: the file's own route from the share's root.
pub(super) fn public_share_preview_url(token: &str, file_uuid: &str) -> String {
    crate::api::file_access::file_url(Some(token), file_uuid, "preview")
}

/// What a share's photo listing may show, as SQL: the creator's index rules
/// and visibility, and the share's scope.
pub(crate) fn share_asset_gate(
    state: &ApiState,
    root: &SharePhotoScope,
    uid: u32,
) -> crate::stores::photo_store::AssetGate {
    crate::services::photo_visibility::asset_gate(state, uid, root.as_catalog_scope())
}

/// Run `work` on a worker thread inside the heavy-read gate, for a photo
/// listing of a share that scans the share's photos. A share link reaches it
/// without an account; run on an async worker, a few requests at once held
/// them all (SD-29, as SC-10 for the people).
pub(crate) async fn share_heavy_read<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    let Some(slot) = crate::common::heavy_read::enter().await else {
        return Err(AppError::new(StatusCode::SERVICE_UNAVAILABLE, "Too many large reads at once; try again shortly".to_string()));
    };
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        work()
    })
    .await
    .map_err(|e| AppError::internal(e.to_string()))?
}

pub(super) fn face_visible_for_share(
    state: &ApiState,
    root: &SharePhotoScope,
    face_id: i64,
    uid: u32,
) -> bool {
    let face = match state.photo_store.get_face(face_id) {
        Ok(Some(face)) => face,
        _ => return false,
    };
    match state.photo_store.get_asset(face.asset_id) {
        Ok(Some(asset)) => photo_asset_visible_for_share(state, root, &asset, uid),
        _ => false,
    }
}

pub(crate) async fn resolve_public_photo_face_thumbnail_id(
    state: &Arc<ApiState>,
    root: &SharePhotoScope,
    face_ref_id: i64,
    uid: u32,
) -> Result<Option<i64>, AppError> {
    if face_visible_for_share(state, root, face_ref_id, uid) {
        return Ok(Some(face_ref_id));
    }

    if let Ok(Some(asset)) = state.photo_store.get_asset(face_ref_id) {
        if photo_asset_visible_for_share(state, root, &asset, uid) {
            let faces = state
                .photo_store
                .list_asset_faces(asset.id)
                .map_err(|e| AppError::internal(e.to_string()))?;
            if let Some(face) = faces
                .into_iter()
                .find(|face| face_visible_for_share(state, root, face.id, uid))
            {
                return Ok(Some(face.id));
            }
        }
    }

    // A cluster's representative, as SQL picks it within the share: the
    // scan of 500 clusters and 1,000 faces ran for every unauthenticated
    // request (security-review-fixes-2026-10-06.md SR-58).
    // It reads the share's photos, so it waits with the share's other large
    // reads; a face or a photo of the share is answered above, without it
    // (project-review-fixes-2026-12-26.md).
    let (state, root) = (state.clone(), root.clone());
    share_heavy_read(move || {
        state
            .photo_store
            .representative_face_in_scope(
                face_ref_id,
                Some(uid),
                crate::services::photo_visibility::asset_visibility_filter(&state, uid),
                &root.as_catalog_scope(),
            )
            .map_err(|e| AppError::internal(e.to_string()))
    })
    .await
}

pub(super) fn build_share_person_summaries(
    state: &ApiState,
    root: &SharePhotoScope,
    uid: u32,
) -> Result<HashMap<i64, SharePersonSummary>, AppError> {
    // 共有スコープと可視性は SQL 述語で落とす。顔は残った
    // 写真の分を 1 本の SQL でまとめて引く (SC-10)。
    let asset_ids: Vec<i64> = state
        .photo_store
        .list_assets_for_index_catalog_visible(
            Some(uid),
            crate::services::photo_visibility::asset_visibility_filter(state, uid),
            &root.as_catalog_scope(),
        )
        .map_err(|e| AppError::internal(e.to_string()))?
        .into_iter()
        .map(|asset| asset.id)
        .collect();
    let mut faces_by_asset = state
        .photo_store
        .list_faces_for_assets(&asset_ids)
        .map_err(|e| AppError::internal(e.to_string()))?;

    let mut summaries: HashMap<i64, SharePersonSummary> = HashMap::new();
    let mut seen_asset_ids: HashMap<i64, HashSet<i64>> = HashMap::new();

    for asset_id in asset_ids {
        let faces = faces_by_asset.remove(&asset_id).unwrap_or_default();
        for face in faces {
            if !face.counted {
                continue;
            }
            let Some(person_id) = face.person_id else {
                continue;
            };

            let summary = summaries.entry(person_id).or_default();
            let seen_assets = seen_asset_ids.entry(person_id).or_default();
            if seen_assets.insert(asset_id) {
                summary.asset_count += 1;
            }
            summary.face_count += 1;
            if summary.representative_face_id.is_none() {
                summary.representative_face_id = Some(face.id);
            }

            if let Some(cluster_id) = face.effective_cluster_id {
                if !summary.cluster_ids.contains(&cluster_id) {
                    summary.cluster_ids.push(cluster_id);
                }
                if summary.primary_cluster_id.is_none() {
                    summary.primary_cluster_id = Some(cluster_id);
                }
            }
        }
    }

    Ok(summaries)
}

/// [`build_share_person_summaries`] off the async workers and inside the
/// heavy-read gate: it reads every photo of the share and its faces, and a
/// share link reaches it without an account. Run on a worker thread, a few
/// requests at once stalled the whole web API (security-review-2026-10-07.md
/// SC-10).
pub(crate) async fn share_person_summaries(
    state: &Arc<ApiState>,
    root: &SharePhotoScope,
    uid: u32,
) -> Result<HashMap<i64, SharePersonSummary>, AppError> {
    let (state, root) = (state.clone(), root.clone());
    share_heavy_read(move || build_share_person_summaries(&state, &root, uid)).await
}

pub(crate) fn person_for_share_response(mut person: PhotoPerson, summary: &SharePersonSummary) -> PhotoPerson {
    person.representative_face_id = summary.representative_face_id;
    person.primary_cluster_id = summary.primary_cluster_id;
    person.cluster_ids = summary.cluster_ids.clone();
    person.asset_count = summary.asset_count;
    person.face_count = summary.face_count;
    person
}

/// The people `query` names among the share's people
/// ([`crate::stores::photo_store::PhotoStore::people_named`]), each as the
/// share shows them.
pub(crate) fn people_named_in_share(
    state: &ApiState,
    summaries: &HashMap<i64, SharePersonSummary>,
    query: &str,
) -> Vec<PhotoPerson> {
    state
        .photo_store
        .people_named(query, |ids| ids.iter().copied().filter(|id| summaries.contains_key(id)).collect())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|id| {
            let person = state.photo_store.get_person(id).ok().flatten()?;
            summaries.get(&id).map(|summary| person_for_share_response(person, summary))
        })
        .collect()
}

/// How often a public stream looks at its share again. A deleted share also
/// tells them to look at once ([`announce_shares_changed`]).
#[cfg(not(test))]
pub(super) const SHARE_STREAM_RECHECK: std::time::Duration = std::time::Duration::from_secs(30);
#[cfg(test)]
pub(super) const SHARE_STREAM_RECHECK: std::time::Duration = std::time::Duration::from_millis(200);

/// What a public stream tells of, which says what it is held to.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum StreamOf {
    /// The share's gallery: the photo explorer is on and photo mode allowed.
    Photos,
    /// What the share points at: a folder, a file, a conversation. These were
    /// held to the photos' conditions too, which a shared conversation never
    /// meets, so its stream was cut at every look (share-live-2026-12-28.md).
    Share,
}

/// Whether a share still lets its visitor in: the checks that opened the
/// stream, asked again. The share is there, not expired, sharing is on, the
/// visitor's unlock cookie still matches the password, and what the share
/// points at is still there for its creator (the album, the conversation, or
/// the shared folder as they see it); and a gallery's own (`StreamOf::Photos`).
pub(super) fn share_still_open(
    state: &Arc<ApiState>,
    token: &str,
    headers: &axum::http::HeaderMap,
    of: StreamOf,
) -> bool {
    if of == StreamOf::Photos && ensure_photo_feature_enabled(state).is_err() {
        return false;
    }
    load_public_share(state, token, Some(headers)).is_ok_and(|(share, _)| of == StreamOf::Share || share.allow_photo_mode)
}

/// Resolves once the share the stream was opened on no longer lets the
/// visitor in: at the next look after a deletion (at once) or the periodic
/// one.
pub(super) async fn public_share_closed(state: Arc<ApiState>, token: String, headers: axum::http::HeaderMap, of: StreamOf) {
    let mut changed = state.sharing.subscribe();
    let mut recheck = tokio::time::interval_at(
        tokio::time::Instant::now() + SHARE_STREAM_RECHECK,
        SHARE_STREAM_RECHECK,
    );
    recheck.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = recheck.tick() => {}
            // Lagged or not, look; the sender lives as long as the process.
            _ = changed.recv() => {}
        }
        if !share_still_open(&state, &token, &headers, of) {
            return;
        }
    }
}

/// `response`, with an SSE body cut off when its public share stops letting
/// the visitor in, and holding `slot` for as long as the body lives. The
/// public routes have no session to bind a stream to (`auth.rs`
/// `end_streams_with_session`), so the share is what it is held to
/// (SD-74).
pub(crate) fn end_stream_with_share(
    response: axum::response::Response,
    state: Arc<ApiState>,
    token: String,
    headers: axum::http::HeaderMap,
    slot: PublicStreamSlot,
    of: StreamOf,
) -> axum::response::Response {
    let is_stream = response
        .headers()
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.starts_with("text/event-stream"));
    if !is_stream {
        return response;
    }
    let (parts, body) = response.into_parts();
    let ended = futures::StreamExt::take_until(
        body.into_data_stream(),
        Box::pin(public_share_closed(state, token, headers, of)),
    );
    let body = tokio_stream::StreamExt::map(ended, move |chunk| {
        let _held = &slot;
        chunk
    });
    axum::response::Response::from_parts(parts, axum::body::Body::from_stream(body))
}

/// Whether an album share's visitor may hear of `event`: for a photo that is
/// in the album *now* and that its creator still sees, not the album as it
/// was when the stream opened (a photo taken out of the album, or one the
/// creator can no longer see, went on being announced). A deletion is also
/// told for a photo the album had when the stream opened, since the visitor's
/// gallery holds it.
/// Whether the owner's news `received` tells the visitor of album `album_id` to read it again:
/// a change to that album, or news lost by falling behind (code-leftovers-2026-12-20.md L13).
/// The owner's other albums, their other news and other users' are not the visitor's.
pub(super) fn album_news_reads_again(
    owner_uid: u32,
    album_id: i64,
    received: &Result<(u32, crate::common::user_news::UserNewsItem), BroadcastStreamRecvError>,
) -> bool {
    use crate::common::user_news::UserNewsItem;
    match received {
        Ok((uid, UserNewsItem::Photos { album_id: Some(changed), .. })) => *uid == owner_uid && *changed == album_id,
        Ok(_) => false,
        Err(_) => true,
    }
}

pub(super) fn album_event_relevant(
    state: &Arc<ApiState>,
    album_id: i64,
    owner_uid: u32,
    opened_with: &HashSet<i64>,
    event: &PhotoEvent,
) -> bool {
    let in_album_and_seen = |asset_id: i64| {
        state
            .photo_store
            .album_has_asset(album_id, owner_uid, asset_id)
            .unwrap_or(false)
            && state
                .photo_store
                .get_asset(asset_id)
                .ok()
                .flatten()
                .is_some_and(|asset| crate::services::photo_visibility::asset_visible_in_photo_index(state, &asset, owner_uid))
    };
    match event {
        PhotoEvent::AssetChanged { asset_id, .. } => in_album_and_seen(*asset_id),
        PhotoEvent::AssetDeleted { asset_id, .. } => opened_with.contains(asset_id),
        // A people change no photo is behind names people and clusters
        // of anyone's photos, nothing of the album's
        // (security-review-2026-10-06.md SR-94).
        PhotoEvent::PeopleChanged { asset_id, .. } => asset_id.is_some_and(in_album_and_seen),
        // The album's photos only: a change no photo is behind, a scan,
        // a folder moved or the derivatives dropped are the library's
        // news, with its numbers (security-review-2026-10-07.md SC-39,
        // SC-64). The album's own photos announce themselves as they
        // change.
        PhotoEvent::SimilarityChanged { asset_id, .. } => asset_id.is_some_and(in_album_and_seen),
        PhotoEvent::ScanCompleted { .. }
        | PhotoEvent::AssetsMoved { .. }
        | PhotoEvent::DerivativesInvalidated { .. } => false,
        // The album shows what its owner reads, which may have changed: the visitor reads it again,
        // told nothing else (live-sync-tail-2026-12-15.md T4).
        PhotoEvent::AccessChanged => true,
    }
}

/// A shared gallery's photo event stream (`photos::events::stream_photo_events`
/// answers a share's visitor with it). It is counted by the share and the
/// address (`PublicStreamSlot`), not by the creator's own gallery's slots
/// (SE-57), and ends when the share stops letting the visitor in (SD-74).
pub(crate) async fn shared_gallery_events(
    state: Arc<ApiState>,
    gallery: &crate::api::photos::access::SharedGallery,
    creator: u32,
    headers: axum::http::HeaderMap,
    mut query: crate::api::photos::PhotoEventsQuery,
) -> Result<axum::response::Response, AppError> {
    let token = gallery.token.clone();
    let root = gallery.scope.clone();
    let slot = state.share_streams.take(&token, &headers)?;
    if let Some((directory_path, scope)) = share_scope::scope_photo_directory(&root, creator) {
        // Anonymous viewers may not choose what the stream covers: their own
        // `dir_prefixes` would otherwise be OR-ed with the share root.
        query.dir_prefixes = None;
        query.scope_root = Some(directory_path.clone());
        query.dir_prefix = Some(directory_path);
        // Not the owner side's slot: that is one of the creator's own
        // gallery (16 a user), and a visitor's stream is counted by the
        // share and the address (`slot`) alone (SE-57).
        let stream = crate::api::photos::photo_event_stream(
            state.clone(),
            scope.owner_uid(),
            query,
            state.event_tx.subscribe(),
        );
        let response = Sse::new(stream)
            .keep_alive(axum::response::sse::KeepAlive::default())
            .into_response();
        return Ok(end_stream_with_share(response, state, token, headers, slot, StreamOf::Photos));
    }

    let SharePhotoScope::Album { album_id, owner_uid, asset_ids } = root else {
        unreachable!();
    };
    // The photos' news comes on the tree's stream; the album's own (its photos added or taken
    // out, its name, its cover) on its owner's news, which names the album. Hearing that, or
    // falling behind on either, the visitor reads the album again (code-leftovers-2026-12-20.md
    // L13). The photos added since the link was opened join those whose deletion is passed on.
    enum Heard {
        Tree(Result<FsEvent, BroadcastStreamRecvError>),
        News(Result<(u32, crate::common::user_news::UserNewsItem), BroadcastStreamRecvError>),
    }
    let tree = BroadcastStream::new(state.event_tx.subscribe()).map(Heard::Tree);
    let news = BroadcastStream::new(state.user_news.subscribe()).map(Heard::News);
    let event_state = state.clone();
    let mut known = (*asset_ids).clone();
    let stream = tree.merge(news).filter_map(move |heard| {
        let event = match heard {
            Heard::Tree(Ok(FsEvent::PhotoUpdate { event })) => event,
            Heard::Tree(Ok(_)) => return None,
            Heard::Tree(Err(_)) => return Some(Ok(crate::api::util::resync_event())),
            Heard::News(received) => {
                if !album_news_reads_again(owner_uid, album_id, &received) {
                    return None;
                }
                if let Ok(ids) = event_state.photo_store.list_album_asset_ids(album_id, owner_uid) {
                    known.extend(ids);
                }
                return Some(Ok(crate::api::util::resync_event()));
            }
        };
        if !album_event_relevant(&event_state, album_id, owner_uid, &known, &event) {
            return None;
        }
        crate::api::photos::photo_event_for_client(event).map(Ok::<Event, Infallible>)
    });
    let response = Sse::new(stream)
        .keep_alive(axum::response::sse::KeepAlive::default())
        .into_response();
    Ok(end_stream_with_share(response, state, token, headers, slot, StreamOf::Photos))
}
