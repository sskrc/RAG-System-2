//! The MCP host: the servers a deployment defines, their tools, resources and
//! prompts, the connections to them, and the calls. The types are here; what
//! they do is in the parts (backend-split-mcp-2026-11-30.md).

use super::*;

mod launch;
mod client;
mod connection;
mod config;
mod reply;
mod media;
mod cards;
mod host;
mod calls;

// Every public item of the parts keeps its path, `mcp::…` (and the crate's
// `pub use mcp::*`), by name.
pub use launch::{STDIO_KEPT_ENV, STDIO_FIRST, STDIO_RESTORE, stdio_launch_taking_out, stdio_launch, STDIO_ENV_PREFIX, valid_env_name, reserved_env_name, launch_environment};
pub use client::{mcp_client_details, create_mcp_client, mcp_transport_options, mcp_request_options, optional_headers};
pub use connection::{classify_sdk_error, MCP_PING_AFTER, connect, connect_with, watch_idle, is_connection_error, not_delivered, request, list_server};
pub use config::{root_from_value, path_to_file_uri, expand_user_path, lexical_normalize_path, value_string_list, value_string_map, config_value_to_string, extract_servers, duplicate_tool_suffix, redacted_config, is_secret_mcp_key, safe_name_with_fallback, merge_json_values};
pub use reply::{mcp_structured_content, mcp_tool_content, mcp_clean_text, mcp_field_any, mcp_visible_images, result_of_reply, generated_of};
pub use media::{MCP_MEDIA_FILES, MCP_MEDIA_MAX_BYTES, strip_media_data, sniff_audio, file_media, keep};
pub use cards::{mcp_pending_operation, mcp_approval_key, card_matches_mapping, MCP_CARD_ARGUMENT_CHARS, mcp_arguments_for_card};
pub use host::{mcp_host_status, status_value, plain_name_owners, register_discovered_tool, resource_tools, prompt_tools};

#[derive(Debug, Clone)]
pub struct McpToolMapping {
    /// The name the model sees (`mcp__<server>__<tool>`, with the suffix a
    /// taken name gets): what a policy's `tools` names.
    pub exposed_name: String,
    pub server: String,
    pub tool: String,
    pub kind: String,
    pub require_approval: bool,
    /// The server's `readOnlyHint` for the tool (a meta-tool of the host is not).
    pub read_only: bool,
}

use ai_chat_base::confine::Lease;

use ai_host_contract::tool_policy::{mcp_provider, McpToolOf, ToolPolicy};

use rust_mcp_sdk::error::McpSdkError;

use rust_mcp_sdk::TransportError;

use sha1::{Digest, Sha1};

/// Why an MCP server could not be listed or called, as a code the settings screen words
/// (the raw text stays beside it, for "詳しく"): decided where the failure is still typed
/// (`connect_with`, `classify_sdk_error`), never read back from its words.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum McpFailureCode {
    /// The definition is switched off or does not parse.
    Invalid,
    /// The egress proxy or the library's proxy settings are wrong, so the server was not started.
    Blocked,
    /// The program could not be started (no such command, no uid or home, a process error).
    NotStarted,
    /// A remote server did not take the connection.
    Unreachable,
    /// It did not answer in time.
    Timeout,
    /// It answered 401 or 403.
    Unauthorized,
    /// It answered, but not in the protocol (a wrong content type, an error of the exchange).
    Protocol,
}

impl McpFailureCode {
    pub const ALL: [McpFailureCode; 7] = [Self::Invalid, Self::Blocked, Self::NotStarted, Self::Unreachable, Self::Timeout, Self::Unauthorized, Self::Protocol];
}

/// A failure to reach an MCP server: its code and the words it came with.
#[derive(Debug, Clone)]
pub struct McpFailure {
    pub code: McpFailureCode,
    pub message: String,
}

