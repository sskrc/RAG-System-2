//! The chat's HTTP surface: the turn (run by `ai_chat`), the operations it
//! asks approval for, its media uploads, and the conversations it is written
//! into.
//!
//! Every handler here takes its uid from [`AuthUid`] and passes it to the
//! store, which scopes each statement with `owner_uid = ?`. A session id in
//! the path is never trusted on its own, and the request body never names a
//! user.

use crate::api::error::AppError;
use crate::api::util::AuthUid;
use crate::api::ApiState;
use crate::stores::ai_chat_store::{ChatFileOrigin, ChatSearchHit, ChatSession, SessionPatch, UserChatFile};
use crate::api::error::ErrorCode;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::Json;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

/// What the request's middleware attached for a turn that outlives it: the
/// session, or no sign-in while authentication is off.
type SessionExtension = Option<axum::Extension<crate::services::sessions::SessionBinding>>;
type NoAuthExtension = Option<axum::Extension<crate::common::no_auth::NoAuthBinding>>;

/// How long a refused turn is asked to wait before it is sent again.
const CHAT_BUSY_RETRY_SECONDS: u64 = 5;

/// `POST /ai/chat`: a turn, streamed as SSE.
pub async fn chat(
    AuthUid(uid): AuthUid,
    headers: HeaderMap,
    State(state): State<Arc<ApiState>>,
    session: SessionExtension,
    no_auth: NoAuthExtension,
    Json(request): Json<crate::ai_chat::ChatRequest>,
) -> axum::response::Response {
    let accept_language = headers
        .get(axum::http::header::ACCEPT_LANGUAGE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let binding = crate::ai_chat::TurnBinding::of(session.map(|e| e.0), no_auth.map(|e| e.0));
    match crate::ai_chat::start_turn(state.chat_context(), uid, request, accept_language, binding).await {
        Ok(stream) => stream.into_response(),
        Err(crate::ai_chat::TurnRefusal::SessionNotFound) => {
            AppError::coded(StatusCode::NOT_FOUND, ErrorCode::SessionNotFound, "Chat session not found").into_response()
        }
        // A code the page tells apart from a failed connection, so it can say
        // the previous answer is still being written and keep the message
        // (PA-194).
        Err(crate::ai_chat::TurnRefusal::Busy(crate::ai_chat::TurnBusy::Conversation)) => AppError::coded(
            StatusCode::CONFLICT,
            ErrorCode::TurnInProgress,
            "This conversation is already answering",
        )
        .into_response(),
        // The chat or the user is running as many turns as the settings
        // allow (`ai_chat_max_turns`, `ai_chat_max_turns_per_user`): a code
        // the page turns into its own words, and a moment to wait.
        Err(crate::ai_chat::TurnRefusal::Busy(crate::ai_chat::TurnBusy::Everyone | crate::ai_chat::TurnBusy::User)) => {
            AppError::coded(StatusCode::TOO_MANY_REQUESTS, ErrorCode::ChatBusy, "The chat is running as many answers as it may")
                .retry_after(CHAT_BUSY_RETRY_SECONDS)
                .into_response()
        }
        // What the request carries is past what a request or the user may
        // (46b): 413 for its own size, 507 for the user's room.
        Err(crate::ai_chat::TurnRefusal::Attachments(refusal)) => {
            let status = match refusal {
                crate::ai_chat::AttachmentRefusal::Quota => StatusCode::INSUFFICIENT_STORAGE,
                _ => StatusCode::PAYLOAD_TOO_LARGE,
            };
            AppError::new(status, refusal.to_string()).into_response()
        }
        Err(crate::ai_chat::TurnRefusal::EditNotFound) => {
            AppError::not_found("The message to edit is not in the conversation").into_response()
        }
        Err(crate::ai_chat::TurnRefusal::Store(error)) => internal_error(error),
    }
}

#[derive(Debug, Deserialize)]
pub struct StopTurnRequest {
    /// The conversation whose running turn to stop.
    #[serde(default)]
    pub session_id: String,
    /// Or the approved card whose run to stop (`run_operation`): the run
    /// leaves the conversation free, so it is named by the card.
    #[serde(default)]
    pub operation_id: String,
}

/// Stops the caller's running turn in a conversation (the stop button, an
/// edit while answering): what was written so far is kept as the answer,
/// marked stopped (PA-194), or the caller's run of an approved card
/// (`operation_id`). 204 when one was stopped, 404 when none of the caller's
/// was running.
pub async fn stop(
    AuthUid(uid): AuthUid,
    State(state): State<Arc<ApiState>>,
    Json(request): Json<StopTurnRequest>,
) -> StatusCode {
    if state.chat.stop_turn(&request.session_id, uid) || state.chat.stop_operation(&request.operation_id, uid) {
        StatusCode::NO_CONTENT
    } else {
        StatusCode::NOT_FOUND
    }
}

#[derive(Debug, Deserialize)]
pub struct SteerTurnRequest {
    /// The conversation whose running turn the message is for.
    pub session_id: String,
    /// The screen's id of the message: the turn's `steer` event names it
    /// when the message has gone in.
    pub id: String,
    pub text: String,
}

/// `POST /ai/chat/steer`: a message the user sent while the turn answers,
/// for its loop to read before it next asks the model
/// (chat-steer-and-stop-restore-2026-11-23.md). 204 when the turn took it;
/// 409 when the turn is ending (the message is the next turn's); 400 for an
/// empty or long one, or too many waiting; 404 when none of the caller's
/// turns runs there.
pub async fn steer(
    AuthUid(uid): AuthUid,
    State(state): State<Arc<ApiState>>,
    Json(request): Json<SteerTurnRequest>,
) -> Result<StatusCode, AppError> {
    use crate::ai_chat::turns::engine::SteerTaken;
    match state.chat.steer_turn(&request.session_id, uid, &request.id, &request.text).await {
        Some(SteerTaken::Taken) => Ok(StatusCode::NO_CONTENT),
        Some(SteerTaken::Ending) => Err(AppError::new(StatusCode::CONFLICT, "The answer is ending; send the message as the next one")),
        Some(SteerTaken::Unfit) => Err(AppError::new(StatusCode::BAD_REQUEST, "The message is empty or too long, or too many wait")),
        None => Err(AppError::new(StatusCode::NOT_FOUND, "No answer is running in this conversation")),
    }
}

/// `GET /ai/status`: the chat's models, and whether it can hear and speak. The
/// same for every signed-in user.
pub async fn status(AuthUid(_uid): AuthUid, State(state): State<Arc<ApiState>>) -> impl IntoResponse {
    (StatusCode::OK, Json(crate::ai_chat::status_payload(&state.chat_context()).await))
}

/// `GET /ai/chat/engine`: the admin's view of the turn engine: whether each MCP
/// server answered and how many tools it gave, and what the last round heard of
/// each external API. Read from what the engine keeps; nothing is asked.
pub async fn engine_status(AuthUid(uid): AuthUid, State(state): State<Arc<ApiState>>) -> axum::response::Response {
    if !state.is_admin_uid(uid) {
        return AppError::forbidden("admin only").into_response();
    }
    Json(crate::ai_chat::engine_status(&state.chat_context()).await).into_response()
}

/// `GET /ai/chat/capabilities`: what a turn can do now (the chat server's
/// capabilities, as the last round heard them). 503 `chat_unavailable` with no
/// chat server set or before it has answered: the screen then says the general
/// sentence.
pub async fn capabilities(AuthUid(_uid): AuthUid, State(state): State<Arc<ApiState>>) -> axum::response::Response {
    match crate::ai_chat::capabilities_payload(&state.chat_context()) {
        Some(capabilities) => Json(capabilities).into_response(),
        None => AppError::new(StatusCode::SERVICE_UNAVAILABLE, "chat_unavailable").into_response(),
    }
}

/// `POST /ai/operations/execute`: an operation the user approved.
pub async fn execute_operation(
    AuthUid(uid): AuthUid,
    State(state): State<Arc<ApiState>>,
    session: SessionExtension,
    no_auth: NoAuthExtension,
    Json(payload): Json<crate::ai_chat::ExecuteOperationRequest>,
) -> axum::response::Response {
    let binding = crate::ai_chat::TurnBinding::of(session.map(|e| e.0), no_auth.map(|e| e.0));
    match crate::ai_chat::run_operation(state.chat_context(), uid, payload, binding).await {
        Ok(value) => Json(value).into_response(),
        Err(crate::ai_chat::OperationRefusal::Unavailable) => {
            AppError::new(StatusCode::SERVICE_UNAVAILABLE, "turn registry is unavailable").into_response()
        }
        Err(crate::ai_chat::OperationRefusal::NotPending(error)) => AppError::conflict(error).into_response(),
        Err(crate::ai_chat::OperationRefusal::Failed(error)) => AppError::bad_request(error).into_response(),
    }
}

/// `GET /ai/chat/sessions/:id/stream` — join a turn that is still running.
/// 204 when there is none to join (it finished, or never ran here): the
/// stored conversation is then the whole answer.
pub async fn follow_turn(
    AuthUid(uid): AuthUid,
    Path(session_id): Path<String>,
    State(state): State<Arc<ApiState>>,
) -> axum::response::Response {
    match crate::ai_chat::follow_turn(&state.chat_context(), uid, &session_id) {
        Ok(Some(stream)) => stream.into_response(),
        Ok(None) => StatusCode::NO_CONTENT.into_response(),
        Err(crate::ai_chat::FollowRefusal::SessionNotFound) => not_found(),
        Err(crate::ai_chat::FollowRefusal::Store(error)) => internal_error(error),
    }
}

#[derive(Debug, Deserialize)]
pub struct SessionListQuery {
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct SessionListResponse {
    pub sessions: Vec<ChatSession>,
    pub next_offset: i64,
    pub has_more: bool,
}

#[derive(Debug, Default, Deserialize)]
pub struct CreateSessionRequest {
    pub title: Option<String>,
    pub model_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct TruncateRequest {
    pub from_seq: i64,
}

/// The version of a message of the user's to put back on the conversation's line.
#[derive(Debug, Deserialize)]
pub struct VersionRequest {
    pub message_id: String,
}

/// `POST /ai/chat/sessions/:session_id/versions`: another version of a message
/// the user edited, put back on the line the conversation shows, with what
/// followed it (chat-message-edit-branch-2026-11-30.md). 409 while the
/// conversation answers, or when the version is not one to pick from here.
pub async fn switch_version(
    AuthUid(uid): AuthUid,
    Path(session_id): Path<String>,
    State(state): State<Arc<ApiState>>,
    Json(request): Json<VersionRequest>,
) -> impl IntoResponse {
    if state.ai_chat_store.get_session(&session_id, uid).ok().flatten().is_none() {
        return not_found();
    }
    match crate::ai_chat::switch_version(&state.chat_context(), uid, &session_id, request.message_id.trim()) {
        Ok(_) => StatusCode::NO_CONTENT.into_response(),
        Err(crate::ai_chat::VersionRefusal::Busy) => {
            AppError::coded(StatusCode::CONFLICT, ErrorCode::TurnInProgress, "This conversation is already answering").into_response()
        }
        Err(crate::ai_chat::VersionRefusal::Refused(error)) => AppError::new(StatusCode::CONFLICT, error).into_response(),
    }
}

fn internal_error(error: impl std::fmt::Display) -> axum::response::Response {
    AppError::internal(error.to_string()).into_response()
}

fn not_found() -> axum::response::Response {
    AppError::not_found("Chat session not found").into_response()
}

pub async fn list_sessions(
    AuthUid(uid): AuthUid,
    State(state): State<Arc<ApiState>>,
    Query(query): Query<SessionListQuery>,
) -> impl IntoResponse {
    let page_size = query.limit.unwrap_or(100).clamp(1, 200);
    let offset = query.offset.unwrap_or(0).max(0);
    // One extra row answers "is there another page?" without a COUNT.
    let mut sessions = match state.ai_chat_store.list_sessions(uid, page_size + 1, offset) {
        Ok(sessions) => sessions,
        Err(error) => return internal_error(error),
    };
    let has_more = sessions.len() as i64 > page_size;
    sessions.truncate(page_size as usize);
    let next_offset = offset + sessions.len() as i64;
    (
        StatusCode::OK,
        Json(SessionListResponse {
            sessions,
            next_offset,
            has_more,
        }),
    )
        .into_response()
}

#[derive(Debug, Deserialize)]
pub struct FileListQuery {
    /// `uploaded` or `generated`; anything else (or none) is both.
    pub origin: Option<String>,
    /// `<created_at>:<id>`: the last row of the page before (`next`).
    pub before: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct FileListResponse {
    pub files: Vec<UserChatFile>,
    /// What to send as `before` for the next page; none when this was the last.
    pub next: Option<String>,
}

/// `GET /ai/chat/files` — the files of every conversation of the caller's,
/// newest first (chat-files-view-2026-12-15.md): what they attached
/// (`?origin=uploaded`), what the tools made (`generated`), or both. Their
/// bytes are read through their conversation (`attachments/:id`), as before.
pub async fn list_files(
    AuthUid(uid): AuthUid,
    State(state): State<Arc<ApiState>>,
    Query(query): Query<FileListQuery>,
) -> impl IntoResponse {
    let origin = match query.origin.as_deref() {
        Some("uploaded") => Some(ChatFileOrigin::Uploaded),
        Some("generated") => Some(ChatFileOrigin::Generated),
        _ => None,
    };
    let before = match query.before.as_deref().map(str::trim).filter(|before| !before.is_empty()) {
        None => None,
        Some(before) => match before.split_once(':').and_then(|(at, id)| Some((at.parse::<i64>().ok()?, id))) {
            Some(found) => Some(found),
            None => return AppError::bad_request("before is <created_at>:<id>").into_response(),
        },
    };
    let page_size = query.limit.unwrap_or(200).clamp(1, 500);
    // One extra row answers "is there another page?" without a COUNT.
    let mut files = match state.ai_chat_store.list_user_files(uid, origin, before, page_size + 1) {
        Ok(files) => files,
        Err(error) => return internal_error(error),
    };
    let more = files.len() as i64 > page_size;
    files.truncate(page_size as usize);
    let next = if more { files.last().map(|file| format!("{}:{}", file.created_at, file.id)) } else { None };
    (StatusCode::OK, Json(FileListResponse { files, next })).into_response()
}

#[derive(Debug, Deserialize)]
pub struct SessionSearchQuery {
    pub q: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct SessionSearchResponse {
    pub hits: Vec<ChatSearchHit>,
}

/// `GET /ai/chat/search?q=` — the caller's conversations that mention every
/// word of `q`, best first, one row (its best message) per conversation.
pub async fn search_sessions(
    AuthUid(uid): AuthUid,
    State(state): State<Arc<ApiState>>,
    Query(query): Query<SessionSearchQuery>,
) -> impl IntoResponse {
    let text = query.q.unwrap_or_default();
    let limit = query.limit.unwrap_or(30).clamp(1, 100);
    match state.ai_chat_store.search_messages(uid, text.trim(), limit) {
        Ok(hits) => (StatusCode::OK, Json(SessionSearchResponse { hits })).into_response(),
        Err(error) => internal_error(error),
    }
}

pub async fn create_session(
    AuthUid(uid): AuthUid,
    State(state): State<Arc<ApiState>>,
    body: Option<Json<CreateSessionRequest>>,
) -> impl IntoResponse {
    let request = body.map(|Json(request)| request).unwrap_or_default();
    let session = match state.ai_chat_store.create_session(
        uid,
        request.title.as_deref(),
        request.model_id.as_deref().filter(|id| !id.is_empty()),
    ) {
        Ok(session) => session,
        Err(error) => return internal_error(error),
    };
    prune_sessions(&state, uid);
    (StatusCode::CREATED, Json(session)).into_response()
}

pub async fn update_session(
    AuthUid(uid): AuthUid,
    Path(session_id): Path<String>,
    State(state): State<Arc<ApiState>>,
    Json(mut patch): Json<SessionPatch>,
) -> impl IntoResponse {
    // The places are held to a schedule's rule: absolute, normalized, each
    // once (Issue #28, github-issues-19-30-2026-12-04.md).
    if let Some(asked) = patch.writable_places.take() {
        match crate::ai_chat::schedules::writable_places_of(&asked) {
            Ok(places) => patch.writable_places = Some(places),
            Err(refusal) => return AppError::new(StatusCode::BAD_REQUEST, refusal.0).into_response(),
        }
    }
    match state.ai_chat_store.update_session(&session_id, uid, &patch) {
        Ok(Some(session)) => (StatusCode::OK, Json(session)).into_response(),
        Ok(None) => not_found(),
        Err(error) => internal_error(error),
    }
}

pub async fn delete_session(
    AuthUid(uid): AuthUid,
    Path(session_id): Path<String>,
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    // Off the async threads: a long conversation's rows and their search
    // words go in one write (project-review-fixes-2026-12-26.md).
    let deleted = {
        let (store, session_id) = (state.ai_chat_store.clone(), session_id.clone());
        match tokio::task::spawn_blocking(move || store.delete_session(&session_id, uid)).await {
            Ok(deleted) => deleted,
            Err(error) => return internal_error(error),
        }
    };
    match deleted {
        Ok(true) => {
            remove_conversation_files(&state, &session_id).await;
            StatusCode::NO_CONTENT.into_response()
        }
        Ok(false) => not_found(),
        Err(error) => internal_error(error),
    }
}

/// Drop a message and everything after it — editing or retrying a turn.
pub async fn truncate_session(
    AuthUid(uid): AuthUid,
    Path(session_id): Path<String>,
    State(state): State<Arc<ApiState>>,
    Json(request): Json<TruncateRequest>,
) -> impl IntoResponse {
    if state
        .ai_chat_store
        .get_session(&session_id, uid)
        .ok()
        .flatten()
        .is_none()
    {
        return not_found();
    }
    match state
        .ai_chat_store
        .truncate_from(&session_id, uid, request.from_seq.max(1))
    {
        Ok(attachment_ids) => {
            remove_attachments(&state, &session_id, &attachment_ids).await;
            StatusCode::NO_CONTENT.into_response()
        }
        Err(error) => internal_error(error),
    }
}

/// Raster image types an attachment may be shown inline as. A list, not "any
/// `image/` but SVG": the stored type is whatever the client sent, and every
/// XML-based image type (`image/SVG+xml`, `image/x+xml`) is a document that runs
/// script (github-issues-2-13-2026-11-24.md A1).
const INLINE_IMAGE_TYPES: &[&str] = &[
    "image/png",
    "image/jpeg",
    "image/jpg",
    "image/pjpeg",
    "image/gif",
    "image/webp",
    "image/avif",
    "image/bmp",
    "image/x-ms-bmp",
    "image/tiff",
    "image/heic",
    "image/heif",
    "image/x-icon",
    "image/vnd.microsoft.icon",
];

/// The type an attachment may be served inline as, or `None` for a download.
/// The stored value came from the client, so it is cut to its base type,
/// lowercased, and must be a plain `type/subtype` token: a value such as
/// `image/png, text/html` would otherwise be echoed back as a type list.
fn inline_attachment_type(mime: &str) -> Option<String> {
    let base = mime.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    let token = base
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'.' | b'+' | b'-'));
    if !token || base.matches('/').count() != 1 || crate::api::files::is_active_content_type(&base) {
        return None;
    }
    // Audio and video play in the bubble (chat-media-input-2026-09-25.md 段 4).
    let media = base.starts_with("audio/") || base.starts_with("video/");
    (media || INLINE_IMAGE_TYPES.contains(&base.as_str())).then_some(base)
}

/// How a stored attachment may be handed back to a browser.
///
/// These are bytes a user uploaded, served from the app's own origin: a
/// `text/html` attachment rendered inline would be stored XSS against every
/// other page on it. Only raster images, audio and video are given their own
/// type and shown inline; everything else is an opaque download, and
/// `nosniff` stops the browser from second-guessing either. The answer also
/// carries `Content-Security-Policy: sandbox` ([`serve_attachment`]), so even
/// a type this misjudges cannot run on the app's origin.
fn attachment_headers(mime: &str, name: &str) -> (String, String) {
    if let Some(base) = inline_attachment_type(mime) {
        return (base, "inline".to_string());
    }
    let ascii: String = name
        .chars()
        .map(|c| if c.is_ascii_graphic() && c != '"' && c != '\\' { c } else { '_' })
        .collect();
    let fallback = if ascii.trim_matches('_').is_empty() {
        "attachment".to_string()
    } else {
        ascii
    };
    (
        "application/octet-stream".to_string(),
        format!(
            "attachment; filename=\"{}\"; filename*=UTF-8''{}",
            fallback,
            crate::common::encoding::percent_encode_component(name)
        ),
    )
}

/// Query parameters for `GET /ai/chat/sessions/:session_id/attachments/:id`.
#[derive(Debug, Deserialize, Default)]
pub struct AttachmentQuery {
    /// When set, serve a lightweight WebP preview for heavy raster images (e.g. PNG).
    /// The screen asks with `?preview=1` (`routes.ts`); `true` is taken too.
    #[serde(default, deserialize_with = "query_flag")]
    pub preview: bool,
}

/// A flag of a query string: `1`/`true` set it, `0`/`false`/empty do not.
pub(crate) fn query_flag<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<bool, D::Error> {
    let value = String::deserialize(deserializer)?;
    match value.as_str() {
        "1" | "true" => Ok(true),
        "" | "0" | "false" => Ok(false),
        other => Err(serde::de::Error::custom(format!("not a flag: {other}"))),
    }
}

const PREVIEW_MAX_SOURCE_BYTES: u64 = 64 * 1024 * 1024;
const PREVIEW_MAX_EDGE: u32 = 1600;
const PREVIEW_WEBP_QUALITY: u8 = 82;

fn should_transcode_preview(mime: &str) -> bool {
    let lower = mime.to_ascii_lowercase();
    lower.starts_with("image/")
        && !matches!(
            lower.as_str(),
            "image/svg+xml" | "image/gif" | "image/webp" | "image/jpeg" | "image/jpg" | "image/pjpeg"
        )
}

fn encode_preview_webp(bytes: &[u8]) -> Option<Vec<u8>> {
    let img = image::load_from_memory(bytes).ok()?;
    let resized = if img.width() > PREVIEW_MAX_EDGE || img.height() > PREVIEW_MAX_EDGE {
        img.thumbnail(PREVIEW_MAX_EDGE, PREVIEW_MAX_EDGE)
    } else {
        img
    };
    crate::common::thumbnail::encode_webp_lossy(&resized, PREVIEW_WEBP_QUALITY)
}

fn preview_response(bytes: Vec<u8>) -> axum::response::Response {
    axum::response::Response::builder()
        .status(StatusCode::OK)
        .header("Content-Type", "image/webp")
        .header("Content-Disposition", "inline")
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", "sandbox")
        .header("Cache-Control", "private, max-age=31536000, immutable")
        .body(axum::body::Body::from(bytes))
        .unwrap_or_else(|_| AppError::internal("the response could not be built").into_response())
}

async fn try_serve_preview(path: &std::path::Path) -> Option<axum::response::Response> {
    let preview_path = std::path::PathBuf::from(format!("{}.preview.webp", path.display()));
    if let Ok(cached) = tokio::fs::read(&preview_path).await {
        return Some(preview_response(cached));
    }
    let meta = tokio::fs::metadata(path).await.ok()?;
    if meta.len() > PREVIEW_MAX_SOURCE_BYTES {
        return None;
    }
    let source_bytes = tokio::fs::read(path).await.ok()?;
    let webp = tokio::task::spawn_blocking(move || encode_preview_webp(&source_bytes))
        .await
        .ok()??;
    let tmp_path = std::path::PathBuf::from(format!("{}.tmp", preview_path.display()));
    if tokio::fs::write(&tmp_path, &webp).await.is_ok() {
        let _ = tokio::fs::rename(&tmp_path, &preview_path).await;
    }
    Some(preview_response(webp))
}

fn sniff_server_file_mime(bytes: &[u8]) -> &'static str {
    match image::guess_format(bytes) {
        Ok(image::ImageFormat::Png) => "image/png",
        Ok(image::ImageFormat::Jpeg) => "image/jpeg",
        Ok(image::ImageFormat::WebP) => "image/webp",
        Ok(image::ImageFormat::Gif) => "image/gif",
        _ => "application/octet-stream",
    }
}

/// The bytes of one attachment of the conversation `session`. Immutable once
/// written, so it is cached hard; the id is a uuid, so a stale cache entry can
/// never be the wrong file. A file is found in a conversation of the caller's:
/// another conversation's, another user's and an id that never was all answer 404.
pub async fn get_attachment(
    AuthUid(uid): AuthUid,
    Path((session, attachment_id)): Path<(String, String)>,
    Query(query): Query<AttachmentQuery>,
    State(state): State<Arc<ApiState>>,
    headers: axum::http::HeaderMap,
) -> axum::response::Response {
    serve_attachment(&state, uid, &session, &attachment_id, &query, &headers).await
}

/// A file of the conversation `session` of `owner_uid`: what its owner reads,
/// and what its share link's visitor reads (chat-share-link-2026-11-22.md).
pub(crate) async fn serve_attachment(
    state: &Arc<ApiState>,
    uid: u32,
    session: &str,
    attachment_id: &str,
    query: &AttachmentQuery,
    headers: &axum::http::HeaderMap,
) -> axum::response::Response {
    let attachment_id = attachment_id.to_string();
    let (session_id, attachment) = match state.ai_chat_store.get_attachment(&attachment_id, uid, session.trim()) {
        Ok(Some(found)) => found,
        Ok(None) => {
            if let Some(bytes) = crate::ai_chat::fetch_server_file(
                &state.chat_context(),
                uid,
                session.trim(),
                &attachment_id,
                16 * 1024 * 1024,
            )
            .await
            {
                let mime = sniff_server_file_mime(&bytes);
                let raw_bytes = if query.preview && should_transcode_preview(mime) {
                    match tokio::task::spawn_blocking(move || {
                        let webp = encode_preview_webp(&bytes);
                        (webp, bytes)
                    })
                    .await
                    {
                        Ok((Some(webp), _)) => return preview_response(webp),
                        Ok((None, orig)) => orig,
                        Err(_) => return AppError::not_found("Attachment not found").into_response(),
                    }
                } else {
                    bytes
                };
                return axum::response::Response::builder()
                    .status(StatusCode::OK)
                    .header("Content-Type", mime)
                    .header("Content-Disposition", "inline")
                    .header("X-Content-Type-Options", "nosniff")
                    .header("Content-Security-Policy", "sandbox")
                    .header("Cache-Control", "private, max-age=60")
                    .body(axum::body::Body::from(raw_bytes))
                    .unwrap_or_else(|_| AppError::internal("the response could not be built").into_response());
            }
            return AppError::not_found("Attachment not found").into_response();
        }
        Err(error) => return internal_error(error),
    };
    let (content_type, disposition) = attachment_headers(&attachment.mime, &attachment.name);
    for path in state
        .storage
        .ai_chat_attachment_paths(&session_id, &attachment.id)
    {
        if query.preview && should_transcode_preview(&attachment.mime) && path.exists() {
            if let Some(resp) = try_serve_preview(&path).await {
                return resp;
            }
        }
        let Ok(file) = tokio::fs::File::open(&path).await else {
            continue;
        };
        // A <video> seeks with Range requests; without them a recording in
        // the bubble plays only from the start.
        let base = axum::response::Response::builder()
            .header("Content-Type", &content_type)
            .header("Content-Disposition", &disposition)
            .header("X-Content-Type-Options", "nosniff")
            .header("Content-Security-Policy", "sandbox")
            .header("Cache-Control", "private, max-age=31536000, immutable");
        return crate::api::serve::serve_ranged(file, headers, false, base).await;
    }
    AppError::not_found("Attachment bytes are gone").into_response()
}

/// `GET /ai/chat/sessions/:session_id/attachments/:id/office`: what the viewer
/// hands Collabora to show a file of the conversation, read only
/// (chat-attachment-office-2026-11-30.md). The token lasts while the login
/// session it was asked for in does.
pub async fn attachment_office(
    AuthUid(uid): AuthUid,
    Path((session, attachment_id)): Path<(String, String)>,
    State(state): State<Arc<ApiState>>,
    login: Option<axum::Extension<crate::services::sessions::SessionBinding>>,
    no_auth: NoAuthExtension,
) -> axum::response::Response {
    let asked = crate::api::wopi::AskedAs { session: login.as_ref().map(|axum::Extension(binding)| binding), no_auth: no_auth.is_some() };
    crate::api::wopi::issue_chat_file_token(&state, uid, &session, &attachment_id, None, asked)
}

/// What the screen sends to save a file of a conversation in a folder.
#[derive(Debug, Deserialize)]
pub struct SaveAttachmentRequest {
    /// The folder's path, as the folder picker returns it.
    pub parent_path: String,
}

/// `POST /ai/chat/sessions/:session_id/attachments/:id/save`: a file of the conversation (the
/// user's attachment or one a tool made) copied into the folder the user
/// chose, under the first free name there. The conversation keeps its own.
pub async fn save_attachment(
    AuthUid(uid): AuthUid,
    Path((session, attachment_id)): Path<(String, String)>,
    State(state): State<Arc<ApiState>>,
    Json(request): Json<SaveAttachmentRequest>,
) -> impl IntoResponse {
    match crate::ai_chat::save_to_folder(&state.chat_context(), uid, session.trim(), &attachment_id, &request.parent_path).await {
        Ok(saved) => (StatusCode::OK, Json(saved)).into_response(),
        Err(refusal) => AppError::from(refusal).into_response(),
    }
}

/// `DELETE /ai/chat/sessions/:session_id/attachments/:id/camera-words`: the words
/// a shared camera frame left in a message (what the bubble shows) are deleted,
/// from the stored conversation and from what later turns send the model
/// (chat-camera-text-2026-10-30.md). Only the caller's own conversation and the
/// conversation the frame is in (another's is not found, as for the bytes:
/// chat-file-isolation-2026-11-20.md), and only between turns.
pub async fn delete_camera_words(
    AuthUid(uid): AuthUid,
    Path((session, attachment_id)): Path<(String, String)>,
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    use crate::stores::ai_chat_store::CameraWordsRemoval;
    match state.ai_chat_store.remove_camera_words(
        session.trim(),
        &attachment_id,
        uid,
        crate::ai_chat::CAMERA_FRAME_MIME,
        &crate::ai_chat::without_camera_block,
    ) {
        Ok(CameraWordsRemoval::Removed) => StatusCode::NO_CONTENT.into_response(),
        Ok(CameraWordsRemoval::NotFound) => AppError::not_found("Camera frame not found").into_response(),
        Ok(CameraWordsRemoval::TurnRunning) => AppError::coded(
            StatusCode::CONFLICT,
            ErrorCode::TurnInProgress,
            "This conversation is answering",
        )
        .into_response(),
        Err(error) => internal_error(error),
    }
}

/// `POST /ai/chat/uploads`: an audio / video file for the next message,
/// streamed to disk rather than carried in the chat request
/// (chat-media-input-2026-09-25.md 3-A).
pub async fn upload_media(
    AuthUid(uid): AuthUid,
    State(state): State<Arc<ApiState>>,
    multipart: axum::extract::Multipart,
) -> impl IntoResponse {
    match crate::ai_chat::receive_upload(state.chat_context(), uid, multipart).await {
        Ok(body) => (StatusCode::OK, Json(body)).into_response(),
        Err(refusal) => AppError::from(refusal).into_response(),
    }
}

/// `POST /ai/chat/transcribe`: one multipart `audio` (a few seconds of the
/// composer's microphone) in, its words out as server-sent events as AI-Router
/// hears them: `delta` `{text}` (a window of a long recording, or all of a short
/// one), then `done` `{text, language}`, or `error` `{message}` when it breaks off.
/// What is refused (the limits, the router's refusal) is a status before any event.
/// The recording is read up to a limit, cut to a WAV by ffmpeg, and kept nowhere
/// (chat-media-input-2026-10-24.md G1).
pub async fn transcribe_voice(
    AuthUid(uid): AuthUid,
    State(state): State<Arc<ApiState>>,
    mut multipart: axum::extract::Multipart,
) -> impl IntoResponse {
    let mut recording = None;
    loop {
        let field = match multipart.next_field().await {
            Ok(Some(field)) => field,
            Ok(None) => break,
            Err(error) => return AppError::bad_request(error.to_string()).into_response(),
        };
        if field.name() != Some("audio") {
            continue;
        }
        recording = match read_voice_field(field).await {
            Ok(bytes) => Some(bytes),
            Err(response) => return response,
        };
        break;
    }
    let Some(recording) = recording else {
        return AppError::bad_request("an `audio` part is required").into_response();
    };
    use crate::ai_chat::VoiceEvent;
    use axum::response::sse::{Event, Sse};
    use futures::StreamExt;
    match crate::ai_chat::transcribe_stream(&state.chat_context(), uid, recording).await {
        Ok(events) => {
            let stream = tokio_stream::wrappers::ReceiverStream::new(events).map(|event| {
                Ok::<Event, std::convert::Infallible>(match event {
                    Ok(VoiceEvent::Delta(text)) => Event::default().event("delta").data(serde_json::json!({"text": text}).to_string()),
                    Ok(VoiceEvent::Done(words)) => Event::default().event("done").data(serde_json::to_string(&words).unwrap_or_default()),
                    Err(message) => Event::default().event("error").data(serde_json::json!({"message": message}).to_string()),
                })
            });
            // A proxy in front is told not to hold the words back.
            let mut response = Sse::new(stream).into_response();
            response.headers_mut().insert("X-Accel-Buffering", axum::http::HeaderValue::from_static("no"));
            response
        }
        Err(refusal) => AppError::from(refusal).into_response(),
    }
}

/// The recording's bytes, read chunk by chunk and stopped at the limit.
async fn read_voice_field(mut field: axum::extract::multipart::Field<'_>) -> Result<Vec<u8>, axum::response::Response> {
    let mut bytes = Vec::new();
    loop {
        match field.chunk().await {
            Ok(Some(chunk)) => {
                if bytes.len() + chunk.len() > crate::ai_chat::MAX_VOICE_BYTES {
                    return Err(AppError::new(StatusCode::PAYLOAD_TOO_LARGE, "the recording is too large").into_response());
                }
                bytes.extend_from_slice(&chunk);
            }
            Ok(None) => return Ok(bytes),
            Err(error) => return Err(AppError::bad_request(error.to_string()).into_response()),
        }
    }
}

/// `GET /ai/chat/uploads/:id`: whether the transcription the upload started
/// is done, for the chip in the composer.
pub async fn upload_media_status(
    AuthUid(uid): AuthUid,
    Path(upload_id): Path<String>,
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    match crate::ai_chat::upload_status(&state.chat_context(), uid, &upload_id) {
        Some(body) => (StatusCode::OK, Json(body)).into_response(),
        None => AppError::not_found("Upload not found").into_response(),
    }
}

/// Everything a deleted conversation kept outside the database: its attachment
/// directory in every pool and the copies its files left in the chat engine's
/// store (their rows went with the conversation's). Files saved
/// into the user's folders are the user's own and are not touched.
pub(crate) async fn remove_conversation_files(state: &ApiState, session_id: &str) {
    remove_attachment_dirs(state, session_id).await;
    if let Some(engine) = state.chat_context().engine {
        engine.remove_orphan_files().await;
    }
}

/// Remove one session's attachment directory from every pool.
pub(crate) async fn remove_attachment_dirs(state: &ApiState, session_id: &str) {
    for dir in state.storage.ai_chat_attachment_dirs(session_id) {
        if let Err(error) = tokio::fs::remove_dir_all(&dir).await {
            if error.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(?dir, %error, "AI chat: removing attachment directory failed");
            }
        }
    }
}

/// Remove named attachments from every pool (a truncated turn's files),
/// with the transcript a recording keeps beside itself.
pub(crate) async fn remove_attachments(state: &ApiState, session_id: &str, ids: &[String]) {
    for id in ids {
        for path in state.storage.ai_chat_attachment_paths(session_id, id) {
            let mut sidecar = path.clone().into_os_string();
            sidecar.push(".transcript.json");
            let _ = tokio::fs::remove_file(std::path::PathBuf::from(sidecar)).await;
            if let Err(error) = tokio::fs::remove_file(&path).await {
                if error.kind() != std::io::ErrorKind::NotFound {
                    tracing::warn!(?path, %error, "AI chat: removing an attachment failed");
                }
            }
        }
    }
}

/// Keep a user's conversation list bounded, and sweep the sessions that were
/// opened and never used. Best-effort: a failure here must not fail the call
/// that triggered it.
fn prune_sessions(state: &Arc<ApiState>, uid: u32) {
    let store = state.ai_chat_store.clone();
    let state = state.clone();
    tokio::spawn(async move {
        let cutoff = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0)
            - crate::ai_chat::chat_empty_session_ttl_secs();
        // Several conversations go in one write: off the async threads.
        let swept = tokio::task::spawn_blocking(move || {
            (store.delete_empty_sessions(uid, cutoff), store.prune_sessions(uid, crate::ai_chat::chat_max_sessions_per_user()))
        })
        .await;
        let (emptied, pruned) = match swept {
            Ok(swept) => swept,
            Err(error) => {
                tracing::warn!(%error, "AI chat: the conversations were not swept");
                return;
            }
        };
        match emptied {
            Ok(ids) => {
                for id in ids {
                    remove_conversation_files(&state, &id).await;
                }
            }
            Err(error) => tracing::warn!(%error, "AI chat: sweeping empty sessions failed"),
        }
        match pruned {
            Ok(ids) if ids.is_empty() => {}
            Ok(ids) => {
                tracing::info!(uid, pruned = ids.len(), "AI chat: pruned the oldest conversations");
                for id in ids {
                    remove_conversation_files(&state, &id).await;
                }
            }
            Err(error) => tracing::warn!(%error, "AI chat: pruning conversations failed"),
        }
    });
}

