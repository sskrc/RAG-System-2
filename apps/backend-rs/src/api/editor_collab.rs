use crate::api::error::AppError;
use crate::api::ApiState;
use crate::common::util::is_text_content;
use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Path, Query, State,
    },
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    Json,
};
use base64::Engine;
use futures::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::sync::{broadcast, Mutex, RwLock, Semaphore};
use yrs::{
    updates::decoder::Decode, updates::encoder::Encode, work_limit::WorkLimit, Doc, GetString, ReadTxn,
    StateVector, Text, Transact, Update, WriteTxn,
};

mod text_merge;

const COLLAB_TEXT_NAME: &str = "monaco";
const ACTIVE_AWARENESS_TTL_MS: u64 = 30_000;
/// How long an empty session is kept alive so that page reloads, view-mode
/// switches and short disconnects can rejoin without losing unsaved state.
const SESSION_GRACE: Duration = Duration::from_secs(120);
/// How long a session is kept that nobody has joined: made for an upgrade
/// whose client then went away (or never came; a request is enough to make
/// one, SD-11). A client that is coming joins within moments.
const UNJOINED_GRACE: Duration = Duration::from_secs(15);
/// The most sessions there are at once, and one user may have opened (SD-11).
/// A session is kept [`SESSION_GRACE`] after its last client leaves.
const MAX_SESSIONS: usize = 256;
const MAX_SESSIONS_PER_USER: usize = 32;
/// Events a session keeps for a receiver that has not read them yet; one
/// that falls further behind gets a snapshot instead. Each can be a 16 MiB
/// update, so this is also what one stalled receiver can hold in memory
/// (security-review-fixes-2026-10-10.md SD-7).
const BROADCAST_CAPACITY: usize = 128;
/// What integrating the updates of one message (or one save) may cost
/// (security-review-2026-10-12.md SE-64). The bytes were limited, but the work
/// of integrating them was not: yrs scans every sibling inserted at the same
/// place, so an update of 80 KB took thirty seconds, with the session locked
/// and a worker of the runtime that serves everything else held. The blocks
/// one call may decode and the siblings its scans may step over are limited in
/// yrs itself ([`yrs::work_limit`]). The blocks: a client's whole state (what
/// a save sends) has a block for each separate place it edited, 3 for each
/// occurrence of a replace-all (measured in
/// `a_long_sessions_whole_state_is_far_under_the_block_limit`), so this holds
/// some 66,000 separate edits of one session, and a decoded block takes about
/// 0.45 KB: 90 MB for a call at the limit, and [`MAX_INTEGRATIONS_AT_ONCE`]
/// of them at once. A save the limit refuses is made by the editor's own
/// request instead (`handleSave`).
const MAX_UPDATE_BLOCKS: u64 = 200_000;
const MAX_SCAN_STEPS: u64 = 1_000_000;
/// How many updates are integrated at once, in all sessions: each takes a
/// thread of its own and up to [`MAX_SCAN_STEPS`] of work, and a user may
/// have 32 sessions.
const MAX_INTEGRATIONS_AT_ONCE: usize = 4;
static INTEGRATION_SLOTS: Semaphore = Semaphore::const_new(MAX_INTEGRATIONS_AT_ONCE);
/// How many times, and how far apart, an idle session's cleanup asks again
/// when the session is busy at the moment it looks.
const IDLE_CLEANUP_TRIES: usize = 30;
const IDLE_CLEANUP_RETRY: Duration = Duration::from_secs(1);
/// How long one message to a client may take to send. A client that does not
/// read stops its connection's loop at the send, with the session's events
/// piling up behind it (SD-7); past this it is cut.
const SEND_TIMEOUT: Duration = Duration::from_secs(20);
/// How often a connection asks again whether its user may still write the
/// file, besides the ACL / attribute / delete events (SR-52): an admin grant
/// that runs out or an event lost to lag sends nothing.
const ACCESS_RECHECK_INTERVAL: Duration = Duration::from_secs(60);

#[derive(Debug, Clone)]
pub enum CollabBroadcastEvent {
    DocUpdate {
        client_id: String,
        updates: Vec<String>,
    },
    AwarenessUpdate {
        client_id: String,
        update: String,
    },
    /// The on-disk content changed (either through a save or an external
    /// write). Clients use this to refresh their dirty indicator.
    Saved {
        content: String,
    },
    /// Something the participants should be told, by code (the client has
    /// the wording). `external_conflict`: an external write changed lines
    /// someone had unsaved edits on, and the file's version was taken (PA-79).
    Notice {
        code: &'static str,
    },
    /// The file's ACL, mode, owner or existence changed: every connection
    /// asks again whether its user may still write it (SR-52). Not sent to
    /// the clients.
    AccessChanged,
}

/// Who a connection is, as the server knows it: the session's uid and the
/// name it is shown under. Peers see this name, not one the client chose
/// (security-review-fixes-2026-10-06.md SR-56).
#[derive(Debug, Clone)]
struct CollabIdentity {
    uid: u32,
    name: String,
}

impl CollabIdentity {
    /// The account name, as `/user/info` gives it to the client.
    fn of(uid: u32) -> Self {
        let name = users::get_user_by_uid(uid)
            .map(|user| user.name().to_string_lossy().into_owned())
            .unwrap_or_else(|| format!("UID {uid}"));
        Self { uid, name }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct CollabSnapshot {
    /// Which server session this is. A new one (after a restart, or after
    /// every client stayed away past the grace) holds a document rebuilt
    /// from the file, made of different Yjs items than the one a returning
    /// client grew from: merging the two would double the text, so the
    /// client needs to know the lineage changed.
    pub session_id: String,
    /// Full document state encoded as a single Yjs update (v1 encoding).
    pub update: String,
    /// State vector of the server document, so reconnecting clients can send
    /// back a minimal diff of anything the server is missing.
    pub state_vector: String,
    pub awareness: Vec<String>,
    pub dirty: bool,
}

#[derive(Debug, Deserialize)]
pub struct CollabStreamQuery {
    pub client_id: String,
}

#[derive(Debug, Deserialize)]
pub struct CollabSaveRequest {
    pub client_id: String,
    /// Fallback for files without an active collaborative session.
    pub content: Option<String>,
    /// The saving client's whole document state (a Yjs v1 update) and the
    /// session it grew in. Merged before the write, so edits the socket has
    /// not delivered - queued while it was down, or still in flight behind
    /// this request - are saved too (PA-217).
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub update: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum CollabClientWsMessage {
    DocUpdate {
        updates: Vec<String>,
    },
    AwarenessUpdate {
        update: String,
    },
    /// Explicit resync request; the server replies with a fresh snapshot.
    Sync,
}

#[derive(Debug, Clone)]
struct StoredAwareness {
    update: String,
    last_seen_ms: u64,
}

/// A file's text the way Monaco's buffer holds it, and what that took away
/// (PA-186).
///
/// y-monaco maps Monaco offsets onto the Y.Text one to one. Monaco strips a
/// leading BOM and, when a file mixes line endings, rewrites all of them to the
/// majority one. A Y.Text holding the raw file then differs from the model by
/// one character per BOM and per odd line ending, and every edit lands that far
/// off in the saved document while the screen shows it in the right place.
/// Doing the same here, before the text becomes the Y.Doc, makes the two equal.
///
/// The rule is Monaco's (`PieceTreeTextBufferFactory._getEOL` / `create`):
/// more than half of the breaks CR-based → CRLF, otherwise LF, a lone CR
/// counting as a break. `editorTextNormalization.json` holds the cases, and a
/// test on each side (here and against Monaco itself) reads it.
#[derive(Debug, Clone, PartialEq)]
struct EditorText {
    text: String,
    /// The file had a UTF-8 BOM; it goes back in front on save.
    bom: bool,
}

impl EditorText {
    fn from_file(raw: &str) -> Self {
        let (body, bom) = match raw.strip_prefix('\u{feff}') {
            Some(rest) => (rest, true),
            None => (raw, false),
        };
        Self {
            text: normalize_line_endings(body),
            bom,
        }
    }

    /// What goes back to disk.
    fn file_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.text.len() + 3);
        if self.bom {
            out.extend_from_slice("\u{feff}".as_bytes());
        }
        out.extend_from_slice(self.text.as_bytes());
        out
    }
}

/// The collaborative text of a file's bytes, or why it cannot have one.
///
/// UTF-8 only (PA-34). A Shift_JIS file decoded lossily turns every non-ASCII
/// character into U+FFFD in the session, and the first save writes that back
/// for good. The editor already opens such a file read-only (previewText.ts
/// `notUtf8`); refusing here covers any other client of the socket.
fn editor_text_from_bytes(bytes: &[u8]) -> Result<EditorText, String> {
    if !is_text_content(bytes) {
        return Err("Collaboration is only available for text files".to_string());
    }
    let text = std::str::from_utf8(bytes)
        .map_err(|_| "Collaboration is only available for UTF-8 text".to_string())?;
    Ok(EditorText::from_file(text))
}

/// Every line break as the majority kind, the way Monaco builds its buffer.
fn normalize_line_endings(text: &str) -> String {
    let bytes = text.as_bytes();
    let (mut cr, mut lf, mut crlf) = (0usize, 0usize, 0usize);
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\r' if bytes.get(i + 1) == Some(&b'\n') => {
                crlf += 1;
                i += 1;
            }
            b'\r' => cr += 1,
            b'\n' => lf += 1,
            _ => {}
        }
        i += 1;
    }
    let total = cr + lf + crlf;
    let use_crlf = (cr + crlf) * 2 > total;
    let already_uniform = if use_crlf { cr == 0 && lf == 0 } else { cr == 0 && crlf == 0 };
    if total == 0 || already_uniform {
        return text.to_string();
    }
    let eol = if use_crlf { "\r\n" } else { "\n" };
    let mut out = String::with_capacity(text.len() + if use_crlf { lf + cr } else { 0 });
    let mut rest = text;
    while let Some(pos) = rest.find(['\r', '\n']) {
        out.push_str(&rest[..pos]);
        out.push_str(eol);
        let skip = if rest[pos..].starts_with("\r\n") { 2 } else { 1 };
        rest = &rest[pos + skip..];
    }
    out.push_str(rest);
    out
}

#[derive(Debug)]
struct CollabSessionInner {
    doc: Doc,
    /// Content that matches what is currently stored on disk, normalized
    /// (see [`EditorText`]).
    saved_text: String,
    /// Whether the file on disk starts with a BOM.
    bom: bool,
    awareness_updates: HashMap<String, StoredAwareness>,
    active_clients: HashMap<String, usize>,
    /// The uid each connected client id belongs to, for as long as it has a
    /// connection. The client picks its id, and peers learn it from every
    /// update relayed to them: another user connecting under it shared its
    /// count and awareness, and disconnecting cleared the first user's
    /// cursor and presence (security-review-fixes-2026-10-06.md SR-89).
    client_owners: HashMap<String, u32>,
    /// Everyone whose text is in the document: who sent edits, and who wrote
    /// a change made outside that was merged in. Kept for the session's
    /// life, as their text stays in it (SR-12, [`Self::author`]).
    contributors: std::collections::HashSet<u32>,
    /// Bumped on every connect/disconnect; used to invalidate scheduled
    /// grace-period cleanups when a client reconnects in time.
    generation: u64,
    /// The document grew past the size a session is opened for; it takes no
    /// more edits (security-review-2026-10-07.md SC-8).
    oversized: bool,
    /// What the whole state takes, encoded: measured when the session was
    /// made or last past the limit, and counted up by what updates carry in
    /// between ([`check_document_size`]).
    state_bytes: u64,
    /// The Yjs client id each connected client id's awareness speaks for,
    /// fixed by its first awareness update. The ids inside an update were
    /// taken as sent, so a participant could blank or move another's cursor,
    /// and its leaving removed every cursor it had once named (SC-36).
    awareness_clients: HashMap<String, u64>,
}

impl CollabSessionInner {
    fn current_text(&self) -> String {
        let text = self.doc.get_or_insert_text(COLLAB_TEXT_NAME);
        let txn = self.doc.transact();
        text.get_string(&txn)
    }

    fn is_dirty(&self) -> bool {
        self.current_text() != self.saved_text
    }

    /// Who the saved file is recorded as written by (SR-12): a reference in
    /// it is resolved only to what this uid can read too. The one other
    /// person than the owner who wrote in it, if there is one; the owner, if
    /// nobody else did; and nobody (`NOBODY_UID`, so no reference resolves)
    /// once two others have, as one uid cannot stand for both.
    fn author(&self, saver: u32, owner: u32) -> u32 {
        let mut others = self
            .contributors
            .iter()
            .copied()
            .chain(std::iter::once(saver))
            .filter(|uid| *uid != owner)
            .collect::<Vec<_>>();
        others.sort_unstable();
        others.dedup();
        match others.as_slice() {
            [] => owner,
            [only] => *only,
            _ => crate::fsops::policy::NOBODY_UID,
        }
    }
}

#[derive(Debug)]
pub struct CollabSession {
    /// See [`CollabSnapshot::session_id`].
    id: String,
    /// Who opened it, whose share of the sessions it counts against
    /// ([`CollabManager::make_room`]).
    opener: u32,
    /// The inode (global) the text was read from. Its uuid is resolved
    /// again at every join, re-check, save and sync from disk, and each
    /// must still reach this inode: a session is never joined, saved or
    /// merged into another backend's file (SE-22). The uuid names one entry
    /// of one backend, so this cannot tell two paths of one fs backend
    /// apart when their 48-bit hashes collide; they share the backend's
    /// owner and ACL (`BackendAccess::stamp`), so such a collision crosses
    /// no permission.
    ino: u64,
    /// What it takes, as [`CollabSessionInner::state_bytes`], readable
    /// without its lock.
    footprint: Arc<std::sync::atomic::AtomicU64>,
    event_tx: broadcast::Sender<CollabBroadcastEvent>,
    /// Behind an `Arc` so that an update is integrated on a blocking thread
    /// that holds the lock ([`CollabSession::integrate`], SE-64).
    inner: Arc<Mutex<CollabSessionInner>>,
}

#[derive(Debug)]
pub struct CollabManager {
    sessions: RwLock<HashMap<String, Arc<CollabSession>>>,
    /// How long a session with nobody in it is kept ([`SESSION_GRACE`]; a
    /// field so the tests do not wait two minutes).
    grace: Duration,
    /// How long one nobody has joined yet is kept ([`UNJOINED_GRACE`]).
    unjoined_grace: Duration,
}

impl Default for CollabManager {
    fn default() -> Self {
        Self {
            sessions: RwLock::default(),
            grace: SESSION_GRACE,
            unjoined_grace: UNJOINED_GRACE,
        }
    }
}

/// The largest file a collaborative session is opened for (PA-82). The whole
/// text lives in the Y.Doc, in `saved_text`, and in every snapshot (base64,
/// then JSON), so a big file costs several times its size per connection. The
/// preview only opens text up to 8 MiB for editing (previewText.ts), which is
/// the default here too.
fn collab_max_bytes() -> u64 {
    #[cfg(test)]
    if let Some(limit) = test_limit::get() {
        return limit;
    }
    crate::common::env::env_positive_u64("FS_EDITOR_COLLAB_MAX_BYTES", 8 * 1024 * 1024)
}

/// The limit a test sets for itself. It was the process's environment
/// variable, which every test running at the same time reads: a test that
/// lowered it to 2,000 bytes made another one's 50,000-byte edit "too large"
/// (one run in two or three). Each test runs on a thread of its own, so a
/// thread-local keeps the value with the test that set it.
#[cfg(test)]
mod test_limit {
    use std::cell::Cell;

    thread_local! {
        static LIMIT: Cell<Option<u64>> = const { Cell::new(None) };
    }

    pub(super) fn get() -> Option<u64> {
        LIMIT.with(Cell::get)
    }

    /// Holds the limit for this thread until it is dropped (a failed
    /// assertion included).
    pub(super) struct Lowered;

    pub(super) fn lower(limit: u64) -> Lowered {
        LIMIT.with(|cell| cell.set(Some(limit)));
        Lowered
    }

    impl Drop for Lowered {
        fn drop(&mut self) {
            LIMIT.with(|cell| cell.set(None));
        }
    }
}

/// The error for an edit to a session whose document passed
/// [`collab_max_bytes`]; the connection is closed with
/// [`COLLAB_REFUSED_CLOSE_CODE`] for it.
const DOCUMENT_TOO_LARGE: &str = "The document is too large for collaborative editing";

/// An update that makes a shared type of its own (anything but the one text a
/// file is), which no editor does (SD-7).
const DOCUMENT_NOT_TEXT: &str = "The document holds content a text editor does not make";

/// An update whose conflicts took more work to settle than an editor's ever
/// do (SE-64); the document is closed to edits, as past [`DOCUMENT_TOO_LARGE`].
const DOCUMENT_TOO_COMPLEX: &str = "The document is too complex for collaborative editing";

/// An update that needs content the document does not have. A client builds
/// its edits on what the session sent it, so one never does; it was kept
/// waiting, and every later update merged the whole of what waited again.
const UPDATE_NEEDS_MISSING_CONTENT: &str = "The update depends on content the document does not have";

/// Why a session cannot be opened when the sessions are held to their limits
/// ([`CollabManager::make_room`]); the client edits without a session.
const TOO_MANY_SESSIONS: &str = "Too many collaborative editing sessions are open; try again later";

/// Whether `error` is one of the refusals that closes the connection with
/// [`COLLAB_REFUSED_CLOSE_CODE`].
fn is_document_refusal(error: &str) -> bool {
    error == DOCUMENT_TOO_LARGE || error == DOCUMENT_NOT_TEXT || error == DOCUMENT_TOO_COMPLEX
}

/// Whether `error` says the session's document was made unusable by an update
/// (past the work limit, or a block no editor makes), as opposed to merely
/// being large. Such a session is not kept (46c, [`CollabManager::evict`]).
fn is_document_spoiled(error: &str) -> bool {
    error == DOCUMENT_TOO_COMPLEX || error == DOCUMENT_NOT_TEXT
}

