//! The one shape of a failed API request: `{"error": <code>, "message": <text>}`.
//!
//! `error` is a code a client branches on and translates; `message` is the
//! server's own words for a person, empty when the status says it all. The
//! handlers answered in three shapes (plain text, `{error}`, `{detail}`), so
//! the web page and the mobile app each unwrapped all three and could branch
//! only on the status (architecture-review-foundation-2026-10-17.md AR-8).
//!
//! WebDAV and WOPI keep their protocols' own answers and do not use this.

use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};

/// What went wrong, for a client to branch on. The codes named after a
/// status are what an error of that status says when nothing more specific
/// applies.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorCode {
    BadRequest,
    Unauthorized,
    Forbidden,
    NotFound,
    MethodNotAllowed,
    Conflict,
    Gone,
    PayloadTooLarge,
    UnsupportedMediaType,
    RangeNotSatisfiable,
    TooManyRequests,
    Internal,
    BadGateway,
    Unavailable,
    GatewayTimeout,
    InsufficientStorage,
    /// The instance has not been set up yet.
    SetupRequired,
    /// The setup server is up, and only it: the app is not.
    SetupInProgress,
    /// The chat session is not there (or not the caller's).
    SessionNotFound,
    /// The conversation is still answering the previous message.
    TurnInProgress,
    /// The chat runs as many turns as the settings allow, in all or for the
    /// caller (`ai_chat_max_turns`, `ai_chat_max_turns_per_user`).
    ChatBusy,
    /// An album share would hold a photo its creator may only read.
    AlbumPhotoNotWritable,
    SmbDisabled,
    UserLookupFailed,
    InvalidCredentials,
    TooManyAttempts,
    SyncFailed,
    /// Settings the server does not take; `fields` names each value and
    /// what is wrong with it (`common::settings::SettingError`).
    InvalidSettings,
}

impl ErrorCode {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::BadRequest => "bad_request",
            Self::Unauthorized => "unauthorized",
            Self::Forbidden => "forbidden",
            Self::NotFound => "not_found",
            Self::MethodNotAllowed => "method_not_allowed",
            Self::Conflict => "conflict",
            Self::Gone => "gone",
            Self::PayloadTooLarge => "payload_too_large",
            Self::UnsupportedMediaType => "unsupported_media_type",
            Self::RangeNotSatisfiable => "range_not_satisfiable",
            Self::TooManyRequests => "too_many_requests",
            Self::Internal => "internal",
            Self::BadGateway => "bad_gateway",
            Self::Unavailable => "unavailable",
            Self::GatewayTimeout => "gateway_timeout",
            Self::InsufficientStorage => "insufficient_storage",
            Self::SetupRequired => "setup_required",
            Self::SetupInProgress => "setup_in_progress",
            Self::SessionNotFound => "session_not_found",
            Self::TurnInProgress => "turn_in_progress",
            Self::ChatBusy => "chat_busy",
            Self::AlbumPhotoNotWritable => "album_photo_not_writable",
            Self::SmbDisabled => "smb_disabled",
            Self::UserLookupFailed => "user_lookup_failed",
            Self::InvalidCredentials => "invalid_credentials",
            Self::TooManyAttempts => "too_many_attempts",
            Self::SyncFailed => "sync_failed",
            Self::InvalidSettings => "invalid_settings",
        }
    }

    /// The code an error of `status` has when nothing more specific applies.
    pub fn for_status(status: StatusCode) -> Self {
        match status {
            StatusCode::UNAUTHORIZED => Self::Unauthorized,
            StatusCode::FORBIDDEN => Self::Forbidden,
            StatusCode::NOT_FOUND => Self::NotFound,
            StatusCode::METHOD_NOT_ALLOWED => Self::MethodNotAllowed,
            StatusCode::CONFLICT => Self::Conflict,
            StatusCode::GONE => Self::Gone,
            StatusCode::PAYLOAD_TOO_LARGE => Self::PayloadTooLarge,
            StatusCode::UNSUPPORTED_MEDIA_TYPE => Self::UnsupportedMediaType,
            StatusCode::RANGE_NOT_SATISFIABLE => Self::RangeNotSatisfiable,
            StatusCode::TOO_MANY_REQUESTS => Self::TooManyRequests,
            StatusCode::BAD_GATEWAY => Self::BadGateway,
            StatusCode::SERVICE_UNAVAILABLE => Self::Unavailable,
            StatusCode::GATEWAY_TIMEOUT => Self::GatewayTimeout,
            StatusCode::INSUFFICIENT_STORAGE => Self::InsufficientStorage,
            status if status.is_server_error() => Self::Internal,
            _ => Self::BadRequest,
        }
    }
}

