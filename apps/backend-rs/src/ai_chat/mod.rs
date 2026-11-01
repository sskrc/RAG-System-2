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
use crate::common::llm::ToolCall;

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
    pub selected_file_uuid: Option<String>,
    /// UI language of the client (`ja` / `en`). The browser's live i18n
    /// language beats `Accept-Language`, which reflects OS settings rather
    /// than what the user switched the app to.
    pub language: Option<String>,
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
    pub thinking_level: Option<crate::common::thinking::ThinkingLevel>,
    /// `ask` (default): tools that change files stop for the user's click.
    /// `full`: they run at once and the loop continues, while the admin
    /// leaves `ai_chat_full_access_enabled` on (chat-agent-upgrade-2026-09-20.md).
    #[serde(default)]
    pub permission_mode: Option<String>,
    /// Operation kinds the user answered "always allow" for in this browser
    /// session; the server runs those at once as well.
    #[serde(default)]
    pub auto_approve_kinds: Vec<String>,
    /// The tools of an app that calls the loop run here, for the tests of the
    /// loop (`loop_tests::driver`): the chat's turns run on AI-Router, whose
    /// callers' tools are the ones the stream asks for.
    #[cfg(test)]
    #[serde(skip)]
    pub host_tools: HostToolSet,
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

mod attachments;
mod chat_file_jobs;
mod chat_files;
mod code_files;
mod config;
pub(crate) mod deployment_env;
pub(crate) use deployment_env::{direct_image_input_enabled, direct_image_max_bytes};
mod context;
mod edit_match;
mod fs_helpers;
mod fs_host;
mod generation;
mod grep_tool;
mod host_schema;
mod image_copy;
mod live_turns;
mod media;
mod media_host;
mod music;
mod operations;
mod persistence;
mod provider;
mod rag_search;
mod router_cards;
mod router_files;
mod router_screen;
mod router_turn;

mod runtime;
mod safety;
mod server_ports;
mod separation;
#[path = "status_payload.rs"]
mod status_info;
mod text_diff;
mod tools;
mod turn_context;
mod uploads;
mod util;
mod voice;
mod ytdlp_post;

use attachments::*;
use config::*;
pub use context::{ServerChat, ServerState};
use edit_match::*;
use fs_helpers::*;
use fs_host::*;
use grep_tool::*;
use host_schema::*;
use live_turns::*;
use ai_harness::{language, lines, ports};
use ai_harness::*;
pub(crate) use ai_harness::CAMERA_FRAME_MIME;
pub use ai_harness::{make_ready, user_instructions_section};
use language::ChatPhrases;
use media::*;
use media_host::*;
use operations::*;
use persistence::*;
pub(crate) use status_info::status_payload;
/// The answer's types, for the web app's generated types (api/response_types.rs).
#[cfg(test)]
pub(crate) use provider::{ChatModelKind, ChatModelRow};
#[cfg(test)]
pub(crate) use status_info::{
    AiModels, AiStatus, CaptionModelRow, CaptionModelState, ChatModelState, FeatureState, NativeModelState, ResourcePolicy,
    WebSearchState,
};
use provider::*;
use rag_search::*;
pub use config::{chat_empty_session_ttl_secs, chat_max_sessions_per_user};
pub(crate) use live_turns::{follow_turn, FollowRefusal};
pub(crate) use chat_files::{save_to_folder, SaveRefusal};
pub(crate) use attachments::{without_camera_block, AttachmentRefusal};
pub(crate) use persistence::TurnBusy;
pub(crate) use runtime::{note_typing, run_operation, start_turn, OperationRefusal, TurnBinding, TurnRefusal};
use safety::*;
use text_diff::*;
use tools::*;
use turn_context::{place_in_storage, selected_folder};
use uploads::*;
pub(crate) use uploads::{receive_upload, run_staged_upload_sweeper, upload_status, UploadRefusal};
pub(crate) use voice::{transcribe_voice, VoiceRefusal, MAX_VOICE_BYTES};
#[cfg(test)]
pub(crate) use voice::VoiceTranscript;
use util::*;
use crate::common::text::{normalize_virtual_path, normalize_whitespace, trim_text};

/// The chat's scratch directory (`$RAG_DATA_DIR/tmp/chat`): yt-dlp
/// downloads and write_file's staging before they are taken in.
pub const CHAT_WORK_KIND: &str = "chat";

#[cfg(test)]
mod fake_turns;
#[cfg(test)]
mod loop_tests;
#[cfg(test)]
mod router_tests;
#[cfg(test)]
mod test_helpers;
#[cfg(test)]
use test_helpers::*;
