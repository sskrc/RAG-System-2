//! A stand-in for the chat server (ai-chat), for the tests of the chat that calls
//! it: the routes of ai-chat's `chat-protocol.md` a turn uses over HTTP (`POST
//! /v1/turns`, `/decisions`, `/host-results`, `/stop`, `GET /stream`, the files,
//! the short tokens, `capabilities`), with the server's own rules of who may ask
//! what (the app's token makes the short tokens and nothing of a turn; a short
//! token is its user's, and skips confirmations only when it was made to). It
//! plays the script a test gives it, and keeps what it was asked.
//!
//! The same stand-in answers the call this app makes of AI-Router for a user (a
//! chat completion that describes a picture), told apart by the token (AI-Router's
//! app token, `air_`, with the user in `X-AI-End-User`: the chat server's token
//! is no token of AI-Router's): a test points both settings at it.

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

/// The app's token at the chat server.
pub(super) use crate::services::chat_server::testing::APP_TOKEN as TOKEN;
/// The app's token at AI-Router (the same stand-in, asked as AI-Router).
pub(super) const ROUTER_TOKEN: &str = "air_chat";


/// What the fake does at one point of a turn.
#[derive(Clone)]
pub(super) enum Step {
    /// Say an event (its `seq` is the fake's).
    Say(Value),
    /// Say an event under the number it brings (`seq`), not the next one: an
    /// event that comes again.
    SayAs(Value),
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
    /// (route, token) of every request the stand-in took, in order.
    pub seen: Vec<(String, String)>,
    /// The body of each making of a short token.
    pub token_requests: Vec<Value>,
    /// The short tokens the stand-in no longer takes (401).
    pub dead_tokens: Vec<String>,
    /// The short tokens it made that skip confirmations.
    pub skipping_tokens: Vec<String>,
    /// The ids of the short tokens revoked.
    pub revoked: Vec<String>,
    /// The users whose short tokens were all revoked.
    pub revoked_users: Vec<String>,
    /// What a start of a turn is refused with (the status and the code), once.
    pub refuse_start: Option<(u16, &'static str)>,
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
    /// The turns the stops were for, in order.
    pub stopped_turns: Vec<String>,
    /// (the holder's token, the name) of each file put.
    pub upload_holders: Vec<(String, String)>,
    /// The bodies of the chat completions asked of it, and what it says to them.
    pub chats: Vec<Value>,
    pub chat_text: String,
    /// The `X-AI-End-User` of each of them, as it came.
    pub chat_end_users: Vec<Option<String>>,
    /// What the completions are refused with (the status and the router's code).
    pub chat_refusal: Option<(u16, &'static str)>,
    pub capabilities: Value,
    next_turn: usize,
    next_file: usize,
    next_token: usize,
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

pub(super) struct FakeChatServer {
    pub url: String,
    pub script: Arc<Mutex<Script>>,
}

impl FakeChatServer {
    pub async fn start() -> Self {
        let script = Arc::new(Mutex::new(Script { capabilities: crate::services::chat_server::testing::capabilities(), ..Default::default() }));
        let shared = Shared { script: script.clone(), turns: Arc::default(), waiting: Arc::default(), stopped: Arc::default() };
        let app = axum::Router::new()
            .route("/v1/capabilities", get(capabilities_route))
            .route("/v1/turns", post(start_route))
            .route("/v1/turns/:id/decisions", post(decide_route))
            .route("/v1/turns/:id/host-results", post(host_result_route))
            .route("/v1/turns/:id/stop", post(stop_route))
            .route("/v1/turns/:id/stream", get(stream_route))
            .route("/v1/chat/completions", post(chat_route))
            .route("/v1/session-tokens", post(session_token_route).delete(revoke_user_route))
            .route("/v1/session-tokens/:id", axum::routing::delete(revoke_route))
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

fn error(status: u16, code: &str) -> Response {
    let kind = match status {
        401 => "authentication_error",
        403 => "permission_error",
        404 => "not_found_error",
        429 => "rate_limit_error",
        503 => "overloaded_error",
        400 | 413 | 422 => "invalid_request_error",
        _ => "api_error",
    };
    (StatusCode::from_u16(status).unwrap(), Json(json!({"type": "error", "error": {"type": kind, "code": code, "message": code}}))).into_response()
}

fn bearer(headers: &HeaderMap) -> String {
    headers.get("authorization").and_then(|value| value.to_str().ok()).and_then(|value| value.strip_prefix("Bearer ")).unwrap_or_default().to_string()
}

/// The user of a short token the stand-in made and still takes (`aics_1.<user>.<n>`).
fn user_of(script: &Script, token: &str) -> Option<String> {
    if script.dead_tokens.iter().any(|dead| dead == token) {
        return None;
    }
    token.strip_prefix("aics_1.")?.rsplit_once('.').map(|(user, _)| user.to_string())
}

/// Notes the request, and says who it is for: a route of a turn or a file takes a
/// user's short token and no other (the app's own token is not what this app runs
/// a user's turn under).
fn user_request(shared: &Shared, route: &str, headers: &HeaderMap) -> Result<String, Response> {
    let token = bearer(headers);
    let mut script = shared.script.lock();
    script.seen.push((route.to_string(), token.clone()));
    let user = user_of(&script, &token).ok_or_else(|| error(401, "invalid_token"))?;
    // A short token that names another user is refused; it is not read as its own.
    if let Some(named) = headers.get("x-ai-end-user").and_then(|value| value.to_str().ok()) {
        if named != user {
            return Err(error(403, "end_user_mismatch"));
        }
    }
    Ok(user)
}

async fn capabilities_route(State(shared): State<Shared>, headers: HeaderMap) -> Response {
    let token = bearer(&headers);
    let mut script = shared.script.lock();
    script.seen.push(("capabilities".to_string(), token.clone()));
    let mut answer = script.capabilities.clone();
    if token == TOKEN {
        return Json(answer).into_response();
    }
    let Some(user) = user_of(&script, &token) else {
        return error(401, "invalid_token");
    };
    // A short token's: its user, no id or name of the app's token, and its own width.
    answer["short"] = json!({"end_user": user, "expires_at": crate::common::util::unix_now_secs_i64() + 1800});
    answer["token"]["skip_confirmation"] = json!(script.skipping_tokens.contains(&token));
    if let Some(fields) = answer["token"].as_object_mut() {
        fields.remove("id");
        fields.remove("name");
        fields.remove("session_tokens_per_user");
    }
    Json(answer).into_response()
}

fn wire(seq: usize, mut event: Value) -> Value {
    event["seq"] = json!(seq);
    event
}

fn sse(event: &Value) -> String {
    format!("id: {}\nevent: {}\ndata: {}\n\n", event["seq"], event["type"].as_str().unwrap_or("event"), event)
}

async fn start_turn(shared: Shared, route: &str, headers: HeaderMap, body: Value) -> Response {
    let user = match user_request(&shared, route, &headers) {
        Ok(user) => user,
        Err(refused) => return refused,
    };
    let token = bearer(&headers);
    let (steps, id) = {
        let mut script = shared.script.lock();
        script.started.push((route.to_string(), body.clone()));
        script.tokens.push(format!("Bearer {token}"));
        if body.get("end_user").and_then(Value::as_str).is_some_and(|named| named != user) {
            return error(403, "end_user_mismatch");
        }
        let skips = body.get("approval_mode").and_then(Value::as_str) == Some("full") || body.get("always_allow").and_then(Value::as_array).is_some_and(|keys| !keys.is_empty());
        if skips && !script.skipping_tokens.contains(&token) {
            return error(403, "approval_mode_not_allowed");
        }
        if let Some((status, code)) = script.refuse_start.take() {
            return error(status, code);
        }
        script.next_turn += 1;
        (script.turns.pop_front(), format!("turn_{}", script.next_turn))
    };
    let Some(steps) = steps else {
        return error(400, "invalid_turn");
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
            let event = wire(turn.log.len(), event);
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
            Step::SayAs(event) => {
                if let Some(sender) = sender.lock().as_ref() {
                    let _ = sender.send(sse(&event));
                }
            }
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

async fn host_result_route(State(shared): State<Shared>, Path(id): Path<String>, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    if let Err(refused) = user_request(&shared, "host-results", &headers) {
        return refused;
    }
    let call_id = body["call_id"].as_str().unwrap_or_default().to_string();
    shared.script.lock().answers.push((call_id.clone(), body["outcome"].clone()));
    match shared.waiting.lock().remove(&call_id) {
        Some(answer) => {
            let _ = answer.send(body["outcome"].clone());
            Json(json!({"turn_id": id, "call_id": call_id, "accepted": true})).into_response()
        }
        None => error(404, "call_not_waiting"),
    }
}

async fn stop_route(State(shared): State<Shared>, Path(id): Path<String>, headers: HeaderMap) -> Response {
    if let Err(refused) = user_request(&shared, "stop", &headers) {
        return refused;
    }
    {
        let mut script = shared.script.lock();
        script.stops += 1;
        script.stopped_turns.push(id.clone());
    }
    shared.stopped.notify_waiters();
    shared.stopped.notify_one();
    Json(json!({"turn_id": id, "stopped": true})).into_response()
}

async fn stream_route(State(shared): State<Shared>, Path(id): Path<String>, headers: HeaderMap, Query(query): Query<HashMap<String, String>>) -> Response {
    if let Err(refused) = user_request(&shared, "stream", &headers) {
        return refused;
    }
    // The numbers start at 0: no `after` is from the first event.
    let after: Option<u64> = query.get("after").and_then(|after| after.parse().ok());
    shared.script.lock().follows.push(after.unwrap_or(u64::MAX));
    if !shared.turns.lock().contains_key(&id) {
        return error(404, "turn_not_found");
    }
    let (sender, receiver) = mpsc::unbounded_channel::<String>();
    let task = shared.clone();
    let turn_id = id.clone();
    tokio::spawn(async move {
        let mut sent = after.map(|after| after as usize + 1).unwrap_or(0);
        loop {
            let (events, over) = {
                let turns = task.turns.lock();
                let turn = turns.get(&turn_id).unwrap();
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
    Response::builder().header("content-type", "text/event-stream").header("x-turn-id", id).body(Body::from_stream(stream)).unwrap()
}

/// AI-Router's compatible chat, asked for a picture's words with the app's token for AI-Router,
/// the user named in `X-AI-End-User`.
async fn chat_route(State(shared): State<Shared>, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    let token = bearer(&headers);
    let end_user = headers.get("x-ai-end-user");
    let mut script = shared.script.lock();
    script.seen.push(("chat/completions".to_string(), token.clone()));
    if token != ROUTER_TOKEN {
        return error(401, "invalid_token");
    }
    script.chat_end_users.push(end_user.and_then(|value| value.to_str().ok()).map(str::to_string));
    // AI-Router's reading of the header: a name it cannot read is refused, not left out.
    let readable = |value: &axum::http::HeaderValue| value.to_str().map(str::trim).is_ok_and(|name| !name.is_empty() && name.chars().count() <= 256 && !name.chars().any(char::is_control));
    if end_user.is_some_and(|value| !readable(value)) {
        return error(400, "invalid_end_user");
    }
    if let Some((status, code)) = script.chat_refusal {
        return error(status, code);
    }
    script.chats.push(body);
    let text = script.chat_text.clone();
    Json(json!({"id": "c", "object": "chat.completion", "choices": [{"index": 0, "message": {"role": "assistant", "content": text}, "finish_reason": "stop"}]})).into_response()
}

async fn session_token_route(State(shared): State<Shared>, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    let token = bearer(&headers);
    let mut script = shared.script.lock();
    script.seen.push(("session-tokens".to_string(), token.clone()));
    let end_user = body["end_user"].as_str().unwrap_or_default().to_string();
    let expires = crate::common::util::unix_now_secs_i64() + 1800;
    if token != TOKEN {
        return if token.starts_with("aics_") { error(403, "session_token_not_allowed") } else { error(401, "invalid_token") };
    }
    script.token_requests.push(body.clone());
    if let Some((status, code)) = script.session_token_refusal {
        let status = StatusCode::from_u16(status).unwrap();
        return match code {
            Some(code) => (status, Json(json!({"type": "error", "error": {"code": code, "message": code}}))).into_response(),
            None => (status, "not here").into_response(),
        };
    }
    let skips = body["narrow"]["skip_confirmation"] == true;
    if skips && script.capabilities["token"]["skip_confirmation"] != true {
        return error(400, "narrowing_widens");
    }
    script.end_users.push(end_user.clone());
    script.next_token += 1;
    let made = format!("aics_1.{end_user}.{}", script.next_token);
    if skips {
        script.skipping_tokens.push(made.clone());
    }
    Json(json!({"token": made, "id": format!("st_{}", script.next_token), "end_user": end_user, "expires_at": expires, "ttl_seconds": 1800})).into_response()
}

async fn revoke_user_route(State(shared): State<Shared>, headers: HeaderMap, Query(query): Query<HashMap<String, String>>) -> Response {
    let mut script = shared.script.lock();
    script.seen.push(("session-tokens/revoke-user".to_string(), bearer(&headers)));
    script.revoked_users.push(query.get("end_user").cloned().unwrap_or_default());
    Json(json!({"revoked": 1})).into_response()
}

async fn revoke_route(State(shared): State<Shared>, Path(id): Path<String>, headers: HeaderMap) -> Response {
    let mut script = shared.script.lock();
    script.seen.push(("session-tokens/revoke".to_string(), bearer(&headers)));
    script.revoked.push(id);
    Json(json!({"revoked": 1})).into_response()
}

async fn upload_route(State(shared): State<Shared>, headers: HeaderMap, mut multipart: Multipart) -> Response {
    if let Err(refused) = user_request(&shared, "files", &headers) {
        return refused;
    }
    let holder = bearer(&headers);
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
            script.upload_holders.push((holder.clone(), name.clone()));
            script.files.insert(id.clone(), bytes.to_vec());
            id
        };
        let now = crate::common::util::unix_now_secs_i64();
        let (mime, kind) = if bytes.starts_with(&[0xff, 0xd8]) || bytes.starts_with(b"\x89PNG") {
            ("image/png", "image")
        } else if bytes.starts_with(b"RIFF") {
            ("audio/wav", "audio")
        } else {
            ("text/plain", "text")
        };
        return Json(json!({"id": id, "object": "file", "bytes": bytes.len(), "created_at": now, "expires_at": now + 3600, "filename": name, "purpose": "input", "mime_type": mime, "kind": kind, "sha256": "x"})).into_response();
    }
    error(400, "file_missing")
}

async fn content_route(State(shared): State<Shared>, Path(id): Path<String>, headers: HeaderMap) -> Response {
    if let Err(refused) = user_request(&shared, "files/content", &headers) {
        return refused;
    }
    match shared.script.lock().files.get(&id) {
        Some(bytes) => Response::builder().header("content-type", "application/octet-stream").body(Body::from(bytes.clone())).unwrap(),
        None => error(404, "file_not_found"),
    }
}
