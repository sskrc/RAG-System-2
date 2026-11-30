use super::*;
use crate::api::test_support::{make_inode, test_state};
use crate::common::inode::FileKind;
use crate::common::metadata::{Share, ROOT_INODE};

fn gallery(token: &str, scope: SharePhotoScope) -> crate::api::photos::PhotoAccess {
    crate::api::photos::PhotoAccess::gallery_for_test(token, scope, 1000)
}

fn asset_at(virtual_path: &str) -> PhotoAsset {
    serde_json::from_value(serde_json::json!({
        "id": 7, "file_uuid": "u-7", "ino": 70, "virtual_path": virtual_path,
        "filename": "a.jpg", "media_type": "image", "extension": "jpg", "size": 1,
        "has_faces": false, "face_count": 0,
        "photo_index_status": "ready", "derivative_status": "ready",
    }))
    .unwrap()
}

#[test]
fn a_shared_gallery_never_names_the_folders_above_the_share() {
    let root = SharePhotoScope::Directory {
        virtual_path: "/home/alice/trips".to_string(),
    };
    let response = gallery("tok", root).asset_response(asset_at("/home/alice/trips/2026/a.jpg"));
    assert_eq!(response.asset.virtual_path, "/2026/a.jpg");
    let json = serde_json::to_string(&response).unwrap();
    assert!(!json.contains("/home/alice"), "{json}");
}

/// A photo whose path is not below the share's root (a hard link whose
/// first name is elsewhere) is shown by its file name, not by the path
/// that names the creator's folders.
#[test]
fn a_photo_outside_the_root_is_shown_by_its_file_name() {
    let root = SharePhotoScope::Directory { virtual_path: "/home/alice/trips".to_string() };
    let response = gallery("tok", root).asset_response(asset_at("/home/bob/secret-project/a.jpg"));
    assert_eq!(response.asset.virtual_path, "/a.jpg");
    let json = serde_json::to_string(&response).unwrap();
    assert!(!json.contains("bob") && !json.contains("secret-project"), "{json}");
}

/// PA-256: a shared gallery's search hands on the moment a video
/// matched, as the owner's does; a listing carries no such key.
#[test]
fn a_shared_search_hit_keeps_the_moment_the_video_matched() {
    let root = SharePhotoScope::Directory {
        virtual_path: "/home/alice/trips".to_string(),
    };
    let mut video = asset_at("/home/alice/trips/clip.mp4");
    video.media_type = "video".to_string();
    let mut hit = gallery("tok", root.clone()).asset_response(video.clone());
    hit.match_frame_ms = Some(261_000);
    let json = serde_json::to_value(&hit).unwrap();
    assert_eq!(json["match_frame_ms"], 261_000);
    assert_eq!(json["virtual_path"], "/clip.mp4");

    let listed = serde_json::to_value(gallery("tok", root).asset_response(video)).unwrap();
    assert!(listed.get("match_frame_ms").is_none());
}

/// AR-24: a shared photo's file URLs are the file's own routes from the
/// share's root (`file_routes`). They named `content?uuid=` and
/// `thumbnail?uuid=` after those routes were gone.
#[tokio::test]
async fn a_shared_photo_names_the_files_own_routes() {
    use tower::ServiceExt;
    let root = SharePhotoScope::Directory { virtual_path: "/home/alice/trips".to_string() };
    let photo = asset_at("/home/alice/trips/a.jpg");
    let uuid = photo.file_uuid.clone();
    let json = serde_json::to_value(gallery("tok", root).asset_response(photo)).unwrap();
    assert_eq!(json["content_url"], format!("/api/v1/public/shares/tok/files/{uuid}"));
    assert_eq!(json["thumbnail_url"], format!("/api/v1/public/shares/tok/files/{uuid}/thumbnail?v=0"));
    assert_eq!(json["preview_url"], "/api/v1/public/shares/tok/photos/assets/7/preview?v=0");
    // Routes the router has: the handler answers (no such share), not
    // the fallback's bare 404.
    let state = crate::api::test_support::test_state();
    // The folder listing's preview of a file is the file's route too.
    let listed = public_share_preview_url("tok", &uuid);
    assert_eq!(listed, format!("/api/v1/public/shares/tok/files/{uuid}/preview"));
    for url in ["content_url", "thumbnail_url", "preview_url"].map(|key| json[key].as_str().unwrap()).into_iter().chain([listed.as_str()]) {
        let request = axum::http::Request::get(url).body(axum::body::Body::empty()).unwrap();
        let response = crate::api::build_router(state.clone()).oneshot(request).await.unwrap();
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let error: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(error["message"], "Share not found", "{url}");
    }
}

/// security-review-2026-10-06.md SR-72: a shared file's transcript names
/// its path inside the share, not the creator's folders above it (the
/// summary takes the same path, and drops the index's owner and ACL:
/// `api::ai`'s tests).
#[tokio::test]
async fn a_shared_files_transcript_names_only_the_path_inside_the_share() {
    let state = test_state();
    for (id, parent, name, kind) in [
        (2u64, ROOT_INODE, "home", FileKind::Directory),
        (3, 2, "alice", FileKind::Directory),
        (4, 3, "talk.mp3", FileKind::File),
    ] {
        state.metadata.save_inode(Arc::new(make_inode(id, parent, name, kind, 1000))).unwrap();
        state.metadata.link_child(parent, name, id).unwrap();
    }
    state
        .media_metadata_store
        .upsert_transcription(
            "uuid-4",
            4,
            &serde_json::json!({"transcription": {"text": "hello", "chunks": [{"start": 0.0, "end": 1.0, "text": "hello"}]}}),
            crate::stores::media_metadata::ContentFingerprint { version: 0 },
        )
        .unwrap();
    state.system.create_share(Share {
            token: "tok".into(),
            target: ShareTarget::Tree(3),
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: 1000,
            allow_write: false,
            allow_photo_mode: false,
        })
        .unwrap();

    // The owner's handler, on the share's path (`file_routes`, AR-24).
    use tower::ServiceExt;
    let request = axum::http::Request::get("/api/v1/public/shares/tok/files/uuid-4/transcript")
        .body(axum::body::Body::empty())
        .unwrap();
    let response = crate::api::build_router(state).oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(json["path"], "/talk.mp3");
    assert_eq!(json["units"][0]["path"], "/talk.mp3");
    assert_eq!(json["units"][0]["source_text"], "hello");
    let text = json.to_string();
    assert!(!text.contains("/home/alice"), "{text}");
}
