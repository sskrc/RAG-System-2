//! What the server keeps beside the tree, in the same database
//! (architecture-review-system-store-2026-10-17.md, AR-1): the audit log, the
//! system's own settings (`system_kv`), the share links, the published
//! pages, and how each file was indexed (`rag_index_state`). They were
//! methods of the tree's store; the tree's writes go through FileOps, these
//! do not, and the two are apart now so that the tree's store holds the tree
//! alone.
//!
//! Every audit row (FUSE, the API, the workers' `POST /internal/logs`) is
//! queued here and written in batches on the `audit-log` thread, so no
//! caller commits a single row on the shared writer.

use crate::common::video_frames::FrameSource;
use crate::stores::db::Database;
use crate::stores::task_kind::Stage;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::UNIX_EPOCH;

type BoxError = Box<dyn std::error::Error + Send + Sync>;

/// Audit rows older than this are deleted. Override with
/// `RAG_AUDIT_LOG_RETENTION_DAYS` (0 or negative keeps everything).
const DEFAULT_AUDIT_LOG_RETENTION_DAYS: i64 = 365;
/// How often the audit thread re-runs the retention sweep.
const AUDIT_PRUNE_INTERVAL_SECS: i64 = 3600;
/// Bounded queue in front of the audit thread. When it is full the entry is
/// dropped (and counted) rather than stalling the caller: the audit trail is
/// best-effort under overload.
const AUDIT_QUEUE_CAPACITY: usize = 65_536;
/// Rows written per transaction by the audit thread.
const AUDIT_BATCH_MAX: usize = 512;
/// How long the audit thread gathers after the first row of a batch. FUSE
/// operations arrive one at a time, and draining only what was already
/// queued wrote nearly every row in its own transaction.
const AUDIT_LINGER: std::time::Duration = std::time::Duration::from_millis(100);
fn audit_log_retention_days() -> i64 {
    crate::common::env::env_optional_string("RAG_AUDIT_LOG_RETENTION_DAYS")
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(DEFAULT_AUDIT_LOG_RETENTION_DAYS)
}
fn prune_audit_logs(conn: &Connection) -> rusqlite::Result<usize> {
    let days = audit_log_retention_days();
    if days <= 0 {
        return Ok(0);
    }
    let cutoff = crate::common::util::unix_now_secs_i64() - days * 86_400;
    conn.execute(
        "DELETE FROM audit_logs WHERE timestamp < ?1",
        params![cutoff],
    )
}
/// How long a share or a published page is kept after it expired: its owner
/// still finds it in the lists, and can see why the link stopped.
const EXPIRED_LINK_KEPT_SECS: i64 = 30 * 86_400;

/// Delete the rows that have had their time: old audit rows, links long
/// expired, and face clusters nobody is in. Run at the start and every
/// [`AUDIT_PRUNE_INTERVAL_SECS`] by the audit thread.
fn prune_aged_rows(conn: &Connection) -> rusqlite::Result<()> {
    prune_audit_logs(conn)?;
    for table in ["shares", "published_pages"] {
        conn.execute(&format!("DELETE FROM {table} WHERE expires_at < unixepoch() - ?1"), params![EXPIRED_LINK_KEPT_SECS])?;
    }
    crate::stores::photo_store::prune_empty_clusters(conn)?;
    Ok(())
}
enum AuditMessage {
    Entry(crate::common::audit::AuditEntry),
    #[cfg(test)]
    Flush(std::sync::mpsc::SyncSender<()>),
}
/// Every audit row (FUSE, the API, the workers' `POST /internal/logs`) is
/// queued here and written in batches on the `audit-log` thread, so no
/// caller commits a single row on the shared writer. The RAG index worker's
/// events alone were about 24,000 one-row commits in ten minutes of an
/// ingest (sqlite-writer-hold-leftovers-2026-10-13.md).
struct AuditWriter {
    tx: Option<std::sync::mpsc::SyncSender<AuditMessage>>,
    thread: Option<std::thread::JoinHandle<()>>,
    dropped: AtomicU64,
    /// How many batches have been written: the log's event stream waits on
    /// this instead of reading the table every second per connection
    /// (github-issues-2-13-2026-11-24.md A5).
    written: tokio::sync::watch::Receiver<u64>,
}
impl AuditWriter {
    fn spawn(db: Arc<Database>) -> Self {
        let (tx, rx) = std::sync::mpsc::sync_channel(AUDIT_QUEUE_CAPACITY);
        let (written_tx, written) = tokio::sync::watch::channel(0u64);
        let thread = std::thread::Builder::new()
            .name("audit-log".into())
            .spawn(move || run_audit_writer(&db, rx, &written_tx))
            .expect("failed to spawn the audit log thread");
        Self {
            tx: Some(tx),
            thread: Some(thread),
            dropped: AtomicU64::new(0),
            written,
        }
    }

