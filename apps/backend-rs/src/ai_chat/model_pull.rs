//! Streaming `ollama pull` with a process-wide progress registry
//! (ollama-pull-progress-in-chat-2026-09-20.md).
//!
//! A chat turn on an Ollama row whose model is not on the server pulls it
//! first (`ensure_ollama_model_available`). That used to be one blocking
//! `stream: false` request, so for the minutes (or hour) it took, the only
//! thing the user saw was "loading the model". The pull now streams Ollama's
//! NDJSON progress and publishes the latest line here, keyed by
//! `(base_url, model)`; the chat's status poller reads it and reports
//! `model_downloading` with `completed` / `total` bytes instead.
//!
//! The registry is a static, like the `/api/show` cache next to it, because
//! the pull can start from several places (the chat call, the vision check,
//! the retry after a "model not found" `/api/chat`) and none of them holds
//! the SSE channel.

use super::*;

/// How long to wait for the next progress line before giving up. Ollama
/// prints progress many times a second while downloading; the only quiet
/// stretch is the sha256 verification of a finished blob, which takes well
/// under this on any disk. There is no cap on the whole pull: a slow link
/// that keeps making progress is allowed to finish.
const PULL_IDLE_TIMEOUT_SECONDS: u64 = 300;
/// Ollama answers `200` and starts streaming before it has resolved the
/// manifest, so the headers arrive quickly or the server is unreachable.
const PULL_CONNECT_TIMEOUT_SECONDS: u64 = 30;
/// The longest progress line taken before the pull is given up. A line is a
/// status, a digest and two counters, a few hundred bytes; an `error` line
/// carries one message. A line that never ends would otherwise grow in the
/// root backend until it ran out of memory (security-review-2026-10-12.md
/// SE-61). The pull as a whole needs no cap: each line is parsed and dropped.
const PULL_LINE_MAX_BYTES: usize = 64 * 1024;

/// The latest progress line of a pull. `total` / `completed` are the bytes
/// of the blob (layer) being fetched, as `ollama pull` itself shows them,
/// not of the whole model.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct PullProgress {
    pub status: String,
    pub digest: Option<String>,
    pub total: Option<u64>,
    pub completed: Option<u64>,
}

/// The pulls running now, by (Ollama, model). In the chat's state, with the
/// answers of `/api/show` (`OllamaModels`).
pub(super) type PullRegistry = std::sync::Mutex<HashMap<(String, String), PullProgress>>;

fn pull_key(base_url: &str, model: &str) -> (String, String) {
    (
        base_url.trim().trim_end_matches('/').to_string(),
        model.trim().to_string(),
    )
}

/// The pull of `model` on `base_url` that is running right now, if any.
pub(super) fn active_pull(pulls: &PullRegistry, base_url: &str, model: &str) -> Option<PullProgress> {
    pulls
        .lock()
        .ok()
        .and_then(|pulls| pulls.get(&pull_key(base_url, model)).cloned())
}

/// Registry entry for one pull; removed when dropped, so a cancelled chat
/// request (future dropped) or an error leaves nothing behind.
struct PullRegistration<'a> {
    pulls: &'a PullRegistry,
    key: (String, String),
}

impl<'a> PullRegistration<'a> {
    fn start(registry: &'a PullRegistry, base_url: &str, model: &str) -> Self {
        let key = pull_key(base_url, model);
        if let Ok(mut pulls) = registry.lock() {
            pulls.insert(
                key.clone(),
                PullProgress {
                    status: "connecting".to_string(),
                    digest: None,
                    total: None,
                    completed: None,
                },
            );
        }
        Self { pulls: registry, key }
    }

    fn update(&self, progress: PullProgress) {
        if let Ok(mut pulls) = self.pulls.lock() {
            pulls.insert(self.key.clone(), progress);
        }
    }
}

impl Drop for PullRegistration<'_> {
    fn drop(&mut self) {
        if let Ok(mut pulls) = self.pulls.lock() {
            pulls.remove(&self.key);
        }
    }
}

