//! AI-Router, as one user of ours asks it: voice input (`voice`) and the words a
//! picture is described in (`router_vision`). These are AI-Router's own services,
//! asked with AI-Router's token; the chat's turns are not here (they run on the
//! chat server: `chat_turn`, ai-chat-turns-s3-2026-11-13.md).
//!
//! One user is one end user to the router: its fair order is the user's, under a
//! short token of AI-Router's made for them (`airs_`).

use super::*;
use ai_router_client::session_tokens::SessionTokenRequest;
use ai_router_client::{Error as RouterError, RouterClient};
use std::sync::Mutex as StdMutex;

/// How long a short token of AI-Router's lives, and how much of it is left when
/// a new one is made.
const SESSION_TOKEN_SECONDS: u64 = 1_800;
const SESSION_TOKEN_RENEW_BEFORE_SECONDS: i64 = 120;

/// AI-Router's short tokens made for the users, by end user.
#[derive(Default)]
pub(super) struct RouterSessions(StdMutex<HashMap<String, (String, i64)>>);

impl RouterSessions {
    fn cached(&self, end_user: &str) -> Option<String> {
        let now = crate::common::util::unix_now_secs_i64();
        let held = self.0.lock().ok()?;
        held.get(end_user).filter(|(_, expires)| *expires - now > SESSION_TOKEN_RENEW_BEFORE_SECONDS).map(|(token, _)| token.clone())
    }

    fn remember(&self, end_user: &str, token: &str, expires_at: i64) {
        if let Ok(mut held) = self.0.lock() {
            let now = crate::common::util::unix_now_secs_i64();
            held.retain(|_, (_, expires)| *expires > now);
            held.insert(end_user.to_string(), (token.to_string(), expires_at));
        }
    }
}

/// AI-Router, as `end_user` is to ask it: with a short token of that user's own.
/// The words of why not when there is none to ask. A router that will not make
/// the short token is not asked in the app's name instead.
pub(super) async fn router_line(state: &ServerChat, end_user: &str) -> Result<RouterClient, String> {
    let settings = state.settings.current();
    let (url, token) = (settings.ai_router_url.as_str(), settings.ai_router_token.as_str());
    let Some(base) = crate::services::ai_router::router_client(&state.app.clients, url, token) else {
        return Err("AI-Router がつながっていません。設定の AI-Router に URL とトークンを入れてください。".to_string());
    };
    if let Some(short) = state.chat.router_sessions.cached(end_user).and_then(|short| crate::services::ai_router::router_client(&state.app.clients, url, &short)) {
        return Ok(short);
    }
    let request = SessionTokenRequest { end_user: end_user.to_string(), ttl_seconds: Some(SESSION_TOKEN_SECONDS), narrow: None };
    let made = match base.create_session_token(&request).await {
        Ok(made) => made,
        Err(error) => {
            tracing::warn!(%error, "AI chat: the router would not make a short token: it is not asked");
            return Err(session_token_trouble(&error));
        }
    };
    state.chat.router_sessions.remember(end_user, &made.token, made.expires_at);
    crate::services::ai_router::router_client(&state.app.clients, url, &made.token).ok_or_else(|| "AI-Router が返した利用者ごとのトークンを使えません (session_token_unusable)。".to_string())
}

/// What the user is told when the router will not make a short token for them:
/// the router's code, in words.
pub(super) fn session_token_trouble(error: &RouterError) -> String {
    match error.code() {
        Some("session_token_not_allowed") => "AI-Router のトークンの方針が、利用者ごとのトークンを作ることを許していません (session_token_not_allowed)。このサーバーのトークンを、短いトークンを作れるものにしてください。".to_string(),
        Some("too_many_session_tokens") => "利用者ごとのトークンが、AI-Router の上限まで作られています (too_many_session_tokens)。しばらくしてからもう一度送ってください。".to_string(),
        Some(code @ ("invalid_end_user" | "invalid_ttl" | "narrowing_widens" | "invalid_session_token_request")) => format!("AI-Router が利用者ごとのトークンの作成を受け付けませんでした ({code})。"),
        _ if error.is_unreachable() || error.is_temporary() || error.is_invalid_token() => router_trouble(error),
        code => format!("AI-Router が利用者ごとのトークンを作れませんでした ({})。AI-Router のバージョンとトークンの方針を確かめてください。", code.unwrap_or("session_token_unavailable")),
    }
}

/// What the user is told of a call the router did not take: the router's own
/// code, in words, never its address.
pub(super) fn router_trouble(error: &RouterError) -> String {
    match error.code() {
        Some("model_not_found") => "選んだモデルが AI-Router にありません。".to_string(),
        Some("model_down") | Some("rows_busy") | Some("model_busy") => "モデルがいま使えません。しばらくしてからもう一度送ってください。".to_string(),
        Some("busy") => "AI-Router が混み合っています。しばらくしてからもう一度送ってください。".to_string(),
        Some("service_not_allowed") => "このトークンでは、この機能は使えません (AI-Router のトークンの方針)。".to_string(),
        _ if error.is_invalid_token() => "AI-Router がこのサーバーのトークンを受け付けません。設定の AI-Router を確かめてください。".to_string(),
        _ if error.is_unreachable() => "AI-Router に届きません。AI-Router が動いているか確かめてください。".to_string(),
        _ => format!("AI-Router が要求を受け付けませんでした: {error}"),
    }
}
