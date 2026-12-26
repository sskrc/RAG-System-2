//! Collabora's AI assistant, answered by AI-Router as the user who opened the
//! document (chat-attachments-documents-office-2026-11-29.md D2).
//!
//! Collabora Online 26.04 carries an assistant of its own: a panel beside the
//! document, and a loop in coolwsd that asks an OpenAI-compatible
//! `/v1/chat/completions` with tools that read and change the document
//! (`extract_document_structure`, `transform_document_structure`,
//! `propose_outline`, ...) and asks the user before a change. This server
//! does not run that loop; it only stands where coolwsd's provider is:
//!
//! - coolwsd's `ai.api_url` is this server's `/api/wopi/ai` (written by the
//!   setup): the one address Collabora's network may reach (SE-53).
//! - Its key (`ai.api_key`) is this server's `AI_OFFICE_KEY`, made by the setup
//!   and written to both sides. coolwsd 26.04 takes a user's own key only from
//!   its store of each user's settings (it moves `UserPrivateInfo`'s there,
//!   "Migrating field ... from user private info"), which this server does not
//!   keep: tried on dev, a key in CheckFileInfo never came. So the assistant is
//!   this server's, not a user's: AI-Router is told the one user [`END_USER`].
//! - The call goes to AI-Router with this server's AI-Router token, for
//!   [`END_USER`] (`X-AI-End-User`), in the interactive class, on the row the settings
//!   name for it (`ai_office_model`), whatever coolwsd asked for: the row must
//!   call tools for the assistant to touch the document.

use crate::api::ApiState;
use axum::body::Body;
use axum::extract::State;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

/// The user AI-Router is told the assistant's calls are for (`X-AI-End-User`).
const END_USER: &str = "rag-office-assistant";
/// The most one request of the assistant may be: the document's structure is in it.
pub(crate) const BODY_MAX_BYTES: usize = 16 * 1024 * 1024;
/// The most of AI-Router's answer read: a reply, or the pictures of an image's.
const REPLY_MAX_BYTES: usize = 64 * 1024 * 1024;
/// How long a reply may take: a deck's outline is minutes on a slow row.
const REPLY_LIMIT: Duration = Duration::from_secs(600);

/// How many of the assistant's requests run at once, from every document open:
/// each holds its body and the answer in memory and a place in AI-Router's line
/// for up to [`REPLY_LIMIT`]. coolwsd asks one at a time for a document.
const REQUESTS_AT_ONCE: usize = 8;

/// The places of the requests running now; one past them is refused (429),
/// not queued behind work of minutes (project-review-fixes-2026-12-26.md).
pub struct Requests(tokio::sync::Semaphore);

impl Default for Requests {
    fn default() -> Self {
        Self(tokio::sync::Semaphore::new(REQUESTS_AT_ONCE))
    }
}

/// This server's key for the assistant (`AI_OFFICE_KEY`): none, and nothing is answered.
fn server_key() -> Option<String> {
    crate::common::env::env_optional_string("AI_OFFICE_KEY").map(|key| key.trim().to_string()).filter(|key| key.len() >= 16)
}

/// Whether the request carries the key, compared in constant time.
fn carries(headers: &HeaderMap, key: &str) -> bool {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .is_some_and(|given| crate::common::util::constant_time_eq(given.trim().as_bytes(), key.as_bytes()))
}

/// The row the assistant is answered by.
fn row_for(state: &ApiState) -> Option<String> {
    let settings = state.app.settings.current();
    let router = state.app.liveness.router();
    choose_row(&settings.ai_office_model, settings.ai_assignments.chat.as_deref(), router.capabilities())
}

/// The one `named`, else the chat's own (`chat`) when it is not known not to
/// call tools, else the first row that says it calls them; never one found down.
fn choose_row(named: &str, chat: Option<&str>, capabilities: Option<&ai_router_client::Capabilities>) -> Option<String> {
    use ai_router_client::{Reach, ServiceKind};
    let named = named.trim();
    if !named.is_empty() {
        return Some(named.to_string());
    }
    let capabilities = capabilities?;
    let up = || capabilities.rows_of(ServiceKind::Llm).filter(|row| row.state != Reach::Down);
    let chat = chat.filter(|id| up().any(|row| row.id == *id && row.tools != Some(false)));
    chat.map(str::to_string).or_else(|| up().find(|row| row.tools == Some(true)).map(|row| row.id.clone()))
}

