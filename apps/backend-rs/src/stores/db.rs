//! Single owner of each SQLite database file: the runtime metadata
//! (inodes, photos, media, task queue, chat) and the system settings.
//!
//! Before this module each store opened the file on its own, ran its own
//! `CREATE TABLE IF NOT EXISTS` and `ALTER TABLE` chain, and chose its own
//! PRAGMAs — so `foreign_keys` was only on for some connections and
//! cross-store foreign keys could not be declared. `Database` opens the file
//! once, applies one PRAGMA set to every connection it hands out, and owns the
//! file's [`Schema`]. Stores receive an `Arc<Database>` and carry no DDL.
//!
//! A schema is one SQL file, not a chain of migrations: no database is
//! carried across a schema change (db-redesign 2026-09-20). A new file gets
//! the schema; an existing one must already have exactly it. One that does
//! not is refused at open with a message to delete it, instead of failing
//! later on a missing column (architecture-review-2026-10-16.md 段 F2).

use rusqlite::{Connection, OpenFlags, Transaction, TransactionBehavior};
use std::path::{Path, PathBuf};
use parking_lot::{Mutex, MutexGuard};
use std::collections::HashMap;
use std::ops::{Deref, DerefMut};
use std::panic::Location;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

/// The DDL of one database file.
pub struct Schema {
    /// What the file is, for messages.
    pub name: &'static str,
    pub sql: &'static str,
}

/// The runtime metadata database (`metadata.db`).
pub const METADATA: Schema = Schema { name: "metadata", sql: include_str!("schema/metadata.sql") };

/// The system settings database (`FS_SYSTEM_CONFIG_DB`).
pub const CONFIG: Schema = Schema { name: "settings", sql: include_str!("schema/config.sql") };

/// PRAGMAs applied to every connection (writer and readers alike).
/// `journal_mode` is persistent and set once by the bootstrap connection.
const CONNECTION_PRAGMAS: &str = "PRAGMA foreign_keys = ON;
     PRAGMA busy_timeout = 5000;
     PRAGMA synchronous = NORMAL;
     PRAGMA cache_size = -2000;";

/// How many prepared statements a connection keeps. rusqlite's own 16 is
/// fewer than the statements the mount's requests alone go through, so they
/// kept pushing each other out and were prepared again
/// (project-review-fixes-2026-12-26.md).
const STATEMENT_CACHE: usize = 128;

