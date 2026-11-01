//! The server's side of `ports.rs`: the cards and the conversation's files in
//! SQLite and the pools, and the settings in the settings store.
//!
//! The only place the loop's three questions are answered with a store. It is
//! made with the handles (`ServerChat::new`), so a test that makes its own
//! handles has its own.

use super::ports::{ChatFiles, CurrentSettings, FileRow, ListedFile, Maker, PendingStore, PendingTake, StagedFile};
use super::*;
use crate::common::disk_floor::DiskFloor;
use crate::stores::ai_chat_store::{AiChatStore, MessageRole, PendingTake as StoredTake};
use crate::stores::settings_store::SettingsStore;

impl CurrentSettings for SettingsStore {
    fn current(&self) -> Arc<crate::common::settings::Settings> {
        SettingsStore::current(self)
    }
}

/// The cards waiting for a click, in the conversation store's table
/// (`ai_chat_pending_operations`).
pub(super) struct SqlitePending {
    pub(super) store: Arc<AiChatStore>,
}

impl PendingStore for SqlitePending {
    fn put(
        &self,
        operation_id: &str,
        owner_uid: u32,
        session_id: Option<&str>,
        operation: &Value,
        ttl_secs: i64,
        max_per_owner: i64,
    ) -> Result<(), String> {
        self.store
            .put_pending_operation(operation_id, owner_uid, session_id, operation, ttl_secs, max_per_owner)
            .map_err(|error| error.to_string())
    }

    fn take(&self, operation_id: &str, owner_uid: u32, ttl_secs: i64) -> Result<PendingTake, String> {
        self.store
            .take_pending_operation(operation_id, owner_uid, ttl_secs)
            .map(|taken| match taken {
                StoredTake::Found { operation, session_id } => PendingTake::Found { operation, session_id },
                StoredTake::Missing => PendingTake::Missing,
                StoredTake::Forbidden => PendingTake::Forbidden,
            })
            .map_err(|error| error.to_string())
    }
}

/// A file as the model is told of it: by the id AI-Router knows it by when the
/// file was given to it or made by it (its tools take that), else by ours.
fn shown(attachment: crate::stores::ai_chat_store::StoredAttachment) -> FileRow {
    let crate::stores::ai_chat_store::StoredAttachment { row, router_file } = attachment;
    FileRow { id: router_file.unwrap_or(row.id), name: row.name, mime: row.mime, kind: row.kind, size: row.size }
}

/// The conversations' files: the rows in the conversation store, the bytes
/// in the pools' `ai-chat-attachments` (`<pool>/<session>/<id>`), and the
/// recordings staged in `ai-chat-uploads`.
pub(super) struct PoolChatFiles {
    pub(super) store: Arc<AiChatStore>,
    pub(super) storage: crate::storage::Storage,
}

#[async_trait::async_trait]
impl ChatFiles for PoolChatFiles {
    fn find(&self, uid: u32, id: &str) -> Result<Option<(String, FileRow)>, String> {
        self.find_in(uid, None, id)
    }

    fn find_in(&self, uid: u32, session: Option<&str>, id: &str) -> Result<Option<(String, FileRow)>, String> {
        let found = self.store.find_attachment(id, uid, session).map_err(|error| error.to_string())?;
        Ok(found.map(|(session_id, row)| (session_id, shown(row))))
    }

    fn list(&self, uid: u32, session_id: &str) -> Result<Vec<ListedFile>, String> {
        let files = self.store.list_session_files(session_id, uid).map_err(|error| error.to_string())?;
        Ok(files
            .into_iter()
            .map(|file| ListedFile {
                row: shown(file.row),
                made_by: if file.made_by == MessageRole::User { Maker::User } else { Maker::Assistant },
            })
            .collect())
    }

    fn path_of(&self, session_id: &str, id: &str) -> Option<PathBuf> {
        // `id` is what the model was told: the router's, for a file it has.
        let ours = self.store.attachment_id_in_session(session_id, id).unwrap_or_else(|_| id.to_string());
        self.storage.ai_chat_attachment_paths(session_id, &ours).into_iter().find(|path| path.exists())
    }

    fn staged(&self, uid: u32, id: &str) -> Option<StagedFile> {
        super::uploads::staged_upload(&self.storage, uid, id)
    }

    /// Into every pool that has a directory for the session. Under the
    /// free-space floor like every write of a user's bytes (SE-58): a pool's
    /// disk is measured where this lands, and an attachment the disk has no
    /// room for is not written.
    async fn write_bytes(&self, session_id: &str, id: &str, bytes: &[u8]) -> bool {
        let mut written = false;
        for path in self.storage.ai_chat_attachment_paths(session_id, id) {
            if let Some(parent) = path.parent() {
                let mut floor = match DiskFloor::enter_at(parent.to_path_buf(), bytes.len() as u64) {
                    Ok(floor) => floor,
                    Err(reason) => {
                        tracing::warn!(?path, %reason, "AI chat: an attachment was not written");
                        continue;
                    }
                };
                if floor.wrote(bytes.len() as u64).is_err() || fs::create_dir_all(parent).await.is_err() {
                    continue;
                }
            }
            match fs::write(&path, bytes).await {
                Ok(()) => written = true,
                Err(error) => {
                    tracing::warn!(?path, %error, "AI chat: writing an attachment failed");
                }
            }
        }
        written
    }

