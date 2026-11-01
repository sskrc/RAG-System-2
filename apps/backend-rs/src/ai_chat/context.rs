//! What the server runs the chat with: the shared handles, and what the server
//! keeps between calls (architecture-review-2026-10-10.md AR-7). The loop has
//! its own (`loop_context.rs`: `ChatContext` and `ChatState`, which hold what
//! it needs and nothing of the server's); these hold those, and the rest: the
//! registries of the turns running now, the uploads being staged, the
//! recordings being transcribed and the files the models read, made once with
//! the handles and held by the API's state, so a test makes its own and a
//! reader sees whose they are.

use super::*;

/// The server's chat state. One is made with the API's state; a test makes its
/// own. It reads as the loop's state (`Deref`) for what the loop keeps.
pub struct ServerState {
    /// What the loop keeps.
    pub core: Arc<ChatState>,
    /// The measurements of the AI services at start and after a settings
    /// change.
    pub startup_benchmarks: Arc<crate::benchmarks::StartupBenchmarks>,
    /// The turns running now, by conversation, and who started them.
    pub(super) active_turns: ActiveTurns,
    /// The running turns' events, for a reader who comes back.
    pub(super) live_turns: LiveTurns,
    /// The GPU groups' runs of chat claims, and the typing pings (SR-68).
    pub(super) gpu_priority: super::runtime::GpuPriority,
    /// What the model read, for the edits and deletes that require it.
    pub(super) reads: ReadRecords,
    /// The recordings each user has on their way, for the limit of how many
    /// at once.
    pub(super) upload_slots: super::uploads::UploadSlots,
    /// The media tools' transcriptions running, and the sections kept.
    pub(super) transcriptions: Transcriptions,
    /// The recordings of voice input being transcribed, one per user.
    pub(super) voice_inputs: super::voice::VoiceInputs,
    /// The short tokens made for the conversations' turns on AI-Router.
    pub(super) router_sessions: super::router_turn::RouterSessions,
}

impl Default for ServerState {
    /// The loop's state over what the environment says (`EnvDeployment`).
    fn default() -> Self {
        Self {
            core: Arc::new(ChatState::new(Arc::new(super::deployment_env::EnvDeployment))),
            startup_benchmarks: Default::default(),
            active_turns: Default::default(),
            live_turns: Default::default(),
            gpu_priority: Default::default(),
            reads: Default::default(),
            upload_slots: Default::default(),
            transcriptions: Default::default(),
            voice_inputs: Default::default(),
            router_sessions: Default::default(),
        }
    }
}

impl std::ops::Deref for ServerState {
    type Target = ChatState;

    fn deref(&self) -> &ChatState {
        &self.core
    }
}

impl ServerState {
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

/// The server's chat handles. The loop is given the narrow ones (`core`, a
/// `ChatContext`: the settings, the HTTP clients, the models' state and slots,
/// the cards waiting for a click, the conversation's files, and the traits by
/// which the server lends it its tools, its storage and its converters). The
/// server's shared handles (`AppContext`: the tree, the files, the stores, the
/// jobs) are `app`, which the server's own side of the chat reads (the driver
/// of a turn, the tools of the files and the media, the cards' runs) and the
/// loop does not: a crate of its own cannot name them.
///
/// It reads as the loop's context (`Deref`), so what the loop has is read
/// from it as it was, and the loop's functions take `&ServerChat` where they
/// take `&ChatContext`. Cloned where a turn moves to a task of its own.
#[derive(Clone)]
pub struct ServerChat {
    /// The server's shared handles. Not the loop's.
    pub app: AppContext,
    pub chat: Arc<ServerState>,
    /// The register of what answers, as it is (the loop has it as a trait).
    pub liveness: Arc<crate::services::liveness::Liveness>,
    core: ChatContext,
}

impl std::ops::Deref for ServerChat {
    type Target = ChatContext;

    fn deref(&self) -> &ChatContext {
        &self.core
    }
}

impl ServerChat {
    /// The chat over the server's handles: the cards in SQLite, the files in
    /// the pools, the settings in the settings store, the own tools, the
    /// storage and the converters of the server (`server_ports`).
    pub fn new(app: AppContext, chat: Arc<ServerState>) -> Self {
        let core = ChatContext {
            chat: chat.core.clone(),
            settings: app.settings.clone(),
            clients: app.clients.clone(),
            llm_models: Arc::new(ChatCatalog::Pulling(app.llm_models.clone())),
            llm_slots: app.llm_slots.clone(),
            row_choice: app.row_choice.clone(),
            liveness: app.liveness.clone(),
            pending: Arc::new(super::server_ports::SqlitePending { store: app.ai_chat_store.clone() }),
            chat_files: Arc::new(super::server_ports::PoolChatFiles { store: app.ai_chat_store.clone(), storage: app.storage.clone() }),
            own: Arc::new(super::server_ports::ServerHosts { app: app.clone(), chat: chat.clone() }),
            code_files: Arc::new(super::code_files::ServerCodeFiles { app: app.clone(), chat: chat.clone() }),
            images: Arc::new(super::server_ports::ServerImages),
        };
        Self { liveness: app.liveness.clone(), app, chat, core }
    }

    /// The same server, with the loop's handles `core` (a test swaps the
    /// cards' store or the conversation's files for its own).
    pub fn with_core(&self, core: ChatContext) -> Self {
        Self { core, ..self.clone() }
    }

    /// The loop's context made of the server's, which a loop that holds only
    /// the loop's handles gives back (`OwnHosts`): the server's own side of the
    /// chat is built over it.
    pub fn over(core: &ChatContext, app: &AppContext, chat: &Arc<ServerState>) -> Self {
        Self { liveness: app.liveness.clone(), app: app.clone(), chat: chat.clone(), core: core.clone() }
    }

    /// The loop's context.
    pub fn core(&self) -> &ChatContext {
        &self.core
    }
}
