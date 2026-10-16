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
use std::collections::HashMap;
use std::ops::{Deref, DerefMut};
use std::panic::Location;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

/// Numbered migrations, applied in order. `user_version` records the last one
/// applied.
///
/// There is only 0001, and it is edited in place: no deployed database is
/// carried forward, so a schema change goes straight into the initial schema
/// rather than becoming a migration that fixes up existing rows. If that ever
/// stops being true, append numbered files here instead — a rewrite of 0001
/// never runs again on a database that already applied it.
const MIGRATIONS: &[(i32, &str)] = &[
    (1, include_str!("migrations/0001_init.sql")),
    (2, include_str!("migrations/0002_task_queue_rerun.sql")),
    // A numbered file, not only 0001: the dev database already exists and
    // has to take the new CHECK too (0001 carries it for new databases).
    (3, include_str!("migrations/0003_rag_index_state_partial.sql")),
    (4, include_str!("migrations/0004_share_upload_usage.sql")),
    (5, include_str!("migrations/0005_person_group_creator.sql")),
    (6, include_str!("migrations/0006_face_cluster_owner.sql")),
    (7, include_str!("migrations/0007_ai_chat_session_read.sql")),
    (8, include_str!("migrations/0008_photo_asset_owner.sql")),
    (9, include_str!("migrations/0009_person_name_per_creator.sql")),
];

