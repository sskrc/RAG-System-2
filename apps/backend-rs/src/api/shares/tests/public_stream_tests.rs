use super::*;
use crate::api::test_support::{make_inode, seed_photo_asset, test_state};
use crate::common::inode::FileKind;
use crate::common::metadata::ROOT_INODE;
use axum::body::Body;
use tower::ServiceExt;

fn from(address: &str) -> axum::http::HeaderMap {
    let mut headers = axum::http::HeaderMap::new();
    headers.insert("x-rag-client-address", address.parse().unwrap());
    headers
}

fn share(token: &str, target: ShareTarget, password_hash: Option<String>) -> Share {
    Share {
        token: token.to_string(),
        target,
        password_hash,
        expires_at: None,
        created_at: 0,
        created_by: 20_001,
        allow_write: false,
        allow_photo_mode: true,
    }
}

async fn open(state: &Arc<ApiState>, token: &str, cookie: Option<&str>) -> axum::response::Response {
    let mut request = axum::http::Request::get(format!("/api/v1/public/shares/{token}/photos/events"));
    if let Some(cookie) = cookie {
        request = request.header(axum::http::header::COOKIE, cookie);
    }
    crate::api::build_router(state.clone())
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap()
}

/// Whether the body of `response` ends within a few seconds (a stream
/// with nothing to say otherwise keeps open).
async fn ends_within(response: axum::response::Response, secs: u64) -> bool {
    let mut data = response.into_body().into_data_stream();
    tokio::time::timeout(std::time::Duration::from_secs(secs), async {
        while futures::StreamExt::next(&mut data).await.is_some() {}
    })
    .await
    .is_ok()
}

fn seed_folder_share(state: &Arc<ApiState>, token: &str, password_hash: Option<String>) {
    let mut inode = make_inode(2, ROOT_INODE, "pics", FileKind::Directory, 20_001);
    inode.mode = 0o755;
    state.metadata.save_inode(Arc::new(inode)).unwrap();
    state.metadata.link_child(ROOT_INODE, "pics", 2).unwrap();
    state.system.create_share(share(token, ShareTarget::Tree(2), password_hash)).unwrap();
}

/// SD-74: a stream that was open on a share ends when the share is
/// deleted, at once.
#[tokio::test]
async fn a_folder_stream_ends_when_its_share_is_deleted() {
    let state = test_state();
    let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab11";
    seed_folder_share(&state, token, None);
    let response = open(&state, token, None).await;
    assert_eq!(response.status(), StatusCode::OK);
    state.system.delete_share(token).unwrap();
    state.sharing.announce_changed();
    assert!(ends_within(response, 5).await, "the stream stayed open after its share was deleted");
}

/// ... or expires, with nothing announced: the periodic look finds out.
#[tokio::test]
async fn a_stream_ends_when_its_share_expires() {
    let state = test_state();
    let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab12";
    seed_folder_share(&state, token, None);
    let response = open(&state, token, None).await;
    assert_eq!(response.status(), StatusCode::OK);
    let mut expired = share(token, ShareTarget::Tree(2), None);
    expired.expires_at = Some(1);
    state.system.delete_share(token).unwrap();
    state.system.create_share(expired).unwrap();
    assert!(ends_within(response, 5).await);
}

/// ... or its creator can no longer see what it shares.
#[tokio::test]
async fn a_folder_stream_ends_when_its_creator_loses_sight_of_the_folder() {
    let state = test_state();
    let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab18";
    seed_folder_share(&state, token, None);
    let response = open(&state, token, None).await;
    assert_eq!(response.status(), StatusCode::OK);
    let mut inode = (*state.metadata.get_inode(2).unwrap().unwrap()).clone();
    inode.owner_uid = 20_002;
    state.metadata.save_inode(Arc::new(inode)).unwrap();
    assert!(ends_within(response, 5).await);
}

/// ... or its password is changed, so the visitor's cookie no longer
/// matches; or photo mode is turned off.
#[tokio::test]
async fn a_stream_ends_when_the_password_changes_or_photo_mode_goes() {
    for change in ["password", "photo mode"] {
        let state = test_state();
        let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab13";
        let hash = crate::common::util::hash_password("pw");
        seed_folder_share(&state, token, Some(hash.clone()));
        let cookie = format!("share_{token}={}", crate::common::util::sign_access_token(token, &hash));
        let response = open(&state, token, Some(&cookie)).await;
        assert_eq!(response.status(), StatusCode::OK, "{change}");
        let mut changed = share(token, ShareTarget::Tree(2), Some(hash.clone()));
        match change {
            "password" => changed.password_hash = Some(crate::common::util::hash_password("other")),
            _ => changed.allow_photo_mode = false,
        }
        state.system.delete_share(token).unwrap();
        state.system.create_share(changed).unwrap();
        assert!(ends_within(response, 5).await, "{change}");
    }
}