/// A failed request: its status, its code and the words for a person.
#[derive(Debug, PartialEq, Eq)]
pub struct AppError {
    status: StatusCode,
    code: ErrorCode,
    message: String,
    retry_after: Option<u64>,
    /// What else the body says (`fields` of [`ErrorCode::InvalidSettings`]).
    fields: Option<serde_json::Value>,
}

impl AppError {
    /// `status` with its own code and `message`.
    pub fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self::coded(status, ErrorCode::for_status(status), message)
    }

    /// `status` with a code more specific than its own.
    pub fn coded(status: StatusCode, code: ErrorCode, message: impl Into<String>) -> Self {
        debug_assert!(status.is_client_error() || status.is_server_error(), "{status} is no error");
        Self { status, code, message: message.into(), retry_after: None, fields: None }
    }

    pub fn bad_request(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, message)
    }

    pub fn forbidden(message: impl Into<String>) -> Self {
        Self::new(StatusCode::FORBIDDEN, message)
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, message)
    }

    pub fn conflict(message: impl Into<String>) -> Self {
        Self::new(StatusCode::CONFLICT, message)
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, message)
    }

    /// A 400 naming each setting that is wrong and what is wrong with it.
    pub fn invalid_settings(errors: &[crate::common::settings::SettingError]) -> Self {
        let mut error = Self::coded(StatusCode::BAD_REQUEST, ErrorCode::InvalidSettings, "");
        error.fields = serde_json::to_value(errors).ok();
        error
    }

    /// Ask the client to come back after `seconds` (`Retry-After`).
    pub fn retry_after(mut self, seconds: u64) -> Self {
        self.retry_after = Some(seconds);
        self
    }

    pub fn status(&self) -> StatusCode {
        self.status
    }

    /// The status and the words, for the protocol endpoints (WebDAV, WOPI)
    /// that answer in their own form.
    pub fn into_parts(self) -> (StatusCode, String) {
        (self.status, self.message)
    }
}

/// The status alone: its own code, no words.
impl From<StatusCode> for AppError {
    fn from(status: StatusCode) -> Self {
        Self::new(status, String::new())
    }
}

impl From<crate::common::disk_floor::StorageFull> for AppError {
    fn from(full: crate::common::disk_floor::StorageFull) -> Self {
        Self::new(StatusCode::INSUFFICIENT_STORAGE, full.to_string())
    }
}

/// A file operation's failure as the answer: not there or not visible is a
/// 404, visible but not allowed a 403, a name taken or a name that changed
/// under the request a 409, a refused name or kind a 400, a mount's storage
/// that did not answer a 502.
impl From<crate::common::fs_error::FsError> for AppError {
    fn from(error: crate::common::fs_error::FsError) -> Self {
        use crate::common::fs_error::FsError;
        let status = match &error {
            FsError::NotFound => StatusCode::NOT_FOUND,
            FsError::Denied(_) | FsError::NotPermitted(_) | FsError::ReadOnly => StatusCode::FORBIDDEN,
            FsError::AlreadyExists { .. } | FsError::NotEmpty | FsError::Changed | FsError::Busy => StatusCode::CONFLICT,
            FsError::PathTooLong
            | FsError::NotADirectory
            | FsError::IsADirectory
            | FsError::InvalidName(_)
            | FsError::IntoItself
            | FsError::CrossDevice => StatusCode::BAD_REQUEST,
            FsError::NoSpace => StatusCode::INSUFFICIENT_STORAGE,
            FsError::Unavailable(_) => StatusCode::BAD_GATEWAY,
            FsError::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
        };
        Self::new(status, error.to_string())
    }
}

/// A search that gave no page: a query not to search 400, an index that
/// could not be read 503.
impl From<crate::search::photos::SearchError> for AppError {
    fn from(error: crate::search::photos::SearchError) -> Self {
        use crate::search::photos::SearchError;
        match error {
            SearchError::BadQuery(why) => Self::bad_request(why),
            SearchError::Unavailable(why) => Self::new(StatusCode::SERVICE_UNAVAILABLE, why),
            SearchError::Internal(why) => Self::internal(why),
        }
    }
}

