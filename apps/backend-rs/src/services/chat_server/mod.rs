//! The chat server (ai-chat) as this app sees it: where it is, whether it
//! answers, what the app's token may do there, and the client that speaks its
//! API (ai-chat-turns-s3-2026-11-13.md; the wire is ai-chat's
//! ai-chat's `chat-protocol.md`).
//!
//! The chat's turns run on the chat server: the loop, the models, the built-in
//! tools, the cards. This app is one of its callers. It keeps the conversations,
//! runs its own tools (the files') when the server asks, and relays the stream to
//! its screen (`ai_chat`). AI-Router is asked for the rest of the AI (the index,
//! the photos, the jobs, voice input) as before, with its own token: the two
//! servers and their two tokens do not meet.
//!
//! [`configured`] is the one reader of the settings `ai_chat_url` and
//! `ai_chat_token`. Both set is a chat server to ask; one alone, or neither, is
//! none, and the app has no chat (the settings screen says which is missing).
//! Of the address, only its origin is ever written anywhere (a log, an error, a
//! status): its path may be a key. The token is written nowhere.
//!
//! The client is this app's own (`client`, `turns`, `files`, `tokens`): ai-chat's
//! Release carries the contract's types (`ai-host-contract`) and no Rust client.

mod client;
mod error;
mod files;
mod tokens;
mod turns;

pub use client::ChatServer;
pub use error::Error;
pub use files::StoredFile;
pub use tokens::{UserLine, UserTokens};
pub use turns::{TurnEvent, TurnStream};

use crate::common::settings::Settings;
use crate::services::context::AppContext;
use crate::services::liveness::{now_ms, Reach, ServiceHealth, PROBE_TIMEOUT};
use ai_host_contract::capabilities::{Capabilities, ConnectionState};
use serde::Serialize;
use std::time::Instant;

/// The chat server the settings name, asked with the app's token through the
/// `ai` HTTP client (which follows no redirect and reads no proxy from the
/// environment). None when the address or the token is not set.
pub fn configured(clients: &crate::common::http::Clients, settings: &Settings) -> Option<ChatServer> {
    ChatServer::of(&clients.ai, settings.ai_chat_url.as_str(), settings.ai_chat_token.as_str())
}

/// Which of the two settings is the one not set, when exactly one is.
fn missing_of(settings: &Settings) -> Option<MissingSetting> {
    match (settings.ai_chat_url.as_str().trim().is_empty(), settings.ai_chat_token.trim().is_empty()) {
        (true, false) => Some(MissingSetting::Url),
        (false, true) => Some(MissingSetting::Token),
        _ => None,
    }
}

/// The one of the chat server's two settings that is not set.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum MissingSetting {
    Url,
    Token,
}

/// What the last round found of the chat server.
#[derive(Debug, Clone)]
pub struct ChatServerState {
    /// The origin of the address asked; empty when none.
    origin: String,
    /// `Disabled`: not asked, since the address or the token is not set.
    reach: Reach,
    missing: Option<MissingSetting>,
    error: Option<String>,
    latency_ms: Option<u64>,
    checked_at: Option<u64>,
    /// The server's last answer. It stays while the server is away for a while
    /// (a restart), so the model menu does not come and go with each lost round;
    /// a token it refuses, or another address, takes it away.
    capabilities: Option<Capabilities>,
}

impl Default for ChatServerState {
    fn default() -> Self {
        Self::unconfigured(None)
    }
}

impl ChatServerState {
    /// No chat server is set: there is no chat.
    pub fn unconfigured(missing: Option<MissingSetting>) -> Self {
        Self { origin: String::new(), reach: Reach::Disabled, missing, error: None, latency_ms: None, checked_at: None, capabilities: None }
    }

    /// A chat server that answered `capabilities`, in a test.
    #[cfg(test)]
    pub fn answered(capabilities: Capabilities) -> Self {
        Self { origin: "http://chat.test".to_string(), reach: Reach::Up, checked_at: Some(now_ms()), capabilities: Some(capabilities), ..Self::unconfigured(None) }
    }

