use crate::api::error::AppError;
use crate::fsops::staging::{Cap, Staged};
use crate::services::access::{check_visible, check_writable};
use crate::api::ApiState;
use axum::body::Body;
use axum::{
    extract::Json as AxumJson,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    Json,
};
use jsonwebtoken::{decode, encode, Algorithm, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

/// WOPI file identifiers for public shares: `share_<share token>` for a file
/// share, `share_<share token>_<file uuid>` for a file inside a folder share.
const SHARE_IDENTIFIER_PREFIX: &str = "share_";

/// The share token and, for a file inside a folder share, the file's uuid
/// (PA-81). Tokens are hex (`Uuid::simple`), so the first `_` ends the token.
fn parse_share_identifier(identifier: &str) -> Option<(&str, Option<&str>)> {
    let rest = identifier.strip_prefix(SHARE_IDENTIFIER_PREFIX)?;
    Some(match rest.split_once('_') {
        Some((token, file_uuid)) => (token, Some(file_uuid)),
        None => (rest, None),
    })
}

/// WOPI file identifiers for a file of a conversation (an attachment, or a
/// file a tool made): `chat_<attachment id>`. Which conversation, whose, and
/// through which share link are the token's (`ChatFileClaim`), read only
/// (chat-attachment-office-2026-11-30.md).
const CHAT_IDENTIFIER_PREFIX: &str = "chat_";

/// WOPI file identifiers for a document the chat's spreadsheet tools opened
/// that is no file of the tree: `ai_<uuid>` (`services::office_documents`).
use crate::services::office_documents::OWN_DOCUMENT_PREFIX;

#[derive(Deserialize)]
pub struct ShareWopiTokenQuery {
    /// The file inside a folder share to open. Without it the token is for
    /// the share itself (a file share).
    pub uuid: Option<String>,
}
/// `sub` claim used in tokens issued for shares (which have no host uid).
const SHARE_TOKEN_SUBJECT: &str = "share";
/// `OwnerId` as a share's visitor is told it: the one who shared the file is
/// not theirs to know by uid.
const SHARE_OWNER_ID: &str = "owner";
const DEFAULT_WOPI_TOKEN_TTL_SECS: usize = 8 * 60 * 60;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "PascalCase")]
pub struct CheckFileInfoResponse {
    pub base_file_name: String,
    pub owner_id: String,
    pub size: u64,
    pub user_id: String,
    pub version: String,
    pub user_can_write: bool,
    pub read_only: bool,
    pub supports_update: bool,
    pub supports_locks: bool,
    pub user_can_not_write_relative: bool,
    pub user_friendly_name: String,
    /// What PutFile compares X-COOL-WOPI-Timestamp against (PA-80).
    pub last_modified_time: String,
}

/// An inode's mtime as WOPI's `LastModifiedTime` (ISO 8601, UTC, ms).
fn wopi_timestamp(mtime: std::time::SystemTime) -> String {
    chrono::DateTime::<chrono::Utc>::from(mtime)
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string()
}

/// The `LastModifiedTime` Collabora last saw, if it sent one. Collabora
/// leaves it out when the user chose to overwrite a conflicting change.
fn wopi_timestamp_header(headers: &axum::http::HeaderMap) -> Option<&str> {
    ["X-COOL-WOPI-Timestamp", "X-LOOL-WOPI-Timestamp"]
        .iter()
        .find_map(|name| headers.get(*name))
        .and_then(|value| value.to_str().ok())
}

/// Whether a PutFile made against `seen` would overwrite a newer version.
fn wopi_conflicts(seen: Option<&str>, current: std::time::SystemTime) -> bool {
    let Some(seen) = seen else { return false };
    let seen = chrono::DateTime::parse_from_rfc3339(seen).map(|t| t.timestamp_millis());
    let current = chrono::DateTime::<chrono::Utc>::from(current).timestamp_millis();
    seen.ok() != Some(current)
}

#[derive(Deserialize)]
pub struct WopiQuery {
    pub access_token: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
struct WopiClaims {
    sub: String,
    uuid: String,
    exp: usize,
    /// The hash of the login session the token was asked for in. The token is
    /// good only while that session is: it outlived a logout by up to its
    /// whole lifetime (security-review-2026-10-07.md SC-27). Absent for a
    /// share's token and for one asked for without a session (`no_auth`, or
    /// the chat's tools' own view, `ai`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sid: Option<String>,
    /// Asked for as the operator of the no-auth mode, with no sign-in behind
    /// it: good only while authentication is off, as the streams opened
    /// without one are (SE-30, project-review-fixes-2026-12-26.md).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    no_auth: bool,
    /// For a file of a conversation (`chat_<id>`): the conversation, and the
    /// share link it was opened through. `sub` is the conversation's owner.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    chat: Option<ChatFileClaim>,
    /// A view the chat's spreadsheet tools opened for `sub` (`OfficeViews`):
    /// the office server names it as the AI's beside the user's own pages.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    ai: bool,
}

/// The conversation a `chat_<id>` token reads a file of.
#[derive(Serialize, Deserialize, Clone)]
struct ChatFileClaim {
    session: String,
    /// The chat share's token, when a visitor of the link opened it: the file
    /// is read only while the link still opens that conversation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    share: Option<String>,
}

/// What the viewer hands Collabora for a file of a conversation: the WOPI
/// identifier and the token for it.
#[derive(Serialize)]
pub struct ChatFileTokenResponse {
    pub identifier: String,
    pub access_token: String,
    pub expires_at: usize,
}

#[derive(Serialize)]
pub struct WopiTokenResponse {
    pub access_token: String,
    pub expires_at: usize,
}

fn log_wopi(level: &str, message: String) {
    match level.to_ascii_uppercase().as_str() {
        "ERROR" => tracing::error!(source = "WOPI", "{message}"),
        "WARN" | "WARNING" => tracing::warn!(source = "WOPI", "{message}"),
        "DEBUG" => tracing::debug!(source = "WOPI", "{message}"),
        _ => tracing::info!(source = "WOPI", "{message}"),
    }
}

/// Fixed internal URL Collabora uses to reach the WOPI endpoints, e.g.
/// `http://host.docker.internal:28080`. When set, WOPISrc no longer depends
/// on the public host name the app happens to be served under.
fn wopi_callback_base() -> Option<String> {
    crate::common::deployment::wopi_callback_url()
}

/// Lifetime of an access token. Collabora keeps using the token it was opened
/// with for the whole editing session (every PutFile carries it), so this has
/// to cover a long working session; 8 hours by default,
/// `FS_WOPI_TOKEN_TTL_SECONDS` to tune.
fn wopi_token_ttl_secs() -> usize {
    crate::common::env::env_optional_usize("FS_WOPI_TOKEN_TTL_SECONDS")
        .filter(|v| *v >= 60)
        .unwrap_or(DEFAULT_WOPI_TOKEN_TTL_SECS)
}

/// Public endpoint: returns the WOPISrc the frontend should hand to
/// Collabora for the given file identifier (a file UUID or `share_<token>`),
/// or null when no internal callback URL is configured (the frontend then
/// falls back to its own origin). The identifier is only ever used to build
/// a URL string; access control happens on the WOPI endpoints themselves.
pub async fn get_wopi_src(Path(identifier): Path<String>) -> impl IntoResponse {
    let valid = !identifier.is_empty()
        && identifier
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'));
    if !valid {
        return AppError::bad_request("Invalid file identifier").into_response();
    }
    let wopi_src =
        wopi_callback_base().map(|base| format!("{}/api/wopi/files/{}", base, identifier));
    Json(serde_json::json!({ "wopi_src": wopi_src })).into_response()
}

fn unix_timestamp_secs() -> usize {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as usize
}

/// What let the one asking for a token in, which the token is held to.
#[derive(Clone, Copy, Default)]
pub(crate) struct AskedAs<'a> {
    /// Their login session.
    pub session: Option<&'a crate::services::sessions::SessionBinding>,
    /// No sign-in: the operator, while authentication is off.
    pub no_auth: bool,
}

