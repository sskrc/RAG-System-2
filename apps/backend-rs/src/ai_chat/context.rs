//! What the chat runs with: the shared handles, and what the chat keeps
//! between calls (architecture-review-2026-10-10.md AR-7). The registries
//! of the turns running now, the uploads being staged, the models being
//! pulled and the rest used to be statics; they are the chat's state, made
//! once with the handles and held by the API's state, so a test makes its
//! own and a reader sees whose they are.

use super::*;

/// The chat's own state. One is made with the API's state; a test makes its
/// own.
#[derive(Default)]
pub struct ChatState {
    /// The measurements of the AI services at start and after a settings
    /// change.
    pub startup_benchmarks: Arc<crate::benchmarks::StartupBenchmarks>,
    /// The turns running now, by conversation, and who started them.
    pub(super) active_turns: ActiveTurns,
    /// The running turns' events, for a reader who comes back.
    pub(super) live_turns: LiveTurns,
    /// The cards that were run, for the turn that answers them (SC-56).
    pub(super) operation_runs: OperationRuns,
    /// The GPU groups' runs of chat claims, and the typing pings (SR-68).
    pub(super) gpu_priority: super::runtime::GpuPriority,
    /// What the model read, for the edits and deletes that require it.
    pub(super) reads: ReadRecords,
    /// The trace file (`AI_CHAT_TRACE`), open while tracing is on.
    pub(super) trace: TraceLog,
    /// The uploads' transcriptions, for the chip in the composer.
    pub(super) uploads: UploadJobs,
    /// The recordings each user has on their way, for the limit of how many
    /// at once.
    pub(super) upload_slots: super::uploads::UploadSlots,
    /// The MCP servers as discovered.
    pub(super) mcp: Arc<McpHost>,
    /// The media tools' transcriptions running, and the sections kept.
    pub(super) transcriptions: Transcriptions,
    /// The recordings of voice input being transcribed, one per user.
    pub(super) voice_inputs: super::voice::VoiceInputs,
    /// The apps that gave a turn tools, which run the cards of those tools
    /// when they are approved.
    pub(super) hosts: super::host_tools::HostRegistry,
}

impl ChatState {
    /// Stops the running turn of `session_id` if `uid` started it
    /// ([`ActiveTurns::stop`]).
    pub fn stop_turn(&self, session_id: &str, uid: u32) -> bool {
        self.active_turns.stop(session_id, uid)
    }

    /// Stops the run of the approved card `operation_id` if `uid` clicked it
    /// ([`ActiveTurns::stop_operation`]).
    pub fn stop_operation(&self, operation_id: &str, uid: u32) -> bool {
        self.active_turns.stop_operation(operation_id, uid)
    }

    /// Stops every running turn that runs as `uid`
    /// ([`ActiveTurns::stop_all_of`]). Returns how many.
    pub fn stop_turns_of(&self, uid: u32) -> usize {
        self.active_turns.stop_all_of(uid)
    }
}

/// The chat's handles. The loop (the turn's steps and the tools it runs
/// itself) is given the narrow ones: the settings, the HTTP clients, the
/// models' state and slots, the registers of what answers, the cards waiting
/// for a click and the conversation's files. The server's shared handles
/// (`AppContext`: the tree, the files, the stores, the jobs) are `app`, which
/// the server's own side of the chat reads (the driver of a turn, the tools of
/// the files and the media, the cards' runs) and the loop does not: a guard
/// reads the loop's sources for it (`loop_boundary`). It does not deref to
/// `AppContext`, so reaching it is written, and seen.
/// Cloned where a turn moves to a task of its own.
#[derive(Clone)]
pub struct ChatContext {
    /// The server's shared handles. Not the loop's.
    pub app: AppContext,
    pub chat: Arc<ChatState>,
    pub settings: Arc<dyn super::ports::CurrentSettings>,
    pub clients: crate::common::http::Clients,
    pub llm_models: Arc<crate::common::llm::ModelCatalog<crate::common::ollama::Pulls>>,
    pub llm_slots: Arc<crate::common::llm_slots::LlmSlots>,
    pub row_choice: Arc<crate::common::row_choice::RowChoice>,
    pub liveness: Arc<crate::services::liveness::Liveness>,
    /// The cards waiting for a click (`ports::PendingStore`).
    pub pending: Arc<dyn super::ports::PendingStore>,
    /// The files of the conversations (`ports::ChatFiles`).
    pub chat_files: Arc<dyn super::ports::ChatFiles>,
}

impl ChatContext {
    /// The chat over the server's handles: the cards in SQLite, the files in
    /// the pools, the settings in the settings store (`server_ports`).
    pub fn new(app: AppContext, chat: Arc<ChatState>) -> Self {
        Self {
            settings: app.settings.clone(),
            clients: app.clients.clone(),
            llm_models: app.llm_models.clone(),
            llm_slots: app.llm_slots.clone(),
            row_choice: app.row_choice.clone(),
            liveness: app.liveness.clone(),
            pending: Arc::new(super::server_ports::SqlitePending { store: app.ai_chat_store.clone() }),
            chat_files: Arc::new(super::server_ports::PoolChatFiles { store: app.ai_chat_store.clone(), storage: app.storage.clone() }),
            app,
            chat,
        }
    }
}