/// How often the safety net looks for what a conversation left behind that no
/// delete removed (a turn that was still running wrote a file after its
/// conversation was deleted).
const ORPHAN_SWEEP_EVERY: std::time::Duration = std::time::Duration::from_secs(60 * 60);

/// The safety net, at start and then hourly: attachment directories whose session
/// no longer exists. (The engine's own files have theirs in its background sweep.)
pub async fn run_orphan_attachment_sweeper(state: Arc<ApiState>) {
    let mut every = tokio::time::interval(ORPHAN_SWEEP_EVERY);
    loop {
        every.tick().await;
        sweep_orphan_attachment_dirs(&state).await;
    }
}

/// Attachment directories whose session no longer exists.
///
/// The deletes unlink what they remove; this catches what none did (a turn that
/// wrote after its conversation was deleted, a crash between the row and the
/// bytes, a row deleted before the deletes did so).
async fn sweep_orphan_attachment_dirs(state: &ApiState) {
    for root in state.storage.area_dirs(crate::storage::PoolArea::ChatAttachments) {
        let Ok(mut entries) = tokio::fs::read_dir(&root).await else {
            continue;
        };
        while let Ok(Some(entry)) = entries.next_entry().await {
            let Some(session_id) = entry.file_name().to_str().map(str::to_string) else {
                continue;
            };
            match state.ai_chat_store.session_exists(&session_id) {
                Ok(true) => continue,
                Ok(false) => {
                    if let Err(error) = tokio::fs::remove_dir_all(entry.path()).await {
                        tracing::warn!(?error, "AI chat: removing an orphan attachment dir failed");
                    }
                }
                Err(error) => {
                    tracing::warn!(%error, "AI chat: orphan attachment sweep query failed");
                    return;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::test_support::test_state;
    use axum::response::IntoResponse;

    #[test]
    fn images_are_shown_inline_and_everything_else_is_a_download() {
        let (content_type, disposition) = attachment_headers("image/png", "a.png");
        assert_eq!(content_type, "image/png");
        assert_eq!(disposition, "inline");

        // An SVG is a document that can run script, so it is never inline.
        let (content_type, _) = attachment_headers("image/svg+xml", "a.svg");
        assert_eq!(content_type, "application/octet-stream");

        // The whole point: a stored .html must not be rendered on our origin.
        let (content_type, disposition) = attachment_headers("text/html", "note.html");
        assert_eq!(content_type, "application/octet-stream");
        assert!(disposition.starts_with("attachment; filename=\"note.html\""));
    }

    #[test]
    fn xml_and_odd_types_from_the_client_are_never_inline() {
        // The stored type is the client's; MIME types ignore case, and any
        // `+xml` subtype opens as an XML document that runs XHTML script.
        for mime in [
            "image/SVG+xml",
            "IMAGE/SVG+XML",
            "image/x+xml",
            "audio/x+xml",
            "video/x+xml",
            "image/png, text/html",
            "image/png/x",
            "image/x-unknown",
            "text/xml",
        ] {
            let (content_type, disposition) = attachment_headers(mime, "a.bin");
            assert_eq!(content_type, "application/octet-stream", "{mime}");
            assert!(disposition.starts_with("attachment;"), "{mime}");
        }
        // A real type in odd case is served as its normalized base type.
        let (content_type, disposition) = attachment_headers("Image/PNG; q=1", "a.png");
        assert_eq!(content_type, "image/png");
        assert_eq!(disposition, "inline");
        let (content_type, _) = attachment_headers("video/mp4", "a.mp4");
        assert_eq!(content_type, "video/mp4");
    }

    #[test]
    fn a_japanese_filename_survives_as_the_rfc_5987_form() {
        let (_, disposition) = attachment_headers("text/plain", "議事録.txt");
        // The ASCII fallback is unusable, so it degrades rather than lying.
        assert!(disposition.contains("filename=\"___.txt\""));
        assert!(disposition.contains("filename*=UTF-8''%E8%AD%B0%E4%BA%8B%E9%8C%B2.txt"));
    }

    #[tokio::test]
    async fn another_user_cannot_read_or_delete_a_conversation() {
        let state = test_state();
        let session = state
            .ai_chat_store
            .create_session(1000, Some("mine"), None)
            .unwrap();

        let response = crate::api::ai_chat_view::get_session(
            AuthUid(2000),
            Path(session.id.clone()),
            State(state.clone()),
            Query(Default::default()),
        )
        .await
        .into_response();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);

        let response = delete_session(
            AuthUid(2000),
            Path(session.id.clone()),
            State(state.clone()),
        )
        .await
        .into_response();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);

        // Still there for its owner.
        let response = crate::api::ai_chat_view::get_session(AuthUid(1000), Path(session.id), State(state), Query(Default::default()))
            .await
            .into_response();
        assert_eq!(response.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn truncating_someone_elses_conversation_is_a_404_not_a_500() {
        let state = test_state();
        let session = state
            .ai_chat_store
            .create_session(1000, None, None)
            .unwrap();
        let response = truncate_session(
            AuthUid(2000),
            Path(session.id),
            State(state),
            Json(TruncateRequest { from_seq: 1 }),
        )
        .await
        .into_response();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }
}

/// A file of a conversation is read through that conversation and its owner, and
/// by no other door (chat-file-isolation-2026-11-20.md D, E).
#[cfg(test)]
mod isolation_tests {
    use super::*;
    use crate::api::test_support::test_state_with_pool;
    use crate::stores::ai_chat_store::{MessageRole, MessageStatus};

    const ALICE: u32 = 2000;
    const BOB: u32 = 2001;
    const PNG: &[u8] = b"\x89PNG\r\n\x1a\nA";

    /// Alice's conversation `A` holding a picture (a row of ours, its bytes in the
    /// pool) and a file in the engine's store; her other conversation `B`; and the
    /// ids of the two files.
    async fn alice() -> (Arc<ApiState>, std::path::PathBuf, String, String, String, String) {
        let (state, pool) = test_state_with_pool();
        let store = &state.ai_chat_store;
        let (a, b) = (store.create_session(ALICE, None, None).unwrap().id, store.create_session(ALICE, None, None).unwrap().id);
        let (message, _) = store.append_message(&a, ALICE, MessageRole::User, "見て", None, MessageStatus::Complete, false).unwrap();
        let row = store.add_attachment(&message, 0, "image", "a.png", "image/png", PNG.len() as i64, false, None).unwrap();
        for path in state.storage.ai_chat_attachment_paths(&a, &row) {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, PNG).unwrap();
        }
        let engine = state.chat_context().engine.clone().expect("the test chat has an engine");
        let held = engine.line(ALICE, &a).upload_file("e.png", PNG).await.unwrap().id;
        (state, pool, a, b, row, held)
    }

    async fn status(state: &Arc<ApiState>, uid: u32, id: &str, session: &str) -> StatusCode {
        get_attachment(AuthUid(uid), Path((session.to_string(), id.to_string())), Query(AttachmentQuery { preview: false }), State(state.clone()), HeaderMap::new())
            .await
            .into_response()
            .status()
    }

    /// Alice's file, asked for through her other conversation, through none, and
    /// through a conversation that is not hers, is not found: the same answer an id
    /// that never was gets, for a row of ours and for a file of the engine's. Through
    /// its own conversation it is read, and so is it saved into a folder.
    #[tokio::test]
    async fn a_file_is_not_read_through_another_conversation_of_the_same_user() {
        let (state, pool, a, b, row, held) = alice().await;
        for id in [&row, &held] {
            assert_eq!(status(&state, ALICE, id, &a).await, StatusCode::OK, "its own conversation reads it: {id}");
            assert_eq!(status(&state, ALICE, id, &b).await, StatusCode::NOT_FOUND, "her other conversation: {id}");
            assert_eq!(status(&state, ALICE, id, "").await, StatusCode::NOT_FOUND, "no conversation: {id}");
            assert_eq!(status(&state, ALICE, id, "no-such-session").await, StatusCode::NOT_FOUND, "{id}");
        }
        assert_eq!(status(&state, ALICE, "no-such-file", &a).await, StatusCode::NOT_FOUND);
        let chat = state.chat_context();
        assert!(matches!(crate::ai_chat::save_to_folder(&chat, ALICE, &b, &row, "/").await, Err(crate::ai_chat::SaveRefusal::NotFound(_))), "saved through another conversation");
        assert!(matches!(crate::ai_chat::save_to_folder(&chat, ALICE, "", &row, "/").await, Err(crate::ai_chat::SaveRefusal::NotFound(_))), "saved through none");
        let _ = std::fs::remove_dir_all(pool);
    }

    /// Where the bytes of the engine's file lie, for taking a tool's file into the
    /// conversation without reading it into memory: found in its own conversation
    /// alone, and as long as it is (chat-large-tool-files-2026-11-25.md).
    #[tokio::test]
    async fn the_engine_tells_where_a_file_of_the_conversation_lies() {
        let (state, pool, a, b, _row, held) = alice().await;
        let engine = state.chat_context().engine.clone().unwrap();
        let (record, path) = engine.line(ALICE, &a).file_path(&held).await.unwrap();
        assert_eq!((std::fs::read(&path).unwrap(), record.bytes), (PNG.to_vec(), PNG.len() as u64));
        assert!(engine.line(ALICE, &b).file_path(&held).await.is_err(), "her other conversation");
        assert!(engine.line(BOB, &a).file_path(&held).await.is_err(), "another user");
        let _ = std::fs::remove_dir_all(pool);
    }

    /// A web search's thumbnail is filed in the engine's store under an id of its
    /// own (a uuid, not `file_*`) while the turn runs: its conversation reads it as
    /// the WebP it is; her other conversation and another user do not
    /// (chat-search-thumbnails-2026-11-25.md).
    #[tokio::test]
    async fn a_search_thumbnail_of_the_engine_is_read_through_its_conversation() {
        let (state, pool, a, b, _row, _held) = alice().await;
        let engine = state.chat_context().engine.clone().unwrap();
        let caller = engine.caller(ALICE);
        let holder = crate::ai_chat::turns::files::Holder::of(&caller, Some(&caller.end_user.clone()), crate::ai_chat::turns::files::Conversation::named(&a)).unwrap();
        let thumb = uuid::Uuid::new_v4().to_string();
        let name = format!("{}1.webp", ai_harness::SEARCH_THUMBNAIL_PREFIX);
        let webp = b"RIFF\x1a\0\0\0WEBPVP8L\x0d\0\0\0\x2f\0\0\0\x10\x07\x10\x11\x11\x88\x88\xfe\x07\0";
        engine.files.put(&holder, Some(&thumb), webp, &name, "image/webp", crate::ai_chat::turns::files::Kind::Image).await.unwrap();
        let response = get_attachment(AuthUid(ALICE), Path((a.clone(), thumb.clone())), Query(AttachmentQuery { preview: false }), State(state.clone()), HeaderMap::new())
            .await
            .into_response();
        assert_eq!(response.status(), StatusCode::OK, "its conversation draws it");
        assert_eq!(response.headers().get("content-type").unwrap(), "image/webp");
        assert_eq!(status(&state, ALICE, &thumb, &b).await, StatusCode::NOT_FOUND, "her other conversation does not");
        assert_eq!(status(&state, BOB, &thumb, &a).await, StatusCode::NOT_FOUND, "nor another user");
        let _ = std::fs::remove_dir_all(pool);
    }

    /// A script-carrying file stored under a type the client chose comes back as a
    /// sandboxed download, through the door the public share also uses
    /// (`serve_attachment`), and so does a picture of a tool's server
    /// (github-issues-2-13-2026-11-24.md A1).
    #[tokio::test]
    async fn a_stored_svg_is_a_sandboxed_download_whatever_its_case() {
        let (state, pool, a, _b, row, held) = alice().await;
        let store = &state.ai_chat_store;
        let (message, _) = store.append_message(&a, ALICE, MessageRole::User, "svg", None, MessageStatus::Complete, false).unwrap();
        let svg = b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>";
        let evil = store.add_attachment(&message, 0, "image", "x.svg", "image/SVG+xml", svg.len() as i64, false, None).unwrap();
        for path in state.storage.ai_chat_attachment_paths(&a, &evil) {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, svg).unwrap();
        }
        let query = AttachmentQuery { preview: false };
        let answer = serve_attachment(&state, ALICE, &a, &evil, &query, &HeaderMap::new()).await;
        assert_eq!(answer.status(), StatusCode::OK);
        let header = |name: &str| answer.headers().get(name).and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
        assert_eq!(header("content-type"), "application/octet-stream");
        assert!(header("content-disposition").starts_with("attachment;"));
        assert_eq!(header("content-security-policy"), "sandbox");
        for id in [&row, &held] {
            let answer = serve_attachment(&state, ALICE, &a, id, &query, &HeaderMap::new()).await;
            assert_eq!(answer.status(), StatusCode::OK, "{id}");
            let csp = answer.headers().get("content-security-policy").and_then(|v| v.to_str().ok());
            assert_eq!(csp, Some("sandbox"), "{id}");
        }
        let _ = std::fs::remove_dir_all(pool);
    }

    /// Another user, naming Alice's conversation and her file, finds nothing of it,
    /// whichever store it is in.
    #[tokio::test]
    async fn a_file_is_not_read_by_another_user() {
        let (state, pool, a, _b, row, held) = alice().await;
        let theirs = state.ai_chat_store.create_session(BOB, None, None).unwrap().id;
        for id in [&row, &held] {
            assert_eq!(status(&state, BOB, id, &a).await, StatusCode::NOT_FOUND, "Alice's conversation, Bob asking: {id}");
            assert_eq!(status(&state, BOB, id, &theirs).await, StatusCode::NOT_FOUND, "Bob's own conversation: {id}");
        }
        let chat = state.chat_context();
        assert!(matches!(crate::ai_chat::save_to_folder(&chat, BOB, &a, &row, "/").await, Err(crate::ai_chat::SaveRefusal::NotFound(_))));
        let _ = std::fs::remove_dir_all(pool);
    }

    /// The engine's file `id` of `uid` (any conversation), and whether its bytes
    /// are on the disk.
    fn engine_has(state: &Arc<ApiState>, uid: u32, id: &str) -> bool {
        let engine = state.chat_context().engine.clone().unwrap();
        match engine.files.get_now(uid, id) {
            Some(record) => {
                assert!(engine.files.path_of(&record).exists(), "a row's bytes are on the disk: {id}");
                true
            }
            None => false,
        }
    }

    fn attachment_exists(state: &Arc<ApiState>, session: &str, row: &str) -> bool {
        state.storage.ai_chat_attachment_paths(session, row).iter().any(|path| path.exists())
    }

    /// Deleting a conversation removes its attachment bytes and its engine files
    /// (rows and copies); a copy the same user's other conversation holds too stays
    /// for it; her other conversation's own files and another user's, same content
    /// or not, stay.
    #[tokio::test]
    async fn deleting_a_conversation_removes_its_files_and_only_its_own() {
        let (state, pool, a, b, row, held) = alice().await;
        let engine = state.chat_context().engine.clone().unwrap();
        // The same content in B (one shared copy), different content in B, and Bob's with Alice's content.
        let shared = engine.line(ALICE, &b).upload_file("e.png", PNG).await.unwrap().id;
        let own_b = engine.line(ALICE, &b).upload_file("b.txt", b"only in b").await.unwrap().id;
        let bobs_conversation = state.ai_chat_store.create_session(BOB, None, None).unwrap().id;
        let bobs = engine.line(BOB, &bobs_conversation).upload_file("e.png", PNG).await.unwrap().id;
        // B's own attachment.
        let (message, _) = state.ai_chat_store.append_message(&b, ALICE, MessageRole::User, "b", None, MessageStatus::Complete, false).unwrap();
        let b_row = state.ai_chat_store.add_attachment(&message, 0, "image", "b.png", "image/png", PNG.len() as i64, false, None).unwrap();
        for path in state.storage.ai_chat_attachment_paths(&b, &b_row) {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, PNG).unwrap();
        }
        let shared_path = engine.files.path_of(&engine.files.get_now(ALICE, &shared).unwrap());

        let response = delete_session(AuthUid(ALICE), Path(a.clone()), State(state.clone())).await.into_response();
        assert_eq!(response.status(), StatusCode::NO_CONTENT);

        assert!(!attachment_exists(&state, &a, &row), "its attachment bytes");
        assert!(!engine_has(&state, ALICE, &held), "its engine file");
        assert!(engine_has(&state, ALICE, &shared), "the copy B also holds stays for B, through B's own row");
        assert!(shared_path.exists());
        assert!(engine_has(&state, ALICE, &own_b), "B's own file");
        assert!(attachment_exists(&state, &b, &b_row), "B's attachment");
        assert!(engine_has(&state, BOB, &bobs), "another user's, the same content");

        // B going too: the shared copy is the last holder's, and goes with it.
        assert_eq!(delete_session(AuthUid(ALICE), Path(b.clone()), State(state.clone())).await.into_response().status(), StatusCode::NO_CONTENT);
        assert!(!engine_has(&state, ALICE, &shared) && !engine_has(&state, ALICE, &own_b));
        assert!(!shared_path.exists(), "the copy no row holds is gone");
        assert!(!attachment_exists(&state, &b, &b_row));
        assert!(engine_has(&state, BOB, &bobs), "Bob's file is Bob's");
        let _ = std::fs::remove_dir_all(pool);
    }

    /// The automatic deletions (an empty conversation that ran out, the oldest past
    /// the limit) name what they deleted, and the same unlinking follows.
    #[tokio::test]
    async fn the_automatic_deletions_remove_the_files_too() {
        let (state, pool, a, b, row, held) = alice().await;
        let engine = state.chat_context().engine.clone().unwrap();
        let store = &state.ai_chat_store;
        // B has no message: an empty conversation, with a file in it.
        let in_b = engine.line(ALICE, &b).upload_file("b.txt", b"in b").await.unwrap().id;
        let empty = store.delete_empty_sessions(ALICE, crate::common::util::unix_now_secs_i64() + 60).unwrap();
        assert_eq!(empty, vec![b.clone()]);
        for id in &empty {
            remove_conversation_files(&state, id).await;
        }
        assert!(!engine_has(&state, ALICE, &in_b), "the empty conversation's file");
        assert!(engine_has(&state, ALICE, &held) && attachment_exists(&state, &a, &row), "the used one's");

        // A second conversation pushes A past a limit of 1.
        let c = store.create_session(ALICE, None, None).unwrap().id;
        store.append_message(&c, ALICE, MessageRole::User, "c", None, MessageStatus::Complete, false).unwrap();
        let in_c = engine.line(ALICE, &c).upload_file("c.txt", b"in c").await.unwrap().id;
        let pruned = store.prune_sessions(ALICE, 1).unwrap();
        assert_eq!(pruned.len(), 1);
        for id in &pruned {
            remove_conversation_files(&state, id).await;
        }
        let (gone, kept, kept_file) = if pruned[0] == a { (&held, &in_c, &c) } else { (&in_c, &held, &a) };
        assert!(!engine_has(&state, ALICE, gone) && engine_has(&state, ALICE, kept), "only the pruned one's file went ({kept_file} kept)");
        let _ = std::fs::remove_dir_all(pool);
    }

    /// What a conversation that is gone left is swept: the copies of the engine's
    /// files, whose rows went with it, and the attachment directories; never those of
    /// a conversation that is, nor a call's with no conversation. A turn of a deleted
    /// conversation that still writes keeps nothing in the engine's store.
    #[tokio::test]
    async fn the_sweep_removes_what_a_gone_conversation_left_and_nothing_else() {
        let (state, pool, a, b, row, held) = alice().await;
        let engine = state.chat_context().engine.clone().unwrap();
        // B's row goes with nothing done after it (a crash before the bytes were removed).
        let left = engine.line(ALICE, &b).upload_file("left.txt", b"left").await.unwrap().id;
        let left_path = engine.files.path_of(&engine.files.get_now(ALICE, &left).unwrap());
        assert!(state.ai_chat_store.delete_session(&b, ALICE).unwrap());
        // A turn of it that is still running writes.
        let late = engine.line(ALICE, &b).upload_file("late.txt", b"late").await.unwrap_err();
        assert_eq!(late.code(), Some("conversation_gone"));
        let loose = engine.line(ALICE, "").upload_file("loose.txt", b"no conversation").await.unwrap().id;
        let ghost = state.storage.ai_chat_attachment_dirs("deleted-session");
        for dir in &ghost {
            std::fs::create_dir_all(dir).unwrap();
            std::fs::write(dir.join("x"), b"x").unwrap();
        }

        assert!(!engine_has(&state, ALICE, &left), "the row went with its conversation");
        // The engine's own sweep may have been first (it runs beside the test).
        engine.files.sweep_orphans().await;
        sweep_orphan_attachment_dirs(&state).await;

        assert!(!left_path.exists(), "the orphan's copy");
        assert_eq!(engine.files.copies(), 2, "A's file and the loose one: nothing of the late one");
        assert!(ghost.iter().all(|dir| !dir.exists()), "the orphan's directory");
        assert!(engine_has(&state, ALICE, &loose), "a call that named no conversation is not a session's");
        assert!(engine_has(&state, ALICE, &held) && attachment_exists(&state, &a, &row), "a conversation that exists");
        let _ = std::fs::remove_dir_all(pool);
    }

    #[test]
    fn the_preview_flag_is_read_as_the_screen_writes_it() {
        let read = |query: &str| axum::extract::Query::<AttachmentQuery>::try_from_uri(&format!("http://x/a?{query}").parse().unwrap()).map(|q| q.0.preview).ok();
        assert_eq!(read("preview=1"), Some(true));
        assert_eq!(read("preview=true"), Some(true));
        assert_eq!(read("preview=0"), Some(false));
        assert_eq!(read(""), Some(false));
        assert_eq!(read("preview=maybe"), None);
    }

}

/// chat-files-view-2026-12-15.md: the list of the caller's conversation files, page by page.
#[cfg(test)]
mod file_list_tests {
    use super::*;
    use crate::api::test_support::test_state_with_pool;
    use crate::stores::ai_chat_store::{MessageRole, MessageStatus};

    async fn listed(state: &Arc<ApiState>, uid: u32, origin: Option<&str>, before: Option<String>, limit: i64) -> (StatusCode, serde_json::Value) {
        let query = FileListQuery { origin: origin.map(str::to_string), before, limit: Some(limit) };
        let response = list_files(AuthUid(uid), State(state.clone()), Query(query)).await.into_response();
        let status = response.status();
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&body).unwrap_or(serde_json::Value::Null))
    }

    #[tokio::test]
    async fn the_callers_files_come_page_by_page_with_their_conversation() {
        let (state, _pool) = test_state_with_pool();
        let store = &state.ai_chat_store;
        let session = store.create_session(2000, None, None).unwrap().id;
        let (message, _) = store.append_message(&session, 2000, MessageRole::User, "見て", None, MessageStatus::Complete, false).unwrap();
        for position in 0..3 {
            store.add_attachment(&message, position, "image", &format!("{position}.png"), "image/png", 3, false, None).unwrap();
        }
        let (status, first) = listed(&state, 2000, None, None, 2).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(first["files"].as_array().unwrap().len(), 2);
        assert_eq!(first["files"][0]["session_id"], session.as_str());
        assert_eq!(first["files"][0]["origin"], "uploaded");
        let next = first["next"].as_str().expect("a next page").to_string();
        let (_, second) = listed(&state, 2000, None, Some(next), 2).await;
        assert_eq!(second["files"].as_array().unwrap().len(), 1);
        assert!(second["next"].is_null());
        let seen: std::collections::HashSet<_> = first["files"].as_array().unwrap().iter().chain(second["files"].as_array().unwrap())
            .map(|file| file["id"].as_str().unwrap().to_string()).collect();
        assert_eq!(seen.len(), 3, "every file once");

        let (_, generated) = listed(&state, 2000, Some("generated"), None, 10).await;
        assert_eq!(generated["files"], serde_json::json!([]));
        let (_, other) = listed(&state, 2001, None, None, 10).await;
        assert_eq!(other["files"], serde_json::json!([]), "another user's are not listed");
        let (status, _) = listed(&state, 2000, None, Some("yesterday".to_string()), 10).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }
}
