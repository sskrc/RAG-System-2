//! The WebSocket: the upgrade, one participant's loop, what it may send,
//! and how it is told and closed.

use super::*;

/// What one connection may send in [`RECEIVE_WINDOW`]: messages, and bytes
/// (enough for a large paste or two). Past either, it is closed (SC-8).
const RECEIVE_WINDOW: Duration = Duration::from_secs(10);
pub(super) const RECEIVE_MAX_MESSAGES: u32 = 400;
pub(super) fn receive_max_bytes() -> u64 {
    collab_max_bytes()
        .saturating_mul(2)
        .saturating_add(EDITOR_WS_MAX_MESSAGE_BYTES as u64)
}

/// A connection's count against the receive limits.
pub(super) struct ReceiveBudget {
    window_start: tokio::time::Instant,
    messages: u32,
    bytes: u64,
}

impl ReceiveBudget {
    pub(super) fn new() -> Self {
        Self { window_start: tokio::time::Instant::now(), messages: 0, bytes: 0 }
    }

    /// Count a message of `len` bytes; false once past either limit.
    pub(super) fn take(&mut self, len: usize) -> bool {
        if self.window_start.elapsed() >= RECEIVE_WINDOW {
            *self = Self::new();
        }
        self.messages += 1;
        self.bytes = self.bytes.saturating_add(len as u64);
        self.messages <= RECEIVE_MAX_MESSAGES && self.bytes <= receive_max_bytes()
    }
}

/// `{"type": "snapshot", ...snapshot}`, serialized straight from the snapshot.
/// Building a `serde_json::Value` first copied the whole base64 document once
/// more per connection (PA-82).
#[derive(Serialize)]
pub(super) struct SnapshotMessage<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    #[serde(flatten)]
    snapshot: &'a CollabSnapshot,
}

pub(super) fn snapshot_json(snapshot: &CollabSnapshot) -> SnapshotMessage<'_> {
    SnapshotMessage {
        kind: "snapshot",
        snapshot,
    }
}

/// What a client is sent for `event`; `None` for the server's own.
fn collab_event_json(event: CollabBroadcastEvent) -> Option<serde_json::Value> {
    Some(match event {
        CollabBroadcastEvent::DocUpdate { client_id, updates } => {
            serde_json::json!({ "type": "doc_update", "client_id": client_id, "updates": updates })
        }
        CollabBroadcastEvent::AwarenessUpdate { client_id, update } => {
            serde_json::json!({ "type": "awareness_update", "client_id": client_id, "update": update })
        }
        CollabBroadcastEvent::Saved { content } => {
            serde_json::json!({ "type": "saved", "content": content })
        }
        CollabBroadcastEvent::Notice { code } => {
            serde_json::json!({ "type": "notice", "code": code })
        }
        CollabBroadcastEvent::AccessChanged => return None,
    })
}

/// Close code for "you may no longer write this file" (SR-52). The client
/// stops reconnecting on it, as on [`COLLAB_REFUSED_CLOSE_CODE`].
const COLLAB_REVOKED_CLOSE_CODE: u16 = 4403;

/// Tell the client why and close with [`COLLAB_REFUSED_CLOSE_CODE`], on which
/// it stops reconnecting and edits without a session.
async fn close_refused(sender: &mut futures::stream::SplitSink<WebSocket, Message>, reason: &str) {
    let _ = send_bounded(sender, Message::Text(error_json(reason))).await;
    let mut short = String::new();
    for ch in reason.chars() {
        if short.len() + ch.len_utf8() > 120 {
            break;
        }
        short.push(ch);
    }
    let close = Message::Close(Some(axum::extract::ws::CloseFrame {
        code: COLLAB_REFUSED_CLOSE_CODE,
        reason: short.into(),
    }));
    let _ = send_bounded(sender, close).await;
}

