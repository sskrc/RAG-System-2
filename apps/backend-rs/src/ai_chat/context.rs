//! What the server runs the chat with: the shared handles, and what the server
//! keeps between calls (architecture-review-2026-10-10.md AR-7): the registries
//! of the turns running now, the uploads being staged, the recordings being
//! transcribed and the files the models read, made once with the handles and
//! held by the API's state, so a test makes its own and a reader sees whose
//! they are. The chat's turns run on the chat server; nothing of a loop is held here.

use super::*;

/// The server's chat state. One is made with the API's state; a test makes its
/// own.
#[derive(Default)]
pub struct ServerState {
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
    /// The dialogues (the call mode's full-duplex model) open now, one per user.
    pub(super) dialogue_calls: super::dialogue::DialogueCalls,
    /// The turn engine, made when the first chat call needs it (`engine_for`):
    /// none when it could not start (its files' store could not be opened). Made
    /// again when the chat's settings change (`replace_engine`).
    engine: parking_lot::Mutex<Option<Option<Arc<super::turns::engine::Engine>>>>,
    /// What a card's click said when it failed to run, for the turn that follows.
    pub(super) failed_clicks: super::chat_cards::FailedClicks,
    /// What answers the page `view_file` draws a file in with the server's own
    /// routes (`view_page::PageServer`): the API sets it when its router is
    /// built, as the chat is a layer below the API and does not name it.
    pub(crate) page_server: std::sync::OnceLock<Arc<dyn super::view_page::PageServer>>,
    /// What opens a view of a file on the office server for the spreadsheet
    /// tools (`sheet_tools::OfficeDocuments`): the API sets it with its router,
    /// as it holds the WOPI keys (claude-sheet-collabora-2026-12-04.md).
    pub(crate) office: std::sync::OnceLock<Arc<dyn super::sheet_tools::OfficeDocuments>>,
    /// The documents the spreadsheet tools open that are no file of the tree
    /// (a file of a conversation, a working copy of one): the WOPI routes
    /// serve them by their `ai_<uuid>` (sheet-tools-chat-files-2026-12-11.md).
    pub(crate) office_documents: crate::services::office_documents::OwnDocuments,
    /// One spreadsheet edit of a file at a time, by its uuid.
    pub(super) sheet_edits: crate::common::keyed_locks::KeyedLocks<String>,
    /// A test's line to the engine, scripted (`scripted_line`): used in place of
    /// the engine's own.
    #[cfg(test)]
    pub(super) scripted: parking_lot::Mutex<Option<Arc<dyn super::turns::engine::Line>>>,
}

impl ServerState {
    /// The turn engine, made once over `app`'s handles (and again by
    /// [`Self::replace_engine`]). None when it did not start (said in the log).
    pub(super) fn engine_for(&self, app: &AppContext) -> Option<Arc<super::turns::engine::Engine>> {
        self.engine.lock().get_or_insert_with(|| Self::made(app)).clone()
    }

    fn made(app: &AppContext) -> Option<Arc<super::turns::engine::Engine>> {
        let dir = engine_dir();
        match super::turns::engine::Engine::open(app, &dir) {
            Ok(engine) => {
                let engine = Arc::new(engine);
                if tokio::runtime::Handle::try_current().is_ok() {
                    engine.spawn_background();
                }
                Some(engine)
            }
            Err(error) => {
                tracing::error!(%error, dir = %dir.display(), "AI chat: the turn engine did not start: the chat has no turns");
                None
            }
        }
    }

    /// The chat's settings changed: a new engine over them takes the old one's
    /// place, and the old one is retired (its background tasks end, its MCP
    /// connections close once its running turns have ended: a turn runs on the
    /// engine it started on). Nothing is done before the first call made an
    /// engine: that one reads the settings as they are.
    pub fn replace_engine(&self, app: &AppContext) {
        let old = {
            let mut slot = self.engine.lock();
            if slot.is_none() {
                return;
            }
            // An engine that cannot start now keeps the old one: the chat is not left with none.
            let Some(new) = Self::made(app) else { return };
            slot.replace(Some(new)).flatten()
        };
        tracing::info!("AI chat: the chat's settings changed; the turn engine was made again");
        if let Some(old) = old {
            if tokio::runtime::Handle::try_current().is_ok() {
                tokio::spawn(old.retire());
            }
        }
    }

    /// The engine now, for the status of the settings screen.
    pub fn engine_now(&self) -> Option<Arc<super::turns::engine::Engine>> {
        self.engine.lock().clone().flatten()
    }

    /// Stops the running turn of `session_id` if `uid` started it
    /// ([`ActiveTurns::stop`]).
    pub fn stop_turn(&self, session_id: &str, uid: u32) -> bool {
        self.active_turns.stop(session_id, uid)
    }

    /// A message `uid` sent while the turn of `session_id` answers, for its
    /// loop (chat-steer-and-stop-restore-2026-11-23.md). None when no turn of
    /// theirs runs there.
    pub async fn steer_turn(&self, session_id: &str, uid: u32, message_id: &str, text: &str) -> Option<super::turns::engine::SteerTaken> {
        let relay = self.active_turns.steer(session_id, uid)?;
        Some(relay.send(message_id, text).await)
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
/// run on the chat server, so nothing of a loop's own is held here. Cloned where a
/// turn moves to a task of its own.
#[derive(Clone)]
pub struct ServerChat {
    /// The server's shared handles.
    pub app: AppContext,
    pub chat: Arc<ServerState>,
    /// The turn engine (`turns`): the chat's turns run in this process.
    pub engine: Option<Arc<super::turns::engine::Engine>>,
    /// The register of what answers, as it is.
    pub liveness: Arc<crate::services::liveness::Liveness>,
    /// The settings now.
    pub settings: Arc<crate::stores::settings_store::SettingsStore>,
    /// The cards waiting for a click, in the conversation store's table.
    pub pending: Arc<super::server_ports::SqlitePending>,
    /// The conversations' files: rows in the store, bytes in the pools.
    pub chat_files: Arc<super::server_ports::PoolChatFiles>,
}

impl ServerChat {
    /// What a turn can do, as the engine last worked it out (nothing is asked
    /// here); none when the engine did not start or has not worked it out yet.
    pub fn chat_capabilities(&self) -> Option<Arc<ai_host_contract::capabilities::Capabilities>> {
        self.engine.as_ref()?.peek_capabilities()
    }

    /// The chat over the server's handles: the cards in SQLite, the files in
    /// the pools, the settings in the settings store (`server_ports`).
    pub fn new(app: AppContext, chat: Arc<ServerState>) -> Self {
        let pending = Arc::new(super::server_ports::SqlitePending { store: app.ai_chat_store.clone() });
        let chat_files = Arc::new(super::server_ports::PoolChatFiles { store: app.ai_chat_store.clone(), storage: app.storage.clone() });
        let engine = chat.engine_for(&app);
        Self { engine, liveness: app.liveness.clone(), settings: app.settings.clone(), pending, chat_files, app, chat }
    }
}

/// Where the turn engine keeps its files: under the data directory; a test's own
/// directory under the one of the test process.
fn engine_dir() -> std::path::PathBuf {
    #[cfg(test)]
    {
        let dir = crate::common::scratch::test_root().join(format!("ai-chat-engine-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).expect("a directory for the engine's files");
        dir
    }
    #[cfg(not(test))]
    {
        crate::common::data_dir::root().join("ai-chat-engine")
    }
}
