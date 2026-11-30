use super::*;
use crate::api::test_support::{seed_photo_asset, test_state};
use crate::common::inode::Permission;

/// The listing of an album share as it was made before SD-14: each photo's
/// row, inode, visibility and index rule read one after another.
fn listing_one_photo_at_a_time(
    state: &Arc<ApiState>,
    owner_uid: u32,
    album_id: i64,
) -> (Vec<(String, u64)>, u64) {
    let mut names: std::collections::BTreeMap<String, u64> = Default::default();
    let mut out = Vec::new();
    let mut total = 0;
    for asset_id in state.photo_store.list_album_asset_ids(album_id, owner_uid).unwrap() {
        let Some(asset) = state.photo_store.get_asset(asset_id).unwrap() else { continue };
        let Some(inode) = state.metadata.get_inode(asset.ino).unwrap() else { continue };
        if !crate::services::access::check_visible(state, &inode, owner_uid)
            || !state.photo_store.asset_index_visible_for_user(owner_uid, &asset).unwrap_or(true)
        {
            continue;
        }
        let name = unique_album_child_name(&names, &asset.filename, asset.id);
        names.insert(name.clone(), inode.id);
        total += inode.size;
        out.push((name, inode.id));
    }
    (out, total)
}

fn seed(state: &Arc<ApiState>) -> i64 {
    // 10, 12 and 14: the album owner's. 11: another user's, not shared
    // with them. 13: theirs, but a type their index leaves out.
    // 15: another user's that shares it with them.
    for (ino, name, owner, reader) in [
        (10u64, "a.jpg", 20_001u32, false),
        (11, "b.jpg", 20_002, false),
        (12, "c.png", 20_001, false),
        (13, "d.gif", 20_001, false),
        (14, "e.jpg", 20_001, false),
        (15, "f.jpg", 20_002, true),
    ] {
        seed_photo_asset(state, ino, name, "image", None);
        let mut inode = (*state.metadata.get_inode(ino).unwrap().unwrap()).clone();
        inode.owner_uid = owner;
        inode.size = 100 + ino;
        if reader {
            inode.acl.entries.insert("20001".to_string(), vec![Permission::Read]);
        }
        state.metadata.save_inode(Arc::new(inode)).unwrap();
    }
    state
        .photo_store
        .save_user_index_settings(20_001, "blacklist".into(), vec![], vec![("gif".into(), false)])
        .unwrap();
    let album = state.photo_store.create_album(20_001, "trip".into(), None).unwrap();
    // Added in an order that is not the ino order.
    state.photo_store.add_album_items(album.id, 20_001, &[14, 10, 11, 15, 12, 13]).unwrap();
    album.id
}

#[test]
fn the_one_query_listing_is_what_the_photo_by_photo_listing_was() {
    let state = test_state();
    let album_id = seed(&state);
    let (names, total) = listing_one_photo_at_a_time(&state, 20_001, album_id);
    assert_eq!(
        names.iter().map(|(_, ino)| *ino).collect::<Vec<_>>(),
        vec![14, 10, 15, 12],
        "the fixture: what the owner sees, in the album's order"
    );
    assert_eq!(album_share_entries(&state, 20_001, album_id).unwrap(), names);
    assert_eq!(album_share_total_size(&state, 20_001, album_id).unwrap(), total);
    // The share's page gives the album that size.
    let share = Share {
        token: "t".into(),
        target: ShareTarget::Album(album_id),
        password_hash: None,
        expires_at: None,
        created_at: 0,
        created_by: 20_001,
        allow_write: false,
        allow_photo_mode: true,
    };
    let root = ShareNode::Album(load_shared_album(&state, &share, album_id).unwrap());
    assert_eq!(build_public_share_info(&state, "t", &share, &root).unwrap().size, total);
}

#[test]
fn a_name_in_the_album_resolves_to_its_photo_and_a_hidden_one_does_not() {
    let state = test_state();
    let album_id = seed(&state);
    let share = Share {
        token: "t".into(),
        target: ShareTarget::Album(album_id),
        password_hash: None,
        expires_at: None,
        created_at: 0,
        created_by: 20_001,
        allow_write: false,
        allow_photo_mode: true,
    };
    let root = ShareNode::Album(load_shared_album(&state, &share, album_id).unwrap());
    let found = resolve_shared_inode(&state, &root, Some(&"c.png".to_string()), 20_001).unwrap();
    assert_eq!(found.id, 12);
    for hidden in ["b.jpg", "d.gif", "nope.jpg"] {
        let refused = resolve_shared_inode(&state, &root, Some(&hidden.to_string()), 20_001).unwrap_err();
        assert_eq!(refused.status(), StatusCode::NOT_FOUND, "{hidden}");
    }
}

/// SD-14: what remains of an album's scan runs on a blocking thread, with
/// a heavy read slot (given back when the scan ends).
#[tokio::test]
async fn a_scan_runs_off_the_async_worker_and_gives_back_its_slot() {
    let here = std::thread::current().id();
    for gated in [false, true] {
        let there = scan_share(gated, || Ok(std::thread::current().id())).await.unwrap();
        assert_ne!(here, there);
    }
    let failed: Result<(), _> =
        scan_share(true, || Err(AppError::not_found("gone".to_string()))).await;
    assert_eq!(failed.unwrap_err().status(), StatusCode::NOT_FOUND);
    // The slot is back: scans go on being admitted.
    for _ in 0..20 {
        scan_share(true, || Ok(())).await.unwrap();
    }
}

/// `?uuid=`: a lookup of the photo in the album, not the album's whole
/// listing; the same answers as the listing gave.
#[test]
fn membership_by_uuid_matches_the_listing() {
    let state = test_state();
    let album_id = seed(&state);
    let share = Share {
        token: "t".into(),
        target: ShareTarget::Album(album_id),
        password_hash: None,
        expires_at: None,
        created_at: 0,
        created_by: 20_001,
        allow_write: false,
        allow_photo_mode: true,
    };
    let root = ShareNode::Album(load_shared_album(&state, &share, album_id).unwrap());
    let listed: Vec<u64> = album_share_entries(&state, 20_001, album_id).unwrap().into_iter().map(|(_, ino)| ino).collect();
    for ino in [10u64, 11, 12, 13, 14, 15] {
        let answer = resolve_shared_inode_by_uuid(&state, &root, &format!("uuid-{ino}"), 20_001);
        assert_eq!(answer.is_ok(), listed.contains(&ino), "photo {ino}");
    }
}