/// An answer in the form OpenAI's clients read an error in.
fn refused(status: StatusCode, message: &str) -> Response {
    (status, axum::Json(json!({"error": {"message": message, "type": "invalid_request_error"}}))).into_response()
}

/// `POST /api/wopi/ai/v1/chat/completions`: the assistant's question, asked of AI-Router.
pub async fn chat_completions(State(state): State<Arc<ApiState>>, headers: HeaderMap, body: Body) -> Response {
    forward(&state, &headers, body, "/v1/chat/completions").await
}

/// `POST /api/wopi/ai/v1/images/generations`: a picture the assistant draws, made by AI-Router.
pub async fn image_generations(State(state): State<Arc<ApiState>>, headers: HeaderMap, body: Body) -> Response {
    forward(&state, &headers, body, "/v1/images/generations").await
}

/// The key is looked at before a byte of the body is read: the route answers
/// anyone who reaches the site, and a body is up to [`BODY_MAX_BYTES`] (as
/// PutFile reads its own only after its token, SR-2).
async fn forward(state: &ApiState, headers: &HeaderMap, body: Body, path: &str) -> Response {
    let settings = state.app.settings.current();
    if !settings.ai_office_enabled {
        return refused(StatusCode::NOT_FOUND, "the office assistant is off on this server");
    }
    let Some(key) = server_key() else {
        return refused(StatusCode::SERVICE_UNAVAILABLE, "the office assistant has no key on this server (AI_OFFICE_KEY)");
    };
    if !carries(headers, &key) {
        return refused(StatusCode::UNAUTHORIZED, "not this server's office assistant key");
    }
    // Held until the answer has been read.
    let Ok(_place) = state.office_requests.0.try_acquire() else {
        return refused(StatusCode::TOO_MANY_REQUESTS, "the office assistant is answering as many requests as it takes at once; try again shortly");
    };
    let Ok(body) = axum::body::to_bytes(body, BODY_MAX_BYTES).await else {
        return refused(StatusCode::PAYLOAD_TOO_LARGE, "the body is larger than the assistant's requests are");
    };
    let Ok(mut request) = serde_json::from_slice::<Value>(&body) else {
        return refused(StatusCode::BAD_REQUEST, "the body is not JSON");
    };
    if !request.is_object() {
        return refused(StatusCode::BAD_REQUEST, "the body is not a JSON object");
    }
    if path.ends_with("/chat/completions") {
        let Some(row) = row_for(state) else {
            return refused(StatusCode::SERVICE_UNAVAILABLE, "AI-Router has no model that calls tools now");
        };
        request["model"] = Value::String(row);
    } else if let Some(fields) = request.as_object_mut() {
        // A picture is made by the row AI-Router chooses: coolwsd's name is its own setting's.
        fields.remove("model");
    }
    let user = match crate::services::ai_router::EndUser::parse(END_USER) {
        Ok(user) => user,
        Err(why) => {
            tracing::warn!(why, "office assistant: its name for AI-Router was refused");
            return refused(StatusCode::INTERNAL_SERVER_ERROR, "the assistant could not be named to AI-Router");
        }
    };
    let (url, token) = (settings.ai_router_url.trim().trim_end_matches('/').to_string(), settings.ai_router_token.trim().to_string());
    if url.is_empty() || token.is_empty() {
        return refused(StatusCode::SERVICE_UNAVAILABLE, "AI-Router is not set up on this server");
    }
    let client = match crate::common::http::Clients::ai_with(user.headers()) {
        Ok(client) => client,
        Err(error) => {
            tracing::warn!(%error, "office assistant: no client for AI-Router");
            return refused(StatusCode::INTERNAL_SERVER_ERROR, "no connection to AI-Router could be made");
        }
    };
    let asked = client
        .post(format!("{url}{path}"))
        .bearer_auth(token)
        .header(ai_router_client::extensions::PRIORITY, "interactive")
        .json(&request)
        .timeout(REPLY_LIMIT)
        .send()
        .await;
    let answer = match asked {
        Ok(answer) => answer,
        Err(error) => {
            tracing::warn!(%error, "office assistant: AI-Router was not reached");
            return refused(StatusCode::BAD_GATEWAY, "AI-Router was not reached");
        }
    };
    let status = StatusCode::from_u16(answer.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let content_type = answer.headers().get(reqwest::header::CONTENT_TYPE).and_then(|value| value.to_str().ok()).unwrap_or("application/json").to_string();
    match crate::common::http::read_capped(answer, REPLY_MAX_BYTES).await {
        Ok(body) if body.truncated => {
            tracing::warn!("office assistant: AI-Router's answer was past {REPLY_MAX_BYTES} bytes");
            refused(StatusCode::BAD_GATEWAY, "AI-Router's answer was too large")
        }
        Ok(body) => {
            if !status.is_success() {
                tracing::warn!(%status, "office assistant: AI-Router refused: {}", String::from_utf8_lossy(&body.bytes[..body.bytes.len().min(300)]));
            }
            (status, [(header::CONTENT_TYPE, content_type)], body.bytes).into_response()
        }
        Err(error) => {
            tracing::warn!(%error, "office assistant: AI-Router's answer broke off");
            refused(StatusCode::BAD_GATEWAY, "AI-Router's answer broke off")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bearer(token: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(header::AUTHORIZATION, format!("Bearer {token}").parse().unwrap());
        headers
    }

    /// The row: the one named; else the chat's when it may call tools; else the
    /// first that says it does; never one found down; none without AI-Router.
    #[test]
    fn the_row_is_one_that_calls_tools() {
        let mut value = crate::services::fake_router::llm_capabilities();
        value["rows"] = json!([
            {"id": "chat-small", "service": "ollama", "kind": "llm", "state": "up", "external": false, "tools": false},
            {"id": "down-tools", "service": "ollama", "kind": "llm", "state": "down", "external": false, "tools": true},
            {"id": "tooled", "service": "ollama", "kind": "llm", "state": "up", "external": false, "tools": true},
            {"id": "unsaid", "service": "ollama", "kind": "llm", "state": "up", "external": false},
        ]);
        let capabilities: ai_router_client::Capabilities = serde_json::from_value(value).unwrap();
        assert_eq!(choose_row(" picked ", Some("chat-small"), Some(&capabilities)).as_deref(), Some("picked"));
        assert_eq!(choose_row("", Some("chat-small"), Some(&capabilities)).as_deref(), Some("tooled"), "the chat's cannot call tools");
        assert_eq!(choose_row("", Some("unsaid"), Some(&capabilities)).as_deref(), Some("unsaid"), "not known not to");
        assert_eq!(choose_row("", Some("down-tools"), Some(&capabilities)).as_deref(), Some("tooled"), "the chat's is down");
        assert_eq!(choose_row("", None, None), None);
    }

    /// One request past the places is told to come back, before its body is
    /// read; a place is free again once its request ended
    /// (project-review-fixes-2026-12-26.md).
    #[tokio::test]
    async fn a_request_past_the_places_is_refused_at_once() {
        const KEY: &str = "0123456789abcdef0123456789abcdef";
        crate::common::env::set_for_test("AI_OFFICE_KEY", Some(KEY));
        let state = crate::api::test_support::test_state();
        let ask = |key: &'static str| {
            let state = state.clone();
            async move { chat_completions(State(state), bearer(key), Body::from("not json")).await.status() }
        };
        let running = state.office_requests.0.try_acquire_many(REQUESTS_AT_ONCE as u32).unwrap();
        assert_eq!(ask(KEY).await, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(ask("another-key-of-the-same-length!!").await, StatusCode::UNAUTHORIZED, "the key first");
        drop(running);
        for _ in 0..=REQUESTS_AT_ONCE {
            assert_eq!(ask(KEY).await, StatusCode::BAD_REQUEST, "it had a place, and gave it back");
        }
        crate::common::env::set_for_test("AI_OFFICE_KEY", None);
    }

    /// Only the server's key passes: not another, not a prefix of it, not none.
    #[test]
    fn only_the_servers_key_passes() {
        let key = "0123456789abcdef0123456789abcdef";
        assert!(carries(&bearer(key), key));
        assert!(!carries(&bearer("0123456789abcdef"), key), "a prefix");
        assert!(!carries(&bearer("another-key-of-the-same-length!!"), key));
        assert!(!carries(&HeaderMap::new(), key), "none");
        let mut basic = HeaderMap::new();
        basic.insert(header::AUTHORIZATION, format!("Basic {key}").parse().unwrap());
        assert!(!carries(&basic, key), "not a bearer");
    }
}