/// Migrations that rebuild a table other tables reference with ON DELETE
/// CASCADE, and the referencing tables. With foreign keys on, the DROP of the
/// old table deletes the rows that point at it, so the runner switches them
/// off for these (it cannot be done inside the transaction), and checks the
/// referencing tables before it commits and switches them on again.
const REBUILDS_REFERENCED_TABLES: &[(i32, &[&str])] = &[(
    9,
    &["photo_unnamed_people", "photo_person_clusters", "photo_person_group_memberships"],
)];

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
    /// The linked SQLite lacks a feature the schema is built on.
    MissingFeature(&'static str),
    /// A migration that rebuilt a table left rows of `table` pointing at
    /// nothing; it was rolled back.
    BrokenReferences { version: i32, table: String },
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
            DatabaseError::MissingFeature(feature) => write!(
                f,
                "the linked SQLite was built without {feature}, which the photo search index \
                 needs; build with rusqlite's bundled SQLite"
            ),
            DatabaseError::BrokenReferences { version, table } => write!(
                f,
                "migration {version} left rows of {table} pointing at rows that are gone; it was rolled back"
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
/// metadata store's one reader. The pool is round-robin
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
    /// Set by [`Database::open_temp`]: the directory to remove on drop.
    temp_dir: Option<PathBuf>,
    /// Stopped first on drop, before the file can go away under it.
    checkpointer: Option<Checkpointer>,
}

impl Drop for Database {
    /// A test database leaves nothing behind. They used to stay in the temp
    /// directory — on the dev container a tmpfs, i.e. RAM — at a few
    /// hundred per test run, until they held 11 GB of it.
    fn drop(&mut self) {
        drop(self.checkpointer.take());
        if let Some(dir) = &self.temp_dir {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}

/// Process-wide writer-wait histogram.
///
/// Deliberately not per-`Database`: the question it answers — "is the one
/// writer a bottleneck?" — is about the process, and a deployment routing
/// several storage backends has one of these per database file, which would
/// otherwise split the answer across objects nobody holds together.
static WRITER_WAIT: std::sync::OnceLock<Log2Histogram> = std::sync::OnceLock::new();

fn writer_wait() -> &'static Log2Histogram {
    WRITER_WAIT.get_or_init(Log2Histogram::default)
}

/// Snapshot of how long callers have been waiting for the shared writer,
/// for `/system/stats`.
pub fn writer_wait_stats() -> serde_json::Value {
    writer_wait().snapshot("wait")
}

/// Process-wide histogram of the background WAL checkpoints that moved frames.
static CHECKPOINTS: std::sync::OnceLock<Log2Histogram> = std::sync::OnceLock::new();

fn checkpoints() -> &'static Log2Histogram {
    CHECKPOINTS.get_or_init(Log2Histogram::default)
}

/// Snapshot of how long the background checkpoints take, for `/system/stats`.
/// `acquisitions` counts the checkpoints that had frames to move.
pub fn checkpoint_stats() -> serde_json::Value {
    checkpoints().snapshot("checkpoint")
}

/// How often the checkpointer folds the WAL back into the database file.
const CHECKPOINT_INTERVAL: Duration = Duration::from_secs(1);

/// The WAL is cut back to this size when it is reset. Without a limit it keeps
/// its high-water mark: after one stretch in which checkpoints could not keep
/// up, dev carried a 230 MB WAL next to a 100 MB database.
const WAL_SIZE_LIMIT_BYTES: i64 = 64 * 1024 * 1024;

/// Folds the WAL back into the database file from its own thread and
/// connection, so that work is never done under the writer mutex.
///
/// SQLite's automatic checkpoint runs inside the commit that crosses
/// `wal_autocheckpoint` pages (1,000 by default): whichever caller happens to
/// commit then — a one-row FUSE update, a task acknowledgement — holds the
/// writer while about 4 MB is copied into the database file and the file is
/// synced. Under a busy disk that is 100-250 ms on dev, scattered over the
/// cheapest writes (sqlite-writer-hold-leftovers-2026-10-13.md). A PASSIVE checkpoint takes no write lock
/// and runs alongside the writer, so the writer connection turns the automatic
/// one off and this thread does it once a second instead.
struct Checkpointer {
    stop: Option<mpsc::Sender<()>>,
    handle: Option<std::thread::JoinHandle<()>>,
}

impl Checkpointer {
    fn start(path: &Path) -> Result<Self, DatabaseError> {
        let conn = Connection::open(path)?;
        Database::configure(&conn)?;
        // Another checkpoint in progress (an operator's shell) is not worth
        // waiting for: the next tick tries again.
        conn.busy_timeout(Duration::from_millis(100))?;
        let (stop, ticks) = mpsc::channel::<()>();
        let handle = std::thread::Builder::new()
            .name("sqlite-checkpoint".into())
            .spawn(move || {
                while let Err(mpsc::RecvTimeoutError::Timeout) = ticks.recv_timeout(CHECKPOINT_INTERVAL) {
                    let started = Instant::now();
                    match conn.query_row("PRAGMA wal_checkpoint(PASSIVE)", [], |row| row.get::<_, i64>(1)) {
                        Ok(frames) if frames > 0 => checkpoints().record(started.elapsed()),
                        Ok(_) => {}
                        Err(error) => {
                            tracing::debug!(source = "DB", %error, "WAL checkpoint failed; the next tick retries")
                        }
                    }
                }
            })?;
        Ok(Self { stop: Some(stop), handle: Some(handle) })
    }
}

impl Drop for Checkpointer {
    fn drop(&mut self) {
        // Dropping the sender wakes the thread with `Disconnected`.
        drop(self.stop.take());
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

/// Process-wide record of how long the writer is held, and from where.
static WRITER_HOLD: std::sync::OnceLock<WriterHoldStats> = std::sync::OnceLock::new();

fn writer_hold() -> &'static WriterHoldStats {
    WRITER_HOLD.get_or_init(WriterHoldStats::default)
}

/// Snapshot of how long the shared writer is held, with the call sites that
/// hold it longest in total, for `/system/stats`. The wait histogram says
/// that FUSE is stalled; this says behind whom.
pub fn writer_hold_stats() -> serde_json::Value {
    writer_hold().snapshot()
}

/// A cheap log2-bucketed histogram of durations.
///
/// One writer connection means one queue: while the photo scan commits a batch
/// of upserts, the FUSE dispatch thread's next metadata write — and therefore
/// the whole mount — is stopped behind it, and vice versa
/// (sqlite-writer-hold-leftovers-2026-10-13.md). Whether that matters is a question about the
/// tail, not the mean, so `/system/stats` reports these as percentiles, for
/// the wait to get the writer and for the time it is held. Counters only: no
/// allocation, no lock, nothing on the path but a clock read and two atomic adds.
#[derive(Debug, Default)]
pub struct Log2Histogram {
    /// Bucket `i` counts durations in `[2^(i-1), 2^i)` ms; bucket 0 is `< 1 ms`.
    buckets: [AtomicU64; WAIT_BUCKETS],
    total_us: AtomicU64,
    max_us: AtomicU64,
}

/// Buckets up to `2^15` ms ≈ 32 s; anything longer lands in the last one.
const WAIT_BUCKETS: usize = 16;

/// A single wait or hold longer than this is logged: it means someone held
/// the writer for most of a second, which on the FUSE side is a visible stall.
const SLOW_WRITER_WAIT: Duration = Duration::from_millis(500);

impl Log2Histogram {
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
    /// milliseconds, under keys named for `kind` (`total_wait_ms`,
    /// `p99_hold_ms_at_most`, ...). Percentiles are bucket bounds, so they read
    /// as "at most this many ms", which is the honest resolution of a log2
    /// histogram.
    pub fn snapshot(&self, kind: &str) -> serde_json::Value {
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
        let mut out = serde_json::Map::new();
        out.insert("acquisitions".into(), total.into());
        out.insert(format!("total_{kind}_ms"), (self.total_us.load(Ordering::Relaxed) / 1000).into());
        out.insert(format!("max_{kind}_ms"), (self.max_us.load(Ordering::Relaxed) / 1000).into());
        for (name, p) in [("p50", 0.50), ("p90", 0.90), ("p99", 0.99)] {
            out.insert(format!("{name}_{kind}_ms_at_most"), percentile(p).into());
        }
        serde_json::Value::Object(out)
    }
}

/// How long the writer is held, overall and per call site.
///
/// Recorded when a [`WriterGuard`] is dropped, which is still under the writer
/// mutex, so the per-site map is only ever touched by one thread at a time and
/// its own lock is never contended.
#[derive(Debug, Default)]
struct WriterHoldStats {
    times: Log2Histogram,
    sites: Mutex<HashMap<&'static Location<'static>, SiteHold>>,
}

#[derive(Debug, Default, Clone, Copy)]
struct SiteHold {
    count: u64,
    total_us: u64,
    max_us: u64,
}

/// Call sites listed in the snapshot, the ones holding the writer longest in total.
const HOLD_SITES_REPORTED: usize = 15;

impl WriterHoldStats {
    fn record(&self, held: Duration, at: &'static Location<'static>) {
        self.times.record(held);
        let micros = held.as_micros().min(u64::MAX as u128) as u64;
        let mut sites = self.sites.lock();
        let site = sites.entry(at).or_default();
        site.count += 1;
        site.total_us += micros;
        site.max_us = site.max_us.max(micros);
    }

    fn snapshot(&self) -> serde_json::Value {
        self.snapshot_of_the_longest(HOLD_SITES_REPORTED)
    }

    /// [`Self::snapshot`] with `reported` call sites rather than the usual
    /// few.
    fn snapshot_of_the_longest(&self, reported: usize) -> serde_json::Value {
        let mut sites: Vec<(&'static Location<'static>, SiteHold)> =
            self.sites.lock().iter().map(|(at, site)| (*at, *site)).collect();
        sites.sort_by_key(|(_, site)| std::cmp::Reverse(site.total_us));
        let mut out = self.times.snapshot("hold");
        out["longest_in_total"] = sites
            .into_iter()
            .take(reported)
            .map(|(at, site)| {
                serde_json::json!({
                    "at": format!("{}:{}", at.file(), at.line()),
                    "count": site.count,
                    "total_ms": site.total_us / 1000,
                    "max_ms": site.max_us / 1000,
                })
            })
            .collect();
        out
    }
}

/// The shared writer, lent out by [`Database::writer`]. Derefs to the
/// connection. When it is dropped it records how long it was held and where
/// it was taken (`#[track_caller]` through the stores' own `writer()`), and
/// logs a hold long enough to have stalled the mount.
pub struct WriterGuard<'a> {
    conn: MutexGuard<'a, Connection>,
    acquired: Instant,
    at: &'static Location<'static>,
}

impl Deref for WriterGuard<'_> {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        &self.conn
    }
}

