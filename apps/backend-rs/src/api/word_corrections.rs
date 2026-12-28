//! `files/:uuid/corrections`: correcting by hand what the models read off a
//! file, a line of its transcript or a block of a picture's text
//! (word-corrections-2026-12-28.md).
//!
//! The owner's side alone: there is no such route under a share, whose
//! visitor would act with its creator's rights. Reading what a file's
//! correction is takes seeing the file; changing it takes writing it.

use super::error::AppError;
use super::util::AuthUid;
use crate::common::inode::Inode;
use crate::common::word_corrections::{EditRefusal, WordEdit};
use crate::stores::media_metadata::MediaMetadataStore;
use crate::stores::word_corrections::{CorrectionError, CorrectionStatus};
use axum::extract::{Path, State};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Serialize;
use std::sync::Arc;

#[derive(Debug, Serialize)]
pub struct Corrections {
    #[serde(flatten)]
    status: CorrectionStatus,
    /// Whether the caller may correct the file's words.
    editable: bool,
}

pub async fn get_corrections(AuthUid(uid): AuthUid, Path(uuid): Path<String>, State(state): State<Arc<super::ApiState>>) -> Response {
    answer(move || {
        let inode = seen(&state, uid, &uuid)?;
        let status = state.media_metadata_store.correction_status(&uuid).map_err(refused)?;
        Ok(Corrections { status, editable: crate::services::access::check_writable(&state, &inode, uid) })
    })
    .await
}

pub async fn correct_words(AuthUid(uid): AuthUid, Path(uuid): Path<String>, State(state): State<Arc<super::ApiState>>, Json(edit): Json<WordEdit>) -> Response {
    change(state, uid, uuid, "correct_words", move |store, uuid| store.correct_words(uuid, &edit)).await
}

pub async fn drop_corrections(AuthUid(uid): AuthUid, Path(uuid): Path<String>, State(state): State<Arc<super::ApiState>>) -> Response {
    change(state, uid, uuid, "drop_corrections", |store, uuid| store.drop_correction(uuid)).await
}

pub async fn reuse_corrections(AuthUid(uid): AuthUid, Path(uuid): Path<String>, State(state): State<Arc<super::ApiState>>) -> Response {
    change(state, uid, uuid, "reuse_corrections", |store, uuid| store.use_outdated_correction(uuid)).await
}

fn seen(state: &super::ApiState, uid: u32, uuid: &str) -> Result<Arc<Inode>, AppError> {
    match state.metadata.get_inode_by_uuid(uuid) {
        Ok(Some(inode)) if crate::services::access::check_visible(state, &inode, uid) => Ok(inode),
        Ok(_) => Err(AppError::not_found("File not found")),
        Err(error) => Err(AppError::internal(error.to_string())),
    }
}

fn refused(error: CorrectionError) -> AppError {
    match error {
        CorrectionError::NoReading => AppError::conflict("The file has no words to correct, or it changed since they were read"),
        CorrectionError::Refused(EditRefusal::Changed) => AppError::conflict("The words changed since they were shown"),
        CorrectionError::Refused(EditRefusal::NoSuchPlace) => AppError::bad_request("There is nothing there to correct"),
        CorrectionError::Refused(EditRefusal::TooLong) => AppError::bad_request("The text is too long"),
        CorrectionError::Store(error) => AppError::internal(error.to_string()),
    }
}

async fn answer(work: impl FnOnce() -> Result<Corrections, AppError> + Send + 'static) -> Response {
    match tokio::task::spawn_blocking(work).await {
        Ok(Ok(corrections)) => Json(corrections).into_response(),
        Ok(Err(error)) => error.into_response(),
        Err(error) => AppError::internal(error.to_string()).into_response(),
    }
}

/// One change of a file's correction, and the index told of it.
async fn change(
    state: Arc<super::ApiState>,
    uid: u32,
    uuid: String,
    action: &'static str,
    make: impl FnOnce(&MediaMetadataStore, &str) -> Result<CorrectionStatus, CorrectionError> + Send + 'static,
) -> Response {
    let queue = state.task_queue.clone();
    let (changed, told) = tokio::sync::oneshot::channel();
    let response = answer(move || {
        let inode = seen(&state, uid, &uuid)?;
        if !crate::services::access::check_writable(&state, &inode, uid) {
            return Err(AppError::forbidden("You cannot change this file"));
        }
        let status = make(&state.media_metadata_store, &uuid).map_err(refused)?;
        let path = state.metadata.full_path(inode.id).unwrap_or_else(|_| inode.name.clone());
        let _ = state.system.log_audit(crate::common::audit::AuditEntry::by(uid, "web", action, path).gid(crate::fsops::actor::primary_gid(uid)));
        let _ = changed.send(crate::workers::rag_event_worker::rag_index_task(&state.metadata, &inode, false));
        Ok(Corrections { status, editable: true })
    })
    .await;
    if let Ok(Some(task)) = told.await {
        // Not queued, the reconcile finds the file: its index is recorded as
        // gone with the change itself (`forget_index`).
        if let Err(error) = queue.enqueue(&task).await {
            tracing::warn!(%error, "a file whose words were corrected was not queued for the index");
        }
    }
    response
}

