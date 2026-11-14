//! What a call to the chat server can fail with (ai-chat's `chat-protocol.md` 8).

use std::fmt;

pub type Result<T> = std::result::Result<T, Error>;

/// Why a call did not give its answer. Nothing in it is the server's address or
/// a token: the words go to logs and screens.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Error {
    /// The server did not answer: the connection, the name, the time.
    Unreachable(String),
    /// The server answered with an error. `code` is its own (`model_down`,
    /// `invalid_token`, ...), the thing to decide by; empty for an answer that was
    /// not the server's error shape (a proxy's page).
    Status { status: u16, code: String, retry_after_seconds: Option<u64> },
    /// The server answered, but not with what this client reads.
    Unreadable(String),
}

impl Error {
    /// The server's code of the error, when it gave one.
    pub fn code(&self) -> Option<&str> {
        match self {
            Error::Status { code, .. } if !code.is_empty() => Some(code),
            _ => None,
        }
    }

    pub fn status(&self) -> Option<u16> {
        match self {
            Error::Status { status, .. } => Some(*status),
            _ => None,
        }
    }

    /// How long the server said to wait before asking again (`Retry-After`), when it said.
    pub fn retry_after(&self) -> Option<std::time::Duration> {
        match self {
            Error::Status { retry_after_seconds: Some(seconds), .. } => Some(std::time::Duration::from_secs(*seconds)),
            _ => None,
        }
    }

    pub fn is_unreachable(&self) -> bool {
        matches!(self, Error::Unreachable(_))
    }

    /// Whether the token is not one the server takes (a wrong, a revoked or an
    /// ended one: the server says the same of all of them).
    pub fn is_invalid_token(&self) -> bool {
        self.status() == Some(401)
    }

    /// Whether asking again later may go through (ai-chat's `chat-protocol.md` 8, the
    /// table of the temporary statuses): the status decides, not the code.
    pub fn is_temporary(&self) -> bool {
        match self {
            Error::Unreachable(_) => true,
            Error::Status { status, .. } => matches!(status, 408 | 429 | 502 | 503 | 504),
            Error::Unreadable(_) => false,
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Unreachable(error) => write!(f, "the chat server did not answer: {error}"),
            Error::Status { status, code, .. } if code.is_empty() => write!(f, "the chat server answered HTTP {status}"),
            Error::Status { status, code, .. } => write!(f, "the chat server answered HTTP {status} ({code})"),
            Error::Unreadable(error) => write!(f, "the chat server's answer could not be read: {error}"),
        }
    }
}

impl std::error::Error for Error {}

/// The code in an error body (`{"error": {"code": "..."}}`), when it has one. A
/// code is a short word of the server's: anything else (a proxy's page that
/// happens to be JSON, a value that echoes the request) is no code.
pub(super) fn code_of(body: &[u8]) -> String {
    serde_json::from_slice::<serde_json::Value>(body)
        .ok()
        .and_then(|value| value.pointer("/error/code").and_then(|code| code.as_str()).map(str::to_string))
        .filter(|code| !code.is_empty() && code.len() <= 64 && code.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_'))
        .unwrap_or_default()
}

/// `Retry-After`, read as the protocol says: whole seconds from 0 to a day, and
/// anything else (a date, a fraction, a sign) as not said.
pub(super) fn retry_after_of(headers: &reqwest::header::HeaderMap) -> Option<u64> {
    let value = headers.get(reqwest::header::RETRY_AFTER)?.to_str().ok()?;
    if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    value.parse::<u64>().ok().filter(|seconds| *seconds <= 86_400)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_status_says_whether_to_ask_again() {
        let status = |status: u16| Error::Status { status, code: String::new(), retry_after_seconds: None };
        for temporary in [408, 429, 502, 503, 504] {
            assert!(status(temporary).is_temporary(), "{temporary}");
        }
        for lasting in [400, 401, 403, 404, 409, 413, 424, 500, 507] {
            assert!(!status(lasting).is_temporary(), "{lasting}");
        }
        assert!(Error::Unreachable("refused".into()).is_temporary() && !Error::Unreadable("x".into()).is_temporary());
        assert!(status(401).is_invalid_token() && !status(403).is_invalid_token());
    }

    /// A code is the server's short word; a body that says something else in its
    /// place (what was sent, a sentence) is not passed on as one.
    #[test]
    fn a_code_is_a_short_word_of_the_servers() {
        assert_eq!(code_of(br#"{"type":"error","error":{"type":"not_found_error","code":"model_not_found","message":"model_not_found"}}"#), "model_not_found");
        assert_eq!(code_of(br#"{"error":{"code":"Bearer aic_SECRET"}}"#), "");
        assert_eq!(code_of(br#"{"error":{"code":"https://chat.example.com/k"}}"#), "");
        assert_eq!(code_of(b"<html>502</html>"), "");
    }

    #[test]
    fn retry_after_is_whole_seconds_up_to_a_day() {
        let of = |value: &str| {
            let mut headers = reqwest::header::HeaderMap::new();
            headers.insert(reqwest::header::RETRY_AFTER, value.parse().unwrap());
            retry_after_of(&headers)
        };
        assert_eq!((of("5"), of("0"), of("86400")), (Some(5), Some(0), Some(86_400)));
        for unsaid in ["86401", "1.5", "-1", "+1", "0x10", "1e3", "Wed, 21 Oct 2026 07:28:00 GMT", " 5"] {
            assert_eq!(of(unsaid), None, "{unsaid}");
        }
    }
}
