//! The call mode's dialogue door: `GET /api/fs/ai/chat/sessions/:session_id/dialogue`, a WebSocket
//! (voice-call-dialogue-2026-11-21.md). What the page and the model say to each other is
//! `ai_chat::dialogue`'s; this is the socket around it.
//!
//! It is not a general proxy to AI-Router: it takes the page's `start` and nothing of its card,
//! only for a conversation of the caller's, one call at a time per user, only from this site's own
//! pages ([`util::require_same_origin`], the route's layer in `api/mod.rs`). A call is opened by whoever the
//! middleware says the caller is, so it works with no sign-in too (as the call does without it);
//! it ends when the login it was opened with does (`ai_chat::bind_to_login`), when the page's
//! socket closes, and when the router ends it. Messages are binary (one frame of voice, 6,400
//! bytes) or text (JSON); the relay checks them.

use crate::api::error::{AppError, ErrorCode};
use crate::api::util::AuthUid;
use crate::api::ApiState;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use std::sync::Arc;
use tokio::sync::mpsc;

/// The most a message of the socket may be (a frame of voice and its head are far below).
const MAX_MESSAGE_BYTES: usize = 64 * 1024;
/// Messages held between the socket and the relay either way: a few seconds of frames.
const CHANNEL_MESSAGES: usize = 64;

type SessionExtension = Option<axum::Extension<crate::services::sessions::SessionBinding>>;
type NoAuthExtension = Option<axum::Extension<crate::common::no_auth::NoAuthBinding>>;

/// `GET /api/fs/ai/chat/sessions/:session_id/dialogue`.
pub async fn connect(
    AuthUid(uid): AuthUid,
    State(state): State<Arc<ApiState>>,
    Path(session_id): Path<String>,
    session: SessionExtension,
    no_auth: NoAuthExtension,
    ws: WebSocketUpgrade,
) -> Response {
    let chat = state.chat_context();
    let ticket = match crate::ai_chat::reserve_dialogue(&chat, uid, &session_id) {
        Ok(ticket) => ticket,
        Err(crate::ai_chat::DialogueRefusal::Unavailable) => {
            return AppError::new(StatusCode::SERVICE_UNAVAILABLE, "The dialogue is not available").into_response();
        }
        Err(crate::ai_chat::DialogueRefusal::SessionNotFound) => {
            return AppError::coded(StatusCode::NOT_FOUND, ErrorCode::SessionNotFound, "Chat session not found").into_response();
        }
        Err(crate::ai_chat::DialogueRefusal::Busy) => {
            return AppError::new(StatusCode::TOO_MANY_REQUESTS, "A dialogue of yours is already open").into_response();
        }
    };
    let binding = crate::ai_chat::TurnBinding::of(session.map(|e| e.0), no_auth.map(|e| e.0));
    let (stop, watcher) = crate::ai_chat::bind_to_login(&chat, binding);
    ws.max_message_size(MAX_MESSAGE_BYTES)
        .max_frame_size(MAX_MESSAGE_BYTES)
        .on_upgrade(move |socket| serve(socket, chat, uid, ticket, stop, watcher))
}

async fn serve(
    socket: WebSocket,
    chat: crate::ai_chat::ServerChat,
    uid: u32,
    ticket: crate::ai_chat::DialogueTicket,
    stop: tokio_util::sync::CancellationToken,
    watcher: Option<tokio::task::JoinHandle<()>>,
) {
    use crate::ai_chat::DialogueWire as Wire;
    use futures::{SinkExt, StreamExt};
    let (mut sink, mut source) = socket.split();
    let (to_relay, from_page) = mpsc::channel::<Wire>(CHANNEL_MESSAGES);
    let (to_page, mut from_relay) = mpsc::channel::<Wire>(CHANNEL_MESSAGES);
    let relay = tokio::spawn(crate::ai_chat::run_dialogue(chat, uid, ticket, from_page, to_page, stop));
    let reader = tokio::spawn(async move {
        while let Some(Ok(message)) = source.next().await {
            let wire = match message {
                Message::Binary(bytes) => Wire::Binary(bytes),
                Message::Text(text) => Wire::Text(text),
                Message::Close(_) => break,
                Message::Ping(_) | Message::Pong(_) => continue,
            };
            if to_relay.send(wire).await.is_err() {
                break;
            }
        }
        // `to_relay` goes with the task: the relay sees the page leave.
    });
    // The relay holds `to_page`: this ends when the call has been written into the conversation.
    while let Some(wire) = from_relay.recv().await {
        let message = match wire {
            Wire::Binary(bytes) => Message::Binary(bytes),
            Wire::Text(text) => Message::Text(text),
        };
        if sink.send(message).await.is_err() {
            break;
        }
    }
    reader.abort();
    drop(from_relay);
    let _ = sink.close().await;
    // The relay's own end (the page's frames stopped, the router's `end`) is waited for, so the
    // words are written before the next call of the user can begin.
    let _ = relay.await;
    if let Some(watcher) = watcher {
        watcher.abort();
    }
}
