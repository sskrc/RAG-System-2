use super::*;
use crate::api::test_support::{seed_photo_asset, test_state};
use crate::common::inode::Permission;

fn as_user(uid: u32) -> crate::api::util::AuthUid {
    crate::api::util::AuthUid(uid)
}

async fn share(state: &Arc<ApiState>, album_id: i64, uid: u32) -> (StatusCode, serde_json::Value) {
    let request = CreateShareRequest {
        password: None,
        expires_in_seconds: None,
        allow_write: None,
        allow_photo_mode: None,
    };
    let response = create_photo_album_share(State(state.clone()), Path(album_id), as_user(uid), Json(request))
        .await
        .into_response();
    let status = response.status();
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap_or(serde_json::Value::Null))
}

async fn add(state: &Arc<ApiState>, album_id: i64, uid: u32, asset_id: i64) -> StatusCode {
    let request: crate::api::photos::PhotoAlbumItemsRequest =
        serde_json::from_value(serde_json::json!({ "asset_ids": [asset_id] })).unwrap();
    crate::api::photos::add_album_items(as_user(uid), Path(album_id), State(state.clone()), Json(request))
        .await
        .into_response()
        .status()
}

/// security-review-2026-10-06.md SR-57: an album share needs Write on
/// every photo in it, as a file or folder share needs Write on what it
/// shares; while it is shared, a photo its owner may only read cannot
/// go in.
#[tokio::test]
async fn a_shared_album_holds_only_photos_its_owner_may_write() {
    let state = test_state();
    for (ino, name, owner, readers) in [
        (10u64, "mine.jpg", 20_001u32, Vec::<&str>::new()),
        (11, "theirs-readable.jpg", 20_002, vec!["20001"]),
        (12, "mine-too.jpg", 20_001, Vec::new()),
    ] {
        seed_photo_asset(&state, ino, name, "image", None);
        let mut inode = (*state.metadata.get_inode(ino).unwrap().unwrap()).clone();
        inode.owner_uid = owner;
        for reader in readers {
            inode.acl.entries.insert(reader.to_string(), vec![Permission::Read]);
        }
        state.metadata.save_inode(Arc::new(inode)).unwrap();
    }
    let album = state.photo_store.create_album(20_001, "trip".into(), None).unwrap();
    assert_eq!(add(&state, album.id, 20_001, 10).await, StatusCode::OK);
    assert_eq!(add(&state, album.id, 20_001, 11).await, StatusCode::OK, "not shared yet");

    let (status, body) = share(&state, album.id, 20_001).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body["error"], "album_photo_not_writable");
    assert!(state.system.list_shares_for_photo_album(album.id).unwrap().is_empty());

    state.photo_store.remove_album_items(album.id, 20_001, &[11]).unwrap();
    let (status, body) = share(&state, album.id, 20_001).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(body["token"].is_string());

    assert_eq!(add(&state, album.id, 20_001, 11).await, StatusCode::FORBIDDEN, "shared now");
    assert_eq!(add(&state, album.id, 20_001, 12).await, StatusCode::OK);
    assert_eq!(state.photo_store.list_album_asset_ids(album.id, 20_001).unwrap().len(), 2);
}

