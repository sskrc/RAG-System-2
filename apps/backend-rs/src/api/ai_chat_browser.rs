//! The live view of a conversation's page in the user's browser:
//! `GET /api/fs/ai/chat/sessions/:session_id/browser/live`, a WebSocket
//! (browser-server-chromium-2026-11-29.md K6, K7).
//!
//! The page is the one the chat's `browser_*` tools act on, in the user's own
//! browser on this server (`services::browser`); opening the view starts the
//! browser when it is not running. Sent: binary messages, each a frame of the
//! screencast (the CSS size of the page it shows, two little-endian u16s, then a
//! JPEG), and text messages, the page's state (`{"t": "state", ...}`), where the caret
//! of the focused field is after what the user did (`{"t": "caret", "caret": {x, y, h} | null}`)
//! or a failure (`{"t": "error", ...}`). Taken: text messages, what the user does
//! (`services::browser::LiveInput`: the size of the view, the mouse, the keys,
//! text, the address bar). What the user does here asks no card: it is their own hand.
//!
//! Only for a conversation of the caller's, from this site's own pages
//! ([`util::require_same_origin`]), with a sign-in (without one everyone is the same
//! user, and one's logins would be the next one's). It ends when the login it was
//! opened with does, and when the socket closes.

use crate::api::error::{AppError, ErrorCode};
use crate::api::util::AuthUid;
use crate::api::ApiState;
use crate::services::browser::tab::Live;
use crate::services::browser::{BrowserError, Limits, LiveInput};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use futures::{SinkExt, StreamExt};
use serde_json::json;
use std::sync::Arc;

/// The most a message from the page may be (the longest is a pasted text).
const MAX_MESSAGE_BYTES: usize = 64 * 1024;

type SessionExtension = Option<axum::Extension<crate::services::sessions::SessionBinding>>;
type NoAuthExtension = Option<axum::Extension<crate::common::no_auth::NoAuthBinding>>;

/// `GET /api/fs/ai/chat/sessions/:session_id/browser/live`.
pub async fn connect(
    AuthUid(uid): AuthUid,
    State(state): State<Arc<ApiState>>,
    Path(session_id): Path<String>,
    session: SessionExtension,
    no_auth: NoAuthExtension,
    ws: WebSocketUpgrade,
) -> Response {
    if !state.app.settings.current().ai_chat_browser {
        return AppError::new(StatusCode::SERVICE_UNAVAILABLE, "The browser is turned off").into_response();
    }
    if state.app.admins.auth().is_operator(uid) {
        return AppError::new(StatusCode::FORBIDDEN, "The browser needs a sign-in").into_response();
    }
    match state.app.ai_chat_store.get_session(&session_id, uid) {
        Ok(Some(_)) => {}
        Ok(None) | Err(_) => return AppError::coded(StatusCode::NOT_FOUND, ErrorCode::SessionNotFound, "Chat session not found").into_response(),
    }
    let chat = state.chat_context();
    let binding = crate::ai_chat::TurnBinding::of(session.map(|e| e.0), no_auth.map(|e| e.0));
    let (stop, watcher) = crate::ai_chat::bind_to_login(&chat, binding);
    let app = state.app.clone();
    ws.max_message_size(MAX_MESSAGE_BYTES).max_frame_size(MAX_MESSAGE_BYTES).on_upgrade(move |socket| async move {
        serve(socket, app, uid, session_id, stop).await;
        if let Some(watcher) = watcher {
            watcher.abort();
        }
    })
}

/// A failure, as a code the view words (`chat.browserLive.errors.<code>`), and what the
/// browser said of it, when it said something (`detail`).
fn error_text(code: &str, detail: Option<String>) -> Message {
    Message::Text(json!({"t": "error", "code": code, "detail": detail}).to_string())
}

fn code_of(error: &BrowserError) -> (&'static str, Option<String>) {
    match error {
        BrowserError::Unavailable(words) => ("unavailable", Some(words.clone())),
        BrowserError::Busy => ("busy", None),
        BrowserError::Tab(error) => ("failed", Some(error.to_string())),
    }
}

async fn serve(socket: WebSocket, app: Arc<crate::services::context::AppContext>, uid: u32, session_id: String, stop: tokio_util::sync::CancellationToken) {
    let (mut sink, mut source) = socket.split();
    let _ = sink.send(Message::Text(json!({"t": "starting"}).to_string())).await;
    let limits = Limits::from_settings(&app.settings.current());
    let tab = tokio::select! {
        () = stop.cancelled() => return,
        tab = app.browsers.tab(uid, &session_id, limits) => tab,
    };
    let tab = match tab {
        Ok(tab) => tab,
        Err(error) => {
            let (code, detail) = code_of(&error);
            let _ = sink.send(error_text(code, detail)).await;
            return;
        }
    };
    let (mut live, last_frame, _viewer) = match tab.watch().await {
        Ok(watching) => watching,
        Err(error) => {
            let _ = sink.send(error_text("failed", Some(error.to_string()))).await;
            return;
        }
    };
    if sink.send(Message::Text(tab.state_json().to_string())).await.is_err() {
        return;
    }
    if let Some(frame) = last_frame {
        if sink.send(Message::Binary(frame.to_vec())).await.is_err() {
            return;
        }
    }
    let gone = tab.gone();
    loop {
        tokio::select! {
            () = stop.cancelled() => return,
            () = gone.cancelled() => {
                let _ = sink.send(error_text("gone", None)).await;
                return;
            }
            message = source.next() => {
                let text = match message {
                    Some(Ok(Message::Text(text))) => text,
                    Some(Ok(Message::Ping(_) | Message::Pong(_) | Message::Binary(_))) => continue,
                    Some(Ok(Message::Close(_)) | Err(_)) | None => return,
                };
                let Ok(input) = serde_json::from_str::<LiveInput>(&text) else {
                    let _ = sink.send(error_text("invalid", None)).await;
                    continue;
                };
                // What may have moved the caret: where it is now is told back (the view puts its keys'
                // field there, so an IME's candidates come up beside what is typed).
                let moves_caret = matches!(&input, LiveInput::Mouse { kind, .. } if kind == "up") || matches!(input, LiveInput::Key { .. } | LiveInput::Text { .. } | LiveInput::Compose { .. });
                if let Err(error) = tab.input(input).await {
                    if sink.send(error_text("failed", Some(error.to_string()))).await.is_err() {
                        return;
                    }
                } else if moves_caret {
                    let caret = tab.caret().await;
                    if sink.send(Message::Text(json!({"t": "caret", "caret": caret}).to_string())).await.is_err() {
                        return;
                    }
                }
            }
            event = live.recv() => {
                let sent = match event {
                    Ok(Live::Frame(frame)) => {
                        let sent = sink.send(Message::Binary(frame.to_vec())).await;
                        tab.ack_frame().await;
                        sent
                    }
                    Ok(Live::State) => sink.send(Message::Text(tab.state_json().to_string())).await,
                    // Frames went by while this one was slow: the next is as good, and the state is sent again.
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => sink.send(Message::Text(tab.state_json().to_string())).await,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => return,
                };
                if sent.is_err() {
                    return;
                }
                if tab.is_crashed() {
                    let _ = sink.send(error_text("crashed", None)).await;
                    return;
                }
            }
        }
    }
}
