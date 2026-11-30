//! A conversation of the AI chat, shared by link (chat-share-link-2026-11-22.md).
//!
//! A chat share is the third kind of `shares` row, beside a file's or a
//! folder's and an album's: the same `/share/<token>`, the same password and
//! expiry (`link_gate`), the same list of the user's shares. Its visitor reads
//! the conversation as its owner sees it, read only and as it is now (no copy
//! is taken), and with it:
//!
//!  - the files of the conversation (attachments, what a tool made), at
//!    `/chat/attachments/:attachment_id`, found as its owner finds them;
//!  - the files of the tree the conversation showed (`presented_files`,
//!    `sources`, a card's `uploaded`), at the share's file routes
//!    (`file_routes` under `/api/v1/public/shares/:token`): `ShareNode::Chat`
//!    lets a uuid through only when the conversation showed it and its owner
//!    still sees it (`shares::ensure_under_share_root`).
//!
//! Nothing here changes the conversation: a turn, an edit, a card's click
//! and the conversation's other routes are its owner's alone.

use crate::api::ai_chat::AttachmentQuery;
use crate::api::ai_chat_view::{DetailQuery, SessionPageQuery};
use crate::api::error::AppError;
use crate::api::shares::{
    ensure_share_quota, find_reusable_share, hash_requested_password, load_public_share, sharing_enabled,
    CreateShareRequest, ShareListing, ShareListingTarget, ShareNode, SharedChat,
};
use crate::api::util::AuthUid;
use crate::api::ApiState;
use crate::common::metadata::{Share, ShareTarget};
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use std::sync::Arc;

/// The conversation `session_id` of the caller (404 for one that is not theirs).
fn own_session(state: &ApiState, uid: u32, session_id: &str) -> Result<crate::stores::ai_chat_store::ChatSession, AppError> {
    state
        .ai_chat_store
        .get_session(session_id, uid)
        .map_err(|e| AppError::internal(e.to_string()))?
        .ok_or(AppError::not_found("Chat session not found"))
}

/// `POST /api/fs/ai/chat/sessions/:session_id/shares`: a link to the caller's
/// conversation, with a password and an expiry if asked. The caller's own link
/// with the same settings is handed back rather than a second one made.
pub async fn create_chat_share(
    State(state): State<Arc<ApiState>>,
    Path(session_id): Path<String>,
    AuthUid(uid): AuthUid,
    Json(payload): Json<CreateShareRequest>,
) -> Result<Response, AppError> {
    if !sharing_enabled(&state) {
        return Err(AppError::forbidden("Sharing is disabled by administrator".to_string()));
    }
    let session = own_session(&state, uid, &session_id)?;
    if payload.allow_write.unwrap_or(false) || payload.allow_photo_mode.unwrap_or(false) {
        return Err(AppError::bad_request("A conversation is shared read only".to_string()));
    }

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let expires_at = payload.expires_in_seconds.map(|seconds| now.saturating_add(seconds));
    let requested_password = payload.password.filter(|password| !password.is_empty());

    let mine: Vec<Share> = state
        .system
        .list_shares_for_chat_session(&session.id)
        .map_err(|e| AppError::internal(e.to_string()))?
        .into_iter()
        .filter(|share| share.created_by == uid)
        .collect();
    if let Some(share) =
        find_reusable_share(&mine, |share| share.expires_at == expires_at, requested_password.as_deref()).await
    {
        return Ok(Json(serde_json::json!({ "token": share.token, "expires_at": share.expires_at, "is_chat": true })).into_response());
    }
    ensure_share_quota(&state, uid, mine.len())?;
    let password_hash = hash_requested_password(requested_password).await?;

    let token = uuid::Uuid::new_v4().to_string().replace('-', "");
    state
        .system
        .create_share(Share {
            token: token.clone(),
            target: ShareTarget::Chat(session.id),
            password_hash,
            expires_at,
            created_at: now,
            created_by: uid,
            allow_write: false,
            allow_photo_mode: false,
        })
        .map_err(|e| AppError::internal(e.to_string()))?;
    state.share_streams.announce_changed();
    Ok((StatusCode::CREATED, Json(serde_json::json!({ "token": token, "expires_at": expires_at, "is_chat": true }))).into_response())
}

/// `GET /api/fs/ai/chat/sessions/:session_id/shares`: the caller's links to
/// their conversation.
pub async fn list_chat_shares(
    State(state): State<Arc<ApiState>>,
    Path(session_id): Path<String>,
    AuthUid(uid): AuthUid,
) -> Result<Json<Vec<ShareListing>>, AppError> {
    if !sharing_enabled(&state) {
        return Ok(Json(Vec::new()));
    }
    let session = own_session(&state, uid, &session_id)?;
    let shares = state
        .system
        .list_shares_for_chat_session(&session.id)
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(
        shares
            .into_iter()
            .filter(|share| share.created_by == uid)
            .map(|share| {
                let target = ShareListingTarget::Chat { session_id: session.id.clone(), title: session.title.clone() };
                ShareListing::of(&share, true, target)
            })
            .collect(),
    ))
}