fn issue_token(
    state: &ApiState,
    subject: String,
    identifier: String,
    asked: AskedAs<'_>,
    chat: Option<ChatFileClaim>,
) -> Result<WopiTokenResponse, String> {
    let expires_at = unix_timestamp_secs() + wopi_token_ttl_secs();
    let claims = WopiClaims {
        sub: subject,
        uuid: identifier,
        exp: expires_at,
        sid: asked.session.map(|binding| binding.id_hash.clone()),
        no_auth: asked.no_auth,
        chat,
        ai: false,
    };
    Ok(WopiTokenResponse {
        access_token: sign_claims(state, &claims)?,
        expires_at,
    })
}

fn sign_claims(state: &ApiState, claims: &WopiClaims) -> Result<String, String> {
    // jsonwebtoken 12 refuses an empty secret: the server's own
    // secret, so a refusal is the server's to report, never a token.
    let key = EncodingKey::from_secret(state.wopi_token_secret.as_bytes()).map_err(|e| e.to_string())?;
    encode(&Header::new(Algorithm::HS256), claims, &key).map_err(|e| e.to_string())
}

/// The views of Office documents the chat's spreadsheet tools open
/// (`ai_chat::OfficeDocuments`, claude-sheet-collabora-2026-12-04.md A-2): a
/// token of the user's that never leaves the server (no login session: a
/// schedule's run has none), the document's WOPISrc as the office server
/// reaches it, and the office server's socket on its own address.
pub(crate) struct OfficeViews(std::sync::Weak<ApiState>);

impl OfficeViews {
    pub(crate) fn new(state: &Arc<ApiState>) -> Self {
        OfficeViews(Arc::downgrade(state))
    }
}

impl crate::ai_chat::OfficeDocuments for OfficeViews {
    fn open_view(&self, uid: u32, of: crate::ai_chat::ViewOf, lang: &str) -> futures::future::BoxFuture<'static, Result<crate::services::office_socket::OfficeView, crate::services::office_socket::OfficeError>> {
        use crate::services::office_socket::{OfficeError, OfficeView};
        let state = self.0.upgrade();
        // A file of the tree by its uuid, or a document of the chat's own by its `ai_<uuid>`.
        let identifier = match of {
            crate::ai_chat::ViewOf::File(file_uuid) => file_uuid,
            crate::ai_chat::ViewOf::Own(id) => id,
        };
        let lang = lang.to_string();
        Box::pin(async move {
            let state = state.ok_or_else(|| OfficeError::Unreachable("the server is stopping".to_string()))?;
            let base = wopi_callback_base().ok_or_else(|| OfficeError::Unreachable("no WOPI callback URL is set (FS_WOPI_CALLBACK_URL)".to_string()))?;
            let wopi_src = format!("{base}/api/wopi/files/{identifier}");
            let claims = WopiClaims {
                sub: uid.to_string(),
                uuid: identifier,
                exp: unix_timestamp_secs() + wopi_token_ttl_secs(),
                sid: None,
                no_auth: false,
                chat: None,
                ai: true,
            };
            let token = sign_claims(&state, &claims).map_err(OfficeError::Unreachable)?;
            let encode = |text: &str| url::form_urlencoded::byte_serialize(text.as_bytes()).collect::<String>();
            let mut failure = OfficeError::Unreachable("no office server address".to_string());
            // The office server's own address, its scheme as configured first (`collabora::upstream_candidates`).
            for base in crate::api::collabora::collabora_upstream_candidates() {
                let Some(socket_base) = base.strip_prefix("http://").map(|rest| format!("ws://{rest}")).or_else(|| base.strip_prefix("https://").map(|rest| format!("wss://{rest}"))) else {
                    continue;
                };
                let url = format!("{socket_base}/cool/ws?WOPISrc={}&access_token={}&access_token_ttl=0&no_auth_header=&compat=", encode(&wopi_src), encode(&token));
                match OfficeView::open(&url, &wopi_src, &lang).await {
                    Ok(view) => return Ok(view),
                    Err(OfficeError::Unreachable(why)) => failure = OfficeError::Unreachable(why),
                    Err(other) => return Err(other),
                }
            }
            Err(failure)
        })
    }
}

/// A document of the chat's own (`ai_<uuid>`, `services::office_documents`)
/// and the user its view is for: the token must be one the server signed for
/// its own view of it (`ai`, no conversation's claim, no login session) and
/// name the user the document was opened for. A document let go is not there.
fn resolve_own_document(
    state: &ApiState,
    identifier: &str,
    access_token: Option<&str>,
) -> Result<(u32, Arc<crate::services::office_documents::OwnDocument>), AppError> {
    let claims = decode_wopi_claims(state, access_token, identifier)?;
    if !claims.ai || claims.chat.is_some() || claims.sid.is_some() {
        return Err(AppError::new(StatusCode::UNAUTHORIZED, "Invalid WOPI token"));
    }
    let uid = claims.sub.parse::<u32>().map_err(|_| AppError::new(StatusCode::UNAUTHORIZED, "Invalid WOPI token subject"))?;
    match state.chat.office_documents.get(identifier) {
        Some(document) if document.owner == uid => Ok((uid, document)),
        _ => Err(AppError::not_found("File not found")),
    }
}

/// CheckFileInfo of a document of the chat's own: writable when it is a
/// working copy, its version the saves it has taken.
async fn own_file_info(state: &Arc<ApiState>, identifier: &str, access_token: Option<&str>) -> axum::response::Response {
    let (uid, document) = match resolve_own_document(state, identifier, access_token) {
        Ok(found) => found,
        Err(error) => {
            log_wopi("WARN", format!("CheckFileInfo rejected for {identifier}: {error}"));
            return error.into_response();
        }
    };
    let meta = match tokio::fs::metadata(document.path()).await {
        Ok(meta) => meta,
        Err(error) => return AppError::internal(error.to_string()).into_response(),
    };
    let writable = document.writable();
    let name = users::get_user_by_uid(uid).map(|u| u.name().to_string_lossy().into_owned()).unwrap_or_else(|| format!("User {uid}"));
    let response = CheckFileInfoResponse {
        base_file_name: document.name.clone(),
        owner_id: uid.to_string(),
        size: meta.len(),
        user_id: uid.to_string(),
        version: document.saves().to_string(),
        user_can_write: writable,
        read_only: !writable,
        supports_update: writable,
        supports_locks: false,
        user_can_not_write_relative: true,
        user_friendly_name: format!("AI ({name})"),
        last_modified_time: wopi_timestamp(meta.modified().unwrap_or(std::time::UNIX_EPOCH)),
    };
    (StatusCode::OK, Json(response)).into_response()
}

/// GetFile of a document of the chat's own.
async fn own_file_contents(state: &Arc<ApiState>, identifier: &str, access_token: Option<&str>) -> axum::response::Response {
    let (_, document) = match resolve_own_document(state, identifier, access_token) {
        Ok(found) => found,
        Err(error) => return error.into_response(),
    };
    match tokio::fs::File::open(document.path()).await {
        Ok(file) => (StatusCode::OK, [("Content-Type", "application/octet-stream")], Body::from_stream(crate::services::zip::file_chunks(file, None))).into_response(),
        Err(error) => AppError::internal(error.to_string()).into_response(),
    }
}

