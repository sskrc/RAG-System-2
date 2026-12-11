use crate::services::access::{check_visible, check_writable};
use crate::services::context::AppContext;
use crate::common::inode::{FileKind, Inode};
use crate::common::metadata::ROOT_INODE;
use axum::response::sse::{Event, Sse};
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use futures::{Stream, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::convert::Infallible;
use std::path::{Path, PathBuf};
use std::path::Path as FsPath;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::fs;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;
use uuid::Uuid;
use ai_contract::call::{ContextUsage, ToolCall};

#[derive(Debug, Clone, Deserialize, Default)]
pub struct ChatAttachment {
    pub kind: String,
    pub name: String,
    pub mime: String,
    pub size: usize,
    pub content: Option<String>,
    pub data: Option<String>,
    pub truncated: Option<bool>,
    /// Audio / video streamed to `POST /ai/chat/uploads` ahead of the turn;
    /// the bytes are not in the request (chat-media-input-2026-09-25.md 3-A).
    #[serde(default)]
    pub upload_id: Option<String>,
    /// A frame of the camera the user is sharing in a spoken conversation
    /// (chat-media-input-2026-10-24.md, H2): looked at for this turn and kept
    /// nowhere. The model gets what is in it, the conversation records only
    /// that a frame was shown ([`CAMERA_FRAME_MIME`]), and at most one frame
    /// of a request is taken.
    #[serde(default)]
    pub live: bool,
}


#[derive(Debug, Clone, Deserialize, Default)]
pub struct ChatRequest {
    pub text: String,
    /// Images come as attachments, like every other file. A separate
    /// `image` field carried the first one again, and it was described twice
    /// (AR-64).
    #[serde(default)]
    pub attachments: Vec<ChatAttachment>,
    /// The conversation this turn belongs to. The history is read from its
    /// rows: the client no longer posts one back
    /// (ai-chat-session-storage-2026-09-23.md).
    #[serde(default)]
    pub session_id: Option<String>,
    /// The approval card this turn answers, and how it went. The server
    /// builds what the model is told from what it ran (SC-56).
    #[serde(default)]
    pub operation_followup: Option<OperationFollowUpRequest>,
    /// This turn resumes after an operation: its `text` is the instruction
    /// to carry on, which belongs in the prompt but not in a bubble.
    #[serde(default)]
    pub hidden_user_message: bool,
    /// The message of the user's this one is a new version of, when the user
    /// edited it (chat-message-edit-branch-2026-11-30.md): the line from it on
    /// is set aside, not deleted, and the edited message's files go with the
    /// new version.
    #[serde(default)]
    pub edit_of: Option<String>,
    /// Where the edited message stands, which the server finds from
    /// `edit_of`: the history the turn reads ends before it. Never the
    /// client's.
    #[serde(skip)]
    pub edit_seq: Option<i64>,
    /// The file the screen has open, by the app's id of it, which is its uuid
    /// (the chat's request names it `selected_file_id`; `selected-file-id` of
    /// `<ai-chat>`).
    pub selected_file_id: Option<String>,
    /// UI language of the client (`ja` / `en`). The browser's live i18n
    /// language beats `Accept-Language`, which reflects OS settings rather
    /// than what the user switched the app to.
    pub language: Option<String>,
    /// The user's time zone, as the browser names it (IANA, `Asia/Tokyo`): the
    /// time the message was sent is told the model in it
    /// (chat-design-memory-schedule-2026-11-23.md T1). Absent or unknown: UTC.
    #[serde(default)]
    pub time_zone: Option<String>,
    /// The title of the schedule this turn is a run of
    /// (chat-design-memory-schedule-2026-11-23.md S1). Never the client's: a
    /// request cannot carry it, the server sets it for its own runs.
    #[serde(skip)]
    pub scheduled: Option<String>,
    /// A schedule's run nobody watches: the folders its owner let it write,
    /// delete or move in without a click (`/` is all; empty is none, and only
    /// writes wait). Never the client's, as `scheduled`
    /// (schedule-unattended-access-2026-11-28.md).
    #[serde(skip)]
    pub unattended: Option<Vec<String>>,
    /// Endpoint-table row (`id`) the user switched the chat to. Absent or
    /// stale = the `chat_default` row (llm-model-rows-2026-09-20.md).
    #[serde(default)]
    pub model_id: Option<String>,
    /// The user's thinking switch (chat-features-2026-10-22.md T, decision
    /// 5): `false` stops a model that can stop; absent is on. The depth is
    /// the row's.
    #[serde(default)]
    pub thinking: Option<bool>,
    /// The depth the user chose among those the row offers
    /// (`ChatModelRow::thinking_levels`); anything else is the row's own.
    #[serde(default)]
    pub thinking_level: Option<ai_contract::thinking::ThinkingLevel>,
    /// `ask` (default): tools that change files stop for the user's click.
    /// `full`: they run at once and the loop continues, while the admin
    /// leaves `ai_chat_full_access_enabled` on (chat-agent-upgrade-2026-09-20.md).
    #[serde(default)]
    pub permission_mode: Option<String>,
    /// Operation kinds the user answered "always allow" for in this browser
    /// session; the server runs those at once as well.
    #[serde(default)]
    pub auto_approve_kinds: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct ExecuteOperationRequest {
    pub operation: Value,
}

#[derive(Debug, Clone)]
struct ChatAttachmentContext {
    text: String,
    /// What a shared camera frame showed, in words (not yet in `text`: it is
    /// kept and shown apart, `attachments::camera_block`).
    camera: Option<String>,
}

mod album_tools;
mod attachments;
mod versions;
mod browser_host;
mod chat_cards;
mod chat_files;
mod chat_line;
mod chat_screen;
mod chat_turn;
mod chat_turn_files;
mod config;
pub(crate) mod deployment_env;
pub(crate) mod design;
pub(crate) use deployment_env::{direct_image_input_enabled, direct_image_max_bytes};
mod context;
mod edit_match;
mod engine_status;
mod fs_helpers;
mod fs_host;
mod grep_tool;
mod host_schema;
mod image_copy;
mod interrupted;
mod live_turns;
mod media_kind;
mod memory;
mod operations;
mod persistence;
mod provider;
mod rag_search;
mod router_user;
mod router_vision;

mod runtime;
#[cfg(test)]
mod scripted_line;
#[cfg(test)]
mod chat_turn_tests;
mod save_files;
pub(crate) mod schedules;
pub use schedules::run_schedules;
mod sent_at;
mod safety;
mod server_ports;
mod share_tools;
mod sheet_tools;
pub(crate) use sheet_tools::{OfficeDocuments, ViewOf};
#[path = "status_payload.rs"]
mod status_info;
mod text_diff;
mod tools;
mod turn_context;
pub(crate) mod turns;
mod uploads;
mod view_file;
mod view_page;
pub(crate) use view_page::PageServer;
mod util;
mod voice;
mod dialogue;

use attachments::*;
use browser_host::{BrowserTool, BrowserLink};
use config::*;
pub use context::{ServerChat, ServerState};
use edit_match::*;
use fs_helpers::*;
use fs_host::*;
use grep_tool::*;
use host_schema::*;
use live_turns::*;
use ai_host_contract::lines;
use ai_host_contract::*;
pub use ai_host_contract::text::user_instructions_section;
pub(crate) use ai_host_contract::wire::CAMERA_FRAME_MIME;
use crate::common::language::{self, Language};
use media_kind::*;
use operations::*;
use persistence::*;
pub(crate) use status_info::{capabilities_payload, status_payload};
pub(crate) use engine_status::engine_status;
#[cfg(test)]
pub(crate) use engine_status::{ChatEngineStatus, ConnectionState, ConnectionStatus, McpFailureCode, McpServerState, McpServerStatus};
use provider::*;
use rag_search::*;
pub use config::{chat_empty_session_ttl_secs, chat_max_sessions_per_user};
pub(crate) use live_turns::{follow_turn, FollowRefusal};
pub(crate) use chat_files::{save_to_folder, SaveRefusal};
pub(crate) use chat_line::fetch_server_file;
pub(crate) use interrupted::{stop_interrupted_turns, turns_left_running, RESTART_NOTE};
pub(crate) use attachments::{without_camera_block, AttachmentRefusal};
pub(crate) use persistence::TurnBusy;
pub(crate) use runtime::{run_operation, start_turn, OperationRefusal, TurnBinding, TurnRefusal};
pub(crate) use versions::{switch_version, VersionRefusal};
use safety::*;
use text_diff::*;
use tools::*;
use turn_context::{place_in_storage, selected_folder};
use uploads::*;
pub(crate) use uploads::{receive_upload, run_staged_upload_sweeper, upload_status, UploadRefusal};
pub(crate) use dialogue::{bind_to_login, reserve_dialogue, run_dialogue, DialogueRefusal, DialogueTicket, Wire as DialogueWire};
pub(crate) use voice::{transcribe_stream, VoiceEvent, VoiceRefusal, MAX_VOICE_BYTES};
use util::*;
use crate::common::text::{normalize_virtual_path, normalize_whitespace, trim_text};

/// The chat's scratch directory (`$RAG_DATA_DIR/tmp/chat`): yt-dlp
/// downloads and write_file's staging before they are taken in.
pub const CHAT_WORK_KIND: &str = "chat";


