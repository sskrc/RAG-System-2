//! A stand-in for AI-Router's turn API, for the tests of the chat that calls
//! it: the reverse of the router's own tests, where the caller is the fake
//! (`router/src/turns/tests.rs`). It speaks the routes a turn uses over HTTP
//! (`POST /v1/turns`, `/decisions`, `/host-results`, `/stop`, `GET /stream`,
//! the files, the short tokens, `capabilities`), plays the script a test gives
//! it, and keeps what it was asked.

use axum::body::Body;
use axum::extract::{Multipart, Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Json;
use futures::StreamExt;
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::convert::Infallible;
use std::sync::Arc;
use tokio::sync::{mpsc, oneshot, Notify};

pub(super) const TOKEN: &str = "air_chat";

/// What the fake does at one point of a turn.
#[derive(Clone)]
pub(super) enum Step {
    /// Say an event (its `seq` is the fake's).
    Say(Value),
    /// Say a `host_tool_call` and wait for the answer to it.
    Call(Value),
    /// A `host_tool_call` of the phase `execute` that brings the `operation_ref`
    /// the answer to the call `call_id` gave (the click on its card).
    CallRef(Value, String),
    /// The card of the call `call_id`, made of what the app answered to its
    /// `Preview`, as the router says it: the end of the call, then the card.
    CardOf { call_id: String, operation_id: String },
    /// Wait for the stop.
    UntilStopped,
    /// Cut the stream the turn was started on, the turn going on: what it says
    /// after is in its log, for whoever follows it.
    Cut,
}

/// What the fake was asked, and what it will do.
#[derive(Default)]
pub(super) struct Script {
    /// The steps of the next turn that starts (a start or a decision), in order.
    pub turns: VecDeque<Vec<Step>>,
    /// The body of each `POST /v1/turns` and decision, with the route.
    pub started: Vec<(String, Value)>,
    /// The `Authorization` of each request that started a turn.
    pub tokens: Vec<String>,
    /// The answers the fake got for its calls, by call id.
    pub answers: Vec<(String, Value)>,
    /// How many times the stream of a turn was followed again, and from which number.
    pub follows: Vec<u64>,
    /// The ends users the short tokens were made for.
    pub end_users: Vec<String>,
    /// What the fake answers to a short token's making when it will not make one: the status and the
    /// router's code (none: an answer that is not the router's error shape).
    pub session_token_refusal: Option<(u16, Option<&'static str>)>,
    /// The files given to it (name, bytes), and the ones it can give back.
    pub uploads: Vec<(String, usize)>,
    pub files: HashMap<String, Vec<u8>>,
    pub stops: usize,
    /// The bodies of the chat completions asked of it, and what it says to them.
    pub chats: Vec<Value>,
    pub chat_text: String,
    pub capabilities: Value,
    next_turn: usize,
    next_file: usize,
}

struct Turn {
    log: Vec<Value>,
    over: bool,
}

#[derive(Clone)]
struct Shared {
    script: Arc<Mutex<Script>>,
    turns: Arc<Mutex<HashMap<String, Turn>>>,
    waiting: Arc<Mutex<HashMap<String, oneshot::Sender<Value>>>>,
    stopped: Arc<Notify>,
}

pub(super) struct FakeTurns {
    pub url: String,
    pub script: Arc<Mutex<Script>>,
}

impl FakeTurns {
    pub async fn start() -> Self {
        let script = Arc::new(Mutex::new(Script { capabilities: capabilities(), ..Default::default() }));
        let shared = Shared { script: script.clone(), turns: Arc::default(), waiting: Arc::default(), stopped: Arc::default() };
        let app = axum::Router::new()
            .route("/v1/capabilities", get(|State(shared): State<Shared>| async move { Json(shared.script.lock().capabilities.clone()) }))
            .route("/v1/turns", post(start_route))
            .route("/v1/turns/:id/decisions", post(decide_route))
            .route("/v1/turns/:id/host-results", post(host_result_route))
            .route("/v1/turns/:id/stop", post(stop_route))
            .route("/v1/turns/:id/stream", get(stream_route))
            .route("/v1/chat/completions", post(chat_route))
            .route("/v1/session-tokens", post(session_token_route))
            .route("/v1/files", post(upload_route))
            .route("/v1/files/:id/content", get(content_route))
            .with_state(shared.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Self { url, script }
    }

    /// The next turn that starts plays `steps`.
    pub fn plan(&self, steps: Vec<Step>) {
        self.script.lock().turns.push_back(steps);
    }

    pub fn started(&self) -> Vec<(String, Value)> {
        self.script.lock().started.clone()
    }

    pub fn answer_of(&self, call_id: &str) -> Option<Value> {
        self.script.lock().answers.iter().rev().find(|(id, _)| id == call_id).map(|(_, answer)| answer.clone())
    }

    /// What the fake gives back for a file id.
    pub fn have_file(&self, id: &str, bytes: &[u8]) {
        self.script.lock().files.insert(id.to_string(), bytes.to_vec());
    }
}

/// `GET /v1/capabilities`: one LLM row and one bundle.
pub(crate) fn capabilities() -> Value {
    json!({
        "router": {"version": "0.1.0"},
        "token": {"id": "t", "name": "rag-system", "default_class": "interactive", "max_class": "batch",
                  "classes": ["interactive", "user_job", "batch"], "concurrency": {"interactive": 4, "user_job": 2, "batch": 2},
                  "rate_per_minute": 600, "external_providers": false, "files_bytes": 1 << 30, "files_ttl_seconds": 3600},
        "services": [{"kind": "llm", "state": "up", "rows": 1, "up": 1}],
        "rows": [{"id": "gemma", "service": "ollama", "kind": "llm", "state": "up", "external": false, "model": "gemma4:e4b", "label": "Gemma", "images": true, "context_length": 8192}],
        "bundles": [{"name": "assistant", "label": "アシスタント", "state": "up", "rows": 1, "up": 1, "external": false, "images": true, "context_length": 8192}],
        "tools": {"providers": {"builtin:web": true, "builtin:media": true}, "off": []}
    })
}

fn wire(seq: usize, mut event: Value) -> Value {
    event["seq"] = json!(seq);
    event
}

fn sse(event: &Value) -> String {
    format!("id: {}\nevent: {}\ndata: {}\n\n", event["seq"], event["type"].as_str().unwrap_or("event"), event)
}

async fn start_turn(shared: Shared, route: &str, headers: HeaderMap, body: Value) -> Response {
    let (steps, id) = {
        let mut script = shared.script.lock();
        script.started.push((route.to_string(), body));
        script.tokens.push(headers.get("authorization").and_then(|value| value.to_str().ok()).unwrap_or_default().to_string());
        script.next_turn += 1;
        (script.turns.pop_front(), format!("turn_{}", script.next_turn))
    };
    let Some(steps) = steps else {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": {"code": "invalid_turn"}}))).into_response();
    };
    shared.turns.lock().insert(id.clone(), Turn { log: Vec::new(), over: false });
    let (sender, receiver) = mpsc::unbounded_channel::<String>();
    let task = shared.clone();
    let turn_id = id.clone();
    tokio::spawn(async move { play(task, turn_id, steps, sender).await });
    let stream = tokio_stream::wrappers::UnboundedReceiverStream::new(receiver).map(Ok::<_, Infallible>);
    Response::builder().header("content-type", "text/event-stream").header("x-turn-id", id).body(Body::from_stream(stream)).unwrap()
}

/// Plays the steps of a turn: each event goes in the turn's log and on the stream.
async fn play(shared: Shared, id: String, steps: Vec<Step>, sender: mpsc::UnboundedSender<String>) {
    let sender = Mutex::new(Some(sender));
    let say = |event: Value| {
        let seq = {
            let mut turns = shared.turns.lock();
            let turn = turns.get_mut(&id).unwrap();
            let event = wire(turn.log.len() + 1, event);
            turn.log.push(event.clone());
            event
        };
        if let Some(sender) = sender.lock().as_ref() {
            let _ = sender.send(sse(&seq));
        }
    };
    for step in steps {
        match step {
            Step::Say(event) => say(event),
            Step::Call(event) => call(&shared, &say, event).await,
            Step::CallRef(mut event, first) => {
                let reference = shared.script.lock().answers.iter().find(|(id, _)| *id == first).and_then(|(_, answer)| answer.get("operation_ref").cloned());
                if let Some(reference) = reference {
                    event["operation_ref"] = reference;
                }
                call(&shared, &say, event).await
            }
            Step::CardOf { call_id, operation_id } => {
                let answer = shared.script.lock().answers.iter().find(|(id, _)| *id == call_id).map(|(_, answer)| answer.clone()).unwrap_or(Value::Null);
                let mut card = answer.get("card").cloned().unwrap_or(Value::Null);
                let key = format!("host:app:{}", card.get("approval_key").and_then(Value::as_str).or(card["title"].as_str()).unwrap_or(&call_id));
                card["approval_key"] = json!(key);
                say(json!({"type": "tool_end", "ok": true, "tool": card["title"], "call_id": call_id, "step": 1, "content": "確認待ちです"}));
                say(json!({"type": "approval_required", "operation_id": operation_id, "kind": "host_tool", "approval_key": key, "card": card}));
            }
            Step::UntilStopped => {
                let _ = tokio::time::timeout(std::time::Duration::from_secs(20), shared.stopped.notified()).await;
            }
            Step::Cut => *sender.lock() = None,
        }
    }
    if let Some(turn) = shared.turns.lock().get_mut(&id) {
        turn.over = true;
    }
}

async fn call(shared: &Shared, say: &impl Fn(Value), event: Value) {
    let (answer_to, answered) = oneshot::channel();
    shared.waiting.lock().insert(event["call_id"].as_str().unwrap_or_default().to_string(), answer_to);
    say(event);
    let _ = tokio::time::timeout(std::time::Duration::from_secs(20), answered).await;
}

async fn start_route(State(shared): State<Shared>, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    start_turn(shared, "turns", headers, body).await
}

async fn decide_route(State(shared): State<Shared>, Path(id): Path<String>, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    start_turn(shared, &format!("decisions/{id}"), headers, body).await
}

async fn host_result_route(State(shared): State<Shared>, Path(_id): Path<String>, Json(body): Json<Value>) -> Response {
    let call_id = body["call_id"].as_str().unwrap_or_default().to_string();
    shared.script.lock().answers.push((call_id.clone(), body["outcome"].clone()));
    match shared.waiting.lock().remove(&call_id) {
        Some(answer) => {
            let _ = answer.send(body["outcome"].clone());
            Json(json!({"ok": true})).into_response()
        }
        None => (StatusCode::NOT_FOUND, Json(json!({"error": {"code": "call_not_waiting"}}))).into_response(),
    }
}

async fn stop_route(State(shared): State<Shared>, Path(_id): Path<String>) -> Response {
    shared.script.lock().stops += 1;
    shared.stopped.notify_waiters();
    shared.stopped.notify_one();
    Json(json!({"stopped": true})).into_response()
}

async fn stream_route(State(shared): State<Shared>, Path(id): Path<String>, Query(query): Query<HashMap<String, String>>) -> Response {
    let after: u64 = query.get("after").and_then(|after| after.parse().ok()).unwrap_or(0);
    shared.script.lock().follows.push(after);
    if !shared.turns.lock().contains_key(&id) {
        return (StatusCode::NOT_FOUND, Json(json!({"error": {"code": "turn_not_found"}}))).into_response();
    }
    let (sender, receiver) = mpsc::unbounded_channel::<String>();
    let task = shared.clone();
    tokio::spawn(async move {
        let mut sent = after as usize;
        loop {
            let (events, over) = {
                let turns = task.turns.lock();
                let turn = turns.get(&id).unwrap();
                (turn.log[sent.min(turn.log.len())..].to_vec(), turn.over)
            };
            for event in &events {
                sent += 1;
                if sender.send(sse(event)).is_err() {
                    return;
                }
            }
            if over && events.is_empty() {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    });
    let stream = tokio_stream::wrappers::UnboundedReceiverStream::new(receiver).map(Ok::<_, Infallible>);
    Response::builder().header("content-type", "text/event-stream").body(Body::from_stream(stream)).unwrap()
}

async fn chat_route(State(shared): State<Shared>, Json(body): Json<Value>) -> Response {
    let text = {
        let mut script = shared.script.lock();
        script.chats.push(body);
        script.chat_text.clone()
    };
    Json(json!({"id": "c", "object": "chat.completion", "choices": [{"index": 0, "message": {"role": "assistant", "content": text}, "finish_reason": "stop"}]})).into_response()
}

async fn session_token_route(State(shared): State<Shared>, Json(body): Json<Value>) -> Response {
    let refusal = shared.script.lock().session_token_refusal;
    if let Some((status, code)) = refusal {
        let status = StatusCode::from_u16(status).unwrap();
        return match code {
            Some(code) => (status, Json(json!({"error": {"code": code}}))).into_response(),
            None => (status, "not here").into_response(),
        };
    }
    let end_user = body["end_user"].as_str().unwrap_or_default().to_string();
    shared.script.lock().end_users.push(end_user.clone());
    let expires = crate::common::util::unix_now_secs_i64() + 1800;
    Json(json!({"token": format!("airs_{end_user}"), "end_user": end_user, "expires_at": expires, "ttl_seconds": 1800})).into_response()
}

async fn upload_route(State(shared): State<Shared>, mut multipart: Multipart) -> Response {
    while let Ok(Some(field)) = multipart.next_field().await {
        if field.name() != Some("file") {
            continue;
        }
        let name = field.file_name().unwrap_or("file").to_string();
        let bytes = field.bytes().await.unwrap_or_default();
        let id = {
            let mut script = shared.script.lock();
            script.next_file += 1;
            let id = format!("file_{:024}", script.next_file);
            script.uploads.push((name.clone(), bytes.len()));
            script.files.insert(id.clone(), bytes.to_vec());
            id
        };
        let now = crate::common::util::unix_now_secs_i64();
        let (mime, kind) = if bytes.starts_with(&[0xff, 0xd8]) || bytes.starts_with(b"\x89PNG") { ("image/png", "image") } else { ("audio/wav", "audio") };
        return Json(json!({"id": id, "object": "file", "bytes": bytes.len(), "created_at": now, "expires_at": now + 3600, "filename": name, "purpose": "input", "mime_type": mime, "kind": kind, "sha256": "x"})).into_response();
    }
    StatusCode::BAD_REQUEST.into_response()
}

async fn content_route(State(shared): State<Shared>, Path(id): Path<String>) -> Response {
    match shared.script.lock().files.get(&id) {
        Some(bytes) => Response::builder().header("content-type", "application/octet-stream").body(Body::from(bytes.clone())).unwrap(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}
