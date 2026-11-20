//! A stand-in for AI-Router, for the tests of what asks it: the index, the
//! search, the windows. It speaks the router's routes the index uses
//! (`capabilities`, windows, embeddings, chat, OCR, faces, CLIP, transcription)
//! with answers a test sets, and keeps a log of what was asked and how (class,
//! window, end user).
//!
//! Its token is the app's (`air_`): a short token (`airs_`) is no token to it,
//! as to AI-Router since the chat left it (ai-router-end-user-s2a-2026-11-14.md).
//! A request names the user it is for in `X-AI-End-User`; the compatible chat
//! refuses a name AI-Router would (`400 invalid_end_user`), and the routes that
//! do not read the header (transcription, as AI-Router's) take it as it comes.

use axum::extract::{Multipart, Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::Json;
use base64::Engine;
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::sync::Arc;

pub const TOKEN: &str = "air_good";

/// One request that reached the router.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Asked {
    pub route: String,
    /// `X-AI-Priority`.
    pub class: Option<String>,
    /// `X-AI-Window`.
    pub window: Option<String>,
    /// `X-AI-End-User`, as it came.
    pub end_user: Option<String>,
    /// How many inputs it carried (texts, images).
    pub inputs: usize,
}

/// What the router does, as a test sets it.
pub struct Script {
    pub capabilities: Value,
    pub embedding_model: String,
    pub dimension: usize,
    /// A window is given (`false`: 204, none free).
    pub grant_windows: bool,
    /// The next this many asks for a window are `204` (the room is taken by
    /// another model), then windows are given again.
    pub deny_windows: usize,
    /// How long an embedding takes to answer, in milliseconds (a model that
    /// is being loaded).
    pub embed_delay_ms: u64,
    pub window_row: String,
    /// The renewal says `yield` (`urgent`) from now on.
    pub yield_windows: bool,
    /// The renewal says there is no such window.
    pub lose_windows: bool,
    /// Every call under a window answers with this status.
    pub fail_with: Option<u16>,
    /// The router's code in that answer (`upstream_error` when none).
    pub fail_code: Option<String>,
    pub caption: String,
    pub transcript: String,
    /// What a streamed transcription says a window at a time; none: the transcript, in one.
    pub transcript_windows: Vec<String>,
    /// A streamed transcription breaks off after its first window.
    pub break_off: bool,
    /// Whether the last transcription asked for a stream, and whether what it was given was a PCM WAV.
    pub streamed: Option<bool>,
    pub heard_wav: Option<bool>,
    /// The `start` messages the dialogue route read, and how many frames of voice it was given.
    pub dialogue_starts: Vec<Value>,
    pub dialogue_frames: usize,
    pub asked: Vec<Asked>,
    pub opened: Vec<String>,
    pub closed: Vec<String>,
    pub renewals: usize,
    next_window: usize,
}

impl Script {
    /// A router that has a row of every kind the index uses, all up.
    pub fn new() -> Self {
        Self {
            capabilities: capabilities(&[("llm", "gemma", Some("gemma4:e4b")), ("embedding", "bge", Some("bge-m3")), ("ocr", "yomitoku", None), ("whisper", "whisper", None), ("faces", "face", None), ("clip", "clip", None)]),
            embedding_model: "bge-m3".to_string(),
            dimension: 8,
            grant_windows: true,
            deny_windows: 0,
            embed_delay_ms: 0,
            window_row: "bge".to_string(),
            yield_windows: false,
            lose_windows: false,
            fail_with: None,
            fail_code: None,
            caption: "a cat on a sofa".to_string(),
            transcript: "hello world".to_string(),
            transcript_windows: Vec::new(),
            break_off: false,
            streamed: None,
            heard_wav: None,
            dialogue_starts: Vec::new(),
            dialogue_frames: 0,
            asked: Vec::new(),
            opened: Vec::new(),
            closed: Vec::new(),
            renewals: 0,
            next_window: 0,
        }
    }
}