impl McpFailure {
    pub fn new(code: McpFailureCode, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
}

impl std::fmt::Display for McpFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl From<McpFailure> for String {
    fn from(failure: McpFailure) -> String {
        failure.message
    }
}

#[derive(Debug, Clone)]
pub struct McpServerSpec {
    pub name: String,
    pub transport: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: HashMap<String, String>,
    pub url: String,
    pub headers: HashMap<String, String>,
    pub allow_tools: HashSet<String>,
    pub deny_tools: HashSet<String>,
    pub expose_resources: bool,
    pub expose_prompts: bool,
    pub require_approval: bool,
    /// `network = true`: a stdio server that may reach the public web, through the
    /// chat server's egress proxy and nothing else. `false` (the default): it runs
    /// in a network namespace with nothing in it. Not for an HTTP or SSE server,
    /// which is no child of ours: its requests are the chat server's own, sent
    /// through the same proxy (`library_proxy_problem`).
    pub network: bool,
    /// Tools (by the server's name for them, meta-tools included) that run
    /// without a card although the server asks for one.
    pub auto_approve: HashSet<String>,
}

#[derive(Clone, Default)]
pub struct AiChatMcpClientHandler {
    pub roots: Vec<Value>,
}

impl AiChatMcpClientHandler {
    pub fn new(roots: Vec<Value>) -> Self {
        Self { roots }
    }
}

/// One server's life as the harness holds it: from before its client is made until
/// after it is dropped. A stdio server as root has a lease (its uid, its home and
/// its cgroup); when the last lease of the name is dropped, everything of its
/// uid is killed and its cgroup and claim are let go (`confine`). Declare it
/// before the client: locals drop in reverse order.
pub struct StdioRun {
    lease: Option<Lease>,
}

#[derive(Clone, Default)]
pub struct McpHostState {
    pub cache_signature: String,
    pub cache_expires_at: Option<Instant>,
    pub tools: Vec<Value>,
    pub tool_map: HashMap<String, McpToolMapping>,
    pub resources: HashMap<String, Vec<Value>>,
    pub resource_templates: HashMap<String, Vec<Value>>,
    pub prompts: HashMap<String, Vec<Value>>,
    pub capabilities: HashMap<String, Value>,
    pub errors: Vec<Value>,
    pub last_config: HashMap<String, Value>,
}

/// The MCP servers' tools, resources and prompts as discovered, the sweep
/// that discovers them, and the connections the sweep and the calls share
/// (ai-router-2026-11-01.md A6). In the chat's state.
pub struct McpHost {
    pub state: tokio::sync::Mutex<McpHostState>,
    /// Held for the duration of a discovery sweep, so that concurrent
    /// callers queue here instead of each starting their own sweep.
    pub refresh_lock: tokio::sync::Mutex<()>,
    /// A sweep started behind an answer is running (`spawn_refresh`): the
    /// callers that find the list old meanwhile start no other.
    refreshing: Arc<std::sync::atomic::AtomicBool>,
    /// A server is started once and kept: one connection per server, closed
    /// when nobody has used it for the deployment's `mcp_idle`.
    pub pool: McpPool,
    /// What the machine says (`Deployment`): whether MCP is on, the servers,
    /// the roots, the times.
    pub deployment: Arc<dyn Deployment>,
    /// The tests' own definitions and idle time, so that they do not share
    /// the process's environment.
    #[cfg(any(test, feature = "test-support"))]
    pub config_override: Option<Value>,
    #[cfg(any(test, feature = "test-support"))]
    pub idle_override: Option<Duration>,
}

impl Default for McpHost {
    fn default() -> Self {
        Self::new(Arc::new(FixedDeployment::default()))
    }
}

// ---------------------------------------------------------------------------
// The connections (ai-router-2026-11-01.md A6)
// ---------------------------------------------------------------------------

/// One server's open client. The stdio process (or the session of an HTTP
/// server) lives as long as this does.
pub struct McpConnection {
    pub client: Arc<rust_mcp_sdk::mcp_client::ClientRuntime>,
    /// After the client, which drops first: what the server leaves behind is
    /// killed with the server, when the last lease of its name is dropped
    /// (SD-64, RS5).
    pub _run: StdioRun,
    /// The egress proxy the server is sent through, kept for as long as it is.
    pub _egress: Option<Arc<ai_chat_base::egress_proxy::EgressProxy>>,
    /// The definition it was opened for: a changed one opens a new one.
    pub signature: String,
    /// How long a `ping` is waited for.
    pub ping_limit: Duration,
    pub usage: std::sync::Mutex<ConnectionUse>,
    pub closed: std::sync::atomic::AtomicBool,
}

pub struct ConnectionUse {
    /// The requests in progress. A connection with any is not closed for
    /// being idle.
    pub in_flight: usize,
    pub last_used: Instant,
    /// The requests it has answered: none means it was just opened.
    pub served: u64,
}

/// A request in progress on a connection, until it is dropped.
pub struct InFlight(Arc<McpConnection>);

impl Drop for InFlight {
    fn drop(&mut self) {
        let mut usage = self.0.usage.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        usage.in_flight = usage.in_flight.saturating_sub(1);
        usage.last_used = Instant::now();
    }
}

/// A server's place in the pool. Held while its connection is made, so that
/// two calls that need it do not start two processes.
#[derive(Default)]
pub struct McpSlot {
    pub live: tokio::sync::Mutex<Option<Arc<McpConnection>>>,
}

#[derive(Default)]
pub struct McpPool {
    pub slots: std::sync::Mutex<HashMap<String, Arc<McpSlot>>>,
}

/// What the server answered to a call.
pub enum McpReply {
    Tool(rust_mcp_sdk::schema::CallToolResult),
    Resource(rust_mcp_sdk::schema::ReadResourceResult),
    Prompt(rust_mcp_sdk::schema::GetPromptResult),
    Resources(rust_mcp_sdk::schema::ListResourcesResult),
    Prompts(rust_mcp_sdk::schema::ListPromptsResult),
    Nothing,
}

#[derive(Debug, Clone)]
pub struct DiscoveredServer {
    pub tools: Vec<Value>,
    pub resources: Vec<Value>,
    pub resource_templates: Vec<Value>,
    pub prompts: Vec<Value>,
    pub capabilities: Value,
}

// ---------------------------------------------------------------------------
// Pictures and sounds in a result (ai-router-2026-11-01.md A6)
// ---------------------------------------------------------------------------

/// A picture or a sound a tool returned: base64 as the server sent it, and
/// the type it said.
pub struct McpMedia {
    pub sound: bool,
    pub mime: String,
    pub data: String,
}

/// Where an MCP result's pictures and sounds go: the files of the
/// conversation (the message that holds the call, or the card), and, when the
/// turn's row takes images, the model.
pub struct McpSink<'a> {
    pub state: &'a ChatContext,
    pub file_to: Option<&'a FileTo>,
    /// The turn's rows: with them, a picture is shown to the model too.
    pub models: Option<&'a TurnModels>,
}

/// The message of a conversation that the files go under.
#[derive(Debug, Clone)]
pub struct FileTo {
    pub session_id: String,
    pub message_id: String,
}

impl FileTo {
    pub fn of_turn(turn: &TurnRecord) -> Self {
        Self { session_id: turn.session_id.clone(), message_id: turn.assistant_message_id.clone() }
    }
}

/// What came of a result's pictures and sounds.
#[derive(Default)]
pub struct FiledMedia {
    /// The files put in the conversation, as the card lists them.
    pub generated: Vec<Value>,
    /// Pictures for the model: base64 of the copy a converter made.
    pub llm_images: Vec<String>,
    /// Lines for the model, after the result's text.
    pub notes: Vec<String>,
}

#[cfg(test)]
use launch::STDIO_ROOT_PATH;

/// What of the MCP host the server's own tests had: the definitions a user is
/// shown, the cards, the stdio servers' environment and users, the
/// connections.
#[cfg(test)]
mod server_free_tests;