/// What a session's whole Yjs state may take, encoded: the visible text is
/// held to [`collab_max_bytes`], but a document is also what is not visible -
/// deleted runs, formats, embeds, other roots, updates waiting for what they
/// depend on. Four times the text, as [`collab_save_body_limit`].
fn collab_state_max_bytes() -> u64 {
    collab_max_bytes().saturating_mul(4)
}

/// The size was checked only when a session opened; an edit could grow the
/// document without end, and a few large updates filled the backend's memory
/// (security-review-2026-10-07.md SC-8). Past the limit the session takes no
/// more edits.
///
/// Three things are looked at after an update is applied (SD-7: the visible
/// text alone let everything else in): the text a client sees; that the
/// document has no other root type than that text, which no editor makes and
/// which counted for nothing; and the whole state's size. The last is not
/// measured at every edit: `applied_bytes` (what the update carried, whether
/// or not it changed anything) is added to an estimate, and only past the
/// limit is the state encoded to see what it really takes.
fn check_document_size(inner: &mut CollabSessionInner, applied_bytes: u64) -> Result<(), String> {
    let text = inner.doc.get_or_insert_text(COLLAB_TEXT_NAME);
    let length = u64::from(text.len(&inner.doc.transact()));
    if length > collab_max_bytes() {
        inner.oversized = true;
        return Err(DOCUMENT_TOO_LARGE.to_string());
    }
    if inner.doc.transact().root_refs().any(|(name, _)| name != COLLAB_TEXT_NAME) {
        inner.oversized = true;
        return Err(DOCUMENT_NOT_TEXT.to_string());
    }
    inner.state_bytes = inner.state_bytes.saturating_add(applied_bytes);
    if inner.state_bytes > collab_state_max_bytes() {
        let whole = inner.doc.transact().encode_state_as_update_v1(&StateVector::default()).len() as u64;
        inner.state_bytes = whole;
        if whole > collab_state_max_bytes() {
            inner.oversized = true;
            return Err(DOCUMENT_TOO_LARGE.to_string());
        }
    }
    Ok(())
}

/// Runs `work` on a blocking thread with the session's lock, held since
/// `inner` was taken, and gives it back when the work is done (SE-64).
/// Integrating an update took a worker of the runtime that serves everything
/// else, for as long as it ran; now it takes a thread of its own, one of
/// [`MAX_INTEGRATIONS_AT_ONCE`]. The lock goes with the work, so a connection
/// that is dropped in the meantime does not free the document to a second
/// update while the first is still being made.
async fn integrate_blocking<R: Send + 'static>(
    mut inner: tokio::sync::OwnedMutexGuard<CollabSessionInner>,
    work: impl FnOnce(&mut CollabSessionInner) -> R + Send + 'static,
) -> Result<R, String> {
    // After the lock, not before: one that waits for a slot while another
    // waits for this lock is a wait with no end.
    let slot = INTEGRATION_SLOTS
        .acquire()
        .await
        .map_err(|_| "Failed to apply doc update".to_string())?;
    // The limit a test set is its thread's; the work runs on another.
    #[cfg(test)]
    let lowered = test_limit::get();
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        #[cfg(test)]
        let _lowered = lowered.map(test_limit::lower);
        work(&mut inner)
    })
    .await
    .map_err(|err| format!("Failed to apply doc update: {err}"))
}

/// Decodes and integrates `updates` into the session's document, and returns
/// what they changed, as one update. Runs on a blocking thread
/// ([`CollabSession::integrate`]); a decoded `Update` is !Send, so it is made
/// and used in here (SE-64).
fn integrate_updates(inner: &mut CollabSessionInner, updates: &[Vec<u8>]) -> Result<Vec<u8>, String> {
    let limit = WorkLimit {
        max_blocks: MAX_UPDATE_BLOCKS,
        max_scan_steps: MAX_SCAN_STEPS,
    };
    let (applied, cut_short) = yrs::work_limit::with(limit, || {
        let mut txn = inner.doc.transact_mut();
        for bytes in updates {
            let update = Update::decode_v1(bytes).map_err(|err| format!("Invalid doc update: {}", err))?;
            // Before it is integrated, not after (check_document_size): a block of
            // another kind (a move, a map key's entry, a shared type) costs work
            // that grows with the square of their number, and what an editor
            // makes has none of them (SE-64).
            if !update.holds_only_text_edits(COLLAB_TEXT_NAME) {
                return Err(DOCUMENT_NOT_TEXT.to_string());
            }
            txn.apply_update(update)
                .map_err(|err| format!("Failed to apply doc update: {}", err))?;
        }
        if txn.has_missing_updates() {
            txn.prune_pending();
            return Err(UPDATE_NEEDS_MISSING_CONTENT.to_string());
        }
        // What the updates changed, and nothing else: an update the document
        // already had changes nothing, and is not sent on to the participants
        // (SD-7: a resent update was relayed, whole, every time).
        Ok(txn.encode_update_v1())
    });
    if cut_short {
        // A scan stopped before the end, so the block may stand where the
        // other participants would not put it: no more edits on this.
        inner.oversized = true;
        return Err(DOCUMENT_TOO_COMPLEX.to_string());
    }
    if applied.as_ref().is_err_and(|error| error == DOCUMENT_NOT_TEXT) {
        inner.oversized = true;
    }
    applied
}

/// What one connection may send in [`RECEIVE_WINDOW`]: messages, and bytes
/// (enough for a large paste or two). Past either, it is closed (SC-8).
const RECEIVE_WINDOW: Duration = Duration::from_secs(10);
const RECEIVE_MAX_MESSAGES: u32 = 400;
fn receive_max_bytes() -> u64 {
    collab_max_bytes()
        .saturating_mul(2)
        .saturating_add(EDITOR_WS_MAX_MESSAGE_BYTES as u64)
}

/// A connection's count against the receive limits.
struct ReceiveBudget {
    window_start: tokio::time::Instant,
    messages: u32,
    bytes: u64,
}

impl ReceiveBudget {
    fn new() -> Self {
        Self { window_start: tokio::time::Instant::now(), messages: 0, bytes: 0 }
    }

    /// Count a message of `len` bytes; false once past either limit.
    fn take(&mut self, len: usize) -> bool {
        if self.window_start.elapsed() >= RECEIVE_WINDOW {
            *self = Self::new();
        }
        self.messages += 1;
        self.bytes = self.bytes.saturating_add(len as u64);
        self.messages <= RECEIVE_MAX_MESSAGES && self.bytes <= receive_max_bytes()
    }
}

/// Why `uid` may not join or save `inode`'s session: as [`write_denial`],
/// and also when they cannot read it. The session hands out the whole text -
/// the first snapshot, every save - and Write alone (a drop box) is no right
/// to read (SC-35).
fn collab_denial(state: &ApiState, inode: &crate::common::inode::Inode, uid: u32) -> Option<StatusCode> {
    if !crate::services::access::check_visible(state, inode, uid) {
        return Some(StatusCode::NOT_FOUND);
    }
    super::util::write_denial(state, inode, uid)
}

impl CollabManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// The text of the file `file_uuid` names now, and its inode.
    async fn load_text_content(state: &Arc<ApiState>, file_uuid: &str) -> Result<(EditorText, u64), String> {
        let inode = match state.metadata.get_inode_by_uuid(file_uuid) {
            Ok(Some(inode)) => inode,
            Ok(None) => return Err("File not found".to_string()),
            Err(err) => return Err(err.to_string()),
        };

        // As its backend opened it (security-review-fixes-2026-10-06.md SR-91).
        let Some(readable) = state.files.read(&inode).ok() else {
            return Err("File not found in any storage pool".to_string());
        };
        let read_path = readable.path();

        let max_bytes = collab_max_bytes();
        if inode.size > max_bytes {
            return Err(format!(
                "File is too large for collaborative editing ({} bytes, limit {max_bytes})",
                inode.size
            ));
        }

        let bytes = tokio::fs::read(&read_path)
            .await
            .map_err(|err| format!("Failed to read file contents: {}", err))?;

        editor_text_from_bytes(&bytes).map(|text| (text, inode.id))
    }

    /// The file's session, made from the file when there is none. Nobody is
    /// counted in it yet: a client joins with `connect_and_snapshot` once its
    /// socket is up (PA-133).
    pub async fn open_session(
        self: &Arc<Self>,
        state: &Arc<ApiState>,
        file_uuid: &str,
        uid: u32,
    ) -> Result<Arc<CollabSession>, String> {
        if let Some(existing) = self.sessions.read().await.get(file_uuid).cloned() {
            return Ok(existing);
        }

        let (base_content, ino) = Self::load_text_content(state, file_uuid).await?;
        let session = Arc::new(CollabSession::new(base_content).opened_by(uid).of_inode(ino));

        let mut sessions = self.sessions.write().await;
        if let Some(existing) = sessions.get(file_uuid).cloned() {
            return Ok(existing);
        }
        Self::make_room(&mut sessions, uid, session.footprint()).await?;
        sessions.insert(file_uuid.to_string(), session.clone());
        drop(sessions);
        // A session nobody ends up joining (the upgrade failed, the tab was
        // closed mid-handshake, a request made only to make it) goes soon,
        // not after the grace an abandoned one gets (SD-11).
        self.schedule_idle_cleanup(file_uuid.to_string(), session.clone(), 0, self.unjoined_grace);
        Ok(session)
    }

    /// Makes room for one more session of `incoming` bytes opened by `uid`,
    /// or says why there is none (SD-11): the sessions are held to a count
    /// and a size, in all and for each opener, as each file is held to its
    /// own ([`collab_max_bytes`]). An upgrade request is enough to make one,
    /// and it lives the grace out with nobody in it. Past a limit, sessions
    /// with nobody in them and nothing unsaved are let go first (the user's
    /// own for the user's limit), as they cost only a reload.
    async fn make_room(
        sessions: &mut HashMap<String, Arc<CollabSession>>,
        uid: u32,
        incoming: u64,
    ) -> Result<(), String> {
        enum Full {
            User,
            Everyone,
        }
        let verdict = |sessions: &HashMap<String, Arc<CollabSession>>| {
            let mine = sessions.values().filter(|session| session.opener == uid);
            let (my_count, my_bytes) = mine.fold((0usize, 0u64), |(n, b), s| (n + 1, b + s.footprint()));
            let all_bytes: u64 = sessions.values().map(|session| session.footprint()).sum();
            if my_count >= MAX_SESSIONS_PER_USER || my_bytes + incoming > collab_max_bytes().saturating_mul(8) {
                Some(Full::User)
            } else if sessions.len() >= MAX_SESSIONS || all_bytes + incoming > collab_max_bytes().saturating_mul(32) {
                Some(Full::Everyone)
            } else {
                None
            }
        };
        while let Some(full) = verdict(sessions) {
            let mut idle = None;
            for (file_uuid, session) in sessions.iter() {
                if matches!(full, Full::User) && session.opener != uid {
                    continue;
                }
                // Busy is not idle.
                let Ok(inner) = session.inner.try_lock() else {
                    continue;
                };
                if inner.active_clients.is_empty() && !inner.is_dirty() {
                    idle = Some(file_uuid.clone());
                    break;
                }
            }
            match idle {
                Some(file_uuid) => {
                    sessions.remove(&file_uuid);
                }
                None => return Err(TOO_MANY_SESSIONS.to_string()),
            }
        }
        Ok(())
    }

    /// Drops `session` after the grace period if it is still the file's
    /// session, still empty, and nobody came or went since `generation`.
    fn schedule_idle_cleanup(
        self: &Arc<Self>,
        file_uuid: String,
        session: Arc<CollabSession>,
        generation: u64,
        grace: Duration,
    ) {
        let manager = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(grace).await;
            // The session's lock is waited for with the table not held: a
            // session whose lock is busy (an update being integrated) kept
            // every other file's join and lookup waiting behind this one
            // (SE-64).
            for _ in 0..IDLE_CLEANUP_TRIES {
                {
                    let inner = session.inner.lock().await;
                    if !(inner.active_clients.is_empty() && inner.generation == generation) {
                        return;
                    }
                }
                let mut sessions = manager.sessions.write().await;
                let Some(current) = sessions.get(&file_uuid) else {
                    return;
                };
                if !Arc::ptr_eq(current, &session) {
                    return;
                }
                // Looked at again, but not waited for: busy is not idle, and
                // is asked again in a moment.
                if let Ok(inner) = session.inner.try_lock() {
                    if inner.active_clients.is_empty() && inner.generation == generation {
                        drop(inner);
                        sessions.remove(&file_uuid);
                    }
                    return;
                }
                drop(sessions);
                tokio::time::sleep(IDLE_CLEANUP_RETRY).await;
            }
        });
    }

    /// Takes `session` out of the table, when it is still the file's session,
    /// after an update spoiled its document ([`is_document_spoiled`]). Left in,
    /// it stayed closed to edits for everyone, and was reopened to the same
    /// refusal until nobody was in it for the grace period: one writer with
    /// a file open could keep the file's collaboration down. Taken out, the
    /// next one to open the file gets a session made from the file as saved,
    /// and the connections of this one are closed with the refusal (their
    /// clients edit without a session, and save what they hold). 46c,
    /// security-leftovers-fixes-2026-10-30.md.
    pub(crate) async fn evict(&self, file_uuid: &str, session: &Arc<CollabSession>) {
        let mut sessions = self.sessions.write().await;
        if sessions.get(file_uuid).is_some_and(|current| Arc::ptr_eq(current, session)) {
            sessions.remove(file_uuid);
        }
    }

    pub async fn existing_session(&self, file_uuid: &str) -> Option<Arc<CollabSession>> {
        self.sessions.read().await.get(file_uuid).cloned()
    }

    /// The live collaborative content, as the editor holds it and as it goes
    /// back to disk, when a session exists.
    /// With it, who the file is to be recorded as written by when `saver`
    /// saves it ([`CollabSessionInner::author`]), read under the same lock.
    async fn live_document(&self, file_uuid: &str, saver: u32, owner: u32) -> Option<(EditorText, u32)> {
        let session = self.existing_session(file_uuid).await?;
        let inner = session.inner.lock().await;
        Some((
            EditorText {
                text: inner.current_text(),
                bom: inner.bom,
            },
            inner.author(saver, owner),
        ))
    }

    /// Marks the current session content as persisted to disk.
    pub async fn mark_saved(&self, file_uuid: &str, content: String) {
        if let Some(session) = self.existing_session(file_uuid).await {
            session.mark_saved(content).await;
        }
    }

    /// Reconciles the in-memory document with the on-disk content after a
    /// file-modified event. A no-op when the change originated from the
    /// collaborative session itself.
    pub async fn sync_from_disk(
        self: &Arc<Self>,
        state: &Arc<ApiState>,
        file_uuid: &str,
        _reason: &str,
    ) -> Result<(), String> {
        let Some(session) = self.existing_session(file_uuid).await else {
            return Ok(());
        };
        let (disk_content, ino) = Self::load_text_content(state, file_uuid).await?;
        // What the uuid names now is not the file this session was made
        // from: its text is not the session's to take (SE-22).
        if ino != session.ino {
            return Ok(());
        }
        // Whoever wrote the file outside the session: its text joins the
        // document, so its author joins the contributors (SR-12).
        let writer = state.metadata.get_inode_by_uuid(file_uuid).ok().flatten().map(|inode| {
            state
                .metadata
                .get_content_writer(inode.id)
                .ok()
                .flatten()
                .unwrap_or(inode.owner_uid)
        });
        session.sync_disk_content(disk_content, writer).await;
        Ok(())
    }

    /// Tells the file's connections to ask again whether their users may
    /// still write it (SR-52).
    /// The files of the live sessions.
    async fn live_files(&self) -> Vec<String> {
        self.sessions.read().await.keys().cloned().collect()
    }

    pub async fn access_changed(&self, file_uuid: &str) {
        if let Some(session) = self.existing_session(file_uuid).await {
            let _ = session.event_tx.send(CollabBroadcastEvent::AccessChanged);
        }
    }

    pub async fn disconnect_client(self: &Arc<Self>, file_uuid: &str, client_id: &str) {
        let Some(session) = self.existing_session(file_uuid).await else {
            return;
        };

        let Some(generation) = session.disconnect_client(client_id).await else {
            return;
        };

        // Last client left: keep the session around for a grace period so a
        // reload or brief disconnect does not lose unsaved edits.
        self.schedule_idle_cleanup(file_uuid.to_string(), session, generation, self.grace);
    }
}

