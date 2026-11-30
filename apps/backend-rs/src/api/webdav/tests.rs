use super::*;
use crate::common::dead_props::{xattr_name_allowed, DEAD_PROP_XATTR_PREFIX, XMLNS_NS};
use crate::common::inode::Acl;
use std::collections::HashMap;

fn sample_inode() -> Inode {
    let now = SystemTime::UNIX_EPOCH;
    Inode {
        id: 42,
        parent_id: 1,
        name: "sample.txt".to_string(),
        kind: FileKind::File,
        owner_uid: 1000,
        owner_gid: 1000,
        mode: 0o644,
        acl: Acl::default(),
        file_uuid: "uuid-42".to_string(),
        size: 12,
        content_version: 0,
        mount_id: crate::common::inode::NATIVE_MOUNT,
        atime: now,
        mtime: now,
        ctime: now,
        crtime: now,
        nlink: 1,
        xattrs: HashMap::new(),
        symlink_target: None,
    }
}

fn dav_request(destination: &str, overwrite: bool) -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert("destination", format!("http://localhost/dav{destination}").parse().unwrap());
    headers.insert("overwrite", if overwrite { "T" } else { "F" }.parse().unwrap());
    headers
}

fn names(state: &Arc<super::super::ApiState>, parent: u64) -> Vec<String> {
    let mut names = state
        .metadata
        .readdir(parent)
        .unwrap()
        .into_iter()
        .map(|entry| entry.name)
        .collect::<Vec<_>>();
    names.sort();
    names
}

/// SE-19: the move was authorized for the inode `source`. A name that
/// leads to another inode by the time of the move (a swap in between) is
/// a 409, and the other inode stays where it is.
#[tokio::test]
async fn a_move_leaves_a_name_that_was_swapped_after_the_check() {
    use crate::common::metadata::ROOT_INODE;
    let (state, pool) = crate::api::test_support::test_state_with_pool();
    let upload = pool.join("upload");
    std::fs::write(&upload, b"x").unwrap();
    let put = |name: &str| {
        state
            .files.sources().native()
            .import_file(ROOT_INODE, name, &upload, 0, 0, 0o644, Acl::default())
            .unwrap()
    };
    let source = put("x");
    // The move the request raced with: `x` steps aside, a stranger's file takes its name.
    state.metadata.rename_entry(ROOT_INODE, "x", ROOT_INODE, "y").unwrap();
    let stranger = put("x");

    let error = state
        .files
        .rename(&crate::fsops::OpCtx::user(0, crate::fsops::Source::WebDav), &source, ROOT_INODE, "z")
        .expect_err("the name is not what was authorized");

    assert_eq!(error, crate::common::fs_error::FsError::Changed);
    assert_eq!(state.metadata.lookup(ROOT_INODE, "x").unwrap(), Some(stranger.id), "the stranger's file was not moved");
    assert_eq!(state.metadata.lookup(ROOT_INODE, "z").unwrap(), None);
    assert_eq!(state.metadata.lookup(ROOT_INODE, "y").unwrap(), Some(source.id));
    let _ = std::fs::remove_dir_all(&pool);
}

/// PA-10: moving a/Photos/Photos onto a/Photos (it holds the source) is
/// refused and leaves both trees; a copy that fails part way leaves the
/// destination it would have replaced, and no staging entry.
#[tokio::test]
async fn an_overwrite_neither_eats_its_source_nor_loses_the_old_destination() {
    use crate::common::metadata::ROOT_INODE;
    let (state, pool) = crate::api::test_support::test_state_with_pool();
    let dir = |parent: u64, name: &str| {
        state
            .files.sources().native()
            .create_directory(parent, name, 0, 0, 0o755, Acl::default())
            .unwrap()
            .id
    };
    let outer = dir(ROOT_INODE, "Photos");
    let inner = dir(outer, "Photos");
    let source = pool.join("upload");
    std::fs::write(&source, b"photo").unwrap();
    state
        .files.sources().native()
        .import_file(inner, "a.jpg", &source, 0, 0, 0o644, Acl::default())
        .unwrap();

    let response = handle_copy_move(
        0,
        &dav_request("/Photos", true),
        state.clone(),
        vec!["Photos".to_string(), "Photos".to_string()],
        true,
    )
    .await;
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert_eq!(names(&state, inner), vec!["a.jpg".to_string()]);

    // A file whose content is gone cannot be copied: the copy fails,
    // and the file it would have replaced is still there.
    std::fs::write(&source, b"keep me").unwrap();
    let kept = state
        .files.sources().native()
        .import_file(ROOT_INODE, "kept.txt", &source, 0, 0, 0o644, Acl::default())
        .unwrap();
    let broken = state
        .files.sources().native()
        .import_file(ROOT_INODE, "broken.txt", &source, 0, 0, 0o644, Acl::default())
        .unwrap();
    std::fs::remove_file(pool.join(&broken.file_uuid)).unwrap();
    let response = handle_copy_move(
        0,
        &dav_request("/kept.txt", true),
        state.clone(),
        vec!["broken.txt".to_string()],
        false,
    )
    .await;
    assert!(response.status().is_client_error(), "{}", response.status());
    assert_eq!(state.metadata.lookup(ROOT_INODE, "kept.txt").unwrap(), Some(kept.id));
    assert_eq!(names(&state, ROOT_INODE), vec!["Photos", "broken.txt", "kept.txt"]);

    // A copy that works replaces it, and leaves no staging entry.
    let response = handle_copy_move(
        0,
        &dav_request("/copy.txt", true),
        state.clone(),
        vec!["kept.txt".to_string()],
        false,
    )
    .await;
    assert_eq!(response.status(), StatusCode::CREATED);
    let response = handle_copy_move(
        0,
        &dav_request("/kept.txt", true),
        state.clone(),
        vec!["copy.txt".to_string()],
        false,
    )
    .await;
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    assert_ne!(state.metadata.lookup(ROOT_INODE, "kept.txt").unwrap(), Some(kept.id));
    assert_eq!(names(&state, ROOT_INODE), vec!["Photos", "broken.txt", "copy.txt", "kept.txt"]);
    let _ = std::fs::remove_dir_all(&pool);
}

