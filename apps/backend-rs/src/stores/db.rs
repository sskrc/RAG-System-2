//! Single owner of the SQLite metadata database.
//!
//! Every runtime store (inodes, photos, media, task queue, dedup stats) lives
//! in the same database file. Before this module each store opened the file on
//! its own, ran its own `CREATE TABLE IF NOT EXISTS` and `ALTER TABLE` chain,
//! and chose its own PRAGMAs — so `foreign_keys` was only on for some
//! connections, there was no schema version, and cross-store foreign keys could
//! not be declared. `Database` fixes that: it opens the file once, applies one
//! PRAGMA set to every connection it hands out, and runs the numbered
//! migrations in `migrations/` guarded by `PRAGMA user_version`.
//!
//! Stores receive an `Arc<Database>` and never carry DDL themselves.
//!
//! Compatibility with databases created before the redesign is deliberately
//! not provided (decision of 2026-09-06): a file that already has tables but no
//! `user_version` is rejected with a clear error instead of being patched.

use rusqlite::{Connection, OpenFlags};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

/// Numbered migrations, applied in order. `user_version` records the last one
/// applied. While the schema is being redesigned (2026-09) `0001_init.sql` is
/// rewritten in place rather than appended to, because no deployed database
/// needs to be carried forward.
const MIGRATIONS: &[(i32, &str)] = &[(1, include_str!("migrations/0001_init.sql"))];

/// PRAGMAs applied to every connection (writer and readers alike).
/// `journal_mode` is persistent and set once by the bootstrap connection.
const CONNECTION_PRAGMAS: &str = "PRAGMA foreign_keys = ON;
     PRAGMA busy_timeout = 5000;
     PRAGMA synchronous = NORMAL;
     PRAGMA cache_size = -2000;";

#[derive(Debug)]
pub enum DatabaseError {
    Sqlite(rusqlite::Error),
    Io(std::io::Error),
    /// The file has tables but no schema version: it predates the redesign.
    LegacySchema(PathBuf),
    /// The file was written by a newer build.
    NewerSchema { path: PathBuf, found: i32, supported: i32 },
}

impl std::fmt::Display for DatabaseError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DatabaseError::Sqlite(e) => write!(f, "sqlite error: {e}"),
            DatabaseError::Io(e) => write!(f, "io error: {e}"),
            DatabaseError::LegacySchema(path) => write!(
                f,
                "metadata database {} predates the 2026-09 schema redesign and has no \
                 schema version; delete it (and its -wal/-shm files) so it can be recreated",
                path.display()
            ),
            DatabaseError::NewerSchema {
                path,
                found,
                supported,
            } => write!(
                f,
                "metadata database {} has schema version {found} but this build supports \
                 up to {supported}",
                path.display()
            ),
        }
    }
}

impl std::error::Error for DatabaseError {}

impl From<rusqlite::Error> for DatabaseError {
    fn from(e: rusqlite::Error) -> Self {
        DatabaseError::Sqlite(e)
    }
}

impl From<std::io::Error> for DatabaseError {
    fn from(e: std::io::Error) -> Self {
        DatabaseError::Io(e)
    }
}

/// One SQLite database file, migrated to the current schema.
///
/// `writer()` is the shared write connection. Stores that still run their
/// reads and writes over one private connection (photo/media/task/dedup, as of
/// stage 1) obtain it with `open_connection()`; separating their read paths
/// onto `open_reader()` connections is stage-2 work.
pub struct Database {
    path: PathBuf,
    writer: Mutex<Connection>,
}

impl std::fmt::Debug for Database {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Database")
            .field("path", &self.path)
            .finish()
    }
}

impl Database {
    /// Open (creating if needed) the database at `path` and bring it to the
    /// current schema version.
    pub fn open(path: impl AsRef<Path>) -> Result<Self, DatabaseError> {
        let path = path.as_ref().to_path_buf();
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
        let mut conn = Connection::open(&path)?;
        // WAL is a property of the file, not the connection; readers never
        // block the writer and vice versa.
        conn.execute_batch("PRAGMA journal_mode = WAL;")?;
        Self::configure(&conn)?;
        Self::migrate(&mut conn, &path)?;
        Ok(Self {
            path,
            writer: Mutex::new(conn),
        })
    }