/// `POST /api/pull` with `stream: true`, publishing each progress line to
/// the registry. `Ok` once Ollama reports `success`.
pub(super) async fn pull_model_streaming(
    pulls: &PullRegistry,
    client: &reqwest::Client,
    base_url: &str,
    model: &str,
) -> Result<(), String> {
    let registration = PullRegistration::start(pulls, base_url, model);
    let request = client
        .post(ollama_url(base_url, "/api/pull"))
        .json(&json!({"model": model, "stream": true}))
        .send();
    let response = match tokio::time::timeout(
        Duration::from_secs(PULL_CONNECT_TIMEOUT_SECONDS),
        request,
    )
    .await
    {
        Err(_) => {
            return Err(format!(
                "ollama pull failed for {model}: no answer from {base_url} within {PULL_CONNECT_TIMEOUT_SECONDS}s"
            ))
        }
        Ok(Err(error)) => return Err(format!("ollama pull failed for {model}: {error}")),
        Ok(Ok(response)) => response,
    };
    let status = response.status();
    if !status.is_success() {
        let body = crate::common::http::read_error_body(response).await;
        let detail = ollama_error_text(&body);
        return Err(if detail.is_empty() {
            format!("ollama pull failed for {model}: HTTP {status}")
        } else {
            format!("ollama pull failed for {model}: HTTP {status}: {detail}")
        });
    }

    let mut body = response.bytes_stream();
    let mut buffer = crate::common::byte_lines::ByteLineBuffer::with_max_line(PULL_LINE_MAX_BYTES);
    let idle = Duration::from_secs(PULL_IDLE_TIMEOUT_SECONDS);
    loop {
        let chunk = match tokio::time::timeout(idle, body.next()).await {
            Err(_) => {
                return Err(format!(
                    "ollama pull failed for {model}: no progress for {PULL_IDLE_TIMEOUT_SECONDS}s"
                ))
            }
            Ok(None) => break,
            Ok(Some(Err(error))) => return Err(format!("ollama pull failed for {model}: {error}")),
            Ok(Some(Ok(bytes))) => bytes,
        };
        let lines = buffer
            .push(&chunk)
            .map_err(|error| format!("ollama pull failed for {model}: {error}"))?;
        for line in lines {
            if apply_pull_line(line.as_bytes(), &registration, model)? {
                return Ok(());
            }
        }
    }
    if let Some(line) = buffer.finish() {
        if apply_pull_line(line.as_bytes(), &registration, model)? {
            return Ok(());
        }
    }
    Err(format!(
        "ollama pull failed for {model}: Ollama closed the stream before reporting success"
    ))
}

/// One NDJSON line: publish progress, fail on `error`, `Ok(true)` on
/// `success`.
fn apply_pull_line(
    line: &[u8],
    registration: &PullRegistration,
    model: &str,
) -> Result<bool, String> {
    let text = String::from_utf8_lossy(line);
    let text = text.trim();
    if text.is_empty() {
        return Ok(false);
    }
    match parse_pull_line(text) {
        PullLine::Error(message) => Err(format!("ollama pull failed for {model}: {message}")),
        PullLine::Success => Ok(true),
        PullLine::Progress(progress) => {
            registration.update(progress);
            Ok(false)
        }
        PullLine::Other => Ok(false),
    }
}

#[derive(Debug, PartialEq)]
enum PullLine {
    Progress(PullProgress),
    Success,
    Error(String),
    /// Not JSON, or JSON with neither `status` nor `error`.
    Other,
}

