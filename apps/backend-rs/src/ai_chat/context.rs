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

/// The chat's handles: the shared ones (`AppContext`, which it derefs to)
/// and the chat's state. Cloned where a turn moves to a task of its own.
#[derive(Clone)]
pub struct ChatContext {
    pub app: AppContext,
    pub chat: Arc<ChatState>,
}

impl ChatContext {
    pub fn new(app: AppContext, chat: Arc<ChatState>) -> Self {
        Self { app, chat }
    }
}

impl std::ops::Deref for ChatContext {
    type Target = AppContext;

    fn deref(&self) -> &AppContext {
        &self.app
    }
}