    fn push(&self, entry: crate::common::audit::AuditEntry) {
        let Some(tx) = &self.tx else {
            return;
        };
        if tx.try_send(AuditMessage::Entry(entry)).is_err() {
            let dropped = self.dropped.fetch_add(1, Ordering::Relaxed) + 1;
            if dropped == 1 || dropped.is_multiple_of(10_000) {
                tracing::warn!("audit queue full; {} audit entries dropped so far", dropped);
            }
        }
    }
}
impl Drop for AuditWriter {
    /// Write what is queued, then let the database go.
    fn drop(&mut self) {
        self.tx.take();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}
/// Block on the first message, then gather for `AUDIT_LINGER` (up to
/// `AUDIT_BATCH_MAX` rows) so the rows of that stretch share a transaction.
fn run_audit_writer(
    db: &Database,
    rx: std::sync::mpsc::Receiver<AuditMessage>,
    written: &tokio::sync::watch::Sender<u64>,
) {
    // `TreeStore::new` swept just before spawning this thread.
    let mut last_prune = crate::common::util::unix_now_secs_i64();
    while let Ok(first) = rx.recv() {
        let deadline = std::time::Instant::now() + AUDIT_LINGER;
        let mut batch = Vec::with_capacity(64);
        #[cfg(test)]
        let mut flushes = Vec::new();
        let mut next = Some(first);
        while let Some(message) = next {
            match message {
                AuditMessage::Entry(entry) => batch.push(entry),
                #[cfg(test)]
                AuditMessage::Flush(done) => {
                    flushes.push(done);
                    break;
                }
            }
            let left = deadline.saturating_duration_since(std::time::Instant::now());
            next = if batch.len() < AUDIT_BATCH_MAX && !left.is_zero() {
                // A closed queue ends the gathering; the outer `recv` then
                // ends the thread once this batch is written.
                rx.recv_timeout(left).ok()
            } else {
                None
            };
        }
        if !batch.is_empty() {
            match write_audit_batch(db, &mut last_prune, batch) {
                Ok(()) => {
                    written.send_modify(|count| *count = count.wrapping_add(1));
                }
                Err(e) => tracing::warn!("audit log batch write failed: {}", e),
            }
        }
        #[cfg(test)]
        for done in flushes {
            let _ = done.send(());
        }
    }
}
fn write_audit_batch(
    db: &Database,
    last_prune: &mut i64,
    entries: Vec<crate::common::audit::AuditEntry>,
) -> rusqlite::Result<()> {
    let mut conn = db.writer();
    let tx = crate::stores::db::begin_write(&mut conn)?;
    {
        let mut stmt = tx.prepare_cached(
            "INSERT INTO audit_logs (timestamp, source, action, authority_uid, actor_uid, actor_gid, ino, full_path, status, detail)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        )?;
        for entry in entries {
            let ts = entry
                .timestamp
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs() as i64;
            stmt.execute(params![
                ts,
                entry.source,
                entry.action,
                entry.authority_uid,
                entry.actor_uid,
                entry.actor_gid,
                entry.ino.map(|ino| ino as i64),
                entry.full_path,
                entry.status,
                entry.detail,
            ])?;
        }
    }
    // Retention sweep, at most once per interval, inside the same
    // transaction on the writer we hold.
    let now = crate::common::util::unix_now_secs_i64();
    if now - *last_prune >= AUDIT_PRUNE_INTERVAL_SECS {
        *last_prune = now;
        prune_aged_rows(&tx)?;
    }
    tx.commit()
}


/// How long a `partial` index rests before the reconcile pass runs it again.
const PARTIAL_RETRY_AFTER_SECS: i64 = 6 * 60 * 60;

/// Whether the `rag_index_state` row `r` holds a video's frame captions from
/// an even spacing while the photo index now has the video's scenes: the
/// index is stale, though the bytes are the ones it read. One expression for
/// the reconcile pass (which queues the file) and for the worker (which then
/// does not skip it as current) (architecture-review-video-frames-2026-10-18.md).
const FRAMES_SUPERSEDED: &str = "(r.frames = 'interval' AND EXISTS (
        SELECT 1 FROM inodes fi JOIN photo_asset_frames f ON f.ino = fi.ino WHERE fi.uuid = r.blob_id))";


pub struct SystemStore {
    /// Writes go through the process-wide writer connection owned by
    /// [`Database`] (shared with the tree's store on the same file).
    db: Arc<Database>,
    audit: AuditWriter,
}

/// One unit's words, for the lexical index (`SystemStore::replace_rag_lexical`).
#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
pub struct RagLexicalUnit {
    pub unit_index: i64,
    pub unit_type: String,
    pub modality: String,
    pub text: String,
}

impl SystemStore {
    /// Prunes what is past its time, and starts the audit thread.
    pub fn new(db: Arc<Database>) -> Result<Self, BoxError> {
        prune_aged_rows(&db.writer())?;
        Ok(Self { audit: AuditWriter::spawn(db.clone()), db })
    }

    /// Changes each time a batch of audit rows has been committed.
    pub fn audit_written(&self) -> tokio::sync::watch::Receiver<u64> {
        self.audit.written.clone()
    }

