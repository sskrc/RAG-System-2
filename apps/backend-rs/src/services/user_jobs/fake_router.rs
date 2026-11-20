//! A stand-in for AI-Router, for the tests of the jobs that run on it
//! (file-jobs-on-ai-router-2026-11-01.md, step C4): the routes the jobs use
//! (`/v1/jobs`, `/v1/audio/speech`, `/v1/images/generations`,
//! `/v1/chat/completions`) over HTTP, as AI-Router answers them
//! (ai-router.md in AI-Router's repository), with what each call was given kept for the test to
//! look at, and the misbehaviours a test turns on with [`FakeRouter::set`].
//!
//! The router's own work is tried in `ai-router`'s tests; here it is only
//! what the app does with its answers.

use ai_contract::testing::{png_bytes, wav_bytes, SAMPLE_SCORE};
use axum::extract::{Multipart, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::Json;
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;

/// The token the fake takes: a call with any other is a 401.
pub const TOKEN: &str = "air_fake";

#[derive(Debug, Clone)]
pub struct Behavior {
    /// How many progress parts (20 ms apart) a job sends before its outputs: a
    /// large number is a job that does not end in the time a test waits.
    pub polls_to_finish: u32,
    /// Jobs fail with this code instead of finishing.
    pub fail_code: Option<&'static str>,
    /// The failure comes after the outputs were sent (a router does not do this
    /// itself; what a caller does with files that came before a failure).
    pub fail_after_outputs: bool,
    /// The parts a job sends before its progress, as the router writes them
    /// (`{"type": "progress", "state": "queued", "ahead": 2}`).
    pub states: Vec<Value>,
    /// `POST /v1/jobs` is refused with this status and code.
    pub refuse_jobs: Option<(u16, &'static str)>,
    /// Speech, pictures and chat are refused with this status and code.
    pub refuse_calls: Option<(u16, &'static str)>,
    /// What a finished job tells the user.
    pub warnings: Vec<&'static str>,
    /// The outputs of a finished job, in place of what its kind makes: (name,
    /// content type, bytes).
    pub outputs: Option<Vec<(String, String, Vec<u8>)>>,
    /// The replies of the chat, in order; the last is repeated.
    pub replies: Vec<String>,
    /// The router holds the job's answer (its head) for ever: only a caller that
    /// goes away (a cancel, a time) ends it, which [`FakeRouter::jobs_cut`] counts.
    pub hold_job_answer: bool,
    /// The chat answers the numbered lines it was asked to translate, upper-cased
    /// (what a subtitle translation reads), in place of `replies`.
    pub echo_upper: bool,
    /// The chat takes this long to answer.
    pub chat_delay_ms: u64,
    /// The picture call takes this long to answer.
    pub image_delay_ms: u64,
    /// A streamed reading (`stream: true`) is refused with `502 upstream_error`, as a
    /// `tts-wrapper` whose wrapper has no `/tts/stream` is.
    pub speech_no_stream: bool,
    /// A streamed reading breaks off after its first piece.
    pub speech_breaks: bool,
    /// A streamed reading is not a WAV.
    pub speech_not_wav: bool,
}

impl Default for Behavior {
    fn default() -> Self {
        Self {
            polls_to_finish: 2,
            fail_code: None,
            fail_after_outputs: false,
            states: Vec::new(),
            refuse_jobs: None,
            refuse_calls: None,
            warnings: Vec::new(),
            outputs: None,
            replies: vec!["ok".to_string()],
            hold_job_answer: false,
            echo_upper: false,
            chat_delay_ms: 0,
            image_delay_ms: 0,
            speech_no_stream: false,
            speech_breaks: false,
            speech_not_wav: false,
        }
    }
}

/// One call the fake took: its JSON body (or the form's fields) and the
/// class it was asked in (`X-AI-Priority`, or a job's `priority`).
#[derive(Debug, Clone)]
pub struct Call {
    pub body: Value,
    pub class: Option<String>,
}

#[derive(Default)]
struct Inner {
    behavior: Mutex<Behavior>,
    /// The calls of each route (`jobs`, `speech`, `images`, `chat`), in order.
    calls: Mutex<HashMap<&'static str, Vec<Call>>>,
    /// The bytes of the files put in the jobs' requests, in order.
    uploads: Mutex<Vec<Vec<u8>>>,
    created: tokio::sync::Notify,
    /// How many jobs were cut before they were over (the caller went away).
    jobs_cut: std::sync::atomic::AtomicUsize,
    /// How many picture calls were cut before they were answered (the caller went away).
    images_cut: std::sync::atomic::AtomicUsize,
}

/// A running fake router.
#[derive(Clone)]
pub struct FakeRouter {
    pub url: String,
    inner: Arc<Inner>,
}

impl FakeRouter {
    pub async fn start() -> Self {
        let inner = Arc::new(Inner::default());
        let app = axum::Router::new()
            .route("/v1/jobs", post(create_job))
            .route("/v1/audio/speech", post(speech))
            .route("/v1/images/generations", post(images))
            .route("/v1/chat/completions", post(chat))
            .layer(axum::extract::DefaultBodyLimit::disable())
            .with_state(inner.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("a port for the fake router");
        let address = listener.local_addr().expect("the fake router's address");
        tokio::spawn(async move { axum::serve(listener, app).await });
        Self { url: format!("http://{address}"), inner }
    }

    /// The client the app makes of this router (the token it takes).
    pub fn client(&self) -> ai_router_client::RouterClient {
        ai_router_client::RouterClient::of(&crate::common::http::Clients::new(None).unwrap().ai, &self.url, TOKEN).expect("a client")
    }

    /// The settings of an app that uses this router.
    pub fn attach(&self, settings: &crate::stores::settings_store::SettingsStore) {
        let mut layer = settings.stored();
        layer.ai_router_url = Some(self.url.clone());
        layer.ai_router_token = Some(TOKEN.to_string());
        settings.save(&layer).unwrap();
    }

    pub fn set(&self, behavior: Behavior) {
        *self.inner.behavior.lock() = behavior;
    }

    /// The calls of `route` so far.
    pub fn calls(&self, route: &str) -> Vec<Call> {
        self.inner.calls.lock().get(route).cloned().unwrap_or_default()
    }

    pub fn last(&self, route: &str) -> Option<Call> {
        self.calls(route).pop()
    }

    /// How many jobs were cut before they were over: the caller went away.
    pub fn jobs_cut(&self) -> usize {
        self.inner.jobs_cut.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// The bytes of the files the jobs were given, in order.
    pub fn uploads(&self) -> Vec<Vec<u8>> {
        self.inner.uploads.lock().clone()
    }

    /// Wait until a job was asked for (its answer may be held).
    pub async fn job_made(&self) {
        self.inner.created.notified().await;
    }
}

fn refuse(status: u16, code: &str) -> Response {
    (StatusCode::from_u16(status).unwrap(), Json(json!({"type": "error", "error": {"type": "invalid_request_error", "code": code, "message": code}}))).into_response()
}

/// The token checked and the call kept.
fn admit(inner: &Inner, headers: &HeaderMap, route: &'static str, body: Value) -> Result<(), Response> {
    if headers.get("authorization").and_then(|value| value.to_str().ok()) != Some(format!("Bearer {TOKEN}").as_str()) {
        return Err(refuse(401, "invalid_token"));
    }
    // The class is the header's, or the body's `priority` (a job names it there).
    let class = headers.get("x-ai-priority").and_then(|value| value.to_str().ok()).map(str::to_string).or_else(|| body["priority"].as_str().map(str::to_string));
    inner.calls.lock().entry(route).or_default().push(Call { body, class });
    Ok(())
}

/// What a job of `kind` makes of its `params`, as the router names it
/// (ai-router.md in AI-Router's repository, the jobs): (name, content type, bytes).
fn outputs_of(kind: &str, params: &Value) -> Vec<(String, String, Vec<u8>)> {
    match kind {
        "separation" => {
            let stems: Vec<String> = params["stems"].as_array().map(|stems| stems.iter().filter_map(|stem| stem.as_str().map(str::to_string)).collect()).unwrap_or_else(|| vec!["vocals".to_string(), "instrumental".to_string()]);
            stems.into_iter().map(|stem| (format!("{stem}.wav"), "audio/wav".to_string(), wav_bytes(24_000))).collect()
        }
        "upscale" => vec![("input-x2.png".to_string(), "image/png".to_string(), png_bytes(16, 12))],
        "music" | "cover" => {
            let mut outputs = Vec::new();
            let only_score = params["only_score"].as_bool().unwrap_or(false);
            if !only_score {
                outputs.push(("music-1.wav".to_string(), "audio/wav".to_string(), wav_bytes(72_000)));
            }
            if matches!(params["plan"].as_str(), Some("full" | "melody")) || only_score || kind == "cover" {
                let score = params["score"].as_str().unwrap_or(SAMPLE_SCORE);
                outputs.push(("score-1.abc".to_string(), "text/vnd.abc".to_string(), score.as_bytes().to_vec()));
            }
            outputs
        }
        _ => Vec::new(),
    }
}

/// What a job's stream does when the caller goes away before it is over.
struct Cut {
    inner: Arc<Inner>,
    over: bool,
}

impl Cut {
    fn finish(&mut self) {
        self.over = true;
    }
}

impl Drop for Cut {
    fn drop(&mut self) {
        if !self.over {
            self.inner.jobs_cut.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        }
    }
}

async fn create_job(State(inner): State<Arc<Inner>>, headers: HeaderMap, mut form: Multipart) -> Response {
    let (mut spec, mut input) = (Value::Null, None);
    while let Ok(Some(field)) = form.next_field().await {
        match field.name() {
            Some("spec") => spec = serde_json::from_slice(&field.bytes().await.unwrap_or_default()).unwrap_or(Value::Null),
            Some("input") => input = Some(field.bytes().await.unwrap_or_default().to_vec()),
            _ => {}
        }
    }
    if let Err(refused) = admit(&inner, &headers, "jobs", spec.clone()) {
        return refused;
    }
    let behavior = inner.behavior.lock().clone();
    if let Some((status, code)) = behavior.refuse_jobs {
        return refuse(status, code);
    }
    if let Some(bytes) = input {
        inner.uploads.lock().push(bytes);
    }
    let kind = spec["kind"].as_str().unwrap_or("").to_string();
    let made = behavior.outputs.clone().unwrap_or_else(|| outputs_of(&kind, &spec["params"]));
    // Counted as cut unless it is over: a caller that goes away drops this future, or the stream.
    let guard = Cut { inner: inner.clone(), over: false };
    inner.created.notify_one();
    if behavior.hold_job_answer {
        std::future::pending::<()>().await;
    }
    let boundary = format!("fake-{}", uuid::Uuid::new_v4().simple());
    let event = |value: Value| format!("--{boundary}\r\nContent-Type: application/json\r\n\r\n{value}\r\n").into_bytes();
    let mut parts: Vec<(std::time::Duration, Vec<u8>)> = Vec::new();
    let pause = std::time::Duration::from_millis(20);
    for state in &behavior.states {
        parts.push((pause, event(state.clone())));
    }
    for at in 0..behavior.polls_to_finish {
        let progress = f64::from(at + 1) / f64::from(behavior.polls_to_finish.max(1));
        parts.push((pause, event(json!({"type": "progress", "state": "running", "stage": "working", "progress": progress}))));
    }
    let failure = behavior.fail_code.map(|code| event(json!({"type": "failed", "error": {"code": code, "message": code}})));
    if failure.is_none() || behavior.fail_after_outputs {
        for (name, mime, bytes) in made {
            let mut head = format!("--{boundary}\r\nContent-Type: {mime}\r\nContent-Disposition: attachment; name=\"{name}\"; filename=\"{name}\"\r\nX-AI-Output-Meta: ").into_bytes();
            head.extend_from_slice(json!({"name": name, "mime_type": mime, "bytes": bytes.len()}).to_string().as_bytes());
            head.extend_from_slice(b"\r\n\r\n");
            parts.push((std::time::Duration::ZERO, head));
            parts.push((std::time::Duration::ZERO, bytes));
            parts.push((std::time::Duration::ZERO, b"\r\n".to_vec()));
        }
    }
    match failure {
        Some(failure) => parts.push((std::time::Duration::ZERO, failure)),
        None => {
            let mut done = json!({"type": "done"});
            if !behavior.warnings.is_empty() {
                done["warnings"] = json!(behavior.warnings);
            }
            parts.push((std::time::Duration::ZERO, event(done)));
        }
    }
    parts.push((std::time::Duration::ZERO, format!("--{boundary}--\r\n").into_bytes()));
    let body = futures::stream::unfold((parts.into_iter(), guard), |(mut parts, mut guard)| async move {
        let Some((wait, bytes)) = parts.next() else {
            guard.finish();
            return None;
        };
        tokio::time::sleep(wait).await;
        Some((Ok::<_, std::convert::Infallible>(axum::body::Bytes::from(bytes)), (parts, guard)))
    });
    Response::builder().header("content-type", format!("multipart/mixed; boundary={boundary}")).body(axum::body::Body::from_stream(body)).unwrap()
}

async fn speech(State(inner): State<Arc<Inner>>, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    if let Err(refused) = admit(&inner, &headers, "speech", body.clone()) {
        return refused;
    }
    let behavior = inner.behavior.lock().clone();
    if let Some((status, code)) = behavior.refuse_calls {
        return refuse(status, code);
    }
    let samples = body["input"].as_str().map_or(0, |text| text.chars().count() as u32 * 2_400);
    if body["stream"] != true {
        return ([("content-type", "audio/wav")], wav_bytes(samples)).into_response();
    }
    if behavior.speech_no_stream {
        return refuse(502, "upstream_error");
    }
    if behavior.speech_not_wav {
        return ([("content-type", "audio/wav")], b"ID3 not a wav at all, but long enough to be a head of one".to_vec()).into_response();
    }
    // As a `tts-wrapper` row streams a reading of several pieces: the head says no length
    // (`0xFFFFFFFF`), and the sound comes in pieces.
    let mut wav = wav_bytes(samples);
    wav[4..8].copy_from_slice(&u32::MAX.to_le_bytes());
    wav[40..44].copy_from_slice(&u32::MAX.to_le_bytes());
    let (head, sound) = wav.split_at(44);
    let mut pieces: Vec<Vec<u8>> = vec![head.to_vec()];
    // Odd lengths, so a screen is seen to carry a half sample from one piece to the next.
    pieces.extend(sound.chunks(sound.len().div_ceil(3).max(1) | 1).map(<[u8]>::to_vec));
    let breaks = behavior.speech_breaks;
    let body = futures::stream::unfold((pieces.into_iter(), 0usize), move |(mut pieces, sent)| async move {
        let piece = pieces.next()?;
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        if breaks && sent >= 2 {
            return Some((Err(std::io::Error::other("cut")), (pieces, sent + 1)));
        }
        Some((Ok::<_, std::io::Error>(axum::body::Bytes::from(piece)), (pieces, sent + 1)))
    });
    Response::builder().header("content-type", "audio/wav").body(axum::body::Body::from_stream(body)).unwrap()
}

async fn images(State(inner): State<Arc<Inner>>, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    if let Err(refused) = admit(&inner, &headers, "images", body.clone()) {
        return refused;
    }
    if let Some((status, code)) = inner.behavior.lock().refuse_calls {
        return refuse(status, code);
    }
    // Counted as cut unless it is answered: a caller that goes away drops this future.
    struct Cut<'a>(&'a Inner, bool);
    impl Drop for Cut<'_> {
        fn drop(&mut self) {
            if !self.1 {
                self.0.images_cut.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }
        }
    }
    let mut guard = Cut(&inner, false);
    let delay = inner.behavior.lock().image_delay_ms;
    tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
    use base64::Engine as _;
    let (width, height) = body["size"].as_str().and_then(|size| size.split_once('x')).map_or((64, 64), |(w, h)| (w.parse().unwrap_or(64), h.parse().unwrap_or(64)));
    let count = body["n"].as_u64().unwrap_or(1);
    let png = png_bytes(width, height);
    guard.1 = true;
    let encoded = base64::engine::general_purpose::STANDARD.encode(&png);
    Json(json!({"created": 0, "data": (0..count).map(|_| json!({"b64_json": encoded})).collect::<Vec<_>>()})).into_response()
}

async fn chat(State(inner): State<Arc<Inner>>, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    if let Err(refused) = admit(&inner, &headers, "chat", body) {
        return refused;
    }
    if let Some((status, code)) = inner.behavior.lock().refuse_calls {
        return refuse(status, code);
    }
    let (replies, echo_upper, delay) = {
        let behavior = inner.behavior.lock();
        (behavior.replies.clone(), behavior.echo_upper, behavior.chat_delay_ms)
    };
    tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
    let asked = inner.calls.lock().get("chat").map_or(1, Vec::len);
    let reply = if echo_upper {
        let last = inner.calls.lock().get("chat").and_then(|calls| calls.last().cloned()).map(|call| call.body).unwrap_or_default();
        let user = last["messages"][1]["content"].as_str().unwrap_or_default();
        let lines: Vec<String> = user.split("Translate into").nth(1).unwrap_or_default().lines().skip(1).filter(|line| !line.is_empty()).map(str::to_uppercase).collect();
        lines.join("\n")
    } else {
        replies.get(asked - 1).or(replies.last()).cloned().unwrap_or_default()
    };
    Json(json!({"id": "c", "object": "chat.completion", "model": "m", "choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": reply}}]})).into_response()
}