#[tokio::test]
async fn an_album_stream_ends_when_its_album_goes() {
    let state = test_state();
    let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab14";
    let album = state.photo_store.create_album(20_001, "trip".into(), None).unwrap();
    state.system.create_share(share(token, ShareTarget::Album(album.id), None)).unwrap();
    let response = open(&state, token, None).await;
    assert_eq!(response.status(), StatusCode::OK);
    state.photo_store.delete_album(album.id, 20_001).unwrap();
    state.sharing.announce_changed();
    assert!(ends_within(response, 5).await);
}

/// code-leftovers-2026-12-20.md L13 (live-sync B13): the visitor of an album's link reads the
/// album again when its owner renames it or adds or takes out its photos; another album of the
/// owner's says nothing to them.
#[tokio::test]
async fn an_album_stream_says_to_read_again_when_its_album_changes() {
    let state = test_state();
    let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab18";
    let album = state.photo_store.create_album(20_001, "trip".into(), None).unwrap();
    let other = state.photo_store.create_album(20_001, "home".into(), None).unwrap();
    state.system.create_share(share(token, ShareTarget::Album(album.id), None)).unwrap();
    let response = open(&state, token, None).await;
    assert_eq!(response.status(), StatusCode::OK);
    let mut data = response.into_body().into_data_stream();
    async fn next(data: &mut axum::body::BodyDataStream) -> Option<String> {
        let chunk = tokio::time::timeout(std::time::Duration::from_secs(2), futures::StreamExt::next(data)).await.ok()??;
        Some(String::from_utf8_lossy(&chunk.unwrap()).into_owned())
    }
    state.photo_store.update_album(other.id, 20_001, "home 2".into(), None).unwrap();
    assert_eq!(next(&mut data).await, None, "another album's change");
    state.photo_store.update_album(album.id, 20_001, "summer trip".into(), None).unwrap();
    assert!(next(&mut data).await.is_some_and(|said| said.contains(r#"{"type":"resync"}"#)));
}

#[test]
fn only_the_albums_own_news_or_lost_news_reads_it_again() {
    use crate::common::user_news::{PhotosChange, UserNewsItem};
    let news = |uid: u32, change, album_id| Ok((uid, UserNewsItem::Photos { change, album_id }));
    assert!(album_news_reads_again(20_001, 7, &news(20_001, PhotosChange::Albums, Some(7))));
    assert!(!album_news_reads_again(20_001, 7, &news(20_001, PhotosChange::Albums, Some(8))), "another album");
    assert!(!album_news_reads_again(20_001, 7, &news(20_002, PhotosChange::Albums, Some(7))), "another user's");
    assert!(!album_news_reads_again(20_001, 7, &news(20_001, PhotosChange::Settings, None)), "the owner's settings");
    assert!(!album_news_reads_again(20_001, 7, &Ok((20_001, UserNewsItem::Jobs))));
    let lost = Err(tokio_stream::wrappers::errors::BroadcastStreamRecvError::Lagged(3));
    assert!(album_news_reads_again(20_001, 7, &lost));
}

/// A stream whose share is fine goes on.
#[tokio::test]
async fn a_stream_of_a_share_that_stands_stays_open() {
    let state = test_state();
    let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab15";
    seed_folder_share(&state, token, None);
    let response = open(&state, token, None).await;
    state.sharing.announce_changed();
    assert!(!ends_within(response, 1).await);
}

/// SD-74: an album's stream hears of a photo that is in the album and
/// that its creator sees, as the album is now.
#[test]
fn an_album_stream_follows_the_album_as_it_is_now() {
    let state = test_state();
    for (ino, owner) in [(10u64, 20_001u32), (11, 20_002)] {
        seed_photo_asset(&state, ino, &format!("p{ino}.jpg"), "image", None);
        let mut inode = (*state.metadata.get_inode(ino).unwrap().unwrap()).clone();
        inode.owner_uid = owner;
        state.metadata.save_inode(Arc::new(inode)).unwrap();
    }
    let album = state.photo_store.create_album(20_001, "a".into(), None).unwrap();
    state.photo_store.add_album_items(album.id, 20_001, &[10, 11]).unwrap();
    let opened_with: HashSet<i64> = [10, 11].into_iter().collect();
    let changed = |asset_id: i64| PhotoEvent::AssetChanged {
        asset_id,
        ino: asset_id as u64,
        file_uuid: String::new(),
        virtual_path: String::new(),
        media_type: "image".into(),
        status: "ready".into(),
        reason: crate::common::event::AssetChange::FileEvent,
    };
    let deleted = |asset_id: i64| PhotoEvent::AssetDeleted {
        asset_id,
        ino: asset_id as u64,
        file_uuid: String::new(),
        virtual_path: String::new(),
        media_type: "image".into(),
        readers: Vec::new(),
    };
    let relevant = |event: &PhotoEvent| album_event_relevant(&state, album.id, 20_001, &opened_with, event);
    assert!(relevant(&changed(10)));
    // 11 is another user's, not shared with the creator: in the album
    // list but not seen.
    assert!(!relevant(&changed(11)));
    assert!(!relevant(&changed(99)));
    // Taken out of the album: no longer announced ...
    state.photo_store.remove_album_items(album.id, 20_001, &[10]).unwrap();
    assert!(!relevant(&changed(10)));
    // ... except that it is gone, for a gallery that still holds it.
    assert!(relevant(&deleted(10)));
    assert!(!relevant(&deleted(99)));
    assert!(!relevant(&PhotoEvent::ScanCompleted { scanned: 1, changed: 1, removed: 0 }));
    // Who the owner reads changed: the album's visitor reads it again (live-sync-tail-2026-12-15.md T4).
    assert!(relevant(&PhotoEvent::AccessChanged));
}

#[test]
fn open_streams_are_counted_per_share_and_per_address_and_given_back() {
    let streams = ShareStreams::default();
    let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab16";
    let a = from("198.51.100.1");
    let mut held = Vec::new();
    for _ in 0..3 {
        held.push(streams.take_within(token, &a, 100, 3).unwrap());
    }
    // The address is at its limit (even on another share); another address is not.
    assert!(streams.take_within(token, &a, 100, 3).is_err());
    assert!(streams.take_within("another-share-token", &a, 100, 3).is_err());
    let b = from("198.51.100.2");
    held.push(streams.take_within(token, &b, 4, 3).unwrap());
    // The share is at its limit of 4, whoever asks.
    assert!(streams.take_within(token, &from("198.51.100.3"), 4, 3).is_err());
    // A closed stream gives its place back.
    held.pop();
    assert!(streams.take_within(token, &from("198.51.100.3"), 4, 3).is_ok());
    drop(held);
    assert!(streams.open.none_held(|key| key.contains(token)));
}

#[tokio::test]
async fn the_handler_refuses_a_stream_over_the_address_limit() {
    let state = test_state();
    let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab17";
    seed_folder_share(&state, token, None);
    let open_from = |address: &'static str| {
        let state = state.clone();
        async move {
            let headers = from(address);
            crate::api::photos::stream_photo_events(
                crate::api::photos::PhotoAccess::share_for_test(&state, token, &headers).unwrap(),
                State(state.clone()),
                headers,
                Query(serde_json::from_value(serde_json::json!({})).unwrap()),
            )
            .await
        }
    };
    let mut open_streams = Vec::new();
    for _ in 0..PUBLIC_STREAMS_PER_SOURCE {
        let response = open_from("198.51.100.77").await;
        assert_eq!(response.status(), StatusCode::OK);
        open_streams.push(response);
    }
    assert_eq!(open_from("198.51.100.77").await.status(), StatusCode::TOO_MANY_REQUESTS);
    // Another address is not held to this one's count.
    assert_eq!(open_from("198.51.100.78").await.status(), StatusCode::OK);
    drop(open_streams.pop());
    assert_eq!(open_from("198.51.100.77").await.status(), StatusCode::OK);
}

/// SE-57: a visitor's stream is counted against the share and the
/// address only. It does not take the creator's own gallery slots
/// (PhotoStreamSlot, 16 a user), so a crowd on one share leaves the
/// creator's gallery and their other shares their live updates.
#[tokio::test]
async fn a_visitors_stream_does_not_use_the_creators_gallery_slots() {
    let state = test_state();
    let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab18";
    seed_folder_share(&state, token, None);
    let mut open_streams = Vec::new();
    // More than the creator's 16, from addresses that each stay under
    // the per-address limit, and under the per-share one (64).
    for i in 0..20 {
        let headers = from(&format!("198.51.100.{}", 100 + i));
        let response = crate::api::photos::stream_photo_events(
            crate::api::photos::PhotoAccess::share_for_test(&state, token, &headers).unwrap(),
            State(state.clone()),
            headers,
            Query(serde_json::from_value(serde_json::json!({})).unwrap()),
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK, "stream {i} was refused");
        open_streams.push(response);
    }
    // The creator's own gallery stream, and a stream of another share
    // of theirs, still open.
    let gallery = crate::api::photos::stream_photo_events(
        crate::api::photos::PhotoAccess::owner_for_test(20001),
        State(state.clone()),
        axum::http::HeaderMap::new(),
        Query(serde_json::from_value(serde_json::json!({})).unwrap()),
    )
    .await;
    assert_eq!(gallery.status(), StatusCode::OK);
    let other = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab19";
    state.system.create_share(share(other, ShareTarget::Tree(2), None)).unwrap();
    assert_eq!(open(&state, other, None).await.status(), StatusCode::OK);
}

async fn next_word(data: &mut axum::body::BodyDataStream) -> Option<String> {
    let chunk = tokio::time::timeout(std::time::Duration::from_secs(3), futures::StreamExt::next(data)).await.ok()??;
    Some(String::from_utf8_lossy(&chunk.unwrap()).into_owned())
}

async fn open_live(state: &Arc<ApiState>, token: &str) -> axum::response::Response {
    crate::api::build_router(state.clone())
        .oneshot(axum::http::Request::get(format!("/api/v1/public/shares/{token}/events")).body(Body::empty()).unwrap())
        .await
        .unwrap()
}

/// live-sync B4: the visitor of a shared folder is told to read it again when
/// something in it changes, with no name and nothing of the folders beside it;
/// photo mode has no part in it.
#[tokio::test]
async fn a_folders_visitor_reads_it_again_when_something_in_it_changes() {
    let state = test_state();
    let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab21";
    seed_folder_share(&state, token, None);
    let mut plain = share(token, ShareTarget::Tree(2), None);
    plain.allow_photo_mode = false;
    state.system.delete_share(token).unwrap();
    state.system.create_share(plain).unwrap();
    for (ino, parent, name, owner) in [(30u64, 2u64, "a.txt", 20_001u32), (31, 2, "hidden.txt", 20_002), (32, ROOT_INODE, "beside.txt", 20_001)] {
        let mut inode = make_inode(ino, parent, name, FileKind::File, owner);
        inode.mode = 0o600;
        state.metadata.save_inode(Arc::new(inode)).unwrap();
        state.metadata.link_child(parent, name, ino).unwrap();
    }
    let response = open_live(&state, token).await;
    assert_eq!(response.status(), StatusCode::OK);
    let mut data = response.into_body().into_data_stream();
    let created = |ino, parent_ino, name: &str| FsEvent::FileCreated { ino, parent_ino, name: name.into() };
    state.event_tx.send(created(32, ROOT_INODE, "beside.txt")).unwrap();
    state.event_tx.send(created(31, 2, "hidden.txt")).unwrap();
    assert_eq!(next_word(&mut data).await, None, "outside the share, or what its creator does not see");
    state.event_tx.send(created(30, 2, "a.txt")).unwrap();
    state.event_tx.send(created(30, 2, "a.txt")).unwrap();
    let said = next_word(&mut data).await.expect("told");
    assert!(said.contains(r#"{"type":"resync"}"#) && !said.contains("a.txt"), "{said}");
    assert_eq!(next_word(&mut data).await, None, "one word for the burst");
}

/// A share that is no gallery is not cut at the first look
/// (`SHARE_STREAM_RECHECK`), and ends with its share.
#[tokio::test]
async fn a_stream_of_a_share_without_photo_mode_stays_open_until_the_share_goes() {
    let state = test_state();
    let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab22";
    seed_folder_share(&state, token, None);
    let mut plain = share(token, ShareTarget::Tree(2), None);
    plain.allow_photo_mode = false;
    state.system.delete_share(token).unwrap();
    state.system.create_share(plain).unwrap();
    assert!(!ends_within(open_live(&state, token).await, 1).await);
    let response = open_live(&state, token).await;
    state.system.delete_share(token).unwrap();
    state.sharing.announce_changed();
    assert!(ends_within(response, 5).await);
}
