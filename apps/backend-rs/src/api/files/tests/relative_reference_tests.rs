use super::*;
use crate::api::test_support::{make_inode, test_state};
use crate::common::metadata::ROOT_INODE;

/// ```text
/// root(1) -> project(2, dir) -> model.obj(3)
///                            -> textures(4, dir) -> body.png(5)
///                            -> nested(6, dir) -> deep(7, dir) -> x.png(8)
///                            -> hidden.png(11, owned by 2000)
///         -> private(9, dir owned by 2000) -> secret.png(10, owned by 2000)
/// ```
fn seed(state: &Arc<crate::api::ApiState>) {
    for (id, parent, name, kind, uid) in [
        (2u64, ROOT_INODE, "project", FileKind::Directory, 1000u32),
        (3, 2, "model.obj", FileKind::File, 1000),
        (4, 2, "textures", FileKind::Directory, 1000),
        (5, 4, "body.png", FileKind::File, 1000),
        (6, 2, "nested", FileKind::Directory, 1000),
        (7, 6, "deep", FileKind::Directory, 1000),
        (8, 7, "x.png", FileKind::File, 1000),
        (9, ROOT_INODE, "private", FileKind::Directory, 2000),
        (10, 9, "secret.png", FileKind::File, 2000),
        (11, 2, "hidden.png", FileKind::File, 2000),
    ] {
        state
            .metadata
            .save_inode(Arc::new(make_inode(id, parent, name, kind, uid)))
            .unwrap();
        state.metadata.link_child(parent, name, id).unwrap();
    }
}

fn resolve(
    state: &Arc<crate::api::ApiState>,
    start: u64,
    relative: &str,
) -> Result<Arc<Inode>, AppError> {
    resolve_relative_inode(state, start, relative, &[1000], |parent, name| {
        state
            .metadata
            .lookup(parent.id, name)
            .map_err(|e| AppError::internal(e.to_string()))
    })
}

#[test]
fn a_reference_into_a_subfolder_resolves_in_one_walk() {
    let state = test_state();
    seed(&state);

    // What the old sibling listing could only do by recursing into every
    // subdirectory, capped at depth 3.
    assert_eq!(resolve(&state, 2, "textures/body.png").unwrap().id, 5);
    assert_eq!(resolve(&state, 2, "nested/deep/x.png").unwrap().id, 8);
    assert_eq!(resolve(&state, 2, "./nested/./deep/x.png").unwrap().id, 8);
    assert_eq!(resolve(&state, 2, "model.obj").unwrap().id, 3);
}

/// OBJ/MTL and PMX really do write `..\tex\body.png`, so the walk allows
/// `..` and leans on `check_visible` at every step instead.
#[test]
fn climbing_up_is_allowed_and_still_permission_checked() {
    let state = test_state();
    seed(&state);

    assert_eq!(resolve(&state, 4, "../nested/deep/x.png").unwrap().id, 8);
    assert_eq!(resolve(&state, 7, "../../textures/body.png").unwrap().id, 5);

    // Another user's file is not visible, whether it is reached directly
    // or through their directory.
    for attempt in ["hidden.png", "../private/secret.png"] {
        let err = resolve(&state, 2, attempt)
            .err()
            .unwrap_or_else(|| panic!("{attempt} must not resolve"));
        assert_eq!(err.status(), StatusCode::NOT_FOUND, "{attempt}");
    }

    // Past the top there is nowhere to go.
    let err = resolve(&state, 2, "../../../../x.png").expect_err("no such file");
    assert_eq!(err.status(), StatusCode::NOT_FOUND);
}

/// PA-38: `report.html` written by 2000 and shared with 1000. Resolved for
/// 1000 alone, `textures/body.png` (1000's own file, which 2000 cannot
/// read) would come back and be embedded where 2000's script runs. With
/// the author as a second viewer, only what the author could read resolves.
#[test]
fn a_reference_resolves_only_to_what_its_author_can_read_too() {
    let state = test_state();
    seed(&state);
    for (id, name) in [(12u64, "report.html"), (13, "shared.png")] {
        let mut inode = make_inode(id, 2, name, FileKind::File, 2000);
        inode
            .acl
            .entries
            .insert("1000".to_string(), vec![crate::common::inode::Permission::Read]);
        state.metadata.save_inode(Arc::new(inode)).unwrap();
        state.metadata.link_child(2, name, id).unwrap();
        // What the upload path does: 2000 now sees `project` through them.
    }
    let resolve_as = |viewers: &[u32], relative: &str| {
        resolve_relative_inode(&state, 2, relative, viewers, |parent, name| {
            state
                .metadata
                .lookup(parent.id, name)
                .map_err(|e| AppError::internal(e.to_string()))
        })
    };

    assert_eq!(resolve_as(&[1000], "textures/body.png").unwrap().id, 5);
    let err = resolve_as(&[1000, 2000], "textures/body.png").expect_err("the author cannot read it");
    assert_eq!(err.status(), StatusCode::NOT_FOUND);
    assert_eq!(resolve_as(&[1000, 2000], "shared.png").unwrap().id, 13);
}

#[test]
fn malformed_references_are_refused_rather_than_guessed() {
    let state = test_state();
    seed(&state);

    // Root-absolute: only the caller knows what its root is.
    assert_eq!(
        resolve(&state, 2, "/textures/body.png").err().unwrap().status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(resolve(&state, 2, "   ").err().unwrap().status(), StatusCode::BAD_REQUEST);
    // A file is not a directory.
    assert_eq!(
        resolve(&state, 2, "model.obj/body.png").err().unwrap().status(),
        StatusCode::BAD_REQUEST
    );
    // A handful of segments is a texture path; hundreds is a malformed
    // reference, not a deep folder.
    let deep = vec!["a"; RELATIVE_PATH_MAX_STEPS + 1].join("/");
    assert_eq!(resolve(&state, 2, &deep).err().unwrap().status(), StatusCode::BAD_REQUEST);
    // A name that is simply not there.
    assert_eq!(
        resolve(&state, 2, "textures/missing.png").err().unwrap().status(),
        StatusCode::NOT_FOUND
    );
}