/// PutFile of a document of the chat's own: into its working copy, never into
/// the file it was copied from. A document that is only read takes none. The
/// only editor is the tool's own view, so there is no other save to conflict with.
async fn own_put_file(state: &Arc<ApiState>, identifier: &str, access_token: Option<&str>, request: axum::extract::Request) -> axum::response::Response {
    let (_, document) = match resolve_own_document(state, identifier, access_token) {
        Ok(found) => found,
        Err(error) => return error.into_response(),
    };
    if !document.writable() {
        return AppError::forbidden("This document is read-only").into_response();
    }
    let limit = crate::api::BODY_LIMIT_FILE as u64;
    let declared = request
        .headers()
        .get(axum::http::header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok());
    if declared.is_some_and(|length| length > limit) {
        return AppError::new(StatusCode::PAYLOAD_TOO_LARGE, "Request body is too large").into_response();
    }
    let staged = match Staged::receive(request.into_body().into_data_stream(), Cap::at_most(limit)).await {
        Ok(staged) => staged,
        Err(error) => return AppError::from(error).into_response(),
    };
    if document.replace(staged).is_err() {
        return AppError::forbidden("This document is read-only").into_response();
    }
    let modified = tokio::fs::metadata(document.path()).await.and_then(|meta| meta.modified()).unwrap_or(std::time::UNIX_EPOCH);
    (StatusCode::OK, Json(serde_json::json!({ "LastModifiedTime": wopi_timestamp(modified) }))).into_response()
}

/// Decode and verify a token, requiring it to have been issued for
/// `expected_identifier` (a file UUID or a `share_<token>` identifier).
fn decode_wopi_claims(
    state: &ApiState,
    token: Option<&str>,
    expected_identifier: &str,
) -> Result<WopiClaims, AppError> {
    let token = token
        .filter(|t| !t.trim().is_empty())
        .ok_or(AppError::new(StatusCode::UNAUTHORIZED, "Missing WOPI token".to_string()))?;
    let mut validation = Validation::new(Algorithm::HS256);
    validation.validate_exp = true;
    let key = DecodingKey::from_secret(state.wopi_token_secret.as_bytes()).map_err(|error| AppError::internal(error.to_string()))?;
    let data = decode::<WopiClaims>(token, &key, &validation)
        .map_err(|_| AppError::new(StatusCode::UNAUTHORIZED, "Invalid WOPI token".to_string()))?;
    if data.claims.uuid != expected_identifier {
        return Err(AppError::forbidden("WOPI token UUID mismatch".to_string()));
    }
    Ok(data.claims)
}

/// Token check for regular (non-share) files: returns the host uid. A token
/// asked for in a login session lasts only as long as that session (SC-27).
fn validate_wopi_token(
    state: &ApiState,
    token: Option<&str>,
    expected_uuid: &str,
) -> Result<u32, AppError> {
    let claims = decode_wopi_claims(state, token, expected_uuid)?;
    // A file of a conversation's token names no file of the tree.
    if claims.chat.is_some() {
        return Err(AppError::new(StatusCode::UNAUTHORIZED, "Invalid WOPI token".to_string()));
    }
    token_user(state, &claims)
}

/// The uid a token was issued to (`sub`), while what it was asked for in
/// still holds: the login session (SC-27), or authentication being off.
fn token_user(state: &ApiState, claims: &WopiClaims) -> Result<u32, AppError> {
    let uid = claims.sub.parse::<u32>().map_err(|_| {
        AppError::new(StatusCode::UNAUTHORIZED, "Invalid WOPI token subject".to_string())
    })?;
    if let Some(id_hash) = claims.sid.clone() {
        let session = crate::services::sessions::SessionBinding { id_hash, uid, was_admin: false };
        if !session.still_holds(state) {
            return Err(AppError::new(StatusCode::UNAUTHORIZED, "The session this token was issued in has ended".to_string()));
        }
    }
    if claims.no_auth && !state.admins.auth().disabled() {
        return Err(AppError::new(StatusCode::UNAUTHORIZED, "This token was issued without a sign-in, which is needed now".to_string()));
    }
    Ok(uid)
}

pub async fn issue_wopi_token(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(uuid): Path<String>,
    State(state): State<Arc<ApiState>>,
    session: Option<axum::Extension<crate::services::sessions::SessionBinding>>,
    no_auth: Option<axum::Extension<crate::common::no_auth::NoAuthBinding>>,
) -> impl IntoResponse {
    let inode = match state.metadata.get_inode_by_uuid(&uuid) {
        Ok(Some(inode)) => inode,
        Ok(None) => return AppError::not_found("File not found").into_response(),
        Err(e) => return AppError::internal(e.to_string()).into_response(),
    };
    if !check_visible(&state, &inode, uid) {
        return AppError::forbidden("Access denied").into_response();
    }

    let asked = AskedAs { session: session.as_ref().map(|axum::Extension(binding)| binding), no_auth: no_auth.is_some() };
    match issue_token(&state, uid.to_string(), uuid, asked, None) {
        Ok(response) => AxumJson(response).into_response(),
        Err(e) => AppError::internal(e).into_response(),
    }
}

/// Public: WOPI token for viewing a shared document. The caller must be able
/// to open the share in the browser (valid, not expired, and — for
/// password-protected shares — carrying the `share_<token>` cookie set by
/// `/verify`). Collabora fetches the document server-to-server without that
/// cookie, so this token is what proves the viewer already passed the check.
pub async fn issue_share_wopi_token(
    headers: HeaderMap,
    Path(token): Path<String>,
    Query(query): Query<ShareWopiTokenQuery>,
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    let (share, root) = match crate::api::shares::load_public_share(&state, &token, Some(&headers)) {
        Ok(loaded) => loaded,
        Err(error) => return error.into_response(),
    };
    // A file inside a folder share (PA-81): the identifier used to be the
    // share alone, which always resolved to the folder, so no Office file in a
    // shared folder opened. It names the file now, checked to be in the share.
    let identifier = match query.uuid.as_deref().map(str::trim).filter(|uuid| !uuid.is_empty()) {
        Some(file_uuid) => {
            if let Err(error) =
                crate::api::shares::resolve_shared_inode_by_uuid(&state, &root, file_uuid, share.created_by)
            {
                return error.into_response();
            }
            format!("{SHARE_IDENTIFIER_PREFIX}{token}_{file_uuid}")
        }
        None => format!("{SHARE_IDENTIFIER_PREFIX}{token}"),
    };
    match issue_token(&state, SHARE_TOKEN_SUBJECT.to_string(), identifier, AskedAs::default(), None) {
        Ok(response) => AxumJson(response).into_response(),
        Err(e) => AppError::internal(e).into_response(),
    }
}

/// A token for Collabora to read a file of the conversation `session` of
/// `owner` (chat-attachment-office-2026-11-30.md): the owner's, asked for in
/// their login session or without a sign-in (`asked`), or a visitor's of the chat share `share`,
/// who has already passed its password. The file is the conversation's own
/// record of it (an attachment, or a file a tool made and the turn kept);
/// another conversation's and an id that never was answer alike, 404.
pub(crate) fn issue_chat_file_token(
    state: &Arc<ApiState>,
    owner: u32,
    session: &str,
    attachment_id: &str,
    share: Option<&str>,
    asked: AskedAs<'_>,
) -> axum::response::Response {
    let (session, attachment) = match state.ai_chat_store.get_attachment(attachment_id, owner, session.trim()) {
        Ok(Some(found)) => found,
        Ok(None) => return AppError::not_found("Attachment not found").into_response(),
        Err(error) => return AppError::internal(error.to_string()).into_response(),
    };
    let identifier = format!("{CHAT_IDENTIFIER_PREFIX}{}", attachment.id);
    if !identifier.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')) {
        return AppError::bad_request("This file cannot be opened in Office").into_response();
    }
    let chat = ChatFileClaim { session, share: share.map(str::to_string) };
    match issue_token(state, owner.to_string(), identifier.clone(), asked, Some(chat)) {
        Ok(token) => AxumJson(ChatFileTokenResponse {
            identifier,
            access_token: token.access_token,
            expires_at: token.expires_at,
        })
        .into_response(),
        Err(error) => AppError::internal(error).into_response(),
    }
}

/// A file of a conversation, as a `chat_<id>` token names it.
struct ChatTarget {
    owner: u32,
    /// Through a share link: the visitor is no user.
    shared: bool,
    path: std::path::PathBuf,
    name: String,
    id: String,
}