fn dav_request_as(destination: Option<&str>) -> HeaderMap {
    let mut headers = HeaderMap::new();
    if let Some(destination) = destination {
        headers.insert("destination", format!("http://localhost/dav{destination}").parse().unwrap());
        headers.insert("overwrite", "F".parse().unwrap());
    }
    headers
}

fn acl_of(entries: &[(&str, &[crate::common::inode::Permission])]) -> Acl {
    Acl {
        entries: entries
            .iter()
            .map(|(principal, perms)| (principal.to_string(), perms.to_vec()))
            .collect(),
        ..Acl::default()
    }
}

/// SR-15: in a sticky folder everyone may write, a MOVE takes a name out
/// only for the folder's owner, the item's owner or an admin, as FUSE's
/// rename and the Web's move do. Write on the file (inherited from the
/// folder) is not enough.
#[tokio::test]
async fn a_move_out_of_a_sticky_folder_needs_an_owner() {
    use crate::common::inode::Permission::{Execute, Read, Write};
    use crate::common::metadata::ROOT_INODE;
    let (state, pool) = crate::api::test_support::test_state_with_pool();
    let shared_acl = Acl {
        inherit: true,
        ..acl_of(&[("*", &[Read, Write, Execute])])
    };
    let shared = state
        .files.sources().native()
        .create_directory(ROOT_INODE, "shared", 10001, 10001, 0o1777, shared_acl.clone())
        .unwrap();
    state
        .files.sources().native()
        .create_directory(ROOT_INODE, "mine", 10002, 10002, 0o755, Acl::default())
        .unwrap();
    let source = pool.join("upload");
    std::fs::write(&source, b"theirs").unwrap();
    let theirs = state
        .files.sources().native()
        .import_file(shared.id, "a.txt", &source, 10003, 10003, 0o644, shared_acl)
        .unwrap();
    assert!(crate::services::access::check_writable(&state, &theirs, 10002), "Write comes with the folder");

    let move_as = |uid: u32, to: &'static str| {
        let state = state.clone();
        async move {
            handle_copy_move(
                uid,
                &dav_request_as(Some(to)),
                state,
                vec!["shared".to_string(), "a.txt".to_string()],
                true,
            )
            .await
            .status()
        }
    };
    assert_eq!(move_as(10002, "/mine/a.txt").await, StatusCode::FORBIDDEN);
    assert_eq!(move_as(10002, "/shared/renamed.txt").await, StatusCode::FORBIDDEN);
    assert_eq!(state.metadata.lookup(shared.id, "a.txt").unwrap(), Some(theirs.id));
    // Its owner may.
    assert_eq!(move_as(10003, "/shared/renamed.txt").await, StatusCode::CREATED);
    assert_eq!(state.metadata.lookup(shared.id, "renamed.txt").unwrap(), Some(theirs.id));
    let _ = std::fs::remove_dir_all(&pool);
}

