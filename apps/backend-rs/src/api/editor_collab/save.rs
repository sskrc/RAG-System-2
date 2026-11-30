//! Saving the document to the file.

use super::*;

/// The largest body `save_document` reads: the saving client's whole Yjs
/// state as base64 in JSON (or the plain text when there is no session), for
/// a file of at most `collab_max_bytes`. Four times that leaves room for the
/// base64 and the edits a session accumulates; never below the socket's own
/// message cap.
pub(crate) fn collab_save_body_limit() -> u64 {
    collab_max_bytes()
        .saturating_mul(4)
        .max(EDITOR_WS_MAX_MESSAGE_BYTES as u64)
}

pub async fn save_document(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid, headers: HeaderMap,
    Path(file_uuid): Path<String>,
    State(state): State<Arc<ApiState>>,
    request: axum::extract::Request,
) -> impl IntoResponse {

    // The file and the caller's Write before the body: a `Json` argument read
    // it first, up to the route's 1 GiB, whoever sent it
    // (security-review-fixes-2026-10-06.md SR-90).
    let inode = match state.metadata.get_inode_by_uuid(&file_uuid) {
        Ok(Some(inode)) => inode,
        Ok(None) => return AppError::not_found("File not found").into_response(),
        Err(err) => return AppError::internal(err.to_string()).into_response(),
    };
    // Write, and Read too: the session hands out the whole text (SC-35).
    match collab_denial(&state, &inode, uid) {
        None => {}
        Some(StatusCode::FORBIDDEN) => {
            return AppError::forbidden("Write access denied").into_response()
        }
        Some(status) => return (status, "File not found").into_response(),
    }

    let limit = collab_save_body_limit();
    let declared = headers
        .get(axum::http::header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok());
    if declared.is_some_and(|length| length > limit) {
        return AppError::new(StatusCode::PAYLOAD_TOO_LARGE, "Request body is too large").into_response();
    }
    let body = match axum::body::to_bytes(request.into_body(), limit as usize).await {
        Ok(body) => body,
        Err(_) => {
            return AppError::new(StatusCode::PAYLOAD_TOO_LARGE, "Request body is too large").into_response()
        }
    };
    let payload = match serde_json::from_slice::<CollabSaveRequest>(&body) {
        Ok(payload) => payload,
        Err(err) => {
            return AppError::bad_request(format!("Invalid JSON payload: {err}")).into_response()
        }
    };
    drop(body);
    if payload.client_id.trim().is_empty() {
        return AppError::bad_request("client_id is required").into_response();
    }

    // Neither the live document nor the saver's edits cross to the file the
    // uuid names now, if that is not the one the session was made from (SE-22).
    if let Some(session) = state.editor_collab.existing_session(&file_uuid).await {
        if session.ino != inode.id {
            return AppError::conflict("The file behind this session changed").into_response();
        }
    }

    // The saver's own edits first: its socket may be down, or its last
    // doc_update still behind this request (PA-217). Only into the session
    // the state grew in - merged into a rebuilt one, two lineages of the same
    // text would double it (PA-33) - so a changed session is refused and the
    // client saves once it has reconnected and adopted the new one.
    if let Some(update) = payload.update.as_deref() {
        if let Some(session) = state.editor_collab.existing_session(&file_uuid).await {
            if payload.session_id.as_deref() != Some(session.id.as_str()) {
                return AppError::conflict("The collaborative session changed; reconnect before saving")
                    .into_response();
            }
            if let Err(err) = session.merge_client_state(&payload.client_id, uid, update).await {
                if is_document_spoiled(&err) {
                    state.editor_collab.evict(&file_uuid, &session).await;
                }
                let status = if err == CLIENT_ID_IN_USE {
                    StatusCode::CONFLICT
                } else {
                    StatusCode::BAD_REQUEST
                };
                return (status, err).into_response();
            }
        }
    }

    // Prefer the live collaborative document (the merged view of all
    // participants) over whatever content a single client believes it has.
    // It is held normalized, so the BOM goes back in front here (PA-186).
    let (document, author) = match state
        .editor_collab
        .live_document(&file_uuid, uid, inode.owner_uid)
        .await
    {
        Some(live) => live,
        None => match payload.content {
            Some(content) => (
                EditorText {
                    text: content,
                    bom: false,
                },
                uid,
            ),
            None => {
                return AppError::bad_request("No active session and no content provided")
                    .into_response();
            }
        },
    };
    let content = document.text.clone();

    let ctx = crate::fsops::OpCtx::new(
        crate::fsops::Actor::Collaboration { saver: uid, author },
        crate::fsops::Source::Editor,
    );
    if let Err(error) = state
        .files
        .replace_contents(&ctx, inode.id, crate::fsops::Contents::Bytes(document.file_bytes()))
        .await
    {
        return AppError::from(error).into_response();
    }

    state
        .editor_collab
        .mark_saved(&file_uuid, content.clone())
        .await;

    Json(serde_json::json!({ "content": content })).into_response()
}
