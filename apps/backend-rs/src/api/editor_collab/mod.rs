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

mod access;
mod awareness;
mod events;
mod integrate;
mod save;
mod session;
mod socket;
mod table;
mod text;

// The names the rest of the backend reaches as `editor_collab::…`, where they
// were before the file was split (backend-split-editor-collab-2026-11-30.md).
// `handle_access_event` is reached from elsewhere only by a test of
// `middleware.rs`, and `handle_file_modified_event` only from `events.rs`: a
// re-export nobody uses is an unused import.
pub use events::follow_file_events;
#[cfg(test)]
pub use events::handle_access_event;
pub(crate) use save::collab_save_body_limit;
pub use save::save_document;
pub use socket::websocket_events;

// What the pieces share with one another (`pub(super)`), seen by each of them
// through its `use super::*;`. `table.rs` adds methods only.
use access::*;
use awareness::*;
use integrate::*;
use socket::*;
use text::*;
#[cfg(test)]
use session::diff_splice;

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
        let name = uzers::get_user_by_uid(uid)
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

#[cfg(test)]
mod tests;
