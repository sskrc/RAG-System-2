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

/// Client builder for the services that are not AI services: SearXNG, Qdrant,
/// Collabora and the like. The same timeouts and no redirects as
/// [`ai_client_builder`], but no default headers. The AI client carries the AI
/// gateway's token in every request, and what these services are given they
/// can read, and use: a SearXNG that parses what an external search engine
/// sends, a Qdrant in its own container, or, where SearXNG points at an
/// instance outside, the operator of that instance (security-review-2026-10-10.md
/// SD-45). Qdrant gets its own `api-key` per request (`common::qdrant`).
pub fn support_client_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .pool_idle_timeout(Duration::from_secs(60))
        .tcp_keepalive(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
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

    /// SD-45: what the AI client carries (the AI gateway's token) goes to AI
    /// services only. A request to SearXNG, Qdrant or Collabora goes through
    /// the support client, which has no default header. The clients are told
    /// apart by what each sends to a server of its own, and by the files that
    /// use the AI client: a new one has to be added to the list on purpose, and
    /// none of its uses may be the statement of a call to a service that is not
    /// an AI service.
    #[tokio::test]
    async fn the_ai_token_goes_to_ai_services_only() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (seen_tx, mut seen_rx) = tokio::sync::mpsc::unbounded_channel::<String>();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let seen_tx = seen_tx.clone();
                tokio::spawn(async move {
                    let mut buffer = [0u8; 4096];
                    let read = stream.read(&mut buffer).await.unwrap_or(0);
                    let _ = seen_tx.send(String::from_utf8_lossy(&buffer[..read]).to_ascii_lowercase());
                    let _ = stream.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 0\r\nconnection: close\r\n\r\n").await;
                    let _ = stream.shutdown().await;
                });
            }
        });
        let url = format!("http://127.0.0.1:{port}/");
        let ai = ai_client_builder(Some("ai-gateway-token")).build().unwrap();
        let support = support_client_builder().build().unwrap();
        ai.get(&url).send().await.unwrap();
        assert!(seen_rx.recv().await.unwrap().contains("x-internal-token: ai-gateway-token"));
        support.get(&url).send().await.unwrap();
        let request = seen_rx.recv().await.unwrap();
        assert!(!request.contains("x-internal-token") && !request.contains("ai-gateway-token"), "{request}");
        // Qdrant's own key is the one thing it is given, per request.
        support.get(&url).header("api-key", "qdrant-key").send().await.unwrap();
        assert!(seen_rx.recv().await.unwrap().contains("api-key: qdrant-key"));
    }

    #[test]
    fn the_ai_client_is_used_for_ai_services_only() {
        // The files that talk to AI services (the AI worker, Ollama and the
        // gateway, whisper, the LLM endpoints) with the AI client.
        const AI_SERVICE_FILES: &[&str] = &[
            "ai_chat/attachments.rs",
            "ai_chat/media.rs",
            "ai_chat/ollama.rs",
            "ai_chat/provider.rs",
            "ai_chat/runtime.rs",
            "ai_chat/startup_benchmarks.rs",
            "ai_chat/status_payload.rs",
            "api/mod.rs",
            "api/service_health.rs",
            "api/test_support.rs",
            "common/http.rs",
            "common/photo_embedding.rs",
        ];
        // What is not an AI service: asked through `support_client`.
        const NOT_AI: &[&str] = &["qdrant", "searxng", "/healthz", "/hosting/discovery", "collabora"];
        fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    walk(&path, out);
                } else if path.extension().is_some_and(|extension| extension == "rs") {
                    out.push(path);
                }
            }
        }
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        walk(&root, &mut files);
        for file in files {
            let relative = file.strip_prefix(&root).unwrap().to_string_lossy().replace('\\', "/");
            let text = std::fs::read_to_string(&file).unwrap();
            let lines: Vec<&str> = text.lines().collect();
            for (index, line) in lines.iter().enumerate() {
                if !line.contains("ai_client") || line.contains("ai_client_builder") || line.contains("PhotoIndexAiClient") {
                    continue;
                }
                // The workers' own AI client type is not the state's.
                if relative.starts_with("workers/photo_index_worker") {
                    continue;
                }
                assert!(
                    AI_SERVICE_FILES.contains(&relative.as_str()),
                    "{relative}:{} uses the AI client, which carries the AI token; a service that is not an AI service takes `support_client`, and a new AI file goes in the list: {line}",
                    index + 1
                );
                let window = lines[index.saturating_sub(2)..(index + 7).min(lines.len())].join("\n").to_ascii_lowercase();
                // The definitions and the test list of this file name them.
                if relative == "common/http.rs" || relative == "api/mod.rs" || relative == "api/test_support.rs" {
                    continue;
                }
                // The probes name Qdrant and Collabora; which client each gets is
                // the match below.
                if relative == "api/service_health.rs" {
                    assert!(
                        text.contains("Probe::HttpOk(_) => state.support_client.get(probe_url)"),
                        "the plain HTTP probes (Collabora, Qdrant, the embedding server) go through the support client"
                    );
                    continue;
                }
                for word in NOT_AI {
                    assert!(!window.contains(word), "{relative}:{} sends the AI client to {word}: {line}", index + 1);
                }
            }
        }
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