/// The conversation the share `token` opens on, for a request that holds its
/// unlock (a 401 for one that does not); 404 for a share of another kind.
fn shared_chat(state: &Arc<ApiState>, token: &str, headers: &HeaderMap) -> Result<Arc<SharedChat>, AppError> {
    match load_public_share(state, token, Some(headers))? {
        (_, ShareNode::Chat(chat)) => Ok(chat),
        _ => Err(AppError::not_found("Chat not found")),
    }
}

/// `GET /api/v1/public/shares/:token/chat[?before=&limit=]`: the shared
/// conversation and one page of its messages, as its owner opens it.
async fn public_chat_session(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: HeaderMap,
    Query(query): Query<SessionPageQuery>,
) -> Response {
    match shared_chat(&state, &token, &headers) {
        Ok(chat) => crate::api::ai_chat_view::session_page(&state, chat.owner, &chat.session_id, &query),
        Err(error) => error.into_response(),
    }
}

/// `GET /api/v1/public/shares/:token/chat/messages/:message_id/details?part=`:
/// a folded part of a message of the shared conversation.
async fn public_chat_message_details(
    State(state): State<Arc<ApiState>>,
    Path((token, message_id)): Path<(String, String)>,
    headers: HeaderMap,
    Query(query): Query<DetailQuery>,
) -> Response {
    match shared_chat(&state, &token, &headers) {
        Ok(chat) => crate::api::ai_chat_view::message_details_of(&state, chat.owner, &chat.session_id, &message_id, query.part),
        Err(error) => error.into_response(),
    }
}

/// `GET /api/v1/public/shares/:token/chat/attachments/:attachment_id[?preview=1]`:
/// a file of the shared conversation.
async fn public_chat_attachment(
    State(state): State<Arc<ApiState>>,
    Path((token, attachment_id)): Path<(String, String)>,
    headers: HeaderMap,
    Query(query): Query<AttachmentQuery>,
) -> Response {
    let chat = match shared_chat(&state, &token, &headers) {
        Ok(chat) => chat,
        Err(error) => return error.into_response(),
    };
    crate::api::ai_chat::serve_attachment(&state, chat.owner, &chat.session_id, &attachment_id, &query, &headers).await
}

/// `GET /api/v1/public/shares/:token/chat/attachments/:attachment_id/office`:
/// Collabora's token for a file of the shared conversation, read only
/// (chat-attachment-office-2026-11-30.md). Collabora has no unlock cookie: the
/// token is the proof that this visitor passed the password.
async fn public_chat_attachment_office(
    State(state): State<Arc<ApiState>>,
    Path((token, attachment_id)): Path<(String, String)>,
    headers: HeaderMap,
) -> Response {
    let chat = match shared_chat(&state, &token, &headers) {
        Ok(chat) => chat,
        Err(error) => return error.into_response(),
    };
    crate::api::wopi::issue_chat_file_token(&state, chat.owner, &chat.session_id, &attachment_id, Some(&token), None)
}

/// The owner's routes: under the conversation, like its other routes.
pub fn internal_router() -> Router<Arc<ApiState>> {
    Router::new().route(
        "/api/fs/ai/chat/sessions/:session_id/shares",
        get(list_chat_shares).post(create_chat_share),
    )
}