    /// The address and the token are set.
    pub fn configured(&self) -> bool {
        self.reach != Reach::Disabled
    }

    pub fn reach(&self) -> Reach {
        self.reach
    }

    /// The server's last answer, if it ever gave one.
    pub fn capabilities(&self) -> Option<&Capabilities> {
        self.capabilities.as_ref()
    }

    /// Whether the app's token may skip confirmations there, as the server last
    /// said. Not known is no: a turn then asks, and the user's "full access" and
    /// "always allow" are not sent (the server would refuse the turn for them).
    pub fn skips_confirmation(&self) -> bool {
        self.capabilities.as_ref().is_some_and(|capabilities| capabilities.token.skip_confirmation)
    }

    /// What the settings screen shows.
    pub fn status(&self) -> ChatServerStatus {
        let capabilities = self.capabilities.as_ref();
        ChatServerStatus {
            configured: self.configured(),
            missing: self.missing,
            reach: self.reach,
            error: self.error.clone(),
            checked_at: self.checked_at,
            origin: (!self.origin.is_empty()).then(|| self.origin.clone()),
            version: capabilities.map(|capabilities| capabilities.server.version.clone()),
            token_name: capabilities.and_then(|capabilities| capabilities.token.name.clone()),
            skip_confirmation: capabilities.map(|capabilities| capabilities.token.skip_confirmation),
            router: capabilities.and_then(|capabilities| capabilities.router.as_ref()).map(|router| router.state),
            models: capabilities.map(|capabilities| capabilities.rows.len()),
            tools: capabilities.map(|capabilities| capabilities.tools.names.len()),
        }
    }

    /// The chat server as a line of `/system/services`: its status is the line's
    /// detail, and its address is its origin.
    pub(crate) fn health(&self) -> ServiceHealth {
        let mut health = ServiceHealth::new("ai-chat", "ai-chat", "ai", self.origin.clone());
        health.state = self.reach;
        health.error = self.error.clone();
        health.latency_ms = self.latency_ms;
        health.checked_at = self.checked_at;
        health.version = self.capabilities.as_ref().map(|capabilities| capabilities.server.version.clone());
        health.detail = serde_json::to_value(self.status()).ok();
        health
    }

    /// The line the register starts with, before anything was asked.
    pub(crate) fn starting(app: &AppContext) -> Self {
        let settings = app.settings.current();
        match configured(&app.clients, &settings) {
            Some(client) => Self { origin: client.origin().to_string(), reach: Reach::Unknown, ..Self::unconfigured(None) },
            None => Self::unconfigured(missing_of(&settings)),
        }
    }
}

/// Ask the chat server what the app's token may do, as the settings now say.
/// `before` is the last state, whose answer is kept while the server is away.
pub(crate) async fn ask(app: &AppContext, before: &ChatServerState) -> ChatServerState {
    let settings = app.settings.current();
    let Some(client) = configured(&app.clients, &settings) else {
        return ChatServerState::unconfigured(missing_of(&settings));
    };
    let origin = client.origin().to_string();
    let started = Instant::now();
    let answer = tokio::time::timeout(PROBE_TIMEOUT, client.capabilities(None)).await;
    let latency_ms = Some(started.elapsed().as_millis() as u64);
    let checked_at = Some(now_ms());
    // What the server said last stays through a round that failed, whatever the
    // failure (a proxy's page, an answer this client cannot read), while it is the
    // same server: one bad round does not change what every user's turn is asked
    // with. A token the server refuses takes it away: that token has nothing.
    let down = |error: String, keep: bool| {
        let capabilities = (keep && before.origin == origin).then(|| before.capabilities.clone()).flatten();
        ChatServerState { origin: origin.clone(), reach: Reach::Down, missing: None, error: Some(shown(&error)), latency_ms, checked_at, capabilities }
    };
    match answer {
        Ok(Ok(capabilities)) => ChatServerState { origin: origin.clone(), reach: Reach::Up, missing: None, error: None, latency_ms, checked_at, capabilities: Some(capabilities) },
        Ok(Err(error)) => down(error.to_string(), !error.is_invalid_token()),
        Err(_) => down("the chat server did not answer in time".to_string(), true),
    }
}

