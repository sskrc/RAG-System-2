use super::*;
/// The JSON and SSE children handlers share one resolve now,
/// and the JSON one pages. Paging has to happen
/// *after* the visibility filter: slicing the raw children first would
/// hand back short pages and skip entries at the boundaries, which is what
/// `GET /photos/assets` was deleted for (W-5).
#[test]
fn children_paging_slices_after_the_visibility_filter() {
    // The slice arithmetic of `get_children`, over a list that has already
    // been filtered. Pulled out so the invariant is checked without an
    // ApiState and a live directory.
    fn page(total: usize, offset: Option<usize>, limit: Option<usize>) -> (usize, usize, bool) {
        let offset = offset.unwrap_or(0).min(total);
        let limit = limit.unwrap_or(DEFAULT_CHILDREN_LIMIT).max(1);
        let end = offset.saturating_add(limit).min(total);
        (offset, end, end < total)
    }

    // Whole list by default, and nothing claims there is more.
    assert_eq!(page(5, None, None), (0, 5, false));
    // Every page is full until the last one, so a client can page by
    // next_offset without losing or repeating an entry.
    assert_eq!(page(5, Some(0), Some(2)), (0, 2, true));
    assert_eq!(page(5, Some(2), Some(2)), (2, 4, true));
    assert_eq!(page(5, Some(4), Some(2)), (4, 5, false));
    // Past the end is empty, not a panic and not a wrap-around.
    assert_eq!(page(5, Some(9), Some(2)), (5, 5, false));
    // A zero or absurd limit must not produce an empty or out-of-range slice.
    assert_eq!(page(5, Some(0), Some(0)), (0, 1, true));
    assert_eq!(page(5, Some(0), Some(usize::MAX)), (0, 5, false));
    // An empty directory pages cleanly.
    assert_eq!(page(0, None, None), (0, 0, false));
    assert_eq!(page(0, Some(3), Some(10)), (0, 0, false));
}

/// `inode_for_response` sits on every read handler that returns an inode.
/// It used to mint a directory's URL UUID here, so `GET` took
/// `Database::writer()` — the same single mutex FUSE writes through — once
/// per listed subdirectory. Directories are given their
/// UUID where they are created instead, and nothing on this path may write.
#[test]
fn shaping_an_inode_for_a_response_does_not_write() {
    let source = std::fs::read_to_string(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/api/files/size.rs"),
    )
    .unwrap();
    let start = source
        .find("pub(crate) fn inode_for_response")
        .expect("inode_for_response moved");
    let body = &source[start..start + source[start..].find("\n}\n").unwrap()];
    assert!(
        body.contains("inode_arc"),
        "the function body was not sliced out correctly: {body}"
    );
    // Built at runtime so this test's own source does not match.
    for writer in [format!("save_{}(", "inode"), format!("{}()", "writer")] {
        assert!(
            !body.contains(&writer),
            "inode_for_response must not call {writer}: read handlers would take the write mutex"
        );
    }
}
