//! The chat's files: what the user gives a turn, and what a turn's tools make,
//! kept for a while and named `chat:<id>`. The rows are in `metadata.db`
//! (`ai_chat_engine_files`, and a row of `ai_chat_engine_blobs` for each copy on
//! the disk; db-redesign-2026-12-28.md D9), the bytes in a directory of the
//! engine's.
//!
//! The store is small and temporary: a user has a room (`files_bytes`) and a file
//! a time (`files_ttl_seconds`), what has run out is swept, and past the whole
//! store's limit the user's own oldest files go. The conversation takes in what it
//! keeps (`chat_turn_files`).
//!
//! - **Whose.** A file is its user's ([`Holder`]), in the conversation it was kept
//!   for ([`Conversation`]). Nobody else reads, lists or removes it, and a file of
//!   another user is "not found" by the same query, in the same time, as an id that
//!   never was, so an id says nothing.
//! - **How much.** The user's room, the whole store's and the number of files are
//!   counted from the rows in the same transaction that records the file: two
//!   writes at once never pass any of them together. Nothing keeps a count beside
//!   the rows, so a conversation deleted with its files (the foreign key's cascade)
//!   leaves no count wrong. The bytes are written to the store's temporary directory
//!   first and taken in by a rename inside that transaction; when there is no room,
//!   the temporary file is removed and nothing was taken.
//! - **Coming in.** An upload takes its place among the ones coming in before
//!   anything of it is read (`begin`): how many at once, the bytes one user's hold in
//!   the temporary directory (no more than the user's room) and the bytes of all of
//!   them together are each bounded.
//! - **One copy.** The same content of one user is one copy, however many files hold
//!   it: an upload sent again, or a tool's file that is an upload's bytes, takes no
//!   more room. Never shared between users: a user cannot learn by the room, the
//!   store's limit or the time an upload takes that someone else has the same bytes.
//! - **Letting go.** A copy's row outlives the files that held it, however they went
//!   (removed here, or with their conversation), until the copy is off the disk
//!   (`let_go`): the row is what says there is a copy to remove.
//! - **Names.** The bytes are named by a hash, never by what the user called the
//!   file; the name is kept to show ([`clean_name`]). What a file is, is looked
//!   at in its bytes (`sniff`).
//! - **Ids.** `file_` and 128 random bits ([`new_id`]); a tool's file keeps the id
//!   the tool gave it (a UUID or one of these), which nobody else's can take.
//! - **Logs.** Nothing of a file's content or name is logged.

pub mod sniff;

use crate::ai_chat::turns::config::FilesConfig;
use crate::ai_chat::turns::db::{CopiesTurn, Db};
use crate::ai_chat::turns::error::Result;
use crate::ai_chat::turns::caller::Caller;
use crate::ai_chat::turns::wire::FileObject;
use crate::common::util::unix_now_secs_i64 as now_secs;
use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};
pub use sniff::Kind;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::io::AsyncWriteExt;

/// The longest name kept for a file, in characters.
pub const NAME_MAX_CHARS: usize = 200;
/// The most a list of a holder's files shows.
pub const LIST_MAX: usize = 200;
/// The longest id a file may be given (a tool's UUID, `file_` and 32 hex).
const ID_MAX_CHARS: usize = 64;
/// The conversation a file is kept for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Conversation {
    /// A chat session (its id): its files go with it.
    Session(String),
    /// A call that named no session, by a random name of its own. It is no bucket
    /// every such call shares: a file kept in one is found in that one alone.
    Call(String),
}

impl Conversation {
    /// The session `id`; a call of its own when none is named.
    pub fn named(id: &str) -> Self {
        match id.trim() {
            "" => Self::Call(crate::ai_chat::turns::util::random_hex(16)),
            _ => Self::Session(id.to_string()),
        }
    }

    /// The columns `session_id` and `call_id`: one of them is set.
    fn columns(&self) -> (Option<&str>, Option<&str>) {
        match self {
            Self::Session(id) => (Some(id), None),
            Self::Call(id) => (None, Some(id)),
        }
    }
}

/// Who holds a file, and the room and the time the policy gives it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Holder {
    /// The user.
    pub uid: u32,
    /// What the user may keep, in bytes (0: nothing).
    pub room: u64,
    /// How long a file is kept, in seconds.
    pub ttl_seconds: i64,
    /// The conversation the files kept for this holder now belong to.
    pub conversation: Conversation,
}

impl Holder {
    /// `caller` in `conversation`: the one place a holder is made of a caller. A
    /// request that names (`named`) another user is refused.
    pub fn of(caller: &Caller, named: Option<&str>, conversation: Conversation) -> std::result::Result<Self, crate::ai_chat::turns::caller::NotItsUser> {
        caller.end_user_for(named)?;
        Ok(Self {
            uid: caller.uid,
            room: caller.policy.user_files_bytes(),
            ttl_seconds: i64::try_from(caller.policy.files_ttl_seconds).unwrap_or(i64::MAX),
            conversation,
        })
    }
}

/// Where a file came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Origin {
    Upload,
    Output,
}

impl Origin {
    fn as_str(self) -> &'static str {
        match self {
            Origin::Upload => "upload",
            Origin::Output => "output",
        }
    }
}

/// A file as the store holds it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileRecord {
    pub id: String,
    /// Its place in the order the files were kept in.
    pub seq: i64,
    blob: String,
    pub sha256: String,
    pub bytes: u64,
    pub name: String,
    pub mime: String,
    pub kind: Kind,
    pub origin: Origin,
    /// Seconds.
    pub created_at: i64,
    pub expires_at: i64,
}

impl FileRecord {
    /// A record for a test's scripted line (`ai_chat::scripted_line`): no bytes of
    /// the store's behind it.
    #[cfg(test)]
    pub(crate) fn for_test(id: &str, name: &str, mime: &str, bytes: u64) -> Self {
        Self {
            id: id.to_string(),
            seq: 0,
            blob: String::new(),
            sha256: String::new(),
            bytes,
            name: name.to_string(),
            mime: mime.to_string(),
            kind: if mime.starts_with("image/") { Kind::Image } else { Kind::Document },
            origin: Origin::Upload,
            created_at: 0,
            expires_at: 0,
        }
    }

    /// What a caller is told of it: OpenAI's file object with the chat's fields.
    pub fn object(&self) -> FileObject {
        FileObject {
            id: self.id.clone(),
            object: "file".to_string(),
            bytes: self.bytes,
            created_at: self.created_at,
            expires_at: self.expires_at,
            filename: self.name.clone(),
            purpose: match self.origin {
                Origin::Upload => "input",
                Origin::Output => "output",
            }
            .to_string(),
            mime_type: self.mime.clone(),
            kind: self.kind.as_str().to_string(),
            sha256: self.sha256.clone(),
        }
    }

    /// The row the loop knows it by (`ai_harness::FileRow`).
    pub fn row(&self) -> ai_harness::FileRow {
        ai_harness::FileRow { id: self.id.clone(), name: self.name.clone(), mime: self.mime.clone(), kind: self.kind.row_kind().to_string(), size: self.bytes as i64 }
    }
}