/// The most of an error's words a status holds.
const MAX_ERROR_CHARS: usize = 300;

fn shown(error: &str) -> String {
    error.chars().take(MAX_ERROR_CHARS).collect()
}

/// The chat server as the settings screen and the dashboard show it
/// (`/config/ai-backends`, `/system/services`).
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
// Every `Option` here is left out when it is none.
#[cfg_attr(test, ts(optional_fields))]
pub struct ChatServerStatus {
    /// The address and the token are set. Without both there is no chat.
    pub configured: bool,
    /// The one of the two that is not set, when the other is.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub missing: Option<MissingSetting>,
    /// What the last round found: `up`, `down`, `unknown` (not asked yet) or
    /// `disabled` (not set).
    pub reach: Reach,
    /// Why it was not reached: the server's code or the connection's words, never
    /// the address.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// When it was last asked (ms since the epoch).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checked_at: Option<u64>,
    /// `scheme://host[:port]` of the address asked (its path is not shown).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// The name of the token the chat server knows this app by.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token_name: Option<String>,
    /// Whether the token may skip confirmations: without it, "full access" and
    /// "always allow" of the chat are not in effect, whatever the app's own switch says.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skip_confirmation: Option<bool>,
    /// What the chat server found of AI-Router, when the token's turns may use it.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "'up' | 'down' | 'unknown' | 'refused' | 'unavailable'"))]
    pub router: Option<ConnectionState>,
    /// How many models the token's turns may name.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub models: Option<usize>,
    /// How many built-in tools a turn is offered now.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tools: Option<usize>,
}

#[cfg(test)]
pub(crate) mod testing {
    use serde_json::{json, Value};

    /// An app token of the shape the settings take (`aic_` and 43 characters).
    pub(crate) const APP_TOKEN: &str = "aic_TESTAPPTOKENaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    /// `GET /v1/capabilities` of a chat server: one row and one bundle of an
    /// AI-Router connection, the app's token (which may skip confirmations).
    pub(crate) fn capabilities() -> Value {
        json!({
            "server": {"name": "ai-chat", "version": "0.1.0"},
            "token": {"id": "tok_1", "name": "rag-system", "rate_per_minute": 600, "concurrency": 8, "concurrency_per_user": 3,
                      "files_bytes": 1u64 << 30, "files_bytes_per_user": 1u64 << 28, "files_ttl_seconds": 3600, "max_file_bytes": 1u64 << 28,
                      "session_tokens_per_user": 32, "skip_confirmation": true},
            "router": {"state": "up", "checked_at": 1},
            "connections": [{"name": "router", "kind": "ai_router", "state": "up", "checked_at": 1}],
            "rows": [
                {"id": "router/gemma", "name": "gemma", "connection": "router", "label": "Gemma", "kind": "row", "state": "up", "external": false, "context_length": 8192, "images": true},
                {"id": "router/assistant", "name": "assistant", "connection": "router", "label": "アシスタント", "kind": "bundle", "state": "up", "external": false, "context_length": 8192, "images": true},
            ],
            "services": [{"kind": "search", "state": "up"}],
            "tools": {"providers": {"builtin:web": true, "builtin:media": true}, "off": [], "names": ["web_search", "todo_write"]},
            "mcp_servers": []
        })
    }

