use super::*;

#[test]
fn unverified_password_share_info_keeps_only_lock_screen_fields() {
    let full = PublicShareInfo {
        name: "budget-2026.xlsx".to_string(),
        is_dir: false,
        size: 1234,
        mtime: 1_700_000_000,
        file_uuid: Some("abc".to_string()),
        preview_url: Some("/api/v1/public/shares/t/files/abc/preview".to_string()),
        has_password: true,
        expires_at: Some(1_800_000_000),
        mime_type: Some("application/vnd.ms-excel".to_string()),
        allow_write: true,
        allow_photo_mode: true,
        is_photo_album: false,
        is_chat: false,
        password_verified: true,
    };
    let redacted = redact_public_share_info(full);
    assert_eq!(redacted.name, "");
    assert_eq!(redacted.size, 0);
    assert_eq!(redacted.mtime, 0);
    assert!(redacted.file_uuid.is_none());
    assert!(redacted.preview_url.is_none());
    assert!(redacted.mime_type.is_none());
    assert!(!redacted.allow_write);
    assert!(!redacted.allow_photo_mode);
    assert!(!redacted.password_verified);
    // What the lock screen still needs.
    assert!(redacted.has_password);
    assert_eq!(redacted.expires_at, Some(1_800_000_000));
    assert!(!redacted.is_dir);
}
use crate::api::test_support::{make_inode, test_state};
use crate::common::inode::FileKind;
use crate::common::metadata::ROOT_INODE;
use std::time::SystemTime;