/// The visitor's routes, merged into the share's public router (its layers
/// hold them as they hold the rest).
pub(crate) fn public_routes() -> Router<Arc<ApiState>> {
    Router::new()
        .route("/api/v1/public/shares/:token/chat", get(public_chat_session))
        .route("/api/v1/public/shares/:token/chat/messages/:message_id/details", get(public_chat_message_details))
        .route("/api/v1/public/shares/:token/chat/attachments/:attachment_id", get(public_chat_attachment))
        .route("/api/v1/public/shares/:token/chat/attachments/:attachment_id/office", get(public_chat_attachment_office))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::shares::resolve_shared_inode_by_uuid;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::FileKind;
    use crate::common::metadata::ROOT_INODE;
    use crate::stores::ai_chat_store::{MessageCompletion, MessageRole, MessageStatus};
    use serde_json::json;

    const ALICE: u32 = 1000;
    const BOB: u32 = 2000;

    fn request(password: Option<&str>) -> CreateShareRequest {
        CreateShareRequest {
            password: password.map(str::to_string),
            expires_in_seconds: None,
            allow_write: None,
            allow_photo_mode: None,
        }
    }

    async fn body(response: Response) -> serde_json::Value {
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    /// alice's files: /report.txt (shown by the conversation), /docs (a folder
    /// it shows), /secret.txt (named only in the text), /bob.txt (bob's, which
    /// alice cannot read), and her conversation that showed them.
    fn seed(state: &Arc<ApiState>) -> String {
        let mut bobs = make_inode(5, ROOT_INODE, "bob.txt", FileKind::File, BOB);
        bobs.mode = 0o600;
        for inode in [
            make_inode(2, ROOT_INODE, "report.txt", FileKind::File, ALICE),
            make_inode(3, ROOT_INODE, "docs", FileKind::Directory, ALICE),
            make_inode(4, ROOT_INODE, "secret.txt", FileKind::File, ALICE),
            bobs,
        ] {
            let (parent, name, id) = (inode.parent_id, inode.name.clone(), inode.id);
            state.metadata.save_inode(Arc::new(inode)).unwrap();
            state.metadata.link_child(parent, &name, id).unwrap();
        }
        let store = &state.ai_chat_store;
        let session = store.create_session(ALICE, Some("調べもの"), None).unwrap();
        store
            .append_message(&session.id, ALICE, MessageRole::User, "uuid-4 を見て", None, MessageStatus::Complete, false)
            .unwrap();
        let (answer, _) = store
            .append_message(&session.id, ALICE, MessageRole::Assistant, "", None, MessageStatus::Streaming, false)
            .unwrap();
        store
            .finish_message(
                &answer,
                &MessageCompletion {
                    content: "これです".to_string(),
                    presented_files: Some(json!([
                        {"id": "2", "name": "report.txt", "uuid": "uuid-2"},
                        {"id": "3", "name": "docs", "uuid": "uuid-3", "kind": "folder"},
                        {"id": "5", "name": "bob.txt", "uuid": "uuid-5"},
                    ])),
                    status: Some(MessageStatus::Complete),
                    ..Default::default()
                },
            )
            .unwrap();
        session.id
    }

    async fn share_of(state: &Arc<ApiState>, session_id: &str, uid: u32, password: Option<&str>) -> Result<String, AppError> {
        let response = create_chat_share(State(state.clone()), Path(session_id.to_string()), AuthUid(uid), Json(request(password))).await?;
        Ok(body(response).await["token"].as_str().unwrap().to_string())
    }

    #[tokio::test]
    async fn only_the_owner_shares_a_conversation_and_gets_the_same_link_back() {
        let state = test_state();
        let session = seed(&state);
        let token = share_of(&state, &session, ALICE, None).await.unwrap();
        assert_eq!(share_of(&state, &session, ALICE, None).await.unwrap(), token, "the same settings, the same link");
        let refused = share_of(&state, &session, BOB, None).await.unwrap_err();
        assert_eq!(refused.status(), StatusCode::NOT_FOUND, "another's conversation is not found");
        let listed = list_chat_shares(State(state.clone()), Path(session.clone()), AuthUid(ALICE)).await.unwrap().0;
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].token.as_deref(), Some(token.as_str()));
    }

    #[tokio::test]
    async fn the_visitor_reads_the_conversation_and_a_password_holds_it() {
        let state = test_state();
        let session = seed(&state);
        let open = share_of(&state, &session, ALICE, None).await.unwrap();
        let shown = public_chat_session(State(state.clone()), Path(open.clone()), HeaderMap::new(), Query(SessionPageQuery::default())).await;
        assert_eq!(shown.status(), StatusCode::OK);
        let shown = body(shown).await;
        assert_eq!(shown["title"], "調べもの");
        assert_eq!(shown["messages"].as_array().unwrap().len(), 2);

        let locked = share_of(&state, &session, ALICE, Some("pw")).await.unwrap();
        assert_ne!(locked, open);
        let refused = public_chat_session(State(state.clone()), Path(locked), HeaderMap::new(), Query(SessionPageQuery::default())).await;
        assert_eq!(refused.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn a_share_of_a_file_opens_no_conversation() {
        let state = test_state();
        seed(&state);
        state
            .system
            .create_share(Share {
                token: "file-share".to_string(),
                target: ShareTarget::Tree(2),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: ALICE,
                allow_write: false,
                allow_photo_mode: false,
            })
            .unwrap();
        let refused = public_chat_session(State(state.clone()), Path("file-share".to_string()), HeaderMap::new(), Query(SessionPageQuery::default())).await;
        assert_eq!(refused.status(), StatusCode::NOT_FOUND);
    }

    /// Only a file the conversation showed, and its owner still sees: not a
    /// uuid written in the text, not a folder (its ZIP would hold what is
    /// below), not a file the owner cannot read.
    #[tokio::test]
    async fn the_visitor_reads_only_the_files_the_conversation_showed() {
        let state = test_state();
        let session = seed(&state);
        let token = share_of(&state, &session, ALICE, None).await.unwrap();
        let (share, root) = load_public_share(&state, &token, None).unwrap();
        assert!(matches!(root, ShareNode::Chat(_)));
        let read = |uuid: &str| resolve_shared_inode_by_uuid(&state, &root, uuid, share.created_by);
        assert_eq!(read("uuid-2").unwrap().id, 2);
        for refused in ["uuid-3", "uuid-4", "uuid-5", "uuid-none"] {
            assert_eq!(read(refused).unwrap_err().status(), StatusCode::NOT_FOUND, "{refused}");
        }
    }

    #[tokio::test]
    async fn a_conversation_takes_its_links_when_it_goes() {
        let state = test_state();
        let session = seed(&state);
        let token = share_of(&state, &session, ALICE, None).await.unwrap();
        assert!(state.ai_chat_store.delete_session(&session, ALICE).unwrap());
        assert!(state.system.get_share(&token).unwrap().is_none());
    }
}
