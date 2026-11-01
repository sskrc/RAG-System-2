//! A stand-in for AI-Router, for the tests of the jobs that run on it
//! (file-jobs-on-ai-router-2026-11-01.md, step C4): the routes the jobs use
//! (`/v1/files`, `/v1/jobs`, `/v1/audio/speech`, `/v1/images/generations`,
//! `/v1/chat/completions`) over HTTP, as AI-Router answers them
//! (docs/ai-router.md), with what each call was given kept for the test to
//! look at, and the misbehaviours a test turns on with [`FakeRouter::set`].
//!
//! The router's own work is tried in `ai-router`'s tests; here it is only
//! what the app does with its answers.

use crate::common::ai_service_client::mock::{png_bytes, wav_bytes, SAMPLE_SCORE};
use axum::extract::{Multipart, Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Json;
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;

/// The token the fake takes: a call with any other is a 401.
pub const TOKEN: &str = "air_fake";

/// A file the fake keeps: its name, its content type and its bytes.
type Stored = (String, String, Vec<u8>);

#[derive(Debug, Clone)]
pub struct Behavior {
    /// How many answers a job is running for before it is done.
    pub polls_to_finish: u32,
    /// Jobs fail with this code instead of finishing.
    pub fail_code: Option<&'static str>,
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
    /// The router makes the job and holds its answer until [`FakeRouter::release`].
    pub hold_job_answer: bool,
    /// The chat answers the numbered lines it was asked to translate, upper-cased
    /// (what a subtitle translation reads), in place of `replies`.
    pub echo_upper: bool,
    /// The chat takes this long to answer.
    pub chat_delay_ms: u64,
    /// The picture call takes this long to answer.
    pub image_delay_ms: u64,
}

impl Default for Behavior {
    fn default() -> Self {
        Self {
            polls_to_finish: 2,
            fail_code: None,
            refuse_jobs: None,
            refuse_calls: None,
            warnings: Vec::new(),
            outputs: None,
            replies: vec!["ok".to_string()],
            hold_job_answer: false,
            echo_upper: false,
            chat_delay_ms: 0,
            image_delay_ms: 0,
        }
    }
}

struct Job {
    kind: String,
    polls: u32,
    /// (file id, name, content type, bytes), made with the job.
    outputs: Vec<(String, String, String, usize)>,
    warnings: Vec<&'static str>,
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
    files: Mutex<HashMap<String, Stored>>,
    jobs: Mutex<HashMap<String, Job>>,
    /// The calls of each route (`jobs`, `speech`, `images`, `chat`), in order.
    calls: Mutex<HashMap<&'static str, Vec<Call>>>,
    deleted_jobs: Mutex<Vec<String>>,
    deleted_files: Mutex<Vec<String>>,
    /// The bytes of the files put in it, in order.
    uploads: Mutex<Vec<Vec<u8>>>,
    created: tokio::sync::Notify,
    release: tokio::sync::Notify,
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
            .route("/v1/files", post(upload))
            .route("/v1/files/:id", get(file_info).delete(delete_file))
            .route("/v1/files/:id/content", get(file_content))
            .route("/v1/jobs", post(create_job).get(list_jobs))
            .route("/v1/jobs/:id", get(job).delete(delete_job))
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
        ai_router_client::RouterClient::of(&crate::common::http::Clients::new(None).unwrap(), &self.url, TOKEN).expect("a client")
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

    /// The jobs the router holds (not deleted).
    pub fn jobs(&self) -> usize {
        self.inner.jobs.lock().len()
    }

    /// The files in the router's store: what was put there and what jobs made.
    pub fn files(&self) -> usize {
        self.inner.files.lock().len()
    }

    pub fn deleted_jobs(&self) -> Vec<String> {
        self.inner.deleted_jobs.lock().clone()
    }

    /// The bytes of the files put in the store, in order.
    pub fn uploads(&self) -> Vec<Vec<u8>> {
        self.inner.uploads.lock().clone()
    }

    /// How many picture calls the caller cut before they were answered.
    pub fn images_cut(&self) -> usize {
        self.inner.images_cut.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// Wait until a job was made (its answer may be held).
    pub async fn job_made(&self) {
        self.inner.created.notified().await;
    }

    /// Let the held answer of a job go.
    pub fn release(&self) {
        self.inner.release.notify_one();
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

fn mime_of(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(b"fLaC") {
        "audio/flac"
    } else if bytes.starts_with(b"RIFF") {
        "audio/wav"
    } else if bytes.starts_with(b"\x89PNG") {
        "image/png"
    } else {
        "application/octet-stream"
    }
}

fn file_json(id: &str, name: &str, mime: &str, bytes: usize, purpose: &str) -> Value {
    json!({"id": id, "object": "file", "bytes": bytes, "created_at": 0, "expires_at": 3600, "filename": name, "purpose": purpose, "mime_type": mime, "kind": "audio", "sha256": "0"})
}

async fn upload(State(inner): State<Arc<Inner>>, headers: HeaderMap, mut form: Multipart) -> Response {
    if let Err(refused) = admit(&inner, &headers, "files", Value::Null) {
        return refused;
    }
    let mut stored = None;
    while let Ok(Some(field)) = form.next_field().await {
        if field.name() == Some("file") {
            let name = field.file_name().unwrap_or("file").to_string();
            let bytes = field.bytes().await.unwrap_or_default().to_vec();
            stored = Some((name, bytes));
        }
    }
    let Some((name, bytes)) = stored else {
        return refuse(400, "file_required");
    };
    let id = format!("file_{}", uuid::Uuid::new_v4().simple());
    let mime = mime_of(&bytes);
    let answer = file_json(&id, &name, mime, bytes.len(), "input");
    inner.uploads.lock().push(bytes.clone());
    inner.files.lock().insert(id, (name, mime.to_string(), bytes));
    Json(answer).into_response()
}

async fn file_info(State(inner): State<Arc<Inner>>, headers: HeaderMap, Path(id): Path<String>) -> Response {
    if let Err(refused) = admit(&inner, &headers, "file-infos", Value::Null) {
        return refused;
    }
    match inner.files.lock().get(&id) {
        Some((name, mime, bytes)) => Json(file_json(&id, name, mime, bytes.len(), "output")).into_response(),
        None => refuse(404, "file_not_found"),
    }
}

async fn delete_file(State(inner): State<Arc<Inner>>, headers: HeaderMap, Path(id): Path<String>) -> Response {
    if let Err(refused) = admit(&inner, &headers, "file-deletes", Value::Null) {
        return refused;
    }
    inner.deleted_files.lock().push(id.clone());
    match inner.files.lock().remove(&id) {
        Some(_) => Json(json!({"id": id, "object": "file", "deleted": true})).into_response(),
        None => refuse(404, "file_not_found"),
    }
}

async fn file_content(State(inner): State<Arc<Inner>>, headers: HeaderMap, Path(id): Path<String>) -> Response {
    if let Err(refused) = admit(&inner, &headers, "file-contents", Value::Null) {
        return refused;
    }
    match inner.files.lock().get(&id).cloned() {
        Some((_, mime, bytes)) => ([("content-type", mime)], bytes).into_response(),
        None => refuse(404, "file_not_found"),
    }
}

/// What a job of `kind` makes of its `params`, as the router names it
/// (docs/ai-router.md, the jobs): (name, content type, bytes).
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

async fn create_job(State(inner): State<Arc<Inner>>, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    if let Err(refused) = admit(&inner, &headers, "jobs", body.clone()) {
        return refused;
    }
    let behavior = inner.behavior.lock().clone();
    if let Some((status, code)) = behavior.refuse_jobs {
        return refuse(status, code);
    }
    let kind = body["kind"].as_str().unwrap_or("").to_string();
    if let Some(file_id) = body["input"]["file_id"].as_str() {
        if !inner.files.lock().contains_key(file_id) {
            return refuse(400, "file_not_found");
        }
    }
    let made = behavior.outputs.clone().unwrap_or_else(|| outputs_of(&kind, &body["params"]));
    let mut outputs = Vec::new();
    for (name, mime, bytes) in made {
        let id = format!("file_{}", uuid::Uuid::new_v4().simple());
        outputs.push((id.clone(), name.clone(), mime.clone(), bytes.len()));
        inner.files.lock().insert(id, (name, mime, bytes));
    }
    let id = format!("job_{}", uuid::Uuid::new_v4().simple());
    inner.jobs.lock().insert(id.clone(), Job { kind: kind.clone(), polls: 0, outputs, warnings: behavior.warnings.clone() });
    inner.created.notify_one();
    if behavior.hold_job_answer {
        inner.release.notified().await;
    }
    let mut answer = job_json(&inner, &id, 0, &behavior);
    answer["state"] = json!("queued");
    (StatusCode::ACCEPTED, Json(answer)).into_response()
}

fn job_json(inner: &Inner, id: &str, polls: u32, behavior: &Behavior) -> Value {
    let jobs = inner.jobs.lock();
    let Some(job) = jobs.get(id) else {
        return Value::Null;
    };
    let finished = polls >= behavior.polls_to_finish;
    let (state, outputs): (&str, Vec<Value>) = match (finished, behavior.fail_code) {
        (true, Some(_)) => ("failed", Vec::new()),
        (true, None) => (
            "done",
            job.outputs.iter().map(|(file_id, name, mime, bytes)| json!({"file_id": file_id, "name": name, "mime_type": mime, "bytes": bytes})).collect(),
        ),
        (false, _) => ("running", Vec::new()),
    };
    json!({
        "id": id, "object": "job", "kind": job.kind, "state": state,
        "progress": if finished { json!(1.0) } else { json!(f64::from(polls) / f64::from(behavior.polls_to_finish.max(1))) },
        "stage": if finished { Value::Null } else { json!("working") },
        "error": if state == "failed" { json!({"code": behavior.fail_code}) } else { Value::Null },
        "outputs": outputs, "warnings": if state == "done" { json!(job.warnings) } else { json!([]) },
        "created_at": 0, "expires_at": 3600,
    })
}

async fn list_jobs(State(inner): State<Arc<Inner>>, headers: HeaderMap) -> Response {
    if let Err(refused) = admit(&inner, &headers, "job-lists", Value::Null) {
        return refused;
    }
    let behavior = inner.behavior.lock().clone();
    let ids: Vec<(String, u32)> = inner.jobs.lock().iter().map(|(id, job)| (id.clone(), job.polls)).collect();
    let data: Vec<Value> = ids.iter().map(|(id, polls)| job_json(&inner, id, *polls, &behavior)).collect();
    Json(json!({"object": "list", "data": data, "has_more": false})).into_response()
}

async fn job(State(inner): State<Arc<Inner>>, headers: HeaderMap, Path(id): Path<String>) -> Response {
    if let Err(refused) = admit(&inner, &headers, "job-polls", Value::Null) {
        return refused;
    }
    let behavior = inner.behavior.lock().clone();
    let polls = {
        let mut jobs = inner.jobs.lock();
        let Some(job) = jobs.get_mut(&id) else {
            return refuse(404, "job_not_found");
        };
        job.polls += 1;
        job.polls
    };
    Json(job_json(&inner, &id, polls, &behavior)).into_response()
}

async fn delete_job(State(inner): State<Arc<Inner>>, headers: HeaderMap, Path(id): Path<String>) -> Response {
    if let Err(refused) = admit(&inner, &headers, "job-deletes", Value::Null) {
        return refused;
    }
    inner.deleted_jobs.lock().push(id.clone());
    let Some(job) = inner.jobs.lock().remove(&id) else {
        return refuse(404, "job_not_found");
    };
    for (file_id, ..) in job.outputs {
        inner.files.lock().remove(&file_id);
    }
    Json(json!({"id": id, "object": "job", "deleted": true})).into_response()
}

async fn speech(State(inner): State<Arc<Inner>>, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    if let Err(refused) = admit(&inner, &headers, "speech", body.clone()) {
        return refused;
    }
    if let Some((status, code)) = inner.behavior.lock().refuse_calls {
        return refuse(status, code);
    }
    let samples = body["input"].as_str().map_or(0, |text| text.chars().count() as u32 * 2_400);
    ([("content-type", "audio/wav")], wav_bytes(samples)).into_response()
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
    if body["response_format"] == "url" {
        // Kept in the store, as the router does for a caller that asks to keep them.
        let mut data = Vec::new();
        for at in 0..count {
            let id = format!("file_{}", uuid::Uuid::new_v4().simple());
            inner.files.lock().insert(id.clone(), (format!("image-{}.png", at + 1), "image/png".to_string(), png.clone()));
            data.push(json!({"url": format!("/v1/files/{id}/content"), "file_id": id}));
        }
        return Json(json!({"created": 0, "data": data})).into_response();
    }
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