    /// A fresh database in a unique temporary file. For tests: several stores
    /// can share it exactly as they share the production file.
    pub fn open_temp() -> Result<Self, DatabaseError> {
        let dir = std::env::temp_dir().join(format!(
            "rag-db-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir)?;
        Self::open(dir.join("metadata.db"))
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// The shared write connection.
    pub fn writer(&self) -> MutexGuard<'_, Connection> {
        self.writer.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// A new read/write connection with the standard PRAGMAs. Used by stores
    /// that keep a private connection for both reads and writes.
    pub fn open_connection(&self) -> Result<Connection, DatabaseError> {
        let conn = Connection::open(&self.path)?;
        Self::configure(&conn)?;
        Ok(conn)
    }

    /// A read-only connection. In WAL mode it never waits on the writer, so
    /// hot read paths should run here rather than behind the writer's mutex.
    pub fn open_reader(&self) -> Result<Connection, DatabaseError> {
        let conn = Connection::open_with_flags(
            &self.path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        Self::configure(&conn)?;
        conn.execute_batch("PRAGMA query_only = ON;")?;
        Ok(conn)
    }

    fn configure(conn: &Connection) -> rusqlite::Result<()> {
        conn.execute_batch(CONNECTION_PRAGMAS)
    }

    fn migrate(conn: &mut Connection, path: &Path) -> Result<(), DatabaseError> {
        let current: i32 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        let latest = MIGRATIONS.last().map(|(v, _)| *v).unwrap_or(0);
        if current > latest {
            return Err(DatabaseError::NewerSchema {
                path: path.to_path_buf(),
                found: current,
                supported: latest,
            });
        }
        if current == 0 {
            let tables: i64 = conn.query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
                [],
                |row| row.get(0),
            )?;
            if tables > 0 {
                return Err(DatabaseError::LegacySchema(path.to_path_buf()));
            }
        }
        for (version, sql) in MIGRATIONS {
            if *version <= current {
                continue;
            }
            let tx = conn.transaction()?;
            tx.execute_batch(sql)?;
            tx.pragma_update(None, "user_version", version)?;
            tx.commit()?;
        }
        Ok(())
    }

    /// Current `PRAGMA user_version` of the file.
    pub fn schema_version(&self) -> rusqlite::Result<i32> {
        self.writer()
            .query_row("PRAGMA user_version", [], |row| row.get(0))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fresh_database_is_migrated_to_latest_version() {
        let db = Database::open_temp().unwrap();
        assert_eq!(db.schema_version().unwrap(), 1);
        let fk: i32 = db
            .writer()
            .query_row("PRAGMA foreign_keys", [], |r| r.get(0))
            .unwrap();
        assert_eq!(fk, 1);
        // Every store's tables exist in the one file.
        for table in [
            "inodes",
            "photo_assets",
            "media_metadata",
            "task_queue",
            "dedup_events",
        ] {
            let n: i64 = db
                .writer()
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?1",
                    [table],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(n, 1, "table {table} missing");
        }
    }

    #[test]
    fn reopening_is_idempotent_and_connections_share_pragmas() {
        let db = Database::open_temp().unwrap();
        let path = db.path().to_path_buf();
        drop(db);
        let db = Database::open(&path).unwrap();
        assert_eq!(db.schema_version().unwrap(), 1);
        let extra = db.open_connection().unwrap();
        let fk: i32 = extra
            .query_row("PRAGMA foreign_keys", [], |r| r.get(0))
            .unwrap();
        assert_eq!(fk, 1);
        let reader = db.open_reader().unwrap();
        assert!(reader
            .execute("INSERT INTO system_params (key, value) VALUES ('x', 'y')", [])
            .is_err());
    }

    #[test]
    fn legacy_file_without_user_version_is_rejected() {
        let dir = std::env::temp_dir().join(format!(
            "rag-db-legacy-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("metadata.db");
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch("CREATE TABLE inodes (id INTEGER PRIMARY KEY);")
                .unwrap();
        }
        match Database::open(&path) {
            Err(DatabaseError::LegacySchema(p)) => assert_eq!(p, path),
            other => panic!("expected LegacySchema, got {other:?}"),
        }
    }
}