    /// A read-only connection from the shared pool ([`Database::reader`]).
    fn reader(&self) -> parking_lot::MutexGuard<'_, Connection> {
        self.db.reader()
    }

    /// Lock the shared write connection. Never call another store while
    /// holding it (they share the mutex).
    #[track_caller]
    fn writer(&self) -> crate::stores::db::WriterGuard<'_> {
        self.db.writer()
    }

    /// Wait until every audit row queued so far is written.
    #[cfg(test)]
    pub(crate) fn flush_audit(&self) {
        let (done_tx, done_rx) = std::sync::mpsc::sync_channel(1);
        let tx = self.audit.tx.as_ref().expect("the audit thread runs until drop");
        tx.send(AuditMessage::Flush(done_tx)).expect("the audit thread is alive");
        done_rx.recv().expect("the audit thread answers a flush");
    }
    /// Record how the file `blob_id` was indexed, where the moments of its
    /// frame captions came from (`None`: it has none), and the stages it was
    /// asked for but had no row to run on (`unserved`). Nothing is
    /// recorded for a file deleted while it was being indexed: the state goes
    /// with its inode, and an ack that arrives later must not bring a row
    /// back.
    pub fn record_rag_index_state(
        &self,
        blob_id: &str,
        status: &str,
        version: u64,
        frames: Option<FrameSource>,
        unserved: &[Stage],
    ) -> Result<(), BoxError> {
        let unserved = (!unserved.is_empty()).then(|| unserved.iter().map(|stage| stage.as_str()).collect::<Vec<_>>().join(","));
        let conn = self.writer();
        conn.execute(
            "INSERT INTO rag_index_state (blob_id, status, indexed_at, indexed_version, frames, unserved)
             SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE EXISTS (SELECT 1 FROM inodes WHERE uuid = ?1)
             ON CONFLICT(blob_id) DO UPDATE SET
                 status = excluded.status,
                 indexed_at = excluded.indexed_at,
                 indexed_version = excluded.indexed_version,
                 frames = excluded.frames,
                 unserved = excluded.unserved",
            params![blob_id, status, crate::common::util::unix_now_secs_i64(), version as i64, frames, unserved],
        )?;
        Ok(())
    }
    /// The queue gave up on the file: `failed` against the content version it
    /// has now. Only a failure is recorded without the version a worker read;
    /// what the index holds is not answered with after it. What it holds of the
    /// file's frames, and the stages it lacked, are left as they were.
    pub fn record_rag_index_failure(&self, blob_id: &str) -> Result<(), BoxError> {
        let conn = self.writer();
        conn.execute(
            "INSERT INTO rag_index_state (blob_id, status, indexed_at, indexed_version)
             SELECT ?1, 'failed', ?2, content_version FROM inodes WHERE uuid = ?1
             ON CONFLICT(blob_id) DO UPDATE SET
                 status = excluded.status,
                 indexed_at = excluded.indexed_at,
                 indexed_version = excluded.indexed_version",
            params![blob_id, crate::common::util::unix_now_secs_i64()],
        )?;
        Ok(())
    }

    /// Every file's: the index is made again (the embedding model changed), so
    /// no file counts as indexed and the reconcile finds them all. The index
    /// tasks that run now began against the index as it was: each runs once
    /// more, and its first end records nothing
    /// (metadata-architecture-fixes-2026-12-28.md M5).
    pub fn clear_all_rag_index_state(&self) -> Result<usize, BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let cleared = tx.execute("DELETE FROM rag_index_state", [])?;
        tx.execute(
            "UPDATE task_queue SET rerun = 1 WHERE task_type = ?1 AND status = 'running'",
            [crate::stores::task_kind::TaskKind::RagIndex.as_str()],
        )?;
        tx.commit()?;
        Ok(cleared)
    }

    /// Every file's index recorded `seconds` earlier than it was.
    #[cfg(test)]
    pub fn age_rag_index_state_for_tests(&self, seconds: i64) {
        self.writer().execute("UPDATE rag_index_state SET indexed_at = indexed_at - ?1", [seconds]).unwrap();
    }

    /// Forgets the index state of the files recorded as indexed before
    /// `before_secs` whose words are kept but whose uuid `held` (what the
    /// vector store holds) does not have: the store lost their vectors, and
    /// the reconcile finds them again. A file with no words may well have no
    /// vectors, so it is not judged. How many were forgotten.
    pub fn forget_unheld_rag_index_state(
        &self,
        held: &std::collections::BTreeSet<String>,
        before_secs: i64,
    ) -> Result<usize, BoxError> {
        const STEP: usize = 1000;
        let lost: Vec<String> = {
            let conn = self.reader();
            let mut statement = conn.prepare_cached(
                "SELECT r.blob_id FROM rag_index_state r
                  WHERE r.status IN ('ok', 'partial') AND r.indexed_at < ?1
                    AND EXISTS (SELECT 1 FROM rag_unit_texts t WHERE t.blob_id = r.blob_id)",
            )?;
            let recorded = statement.query_map([before_secs], |row| row.get::<_, String>(0))?;
            recorded.filter(|uuid| !matches!(uuid, Ok(uuid) if held.contains(uuid))).collect::<Result<_, _>>()?
        };
        let mut forgotten = 0;
        for step in lost.chunks(STEP) {
            // One indexed again since then is not forgotten.
            forgotten += self.writer().execute(
                "DELETE FROM rag_index_state
                  WHERE blob_id IN (SELECT value FROM json_each(?1)) AND indexed_at < ?2",
                params![serde_json::to_string(step)?, before_secs],
            )?;
        }
        Ok(forgotten)
    }

    /// The words of units of one file, for the lexical search
    /// (`rag_unit_texts`). With `replace_all` the file's earlier units go (an
    /// index made again has the units it has now); without it only the units
    /// with these indexes are replaced (a rename writes the unit that carries
    /// the name). An empty text is no row. `false`: the file has no inode (it
    /// was deleted while it was indexed), so there is nothing to keep.
    pub fn replace_rag_lexical(&self, blob_id: &str, units: &[RagLexicalUnit], replace_all: bool) -> Result<bool, BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let exists: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM inodes WHERE uuid = ?1)", [blob_id], |row| row.get(0))?;
        if !exists {
            return Ok(false);
        }
        if replace_all {
            tx.execute("DELETE FROM rag_unit_texts WHERE blob_id = ?1", [blob_id])?;
        }
        for unit in units {
            tx.execute("DELETE FROM rag_unit_texts WHERE blob_id = ?1 AND unit_index = ?2", params![blob_id, unit.unit_index])?;
            let document = crate::common::text_tokens::fts_document(&unit.text);
            if document.is_empty() {
                continue;
            }
            tx.execute(
                "INSERT INTO rag_unit_texts (blob_id, unit_index, unit_type, modality) VALUES (?1, ?2, ?3, ?4)",
                params![blob_id, unit.unit_index, unit.unit_type, unit.modality],
            )?;
            let id = tx.last_insert_rowid();
            tx.execute(
                "INSERT INTO rag_units_fts (rowid, grams, kanji) VALUES (?1, ?2, ?3)",
                params![id, document, crate::common::text_tokens::fts_kanji(&unit.text)],
            )?;
        }
        tx.commit()?;
        Ok(true)
    }

    /// The words of a file's units gone (the vectors were deleted).
    pub fn delete_rag_lexical(&self, blob_id: &str) -> Result<(), BoxError> {
        self.writer().execute("DELETE FROM rag_unit_texts WHERE blob_id = ?1", [blob_id])?;
        Ok(())
    }

    /// Every file's: the index is made again, its units are made again with it.
    /// A step at a time, the writer given back between them: each row takes
    /// its words out of the text index, seconds for a large library
    /// (project-review-fixes-2026-12-26.md). Only the rows there at the start,
    /// lowest id first: a row written meanwhile is of the new index, and gets
    /// an id above the highest, which goes last.
    pub fn clear_all_rag_lexical(&self) -> Result<(), BoxError> {
        const STEP: i64 = 1000;
        let Some(last) = self
            .reader()
            .query_row("SELECT MAX(id) FROM rag_unit_texts", [], |row| row.get::<_, Option<i64>>(0))?
        else {
            return Ok(());
        };
        loop {
            let cleared = self.writer().execute(
                "DELETE FROM rag_unit_texts WHERE id IN (
                     SELECT id FROM rag_unit_texts WHERE id <= ?1 ORDER BY id LIMIT ?2)",
                params![last, STEP],
            )?;
            if (cleared as i64) < STEP {
                return Ok(());
            }
        }
    }

    /// The ones of `uuids` no name leads to (`TreeStore::uuid_is_named` of
    /// each says no), at most `limit`, in one statement.
    pub fn nameless_uuids(&self, uuids: &[String], limit: usize) -> Result<Vec<String>, BoxError> {
        let asked = serde_json::to_string(uuids)?;
        let conn = self.reader();
        let mut statement = conn.prepare_cached(
            "SELECT asked.value FROM json_each(?1) AS asked
              WHERE NOT EXISTS (
                  SELECT 1 FROM inodes JOIN dir_entries ON dir_entries.child_ino = inodes.ino
                   WHERE inodes.uuid = asked.value)
              ORDER BY asked.key LIMIT ?2",
        )?;
        let nameless = statement
            .query_map(params![asked, limit as i64], |row| row.get(0))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(nameless)
    }

    /// The units whose words best match `query` (best first, at most `limit`),
    /// as `(blob_id, unit_index, unit_type)`: those of `modalities` when given,
    /// and of `only` files when given. A query with no words, or one the
    /// index cannot parse, matches nothing.
    pub fn search_rag_lexical(
        &self,
        query: &str,
        modalities: Option<&[&str]>,
        only: Option<&[String]>,
        limit: usize,
    ) -> Result<Vec<(String, i64, String)>, BoxError> {
        let Some(expression) = crate::common::text_tokens::fts_match_query_with_kanji(query, "grams", "kanji") else {
            return Ok(Vec::new());
        };
        let mut sql = String::from(
            "SELECT t.blob_id, t.unit_index, t.unit_type FROM rag_units_fts f JOIN rag_unit_texts t ON t.id = f.rowid
              WHERE rag_units_fts MATCH ?1",
        );
        let mut values: Vec<rusqlite::types::Value> = vec![expression.clone().into()];
        if let Some(modalities) = modalities.filter(|modalities| !modalities.is_empty()) {
            sql.push_str(&format!(" AND t.modality IN ({})", vec!["?"; modalities.len()].join(",")));
            values.extend(modalities.iter().map(|modality| rusqlite::types::Value::from(modality.to_string())));
        }
        if let Some(only) = only {
            if only.is_empty() {
                return Ok(Vec::new());
            }
            sql.push_str(&format!(" AND t.blob_id IN ({})", vec!["?"; only.len()].join(",")));
            values.extend(only.iter().map(|uuid| rusqlite::types::Value::from(uuid.clone())));
        }
        sql.push_str(" ORDER BY bm25(rag_units_fts), f.rowid LIMIT ?");
        values.push((limit.max(1) as i64).into());
        let conn = self.reader();
        let mut statement = conn.prepare(&sql)?;
        let rows = statement.query_map(params_from_iter(values.iter()), |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)));
        match rows.and_then(|rows| rows.collect::<Result<Vec<_>, _>>()) {
            Ok(rows) => Ok(rows),
            // A MATCH the index rejects is the query's fault, not the server's: the
            // search goes on with the vectors.
            Err(error) => {
                tracing::debug!(%error, %expression, "RAG lexical query rejected");
                Ok(Vec::new())
            }
        }
    }

    pub fn clear_rag_index_state(&self, blob_id: &str) -> Result<(), BoxError> {
        let conn = self.writer();
        conn.execute(
            "DELETE FROM rag_index_state WHERE blob_id = ?1",
            params![blob_id],
        )?;
        Ok(())
    }
    /// Whether the index's points for `inode`'s blob were made from the bytes
    /// it has now: the last run that wrote them (`ok` or `partial`) read this
    /// content version. Anything else (written since, a run that failed,
    /// nothing recorded) and the points may hold text the owner has since
    /// overwritten. The old points stay until a new run succeeds, which with
    /// AI processing off or a run that keeps failing is never, so search and
    /// the summary leave them out (security-review-fixes-2026-10-06.md SR-76).
    pub fn rag_index_is_current(&self, inode: &crate::common::inode::Inode) -> bool {
        let Ok(Some(state)) = self.get_rag_index_state(&inode.file_uuid) else {
            return false;
        };
        matches!(state.status.as_str(), "ok" | "partial") && state.indexed_version == inode.content_version
    }

    pub fn get_rag_index_state(
        &self,
        blob_id: &str,
    ) -> Result<Option<crate::common::metadata::RagIndexState>, BoxError> {
        let conn = self.reader();
        let row = conn
            .query_row(
                &format!(
                    "SELECT r.status, r.indexed_version, {FRAMES_SUPERSEDED}, r.unserved
                     FROM rag_index_state r WHERE r.blob_id = ?1"
                ),
                params![blob_id],
                |row| {
                    Ok(crate::common::metadata::RagIndexState {
                        status: row.get(0)?,
                        indexed_version: row.get::<_, i64>(1)?.max(0) as u64,
                        frames_superseded: row.get(2)?,
                        unserved: row
                            .get::<_, Option<String>>(3)?
                            .map(|names| names.split(',').map(str::to_string).collect())
                            .unwrap_or_default(),
                    })
                },
            )
            .optional()?;
        Ok(row)
    }
    /// The files after `after_ino` whose index is missing or stale, in the
    /// order of their inodes.
    pub fn list_rag_stale_inos(
        &self,
        after_ino: u64,
        modified_before_ns: i64,
        limit: usize,
        served: &[Stage],
    ) -> Result<Vec<u64>, BoxError> {
        let conn = self.reader();
        // kind 0 = FileKind::File (see kind_to_int). A row whose recorded
        // content version is still the file's is current, whether it succeeded or failed for
        // good; anything else needs the index task run again. So does a
        // 'partial' one once it has rested `PARTIAL_RETRY_AFTER_SECS`: a stage
        // of it failed, and the service may be back (PA-95). And so does a
        // video whose frame captions were spaced evenly, once the photo index
        // has its scenes (`FRAMES_SUPERSEDED`). And so does a file indexed
        // without a stage it was asked for, for want of a row, once a row
        // serves that stage (`served`; ai-feature-availability-2026-10-27.md).
        let now_served = served
            .iter()
            .map(|stage| format!(" OR instr(',' || r.unserved || ',', ',{},') > 0", stage.as_str()))
            .collect::<String>();
        let retry_partial_before = crate::common::util::unix_now_secs_i64() - PARTIAL_RETRY_AFTER_SECS;
        let mut stmt = conn.prepare_cached(&format!(
            "SELECT i.ino
               FROM inodes i
               LEFT JOIN rag_index_state r ON r.blob_id = i.uuid
              WHERE i.kind = 0
                AND i.ino > ?4
                AND i.mtime_ns < ?1
                AND (r.blob_id IS NULL
                     OR r.indexed_version <> i.content_version
                     OR (r.status = 'partial' AND r.indexed_at < ?3)
                     OR {FRAMES_SUPERSEDED}{now_served})
              ORDER BY i.ino
              LIMIT ?2"
        ))?;
        let rows = stmt.query_map(params![modified_before_ns, limit as i64, retry_partial_before, after_ino as i64], |row| Ok(row.get::<_, i64>(0)? as u64))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }
    pub fn get_system_param(&self, key: &str) -> Result<Option<String>, BoxError> {
        let conn = self.reader();
        Ok(conn
            .query_row(
                "SELECT value FROM system_kv WHERE key = ?",
                [key],
                |row| row.get(0),
            )
            .optional()?)
    }
    pub fn set_system_param(&self, key: String, value: String) -> Result<(), BoxError> {
        let conn = self.writer();
        conn.execute(
            "INSERT OR REPLACE INTO system_kv (key, value) VALUES (?1, ?2)",
            params![key, value],
        )?;
        Ok(())
    }
    /// Queued for the `audit-log` thread; returns at once.
    pub fn log_audit(&self, entry: crate::common::audit::AuditEntry) -> Result<(), BoxError> {
        self.audit.push(entry);
        Ok(())
    }
    /// The newest rows, for the tests.
    #[cfg(test)]
    pub fn get_audit_logs(
        &self,
        limit: usize,
        since_id: Option<i64>,
        uid: Option<u32>,
    ) -> Result<Vec<crate::common::audit::AuditEntry>, BoxError> {
        self.audit_logs_between(limit, since_id, None, uid)
    }
    /// The newest rows after `since_id` and before `before_id`: the log view
    /// reads backwards from a row it holds (feature-review-2026-12-24.md 12).
    pub fn audit_logs_between(
        &self,
        limit: usize,
        since_id: Option<i64>,
        before_id: Option<i64>,
        uid: Option<u32>,
    ) -> Result<Vec<crate::common::audit::AuditEntry>, BoxError> {
        let conn = self.reader();
        let mut conditions = Vec::new();
        let mut values: Vec<rusqlite::types::Value> = Vec::new();
        if let Some(sid) = since_id {
            values.push(sid.into());
            conditions.push(format!("id > ?{}", values.len()));
        }
        if let Some(before) = before_id {
            values.push(before.into());
            conditions.push(format!("id < ?{}", values.len()));
        }
        if let Some(uid) = uid {
            values.push(i64::from(uid).into());
            conditions.push(format!("authority_uid = ?{}", values.len()));
        }
        // A usize past i64 used to become -1, which SQLite reads as no limit.
        values.push(i64::try_from(limit).unwrap_or(i64::MAX).into());
        let filter = if conditions.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", conditions.join(" AND "))
        };
        let sql = format!(
            "SELECT id, timestamp, source, action, authority_uid, actor_uid, actor_gid, ino, full_path, status, detail
             FROM audit_logs {filter} ORDER BY id DESC LIMIT ?{}",
            values.len()
        );
        let map_row = |row: &rusqlite::Row<'_>| {
            let ts_secs: i64 = row.get(1)?;
            Ok(crate::common::audit::AuditEntry {
                id: Some(row.get(0)?),
                timestamp: UNIX_EPOCH + std::time::Duration::from_secs(ts_secs.max(0) as u64),
                source: row.get(2)?,
                action: row.get(3)?,
                authority_uid: row.get(4)?,
                actor_uid: row.get(5)?,
                actor_gid: row.get(6)?,
                ino: row.get::<_, Option<i64>>(7)?.map(|ino| ino as u64),
                full_path: row.get(8)?,
                status: row.get(9)?,
                detail: row.get(10)?,
            })
        };
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(values), map_row)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }
    pub fn create_share(&self, share: crate::common::metadata::Share) -> Result<(), BoxError> {
        let conn = self.writer();
        conn.execute(
            "INSERT INTO shares (token, inode_id, password_hash, expires_at, created_at, created_by,
                                 allow_write, allow_photo_mode, photo_album_id, chat_session_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                share.token,
                share.tree_root().map(|ino| ino as i64),
                share.password_hash,
                share.expires_at.map(|v| v as i64),
                share.created_at as i64,
                share.created_by,
                share.allow_write as i64,
                share.allow_photo_mode as i64,
                share.album(),
                share.chat_session(),
            ],
        )?;
        Ok(())
    }
    pub fn get_share(&self, token: &str) -> Result<Option<crate::common::metadata::Share>, BoxError> {
        let conn = self.reader();
        let mut stmt = conn.prepare_cached(&format!("{SHARE_SELECT} WHERE token = ?1"))?;
        Ok(stmt.query_row(params![token], map_share).optional()?)
    }
    pub fn delete_share(&self, token: &str) -> Result<(), BoxError> {
        let conn = self.writer();
        conn.execute("DELETE FROM shares WHERE token = ?1", params![token])?;
        Ok(())
    }
    pub fn list_shares_for_inode(
        &self,
        inode_id: u64,
    ) -> Result<Vec<crate::common::metadata::Share>, BoxError> {
        let conn = self.reader();
        let mut stmt = conn.prepare_cached(&format!(
            "{SHARE_SELECT} WHERE inode_id = ?1 ORDER BY created_at DESC"
        ))?;
        let rows = stmt.query_map(params![inode_id as i64], map_share)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }
    pub fn list_shares_for_photo_album(
        &self,
        album_id: i64,
    ) -> Result<Vec<crate::common::metadata::Share>, BoxError> {
        let conn = self.reader();
        let mut stmt = conn.prepare_cached(&format!(
            "{SHARE_SELECT} WHERE photo_album_id = ?1 ORDER BY created_at DESC"
        ))?;
        let rows = stmt.query_map(params![album_id], map_share)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }
    pub fn list_shares_for_chat_session(
        &self,
        session_id: &str,
    ) -> Result<Vec<crate::common::metadata::Share>, BoxError> {
        let conn = self.reader();
        let mut stmt = conn.prepare_cached(&format!(
            "{SHARE_SELECT} WHERE chat_session_id = ?1 ORDER BY created_at DESC"
        ))?;
        let rows = stmt.query_map(params![session_id], map_share)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }
    /// The shares of `uid`'s that still let somebody in.
    pub fn count_shares_created_by(&self, uid: u32) -> Result<usize, BoxError> {
        let conn = self.reader();
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM shares WHERE created_by = ?1 AND (expires_at IS NULL OR expires_at > unixepoch())",
            params![uid],
            |row| row.get(0),
        )?;
        Ok(count.max(0) as usize)
    }
    pub fn list_all_shares(&self) -> Result<Vec<crate::common::metadata::Share>, BoxError> {
        let conn = self.reader();
        let mut stmt =
            conn.prepare_cached(&format!("{SHARE_SELECT} ORDER BY created_at DESC"))?;
        let rows = stmt.query_map([], map_share)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }
    pub fn upsert_page(&self, page: crate::common::metadata::PublishedPage) -> Result<(), BoxError> {
        let conn = self.writer();
        conn.execute(
            "INSERT INTO published_pages (slug, inode_id, owner_uid, password_hash, expires_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(slug) DO UPDATE SET
                inode_id = excluded.inode_id, owner_uid = excluded.owner_uid,
                password_hash = excluded.password_hash, expires_at = excluded.expires_at",
            params![
                page.slug,
                page.inode_id as i64,
                page.owner_uid,
                page.password_hash,
                page.expires_at.map(|v| v as i64)
            ],
        )?;
        Ok(())
    }
    pub fn get_page(
        &self,
        slug: &str,
    ) -> Result<Option<crate::common::metadata::PublishedPage>, BoxError> {
        let conn = self.reader();
        let mut stmt = conn.prepare_cached(&format!("{PAGE_SELECT} WHERE slug = ?1"))?;
        Ok(stmt.query_row(params![slug], map_page).optional()?)
    }
    pub fn delete_page(&self, slug: &str) -> Result<(), BoxError> {
        let conn = self.writer();
        conn.execute("DELETE FROM published_pages WHERE slug = ?1", params![slug])?;
        Ok(())
    }
    pub fn list_pages(&self) -> Result<Vec<crate::common::metadata::PublishedPage>, BoxError> {
        let conn = self.reader();
        let mut stmt = conn.prepare_cached(&format!("{PAGE_SELECT} ORDER BY slug"))?;
        let rows = stmt.query_map([], map_page)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }
    pub fn delete_pages_for_inode(&self, inode_id: u64) -> Result<(), BoxError> {
        let conn = self.writer();
        conn.execute(
            "DELETE FROM published_pages WHERE inode_id = ?1",
            params![inode_id as i64],
        )?;
        Ok(())
    }

}

