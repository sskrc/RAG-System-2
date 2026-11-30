use super::*;
use crate::api::test_support::{seed_photo_asset, test_state};
use crate::common::metadata::ROOT_INODE;

fn share_of(state: &Arc<ApiState>, token: &str, inode_id: u64) {
    state.system.create_share(Share {
            token: token.into(),
            target: ShareTarget::Tree(inode_id),
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: 1000,
            allow_write: false,
            allow_photo_mode: false,
        })
        .unwrap();
}

/// What a visitor's request for `/photos/assets/{asset}<sub>` answers,
/// through the router (the share is resolved before the handler).
async fn status_of(state: &Arc<ApiState>, token: &str, asset: i64, sub: &str) -> StatusCode {
    use tower::ServiceExt;
    let uri = format!("/api/v1/public/shares/{token}/photos/assets/{asset}{sub}");
    let request = axum::http::Request::get(uri).body(axum::body::Body::empty()).unwrap();
    crate::api::build_router(state.clone()).oneshot(request).await.unwrap().status()
}

async fn status_of_detail(state: &Arc<ApiState>, token: &str, asset: i64) -> StatusCode {
    status_of(state, token, asset, "").await
}

async fn status_of_preview(state: &Arc<ApiState>, token: &str, asset: i64) -> StatusCode {
    status_of(state, token, asset, "/preview").await
}

/// security-review-2026-10-12.md SE-24: a share whose root lost its last
/// name (unlinked while a handle is open, or waiting in the removal
/// queue) has no path. The photo scope was `/`, the whole library of
/// its creator, so the link of one photo opened every other photo.
#[tokio::test]
async fn a_share_root_without_a_name_does_not_widen_to_the_library() {
    let state = test_state();
    seed_photo_asset(&state, 31, "beach.jpg", "image", None);
    seed_photo_asset(&state, 40, "private-40.jpg", "image", None);
    share_of(&state, "f", 31);

    assert_eq!(status_of_detail(&state, "f", 40).await, StatusCode::NOT_FOUND);
    assert_eq!(status_of_detail(&state, "f", 31).await, StatusCode::OK);

    // The name goes; the inode stays, as it does while a handle is open.
    state.metadata.unlink_child(ROOT_INODE, "beach.jpg").unwrap();
    assert!(state.metadata.get_inode(31).unwrap().is_some());
    assert_eq!(state.metadata.get_path(31).unwrap(), None);

    assert_eq!(status_of_detail(&state, "f", 40).await, StatusCode::NOT_FOUND);
    assert_eq!(status_of_preview(&state, "f", 40).await, StatusCode::NOT_FOUND);
    // The nameless root is not served either, as the file or as a photo.
    assert_eq!(status_of_detail(&state, "f", 31).await, StatusCode::NOT_FOUND);
    let scope = ensure_photo_share_asset_context(&state, "f", &axum::http::HeaderMap::new());
    assert!(scope.is_err(), "no scope is made for a root with no path");
    // The scope's own check, without load_public_share ahead of it: the
    // two refuse a nameless root separately, and either one alone must.
    let inode = state.metadata.get_inode(31).unwrap().unwrap();
    assert_eq!(
        share_photo_scope_for_inode(&state, &inode).err().map(|error| error.status()),
        Some(StatusCode::NOT_FOUND)
    );
    assert_eq!(
        load_public_share(&state, "f", None).err().map(|error| error.status()),
        Some(StatusCode::NOT_FOUND)
    );
}

/// The share of the whole tree is the one whose path is `/` on purpose.
#[tokio::test]
async fn a_share_of_the_root_folder_still_covers_the_library() {
    let state = test_state();
    seed_photo_asset(&state, 40, "private-40.jpg", "image", None);
    share_of(&state, "all", ROOT_INODE);
    assert_eq!(status_of_detail(&state, "all", 40).await, StatusCode::OK);
}
