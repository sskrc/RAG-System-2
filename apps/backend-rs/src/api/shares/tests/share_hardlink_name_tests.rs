use super::*;
use crate::api::test_support::{make_inode, test_state};
use crate::common::inode::FileKind;
use crate::common::metadata::ROOT_INODE;
use axum::body::Body;
use tower::ServiceExt;

const TOKEN: &str = "0123456789abcdef0123456789abcd31";
const CLONE: u64 = 50;
const SUB: u64 = 55;
const A: u64 = 60;
const C: u64 = 61;
const ONLY: u64 = 62;

/// ```text
/// root(1) -> repo(OUTSIDE, dir)  -> b.txt  \
///         -> clone(50, dir, shared) -> a.txt  > ino 60 (two names)
///                                  -> sub(55, dir) -> c.txt > ino 61 (two names)
///                                  -> only.txt(62)
/// repo -> d.txt (ino 61's other name)
/// ```
///
/// `outside` is the number of the folder holding the names outside the
/// share. The store keeps the first name in the lower-numbered folder, so
/// an `outside` below `CLONE` (50) puts the first name outside the share
/// and one above it puts the first name inside.
fn seed(outside: u64) -> Arc<ApiState> {
    let state = test_state();
    let uid = 1000;
    for (id, parent, name, kind) in [
        (outside, ROOT_INODE, "repo", FileKind::Directory),
        (CLONE, ROOT_INODE, "clone", FileKind::Directory),
        (SUB, CLONE, "sub", FileKind::Directory),
        (A, CLONE, "a.txt", FileKind::File),
        (C, SUB, "c.txt", FileKind::File),
        (ONLY, CLONE, "only.txt", FileKind::File),
    ] {
        state
            .metadata
            .save_inode(Arc::new(make_inode(id, parent, name, kind, uid)))
            .unwrap();
        state.metadata.link_child(parent, name, id).unwrap();
    }
    state.metadata.link_child(outside, "b.txt", A).unwrap();
    state.metadata.link_child(outside, "d.txt", C).unwrap();
    state.system.create_share(Share {
            token: TOKEN.to_string(),
            target: ShareTarget::Tree(CLONE),
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: uid,
            allow_write: true,
            allow_photo_mode: false,
        })
        .unwrap();
    state
}

async fn delete(state: &Arc<ApiState>, query: &str) -> StatusCode {
    let request = axum::http::Request::delete(format!("/api/v1/public/shares/{TOKEN}/files?{query}"))
        .body(Body::empty())
        .unwrap();
    crate::api::build_router(state.clone()).oneshot(request).await.unwrap().status()
}