/// A chat upload not taken: no pool 503, not media 415, too large 413, the
/// disk at its floor 507.
impl From<crate::ai_chat::UploadRefusal> for AppError {
    fn from(refusal: crate::ai_chat::UploadRefusal) -> Self {
        use crate::ai_chat::UploadRefusal;
        match refusal {
            UploadRefusal::TooMany(why) => Self::new(StatusCode::TOO_MANY_REQUESTS, why),
            UploadRefusal::Quota(why) => Self::new(StatusCode::INSUFFICIENT_STORAGE, why),
            UploadRefusal::Unavailable(why) => Self::new(StatusCode::SERVICE_UNAVAILABLE, why),
            UploadRefusal::BadRequest(why) => Self::bad_request(why),
            UploadRefusal::NotMedia(why) => Self::new(StatusCode::UNSUPPORTED_MEDIA_TYPE, why),
            UploadRefusal::TooLarge(why) => Self::new(StatusCode::PAYLOAD_TOO_LARGE, why),
            UploadRefusal::StorageFull(full) => full.into(),
            UploadRefusal::Internal(why) => Self::internal(why),
        }
    }
}

/// A file of a conversation not saved into a folder: no file or folder 404,
/// not a folder 400, not the user's to write 403.
impl From<crate::ai_chat::SaveRefusal> for AppError {
    fn from(refusal: crate::ai_chat::SaveRefusal) -> Self {
        use crate::ai_chat::SaveRefusal;
        match refusal {
            SaveRefusal::NotFound(why) => Self::not_found(why),
            SaveRefusal::BadRequest(why) => Self::bad_request(why),
            SaveRefusal::Denied(why) => Self::forbidden(why),
            SaveRefusal::Failed(why) => Self::internal(why),
        }
    }
}

/// A voice recording not turned into words: no transcription 503, bad audio
/// 400, too large 413, too long 422, the user's last one still running 429,
/// AI-Router with no room 503, the router failing 502.
impl From<crate::ai_chat::VoiceRefusal> for AppError {
    fn from(refusal: crate::ai_chat::VoiceRefusal) -> Self {
        use crate::ai_chat::VoiceRefusal;
        match refusal {
            VoiceRefusal::Unavailable(why) | VoiceRefusal::RouterBusy(why) => Self::new(StatusCode::SERVICE_UNAVAILABLE, why),
            VoiceRefusal::BadRequest(why) => Self::bad_request(why),
            VoiceRefusal::TooLarge(why) => Self::new(StatusCode::PAYLOAD_TOO_LARGE, why),
            VoiceRefusal::TooLong(why) => Self::new(StatusCode::UNPROCESSABLE_ENTITY, why),
            VoiceRefusal::Busy(why) => Self::new(StatusCode::TOO_MANY_REQUESTS, why),
            VoiceRefusal::Failed(why) => Self::new(StatusCode::BAD_GATEWAY, why),
        }
    }
}

/// A selection not taken as one ZIP: too many files or bytes 413.
impl From<crate::services::zip::ZipRefusal> for AppError {
    fn from(refusal: crate::services::zip::ZipRefusal) -> Self {
        match refusal {
            crate::services::zip::ZipRefusal::TooMuch { .. } => Self::new(StatusCode::PAYLOAD_TOO_LARGE, refusal.to_string()),
            crate::services::zip::ZipRefusal::Store(why) => Self::internal(why),
        }
    }
}

/// A body not taken: too long 413, the disk's floor or a share's allowance
/// 507, a sender that stopped half way 400.
impl From<crate::fsops::staging::ReceiveError> for AppError {
    fn from(error: crate::fsops::staging::ReceiveError) -> Self {
        use crate::fsops::staging::ReceiveError;
        let status = match &error {
            ReceiveError::TooLarge => StatusCode::PAYLOAD_TOO_LARGE,
            ReceiveError::DiskFull | ReceiveError::AllowanceSpent => StatusCode::INSUFFICIENT_STORAGE,
            ReceiveError::Broken(_) => StatusCode::BAD_REQUEST,
            ReceiveError::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
        };
        Self::new(status, error.to_string())
    }
}

impl From<crate::common::heavy_read::Busy> for AppError {
    fn from(busy: crate::common::heavy_read::Busy) -> Self {
        Self::new(StatusCode::SERVICE_UNAVAILABLE, busy.to_string())
            .retry_after(crate::common::heavy_read::Busy::RETRY_AFTER_SECONDS)
    }
}

impl std::fmt::Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} ({}): {}", self.status, self.code.as_str(), self.message)
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let mut body = serde_json::json!({ "error": self.code.as_str(), "message": self.message });
        if let Some(fields) = self.fields {
            body["fields"] = fields;
        }
        let mut response = (self.status, axum::Json(body)).into_response();
        if let Some(seconds) = self.retry_after {
            response.headers_mut().insert(header::RETRY_AFTER, HeaderValue::from(seconds));
        }
        response
    }
}

