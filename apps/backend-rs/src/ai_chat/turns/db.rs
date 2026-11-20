//! The turn engine's view of the metadata database: its cards and files are
//! rows of `metadata.db` (`ai_chat_engine_*`), written on the shared writer
//! like every other store's (`stores::db::Database::writer`).

use super::error::{Error, Result};
use crate::stores::db::Database;
use rusqlite::Connection;
use std::path::Path;
use std::sync::Arc;

#[derive(Clone)]
pub struct Db {
    database: Arc<Database>,
}

impl Db {
    pub fn new(database: Arc<Database>) -> Self {
        Self { database }
    }

    /// Run `work` on the shared writer. Nothing slow goes inside: a hash, a
    /// copy of bytes or a network call is done before or after.
    pub fn with<T>(&self, work: impl FnOnce(&mut Connection) -> Result<T>) -> Result<T> {
        let mut writer = self.database.writer();
        work(&mut writer)
    }

    /// `work` off the async runtime's threads: the stores' functions take the
    /// database and block on it.
    pub async fn run<T: Send + 'static>(&self, work: impl FnOnce(&Db) -> Result<T> + Send + 'static) -> Result<T> {
        let db = self.clone();
        tokio::task::spawn_blocking(move || work(&db)).await.map_err(|error| Error::Io(std::io::Error::other(error.to_string())))?
    }

    /// A database that lives as long as the test.
    #[cfg(test)]
    pub fn open_in_memory() -> Self {
        let database = Database::open_temp().expect("a metadata database");
        // The temp directory goes when the database does; a test holds it.
        Self { database: Arc::new(database) }
    }
}


/// A directory the engine keeps its files in: made with mode 0700 and held to it
/// (what is in it is the engine's alone).
pub fn make_private_dir(dir: &Path) -> Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
    hold_private(dir, 0o700)
}

/// `path` held to `mode`, as a place of this backend's user's alone: set to it
/// when it is found otherwise, refused when another user owns it.
pub fn hold_private(path: &Path, mode: u32) -> Result<()> {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    // SAFETY: geteuid takes nothing and cannot fail.
    let uid = unsafe { libc::geteuid() };
    let found = std::fs::metadata(path)?;
    if found.uid() != uid {
        return Err(Error::Invalid(format!("{} belongs to another user (uid {}): the engine keeps its files in places of its own user's", path.display(), found.uid())));
    }
    if found.mode() & 0o7777 != mode {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))?;
    }
    Ok(())
}

/// A new directory under the system's temporary one, which the caller removes.
#[cfg(test)]
pub fn test_dir() -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("ai-chat-engine-test-{}", super::util::random_hex(8)));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}
