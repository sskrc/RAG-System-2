//! What the turn engine is held to on this machine, made of the settings
//! (`common::settings`, the `ai_chat_*` rows) when the engine starts: the
//! switches and times of the turns, what the chat's harness reaches (the web
//! search, the MCP servers, the step limits, the sandbox of the model's code)
//! and the limits of the files the engine keeps. The harness reads no variable
//! of the process: it is given these as its `Deployment`.
//!
//! A turn reads [`TurnsConfig`] as it was when the engine was made; a setting
//! changed in the screen is seen at the next start of the backend (the
//! harness's own connections to the MCP servers are made from it).

use crate::common::settings::Settings;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::time::Duration;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FilesConfig {
    /// The store's directory.
    pub dir: PathBuf,
    /// What the whole store may hold, in MiB: past it a holder's own oldest files go.
    pub total_mb: u64,
    /// The largest file, in MiB.
    pub max_file_mb: u64,
    /// How many files the chat keeps in all.
    pub files_per_token: u64,
    /// How many files one user may be sending at once.
    pub uploads_per_token: usize,
    /// The room, in all, for the files coming in and not yet kept; none: four
    /// files of the largest size.
    pub spool_mb: Option<u64>,
    /// How long an upload may send nothing before it is ended.
    pub upload_idle_seconds: u64,
    /// How often what ran out is removed.
    pub sweep_seconds: u64,
}

impl FilesConfig {
    pub fn upload_idle(&self) -> Duration {
        Duration::from_secs(self.upload_idle_seconds.max(1))
    }

    pub fn total_bytes(&self) -> u64 {
        self.total_mb.saturating_mul(1 << 20)
    }

    pub fn max_file_bytes(&self) -> u64 {
        self.max_file_mb.saturating_mul(1 << 20)
    }

    pub fn spool_bytes(&self) -> u64 {
        match self.spool_mb {
            Some(mb) => mb.saturating_mul(1 << 20),
            None => self.max_file_bytes().saturating_mul(4),
        }
    }

    /// The store's directory.
    pub fn place(&self) -> PathBuf {
        self.dir.clone()
    }

    pub fn sweep_every(&self) -> Duration {
        Duration::from_secs(self.sweep_seconds.max(1))
    }