/// Why a file was not taken, made or found.
#[derive(Debug)]
pub enum FileError {
    /// The holder has no room for files (`files_bytes` is 0).
    NotAllowed,
    /// No file of the holder's has the id (or it ran out).
    NotFound,
    /// The user's room, the count of files or the whole store has no room for it.
    Full,
    /// One file is larger than one file may be.
    TooLarge,
    /// The uploads coming in are at their limit (how many, the user's bytes, or the temporary room in all).
    Busy,
    /// The id is not one this caller may write: another holder's, or not an id.
    Taken,
    /// The conversation the file was for is not there: deleted while the turn ran.
    ConversationGone,
    /// The store could not be written or read.
    Failed(String),
}

impl FileError {
    /// The code of it, for a log or a tool that tells why its file was not kept.
    pub fn code(&self) -> &'static str {
        match self {
            FileError::NotAllowed => "files_not_allowed",
            FileError::NotFound => "file_not_found",
            FileError::Full => "files_full",
            FileError::TooLarge => "file_too_large",
            FileError::Busy => "uploads_busy",
            FileError::Taken => "file_id_taken",
            FileError::ConversationGone => "conversation_gone",
            FileError::Failed(_) => "internal",
        }
    }
}

impl From<crate::ai_chat::turns::error::Error> for FileError {
    fn from(error: crate::ai_chat::turns::error::Error) -> Self {
        FileError::Failed(error.to_string())
    }
}

impl From<std::io::Error> for FileError {
    fn from(error: std::io::Error) -> Self {
        FileError::Failed(error.to_string())
    }
}

/// The chat's files: the rows in `metadata.db` and the bytes in a
/// directory of the server's user's alone (0700, the files 0600).
#[derive(Clone)]
pub struct Files {
    db: Db,
    root: PathBuf,
    config: FilesConfig,
    intake: Arc<Intake>,
}

/// The uploads coming in and not yet kept: a user cannot make the temporary
/// directory grow by sending many at once, nor take the whole of it
/// (`FilesConfig::uploads_at_once`, `spool_mb`, and the user's own room). One is
/// counted from the moment its request is taken until it is kept or dropped
/// (`Hold`).
#[derive(Default)]
struct Intake {
    coming: parking_lot::Mutex<Coming>,
}

#[derive(Default)]
struct Coming {
    uploads: usize,
    /// The bytes they have written, in all and by user.
    bytes: u64,
    by_user: std::collections::HashMap<u32, u64>,
}

/// One upload's place in [`Intake`]: the bytes it has written, given back when
/// it goes.
pub struct Hold {
    intake: Arc<Intake>,
    uid: u32,
    /// What the user's uploads coming in may hold together: the user's room.
    user_room: u64,
    bytes: std::sync::atomic::AtomicU64,
}

impl Hold {
    /// `more` bytes written, if the user's uploads and the room in all have them.
    fn grow(&self, more: u64, room: u64) -> std::result::Result<(), FileError> {
        let mut coming = self.intake.coming.lock();
        let (all, users) = (coming.bytes.saturating_add(more), coming.by_user.get(&self.uid).copied().unwrap_or(0).saturating_add(more));
        if users > self.user_room || all > room {
            return Err(FileError::Busy);
        }
        coming.bytes = all;
        coming.by_user.insert(self.uid, users);
        self.bytes.fetch_add(more, std::sync::atomic::Ordering::SeqCst);
        Ok(())
    }
}

impl Drop for Hold {
    fn drop(&mut self) {
        let bytes = self.bytes.load(std::sync::atomic::Ordering::SeqCst);
        let mut coming = self.intake.coming.lock();
        coming.uploads -= 1;
        coming.bytes = coming.bytes.saturating_sub(bytes);
        if let Some(users) = coming.by_user.get_mut(&self.uid) {
            *users = users.saturating_sub(bytes);
            if *users == 0 {
                coming.by_user.remove(&self.uid);
            }
        }
    }
}

/// A file being received: written to the store's own temporary directory,
/// hashed on the way, and no larger than what may come. Whatever ends it short
/// removes the file. What a caller says its length is is not read: the bytes
/// are counted as they come, and the one past the limit ends it.
pub struct Spool {
    path: Option<PathBuf>,
    file: Option<tokio::fs::File>,
    hasher: Sha256,
    bytes: u64,
    head: Vec<u8>,
    max_file: u64,
    room: u64,
    hold: Option<Arc<Hold>>,
    spool_room: u64,
}

impl Spool {
    /// Take `chunk`; an error when it takes the file past one file's limit
    /// ([`FileError::TooLarge`]), past the user's room ([`FileError::Full`]) or
    /// past the room of the uploads coming in ([`FileError::Busy`]).
    pub async fn write(&mut self, chunk: &[u8]) -> std::result::Result<(), FileError> {
        self.bytes = self.bytes.saturating_add(chunk.len() as u64);
        if self.bytes > self.max_file {
            return Err(FileError::TooLarge);
        }
        if self.bytes > self.room {
            return Err(FileError::Full);
        }
        if let Some(hold) = self.hold.as_ref() {
            hold.grow(chunk.len() as u64, self.spool_room)?;
        }
        if self.head.len() < sniff::HEAD_BYTES {
            let take = (sniff::HEAD_BYTES - self.head.len()).min(chunk.len());
            self.head.extend_from_slice(&chunk[..take]);
        }
        self.hasher.update(chunk);
        let file = self.file.as_mut().ok_or_else(|| FileError::Failed("the spool is closed".to_string()))?;
        file.write_all(chunk).await?;
        Ok(())
    }

    pub async fn finish(mut self) -> std::result::Result<Spooled, FileError> {
        if let Some(mut file) = self.file.take() {
            file.flush().await?;
        }
        let digest = std::mem::take(&mut self.hasher).finalize();
        Ok(Spooled { path: self.path.take(), sha256: hex::encode(digest), bytes: self.bytes, head: std::mem::take(&mut self.head), _hold: self.hold.take() })
    }
}

