use super::*;
use crate::api::test_support::{make_inode, test_state};
use crate::common::inode::{FileKind, Permission};
use crate::common::metadata::ROOT_INODE;

fn put(state: &Arc<crate::api::ApiState>, inode: Inode) -> Arc<Inode> {
    let inode = Arc::new(inode);
    state.metadata.save_inode(inode.clone()).unwrap();
    state
        .metadata
        .link_child(inode.parent_id, &inode.name, inode.id)
        .unwrap();
    inode
}

fn file(id: u64, parent: u64, owner: u32, size: u64) -> Inode {
    let mut inode = make_inode(id, parent, &format!("f{id}"), FileKind::File, owner);
    inode.size = size;
    inode
}

/// /F (owner 1001) is shared with 1002 by an ACL Read. A file below it
/// that 1002 cannot see stays out of the size 1002 is shown, however the
/// size was reached first: the cache is not shared between callers.
#[test]
fn a_shared_folder_does_not_report_the_size_of_files_the_reader_cannot_see() {
    // Inos high enough not to meet another test's rows in the process-wide
    // size cache.
    let state = test_state();
    let mut dir = make_inode(910_001, ROOT_INODE, "F", FileKind::Directory, 1001);
    dir.acl.entries.insert("1002".to_string(), vec![Permission::Read]);
    let dir = put(&state, dir);
    let sub = put(
        &state,
        make_inode(910_002, dir.id, "sub", FileKind::Directory, 1001),
    );
    put(&state, file(910_003, dir.id, 1001, 1000));
    put(&state, file(910_004, sub.id, 1001, 7000));
    let mut shared = file(910_005, sub.id, 1001, 20);
    shared.acl.entries.insert("1002".to_string(), vec![Permission::Read]);
    put(&state, shared);
    put(&state, file(910_006, dir.id, 1002, 3));

    // The owner asks first, so a cache keyed by the folder alone would
    // hand the owner's total to the reader.
    assert_eq!(inode_for_viewer(&state, &dir, 1001).size, 1000 + 7000 + 20);
    assert_eq!(inode_for_viewer(&state, &dir, 1002).size, 20 + 3);
    // A folder seen only through what is below it keeps its own size.
    assert_eq!(inode_for_viewer(&state, &sub, 1002).size, 0);
    // An admin still sees everything, and asking again changes nothing.
    assert_eq!(inode_for_viewer(&state, &dir, 0).size, 1000 + 7000 + 20 + 3);
    assert_eq!(inode_for_viewer(&state, &dir, 1002).size, 20 + 3);
    // A stranger with no Read on the folder sees none of it.
    assert_eq!(recursive_sizes(&state, &[dir.id], 1003).get(&dir.id), Some(&0));
    // The listing's prefetch warms the same viewer's entry.
    let dirs = [dir.id, sub.id];
    let warmed = recursive_sizes(&state, &dirs, 1002);
    assert_eq!(warmed[&dir.id], 20 + 3);
    assert_eq!(warmed[&sub.id], 20);
}

/// The listing stream sends every row before it counts a folder's size
/// (explorer-huge-folders-2026-12-11.md): rows, `listed`, the sizes, `end`.
/// A folder row says 0 until its size comes; one seen only through what is
/// below it gets no size at all (SR-53), as `inode_for_viewer` gives none.
#[tokio::test]
async fn the_listing_stream_sends_the_rows_before_the_folder_sizes() {
    let state = test_state();
    let mut top = make_inode(920_001, ROOT_INODE, "top", FileKind::Directory, 1001);
    top.acl.entries.insert("1002".to_string(), vec![Permission::Read]);
    let top = put(&state, top);
    let mut open = make_inode(920_002, top.id, "open", FileKind::Directory, 1001);
    open.acl.entries.insert("1002".to_string(), vec![Permission::Read]);
    let open = put(&state, open);
    let ghost = put(&state, make_inode(920_003, top.id, "ghost", FileKind::Directory, 1001));
    let closed = put(&state, make_inode(920_004, top.id, "closed", FileKind::Directory, 1001));
    put(&state, file(920_005, open.id, 1002, 40));
    let mut seen = file(920_006, ghost.id, 1001, 9);
    seen.acl.entries.insert("1002".to_string(), vec![Permission::Read]);
    put(&state, seen);
    put(&state, file(920_007, closed.id, 1001, 500));

    // The batched visibility keeps what `check_visible` says of each child.
    let children = state.metadata.get_children_metadata(top.id).unwrap();
    let kept: Vec<u64> = crate::services::access::visible_among(&state, children.clone(), 1002)
        .iter()
        .map(|child| child.id)
        .collect();
    let one_by_one: Vec<u64> = children
        .iter()
        .filter(|child| check_visible(&state, child, 1002))
        .map(|child| child.id)
        .collect();
    assert_eq!(kept, one_by_one);
    assert!(kept.contains(&ghost.id) && !kept.contains(&closed.id));

    let response = get_children_stream(crate::api::util::AuthUid(1002), Path(top.id), State(state.clone()))
        .await
        .into_response();
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let body = String::from_utf8(body.to_vec()).unwrap();
    let events: Vec<&str> = body.split("\n\n").filter(|event| !event.trim().is_empty()).collect();
    let rows: Vec<serde_json::Value> = events
        .iter()
        .take_while(|event| event.starts_with("data:"))
        .map(|event| serde_json::from_str(event.trim_start_matches("data:").trim()).unwrap())
        .collect();
    let mut names: Vec<&str> = rows.iter().map(|row| row["name"].as_str().unwrap()).collect();
    names.sort_unstable();
    assert_eq!(names, ["ghost", "open"]);
    assert!(rows.iter().all(|row| row["size"] == 0), "no folder is counted before the rows are out");
    let rest = &events[rows.len()..];
    assert_eq!(rest.first().copied(), Some("event: listed\ndata: done"));
    assert_eq!(rest.last().copied(), Some("event: end\ndata: done"));
    let sizes: Vec<serde_json::Value> = rest
        .iter()
        .filter_map(|event| event.strip_prefix("event: sizes\ndata: "))
        .map(|data| serde_json::from_str(data).unwrap())
        .collect();
    assert_eq!(sizes, [serde_json::json!({ open.id.to_string(): 40 })], "the ghost folder gets no size");
}