/// SC-38: sharing an album and adding to it each check and write under
/// one lock, so neither can slip between the other's check and write.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sharing_and_adding_wait_for_each_other() {
    let state = test_state();
    for (ino, name, owner, readers) in [
        (10u64, "mine.jpg", 20_001u32, Vec::<&str>::new()),
        (11, "theirs-readable.jpg", 20_002, vec!["20001"]),
    ] {
        seed_photo_asset(&state, ino, name, "image", None);
        let mut inode = (*state.metadata.get_inode(ino).unwrap().unwrap()).clone();
        inode.owner_uid = owner;
        for reader in readers {
            inode.acl.entries.insert(reader.to_string(), vec![Permission::Read]);
        }
        state.metadata.save_inode(Arc::new(inode)).unwrap();
    }
    // An add waits while a share is being made; once the share is in,
    // the photo it may only read is refused.
    let album = state.photo_store.create_album(20_001, "a".into(), None).unwrap();
    let held = state.sharing.album_locks.lock(album.id).await;
    let adding = tokio::spawn({
        let state = state.clone();
        async move { add(&state, album.id, 20_001, 11).await }
    });
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    assert!(!adding.is_finished());
    state.system.create_share(Share {
            token: "album-tok".into(),
            target: ShareTarget::Album(album.id),
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: 20_001,
            allow_write: false,
            allow_photo_mode: true,
        })
        .unwrap();
    drop(held);
    assert_eq!(adding.await.unwrap(), StatusCode::FORBIDDEN);

    // A share waits while a photo is being added; once the photo is in,
    // the share is refused.
    let album = state.photo_store.create_album(20_001, "b".into(), None).unwrap();
    state.photo_store.add_album_items(album.id, 20_001, &[10]).unwrap();
    let held = state.sharing.album_locks.lock(album.id).await;
    let sharing = tokio::spawn({
        let state = state.clone();
        async move { share(&state, album.id, 20_001).await }
    });
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    assert!(!sharing.is_finished());
    state.photo_store.add_album_items(album.id, 20_001, &[11]).unwrap();
    drop(held);
    let (status, body) = sharing.await.unwrap();
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert!(state.system.list_shares_for_photo_album(album.id).unwrap().is_empty());

    // An album deleted while its share is being made: there is none.
    let album = state.photo_store.create_album(20_001, "c".into(), None).unwrap();
    let held = state.sharing.album_locks.lock(album.id).await;
    let sharing = tokio::spawn({
        let state = state.clone();
        async move { share(&state, album.id, 20_001).await }
    });
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    assert!(crate::services::sharing::delete_album(&state, 20_001, album.id).unwrap());
    drop(held);
    let (status, body) = sharing.await.unwrap();
    assert_eq!(status, StatusCode::NOT_FOUND, "{body}");
}

/// SR-58: an album share still resolves a uuid by its listing (the only
/// share whose entries live elsewhere in the tree); a folder share walks
/// up from the file instead (`uuid_outside_the_share_subtree_is_rejected`).
#[test]
fn an_album_share_resolves_only_the_photos_it_lists() {
    let state = test_state();
    seed_photo_asset(&state, 10, "in-album.jpg", "image", None);
    seed_photo_asset(&state, 11, "not-in-album.jpg", "image", None);
    let album = state.photo_store.create_album(1000, "trip".into(), None).unwrap();
    state.photo_store.add_album_items(album.id, 1000, &[10]).unwrap();
    let share = Share {
        token: "tok".into(),
        target: ShareTarget::Album(album.id),
        password_hash: None,
        expires_at: None,
        created_at: 0,
        created_by: 1000,
        allow_write: false,
        allow_photo_mode: true,
    };
    let root = ShareNode::Album(load_shared_album(&state, &share, album.id).unwrap());
    assert_eq!(resolve_shared_inode_by_uuid(&state, &root, "uuid-10", 1000).unwrap().id, 10);
    let refused = resolve_shared_inode_by_uuid(&state, &root, "uuid-11", 1000).unwrap_err();
    assert_eq!(refused.status(), StatusCode::NOT_FOUND);
}