async fn close_revoked(sender: &mut futures::stream::SplitSink<WebSocket, Message>) {
    let _ = send_bounded(sender, Message::Text(error_json("You can no longer edit this file"))).await;
    let close = Message::Close(Some(axum::extract::ws::CloseFrame {
        code: COLLAB_REVOKED_CLOSE_CODE,
        reason: "access revoked".into(),
    }));
    let _ = send_bounded(sender, close).await;
}

fn error_json(message: impl Into<String>) -> String {
    serde_json::json!({ "type": "error", "message": message.into() }).to_string()
}

/// One message to a client, given [`SEND_TIMEOUT`]: a client that does not
/// read holds the connection's loop at the send for as long as it likes
/// (SD-7), and with it everything its session has queued for it.
async fn send_bounded(
    sender: &mut futures::stream::SplitSink<WebSocket, Message>,
    message: Message,
) -> Result<(), axum::Error> {
    match tokio::time::timeout(SEND_TIMEOUT, sender.send(message)).await {
        Ok(sent) => sent,
        Err(_) => Err(axum::Error::new(std::io::Error::new(
            std::io::ErrorKind::TimedOut,
            "the client does not read its messages",
        ))),
    }
}

async fn send_json_message<T: Serialize>(
    sender: &mut futures::stream::SplitSink<WebSocket, Message>,
    payload: &T,
) -> Result<(), axum::Error> {
    let text =
        serde_json::to_string(payload).unwrap_or_else(|_| error_json("serialization failed"));
    send_bounded(sender, Message::Text(text)).await
}