/// `GET /v1/capabilities` of a router with models to assign: one LLM row and a second, a bundle of rows
/// (one row to a caller).
pub(crate) fn llm_capabilities() -> Value {
    json!({
        "router": {"version": "0.1.0"},
        "token": {"id": "t", "name": "rag-system", "default_class": "interactive", "max_class": "batch",
                  "classes": ["interactive", "user_job", "batch"], "concurrency": {"interactive": 4, "user_job": 2, "batch": 2},
                  "rate_per_minute": 600, "external_providers": false, "jobs": true, "memo": false},
        "services": [{"kind": "llm", "state": "up", "rows": 2, "up": 2}],
        "rows": [{"id": "gemma", "service": "ollama", "kind": "llm", "state": "up", "external": false, "model": "gemma4:e4b", "label": "Gemma", "images": true, "context_length": 8192},
                 {"id": "assistant", "service": "ollama", "kind": "llm", "state": "up", "external": false, "model": "gemma4:e4b", "label": "アシスタント", "images": true, "context_length": 8192}]
    })
}

/// `GET /v1/capabilities` for rows `(kind, id, model)`, all up.
pub fn capabilities(rows: &[(&str, &str, Option<&str>)]) -> Value {
    let mut kinds: Vec<&str> = rows.iter().map(|row| row.0).collect();
    kinds.dedup();
    json!({
        "router": {"version": "0.1.0"},
        "token": {"id": "t", "name": "rag-system", "default_class": "interactive", "max_class": "batch",
                  "classes": ["interactive", "user_job", "batch"], "concurrency": {"interactive": 4, "user_job": 2, "batch": 2},
                  "rate_per_minute": 600, "external_providers": false, "jobs": true, "memo": false},
        "services": kinds.iter().map(|kind| json!({"kind": kind, "state": "up", "rows": 1, "up": 1})).collect::<Vec<_>>(),
        "rows": rows.iter().map(|(kind, id, model)| {
            let mut row = json!({"id": id, "service": id, "kind": kind, "state": "up", "external": false});
            if let Some(model) = model {
                row["model"] = json!(model);
            }
            if *kind == "llm" {
                row["images"] = json!(true);
            }
            row
        }).collect::<Vec<_>>(),
        "bundles": []
    })
}

pub struct FakeRouter {
    pub url: String,
    pub script: Arc<Mutex<Script>>,
}