/// SE-36: a reference inside an album share's photo is walked from the
/// album, one synthetic folder with the photos it lists, and not from the
/// photo's real folder: the album's own other photos are reachable, the
/// real folder's other names and everything above the album are the same
/// 404.
#[test]
fn a_reference_in_an_album_share_walks_from_the_album() {
    let state = test_state();
    seed_photo_asset(&state, 10, "in-album.jpg", "image", None);
    seed_photo_asset(&state, 11, "also-in-album.jpg", "image", None);
    seed_photo_asset(&state, 12, "not-in-album.jpg", "image", None);
    let album = state.photo_store.create_album(1000, "trip".into(), None).unwrap();
    state.photo_store.add_album_items(album.id, 1000, &[10, 11]).unwrap();
    let share = Share {
        token: "tok".into(),
        target: ShareTarget::Album(album.id),
        password_hash: None,
        expires_at: None,
        created_at: 0,
        created_by: 1000,
        allow_write: false,
        allow_photo_mode: true,
    };
    let root = ShareNode::Album(load_shared_album(&state, &share, album.id).unwrap());
    let walk = |reference: &str| {
        resolve_shared_relative(&state, &root, "uuid-10", reference, 1000)
            .map(|inode| inode.id)
            .map_err(|e| e.status())
    };
    assert_eq!(walk("also-in-album.jpg"), Ok(11));
    assert_eq!(walk("./in-album.jpg"), Ok(10));
    // The real folder holds `not-in-album.jpg` beside both photos, but
    // the album does not list it.
    assert_eq!(walk("not-in-album.jpg"), Err(StatusCode::NOT_FOUND));
    // The album is the floor: nothing above it, and a way out and back
    // in is no different.
    for reference in ["..", "../x", "../also-in-album.jpg", "../../x", "a/../../also-in-album.jpg"] {
        assert_eq!(walk(reference), Err(StatusCode::NOT_FOUND), "{reference}");
    }
    // A photo that is not in the album is no base.
    let refused = resolve_shared_relative(&state, &root, "uuid-12", "in-album.jpg", 1000);
    assert_eq!(refused.err().map(|e| e.status()), Some(StatusCode::NOT_FOUND));
}

/// SD-77: the lock is the album's own, so one album being shared (or
/// added to) does not hold up another's.
#[tokio::test]
async fn the_sharing_lock_is_per_album() {
    let state = test_state();
    seed_photo_asset(&state, 10, "mine.jpg", "image", None);
    let busy = state.photo_store.create_album(1000, "busy".into(), None).unwrap();
    let other = state.photo_store.create_album(1000, "other".into(), None).unwrap();
    state.photo_store.add_album_items(other.id, 1000, &[10]).unwrap();
    let held = state.sharing.album_locks.lock(busy.id).await;
    let (status, body) = tokio::time::timeout(
        std::time::Duration::from_secs(10),
        share(&state, other.id, 1000),
    )
    .await
    .expect("another album's share waited for this album's lock");
    assert_eq!(status, StatusCode::OK, "{body}");
    drop(held);
    // The table of locks forgets albums nobody holds.
    let _ = state.sharing.album_locks.lock(busy.id).await;
}

/// SD-77: the check of a whole album is done before the lock; inside it
/// only a photo that is not among those already checked is looked at.
#[tokio::test]
async fn only_photos_not_yet_checked_are_checked_again() {
    let state = test_state();
    for (ino, owner) in [(10u64, 20_001u32), (11, 20_002)] {
        seed_photo_asset(&state, ino, &format!("p{ino}.jpg"), "image", None);
        let mut inode = (*state.metadata.get_inode(ino).unwrap().unwrap()).clone();
        inode.owner_uid = owner;
        inode.acl.entries.insert("20001".to_string(), vec![Permission::Read]);
        state.metadata.save_inode(Arc::new(inode)).unwrap();
    }
    let album = state.photo_store.create_album(20_001, "a".into(), None).unwrap();
    state.photo_store.add_album_items(album.id, 20_001, &[10, 11]).unwrap();
    // 11 is only readable: refused when it is looked at ...
    assert!(crate::services::sharing::album_assets_writable(&state, album.id, 20_001, HashSet::new())
        .await
        .unwrap()
        .is_none());
    // ... and passed over when it was already checked, which is the
    // lock's second look (the first one saw it).
    let seen: HashSet<i64> = state
        .photo_store
        .list_album_asset_ids(album.id, 20_001)
        .unwrap()
        .into_iter()
        .collect();
    let again = crate::services::sharing::album_assets_writable(&state, album.id, 20_001, seen.clone())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(again, seen);
}