#[cfg(test)]
mod tests {
    use super::{AppError, ErrorCode};
    use axum::http::{header, StatusCode};
    use axum::response::IntoResponse;

    async fn body(error: AppError) -> (StatusCode, Option<String>, serde_json::Value) {
        let response = error.into_response();
        let status = response.status();
        let retry = response
            .headers()
            .get(header::RETRY_AFTER)
            .map(|value| value.to_str().unwrap().to_string());
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (status, retry, serde_json::from_slice(&bytes).unwrap())
    }

    #[tokio::test]
    async fn every_error_answers_with_a_code_and_a_message() {
        let (status, retry, json) = body(AppError::not_found("File not found")).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(retry, None);
        assert_eq!(json, serde_json::json!({"error": "not_found", "message": "File not found"}));

        let (status, _, json) = body(AppError::from(StatusCode::FORBIDDEN)).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(json, serde_json::json!({"error": "forbidden", "message": ""}));

        let busy = AppError::coded(StatusCode::CONFLICT, ErrorCode::TurnInProgress, "answering")
            .retry_after(5);
        let (status, retry, json) = body(busy).await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(retry.as_deref(), Some("5"));
        assert_eq!(json["error"], "turn_in_progress");
    }

    #[tokio::test]
    async fn a_busy_server_says_when_to_try_again() {
        let (status, retry, json) = body(crate::common::heavy_read::Busy.into()).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(retry.as_deref(), Some("5"));
        assert_eq!(json["error"], "unavailable");
    }

    /// AR-8: an API error is an [`AppError`]. Outside WebDAV (its protocol's
    /// own answers) and test code, nothing makes an error response of a
    /// status and a text, answers with a bare error status, or carries
    /// `(StatusCode, String)` as an error type: each of those answered in
    /// plain text, and a client could tell the failures apart only by status.
    #[test]
    fn api_errors_are_app_errors() {
        use crate::common::source_scan::{production_lines, rust_sources};
        const SUCCESS: &[&str] = &[
            "OK", "CREATED", "ACCEPTED", "NO_CONTENT", "PARTIAL_CONTENT", "NOT_MODIFIED", "MULTI_STATUS",
            "FOUND", "SEE_OTHER", "TEMPORARY_REDIRECT", "PERMANENT_REDIRECT", "SWITCHING_PROTOCOLS",
        ];
        let status = r"(?:axum::)?(?:http::)?StatusCode";
        // A tuple, not a call: nothing callable right before the parenthesis.
        let tuple = regex::Regex::new(&format!(r"(?:^|[^\w!])\(\s*{status}::([A-Z_]+)\s*,")).unwrap();
        let bare = regex::Regex::new(&format!(
            r"(?:^|[^\w:]){status}::([A-Z_]+)\s*\.into_response\(\)|\bErr\({status}::([A-Z_]+)\)"
        ))
        .unwrap();
        let error_type = regex::Regex::new(&format!(r"\({status},\s*(?:String|&)")).unwrap();
        let mut found = Vec::new();
        for (rel, path) in rust_sources() {
            let in_api = ["src/api/", "src/ai_chat/", "src/bootstrap/"].iter().any(|dir| rel.starts_with(dir));
            // `fake_chat_server.rs` is a stand-in for the chat server in the
            // tests: it answers this app, its client, with the chat server's statuses.
            if !in_api || rel == "src/api/webdav.rs" || rel == "src/api/error.rs" || rel == "src/ai_chat/fake_chat_server.rs" {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            let lines = production_lines(&text);
            let joined: String = lines.iter().map(|(_, line)| *line).collect::<Vec<_>>().join("\n");
            let line_of = |offset: usize| lines[joined[..offset].matches('\n').count()].0 + 1;
            for capture in tuple.captures_iter(&joined).chain(bare.captures_iter(&joined)) {
                let name = capture.get(1).or_else(|| capture.get(2)).unwrap().as_str();
                if !SUCCESS.contains(&name) {
                    found.push(format!("{rel}:{}: {name}", line_of(capture.get(0).unwrap().start())));
                }
            }
            for hit in error_type.find_iter(&joined) {
                found.push(format!("{rel}:{}: {}", line_of(hit.start()), hit.as_str()));
            }
        }
        assert!(found.is_empty(), "answer these with AppError:\n{}", found.join("\n"));
    }

    #[test]
    fn a_status_without_a_code_of_its_own_falls_to_its_class() {
        assert_eq!(ErrorCode::for_status(StatusCode::IM_A_TEAPOT), ErrorCode::BadRequest);
        assert_eq!(ErrorCode::for_status(StatusCode::NOT_IMPLEMENTED), ErrorCode::Internal);
    }
}
