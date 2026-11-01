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
/// own. The tests of the loop that runs here read it as the loop's state
/// (`Deref`); the server's own code reads what it keeps.
#[cfg_attr(not(test), derive(Default))]
pub struct ServerState {
    /// The loop's state, for the tests of the loop (the chat's turns run on
    /// AI-Router).
    #[cfg(test)]
    pub core: Arc<ChatState>,
    /// The cards that were run, for the turn that answers them (SC-56).
    pub operation_runs: Arc<OperationRuns>,
    /// The turns running now, by conversation, and who started them.
    pub(super) active_turns: ActiveTurns,
    /// The running turns' events, for a reader who comes back.
    pub(super) live_turns: LiveTurns,
    /// What the model read, for the edits and deletes that require it.
    pub(super) reads: ReadRecords,
    /// The recordings each user has on their way, for the limit of how many
    /// at once.
    pub(super) upload_slots: super::uploads::UploadSlots,
    /// The recordings of voice input being transcribed, one per user.
    pub(super) voice_inputs: super::voice::VoiceInputs,
    /// The short tokens made for the conversations' turns on AI-Router.
    pub(super) router_sessions: super::router_turn::RouterSessions,
}

#[cfg(test)]
impl Default for ServerState {
    fn default() -> Self {
        // The loop's state over what the environment says (`EnvDeployment`).
        let mut state = ChatState::new(Arc::new(super::deployment_env::EnvDeployment));
        state.operation_runs = Arc::default();
        let core = Arc::new(state);
        Self {
            operation_runs: core.operation_runs.clone(),
            core,
            active_turns: Default::default(),
            live_turns: Default::default(),
            reads: Default::default(),
            upload_slots: Default::default(),
            voice_inputs: Default::default(),
            router_sessions: Default::default(),
        }
    }
}

#[cfg(test)]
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

/// The server's chat handles: the shared ones (`AppContext`: the tree, the
/// files, the stores, the jobs), the register of what answers, the settings,
/// the cards waiting for a click and the conversations' files. The chat's turns
/// run on AI-Router, so nothing of a loop's own is held here outside the tests
/// of the loop that runs here (`core`, a `ChatContext`, which then reads as
/// this does: `Deref`). Cloned where a turn moves to a task of its own.
#[derive(Clone)]
pub struct ServerChat {
    /// The server's shared handles.
    pub app: AppContext,
    pub chat: Arc<ServerState>,
    /// The register of what answers, as it is.
    pub liveness: Arc<crate::services::liveness::Liveness>,
    /// The settings now.
    pub settings: Arc<crate::stores::settings_store::SettingsStore>,
    /// The cards waiting for a click, in the conversation store's table.
    pub pending: Arc<super::server_ports::SqlitePending>,
    /// The conversations' files: rows in the store, bytes in the pools.
    pub chat_files: Arc<super::server_ports::PoolChatFiles>,
    #[cfg(test)]
    core: ChatContext,
}

#[cfg(test)]
impl std::ops::Deref for ServerChat {
    type Target = ChatContext;

    fn deref(&self) -> &ChatContext {
        &self.core
    }
}

impl ServerChat {
    /// The chat over the server's handles: the cards in SQLite, the files in
    /// the pools, the settings in the settings store (`server_ports`).
    pub fn new(app: AppContext, chat: Arc<ServerState>) -> Self {
        let pending = Arc::new(super::server_ports::SqlitePending { store: app.ai_chat_store.clone() });
        let chat_files = Arc::new(super::server_ports::PoolChatFiles { store: app.ai_chat_store.clone(), storage: app.storage.clone() });
        #[cfg(test)]
        let core = ChatContext {
            chat: chat.core.clone(),
            settings: app.settings.clone(),
            clients: app.clients.clone(),
            // The loop runs in tests only (the chat's turns run on AI-Router):
            // it is given no model state of its own.
            llm_models: Arc::new(ChatCatalog::refusing()),
            llm_slots: Default::default(),
            row_choice: Default::default(),
            liveness: app.liveness.clone(),
            pending: pending.clone(),
            chat_files: chat_files.clone(),
            own: Arc::new(super::server_ports::ServerHosts { app: app.clone(), chat: chat.clone() }),
            code_files: Arc::new(super::server_ports::NoCodeFiles),
            images: Arc::new(super::server_ports::ServerImages),
        };
        Self {
            liveness: app.liveness.clone(),
            settings: app.settings.clone(),
            pending,
            chat_files,
            app,
            chat,
            #[cfg(test)]
            core,
        }
    }

    /// The loop's context made of the server's, which a loop that holds only
    /// the loop's handles gives back (`OwnHosts`): the server's own side of the
    /// chat is built over it.
    #[cfg(test)]
    pub fn over(core: &ChatContext, app: &AppContext, chat: &Arc<ServerState>) -> Self {
        let mut made = Self::new(app.clone(), chat.clone());
        made.core = core.clone();
        made
    }

    /// The loop's context.
    #[cfg(test)]
    pub fn core(&self) -> &ChatContext {
        &self.core
    }
}