impl CollabSession {
    fn new(base: EditorText) -> Self {
        let doc = Doc::new();
        {
            let text = doc.get_or_insert_text(COLLAB_TEXT_NAME);
            let mut txn = doc.transact_mut();
            text.insert(&mut txn, 0, &base.text);
        }
        let (event_tx, _) = broadcast::channel(BROADCAST_CAPACITY);
        let text_bytes = base.text.len() as u64;
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            opener: 0,
            ino: 0,
            footprint: Arc::new(std::sync::atomic::AtomicU64::new(text_bytes)),
            event_tx,
            inner: Arc::new(Mutex::new(CollabSessionInner {
                doc,
                saved_text: base.text,
                bom: base.bom,
                awareness_updates: HashMap::new(),
                active_clients: HashMap::new(),
                client_owners: HashMap::new(),
                contributors: Default::default(),
                generation: 0,
                oversized: false,
                state_bytes: text_bytes,
                awareness_clients: HashMap::new(),
            })),
        }
    }

    /// The session as opened by `uid`.
    fn opened_by(mut self, uid: u32) -> Self {
        self.opener = uid;
        self
    }

    /// The session as made from the text of inode `ino`.
    fn of_inode(mut self, ino: u64) -> Self {
        self.ino = ino;
        self
    }

    fn footprint(&self) -> u64 {
        self.footprint.load(std::sync::atomic::Ordering::Relaxed)
    }

    fn build_snapshot(&self, inner: &CollabSessionInner, client_id: &str) -> CollabSnapshot {
        let dirty = inner.is_dirty();
        let txn = inner.doc.transact();
        let update = txn.encode_state_as_update_v1(&StateVector::default());
        let state_vector = txn.state_vector().encode_v1();

        let awareness = inner
            .awareness_updates
            .iter()
            .filter(|(peer_id, _)| peer_id.as_str() != client_id)
            .map(|(_, stored)| stored.update.clone())
            .collect();

        CollabSnapshot {
            session_id: self.id.clone(),
            update: base64::engine::general_purpose::STANDARD.encode(update),
            state_vector: base64::engine::general_purpose::STANDARD.encode(state_vector),
            awareness,
            dirty,
        }
    }

    /// Whether `client_id` is connected as someone other than `uid` (SR-89).
    async fn client_id_held_by_another(&self, client_id: &str, uid: u32) -> bool {
        let inner = self.inner.lock().await;
        inner.client_owners.get(client_id).is_some_and(|owner| *owner != uid)
    }

    /// Counts the connection in and binds `client_id` to `uid`; `None` when
    /// another uid holds that id (SR-89), and then nothing is counted.
    async fn connect_and_snapshot(
        &self,
        client_id: &str,
        uid: u32,
    ) -> Option<(CollabSnapshot, broadcast::Receiver<CollabBroadcastEvent>)> {
        let mut inner = self.inner.lock().await;
        if *inner.client_owners.entry(client_id.to_string()).or_insert(uid) != uid {
            return None;
        }
        prune_stale_awareness(&mut inner);
        *inner
            .active_clients
            .entry(client_id.to_string())
            .or_insert(0) += 1;
        inner.generation = inner.generation.wrapping_add(1);
        let receiver = self.event_tx.subscribe();
        let snapshot = self.build_snapshot(&inner, client_id);
        Some((snapshot, receiver))
    }

    /// Fresh snapshot for an already-connected client (used to recover from
    /// broadcast lag without tearing the connection down).
    async fn resnapshot(&self, client_id: &str) -> CollabSnapshot {
        let mut inner = self.inner.lock().await;
        prune_stale_awareness(&mut inner);
        self.build_snapshot(&inner, client_id)
    }

    /// Returns `Some(generation)` when this was the last active client.
    async fn disconnect_client(&self, client_id: &str) -> Option<u64> {
        let mut inner = self.inner.lock().await;
        inner.generation = inner.generation.wrapping_add(1);

        if let Some(count) = inner.active_clients.get_mut(client_id) {
            if *count > 1 {
                *count -= 1;
                return None;
            }
        }

        inner.active_clients.remove(client_id);
        inner.client_owners.remove(client_id);
        inner.awareness_clients.remove(client_id);
        let removed_awareness = inner.awareness_updates.remove(client_id);
        let now_empty = inner.active_clients.is_empty();
        let generation = inner.generation;
        drop(inner);

        // Tell remaining peers the cursor of this client is gone instead of
        // waiting for the 30s awareness TTL to expire.
        if let Some(stored) = removed_awareness {
            if let Some(removal) = craft_awareness_removal(&stored.update) {
                let _ = self.event_tx.send(CollabBroadcastEvent::AwarenessUpdate {
                    client_id: client_id.to_string(),
                    update: removal,
                });
            }
        }

        now_empty.then_some(generation)
    }

    async fn apply_doc_updates(
        &self,
        client_id: &str,
        uid: u32,
        updates: Vec<String>,
    ) -> Result<(), String> {
        if updates.is_empty() {
            return Ok(());
        }

        let mut decoded_bytes = Vec::with_capacity(updates.len());
        for encoded in &updates {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(encoded.trim())
                .map_err(|err| format!("Invalid doc update: {}", err))?;
            if bytes.is_empty() {
                return Err("Doc update is empty".to_string());
            }
            decoded_bytes.push(bytes);
        }

        let applied_bytes: u64 = decoded_bytes.iter().map(|bytes| bytes.len() as u64).sum();
        let changed = {
            let mut inner = self.inner.clone().lock_owned().await;
            if inner.oversized {
                return Err(DOCUMENT_TOO_LARGE.to_string());
            }
            inner.contributors.insert(uid);
            let footprint = self.footprint.clone();
            integrate_blocking(inner, move |inner| {
                let changed = integrate_updates(inner, &decoded_bytes);
                let checked = changed.and_then(|changed| check_document_size(inner, applied_bytes).map(|()| changed));
                footprint.store(inner.state_bytes, std::sync::atomic::Ordering::Relaxed);
                checked
            })
            .await??
        };

        // An empty v1 update is 2 bytes (no structs, no deletes).
        if changed.len() > 2 {
            let _ = self.event_tx.send(CollabBroadcastEvent::DocUpdate {
                client_id: client_id.to_string(),
                updates: vec![base64::engine::general_purpose::STANDARD.encode(changed)],
            });
        }
        Ok(())
    }

    /// Merges a client's whole state and tells the other participants only
    /// what the server did not have yet.
    async fn merge_client_state(&self, client_id: &str, uid: u32, update_b64: &str) -> Result<(), String> {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(update_b64.trim())
            .map_err(|err| format!("Invalid doc update: {}", err))?;
        let missing = {
            let mut inner = self.inner.clone().lock_owned().await;
            // Relayed under the id, which its owner's client takes for its
            // own echo and skips (SR-89).
            if inner.client_owners.get(client_id).is_some_and(|owner| *owner != uid) {
                return Err(CLIENT_ID_IN_USE.to_string());
            }
            if inner.oversized {
                return Err(DOCUMENT_TOO_LARGE.to_string());
            }
            inner.contributors.insert(uid);
            let footprint = self.footprint.clone();
            integrate_blocking(inner, move |inner| {
                let applied_bytes = bytes.len() as u64;
                let missing = integrate_updates(inner, &[bytes]);
                let checked = missing.and_then(|missing| check_document_size(inner, applied_bytes).map(|()| missing));
                footprint.store(inner.state_bytes, std::sync::atomic::Ordering::Relaxed);
                checked
            })
            .await??
        };
        // An empty v1 update is 2 bytes (no structs, no deletes).
        if missing.len() > 2 {
            let _ = self.event_tx.send(CollabBroadcastEvent::DocUpdate {
                client_id: client_id.to_string(),
                updates: vec![base64::engine::general_purpose::STANDARD.encode(missing)],
            });
        }
        Ok(())
    }

    /// Stores and relays a client's awareness, with the user in it replaced
    /// by who the connection is ([`stamp_awareness`]).
    async fn record_awareness_update(
        &self,
        client_id: &str,
        update: String,
        identity: &CollabIdentity,
    ) -> Result<(), String> {
        let update = stamp_awareness(&update, identity)?;
        let speaks_for = awareness_client_ids(&update).ok_or_else(|| "Invalid awareness update".to_string())?;

        let now = now_ms();
        let mut inner = self.inner.lock().await;
        // One Yjs client per connection's client id, the one its first update
        // named, and not one another connection already speaks for (SC-36).
        let [yjs_client] = speaks_for.as_slice() else {
            return Err("An awareness update speaks for one client".to_string());
        };
        let refused = || Err("Awareness for another client is not accepted".to_string());
        match inner.awareness_clients.get(client_id) {
            Some(bound) if bound != yjs_client => return refused(),
            Some(_) => {}
            None => {
                if inner.awareness_clients.values().any(|bound| bound == yjs_client) {
                    return refused();
                }
                inner.awareness_clients.insert(client_id.to_string(), *yjs_client);
            }
        }
        inner.awareness_updates.insert(
            client_id.to_string(),
            StoredAwareness {
                update: update.clone(),
                last_seen_ms: now,
            },
        );
        drop(inner);

        let _ = self.event_tx.send(CollabBroadcastEvent::AwarenessUpdate {
            client_id: client_id.to_string(),
            update,
        });
        Ok(())
    }

    async fn mark_saved(&self, content: String) {
        {
            let mut inner = self.inner.lock().await;
            inner.saved_text = content.clone();
        }
        let _ = self.event_tx.send(CollabBroadcastEvent::Saved { content });
    }

    async fn sync_disk_content(&self, disk: EditorText, writer: Option<u32>) {
        let EditorText {
            text: disk_content,
            bom,
        } = disk;
        let update = {
            let mut inner = self.inner.lock().await;
            // Compared normalized: the raw file of a mixed-line-ending or BOM
            // file never equals the session, and treating every save's echo as
            // an external write would splice the whole document.
            if inner.saved_text == disk_content && inner.bom == bom {
                // Echo of a save that originated from this session.
                return;
            }
            inner.bom = bom;
            inner.contributors.extend(writer);

            let current = inner.current_text();
            let base = std::mem::replace(&mut inner.saved_text, disk_content.clone());
            let outcome = if current == disk_content {
                (None, false)
            } else if current == base {
                // Nothing unsaved: the document becomes the file. Spliced as a
                // CRDT edit so that peers keep their cursors and undo history.
                (Some(Self::splice_document(&inner, &current, &disk_content)), false)
            } else {
                // Unsaved edits and an external write (PA-79). Used to be the
                // splice above, which rolled every unsaved edit back. The
                // file's changes go in as edits of their own instead; only
                // where both sides changed the same lines does the file win.
                match text_merge::merge(&base, &current, &disk_content) {
                    Some(merge) => (Self::apply_edits(&inner, &merge.edits), merge.conflicted),
                    None => (Some(Self::splice_document(&inner, &current, &disk_content)), true),
                }
            };
            // What the write took is measured, not guessed: it is rare, and
            // already costs the document's size.
            let measured = inner.doc.transact().encode_state_as_update_v1(&StateVector::default()).len() as u64;
            inner.state_bytes = measured;
            self.footprint.store(inner.state_bytes, std::sync::atomic::Ordering::Relaxed);
            outcome
        };
        let (update, conflicted) = update;

        if let Some(update) = update {
            let _ = self.event_tx.send(CollabBroadcastEvent::DocUpdate {
                client_id: "server".to_string(),
                updates: vec![update],
            });
        }
        if conflicted {
            let _ = self.event_tx.send(CollabBroadcastEvent::Notice {
                code: "external_conflict",
            });
        }
        let _ = self.event_tx.send(CollabBroadcastEvent::Saved {
            content: disk_content,
        });
    }

    /// `edits` (ascending, in UTF-8 bytes of the current text) in one
    /// transaction, back to front so earlier offsets stay valid.
    fn apply_edits(inner: &CollabSessionInner, edits: &[text_merge::Edit]) -> Option<String> {
        if edits.is_empty() {
            return None;
        }
        let text = inner.doc.get_or_insert_text(COLLAB_TEXT_NAME);
        let state_before = inner.doc.transact().state_vector();
        {
            let mut txn = inner.doc.transact_mut();
            for edit in edits.iter().rev() {
                if edit.len > 0 {
                    text.remove_range(&mut txn, edit.start as u32, edit.len as u32);
                }
                if !edit.insert.is_empty() {
                    text.insert(&mut txn, edit.start as u32, &edit.insert);
                }
            }
        }
        let update = inner
            .doc
            .transact()
            .encode_state_as_update_v1(&state_before);
        Some(base64::engine::general_purpose::STANDARD.encode(update))
    }

    fn splice_document(inner: &CollabSessionInner, current: &str, target: &str) -> String {
        let (start, del_len, insert) = diff_splice(current, target);
        let text = inner.doc.get_or_insert_text(COLLAB_TEXT_NAME);
        let state_before = inner.doc.transact().state_vector();
        {
            let mut txn = inner.doc.transact_mut();
            if del_len > 0 {
                text.remove_range(&mut txn, start, del_len);
            }
            if !insert.is_empty() {
                text.insert(&mut txn, start, insert);
            }
        }
        let update = inner
            .doc
            .transact()
            .encode_state_as_update_v1(&state_before);
        base64::engine::general_purpose::STANDARD.encode(update)
    }
}

/// Computes the minimal single-range splice (in UTF-8 bytes, aligned to char
/// boundaries) that turns `current` into `target`.
fn diff_splice<'a>(current: &str, target: &'a str) -> (u32, u32, &'a str) {
    let current_bytes = current.as_bytes();
    let target_bytes = target.as_bytes();
    let max_prefix = current_bytes.len().min(target_bytes.len());

    let mut prefix = 0;
    while prefix < max_prefix && current_bytes[prefix] == target_bytes[prefix] {
        prefix += 1;
    }
    while prefix > 0 && !current.is_char_boundary(prefix) {
        prefix -= 1;
    }

    let max_suffix = max_prefix - prefix;
    let mut suffix = 0;
    while suffix < max_suffix
        && current_bytes[current_bytes.len() - 1 - suffix]
            == target_bytes[target_bytes.len() - 1 - suffix]
    {
        suffix += 1;
    }
    while suffix > 0 && !current.is_char_boundary(current_bytes.len() - suffix) {
        suffix -= 1;
    }

    let del_len = current_bytes.len() - prefix - suffix;
    let insert = &target[prefix..target_bytes.len() - suffix];
    (prefix as u32, del_len as u32, insert)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn prune_stale_awareness(inner: &mut CollabSessionInner) {
    let now = now_ms();
    inner
        .awareness_updates
        .retain(|_, state| now.saturating_sub(state.last_seen_ms) <= ACTIVE_AWARENESS_TTL_MS);
}

fn read_var_u64(buf: &[u8], pos: &mut usize) -> Option<u64> {
    let mut value: u64 = 0;
    let mut shift = 0u32;
    loop {
        let byte = *buf.get(*pos)?;
        *pos += 1;
        value |= u64::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Some(value);
        }
        shift += 7;
        if shift >= 64 {
            return None;
        }
    }
}

fn write_var_u64(out: &mut Vec<u8>, mut value: u64) {
    loop {
        let mut byte = (value & 0x7f) as u8;
        value >>= 7;
        if value != 0 {
            byte |= 0x80;
        }
        out.push(byte);
        if value == 0 {
            return;
        }
    }
}

fn read_var_string<'a>(buf: &'a [u8], pos: &mut usize) -> Option<&'a str> {
    let len = usize::try_from(read_var_u64(buf, pos)?).ok()?;
    let end = pos.checked_add(len)?;
    let text = std::str::from_utf8(buf.get(*pos..end)?).ok()?;
    *pos = end;
    Some(text)
}

/// A y-protocols awareness update with the user in every state set to who
/// the connection is: `user.name` and `user.uid` from the session, the colour
/// and client id the client chose kept, anything else in `user` dropped. The
/// update used to be relayed as sent, so a participant could show its cursor
/// under someone else's name (security-review-fixes-2026-10-06.md SR-56). A removal
/// (`null`) passes as it is.
fn stamp_awareness(update_b64: &str, identity: &CollabIdentity) -> Result<String, String> {
    let invalid = || "Invalid awareness update".to_string();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(update_b64.trim())
        .map_err(|err| format!("Invalid awareness update: {}", err))?;
    if bytes.is_empty() {
        return Err("Awareness update is empty".to_string());
    }
    let mut pos = 0;
    let count = read_var_u64(&bytes, &mut pos).ok_or_else(invalid)?;
    if count == 0 || count > 64 {
        return Err(invalid());
    }
    let mut out = Vec::with_capacity(bytes.len() + 64);
    write_var_u64(&mut out, count);
    for _ in 0..count {
        let client = read_var_u64(&bytes, &mut pos).ok_or_else(invalid)?;
        let clock = read_var_u64(&bytes, &mut pos).ok_or_else(invalid)?;
        let state = read_var_string(&bytes, &mut pos).ok_or_else(invalid)?;
        let mut value: serde_json::Value = serde_json::from_str(state).map_err(|_| invalid())?;
        if let Some(fields) = value.as_object_mut() {
            let chosen = fields.remove("user");
            let mut user = serde_json::Map::new();
            for kept in ["color", "clientId"] {
                if let Some(field) = chosen.as_ref().and_then(|user| user.get(kept)) {
                    user.insert(kept.to_string(), field.clone());
                }
            }
            user.insert("name".to_string(), serde_json::Value::String(identity.name.clone()));
            user.insert("uid".to_string(), serde_json::Value::from(identity.uid));
            fields.insert("user".to_string(), serde_json::Value::Object(user));
        } else if !value.is_null() {
            return Err(invalid());
        }
        let state = value.to_string();
        write_var_u64(&mut out, client);
        write_var_u64(&mut out, clock);
        write_var_u64(&mut out, state.len() as u64);
        out.extend_from_slice(state.as_bytes());
    }
    if pos != bytes.len() {
        return Err(invalid());
    }
    Ok(base64::engine::general_purpose::STANDARD.encode(out))
}

/// The Yjs client ids an awareness update speaks for, each once.
fn awareness_client_ids(update_b64: &str) -> Option<Vec<u64>> {
    let bytes = base64::engine::general_purpose::STANDARD.decode(update_b64.trim()).ok()?;
    let mut pos = 0;
    let count = read_var_u64(&bytes, &mut pos)?;
    if count == 0 || count > 64 {
        return None;
    }
    let mut ids = Vec::new();
    for _ in 0..count {
        let client = read_var_u64(&bytes, &mut pos)?;
        read_var_u64(&bytes, &mut pos)?;
        read_var_string(&bytes, &mut pos)?;
        if !ids.contains(&client) {
            ids.push(client);
        }
    }
    Some(ids)
}

/// Builds a y-protocols awareness update that removes every client contained
/// in `update_b64` (their last-known awareness state).
fn craft_awareness_removal(update_b64: &str) -> Option<String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(update_b64.trim())
        .ok()?;
    let mut pos = 0;
    let count = read_var_u64(&bytes, &mut pos)?;
    if count == 0 || count > 64 {
        return None;
    }

    let mut entries = Vec::new();
    for _ in 0..count {
        let client = read_var_u64(&bytes, &mut pos)?;
        let clock = read_var_u64(&bytes, &mut pos)?;
        let len = read_var_u64(&bytes, &mut pos)? as usize;
        pos = pos.checked_add(len)?;
        if pos > bytes.len() {
            return None;
        }
        entries.push((client, clock));
    }

    let mut out = Vec::new();
    write_var_u64(&mut out, entries.len() as u64);
    for (client, clock) in entries {
        write_var_u64(&mut out, client);
        write_var_u64(&mut out, clock.wrapping_add(1));
        write_var_u64(&mut out, 4);
        out.extend_from_slice(b"null");
    }
    Some(base64::engine::general_purpose::STANDARD.encode(out))
}

