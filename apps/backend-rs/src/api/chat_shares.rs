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
    load_public_share, sharing_enabled,
    CreateShareRequest, ShareListing, ShareListingTarget, ShareNode, SharedChat,
};
use crate::api::util::AuthUid;
use crate::common::user_news::UserNewsItem;
use crate::stores::ai_chat_store::ChatSession;
use crate::api::ApiState;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use std::sync::Arc;

/// The conversation `session_id` of the caller (404 for one that is not theirs).
fn own_session(state: &ApiState, uid: u32, session_id: &str) -> Result<ChatSession, AppError> {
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
    // The service's checks, which the chat's tools take too (github-issues-19-30-2026-12-04.md #26).
    let made = crate::services::sharing::create_chat_share(&state, uid, &session_id, payload.ask()).await?;
    let body = Json(serde_json::json!({ "token": made.share.token, "expires_at": made.share.expires_at, "is_chat": true }));
    Ok(if made.reused { body.into_response() } else { (StatusCode::CREATED, body).into_response() })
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
        Ok(chat) => match crate::api::ai_chat_view::session_page(&state, chat.owner, &chat.session_id, &query) {
            Ok(mut page) => {
                page.session = for_visitor(page.session);
                (StatusCode::OK, Json(page)).into_response()
            }
            Err(refused) => refused,
        },
        Err(error) => error.into_response(),
    }
}