const SHARE_SELECT: &str = "SELECT token, inode_id, password_hash, expires_at, created_at, created_by, \
                            allow_write, allow_photo_mode, photo_album_id, chat_session_id FROM shares";
fn map_share(row: &rusqlite::Row<'_>) -> rusqlite::Result<crate::common::metadata::Share> {
    use crate::common::metadata::ShareTarget;
    // The table's CHECK holds a share to one of the three.
    let target = match (
        row.get::<_, Option<i64>>(1)?,
        row.get::<_, Option<i64>>(8)?,
        row.get::<_, Option<String>>(9)?,
    ) {
        (Some(ino), None, None) => ShareTarget::Tree(ino as u64),
        (None, Some(album_id), None) => ShareTarget::Album(album_id),
        (None, None, Some(session_id)) => ShareTarget::Chat(session_id),
        _ => {
            return Err(rusqlite::Error::FromSqlConversionFailure(
                1,
                rusqlite::types::Type::Null,
                "a share names one inode, one album or one conversation".into(),
            ))
        }
    };
    Ok(crate::common::metadata::Share {
        token: row.get(0)?,
        target,
        password_hash: row.get(2)?,
        expires_at: row.get::<_, Option<i64>>(3)?.map(|v| v as u64),
        created_at: row.get::<_, i64>(4)? as u64,
        created_by: row.get::<_, u32>(5)?,
        allow_write: row.get::<_, i64>(6)? != 0,
        allow_photo_mode: row.get::<_, i64>(7)? != 0,
    })
}
const PAGE_SELECT: &str =
    "SELECT slug, inode_id, (SELECT i.kind = 1 FROM inodes i WHERE i.ino = inode_id), owner_uid, password_hash, expires_at FROM published_pages";