/// Resolve `chat_<id>` and its token to the file's bytes on disk. The owner's
/// token holds while their login session does; a visitor's while the link
/// still opens the same conversation of the same owner.
fn resolve_chat_target(
    state: &Arc<ApiState>,
    identifier: &str,
    access_token: Option<&str>,
) -> Result<ChatTarget, AppError> {
    let attachment_id = identifier
        .strip_prefix(CHAT_IDENTIFIER_PREFIX)
        .ok_or(AppError::not_found("File not found"))?;
    let claims = decode_wopi_claims(state, access_token, identifier)?;
    let chat = claims
        .chat
        .clone()
        .ok_or(AppError::new(StatusCode::UNAUTHORIZED, "Invalid WOPI token"))?;
    let owner = token_user(state, &claims)?;
    if let Some(share) = chat.share.as_deref() {
        match crate::api::shares::load_public_share(state, share, None)? {
            (_, crate::api::shares::ShareNode::Chat(shared)) if shared.owner == owner && shared.session_id == chat.session => {}
            _ => return Err(AppError::not_found("Share not found")),
        }
    }
    let (session, attachment) = state
        .ai_chat_store
        .get_attachment(attachment_id, owner, &chat.session)
        .map_err(|error| AppError::internal(error.to_string()))?
        .ok_or(AppError::not_found("File not found"))?;
    let path = state
        .storage
        .ai_chat_attachment_paths(&session, &attachment.id)
        .into_iter()
        .find(|path| path.exists())
        .ok_or(AppError::not_found("Physical file not found"))?;
    Ok(ChatTarget {
        owner,
        shared: chat.share.is_some(),
        path,
        name: attachment.name.clone(),
        id: attachment.id.clone(),
    })
}

/// CheckFileInfo of a file of a conversation: read only. It never changes
/// (its id is its version).
async fn chat_file_info(state: &Arc<ApiState>, identifier: &str, access_token: Option<&str>) -> axum::response::Response {
    let target = match resolve_chat_target(state, identifier, access_token) {
        Ok(target) => target,
        Err(error) => {
            log_wopi("WARN", format!("CheckFileInfo rejected for {identifier}: {error}"));
            return error.into_response();
        }
    };
    let meta = match tokio::fs::metadata(&target.path).await {
        Ok(meta) => meta,
        Err(error) => return AppError::internal(error.to_string()).into_response(),
    };
    let (user_id, user_friendly_name) = if target.shared {
        (identifier.to_string(), "Guest User".to_string())
    } else {
        (
            target.owner.to_string(),
            users::get_user_by_uid(target.owner)
                .map(|u| u.name().to_string_lossy().into_owned())
                .unwrap_or_else(|| format!("User {}", target.owner)),
        )
    };
    let response = CheckFileInfoResponse {
        base_file_name: target.name,
        owner_id: if target.shared { SHARE_OWNER_ID.to_string() } else { target.owner.to_string() },
        size: meta.len(),
        user_id,
        version: target.id,
        user_can_write: false,
        read_only: true,
        supports_update: false,
        supports_locks: false,
        user_can_not_write_relative: true,
        user_friendly_name,
        last_modified_time: wopi_timestamp(meta.modified().unwrap_or(std::time::UNIX_EPOCH)),
    };
    (StatusCode::OK, Json(response)).into_response()
}

/// GetFile of a file of a conversation.
async fn chat_file_contents(state: &Arc<ApiState>, identifier: &str, access_token: Option<&str>) -> axum::response::Response {
    let target = match resolve_chat_target(state, identifier, access_token) {
        Ok(target) => target,
        Err(error) => return error.into_response(),
    };
    match tokio::fs::File::open(&target.path).await {
        Ok(file) => (
            StatusCode::OK,
            [("Content-Type", "application/octet-stream")],
            Body::from_stream(crate::services::zip::file_chunks(file, None)),
        )
            .into_response(),
        Err(error) => AppError::internal(error.to_string()).into_response(),
    }
}

struct ResolvedTarget {
    /// CAS uuid of the physical file.
    file_uuid: String,
    inode: crate::common::inode::Inode,
    /// The folder share it was reached through, whose visitor is told the
    /// name it has there (a file may have others outside it, SE-6).
    within: Option<crate::api::shares::ShareNode>,
    /// Host uid for regular files; `None` for share viewers.
    uid: Option<u32>,
}

/// PutFile's answer for a document changed since Collabora opened it: WOPI's
/// own 409 body, which Collabora reads to offer a reload. Not an API error.
fn document_changed() -> axum::response::Response {
    let mut response =
        Json(serde_json::json!({ "COOLStatusCode": 1010, "LOOLStatusCode": 1010 })).into_response();
    *response.status_mut() = StatusCode::CONFLICT;
    response
}

/// Resolve a WOPI identifier + access token to a readable file.
///
/// * `share_<token>`: the access token must be a JWT issued by
///   [`issue_share_wopi_token`] for this identifier (Collabora is not the
///   browser and has no share cookie: the JWT is the password check).
/// * anything else is a file UUID and needs a user JWT from
///   [`issue_wopi_token`], plus visibility for that user.
async fn resolve_target(
    state: &Arc<ApiState>,
    identifier: &str,
    access_token: Option<&str>,
) -> Result<ResolvedTarget, AppError> {
    if let Some((share_token, file_uuid)) = parse_share_identifier(identifier) {
        let authorised_by_jwt = decode_wopi_claims(state, access_token, identifier)
            .is_ok_and(|claims| claims.sub == SHARE_TOKEN_SUBJECT);
        if !authorised_by_jwt {
            return Err(AppError::new(StatusCode::UNAUTHORIZED, "Invalid WOPI token"));
        }
        let (file_uuid, inode, within) = match file_uuid {
            Some(file_uuid) => {
                let (share, root) = crate::api::shares::load_public_share(state, share_token, None)?;
                let inode = crate::api::shares::resolve_shared_inode_by_uuid(
                    state,
                    &root,
                    file_uuid,
                    share.created_by,
                )?;
                if inode.kind == crate::common::inode::FileKind::Directory {
                    return Err(AppError::bad_request("Item is a directory".to_string()));
                }
                (file_uuid.to_string(), (*inode).clone(), Some(root))
            }
            None => {
                let (file_uuid, inode) = crate::api::shares::verify_and_get_inode_uuid(state, share_token, None, None).await?;
                (file_uuid, inode, None)
            }
        };
        return Ok(ResolvedTarget {
            file_uuid,
            inode,
            within,
            uid: None,
        });
    }

    let uid = validate_wopi_token(state, access_token, identifier)?;
    let inode = state
        .metadata
        .get_inode_by_uuid(identifier)
        .map_err(|e| AppError::internal(e.to_string()))?
        .ok_or(AppError::not_found("File not found".to_string()))?;
    if !check_visible(state, &inode, uid) {
        return Err(AppError::forbidden("Access denied".to_string()));
    }
    Ok(ResolvedTarget {
        file_uuid: identifier.to_string(),
        inode: (*inode).clone(),
        within: None,
        uid: Some(uid),
    })
}