/// One participant's socket. Its write access was checked before the
/// upgrade, and is asked again whenever the file's ACL, mode, owner or
/// existence changes, and once a minute: a user taken off the file kept
/// receiving and sending edits until it disconnected (SR-52). It closes when
/// the login session it was opened with ends, too: a logout used to leave it
/// open (security-review-2026-10-07.md SC-26).
async fn handle_editor_socket(
    socket: WebSocket,
    state: Arc<ApiState>,
    session: Arc<CollabSession>,
    file_uuid: String,
    client_id: String,
    identity: CollabIdentity,
    snapshot: CollabSnapshot,
    mut broadcast_rx: broadcast::Receiver<CollabBroadcastEvent>,
    binding: Option<crate::services::sessions::SessionBinding>,
    no_auth: Option<crate::common::no_auth::NoAuthBinding>,
) {
    let (mut sender, mut receiver) = socket.split();
    // No session and no no-auth mode (an internal caller): nothing to end it.
    // Opened with no sign-in, it ends when authentication is turned on (SE-30).
    let mut session_ended: std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>> = match (binding, no_auth) {
        (Some(binding), _) => Box::pin(crate::services::sessions::session_ended(state.app.clone(), binding)),
        (None, Some(no_auth)) => Box::pin(crate::services::sessions::no_auth_ended(state.session_news.clone(), state.admins.auth().clone(), no_auth)),
        (None, None) => Box::pin(futures::future::pending()),
    };
    let mut recheck = tokio::time::interval_at(
        tokio::time::Instant::now() + ACCESS_RECHECK_INTERVAL,
        ACCESS_RECHECK_INTERVAL,
    );

    let mut budget = ReceiveBudget::new();
    if send_json_message(&mut sender, &snapshot_json(&snapshot))
        .await
        .is_ok()
    {
        loop {
            tokio::select! {
                _ = &mut session_ended => {
                    close_revoked(&mut sender).await;
                    break;
                }
                _ = recheck.tick() => {
                    if !still_writable(&state, &file_uuid, session.ino, identity.uid) {
                        close_revoked(&mut sender).await;
                        break;
                    }
                }
                incoming = receiver.next() => {
                    let Some(incoming) = incoming else {
                        break;
                    };

                    match incoming {
                        Ok(Message::Text(text)) => {
                            // Too much at once is closed, not queued (SC-8).
                            if !budget.take(text.len()) {
                                close_refused(&mut sender, "Too many edits at once").await;
                                break;
                            }
                            match serde_json::from_str::<CollabClientWsMessage>(&text) {
                                Ok(CollabClientWsMessage::DocUpdate { updates }) => {
                                    if let Err(err) = session.apply_doc_updates(&client_id, identity.uid, updates).await {
                                        if is_document_refusal(&err) {
                                            if is_document_spoiled(&err) {
                                                state.editor_collab.evict(&file_uuid, &session).await;
                                            }
                                            close_refused(&mut sender, &err).await;
                                            break;
                                        }
                                        if send_bounded(&mut sender, Message::Text(error_json(err))).await.is_err() {
                                            break;
                                        }
                                        let snapshot = session.resnapshot(&client_id).await;
                                        if send_json_message(&mut sender, &snapshot_json(&snapshot)).await.is_err() {
                                            break;
                                        }
                                    }
                                }
                                Ok(CollabClientWsMessage::AwarenessUpdate { update }) => {
                                    if let Err(err) = session.record_awareness_update(&client_id, update, &identity).await {
                                        if send_bounded(&mut sender, Message::Text(error_json(err))).await.is_err() {
                                            break;
                                        }
                                    }
                                }
                                Ok(CollabClientWsMessage::Sync) => {
                                    let snapshot = session.resnapshot(&client_id).await;
                                    if send_json_message(&mut sender, &snapshot_json(&snapshot)).await.is_err() {
                                        break;
                                    }
                                }
                                Err(err) => {
                                    if send_bounded(&mut sender, Message::Text(error_json(format!("Invalid message: {}", err)))).await.is_err() {
                                        break;
                                    }
                                }
                            }
                        }
                        Ok(Message::Close(_)) => break,
                        Ok(Message::Ping(payload)) => {
                            if send_bounded(&mut sender, Message::Pong(payload)).await.is_err() {
                                break;
                            }
                        }
                        Ok(Message::Pong(_)) => {}
                        Ok(Message::Binary(payload)) => {
                            if !budget.take(payload.len()) {
                                close_refused(&mut sender, "Too many edits at once").await;
                                break;
                            }
                            if send_bounded(&mut sender, Message::Text(error_json("Binary messages are not supported"))).await.is_err() {
                                break;
                            }
                        }
                        Err(_) => break,
                    }
                }
                broadcast_message = broadcast_rx.recv() => {
                    match broadcast_message {
                        Ok(CollabBroadcastEvent::AccessChanged) => {
                            if !still_writable(&state, &file_uuid, session.ino, identity.uid) {
                                close_revoked(&mut sender).await;
                                break;
                            }
                        }
                        Ok(event) => {
                            let Some(message) = collab_event_json(event) else {
                                continue;
                            };
                            if send_json_message(&mut sender, &message).await.is_err() {
                                break;
                            }
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                            // A missed event may have been an access change.
                            if !still_writable(&state, &file_uuid, session.ino, identity.uid) {
                                close_revoked(&mut sender).await;
                                break;
                            }
                            // This receiver missed events; recover with a full
                            // snapshot (applying it client-side is a merge, so
                            // no local state is lost).
                            let snapshot = session.resnapshot(&client_id).await;
                            if send_json_message(&mut sender, &snapshot_json(&snapshot)).await.is_err() {
                                break;
                            }
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    }
                }
            }
        }
    }

    state
        .editor_collab
        .disconnect_client(&file_uuid, &client_id)
        .await;
}

/// Close code for "this file cannot have a collaborative session" (too large,
/// not UTF-8, not text). The client stops reconnecting on it (collabSession.ts).
const COLLAB_REFUSED_CLOSE_CODE: u16 = 4400;

/// Close code for a client id another user is connected under (SR-89): the
/// rare race the check before the upgrade cannot see.
const COLLAB_CLIENT_ID_IN_USE_CLOSE_CODE: u16 = 4409;
pub(super) const CLIENT_ID_IN_USE: &str = "client_id is in use by another participant";

/// Upper bound for a single collab WebSocket message / frame (16 MiB).
pub(super) const EDITOR_WS_MAX_MESSAGE_BYTES: usize = 16 * 1024 * 1024;

pub async fn websocket_events(
    ws: WebSocketUpgrade,
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(file_uuid): Path<String>,
    Query(query): Query<CollabStreamQuery>,
    State(state): State<Arc<ApiState>>,
    binding: Option<axum::Extension<crate::services::sessions::SessionBinding>>,
    no_auth: Option<axum::Extension<crate::common::no_auth::NoAuthBinding>>,
) -> impl IntoResponse {
    let client_id = query.client_id.trim();
    if client_id.is_empty() {
        return AppError::bad_request("client_id is required").into_response();
    }

    let inode = match state.metadata.get_inode_by_uuid(&file_uuid) {
        Ok(Some(inode)) => inode,
        Ok(None) => return AppError::not_found("File not found").into_response(),
        Err(err) => return AppError::internal(err.to_string()).into_response(),
    };
    // Write, and Read too: the session hands out the whole text (SC-35).
    match collab_denial(&state, &inode, uid) {
        None => {}
        Some(StatusCode::FORBIDDEN) => {
            return AppError::forbidden("Write access denied").into_response()
        }
        Some(status) => return (status, "File not found").into_response(),
    }

    // Opened before the upgrade, so a file that cannot have a session (too
    // large, not UTF-8) is refused with a status. The client is counted only
    // once the socket is up: counted here, a handshake that never completed
    // left a client that never disconnected, and the session never went
    // (PA-133).
    let session = match state.editor_collab.open_session(&state, &file_uuid, uid).await {
        Ok(session) => session,
        Err(err) => {
            // A browser cannot read the status of a refused upgrade, so a 400
            // here meant a reconnect every 15 s for as long as the file was
            // open. Upgrading to say why, with a close code of our own, lets
            // the client stop and edit without a session (PA-82).
            return ws
                .on_upgrade(move |mut socket| async move {
                    let _ = socket.send(Message::Text(error_json(err.clone()))).await;
                    let mut reason = String::new();
                    for ch in err.chars() {
                        // A close reason is at most 123 bytes.
                        if reason.len() + ch.len_utf8() > 120 {
                            break;
                        }
                        reason.push(ch);
                    }
                    let _ = socket
                        .send(Message::Close(Some(axum::extract::ws::CloseFrame {
                            code: COLLAB_REFUSED_CLOSE_CODE,
                            reason: reason.into(),
                        })))
                        .await;
                })
                .into_response();
        }
    };

    // A session made from another file than the one the uuid names now
    // hands out that file's text (SE-22).
    if session.ino != inode.id {
        return AppError::conflict("The file behind this session changed").into_response();
    }

    // An id another user is connected under is refused, not shared (SR-89).
    if session.client_id_held_by_another(client_id, uid).await {
        return AppError::conflict(CLIENT_ID_IN_USE).into_response();
    }

    let client_id = client_id.to_string();
    let identity = CollabIdentity::of(uid);
    // Yrs updates for a text document are small; a hard ceiling keeps one
    // client from forcing a multi-hundred-MB frame into memory.
    ws.max_message_size(EDITOR_WS_MAX_MESSAGE_BYTES)
        .max_frame_size(EDITOR_WS_MAX_MESSAGE_BYTES)
        .on_upgrade(move |mut socket| async move {
            let Some((snapshot, receiver)) = session.connect_and_snapshot(&client_id, uid).await else {
                // Taken between the check and now. Not counted, so nothing
                // to disconnect.
                let _ = socket.send(Message::Text(error_json(CLIENT_ID_IN_USE))).await;
                let _ = socket
                    .send(Message::Close(Some(axum::extract::ws::CloseFrame {
                        code: COLLAB_CLIENT_ID_IN_USE_CLOSE_CODE,
                        reason: "client_id in use".into(),
                    })))
                    .await;
                return;
            };
            let binding = binding.map(|axum::Extension(binding)| binding);
            let no_auth = no_auth.map(|axum::Extension(binding)| binding);
            handle_editor_socket(
                socket, state, session, file_uuid, client_id, identity, snapshot, receiver, binding, no_auth,
            )
            .await
        })
        .into_response()
}
