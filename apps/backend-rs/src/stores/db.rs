//! Single owner of the SQLite metadata database.
//!
//! Every runtime store (inodes, photos, media, task queue) lives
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

use rusqlite::{Connection, OpenFlags, Transaction, TransactionBehavior};
use std::path::{Path, PathBuf};
use parking_lot::{Mutex, MutexGuard};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

/// Numbered migrations, applied in order. `user_version` records the last one
/// applied. `0001_init.sql` was rewritten in place during the 2026-09 redesign
/// (no deployed database needed carrying forward); once databases existed that
/// had already applied it, later changes had to become their own numbered
/// files, because a rewrite of 0001 never runs again.
const MIGRATIONS: &[(i32, &str)] = &[
    (1, include_str!("migrations/0001_init.sql")),
    // From here on, migrations are appended rather than folded into 0001:
    // databases created by the 2026-09 redesign already exist and hold data.
    (2, include_str!("migrations/0002_rag_index_state.sql")),
    (3, include_str!("migrations/0003_photo_fk_indexes.sql")),
    (4, include_str!("migrations/0004_directory_url_uuids.sql")),
];

/// PRAGMAs applied to every connection (writer and readers alike).
/// `journal_mode` is persistent and set once by the bootstrap connection.
const CONNECTION_PRAGMAS: &str = "PRAGMA foreign_keys = ON;
     PRAGMA busy_timeout = 5000;
     PRAGMA synchronous = NORMAL;
     PRAGMA cache_size = -2000;";

/// How long the shared writer waits for a *foreign* holder of the SQLite
/// write lock (another process, an operator's `sqlite3` shell). Writers inside
/// this process are serialized by the `writer()` mutex and never reach the
/// busy handler. The FUSE dispatch thread runs its metadata writes on this
/// connection and fuser processes requests one at a time, so a stall here is
/// a stall of the whole mount: keep it far below the 5 s the other
/// connections use, and let the caller fail (EIO) rather than freeze.
const WRITER_BUSY_TIMEOUT: Duration = Duration::from_millis(500);

/// Begin a write transaction on `conn` with `BEGIN IMMEDIATE`.
///
/// rusqlite's default `transaction()` is DEFERRED: the write lock is taken at
/// the first write statement. In WAL mode a transaction that has already read
/// (`SELECT` then `DELETE`, the shape of `unlink_child` / `rename_entry` /
/// `link_child` / ...) and then finds another connection committed in between
/// gets `SQLITE_BUSY_SNAPSHOT` *immediately* — the busy handler is skipped by
/// design, so `busy_timeout` never helps. Taking the lock up front removes the
/// snapshot upgrade entirely; any wait happens at BEGIN, under the busy
/// handler and its (bounded, see `WRITER_BUSY_TIMEOUT`) timeout.
///
/// Every store's write transaction goes through here, write-first ones
/// included: on the single shared writer the lock is held for the same span
/// either way, and one rule is easier to keep than a per-site classification.
pub fn begin_write(conn: &mut Connection) -> rusqlite::Result<Transaction<'_>> {
    conn.transaction_with_behavior(TransactionBehavior::Immediate)
}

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
/// `writer()` is the *only* write connection in the process: every store
/// (inodes, photos, media, task queue) writes through it, so two
/// stores can never race for the SQLite write lock and `SQLITE_BUSY` /
/// `SQLITE_BUSY_SNAPSHOT` cannot arise between them.
///
/// Reads run on `reader()`, a small pool of read-only connections shared by
/// every store. WAL lets readers proceed while the writer commits, but only
/// if they are not queued behind a single mutex: with one read connection per
/// store, a FUSE `read` (one `get_inode` each), a directory listing's
/// recursive size sum and a photo API full scan all serialized on the
/// metadata store's one reader (remaining.md 23). The pool is round-robin
/// with `try_lock`, so a long read on one connection does not block the
/// others.
///
/// Do not hold the writer guard while calling into another store: they all
/// share this one mutex.
pub struct Database {
    path: PathBuf,
    writer: Mutex<Connection>,
    readers: Vec<Mutex<Connection>>,
    next_reader: AtomicUsize,
}

/// Process-wide writer-wait histogram.
///
/// Deliberately not per-`Database`: the question it answers — "is the one
/// writer a bottleneck?" — is about the process, and a deployment routing
/// several storage backends has one of these per database file, which would
/// otherwise split the answer across objects nobody holds together.
static WRITER_WAIT: std::sync::OnceLock<WriterWaitStats> = std::sync::OnceLock::new();

fn writer_wait() -> &'static WriterWaitStats {
    WRITER_WAIT.get_or_init(WriterWaitStats::default)
}