impl FakeRouter {
    pub async fn start() -> Self {
        let script = Arc::new(Mutex::new(Script::new()));
        let app = axum::Router::new()
            .route("/v1/capabilities", get(capabilities_route))
            .route("/v1/embeddings", post(embeddings_route))
            .route("/v1/windows", post(open_window_route))
            .route("/v1/windows/:id/renew", post(renew_route))
            .route("/v1/windows/:id", delete(close_route))
            .route("/v1/chat/completions", post(chat_route))
            .route("/v1/ocr", post(ocr_route))
            .route("/v1/faces", post(images_route))
            .route("/v1/clip/image", post(images_route))
            .route("/v1/clip/text", post(clip_text_route))
            .route("/v1/audio/transcriptions", post(transcribe_route))
            .route("/v1/dialogue", get(dialogue_route))
            .with_state(script.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Self { url, script }
    }

    /// What was asked of one route, in order.
    pub fn asked(&self, route: &str) -> Vec<Asked> {
        self.script.lock().asked.iter().filter(|asked| asked.route == route).cloned().collect()
    }

    pub fn client(&self) -> ai_router_client::RouterClient {
        ai_router_client::RouterClient::of(&crate::common::http::Clients::new(None).unwrap().ai, &self.url, TOKEN).unwrap()
    }
}

type Shared = State<Arc<Mutex<Script>>>;

fn note(script: &Mutex<Script>, route: &str, headers: &HeaderMap, inputs: usize) {
    let header = |name: &str| headers.get(name).and_then(|value| value.to_str().ok()).map(str::to_string);
    script.lock().asked.push(Asked { route: route.to_string(), class: header("x-ai-priority"), window: header("x-ai-window"), end_user: header("x-ai-end-user"), inputs });
}

fn error(status: u16, code: &str) -> Response {
    (StatusCode::from_u16(status).unwrap(), Json(json!({"type": "error", "error": {"type": "error", "code": code}}))).into_response()
}

/// The call is refused unless it is allowed: a token, and for a background
/// call a window the router gave.
fn refused(script: &Mutex<Script>, headers: &HeaderMap) -> Option<Response> {
    // The app's token and no other: a user is named in `X-AI-End-User`, not by a token of their own.
    let bearer = headers.get("authorization").and_then(|value| value.to_str().ok()).and_then(|value| value.strip_prefix("Bearer ")).unwrap_or_default();
    if bearer != TOKEN {
        return Some(error(401, "invalid_token"));
    }
    let batch = headers.get("x-ai-priority").and_then(|value| value.to_str().ok()) == Some("batch");
    let window = headers.get("x-ai-window").and_then(|value| value.to_str().ok());
    let script = script.lock();
    if batch && !window.is_some_and(|window| script.opened.iter().any(|opened| opened == window) && !script.closed.iter().any(|closed| closed == window)) {
        return Some(error(429, "window_required"));
    }
    script.fail_with.map(|status| error(status, script.fail_code.as_deref().unwrap_or("upstream_error")))
}

async fn capabilities_route(State(script): Shared, headers: HeaderMap) -> Response {
    if headers.get("authorization").and_then(|value| value.to_str().ok()) != Some(&format!("Bearer {TOKEN}")) {
        return error(401, "invalid_token");
    }
    Json(script.lock().capabilities.clone()).into_response()
}

async fn embeddings_route(State(script): Shared, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    let inputs = body["input"].as_array().map_or(1, Vec::len);
    note(&script, "embeddings", &headers, inputs);
    if let Some(refusal) = refused(&script, &headers) {
        return refusal;
    }
    let (model, dimension, delay) = {
        let script = script.lock();
        (script.embedding_model.clone(), script.dimension, script.embed_delay_ms)
    };
    if delay > 0 {
        tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
    }
    let vector = |index: usize| {
        let mut bytes = Vec::new();
        for place in 0..dimension {
            bytes.extend_from_slice(&((index + place + 1) as f32 / 100.0).to_le_bytes());
        }
        base64::engine::general_purpose::STANDARD.encode(bytes)
    };
    let data: Vec<Value> = (0..inputs).map(|index| json!({"object": "embedding", "index": index, "embedding": vector(index)})).collect();
    Json(json!({"object": "list", "model": model, "data": data, "usage": {"prompt_tokens": inputs, "total_tokens": inputs}})).into_response()
}

async fn open_window_route(State(script): Shared, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    note(&script, "windows", &headers, 1);
    if headers.get("authorization").and_then(|value| value.to_str().ok()) != Some(&format!("Bearer {TOKEN}")) {
        return error(401, "invalid_token");
    }
    let mut script = script.lock();
    if !script.grant_windows {
        return StatusCode::NO_CONTENT.into_response();
    }
    if script.deny_windows > 0 {
        script.deny_windows -= 1;
        return StatusCode::NO_CONTENT.into_response();
    }
    script.next_window += 1;
    let id = format!("win_{}", script.next_window);
    script.opened.push(id.clone());
    // The row the work names, or the script's own for a model.
    let row = body["work"]["row"].as_str().or(body["work"]["model"].as_str()).unwrap_or(&script.window_row).to_string();
    Json(json!({"window_id": id, "row": row, "class": "batch", "max_in_flight": 2, "lease_seconds": 60})).into_response()
}

async fn renew_route(State(script): Shared, Path(id): Path<String>) -> Response {
    let mut script = script.lock();
    script.renewals += 1;
    if script.lose_windows || script.closed.contains(&id) {
        return error(404, "window_not_found");
    }
    if script.yield_windows {
        return Json(json!({"state": "yield", "reason": "urgent", "max_in_flight": 2, "expires_in_seconds": 30})).into_response();
    }
    Json(json!({"state": "ok", "reason": null, "max_in_flight": 2, "expires_in_seconds": 60})).into_response()
}

async fn close_route(State(script): Shared, Path(id): Path<String>) -> Response {
    script.lock().closed.push(id);
    StatusCode::NO_CONTENT.into_response()
}

async fn chat_route(State(script): Shared, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    note(&script, "chat", &headers, 1);
    if let Some(refusal) = refused(&script, &headers) {
        return refusal;
    }
    // AI-Router's reading of the header: a name it cannot read is refused, not left out.
    if headers.get("x-ai-end-user").is_some_and(|value| !is_end_user_name(value)) {
        return error(400, "invalid_end_user");
    }
    let _ = body;
    Json(json!({"choices": [{"message": {"role": "assistant", "content": script.lock().caption.clone()}, "finish_reason": "stop"}]})).into_response()
}

/// AI-Router's rule of a name in `X-AI-End-User` (`tokens::end_user_name`): visible ASCII
/// (the header is read as text), 1 to 256 characters once trimmed, no control character.
fn is_end_user_name(value: &axum::http::HeaderValue) -> bool {
    let Ok(name) = value.to_str().map(str::trim) else { return false };
    !name.is_empty() && name.chars().count() <= 256 && !name.chars().any(char::is_control)
}

/// How many parts named `field` a multipart body carries.
async fn parts(mut multipart: Multipart, field: &str) -> usize {
    let mut count = 0;
    while let Ok(Some(mut part)) = multipart.next_field().await {
        if part.name() == Some(field) {
            count += 1;
        }
        while let Ok(Some(_)) = part.chunk().await {}
    }
    count
}

async fn ocr_route(State(script): Shared, headers: HeaderMap, multipart: Multipart) -> Response {
    let images = parts(multipart, "image").await;
    note(&script, "ocr", &headers, images);
    if let Some(refusal) = refused(&script, &headers) {
        return refusal;
    }
    Json(json!({"text": "a page of words", "provider": "fake", "device": "cpu", "warnings": []})).into_response()
}

async fn images_route(State(script): Shared, headers: HeaderMap, multipart: Multipart) -> Response {
    let images = parts(multipart, "images").await;
    note(&script, "images", &headers, images);
    if let Some(refusal) = refused(&script, &headers) {
        return refusal;
    }
    Json(json!({"results": vec![json!({"faces": [], "image_embedding_model": "fake-clip", "image_embedding": [0.5, 0.5], "perceptual_hash": "abcd"}); images]})).into_response()
}

async fn clip_text_route(State(script): Shared, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    let texts = body["texts"].as_array().map_or(0, Vec::len);
    note(&script, "clip_text", &headers, texts);
    if let Some(refusal) = refused(&script, &headers) {
        return refusal;
    }
    Json(json!({"model": "fake-clip", "vectors": vec![json!([0.25, 0.75]); texts]})).into_response()
}

async fn transcribe_route(State(script): Shared, headers: HeaderMap, mut multipart: Multipart) -> Response {
    let (mut files, mut streamed, mut wav) = (0, false, false);
    while let Ok(Some(mut part)) = multipart.next_field().await {
        match part.name() {
            Some("file") => {
                files += 1;
                let mut head = Vec::new();
                while let Ok(Some(chunk)) = part.chunk().await {
                    if head.len() < 12 {
                        head.extend_from_slice(&chunk[..chunk.len().min(12 - head.len())]);
                    }
                }
                wav = head.len() >= 12 && &head[..4] == b"RIFF" && &head[8..12] == b"WAVE";
            }
            Some("stream") => streamed = part.text().await.is_ok_and(|text| text == "true"),
            _ => while let Ok(Some(_)) = part.chunk().await {},
        }
    }
    note(&script, "transcribe", &headers, files);
    {
        let mut script = script.lock();
        script.streamed = Some(streamed);
        script.heard_wav = Some(wav);
    }
    if let Some(refusal) = refused(&script, &headers) {
        return refusal;
    }
    let (text, windows, break_off) = {
        let script = script.lock();
        (script.transcript.clone(), script.transcript_windows.clone(), script.break_off)
    };
    if streamed {
        // As AI-Router says a transcription as it hears it: an event for each window, then the whole.
        let windows = if windows.is_empty() { vec![text.clone()] } else { windows };
        let whole = windows.concat();
        let mut frames: Vec<Result<Vec<u8>, std::io::Error>> = windows
            .iter()
            .map(|window| Ok(format!("event: transcript.text.delta\ndata: {}\n\n", json!({"type": "transcript.text.delta", "delta": window})).into_bytes()))
            .collect();
        if break_off {
            frames.truncate(1);
            frames.push(Err(std::io::Error::other("cut")));
        } else {
            frames.push(Ok(format!("event: transcript.text.done\ndata: {}\n\n", json!({"type": "transcript.text.done", "text": whole, "language": "en", "duration": 2.0, "segments": []})).into_bytes()));
        }
        let body = futures::stream::unfold(frames.into_iter(), |mut frames| async move {
            let frame = frames.next()?;
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            Some((frame.map(axum::body::Bytes::from), frames))
        });
        return Response::builder().header("content-type", "text/event-stream").body(axum::body::Body::from_stream(body)).unwrap();
    }
    Json(json!({"text": text, "language": "en", "duration": 2.0, "segments": [{"id": 0, "start": 0.0, "end": 2.0, "text": text}], "warnings": []})).into_response()
}

/// `GET /v1/dialogue`, as AI-Router speaks it (dialogue-haru-2026-11-21.md): the caller's `start`, a
/// `wait`, `ready`, the model's frame 0, and then for each frame of the caller's voice one of its
/// own (every byte 1) and the words of it; `end` from the caller is answered with `end` (`client`)
/// and the close.
async fn dialogue_route(State(script): Shared, headers: HeaderMap, ws: axum::extract::ws::WebSocketUpgrade) -> Response {
    note(&script, "dialogue", &headers, 0);
    let bearer = headers.get("authorization").and_then(|value| value.to_str().ok()).and_then(|value| value.strip_prefix("Bearer ")).unwrap_or_default();
    if bearer != TOKEN {
        return error(401, "invalid_token");
    }
    ws.on_upgrade(move |socket| dialogue_session(socket, script))
}

async fn dialogue_session(mut socket: axum::extract::ws::WebSocket, script: Arc<Mutex<Script>>) {
    use axum::extract::ws::Message;
    let Some(Ok(Message::Text(start))) = socket.recv().await else { return };
    script.lock().dialogue_starts.push(serde_json::from_str(&start).unwrap_or(Value::Null));
    for text in [
        json!({"type": "wait", "stage": "queue", "ahead": 1}),
        json!({"type": "ready", "sample_rate": 24000, "frame_samples": 3200, "max_seconds": 1800}),
    ] {
        if socket.send(Message::Text(text.to_string())).await.is_err() {
            return;
        }
    }
    if socket.send(Message::Binary(vec![0; 6400])).await.is_err() {
        return;
    }
    let words = ["こんにちは", "、元気ですか。"];
    let mut frames = 0;
    while let Some(Ok(message)) = socket.recv().await {
        match message {
            Message::Binary(frame) => {
                assert_eq!(frame.len(), 6400, "the relay passes whole frames only");
                frames += 1;
                script.lock().dialogue_frames = frames;
                let word = words[(frames - 1) % words.len()];
                if socket.send(Message::Binary(vec![1; 6400])).await.is_err()
                    || socket.send(Message::Text(json!({"type": "text", "text": word}).to_string())).await.is_err()
                {
                    return;
                }
            }
            Message::Text(text) if text.contains("\"end\"") => {
                let _ = socket.send(Message::Text(json!({"type": "end", "reason": "client"}).to_string())).await;
                let _ = socket.close().await;
                return;
            }
            Message::Close(_) => return,
            _ => {}
        }
    }
}