impl DerefMut for WriterGuard<'_> {
    fn deref_mut(&mut self) -> &mut Connection {
        &mut self.conn
    }
}

impl Drop for WriterGuard<'_> {
    fn drop(&mut self) {
        let held = self.acquired.elapsed();
        writer_hold().record(held, self.at);
        if held >= SLOW_WRITER_WAIT {
            tracing::warn!(
                source = "DB",
                held_ms = held.as_millis() as u64,
                at = %self.at,
                "held the shared SQLite writer long enough to stall other \
                 writers (FUSE metadata writes included)"
            );
        }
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
        Self::require_fts5(&conn)?;
        Self::migrate(&mut conn, &path)?;
        conn.busy_timeout(WRITER_BUSY_TIMEOUT)?;
        // Checkpoints happen on the checkpointer's thread, not in our commits.
        conn.execute_batch(&format!(
            "PRAGMA wal_autocheckpoint = 0; PRAGMA journal_size_limit = {WAL_SIZE_LIMIT_BYTES};"
        ))?;
        let checkpointer = Checkpointer::start(&path)?;
        let mut readers = Vec::with_capacity(reader_pool_size());
        for _ in 0..reader_pool_size() {
            readers.push(Mutex::new(Self::open_reader_at(&path)?));
        }
        Ok(Self {
            path,
            writer: Mutex::new(conn),
            readers,
            next_reader: AtomicUsize::new(0),
            temp_dir: None,
            checkpointer: Some(checkpointer),
        })
    }

    #[cfg(test)]
    /// A fresh database in a unique temporary file. For tests: several stores
    /// can share it exactly as they share the production file.
    pub fn open_temp() -> Result<Self, DatabaseError> {
        let dir = std::env::temp_dir().join(format!(
            "rag-db-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir)?;
        let mut db = Self::open(dir.join("metadata.db"))?;
        db.temp_dir = Some(dir);
        Ok(db)
    }

    #[cfg(test)]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// The shared write connection.
    ///
    /// Every wait for it and every hold of it is measured (see
    /// [`writer_wait_stats`] and [`writer_hold_stats`]) so the cost of having
    /// only one is visible rather than inferred.
    #[track_caller]
    pub fn writer(&self) -> WriterGuard<'_> {
        let at = Location::caller();
        if let Some(conn) = self.writer.try_lock() {
            writer_wait().record(Duration::ZERO);
            return WriterGuard { conn, acquired: Instant::now(), at };
        }
        let started = Instant::now();
        let conn = self.writer.lock();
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
        WriterGuard { conn, acquired: Instant::now(), at }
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

    #[cfg(test)]
    /// Number of pooled read connections.
    pub fn reader_pool_len(&self) -> usize {
        self.readers.len()
    }

    #[cfg(test)]
    /// A new read/write connection with the standard PRAGMAs. Production
    /// stores do not use this any more (they write through `writer()`); it is
    /// kept for tests and one-off tooling that need an independent writer.
    pub fn open_connection(&self) -> Result<Connection, DatabaseError> {
        let conn = Connection::open(&self.path)?;
        Self::configure(&conn)?;
        Ok(conn)
    }

    #[cfg(test)]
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

    /// Stop at open when FTS5 is missing, rather than halfway through a
    /// migration with "no such module" or — on a database whose schema is
    /// already applied — at the first photo search.
    fn require_fts5(conn: &Connection) -> Result<(), DatabaseError> {
        let mut stmt = conn.prepare("PRAGMA compile_options")?;
        let options = stmt
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        if options.iter().any(|option| option == "ENABLE_FTS5") {
            Ok(())
        } else {
            Err(DatabaseError::MissingFeature("FTS5"))
        }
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
            let rebuilt = REBUILDS_REFERENCED_TABLES
                .iter()
                .find(|(rebuilding, _)| rebuilding == version)
                .map(|(_, tables)| *tables);
            if rebuilt.is_some() {
                // Not possible inside the transaction below.
                conn.execute_batch("PRAGMA foreign_keys = OFF")?;
            }
            let applied = Self::apply_migration(conn, *version, sql, rebuilt);
            if rebuilt.is_some() {
                conn.execute_batch("PRAGMA foreign_keys = ON")?;
            }
            applied?;
        }
        Ok(())
    }

    fn apply_migration(
        conn: &mut Connection,
        version: i32,
        sql: &str,
        referencing: Option<&[&str]>,
    ) -> Result<(), DatabaseError> {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        for table in referencing.unwrap_or_default() {
            // Dropped with the transaction (rolled back) on the way out.
            let broken = tx
                .prepare(&format!("PRAGMA foreign_key_check({table})"))?
                .exists([])?;
            if broken {
                return Err(DatabaseError::BrokenReferences { version, table: table.to_string() });
            }
        }
        tx.pragma_update(None, "user_version", version)?;
        tx.commit()?;
        Ok(())
    }

    #[cfg(test)]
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
    const LATEST_SCHEMA_VERSION: i32 = 9;

    /// 0009 rebuilds `photo_people`, which three tables reference with ON
    /// DELETE CASCADE. A database that already has people and what hangs off
    /// them comes out with all of it, the names unique per creator, and
    /// foreign keys on again (SD-26).
    #[test]
    fn rebuilding_the_people_table_keeps_what_references_it() {
        let dir = std::env::temp_dir().join(format!("rag-db-0009-{}-{}", std::process::id(), uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("metadata.db");
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(CONNECTION_PRAGMAS).unwrap();
            for (version, sql) in MIGRATIONS.iter().filter(|(version, _)| *version < 9) {
                conn.execute_batch(sql).unwrap();
                conn.pragma_update(None, "user_version", version).unwrap();
            }
            conn.execute_batch(
                "INSERT INTO photo_face_clusters (cluster_key, created_at, updated_at) VALUES ('face_a', 1, 1);
                 INSERT INTO photo_people (id, display_name, normalized_name, created_by, created_at, updated_at)
                     VALUES (7, 'Alice', 'alice', 1000, 1, 1), (8, 'Bob', 'bob', NULL, 1, 1);
                 INSERT INTO photo_unnamed_people (person_id) VALUES (8);
                 INSERT INTO photo_person_clusters (person_id, cluster_id, created_at) VALUES (7, 1, 1);
                 INSERT INTO photo_person_groups (id, name, created_at, updated_at) VALUES (3, 'family', 1, 1);
                 INSERT INTO photo_person_group_memberships (group_id, person_id, created_at) VALUES (3, 7, 1);",
            )
            .unwrap();
        }
        let db = Database::open(&path).unwrap();
        assert_eq!(db.schema_version().unwrap(), 9);
        let conn = db.writer();
        let count = |table: &str| -> i64 {
            conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| row.get(0)).unwrap()
        };
        assert_eq!(count("photo_people"), 2);
        assert_eq!(count("photo_unnamed_people"), 1);
        assert_eq!(count("photo_person_clusters"), 1);
        assert_eq!(count("photo_person_group_memberships"), 1);
        let fk: i32 = conn.query_row("PRAGMA foreign_keys", [], |r| r.get(0)).unwrap();
        assert_eq!(fk, 1, "switched back on");
        // The cascade still works, and the name is now unique per creator.
        conn.execute("INSERT INTO photo_people (display_name, normalized_name, created_by, created_at, updated_at) VALUES ('Alice', 'alice', 2000, 1, 1)", []).unwrap();
        assert!(conn.execute("INSERT INTO photo_people (display_name, normalized_name, created_by, created_at, updated_at) VALUES ('Alice', 'alice', 1000, 1, 1)", []).is_err());
        conn.execute("DELETE FROM photo_people WHERE id = 7", []).unwrap();
        assert_eq!(count("photo_person_clusters"), 0);
        assert_eq!(count("photo_person_group_memberships"), 0);
        drop(conn);
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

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
            // Photo search (image-search-unified-2026-09-20.md) and the chat's
            // own tables (ai-chat-multi-session-2026-09-23.md), added to 0001
            // in place: an existing database never sees them, so a fresh one
            // is the only place they can be checked.
            "media_image_captions",
            "photo_asset_frames",
            "photo_search_fts",
            "ai_chat_sessions",
            "ai_chat_messages",
            "ai_chat_attachments",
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
        let stats = Log2Histogram::default();
        // 90 fast acquisitions and a 10% slow tail: the point of the histogram
        // is that the tail shows up in p99 while the mean stays flat.
        for _ in 0..90 {
            stats.record(Duration::from_micros(200));
        }
        for _ in 0..10 {
            stats.record(Duration::from_millis(700));
        }
        let snapshot = stats.snapshot("wait");
        assert_eq!(snapshot["acquisitions"], 100);
        assert_eq!(snapshot["p50_wait_ms_at_most"], 1);
        assert_eq!(snapshot["max_wait_ms"], 700);
        // 700 ms lands in the "< 1024 ms" bucket.
        assert_eq!(snapshot["p90_wait_ms_at_most"], 1);
        assert_eq!(snapshot["p99_wait_ms_at_most"], 1024);

        let empty = Log2Histogram::default().snapshot("wait");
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

    /// The hold record names the line that took the writer, so a long
    /// transaction can be found from `/system/stats`.
    #[test]
    fn holding_the_writer_is_timed_at_the_call_site() {
        let db = Database::open_temp().unwrap();
        let line = line!() + 2;
        {
            let _guard = db.writer();
            std::thread::sleep(Duration::from_millis(20));
        }
        // Every site, not the 15 longest: the record is the process's, and the
        // tests running at the same time hold the writer for longer in total,
        // which pushed this one's 20 ms out of the list under load.
        let stats = writer_hold().snapshot_of_the_longest(usize::MAX);
        let here = format!("{}:{line}", file!());
        let site = stats["longest_in_total"]
            .as_array()
            .unwrap()
            .iter()
            .find(|site| site["at"] == here.as_str())
            .unwrap_or_else(|| panic!("{here} not in {stats}"));
        assert!(site["max_ms"].as_u64().unwrap() >= 20, "{site}");
    }

    /// The writer never checkpoints in a commit; the background thread folds
    /// the WAL back within a tick or two.
    #[test]
    fn the_wal_is_checkpointed_off_the_writer() {
        let db = Database::open_temp().unwrap();
        let auto: i64 = db
            .writer()
            .query_row("PRAGMA wal_autocheckpoint", [], |row| row.get(0))
            .unwrap();
        assert_eq!(auto, 0);
        {
            let conn = db.writer();
            conn.execute_batch("CREATE TABLE IF NOT EXISTS t (x BLOB)").unwrap();
            for _ in 0..200 {
                conn.execute("INSERT INTO t VALUES (zeroblob(4096))", []).unwrap();
            }
        }
        let before = checkpoint_stats()["acquisitions"].as_u64().unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while checkpoint_stats()["acquisitions"].as_u64().unwrap() == before {
            assert!(Instant::now() < deadline, "no checkpoint within 5 s");
            std::thread::sleep(Duration::from_millis(50));
        }
        // Everything in the WAL is now in the database file.
        let (log, done): (i64, i64) = db
            .open_connection()
            .unwrap()
            .query_row("PRAGMA wal_checkpoint(PASSIVE)", [], |row| Ok((row.get(1)?, row.get(2)?)))
            .unwrap();
        assert_eq!(log, done);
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
        let opened = Database::open(&path);
        // Removed before the assertion, so a failure does not leave the
        // directory behind in /tmp either.
        let _ = std::fs::remove_dir_all(&dir);
        match opened {
            Err(DatabaseError::LegacySchema(p)) => assert_eq!(p, path),
            other => panic!("expected LegacySchema, got {other:?}"),
        }
    }

}
