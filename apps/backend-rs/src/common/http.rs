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
    crate::common::env::env_optional_string("FS_INTERNAL_API_TOKEN")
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
    crate::common::env::env_optional_string("FS_AI_INTERNAL_API_TOKEN")
        .or_else(internal_api_token_from_env)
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
///
/// Redirects are not followed (security-review-2026-10-06.md SR-67). reqwest
/// follows them by default to any host and port, keeps `X-Internal-Token`
/// (only Authorization and Cookie are dropped across hosts) and, for 307/308,
/// sends the body again. An AI node that answered 3xx could so turn the
/// backend's own requests at the services on the main node's loopback. No
/// AI service redirects; a 3xx is now an error the caller sees.
pub fn ai_client_builder(internal_token: Option<&str>) -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .pool_idle_timeout(Duration::from_secs(60))
        .tcp_keepalive(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .default_headers(internal_token_headers(internal_token))
}

/// What a `Range` header asks of a body of `size` bytes: one byte range
/// (RFC 9110 14.1.2). Every range handler goes through this; five copies
/// disagreed on the suffix form and on reversed ranges (PA-110, PA-120).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ByteRange {
    /// No usable range: send the whole body with 200. Also the answer to
    /// what the RFC lets a server ignore — another unit, several ranges, a
    /// malformed or reversed range.
    Full,
    /// Bytes `start..=end`, for 206.
    Partial { start: u64, end: u64 },
    /// A range that selects nothing in this body, for 416.
    NotSatisfiable,
}

pub fn parse_byte_range(header: Option<&str>, size: u64) -> ByteRange {
    let Some(spec) = header.and_then(|value| value.trim().strip_prefix("bytes=")) else {
        return ByteRange::Full;
    };
    if spec.contains(',') {
        return ByteRange::Full;
    }
    let Some((first, last)) = spec.trim().split_once('-') else {
        return ByteRange::Full;
    };
    let (first, last) = (first.trim(), last.trim());
    if first.is_empty() {
        // `bytes=-N`: the last N bytes, all of them if N is larger.
        let Ok(suffix) = last.parse::<u64>() else {
            return ByteRange::Full;
        };
        if suffix == 0 || size == 0 {
            return ByteRange::NotSatisfiable;
        }
        return ByteRange::Partial { start: size.saturating_sub(suffix), end: size - 1 };
    }
    let Ok(start) = first.parse::<u64>() else {
        return ByteRange::Full;
    };
    let end = if last.is_empty() {
        u64::MAX
    } else {
        match last.parse::<u64>() {
            Ok(end) if end >= start => end,
            _ => return ByteRange::Full,
        }
    };
    if start >= size {
        return ByteRange::NotSatisfiable;
    }
    ByteRange::Partial { start, end: end.min(size - 1) }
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

    /// PA-110 / PA-120: the forms RFC 9110 gives, including the suffix and
    /// the cases a server answers with the whole body or 416.
    #[test]
    fn byte_ranges_follow_the_rfc() {
        use ByteRange::*;
        let range = |header: &str| parse_byte_range(Some(header), 10);
        assert_eq!(parse_byte_range(None, 10), Full);
        assert_eq!(range("bytes=2-5"), Partial { start: 2, end: 5 });
        assert_eq!(range("bytes=2-"), Partial { start: 2, end: 9 });
        assert_eq!(range("bytes=2-50"), Partial { start: 2, end: 9 });
        assert_eq!(range("bytes=-3"), Partial { start: 7, end: 9 }, "the last 3 bytes");
        assert_eq!(range("bytes=-30"), Partial { start: 0, end: 9 });
        assert_eq!(range("bytes=5-2"), Full, "reversed is invalid, so ignored");
        assert_eq!(range("bytes=0-1,4-5"), Full);
        assert_eq!(range("items=0-1"), Full);
        assert_eq!(range("bytes=x-1"), Full);
        assert_eq!(range("bytes=10-"), NotSatisfiable);
        assert_eq!(range("bytes=-0"), NotSatisfiable);
        assert_eq!(parse_byte_range(Some("bytes=-3"), 0), NotSatisfiable);
    }

    /// security-review-2026-10-06.md SR-67: a 307 from an AI service is
    /// handed back, not followed with the token and the body to wherever it
    /// points.
    #[tokio::test]
    async fn the_ai_client_does_not_follow_a_redirect() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        async fn server(response: String) -> (u16, Arc<AtomicUsize>) {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let hits = Arc::new(AtomicUsize::new(0));
            let counted = hits.clone();
            tokio::spawn(async move {
                while let Ok((mut stream, _)) = listener.accept().await {
                    counted.fetch_add(1, Ordering::SeqCst);
                    let response = response.clone();
                    tokio::spawn(async move {
                        let mut buffer = [0u8; 4096];
                        let _ = stream.read(&mut buffer).await;
                        let _ = stream.write_all(response.as_bytes()).await;
                        let _ = stream.shutdown().await;
                    });
                }
            });
            (port, hits)
        }

        let (inner, inner_hits) = server(
            "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok".to_string(),
        )
        .await;
        let (outer, _) = server(format!(
            "HTTP/1.1 307 Temporary Redirect\r\nLocation: http://127.0.0.1:{inner}/collections\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        ))
        .await;
        let client = ai_client_builder(Some("ai-token")).build().unwrap();
        let response = client
            .post(format!("http://127.0.0.1:{outer}/api/chat"))
            .body("{\"messages\":[]}")
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), reqwest::StatusCode::TEMPORARY_REDIRECT);
        assert_eq!(inner_hits.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn blank_token_yields_no_header() {
        assert!(internal_token_headers(None).is_empty());
        assert!(internal_token_headers(Some("   ")).is_empty());
    }
}