#[cfg(test)]
mod tests {
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::FileKind;
    use crate::common::metadata::ROOT_INODE;
    use crate::common::word_corrections::WordEdit;
    use crate::stores::media_metadata::ContentFingerprint;
    use axum::extract::{Path, State};
    use axum::http::StatusCode;
    use axum::Json;
    use serde_json::{json, Value};
    use std::sync::Arc;

    use super::AuthUid;

    async fn said(response: axum::response::Response) -> (StatusCode, Value) {
        let status = response.status();
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&body).unwrap_or_default())
    }

    /// 1000's recording, which `reader` may read.
    fn with_a_recording(reader: Option<u32>) -> Arc<crate::api::ApiState> {
        let state = test_state();
        let mut file = make_inode(5, ROOT_INODE, "talk.mp3", FileKind::File, 1000);
        file.acl.entries.extend(reader.map(|uid| (uid.to_string(), vec![crate::common::inode::Permission::Read])));
        state.metadata.save_inode(Arc::new(file)).unwrap();
        state.metadata.link_child(ROOT_INODE, "talk.mp3", 5).unwrap();
        let reading = json!({"text": "関司会です。", "mode": "full_file", "chunks": [{"text": "関司会です。", "start": 0.0, "end": 2.0}]});
        state.media_metadata_store.upsert_transcription("uuid-5", 5, &reading, ContentFingerprint { version: 0 }).unwrap();
        state
    }

    fn edit() -> Json<WordEdit> {
        Json(serde_json::from_value(json!({"at": "/chunks/0", "was": "関司会です。", "text": "関が司会です。"})).unwrap())
    }

    /// Who may write the file corrects it, and its index is queued; who only
    /// reads it is told so; who does not see it finds nothing.
    #[tokio::test]
    async fn correcting_takes_the_right_to_write_the_file() {
        let state = with_a_recording(Some(2000));
        let path = || Path("uuid-5".to_string());
        let asked = |uid| super::get_corrections(AuthUid(uid), path(), State(state.clone()));
        let correct = |uid| super::correct_words(AuthUid(uid), path(), State(state.clone()), edit());

        assert_eq!(said(asked(2000).await).await, (StatusCode::OK, json!({"state": "none", "reusable": false, "editable": false})));
        assert_eq!(correct(2000).await.status(), StatusCode::FORBIDDEN);
        assert_eq!(said(asked(1000).await).await.1["editable"], true);
        assert_eq!(said(correct(1000).await).await, (StatusCode::OK, json!({"state": "in_use", "reusable": false, "editable": true})));
        assert!(state.task_queue.is_active(&crate::stores::task_kind::TaskKind::RagIndex.file_task_id("uuid-5")).unwrap());
        // The same edit again: the words it names are not there any more.
        assert_eq!(correct(1000).await.status(), StatusCode::CONFLICT);

        let hidden = with_a_recording(None);
        for response in [
            super::get_corrections(AuthUid(2000), path(), State(hidden.clone())).await,
            super::correct_words(AuthUid(2000), path(), State(hidden.clone()), edit()).await,
            super::drop_corrections(AuthUid(2000), path(), State(hidden.clone())).await,
            super::reuse_corrections(AuthUid(2000), path(), State(hidden)).await,
        ] {
            assert_eq!(response.status(), StatusCode::NOT_FOUND);
        }
    }

    /// The index worker is told a person's words from the models', down to
    /// none at all; a share's visitor has no route to change them.
    #[tokio::test]
    async fn the_worker_is_told_and_a_share_has_no_such_route() {
        use tower::ServiceExt;
        let state = with_a_recording(Some(2000));
        let fresh = || async {
            let access = crate::api::file_access::FileAccess::for_owner(&state, 1000, "uuid-5").unwrap();
            let response = crate::api::media_meta::get_fresh_transcription(access, Path("uuid-5".to_string()), State(state.clone())).await;
            said(axum::response::IntoResponse::into_response(response)).await.1
        };
        assert_eq!(fresh().await.get("corrected"), None);
        let gone = Json(serde_json::from_value::<WordEdit>(json!({"at": "/chunks/0", "was": "関司会です。", "text": ""})).unwrap());
        super::correct_words(AuthUid(1000), Path("uuid-5".to_string()), State(state.clone()), gone).await;
        let answer = fresh().await;
        assert_eq!((answer["corrected"].clone(), answer["text"].clone()), (json!(true), json!("")));

        state.system.create_share(crate::common::metadata::Share {
            token: "tok".into(),
            target: crate::common::metadata::ShareTarget::Tree(5),
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: 1000,
            allow_write: true,
            allow_photo_mode: false,
        })
        .unwrap();
        let router = crate::api::build_router(state.clone());
        for (method, path) in [("GET", "corrections"), ("PATCH", "corrections"), ("DELETE", "corrections"), ("POST", "corrections/reuse")] {
            let request = axum::http::Request::builder()
                .method(method)
                .uri(format!("/api/v1/public/shares/tok/files/uuid-5/{path}"))
                .header("content-type", "application/json")
                .body(axum::body::Body::from(r#"{"at":"/chunks/0","was":"","text":"x"}"#))
                .unwrap();
            let status = router.clone().oneshot(request).await.unwrap().status();
            assert!(!status.is_success(), "{method} {path}: {status}");
        }
        assert_eq!(fresh().await["text"], "");
    }
}
