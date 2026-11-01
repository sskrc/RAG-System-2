use crate::services::access::{check_visible, check_writable};
use crate::services::context::AppContext;
use crate::common::inode::{FileKind, Inode};
use crate::common::metadata::ROOT_INODE;
use axum::response::sse::{Event, Sse};
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use futures::{Stream, StreamExt};
use rust_mcp_sdk::schema::{
    CallToolRequestParams, ClientCapabilities, ClientRoots, GetPromptRequestParams, Implementation,
    InitializeRequestParams, ListRootsResult, ReadResourceRequestParams, RequestParams, Root,
    RpcError, LATEST_PROTOCOL_VERSION,
};
use rust_mcp_sdk::{
    mcp_client::client_runtime, ClientSseTransport, ClientSseTransportOptions, McpClient,
    RequestOptions, StdioTransport, StreamableTransportOptions, ToMcpClientHandler,
    TransportOptions,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::convert::Infallible;
use std::path::{Path, PathBuf};
use std::path::Path as FsPath;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio::fs;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;
use uuid::Uuid;
use crate::common::llm::{AssistantReply, ContextUsage, ToolCall};

// Non-zero default so a looping or injection-driven model cannot run the
// tool/LLM loop unbounded. Operators can override via AI_AGENT_MAX_STEPS (set
// it to 0 to explicitly opt into an unbounded loop).
const DEFAULT_AGENT_MAX_STEPS: usize = 40;
const DEFAULT_MAX_SEARCH_RESULTS: usize = 12;
const DEFAULT_MAX_SCAN_DIRS: usize = 500;
const DEFAULT_MAX_SEARCH_DEPTH: usize = 8;
const DEFAULT_MAX_READ_CHARS: usize = 16_000;
const DEFAULT_MAX_ATTACHMENT_BYTES: usize = 12 * 1024 * 1024;
const DEFAULT_MAX_ATTACHMENT_TEXT_CHARS: usize = 12_000;
const DEFAULT_MAX_ATTACHMENT_TOTAL_TEXT_CHARS: usize = 32_000;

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

/// The MIME type of the marker a shared camera frame leaves in a
/// conversation's row in place of the picture. The frontend says the same
/// (`cameraCapture.ts`).
pub(crate) const CAMERA_FRAME_MIME: &str = "application/x-camera-frame";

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
    /// The tools of the app that calls the chat, besides the built-in ones
    /// (ai-router-2026-11-01.md B3a). Never read from the request body: the
    /// route that starts the turn puts the caller's here.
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

mod agent_step;
mod approval;
mod args;
mod ask_user;
mod attachments;
mod chat_file_jobs;
mod chat_files;
mod config;
mod context;
mod edit_match;
mod error_text;
mod events;
mod followup;
mod fs_helpers;
mod fs_host;
mod generation;
mod grep_tool;
mod host_tools;
mod http_request;
mod image_copy;
mod live_turns;
mod loop_guard;
mod loop_support;
mod mcp;
mod media;
mod media_host;
mod music;
mod operations;
mod pending;
mod persistence;
mod prompt;
mod run_code;
mod llm_calls;
mod provider;
mod rag_search;
mod result;

mod runtime;
mod safety;
mod server_ports;
mod separation;
mod schema;
mod simulation;
mod searxng;
#[path = "status_payload.rs"]
mod status_info;
mod subagent;
mod text_diff;
mod todo_tool;
mod tool_index;
mod tool_set;
mod tool_spec;
mod tools;
mod trace;
mod turn_driver;
mod turn_loop;
mod turn_stop;
mod uploads;
mod util;
mod voice;
mod ytdlp_post;

use agent_step::*;
use approval::*;
use args::*;
use ask_user::*;
use attachments::*;
use config::*;
pub use context::{ChatContext, ChatState};
use edit_match::*;
use events::*;
use followup::*;
use fs_helpers::*;
use fs_host::*;
use grep_tool::*;
use host_tools::{execute_host_operation, execute_own_operation, without_operation_ref, HostToolSet, HOST_CALL_FIELD, HOST_TOOL_KIND};
use http_request::*;
use live_turns::*;
use ai_harness::{language, lines, ports};
use language::ChatPhrases;
use loop_guard::*;
use loop_support::*;
use mcp::*;
use media::*;
use media_host::*;
use operations::*;
use pending::*;
use persistence::*;
use simulation::*;
use tool_set::*;
pub use prompt::user_instructions_section;
pub(crate) use status_info::status_payload;
/// The answer's types, for the web app's generated types (api/response_types.rs).
#[cfg(test)]
pub(crate) use provider::{ChatModelKind, ChatModelRow};
#[cfg(test)]
pub(crate) use status_info::{
    AiModels, AiStatus, CaptionModelRow, CaptionModelState, ChatModelState, FeatureState, NativeModelState, ResourcePolicy,
    WebSearchState,
};
use prompt::*;
use run_code::*;
use llm_calls::*;
use provider::*;
use result::*;
use rag_search::*;
pub use config::{chat_empty_session_ttl_secs, chat_max_sessions_per_user};
pub(crate) use live_turns::{follow_turn, FollowRefusal};
pub(crate) use chat_files::{save_to_folder, SaveRefusal};
pub(crate) use attachments::{without_camera_block, AttachmentRefusal};
pub(crate) use persistence::TurnBusy;
pub(crate) use runtime::{note_typing, run_operation, start_turn, OperationRefusal, TurnBinding, TurnRefusal};
use safety::*;
use schema::*;
use searxng::*;
pub(crate) use llm_calls::make_ready;
use subagent::*;
use text_diff::*;
use todo_tool::*;
use tool_index::*;
use tool_spec::*;
use tools::*;
use trace::*;
use turn_driver::TurnDriver;
#[cfg(test)]
use turn_driver::place_in_storage;
use turn_loop::*;
use turn_stop::*;
use uploads::*;
pub(crate) use uploads::{receive_upload, run_staged_upload_sweeper, upload_status, UploadRefusal};
pub(crate) use voice::{transcribe_voice, VoiceRefusal, MAX_VOICE_BYTES};
#[cfg(test)]
pub(crate) use voice::VoiceTranscript;
use error_text::*;
use util::*;
use crate::common::text::{normalize_virtual_path, normalize_whitespace, trim_text};

/// The chat's scratch directory (`$RAG_DATA_DIR/tmp/chat`): yt-dlp
/// downloads and write_file's staging before they are taken in.
pub const CHAT_WORK_KIND: &str = "chat";