/// Snapshot of how long callers have been waiting for the shared writer,
/// for `/system/stats`.
pub fn writer_wait_stats() -> serde_json::Value {
    writer_wait().snapshot()
}

/// How long callers wait to get the shared writer.
///
/// One writer connection means one queue: while the photo scan commits a batch
/// of upserts, the FUSE dispatch thread's next metadata write — and therefore
/// the whole mount — is stopped behind it, and vice versa
/// (docs/problem/remaining.md 4). Whether that matters is a question about the
/// tail, not the mean, so this keeps a cheap log2-bucketed histogram that
/// `/system/stats` reports as percentiles. Counters only: no allocation, no
/// lock, nothing on the acquisition path but a clock read and two atomic adds.
#[derive(Debug, Default)]
pub struct WriterWaitStats {
    /// Bucket `i` counts waits in `[2^(i-1), 2^i)` ms; bucket 0 is `< 1 ms`.
    buckets: [AtomicU64; WAIT_BUCKETS],
    total_us: AtomicU64,
    max_us: AtomicU64,
}

/// Buckets up to `2^15` ms ≈ 32 s; anything longer lands in the last one.
const WAIT_BUCKETS: usize = 16;

/// A single wait longer than this is logged: it means someone held the writer
/// for most of a second, which on the FUSE side is a visible stall.
const SLOW_WRITER_WAIT: Duration = Duration::from_millis(500);

impl WriterWaitStats {
    fn record(&self, waited: Duration) {
        let micros = waited.as_micros().min(u64::MAX as u128) as u64;
        self.total_us.fetch_add(micros, Ordering::Relaxed);
        self.max_us.fetch_max(micros, Ordering::Relaxed);
        let millis = waited.as_millis() as u64;
        let bucket = if millis == 0 {
            0
        } else {
            (64 - millis.leading_zeros() as usize).min(WAIT_BUCKETS - 1)
        };
        self.buckets[bucket].fetch_add(1, Ordering::Relaxed);
    }

    /// Snapshot as JSON: totals plus the p50/p90/p99 upper bucket bounds in
    /// milliseconds. Percentiles are bucket bounds, so they read as "at most
    /// this many ms", which is the honest resolution of a log2 histogram.
    pub fn snapshot(&self) -> serde_json::Value {
        let counts: Vec<u64> = self
            .buckets
            .iter()
            .map(|bucket| bucket.load(Ordering::Relaxed))
            .collect();
        let total: u64 = counts.iter().sum();
        let percentile = |p: f64| -> Option<u64> {
            if total == 0 {
                return None;
            }
            let target = (total as f64 * p).ceil() as u64;
            let mut seen = 0u64;
            for (index, count) in counts.iter().enumerate() {
                seen += count;
                if seen >= target {
                    return Some(if index == 0 { 1 } else { 1u64 << index });
                }
            }
            None
        };
        serde_json::json!({
            "acquisitions": total,
            "total_wait_ms": self.total_us.load(Ordering::Relaxed) / 1000,
            "max_wait_ms": self.max_us.load(Ordering::Relaxed) / 1000,
            "p50_wait_ms_at_most": percentile(0.50),
            "p90_wait_ms_at_most": percentile(0.90),
            "p99_wait_ms_at_most": percentile(0.99),
        })
    }
}