impl Drop for Spool {
    fn drop(&mut self) {
        if let Some(path) = self.path.take() {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// A file received whole and not in the store yet. Removed when dropped,
/// unless the store took it in.
pub struct Spooled {
    path: Option<PathBuf>,
    sha256: String,
    bytes: u64,
    head: Vec<u8>,
    _hold: Option<Arc<Hold>>,
}

impl Spooled {
    fn path(&self) -> &Path {
        self.path.as_deref().expect("a spooled file that is not taken has its path")
    }

    /// What its bytes are (`name` says only which text a text is).
    fn sniffed(&self, name: &str) -> sniff::Sniffed {
        sniff::sniff(&self.head, self.bytes <= sniff::HEAD_BYTES as u64, name)
    }
}

impl Drop for Spooled {
    fn drop(&mut self) {
        if let Some(path) = self.path.take() {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// A name a caller or a tool gave, as a name to show: the last part of a path,
/// without control characters, the separators of lines and paragraphs, or the
/// marks that turn a text's direction (a name that reads `txt.exe` shown as
/// `exe.txt`), not too long; `file` when nothing is left. It never names where
/// the bytes are.
pub fn clean_name(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let turns = |ch: char| matches!(ch, '\u{061C}' | '\u{200E}' | '\u{200F}' | '\u{2028}'..='\u{202E}' | '\u{2066}'..='\u{2069}');
    let cleaned: String = last.chars().filter(|ch| !ch.is_control() && !turns(*ch)).take(NAME_MAX_CHARS).collect();
    let cleaned = cleaned.trim().to_string();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        "file".to_string()
    } else {
        cleaned
    }
}

/// A new file's id: `file_` and 128 random bits, which nobody guesses.
pub fn new_id() -> String {
    format!("file_{}", crate::ai_chat::turns::util::random_hex(16))
}

/// Whether a tool may name a file `id`: what a UUID and [`new_id`] are made of.
fn usable_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= ID_MAX_CHARS && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// The name the bytes of the user `uid`'s content `sha256` are kept under: of the
/// user and the content together, so the same content of two users is two copies,
/// and a name says neither whose nor what.
fn blob_of(uid: u32, sha256: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"ai-chat file\0");
    hasher.update(uid.to_string().as_bytes());
    hasher.update(b"\0");
    hasher.update(sha256.as_bytes());
    hex::encode(hasher.finalize())
}

/// The files (`f`) with what their copies hold (`b`), as [`record_of`] reads them.
const RECORDS: &str = "SELECT f.id, f.seq, f.blob, b.sha256, b.bytes, f.name, f.mime, f.kind, f.origin, f.created_at, f.expires_at \
     FROM ai_chat_engine_files f JOIN ai_chat_engine_blobs b ON b.blob = f.blob";

fn record_of(row: &rusqlite::Row<'_>) -> rusqlite::Result<FileRecord> {
    let kind: String = row.get(7)?;
    let origin: String = row.get(8)?;
    Ok(FileRecord {
        id: row.get(0)?,
        seq: row.get(1)?,
        blob: row.get(2)?,
        sha256: row.get(3)?,
        bytes: row.get::<_, i64>(4)?.max(0) as u64,
        name: row.get(5)?,
        mime: row.get(6)?,
        kind: Kind::parse(&kind).unwrap_or(Kind::Document),
        origin: if origin == "output" { Origin::Output } else { Origin::Upload },
        created_at: row.get(9)?,
        expires_at: row.get(10)?,
    })
}

/// What a file about to be kept is, besides its bytes.
struct Incoming {
    holder: Holder,
    name: String,
    kind: Kind,
    mime: String,
    origin: Origin,
    /// The id the row is to have: a tool's, which the model reads it by; none: a new one.
    id: Option<String>,
}

impl Files {
    /// The store in `config`'s directory, as the server starts: its directories
    /// made the server's user's alone, the temporary files of a run that was
    /// killed removed, the copies no file holds removed and the files whose copy
    /// is gone removed (a crash between the two). A directory that has something in it and is not a store
    /// (no `MARKER`: a directory of the operator's that `[files] dir` named by
    /// mistake) is not touched, and the start is refused.
    pub fn open(db: Db, config: FilesConfig) -> Result<Self> {
        let root = config.place();
        let marker = root.join(MARKER);
        let empty = match std::fs::read_dir(&root) {
            Ok(mut entries) => entries.next().is_none(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => true,
            Err(error) => return Err(error.into()),
        };
        let marked = std::fs::symlink_metadata(&marker).is_ok_and(|found| found.is_file());
        if !empty && !marked {
            return Err(crate::ai_chat::turns::error::Error::Invalid(format!(
                "{} is not the chat's file store (it has things in it and no {MARKER}): name an empty directory, or the store's own, in [files] dir",
                root.display()
            )));
        }
        for dir in [root.clone(), root.join("blobs"), root.join("tmp")] {
            crate::ai_chat::turns::db::make_private_dir(&dir)?;
        }
        if marked {
            crate::ai_chat::turns::db::hold_private(&marker, 0o600)?;
        }
        // Which store it is, for the rows to say whose copies they name.
        let mut id = if marked { std::fs::read_to_string(&marker)? } else { String::new() };
        if id.is_empty() {
            use std::io::Write;
            use std::os::unix::fs::OpenOptionsExt;
            id = crate::ai_chat::turns::util::random_hex(16);
            let mut file = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&marker)?;
            file.write_all(id.as_bytes())?;
            file.sync_all()?;
        }
        let store = Self { db, root, config, intake: Arc::default() };
        for entry in std::fs::read_dir(store.tmp_dir())? {
            let _ = std::fs::remove_file(entry?.path());
        }
        let (rows, copies) = store.reconcile(&id)?;
        if rows + copies > 0 {
            tracing::warn!(rows, copies, "files whose rows and copies did not match were removed");
        }
        Ok(store)
    }

    pub fn config(&self) -> &FilesConfig {
        &self.config
    }

    fn tmp_dir(&self) -> PathBuf {
        self.root.join("tmp")
    }

    fn blob_path(&self, blob: &str) -> PathBuf {
        self.root.join("blobs").join(&blob[..2.min(blob.len())]).join(blob)
    }

    /// The files whose copy is gone and the copies no file holds, removed: how many
    /// of each. The copies are not touched by another meanwhile ([`Db::copies_turn`]): an
    /// engine that this one replaces may still be keeping files here. A directory
    /// that cannot be read says nothing of what is in it, and ends the look with
    /// its error; and a file goes only when its copy is not there in the store its
    /// row was written for (`its_own`), not in an empty directory where that store
    /// is not mounted (metadata-architecture-fixes-2026-12-28.md M2).
    fn reconcile(&self, id: &str) -> Result<(usize, usize)> {
        let disk = self.db.copies_turn();
        let mut copies = self.let_go(&disk)?;
        let (mut missing, its_own) = self.db.read(|conn| {
            let known: std::collections::HashSet<String> =
                conn.prepare("SELECT blob FROM ai_chat_engine_blobs")?.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?;
            let written_for: Option<String> = conn.query_row("SELECT value FROM system_kv WHERE key = ?1", [STORE_ID_KEY], |row| row.get(0)).optional()?;
            Ok((known, written_for.as_deref() == Some(id)))
        })?;
        for shard in std::fs::read_dir(self.root.join("blobs"))? {
            let shard = shard?.path();
            crate::ai_chat::turns::db::hold_private(&shard, 0o700)?;
            for entry in std::fs::read_dir(&shard)? {
                let entry = entry?;
                if missing.remove(entry.file_name().to_string_lossy().as_ref()) {
                    crate::ai_chat::turns::db::hold_private(&entry.path(), 0o600)?;
                } else {
                    // Renamed into place by a write that was never committed.
                    let _ = std::fs::remove_file(entry.path());
                    copies += 1;
                }
            }
        }
        for blob in &missing {
            match std::fs::symlink_metadata(self.blob_path(blob)) {
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
                Ok(_) => return Err(std::io::Error::other("a copy of the chat's files was not listed and is there").into()),
            }
        }
        if !its_own && !missing.is_empty() {
            tracing::warn!(files = missing.len(), "the chat's file store is not the one its files were written to: they are kept until they run out");
            return Ok((0, copies));
        }
        let rows = self.db.with(|conn| {
            let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let mut rows = 0;
            for blob in &missing {
                rows += tx.execute("DELETE FROM ai_chat_engine_files WHERE blob = ?1", [blob])?;
                tx.execute("DELETE FROM ai_chat_engine_blobs WHERE blob = ?1", [blob])?;
            }
            tx.execute(
                "INSERT INTO system_kv (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![STORE_ID_KEY, id],
            )?;
            tx.commit()?;
            Ok(rows)
        })?;
        Ok((rows, copies))
    }

    /// A new temporary path in the store's own directory, for a file to be written
    /// to and taken in ([`Self::adopt`]): the same filesystem as the copies, so
    /// taking it in is a rename.
    pub fn temp_path(&self) -> std::result::Result<PathBuf, FileError> {
        crate::ai_chat::turns::db::make_private_dir(&self.tmp_dir())?;
        Ok(self.tmp_dir().join(crate::ai_chat::turns::util::random_hex(16)))
    }

    fn new_temp(&self) -> std::result::Result<(PathBuf, std::fs::File), FileError> {
        use std::os::unix::fs::OpenOptionsExt;
        let path = self.temp_path()?;
        let file = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&path)?;
        Ok((path, file))
    }

    // ------------------------------------------------------------ uploads

    /// An upload's place among the ones coming in, taken before anything of the
    /// request is read: refused at once when the policy gives the user no room for
    /// files, and when `uploads_at_once` are coming in already. Counted until it is
    /// kept or dropped.
    pub fn begin(&self, holder: &Holder) -> std::result::Result<Arc<Hold>, FileError> {
        if holder.room == 0 {
            return Err(FileError::NotAllowed);
        }
        let mut coming = self.intake.coming.lock();
        if coming.uploads >= self.config.uploads_at_once {
            return Err(FileError::Busy);
        }
        coming.uploads += 1;
        Ok(Arc::new(Hold { intake: self.intake.clone(), uid: holder.uid, user_room: holder.room, bytes: Default::default() }))
    }

    /// Start receiving the upload that holds `hold`, the holder's: it ends when it
    /// grows past the holder's whole room, one file's limit, or the room of the
    /// uploads coming in. What the holder keeps already is counted when the file
    /// is taken in ([`Self::commit_upload`]): the content may be one it holds.
    pub async fn receive(&self, holder: &Holder, hold: Arc<Hold>) -> std::result::Result<Spool, FileError> {
        let (path, file) = self.new_temp()?;
        Ok(Spool {
            path: Some(path),
            file: Some(tokio::fs::File::from_std(file)),
            hasher: Sha256::new(),
            bytes: 0,
            head: Vec::new(),
            max_file: self.config.max_file_bytes(),
            room: holder.room,
            hold: Some(hold),
            spool_room: self.config.spool_bytes(),
        })
    }

    /// Take a received upload in as the holder's: what it is, is read off its bytes.
    pub async fn commit_upload(&self, holder: &Holder, spooled: Spooled, name: &str) -> std::result::Result<FileRecord, FileError> {
        let name = clean_name(name);
        let sniffed = spooled.sniffed(&name);
        let incoming = Incoming { holder: holder.clone(), name, kind: sniffed.kind, mime: sniffed.mime.to_string(), origin: Origin::Upload, id: None };
        self.commit(spooled, incoming).await
    }

    // ------------------------------------------------------------ a tool's files

    /// Keep `bytes` as the holder's file `id` (a new id when none), made by a tool:
    /// `name`, `mime` and `kind` are what the tool says of it (the type held to one
    /// type, the name to a name). The file `id` of the same holder is written again;
    /// another holder's id is [`FileError::Taken`]. The room is taken in the same
    /// transaction that records it.
    pub async fn put(&self, holder: &Holder, id: Option<&str>, bytes: &[u8], name: &str, mime: &str, kind: Kind) -> std::result::Result<FileRecord, FileError> {
        if holder.room == 0 {
            return Err(FileError::NotAllowed);
        }
        if id.is_some_and(|id| !usable_id(id)) {
            return Err(FileError::Taken);
        }
        if bytes.len() as u64 > self.config.max_file_bytes() {
            return Err(FileError::TooLarge);
        }
        if bytes.len() as u64 > holder.room {
            return Err(FileError::Full);
        }
        let (path, file) = self.new_temp()?;
        // Removed with the spooled file when anything below fails.
        let spooled = Spooled { path: Some(path), sha256: hex::encode(Sha256::digest(bytes)), bytes: bytes.len() as u64, head: bytes[..bytes.len().min(sniff::HEAD_BYTES)].to_vec(), _hold: None };
        let mut file = tokio::fs::File::from_std(file);
        file.write_all(bytes).await?;
        file.flush().await?;
        drop(file);
        let incoming = Incoming { holder: holder.clone(), name: clean_name(name), kind, mime: sniff::clean_mime(mime), origin: Origin::Output, id: id.map(str::to_string) };
        self.commit(spooled, incoming).await
    }

    /// Take the file at `path` (from [`Self::temp_path`], which it is moved out of)
    /// in as the holder's file `id`, made by a tool: what [`Self::put`] does for
    /// bytes in hand, for a file a tool streamed in (a job's result).
    pub async fn adopt(&self, holder: &Holder, id: Option<&str>, path: PathBuf, name: &str, mime: &str, kind: Kind) -> std::result::Result<FileRecord, FileError> {
        let spooled = tokio::task::spawn_blocking(move || -> std::io::Result<Spooled> {
            use std::io::Read;
            let mut file = std::fs::File::open(&path)?;
            let (mut hasher, mut bytes, mut head) = (Sha256::new(), 0u64, Vec::new());
            let mut buffer = vec![0u8; 1 << 16];
            loop {
                let read = file.read(&mut buffer)?;
                if read == 0 {
                    break;
                }
                if head.len() < sniff::HEAD_BYTES {
                    head.extend_from_slice(&buffer[..(sniff::HEAD_BYTES - head.len()).min(read)]);
                }
                hasher.update(&buffer[..read]);
                bytes += read as u64;
            }
            Ok(Spooled { path: Some(path), sha256: hex::encode(hasher.finalize()), bytes, head, _hold: None })
        })
        .await
        .map_err(|error| FileError::Failed(error.to_string()))??;
        if holder.room == 0 {
            return Err(FileError::NotAllowed);
        }
        if id.is_some_and(|id| !usable_id(id)) {
            return Err(FileError::Taken);
        }
        if spooled.bytes > self.config.max_file_bytes() {
            return Err(FileError::TooLarge);
        }
        let incoming = Incoming { holder: holder.clone(), name: clean_name(name), kind, mime: sniff::clean_mime(mime), origin: Origin::Output, id: id.map(str::to_string) };
        self.commit(spooled, incoming).await
    }

    /// How many bytes one more file of the holder's may hold now: what is left
    /// of the user's room, and no more than one file's limit or the whole store
    /// (chat-http-request-files-2026-11-30.md). A file taken in is counted again
    /// then (`commit_in`).
    pub fn room_left(&self, holder: &Holder) -> u64 {
        let used = self.db.read(|conn| Ok(Used::now(conn, holder.uid)?)).map_or(u64::MAX, |used| used.user);
        holder.room.saturating_sub(used).min(self.config.max_file_bytes()).min(self.config.total_bytes())
    }

    /// What a tool says of its file `id` after its bytes (a name, a type, a
    /// kind), for the holder's file. Whether there was one.
    pub fn describe(&self, uid: u32, id: &str, name: &str, mime: &str, kind: Kind) -> bool {
        let (name, mime) = (clean_name(name), sniff::clean_mime(mime));
        self.db
            .with(|conn| Ok(conn.execute("UPDATE ai_chat_engine_files SET name = ?3, mime = ?4, kind = ?5 WHERE id = ?1 AND owner_uid = ?2", params![id, uid, name, mime, kind.as_str()])? > 0))
            .unwrap_or(false)
    }

    // ------------------------------------------------------------ taking in

    async fn commit(&self, spooled: Spooled, incoming: Incoming) -> std::result::Result<FileRecord, FileError> {
        let store = self.clone();
        self.db
            .run(move |db| {
                let disk = db.copies_turn();
                let kept = db.with(|conn| store.commit_in(&disk, conn, spooled, incoming))?;
                // The file is kept: a copy that could not be let go of is the sweep's.
                if kept.is_ok() {
                    if let Err(error) = store.let_go(&disk) {
                        tracing::warn!(%error, "copies no file of the chat's holds could not be removed");
                    }
                }
                Ok(kept)
            })
            .await?
    }

    /// The room taken and the file recorded, in one transaction: the user's room,
    /// the whole store's limit and the count of files are read and written with
    /// nothing in between. The copies no file holds any longer are let go of by the
    /// caller once it is committed, never before (a transaction that is given up
    /// keeps its rows and their copies).
    fn commit_in(&self, _disk: &CopiesTurn<'_>, conn: &mut Connection, mut spooled: Spooled, incoming: Incoming) -> Result<std::result::Result<FileRecord, FileError>> {
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let now = now_secs();
        let holder = &incoming.holder;
        let (session, call) = holder.conversation.columns();
        // Deleted while the turn ran (or never the user's): nothing is kept for it.
        if let Some(session) = session {
            let there: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM ai_chat_sessions WHERE id = ?1 AND owner_uid = ?2)", params![session, holder.uid], |row| row.get(0))?;
            if !there {
                return Ok(Err(FileError::ConversationGone));
            }
        }
        // What has run out frees its room first.
        remove_expired(&tx, now)?;
        if let Some(id) = &incoming.id {
            let held: Option<u32> = tx.query_row("SELECT owner_uid FROM ai_chat_engine_files WHERE id = ?1", [id], |row| row.get(0)).optional()?;
            match held {
                // The user's file written again: its old bytes count no more.
                Some(uid) if uid == holder.uid => {
                    tx.execute("DELETE FROM ai_chat_engine_files WHERE id = ?1", [id])?;
                }
                Some(_) => return Ok(Err(FileError::Taken)),
                None => {}
            }
        }
        let blob = blob_of(holder.uid, &spooled.sha256);
        // The user's own copy of the same content takes no more room.
        let shared = is_held(&tx, &blob)?;
        let adds = if shared { 0 } else { spooled.bytes };
        let used = Used::now(&tx, holder.uid)?;
        if used.user.saturating_add(adds) > holder.room {
            return Ok(Err(FileError::Full));
        }
        let count: i64 = tx.query_row("SELECT COUNT(*) FROM ai_chat_engine_files", [], |row| row.get(0))?;
        if count.max(0) as u64 >= self.config.max_files {
            return Ok(Err(FileError::Full));
        }
        let total = self.config.total_bytes();
        let mut all = used.all;
        while all.saturating_add(adds) > total {
            // The user's own oldest file goes, and no one else's: a user that fills the
            // store makes room in their own files, and cannot put another's out before
            // they run out. Not one that holds the copy this one shares: that would free
            // nothing.
            let oldest: Option<(i64, String, i64)> = tx
                .query_row(
                    "SELECT f.seq, f.blob, b.bytes FROM ai_chat_engine_files f JOIN ai_chat_engine_blobs b ON b.blob = f.blob \
                     WHERE f.owner_uid = ?1 AND f.blob <> ?2 ORDER BY f.seq LIMIT 1",
                    params![holder.uid, blob],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .optional()?;
            let Some((oldest, its_blob, bytes)) = oldest else {
                return Ok(Err(FileError::Full));
            };
            tx.execute("DELETE FROM ai_chat_engine_files WHERE seq = ?1", [oldest])?;
            if !is_held(&tx, &its_blob)? {
                all = all.saturating_sub(bytes.max(0) as u64);
            }
        }
        // A copy let go of and still on the disk is taken back by its row.
        tx.execute(
            "INSERT INTO ai_chat_engine_blobs (blob, owner_uid, sha256, bytes) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(blob) DO NOTHING",
            params![blob, holder.uid, spooled.sha256, spooled.bytes as i64],
        )?;
        let mut record = FileRecord {
            id: incoming.id.unwrap_or_else(new_id),
            seq: 0,
            blob,
            sha256: spooled.sha256.clone(),
            bytes: spooled.bytes,
            name: incoming.name,
            mime: incoming.mime,
            kind: incoming.kind,
            origin: incoming.origin,
            created_at: now,
            expires_at: now.saturating_add(holder.ttl_seconds),
        };
        tx.execute(
            "INSERT INTO ai_chat_engine_files (id, owner_uid, session_id, call_id, blob, name, mime, kind, origin, created_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![record.id, holder.uid, session, call, record.blob, record.name, record.mime, record.kind.as_str(), record.origin.as_str(), record.created_at, record.expires_at],
        )?;
        record.seq = tx.last_insert_rowid();
        // The rows are written: the copy goes in place last, so that nothing but the
        // commit can fail after it.
        // A copy the row says there is and the disk has lost is put back.
        let path = self.blob_path(&record.blob);
        if !shared || !path.exists() {
            if let Some(shard) = path.parent() {
                crate::ai_chat::turns::db::make_private_dir(shard)?;
            }
            std::fs::rename(spooled.path(), &path)?;
            spooled.path = None;
        }
        if let Err(error) = tx.commit() {
            if !shared {
                let _ = std::fs::remove_file(&path);
            }
            return Err(error.into());
        }
        Ok(Ok(record))
    }

    /// The copies no file holds, removed from the disk and then their rows: how
    /// many. Nothing takes one back meanwhile, which only a holder of `disk` does
    /// ([`Self::commit_in`]), so the writer is not held while the disk works
    /// (metadata-architecture-fixes-2026-12-28.md M8). One the disk would not
    /// remove keeps its row and is tried again.
    fn let_go(&self, _disk: &CopiesTurn<'_>) -> Result<usize> {
        let mut unheld: Vec<String> = self.db.read(|conn| {
            Ok(conn
                .prepare("SELECT blob FROM ai_chat_engine_blobs b WHERE NOT EXISTS (SELECT 1 FROM ai_chat_engine_files f WHERE f.blob = b.blob)")?
                .query_map([], |row| row.get(0))?
                .collect::<rusqlite::Result<_>>()?)
        })?;
        unheld.retain(|blob| match std::fs::remove_file(self.blob_path(blob)) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                tracing::warn!(%error, "a copy no file of the chat's holds could not be removed");
                false
            }
            _ => true,
        });
        if unheld.is_empty() {
            return Ok(0);
        }
        self.db.with(|conn| {
            let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let mut gone = 0;
            for blob in &unheld {
                gone += tx.execute("DELETE FROM ai_chat_engine_blobs WHERE blob = ?1", [blob])?;
            }
            tx.commit()?;
            Ok(gone)
        })
    }

    /// Remove what has run out, rows and copies. How many files went.
    pub async fn sweep(&self) -> usize {
        let store = self.clone();
        let swept = self
            .db
            .run(move |db| {
                let removed = db.with(|conn| Ok(remove_expired(conn, now_secs())?))?;
                store.let_go(&db.copies_turn())?;
                Ok(removed)
            })
            .await;
        swept.unwrap_or_else(|error| {
            tracing::warn!(%error, "the chat's files could not be swept");
            0
        })
    }

    /// The copies left on the disk by files that went without the store (with their
    /// conversation, whose rows the foreign key takes), removed. A copy another of
    /// the user's files holds stays. How many went.
    pub async fn sweep_orphans(&self) -> usize {
        let store = self.clone();
        let swept = self.db.run(move |db| store.let_go(&db.copies_turn())).await;
        swept.unwrap_or_else(|error| {
            tracing::warn!(%error, "the copies no file of the chat's holds could not be swept");
            0
        })
    }

    // ------------------------------------------------------------ reading

    /// The user's file `id` in any conversation: only a test reads so (the engine
    /// finds a file by its user and its conversation both: `get_in`).
    #[cfg(test)]
    pub fn get_now(&self, uid: u32, id: &str) -> Option<FileRecord> {
        self.db
            .with(|conn| Ok(conn.query_row(&format!("{RECORDS} WHERE f.id = ?1 AND f.owner_uid = ?2 AND f.expires_at > ?3"), params![id, uid, now_secs()], record_of).optional()?))
            .ok()
            .flatten()
    }

    /// The file `id` of this holder in this holder's conversation, if there is
    /// one and it has not run out: the one way a turn, a tool or the screen finds a
    /// file. Another user's, another conversation's, and an id that never was are
    /// the same query and the same answer (`None`): nothing says which of them it
    /// was.
    pub fn get_in(&self, holder: &Holder, id: &str) -> Option<FileRecord> {
        let (session, call) = holder.conversation.columns();
        self.db
            .read(|conn| {
                Ok(conn
                    .query_row(
                        &format!("{RECORDS} WHERE f.id = ?1 AND f.owner_uid = ?2 AND f.session_id IS ?3 AND f.call_id IS ?4 AND f.expires_at > ?5"),
                        params![id, holder.uid, session, call, now_secs()],
                        record_of,
                    )
                    .optional()?)
            })
            .ok()
            .flatten()
    }

    /// [`Self::get_in`] and its bytes, when they are no more than `max`.
    pub async fn read_in(&self, holder: &Holder, id: &str, max: u64) -> std::result::Result<(FileRecord, Vec<u8>), FileError> {
        let record = self.get_in(holder, id).ok_or(FileError::NotFound)?;
        if record.bytes > max {
            return Err(FileError::TooLarge);
        }
        match tokio::fs::read(self.path_of(&record)).await {
            Ok(bytes) => Ok((record, bytes)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Err(FileError::NotFound),
            Err(error) => Err(error.into()),
        }
    }

    /// The newest files of the holder's conversation, no more than `limit`: what a
    /// turn tells the model of the files before it, and what a tool says when it
    /// is given an id that is not found. Never another conversation's.
    pub fn newest_in(&self, holder: &Holder, limit: usize) -> Vec<FileRecord> {
        let (session, call) = holder.conversation.columns();
        self.db
            .read(|conn| {
                let mut stmt = conn.prepare(&format!(
                    "{RECORDS} WHERE f.owner_uid = ?1 AND f.session_id IS ?2 AND f.call_id IS ?3 AND f.expires_at > ?4 ORDER BY f.seq DESC LIMIT ?5"
                ))?;
                let rows = stmt.query_map(params![holder.uid, session, call, now_secs(), limit.min(LIST_MAX) as i64], record_of)?.collect::<rusqlite::Result<Vec<_>>>()?;
                Ok(rows)
            })
            .unwrap_or_default()
    }

    /// Whether no file has the id `id`, whoever's: what a tool may name a file it
    /// makes (`turns::ports::TurnFiles`). Not asked of the API, so it says nothing
    /// to a caller of another holder's ids.
    pub fn is_free(&self, id: &str) -> bool {
        self.db.read(|conn| Ok(!conn.query_row("SELECT EXISTS(SELECT 1 FROM ai_chat_engine_files WHERE id = ?1)", [id], |row| row.get::<_, bool>(0))?)).unwrap_or(false)
    }

    /// Where the bytes of `record` are, for a caller that reads them.
    pub fn path_of(&self, record: &FileRecord) -> PathBuf {
        self.blob_path(&record.blob)
    }

    /// The user's file `id` in any conversation, and its bytes (the tests').
    #[cfg(test)]
    pub fn read_now(&self, uid: u32, id: &str) -> Option<Vec<u8>> {
        std::fs::read(self.path_of(&self.get_now(uid, id)?)).ok()
    }

    /// What the copies the files hold take in all (the tests').
    #[cfg(test)]
    pub fn held(&self) -> u64 {
        self.db.read(|conn| Ok(Used::now(conn, 0)?.all)).unwrap()
    }

    /// The copies the store has a row for, held or not (the tests').
    #[cfg(test)]
    pub fn known_copies(&self) -> usize {
        self.db.read(|conn| Ok(conn.query_row("SELECT COUNT(*) FROM ai_chat_engine_blobs", [], |row| row.get::<_, i64>(0))?)).unwrap() as usize
    }

    /// The copies on disk (the tests').
    #[cfg(test)]
    pub fn copies(&self) -> usize {
        std::fs::read_dir(self.root.join("blobs")).map(|shards| shards.flatten().map(|shard| std::fs::read_dir(shard.path()).map(Iterator::count).unwrap_or(0)).sum()).unwrap_or(0)
    }

    /// Make a file's time run out now (what time does in a test).
    #[cfg(test)]
    pub fn age(&self, id: &str) {
        self.db.with(|conn| Ok(conn.execute("UPDATE ai_chat_engine_files SET expires_at = 1 WHERE id = ?1", [id])?)).unwrap();
    }
}

/// The files that ran out by `now`, their rows removed: how many. Their copies
/// are let go of after ([`Files::let_go`]).
fn remove_expired(conn: &Connection, now: i64) -> rusqlite::Result<usize> {
    conn.execute("DELETE FROM ai_chat_engine_files WHERE expires_at <= ?1", [now])
}

/// Whether a file holds the copy `blob`.
fn is_held(conn: &Connection, blob: &str) -> rusqlite::Result<bool> {
    conn.query_row("SELECT EXISTS(SELECT 1 FROM ai_chat_engine_files WHERE blob = ?1)", [blob], |row| row.get(0))
}

/// The bytes of the copies the files hold, each once however many hold it: of
/// everyone, and of one user. A copy no file holds is on its way off the disk and
/// counts no more.
struct Used {
    all: u64,
    user: u64,
}

impl Used {
    fn now(conn: &Connection, uid: u32) -> rusqlite::Result<Self> {
        conn.query_row(
            "SELECT COALESCE(SUM(b.bytes), 0), COALESCE(SUM(b.bytes) FILTER (WHERE b.owner_uid = ?1), 0) \
             FROM ai_chat_engine_blobs b WHERE EXISTS (SELECT 1 FROM ai_chat_engine_files f WHERE f.blob = b.blob)",
            [uid],
            |row| Ok(Self { all: row.get::<_, i64>(0)?.max(0) as u64, user: row.get::<_, i64>(1)?.max(0) as u64 }),
        )
    }
}

/// The file that says a directory is the chat's file store (`Files::open`).
pub const MARKER: &str = ".ai-chat-files";
/// The store the files' rows were written for (`system_kv`): what its `MARKER` says.
const STORE_ID_KEY: &str = "ai_chat_files_store";


#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai_chat::turns::db::test_dir;

    const ALICE: u32 = 2000;
    const BOB: u32 = 2001;

    fn holder(uid: u32, conversation: &str) -> Holder {
        Holder { uid, room: 1 << 20, ttl_seconds: 60, conversation: Conversation::named(conversation) }
    }

    /// A database with Alice's conversations `a` and `b` and Bob's `c`, and a store over it.
    fn store(change: impl FnOnce(&mut FilesConfig)) -> (Files, Db, FilesConfig, PathBuf) {
        let (dir, db) = (test_dir(), Db::open_in_memory());
        for (id, uid) in [("a", ALICE), ("b", ALICE), ("c", BOB)] {
            db.with(|conn| Ok(conn.execute("INSERT INTO ai_chat_sessions (id, owner_uid, created_at, updated_at) VALUES (?1, ?2, 1, 1)", params![id, uid])?)).unwrap();
        }
        let mut config = FilesConfig::in_dir(dir.join("files"));
        change(&mut config);
        (Files::open(db.clone(), config.clone()).unwrap(), db, config, dir)
    }

    async fn put(store: &Files, holder: &Holder, bytes: &[u8]) -> std::result::Result<FileRecord, FileError> {
        store.put(holder, None, bytes, "x.txt", "text/plain", Kind::Text).await
    }

    /// The conversation's row gone, and its files' by the cascade; nothing else is told.
    fn drop_session(db: &Db, id: &str) {
        db.with(|conn| Ok(conn.execute("DELETE FROM ai_chat_sessions WHERE id = ?1", [id])?)).unwrap();
    }

    /// Files that go with their conversation by the cascade count no more at once, and
    /// their copies are off the disk after the sweep; a copy her other conversation
    /// holds too stays until that goes as well.
    #[tokio::test]
    async fn copies_go_after_a_cascade_by_the_sweep() {
        let (store, db, _, dir) = store(|_| {});
        let (a, b) = (holder(ALICE, "a"), holder(ALICE, "b"));
        put(&store, &a, b"both").await.unwrap();
        let shared = put(&store, &b, b"both").await.unwrap();
        put(&store, &a, b"only a").await.unwrap();
        assert_eq!((store.held(), store.copies()), (10, 2), "the same content of one user once");

        drop_session(&db, "a");
        assert_eq!((store.held(), store.copies()), (4, 2), "not counted, and still on the disk");
        assert_eq!(store.room_left(&b), (1 << 20) - 4);
        assert_eq!(store.sweep_orphans().await, 1);
        assert_eq!((store.held(), store.copies(), store.known_copies()), (4, 1, 1));
        assert_eq!(store.read_now(ALICE, &shared.id).unwrap(), b"both");

        // The sweep of what ran out takes them too.
        drop_session(&db, "b");
        assert_eq!(store.sweep().await, 0, "no file ran out");
        assert_eq!((store.held(), store.copies(), store.known_copies()), (0, 0, 0));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// The same by the next start, and by the next file kept.
    #[tokio::test]
    async fn copies_go_after_a_cascade_by_the_start_and_by_the_next_write() {
        let (store, db, config, dir) = store(|_| {});
        put(&store, &holder(ALICE, "a"), b"one").await.unwrap();
        drop_session(&db, "a");
        let store = { drop(store); Files::open(db.clone(), config).unwrap() };
        assert_eq!((store.copies(), store.known_copies()), (0, 0));

        put(&store, &holder(ALICE, "b"), b"two").await.unwrap();
        drop_session(&db, "b");
        assert_eq!(store.copies(), 1);
        let bobs = put(&store, &holder(BOB, "c"), b"three").await.unwrap();
        assert_eq!((store.copies(), store.known_copies()), (1, 1));
        assert_eq!(store.read_now(BOB, &bobs.id).unwrap(), b"three");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// The same content kept again before the copy a cascade left was removed: the
    /// copy is the new file's, and the sweep leaves it.
    #[tokio::test]
    async fn a_copy_left_is_taken_back_by_the_same_content() {
        let (store, db, _, dir) = store(|_| {});
        put(&store, &holder(ALICE, "a"), b"same").await.unwrap();
        drop_session(&db, "a");
        let again = put(&store, &holder(ALICE, "b"), b"same").await.unwrap();
        assert_eq!(store.sweep_orphans().await, 0);
        assert_eq!((store.held(), store.copies(), store.read_now(ALICE, &again.id).unwrap()), (4, 1, b"same".to_vec()));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// A copy the disk would not remove keeps its row, and goes when it can.
    #[tokio::test]
    async fn a_copy_that_could_not_be_removed_is_tried_again() {
        let (store, db, _, dir) = store(|_| {});
        let record = put(&store, &holder(ALICE, "a"), b"stuck").await.unwrap();
        drop_session(&db, "a");
        // A directory in its place is what `remove_file` refuses, whoever runs the test.
        let path = store.path_of(&record);
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();
        assert_eq!((store.sweep_orphans().await, store.known_copies()), (0, 1));
        std::fs::remove_dir(&path).unwrap();
        std::fs::write(&path, b"stuck").unwrap();
        assert_eq!((store.sweep_orphans().await, store.known_copies(), store.copies()), (1, 0, 0));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// The start puts the rows and the copies in step: a copy without a row (a write
    /// never committed) goes, and so does a file whose copy is gone.
    #[tokio::test]
    async fn the_start_puts_rows_and_copies_in_step() {
        let (store, db, config, dir) = store(|_| {});
        let a = holder(ALICE, "a");
        let lost = put(&store, &a, b"lost").await.unwrap();
        let kept = put(&store, &a, b"kept").await.unwrap();
        std::fs::remove_file(store.path_of(&lost)).unwrap();
        let stray = store.blob_path(&"ab".repeat(32));
        crate::ai_chat::turns::db::make_private_dir(stray.parent().unwrap()).unwrap();
        std::fs::write(&stray, b"stray").unwrap();
        let store = Files::open(db, config).unwrap();
        assert!(store.get_now(ALICE, &lost.id).is_none() && !stray.exists());
        assert_eq!(store.read_now(ALICE, &kept.id).unwrap(), b"kept");
        assert_eq!((store.copies(), store.known_copies(), store.held()), (1, 1, 4));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// metadata-architecture-fixes-2026-12-28.md M2: a store that is not mounted
    /// (an empty directory in its place, at one start and at the next) takes no
    /// file's row, and the files are there again with the store.
    #[tokio::test]
    async fn a_store_that_is_away_loses_no_file() {
        let (store, db, config, dir) = store(|_| {});
        let kept = put(&store, &holder(ALICE, "a"), b"kept").await.unwrap();
        drop(store);
        let (place, away) = (config.place(), dir.join("away"));
        std::fs::rename(&place, &away).unwrap();
        for _ in 0..2 {
            let empty = Files::open(db.clone(), config.clone()).unwrap();
            assert!(empty.get_now(ALICE, &kept.id).is_some());
        }
        // The same content kept there meanwhile has its bytes.
        let empty = Files::open(db.clone(), config.clone()).unwrap();
        let again = put(&empty, &holder(ALICE, "b"), b"kept").await.unwrap();
        assert_eq!(empty.read_now(ALICE, &again.id).unwrap(), b"kept");
        std::fs::remove_dir_all(&place).unwrap();
        std::fs::rename(&away, &place).unwrap();
        let store = Files::open(db, config).unwrap();
        assert_eq!(store.read_now(ALICE, &kept.id).unwrap(), b"kept");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// M2: a directory that cannot be read is no directory without files.
    #[tokio::test]
    async fn a_directory_that_cannot_be_read_loses_no_file() {
        let (store, db, config, dir) = store(|_| {});
        let kept = put(&store, &holder(ALICE, "a"), b"kept").await.unwrap();
        let shard = store.path_of(&kept).parent().unwrap().to_path_buf();
        let aside = dir.join("aside");
        std::fs::rename(&shard, &aside).unwrap();
        // A file in the shard's place cannot be listed, whoever runs the test.
        std::fs::write(&shard, b"").unwrap();
        assert!(Files::open(db.clone(), config.clone()).is_err());
        std::fs::remove_file(&shard).unwrap();
        std::fs::rename(&aside, &shard).unwrap();
        let store = Files::open(db, config).unwrap();
        assert_eq!(store.read_now(ALICE, &kept.id).unwrap(), b"kept");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// The same content of two users is two copies, each counted in its user's room;
    /// neither finds, writes over or describes the other's file, and the database
    /// itself holds a file to its own user's copy.
    #[tokio::test]
    async fn users_share_no_copy_and_no_file() {
        let (store, db, _, dir) = store(|_| {});
        let (alice, bob) = (holder(ALICE, "a"), holder(BOB, "c"));
        let hers = put(&store, &alice, b"same").await.unwrap();
        let his = put(&store, &bob, b"same").await.unwrap();
        assert_ne!(store.path_of(&hers), store.path_of(&his));
        assert_eq!((store.copies(), store.room_left(&alice), store.room_left(&bob)), (2, (1 << 20) - 4, (1 << 20) - 4));
        assert!(store.get_in(&holder(BOB, "a"), &hers.id).is_none() && store.get_in(&bob, &hers.id).is_none());
        assert!(matches!(store.put(&bob, Some(&hers.id), b"over", "x", "text/plain", Kind::Text).await, Err(FileError::Taken)));
        assert!(!store.describe(BOB, &hers.id, "renamed", "text/plain", Kind::Text));
        let crossed = db.with(|conn| Ok(conn.execute("UPDATE ai_chat_engine_files SET blob = ?1 WHERE id = ?2", params![hers.blob, his.id])?));
        assert!(crossed.is_err(), "a file of his does not hold her copy");
        drop_session(&db, "c");
        store.sweep_orphans().await;
        assert_eq!(store.read_now(ALICE, &hers.id).unwrap(), b"same");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Nothing is kept for a conversation that is gone, or that is another user's,
    /// and nothing of the try is left on the disk.
    #[tokio::test]
    async fn nothing_is_kept_for_a_conversation_that_is_not_the_users() {
        let (store, db, _, dir) = store(|_| {});
        drop_session(&db, "a");
        for conversation in ["a", "c", "never-was"] {
            assert!(matches!(put(&store, &holder(ALICE, conversation), b"late").await, Err(FileError::ConversationGone)), "{conversation}");
        }
        assert_eq!((store.copies(), store.known_copies(), std::fs::read_dir(store.tmp_dir()).unwrap().count()), (0, 0, 0));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Calls that named no conversation do not find each other's files, though they are
    /// one user's.
    #[tokio::test]
    async fn calls_without_a_conversation_are_apart() {
        let (store, _, _, dir) = store(|_| {});
        let (one, two) = (holder(ALICE, ""), holder(ALICE, " "));
        let record = put(&store, &one, b"loose").await.unwrap();
        assert!(store.get_in(&one, &record.id).is_some() && store.newest_in(&one, 10).len() == 1);
        assert!(store.get_in(&two, &record.id).is_none() && store.newest_in(&two, 10).is_empty());
        assert!(store.get_in(&holder(ALICE, "a"), &record.id).is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Files kept in one second are in the order they were kept, whatever their ids:
    /// the newest first when listed, and the oldest first to go when the store is full.
    /// Another user's never go for them.
    #[tokio::test]
    async fn files_of_one_second_keep_their_order() {
        let (store, _, _, dir) = store(|config| config.total_mb = 1);
        let (alice, bob) = (Holder { room: 4 << 20, ..holder(ALICE, "a") }, holder(BOB, "c"));
        let part = |at: u8| vec![at; 300 << 10];
        store.put(&bob, Some("bobs"), &part(9), "x", "text/plain", Kind::Text).await.unwrap();
        for (at, id) in ["z", "y"].into_iter().enumerate() {
            store.put(&alice, Some(id), &part(at as u8), "x", "text/plain", Kind::Text).await.unwrap();
        }
        let names = || store.newest_in(&alice, 10).into_iter().map(|record| record.id).collect::<Vec<_>>();
        assert_eq!(names(), ["y", "z"]);
        store.put(&alice, Some("x"), &part(3), "x", "text/plain", Kind::Text).await.unwrap();
        assert_eq!(names(), ["x", "y"], "1 MiB holds three of 300 KiB: her oldest went");
        assert!(store.get_now(BOB, "bobs").is_some());
        assert_eq!(store.copies(), 3);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// The user's room is each user's own, and the count of files is of all of them.
    #[tokio::test]
    async fn the_limits_are_the_users_and_the_stores() {
        let (store, _, _, dir) = store(|config| config.max_files = 3);
        let (alice, bob) = (Holder { room: 10, ..holder(ALICE, "a") }, Holder { room: 10, ..holder(BOB, "c") });
        put(&store, &alice, b"12345678").await.unwrap();
        assert!(matches!(put(&store, &alice, b"abc").await, Err(FileError::Full)), "past her room");
        put(&store, &alice, b"12345678").await.unwrap();
        put(&store, &bob, b"12345678").await.unwrap();
        assert!(matches!(put(&store, &bob, b"a").await, Err(FileError::Full)), "past the count of all files");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// The uploads coming in are bounded in number (of all users), by a user's room,
    /// and by the temporary room in all; what one held is given back when it goes.
    #[tokio::test]
    async fn uploads_coming_in_are_bounded() {
        let (store, _, _, dir) = store(|config| (config.uploads_at_once, config.spool_mb) = (2, Some(1)));
        let (alice, bob) = (Holder { room: 10, ..holder(ALICE, "a") }, holder(BOB, "c"));
        let (one, two) = (store.begin(&alice).unwrap(), store.begin(&alice).unwrap());
        assert!(matches!(store.begin(&bob), Err(FileError::Busy)), "two at once in all");
        one.grow(8, 1 << 20).unwrap();
        assert!(matches!(two.grow(8, 1 << 20), Err(FileError::Busy)), "her uploads together are within her room");
        drop(one);
        two.grow(8, 1 << 20).unwrap();
        let his = store.begin(&bob).unwrap();
        assert!(matches!(his.grow(1 << 20, 1 << 20), Err(FileError::Busy)), "the room in all");
        his.grow(100, 1 << 20).unwrap();
        drop((two, his));
        let coming = store.intake.coming.lock();
        assert_eq!((coming.uploads, coming.bytes, coming.by_user.len()), (0, 0, 0));
        drop(coming);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// A file is there for the seconds it was given and not one more, and is told in
    /// seconds.
    #[tokio::test]
    async fn a_file_runs_out_at_its_time() {
        let (store, db, _, dir) = store(|_| {});
        let a = holder(ALICE, "a");
        let record = put(&store, &a, b"brief").await.unwrap();
        let told = record.object();
        assert!((now_secs() - told.created_at).abs() <= 5);
        assert_eq!(told.expires_at - told.created_at, 60);
        let expire_in = |seconds: i64| db.with(|conn| Ok(conn.execute("UPDATE ai_chat_engine_files SET expires_at = ?1", [now_secs() + seconds])?)).unwrap();
        expire_in(30);
        assert!(store.sweep().await == 0 && store.get_in(&a, &record.id).is_some());
        expire_in(0);
        assert!(store.get_in(&a, &record.id).is_none(), "not read though not swept yet");
        assert_eq!((store.sweep().await, store.copies(), store.held()), (1, 0, 0));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