pub async fn check_file_info(
    Path(identifier): Path<String>,
    Query(query): Query<WopiQuery>,
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    if identifier.starts_with(CHAT_IDENTIFIER_PREFIX) {
        return chat_file_info(&state, &identifier, query.access_token.as_deref()).await;
    }
    if identifier.starts_with(OWN_DOCUMENT_PREFIX) {
        return own_file_info(&state, &identifier, query.access_token.as_deref()).await;
    }
    let target = match resolve_target(&state, &identifier, query.access_token.as_deref()).await
    {
        Ok(target) => target,
        Err(error) => {
            log_wopi("WARN", format!("CheckFileInfo rejected for {identifier}: {error}"));
            return error.into_response();
        }
    };

    let can_write = target
        .uid
        .is_some_and(|uid| check_writable(&state, &target.inode, uid));
    let version = target
        .inode
        .mtime
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .to_string();

    // WOPI UserId only has to be stable per session; a share viewer has no
    // host uid, so it gets an id derived from the identifier instead of
    // borrowing a real user's uid.
    let (user_id, user_friendly_name) = match target.uid {
        Some(uid) => (
            uid.to_string(),
            users::get_user_by_uid(uid)
                .map(|u| u.name().to_string_lossy().into_owned())
                .unwrap_or_else(|| format!("User {}", uid)),
        ),
        None => (identifier.clone(), "Guest User".to_string()),
    };
    // The chat's spreadsheet tools' view, beside the user's own pages.
    let by_ai = decode_wopi_claims(&state, query.access_token.as_deref(), &identifier).is_ok_and(|claims| claims.ai);
    let user_friendly_name = if by_ai { format!("AI ({user_friendly_name})") } else { user_friendly_name };

    let shown_name = match &target.within {
        Some(root) => match crate::api::shares::share_shown_name(&state, root, &Arc::new(target.inode.clone())) {
            Ok(name) => name,
            Err(error) => return error.into_response(),
        },
        None => target.inode.name.clone(),
    };
    let response = CheckFileInfoResponse {
        base_file_name: shown_name,
        owner_id: if target.uid.is_some() { target.inode.owner_uid.to_string() } else { SHARE_OWNER_ID.to_string() },
        size: target.inode.size,
        user_id,
        version,
        user_can_write: can_write,
        read_only: !can_write,
        supports_update: target.uid.is_some(),
        supports_locks: false,
        user_can_not_write_relative: true,
        user_friendly_name,
        last_modified_time: wopi_timestamp(target.inode.mtime),
    };

    (StatusCode::OK, Json(response)).into_response()
}

pub async fn get_file(
    Path(identifier): Path<String>,
    Query(query): Query<WopiQuery>,
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    if identifier.starts_with(CHAT_IDENTIFIER_PREFIX) {
        return chat_file_contents(&state, &identifier, query.access_token.as_deref()).await;
    }
    if identifier.starts_with(OWN_DOCUMENT_PREFIX) {
        return own_file_contents(&state, &identifier, query.access_token.as_deref()).await;
    }
    let target = match resolve_target(&state, &identifier, query.access_token.as_deref()).await
    {
        Ok(target) => target,
        Err(error) => return error.into_response(),
    };

    // As its backend opened it (security-review-fixes-2026-10-06.md SR-91).
    let Some(readable) = state.files.read_uuid(&target.file_uuid).ok() else {
        return AppError::not_found("Physical file not found").into_response();
    };
    let read_path = readable.path();

    match tokio::fs::File::open(&read_path).await {
        Ok(file) => {
            let body = Body::from_stream(crate::services::zip::file_chunks(file, None));
            (
                StatusCode::OK,
                [("Content-Type", "application/octet-stream")],
                body,
            )
                .into_response()
        }
        Err(e) => AppError::internal(e.to_string()).into_response(),
    }
}

