use super::*;
use crate::api::test_support::{make_inode, test_state};
use crate::common::inode::FileKind;
use crate::common::metadata::ROOT_INODE;

const TOKEN: &str = "0123456789abcdef0123456789abcd36";
const ALICE: u64 = 20;
const SHARED: u64 = 50;
const SUB: u64 = 51;
const OUTSIDE: u64 = 100;
const LINKED: u64 = 60;
const DEEP: u64 = 61;
const OUTSIDE_ONLY: u64 = 62;
const INSIDE_ONLY: u64 = 63;

/// ```text
/// root -> alice(20) -> shared(50) -> report.pdf (60, two names)
///                              \-> sub(51) -> deep.txt (61, two names)
///                              \-> mine.txt (63)
///      -> a-archive(100) -> report.pdf (60) , deep-copy.txt (61), other.txt (62)
/// ```
///
/// The archive is numbered after the share, so the name the store gives a
/// file with two (`get_path`) is the one inside; [`seed_outside_first`] has
/// the other case.
fn seed(share_root: u64) -> Arc<ApiState> {
    let state = test_state();
    let uid = 1000;
    for (id, parent, name, kind) in [
        (ALICE, ROOT_INODE, "alice", FileKind::Directory),
        (SHARED, ALICE, "shared", FileKind::Directory),
        (SUB, SHARED, "sub", FileKind::Directory),
        (OUTSIDE, ROOT_INODE, "a-archive", FileKind::Directory),
        (LINKED, SHARED, "report.pdf", FileKind::File),
        (DEEP, SUB, "deep.txt", FileKind::File),
        (INSIDE_ONLY, SHARED, "mine.txt", FileKind::File),
        (OUTSIDE_ONLY, OUTSIDE, "other.txt", FileKind::File),
    ] {
        state.metadata.save_inode(Arc::new(make_inode(id, parent, name, kind, uid))).unwrap();
        state.metadata.link_child(parent, name, id).unwrap();
    }
    state.metadata.link_child(OUTSIDE, "report.pdf", LINKED).unwrap();
    state.metadata.link_child(OUTSIDE, "deep-copy.txt", DEEP).unwrap();
    state.system.create_share(Share {
            token: TOKEN.to_string(),
            target: ShareTarget::Tree(share_root),
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: uid,
            allow_write: false,
            allow_photo_mode: false,
        })
        .unwrap();
    state
}

fn inode(state: &Arc<ApiState>, ino: u64) -> Arc<crate::common::inode::Inode> {
    Arc::new((*state.metadata.get_inode(ino).unwrap().unwrap()).clone())
}

fn shown(state: &Arc<ApiState>, root: u64, ino: u64) -> Result<String, StatusCode> {
    share_relative_path(state, &ShareNode::Inode(inode(state, root)), &inode(state, ino)).map_err(|e| e.status())
}

#[test]
fn the_shown_path_is_a_name_below_the_share_root() {
    // The store's own first path is outside: the leak.
    let state = seed_outside_first();
    assert_eq!(state.metadata.get_path(OUTSIDE_FIRST).unwrap().unwrap(), "/elsewhere/secret-original.txt");
    assert_eq!(shown(&state, SHARED, OUTSIDE_FIRST), Ok("copy.txt".to_string()));
    assert_eq!(shown(&state, SHARED, LINKED), Ok("report.pdf".to_string()));
    assert_eq!(shown(&state, SHARED, DEEP), Ok("sub/deep.txt".to_string()));
    assert_eq!(shown(&state, SHARED, INSIDE_ONLY), Ok("mine.txt".to_string()));
    // A share of a folder below: the path is below that root.
    assert_eq!(shown(&state, SUB, DEEP), Ok("deep.txt".to_string()));
}

#[test]
fn no_name_below_the_share_root_is_a_404_not_the_absolute_path() {
    let state = seed(SHARED);
    assert_eq!(shown(&state, SHARED, OUTSIDE_ONLY), Err(StatusCode::NOT_FOUND));
    // The archive's file is not below `sub` either, nor is `sub` below itself.
    assert_eq!(shown(&state, SUB, LINKED), Err(StatusCode::NOT_FOUND));
    // A folder whose name only begins like the share root's is not below it.
    let state = seed(SHARED);
    state.metadata.save_inode(Arc::new(make_inode(70, ALICE, "shared-2", FileKind::Directory, 1000))).unwrap();
    state.metadata.link_child(ALICE, "shared-2", 70).unwrap();
    state.metadata.save_inode(Arc::new(make_inode(71, 70, "x.txt", FileKind::File, 1000))).unwrap();
    state.metadata.link_child(70, "x.txt", 71).unwrap();
    assert_eq!(shown(&state, SHARED, 71), Err(StatusCode::NOT_FOUND));
}

#[test]
fn a_share_of_the_whole_tree_shows_the_path_from_the_top() {
    let state = seed(ROOT_INODE);
    assert_eq!(shown(&state, ROOT_INODE, LINKED), Ok("a-archive/report.pdf".to_string()));
    assert_eq!(shown(&state, ROOT_INODE, DEEP), Ok("a-archive/deep-copy.txt".to_string()));
}

/// The AI report names the shown path: one of the file's names below
/// the share root, not its first name in the archive outside it.
#[tokio::test]
async fn the_report_names_the_path_inside_the_share() {
    use tower::ServiceExt;
    let state = seed(SHARED);
    let request = axum::http::Request::get(format!("/api/v1/public/shares/{TOKEN}/files/uuid-60/transcript"))
        .body(axum::body::Body::empty())
        .unwrap();
    let response = crate::api::build_router(state).oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(json["path"], "/report.pdf");
}