fn share_with(expires_at: Option<u64>, password_hash: Option<String>) -> Share {
    Share {
        token: "tok".to_string(),
        target: ShareTarget::Tree(2),
        password_hash,
        expires_at,
        created_at: 0,
        created_by: 1000,
        allow_write: false,
        allow_photo_mode: false,
    }
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

// ---------------------------------------------------------------- expiry

#[test]
fn expired_share_is_gone_and_unexpired_is_ok() {
    let expired = share_with(Some(now_secs() - 60), None);
    let err = is_share_valid(&expired).unwrap_err();
    assert_eq!(err.status(), StatusCode::GONE, "expired share must not resolve");

    assert!(is_share_valid(&share_with(Some(now_secs() + 3600), None)).is_ok());
    assert!(is_share_valid(&share_with(None, None)).is_ok(), "no expiry = never expires");
}

// -------------------------------------------------------------- password

#[test]
fn password_share_requires_a_matching_signed_cookie() {
    let share = share_with(None, Some("argon2-hash".to_string()));
    let token = "tok";

    // No cookie at all.
    let err = ensure_share_cookie(&share, &axum::http::HeaderMap::new()).unwrap_err();
    assert_eq!(err.status(), StatusCode::UNAUTHORIZED);

    // A cookie whose value was not signed for this token (forged/replayed).
    let mut headers = axum::http::HeaderMap::new();
    headers.insert(
        axum::http::header::COOKIE,
        format!("share_{token}=not-a-valid-token").parse().unwrap(),
    );
    let err = ensure_share_cookie(&share, &headers).unwrap_err();
    assert_eq!(err.status(), StatusCode::UNAUTHORIZED, "forged cookie must not pass");

    // The value signed for *another* share's token must not unlock this one.
    let binding = share.password_hash.as_deref().unwrap();
    let other = crate::common::util::sign_access_token("different-token", binding);
    let mut headers = axum::http::HeaderMap::new();
    headers.insert(
        axum::http::header::COOKIE,
        format!("share_{token}={other}").parse().unwrap(),
    );
    let err = ensure_share_cookie(&share, &headers).unwrap_err();
    assert_eq!(err.status(), StatusCode::UNAUTHORIZED, "cookie is bound to its own token");

    // The correctly signed value passes.
    let good = crate::common::util::sign_access_token(token, binding);
    let mut headers = axum::http::HeaderMap::new();
    headers.insert(
        axum::http::header::COOKIE,
        format!("share_{token}={good}").parse().unwrap(),
    );
    assert!(ensure_share_cookie(&share, &headers).is_ok());

    // Changing the password retires every cookie issued for the old one.
    let rehashed = share_with(None, Some(crate::common::util::hash_password("new password")));
    assert_eq!(
        ensure_share_cookie(&rehashed, &headers).unwrap_err().status(),
        StatusCode::UNAUTHORIZED,
        "a new password must not accept the old unlock cookie"
    );

    // A share without a password never demands a cookie.
    assert!(ensure_share_cookie(&share_with(None, None), &axum::http::HeaderMap::new()).is_ok());
}

// ------------------------------------------------------- escaping a share

/// ```text
/// root(1) -> shared(2, dir) -> inside(3, file)
///                           -> model.pmx(5, file)
///                           -> tex(6, dir) -> body.png(7, file)
///         -> outside.txt(4, file)
///         -> elsewhere(8, dir) -> other.png(9, file)
/// ```
///
/// The share targets inode 2, so `inside`, `model.pmx` and `tex/body.png`
/// are reachable; `outside.txt` and `elsewhere/` are not.
fn seed_tree(state: &Arc<ApiState>) {
    let uid = 1000;
    for (id, parent, name, kind) in [
        (2u64, ROOT_INODE, "shared", FileKind::Directory),
        (3, 2, "inside.txt", FileKind::File),
        (4, ROOT_INODE, "outside.txt", FileKind::File),
        (5, 2, "model.pmx", FileKind::File),
        (6, 2, "tex", FileKind::Directory),
        (7, 6, "body.png", FileKind::File),
        (8, ROOT_INODE, "elsewhere", FileKind::Directory),
        (9, 8, "other.png", FileKind::File),
    ] {
        state
            .metadata
            .save_inode(Arc::new(make_inode(id, parent, name, kind, uid)))
            .unwrap();
        state.metadata.link_child(parent, name, id).unwrap();
    }
}

fn shared_root(state: &Arc<ApiState>) -> ShareNode {
    ShareNode::Inode(Arc::new((*state.metadata.get_inode(2).unwrap().unwrap()).clone()))
}

#[test]
fn path_traversal_out_of_the_share_is_rejected() {
    let state = test_state();
    seed_tree(&state);
    let root = shared_root(&state);

    // The file that really is inside the share resolves.
    let ok = resolve_shared_inode(&state, &root, Some(&"inside.txt".to_string()), 1000)
        .expect("a file inside the share must resolve");
    assert_eq!(ok.id, 3);

    // Every spelling of "climb out of the share" is refused.
    for attempt in [
        "../outside.txt",
        "..",
        "./../outside.txt",
        "inside.txt/../../outside.txt",
        "/../outside.txt",
    ] {
        let err = resolve_shared_inode(&state, &root, Some(&attempt.to_string()), 1000)
            .err()
            .unwrap_or_else(|| panic!("{attempt} must not resolve"));
        assert_eq!(err.status(), StatusCode::BAD_REQUEST, "{attempt}");
    }

    // A name that simply is not in the share is a 404, not a silent root hit.
    let err = resolve_shared_inode(&state, &root, Some(&"outside.txt".to_string()), 1000)
        .expect_err("a sibling of the share root must not resolve");
    assert_eq!(err.status(), StatusCode::NOT_FOUND);
}

#[test]
fn uuid_outside_the_share_subtree_is_rejected() {
    let state = test_state();
    seed_tree(&state);
    let root = shared_root(&state);

    // The uuid of a file inside the share resolves.
    let ok = resolve_shared_inode_by_uuid(&state, &root, "uuid-3", 1000)
        .expect("a uuid inside the share must resolve");
    assert_eq!(ok.id, 3);

    // The uuid of a file outside it must not, even though the visitor
    // knows the uuid and the share owner can read the file.
    let err = resolve_shared_inode_by_uuid(&state, &root, "uuid-4", 1000)
        .expect_err("a uuid outside the share must not resolve");
    assert_eq!(err.status(), StatusCode::NOT_FOUND);

    // An unknown uuid is a 404 rather than a panic.
    let err = resolve_shared_inode_by_uuid(&state, &root, "uuid-does-not-exist", 1000)
        .expect_err("unknown uuid must not resolve");
    assert_eq!(err.status(), StatusCode::NOT_FOUND);
}

#[test]
fn share_scope_resolve_reads_path_as_relative_to_the_uuid() {
    let state = test_state();
    seed_tree(&state);
    let root = shared_root(&state);

    // Both present: the path is resolved from the directory holding the
    // uuid, which is how a viewer resolves a reference found inside the
    // file it is showing. `tex/` is a level below the share root, and the
    // old share listing could not address it at all.
    let got = share_scope::resolve_inode(
        &state,
        &root,
        1000,
        Some(&"uuid-5".to_string()),
        Some(&"tex/body.png".to_string()),
    )
    .map(|(node, _scope)| node.into_inode().unwrap())
    .unwrap();
    assert_eq!(got.id, 7);

    // The uuid branch stays confined to the share, so an outside uuid
    // cannot be used to bypass the path check.
    let err = share_scope::resolve_inode(
        &state,
        &root,
        1000,
        Some(&"uuid-4".to_string()),
        Some(&"inside.txt".to_string()),
    )
    .err()
    .expect("an outside uuid must not resolve even with a valid path alongside");
    assert_eq!(err.status(), StatusCode::NOT_FOUND);

    // A blank uuid falls through to the path branch rather than resolving
    // the share root by accident.
    let got = share_scope::resolve_inode(
        &state,
        &root,
        1000,
        Some(&"   ".to_string()),
        Some(&"inside.txt".to_string()),
    )
    .map(|(node, _scope)| node.into_inode().unwrap())
    .unwrap();
    assert_eq!(got.id, 3);

    // A uuid on its own still resolves to that file.
    let got = share_scope::resolve_inode(
        &state,
        &root,
        1000,
        Some(&"uuid-3".to_string()),
        None,
    )
    .map(|(node, _scope)| node.into_inode().unwrap())
    .unwrap();
    assert_eq!(got.id, 3);
}

#[test]
fn relative_reference_resolves_from_the_files_own_directory() {
    let state = test_state();
    seed_tree(&state);
    let root = shared_root(&state);

    for reference in ["tex/body.png", "./tex/body.png", "tex/./body.png", "tex/../tex/body.png"] {
        let got = resolve_shared_relative(&state, &root, "uuid-5", reference, 1000)
            .unwrap_or_else(|e| panic!("{reference} must resolve, got {e:?}"));
        assert_eq!(got.id, 7, "{reference}");
    }

    // A sibling of the model, i.e. the `mtllib` case.
    let got = resolve_shared_relative(&state, &root, "uuid-5", "inside.txt", 1000).unwrap();
    assert_eq!(got.id, 3);
}

/// `..` is allowed during the walk because OBJ/MTL and PMX write it, so the
/// containment check on the *result* is what keeps a share closed.
#[test]
fn relative_reference_cannot_climb_out_of_the_share() {
    let state = test_state();
    seed_tree(&state);
    let root = shared_root(&state);

    // Inside the share, `..` is a legitimate step: from tex/body.png back
    // up to a sibling of the model.
    let got = resolve_shared_relative(&state, &root, "uuid-7", "../inside.txt", 1000)
        .expect("climbing back inside the share is fine");
    assert_eq!(got.id, 3);

    for attempt in [
        "../outside.txt",
        "../elsewhere/other.png",
        "tex/../../outside.txt",
        "../../outside.txt",
    ] {
        let err = resolve_shared_relative(&state, &root, "uuid-5", attempt, 1000)
            .err()
            .unwrap_or_else(|| panic!("{attempt} must not resolve"));
        assert_eq!(err.status(), StatusCode::NOT_FOUND, "{attempt}");
    }

    // A root-absolute reference is refused rather than quietly treated as
    // relative: only the caller knows what its root is.
    let err = resolve_shared_relative(&state, &root, "uuid-5", "/outside.txt", 1000)
        .expect_err("an absolute path must not resolve");
    assert_eq!(err.status(), StatusCode::BAD_REQUEST);

    // The share root itself is not a way out either.
    let err = resolve_shared_relative(&state, &root, "uuid-4", "outside.txt", 1000)
        .expect_err("a base outside the share must not resolve");
    assert_eq!(err.status(), StatusCode::NOT_FOUND);
}

/// A walk that went out of the share and came back, or that stopped on a
/// name outside it, used to answer with a status code that told a visitor
/// whether the name exists and whether it is a file (SE-36). Every way out
/// is the same 404, with the same text.
#[test]
fn relative_reference_gives_the_same_answer_for_every_name_outside() {
    let state = test_state();
    seed_tree(&state);
    let root = shared_root(&state);

    let outcome = |reference: &str| {
        resolve_shared_relative(&state, &root, "uuid-5", reference, 1000)
            .err()
            .unwrap_or_else(|| panic!("{reference} must not resolve"))
    };
    // A file outside, a folder outside, a name that is not there, entered
    // as if it were a folder or not, and back into the share.
    let outside = [
        "../outside.txt",
        "../outside.txt/x",
        "../no-such.txt",
        "../no-such.txt/x",
        "../elsewhere",
        "../elsewhere/other.png",
        "../elsewhere/no-such.png",
        "../outside.txt/../shared/inside.txt",
        "../no-such/../shared/inside.txt",
        "../elsewhere/../shared/inside.txt",
        "../elsewhere/../shared/tex/body.png",
        "../../outside.txt",
        "tex/../../outside.txt",
        "..",
    ];
    for reference in outside {
        assert_eq!(
            outcome(reference),
            AppError::not_found("File not found".to_string()),
            "{reference}"
        );
    }

    // Inside the share a file is not a folder either: the same 404 as a
    // name that is not there, not a 400 about files.
    for reference in ["inside.txt/x", "tex/body.png/x", "tex/body.png/../x", "tex/no-such/x"] {
        assert_eq!(
            outcome(reference),
            AppError::not_found("File not found".to_string()),
            "{reference}"
        );
    }
}

/// The root is the floor of the walk, not a place it may not stand: a
/// `..` that lands on it is a reference to the share root, and anything
/// that stays inside still resolves.
#[test]
fn relative_reference_may_stand_on_the_share_root() {
    let state = test_state();
    seed_tree(&state);
    let root = shared_root(&state);
    let from_body = |reference: &str| {
        resolve_shared_relative(&state, &root, "uuid-7", reference, 1000).map(|inode| inode.id)
    };
    assert_eq!(from_body(".."), Ok(2));
    assert_eq!(from_body("../inside.txt"), Ok(3));
    assert_eq!(from_body("../tex/body.png"), Ok(7));
    assert_eq!(from_body("../tex/../inside.txt"), Ok(3));
    assert_eq!(from_body("../../shared/inside.txt").map_err(|e| e.status()), Err(StatusCode::NOT_FOUND));
    assert_eq!(from_body("../../outside.txt").map_err(|e| e.status()), Err(StatusCode::NOT_FOUND));
}

/// The same, through the entry the public routes use.
#[test]
fn relative_reference_by_uuid_and_path_is_closed_too() {
    let state = test_state();
    seed_tree(&state);
    let root = shared_root(&state);
    for reference in [
        "../outside.txt/x",
        "../no-such.txt/x",
        "../outside.txt/../shared/inside.txt",
        "../no-such/../shared/inside.txt",
        "../elsewhere/../shared/inside.txt",
    ] {
        let err = share_scope::resolve_inode(
            &state,
            &root,
            1000,
            Some(&"uuid-5".to_string()),
            Some(&reference.to_string()),
        )
        .err()
        .unwrap_or_else(|| panic!("{reference} must not resolve"));
        assert_eq!(err.status(), StatusCode::NOT_FOUND, "{reference}");
    }
}

/// A single-file share says "this one file". Resolving from its parent
/// would hand out the neighbours it deliberately did not share.
#[test]
fn relative_reference_needs_a_directory_share() {
    let state = test_state();
    seed_tree(&state);
    let file_root = ShareNode::Inode(Arc::new((*state.metadata.get_inode(5).unwrap().unwrap()).clone()));

    let err = resolve_shared_relative(&state, &file_root, "uuid-5", "tex/body.png", 1000)
        .expect_err("a file share must not resolve relative references");
    assert_eq!(err.status(), StatusCode::BAD_REQUEST);
}

/// Public-share handlers run unauthenticated but act with the share's
/// creator's rights, so the whole permission boundary is "was the target
/// checked against the share's scope first". The creator's uid for a
/// change comes only from a `ScopedShare`, whose fields and constructor
/// are private to `share_scope` — the compiler refuses `ScopedShare { .. }`
/// and `ScopedShare::mint(..)` from out here, which is what makes holding
/// one mean the check ran. The reads are the owner's handlers, which
/// resolve the share themselves (`FileAccess`, `PhotoAccess`, the
/// downloads' `Reader`); none is called with an identity made for the
/// creator (architecture-review-photo-access-2026-10-17.md).
///
/// This pins what privacy cannot express: that no signed-in identity
/// (`AuthUid`) is made for anyone on the share's paths, and that every
/// `ScopedShare` handed out by `share_scope` comes from a function that
/// checks something.
#[test]
fn owner_impersonation_only_comes_from_a_scope_check() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/api");
    // `AuthUid(..)` is only ever a pattern — a handler's parameter
    // (`AuthUid(uid): AuthUid`) or an extractor's `let` — never a value
    // made for someone.
    let identity = regex::Regex::new(r"AuthUid\(\w+\)(\s*[:=])?").unwrap();
    // The share's own code is every file of `shares/` but its tests (`shares/tests/`).
    let mut files: Vec<String> = std::fs::read_dir(root.join("shares"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "rs"))
        .map(|path| format!("shares/{}", path.file_name().unwrap().to_string_lossy()))
        .collect();
    files.sort();
    assert!(files.len() > 1, "the share's files moved: {files:?}");
    files.extend(["file_access.rs", "photos/access.rs", "download.rs"].map(String::from));
    for file in &files {
        let source = std::fs::read_to_string(root.join(file)).unwrap();
        for (n, line) in crate::common::source_scan::production_lines(&source) {
            for hit in identity.captures_iter(line) {
                assert!(hit.get(1).is_some(), "{file}:{} makes an identity: {}", n + 1, line.trim());
            }
        }
    }

    // Every function in share_scope that hands out a ScopedShare has to be
    // one that checks something, so list them explicitly: adding one is a
    // deliberate act that shows up here.
    let source = std::fs::read_to_string(root.join("shares/mod.rs")).unwrap();
    let module_start = source.find("mod share_scope {").expect("the share_scope module moved");
    let module_end = source[module_start..]
        .find("\n}\n")
        .map(|end| module_start + end)
        .expect("could not find the end of share_scope");
    let minting: Vec<&str> = source[module_start..module_end]
        .lines()
        .filter(|line| line.contains("ScopedShare::mint("))
        .collect();
    assert_eq!(
        minting.len(),
        3,
        "a new ScopedShare source appeared; confirm it performs a scope check first: {minting:?}"
    );
}