    fn append(&self, message_id: &str, id: Option<&str>, kind: &str, name: &str, mime: &str, size: i64) -> Result<String, String> {
        match id {
            Some(id) => self.store.append_attachment_with_id(id, message_id, kind, name, mime, size),
            None => self.store.append_attachment(message_id, kind, name, mime, size),
        }
        .map_err(|error| error.to_string())
    }
}

/// What the loop asks of the register of what answers (`Reachability`): the
/// register itself.
impl Reachability for crate::services::liveness::Liveness {
    /// What a music engine makes is AI-Router's to say (its engine info); the
    /// loop that asks runs in tests only.
    fn music_capabilities(&self, _service: &str, _url: &str) -> Option<crate::common::ai_service_client::music::MusicCapabilities> {
        None
    }

    fn deployment(&self) -> &dyn ai_harness::Deployment {
        &super::deployment_env::ENV_DEPLOYMENT
    }
}

/// The server's own tools, and what a click on their cards runs on: the files'
/// and the media's (`fs_host.rs`, `media_host.rs`).
pub(super) struct ServerHosts {
    pub(super) app: AppContext,
    pub(super) chat: Arc<ServerState>,
}

impl ServerHosts {
    fn server(&self, core: &ChatContext) -> ServerChat {
        ServerChat::over(core, &self.app, &self.chat)
    }
}

#[async_trait::async_trait]
impl OwnHosts for ServerHosts {
    fn set_for(&self, state: &ChatContext, turn: &HostTurn<'_>, callers: &HostToolSet) -> HostToolSet {
        own_hosts(&self.server(state), turn.uid, turn.models, turn.turn, turn.language, turn.selected_parent_path, callers)
    }

    fn for_card(&self, state: &ChatContext, uid: u32, id: &str) -> Option<Arc<dyn HostTools>> {
        local_host(&self.server(state), uid, id)
    }

    fn index(&self) -> ToolIndex {
        own_index()
    }

    fn prompt(&self) -> AppPrompt {
        super::router_turn::app_prompt()
    }

    async fn run_named(&self, state: &ChatContext, turn: &HostTurn<'_>, call: &ToolCall, step: usize) -> Option<Result<ToolResult, ToolError>> {
        FileTool::named(&call.name)?;
        Some(run_in_process(&self.server(state), turn.uid, call, step, turn.selected_parent_path, turn.models, turn.turn, turn.language).await)
    }
}

/// The loop's storage for `run_code` and its copies of pictures: the loop does
/// not run here (the chat's turns run on AI-Router), and what the files' tools
/// need of a picture they make themselves (`image_copy`), so these answer that
/// there is none. They are what a `ChatContext` has to hold.
pub(super) struct NoCodeFiles;

/// What the loop is told when it asks to save a code result.
const NO_CODE_SAVE: &str = "コードの結果の保存は AI-Router のターンにはありません";

/// What the loop is told when it asks for the copy of a picture.
#[cfg(not(test))]
const NO_IMAGE_COPY: &str = "画像の写しは AI-Router のターンが作ります";

#[async_trait::async_trait]
impl CodeFiles for NoCodeFiles {
    async fn open_input(&self, _: &ChatContext, _: u32, target: &str) -> Result<CodeInput, String> {
        Err(format!("{target} は読めません"))
    }

    async fn check_save(&self, _: &ChatContext, _: u32, _: &str, _: &[String]) -> Result<(), String> {
        Err(NO_CODE_SAVE.to_string())
    }

    async fn save(&self, _: &ChatContext, _: u32, _: &str, _: &[Value]) -> Result<Vec<Value>, String> {
        Err(NO_CODE_SAVE.to_string())
    }
}

#[cfg(not(test))]
pub(super) struct NoImageCopies;

/// The converters' copies of a picture, for the tests of the loop that shows
/// one to a model (the loop does not run here outside the tests).
#[cfg(test)]
pub(super) struct ServerImages;

#[cfg(test)]
#[async_trait::async_trait]
impl ImageCopies for ServerImages {
    async fn copy_bytes(&self, bytes: Vec<u8>, mime: &str) -> Result<ImageCopy, String> {
        super::image_copy::from_bytes(bytes, mime).await
    }

    async fn copy_thumbnail(&self, bytes: Vec<u8>, coder: &'static str) -> Result<ImageCopy, String> {
        super::image_copy::thumbnail_from_bytes(bytes, coder).await
    }
}

#[cfg(not(test))]
#[async_trait::async_trait]
impl ImageCopies for NoImageCopies {
    async fn copy_bytes(&self, _: Vec<u8>, _: &str) -> Result<ImageCopy, String> {
        Err(NO_IMAGE_COPY.to_string())
    }

    async fn copy_thumbnail(&self, _: Vec<u8>, _: &'static str) -> Result<ImageCopy, String> {
        Err(NO_IMAGE_COPY.to_string())
    }
}

#[cfg(test)]
mod attachment_floor_tests {
    /// SE-58: an attachment that came in a request's data URL is written
    /// under the free-space floor too (SC-40), in every pool.
    #[tokio::test]
    async fn an_attachment_keeps_the_disks_floor() {
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let path = pool.join("ai-chat-attachments/s/a");
        {
            let _floor = crate::common::disk_floor::FloorForTest::set(1 << 60);
            assert!(!state.chat_files.write_bytes("s", "a", b"x").await);
            assert!(!path.exists());
        }
        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        assert!(state.chat_files.write_bytes("s", "a", b"x").await);
        assert_eq!(std::fs::read(&path).unwrap(), b"x");
        let _ = std::fs::remove_dir_all(&pool);
    }
}