/// Ollama's `/api/pull` stream: `{"status":"pulling manifest"}`,
/// `{"status":"pulling sha256:…","digest":"…","total":N,"completed":M}`,
/// `{"status":"verifying sha256 digest"}`, `{"status":"writing manifest"}`,
/// `{"status":"success"}`; or `{"error":"…"}` at any point (also mid-stream
/// with HTTP 200, since the headers went out first).
fn parse_pull_line(line: &str) -> PullLine {
    let Ok(payload) = serde_json::from_str::<Value>(line) else {
        return PullLine::Other;
    };
    if let Some(error) = payload.get("error").and_then(Value::as_str) {
        let error = error.trim();
        return PullLine::Error(if error.is_empty() {
            "Ollama reported an error".to_string()
        } else {
            error.to_string()
        });
    }
    let Some(status) = payload.get("status").and_then(Value::as_str) else {
        return PullLine::Other;
    };
    let status = status.trim();
    if status.eq_ignore_ascii_case("success") {
        return PullLine::Success;
    }
    PullLine::Progress(PullProgress {
        status: status.to_string(),
        digest: payload
            .get("digest")
            .and_then(Value::as_str)
            .map(str::to_string),
        total: payload.get("total").and_then(Value::as_u64),
        completed: payload.get("completed").and_then(Value::as_u64),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn progress(status: &str, digest: Option<&str>, total: Option<u64>, completed: Option<u64>) -> PullProgress {
        PullProgress {
            status: status.to_string(),
            digest: digest.map(str::to_string),
            total,
            completed,
        }
    }

    #[test]
    fn parses_ollama_pull_lines() {
        assert_eq!(
            parse_pull_line(r#"{"status":"pulling manifest"}"#),
            PullLine::Progress(progress("pulling manifest", None, None, None))
        );
        assert_eq!(
            parse_pull_line(
                r#"{"status":"pulling abc","digest":"sha256:abc","total":100,"completed":40}"#
            ),
            PullLine::Progress(progress("pulling abc", Some("sha256:abc"), Some(100), Some(40)))
        );
        assert_eq!(parse_pull_line(r#"{"status":"success"}"#), PullLine::Success);
        assert_eq!(
            parse_pull_line(r#"{"error":"pull model manifest: file does not exist"}"#),
            PullLine::Error("pull model manifest: file does not exist".to_string())
        );
        assert_eq!(parse_pull_line("not json"), PullLine::Other);
        assert_eq!(parse_pull_line(r#"{"digest":"x"}"#), PullLine::Other);
    }

    #[test]
    fn registration_publishes_progress_and_clears_on_drop() {
        let pulls = PullRegistry::default();
        let base_url = "http://registry-test:11434/";
        let model = "unit:test";
        assert_eq!(active_pull(&pulls, base_url, model), None);
        {
            let registration = PullRegistration::start(&pulls, base_url, model);
            assert_eq!(
                active_pull(&pulls, "http://registry-test:11434", " unit:test ")
                    .map(|p| p.status),
                Some("connecting".to_string())
            );
            let line = br#"{"status":"pulling abc","digest":"sha256:abc","total":10,"completed":3}"#;
            assert_eq!(apply_pull_line(line, &registration, model), Ok(false));
            assert_eq!(
                active_pull(&pulls, base_url, model),
                Some(progress("pulling abc", Some("sha256:abc"), Some(10), Some(3)))
            );
            assert_eq!(
                apply_pull_line(br#"{"status":"success"}"#, &registration, model),
                Ok(true)
            );
        }
        assert_eq!(active_pull(&pulls, base_url, model), None, "dropped registrations vanish");
    }

    #[test]
    fn error_lines_fail_the_pull_with_ollama_text() {
        let pulls = PullRegistry::default();
        let registration = PullRegistration::start(&pulls, "http://registry-test-2:11434", "x");
        let result = apply_pull_line(br#"{"error":"no space left"}"#, &registration, "x");
        assert_eq!(
            result,
            Err("ollama pull failed for x: no space left".to_string())
        );
        assert_eq!(apply_pull_line(b"   \n", &registration, "x"), Ok(false));
    }

    /// A stand-in Ollama whose `/api/pull` answers 200 with `body` (finite).
    async fn pull_server(body: Vec<u8>) -> String {
        use axum::routing::post;
        let app = axum::Router::new().route(
            "/api/pull",
            post(move || {
                let body = body.clone();
                async move {
                    axum::response::Response::builder()
                        .header("content-type", "application/x-ndjson")
                        .body(axum::body::Body::from(body))
                        .unwrap()
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{address}")
    }

    /// SE-61: a pull whose progress line never ends is cut off at the line
    /// limit, instead of piling the line up until the backend runs out of
    /// memory. The server sends 64 MiB with no newline and then holds the
    /// connection open.
    #[tokio::test]
    async fn an_endless_progress_line_is_cut_off_with_an_error() {
        let pulls = PullRegistry::default();
        use crate::common::http::endless_server;
        let server = endless_server::serve().await;
        let error = endless_server::within(pull_model_streaming(
            &pulls,
            &reqwest::Client::new(),
            &server.url,
            "endless:test",
        ))
        .await
        .unwrap_err();
        assert!(error.contains("longer than"), "{error}");
        server.assert_read_at_most(PULL_LINE_MAX_BYTES);
        assert_eq!(active_pull(&pulls, &server.url, "endless:test"), None);
    }

    /// A finite line past the limit is refused too, even when a `success`
    /// line follows it; the lines before it were applied.
    #[tokio::test]
    async fn a_progress_line_past_the_limit_fails_the_pull() {
        let pulls = PullRegistry::default();
        let mut body = br#"{"status":"pulling manifest"}"#.to_vec();
        body.push(b'\n');
        body.extend(std::iter::repeat_n(b'x', PULL_LINE_MAX_BYTES + 1));
        body.extend_from_slice(b"\n{\"status\":\"success\"}\n");
        let url = pull_server(body).await;
        let error = pull_model_streaming(&pulls, &reqwest::Client::new(), &url, "long:test")
            .await
            .unwrap_err();
        assert!(error.contains("longer than"), "{error}");
    }

    /// What Ollama really sends still works: lines of a few hundred bytes,
    /// `\r\n`, an unterminated last line, and a line of exactly the limit.
    #[tokio::test]
    async fn honest_progress_lines_still_finish_the_pull() {
        let pulls = PullRegistry::default();
        let mut body = Vec::new();
        for completed in 0..50u64 {
            body.extend_from_slice(
                format!(
                    "{{\"status\":\"pulling abc\",\"digest\":\"sha256:abc\",\"total\":50,\"completed\":{completed}}}\r\n"
                )
                .as_bytes(),
            );
        }
        // A line of exactly the limit (a long unknown field).
        let padding = PULL_LINE_MAX_BYTES - br#"{"pad":""}"#.len();
        body.extend_from_slice(format!("{{\"pad\":\"{}\"}}\n", "p".repeat(padding)).as_bytes());
        body.extend_from_slice(br#"{"status":"success"}"#);
        let url = pull_server(body).await;
        assert_eq!(
            pull_model_streaming(&pulls, &reqwest::Client::new(), &url, "ok:test").await,
            Ok(())
        );
    }
}