/// `query_row` and `execute` through the connection's kept statements
/// ([`STATEMENT_CACHE`]). rusqlite's own prepare the SQL at every call, which
/// for a lookup by key costs more than running it.
pub(crate) trait CachedSql {
    fn cached_row<T, P, F>(&self, sql: &str, params: P, read: F) -> rusqlite::Result<T>
    where
        P: rusqlite::Params,
        F: FnOnce(&rusqlite::Row<'_>) -> rusqlite::Result<T>;

    fn cached_execute<P: rusqlite::Params>(&self, sql: &str, params: P) -> rusqlite::Result<usize>;
}

impl CachedSql for Connection {
    fn cached_row<T, P, F>(&self, sql: &str, params: P, read: F) -> rusqlite::Result<T>
    where
        P: rusqlite::Params,
        F: FnOnce(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
    {
        let mut statement = self.prepare_cached(sql)?;
        statement.query_row(params, read)
    }

    fn cached_execute<P: rusqlite::Params>(&self, sql: &str, params: P) -> rusqlite::Result<usize> {
        let mut statement = self.prepare_cached(sql)?;
        statement.execute(params)
    }
}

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
    /// The file's schema is not the one this build has: the objects that
    /// differ (missing here, missing there, or defined otherwise).
    SchemaMismatch { path: PathBuf, schema: &'static str, differences: Vec<String> },
    /// The linked SQLite lacks a feature the schema is built on.
    MissingFeature(&'static str),
}

impl std::fmt::Display for DatabaseError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DatabaseError::Sqlite(e) => write!(f, "sqlite error: {e}"),
            DatabaseError::Io(e) => write!(f, "io error: {e}"),
            DatabaseError::SchemaMismatch { path, schema, differences } => write!(
                f,
                "the {schema} database {} was made with another schema ({}); \
                 nothing carries a database across a schema change: delete it \
                 (and its -wal/-shm files) so it is made again",
                path.display(),
                differences.join(", ")
            ),
            DatabaseError::MissingFeature(feature) => write!(
                f,
                "the linked SQLite was built without {feature}, which the photo search index \
                 needs; build with rusqlite's bundled SQLite"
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
/// metadata store's one reader. A caller takes the
/// first idle one, so a long read on one connection does not block the
/// others.
///
/// Do not hold the writer guard while calling into another store: they all
/// share this one mutex.
pub struct Database {
    path: PathBuf,
    writer: Mutex<Connection>,
    /// What the writer's WAL hook writes into. Declared after `writer`, so it
    /// outlives the connection that holds a pointer to it. Only held, outside
    /// the tests.
    #[cfg_attr(not(test), allow(dead_code))]
    wal_frames: Arc<AtomicU64>,
    readers: Vec<Mutex<Connection>>,
    next_reader: AtomicUsize,
    /// How often the writer was taken and given back: odd while someone has
    /// it ([`Database::settled`]).
    writer_turns: AtomicU64,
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
pub fn writer_wait_stats() -> HistogramSnapshot {
    writer_wait().snapshot()
}

/// Process-wide histogram of the background WAL checkpoints that moved frames.
static CHECKPOINTS: std::sync::OnceLock<Log2Histogram> = std::sync::OnceLock::new();

fn checkpoints() -> &'static Log2Histogram {
    CHECKPOINTS.get_or_init(Log2Histogram::default)
}

/// Snapshot of how long the background checkpoints take, for `/system/stats`.
/// `acquisitions` counts the checkpoints run (the WAL had reached
/// [`CHECKPOINT_FRAMES`]).
pub fn checkpoint_stats() -> HistogramSnapshot {
    checkpoints().snapshot()
}

/// How often the checkpointer looks at the WAL.
const CHECKPOINT_INTERVAL: Duration = Duration::from_secs(1);

/// The WAL is folded back once it holds this many frames: as many as the
/// first hash table of the WAL index covers (4,062). Up to there a reader's
/// lookup costs what it does at SQLite's own default of 1,000.
const CHECKPOINT_FRAMES: u64 = 4000;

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
/// one off and this thread does it instead.
///
/// Only once the WAL holds [`CHECKPOINT_FRAMES`]. The first commit after a
/// checkpoint that emptied the WAL starts it over and syncs its header — with
/// `synchronous = NORMAL` too, and under the writer. Checkpointing every
/// second made that nearly every commit that came a second after the last
/// one: on a busy disk a one-row FUSE `mkdir` held the writer for up to 1.9 s
/// (sqlite-wal-restart-sync-2026-10-26.md).
///
/// Nothing syncs the WAL between checkpoints, as with SQLite's own: a commit
/// since the last one is on disk once the kernel writes it back (ext4: within
/// about 30 s). Syncing the WAL from here every second kept that to a second
/// but, on a busy disk, held the writer's next writes to it for up to 0.66 s.
struct Checkpointer {
    stop: Option<mpsc::Sender<()>>,
    handle: Option<std::thread::JoinHandle<()>>,
}

impl Checkpointer {
    /// `wal_frames`: the frames in the WAL after the writer's last commit
    /// ([`watch_wal`]).
    fn start(path: &Path, wal_frames: Arc<AtomicU64>) -> Result<Self, DatabaseError> {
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
                    let seen = wal_frames.load(Ordering::Relaxed);
                    if seen < CHECKPOINT_FRAMES {
                        continue;
                    }
                    let started = Instant::now();
                    match conn.query_row("PRAGMA wal_checkpoint(PASSIVE)", [], |row| {
                        Ok((row.get::<_, i64>(1)?, row.get::<_, i64>(2)?))
                    }) {
                        Ok((log, moved)) => {
                            checkpoints().record(started.elapsed());
                            // All of it is in the database file: wait for the
                            // writer to fill a new WAL. A commit since `seen`
                            // reports its own count, which stays.
                            if moved == log {
                                let _ = wal_frames.compare_exchange(seen, 0, Ordering::Relaxed, Ordering::Relaxed);
                            }
                        }
                        Err(error) => {
                            tracing::debug!(source = "DB", %error, "WAL checkpoint failed; the next tick retries")
                        }
                    }
                }
            })?;
        Ok(Self { stop: Some(stop), handle: Some(handle) })
    }
}

/// Have the writer's every commit store the frames now in the WAL into
/// `frames`, for the [`Checkpointer`]. Replaces SQLite's automatic
/// checkpoint, which is itself this hook (already off: `wal_autocheckpoint = 0`).
///
/// The connection keeps a pointer to `frames`: it must not outlive it.
fn watch_wal(conn: &Connection, frames: &Arc<AtomicU64>) {
    unsafe extern "C" fn note_frames(
        frames: *mut std::ffi::c_void,
        _db: *mut rusqlite::ffi::sqlite3,
        _schema: *const std::ffi::c_char,
        count: std::ffi::c_int,
    ) -> std::ffi::c_int {
        // SAFETY: `frames` is the `AtomicU64` behind the `Arc` passed to
        // `watch_wal`, which the caller keeps alive past the connection.
        let frames = unsafe { &*(frames as *const AtomicU64) };
        frames.store(count.max(0) as u64, Ordering::Relaxed);
        rusqlite::ffi::SQLITE_OK
    }
    // SAFETY: the handle is a live connection, used on this thread only for
    // the call; the hook's argument outlives it (see above).
    unsafe {
        rusqlite::ffi::sqlite3_wal_hook(conn.handle(), Some(note_frames), Arc::as_ptr(frames) as *mut std::ffi::c_void);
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
pub fn writer_hold_stats() -> WriterHoldSnapshot {
    writer_hold().snapshot()
}

/// Every place that took the writer, how often and for how many
/// microseconds in all, for the measurement in `vfs::bench`.
#[cfg(test)]
pub fn writer_holds_by_site() -> Vec<(String, u64, u64)> {
    let sites = writer_hold().sites.lock();
    sites.iter().map(|(at, site)| (format!("{}:{}", at.file(), at.line()), site.count, site.total_us)).collect()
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

    /// Totals plus the p50/p90/p99 upper bucket bounds in milliseconds.
    /// Percentiles are bucket bounds, so they read as "at most this many ms",
    /// which is the honest resolution of a log2 histogram.
    pub fn snapshot(&self) -> HistogramSnapshot {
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
        HistogramSnapshot {
            acquisitions: total,
            total_ms: self.total_us.load(Ordering::Relaxed) / 1000,
            max_ms: self.max_us.load(Ordering::Relaxed) / 1000,
            p50_ms_at_most: percentile(0.50),
            p90_ms_at_most: percentile(0.90),
            p99_ms_at_most: percentile(0.99),
        }
    }
}

/// A [`Log2Histogram`] read out for `/system/stats`: how many, the total and
/// the longest, and the percentiles as bucket bounds.
#[derive(Debug, Clone, Copy, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct HistogramSnapshot {
    /// How many waits (holds, checkpoints) were timed.
    pub acquisitions: u64,
    pub total_ms: u64,
    pub max_ms: u64,
    /// None before the first.
    pub p50_ms_at_most: Option<u64>,
    pub p90_ms_at_most: Option<u64>,
    pub p99_ms_at_most: Option<u64>,
}

/// How long the shared writer is held, with the call sites holding it longest in total.
#[derive(Debug, Clone, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct WriterHoldSnapshot {
    #[serde(flatten)]
    pub times: HistogramSnapshot,
    pub longest_in_total: Vec<WriterHoldSite>,
}

/// One call site that took the writer (`file:line`).
#[derive(Debug, Clone, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct WriterHoldSite {
    pub at: String,
    pub count: u64,
    pub total_ms: u64,
    pub max_ms: u64,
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