/// SR-59: a DELETE or MOVE of a hard link's other name works on that
/// name, checked against its own directory. It used to check and remove
/// the inode's first name, in someone else's folder.
#[tokio::test]
async fn a_hard_links_own_name_is_the_one_deleted_or_moved() {
    use crate::common::inode::Permission::{Read, Write};
    use crate::common::metadata::ROOT_INODE;
    let (state, pool) = crate::api::test_support::test_state_with_pool();
    let theirs = state
        .files.sources().native()
        .create_directory(ROOT_INODE, "a", 1001, 1001, 0o755, acl_of(&[("1002", &[Read, Write])]))
        .unwrap();
    let mine = state
        .files.sources().native()
        .create_directory(ROOT_INODE, "b", 1002, 1002, 0o755, Acl::default())
        .unwrap();
    let source = pool.join("upload");
    std::fs::write(&source, b"shared").unwrap();
    let file = state
        .files.sources().native()
        .import_file(theirs.id, "x.txt", &source, 1001, 1001, 0o644, acl_of(&[("1002", &[Read, Write])]))
        .unwrap();
    state.metadata.link_child(mine.id, "link.txt", file.id).unwrap();

    let response = handle_copy_move(
        1002,
        &dav_request_as(Some("/b/moved.txt")),
        state.clone(),
        vec!["b".to_string(), "link.txt".to_string()],
        true,
    )
    .await;
    assert_eq!(response.status(), StatusCode::CREATED);
    assert_eq!(names(&state, mine.id), vec!["moved.txt"]);
    assert_eq!(names(&state, theirs.id), vec!["x.txt"], "the first name stays");

    let response = handle_delete(
        1002,
        &dav_request_as(None),
        state.clone(),
        vec!["b".to_string(), "moved.txt".to_string()],
    )
    .await;
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    assert!(names(&state, mine.id).is_empty());
    assert_eq!(names(&state, theirs.id), vec!["x.txt"], "the first name stays");
    assert!(state.metadata.get_inode(file.id).unwrap().is_some());
    let _ = std::fs::remove_dir_all(&pool);
}

/// PA-46: a PUT body arrives as a stream and is staged on disk; an
/// overwrite keeps the file (its inode and uuid); other bodies are XML
/// and capped.
#[tokio::test]
async fn a_put_streams_its_body_and_an_overwrite_keeps_the_file() {
    use crate::common::metadata::ROOT_INODE;
    let (state, pool) = crate::api::test_support::test_state_with_pool();
    let headers = HeaderMap::new();
    let put = |chunks: Vec<&'static [u8]>| {
        let state = state.clone();
        let headers = headers.clone();
        async move {
            let stream = tokio_stream::iter(
                chunks.into_iter().map(|chunk| Ok::<_, std::io::Error>(Bytes::from_static(chunk))),
            );
            handle(
                AuthUid(0),
                Method::PUT,
                "/dav/note.txt".parse().unwrap(),
                headers,
                State(state),
                Body::from_stream(stream),
            )
            .await
        }
    };
    let content = |state: &Arc<super::super::ApiState>| {
        let ino = state.metadata.lookup(ROOT_INODE, "note.txt").unwrap().unwrap();
        let inode = state.metadata.get_inode(ino).unwrap().unwrap();
        let bytes = std::fs::read(state.files.read(&inode).unwrap().path()).unwrap();
        (inode.id, inode.file_uuid.clone(), inode.size, bytes)
    };

    assert_eq!(put(vec![b"first ", b"version"]).await.status(), StatusCode::CREATED);
    let (ino, uuid, size, bytes) = content(&state);
    assert_eq!((size, bytes.as_slice()), (13, b"first version".as_slice()));

    assert_eq!(put(vec![b"second"]).await.status(), StatusCode::NO_CONTENT);
    let after = content(&state);
    assert_eq!((after.0, after.1.clone()), (ino, uuid), "an overwrite keeps the file");
    assert_eq!((after.2, after.3.as_slice()), (6, b"second".as_slice()));

    let response = handle(
        AuthUid(0),
        Method::from_bytes(b"PROPFIND").unwrap(),
        "/dav/".parse().unwrap(),
        headers.clone(),
        State(state.clone()),
        Body::from(vec![b' '; XML_BODY_LIMIT + 1]),
    )
    .await;
    assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    let _ = std::fs::remove_dir_all(&pool);
}

/// PA-47: an infinite PROPFIND — asked for, or implied by a missing
/// Depth header — is refused the RFC 4918 way; one level still works.
#[tokio::test]
async fn an_infinite_propfind_is_refused_and_one_level_answers() {
    let (state, pool) = crate::api::test_support::test_state_with_pool();
    let propfind = |depth: Option<&str>| {
        let mut headers = HeaderMap::new();
        if let Some(depth) = depth {
            headers.insert("depth", depth.parse().unwrap());
        }
        let state = state.clone();
        async move {
            handle(
                AuthUid(0),
                Method::from_bytes(b"PROPFIND").unwrap(),
                "/dav/".parse().unwrap(),
                headers,
                State(state),
                Body::empty(),
            )
            .await
        }
    };
    for depth in [None, Some("infinity")] {
        let response = propfind(depth).await;
        assert_eq!(response.status(), StatusCode::FORBIDDEN, "{depth:?}");
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        assert!(String::from_utf8_lossy(&body).contains("propfind-finite-depth"));
    }
    assert_eq!(propfind(Some("1")).await.status().as_u16(), 207);
    let _ = std::fs::remove_dir_all(&pool);
}