async fn rename(state: &Arc<ApiState>, body: serde_json::Value) -> StatusCode {
    let request = axum::http::Request::post(format!("/api/v1/public/shares/{TOKEN}/files/rename"))
        .header(axum::http::header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    crate::api::build_router(state.clone()).oneshot(request).await.unwrap().status()
}

fn lookup(state: &Arc<ApiState>, parent: u64, name: &str) -> Option<u64> {
    state.metadata.lookup(parent, name).unwrap()
}

/// Whatever the order of the folder numbers, the delete takes out the name
/// inside the share and leaves the other one, with the file.
#[tokio::test]
async fn a_delete_takes_out_the_name_inside_the_share() {
    for outside in [10u64, 100] {
        // The first name of ino 60 is in `repo` when `outside` is below
        // `CLONE` (10), and in `clone` when it is above (100).
        let state = seed(outside);
        let first = state.metadata.get_inode(A).unwrap().unwrap();
        assert_eq!(first.parent_id, outside.min(CLONE), "the layout is the one meant");

        assert_eq!(delete(&state, "path=a.txt").await, StatusCode::OK, "{outside}");
        assert_eq!(lookup(&state, CLONE, "a.txt"), None, "{outside}");
        assert_eq!(lookup(&state, outside, "b.txt"), Some(A), "{outside}");
        assert!(state.metadata.get_inode(A).unwrap().is_some(), "{outside}");

        // A name below a folder of the share, in the same way.
        assert_eq!(delete(&state, "path=sub/c.txt").await, StatusCode::OK, "{outside}");
        assert_eq!(lookup(&state, SUB, "c.txt"), None, "{outside}");
        assert_eq!(lookup(&state, outside, "d.txt"), Some(C), "{outside}");
        assert!(state.metadata.get_inode(C).unwrap().is_some(), "{outside}");

        // A file with one name loses it: that was its last.
        assert_eq!(delete(&state, "path=only.txt").await, StatusCode::OK, "{outside}");
        assert_eq!(lookup(&state, CLONE, "only.txt"), None, "{outside}");
    }
}

#[tokio::test]
async fn a_rename_changes_the_name_inside_the_share() {
    for outside in [10u64, 100] {
        let state = seed(outside);
        let status = rename(&state, serde_json::json!({ "path": "a.txt", "new_name": "x.txt" })).await;
        assert_eq!(status, StatusCode::OK, "{outside}");
        assert_eq!(lookup(&state, CLONE, "x.txt"), Some(A), "{outside}");
        assert_eq!(lookup(&state, CLONE, "a.txt"), None, "{outside}");
        assert_eq!(lookup(&state, outside, "b.txt"), Some(A), "{outside}");
        assert_eq!(lookup(&state, outside, "x.txt"), None, "{outside}");

        let status = rename(&state, serde_json::json!({ "path": "sub/c.txt", "new_name": "y.txt" })).await;
        assert_eq!(status, StatusCode::OK, "{outside}");
        assert_eq!(lookup(&state, SUB, "y.txt"), Some(C), "{outside}");
        assert_eq!(lookup(&state, outside, "d.txt"), Some(C), "{outside}");
        assert_eq!(lookup(&state, outside, "y.txt"), None, "{outside}");
    }
}

/// A `uuid` names the file and not a name: with its first name outside
/// the share the name it has inside is the one acted on (the name
/// outside stays), and with the first name inside it is that name.
#[tokio::test]
async fn a_uuid_acts_on_the_name_inside_the_share() {
    let state = seed(10);
    let status = rename(&state, serde_json::json!({ "uuid": "uuid-60", "new_name": "x.txt" })).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(lookup(&state, 10, "b.txt"), Some(A), "the name outside is left as it was");
    assert_eq!(lookup(&state, CLONE, "a.txt"), None);
    assert_eq!(lookup(&state, CLONE, "x.txt"), Some(A));
    assert_eq!(delete(&state, "uuid=uuid-60").await, StatusCode::OK);
    assert_eq!(lookup(&state, 10, "b.txt"), Some(A), "the file stays, by its name outside");
    assert_eq!(lookup(&state, CLONE, "x.txt"), None);

    let state = seed(100);
    assert_eq!(delete(&state, "uuid=uuid-60").await, StatusCode::OK);
    assert_eq!(lookup(&state, CLONE, "a.txt"), None);
    assert_eq!(lookup(&state, 100, "b.txt"), Some(A));
}

/// The share root has no name in the share: it is neither deleted nor
/// renamed, by an empty path or by its own uuid.
#[tokio::test]
async fn the_share_root_is_neither_deleted_nor_renamed() {
    let state = seed(100);
    for query in ["path=", "uuid=uuid-50", "path=/"] {
        assert_eq!(delete(&state, query).await, StatusCode::BAD_REQUEST, "{query}");
    }
    let status = rename(&state, serde_json::json!({ "path": "", "new_name": "x" })).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(lookup(&state, ROOT_INODE, "clone"), Some(CLONE));
}

/// `named_by_the_walk` and the walk behind it: the pair the walk used.
#[test]
fn the_walk_names_the_entry_by_the_pair_it_went_through() {
    let state = seed(10);
    let root = ShareNode::Inode(Arc::new((*state.metadata.get_inode(CLONE).unwrap().unwrap()).clone()));
    let (entry, _scope) = share_scope::resolve_named_entry(
        &state,
        &root,
        1000,
        None,
        Some(&"a.txt".to_string()),
    )
    .unwrap();
    assert_eq!(entry.parent.as_ref().and_then(|parent| match parent {
        ShareNode::Inode(parent) => Some(parent.id),
        ShareNode::Album(_) | ShareNode::Chat(_) => None,
    }), Some(CLONE));
    assert_eq!((entry.target.parent_id, entry.target.name.as_str()), (CLONE, "a.txt"));

    let (entry, _scope) = share_scope::resolve_named_entry(
        &state,
        &root,
        1000,
        None,
        Some(&"sub/c.txt".to_string()),
    )
    .unwrap();
    assert_eq!(entry.parent.as_ref().and_then(|parent| match parent {
        ShareNode::Inode(parent) => Some(parent.id),
        ShareNode::Album(_) | ShareNode::Chat(_) => None,
    }), Some(SUB));
    assert_eq!((entry.target.parent_id, entry.target.name.as_str()), (SUB, "c.txt"));
}
