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
    copies: Arc<parking_lot::Mutex<()>>,
}

/// See [`Db::copies_turn`].
pub type CopiesTurn<'a> = parking_lot::MutexGuard<'a, ()>;

impl Db {
    /// `copies`: the one turn at the copies of the chat's files
    /// ([`Self::copies_turn`]) of every engine over this database.
    pub fn new(database: Arc<Database>, copies: Arc<parking_lot::Mutex<()>>) -> Self {
        Self { database, copies }
    }

    /// Held by what puts a copy of the chat's files in its place and by what
    /// removes one, so that a copy no file holds stays so until it is off the
    /// disk. Taken before the writer, never under it. An engine and the one it
    /// replaces keep their files in the same place, and share it.
    pub fn copies_turn(&self) -> CopiesTurn<'_> {
        self.copies.lock()
    }

    /// Run `work` on the shared writer. Nothing slow goes inside: a hash, a
    /// copy of bytes or a network call is done before or after.
    pub fn with<T>(&self, work: impl FnOnce(&mut Connection) -> Result<T>) -> Result<T> {
        let mut writer = self.database.writer();
        work(&mut writer)
    }

    /// Run `work`, which only reads, on a read connection: it sees every write
    /// committed before it, and waits for none that is going on. What reads to
    /// decide a write goes in [`Self::with`], in one transaction with it.
    pub fn read<T>(&self, work: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        work(&self.database.reader())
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
        Self::new(Arc::new(database), Arc::default())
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

/// A new directory of the test process's.
#[cfg(test)]
pub fn test_dir() -> std::path::PathBuf {
    let dir = crate::common::scratch::test_root().join(format!("ai-chat-engine-test-{}", super::util::random_hex(8)));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A read sees what was just written, and does not wait for the writer.
    #[test]
    fn a_read_sees_the_last_write_and_waits_for_none() {
        let db = Db::open_in_memory();
        db.with(|conn| Ok(conn.execute_batch("CREATE TABLE seen (n INTEGER); INSERT INTO seen VALUES (1);")?)).unwrap();
        let count = |db: &Db| db.read(|conn| Ok(conn.query_row("SELECT count(*) FROM seen", [], |row| row.get::<_, i64>(0))?)).unwrap();
        assert_eq!(count(&db), 1);
        let (told, tell) = std::sync::mpsc::channel();
        db.with(|_writer| {
            let db = db.clone();
            std::thread::spawn(move || told.send(count(&db)));
            assert_eq!(tell.recv_timeout(std::time::Duration::from_secs(10)), Ok(1), "a read beside the held writer");
            Ok(())
        })
        .unwrap();
    }
}