/// SR-19: a body nested deeper than the parser can recurse is a 400,
/// counted before it is parsed. 300,000 levels fit in the 1 MiB body and
/// overflowed the stack, aborting the process. A stored dead property
/// that deep (FUSE's setxattr takes 64 KiB) is listed as text.
#[tokio::test]
async fn a_deeply_nested_body_is_refused_before_it_is_parsed() {
    use crate::common::xml_depth::MAX_XML_NESTING;
    let (state, pool) = crate::api::test_support::test_state_with_pool();
    let source = pool.join("upload");
    std::fs::write(&source, b"note").unwrap();
    state
        .files.sources().native()
        .import_file(crate::common::metadata::ROOT_INODE, "note.txt", &source, 0, 0, 0o644, Acl::default())
        .unwrap();
    let send = |method: &'static [u8], body: String| {
        let mut headers = HeaderMap::new();
        headers.insert("depth", "0".parse().unwrap());
        let state = state.clone();
        async move {
            handle(
                AuthUid(0),
                Method::from_bytes(method).unwrap(),
                "/dav/note.txt".parse().unwrap(),
                headers,
                State(state),
                Body::from(body),
            )
            .await
        }
    };

    let deep = "<a>".repeat(300_000);
    assert!(deep.len() <= XML_BODY_LIMIT);
    let propfind = format!(r#"<D:propfind xmlns:D="DAV:"><D:prop>{deep}"#);
    assert_eq!(send(b"PROPFIND", propfind).await.status(), StatusCode::BAD_REQUEST);
    let proppatch = format!(
        r#"<D:propertyupdate xmlns:D="DAV:"><D:set><D:prop><x:p xmlns:x="urn:x">{deep}"#
    );
    assert_eq!(send(b"PROPPATCH", proppatch).await.status(), StatusCode::BAD_REQUEST);

    // Within the limit, a nested value is stored and listed as markup.
    let value = format!("{}v{}", "<b>".repeat(MAX_XML_NESTING - 8), "</b>".repeat(MAX_XML_NESTING - 8));
    let proppatch = format!(
        r#"<D:propertyupdate xmlns:D="DAV:"><D:set><D:prop><x:p xmlns:x="urn:x">{value}</x:p></D:prop></D:set></D:propertyupdate>"#
    );
    assert_eq!(send(b"PROPPATCH", proppatch).await.status().as_u16(), 207);

    let stored_deep = "<a>".repeat(16_000);
    assert!(stored_deep.len() <= DEAD_PROP_MAX_VALUE_BYTES);
    assert!(!is_well_formed_fragment(&stored_deep));
    let mut inode = sample_inode();
    inode
        .xattrs
        .insert(format!("{DEAD_PROP_XATTR_PREFIX}urn%3Ax|deep"), stored_deep.clone().into_bytes());
    let props = dead_properties_for_inode(&inode);
    assert!(matches!(&props[0].1, PropertyValue::Text(text) if *text == stored_deep));
    let _ = std::fs::remove_dir_all(&pool);
}

