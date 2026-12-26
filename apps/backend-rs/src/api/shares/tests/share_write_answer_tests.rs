use super::*;
use crate::api::test_support::test_state_with_pool;
use crate::common::inode::{Acl, Permission};
use crate::common::metadata::ROOT_INODE;
use axum::body::Body;
use tower::ServiceExt;

const TOKEN: &str = "0123456789abcdef0123456789abcd91";

/// A writable share of a folder of 1000's that hands its ACL down (shared
/// with 4242), holding `old.txt` with an xattr.
fn seed() -> (Arc<ApiState>, std::path::PathBuf) {
    let (state, pool) = test_state_with_pool();
    let acl = Acl {
        entries: std::collections::HashMap::from([("4242".to_string(), vec![Permission::Read])]),
        inherit: true,
        inherit_owner: false,
    };
    let native = state.files.sources().native();
    let shared = native.create_directory(ROOT_INODE, "shared", 1000, 1000, 0o755, acl.clone()).unwrap().id;
    let source = pool.join("old-source");
    std::fs::write(&source, b"old").unwrap();
    let old = native.import_file(shared, "old.txt", &source, 1000, 1000, 0o644, acl).unwrap();
    let mut noted = (*old).clone();
    noted.xattrs.insert("user.note".to_string(), b"private note".to_vec());
    state.metadata.save_inode(Arc::new(noted)).unwrap();
    state
        .system
        .create_share(Share {
            token: TOKEN.to_string(),
            target: ShareTarget::Tree(shared),
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: 1000,
            allow_write: true,
            allow_photo_mode: false,
        })
        .unwrap();
    (state, pool)
}

async fn post(state: &Arc<ApiState>, path: &str, content_type: &str, body: impl Into<Body>) -> (StatusCode, serde_json::Value) {
    let request = axum::http::Request::post(format!("/api/v1/public/shares/{TOKEN}/{path}"))
        .header("content-type", content_type)
        .body(body.into())
        .unwrap();
    let response = crate::api::build_router(state.clone()).oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null))
}

/// What a visitor's write answers is the row the share's listing has: an
/// upload (new, over a file, in chunks) and a new folder name neither the
/// owner nor who else the folder is shared with
/// (project-review-fixes-2026-12-26.md).
#[tokio::test]
async fn a_visitors_write_answers_as_the_listing_shows_it() {
    let (state, pool) = seed();
    let listed_keys = ["file_uuid", "is_dir", "mime_type", "mtime", "name", "preview_url", "size"];
    let check = |answer: &serde_json::Value, name: &str, is_dir: bool| {
        let mut keys: Vec<&str> = answer.as_object().unwrap().keys().map(String::as_str).collect();
        keys.sort();
        assert_eq!(keys, listed_keys, "{answer}");
        assert_eq!((answer["name"].as_str(), answer["is_dir"].as_bool()), (Some(name), Some(is_dir)));
        let text = answer.to_string();
        assert!(!text.contains("4242") && !text.contains("note"), "{text}");
    };
    let form = |name: &str, overwrite: bool| {
        format!(
            "--b\r\nContent-Disposition: form-data; name=\"overwrite\"\r\n\r\n{overwrite}\r\n\
             --b\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n\r\nhello\r\n--b--\r\n"
        )
    };
    let multipart = "multipart/form-data; boundary=b";

    let (status, new) = post(&state, "upload", multipart, form("new.txt", false)).await;
    assert_eq!(status, StatusCode::CREATED, "{new}");
    check(&new, "new.txt", false);
    assert_eq!(new["size"], 5);

    let (status, over) = post(&state, "upload", multipart, form("old.txt", true)).await;
    assert_eq!(status, StatusCode::OK, "{over}");
    check(&over, "old.txt", false);

    let (status, session) = post(&state, "upload/init", "application/json", "{}").await;
    assert_eq!(status, StatusCode::OK, "{session}");
    let id = session["upload_id"].as_str().unwrap().to_string();
    let (status, _) = post(&state, &format!("upload/chunk/{id}?index=0"), "application/octet-stream", "chunked").await;
    assert_eq!(status, StatusCode::OK);
    let finish = r#"{"filename": "parts.txt", "total_chunks": 1}"#;
    let (status, parts) = post(&state, &format!("upload/finish/{id}"), "application/json", finish).await;
    assert_eq!(status, StatusCode::CREATED, "{parts}");
    check(&parts, "parts.txt", false);

    let (status, folder) = post(&state, "directories", "application/json", r#"{"name": "made"}"#).await;
    assert_eq!(status, StatusCode::CREATED, "{folder}");
    check(&folder, "made", true);
    let _ = std::fs::remove_dir_all(&pool);
}
