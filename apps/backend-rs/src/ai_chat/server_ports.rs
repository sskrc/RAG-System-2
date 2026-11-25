//! The server's side of `ports.rs`: the cards and the conversation's files in
//! SQLite and the pools, and the settings in the settings store.
//!
//! The only place the cards and the conversations' files are answered with a
//! store. Made with the handles (`ServerChat::new`). What the tests of the loop
//! that runs here need besides (its own tools, its storage, its converters) is
//! compiled for tests only.

use super::*;
use crate::common::disk_floor::DiskFloor;
use crate::stores::ai_chat_store::{AiChatStore, MessageRole, PendingTake as StoredTake};
/// The cards waiting for a click, in the conversation store's table
/// (`ai_chat_pending_operations`).
pub struct SqlitePending {
    pub(super) store: Arc<AiChatStore>,
}

impl SqlitePending {
    /// Registers `operation` under `operation_id` for `owner_uid`, tied to
    /// `session_id` when it is one of the owner's conversations. Expired cards go
    /// first, and past `max_per_owner` the owner's oldest.
    pub(super) fn put(&self, operation_id: &str, owner_uid: u32, session_id: Option<&str>, operation: &Value, ttl_secs: i64, max_per_owner: i64) -> Result<(), String> {
        self.store
            .put_pending_operation(operation_id, owner_uid, session_id, operation, ttl_secs, max_per_owner)
            .map_err(|error| error.to_string())
    }

    /// Takes the card out, for running it. Someone else's is refused and left
    /// where it is.
    pub(super) fn take(&self, operation_id: &str, owner_uid: u32, ttl_secs: i64) -> Result<StoredTake, String> {
        self.store.take_pending_operation(operation_id, owner_uid, ttl_secs).map_err(|error| error.to_string())
    }
}

/// A file as the model is told of it: by the id AI-Router knows it by when the
/// file was given to it or made by it (its tools take that), else by ours.
fn shown(attachment: crate::stores::ai_chat_store::StoredAttachment) -> FileRow {
    let crate::stores::ai_chat_store::StoredAttachment { row, server_file } = attachment;
    FileRow { id: server_file.unwrap_or(row.id), name: row.name, mime: row.mime, kind: row.kind, size: row.size }
}

/// The conversations' files: the rows in the conversation store, the bytes
/// in the pools' `ai-chat-attachments` (`<pool>/<session>/<id>`), and the
/// recordings staged in `ai-chat-uploads`.
pub struct PoolChatFiles {
    pub(super) store: Arc<AiChatStore>,
    pub(super) storage: crate::storage::Storage,
}

#[async_trait::async_trait]
impl ChatFiles for PoolChatFiles {
    /// A file is found in a conversation, never among all of a user's: nothing
    /// here is found without one (chat-file-isolation-2026-11-20.md).
    fn find(&self, _uid: u32, _id: &str) -> Result<Option<(String, FileRow)>, String> {
        Ok(None)
    }

    fn find_in(&self, uid: u32, session: Option<&str>, id: &str) -> Result<Option<(String, FileRow)>, String> {
        let Some(session) = session else { return Ok(None) };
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

    /// Into every pool that has a directory for the session, under the floor
    /// (`PoolChatFiles::place`).
    async fn write_bytes(&self, session_id: &str, id: &str, bytes: &[u8]) -> bool {
        self.place(session_id, id, bytes.len() as u64, |path| async move { fs::write(&path, bytes).await.map(|()| bytes.len() as u64) }).await
    }

    fn append(&self, message_id: &str, id: Option<&str>, kind: &str, name: &str, mime: &str, size: i64) -> Result<String, String> {
        match id {
            Some(id) => self.store.append_attachment_with_id(id, message_id, kind, name, mime, size),
            None => self.store.append_attachment(message_id, kind, name, mime, size),
        }
        .map_err(|error| error.to_string())
    }
}

impl PoolChatFiles {
    /// [`ChatFiles::write_bytes`] for bytes that lie in a file at `source`, `bytes`
    /// long: copied file to file, never read into memory, so a tool's file of any
    /// size the engine kept comes in (a long video a download made;
    /// chat-large-tool-files-2026-11-25.md).
    pub(super) async fn copy_in(&self, session_id: &str, id: &str, source: &Path, bytes: u64) -> bool {
        self.place(session_id, id, bytes, |path| async move { fs::copy(source, &path).await }).await
    }

    /// Writes a file of `size` bytes with `write` into every pool that has a
    /// directory for the session. Under the free-space floor like every write
    /// of a user's bytes (SE-58): a pool's disk is measured where this lands,
    /// and an attachment the disk has no room for is not written. A write that
    /// fails or comes out of another size leaves nothing behind.
    async fn place<F, Fut>(&self, session_id: &str, id: &str, size: u64, write: F) -> bool
    where
        F: Fn(PathBuf) -> Fut,
        Fut: std::future::Future<Output = std::io::Result<u64>>,
    {
        let mut written = false;
        for path in self.storage.ai_chat_attachment_paths(session_id, id) {
            let Some(parent) = path.parent() else { continue };
            // Held while the bytes are written.
            let mut floor = match DiskFloor::enter_at(parent.to_path_buf(), size) {
                Ok(floor) => floor,
                Err(reason) => {
                    tracing::warn!(?path, %reason, "AI chat: an attachment was not written");
                    continue;
                }
            };
            if floor.wrote(size).is_err() || fs::create_dir_all(parent).await.is_err() {
                continue;
            }
            match write(path.clone()).await {
                Ok(wrote) if wrote == size => written = true,
                outcome => {
                    tracing::warn!(?path, ?outcome, size, "AI chat: writing an attachment failed");
                    let _ = fs::remove_file(&path).await;
                }
            }
            drop(floor);
        }
        written
    }
}

#[cfg(test)]
mod attachment_floor_tests {
    use super::*;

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