/// SE-75: a PROPFIND answer has to stay well-formed XML whatever the
/// names and values in it are. A name with U+FFFE (one made before it was
/// refused), a stored value with a control character and a processing
/// instruction called `xml` each made the whole listing unreadable to a
/// conforming parser.
#[tokio::test]
async fn a_propfind_answer_is_well_formed_whatever_the_names_and_values() {
    use crate::common::metadata::ROOT_INODE;
    let (state, pool) = crate::api::test_support::test_state_with_pool();
    let source = pool.join("upload");
    std::fs::write(&source, b"note").unwrap();
    let import = |name: &str| {
        state
            .files.sources().native()
            .import_file(ROOT_INODE, name, &source, 0, 0, 0o644, Acl::default())
            .unwrap()
    };
    let bad_name = import("b\u{FFFE}.txt");
    let _ = import("note.txt");
    let send = |method: &'static [u8], path: &'static str, depth: &'static str, body: String| {
        let mut headers = HeaderMap::new();
        headers.insert("depth", depth.parse().unwrap());
        let state = state.clone();
        async move {
            let response = handle(
                AuthUid(0),
                Method::from_bytes(method).unwrap(),
                path.parse().unwrap(),
                headers,
                State(state),
                Body::from(body),
            )
            .await;
            let status = response.status();
            let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
            (status, String::from_utf8_lossy(&bytes).into_owned())
        }
    };
    let well_formed = |body: &str| {
        Document::parse(body).unwrap_or_else(|e| panic!("{e}\n{body}"));
    };

    // (1) A name outside XML's Char is listed with a replacement.
    let (status, body) = send(b"PROPFIND", "/dav/", "1", String::new()).await;
    assert_eq!(status.as_u16(), 207);
    well_formed(&body);
    assert!(body.contains("b\u{FFFD}.txt"), "{body}");
    let _ = bad_name;

    // (2) A processing instruction called xml, in any case, is refused
    // by PROPPATCH and listed as text when it is stored some other way.
    for pi in ["<?xml?>", "<?XML x?>", "<?Xml version=\"1.0\"?>"] {
        let patch = format!(
            r#"<D:propertyupdate xmlns:D="DAV:"><D:set><D:prop><Z:p xmlns:Z="urn:z">{pi}</Z:p></D:prop></D:set></D:propertyupdate>"#
        );
        let (status, _) = send(b"PROPPATCH", "/dav/note.txt", "0", patch).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{pi}");
        assert!(!is_well_formed_fragment(pi), "{pi}");
    }
    let mut inode = sample_inode();
    let name = DavQName::new(Some("urn:z"), "p");
    inode.xattrs.insert(dead_prop_xattr_key(&name), b"<?XML x?>".to_vec());
    assert_eq!(
        dead_properties_for_inode(&inode),
        vec![(name, PropertyValue::Text("<?XML x?>".to_string()))]
    );
    // Other instructions are still markup; a character XML cannot hold
    // is refused wherever it sits in a fragment.
    assert!(is_well_formed_fragment("<?target data?>"));
    for bad in ["<!--a\u{1}b-->", "<?t a\u{1}b?>", "<a b=\"\u{1}\"/>", "<a>\u{FFFE}</a>", "\u{0}"] {
        assert!(!is_well_formed_fragment(bad), "{bad:?}");
    }

    // (3) A stored value with a control character is text with the
    // character replaced; a namespace with one is not listed at all.
    let ns = state.metadata.lookup(ROOT_INODE, "note.txt").unwrap().unwrap();
    let mut note = (*state.metadata.get_inode(ns).unwrap().unwrap()).clone();
    note.xattrs.insert(format!("{DEAD_PROP_XATTR_PREFIX}urn%3Aa|y"), b"a\x01b\xef\xbf\xbe".to_vec());
    note.xattrs.insert(format!("{DEAD_PROP_XATTR_PREFIX}%01|x"), b"v".to_vec());
    assert!(!xattr_name_allowed(&format!("{DEAD_PROP_XATTR_PREFIX}%01|x")));
    assert!(!xattr_name_allowed(&format!("{DEAD_PROP_XATTR_PREFIX}a%EF%BF%BF|x")));
    assert!(xattr_name_allowed(&format!("{DEAD_PROP_XATTR_PREFIX}urn%3Aa|y")));
    let mut out = String::new();
    append_propfind_response(
        &mut out,
        &Arc::new(note),
        &["note.txt".to_string()],
        &PropfindMode::AllProp { include: vec![] },
        false,
    );
    well_formed(&format!(r#"<D:multistatus xmlns:D="DAV:">{out}</D:multistatus>"#));
    assert!(!out.contains('\u{1}') && !out.contains('\u{FFFE}'), "{out}");
    let _ = std::fs::remove_dir_all(&pool);
}

/// SE-75: and a name with U+FFFE or U+FFFF cannot be made through WebDAV.
#[tokio::test]
async fn a_name_xml_cannot_hold_is_not_created_over_webdav() {
    let (state, pool) = crate::api::test_support::test_state_with_pool();
    for path in ["/dav/b%EF%BF%BE.txt", "/dav/b%EF%BF%BF.txt"] {
        let headers = HeaderMap::new();
        let response = handle(
            AuthUid(0),
            Method::PUT,
            path.parse().unwrap(),
            headers,
            State(state.clone()),
            Body::from("x"),
        )
        .await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{path}");
    }
    let _ = std::fs::remove_dir_all(&pool);
}

/// SC-42: a dead property's name is written as an element name. One set
/// through FUSE or SMB that is not an NCName is not listed, and FUSE's
/// setxattr refuses it; a name PROPPATCH stores still round-trips, and
/// other xattrs are left alone.
#[test]
fn a_dead_property_name_that_is_not_an_xml_name_is_not_listed() {
    let mut inode = sample_inode();
    for bad in [
        "urn%3Ax|a%3E%3C%2FD%3Aprop%3E%3Cx",
        "urn%3Ax|a></D:prop><x",
        "urn%3Ax|1st",
        "urn%3Ax|a%3Ab",
        "urn%3Ax|",
        "no-separator",
    ] {
        let key = format!("{DEAD_PROP_XATTR_PREFIX}{bad}");
        assert!(!xattr_name_allowed(&key), "{bad}");
        inode.xattrs.insert(key, b"v".to_vec());
    }
    let colour = DavQName {
        namespace: Some("urn:x".to_string()),
        local_name: "\u{8272}-2.v".to_string(),
    };
    let key = dead_prop_xattr_key(&colour);
    assert!(xattr_name_allowed(&key));
    inode.xattrs.insert(key, b"red".to_vec());

    let props = dead_properties_for_inode(&inode);
    assert_eq!(props.len(), 1, "{props:?}");
    assert_eq!(props[0].0, colour);
    assert!(xattr_name_allowed("user.comment"));
    assert!(xattr_name_allowed("user.webdav.lock"));
}

/// SD-57: FUSE's setxattr and PROPPATCH have one table. A name in `DAV:`
/// other than `displayname`, and one in the `xml` or `xmlns` namespace,
/// is not set through an xattr, and one set before is not listed, so a
/// PROPFIND's live `getetag` or `resourcetype` is not overridden and the
/// multistatus stays a document a namespace-checking client reads. The
/// names PROPPATCH stores pass.
#[test]
fn a_dead_property_set_through_an_xattr_follows_the_proppatch_table() {
    let named = |namespace: Option<&str>, local: &str| DavQName {
        namespace: namespace.map(str::to_string),
        local_name: local.to_string(),
    };
    let refused = [
        named(Some(DAV_NS), "resourcetype"),
        named(Some(DAV_NS), "getetag"),
        named(Some(DAV_NS), "getcontentlength"),
        named(Some(DAV_NS), "getlastmodified"),
        named(Some(DAV_NS), "getcontenttype"),
        named(Some(DAV_NS), "lockdiscovery"),
        named(Some(XMLNS_NS), "x"),
        named(Some(XML_NS), "lang"),
    ];
    let allowed = [
        named(Some(DAV_NS), "displayname"),
        named(Some("urn:x"), "colour"),
        named(Some("http://www.w3.org/2000/xmlns"), "near-miss"),
        named(None, "unqualified"),
    ];
    let mut inode = sample_inode();
    for name in &refused {
        let key = dead_prop_xattr_key(name);
        assert!(!xattr_name_allowed(&key), "{name:?}");
        // Planted before the table was shared: not shown.
        inode.xattrs.insert(key, b"fake".to_vec());
        let instruction = ProppatchInstruction::Set { name: name.clone(), value_xml: "fake".to_string() };
        assert_eq!(
            apply_proppatch_instruction(&mut inode, &instruction).unwrap_err(),
            StatusCode::CONFLICT,
            "{name:?}"
        );
    }
    assert!(dead_properties_for_inode(&inode).is_empty());
    let live = available_properties_for_inode(&inode);
    assert_ne!(live.get(&DavQName::dav("getetag")).cloned(), Some(PropertyValue::RawXml("fake".to_string())));
    assert_ne!(live.get(&DavQName::dav("getetag")).cloned(), Some(PropertyValue::Text("fake".to_string())));

    for name in allowed {
        let key = dead_prop_xattr_key(&name);
        assert!(xattr_name_allowed(&key), "{name:?}");
        assert_eq!(parse_dead_prop_xattr_key(&key), Some(name.clone()), "{name:?}");
        let instruction = ProppatchInstruction::Set { name, value_xml: "v".to_string() };
        apply_proppatch_instruction(&mut sample_inode(), &instruction).unwrap();
    }
}

/// SC-43: a folder 1002 sees only through a file shared from inside it
/// is listed and copied without its dead properties, as the Web and FUSE
/// show it. Its owner still gets them.
#[tokio::test]
async fn a_folder_seen_through_its_contents_has_no_dead_properties() {
    use crate::common::inode::Permission::Read;
    use crate::common::metadata::ROOT_INODE;
    let (state, pool) = crate::api::test_support::test_state_with_pool();
    let projects = state
        .files.sources().native()
        .create_directory(ROOT_INODE, "projects", 1001, 1001, 0o700, Acl::default())
        .unwrap();
    let mut noted = (*projects).clone();
    noted
        .xattrs
        .insert(format!("{DEAD_PROP_XATTR_PREFIX}urn%3Ax|note"), b"bonus list".to_vec());
    state.metadata.save_inode(Arc::new(noted)).unwrap();
    let source = pool.join("upload");
    std::fs::write(&source, b"plan").unwrap();
    state
        .files.sources().native()
        .import_file(projects.id, "plan.txt", &source, 1001, 1001, 0o600, acl_of(&[("1002", &[Read])]))
        .unwrap();
    state
        .files.sources().native()
        .create_directory(ROOT_INODE, "mine", 1002, 1002, 0o755, Acl::default())
        .unwrap();

    let propfind = |uid: u32| {
        let state = state.clone();
        async move {
            let mut headers = dav_request_as(None);
            headers.insert("depth", "0".parse().unwrap());
            let response =
                handle_propfind(uid, &headers, state, vec!["projects".to_string()], Bytes::new()).await;
            assert_eq!(response.status().as_u16(), 207);
            let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
            String::from_utf8(body.to_vec()).unwrap()
        }
    };
    let ghost = propfind(1002).await;
    assert!(ghost.contains("<D:href>/dav/projects/</D:href>"), "{ghost}");
    assert!(!ghost.contains("bonus list") && !ghost.contains("urn:x"), "{ghost}");
    let owner = propfind(1001).await;
    assert!(owner.contains("bonus list"), "{owner}");

    let copied = handle_copy_move(
        1002,
        &dav_request_as(Some("/mine/projects")),
        state.clone(),
        vec!["projects".to_string()],
        false,
    )
    .await;
    assert_eq!(copied.status(), StatusCode::CREATED);
    let mine = state.metadata.lookup(ROOT_INODE, "mine").unwrap().unwrap();
    let copy = state.metadata.lookup(mine, "projects").unwrap().unwrap();
    let copy = state.metadata.get_inode(copy).unwrap().unwrap();
    assert!(
        !copy.xattrs.keys().any(|key| key.starts_with(DEAD_PROP_XATTR_PREFIX)),
        "{:?}",
        copy.xattrs
    );
    let _ = std::fs::remove_dir_all(&pool);
}

/// PA-48: a name WebDAV creates is held to the same rule as an upload.
#[test]
fn a_name_webdav_creates_follows_the_shared_rule() {
    let state = crate::api::test_support::test_state();
    let long = "x".repeat(256);
    for bad in ["back\\slash", "tab\there", "line\nbreak", long.as_str()] {
        let err = resolve_parent(&state, &[bad.to_string()], 0).unwrap_err();
        assert_eq!(err.status, StatusCode::BAD_REQUEST, "{bad:?}");
    }
    let (parent, name) = resolve_parent(&state, &["note.txt".to_string()], 0).unwrap();
    assert_eq!((parent.id, name.as_str()), (crate::common::metadata::ROOT_INODE, "note.txt"));
}

#[test]
fn depth_header_parsing_accepts_dav_values() {
    let headers = HeaderMap::new();
    assert_eq!(parse_depth_header(&headers).unwrap(), None);

    let mut headers = HeaderMap::new();
    headers.insert("depth", "0".parse().unwrap());
    assert_eq!(parse_depth_header(&headers).unwrap(), Some(DavDepth::Zero));

    let mut headers = HeaderMap::new();
    headers.insert("depth", "1".parse().unwrap());
    assert_eq!(parse_depth_header(&headers).unwrap(), Some(DavDepth::One));

    let mut headers = HeaderMap::new();
    headers.insert("depth", "infinity".parse().unwrap());
    assert_eq!(
        parse_depth_header(&headers).unwrap(),
        Some(DavDepth::Infinity)
    );
}

#[test]
fn dead_property_keys_round_trip() {
    // A local name never holds a colon (it is an NCName, SC-42), but
    // may hold what the key has to escape.
    let name = DavQName::new(Some("urn:test/ns"), "display\u{B7}name.\u{8272}");
    let key = dead_prop_xattr_key(&name);
    assert_eq!(parse_dead_prop_xattr_key(&key), Some(name));
}

#[test]
fn propfind_defaults_to_allprop() {
    let mode = parse_propfind_request(None, &Bytes::new()).unwrap();
    assert!(matches!(mode, PropfindMode::AllProp { include } if include.is_empty()));
}

#[test]
fn propfind_parses_include_and_propname() {
    let body = Bytes::from(
        r#"
                <propfind xmlns="DAV:">
                    <allprop>
                        <include>
                            <x:custom xmlns:x="urn:test" />
                        </include>
                    </allprop>
                </propfind>
            "#,
    );
    match parse_propfind_request(None, &body).unwrap() {
        PropfindMode::AllProp { include } => {
            assert_eq!(include, vec![DavQName::new(Some("urn:test"), "custom")]);
        }
        other => panic!("unexpected mode: {:?}", other),
    }

    let body = Bytes::from(r#"<propfind xmlns="DAV:"><propname/></propfind>"#);
    assert!(matches!(
        parse_propfind_request(None, &body).unwrap(),
        PropfindMode::PropName
    ));
}

#[test]
fn propfind_accepts_utf16le_bodies_with_charset() {
    let xml = r#"<propfind xmlns="DAV:"><propname/></propfind>"#;
    let mut bytes = vec![];
    for unit in xml.encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }

    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        "application/xml; charset=utf-16le".parse().unwrap(),
    );

    let body = Bytes::from(bytes);
    assert!(matches!(
        parse_propfind_request(Some(&headers), &body).unwrap(),
        PropfindMode::PropName
    ));
}