/// Read connections per database. Bounded: each is a full SQLite connection
/// with its own page cache, and beyond a handful the readers contend on the
/// WAL index rather than on each other.
fn reader_pool_size() -> usize {
    std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(2, 8)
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
        conn.busy_timeout(WRITER_BUSY_TIMEOUT)?;
        let mut readers = Vec::with_capacity(reader_pool_size());
        for _ in 0..reader_pool_size() {
            readers.push(Mutex::new(Self::open_reader_at(&path)?));
        }
        Ok(Self {
            path,
            writer: Mutex::new(conn),
            readers,
            next_reader: AtomicUsize::new(0),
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
    ///
    /// Every wait for it is measured (see [`WriterWaitStats`]) so the cost of
    /// having only one is visible rather than inferred.
    pub fn writer(&self) -> MutexGuard<'_, Connection> {
        if let Some(guard) = self.writer.try_lock() {
            writer_wait().record(Duration::ZERO);
            return guard;
        }
        let started = Instant::now();
        let guard = self.writer.lock();
        let waited = started.elapsed();
        writer_wait().record(waited);
        if waited >= SLOW_WRITER_WAIT {
            tracing::warn!(
                source = "DB",
                waited_ms = waited.as_millis() as u64,
                "waited for the shared SQLite writer; a long transaction is \
                 stalling other writers (FUSE metadata writes included)"
            );
        }
        guard
    }



    /// A read-only connection from the pool. Prefers an idle connection
    /// (round-robin `try_lock`); when every reader is busy, waits on the
    /// next one in turn. Never waits on the writer.
    pub fn reader(&self) -> MutexGuard<'_, Connection> {
        let n = self.readers.len();
        let start = self.next_reader.fetch_add(1, Ordering::Relaxed) % n;
        for offset in 0..n {
            if let Some(guard) = self.readers[(start + offset) % n].try_lock() {
                return guard;
            }
        }
        self.readers[start].lock()
    }

    /// Number of pooled read connections.
    pub fn reader_pool_len(&self) -> usize {
        self.readers.len()
    }

    /// A new read/write connection with the standard PRAGMAs. Production
    /// stores do not use this any more (they write through `writer()`); it is
    /// kept for tests and one-off tooling that need an independent writer.
    pub fn open_connection(&self) -> Result<Connection, DatabaseError> {
        let conn = Connection::open(&self.path)?;
        Self::configure(&conn)?;
        Ok(conn)
    }

    /// A new, unpooled read-only connection. Stores use `reader()`; this is
    /// for tests and tooling that want a connection of their own.
    pub fn open_reader(&self) -> Result<Connection, DatabaseError> {
        Self::open_reader_at(&self.path)
    }

    fn open_reader_at(path: &Path) -> Result<Connection, DatabaseError> {
        let conn = Connection::open_with_flags(
            path,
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

    /// Bumped by every new migration; the tests assert against it rather than
    /// a literal so adding one does not silently leave them checking the old
    /// version.
    const LATEST_SCHEMA_VERSION: i32 = 4;

    #[test]
    fn fresh_database_is_migrated_to_latest_version() {
        let db = Database::open_temp().unwrap();
        assert_eq!(db.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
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
            "audit_logs",
            "rag_index_state",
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

    /// Every foreign key's child column must be the leftmost column of some
    /// index.
    ///
    /// `PRAGMA foreign_keys = ON` makes SQLite search the child table on every
    /// parent delete; without such an index that search is a full table scan.
    /// Six of these were missing until migration 0003, so this asserts the
    /// property instead of the six names — a new table with an unindexed FK
    /// fails here rather than becoming a scan nobody notices.
    #[test]
    fn every_foreign_key_child_column_is_indexed() {
        let db = Database::open_temp().unwrap();
        let conn = db.writer();

        let tables: Vec<String> = conn
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();

        let mut unindexed = Vec::new();
        for table in &tables {
            // Leftmost column of every index, plus a single-column INTEGER
            // PRIMARY KEY (the rowid alias, which has no entry in index_list).
            let mut searchable: Vec<String> = Vec::new();
            let index_names: Vec<String> = conn
                .prepare(&format!("PRAGMA index_list('{table}')"))
                .unwrap()
                .query_map([], |row| row.get::<_, String>(1))
                .unwrap()
                .collect::<Result<_, _>>()
                .unwrap();
            for index in index_names {
                // `name` is NULL for an expression column, which a foreign key
                // check cannot use — leaving it out is the point.
                let first: Option<String> = conn
                    .prepare(&format!("PRAGMA index_info('{index}')"))
                    .unwrap()
                    .query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, Option<String>>(2)?)))
                    .unwrap()
                    .collect::<Result<Vec<_>, _>>()
                    .unwrap()
                    .into_iter()
                    .find(|(seq, _)| *seq == 0)
                    .and_then(|(_, name)| name);
                if let Some(column) = first {
                    searchable.push(column);
                }
            }
            let pk_columns: Vec<String> = conn
                .prepare(&format!("PRAGMA table_info('{table}')"))
                .unwrap()
                .query_map([], |row| Ok((row.get::<_, String>(1)?, row.get::<_, i64>(5)?)))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap()
                .into_iter()
                .filter(|(_, pk)| *pk > 0)
                .map(|(name, _)| name)
                .collect();
            if pk_columns.len() == 1 {
                searchable.push(pk_columns[0].clone());
            }

            // One foreign key can span several columns; only the first one
            // (seq 0) has to lead an index.
            let keys: Vec<(i64, i64, String)> = conn
                .prepare(&format!("PRAGMA foreign_key_list('{table}')"))
                .unwrap()
                .query_map([], |row| {
                    Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?, row.get::<_, String>(3)?))
                })
                .unwrap()
                .collect::<Result<_, _>>()
                .unwrap();
            for (_, seq, column) in keys.into_iter().filter(|(_, seq, _)| *seq == 0) {
                let _ = seq;
                if !searchable.contains(&column) {
                    unindexed.push(format!("{table}.{column}"));
                }
            }
        }

        unindexed.sort();
        assert!(
            unindexed.is_empty(),
            "foreign key child columns without a leading index: {unindexed:?}"
        );
    }

    #[test]
    fn reopening_is_idempotent_and_connections_share_pragmas() {
        let db = Database::open_temp().unwrap();
        let path = db.path().to_path_buf();
        drop(db);
        let db = Database::open(&path).unwrap();
        assert_eq!(db.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
        let extra = db.open_connection().unwrap();
        let fk: i32 = extra
            .query_row("PRAGMA foreign_keys", [], |r| r.get(0))
            .unwrap();
        assert_eq!(fk, 1);
        let reader = db.open_reader().unwrap();
        assert!(reader
            .execute("INSERT INTO system_kv (key, value) VALUES ('x', 'y')", [])
            .is_err());
    }

    /// The failure mode behind `git clone` on the FUSE mount: a DEFERRED
    /// transaction that reads first is invalidated by a concurrent commit and
    /// fails at its first write with SQLITE_BUSY_SNAPSHOT, instantly, without
    /// consulting the busy handler. `begin_write` (IMMEDIATE) cannot be
    /// invalidated: the competing writer is the one that waits.
    #[test]
    fn immediate_write_transactions_are_not_snapshot_invalidated() {
        let db = Database::open_temp().unwrap();
        let mut a = db.open_connection().unwrap();
        let b = db.open_connection().unwrap();
        b.busy_timeout(Duration::from_millis(20)).unwrap();

        // DEFERRED read-then-write loses to an interleaved commit.
        let tx = a.transaction().unwrap();
        let _: i64 = tx
            .query_row("SELECT COUNT(*) FROM system_kv", [], |r| r.get(0))
            .unwrap();
        b.execute("INSERT INTO system_kv (key, value) VALUES ('b1', 'x')", [])
            .unwrap();
        let err = tx
            .execute("INSERT INTO system_kv (key, value) VALUES ('a1', 'x')", [])
            .unwrap_err();
        let code = match &err {
            rusqlite::Error::SqliteFailure(e, _) => e.code,
            other => panic!("unexpected error {other:?}"),
        };
        assert_eq!(code, rusqlite::ErrorCode::DatabaseBusy, "{err}");
        drop(tx);

        // IMMEDIATE takes the lock up front: the same interleaving now makes
        // the *other* writer wait (and, with its short timeout, fail), while
        // this transaction reads, writes and commits untouched.
        let tx = begin_write(&mut a).unwrap();
        let _: i64 = tx
            .query_row("SELECT COUNT(*) FROM system_kv", [], |r| r.get(0))
            .unwrap();
        assert!(b
            .execute("INSERT INTO system_kv (key, value) VALUES ('b2', 'x')", [])
            .is_err());
        tx.execute("INSERT INTO system_kv (key, value) VALUES ('a2', 'x')", [])
            .unwrap();
        tx.commit().unwrap();
        let n: i64 = a
            .query_row("SELECT COUNT(*) FROM system_kv WHERE key IN ('a2','b1')", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(n, 2);
    }

    #[test]
    fn reader_pool_serves_concurrent_readers_on_distinct_connections() {
        let db = Database::open_temp().unwrap();
        assert!(db.reader_pool_len() >= 2);
        // Two readers held at once must not block each other, and must be
        // different connections (otherwise the second `reader()` would
        // deadlock on the first guard).
        let a = db.reader();
        let b = db.reader();
        assert!(!std::ptr::eq(&*a, &*b));
        let n: i64 = a
            .query_row("SELECT COUNT(*) FROM system_kv", [], |r| r.get(0))
            .unwrap();
        let m: i64 = b
            .query_row("SELECT COUNT(*) FROM system_kv", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, m);
        // Pool connections are read-only.
        assert!(a
            .execute("INSERT INTO system_kv (key, value) VALUES ('x', 'y')", [])
            .is_err());
    }

    #[test]
    fn writer_wait_stats_bucket_and_report_percentiles() {
        let stats = WriterWaitStats::default();
        // 90 fast acquisitions and a 10% slow tail: the point of the histogram
        // is that the tail shows up in p99 while the mean stays flat.
        for _ in 0..90 {
            stats.record(Duration::from_micros(200));
        }
        for _ in 0..10 {
            stats.record(Duration::from_millis(700));
        }
        let snapshot = stats.snapshot();
        assert_eq!(snapshot["acquisitions"], 100);
        assert_eq!(snapshot["p50_wait_ms_at_most"], 1);
        assert_eq!(snapshot["max_wait_ms"], 700);
        // 700 ms lands in the "< 1024 ms" bucket.
        assert_eq!(snapshot["p90_wait_ms_at_most"], 1);
        assert_eq!(snapshot["p99_wait_ms_at_most"], 1024);

        let empty = WriterWaitStats::default().snapshot();
        assert_eq!(empty["acquisitions"], 0);
        assert!(empty["p99_wait_ms_at_most"].is_null());
    }

    #[test]
    fn acquiring_the_writer_is_counted() {
        let db = Database::open_temp().unwrap();
        let before = writer_wait_stats()["acquisitions"].as_u64().unwrap();
        {
            let _guard = db.writer();
        }
        let after = writer_wait_stats()["acquisitions"].as_u64().unwrap();
        assert!(
            after > before,
            "the acquisition should have been counted ({before} -> {after})"
        );
    }

    #[test]
    fn writer_busy_timeout_is_bounded() {
        let db = Database::open_temp().unwrap();
        let ms: i64 = db
            .writer()
            .query_row("PRAGMA busy_timeout", [], |r| r.get(0))
            .unwrap();
        assert_eq!(ms as u128, WRITER_BUSY_TIMEOUT.as_millis());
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

    /// Migration 4 backfills the URL UUID that `inode_for_response` used to
    /// mint lazily from a read handler (remaining.md W-6). `file_uuid` lives in
    /// `inodes.blob_id`, which is UNIQUE and references `blobs`, so the
    /// backfill has to write both sides with the same value.
    #[test]
    fn migration_4_gives_every_directory_but_the_root_a_url_uuid() {
        let db = Database::open_temp().unwrap();
        let conn = db.writer();
        let now = 1_700_000_000i64;
        let insert = |ino: i64, kind: i64, blob: Option<&str>| {
            if let Some(blob) = blob {
                conn.execute(
                    "INSERT INTO blobs (blob_id, size, created_at) VALUES (?1, 0, ?2)",
                    rusqlite::params![blob, now],
                )
                .unwrap();
            }
            conn.execute(
                "INSERT INTO inodes
                    (ino, kind, mode, uid, gid, size,
                     atime_ns, mtime_ns, ctime_ns, crtime_ns, blob_id)
                 VALUES (?1, ?2, 493, 1000, 1000, 0, 0, 0, 0, 0, ?3)",
                rusqlite::params![ino, kind, blob],
            )
            .unwrap();
        };
        // The root (created by SqliteMetadataStore, not by a migration, so a
        // bare database has no row for it), two directories from FUSE `mkdir`
        // with no UUID, one that already has one, and a file.
        insert(1, 1, None);
        insert(10, 1, None);
        insert(11, 1, None);
        insert(12, 1, Some("already-assigned"));
        insert(13, 0, Some("a-file-blob"));

        // Re-run the migration over the simulated pre-4 state.
        let sql = MIGRATIONS
            .iter()
            .find(|(version, _)| *version == 4)
            .map(|(_, sql)| *sql)
            .expect("migration 4 is registered");
        conn.execute_batch(sql).unwrap();

        let blob_of = |ino: i64| -> Option<String> {
            conn.query_row(
                "SELECT blob_id FROM inodes WHERE ino = ?1",
                rusqlite::params![ino],
                |row| row.get(0),
            )
            .unwrap()
        };
        let a = blob_of(10).expect("directory 10 was backfilled");
        let b = blob_of(11).expect("directory 11 was backfilled");
        assert_ne!(a, b, "each directory needs its own UUID (blob_id is UNIQUE)");
        assert_eq!(a.len(), 36, "UUID v4 text form: {a}");
        assert_eq!(a.matches('-').count(), 4, "UUID v4 text form: {a}");

        // Untouched: an existing UUID, a file, and the root.
        assert_eq!(blob_of(12).as_deref(), Some("already-assigned"));
        assert_eq!(blob_of(13).as_deref(), Some("a-file-blob"));
        assert_eq!(blob_of(1), None, "the root keeps having no URL UUID");

        // The `blobs` rows exist, or the foreign key would have refused these.
        for blob in [&a, &b] {
            let n: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM blobs WHERE blob_id = ?1",
                    rusqlite::params![blob],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(n, 1, "backfilled UUID {blob} has no blobs row");
        }

        // Idempotent: nothing is left without one, so a re-run assigns nothing.
        conn.execute_batch(sql).unwrap();
        assert_eq!(blob_of(10).as_deref(), Some(a.as_str()));
    }
}