/// `{"type": "snapshot", ...snapshot}`, serialized straight from the snapshot.
/// Building a `serde_json::Value` first copied the whole base64 document once
/// more per connection (PA-82).
#[derive(Serialize)]
struct SnapshotMessage<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    #[serde(flatten)]
    snapshot: &'a CollabSnapshot,
}

fn snapshot_json(snapshot: &CollabSnapshot) -> SnapshotMessage<'_> {
    SnapshotMessage {
        kind: "snapshot",
        snapshot,
    }
}

/// What a client is sent for `event`; `None` for the server's own.
fn collab_event_json(event: CollabBroadcastEvent) -> Option<serde_json::Value> {
    Some(match event {
        CollabBroadcastEvent::DocUpdate { client_id, updates } => {
            serde_json::json!({ "type": "doc_update", "client_id": client_id, "updates": updates })
        }
        CollabBroadcastEvent::AwarenessUpdate { client_id, update } => {
            serde_json::json!({ "type": "awareness_update", "client_id": client_id, "update": update })
        }
        CollabBroadcastEvent::Saved { content } => {
            serde_json::json!({ "type": "saved", "content": content })
        }
        CollabBroadcastEvent::Notice { code } => {
            serde_json::json!({ "type": "notice", "code": code })
        }
        CollabBroadcastEvent::AccessChanged => return None,
    })
}

/// Close code for "you may no longer write this file" (SR-52). The client
/// stops reconnecting on it, as on [`COLLAB_REFUSED_CLOSE_CODE`].
const COLLAB_REVOKED_CLOSE_CODE: u16 = 4403;

/// Whether `uid` may still write the file. A failed read keeps the
/// connection; the next event or tick asks again.
/// Not when the uuid no longer names the inode the session was made from
/// (`ino`, SE-22).
fn still_writable(state: &ApiState, file_uuid: &str, ino: u64, uid: u32) -> bool {
    match state.metadata.get_inode_by_uuid(file_uuid) {
        Ok(Some(inode)) => inode.id == ino && collab_denial(state, &inode, uid).is_none(),
        Ok(None) => false,
        Err(_) => true,
    }
}

/// Tell the client why and close with [`COLLAB_REFUSED_CLOSE_CODE`], on which
/// it stops reconnecting and edits without a session.
async fn close_refused(sender: &mut futures::stream::SplitSink<WebSocket, Message>, reason: &str) {
    let _ = send_bounded(sender, Message::Text(error_json(reason))).await;
    let mut short = String::new();
    for ch in reason.chars() {
        if short.len() + ch.len_utf8() > 120 {
            break;
        }
        short.push(ch);
    }
    let close = Message::Close(Some(axum::extract::ws::CloseFrame {
        code: COLLAB_REFUSED_CLOSE_CODE,
        reason: short.into(),
    }));
    let _ = send_bounded(sender, close).await;
}

async fn close_revoked(sender: &mut futures::stream::SplitSink<WebSocket, Message>) {
    let _ = send_bounded(sender, Message::Text(error_json("You can no longer edit this file"))).await;
    let close = Message::Close(Some(axum::extract::ws::CloseFrame {
        code: COLLAB_REVOKED_CLOSE_CODE,
        reason: "access revoked".into(),
    }));
    let _ = send_bounded(sender, close).await;
}

fn error_json(message: impl Into<String>) -> String {
    serde_json::json!({ "type": "error", "message": message.into() }).to_string()
}

/// One message to a client, given [`SEND_TIMEOUT`]: a client that does not
/// read holds the connection's loop at the send for as long as it likes
/// (SD-7), and with it everything its session has queued for it.
async fn send_bounded(
    sender: &mut futures::stream::SplitSink<WebSocket, Message>,
    message: Message,
) -> Result<(), axum::Error> {
    match tokio::time::timeout(SEND_TIMEOUT, sender.send(message)).await {
        Ok(sent) => sent,
        Err(_) => Err(axum::Error::new(std::io::Error::new(
            std::io::ErrorKind::TimedOut,
            "the client does not read its messages",
        ))),
    }
}

async fn send_json_message<T: Serialize>(
    sender: &mut futures::stream::SplitSink<WebSocket, Message>,
    payload: &T,
) -> Result<(), axum::Error> {
    let text =
        serde_json::to_string(payload).unwrap_or_else(|_| error_json("serialization failed"));
    send_bounded(sender, Message::Text(text)).await
}

