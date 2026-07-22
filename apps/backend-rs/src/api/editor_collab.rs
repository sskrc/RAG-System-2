use super::util::{check_writable, extract_uid};
use crate::api::ApiState;
use crate::common::util::is_text_content;
use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Path, Query, State,
    },
    http::{HeaderMap, StatusCode},
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse,
    },
    Json,
};
use base64::Engine;
use futures::{
    stream::{self, StreamExt},
    SinkExt,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    convert::Infallible,
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::sync::{broadcast, Mutex, RwLock};
use tokio_stream::wrappers::BroadcastStream;

const ACTIVE_AWARENESS_TTL_MS: u64 = 30_000;

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum CollabBroadcastEvent {
    DocUpdate {
        client_id: String,
        updates: Vec<String>,
    },
    AwarenessUpdate {
        client_id: String,
        update: String,
    },
    Reset {
        content: String,
        reason: String,
    },
}

#[derive(Debug, Clone, Serialize)]
pub struct CollabSnapshot {
    pub content: String,
    pub doc_updates: Vec<String>,
    pub awareness_updates: Vec<String>,
    pub dirty: bool,
}

#[derive(Debug, Deserialize)]
pub struct CollabStreamQuery {
    pub client_id: String,
}

#[derive(Debug, Deserialize)]
pub struct CollabDocUpdateRequest {
    pub client_id: String,
    pub updates: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct CollabAwarenessRequest {
    pub client_id: String,
    pub update: String,
}

#[derive(Debug, Deserialize)]
pub struct CollabSaveRequest {
    pub client_id: String,
    pub content: String,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum CollabClientWsMessage {
    DocUpdate { updates: Vec<String> },
    AwarenessUpdate { update: String },
}

#[derive(Debug, Clone, Serialize)]
struct SnapshotEvent {
    content: String,
    doc_updates: Vec<String>,
    awareness_updates: Vec<String>,
    dirty: bool,
}

#[derive(Debug, Clone)]
struct StoredAwareness {
    update: String,
    last_seen_ms: u64,
}

#[derive(Debug)]
struct CollabSessionInner {
    base_content: String,
    doc_updates: Vec<String>,
    awareness_updates: HashMap<String, StoredAwareness>,
    active_clients: HashMap<String, usize>,
    dirty: bool,
}

#[derive(Debug)]
struct CollabSession {
    event_tx: broadcast::Sender<CollabBroadcastEvent>,
    inner: Mutex<CollabSessionInner>,
}

#[derive(Debug, Default)]
pub struct CollabManager {
    sessions: RwLock<HashMap<String, Arc<CollabSession>>>,
}

impl CollabManager {
    pub fn new() -> Self {
        Self::default()
    }

    async fn load_text_content(state: &Arc<ApiState>, file_uuid: &str) -> Result<String, String> {
        let inode = match state.metadata.get_inode_by_uuid(file_uuid) {
            Ok(Some(inode)) => inode,
            Ok(None) => return Err("File not found".to_string()),
            Err(err) => return Err(err.to_string()),
        };

        let read_path = state
            .storage
            .get_read_path(file_uuid)
            .or_else(|| state.metadata.get_local_path(inode.id));

        let Some(read_path) = read_path else {
            return Err("File not found in any storage pool".to_string());
        };

        let bytes = tokio::fs::read(&read_path)
            .await
            .map_err(|err| format!("Failed to read file contents: {}", err))?;

        if !is_text_content(&bytes) {
            return Err("Collaboration is only available for text files".to_string());
        }

        Ok(String::from_utf8_lossy(&bytes).into_owned())
    }

    async fn ensure_session(
        self: &Arc<Self>,
        state: &Arc<ApiState>,
        file_uuid: &str,
    ) -> Result<Arc<CollabSession>, String> {
        if let Some(existing) = self.sessions.read().await.get(file_uuid).cloned() {
            return Ok(existing);
        }

        let base_content = Self::load_text_content(state, file_uuid).await?;
        let (event_tx, _) = broadcast::channel(256);
        let session = Arc::new(CollabSession {
            event_tx,
            inner: Mutex::new(CollabSessionInner {
                base_content,
                doc_updates: Vec::new(),
                awareness_updates: HashMap::new(),
                active_clients: HashMap::new(),
                dirty: false,
            }),
        });

        let mut sessions = self.sessions.write().await;
        if let Some(existing) = sessions.get(file_uuid).cloned() {
            return Ok(existing);
        }
        sessions.insert(file_uuid.to_string(), session.clone());
        Ok(session)
    }

    pub async fn stream_snapshot(
        self: &Arc<Self>,
        state: &Arc<ApiState>,
        file_uuid: &str,
        client_id: &str,
    ) -> Result<(CollabSnapshot, broadcast::Receiver<CollabBroadcastEvent>), String> {
        let session = self.ensure_session(state, file_uuid).await?;
        session.connect_and_snapshot(client_id).await
    }

    pub async fn record_doc_updates(
        self: &Arc<Self>,
        file_uuid: &str,
        client_id: &str,
        updates: Vec<String>,
    ) -> Result<(), String> {
        let session = self
            .existing_session(file_uuid)
            .await
            .ok_or_else(|| "Collaborative session is not active".to_string())?;
        session.record_doc_updates(client_id, updates).await
    }

    pub async fn record_awareness_update(
        self: &Arc<Self>,
        file_uuid: &str,
        client_id: &str,
        update: String,
    ) -> Result<(), String> {
        let session = self
            .existing_session(file_uuid)
            .await
            .ok_or_else(|| "Collaborative session is not active".to_string())?;
        session.record_awareness_update(client_id, update).await
    }

    pub async fn apply_saved_content(
        self: &Arc<Self>,
        file_uuid: &str,
        content: String,
        reason: &str,
    ) -> Result<(), String> {
        if let Some(session) = self.existing_session(file_uuid).await {
            session.apply_reset(content, reason).await?;
        }
        Ok(())
    }

    pub async fn sync_from_disk(
        self: &Arc<Self>,
        state: &Arc<ApiState>,
        file_uuid: &str,
        reason: &str,
    ) -> Result<(), String> {
        let Some(session) = self.existing_session(file_uuid).await else {
            return Ok(());
        };
        let content = Self::load_text_content(state, file_uuid).await?;

        {
            let inner = session.inner.lock().await;
            if inner.base_content == content && inner.doc_updates.is_empty() && !inner.dirty {
                return Ok(());
            }
        }

        session.apply_reset(content, reason).await
    }

    async fn existing_session(&self, file_uuid: &str) -> Option<Arc<CollabSession>> {
        self.sessions.read().await.get(file_uuid).cloned()
    }

    pub async fn disconnect_client(self: &Arc<Self>, file_uuid: &str, client_id: &str) {
        let Some(session) = self.existing_session(file_uuid).await else {
            return;
        };

        if !session.disconnect_client(client_id).await {
            return;
        }

        let mut sessions = self.sessions.write().await;
        if sessions
            .get(file_uuid)
            .map(|current| Arc::ptr_eq(current, &session))
            .unwrap_or(false)
        {
            sessions.remove(file_uuid);
        }
    }
}

impl CollabSession {
    async fn connect_and_snapshot(
        self: &Arc<Self>,
        client_id: &str,
    ) -> Result<(CollabSnapshot, broadcast::Receiver<CollabBroadcastEvent>), String> {
        let mut inner = self.inner.lock().await;
        prune_stale_awareness(&mut inner);
        *inner
            .active_clients
            .entry(client_id.to_string())
            .or_insert(0) += 1;
        let receiver = self.event_tx.subscribe();

        let awareness_updates = inner
            .awareness_updates
            .iter()
            .filter_map(|(peer_client_id, state)| {
                if peer_client_id == client_id {
                    return None;
                }
                Some(state.update.clone())
            })
            .collect::<Vec<_>>();

        let snapshot = CollabSnapshot {
            content: inner.base_content.clone(),
            doc_updates: inner.doc_updates.clone(),
            awareness_updates,
            dirty: inner.dirty,
        };

        drop(inner);
        Ok((snapshot, receiver))
    }

    async fn disconnect_client(&self, client_id: &str) -> bool {
        let mut inner = self.inner.lock().await;

        if let Some(count) = inner.active_clients.get_mut(client_id) {
            if *count > 1 {
                *count -= 1;
                return false;
            }
        }

        inner.active_clients.remove(client_id);
        inner.awareness_updates.remove(client_id);
        inner.active_clients.is_empty()
    }

    async fn record_doc_updates(
        &self,
        client_id: &str,
        updates: Vec<String>,
    ) -> Result<(), String> {
        if updates.is_empty() {
            return Ok(());
        }

        let mut inner = self.inner.lock().await;
        inner.doc_updates.extend(updates.clone());
        inner.dirty = true;
        drop(inner);

        let _ = self.event_tx.send(CollabBroadcastEvent::DocUpdate {
            client_id: client_id.to_string(),
            updates,
        });
        Ok(())
    }

    async fn record_awareness_update(&self, client_id: &str, update: String) -> Result<(), String> {
        if update.trim().is_empty() {
            return Ok(());
        }

        let now = now_ms();
        let mut inner = self.inner.lock().await;
        inner.awareness_updates.insert(
            client_id.to_string(),
            StoredAwareness {
                update: update.clone(),
                last_seen_ms: now,
            },
        );
        drop(inner);

        let _ = self.event_tx.send(CollabBroadcastEvent::AwarenessUpdate {
            client_id: client_id.to_string(),
            update,
        });
        Ok(())
    }

    async fn apply_reset(&self, content: String, reason: &str) -> Result<(), String> {
        let mut inner = self.inner.lock().await;
        inner.base_content = content.clone();
        inner.doc_updates.clear();
        inner.dirty = false;
        drop(inner);

        let _ = self.event_tx.send(CollabBroadcastEvent::Reset {
            content,
            reason: reason.to_string(),
        });
        Ok(())
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn prune_stale_awareness(inner: &mut CollabSessionInner) {
    let now = now_ms();
    inner
        .awareness_updates
        .retain(|_, state| now.saturating_sub(state.last_seen_ms) <= ACTIVE_AWARENESS_TTL_MS);
}

fn sse_event<T: Serialize>(event_name: &'static str, payload: &T) -> Event {
    let data = serde_json::to_string(payload).unwrap_or_else(|_| "{}".to_string());
    Event::default().event(event_name).data(data)
}

fn validate_doc_updates(updates: &[String]) -> Result<(), String> {
    if updates.iter().any(|update| update.trim().is_empty()) {
        return Err("updates must not be empty".to_string());
    }

    for update in updates {
        if let Err(err) = base64::engine::general_purpose::STANDARD.decode(update.trim()) {
            return Err(format!("Invalid doc update: {}", err));
        }
    }

    Ok(())
}

fn validate_awareness_update(update: &str) -> Result<(), String> {
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(update.trim())
        .map_err(|err| format!("Invalid awareness update: {}", err))?;

    if decoded.is_empty() {
        return Err("Awareness update is empty".to_string());
    }

    Ok(())
}

fn collab_event_json(event: CollabBroadcastEvent) -> serde_json::Value {
    match event {
        CollabBroadcastEvent::DocUpdate { client_id, updates } => {
            serde_json::json!({ "type": "doc_update", "client_id": client_id, "updates": updates })
        }
        CollabBroadcastEvent::AwarenessUpdate { client_id, update } => {
            serde_json::json!({ "type": "awareness_update", "client_id": client_id, "update": update })
        }
        CollabBroadcastEvent::Reset { content, reason } => {
            serde_json::json!({ "type": "reset", "content": content, "reason": reason })
        }
    }
}

fn snapshot_json(snapshot: CollabSnapshot) -> serde_json::Value {
    serde_json::json!({
        "type": "snapshot",
        "content": snapshot.content,
        "doc_updates": snapshot.doc_updates,
        "awareness_updates": snapshot.awareness_updates,
        "dirty": snapshot.dirty,
    })
}

fn error_json(message: impl Into<String>) -> String {
    serde_json::json!({ "type": "error", "message": message.into() }).to_string()
}

async fn send_json_message<T: Serialize>(
    sender: &mut futures::stream::SplitSink<WebSocket, Message>,
    payload: &T,
) -> Result<(), axum::Error> {
    let text =
        serde_json::to_string(payload).unwrap_or_else(|_| error_json("serialization failed"));
    sender.send(Message::Text(text)).await
}

async fn handle_ws_message(
    state: &Arc<ApiState>,
    file_uuid: &str,
    connection_client_id: &str,
    message: CollabClientWsMessage,
) -> Result<(), String> {
    match message {
        CollabClientWsMessage::DocUpdate { updates } => {
            validate_doc_updates(&updates)?;
            state
                .editor_collab
                .record_doc_updates(file_uuid, connection_client_id, updates)
                .await
        }
        CollabClientWsMessage::AwarenessUpdate { update } => {
            validate_awareness_update(&update)?;
            state
                .editor_collab
                .record_awareness_update(file_uuid, connection_client_id, update)
                .await
        }
    }
}

struct CollabClientDisconnectGuard {
    manager: Arc<CollabManager>,
    file_uuid: String,
    client_id: String,
}

impl CollabClientDisconnectGuard {
    fn new(manager: Arc<CollabManager>, file_uuid: String, client_id: String) -> Self {
        Self {
            manager,
            file_uuid,
            client_id,
        }
    }
}

impl Drop for CollabClientDisconnectGuard {
    fn drop(&mut self) {
        let manager = self.manager.clone();
        let file_uuid = self.file_uuid.clone();
        let client_id = self.client_id.clone();
        tokio::spawn(async move {
            manager.disconnect_client(&file_uuid, &client_id).await;
        });
    }
}

async fn handle_editor_socket(
    socket: WebSocket,
    state: Arc<ApiState>,
    file_uuid: String,
    client_id: String,
    snapshot: CollabSnapshot,
    mut broadcast_rx: broadcast::Receiver<CollabBroadcastEvent>,
) {
    let cleanup_manager = state.editor_collab.clone();
    let cleanup_file_uuid = file_uuid.clone();
    let cleanup_client_id = client_id.clone();
    let (mut sender, mut receiver) = socket.split();

    if send_json_message(&mut sender, &snapshot_json(snapshot))
        .await
        .is_ok()
    {
        loop {
            tokio::select! {
                incoming = receiver.next() => {
                    let Some(incoming) = incoming else {
                        break;
                    };

                    match incoming {
                        Ok(Message::Text(text)) => {
                            match serde_json::from_str::<CollabClientWsMessage>(&text) {
                                Ok(message) => {
                                    if let Err(err) = handle_ws_message(&state, &file_uuid, &client_id, message).await {
                                        let _ = sender.send(Message::Text(error_json(err))).await;
                                    }
                                }
                                Err(err) => {
                                    let _ = sender
                                        .send(Message::Text(error_json(format!("Invalid message: {}", err))))
                                        .await;
                                }
                            }
                        }
                        Ok(Message::Close(_)) => break,
                        Ok(Message::Ping(payload)) => {
                            if sender.send(Message::Pong(payload)).await.is_err() {
                                break;
                            }
                        }
                        Ok(Message::Pong(_)) => {}
                        Ok(Message::Binary(_)) => {
                            let _ = sender.send(Message::Text(error_json("Binary messages are not supported"))).await;
                        }
                        Err(_) => break,
                    }
                }
                broadcast_message = broadcast_rx.recv() => {
                    match broadcast_message {
                        Ok(event) => {
                            if send_json_message(&mut sender, &collab_event_json(event)).await.is_err() {
                                break;
                            }
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    }
                }
            }
        }
    }

    cleanup_manager
        .disconnect_client(&cleanup_file_uuid, &cleanup_client_id)
        .await;
}

pub async fn websocket_events(
    ws: WebSocketUpgrade,
    headers: HeaderMap,
    Path(file_uuid): Path<String>,
    Query(query): Query<CollabStreamQuery>,
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    let client_id = query.client_id.trim();
    if client_id.is_empty() {
        return (StatusCode::BAD_REQUEST, "client_id is required").into_response();
    }

    let inode = match state.metadata.get_inode_by_uuid(&file_uuid) {
        Ok(Some(inode)) => inode,
        Ok(None) => return (StatusCode::NOT_FOUND, "File not found").into_response(),
        Err(err) => return (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response(),
    };
    if !check_writable(&state, &inode, uid) {
        return (StatusCode::FORBIDDEN, "Write access denied").into_response();
    }

    let (snapshot, receiver) = match state
        .editor_collab
        .stream_snapshot(&state, &file_uuid, client_id)
        .await
    {
        Ok(v) => v,
        Err(err) => return (StatusCode::BAD_REQUEST, err).into_response(),
    };

    let client_id = client_id.to_string();
    ws.on_upgrade(move |socket| {
        handle_editor_socket(socket, state, file_uuid, client_id, snapshot, receiver)
    })
    .into_response()
}

pub async fn stream_events(
    headers: HeaderMap,
    Path(file_uuid): Path<String>,
    Query(query): Query<CollabStreamQuery>,
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    let client_id = query.client_id.trim();
    if client_id.trim().is_empty() {
        return (StatusCode::BAD_REQUEST, "client_id is required").into_response();
    }

    let inode = match state.metadata.get_inode_by_uuid(&file_uuid) {
        Ok(Some(inode)) => inode,
        Ok(None) => return (StatusCode::NOT_FOUND, "File not found").into_response(),
        Err(err) => return (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response(),
    };
    if !check_writable(&state, &inode, uid) {
        return (StatusCode::FORBIDDEN, "Write access denied").into_response();
    }

    let manager = state.editor_collab.clone();
    let (snapshot, receiver) = match manager.stream_snapshot(&state, &file_uuid, client_id).await {
        Ok(v) => v,
        Err(err) => {
            return (StatusCode::BAD_REQUEST, err).into_response();
        }
    };

    let snapshot_event = SnapshotEvent {
        content: snapshot.content,
        doc_updates: snapshot.doc_updates,
        awareness_updates: snapshot.awareness_updates,
        dirty: snapshot.dirty,
    };
    let disconnect_guard =
        CollabClientDisconnectGuard::new(manager.clone(), file_uuid.clone(), client_id.to_string());

    let live_stream = BroadcastStream::new(receiver).filter_map(|message| async move {
        match message {
            Ok(event) => {
                let payload = match event {
                    CollabBroadcastEvent::DocUpdate { client_id, updates } => sse_event(
                        "doc_update",
                        &serde_json::json!({ "client_id": client_id, "updates": updates }),
                    ),
                    CollabBroadcastEvent::AwarenessUpdate { client_id, update } => sse_event(
                        "awareness_update",
                        &serde_json::json!({ "client_id": client_id, "update": update }),
                    ),
                    CollabBroadcastEvent::Reset { content, reason } => sse_event(
                        "reset",
                        &serde_json::json!({ "content": content, "reason": reason }),
                    ),
                };
                Some(Ok::<Event, Infallible>(payload))
            }
            Err(_) => None,
        }
    });

    let stream =
        stream::once(
            async move { Ok::<Event, Infallible>(sse_event("snapshot", &snapshot_event)) },
        )
        .chain(live_stream)
        .map(move |event| {
            let _keep_alive = &disconnect_guard;
            event
        });

    Sse::new(stream)
        .keep_alive(
            KeepAlive::new()
                .interval(Duration::from_secs(15))
                .text("keepalive"),
        )
        .into_response()
}

pub async fn post_doc_updates(
    headers: HeaderMap,
    Path(file_uuid): Path<String>,
    State(state): State<Arc<ApiState>>,
    Json(payload): Json<CollabDocUpdateRequest>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    if payload.client_id.trim().is_empty() {
        return (StatusCode::BAD_REQUEST, "client_id is required").into_response();
    }

    let inode = match state.metadata.get_inode_by_uuid(&file_uuid) {
        Ok(Some(inode)) => inode,
        Ok(None) => return (StatusCode::NOT_FOUND, "File not found").into_response(),
        Err(err) => return (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response(),
    };
    if !check_writable(&state, &inode, uid) {
        return (StatusCode::FORBIDDEN, "Write access denied").into_response();
    }

    if let Err(err) = validate_doc_updates(&payload.updates) {
        return (StatusCode::BAD_REQUEST, err).into_response();
    }

    if let Err(err) = state
        .editor_collab
        .record_doc_updates(&file_uuid, &payload.client_id, payload.updates)
        .await
    {
        return (StatusCode::INTERNAL_SERVER_ERROR, err).into_response();
    }

    StatusCode::OK.into_response()
}

pub async fn post_awareness_update(
    headers: HeaderMap,
    Path(file_uuid): Path<String>,
    State(state): State<Arc<ApiState>>,
    Json(payload): Json<CollabAwarenessRequest>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    if payload.client_id.trim().is_empty() {
        return (StatusCode::BAD_REQUEST, "client_id is required").into_response();
    }

    let inode = match state.metadata.get_inode_by_uuid(&file_uuid) {
        Ok(Some(inode)) => inode,
        Ok(None) => return (StatusCode::NOT_FOUND, "File not found").into_response(),
        Err(err) => return (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response(),
    };
    if !check_writable(&state, &inode, uid) {
        return (StatusCode::FORBIDDEN, "Write access denied").into_response();
    }

    if let Err(err) = validate_awareness_update(&payload.update) {
        return (StatusCode::BAD_REQUEST, err).into_response();
    }

    if let Err(err) = state
        .editor_collab
        .record_awareness_update(&file_uuid, &payload.client_id, payload.update)
        .await
    {
        return (StatusCode::INTERNAL_SERVER_ERROR, err).into_response();
    }

    StatusCode::OK.into_response()
}

pub async fn save_document(
    headers: HeaderMap,
    Path(file_uuid): Path<String>,
    State(state): State<Arc<ApiState>>,
    Json(payload): Json<CollabSaveRequest>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    if payload.client_id.trim().is_empty() {
        return (StatusCode::BAD_REQUEST, "client_id is required").into_response();
    }

    let inode = match state.metadata.get_inode_by_uuid(&file_uuid) {
        Ok(Some(inode)) => inode,
        Ok(None) => return (StatusCode::NOT_FOUND, "File not found").into_response(),
        Err(err) => return (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response(),
    };
    if !check_writable(&state, &inode, uid) {
        return (StatusCode::FORBIDDEN, "Write access denied").into_response();
    }

    let updated_inode = match state
        .metadata
        .replace_file_contents(inode.id, payload.content.as_bytes())
    {
        Ok(updated) => updated,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to replace file contents: {}", err),
            )
                .into_response();
        }
    };

    if state.auto_index && state.ai_processing_enabled {
        let index_state = state.clone();
        let index_uuid = file_uuid.clone();
        let index_filename = updated_inode.name.clone();
        let index_ino = updated_inode.id;
        tokio::spawn(async move {
            let full_path = crate::util::get_full_path(index_state.metadata.as_ref(), index_ino)
                .unwrap_or_else(|_| index_filename.clone());
            let task = crate::task_queue::Task {
                id: uuid::Uuid::new_v4().to_string(),
                task_type: "rag_index".to_string(),
                payload: serde_json::json!({
                    "uuid": index_uuid,
                    "filename": index_filename,
                    "path": full_path
                }),
            };
            if let Err(err) = index_state.task_queue.enqueue(&task).await {
                crate::api::util::log_api_error(
                    index_ino,
                    None,
                    Some(&full_path),
                    &format!("AI_index: Failed to enqueue rag_index task: {}", err),
                );
            }
        });
    }

    if let Err(err) = state
        .editor_collab
        .apply_saved_content(&file_uuid, payload.content, "save")
        .await
    {
        return (StatusCode::INTERNAL_SERVER_ERROR, err).into_response();
    }

    let _ = state
        .event_tx
        .send(crate::common::event::FsEvent::FileModified {
            ino: updated_inode.id,
            parent_ino: updated_inode.parent_id,
        });

    StatusCode::OK.into_response()
}

pub async fn sync_after_file_event(state: Arc<ApiState>, file_uuid: String) {
    let _ = state
        .editor_collab
        .sync_from_disk(&state, &file_uuid, "external")
        .await;
}

pub async fn handle_file_modified_event(state: Arc<ApiState>, ino: u64) {
    let inode = match state.metadata.get_inode(ino) {
        Ok(Some(inode)) => inode,
        _ => return,
    };

    if inode
        .file_uuid
        .as_deref()
        .map(|uuid| uuid.trim().is_empty())
        .unwrap_or(true)
    {
        return;
    }

    let file_uuid = inode.file_uuid.clone().unwrap_or_default();
    if file_uuid.is_empty() {
        return;
    }

    let _ = state
        .editor_collab
        .sync_from_disk(&state, &file_uuid, "external")
        .await;
}