/// The conversation's row as a visitor is given it: what the list and the
/// composer keep for its owner is blank, above all the places its cards write
/// in without a click, the paths of the owner's folders. Taken apart field by
/// field, so a new one is placed on purpose (project-review-fixes-2026-12-26.md).
fn for_visitor(session: ChatSession) -> ChatSession {
    let ChatSession {
        id,
        title,
        created_at,
        updated_at,
        message_count,
        title_overridden: _,
        model_id: _,
        pinned: _,
        last_prompt_tokens: _,
        last_context_length: _,
        preview: _,
        unread: _,
        writable_places: _,
    } = session;
    ChatSession {
        id,
        title,
        created_at,
        updated_at,
        message_count,
        title_overridden: false,
        model_id: None,
        pinned: false,
        last_prompt_tokens: None,
        last_context_length: None,
        preview: None,
        unread: false,
        writable_places: Vec::new(),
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
        Ok(chat) => crate::api::ai_chat_view::shown_message_details(&state, chat.owner, &chat.session_id, &message_id, query.part),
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
    crate::api::wopi::issue_chat_file_token(&state, chat.owner, &chat.session_id, &attachment_id, Some(&token), Default::default())
}

/// What `GET …/chat/events` passes on: the owner's news of the shared
/// conversation and nothing else of theirs, and the word to read again when
/// some were lost.
fn shared_chat_event(
    owner: u32,
    session: &str,
    received: Result<(u32, UserNewsItem), tokio_stream::wrappers::errors::BroadcastStreamRecvError>,
) -> Option<axum::response::sse::Event> {
    match received {
        Ok((who, item @ UserNewsItem::Chat { .. })) if who == owner && matches!(&item, UserNewsItem::Chat { session_id, .. } if session_id == session) => {
            axum::response::sse::Event::default().json_data(item).ok()
        }
        Ok(_) => None,
        Err(_) => Some(crate::api::util::resync_event()),
    }
}

/// `GET /api/v1/public/shares/:token/chat/events`: what changes in the shared
/// conversation, for the visitor's page (live-sync B8, code-leftovers-2026-12-20.md
/// L11). A visitor read the conversation once and never heard of the turns after.
/// It hears the owner's news of this conversation only, as the owner's screens
/// do (`{"type":"chat","session_id":…,"change":…}`), and reads the page again;
/// the stream ends when the share stops letting the visitor in, and is counted
/// by the share and the address, as the shared photos' stream is.
async fn public_chat_events(State(state): State<Arc<ApiState>>, Path(token): Path<String>, headers: HeaderMap) -> Response {
    use tokio_stream::StreamExt as _;
    let chat = match shared_chat(&state, &token, &headers) {
        Ok(chat) => chat,
        Err(error) => return error.into_response(),
    };
    let slot = match state.share_streams.take(&token, &headers) {
        Ok(slot) => slot,
        Err(error) => return error.into_response(),
    };
    let (owner, session) = (chat.owner, chat.session_id.clone());
    let stream = tokio_stream::wrappers::BroadcastStream::new(state.user_news.subscribe())
        .filter_map(move |received| shared_chat_event(owner, &session, received).map(Ok::<_, std::convert::Infallible>));
    let response = (
        [("X-Accel-Buffering", "no")],
        axum::response::sse::Sse::new(stream).keep_alive(axum::response::sse::KeepAlive::default()),
    )
        .into_response();
    crate::api::shares::end_stream_with_share(response, state, token, headers, slot, crate::api::shares::StreamOf::Share)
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
        .route("/api/v1/public/shares/:token/chat/events", get(public_chat_events))
        .route("/api/v1/public/shares/:token/chat/messages/:message_id/details", get(public_chat_message_details))
        .route("/api/v1/public/shares/:token/chat/attachments/:attachment_id", get(public_chat_attachment))
        .route("/api/v1/public/shares/:token/chat/attachments/:attachment_id/office", get(public_chat_attachment_office))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// code-leftovers-2026-12-20.md L11: the visitor hears the shared
    /// conversation's changes, and nothing else of its owner's.
    #[test]
    fn a_visitor_hears_the_shared_conversation_only() {
        use crate::common::user_news::ChatChange;
        let chat = |owner: u32, session: &str| Ok((owner, UserNewsItem::Chat { session_id: session.into(), change: ChatChange::TurnEnded }));
        assert!(shared_chat_event(1000, "s1", chat(1000, "s1")).is_some_and(|event| format!("{event:?}").contains("turn_ended")));
        assert!(shared_chat_event(1000, "s1", chat(1000, "s2")).is_none(), "another conversation of the owner's");
        assert!(shared_chat_event(1000, "s1", chat(1001, "s1")).is_none(), "another user's");
        assert!(shared_chat_event(1000, "s1", Ok((1000, UserNewsItem::Jobs))).is_none(), "the owner's other news");
        let lost = Err(tokio_stream::wrappers::errors::BroadcastStreamRecvError::Lagged(2));
        assert!(shared_chat_event(1000, "s1", lost).is_some_and(|event| format!("{event:?}").contains("resync")));
    }
    use crate::common::metadata::{Share, ShareTarget};
    use crate::api::shares::resolve_shared_inode_by_uuid;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::FileKind;
    use crate::common::metadata::ROOT_INODE;
    use crate::stores::ai_chat_store::{MessageCompletion, MessageRole, MessageStatus, SessionPatch};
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
        // Its owner's own settings of it are not the visitor's
        // (project-review-fixes-2026-12-26.md).
        let patch = SessionPatch { writable_places: Some(vec!["/home/alice/private".to_string()]), model_id: Some(Some("row-1".to_string())), ..Default::default() };
        state.ai_chat_store.update_session(&session, ALICE, &patch).unwrap().unwrap();
        let again = public_chat_session(State(state.clone()), Path(open.clone()), HeaderMap::new(), Query(SessionPageQuery::default())).await;
        let again = body(again).await;
        assert_eq!((&again["writable_places"], &again["model_id"]), (&json!([]), &serde_json::Value::Null), "{again}");
        assert!(!again.to_string().contains("/home/alice"), "{again}");

        let locked = share_of(&state, &session, ALICE, Some("pw")).await.unwrap();
        assert_ne!(locked, open);
        let refused = public_chat_session(State(state.clone()), Path(locked), HeaderMap::new(), Query(SessionPageQuery::default())).await;
        assert_eq!(refused.status(), StatusCode::UNAUTHORIZED);
    }

    /// The folded parts are read of the messages the page shows: not of an
    /// answer its owner has set aside by editing the question since, nor of
    /// a hidden one (project-review-fixes-2026-12-26.md).
    #[tokio::test]
    async fn the_visitor_opens_the_details_of_shown_messages_only() {
        let state = test_state();
        let session = seed(&state);
        let token = share_of(&state, &session, ALICE, None).await.unwrap();
        let (hidden, _) = state
            .ai_chat_store
            .append_message(&session, ALICE, MessageRole::User, "続けて", None, MessageStatus::Complete, true)
            .unwrap();
        let messages = state.ai_chat_store.list_messages(&session).unwrap();
        let (question, answer) = (messages[0].id.clone(), messages[1].id.clone());
        let ask = |id: String| {
            let (state, token) = (state.clone(), token.clone());
            async move {
                public_chat_message_details(State(state), Path((token, id)), HeaderMap::new(), Query(DetailQuery { part: crate::api::ai_chat_view::DetailPart::Trace })).await.status()
            }
        };
        assert_eq!(ask(answer.clone()).await, StatusCode::OK);
        assert_eq!(ask(hidden).await, StatusCode::NOT_FOUND);
        state.ai_chat_store.append_version(&session, ALICE, &question, "別の聞き方", None).unwrap();
        assert_eq!(ask(answer.clone()).await, StatusCode::NOT_FOUND, "set aside");
        assert!(state.ai_chat_store.get_owned_message(&session, ALICE, &answer).unwrap().is_some(), "its owner still has it");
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

    /// The visitor's stream goes on past the looks at its share: a conversation
    /// has no photo mode to be held to, and was cut at each one.
    #[tokio::test]
    async fn the_visitors_stream_is_not_cut_while_the_link_stands() {
        let state = test_state();
        let session = seed(&state);
        let token = share_of(&state, &session, ALICE, None).await.unwrap();
        let response = public_chat_events(State(state.clone()), Path(token), HeaderMap::new()).await;
        assert_eq!(response.status(), StatusCode::OK);
        let mut data = response.into_body().into_data_stream();
        // The looks are 200 ms apart in the tests.
        let ended = tokio::time::timeout(std::time::Duration::from_secs(1), async {
            while futures::StreamExt::next(&mut data).await.is_some() {}
        })
        .await;
        assert!(ended.is_err(), "the stream was cut");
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