#[test]
fn proppatch_allows_displayname_but_not_protected_dav_properties() {
    let mut inode = sample_inode();
    let displayname = ProppatchInstruction::Set {
        name: DavQName::dav("displayname"),
        value_xml: "My File".to_string(),
    };
    apply_proppatch_instruction(&mut inode, &displayname).unwrap();
    assert!(inode
        .xattrs
        .contains_key(&dead_prop_xattr_key(&DavQName::dav("displayname"))));

    let protected = ProppatchInstruction::Set {
        name: DavQName::dav("getetag"),
        value_xml: "nope".to_string(),
    };
    assert_eq!(
        apply_proppatch_instruction(&mut inode, &protected).unwrap_err(),
        StatusCode::CONFLICT
    );
}

#[test]
fn propfind_dead_property_overrides_live_displayname() {
    let mut inode = sample_inode();
    inode.xattrs.insert(
        dead_prop_xattr_key(&DavQName::dav("displayname")),
        b"Override".to_vec(),
    );
    let props = available_properties_for_inode(&inode);
    assert_eq!(
        props.get(&DavQName::dav("displayname")).cloned(),
        Some(PropertyValue::RawXml("Override".to_string()))
    );
}

#[test]
fn get_and_head_responses_sandbox_active_content() {
    let inode = sample_inode();
    for status in [StatusCode::OK, StatusCode::PARTIAL_CONTENT] {
        let html = common_file_builder(&inode, status, "text/html").body(()).unwrap();
        assert_eq!(html.headers()[header::CONTENT_TYPE], "text/html");
        assert_eq!(html.headers()["Content-Security-Policy"], "sandbox");
        assert_eq!(html.headers()["X-Content-Type-Options"], "nosniff");
    }
    let svg = common_file_builder(&inode, StatusCode::OK, "image/svg+xml")
        .body(())
        .unwrap();
    assert_eq!(svg.headers()["Content-Security-Policy"], "sandbox");
    let text = common_file_builder(&inode, StatusCode::OK, "text/plain")
        .body(())
        .unwrap();
    assert!(text.headers().get("Content-Security-Policy").is_none());
}

