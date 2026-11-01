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

#[derive(Debug, Clone)]
struct ToolDef {
    name: String,
    description: String,
    parameters: Value,
    /// Whether the tool starts out named in one line instead of given in
    /// full (`ToolSet`): the app's tools say it themselves (`HostToolSpec::defer`);
    /// `None` leaves it to the table (a built-in tool's `defer`) and to the
    /// rule for MCP tools.
    defer: Option<bool>,
}

#[derive(Debug, Clone)]
struct McpToolMapping {
    /// The name the model sees (`mcp__<server>__<tool>`, with the suffix a
    /// taken name gets): what a policy's `tools` names.
    exposed_name: String,
    server: String,
    tool: String,
    kind: String,
    require_approval: bool,
    /// The server's `readOnlyHint` for the tool (a meta-tool of the host is not).
    read_only: bool,
}

#[derive(Debug, Clone, Serialize)]
struct ToolResult {
    #[serde(rename = "type")]
    event_type: String,
    tool: String,
    call_id: String,
    step: usize,
    content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    summary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    retryable: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    duration_ms: Option<u128>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    file_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    unit_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mode: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    sources: Vec<Value>,
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    images: Vec<Value>,
    /// LLM 入力へ直接添付する base64 画像。イベント(SSE)には含めない。
    #[serde(skip)]
    llm_images: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pending_operation: Option<Value>,
    /// Set when the pending operation ran without the user's click:
    /// `full_access` or `always` (chat-agent-upgrade-2026-09-20.md).
    #[serde(skip_serializing_if = "Option::is_none")]
    auto_approved: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    operation_result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    raw: Option<Value>,
    /// `error` told without what it quotes of a file, when it quotes any
    /// (`EditError`). What the model is told on a row whose reads wait for a
    /// click; the screen and the trace keep `error` whole. Not sent.
    #[serde(skip)]
    file_free_error: Option<String>,
    /// The error is the loop guard's refusal, not a failure of the call.
    /// Not sent.
    #[serde(skip)]
    repeated: bool,
    /// What only some tools' results carry.
    #[serde(flatten)]
    payload: ToolPayload,
}

/// What only some tools' results carry (AR-56): the result was one struct of
/// every tool's fields. Flattened into the event, so the screen reads the
/// same fields.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(untagged)]
enum ToolPayload {
    #[default]
    Plain,
    /// A high resolution's or a conversion's card, and the jobs it started.
    Job(JobPayload),
    /// A download's files.
    Uploads(UploadsPayload),
    /// What `run_code` ran and drew.
    Code(CodePayload),
    /// The frames `video_frames` took.
    Frames(FramesPayload),
    /// The files `present_files` shows.
    Presented(PresentedPayload),
    /// The page `create_simulation` filed in the conversation.
    Simulation(SimulationPayload),
    /// What a generation filed in the conversation (`output=chat`).
    Generated(generation::GeneratedPayload),
    /// The fields an app's tool gave its result for the screen, beyond the
    /// ones every result has (`HostToolOutcome::Done::data`).
    Fields(Map<String, Value>),
}

#[derive(Debug, Clone, Default, Serialize)]
struct JobPayload {
    #[serde(skip_serializing_if = "Option::is_none")]
    source_uuid: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    model_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    scale: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    target_format: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    save_to_storage: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    output_filename: Option<String>,
    /// The first job's id, which the trace's card follows (an upscale's
    /// progress).
    #[serde(skip_serializing_if = "Option::is_none")]
    job_id: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    jobs: Vec<Value>,
}

#[derive(Debug, Clone, Default, Serialize)]
struct UploadsPayload {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    uploaded: Vec<Value>,
    uploaded_count: usize,
}

#[derive(Debug, Clone, Default, Serialize)]
struct CodePayload {
    /// The code `run_code` ran, so the screen can show what was executed.
    code: String,
    /// Pictures it drew, as rows pointing at the conversation's attachment
    /// store. The bytes never ride in the trace: a JSON column over
    /// `MAX_JSON_CHARS` is dropped whole on the way into SQLite.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    figures: Vec<Value>,
    /// Whether its outputs go to storage (a card asks), when they were
    /// asked to.
    #[serde(skip_serializing_if = "Option::is_none")]
    save_to_storage: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize)]
struct FramesPayload {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    figures: Vec<Value>,
}

#[derive(Debug, Clone, Default, Serialize)]
struct PresentedPayload {
    presented_files: Vec<Value>,
}

impl ToolResult {
    fn ok(tool: &str, call_id: &str, step: usize, content: String) -> Self {
        Self {
            event_type: "tool_result".to_string(),
            tool: tool.to_string(),
            call_id: call_id.to_string(),
            step,
            content,
            summary: None,
            error: None,
            retryable: None,
            detail: None,
            duration_ms: None,
            source_count: None,
            file_count: None,
            unit_count: None,
            mode: None,
            sources: Vec::new(),
            images: Vec::new(),
            llm_images: Vec::new(),
            pending_operation: None,
            auto_approved: None,
            operation_result: None,
            raw: None,
            file_free_error: None,
            repeated: false,
            payload: ToolPayload::Plain,
        }
    }

    /// The files the result shows (`present_files`).
    fn presented_files(&self) -> &[Value] {
        match &self.payload {
            ToolPayload::Presented(presented) => &presented.presented_files,
            _ => &[],
        }
    }

