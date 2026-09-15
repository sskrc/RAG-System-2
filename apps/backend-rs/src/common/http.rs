//! Shared HTTP client construction for talking to AI services.
//!
//! Every AI endpoint (Ollama, yomitoku, face, clip, whisper) may sit behind
//! the AI gateway of a remote node, which rejects any request lacking
//! `X-Internal-Token`. Attaching the token as a default header on the client
//! means each call site — including Ollama calls, which never needed a token
//! locally — is gateway-ready without per-request plumbing. Sending the
//! header to a local service that ignores it is harmless.

use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use std::time::Duration;

pub const INTERNAL_TOKEN_HEADER: &str = "X-Internal-Token";

/// Upper bound for one non-streaming inference call. Generation can take
/// minutes, so this is deliberately generous — the point is only that a
/// wedged service eventually releases the caller instead of pinning the
/// request (and its runtime task) forever.
pub const INFERENCE_REQUEST_TIMEOUT: Duration = Duration::from_secs(600);

/// `FS_INTERNAL_API_TOKEN` from the environment, trimmed; `None` when unset
/// or blank.
pub fn internal_api_token_from_env() -> Option<String> {
    trimmed_env("FS_INTERNAL_API_TOKEN")
}

/// Credential shared with AI nodes, from `FS_AI_INTERNAL_API_TOKEN`.
///
/// Separate from [`internal_api_token_from_env`] because the two grant very
/// different things (remaining.md 12): the full internal token lets its bearer
/// pick any `X-User-ID`, so an AI node holding it means one compromised
/// inference box has admin access to every user's files. The AI token is only
/// accepted on a small allowlist of endpoints and never selects a uid.
///
/// Falls back to the shared token when unset so an existing deployment keeps
/// working; the separation only takes effect once the two differ.
pub fn ai_internal_api_token_from_env() -> Option<String> {
    trimmed_env("FS_AI_INTERNAL_API_TOKEN").or_else(internal_api_token_from_env)
}

fn trimmed_env(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// Default headers carrying the internal token (empty when no token).
pub fn internal_token_headers(internal_token: Option<&str>) -> HeaderMap {
    let mut headers = HeaderMap::new();
    if let Some(token) = internal_token.map(str::trim).filter(|t| !t.is_empty()) {
        if let Ok(value) = HeaderValue::from_str(token) {
            headers.insert(HeaderName::from_static("x-internal-token"), value);
        }
    }
    headers
}

/// Client builder pre-configured for AI service traffic: short connect
/// timeout, keep-alive pooling, and the internal token as a default header.
/// Callers add per-request timeouts (inference can legitimately take minutes).
pub fn ai_client_builder(internal_token: Option<&str>) -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .pool_idle_timeout(Duration::from_secs(60))
        .tcp_keepalive(Duration::from_secs(30))
        .default_headers(internal_token_headers(internal_token))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_header_is_attached_when_present() {
        let headers = internal_token_headers(Some(" secret "));
        assert_eq!(
            headers.get("x-internal-token").and_then(|v| v.to_str().ok()),
            Some("secret")
        );
    }

    #[test]
    fn blank_token_yields_no_header() {
        assert!(internal_token_headers(None).is_empty());
        assert!(internal_token_headers(Some("   ")).is_empty());
    }
}