/// The selection ZIP's entries are named by the path inside the share.
#[test]
fn the_selection_zip_names_entries_inside_the_share() {
    let state = seed(SHARED);
    let rel = shown(&state, SHARED, LINKED).unwrap();
    let entries = crate::services::zip::collect_zip_entries(&state, &[(LINKED, Some(rel))], 1000).unwrap();
    assert_eq!(entries, vec![("report.pdf".to_string(), "uuid-60".to_string())]);
    assert!(entries.iter().all(|(name, _)| !name.contains("a-archive")));
}

/// A hard-linked file is a base by the folder of its first name, which
/// the uuid check holds to the share; the walk starts there, and the
/// archive that holds its other names is out of reach.
#[test]
fn a_reference_from_a_hard_linked_file_stays_in_the_share() {
    let state = seed(SHARED);
    let root = ShareNode::Inode(inode(&state, SHARED));
    let from_deep = |reference: &str| {
        resolve_shared_relative(&state, &root, "uuid-61", reference, 1000)
            .map(|inode| inode.id)
            .map_err(|e| e.status())
    };
    assert_eq!(from_deep("../report.pdf"), Ok(LINKED));
    assert_eq!(from_deep("../mine.txt"), Ok(INSIDE_ONLY));
    for reference in [
        "../../a-archive/deep-copy.txt",
        "../../a-archive/other.txt/x",
        "../../alice/shared/mine.txt",
        "../../../a-archive/other.txt",
        // These two are what the walk by the result's check alone got
        // wrong: a file entered as a folder was a 400, and a way out
        // that came back into the share was a 200.
        "../../../a-archive/other.txt/x",
        "../../../alice/shared/mine.txt",
    ] {
        assert_eq!(from_deep(reference), Err(StatusCode::NOT_FOUND), "{reference}");
    }
    // A share below it: the file's folder is the root, and `..` has nowhere to go.
    let sub = ShareNode::Inode(inode(&state, SUB));
    let got = resolve_shared_relative(&state, &sub, "uuid-61", "../mine.txt", 1000);
    assert_eq!(got.err().map(|e| e.status()), Some(StatusCode::NOT_FOUND));
    let got = resolve_shared_relative(&state, &sub, "uuid-61", "deep.txt", 1000).unwrap();
    assert_eq!(got.id, DEEP);
}

const OUTSIDE_FIRST: u64 = 64;

/// A file whose first name (the inode's own name and parent) is in a
/// folder outside the share, with another name inside it.
fn seed_outside_first() -> Arc<ApiState> {
    let state = seed(SHARED);
    // The store keeps the first name in the lower-numbered folder.
    state.metadata.save_inode(Arc::new(make_inode(30, ROOT_INODE, "elsewhere", FileKind::Directory, 1000))).unwrap();
    state.metadata.link_child(ROOT_INODE, "elsewhere", 30).unwrap();
    state
        .metadata
        .save_inode(Arc::new(make_inode(OUTSIDE_FIRST, 30, "secret-original.txt", FileKind::File, 1000)))
        .unwrap();
    state.metadata.link_child(30, "secret-original.txt", OUTSIDE_FIRST).unwrap();
    state.metadata.link_child(SHARED, "copy.txt", OUTSIDE_FIRST).unwrap();
    state
}

/// A uuid is found in the share by the name it has below the root, not
/// only by its first name; the visitor is shown that name, in a download
/// and in the ZIP of a selection, and not the one outside.
#[test]
fn a_file_with_its_first_name_outside_is_found_and_shown_by_its_name_inside() {
    let state = seed_outside_first();
    let root = ShareNode::Inode(inode(&state, SHARED));
    let found = resolve_shared_inode_by_uuid(&state, &root, &format!("uuid-{OUTSIDE_FIRST}"), 1000).unwrap();
    assert_eq!(found.id, OUTSIDE_FIRST);
    assert_eq!(found.name, "secret-original.txt", "the store's own name is the outside one");
    assert_eq!(share_shown_name(&state, &root, &found).unwrap(), "copy.txt");
    let entries = crate::services::zip::collect_zip_entries(&state, &[(found.id, Some(share_shown_name(&state, &root, &found).unwrap()))], 1000).unwrap();
    assert_eq!(entries, vec![("copy.txt".to_string(), format!("uuid-{OUTSIDE_FIRST}"))]);
    // A file that has no name inside is still 404, and a folder of the
    // way that the creator cannot see closes the second name too.
    let outside_only = resolve_shared_inode_by_uuid(&state, &root, &format!("uuid-{OUTSIDE_ONLY}"), 1000);
    assert_eq!(outside_only.err().map(|e| e.status()), Some(StatusCode::NOT_FOUND));
    let sub = ShareNode::Inode(inode(&state, SUB));
    let not_below = resolve_shared_inode_by_uuid(&state, &sub, &format!("uuid-{OUTSIDE_FIRST}"), 1000);
    assert_eq!(not_below.err().map(|e| e.status()), Some(StatusCode::NOT_FOUND));
}

#[test]
fn get_path_below_across_names() {
    let state = seed(SHARED);
    let below = |ino, dir| state.metadata.get_path_below(ino, dir).unwrap();
    assert_eq!(below(LINKED, SHARED).as_deref(), Some("report.pdf"));
    assert_eq!(below(LINKED, OUTSIDE).as_deref(), Some("report.pdf"));
    assert_eq!(below(LINKED, ALICE).as_deref(), Some("shared/report.pdf"));
    assert_eq!(below(LINKED, ROOT_INODE).as_deref(), Some("a-archive/report.pdf"));
    assert_eq!(below(LINKED, SUB), None);
    assert_eq!(below(SHARED, SHARED), None);
    assert_eq!(below(OUTSIDE_ONLY, SHARED), None);
    assert_eq!(below(9999, SHARED), None);
}