fn proppatch_set(body: &str) -> Vec<ProppatchInstruction> {
    parse_proppatch_request(None, &Bytes::from(body.to_string())).unwrap()
}

#[test]
fn a_property_sharing_its_namespace_with_an_attribute_stays_well_formed() {
    let instructions = proppatch_set(
        r#"<?xml version="1.0"?>
<D:propertyupdate xmlns:D="DAV:" xmlns:x="urn:a">
  <D:set><D:prop><x:tag><x:inner x:kind="1">v</x:inner></x:tag></D:prop></D:set>
</D:propertyupdate>"#,
    );
    let ProppatchInstruction::Set { value_xml, .. } = &instructions[0] else {
        panic!("expected a set");
    };
    assert!(is_well_formed_fragment(value_xml), "{value_xml}");
    let wrapped = format!("<f>{value_xml}</f>");
    let doc = Document::parse(&wrapped).unwrap();
    let inner = doc.descendants().find(|n| n.has_tag_name(("urn:a", "inner"))).unwrap();
    assert_eq!(inner.attribute(("urn:a", "kind")), Some("1"));
    assert_eq!(inner.text(), Some("v"));
}

#[test]
fn oversized_or_too_many_dead_properties_are_refused() {
    let mut inode = sample_inode();
    let big = ProppatchInstruction::Set {
        name: DavQName::new(Some("urn:a"), "big"),
        value_xml: "x".repeat(DEAD_PROP_MAX_VALUE_BYTES + 1),
    };
    assert_eq!(
        apply_proppatch_instruction(&mut inode, &big),
        Err(StatusCode::INSUFFICIENT_STORAGE)
    );
    for n in 0..crate::common::inode::XATTRS_MAX_PER_INODE {
        let set = ProppatchInstruction::Set {
            name: DavQName::new(Some("urn:a"), &format!("p{n}")),
            value_xml: "v".to_string(),
        };
        apply_proppatch_instruction(&mut inode, &set).unwrap();
    }
    let one_more = ProppatchInstruction::Set {
        name: DavQName::new(Some("urn:a"), "one-more"),
        value_xml: "v".to_string(),
    };
    assert_eq!(
        apply_proppatch_instruction(&mut inode, &one_more),
        Err(StatusCode::INSUFFICIENT_STORAGE)
    );
    // Rewriting an existing property is still fine at the cap.
    let rewrite = ProppatchInstruction::Set {
        name: DavQName::new(Some("urn:a"), "p0"),
        value_xml: "w".to_string(),
    };
    assert!(apply_proppatch_instruction(&mut inode, &rewrite).is_ok());
}

#[test]
fn a_malformed_stored_value_is_listed_as_text() {
    let mut inode = sample_inode();
    let name = DavQName::new(Some("urn:a"), "raw");
    inode
        .xattrs
        .insert(dead_prop_xattr_key(&name), b"<unclosed><x:y/>".to_vec());
    let props = dead_properties_for_inode(&inode);
    assert_eq!(props, vec![(name, PropertyValue::Text("<unclosed><x:y/>".to_string()))]);
}