fn map_page(row: &rusqlite::Row<'_>) -> rusqlite::Result<crate::common::metadata::PublishedPage> {
    Ok(crate::common::metadata::PublishedPage {
        slug: row.get(0)?,
        inode_id: row.get::<_, i64>(1)? as u64,
        is_dir: row.get::<_, i32>(2)? != 0,
        owner_uid: row.get::<_, i32>(3)? as u32,
        password_hash: row.get(4)?,
        expires_at: row.get::<_, Option<i64>>(5)?.map(|v| v as u64),
    })
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::inode::{Acl, FileKind, Inode};
    use crate::common::metadata::ROOT_INODE;
    use crate::storage::tree::TreeStore;
    use std::collections::HashMap;

    /// The tree's store and this one, on one database.
    fn stores() -> (TreeStore, SystemStore) {
        let db = Arc::new(Database::open_temp().unwrap());
        (TreeStore::new(db.clone()).unwrap(), SystemStore::new(db).unwrap())
    }

    fn file(id: u64, uuid: &str) -> Inode {
        let mut inode = crate::api::test_support::make_inode(id, ROOT_INODE, "f", FileKind::File, 1000);
        inode.file_uuid = uuid.to_string();
        inode.acl = Acl::default();
        inode.xattrs = HashMap::new();
        inode
    }

    /// PA-95: a file indexed with a failed stage is recorded as `partial`;
    /// the reconcile pass leaves it while it rests, then asks for it again.
    #[test]
    fn a_partial_index_is_retried_after_it_rests() {
        let (tree, system) = stores();
        let mut inode = file(10, "blob-10");
        inode.mtime = UNIX_EPOCH + std::time::Duration::from_secs(1);
        tree.create_linked_inode(Arc::new(inode), ROOT_INODE, "a.jpg").unwrap();
        let stale = |system: &SystemStore| {
            system.list_rag_stale_inos(0, i64::MAX, 10, &[]).unwrap()
        };

        system.record_rag_index_state("blob-10", "ok", 0, None, &[]).unwrap();
        assert!(stale(&system).is_empty(), "ok and current");
        system.record_rag_index_state("blob-10", "partial", 0, None, &[]).unwrap();
        assert!(stale(&system).is_empty(), "partial, but resting");
        system
            .writer()
            .execute(
                "UPDATE rag_index_state SET indexed_at = indexed_at - ?1 - 1 WHERE blob_id = 'blob-10'",
                params![PARTIAL_RETRY_AFTER_SECS],
            )
            .unwrap();
        assert_eq!(stale(&system), vec![10], "partial and rested");
    }

    /// architecture-review-video-frames-2026-10-18.md: a video indexed with
    /// captions of evenly spaced moments is stale once the photo index has
    /// its scenes, for the reconcile pass and for the worker alike; the run
    /// that describes the scenes, or one that makes no captions, ends it.
    #[test]
    fn captions_from_a_spacing_go_stale_when_the_scenes_come() {
        let (tree, system) = stores();
        let mut inode = file(10, "blob-10");
        inode.mtime = UNIX_EPOCH + std::time::Duration::from_secs(1);
        tree.create_linked_inode(Arc::new(inode), ROOT_INODE, "v.mp4").unwrap();
        let stale = |system: &SystemStore| {
            system.list_rag_stale_inos(0, i64::MAX, 10, &[]).unwrap()
        };
        let superseded = |system: &SystemStore| system.get_rag_index_state("blob-10").unwrap().unwrap().frames_superseded;

        system.record_rag_index_state("blob-10", "ok", 0, Some(FrameSource::Interval), &[]).unwrap();
        assert!(stale(&system).is_empty() && !superseded(&system), "no scenes yet");
        system
            .writer()
            .execute_batch(
                "INSERT INTO photo_assets (ino, extension, created_at, updated_at) VALUES (10, 'mp4', 0, 0);
                 INSERT INTO photo_asset_frames (ino, frame_ms, embedding) VALUES (10, 0, x'00000000');",
            )
            .unwrap();
        assert_eq!(stale(&system), vec![10]);
        assert!(superseded(&system));
        system.record_rag_index_state("blob-10", "ok", 0, Some(FrameSource::Scenes), &[]).unwrap();
        assert!(stale(&system).is_empty() && !superseded(&system), "described from the scenes");
        system.record_rag_index_state("blob-10", "ok", 0, Some(FrameSource::Interval), &[]).unwrap();
        system.record_rag_index_state("blob-10", "ok", 0, None, &[]).unwrap();
        assert!(stale(&system).is_empty(), "a run with no captions does not come back");
    }

    /// ai-feature-availability-2026-10-27.md: a file indexed without a stage
    /// it was asked for, for want of a row, is stale once a row serves that
    /// stage, and not while none does; the run that has the row ends it.
    #[test]
    fn a_stage_left_out_for_want_of_a_row_comes_back_with_the_row() {
        let (tree, system) = stores();
        let mut inode = file(10, "blob-10");
        inode.mtime = UNIX_EPOCH + std::time::Duration::from_secs(1);
        tree.create_linked_inode(Arc::new(inode), ROOT_INODE, "a.jpg").unwrap();
        let stale = |system: &SystemStore, served: &[Stage]| {
            system.list_rag_stale_inos(0, i64::MAX, 10, served).unwrap()
        };

        system.record_rag_index_state("blob-10", "ok", 0, None, &[Stage::Caption, Stage::Ocr]).unwrap();
        assert_eq!(system.get_rag_index_state("blob-10").unwrap().unwrap().unserved, ["caption", "ocr"]);
        assert!(stale(&system, &[]).is_empty(), "no row yet");
        assert!(stale(&system, &[Stage::Transcription]).is_empty(), "a row for another stage");
        assert_eq!(stale(&system, &[Stage::Ocr]), vec![10]);
        system.record_rag_index_state("blob-10", "ok", 0, None, &[Stage::Caption]).unwrap();
        assert!(stale(&system, &[Stage::Ocr]).is_empty(), "indexed with the OCR row");
        system.record_rag_index_state("blob-10", "ok", 0, None, &[]).unwrap();
        assert!(system.get_rag_index_state("blob-10").unwrap().unwrap().unserved.is_empty());
        assert!(stale(&system, &[Stage::Caption, Stage::Ocr]).is_empty());
    }

    /// The state of a file deleted while it was indexed is not recorded.
    #[test]
    fn no_index_state_is_recorded_for_a_file_that_is_gone() {
        let (_tree, system) = stores();
        system.record_rag_index_state("never-there", "ok", 1, None, &[]).unwrap();
        assert_eq!(system.get_rag_index_state("never-there").unwrap(), None);
    }

    #[test]
    fn photo_album_share_round_trips_without_appearing_as_an_inode_share() {
        let (_tree, system) = stores();
        let album = |id: i64| crate::common::metadata::Share {
            token: format!("album-{id}"),
            target: crate::common::metadata::ShareTarget::Album(id),
            password_hash: None,
            expires_at: None,
            created_at: 100,
            created_by: 1000,
            allow_write: false,
            allow_photo_mode: true,
        };
        assert!(system.create_share(album(42)).is_err(), "an album that is not there is not shared");
        let make = |id: Option<i64>| -> i64 {
            let conn = system.writer();
            conn.execute("INSERT INTO photo_albums (id, owner_uid, title, created_at, updated_at) VALUES (?1, 1000, 'a', 0, 0)", params![id]).unwrap();
            conn.last_insert_rowid()
        };
        make(Some(42));
        system
            .create_share(crate::common::metadata::Share {
                token: "album-share".to_string(),
                target: crate::common::metadata::ShareTarget::Album(42),
                password_hash: Some("hashed".to_string()),
                expires_at: Some(12345),
                created_at: 100,
                created_by: 1000,
                allow_write: false,
                allow_photo_mode: true,
            })
            .unwrap();
        let loaded = system.get_share("album-share").unwrap().unwrap();
        assert_eq!(loaded.album(), Some(42));
        assert!(loaded.allow_photo_mode);
        assert!(system.list_shares_for_inode(ROOT_INODE).unwrap().is_empty());
        assert_eq!(system.list_shares_for_photo_album(42).unwrap().len(), 1);
        // Its shares go with it, and its number is not used again.
        system.writer().execute("DELETE FROM photo_albums WHERE id = 42", []).unwrap();
        assert!(system.get_share("album-share").unwrap().is_none());
        assert_eq!(make(None), 43);
    }

    /// db-redesign-2026-12-28.md D8: an expired link stays in the lists for a
    /// while, counts toward no limit, and goes.
    #[test]
    fn expired_links_are_not_counted_and_go_in_the_end() {
        let (_tree, system) = stores();
        let now = crate::common::util::unix_now_secs();
        let share = |token: &str, expires_at| crate::common::metadata::Share {
            token: token.to_string(),
            target: crate::common::metadata::ShareTarget::Tree(ROOT_INODE),
            password_hash: None,
            expires_at,
            created_at: 0,
            created_by: 1000,
            allow_write: false,
            allow_photo_mode: false,
        };
        let long_ago = now - EXPIRED_LINK_KEPT_SECS as u64 - 10;
        for (token, expires_at) in [("open", None), ("later", Some(now + 100)), ("ended", Some(now - 10)), ("old", Some(long_ago))] {
            system.create_share(share(token, expires_at)).unwrap();
            system
                .upsert_page(crate::common::metadata::PublishedPage {
                    slug: token.to_string(),
                    inode_id: ROOT_INODE,
                    is_dir: true,
                    owner_uid: 1000,
                    password_hash: None,
                    expires_at,
                })
                .unwrap();
        }
        assert_eq!(system.count_shares_created_by(1000).unwrap(), 2);
        prune_aged_rows(&system.writer()).unwrap();
        for token in ["open", "later", "ended"] {
            assert!(system.get_share(token).unwrap().is_some(), "{token}");
            assert!(system.get_page(token).unwrap().unwrap().is_dir, "{token}");
        }
        assert!(system.get_share("old").unwrap().is_none());
        assert!(system.get_page("old").unwrap().is_none());
    }

    #[test]
    fn audit_log_retention_prunes_old_rows() {
        let (_tree, system) = stores();
        {
            let conn = system.writer();
            conn.execute(
                "INSERT INTO audit_logs (timestamp, source, action, authority_uid, full_path, status)
                 VALUES (?1, 'web', 'old', 0, '/', 0), (?2, 'web', 'new', 0, '/', 0)",
                params![crate::common::util::unix_now_secs_i64() - (DEFAULT_AUDIT_LOG_RETENTION_DAYS + 1) * 86_400, crate::common::util::unix_now_secs_i64()],
            )
            .unwrap();
            prune_audit_logs(&conn).unwrap();
        }
        let logs = system.get_audit_logs(10, None, None).unwrap();
        assert_eq!(logs.len(), 1);
        assert_eq!(logs[0].action, "new");
    }

    /// Logging an audit row never waits for the writer: the row is queued
    /// and the `audit-log` thread writes the queue once the writer is free
    /// (sqlite-writer-hold-leftovers-2026-10-13.md).
    #[test]
    fn audit_rows_are_written_off_the_caller() {
        let (_tree, system) = stores();
        let system = Arc::new(system);
        let entry = |i: usize| crate::common::audit::AuditEntry::by(1000, "web", "create", format!("f{i}"));
        let held = system.writer();
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        let logger = {
            let system = system.clone();
            std::thread::spawn(move || {
                for i in 0..1_000 {
                    system.log_audit(entry(i)).unwrap();
                }
                done_tx.send(()).unwrap();
            })
        };
        done_rx
            .recv_timeout(std::time::Duration::from_secs(10))
            .expect("log_audit returned while another caller held the writer");
        drop(held);
        logger.join().unwrap();
        system.flush_audit();
        assert_eq!(system.get_audit_logs(2_000, None, None).unwrap().len(), 1_000);
    }

    /// The uid filter and the limit are the query's: a caller limited to its
    /// own rows gets only those, newest first, and an oversized limit is not
    /// read as "no limit" (security-review-2026-10-06.md SR-13).
    #[test]
    fn audit_rows_are_filtered_and_limited_by_the_query() {
        let (_tree, system) = stores();
        {
            let conn = system.writer();
            for i in 0..10 {
                conn.execute(
                    "INSERT INTO audit_logs (timestamp, source, action, authority_uid, full_path, status)
                     VALUES (?1, 'mount', 'write', ?2, ?3, 0)",
                    params![crate::common::util::unix_now_secs_i64(), if i % 2 == 0 { 1000 } else { 2000 }, format!("f{i}")],
                )
                .unwrap();
            }
        }
        let mine = system.get_audit_logs(3, None, Some(2000)).unwrap();
        assert_eq!(mine.iter().map(|entry| entry.full_path.as_str()).collect::<Vec<_>>(), ["f9", "f7", "f5"]);
        let after = system.get_audit_logs(100, mine[1].id, Some(2000)).unwrap();
        assert_eq!(after.len(), 1);
        assert_eq!(after[0].full_path, "f9");
        assert_eq!(system.get_audit_logs(usize::MAX, None, None).unwrap().len(), 10);
        assert!(system.get_audit_logs(100, None, Some(3000)).unwrap().is_empty());
    }

    fn words(index: i64, unit_type: &str, modality: &str, text: &str) -> RagLexicalUnit {
        RagLexicalUnit { unit_index: index, unit_type: unit_type.to_string(), modality: modality.to_string(), text: text.to_string() }
    }

    fn found(system: &SystemStore, query: &str) -> Vec<(String, i64)> {
        system.search_rag_lexical(query, None, None, 20).unwrap().into_iter().map(|(blob, index, _)| (blob, index)).collect()
    }

    /// C2b: a unit's words are found by words, Japanese included (two characters at
    /// a time, and a single kanji by its own column); an index made again
    /// replaces the file's earlier units and a rename only the unit it names; the
    /// file's units go with it, and the words go with the units.
    #[test]
    fn the_words_of_the_units_are_found_replaced_and_gone_with_the_file() {
        let (tree, system) = stores();
        tree.create_linked_inode(Arc::new(file(10, "blob-10")), ROOT_INODE, "plan.txt").unwrap();
        tree.create_linked_inode(Arc::new(file(11, "blob-11")), ROOT_INODE, "photo.jpg").unwrap();
        let fts_rows = |system: &SystemStore| -> i64 { system.reader().query_row("SELECT COUNT(*) FROM rag_units_fts", [], |row| row.get(0)).unwrap() };

        assert!(system.replace_rag_lexical("blob-10", &[words(0, "metadata", "text", "plan.txt"), words(1, "text_chunk", "text", "merger with acme next quarter"), words(2, "text_chunk", "text", "犬の散歩の記録"), words(3, "text_chunk", "text", "")], true).unwrap());
        assert!(system.replace_rag_lexical("blob-11", &[words(0, "image_caption", "image", "a merger of two rivers seen from above")], true).unwrap());
        assert_eq!(fts_rows(&system), 4, "an empty text is no row");

        assert_eq!(found(&system, "merger").len(), 2);
        assert_eq!(found(&system, "散歩"), [("blob-10".to_string(), 2)], "Japanese is matched two characters at a time");
        assert_eq!(found(&system, "犬"), [("blob-10".to_string(), 2)], "a single kanji, by its column");
        assert!(found(&system, "zebra").is_empty() && found(&system, "").is_empty() && found(&system, "\"(").is_empty(), "no match, no words, a query the index rejects");

        // The photo search's units only, and a share's files only.
        assert_eq!(system.search_rag_lexical("merger", Some(&["image", "video"]), None, 20).unwrap().len(), 1);
        assert_eq!(system.search_rag_lexical("merger", None, Some(&["blob-10".to_string()]), 20).unwrap().len(), 1);
        assert!(system.search_rag_lexical("merger", None, Some(&[]), 20).unwrap().is_empty());
        assert_eq!(system.search_rag_lexical("merger", None, None, 1).unwrap().len(), 1, "at most the limit");

        // A rename writes the unit that names the file, and the others stay.
        system.replace_rag_lexical("blob-10", &[words(0, "metadata", "text", "budget.txt")], false).unwrap();
        assert_eq!(found(&system, "budget"), [("blob-10".to_string(), 0)]);
        assert!(found(&system, "plan").is_empty());
        assert_eq!(found(&system, "acme"), [("blob-10".to_string(), 1)]);

        // Made again: what the file had before is not kept.
        system.replace_rag_lexical("blob-10", &[words(0, "text_chunk", "text", "only this now")], true).unwrap();
        assert!(found(&system, "acme").is_empty() && found(&system, "散歩").is_empty());
        assert_eq!(found(&system, "only"), [("blob-10".to_string(), 0)]);

        // The vectors deleted: the words with them. The inode gone: the same, by the cascade.
        system.delete_rag_lexical("blob-10").unwrap();
        assert!(found(&system, "only").is_empty());
        tree.remove_inode(11).unwrap();
        assert_eq!(fts_rows(&system), 0, "the words went with the units, the units with the inode");
        // A file with no inode has nothing to keep.
        assert!(!system.replace_rag_lexical("blob-gone", &[words(0, "text_chunk", "text", "x y z")], true).unwrap());
    }

    /// Every unit goes, past the first step of the clearing, with its words
    /// (project-review-fixes-2026-12-26.md).
    #[test]
    fn clearing_the_words_takes_every_step() {
        let (tree, system) = stores();
        system.clear_all_rag_lexical().unwrap();
        tree.create_linked_inode(Arc::new(file(10, "blob-10")), ROOT_INODE, "long.txt").unwrap();
        let units: Vec<_> = (0..2100).map(|index| words(index, "text_chunk", "text", "acme")).collect();
        system.replace_rag_lexical("blob-10", &units, true).unwrap();
        system.clear_all_rag_lexical().unwrap();
        for table in ["rag_unit_texts", "rag_units_fts"] {
            let left: i64 = system.reader().query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| row.get(0)).unwrap();
            assert_eq!(left, 0, "{table}");
        }
    }

    /// Asked of many files at once, a file is nameless as
    /// `TreeStore::uuid_is_named` says it of one.
    #[test]
    fn the_nameless_ones_of_many_files_are_found_at_once() {
        let (tree, system) = stores();
        tree.create_linked_inode(Arc::new(file(10, "named")), ROOT_INODE, "a.txt").unwrap();
        // Unlinked while open: its inode is there, its name is not.
        tree.save_inode(Arc::new(file(11, "open"))).unwrap();
        let asked: Vec<String> = ["open", "named", "gone-1", "gone-2"].map(String::from).to_vec();
        assert_eq!(system.nameless_uuids(&asked, 10).unwrap(), ["open", "gone-1", "gone-2"]);
        for uuid in &asked {
            assert_eq!(system.nameless_uuids(std::slice::from_ref(uuid), 1).unwrap().is_empty(), tree.uuid_is_named(uuid), "{uuid}");
        }
        assert_eq!(system.nameless_uuids(&asked, 2).unwrap(), ["open", "gone-1"], "at most the limit");
        assert!(system.nameless_uuids(&[], 10).unwrap().is_empty());
    }
}