/// PutFile. Reachable without a session, so every refusal runs before the
/// body is read, and the body is streamed to a temp file with a cap instead
/// of collected in memory: a `Bytes` argument read up to 1 GiB per request
/// before the token was looked at (SR-2).
pub async fn put_file(
    Path(identifier): Path<String>,
    Query(query): Query<WopiQuery>,
    State(state): State<Arc<ApiState>>,
    request: axum::extract::Request,
) -> impl IntoResponse {
    if identifier.starts_with(SHARE_IDENTIFIER_PREFIX) {
        return AppError::forbidden("Shared documents are read-only").into_response();
    }
    // A conversation's file is never written: it is saved into the app first.
    if identifier.starts_with(CHAT_IDENTIFIER_PREFIX) {
        return AppError::forbidden("A file of a conversation is read-only").into_response();
    }
    // A working copy of the chat's spreadsheet tools: the copy is written, never the file it came from.
    if identifier.starts_with(OWN_DOCUMENT_PREFIX) {
        return own_put_file(&state, &identifier, query.access_token.as_deref(), request).await;
    }

    let uid = match validate_wopi_token(&state, query.access_token.as_deref(), &identifier) {
        Ok(uid) => uid,
        Err(error) => return error.into_response(),
    };

    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Wopi);
    let inode = match state.metadata.get_inode_by_uuid(&identifier) {
        Ok(Some(inode)) => inode,
        Ok(None) => return AppError::not_found("File not found").into_response(),
        Err(e) => return AppError::internal(e.to_string()).into_response(),
    };
    if let Err(error) = state.files.plan_replace(&ctx, inode.id) {
        return AppError::from(error).into_response();
    }
    // Someone saved it another way (the editor, WebDAV, another
    // Collabora) since this document was opened: say so, and
    // Collabora offers to reload or overwrite, instead of losing
    // that change without a word (PA-80).
    if wopi_conflicts(wopi_timestamp_header(request.headers()), inode.mtime) {
        log_wopi(
            "WARN",
            format!("PutFile for {identifier} (uid {uid}) refused: changed since it was opened"),
        );
        return document_changed();
    }
    let limit = crate::api::BODY_LIMIT_FILE as u64;
    let declared = request
        .headers()
        .get(axum::http::header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok());
    if declared.is_some_and(|length| length > limit) {
        return AppError::new(StatusCode::PAYLOAD_TOO_LARGE, "Request body is too large").into_response();
    }

    let staged = match Staged::receive(request.into_body().into_data_stream(), Cap::at_most(limit)).await {
        Ok(staged) => staged,
        Err(error) => return AppError::from(error).into_response(),
    };
    // Written into the blob in place: the uuid stays.
    let replaced = state
        .files
        .replace_contents(&ctx, inode.id, crate::fsops::Contents::File(staged.path().to_path_buf()))
        .await;
    staged.discard().await;
    let updated = match replaced {
        Ok(updated) => updated,
        Err(error) => {
            log_wopi("ERROR", format!("PutFile failed for {identifier} (uid {uid}): {error}"));
            return AppError::from(error).into_response();
        }
    };

    // The new timestamp, or Collabora's next save would conflict with
    // this one.
    (
        StatusCode::OK,
        Json(serde_json::json!({ "LastModifiedTime": wopi_timestamp(updated.mtime) })),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::FileKind;
    use crate::common::metadata::ROOT_INODE;

    /// PA-80: the timestamp CheckFileInfo hands out is the one PutFile
    /// accepts; an older one (the file was saved since) conflicts, and no
    /// timestamp (the user chose to overwrite) goes through.
    #[test]
    fn a_put_conflicts_only_when_the_file_changed_since_it_was_opened() {
        let opened = std::time::UNIX_EPOCH + std::time::Duration::from_millis(1_790_000_000_123);
        let seen = wopi_timestamp(opened);
        assert_eq!(seen, "2026-09-21T14:13:20.123Z");
        assert!(!wopi_conflicts(Some(&seen), opened));
        let saved_since = opened + std::time::Duration::from_secs(5);
        assert!(wopi_conflicts(Some(&seen), saved_since));
        assert!(!wopi_conflicts(None, saved_since));
        assert!(wopi_conflicts(Some("not a time"), opened));

        let mut headers = axum::http::HeaderMap::new();
        headers.insert("X-LOOL-WOPI-Timestamp", seen.parse().unwrap());
        assert_eq!(wopi_timestamp_header(&headers), Some(seen.as_str()));
    }

    #[test]
    fn a_share_identifier_names_the_file_inside_it() {
        assert_eq!(parse_share_identifier("share_abc123"), Some(("abc123", None)));
        assert_eq!(parse_share_identifier("share_abc123_uuid-3"), Some(("abc123", Some("uuid-3"))));
        assert_eq!(parse_share_identifier("uuid-3"), None);
    }

    /// PA-81: a document in a shared folder opens in Collabora; one outside
    /// the folder does not, whatever the identifier says.
    #[tokio::test]
    async fn an_office_file_in_a_folder_share_resolves_and_one_outside_does_not() {
        let state = test_state();
        for (id, parent, name, kind) in [
            (2u64, ROOT_INODE, "shared", FileKind::Directory),
            (3, 2, "report.docx", FileKind::File),
            (4, ROOT_INODE, "private.docx", FileKind::File),
        ] {
            state.metadata.save_inode(Arc::new(make_inode(id, parent, name, kind, 1000))).unwrap();
            state.metadata.link_child(parent, name, id).unwrap();
        }
        let token = "0123456789abcdef0123456789abcdef";
        state.system.create_share(crate::common::metadata::Share {
                token: token.to_string(),
                target: crate::common::metadata::ShareTarget::Tree(2),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: false,
                allow_photo_mode: false,
            })
            .unwrap();
        let jwt_for = |identifier: &str| {
            issue_token(&state, SHARE_TOKEN_SUBJECT.to_string(), identifier.to_string(), AskedAs::default(), None)
                .unwrap()
                .access_token
        };

        let inside = format!("share_{token}_uuid-3");
        let target = resolve_target(&state, &inside, Some(&jwt_for(&inside))).await.unwrap();
        assert_eq!((target.file_uuid.as_str(), target.inode.id, target.uid), ("uuid-3", 3, None));

        let outside = format!("share_{token}_uuid-4");
        assert!(resolve_target(&state, &outside, Some(&jwt_for(&outside))).await.is_err());

        // A token issued for one file does not open another.
        assert_eq!(
            resolve_target(&state, &inside, Some(&jwt_for(&outside))).await.err().unwrap().status(),
            StatusCode::UNAUTHORIZED
        );
        // The folder itself is not a document.
        let root = format!("share_{token}");
        assert!(resolve_target(&state, &root, Some(&jwt_for(&root))).await.is_err());
    }

    /// SC-27: a token asked for in a login session is good only while the
    /// session is; one asked for without a session (the no-auth mode) is
    /// not tied to any.
    #[tokio::test]
    async fn a_token_from_a_session_ends_with_the_session() {
        let state = test_state();
        state
            .metadata
            .save_inode(Arc::new(make_inode(2, ROOT_INODE, "mine.docx", FileKind::File, 1000)))
            .unwrap();
        state.metadata.link_child(ROOT_INODE, "mine.docx", 2).unwrap();
        let value = crate::services::sessions::issue_session(&state, 1000, false, None).unwrap();
        let (_, binding) = crate::services::sessions::resolve_session_binding(&state, &value).unwrap();

        // Through the route, the token carries the session.
        let issued = issue_wopi_token(
            crate::api::util::AuthUid(1000),
            Path("uuid-2".to_string()),
            State(state.clone()),
            Some(axum::Extension(binding.clone())),
            None,
        )
        .await
        .into_response();
        assert_eq!(issued.status(), StatusCode::OK);
        let body: serde_json::Value =
            serde_json::from_slice(&axum::body::to_bytes(issued.into_body(), usize::MAX).await.unwrap()).unwrap();
        let token = body["access_token"].as_str().unwrap().to_string();
        let claims = decode_wopi_claims(&state, Some(&token), "uuid-2").unwrap();
        assert_eq!(claims.sid.as_deref(), Some(binding.id_hash.as_str()));

        assert_eq!(validate_wopi_token(&state, Some(&token), "uuid-2"), Ok(1000));
        crate::services::sessions::end_session(&state, &value);
        assert_eq!(validate_wopi_token(&state, Some(&token), "uuid-2").unwrap_err().status(), StatusCode::UNAUTHORIZED);

        let unbound = issue_token(&state, "1000".to_string(), "uuid-2".to_string(), AskedAs::default(), None).unwrap().access_token;
        assert_eq!(validate_wopi_token(&state, Some(&unbound), "uuid-2"), Ok(1000));
    }

    /// A token asked for with authentication off is good while it is off: it
    /// carries that, and is refused once authentication is on, for a file of
    /// the tree and for one of a conversation. The chat's tools' own token,
    /// which has no session either, is not held to it
    /// (project-review-fixes-2026-12-26.md).
    #[tokio::test]
    async fn a_token_asked_for_without_a_sign_in_ends_when_one_is_needed() {
        let state = test_state();
        state
            .metadata
            .save_inode(Arc::new(make_inode(2, ROOT_INODE, "mine.docx", FileKind::File, 1000)))
            .unwrap();
        state.metadata.link_child(ROOT_INODE, "mine.docx", 2).unwrap();
        state.admins.auth().set_disabled(true);
        let issued = issue_wopi_token(
            crate::api::util::AuthUid(1000),
            Path("uuid-2".to_string()),
            State(state.clone()),
            None,
            Some(axum::Extension(state.admins.auth().binding())),
        )
        .await
        .into_response();
        let token = json(issued).await["access_token"].as_str().unwrap().to_string();
        let asked = AskedAs { session: None, no_auth: true };
        let chat = ChatFileClaim { session: "s1".to_string(), share: None };
        let of_chat = issue_token(&state, "1000".to_string(), "chat_a1".to_string(), asked, Some(chat)).unwrap().access_token;
        let tools = sign_claims(&state, &WopiClaims { sub: "1000".to_string(), uuid: "uuid-2".to_string(), exp: unix_timestamp_secs() + 60, sid: None, no_auth: false, chat: None, ai: true }).unwrap();
        let chat_user = || token_user(&state, &decode_wopi_claims(&state, Some(&of_chat), "chat_a1").unwrap());

        assert_eq!(validate_wopi_token(&state, Some(&token), "uuid-2"), Ok(1000));
        assert_eq!(chat_user(), Ok(1000));
        state.admins.auth().set_disabled(false);
        assert_eq!(validate_wopi_token(&state, Some(&token), "uuid-2").unwrap_err().status(), StatusCode::UNAUTHORIZED);
        assert_eq!(chat_user().unwrap_err().status(), StatusCode::UNAUTHORIZED);
        assert_eq!(validate_wopi_token(&state, Some(&tools), "uuid-2"), Ok(1000));
    }

    /// A share's visitor is told the file's name in the share, not another
    /// one a hard link gives it outside, and no uid of its owner
    /// (project-review-fixes-2026-12-26.md).
    #[tokio::test]
    async fn a_visitor_is_told_the_name_in_the_share_and_no_owner() {
        let state = test_state();
        for (id, parent, name, kind) in [
            (2u64, ROOT_INODE, "shared", FileKind::Directory),
            (3, ROOT_INODE, "a private name.docx", FileKind::File),
        ] {
            state.metadata.save_inode(Arc::new(make_inode(id, parent, name, kind, 1000))).unwrap();
            state.metadata.link_child(parent, name, id).unwrap();
        }
        state.metadata.link_child(2, "report.docx", 3).unwrap();
        let token = "0123456789abcdef0123456789abcde1";
        state
            .system
            .create_share(crate::common::metadata::Share {
                token: token.to_string(),
                target: crate::common::metadata::ShareTarget::Tree(2),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: false,
                allow_photo_mode: false,
            })
            .unwrap();
        let identifier = format!("share_{token}_uuid-3");
        let jwt = issue_token(&state, SHARE_TOKEN_SUBJECT.to_string(), identifier.clone(), AskedAs::default(), None).unwrap().access_token;
        let query = Query(WopiQuery { access_token: Some(jwt) });
        let info = json(check_file_info(Path(identifier), query, State(state.clone())).await.into_response()).await;
        assert_eq!((info["BaseFileName"].as_str(), info["OwnerId"].as_str()), (Some("report.docx"), Some(SHARE_OWNER_ID)), "{info}");

        let own = issue_token(&state, "1000".to_string(), "uuid-3".to_string(), AskedAs::default(), None).unwrap().access_token;
        let query = Query(WopiQuery { access_token: Some(own) });
        let info = json(check_file_info(Path("uuid-3".to_string()), query, State(state.clone())).await.into_response()).await;
        assert_eq!(info["OwnerId"], "1000", "its owner's own page");
    }

    async fn json(response: axum::response::Response) -> serde_json::Value {
        serde_json::from_slice(&axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap()
    }

    /// A file of a conversation opens in Collabora read only
    /// (chat-attachment-office-2026-11-30.md): its owner's token reads it, and
    /// so does a visitor's of the chat share while the link is there. Another
    /// user, another conversation, a write, and a token of the tree's
    /// identifier do not.
    #[tokio::test]
    async fn a_file_of_a_conversation_opens_read_only_for_its_owner_and_its_link() {
        use crate::stores::ai_chat_store::{MessageRole, MessageStatus};
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let store = &state.ai_chat_store;
        let session = store.create_session(1000, None, None).unwrap().id;
        let other = store.create_session(1000, None, None).unwrap().id;
        let (message, _) = store.append_message(&session, 1000, MessageRole::User, "見て", None, MessageStatus::Complete, false).unwrap();
        let bytes = b"PK\x03\x04 slides";
        let mime = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
        let id = store.add_attachment(&message, 0, "document", "plan.pptx", mime, bytes.len() as i64, false, None).unwrap();
        for path in state.storage.ai_chat_attachment_paths(&session, &id) {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, bytes).unwrap();
        }
        let identifier = format!("chat_{id}");
        let query = |token: &str| Query(WopiQuery { access_token: Some(token.to_string()) });

        let issued = issue_chat_file_token(&state, 1000, &session, &id, None, AskedAs::default());
        assert_eq!(issued.status(), StatusCode::OK);
        let issued = json(issued).await;
        assert_eq!(issued["identifier"], identifier);
        let token = issued["access_token"].as_str().unwrap().to_string();

        let info = check_file_info(Path(identifier.clone()), query(&token), State(state.clone())).await.into_response();
        assert_eq!(info.status(), StatusCode::OK);
        let info = json(info).await;
        assert_eq!(info["BaseFileName"], "plan.pptx");
        assert_eq!(info["Size"], bytes.len());
        assert_eq!(info["UserCanWrite"], false);
        assert_eq!(info["ReadOnly"], true);
        let got = get_file(Path(identifier.clone()), query(&token), State(state.clone())).await.into_response();
        assert_eq!(got.status(), StatusCode::OK);
        assert_eq!(&axum::body::to_bytes(got.into_body(), usize::MAX).await.unwrap()[..], bytes);
        let put = put_file(Path(identifier.clone()), query(&token), State(state.clone()), watched_put("/", &Default::default())).await.into_response();
        assert_eq!(put.status(), StatusCode::FORBIDDEN, "never written");

        // Another user, and another conversation of the owner's, find nothing to open.
        assert_eq!(issue_chat_file_token(&state, 2000, &session, &id, None, AskedAs::default()).status(), StatusCode::NOT_FOUND);
        assert_eq!(issue_chat_file_token(&state, 1000, &other, &id, None, AskedAs::default()).status(), StatusCode::NOT_FOUND);
        // The token names this file only, and a file token of the tree is no chat token.
        assert_eq!(check_file_info(Path("chat_other".to_string()), query(&token), State(state.clone())).await.into_response().status(), StatusCode::FORBIDDEN);
        let tree = issue_token(&state, "1000".to_string(), identifier.clone(), AskedAs::default(), None).unwrap().access_token;
        assert_eq!(get_file(Path(identifier.clone()), query(&tree), State(state.clone())).await.into_response().status(), StatusCode::UNAUTHORIZED);
        assert_eq!(validate_wopi_token(&state, Some(&token), &identifier).unwrap_err().status(), StatusCode::UNAUTHORIZED);

        // Through the chat share: while the link is there.
        state
            .system
            .create_share(crate::common::metadata::Share {
                token: "chat-link".to_string(),
                target: crate::common::metadata::ShareTarget::Chat(session.clone()),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: false,
                allow_photo_mode: false,
            })
            .unwrap();
        let visitor = json(issue_chat_file_token(&state, 1000, &session, &id, Some("chat-link"), AskedAs::default())).await;
        let visitor = visitor["access_token"].as_str().unwrap().to_string();
        let info = json(check_file_info(Path(identifier.clone()), query(&visitor), State(state.clone())).await.into_response()).await;
        assert_eq!(info["UserFriendlyName"], "Guest User");
        assert_eq!(info["ReadOnly"], true);
        assert_eq!(info["OwnerId"], SHARE_OWNER_ID, "not the owner's uid");
        state.system.delete_share("chat-link").unwrap();
        let gone = get_file(Path(identifier.clone()), query(&visitor), State(state.clone())).await.into_response();
        assert_eq!(gone.status(), StatusCode::NOT_FOUND, "the link is gone");
        let _ = std::fs::remove_dir_all(pool);
    }

    /// A document of the chat's spreadsheet tools (`ai_<uuid>`,
    /// sheet-tools-chat-files-2026-12-11.md): a file of a conversation opened
    /// to read takes no save; a working copy takes the save into the copy and
    /// never into the file it came from. Only the server's own token for the
    /// user it was opened for reaches it, and only while it is held.
    #[tokio::test]
    async fn a_document_of_the_chats_own_is_saved_into_its_copy_alone() {
        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        let state = test_state();
        let dir = std::env::temp_dir().join(format!("wopi-own-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("売上.xlsx");
        std::fs::write(&source, b"before").unwrap();
        let query = |token: &str| Query(WopiQuery { access_token: Some(token.to_string()) });
        let own_token = |uid: u32, id: &str| sign_claims(&state, &WopiClaims { sub: uid.to_string(), uuid: id.to_string(), exp: unix_timestamp_secs() + 60, sid: None, no_auth: false, chat: None, ai: true }).unwrap();
        let put = |body: &'static [u8]| axum::http::Request::post("/").body(Body::from(body)).unwrap();

        let read = state.chat.office_documents.reading(1000, "売上.xlsx", &source);
        let token = own_token(1000, &read.id);
        let info = json(check_file_info(Path(read.id.clone()), query(&token), State(state.clone())).await.into_response()).await;
        assert_eq!((info["BaseFileName"].as_str(), info["ReadOnly"].as_bool(), info["UserFriendlyName"].as_str().map(|name| name.starts_with("AI ("))), (Some("売上.xlsx"), Some(true), Some(true)));
        let got = get_file(Path(read.id.clone()), query(&token), State(state.clone())).await.into_response();
        assert_eq!(&axum::body::to_bytes(got.into_body(), usize::MAX).await.unwrap()[..], b"before");
        assert_eq!(put_file(Path(read.id.clone()), query(&token), State(state.clone()), put(b"after")).await.into_response().status(), StatusCode::FORBIDDEN);

        let copy = state.chat.office_documents.working_copy(1000, "売上.xlsx", &source).await.unwrap();
        let token = own_token(1000, &copy.id);
        let info = json(check_file_info(Path(copy.id.clone()), query(&token), State(state.clone())).await.into_response()).await;
        assert_eq!((info["UserCanWrite"].as_bool(), info["Version"].as_str()), (Some(true), Some("0")));
        assert_eq!(put_file(Path(copy.id.clone()), query(&token), State(state.clone()), put(b"after")).await.into_response().status(), StatusCode::OK);
        assert_eq!(std::fs::read(copy.document.path()).unwrap(), b"after");
        assert_eq!(copy.document.saves(), 1);
        assert_eq!(std::fs::read(&source).unwrap(), b"before", "the conversation's file is never written");

        // Another user's token, a token that is not the server's own view, and a document let go find nothing.
        assert_eq!(get_file(Path(copy.id.clone()), query(&own_token(2000, &copy.id)), State(state.clone())).await.into_response().status(), StatusCode::NOT_FOUND);
        let not_ai = issue_token(&state, "1000".to_string(), copy.id.clone(), AskedAs::default(), None).unwrap().access_token;
        assert_eq!(get_file(Path(copy.id.clone()), query(&not_ai), State(state.clone())).await.into_response().status(), StatusCode::UNAUTHORIZED);
        let id = copy.id.clone();
        drop(copy);
        assert_eq!(get_file(Path(id.clone()), query(&token), State(state.clone())).await.into_response().status(), StatusCode::NOT_FOUND);
        drop(read);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A PutFile body that notes whether anything read it.
    fn watched_put(uri: &str, read: &Arc<std::sync::atomic::AtomicBool>) -> axum::extract::Request {
        let read = read.clone();
        let body = Body::from_stream(futures::stream::once(async move {
            read.store(true, std::sync::atomic::Ordering::SeqCst);
            Ok::<_, std::io::Error>(axum::body::Bytes::from_static(b"document"))
        }));
        axum::http::Request::post(uri).body(body).unwrap()
    }

    /// SR-2: without a good token — or with one for a file the user may not
    /// write, or a body declared too large — PutFile answers before reading
    /// the body. Through the real router: the route takes no session.
    #[tokio::test]
    async fn a_put_file_is_refused_before_its_body_is_read() {
        use std::sync::atomic::{AtomicBool, Ordering};
        use tower::ServiceExt;
        let state = test_state();
        // Auth on (the test state's switch starts that way).
        state
            .settings
            .save(&crate::common::settings::SettingsLayer {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        state
            .metadata
            .save_inode(Arc::new(make_inode(2, ROOT_INODE, "theirs.docx", FileKind::File, 2000)))
            .unwrap();
        state.metadata.link_child(ROOT_INODE, "theirs.docx", 2).unwrap();
        let token_for = |uid: u32| issue_token(&state, uid.to_string(), "uuid-2".to_string(), AskedAs::default(), None).unwrap().access_token;
        let put = |uri: String| {
            let read = Arc::new(AtomicBool::new(false));
            let request = watched_put(&uri, &read);
            let router = crate::api::build_router(state.clone());
            async move { (router.oneshot(request).await.unwrap().status(), read.load(Ordering::SeqCst)) }
        };

        let contents = "/api/wopi/files/uuid-2/contents";
        assert_eq!(put(contents.to_string()).await, (StatusCode::UNAUTHORIZED, false));
        assert_eq!(
            put(format!("{contents}?access_token=forged")).await,
            (StatusCode::UNAUTHORIZED, false)
        );
        assert_eq!(
            put("/api/wopi/files/share_abc/contents".to_string()).await,
            (StatusCode::FORBIDDEN, false)
        );
        // A file the token's user cannot see is not there for it (SR-54).
        assert_eq!(
            put(format!("{contents}?access_token={}", token_for(3000))).await,
            (StatusCode::NOT_FOUND, false)
        );

        // The owner, but a body declared past the cap.
        let read = Arc::new(AtomicBool::new(false));
        let mut request = watched_put(&format!("{contents}?access_token={}", token_for(2000)), &read);
        request.headers_mut().insert(
            axum::http::header::CONTENT_LENGTH,
            (crate::api::BODY_LIMIT_FILE as u64 + 1).to_string().parse().unwrap(),
        );
        let status = crate::api::build_router(state.clone()).oneshot(request).await.unwrap().status();
        assert_eq!((status, read.load(Ordering::SeqCst)), (StatusCode::PAYLOAD_TOO_LARGE, false));
    }

    /// SR-2: a save that passes the checks streams in and replaces the file
    /// in place (same inode, same uuid).
    #[tokio::test]
    async fn a_put_file_replaces_the_contents_in_place() {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let source = pool.join("upload");
        std::fs::write(&source, b"old").unwrap();
        let file = state
            .files.sources().native()
            .import_file(ROOT_INODE, "mine.docx", &source, 1000, 1000, 0o644, Default::default())
            .unwrap();
        let uuid = file.file_uuid.clone();
        let token = issue_token(&state, "1000".to_string(), uuid.clone(), AskedAs::default(), None).unwrap().access_token;

        let request = axum::http::Request::post("/").body(Body::from("new contents")).unwrap();
        let response = put_file(
            Path(uuid.clone()),
            Query(WopiQuery { access_token: Some(token) }),
            State(state.clone()),
            request,
        )
        .await
        .into_response();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(std::fs::read(pool.join(&uuid)).unwrap(), b"new contents");
        assert_eq!(state.metadata.get_inode_by_uuid(&uuid).unwrap().unwrap().id, file.id);
        let _ = std::fs::remove_dir_all(&pool);
    }
}

/// 45c: coolwsd adds the WOPI host to the places a document's content may
/// make it fetch from (`net.lok_allow`, SE-53), and the WOPI host is the
/// public site itself (`host.docker.internal:28080`, Caddy). A document can
/// so have coolwsd GET any path of the site that answers without a credential
/// (coolwsd has neither a cookie nor a token to send). The routes below are
/// the ones that do, and each gives what any visitor gets: the shell's public
/// settings, the branding images, the pages an owner published, the login
/// redirect, the callbacks that need a secret of the flow, the shares (their
/// own token), the WOPI calls (the access token), Collabora's AI assistant
/// (a POST with this server's key for it, `office_ai`: a GET is refused) and Collabora's own files.
/// Everything else sits under the user, worker and WebDAV routers, which
/// refuse a request with no credential (and, with authentication off, one
/// under a name that is not the site's: `host_is_this_site`). A route added
/// outside them is judged against that, here, before it is added.
#[cfg(test)]
mod unauthenticated_routes_tests {
    fn api_source(file: &str) -> String {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/api").join(file);
        std::fs::read_to_string(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()))
    }

    /// The text of the function `name` (up to the first closing brace at the
    /// start of a line).
    fn function<'a>(source: &'a str, name: &str) -> &'a str {
        let start = source.find(&format!("fn {name}")).unwrap_or_else(|| panic!("fn {name}"));
        let rest = &source[start..];
        &rest[..rest.find("\n}\n").unwrap_or(rest.len())]
    }

    /// The path literals of the `.route("...")` calls in `text`, in order.
    fn route_paths(text: &str) -> Vec<String> {
        let mut paths = Vec::new();
        let mut rest = text;
        while let Some(at) = rest.find(".route(") {
            rest = &rest[at + ".route(".len()..];
            let after = rest.trim_start();
            if let Some(literal) = after.strip_prefix('"') {
                paths.push(literal[..literal.find('"').unwrap()].to_string());
            }
        }
        paths
    }

    #[test]
    fn the_routes_that_answer_without_a_credential_are_the_known_ones() {
        let router = api_source("mod.rs");
        let build = function(&router, "build_router(");
        // Under the middleware of a caller: the three routers merged first.
        for merged in ["user_router(&state)", "worker_router(&state)", "dav_router(&state)"] {
            assert!(build.contains(&format!(".merge({merged})")), "{merged}");
        }
        // What `build_router` itself routes, and merges, outside them.
        let own = route_paths(build);
        assert_eq!(
            own,
            [
                "/api/auth/login",
                "/api/auth/callback",
                "/api/auth/logout",
                "/api/auth/frontchannel-logout",
                "/api/wopi/files/:uuid/contents",
                "/api/wopi/files/:uuid",
                "/api/wopi/ai/v1/chat/completions",
                "/api/wopi/ai/v1/images/generations",
                "/browser/dist/cool.html",
                "/api/v1/public/wopi/src/:identifier",
                "/api/v1/public/shares/:token/wopi-token",
            ],
            "a route outside the callers' routers (45c)"
        );
        let merges = build.matches(".merge(").count();
        for router in [
            "crate::api::google_oauth::callback_router(",
            "config::public_router()",
            "branding::public_branding_router()",
            "shares::public_router()",
            "pages::public_router()",
        ] {
            assert!(build.contains(router), "{router}");
        }
        assert_eq!(merges, 8, "a router merged outside the callers' routers (45c)");
        // The ones with no token of their own.
        assert_eq!(route_paths(function(&api_source("config.rs"), "public_router")), ["/api/v1/public/config/shell"]);
        assert_eq!(route_paths(function(&api_source("branding.rs"), "public_branding_router")), ["/api/v1/public/branding/:name"]);
        // (and the unlock script, whose path is a constant)
        assert_eq!(route_paths(function(&api_source("pages.rs"), "public_router")), ["/pages/*path", "/api/v1/public/pages/:slug/verify"]);
        assert_eq!(route_paths(function(&api_source("google_oauth.rs"), "callback_router")), ["/api/google-drive/oauth/callback"]);
    }
}