/// One participant's socket. Its write access was checked before the
/// upgrade, and is asked again whenever the file's ACL, mode, owner or
/// existence changes, and once a minute: a user taken off the file kept
/// receiving and sending edits until it disconnected (SR-52). It closes when
/// the login session it was opened with ends, too: a logout used to leave it
/// open (security-review-2026-10-07.md SC-26).
async fn handle_editor_socket(
    socket: WebSocket,
    state: Arc<ApiState>,
    session: Arc<CollabSession>,
    file_uuid: String,
    client_id: String,
    identity: CollabIdentity,
    snapshot: CollabSnapshot,
    mut broadcast_rx: broadcast::Receiver<CollabBroadcastEvent>,
    binding: Option<crate::services::sessions::SessionBinding>,
    no_auth: Option<crate::common::no_auth::NoAuthBinding>,
) {
    let (mut sender, mut receiver) = socket.split();
    // No session and no no-auth mode (an internal caller): nothing to end it.
    // Opened with no sign-in, it ends when authentication is turned on (SE-30).
    let mut session_ended: std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>> = match (binding, no_auth) {
        (Some(binding), _) => Box::pin(crate::services::sessions::session_ended(state.app.clone(), binding)),
        (None, Some(no_auth)) => Box::pin(crate::services::sessions::no_auth_ended(state.session_news.clone(), state.admins.auth().clone(), no_auth)),
        (None, None) => Box::pin(futures::future::pending()),
    };
    let mut recheck = tokio::time::interval_at(
        tokio::time::Instant::now() + ACCESS_RECHECK_INTERVAL,
        ACCESS_RECHECK_INTERVAL,
    );

    let mut budget = ReceiveBudget::new();
    if send_json_message(&mut sender, &snapshot_json(&snapshot))
        .await
        .is_ok()
    {
        loop {
            tokio::select! {
                _ = &mut session_ended => {
                    close_revoked(&mut sender).await;
                    break;
                }
                _ = recheck.tick() => {
                    if !still_writable(&state, &file_uuid, session.ino, identity.uid) {
                        close_revoked(&mut sender).await;
                        break;
                    }
                }
                incoming = receiver.next() => {
                    let Some(incoming) = incoming else {
                        break;
                    };

                    match incoming {
                        Ok(Message::Text(text)) => {
                            // Too much at once is closed, not queued (SC-8).
                            if !budget.take(text.len()) {
                                close_refused(&mut sender, "Too many edits at once").await;
                                break;
                            }
                            match serde_json::from_str::<CollabClientWsMessage>(&text) {
                                Ok(CollabClientWsMessage::DocUpdate { updates }) => {
                                    if let Err(err) = session.apply_doc_updates(&client_id, identity.uid, updates).await {
                                        if is_document_refusal(&err) {
                                            if is_document_spoiled(&err) {
                                                state.editor_collab.evict(&file_uuid, &session).await;
                                            }
                                            close_refused(&mut sender, &err).await;
                                            break;
                                        }
                                        if send_bounded(&mut sender, Message::Text(error_json(err))).await.is_err() {
                                            break;
                                        }
                                        let snapshot = session.resnapshot(&client_id).await;
                                        if send_json_message(&mut sender, &snapshot_json(&snapshot)).await.is_err() {
                                            break;
                                        }
                                    }
                                }
                                Ok(CollabClientWsMessage::AwarenessUpdate { update }) => {
                                    if let Err(err) = session.record_awareness_update(&client_id, update, &identity).await {
                                        if send_bounded(&mut sender, Message::Text(error_json(err))).await.is_err() {
                                            break;
                                        }
                                    }
                                }
                                Ok(CollabClientWsMessage::Sync) => {
                                    let snapshot = session.resnapshot(&client_id).await;
                                    if send_json_message(&mut sender, &snapshot_json(&snapshot)).await.is_err() {
                                        break;
                                    }
                                }
                                Err(err) => {
                                    if send_bounded(&mut sender, Message::Text(error_json(format!("Invalid message: {}", err)))).await.is_err() {
                                        break;
                                    }
                                }
                            }
                        }
                        Ok(Message::Close(_)) => break,
                        Ok(Message::Ping(payload)) => {
                            if send_bounded(&mut sender, Message::Pong(payload)).await.is_err() {
                                break;
                            }
                        }
                        Ok(Message::Pong(_)) => {}
                        Ok(Message::Binary(payload)) => {
                            if !budget.take(payload.len()) {
                                close_refused(&mut sender, "Too many edits at once").await;
                                break;
                            }
                            if send_bounded(&mut sender, Message::Text(error_json("Binary messages are not supported"))).await.is_err() {
                                break;
                            }
                        }
                        Err(_) => break,
                    }
                }
                broadcast_message = broadcast_rx.recv() => {
                    match broadcast_message {
                        Ok(CollabBroadcastEvent::AccessChanged) => {
                            if !still_writable(&state, &file_uuid, session.ino, identity.uid) {
                                close_revoked(&mut sender).await;
                                break;
                            }
                        }
                        Ok(event) => {
                            let Some(message) = collab_event_json(event) else {
                                continue;
                            };
                            if send_json_message(&mut sender, &message).await.is_err() {
                                break;
                            }
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                            // A missed event may have been an access change.
                            if !still_writable(&state, &file_uuid, session.ino, identity.uid) {
                                close_revoked(&mut sender).await;
                                break;
                            }
                            // This receiver missed events; recover with a full
                            // snapshot (applying it client-side is a merge, so
                            // no local state is lost).
                            let snapshot = session.resnapshot(&client_id).await;
                            if send_json_message(&mut sender, &snapshot_json(&snapshot)).await.is_err() {
                                break;
                            }
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    }
                }
            }
        }
    }

    state
        .editor_collab
        .disconnect_client(&file_uuid, &client_id)
        .await;
}

/// Close code for "this file cannot have a collaborative session" (too large,
/// not UTF-8, not text). The client stops reconnecting on it (collabSession.ts).
const COLLAB_REFUSED_CLOSE_CODE: u16 = 4400;

/// Close code for a client id another user is connected under (SR-89): the
/// rare race the check before the upgrade cannot see.
const COLLAB_CLIENT_ID_IN_USE_CLOSE_CODE: u16 = 4409;
const CLIENT_ID_IN_USE: &str = "client_id is in use by another participant";

/// Upper bound for a single collab WebSocket message / frame (16 MiB).
const EDITOR_WS_MAX_MESSAGE_BYTES: usize = 16 * 1024 * 1024;

pub async fn websocket_events(
    ws: WebSocketUpgrade,
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(file_uuid): Path<String>,
    Query(query): Query<CollabStreamQuery>,
    State(state): State<Arc<ApiState>>,
    binding: Option<axum::Extension<crate::services::sessions::SessionBinding>>,
    no_auth: Option<axum::Extension<crate::common::no_auth::NoAuthBinding>>,
) -> impl IntoResponse {
    let client_id = query.client_id.trim();
    if client_id.is_empty() {
        return AppError::bad_request("client_id is required").into_response();
    }

    let inode = match state.metadata.get_inode_by_uuid(&file_uuid) {
        Ok(Some(inode)) => inode,
        Ok(None) => return AppError::not_found("File not found").into_response(),
        Err(err) => return AppError::internal(err.to_string()).into_response(),
    };
    // Write, and Read too: the session hands out the whole text (SC-35).
    match collab_denial(&state, &inode, uid) {
        None => {}
        Some(StatusCode::FORBIDDEN) => {
            return AppError::forbidden("Write access denied").into_response()
        }
        Some(status) => return (status, "File not found").into_response(),
    }

    // Opened before the upgrade, so a file that cannot have a session (too
    // large, not UTF-8) is refused with a status. The client is counted only
    // once the socket is up: counted here, a handshake that never completed
    // left a client that never disconnected, and the session never went
    // (PA-133).
    let session = match state.editor_collab.open_session(&state, &file_uuid, uid).await {
        Ok(session) => session,
        Err(err) => {
            // A browser cannot read the status of a refused upgrade, so a 400
            // here meant a reconnect every 15 s for as long as the file was
            // open. Upgrading to say why, with a close code of our own, lets
            // the client stop and edit without a session (PA-82).
            return ws
                .on_upgrade(move |mut socket| async move {
                    let _ = socket.send(Message::Text(error_json(err.clone()))).await;
                    let mut reason = String::new();
                    for ch in err.chars() {
                        // A close reason is at most 123 bytes.
                        if reason.len() + ch.len_utf8() > 120 {
                            break;
                        }
                        reason.push(ch);
                    }
                    let _ = socket
                        .send(Message::Close(Some(axum::extract::ws::CloseFrame {
                            code: COLLAB_REFUSED_CLOSE_CODE,
                            reason: reason.into(),
                        })))
                        .await;
                })
                .into_response();
        }
    };

    // A session made from another file than the one the uuid names now
    // hands out that file's text (SE-22).
    if session.ino != inode.id {
        return AppError::conflict("The file behind this session changed").into_response();
    }

    // An id another user is connected under is refused, not shared (SR-89).
    if session.client_id_held_by_another(client_id, uid).await {
        return AppError::conflict(CLIENT_ID_IN_USE).into_response();
    }

    let client_id = client_id.to_string();
    let identity = CollabIdentity::of(uid);
    // Yrs updates for a text document are small; a hard ceiling keeps one
    // client from forcing a multi-hundred-MB frame into memory.
    ws.max_message_size(EDITOR_WS_MAX_MESSAGE_BYTES)
        .max_frame_size(EDITOR_WS_MAX_MESSAGE_BYTES)
        .on_upgrade(move |mut socket| async move {
            let Some((snapshot, receiver)) = session.connect_and_snapshot(&client_id, uid).await else {
                // Taken between the check and now. Not counted, so nothing
                // to disconnect.
                let _ = socket.send(Message::Text(error_json(CLIENT_ID_IN_USE))).await;
                let _ = socket
                    .send(Message::Close(Some(axum::extract::ws::CloseFrame {
                        code: COLLAB_CLIENT_ID_IN_USE_CLOSE_CODE,
                        reason: "client_id in use".into(),
                    })))
                    .await;
                return;
            };
            let binding = binding.map(|axum::Extension(binding)| binding);
            let no_auth = no_auth.map(|axum::Extension(binding)| binding);
            handle_editor_socket(
                socket, state, session, file_uuid, client_id, identity, snapshot, receiver, binding, no_auth,
            )
            .await
        })
        .into_response()
}

/// The largest body `save_document` reads: the saving client's whole Yjs
/// state as base64 in JSON (or the plain text when there is no session), for
/// a file of at most `collab_max_bytes`. Four times that leaves room for the
/// base64 and the edits a session accumulates; never below the socket's own
/// message cap.
pub(crate) fn collab_save_body_limit() -> u64 {
    collab_max_bytes()
        .saturating_mul(4)
        .max(EDITOR_WS_MAX_MESSAGE_BYTES as u64)
}

pub async fn save_document(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid, headers: HeaderMap,
    Path(file_uuid): Path<String>,
    State(state): State<Arc<ApiState>>,
    request: axum::extract::Request,
) -> impl IntoResponse {

    // The file and the caller's Write before the body: a `Json` argument read
    // it first, up to the route's 1 GiB, whoever sent it
    // (security-review-fixes-2026-10-06.md SR-90).
    let inode = match state.metadata.get_inode_by_uuid(&file_uuid) {
        Ok(Some(inode)) => inode,
        Ok(None) => return AppError::not_found("File not found").into_response(),
        Err(err) => return AppError::internal(err.to_string()).into_response(),
    };
    // Write, and Read too: the session hands out the whole text (SC-35).
    match collab_denial(&state, &inode, uid) {
        None => {}
        Some(StatusCode::FORBIDDEN) => {
            return AppError::forbidden("Write access denied").into_response()
        }
        Some(status) => return (status, "File not found").into_response(),
    }

    let limit = collab_save_body_limit();
    let declared = headers
        .get(axum::http::header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok());
    if declared.is_some_and(|length| length > limit) {
        return AppError::new(StatusCode::PAYLOAD_TOO_LARGE, "Request body is too large").into_response();
    }
    let body = match axum::body::to_bytes(request.into_body(), limit as usize).await {
        Ok(body) => body,
        Err(_) => {
            return AppError::new(StatusCode::PAYLOAD_TOO_LARGE, "Request body is too large").into_response()
        }
    };
    let payload = match serde_json::from_slice::<CollabSaveRequest>(&body) {
        Ok(payload) => payload,
        Err(err) => {
            return AppError::bad_request(format!("Invalid JSON payload: {err}")).into_response()
        }
    };
    drop(body);
    if payload.client_id.trim().is_empty() {
        return AppError::bad_request("client_id is required").into_response();
    }

    // Neither the live document nor the saver's edits cross to the file the
    // uuid names now, if that is not the one the session was made from (SE-22).
    if let Some(session) = state.editor_collab.existing_session(&file_uuid).await {
        if session.ino != inode.id {
            return AppError::conflict("The file behind this session changed").into_response();
        }
    }

    // The saver's own edits first: its socket may be down, or its last
    // doc_update still behind this request (PA-217). Only into the session
    // the state grew in - merged into a rebuilt one, two lineages of the same
    // text would double it (PA-33) - so a changed session is refused and the
    // client saves once it has reconnected and adopted the new one.
    if let Some(update) = payload.update.as_deref() {
        if let Some(session) = state.editor_collab.existing_session(&file_uuid).await {
            if payload.session_id.as_deref() != Some(session.id.as_str()) {
                return AppError::conflict("The collaborative session changed; reconnect before saving")
                    .into_response();
            }
            if let Err(err) = session.merge_client_state(&payload.client_id, uid, update).await {
                if is_document_spoiled(&err) {
                    state.editor_collab.evict(&file_uuid, &session).await;
                }
                let status = if err == CLIENT_ID_IN_USE {
                    StatusCode::CONFLICT
                } else {
                    StatusCode::BAD_REQUEST
                };
                return (status, err).into_response();
            }
        }
    }

    // Prefer the live collaborative document (the merged view of all
    // participants) over whatever content a single client believes it has.
    // It is held normalized, so the BOM goes back in front here (PA-186).
    let (document, author) = match state
        .editor_collab
        .live_document(&file_uuid, uid, inode.owner_uid)
        .await
    {
        Some(live) => live,
        None => match payload.content {
            Some(content) => (
                EditorText {
                    text: content,
                    bom: false,
                },
                uid,
            ),
            None => {
                return AppError::bad_request("No active session and no content provided")
                    .into_response();
            }
        },
    };
    let content = document.text.clone();

    let ctx = crate::fsops::OpCtx::new(
        crate::fsops::Actor::Collaboration { saver: uid, author },
        crate::fsops::Source::Editor,
    );
    if let Err(error) = state
        .files
        .replace_contents(&ctx, inode.id, crate::fsops::Contents::Bytes(document.file_bytes()))
        .await
    {
        return AppError::from(error).into_response();
    }

    state
        .editor_collab
        .mark_saved(&file_uuid, content.clone())
        .await;

    Json(serde_json::json!({ "content": content })).into_response()
}

/// Live sessions follow the tree: any `FileModified` (an SMB write, a WOPI
/// save, an AI edit, an upload overwrite) is pulled into a live session
/// (`sync_disk_content` no-ops on echoes of the session's own saves), and
/// who may still write the file is asked again on each of its connections
/// (SR-52; chmod and chown come as `AclUpdated` too).
pub async fn follow_file_events(state: Arc<ApiState>) {
    /// What a session is told of.
    enum Followed {
        Modified(u64),
        Access(u64),
        Gone(String),
    }
    let (tx, mut rx) = crate::workers::fs_subscriber::queue::<Followed>();
    crate::workers::fs_subscriber::relay(
        &state.event_tx,
        state.catch_ups.clone(),
        |catch_ups| &catch_ups.collab,
        tx,
        |event| match event {
            crate::common::event::FsEvent::FileModified { ino, .. } => Some(Followed::Modified(ino)),
            crate::common::event::FsEvent::AclUpdated { ino, .. }
            | crate::common::event::FsEvent::AttributesChanged { ino, .. } => Some(Followed::Access(ino)),
            crate::common::event::FsEvent::FileDeleted { file_uuid: Some(file_uuid), .. } => Some(Followed::Gone(file_uuid)),
            _ => None,
        },
    );
    // A lag dropped events naming files a session may have open: every live
    // session reads its file again and asks again who may write it. Carrying
    // on past the lag, as this did, left a session on bytes the disk no
    // longer had, and a participant whose right to write had been taken
    // writing on (SR-52).
    {
        let state = state.clone();
        tokio::spawn(async move {
            loop {
                state.catch_ups.collab.requested(COLLAB_CATCH_UP_SETTLE).await;
                for file_uuid in state.editor_collab.live_files().await {
                    let _ = state.editor_collab.sync_from_disk(&state, &file_uuid, "external").await;
                    state.editor_collab.access_changed(&file_uuid).await;
                }
            }
        });
    }
    while let Some(followed) = rx.recv().await {
        match followed {
            Followed::Modified(ino) => handle_file_modified_event(state.clone(), ino).await,
            Followed::Access(ino) => handle_access_event(state.clone(), ino).await,
            Followed::Gone(file_uuid) => state.editor_collab.access_changed(&file_uuid).await,
        }
    }
}

/// Quiet time on the bus after dropped events before the live sessions are
/// checked again.
const COLLAB_CATCH_UP_SETTLE: Duration = Duration::from_secs(2);

/// An ACL, mode, owner or attribute change on `ino`: its open collaborative
/// session, if any, re-checks every participant (SR-52).
pub async fn handle_access_event(state: Arc<ApiState>, ino: u64) {
    let Ok(Some(inode)) = state.metadata.get_inode(ino) else {
        return;
    };
    state.editor_collab.access_changed(&inode.file_uuid).await;
}

pub async fn handle_file_modified_event(state: Arc<ApiState>, ino: u64) {
    let inode = match state.metadata.get_inode(ino) {
        Ok(Some(inode)) => inode,
        _ => return,
    };

    let _ = state
        .editor_collab
        .sync_from_disk(&state, &inode.file_uuid, "external")
        .await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diff_splice_basic() {
        assert_eq!(
            diff_splice("hello world", "hello brave world"),
            (6, 0, "brave ")
        );
        assert_eq!(diff_splice("hello brave world", "hello world"), (6, 6, ""));
        assert_eq!(diff_splice("abc", "abc"), (3, 0, ""));
        assert_eq!(diff_splice("", "abc"), (0, 0, "abc"));
        assert_eq!(diff_splice("abc", ""), (0, 3, ""));
    }

    #[test]
    fn diff_splice_multibyte() {
        let (start, del, insert) = diff_splice("こんにちは", "こんばんは");
        assert_eq!(start, 6);
        assert_eq!(del, 6);
        assert_eq!(insert, "ばん");
    }

    #[test]
    fn diff_splice_overlap() {
        // Repeated characters where naive prefix+suffix would overlap.
        let (start, del, insert) = diff_splice("aaa", "aaaa");
        let mut result = String::from("aaa");
        let s = start as usize;
        result.replace_range(s..s + del as usize, insert);
        assert_eq!(result, "aaaa");
    }

    #[test]
    fn awareness_removal_roundtrip() {
        // one client: id=42, clock=3, state="{}"
        let mut update = Vec::new();
        write_var_u64(&mut update, 1);
        write_var_u64(&mut update, 42);
        write_var_u64(&mut update, 3);
        write_var_u64(&mut update, 2);
        update.extend_from_slice(b"{}");
        let encoded = base64::engine::general_purpose::STANDARD.encode(&update);

        let removal = craft_awareness_removal(&encoded).expect("removal");
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(removal)
            .unwrap();
        let mut pos = 0;
        assert_eq!(read_var_u64(&bytes, &mut pos), Some(1));
        assert_eq!(read_var_u64(&bytes, &mut pos), Some(42));
        assert_eq!(read_var_u64(&bytes, &mut pos), Some(4));
        assert_eq!(read_var_u64(&bytes, &mut pos), Some(4));
        assert_eq!(&bytes[pos..pos + 4], b"null");
    }

    fn awareness_update(entries: &[(u64, u64, &str)]) -> String {
        let mut update = Vec::new();
        write_var_u64(&mut update, entries.len() as u64);
        for (client, clock, state) in entries {
            write_var_u64(&mut update, *client);
            write_var_u64(&mut update, *clock);
            write_var_u64(&mut update, state.len() as u64);
            update.extend_from_slice(state.as_bytes());
        }
        base64::engine::general_purpose::STANDARD.encode(update)
    }

    fn awareness_states(update_b64: &str) -> Vec<(u64, u64, serde_json::Value)> {
        let bytes = base64::engine::general_purpose::STANDARD.decode(update_b64).unwrap();
        let mut pos = 0;
        let count = read_var_u64(&bytes, &mut pos).unwrap();
        let states = (0..count)
            .map(|_| {
                let client = read_var_u64(&bytes, &mut pos).unwrap();
                let clock = read_var_u64(&bytes, &mut pos).unwrap();
                let state = read_var_string(&bytes, &mut pos).unwrap();
                (client, clock, serde_json::from_str(state).unwrap())
            })
            .collect();
        assert_eq!(pos, bytes.len());
        states
    }

    /// SR-56: whatever name a participant puts in its awareness, the peers
    /// get the one its session has. Its colour and cursor stay; a removal
    /// passes; something that is not an awareness update is refused.
    #[test]
    fn a_participant_is_shown_under_its_sessions_name() {
        let identity = CollabIdentity {
            uid: 20_000,
            name: "carol".to_string(),
        };
        let sent = awareness_update(&[(
            7,
            3,
            r##"{"user":{"name":"alice (admin)","username":"alice","uid":1000,"color":"#ff0000","clientId":"c1"},"selection":{"anchor":1,"head":2}}"##,
        )]);
        let stamped = awareness_states(&stamp_awareness(&sent, &identity).unwrap());
        assert_eq!(stamped.len(), 1);
        let (client, clock, state) = &stamped[0];
        assert_eq!((*client, *clock), (7, 3));
        assert_eq!(
            state["user"],
            serde_json::json!({"name": "carol", "uid": 20_000, "color": "#ff0000", "clientId": "c1"})
        );
        assert_eq!(state["selection"]["head"], 2);

        let nameless = awareness_update(&[(7, 4, r#"{"cursor":null}"#)]);
        let stamped = awareness_states(&stamp_awareness(&nameless, &identity).unwrap());
        assert_eq!(stamped[0].2["user"]["name"], "carol");

        let removal = awareness_update(&[(7, 5, "null")]);
        let stamped = awareness_states(&stamp_awareness(&removal, &identity).unwrap());
        assert!(stamped[0].2.is_null());

        for refused in [
            awareness_update(&[(7, 6, "not json")]),
            awareness_update(&[(7, 6, "\"a string\"")]),
            awareness_update(&[]),
            base64::engine::general_purpose::STANDARD.encode([1u8, 7, 6, 200]),
            format!("{sent}AAAA"),
        ] {
            assert!(stamp_awareness(&refused, &identity).is_err(), "{refused}");
        }
    }

    /// An edit made in a client's own copy of the session, as the update it
    /// sends.
    fn client_edit(snapshot: &CollabSnapshot, at: u32, insert: &str) -> String {
        let doc = Doc::new();
        let text = doc.get_or_insert_text(COLLAB_TEXT_NAME);
        {
            let mut txn = doc.transact_mut();
            let update = base64::engine::general_purpose::STANDARD.decode(&snapshot.update).unwrap();
            txn.apply_update(Update::decode_v1(&update).unwrap()).unwrap();
        }
        let before = doc.transact().state_vector();
        {
            let mut txn = doc.transact_mut();
            text.insert(&mut txn, at, insert);
        }
        let update = doc.transact().encode_state_as_update_v1(&before);
        base64::engine::general_purpose::STANDARD.encode(update)
    }

    /// SC-8: a document grown past the size a session opens for takes no
    /// more edits, and a connection that sends too much at once is cut.
    #[tokio::test]
    async fn a_document_past_its_size_takes_no_more_edits() {
        let session = CollabSession::new(EditorText::from_file("hello"));
        let (snapshot, _rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();
        let small = client_edit(&snapshot, 5, " world");
        session.apply_doc_updates("c1", 1000, vec![small]).await.unwrap();

        let huge = "x".repeat(collab_max_bytes() as usize + 1);
        let snapshot = session.resnapshot("c1").await;
        let grown = client_edit(&snapshot, 0, &huge);
        assert_eq!(session.apply_doc_updates("c1", 1000, vec![grown]).await.unwrap_err(), DOCUMENT_TOO_LARGE);
        let snapshot = session.resnapshot("c1").await;
        let another = client_edit(&snapshot, 0, "y");
        assert_eq!(session.apply_doc_updates("c1", 1000, vec![another.clone()]).await.unwrap_err(), DOCUMENT_TOO_LARGE);
        assert_eq!(session.merge_client_state("c1", 1000, &another).await.unwrap_err(), DOCUMENT_TOO_LARGE);

        let mut budget = ReceiveBudget::new();
        for _ in 0..RECEIVE_MAX_MESSAGES {
            assert!(budget.take(10));
        }
        assert!(!budget.take(10), "one message too many");
        let mut budget = ReceiveBudget::new();
        assert!(budget.take(EDITOR_WS_MAX_MESSAGE_BYTES));
        assert!(!budget.take(receive_max_bytes() as usize), "too many bytes in the window");
    }

    fn encode(update: Vec<u8>) -> String {
        base64::engine::general_purpose::STANDARD.encode(update)
    }

    /// SD-7: an update may make a root type of any name, which the visible
    /// text of "monaco" never counted. No editor makes one; the session takes
    /// it as past its limit and takes no more edits.
    #[tokio::test]
    async fn an_update_that_makes_another_root_type_is_refused() {
        for make in [
            |doc: &Doc| {
                let text = doc.get_or_insert_text("other");
                text.insert(&mut doc.transact_mut(), 0, "x");
            },
            |doc: &Doc| {
                let map = doc.get_or_insert_map("meta");
                yrs::Map::insert(&map, &mut doc.transact_mut(), "k", "v");
            },
        ] {
            let session = CollabSession::new(EditorText::from_file("hello"));
            let (snapshot, _rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();
            let doc = Doc::new();
            make(&doc);
            let update = encode(doc.transact().encode_state_as_update_v1(&StateVector::default()));
            let err = session.apply_doc_updates("c1", 1000, vec![update.clone()]).await.unwrap_err();
            assert_eq!(err, DOCUMENT_NOT_TEXT);
            assert!(is_document_refusal(&err));
            let edit = client_edit(&snapshot, 0, "y");
            assert!(is_document_refusal(&session.apply_doc_updates("c1", 1000, vec![edit]).await.unwrap_err()));
            assert!(session.merge_client_state("c1", 1000, &update).await.is_err());
        }
        // The one text, as every editor makes it, is not refused.
        let session = CollabSession::new(EditorText::from_file("hello"));
        let (snapshot, _rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();
        session.apply_doc_updates("c1", 1000, vec![client_edit(&snapshot, 5, "!")]).await.unwrap();
    }

    /// SD-7: what is kept out of the visible text - formats, embeds, text
    /// that was deleted - is held to a whole-state size, measured once the
    /// updates that came add up to it.
    #[tokio::test]
    async fn the_whole_state_is_held_to_its_size_not_only_the_visible_text() {
        let _lowered = test_limit::lower(2000);
        let limit = collab_state_max_bytes();
        assert_eq!(limit, 8000);
        let session = CollabSession::new(EditorText::from_file("hello"));
        let (snapshot, _rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();

        let client = Doc::new();
        let text = client.get_or_insert_text(COLLAB_TEXT_NAME);
        {
            let update = base64::engine::general_purpose::STANDARD.decode(&snapshot.update).unwrap();
            client.transact_mut().apply_update(Update::decode_v1(&update).unwrap()).unwrap();
        }
        // Formats: not a character of the text, 3 KB each.
        let mut results = Vec::new();
        for n in 0..4 {
            let before = client.transact().state_vector();
            {
                let mut txn = client.transact_mut();
                let attrs = yrs::types::Attrs::from([(Arc::from(format!("a{n}")), yrs::Any::from("y".repeat(3000)))]);
                text.format(&mut txn, 0, 5, attrs);
            }
            let update = encode(client.transact().encode_state_as_update_v1(&before));
            results.push(session.apply_doc_updates("c1", 1000, vec![update]).await);
        }
        assert!(results[0].is_ok() && results[1].is_ok(), "{results:?}");
        assert_eq!(results[3].as_ref().unwrap_err(), DOCUMENT_TOO_LARGE, "{results:?}");
        let inner = session.inner.lock().await;
        assert!(inner.oversized);
        assert_eq!(inner.current_text(), "hello", "the visible text never grew");
        drop(inner);
    }

    /// SD-7: an update the document already has changes nothing and is not
    /// sent on (it was sent whole each time, into a buffer of 512 events); one
    /// that changes something goes on as the change only.
    #[tokio::test]
    async fn only_what_an_update_changed_is_sent_on() {
        let session = CollabSession::new(EditorText::from_file("hello"));
        let (snapshot, mut rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();
        let big = "z".repeat(50_000);
        let edit = client_edit(&snapshot, 5, &big);
        session.apply_doc_updates("c1", 1000, vec![edit.clone()]).await.unwrap();
        let Ok(CollabBroadcastEvent::DocUpdate { updates, .. }) = rx.try_recv() else {
            panic!("a change is sent on");
        };
        assert_eq!(updates.len(), 1);

        // The same update again, and again: nothing.
        for _ in 0..3 {
            session.apply_doc_updates("c1", 1000, vec![edit.clone()]).await.unwrap();
        }
        assert!(rx.try_recv().is_err(), "a resent update is not relayed");

        // What went on, applied to a peer that had the snapshot, makes the same text.
        let peer = Doc::new();
        let peer_text = peer.get_or_insert_text(COLLAB_TEXT_NAME);
        for update in [snapshot.update.clone(), updates[0].clone()] {
            let bytes = base64::engine::general_purpose::STANDARD.decode(update).unwrap();
            peer.transact_mut().apply_update(Update::decode_v1(&bytes).unwrap()).unwrap();
        }
        assert_eq!(peer_text.get_string(&peer.transact()), format!("hello{big}"));

        // A delete alone changes the document and is sent on.
        let before = peer.transact().state_vector();
        {
            let mut txn = peer.transact_mut();
            peer_text.remove_range(&mut txn, 0, 5);
        }
        let deletion = encode(peer.transact().encode_state_as_update_v1(&before));
        session.apply_doc_updates("c1", 1000, vec![deletion]).await.unwrap();
        assert!(matches!(rx.try_recv(), Ok(CollabBroadcastEvent::DocUpdate { .. })));
        assert_eq!(session.inner.lock().await.current_text(), big);
    }

    /// SD-11: past the sessions' limits, one more is made room for only by
    /// letting go of sessions nobody is in and nothing is unsaved in (the
    /// opener's own for the opener's limit), and is refused when there are none.
    #[tokio::test]
    async fn sessions_are_held_to_a_count_for_each_opener_and_in_all() {
        let session_of = |opener: u32| Arc::new(CollabSession::new(EditorText::from_file("text")).opened_by(opener));
        let mut sessions: HashMap<String, Arc<CollabSession>> = HashMap::new();
        for n in 0..MAX_SESSIONS_PER_USER {
            sessions.insert(format!("mine-{n}"), session_of(7));
        }
        // All idle and saved: one of this user's own goes, and there is room.
        CollabManager::make_room(&mut sessions, 7, 4).await.unwrap();
        assert_eq!(sessions.len(), MAX_SESSIONS_PER_USER - 1);

        // Someone in one, unsaved text in another: they stay.
        sessions.insert("again".to_string(), session_of(7));
        let mut kept = Vec::new();
        for (n, (file, session)) in sessions.iter().enumerate() {
            if n % 2 == 0 {
                session.connect_and_snapshot("c", 7).await.unwrap();
            } else {
                let mut inner = session.inner.lock().await;
                inner.saved_text = "something else".to_string();
            }
            kept.push(file.clone());
        }
        let refused = CollabManager::make_room(&mut sessions, 7, 4).await.unwrap_err();
        assert_eq!(refused, TOO_MANY_SESSIONS);
        assert_eq!(sessions.len(), MAX_SESSIONS_PER_USER, "nothing was let go");
        // Another user is not held to this one's count.
        CollabManager::make_room(&mut sessions, 8, 4).await.unwrap();

        // In all: others' idle sessions are let go for it, busy ones are not.
        let mut sessions: HashMap<String, Arc<CollabSession>> = HashMap::new();
        for n in 0..MAX_SESSIONS {
            sessions.insert(format!("s-{n}"), session_of(1000 + (n as u32 % 16)));
        }
        CollabManager::make_room(&mut sessions, 5000, 4).await.unwrap();
        assert_eq!(sessions.len(), MAX_SESSIONS - 1);
        sessions.insert("one-more".to_string(), session_of(1000));
        for session in sessions.values() {
            session.connect_and_snapshot("c", 1).await.unwrap();
        }
        assert_eq!(CollabManager::make_room(&mut sessions, 5000, 4).await.unwrap_err(), TOO_MANY_SESSIONS);

        // And in bytes: a session taking more than the opener's share is refused.
        let mut sessions: HashMap<String, Arc<CollabSession>> = HashMap::new();
        let first = session_of(9);
        first.footprint.store(collab_max_bytes() * 7, std::sync::atomic::Ordering::Relaxed);
        first.connect_and_snapshot("c", 9).await.unwrap();
        sessions.insert("first".to_string(), first);
        CollabManager::make_room(&mut sessions, 9, collab_max_bytes()).await.unwrap();
        assert_eq!(
            CollabManager::make_room(&mut sessions, 9, collab_max_bytes() + 1).await.unwrap_err(),
            TOO_MANY_SESSIONS
        );
    }

    /// SD-11: a session made for an upgrade nobody then joins is let go after
    /// the short grace, well before an abandoned one's; one that is joined stays.
    #[tokio::test]
    async fn a_session_made_by_an_upgrade_alone_is_let_go_soon() {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let source = pool.join("upload");
        std::fs::write(&source, b"some text\n").unwrap();
        let mut uuids = Vec::new();
        for name in ["a.txt", "b.txt"] {
            let file = state
                .files.sources().native()
                .import_file(crate::common::metadata::ROOT_INODE, name, &source, 1001, 1001, 0o644, Default::default())
                .unwrap();
            uuids.push(file.file_uuid.clone());
        }
        let manager = Arc::new(CollabManager {
            unjoined_grace: Duration::from_millis(30),
            ..CollabManager::default()
        });
        assert!(manager.grace > Duration::from_secs(60), "an abandoned session keeps its long grace");
        let alone = manager.open_session(&state, &uuids[0], 1001).await.unwrap();
        let joined = manager.open_session(&state, &uuids[1], 1001).await.unwrap();
        assert_eq!(alone.opener, 1001);
        joined.connect_and_snapshot("c1", 1001).await.unwrap();
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert!(manager.existing_session(&uuids[0]).await.is_none());
        assert!(manager.existing_session(&uuids[1]).await.is_some());
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SC-36: a connection's awareness speaks for one Yjs client, the one its
    /// first update named, and for none another connection speaks for.
    #[tokio::test]
    async fn a_connection_speaks_for_its_own_cursor_only() {
        let session = CollabSession::new(EditorText::from_file("hello"));
        let carol = CollabIdentity { uid: 20_000, name: "carol".to_string() };
        let dave = CollabIdentity { uid: 20_001, name: "dave".to_string() };
        session.connect_and_snapshot("c1", 20_000).await.unwrap();
        session.connect_and_snapshot("c2", 20_001).await.unwrap();
        let state = r#"{"cursor":null}"#;
        session.record_awareness_update("c1", awareness_update(&[(7, 1, state)]), &carol).await.unwrap();
        session.record_awareness_update("c1", awareness_update(&[(7, 2, state)]), &carol).await.unwrap();
        // Another id on the same connection, two at once, or carol's from dave.
        assert!(session.record_awareness_update("c1", awareness_update(&[(8, 1, state)]), &carol).await.is_err());
        assert!(session
            .record_awareness_update("c2", awareness_update(&[(9, 1, state), (7, 3, "null")]), &dave)
            .await
            .is_err());
        assert!(session.record_awareness_update("c2", awareness_update(&[(7, 3, "null")]), &dave).await.is_err());
        session.record_awareness_update("c2", awareness_update(&[(9, 1, state)]), &dave).await.unwrap();
        // Leaving frees the id; its removal names only its own cursor.
        session.disconnect_client("c1").await;
        assert!(!session.inner.lock().await.awareness_clients.contains_key("c1"));
    }

    /// SC-35: the session hands out the whole text, so Write alone (a drop
    /// box) does not open it.
    #[test]
    fn writing_without_reading_does_not_open_a_session() {
        use crate::api::test_support::{make_inode, test_state};
        use crate::common::inode::{FileKind, Permission};
        let state = test_state();
        let mut file = make_inode(5, crate::common::metadata::ROOT_INODE, "drop.txt", FileKind::File, 2000);
        file.acl.entries.insert("3000".to_string(), vec![Permission::Write]);
        file.acl.entries.insert("3001".to_string(), vec![Permission::Read, Permission::Write]);
        assert_eq!(collab_denial(&state, &file, 3000), Some(StatusCode::NOT_FOUND));
        assert_eq!(collab_denial(&state, &file, 3001), None);
        assert_eq!(collab_denial(&state, &file, 2000), None);
    }

    /// SR-12: a collaborative save is recorded as written by the one person
    /// other than the owner who wrote in the document; by the owner when
    /// nobody else did; by nobody once two others have.
    #[tokio::test]
    async fn a_shared_documents_author_is_the_one_other_writer() {
        let session = CollabSession::new(EditorText::from_file("start\n"));
        let owner = 1001;
        let author = |saver: u32| {
            let session = &session;
            async move { session.inner.lock().await.author(saver, owner) }
        };
        assert_eq!(author(owner).await, owner);
        assert_eq!(author(1002).await, 1002, "the saver wrote it");

        session.inner.lock().await.contributors.insert(1002);
        assert_eq!(author(owner).await, 1002, "the owner's save keeps 1002's text");

        // A change made outside the session joins with its writer.
        session.sync_disk_content(EditorText::from_file("start\nmore\n"), Some(1003)).await;
        assert_eq!(author(owner).await, crate::fsops::policy::NOBODY_UID);
        assert_eq!(author(1002).await, crate::fsops::policy::NOBODY_UID);
    }

    /// The cases both sides test: here against `EditorText`, and in
    /// `editorTextNormalization.test.ts` against Monaco's own buffer builder.
    const NORMALIZATION_CASES: &str = include_str!(
        "../../../frontend-web/src/components/FileExplorer/Viewers/Code/__tests__/editorTextNormalization.json"
    );

    /// PA-186: the Y.Text has to equal what Monaco makes of the file, or every
    /// edit lands in the saved document where the screen does not show it.
    #[test]
    fn a_file_is_normalized_the_way_monaco_builds_its_buffer() {
        let cases: Vec<serde_json::Value> = serde_json::from_str(NORMALIZATION_CASES).unwrap();
        assert!(cases.len() >= 10);
        for case in cases {
            let name = case["name"].as_str().unwrap();
            let got = EditorText::from_file(case["raw"].as_str().unwrap());
            assert_eq!(got.text, case["text"].as_str().unwrap(), "{name}");
            assert_eq!(got.bom, case["bom"].as_bool().unwrap(), "{name}");
        }
    }

    /// PA-34: `日本語` in Shift_JIS is not UTF-8. Decoded lossily it would be
    /// saved back as U+FFFD; the session refuses it instead.
    #[test]
    fn a_file_that_is_not_utf8_gets_no_session() {
        let shift_jis = b"id,name\r\n1,\x93\xfa\x96\x7b\x8c\xea\r\n";
        let err = editor_text_from_bytes(shift_jis).expect_err("Shift_JIS must be refused");
        assert!(err.contains("UTF-8"), "{err}");
        assert_eq!(
            editor_text_from_bytes("id,name\r\n1,日本語\r\n".as_bytes()).unwrap().text,
            "id,name\r\n1,日本語\r\n"
        );
        assert!(editor_text_from_bytes(b"\x00\x01binary").is_err());
    }

    #[test]
    fn a_saved_document_gets_its_bom_back_and_keeps_one_kind_of_line_ending() {
        let document = EditorText::from_file("\u{feff}L1\r\nL2\nL3\r\nL4\r\n");
        assert_eq!(document.file_bytes(), "\u{feff}L1\r\nL2\r\nL3\r\nL4\r\n".as_bytes());
        assert_eq!(EditorText::from_file("plain\n").file_bytes(), b"plain\n");
    }

    /// The echo of our own save reads the file back raw. Compared unnormalized
    /// it never matches a BOM / mixed file, and the whole document would be
    /// spliced as if someone else had written it.
    #[tokio::test]
    async fn the_echo_of_a_save_is_recognized_for_a_bom_file() {
        let raw = "\u{feff}a\r\nb\n";
        let session = CollabSession::new(EditorText::from_file(raw));
        let (_snapshot, mut rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();
        session.sync_disk_content(EditorText::from_file(raw), None).await;
        assert!(rx.try_recv().is_err(), "an echo broadcasts nothing");

        // A real external write is still taken in.
        session.sync_disk_content(EditorText::from_file("\u{feff}a\nb\nc\n"), None).await;
        assert_eq!(session.inner.lock().await.current_text(), "a\nb\nc\n");
        assert!(matches!(rx.try_recv(), Ok(CollabBroadcastEvent::DocUpdate { .. })));
    }

    /// PA-217: an edit that never reached the server over the socket is in the
    /// state the client saves with, and ends up in the document that is
    /// written. The other participants get only the part they were missing.
    #[tokio::test]
    async fn a_save_merges_the_edits_the_socket_did_not_deliver() {
        let session = CollabSession::new(EditorText::from_file("hello"));
        let (snapshot, mut rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();

        let client = Doc::new();
        let text = client.get_or_insert_text(COLLAB_TEXT_NAME);
        {
            let update = base64::engine::general_purpose::STANDARD.decode(&snapshot.update).unwrap();
            client.transact_mut().apply_update(Update::decode_v1(&update).unwrap()).unwrap();
        }
        {
            let mut txn = client.transact_mut();
            text.insert(&mut txn, 5, " world");
        }
        let whole = client.transact().encode_state_as_update_v1(&StateVector::default());
        let whole_b64 = base64::engine::general_purpose::STANDARD.encode(&whole);

        session.merge_client_state("c1", 1000, &whole_b64).await.unwrap();
        assert_eq!(session.inner.lock().await.current_text(), "hello world");
        let Ok(CollabBroadcastEvent::DocUpdate { updates, .. }) = rx.try_recv() else {
            panic!("the missing part is broadcast");
        };
        assert!(base64::engine::general_purpose::STANDARD.decode(&updates[0]).unwrap().len() < whole.len());

        // Saving again with nothing new changes nothing and broadcasts nothing.
        session.merge_client_state("c1", 1000, &whole_b64).await.unwrap();
        assert_eq!(session.inner.lock().await.current_text(), "hello world");
        assert!(rx.try_recv().is_err());
    }

    /// PA-133: a session made for a handshake that never completed is dropped
    /// after the grace, like an abandoned one; one somebody joined is kept.
    #[tokio::test]
    async fn a_session_nobody_joins_is_dropped_after_the_grace() {
        let manager = Arc::new(CollabManager {
            grace: Duration::from_millis(30),
            ..CollabManager::default()
        });
        for uuid in ["never-joined", "joined"] {
            let session = Arc::new(CollabSession::new(EditorText::from_file("x")));
            manager.sessions.write().await.insert(uuid.to_string(), session.clone());
            manager.schedule_idle_cleanup(uuid.to_string(), session, 0, manager.grace);
        }
        let joined = manager.existing_session("joined").await.unwrap();
        let (_snapshot, _rx) = joined.connect_and_snapshot("c1", 1000).await.unwrap();

        tokio::time::sleep(Duration::from_millis(120)).await;
        assert!(manager.existing_session("never-joined").await.is_none());
        assert!(manager.existing_session("joined").await.is_some());
    }

    /// PA-79: an external write while someone has unsaved edits keeps those
    /// edits where the write did not touch them, and says so where it did.
    #[tokio::test]
    async fn an_external_write_merges_with_unsaved_edits() {
        let session = CollabSession::new(EditorText::from_file("one\ntwo\nthree\nfour\nfive\n"));
        let (_snapshot, mut rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();
        {
            // An unsaved edit on the first line, as a participant would make it.
            let inner = session.inner.lock().await;
            let text = inner.doc.get_or_insert_text(COLLAB_TEXT_NAME);
            let mut txn = inner.doc.transact_mut();
            text.remove_range(&mut txn, 0, 3);
            text.insert(&mut txn, 0, "ONE");
        }
        session
            .sync_disk_content(EditorText::from_file("one\ntwo\nthree\nfour\nFIVE\n"), None)
            .await;
        assert_eq!(session.inner.lock().await.current_text(), "ONE\ntwo\nthree\nfour\nFIVE\n");
        assert!(matches!(rx.try_recv(), Ok(CollabBroadcastEvent::DocUpdate { .. })));
        assert!(matches!(rx.try_recv(), Ok(CollabBroadcastEvent::Saved { .. })));
        assert!(rx.try_recv().is_err(), "no conflict to report");
        assert!(session.inner.lock().await.is_dirty(), "the unsaved edit is still unsaved");

        // The file now changes the line the edit is on: the file wins, and the
        // participants hear about it.
        session
            .sync_disk_content(EditorText::from_file("uno\ntwo\nthree\nfour\nFIVE\n"), None)
            .await;
        assert_eq!(session.inner.lock().await.current_text(), "uno\ntwo\nthree\nfour\nFIVE\n");
        let events: Vec<_> = std::iter::from_fn(|| rx.try_recv().ok()).collect();
        assert!(events.iter().any(|e| matches!(e, CollabBroadcastEvent::Notice { code: "external_conflict" })));
    }

    /// A returning client tells a reconnect (same session, merge) from a new
    /// session built from the file (different items, must not merge) by this.
    #[tokio::test]
    async fn a_session_keeps_its_id_and_a_new_one_gets_another() {
        let first = CollabSession::new(EditorText::from_file("hello"));
        let (a, _rx) = first.connect_and_snapshot("c1", 1000).await.unwrap();
        let (b, _rx2) = first.connect_and_snapshot("c2", 1000).await.unwrap();
        assert_eq!(a.session_id, b.session_id);
        assert_eq!(first.resnapshot("c1").await.session_id, a.session_id);
        let rebuilt = CollabSession::new(EditorText::from_file("hello"));
        let (c, _rx3) = rebuilt.connect_and_snapshot("c1", 1000).await.unwrap();
        assert_ne!(c.session_id, a.session_id);
        let message = serde_json::to_value(snapshot_json(&c)).unwrap();
        assert_eq!(message["type"], "snapshot");
        assert_eq!(message["session_id"], c.session_id);
        assert_eq!(message["update"], c.update);
    }

    /// SR-89: a client id is bound to the uid that connected under it while
    /// it has a connection: another uid neither joins under it nor merges a
    /// save under it, and once its last connection goes the id is free.
    #[tokio::test]
    async fn a_client_id_belongs_to_the_uid_connected_under_it() {
        let session = CollabSession::new(EditorText::from_file("text\n"));
        let (_snapshot, _rx) = session.connect_and_snapshot("c1", 1001).await.unwrap();
        let (_snapshot, _rx2) = session.connect_and_snapshot("c1", 1001).await.unwrap();
        assert!(session.client_id_held_by_another("c1", 1002).await);
        assert!(!session.client_id_held_by_another("c1", 1001).await);
        assert!(session.connect_and_snapshot("c1", 1002).await.is_none());
        assert_eq!(session.inner.lock().await.active_clients.get("c1"), Some(&2), "not counted");

        let update = {
            let doc = Doc::new();
            let text = doc.get_or_insert_text(COLLAB_TEXT_NAME);
            text.insert(&mut doc.transact_mut(), 0, "x");
            let encoded = doc.transact().encode_state_as_update_v1(&StateVector::default());
            base64::engine::general_purpose::STANDARD.encode(encoded)
        };
        assert_eq!(
            session.merge_client_state("c1", 1002, &update).await,
            Err(CLIENT_ID_IN_USE.to_string())
        );

        assert_eq!(session.disconnect_client("c1").await, None, "one connection left");
        assert!(session.disconnect_client("c1").await.is_some(), "the last one");
        assert!(!session.client_id_held_by_another("c1", 1002).await);
        assert!(session.connect_and_snapshot("c1", 1002).await.is_some());
    }

    #[tokio::test]
    async fn session_roundtrip_and_dirty_tracking() {
        let session = CollabSession::new(EditorText::from_file("hello"));
        let (snapshot, _rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();
        assert!(!snapshot.dirty);

        // Apply an edit coming from a Yjs-compatible client.
        let doc = Doc::new();
        let text = doc.get_or_insert_text(COLLAB_TEXT_NAME);
        {
            let mut txn = doc.transact_mut();
            let update = base64::engine::general_purpose::STANDARD
                .decode(&snapshot.update)
                .unwrap();
            txn.apply_update(Update::decode_v1(&update).unwrap())
                .unwrap();
        }
        let before = doc.transact().state_vector();
        {
            let mut txn = doc.transact_mut();
            text.insert(&mut txn, 5, " world");
        }
        let client_update = doc.transact().encode_state_as_update_v1(&before);
        let encoded = base64::engine::general_purpose::STANDARD.encode(client_update);
        session
            .apply_doc_updates("c1", 1000, vec![encoded])
            .await
            .unwrap();

        {
            let inner = session.inner.lock().await;
            assert_eq!(inner.current_text(), "hello world");
            assert!(inner.is_dirty());
        }

        session.mark_saved("hello world".to_string()).await;
        {
            let inner = session.inner.lock().await;
            assert!(!inner.is_dirty());
        }

        // External change merges as a splice instead of resetting the doc.
        session
            .sync_disk_content(EditorText::from_file("hello brave world"), None)
            .await;
        {
            let inner = session.inner.lock().await;
            assert_eq!(inner.current_text(), "hello brave world");
            assert!(!inner.is_dirty());
        }
    }

    /// security-review-fixes-2026-10-06.md SR-90: the save answers a missing,
    /// unseen or unwritable file and a body declared past its cap before it
    /// reads the body. One that passes is read, parsed and written.
    #[tokio::test]
    async fn a_save_is_refused_before_its_body_is_read() {
        use crate::common::inode::{Acl, Permission};
        use std::sync::atomic::{AtomicBool, Ordering};

        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let source = pool.join("upload");
        std::fs::write(&source, b"old").unwrap();
        let import = |name: &str, acl: Acl| {
            state
                .files.sources().native()
                .import_file(crate::common::metadata::ROOT_INODE, name, &source, 1001, 1001, 0o644, acl)
                .unwrap()
        };
        let private = import("private.txt", Acl::default());
        let readable = import(
            "readable.txt",
            Acl {
                entries: [("1002".to_string(), vec![Permission::Read])].into(),
                ..Acl::default()
            },
        );
        let save = |uid: u32, uuid: String, length: Option<u64>, bytes: &'static [u8]| {
            let state = state.clone();
            async move {
                let read = Arc::new(AtomicBool::new(false));
                let watched = read.clone();
                let body = axum::body::Body::from_stream(futures::stream::once(async move {
                    watched.store(true, Ordering::SeqCst);
                    Ok::<_, std::io::Error>(axum::body::Bytes::from_static(bytes))
                }));
                let mut headers = HeaderMap::new();
                if let Some(length) = length {
                    headers.insert("content-length", length.to_string().parse().unwrap());
                }
                let request = axum::http::Request::post("/").body(body).unwrap();
                let status = save_document(crate::api::util::AuthUid(uid), headers, Path(uuid), State(state), request)
                    .await
                    .into_response()
                    .status();
                (status, read.load(Ordering::SeqCst))
            }
        };
        let uuid = |inode: &Arc<crate::common::inode::Inode>| inode.file_uuid.clone();
        let body = br#"{"client_id":"c1","content":"saved"}"#;

        assert_eq!(save(1002, "no-such-uuid".into(), None, body).await, (StatusCode::NOT_FOUND, false));
        assert_eq!(save(1002, uuid(&private), None, body).await, (StatusCode::NOT_FOUND, false));
        assert_eq!(save(1002, uuid(&readable), None, body).await, (StatusCode::FORBIDDEN, false));
        assert_eq!(
            save(1001, uuid(&private), Some(collab_save_body_limit() + 1), body).await,
            (StatusCode::PAYLOAD_TOO_LARGE, false)
        );
        assert_eq!(std::fs::read(pool.join(uuid(&private))).unwrap(), b"old");

        // The owner, with no session: the content is written. A broken body
        // and a missing client_id are refused after the read.
        assert_eq!(save(1001, uuid(&private), None, b"{not json").await, (StatusCode::BAD_REQUEST, true));
        assert_eq!(
            save(1001, uuid(&private), None, br#"{"client_id":" ","content":"x"}"#).await,
            (StatusCode::BAD_REQUEST, true)
        );
        assert_eq!(std::fs::read(pool.join(uuid(&private))).unwrap(), b"old");
        assert_eq!(save(1001, uuid(&private), None, body).await, (StatusCode::OK, true));
        assert_eq!(std::fs::read(pool.join(uuid(&private))).unwrap(), b"saved");
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// What an update can claim, in the bytes of a short v1 update: a count
    /// far past what the rest of the input holds. `None` for a name this
    /// does not know.
    fn update_claiming(case: &str) -> Option<Vec<u8>> {
        let var = |out: &mut Vec<u8>, value: u64| write_var_u64(out, value);
        let mut out = Vec::new();
        match case {
            // No blocks; a delete set of 1 client with u32::MAX ranges and
            // none of them there: `Vec::with_capacity(len)` asked for 32 GiB.
            // 8 bytes in all (three of 1 byte, the count of 5), the update
            // to give an upstream report.
            "range_count" => {
                var(&mut out, 0);
                var(&mut out, 1);
                var(&mut out, 0);
                var(&mut out, u64::from(u32::MAX));
            }
            // 100 million clients and nothing after: the map reserved room
            // for them, and writing its control bytes took 128 MiB.
            "client_count" => var(&mut out, 100_000_000),
            // 1 client claiming u32::MAX blocks.
            "block_count" => {
                for value in [1, u64::from(u32::MAX), 1, 0] {
                    var(&mut out, value);
                }
            }
            // One item (an `Any` content) whose value is an array or a map of
            // 2^44 elements: past what an address space holds, so the
            // allocation was refused on any host.
            "any_array" | "any_map" => {
                for value in [1, 1, 1, 0] {
                    var(&mut out, value);
                }
                // info: an item of `Any` content with no origins, so its
                // parent follows: a named root, "monaco".
                out.push(8);
                var(&mut out, 1);
                out.push(6);
                out.extend_from_slice(b"monaco");
                // the content: 1 value, an array (117) or a map (118)
                var(&mut out, 1);
                out.push(if case == "any_array" { 117 } else { 118 });
                var(&mut out, 1 << 44);
            }
            // SE-63, the depth: one item (an `Any` content) whose value is
            // arrays (or maps) nested a hundred thousand levels, 2 (or 4)
            // bytes a level. Read by recursion, that is past the stack of any
            // thread, and a stack overflow ends the process.
            "any_array_deep" | "any_map_deep" => {
                for value in [1, 1, 1, 0] {
                    var(&mut out, value);
                }
                out.push(8);
                var(&mut out, 1);
                out.push(6);
                out.extend_from_slice(b"monaco");
                var(&mut out, 1);
                for _ in 0..100_000 {
                    out.extend_from_slice(if case == "any_array_deep" { &[117, 1][..] } else { &[118, 1, 1, b'k'][..] });
                }
                out.push(127);
            }
            _ => return None,
        }
        // ... and a delete set of no clients.
        if case != "range_count" && case != "client_count" {
            var(&mut out, 0);
        }
        Some(out)
    }

    /// SE-63: yrs reserved memory for the number of items an update said it
    /// had, so a short update from a user could ask for tens of GiB and, where
    /// the host refuses, abort the backend (Web, WebDAV and FUSE with it). The
    /// copy in vendor/yrs refuses a count the rest of the input cannot hold.
    ///
    /// Each case runs in a copy of the test binary, which limits its own
    /// address space (an abort ends the process, not one test) or, for the
    /// count that made the map write its control bytes, measures its own peak
    /// memory.
    #[test]
    fn an_update_claiming_more_than_it_holds_is_refused_not_allocated() {
        const SE63_COPY: &str = "RAG_SE63_COPY";
        if let Some(case) = crate::common::env::env_raw(SE63_COPY) {
            in_the_decode_copy(&case);
            return;
        }
        let name = concat!(module_path!(), "::an_update_claiming_more_than_it_holds_is_refused_not_allocated");
        let name = name.split_once("::").map(|(_, rest)| rest).unwrap_or(name);
        let mut failed = Vec::new();
        for case in [
            "range_count",
            "client_count",
            "block_count",
            "any_array",
            "any_map",
            "any_array_deep",
            "any_map_deep",
        ] {
            let output = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", name, "--nocapture", "--test-threads=1"])
                .env(SE63_COPY, case)
                .output()
                .unwrap();
            let report = format!(
                "{}{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            );
            if !output.status.success() || !report.contains("1 passed") {
                failed.push(format!("{case}: {report}"));
            }
        }
        assert!(failed.is_empty(), "{}", failed.join("\n"));
    }

    fn in_the_decode_copy(case: &str) {
        let status_kb = |key: &str| -> u64 {
            let status = std::fs::read_to_string("/proc/self/status").unwrap();
            let line = status.lines().find(|line| line.starts_with(key)).unwrap();
            line.split_whitespace().nth(1).unwrap().parse().unwrap()
        };
        let payload = update_claiming(case).expect("a known case");
        let peak_before = status_kb("VmHWM:");
        if case != "client_count" {
            // Room for the runtime and the test, not for a 32 GiB claim.
            let limit = (status_kb("VmSize:") + 1024 * 1024) * 1024;
            let limit = libc::rlimit { rlim_cur: limit, rlim_max: limit };
            // SAFETY: a plain struct, set for this process.
            assert_eq!(unsafe { libc::setrlimit(libc::RLIMIT_AS, &limit) }, 0);
        }
        let runtime = tokio::runtime::Builder::new_current_thread().build().unwrap();
        runtime.block_on(async {
            let session = CollabSession::new(EditorText::from_file("hello"));
            let (_snapshot, _rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();
            let encoded = encode(payload.clone());
            let err = session.apply_doc_updates("c1", 1000, vec![encoded.clone()]).await.unwrap_err();
            assert!(err.starts_with("Invalid doc update"), "{case}: {err}");
            let err = session.merge_client_state("c1", 1000, &encoded).await.unwrap_err();
            assert!(err.starts_with("Invalid doc update"), "{case}: {err}");
        });
        let grew_kb = status_kb("VmHWM:").saturating_sub(peak_before);
        assert!(grew_kb < 32 * 1024, "{case}: the decode touched {grew_kb} KiB for a {} byte update", payload.len());
    }

    /// The bound is a floor on what a count takes, not a cap: an update that
    /// carries a thousand-range delete set and a thousand-element array, in
    /// their real encoding, still decodes.
    #[test]
    fn a_large_but_real_update_still_decodes() {
        let doc = Doc::new();
        let text = doc.get_or_insert_text(COLLAB_TEXT_NAME);
        {
            let mut txn = doc.transact_mut();
            text.insert(&mut txn, 0, &"ab".repeat(2000));
            // Every other character removed: 2000 ranges in the delete set.
            for at in (0..2000).rev() {
                text.remove_range(&mut txn, at * 2, 1);
            }
        }
        let update = doc.transact().encode_state_as_update_v1(&StateVector::default());
        let decoded = Update::decode_v1(&update).expect("a real update");
        let other = Doc::new();
        other.get_or_insert_text(COLLAB_TEXT_NAME);
        other.transact_mut().apply_update(decoded).unwrap();
        assert_eq!(
            other.get_or_insert_text(COLLAB_TEXT_NAME).get_string(&other.transact()),
            "b".repeat(2000)
        );
        let array = yrs::Any::Array(std::sync::Arc::from((0..1000).map(|n| yrs::Any::Number(n as f64)).collect::<Vec<_>>()));
        let mut bytes = Vec::new();
        array.encode(&mut bytes);
        let mut cursor = yrs::encoding::read::Cursor::new(&bytes);
        assert_eq!(yrs::Any::decode(&mut cursor).unwrap(), array);
    }

    /// The updates of SE-64: `n` blocks from client 5, each put in at the start
    /// of the text on its own (so each is a block of its own), and a flood of
    /// `n` blocks from other clients, each with no left neighbour and a right
    /// origin of its own among them. 20 KB, and every one of them is a sibling
    /// of the ones before it, with a scan that runs on to its own right origin:
    /// the work grows with the square of `n`.
    fn sibling_flood(n: u64) -> (String, String) {
        let seed = Doc::with_client_id(5);
        let text = seed.get_or_insert_text(COLLAB_TEXT_NAME);
        for _ in 0..n {
            text.insert(&mut seed.transact_mut(), 0, "z");
        }
        let seed_update = seed.transact().encode_state_as_update_v1(&StateVector::default());
        let mut flood = Vec::new();
        write_var_u64(&mut flood, n);
        for i in 0..n {
            write_var_u64(&mut flood, 1); // blocks of the client
            write_var_u64(&mut flood, 1000 + i); // client
            write_var_u64(&mut flood, 0); // clock
            flood.push(4 | 0x40); // a string, with a right origin
            write_var_u64(&mut flood, 5); // right origin: client 5 ...
            write_var_u64(&mut flood, (i * 7919) % n); // ... and a clock of its own
            write_var_u64(&mut flood, 1);
            flood.push(b'x');
        }
        write_var_u64(&mut flood, 0); // delete set
        (encode(seed_update), encode(flood))
    }

    /// SE-64: an update is integrated on a thread of its own, not on the
    /// runtime's worker, with the session locked: another task of the same
    /// runtime goes on while it is made. (On a runtime of one thread, as here,
    /// nothing else ran until the update was done.)
    #[tokio::test]
    async fn an_update_is_integrated_off_the_runtime() {
        let doc = Doc::with_client_id(7);
        let text = doc.get_or_insert_text(COLLAB_TEXT_NAME);
        for _ in 0..60_000 {
            text.insert(&mut doc.transact_mut(), 0, "a");
        }
        let update = encode(doc.transact().encode_state_as_update_v1(&StateVector::default()));
        let session = CollabSession::new(EditorText::from_file(""));

        let ticks = Arc::new(std::sync::atomic::AtomicU64::new(0));
        let ticker = {
            let ticks = ticks.clone();
            tokio::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_millis(1)).await;
                    ticks.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                }
            })
        };
        tokio::task::yield_now().await;
        let started = std::time::Instant::now();
        session.apply_doc_updates("c1", 1000, vec![update]).await.unwrap();
        let took = started.elapsed();
        ticker.abort();

        let ticks = ticks.load(std::sync::atomic::Ordering::Relaxed);
        assert!(took >= Duration::from_millis(30), "the update took {took:?}: too little to tell");
        assert!(
            u128::from(ticks) * 10 >= took.as_millis(),
            "{ticks} ticks of 1 ms while an update took {took:?}: the runtime was held"
        );
        assert_eq!(session.inner.lock().await.current_text(), "a".repeat(60_000));
    }

    /// SE-64: the siblings a scan steps over are limited. 2,000 of them took
    /// two seconds here, 8,000 half a minute; now the session is closed to
    /// edits when the limit is spent, whichever way the update came.
    #[tokio::test]
    async fn an_update_that_takes_too_much_work_closes_the_document() {
        let (seed, flood) = sibling_flood(2000);
        for save in [false, true] {
            let session = CollabSession::new(EditorText::from_file(""));
            session.apply_doc_updates("c1", 1000, vec![seed.clone()]).await.unwrap();
            let started = std::time::Instant::now();
            let result = if save {
                session.merge_client_state("c1", 1000, &flood).await
            } else {
                session.apply_doc_updates("c1", 1000, vec![flood.clone()]).await
            };
            let took = started.elapsed();
            assert_eq!(result, Err(DOCUMENT_TOO_COMPLEX.to_string()), "save={save}, took {took:?}");
            assert!(is_document_refusal(DOCUMENT_TOO_COMPLEX));
            assert!(took < Duration::from_secs(15), "save={save}: took {took:?}");
            assert!(session.inner.lock().await.oversized);
            let (snapshot, _rx) = session.connect_and_snapshot("c2", 1001).await.unwrap();
            let more = client_edit(&snapshot, 0, "y");
            assert_eq!(session.apply_doc_updates("c2", 1001, vec![more]).await, Err(DOCUMENT_TOO_LARGE.to_string()));
        }
    }

    fn write_str(out: &mut Vec<u8>, text: &str) {
        write_var_u64(out, text.len() as u64);
        out.extend_from_slice(text.as_bytes());
    }

    /// An update of `n` blocks, each from a client of its own, each put in the
    /// text itself with no neighbour to name: `content` writes what follows
    /// the parent (the key, if there is one, and the content), and `info` is
    /// the block's first byte. Nothing in it is large, and nothing in it
    /// names another block, so there is nothing for it to wait for.
    fn blocks_of_clients_of_their_own(n: u64, info: u8, mut content: impl FnMut(&mut Vec<u8>, u64)) -> Vec<u8> {
        let mut update = Vec::new();
        write_var_u64(&mut update, n);
        for i in 0..n {
            write_var_u64(&mut update, 1); // blocks of the client
            write_var_u64(&mut update, 1000 + i); // client
            write_var_u64(&mut update, 0); // clock
            update.push(info);
            write_var_u64(&mut update, 1); // the parent is a root, named:
            write_str(&mut update, COLLAB_TEXT_NAME);
            content(&mut update, i);
        }
        write_var_u64(&mut update, 0); // delete set
        update
    }

    /// SE-64 (the round after the first): the entries of one key of the text
    /// root. Each insert under a key walked the whole chain of the key back
    /// to its first entry, so the work grew with the square of the entries,
    /// and nothing of it was counted: 14 bytes an entry.
    fn key_flood(n: u64) -> Vec<u8> {
        blocks_of_clients_of_their_own(n, 4 | 0x20, |update, _| {
            write_str(update, "k"); // the key
            write_str(update, "x"); // a string
        })
    }

    /// And the moves: each walks its whole range, which is as long as the
    /// text. The first of the two updates is the text (3,000 blocks of
    /// client 5), the second the moves of all of it.
    fn move_flood(n: u64, blocks: u64) -> (Vec<u8>, Vec<u8>) {
        let seed = Doc::with_client_id(5);
        let text = seed.get_or_insert_text(COLLAB_TEXT_NAME);
        for _ in 0..blocks {
            text.insert(&mut seed.transact_mut(), 0, "z");
        }
        let seed_update = seed.transact().encode_state_as_update_v1(&StateVector::default());
        let moves = blocks_of_clients_of_their_own(n, 11, |update, _| {
            write_var_u64(update, 0); // flags: a range, priority 0
            write_var_u64(update, 5); // start: client 5 ...
            write_var_u64(update, 0); // ... clock 0
            write_var_u64(update, 5); // end: the last of them
            write_var_u64(update, blocks - 1);
        });
        (seed_update, moves)
    }

    /// SE-64: the update is refused before its blocks are integrated when a
    /// block is not what a text editor makes (a key's entry, a move, a list
    /// of values, a shared type of its own), whichever way it came; and the
    /// document is closed to edits, as for a root of another name.
    #[tokio::test]
    async fn an_update_of_blocks_no_text_editor_makes_is_refused() {
        let (seed, moves) = move_flood(2000, 3000);
        let cases: Vec<(&str, String)> = vec![
            ("a key's entries", encode(key_flood(20_000))),
            ("moves", encode(moves)),
            (
                "a list of values",
                encode(blocks_of_clients_of_their_own(5, 8, |update, _| {
                    write_var_u64(update, 1); // one value
                    update.push(126); // null
                })),
            ),
        ];
        for (case, update) in cases {
            for save in [false, true] {
                let session = CollabSession::new(EditorText::from_file(""));
                session.apply_doc_updates("c1", 1000, vec![encode(seed.clone())]).await.unwrap();
                let started = std::time::Instant::now();
                let result = if save {
                    session.merge_client_state("c1", 1000, &update).await
                } else {
                    session.apply_doc_updates("c1", 1000, vec![update.clone()]).await
                };
                assert_eq!(result, Err(DOCUMENT_NOT_TEXT.to_string()), "{case}, save={save}");
                assert!(started.elapsed() < Duration::from_secs(5), "{case}, save={save}: {:?}", started.elapsed());
                assert!(session.inner.lock().await.oversized, "{case}, save={save}");
            }
        }
    }

    /// An update of one text's edits still goes through the check: what a
    /// client makes by typing, deleting and pasting, from its whole state.
    #[tokio::test]
    async fn an_update_of_text_edits_is_not_refused_as_not_text() {
        let session = CollabSession::new(EditorText::from_file("hello world"));
        let (snapshot, _rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();
        let doc = Doc::with_client_id(31);
        let text = doc.get_or_insert_text(COLLAB_TEXT_NAME);
        {
            let mut txn = doc.transact_mut();
            let update = base64::engine::general_purpose::STANDARD.decode(&snapshot.update).unwrap();
            txn.apply_update(Update::decode_v1(&update).unwrap()).unwrap();
        }
        {
            let mut txn = doc.transact_mut();
            text.insert(&mut txn, 5, ", dear");
            text.remove_range(&mut txn, 0, 2);
            text.insert_embed(&mut txn, 3, yrs::Any::Number(1.0));
            text.insert_with_attributes(&mut txn, 0, "bold", yrs::types::Attrs::from([("b".into(), true.into())]));
        }
        let whole = encode(doc.transact().encode_state_as_update_v1(&StateVector::default()));
        session.merge_client_state("c1", 1000, &whole).await.unwrap();
        assert!(!session.inner.lock().await.oversized);
    }

    /// SE-64, for a caller that does not refuse them first: what yrs counts
    /// as work covers the walks of a key's entries and of a move's range as
    /// well as the scan of siblings, and is spent long before the update is
    /// integrated.
    #[test]
    fn the_work_limit_covers_a_keys_entries_and_a_moves_range() {
        let (seed, moves) = move_flood(1000, 3000);
        for (case, seed, update) in [("key", Vec::new(), key_flood(20_000)), ("move", seed, moves)] {
            let doc = Doc::new();
            doc.get_or_insert_text(COLLAB_TEXT_NAME);
            if !seed.is_empty() {
                doc.transact_mut().apply_update(Update::decode_v1(&seed).unwrap()).unwrap();
            }
            let limit = WorkLimit { max_blocks: 1_000_000, max_scan_steps: 100_000 };
            let started = std::time::Instant::now();
            let ((), cut_short) = yrs::work_limit::with(limit, || {
                let update = Update::decode_v1(&update).unwrap();
                let _ = doc.transact_mut().apply_update(update);
            });
            assert!(cut_short, "{case}: the limit was not spent");
            assert!(started.elapsed() < Duration::from_secs(10), "{case}: {:?}", started.elapsed());
        }
    }

    /// 46c: the work of splitting blocks (a delete set of one-character
    /// ranges in a long block moves the list over for every split) and of
    /// clearing the conflicting items is counted with the steps, and spent
    /// long before the update is done.
    #[test]
    fn the_work_limit_covers_the_splits_of_a_delete_set() {
        let seed = Doc::with_client_id(5);
        seed.get_or_insert_text(COLLAB_TEXT_NAME)
            .insert(&mut seed.transact_mut(), 0, &"a".repeat(100_000));
        let ranges: u64 = 40_000;
        let mut update = Vec::new();
        write_var_u64(&mut update, 0); // no blocks
        write_var_u64(&mut update, 1); // a client in the delete set
        write_var_u64(&mut update, 5);
        write_var_u64(&mut update, ranges);
        for i in 0..ranges {
            write_var_u64(&mut update, i * 2); // clock
            write_var_u64(&mut update, 1); // length
        }
        let doc = Doc::new();
        doc.get_or_insert_text(COLLAB_TEXT_NAME);
        let whole = seed.transact().encode_state_as_update_v1(&StateVector::default());
        doc.transact_mut().apply_update(Update::decode_v1(&whole).unwrap()).unwrap();
        let limit = WorkLimit { max_blocks: 1_000_000, max_scan_steps: 20_000 };
        let started = std::time::Instant::now();
        let ((), cut_short) = yrs::work_limit::with(limit, || {
            let update = Update::decode_v1(&update).unwrap();
            let _ = doc.transact_mut().apply_update(update);
        });
        assert!(cut_short, "the limit was not spent");
        assert!(started.elapsed() < Duration::from_secs(5), "{:?}", started.elapsed());
    }

    /// 46c: a string that is not UTF-8 is an error of the decoder, in v1 and
    /// in v2, not a `&str` of invalid bytes; and a range of the delete set
    /// whose end is past `u32::MAX` is an error, not a wrapped range (a panic
    /// in debug).
    #[test]
    fn the_decoder_checks_utf8_and_the_end_of_a_range() {
        let mut bad = Vec::new();
        write_var_u64(&mut bad, 2);
        bad.extend_from_slice(&[0xff, 0xfe]);
        assert!(yrs::encoding::read::Read::read_string(&mut yrs::encoding::read::Cursor::new(&bad)).is_err());
        let mut good = Vec::new();
        write_var_u64(&mut good, 2);
        good.extend_from_slice("é".as_bytes());
        assert_eq!(yrs::encoding::read::Read::read_string(&mut yrs::encoding::read::Cursor::new(&good)).unwrap(), "é");

        let mut update = Vec::new();
        write_var_u64(&mut update, 0); // no blocks
        write_var_u64(&mut update, 1); // a client in the delete set
        write_var_u64(&mut update, 5);
        write_var_u64(&mut update, 1); // a range
        write_var_u64(&mut update, u64::from(u32::MAX)); // clock
        write_var_u64(&mut update, 5); // length
        assert!(Update::decode_v1(&update).is_err());
    }

    /// 46c: a session whose document an update spoiled is taken out of the
    /// table, so that the next to open the file gets a session made from the
    /// file; one that was already replaced is left.
    #[tokio::test]
    async fn a_spoiled_session_is_not_kept() {
        let manager = CollabManager::new();
        let spoiled = Arc::new(CollabSession::new(EditorText::from_file("a")));
        let other = Arc::new(CollabSession::new(EditorText::from_file("a")));
        manager.sessions.write().await.insert("f".to_string(), spoiled.clone());
        manager.evict("f", &other).await;
        assert!(manager.existing_session("f").await.is_some(), "another session was taken out");
        manager.evict("f", &spoiled).await;
        assert!(manager.existing_session("f").await.is_none());
        assert!(is_document_spoiled(DOCUMENT_TOO_COMPLEX) && is_document_spoiled(DOCUMENT_NOT_TEXT));
        assert!(!is_document_spoiled(DOCUMENT_TOO_LARGE));
    }

    /// SE-63: a value nested in arrays and maps is read by recursion, and
    /// every level is 2 bytes ([117, 1]): an update of 200 KB was a hundred
    /// thousand levels, which is past the stack of any thread (and a stack
    /// overflow ends the process, the web server, WebDAV and the file system
    /// with it). Past 128 levels the value is refused. (The levels that end
    /// the process are tried in copies of the binary, not here.)
    #[tokio::test]
    async fn a_value_nested_without_end_is_refused_not_recursed() {
        let nested = |depth: usize, array: bool| {
            let mut value = Vec::new();
            for _ in 0..depth {
                if array {
                    value.extend_from_slice(&[117, 1]);
                } else {
                    value.extend_from_slice(&[118, 1, 1, b'k']);
                }
            }
            value.push(127); // undefined
            value
        };
        for array in [true, false] {
            let decode = |depth: usize| yrs::Any::decode(&mut yrs::encoding::read::Cursor::new(&nested(depth, array)));
            assert!(decode(128).is_ok(), "128 levels is what an editor never reaches, and it is read");
            assert!(decode(129).is_err());
            assert!(decode(2000).is_err());
        }
        // In an update (the hundred thousand levels, which a stack does not
        // survive, are the cases `any_array_deep` and `any_map_deep` of
        // `an_update_claiming_more_than_it_holds_is_refused_not_allocated`,
        // each in a copy of the test binary).
        let bomb = encode(blocks_of_clients_of_their_own(1, 8, |update, _| {
            write_var_u64(update, 1); // one value
            update.extend_from_slice(&nested(129, true));
        }));
        let session = CollabSession::new(EditorText::from_file("hello"));
        let err = session.apply_doc_updates("c1", 1000, vec![bomb.clone()]).await.unwrap_err();
        assert!(err.starts_with("Invalid doc update"), "{err}");
        let err = session.merge_client_state("c1", 1000, &bomb).await.unwrap_err();
        assert!(err.starts_with("Invalid doc update"), "{err}");
    }

    /// How many blocks `update` holds, as the least limit that decodes it.
    fn blocks_in(update: &[u8]) -> u64 {
        let decodes = |max_blocks: u64| {
            let limit = WorkLimit { max_blocks, max_scan_steps: u64::MAX };
            yrs::work_limit::with(limit, || Update::decode_v1(update).is_ok()).0
        };
        let (mut low, mut high) = (0, 100_000_000);
        while low < high {
            let middle = (low + high) / 2;
            if decodes(middle) {
                high = middle;
            } else {
                low = middle + 1;
            }
        }
        low
    }

    /// SE-64: what the limit on blocks leaves to a long session, measured.
    /// A client's whole state (what a save sends) has a block for each
    /// separate place it edited: a replace-all (a delete and an insert at each
    /// occurrence) in a 1 MB text is 3 blocks an occurrence. The limit holds
    /// some 66,000 of those in one session: more than a person edits by hand,
    /// and a replace-all of more occurrences than that is saved by the
    /// editor's own request (`handleSave` falls back to it when the
    /// collaborative save is refused).
    #[test]
    fn a_long_sessions_whole_state_is_far_under_the_block_limit() {
        let doc = Doc::with_client_id(77);
        let text = doc.get_or_insert_text(COLLAB_TEXT_NAME);
        text.insert(&mut doc.transact_mut(), 0, &"word ".repeat(200_000));
        let edits = 2_000u32;
        for i in (0..edits).rev() {
            let mut txn = doc.transact_mut();
            text.remove_range(&mut txn, i * 50, 4);
            text.insert(&mut txn, i * 50, "WORD");
        }
        let whole = doc.transact().encode_state_as_update_v1(&StateVector::default());
        let rss_kb = || -> u64 {
            let status = std::fs::read_to_string("/proc/self/status").unwrap();
            let line = status.lines().find(|line| line.starts_with("VmRSS:")).unwrap();
            line.split_whitespace().nth(1).unwrap().parse().unwrap()
        };
        let before = rss_kb();
        let held = Update::decode_v1(&whole).unwrap();
        let held_kb = rss_kb().saturating_sub(before);
        let blocks = blocks_in(&whole);
        eprintln!(
            "MEASURED {blocks} blocks, {} bytes encoded, {held_kb} KiB held decoded, for {edits} replaced occurrences",
            whole.len()
        );
        drop(held);
        // 3 blocks an edit (the text before, the deleted run, the new text):
        // 20,000 occurrences made 60,000 blocks and 1.5 MB.
        assert!(
            (u64::from(edits) * 2..=u64::from(edits) * 4).contains(&blocks),
            "{blocks} blocks for {edits} replaced occurrences"
        );
    }

    /// SE-64: the blocks an update may hold are limited, before they are
    /// made. 200,001 of them are 400 KB of garbage blocks.
    #[tokio::test]
    async fn an_update_with_too_many_blocks_is_refused_unread() {
        let count = MAX_UPDATE_BLOCKS + 1;
        let mut bytes = Vec::new();
        write_var_u64(&mut bytes, 1);
        write_var_u64(&mut bytes, count);
        write_var_u64(&mut bytes, 9); // client
        write_var_u64(&mut bytes, 0); // clock
        for _ in 0..count {
            bytes.extend_from_slice(&[0, 1]); // a gc block of length 1
        }
        write_var_u64(&mut bytes, 0);
        let encoded = encode(bytes);
        let session = CollabSession::new(EditorText::from_file("hello"));
        let (snapshot, _rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();
        let err = session.apply_doc_updates("c1", 1000, vec![encoded.clone()]).await.unwrap_err();
        assert!(err.starts_with("Invalid doc update"), "{err}");
        let err = session.merge_client_state("c1", 1000, &encoded).await.unwrap_err();
        assert!(err.starts_with("Invalid doc update"), "{err}");
        // Refused, not closed: an edit goes on.
        session.apply_doc_updates("c1", 1000, vec![client_edit(&snapshot, 5, "!")]).await.unwrap();
        assert_eq!(session.inner.lock().await.current_text(), "hello!");
    }

    /// SE-64: an update that needs what the document does not have was kept
    /// waiting, and each later update merged all that waited again. It is
    /// refused, and nothing waits.
    #[tokio::test]
    async fn an_update_that_needs_missing_content_is_refused_and_not_kept() {
        let mut bytes = Vec::new();
        write_var_u64(&mut bytes, 1);
        write_var_u64(&mut bytes, 1);
        write_var_u64(&mut bytes, 77); // client
        write_var_u64(&mut bytes, 5); // clock
        bytes.push(4 | 0x80); // a string, with an origin
        write_var_u64(&mut bytes, 99); // origin: a client the document has not seen
        write_var_u64(&mut bytes, 3);
        write_var_u64(&mut bytes, 1);
        bytes.push(b'x');
        write_var_u64(&mut bytes, 0);
        let encoded = encode(bytes);
        let session = CollabSession::new(EditorText::from_file("hello"));
        let (snapshot, _rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();
        for save in [false, true] {
            let result = if save {
                session.merge_client_state("c1", 1000, &encoded).await
            } else {
                session.apply_doc_updates("c1", 1000, vec![encoded.clone()]).await
            };
            assert_eq!(result, Err(UPDATE_NEEDS_MISSING_CONTENT.to_string()), "save={save}");
            let inner = session.inner.lock().await;
            assert!(!inner.doc.transact().has_missing_updates(), "save={save}: kept waiting");
            assert!(!inner.oversized);
        }
        session.apply_doc_updates("c1", 1000, vec![client_edit(&snapshot, 5, "!")]).await.unwrap();
        assert_eq!(session.inner.lock().await.current_text(), "hello!");
    }

    /// SE-64: the cleanup of an idle session waited for the session's lock
    /// with the table of all sessions held for writing: while one session
    /// was busy, every other file's lookup and join waited too.
    #[tokio::test]
    async fn a_busy_session_does_not_hold_up_the_table() {
        let manager = Arc::new(CollabManager {
            grace: Duration::from_millis(10),
            ..CollabManager::default()
        });
        let busy = Arc::new(CollabSession::new(EditorText::from_file("busy")));
        let other = Arc::new(CollabSession::new(EditorText::from_file("other")));
        {
            let mut sessions = manager.sessions.write().await;
            sessions.insert("busy".to_string(), busy.clone());
            sessions.insert("other".to_string(), other.clone());
        }
        let held = busy.inner.lock().await;
        manager.schedule_idle_cleanup("busy".to_string(), busy.clone(), 0, Duration::from_millis(10));
        tokio::time::sleep(Duration::from_millis(100)).await;

        let found = tokio::time::timeout(Duration::from_secs(2), manager.existing_session("other")).await;
        assert!(found.is_ok_and(|session| session.is_some()), "another file's lookup was held up");
        assert!(manager.existing_session("busy").await.is_some(), "busy is not idle");

        drop(held);
        tokio::time::timeout(Duration::from_secs(5), async {
            while manager.existing_session("busy").await.is_some() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("the idle session goes once it is free");
        assert!(manager.existing_session("other").await.is_some());
    }
}