    /// The defaults, for a store in `dir`.
    pub fn in_dir(dir: PathBuf) -> Self {
        Self { dir, total_mb: 10 * 1024, max_file_mb: 512, files_per_token: 10_000, uploads_per_token: 4, spool_mb: None, upload_idle_seconds: 60, sweep_seconds: 60 }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SandboxConfig {
    pub broker: PathBuf,
    pub timeout_seconds: u64,
    pub memory_mb: u64,
    pub cpus: String,
    pub pids: u64,
    pub tmpfs_mb: u64,
    pub workspace_mb: u64,
    pub max_output_files: usize,
    pub max_output_bytes: u64,
    pub max_input_bytes: u64,
    pub concurrent: usize,
    pub concurrent_per_user: usize,
    /// How many runs at once, whatever users: the chat's own.
    pub concurrent_per_token: usize,
}

impl Default for SandboxConfig {
    fn default() -> Self {
        Self {
            broker: PathBuf::from(ai_harness::code_sandbox::DEFAULT_SOCKET),
            timeout_seconds: 30,
            memory_mb: 1024,
            cpus: "1.0".to_string(),
            pids: 128,
            tmpfs_mb: 64,
            workspace_mb: 128,
            max_output_files: 8,
            max_output_bytes: 8 << 20,
            max_input_bytes: 32 << 20,
            concurrent: 2,
            concurrent_per_user: 1,
            concurrent_per_token: 1,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TraceConfig {
    pub enabled: bool,
    pub include_text: bool,
    pub preview_chars: usize,
    pub path: PathBuf,
    pub max_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HarnessConfig {
    pub searxng_url: Option<String>,
    pub web_search: bool,
    pub searxng_user_agent: String,
    pub searxng_timeout_seconds: u64,
    pub mcp_servers: BTreeMap<String, serde_json::Value>,
    pub mcp_idle_seconds: u64,
    pub mcp_timeout_seconds: u64,
    pub mcp_cache_seconds: u64,
    pub mcp_roots: Vec<PathBuf>,
    pub agent_max_steps: usize,
    pub subagent_max_steps: usize,
    pub direct_image_input: bool,
    pub direct_image_max_bytes: usize,
    pub sandbox: SandboxConfig,
    pub trace: TraceConfig,
}

impl HarnessConfig {
    /// What the harness is given: the machine's answers, as fixed ones. A card
    /// waits for `pending_ttl`.
    pub fn deployment(&self, pending_ttl: Duration, hidden_places: Vec<PathBuf>) -> ai_harness::FixedDeployment {
        let roots = self
            .mcp_roots
            .iter()
            .filter_map(|root| {
                let uri = ai_harness::path_to_file_uri(&root.to_string_lossy())?;
                let name = root.file_name().map(|name| name.to_string_lossy().to_string()).unwrap_or_else(|| uri.clone());
                Some(serde_json::json!({"uri": uri, "name": name}))
            })
            .collect();
        let sandbox = &self.sandbox;
        let trace = &self.trace;
        ai_harness::FixedDeployment {
            search: ai_harness::SearchConfig {
                // The switch alone: the URL is one way to search, AI-Router's another.
                enabled: self.web_search,
                url: self.searxng_url.clone().unwrap_or_default().trim().trim_end_matches('/').to_string(),
                user_agent: self.searxng_user_agent.clone(),
                timeout: Duration::from_secs(self.searxng_timeout_seconds),
            },
            mcp_enabled: !self.mcp_servers.is_empty(),
            mcp_servers: serde_json::json!({"mcpServers": self.mcp_servers}),
            mcp_roots: roots,
            mcp_idle: Duration::from_secs(self.mcp_idle_seconds),
            mcp_timeout: Duration::from_secs(self.mcp_timeout_seconds),
            mcp_cache_ttl: Duration::from_secs(self.mcp_cache_seconds),
            agent_max_steps: self.agent_max_steps,
            subagent_max_steps: self.subagent_max_steps.max(1),
            sandbox: ai_harness::SandboxSettings {
                limits: ai_harness::code_sandbox::SandboxLimits {
                    broker: sandbox.broker.clone(),
                    timeout: Duration::from_secs(sandbox.timeout_seconds.clamp(1, 600)),
                    memory_mb: sandbox.memory_mb,
                    cpus: ai_harness::code_sandbox::sanitized_cpus(&sandbox.cpus),
                    pids: sandbox.pids,
                    tmpfs_mb: sandbox.tmpfs_mb,
                    workspace_mb: sandbox.workspace_mb,
                    max_output_files: sandbox.max_output_files,
                    max_output_bytes: sandbox.max_output_bytes,
                    max_input_bytes: sandbox.max_input_bytes,
                },
                concurrent: sandbox.concurrent.max(1),
                concurrent_per_user: sandbox.concurrent_per_user.max(1),
                concurrent_per_group: sandbox.concurrent_per_token.max(1),
                save_enabled: false,
            },
            direct_image_input: self.direct_image_input,
            direct_image_max_bytes: self.direct_image_max_bytes,
            trace: ai_harness::TraceSettings {
                enabled: trace.enabled,
                include_text: trace.include_text,
                preview_chars: trace.preview_chars,
                path: trace.path.clone(),
                max_bytes: trace.max_bytes,
            },
            pending_ttl,
            // A stdio MCP server is started with the backend's own environment taken
            // out of its own, by name (`env -u`): the launcher does not empty it by itself.
            environment_names: ai_chat_base::env::environment_names(),
            hidden_places,
        }
    }
}

/// The turn API's switches and times.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnsConfig {
    pub code_sandbox: bool,
    pub http_request: bool,
    pub http_allow_hosts: String,
    pub browser_cdp_url: Option<String>,
    pub host_call_seconds: u64,
    pub card_ttl_seconds: u64,
    pub max_running: usize,
    pub parallel_reads: u64,
    pub parallel_subagents: u64,
    pub yt_dlp: bool,
    pub yt_dlp_program: Option<PathBuf>,
    pub media_runs: usize,
    pub media_runs_per_token: usize,
}

impl TurnsConfig {
    pub fn host_call(&self) -> Duration {
        Duration::from_secs(self.host_call_seconds.max(1))
    }

    pub fn card_ttl(&self) -> Duration {
        Duration::from_secs(self.card_ttl_seconds.max(60))
    }
}

impl Default for TurnsConfig {
    fn default() -> Self {
        Self {
            code_sandbox: false,
            http_request: false,
            http_allow_hosts: String::new(),
            browser_cdp_url: None,
            host_call_seconds: 600,
            card_ttl_seconds: 6 * 60 * 60,
            max_running: 16,
            parallel_reads: 4,
            parallel_subagents: 4,
            yt_dlp: false,
            yt_dlp_program: None,
            media_runs: 2,
            media_runs_per_token: 1,
        }
    }
}

/// The engine's configuration: the switches, the harness's and the files'.
#[derive(Debug, Clone)]
pub struct Config {
    /// The external APIs the models may be called through (`ai_chat_connections`).
    pub connections: Vec<crate::common::chat_connections::ConnectionConfig>,
    pub turns: TurnsConfig,
    pub harness: HarnessConfig,
    pub files: FilesConfig,
}

fn non_empty(text: &str) -> Option<String> {
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_string())
}

impl Config {
    /// The configuration the settings say. `data_dir` is where the engine
    /// keeps its files and its trace. An MCP definition that is not a table
    /// is dropped (the row is the admin's and its screen checks it).
    pub fn from_settings(settings: &Settings, data_dir: &std::path::Path) -> Self {
        let mcp_servers: BTreeMap<String, serde_json::Value> = serde_json::from_str::<BTreeMap<String, serde_json::Value>>(&settings.ai_chat_mcp_servers)
            .unwrap_or_default()
            .into_iter()
            .filter(|(name, spec)| spec.is_object() && ai_chat_base::mcp_confine::valid_name(name))
            .filter(|(name, _)| settings.ai_chat_mcp_enabled.is_empty() || settings.ai_chat_mcp_enabled.contains(name))
            .collect();
        let clamp = |value: u64, most: u64| value.clamp(1, most) as usize;
        let turns = TurnsConfig {
            code_sandbox: settings.ai_chat_code_sandbox,
            http_request: settings.ai_chat_http_request,
            http_allow_hosts: settings.ai_chat_http_allow_hosts.clone(),
            browser_cdp_url: non_empty(&settings.ai_chat_browser_cdp_url),
            host_call_seconds: settings.ai_chat_host_call_seconds,
            card_ttl_seconds: super::super::deployment_env::pending_ttl_secs().max(60) as u64,
            max_running: if settings.ai_chat_max_turns == 0 { usize::MAX } else { settings.ai_chat_max_turns as usize },
            parallel_reads: clamp(settings.ai_chat_parallel_reads, 16) as u64,
            parallel_subagents: clamp(settings.ai_chat_parallel_subagents, 8) as u64,
            yt_dlp: settings.ai_chat_yt_dlp,
            yt_dlp_program: non_empty(&settings.ai_chat_yt_dlp_program).map(PathBuf::from),
            media_runs: settings.ai_chat_media_runs.max(1) as usize,
            media_runs_per_token: settings.ai_chat_media_runs_per_user.max(1) as usize,
        };
        let sandbox = SandboxConfig {
            broker: PathBuf::from(settings.ai_chat_sandbox_broker.trim()),
            timeout_seconds: settings.ai_chat_sandbox_timeout_seconds,
            memory_mb: settings.ai_chat_sandbox_memory_mb,
            concurrent: settings.ai_chat_sandbox_concurrent.max(1) as usize,
            concurrent_per_user: settings.ai_chat_sandbox_concurrent_per_user.max(1) as usize,
            ..SandboxConfig::default()
        };
        let harness = HarnessConfig {
            searxng_url: non_empty(&settings.ai_chat_searxng_url),
            web_search: settings.ai_chat_web_search,
            searxng_user_agent: settings.ai_chat_searxng_user_agent.clone(),
            searxng_timeout_seconds: settings.ai_chat_searxng_timeout_seconds,
            mcp_servers,
            mcp_idle_seconds: settings.ai_chat_mcp_idle_seconds,
            mcp_timeout_seconds: settings.ai_chat_mcp_timeout_seconds,
            mcp_cache_seconds: settings.ai_chat_mcp_cache_seconds,
            mcp_roots: settings.ai_chat_mcp_roots.iter().map(PathBuf::from).filter(|root| root.is_absolute()).collect(),
            agent_max_steps: settings.ai_chat_agent_max_steps as usize,
            subagent_max_steps: settings.ai_chat_subagent_max_steps as usize,
            direct_image_input: super::super::deployment_env::direct_image_input_enabled(),
            direct_image_max_bytes: super::super::deployment_env::direct_image_max_bytes(),
            sandbox,
            trace: TraceConfig { enabled: false, include_text: false, preview_chars: 240, path: data_dir.join("chat-trace.log"), max_bytes: 16 << 20 },
        };
        let mut files = FilesConfig::in_dir(data_dir.join("ai-chat-engine-files"));
        files.total_mb = settings.ai_chat_engine_files_total_mb;
        files.max_file_mb = settings.ai_chat_engine_file_max_mb;
        // A row that does not read is dropped with a word (the settings screen refuses it).
        let connections = crate::common::chat_connections::parse(&settings.ai_chat_connections).unwrap_or_else(|errors| {
            tracing::warn!(?errors, "ai_chat_connections does not read; no external API is used");
            Vec::new()
        });
        Self { connections, turns, harness, files }
    }
}

impl Default for Config {
    fn default() -> Self {
        Self::from_settings(&Settings::default(), std::path::Path::new("/var/lib/rag-system"))
    }
}