    /// A failed call, and whether the model may try it again
    /// (`ToolError::kind`; AR-8).
    fn err(tool: &str, call_id: &str, step: usize, error: impl Into<ToolError>) -> Self {
        let error = error.into();
        let message = shown_error(&error.message);
        let mut out = Self::ok(tool, call_id, step, message.clone());
        out.event_type = "tool_error".to_string();
        out.error = Some(message);
        out.retryable = Some(error.kind == Failure::Retryable);
        out.repeated = error.kind == Failure::Repeated;
        out
    }

    /// An edit that did not apply because of what the file holds.
    fn err_of_file(tool: &str, call_id: &str, step: usize, error: &fs_helpers::EditError) -> Self {
        let mut out = Self::err(tool, call_id, step, error.message.clone());
        out.file_free_error = error.file_free.map(str::to_string);
        out
    }

    /// A failure that quotes the user's files, and the same told without them.
    fn err_without_content(tool: &str, call_id: &str, step: usize, message: String, without_content: String) -> Self {
        let mut out = Self::err(tool, call_id, step, message);
        out.file_free_error = Some(without_content);
        out
    }

    /// The failure as the model is told it. A row whose reads wait for a
    /// click is not told what the failure quotes of a file: that is a read
    /// without a card (security-review-2026-10-10.md SD-66). Every place the
    /// loop keeps a failure for the model asks here, so the same text is
    /// told in each.
    fn error_for_model(&self, confirm_reads: bool) -> Option<&str> {
        let error = self.error.as_deref()?;
        Some(self.file_free_error_for(confirm_reads).unwrap_or(error))
    }

    /// The sentence that stands in for the error, if one does on this row.
    fn file_free_error_for(&self, confirm_reads: bool) -> Option<&str> {
        self.file_free_error.as_deref().filter(|_| confirm_reads)
    }

    fn pending(
        tool: &str,
        call_id: &str,
        step: usize,
        content: String,
        pending_operation: Value,
    ) -> Self {
        let mut out = Self::ok(tool, call_id, step, content);
        out.pending_operation = Some(pending_operation);
        out
    }

    fn into_event(self) -> Value {
        serde_json::to_value(self).unwrap_or_else(|_| json!({}))
    }
}

#[derive(Debug, Clone, Default)]
struct ChatSessionState {
    sources: Vec<Value>,
    presented_files: Vec<Value>,
    tool_trace: Vec<Value>,
    pending_operations: Vec<Value>,
    /// The model's checklist for this turn (`todo_write`).
    todos: Vec<Value>,
    failed_calls: Vec<Value>,
    /// Refuses a call that keeps failing with the same arguments.
    repeat_guard: RepeatGuard,
    /// File operations that failed and were not redone, checked before an
    /// answer is taken as final (ai-chat-write-file-args-2026-09-27.md).
    file_operations: FileOperationLedger,
    final_answer: String,
    mode: String,
    /// The last step's token accounting, for the composer's context gauge.
    context_usage: Option<ContextUsage>,
    /// Language the user is reading the UI in; tool feedback that tells the
    /// model how to phrase things back has to agree with the system prompt.
    language: language::Language,
    /// The conversation holds what a tool read (files, search results, MCP
    /// results, attachments): from then on a web search is a card
    /// (security-review-2026-10-07.md SC-51).
    has_read: bool,
    /// The row wants each read confirmed: what an edit card shows of the
    /// file (its diff, a near match) is the user's, not the model's (SC-57).
    confirm_reads: bool,
    /// The questions this turn's follow-up answered or went past
    /// (`ask_user`): asked again, they are refused.
    answered_questions: AnsweredQuestions,
}

impl ChatSessionState {
    /// Keeps a failed call where the loop tells the model of it again: the
    /// ledger of unfinished work, the repeat guard (whose refusal repeats the
    /// last error) and `failed_calls` (the next tool message's workflow state
    /// and the retry reprompt). All three get the one text this row is told
    /// (`ToolResult::error_for_model`); each of them used to take `error`
    /// whole, and a miss that quoted the file went out through them after
    /// the tool result itself had been cut (security-review-2026-10-10.md
    /// SD-66).
    fn note_failed_call(&mut self, call: &ToolCall, signature: String, result: &ToolResult) {
        let Some(error) = result.error_for_model(self.confirm_reads).map(str::to_string) else {
            return;
        };
        // A refused repeat: the failure it repeats is remembered already.
        if !result.repeated {
            self.file_operations.record(&call.name, &call.arguments, Some(&error));
            self.repeat_guard.record_failure(signature, &error);
        }
        self.failed_calls.push(json!({
            "tool": call.name,
            "tool_call_id": call.id,
            "arguments": call.arguments,
            "error": error,
            "retryable": result.retryable,
        }));
    }
}

mod agent_step;
mod approval;
mod ask_user;
mod attachments;
mod chat_file_jobs;
mod chat_files;
mod config;
mod context;
mod edit_match;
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
mod mcp;
mod media;
mod music;
mod operations;
mod persistence;
mod prompt;
mod run_code;
mod provider;
mod rag_search;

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
mod tool_set;
mod tool_spec;
mod tools;
mod trace;
mod turn_driver;
mod turn_loop;
mod uploads;
mod util;
mod voice;
mod ytdlp_post;

use agent_step::*;
use approval::*;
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
use mcp::*;
use media::*;
use operations::*;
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
use provider::*;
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
pub(crate) use provider::make_ready;
use subagent::*;
use text_diff::*;
use todo_tool::*;
use tool_spec::*;
use tools::*;
use trace::*;
use turn_driver::TurnDriver;
#[cfg(test)]
use turn_driver::place_in_storage;
use turn_loop::*;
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