    pub(crate) fn capabilities_typed() -> ai_host_contract::capabilities::Capabilities {
        serde_json::from_value(capabilities()).expect("the chat server's capabilities")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::settings::{ServiceUrl, SettingsLayer};
    use axum::extract::State as AxumState;
    use axum::http::{HeaderMap, StatusCode};
    use axum::response::IntoResponse;
    use parking_lot::Mutex;
    use serde_json::{json, Value};
    use std::sync::Arc;

    const SECRET_PATH: &str = "k-PATHKEYpathkeyPATHKEY";

    #[derive(Clone, Default)]
    struct Fake {
        /// The status and the body it answers with.
        said: Arc<Mutex<(u16, Value)>>,
        /// (path, authorization) of each request.
        asked: Arc<Mutex<Vec<(String, String)>>>,
    }

    async fn any_route(AxumState(fake): AxumState<Fake>, uri: axum::http::Uri, headers: HeaderMap) -> axum::response::Response {
        let authorization = headers.get("authorization").and_then(|value| value.to_str().ok()).unwrap_or_default().to_string();
        fake.asked.lock().push((uri.path().to_string(), authorization.clone()));
        if authorization != format!("Bearer {}", testing::APP_TOKEN) {
            return (StatusCode::UNAUTHORIZED, axum::Json(json!({"type": "error", "error": {"type": "authentication_error", "code": "invalid_token", "message": "invalid_token"}}))).into_response();
        }
        let (status, body) = fake.said.lock().clone();
        (StatusCode::from_u16(status).unwrap(), axum::Json(body)).into_response()
    }

    async fn fake_server(first: Value) -> (String, Fake) {
        let fake = Fake { said: Arc::new(Mutex::new((200, first))), asked: Arc::default() };
        let app = axum::Router::new().fallback(any_route).with_state(fake.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (format!("http://{address}"), fake)
    }

    fn app_with(url: &str, token: &str) -> AppContext {
        let state = crate::api::test_support::test_state();
        state.settings.save(&SettingsLayer { ai_chat_url: Some(ServiceUrl::new(url)), ai_chat_token: Some(token.to_string()), ..Default::default() }).unwrap();
        (*state.app).clone()
    }

    /// Both settings are a chat server; one alone, or neither, is none, and the
    /// status names the one that is missing.
    #[tokio::test]
    async fn one_setting_alone_is_no_chat_server() {
        for (url, token, missing) in [
            ("", "", None),
            ("https://chat.example.com", "", Some(MissingSetting::Token)),
            ("", testing::APP_TOKEN, Some(MissingSetting::Url)),
        ] {
            let app = app_with(url, token);
            assert!(configured(&app.clients, &app.settings.current()).is_none(), "{url:?} {token:?}");
            let state = ask(&app, &ChatServerState::default()).await;
            assert!(!state.configured());
            let status = state.status();
            assert_eq!((status.configured, status.missing, status.reach), (false, missing, Reach::Disabled));
            assert_eq!(ChatServerState::starting(&app).status().missing, missing);
        }
    }

    /// A round asks the capabilities with the app's token, at the address with
    /// its path, and what is shown of the address is its origin.
    #[tokio::test]
    async fn a_round_asks_with_the_token_and_shows_the_origin_alone() {
        let (url, fake) = fake_server(testing::capabilities()).await;
        let app = app_with(&format!("{url}/{SECRET_PATH}"), testing::APP_TOKEN);
        let state = ask(&app, &ChatServerState::starting(&app)).await;
        assert_eq!(state.reach(), Reach::Up);
        assert!(state.skips_confirmation());
        assert_eq!(fake.asked.lock().clone(), [(format!("/{SECRET_PATH}/v1/capabilities"), format!("Bearer {}", testing::APP_TOKEN))]);
        let shown = format!("{:?} {} {}", state, serde_json::to_string(&state.status()).unwrap(), serde_json::to_string(&state.health()).unwrap());
        assert!(shown.contains(&url), "{shown}");
        assert!(!shown.contains(SECRET_PATH) && !shown.contains(testing::APP_TOKEN), "{shown}");
        let status = state.status();
        assert_eq!((status.version.as_deref(), status.token_name.as_deref(), status.skip_confirmation, status.models, status.tools), (Some("0.1.0"), Some("rag-system"), Some(true), Some(2), Some(2)));
    }

    /// A server that is away for a while keeps what it said; a token it refuses
    /// has nothing. Neither the address's path nor the token is in why.
    #[tokio::test]
    async fn what_was_said_stays_while_the_server_is_away_and_goes_with_the_token() {
        let (url, fake) = fake_server(testing::capabilities()).await;
        let app = app_with(&format!("{url}/{SECRET_PATH}"), testing::APP_TOKEN);
        let up = ask(&app, &ChatServerState::default()).await;
        *fake.said.lock() = (503, json!({"type": "error", "error": {"code": "busy", "message": "busy"}}));
        let away = ask(&app, &up).await;
        assert_eq!((away.reach(), away.capabilities().is_some()), (Reach::Down, true));
        assert!(away.status().error.unwrap().contains("503"));

        // An answer this client cannot read (a proxy's page, a body of 200,000 characters) keeps it too,
        // and why is short and quotes nothing of the body.
        *fake.said.lock() = (200, json!({"server": "x".repeat(200_000)}));
        let unread = ask(&app, &away).await;
        assert_eq!((unread.reach(), unread.capabilities().is_some()), (Reach::Down, true));
        let why = unread.status().error.unwrap();
        assert!(why.chars().count() <= MAX_ERROR_CHARS && !why.contains("xxxx"), "{why}");

        let mut layer = app.settings.stored();
        layer.ai_chat_token = Some(format!("{}x", testing::APP_TOKEN));
        app.settings.save(&layer).unwrap();
        let refused = ask(&app, &unread).await;
        assert_eq!((refused.reach(), refused.capabilities().is_none(), refused.skips_confirmation()), (Reach::Down, true, false));
        let why = refused.status().error.unwrap();
        assert!(why.contains("invalid_token") && !why.contains(SECRET_PATH) && !why.contains(testing::APP_TOKEN) && !why.contains("127.0.0.1"), "{why}");

        // A server that cannot be connected to: the connection's words, not the address.
        let gone = app_with(&format!("http://127.0.0.1:9/{SECRET_PATH}"), testing::APP_TOKEN);
        let down = ask(&gone, &ChatServerState::default()).await;
        let why = down.status().error.unwrap();
        assert!(!why.contains(SECRET_PATH) && !why.contains("127.0.0.1:9"), "{why}");
    }

    /// Why a round failed is held up to a bound, whoever wrote the words.
    #[test]
    fn the_words_of_a_failure_are_bounded() {
        assert_eq!(shown(&"あ".repeat(5_000)).chars().count(), MAX_ERROR_CHARS);
        assert_eq!(shown("short"), "short");
    }

    /// A redirect is not followed: the token goes to the address the settings
    /// name and nowhere a 3xx points.
    #[tokio::test]
    async fn a_redirect_is_not_followed_with_the_token() {
        let (elsewhere, other) = fake_server(testing::capabilities()).await;
        let redirecting = {
            let target = format!("{elsewhere}/v1/capabilities");
            let app = axum::Router::new().fallback(move || {
                let target = target.clone();
                async move { (StatusCode::TEMPORARY_REDIRECT, [("location", target)]).into_response() }
            });
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = listener.local_addr().unwrap();
            tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
            format!("http://{address}")
        };
        let app = app_with(&redirecting, testing::APP_TOKEN);
        let state = ask(&app, &ChatServerState::default()).await;
        assert_eq!(state.reach(), Reach::Down);
        assert!(state.status().error.unwrap().contains("307"));
        assert!(other.asked.lock().is_empty(), "nothing went where the redirect pointed");
    }
}

/// What keeps the chat server's address and token where they belong, and the
/// road the turns took before from coming back (ai-chat-turns-s3-2026-11-13.md).
#[cfg(test)]
mod guards {
    use crate::common::source_scan::{production_lines, rust_sources, rust_sources_all};

    fn production_hits(pattern: &str, allowed: &[&str]) -> Vec<String> {
        let pattern = regex::Regex::new(pattern).unwrap();
        let mut found = Vec::new();
        for (relative, file) in rust_sources() {
            if allowed.contains(&relative.as_str()) {
                continue;
            }
            let text = std::fs::read_to_string(&file).unwrap();
            for (n, line) in production_lines(&text) {
                let code = line.split("//").next().unwrap_or_default();
                if pattern.is_match(code) {
                    found.push(format!("{relative}:{}: {}", n + 1, line.trim()));
                }
            }
        }
        found
    }

    /// The two settings are read in one place (`configured`, and the word of
    /// which is missing beside it). The settings' own file defines and checks them.
    #[test]
    fn the_chat_servers_settings_are_read_in_one_place() {
        // Any naming of the two fields: a field read, and a pattern that takes them out of the settings.
        let found: Vec<String> = production_hits(r"\bai_chat_(url|token)\b", &["src/services/chat_server/mod.rs", "core/src/settings.rs"])
            .into_iter()
            // Writing them (a layer saved, a form's fields) is not reading them.
            .filter(|hit| !regex::Regex::new(r"\bai_chat_(url|token): (Some\(|None\b|layer\.|form\.)").unwrap().is_match(hit))
            .collect();
        assert!(found.is_empty(), "the chat server's address and token are read by `services::chat_server::configured` alone:\n{}", found.join("\n"));
    }

    /// The client of the app's own token is made in two places: here (the round
    /// that asks the capabilities) and in the chat's `chat_line`, which makes a
    /// user's line of it and revokes a user's tokens. Nothing else holds the app's
    /// token, so nothing else can ask in the app's name for a user.
    #[test]
    fn the_apps_own_client_is_made_for_the_round_and_the_users_line_alone() {
        let found = production_hits(r"chat_server::configured\(|\bChatServer::of\(", &["src/services/chat_server/mod.rs", "src/ai_chat/chat_line.rs"]);
        assert!(found.is_empty(), "{}", found.join("\n"));
        // And in the chat, a call of a turn or a file is made through the user's line.
        let direct = production_hits(r"\.(start_turn|follow_turn|decide|stop_turn|answer_host_call|upload_file|upload_file_body|file_content)\(", &["src/services/chat_server/turns.rs", "src/services/chat_server/files.rs"]);
        // (AI-Router's own client has methods of the same names; they are not the chat's.)
        let outside: Vec<&String> = direct.iter().filter(|hit| hit.starts_with("src/ai_chat/") && !hit.contains("server.")).collect();
        assert!(outside.is_empty(), "a call for a user is made on the client the user's line hands (`line.call(|server| ...)`):\n{outside:?}");
    }

    /// The address is held by the client and goes into requests only: one place
    /// reads it to build a request's URL, one compares two clients. Everything
    /// else that names where the server is has its origin.
    #[test]
    fn the_address_goes_into_requests_and_nowhere_else() {
        let client = include_str!("client.rs");
        let production = client.split("#[cfg(test)]").next().unwrap();
        assert_eq!(production.matches("self.base").count(), 2, "`request` and `same_line`");
        assert_eq!(production.matches("self.token").count(), 2, "`request` and `same_line`");
        for file in ["mod.rs", "turns.rs", "files.rs", "tokens.rs", "error.rs"] {
            let text = std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/services/chat_server").join(file)).unwrap();
            let production = text.split("#[cfg(test)]").next().unwrap();
            assert!(!production.contains(".base") && !production.contains("base_url"), "{file} names the address");
        }
        // An error of reqwest's is never put into words with its URL in it.
        let unsafe_words = production_hits(r"reqwest::Error", &["src/services/chat_server/client.rs", "src/services/chat_server/turns.rs"]);
        let ours: Vec<&String> = unsafe_words.iter().filter(|hit| hit.contains("chat_server") || hit.contains("src/ai_chat/chat_")).collect();
        assert!(ours.is_empty(), "{ours:?}");
    }

    /// The road the turns took before is gone, and its names with it: the turns
    /// asked of AI-Router, their files and cards, and the column that held
    /// AI-Router's id of a file.
    #[test]
    fn the_old_road_of_the_turns_does_not_come_back() {
        let gone = regex::Regex::new(r"\b(router_turn|router_files|router_cards|router_screen|router_tests|fake_turns|FakeTurns|ROUTER_CARD_KIND|router_card|router_file|set_router_file|for_router_turn|router_model_rows|default_router_model|router_offers)\b|ai_router_client::turns|builtin:files|builtin:photos|ai_router_client::session_tokens|\bRouterSessions\b|\bSessionTokenRequest\b|\bsession_token_trouble\b").unwrap();
        let mut found = Vec::new();
        for (relative, file) in rust_sources_all() {
            // This test names them.
            if relative == "src/services/chat_server/mod.rs" || relative == "core/src/tool_policy.rs" {
                continue;
            }
            let text = std::fs::read_to_string(&file).unwrap();
            for (n, line) in text.lines().enumerate() {
                if gone.is_match(line) {
                    found.push(format!("{relative}:{}: {}", n + 1, line.trim()));
                }
            }
        }
        let schema = include_str!("../../stores/schema/metadata.sql");
        assert!(!schema.contains("router_file"), "the schema");
        assert!(found.is_empty(), "{}", found.join("\n"));
    }

    /// In the chat, AI-Router's client is for what is asked of AI-Router itself:
    /// voice input and a picture's words. No turn is asked of it.
    #[test]
    fn the_chat_asks_ai_router_for_its_own_services_alone() {
        let found = production_hits(r"ai_router_client|router_line\(", &["src/ai_chat/voice.rs", "src/ai_chat/router_vision.rs", "src/ai_chat/router_user.rs"]);
        let in_chat: Vec<&String> = found.iter().filter(|hit| hit.starts_with("src/ai_chat/")).collect();
        assert!(in_chat.is_empty(), "{in_chat:?}");
    }

    /// A call the chat makes of AI-Router for a user is made through `router_line`, which
    /// names the user (`X-AI-End-User`): the chat never builds a client of the app's own
    /// for it, which names no one, and so would count the call as the app's and not the
    /// user's. The only files that name a router client are the two that call it, and
    /// `router_user.rs` that makes it.
    #[test]
    fn the_chat_asks_ai_router_in_a_users_name_and_never_in_the_apps() {
        let found = production_hits(r"\brouter_client\(|\bRouterClient::of\(|\bclients\.ai\b|\bClients::ai_with\b", &[]);
        let in_chat: Vec<&String> = found.iter().filter(|hit| hit.starts_with("src/ai_chat/")).collect();
        assert!(in_chat.is_empty(), "{in_chat:?}");
        let made = production_hits(r"\brouter_client_for\(", &[]);
        let outside: Vec<&String> = made.iter().filter(|hit| hit.starts_with("src/ai_chat/") && !hit.starts_with("src/ai_chat/router_user.rs:")).collect();
        assert!(outside.is_empty(), "{outside:?}");
        assert!(made.iter().any(|hit| hit.starts_with("src/ai_chat/router_user.rs:")), "the one place that makes it is found: {made:?}");
    }

    /// The chat server's providers this app's policy may name are the contract's.
    #[test]
    fn the_chats_providers_are_the_contracts() {
        let contract: Vec<&str> = ai_host_contract::tool_policy::ToolProvider::ALL.iter().map(|provider| provider.key()).collect();
        let mut ours = crate::common::tool_policy::CHAT_PROVIDERS.to_vec();
        let mut theirs = contract.clone();
        ours.sort_unstable();
        theirs.sort_unstable();
        assert_eq!(ours, theirs);
        for class in crate::common::tool_policy::AppToolClass::ALL {
            assert!(!ai_host_contract::tool_policy::is_provider_name(class.key()), "an app's class is no provider of the chat server's: a turn's `builtin` would be refused for it");
        }
    }
}