    fn snapshot(&self) -> WriterHoldSnapshot {
        self.snapshot_of_the_longest(HOLD_SITES_REPORTED)
    }

    /// [`Self::snapshot`] with `reported` call sites rather than the usual
    /// few.
    fn snapshot_of_the_longest(&self, reported: usize) -> WriterHoldSnapshot {
        let mut sites: Vec<(&'static Location<'static>, SiteHold)> =
            self.sites.lock().iter().map(|(at, site)| (*at, *site)).collect();
        sites.sort_by_key(|(_, site)| std::cmp::Reverse(site.total_us));
        WriterHoldSnapshot {
            times: self.times.snapshot(),
            longest_in_total: sites
                .into_iter()
                .take(reported)
                .map(|(at, site)| WriterHoldSite {
                    at: format!("{}:{}", at.file(), at.line()),
                    count: site.count,
                    total_ms: site.total_us / 1000,
                    max_ms: site.max_us / 1000,
                })
                .collect(),
        }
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
    turns: &'a AtomicU64,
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
        // The mutex is still held: it is let go after this.
        self.turns.fetch_add(1, Ordering::SeqCst);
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
    /// Open (creating if needed) the database at `path` with `schema`.
    pub fn open(path: impl AsRef<Path>, schema: &Schema) -> Result<Self, DatabaseError> {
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
        Self::ensure_schema(&mut conn, &path, schema)?;
        conn.busy_timeout(WRITER_BUSY_TIMEOUT)?;
        // Checkpoints happen on the checkpointer's thread, not in our commits.
        conn.execute_batch(&format!(
            "PRAGMA wal_autocheckpoint = 0; PRAGMA journal_size_limit = {WAL_SIZE_LIMIT_BYTES};"
        ))?;
        // After that PRAGMA: setting `wal_autocheckpoint` replaces the hook.
        let wal_frames = Arc::new(AtomicU64::new(0));
        watch_wal(&conn, &wal_frames);
        let checkpointer = Checkpointer::start(&path, wal_frames.clone())?;
        let mut readers = Vec::with_capacity(reader_pool_size());
        for _ in 0..reader_pool_size() {
            readers.push(Mutex::new(Self::open_reader_at(&path)?));
        }
        Ok(Self {
            path,
            writer: Mutex::new(conn),
            wal_frames,
            readers,
            next_reader: AtomicUsize::new(0),
            writer_turns: AtomicU64::new(0),
            temp_dir: None,
            checkpointer: Some(checkpointer),
        })
    }

    #[cfg(test)]
    /// A fresh database in a unique temporary file. For tests: several stores
    /// can share it exactly as they share the production file.
    pub fn open_temp() -> Result<Self, DatabaseError> {
        let dir = crate::common::scratch::test_root().join(format!(
            "rag-db-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir)?;
        let mut db = Self::open(dir.join("metadata.db"), &METADATA)?;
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
            return self.lend(conn, at);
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
        self.lend(conn, at)
    }

    fn lend<'a>(&'a self, conn: MutexGuard<'a, Connection>, at: &'static Location<'static>) -> WriterGuard<'a> {
        self.writer_turns.fetch_add(1, Ordering::SeqCst);
        WriterGuard { conn, acquired: Instant::now(), at, turns: &self.writer_turns }
    }

    /// A number that stays the same for as long as nothing is written, or
    /// `None` while someone has the writer. What was read from the database
    /// after one answer still holds while the answer is the same: whoever
    /// writes takes the writer first and gives it back after the commit.
    pub fn settled(&self) -> Option<u64> {
        let turns = self.writer_turns.load(Ordering::SeqCst);
        turns.is_multiple_of(2).then_some(turns)
    }



    /// A read-only connection from the pool: the first idle one, or, when
    /// every reader is busy, the next one in turn. Never waits on the writer.
    ///
    /// The first and not the next: a connection throws its page cache away
    /// when it finds a commit since its last read, and read in turn, each of
    /// the eight did that after every commit and filled it again
    /// (performance-2026-12-26.md).
    pub fn reader(&self) -> MutexGuard<'_, Connection> {
        if let Some(guard) = self.readers.iter().find_map(|reader| reader.try_lock()) {
            return guard;
        }
        let turn = self.next_reader.fetch_add(1, Ordering::Relaxed) % self.readers.len();
        self.readers[turn].lock()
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
        conn.set_prepared_statement_cache_capacity(STATEMENT_CACHE);
        conn.execute_batch(CONNECTION_PRAGMAS)
    }

    /// Stop at open when FTS5 is missing, rather than halfway through a
    /// schema build with "no such module" or — on a database whose schema is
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

    /// Give a new file `schema`; hold an existing one to it.
    fn ensure_schema(conn: &mut Connection, path: &Path, schema: &Schema) -> Result<(), DatabaseError> {
        let objects: i64 = conn.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'",
            [],
            |row| row.get(0),
        )?;
        if objects == 0 {
            let tx = conn.transaction()?;
            tx.execute_batch(schema.sql)?;
            tx.commit()?;
            return Ok(());
        }
        let expected = Connection::open_in_memory()?;
        expected.execute_batch(schema.sql)?;
        let differences = schema_differences(&schema_objects(conn)?, &schema_objects(&expected)?);
        if differences.is_empty() {
            Ok(())
        } else {
            Err(DatabaseError::SchemaMismatch { path: path.to_path_buf(), schema: schema.name, differences })
        }
    }
}

/// What a file's schema is made of: each object's kind, name and DDL, the
/// DDL without comments and with its spaces evened out, so rewording a
/// comment in the schema file does not count as a change. The tables FTS5
/// makes for its own use are left out: their DDL is the SQLite library's,
/// not the schema's.
fn schema_objects(conn: &Connection) -> rusqlite::Result<std::collections::BTreeMap<String, String>> {
    let mut stmt =
        conn.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'")?;
    let rows: Vec<(String, String, Option<String>)> = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
        .collect::<Result<_, _>>()?;
    let fts: Vec<&str> = rows
        .iter()
        .filter(|(_, _, sql)| sql.as_deref().is_some_and(|sql| sql.to_ascii_lowercase().contains("using fts5")))
        .map(|(_, name, _)| name.as_str())
        .collect();
    let shadow = |name: &str| {
        fts.iter().any(|table| {
            name.strip_prefix(table).and_then(|rest| rest.strip_prefix('_')).is_some_and(|part| {
                ["data", "idx", "content", "docsize", "config"].contains(&part)
            })
        })
    };
    Ok(rows
        .iter()
        .filter(|(_, name, _)| !shadow(name))
        .map(|(kind, name, sql)| (format!("{kind} {name}"), sql.as_deref().map(normalize_ddl).unwrap_or_default()))
        .collect())
}

fn normalize_ddl(sql: &str) -> String {
    let mut text = String::with_capacity(sql.len());
    for line in sql.lines() {
        text.push_str(line.split("--").next().unwrap_or(""));
        text.push(' ');
    }
    let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out = String::with_capacity(words.len());
    for (i, c) in words.char_indices() {
        let next = words[i + c.len_utf8()..].chars().next();
        let prev = out.chars().last();
        if c == ' ' && (matches!(prev, Some('(' | ')' | ',')) || matches!(next, Some('(' | ')' | ','))) {
            continue;
        }
        out.push(c);
    }
    out
}

/// The objects of `found` and `expected` that are not the same, by name.
fn schema_differences(
    found: &std::collections::BTreeMap<String, String>,
    expected: &std::collections::BTreeMap<String, String>,
) -> Vec<String> {
    let mut differences = Vec::new();
    for (name, ddl) in expected {
        match found.get(name) {
            None => differences.push(format!("{name} is missing")),
            Some(other) if other != ddl => differences.push(format!("{name} is defined otherwise")),
            Some(_) => {}
        }
    }
    for name in found.keys().filter(|name| !expected.contains_key(*name)) {
        differences.push(format!("{name} is not in the schema"));
    }
    differences
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_file_gets_the_whole_schema() {
        let db = Database::open_temp().unwrap();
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
    /// Six of these were missing once, so this asserts the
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
        let db = Database::open(&path, &METADATA).unwrap();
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
        let snapshot = stats.snapshot();
        assert_eq!(snapshot.acquisitions, 100);
        assert_eq!(snapshot.p50_ms_at_most, Some(1));
        assert_eq!(snapshot.max_ms, 700);
        // 700 ms lands in the "< 1024 ms" bucket.
        assert_eq!(snapshot.p90_ms_at_most, Some(1));
        assert_eq!(snapshot.p99_ms_at_most, Some(1024));

        let empty = Log2Histogram::default().snapshot();
        assert_eq!(empty.acquisitions, 0);
        assert_eq!(empty.p99_ms_at_most, None);
    }

    #[test]
    fn acquiring_the_writer_is_counted() {
        let db = Database::open_temp().unwrap();
        let before = writer_wait_stats().acquisitions;
        {
            let _guard = db.writer();
        }
        let after = writer_wait_stats().acquisitions;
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
        let site = stats
            .longest_in_total
            .iter()
            .find(|site| site.at == here)
            .unwrap_or_else(|| panic!("{here} not in {stats:?}"));
        assert!(site.max_ms >= 20, "{site:?}");
    }

    /// The writer never checkpoints in a commit; once the WAL is full, the
    /// background thread folds it back within a tick or two.
    #[test]
    fn a_full_wal_is_checkpointed_off_the_writer() {
        let db = Database::open_temp().unwrap();
        let auto: i64 = db
            .writer()
            .query_row("PRAGMA wal_autocheckpoint", [], |row| row.get(0))
            .unwrap();
        assert_eq!(auto, 0);
        {
            let mut conn = db.writer();
            conn.execute_batch("CREATE TABLE IF NOT EXISTS t (x BLOB)").unwrap();
            // One commit, so no checkpoint starts the WAL over halfway. Four
            // overflow pages a row: past CHECKPOINT_FRAMES.
            let tx = begin_write(&mut conn).unwrap();
            for _ in 0..1100 {
                tx.execute("INSERT INTO t VALUES (zeroblob(16384))", []).unwrap();
            }
            tx.commit().unwrap();
        }
        assert!(db.wal_frames.load(Ordering::Relaxed) >= CHECKPOINT_FRAMES);
        // Long: beside every other test the thread's disk writes wait their turn.
        let deadline = Instant::now() + Duration::from_secs(60);
        while db.wal_frames.load(Ordering::Relaxed) != 0 {
            assert!(Instant::now() < deadline, "no checkpoint within 60 s");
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

    /// A commit that starts the WAL over syncs its header under the writer,
    /// so a few frames are not checkpointed: the next commit appends to the
    /// same WAL (sqlite-wal-restart-sync-2026-10-26.md).
    #[test]
    fn a_small_wal_is_not_started_over() {
        let db = Database::open_temp().unwrap();
        let wal = db.path().with_extension("db-wal");
        // Salt-1 and salt-2 of the WAL header: new each time it starts over.
        let salts = || std::fs::read(&wal).unwrap()[16..24].to_vec();
        db.writer().execute_batch("CREATE TABLE t (x INTEGER)").unwrap();
        let before = salts();
        std::thread::sleep(CHECKPOINT_INTERVAL * 2 + Duration::from_millis(500));
        db.writer().execute("INSERT INTO t VALUES (1)", []).unwrap();
        assert_eq!(salts(), before);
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

    /// A file made with another schema is refused at open, naming what
    /// differs, instead of failing at the first query of a missing column
    /// (architecture-review-2026-10-16.md 段 F2).
    #[test]
    fn a_file_with_another_schema_is_refused() {
        let dir = std::env::temp_dir().join(format!(
            "rag-db-other-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("metadata.db");
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(METADATA.sql).unwrap();
            conn.execute_batch("ALTER TABLE inodes ADD COLUMN extra INTEGER; DROP INDEX idx_task_queue_claim_order;")
                .unwrap();
        }
        let opened = Database::open(&path, &METADATA);
        // Removed before the assertion, so a failure does not leave the
        // directory behind in /tmp either.
        let _ = std::fs::remove_dir_all(&dir);
        match opened {
            Err(DatabaseError::SchemaMismatch { path: p, schema, differences }) => {
                assert_eq!(p, path);
                assert_eq!(schema, "metadata");
                assert_eq!(
                    differences,
                    vec!["index idx_task_queue_claim_order is missing", "table inodes is defined otherwise"]
                );
            }
            other => panic!("expected SchemaMismatch, got {other:?}"),
        }
    }

    /// Comments and line breaks in the schema file are not the schema: a
    /// reworded comment does not refuse every existing file.
    #[test]
    fn a_comment_or_a_line_break_is_no_change() {
        assert_eq!(
            normalize_ddl("CREATE TABLE t (\n    a INTEGER, -- the count\n    b TEXT\n)"),
            normalize_ddl("CREATE TABLE t (a INTEGER, b TEXT)"),
        );
        assert_ne!(normalize_ddl("CREATE TABLE t (a INTEGER)"), normalize_ddl("CREATE TABLE t (a TEXT)"));
    }

    /// The settings file has its own schema and is opened the same way.
    #[test]
    fn the_settings_file_is_a_database_of_its_own_schema() {
        let dir = std::env::temp_dir().join(format!(
            "rag-db-config-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        let db = Database::open(dir.join("config.db"), &CONFIG).unwrap();
        db.writer().execute("INSERT INTO settings (key, value) VALUES ('a', 'b')", []).unwrap();
        drop(db);
        assert!(Database::open(dir.join("config.db"), &CONFIG).is_ok());
        assert!(matches!(
            Database::open(dir.join("config.db"), &METADATA),
            Err(DatabaseError::SchemaMismatch { .. })
        ));
        let _ = std::fs::remove_dir_all(&dir);
    }

}
