//! What the harness asks of the app that runs it, as the chat server answers:
//! the settings of a turn, the cards waiting for a click (rows of `metadata.db`), the
//! files of a turn, and what answers.
//!
//! The harness takes these as traits (`ai_harness::ports`); the server answers
//! them with its own tables.

use crate::ai_chat::turns::db::Db;
use crate::ai_chat::turns::files::{FileError, FileRecord, Files, Holder, Kind};
use crate::ai_chat::turns::services::RouterSide;
use crate::ai_chat::turns::wire::FileObject;
use crate::common::util::unix_now_secs_i64 as now_secs;
use ai_contract::ai_services::ServiceKind;
use ai_harness::{CurrentSettings, FileRow, ListedFile, Maker, PendingStore, PendingTake, Reachability, StagedFile};
use parking_lot::Mutex;
use rusqlite::{params, OptionalExtension};
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

/// The settings a turn runs with: what was made of the token's policy and the
/// model when it began. A change of the policy in the middle of a turn is the
/// next turn's.
pub struct RunSettings(pub Arc<ai_harness::TurnSettings>);

impl CurrentSettings for RunSettings {
    fn current(&self) -> Arc<ai_harness::TurnSettings> {
        self.0.clone()
    }
}

/// What the machine offers a turn's tools: the server's file, and what the round
/// last heard AI-Router say of its services for the turn's AI-Router token
/// (`GET /v1/capabilities`, `liveness`), read when the turn began
/// (`upstream::router_for`). Whether a model answers is its row's.
pub struct ChatReach {
    /// What the machine says to the harness: the server's file.
    pub deployment: Arc<ai_harness::FixedDeployment>,
    /// AI-Router, for the AI-Router token bound to the turn's chat token; none
    /// when the token is bound to none, the machine has no `[router]`, or AI-Router
    /// was not heard lately: then no tool of its services is offered.
    pub router: Option<Arc<RouterSide>>,
    /// The music engines AI-Router last said it has (`liveness::Liveness::music_engines`):
    /// what decides a song's length, for the tools that make songs.
    pub music: Vec<ai_router_client::engines::MusicEngine>,
    /// What AI-Router last said a `mesh` job may ask for (`liveness::Liveness::mesh_engines`):
    /// the TRELLIS.2 engine's pipelines and ranges, for `generate_3d_hq`.
    pub mesh: Option<ai_router_client::engines::MeshEngines>,
    /// The separation models AI-Router last said (`liveness::Liveness::separation_models`):
    /// what `separate_audio` names.
    pub separation: Vec<ai_contract::engine::SeparationModel>,
    /// The upscale models AI-Router last said (`liveness::Liveness::upscale_models`):
    /// what `image_upscale` names.
    pub upscale: Vec<ai_router_client::engines::UpscaleModel>,
    /// What AI-Router last said a background removal takes (`liveness::Liveness::background_removal`):
    /// what `image_remove_background` names.
    pub background_removal: Option<ai_router_client::engines::BackgroundRemovalEngines>,
}

impl Reachability for ChatReach {
    fn deployment(&self) -> &dyn ai_harness::Deployment {
        self.deployment.as_ref()
    }

    fn router_service(&self, kind: ServiceKind) -> Option<bool> {
        self.router.as_ref().map(|router| router.answers(kind))
    }

    fn music_engine(&self, service: &str) -> Option<&ai_router_client::engines::MusicEngine> {
        self.music.iter().find(|engine| engine.service == service)
    }

    fn mesh_engines(&self) -> Option<&ai_router_client::engines::MeshEngines> {
        self.mesh.as_ref()
    }

    fn separation_models(&self) -> &[ai_contract::engine::SeparationModel] {
        &self.separation
    }

    fn upscale_models(&self) -> &[ai_router_client::engines::UpscaleModel] {
        &self.upscale
    }

    fn background_removal(&self) -> Option<&ai_router_client::engines::BackgroundRemovalEngines> {
        self.background_removal.as_ref()
    }
}

/// The cards of a turn's user that wait for a click (`ai_chat_engine_cards`). A
/// card is the user's: nobody else takes it.
pub struct DbPending {
    pub db: Db,
    /// The number the harness knows the turn's user by (`Users`). It means this user
    /// in this process alone, so it is what a call is checked by and never what a
    /// row holds.
    pub user: u32,
    /// The backend's user, whose the rows are.
    pub owner_uid: u32,
    pub ttl: Duration,
}

impl DbPending {
    /// The backend's user the harness's number `user` means: this turn's, or nobody.
    fn owner(&self, user: u32) -> Result<u32, String> {
        (user == self.user).then_some(self.owner_uid).ok_or_else(|| "nobody holds this user".to_string())
    }

    /// The user's card `operation_id`, without taking it: the turn it was made by
    /// (`None` for one tied to none), and the card. `None` for no such card, one
    /// that ran out, and one that is another's.
    pub fn peek(&self, operation_id: &str) -> Option<(Option<String>, Value)> {
        self.db
            .read(|conn| {
                Ok(conn
                    .query_row("SELECT turn_id, body FROM ai_chat_engine_cards WHERE id = ?1 AND owner_uid = ?2 AND expires_at > ?3", params![operation_id, self.owner_uid, now_secs()], |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, String>(1)?)))
                    .optional()?)
            })
            .ok()
            .flatten()
            .map(|(turn, body)| (turn, serde_json::from_str(&body).unwrap_or(Value::Null)))
    }
}

impl PendingStore for DbPending {
    fn put(&self, operation_id: &str, user: u32, session_id: Option<&str>, operation: &Value, _ttl_secs: i64, max_per_owner: i64) -> Result<(), String> {
        let owner = self.owner(user)?;
        let now = now_secs();
        let expires = now.saturating_add(self.ttl.as_secs() as i64);
        let body = operation.to_string();
        self.db
            .with(|conn| {
                let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
                tx.execute("DELETE FROM ai_chat_engine_cards WHERE expires_at <= ?1", [now])?;
                // Past the limit, the owner's oldest go: it is the owner's own.
                if max_per_owner > 0 {
                    tx.execute(
                        "DELETE FROM ai_chat_engine_cards WHERE seq IN (SELECT seq FROM ai_chat_engine_cards WHERE owner_uid = ?1 AND id != ?2 ORDER BY seq DESC LIMIT -1 OFFSET ?3)",
                        params![owner, operation_id, max_per_owner - 1],
                    )?;
                }
                tx.execute(
                    "INSERT OR REPLACE INTO ai_chat_engine_cards (id, owner_uid, turn_id, body, created_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![operation_id, owner, session_id, body, now, expires],
                )?;
                tx.commit()?;
                Ok(())
            })
            .map_err(|error| error.to_string())
    }

    fn take(&self, operation_id: &str, user: u32, _ttl_secs: i64) -> Result<PendingTake, String> {
        let owner = self.owner(user)?;
        let now = now_secs();
        self.db
            .with(|conn| {
                let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
                let found: Option<(u32, Option<String>, String, i64)> = tx
                    .query_row("SELECT owner_uid, turn_id, body, expires_at FROM ai_chat_engine_cards WHERE id = ?1", [operation_id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))
                    .optional()?;
                let Some((holder, turn_id, body, expires)) = found else {
                    return Ok(PendingTake::Missing);
                };
                if holder != owner {
                    return Ok(PendingTake::Forbidden);
                }
                tx.execute("DELETE FROM ai_chat_engine_cards WHERE id = ?1", [operation_id])?;
                tx.commit()?;
                if expires <= now {
                    return Ok(PendingTake::Missing);
                }
                match serde_json::from_str(&body) {
                    Ok(operation) => Ok(PendingTake::Found { operation, session_id: turn_id }),
                    Err(_) => Ok(PendingTake::Missing),
                }
            })
            .map_err(|error| error.to_string())
    }
}

/// The cards that ran out by `now` (seconds), removed with what they show,
/// whether or not a new card comes (`DbPending::put` takes them too). How many.
pub fn sweep_cards(db: &Db, now: i64) -> crate::ai_chat::turns::error::Result<usize> {
    db.with(|conn| Ok(conn.execute("DELETE FROM ai_chat_engine_cards WHERE expires_at <= ?1", [now])?))
}

/// A file a tool of the turn said it makes (`append`), and whether its bytes
/// landed in the store (`write_bytes`). The two come in either order.
struct Made {
    row: FileRow,
    stored: bool,
}

/// How many of the holder's earlier files the model is told of at the start of a turn.
pub const EARLIER_FILES: usize = 20;
/// How many files of the right kind a tool offers when it was given an id that is not found,
/// out of how many of the newest it looks at.
const CANDIDATES: usize = 5;
const CANDIDATES_SCAN: usize = 50;

/// The files of a turn: what the caller gave it (`input.files`), what its tools
/// make, and every other file of the turn's holder (an earlier turn's, an app's
/// tool's), which the model may name by `chat:<id>`. They are the holder's files
/// in the chat's store (`files::Files`): a tool's file is kept there as its bytes
/// come, under the id the model reads it by, so what a turn presents and the
/// thumbnails of a search are read after it ends, until they run out. Nothing of
/// another holder's is found here.
pub struct TurnFiles {
    store: Files,
    holder: Holder,
    /// What stands for the conversation: the turn.
    pub session: String,
    /// The files the caller gave the turn, in its order.
    given: Mutex<Vec<FileRecord>>,
    /// The ids the turn's tools were given or gave, and what they said of each.
    made: Mutex<HashMap<String, Made>>,
}

impl TurnFiles {
    pub fn new(store: Files, holder: Holder, session: String) -> Self {
        Self { store, holder, session, given: Mutex::default(), made: Mutex::default() }
    }

    /// Whose files these are (the tests').
    #[cfg(test)]
    pub fn holder(&self) -> &Holder {
        &self.holder
    }

    /// A file of the holder's that the caller gave the turn.
    pub fn give(&self, record: FileRecord) {
        self.given.lock().push(record);
    }

    /// The files the caller gave the turn, in its order.
    pub fn given(&self) -> Vec<FileRecord> {
        self.given.lock().clone()
    }

    /// The store's bytes of a file the caller gave, for the copy the model is
    /// shown (no more than `max`).
    pub async fn read_given(&self, record: &FileRecord, max: u64) -> Option<Vec<u8>> {
        self.store.read_in(&self.holder, &record.id, max).await.ok().map(|(_, bytes)| bytes)
    }

    /// What the turn's tools made, as the store keeps it, and the names of the
    /// ones whose bytes never landed. A search's thumbnails are among them: the
    /// conversation keeps them under their own ids, though they are not files to
    /// show (chat-search-thumbnails-2026-11-25.md); a camera frame's marker is not.
    pub fn settle(&self) -> (Vec<FileObject>, Vec<String>) {
        let made: Vec<(String, Made)> = self.made.lock().drain().collect();
        let (mut kept, mut lost) = (Vec::new(), Vec::new());
        for (id, made) in made {
            if !ai_harness::is_file(&made.row) && !made.row.name.starts_with(ai_harness::SEARCH_THUMBNAIL_PREFIX) {
                continue;
            }
            match made.stored.then(|| self.store.get_in(&self.holder, &id)).flatten() {
                Some(record) => kept.push(record),
                None => lost.push(made.row.name),
            }
        }
        kept.sort_by_key(|record| record.seq);
        (kept.iter().map(FileRecord::object).collect(), lost)
    }

    /// Whether `id` may be written by this turn's tool: one it made, or one nobody
    /// has (not the holder's other files, not another holder's).
    fn writable(&self, id: &str) -> bool {
        self.made.lock().contains_key(id) || self.store.is_free(id)
    }

    // ------------------------------------------------- the server's own tools (C3)

    /// The holder's file `id` (`chat:<id>` or the bare id) a tool works on, and
    /// where its bytes are: the one way a tool of the server's finds its input, so
    /// another user's file is never found.
    pub fn input(&self, id: &str) -> Option<(FileRecord, PathBuf)> {
        let record = self.store.get_in(&self.holder, ai_harness::bare_id(id))?;
        let path = self.store.path_of(&record);
        Some((record, path))
    }

    /// The holder's file `id` and its bytes, when they are no more than `max`
    /// (`Files::read_in`): a picture a tool shows the model.
    pub async fn read_input(&self, id: &str, max: u64) -> Result<(FileRecord, Vec<u8>), FileError> {
        self.store.read_in(&self.holder, ai_harness::bare_id(id), max).await
    }

    /// The holder's files from before this turn, as the model is told them (the note
    /// the loop puts ahead of the user's message, `TurnInput::files_note`): a file a
    /// tool made in an earlier turn is named to the model by this and by nothing else
    /// when the caller's messages no longer hold the result that named it. The newest
    /// [`EARLIER_FILES`], without the ones this turn was given (the user's message
    /// lists those) and without the search's thumbnails. Names are JSON strings, as
    /// everywhere a file is named to the model. None when there are none.
    pub fn earlier_note(&self) -> Option<String> {
        let given: Vec<String> = self.given.lock().iter().map(|record| record.id.clone()).collect();
        let listed: Vec<String> = self
            .store
            .newest_in(&self.holder, EARLIER_FILES + given.len())
            .into_iter()
            .filter(|record| !given.contains(&record.id) && ai_harness::is_file(&record.row()))
            .take(EARLIER_FILES)
            .enumerate()
            .map(|(at, record)| format!("{}. {} ({}, {} bytes) {}", at + 1, Value::from(record.name.trim()), if record.mime.is_empty() { "unknown" } else { &record.mime }, record.bytes, ai_harness::reference(&record.id)))
            .collect();
        (!listed.is_empty()).then(|| format!("利用者が前に置いたファイル、または前のターンで作ったファイルです (新しい順)。ツールには、path の代わりに各行の chat:<id> を渡せます。id は一文字も変えずに写してください。\n{}", listed.join("\n")))
    }

    /// The holder's newest files of one of `kinds`, as `1. "name" (type) chat:<id>`
    /// lines: what a tool says of a file that was not found, so that the model copies
    /// an id and does not make one (never another holder's: the holder's own rows).
    pub fn candidates(&self, kinds: &[Kind]) -> Vec<String> {
        self.store
            .newest_in(&self.holder, CANDIDATES_SCAN)
            .into_iter()
            .filter(|record| kinds.contains(&record.kind) && ai_harness::is_file(&record.row()))
            .take(CANDIDATES)
            .map(|record| format!("{} ({}) {}", Value::from(record.name.trim()), record.mime, ai_harness::reference(&record.id)))
            .collect()
    }

    /// The most one file a tool makes may hold: the user's room and one file's
    /// limit. What it holds already is counted when the file is taken in.
    pub fn room_for_one(&self) -> u64 {
        self.holder.room.min(self.store.config().max_file_bytes())
    }

    /// A place in the store's temporary directory for a file a tool makes (a
    /// conversion, a frame, a job's output fetched from AI-Router, a download),
    /// held to [`Self::room_for_one`]. It is outside the uploads' spool and its
    /// limit, so the writer keeps to the cap, and it is removed when dropped unless
    /// it was taken in ([`Self::keep`]): a tool that fails, or a turn that is
    /// stopped, leaves nothing there.
    pub fn scratch(&self) -> Result<Scratch, FileError> {
        Ok(Scratch { path: Some(self.store.temp_path()?), cap: self.room_for_one() })
    }

    /// What a tool wrote into `scratch` taken in as a file the turn made (by a
    /// rename: it is never read into memory), named `name`: the holder's in the
    /// store, under a new id, told in the turn's `files` as what the tools made.
    /// More than the scratch's cap, or than the holder's room, is refused and
    /// removed.
    pub async fn keep(&self, mut scratch: Scratch, name: &str, mime: &str, kind: Kind) -> Result<FileRecord, FileError> {
        let path = scratch.path.take().ok_or_else(|| FileError::Failed("the scratch was taken in already".to_string()))?;
        let bytes = std::fs::metadata(&path).map(|meta| meta.len()).unwrap_or(u64::MAX);
        if bytes > scratch.cap {
            let _ = std::fs::remove_file(&path);
            return Err(FileError::TooLarge);
        }
        let id = crate::ai_chat::turns::files::new_id();
        match self.store.adopt(&self.holder, Some(&id), path.clone(), name, mime, kind).await {
            Ok(record) => {
                self.made.lock().insert(record.id.clone(), Made { row: record.row(), stored: true });
                Ok(record)
            }
            Err(error) => {
                // What `adopt` did not move or remove.
                let _ = std::fs::remove_file(&path);
                Err(error)
            }
        }
    }

    /// `bytes` a tool has in hand (a generated picture, which AI-Router answers in
    /// its JSON) kept as a file the turn made, as [`Self::keep`] keeps a written one.
    pub async fn keep_bytes(&self, bytes: &[u8], name: &str, mime: &str, kind: Kind) -> Result<FileRecord, FileError> {
        let record = self.store.put(&self.holder, Some(&crate::ai_chat::turns::files::new_id()), bytes, name, mime, kind).await?;
        self.made.lock().insert(record.id.clone(), Made { row: record.row(), stored: true });
        Ok(record)
    }
}

/// A file of the store's temporary directory a tool writes what it makes into
/// (`TurnFiles::scratch`): removed when dropped, unless taken in.
pub struct Scratch {
    path: Option<PathBuf>,
    cap: u64,
}

impl Scratch {
    pub fn path(&self) -> &std::path::Path {
        self.path.as_deref().expect("a scratch is a path until it is taken in")
    }

    /// The most it may hold.
    pub fn cap(&self) -> u64 {
        self.cap
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        if let Some(path) = self.path.take() {
            let _ = std::fs::remove_file(path);
        }
    }
}

#[async_trait::async_trait]
impl ai_harness::ChatFiles for TurnFiles {
    fn find(&self, _uid: u32, id: &str) -> Result<Option<(String, FileRow)>, String> {
        let id = ai_harness::bare_id(id);
        if let Some(record) = self.store.get_in(&self.holder, id) {
            return Ok(Some((self.session.clone(), record.row())));
        }
        // Said and not written yet: found, and its bytes are not there.
        Ok(self.made.lock().get(id).map(|made| (self.session.clone(), made.row.clone())))
    }

    fn list(&self, _uid: u32, session_id: &str) -> Result<Vec<ListedFile>, String> {
        if session_id != self.session {
            return Ok(Vec::new());
        }
        let made: Vec<String> = self.made.lock().iter().filter(|(_, made)| made.stored).map(|(id, _)| id.clone()).collect();
        let mut listed: Vec<ListedFile> = made.iter().filter_map(|id| self.store.get_in(&self.holder, id)).map(|record| ListedFile { row: record.row(), made_by: Maker::Assistant }).collect();
        listed.extend(self.given.lock().iter().rev().map(|record| ListedFile { row: record.row(), made_by: Maker::User }));
        Ok(listed)
    }

    fn path_of(&self, session_id: &str, id: &str) -> Option<PathBuf> {
        if session_id != self.session {
            return None;
        }
        self.store.get_in(&self.holder, id).map(|record| self.store.path_of(&record))
    }

    fn staged(&self, _uid: u32, _id: &str) -> Option<StagedFile> {
        None
    }

    /// The bytes kept in the store as the holder's file `id`, with what the tool
    /// said of it (`append`) when it said it first. The room is the user's
    /// (`files_bytes`), taken in the transaction that records the
    /// file: tools that write at once never pass it together, and one that finds
    /// no room keeps nothing. An id of the holder's this turn did not make is
    /// not written over.
    async fn write_bytes(&self, _session_id: &str, id: &str, bytes: &[u8]) -> bool {
        if !self.writable(id) {
            return false;
        }
        let told = self.made.lock().get(id).map(|made| made.row.clone());
        let (name, mime, kind) = match &told {
            Some(row) => (row.name.clone(), row.mime.clone(), told_kind(&row.kind, &row.mime)),
            None => (id.to_string(), "application/octet-stream".to_string(), Kind::Document),
        };
        match self.store.put(&self.holder, Some(id), bytes, &name, &mime, kind).await {
            Ok(record) => {
                let mut made = self.made.lock();
                let entry = made.entry(id.to_string()).or_insert_with(|| Made { row: record.row(), stored: false });
                entry.stored = true;
                entry.row.size = record.bytes as i64;
                true
            }
            Err(error) => {
                tracing::warn!(code = error.code(), "a tool's file was not kept");
                false
            }
        }
    }

    fn room_left(&self) -> Option<u64> {
        Some(self.store.room_left(&self.holder))
    }

    fn scratch_path(&self) -> Option<PathBuf> {
        self.store.temp_path().ok()
    }

    /// The file a tool wrote at `path` (`scratch_path`), taken in as the turn's
    /// file `id` by a rename, with what the tool said of it when it said it
    /// first (`append`), as [`Self::write_bytes`] keeps bytes.
    async fn adopt(&self, _session_id: &str, id: &str, path: &std::path::Path) -> bool {
        if !self.writable(id) {
            return false;
        }
        let told = self.made.lock().get(id).map(|made| made.row.clone());
        let (name, mime, kind) = match &told {
            Some(row) => (row.name.clone(), row.mime.clone(), told_kind(&row.kind, &row.mime)),
            None => (id.to_string(), "application/octet-stream".to_string(), Kind::Document),
        };
        match self.store.adopt(&self.holder, Some(id), path.to_path_buf(), &name, &mime, kind).await {
            Ok(record) => {
                let mut made = self.made.lock();
                let entry = made.entry(id.to_string()).or_insert_with(|| Made { row: record.row(), stored: false });
                entry.stored = true;
                entry.row.size = record.bytes as i64;
                true
            }
            Err(error) => {
                tracing::warn!(code = error.code(), "a tool's file was not taken in");
                false
            }
        }
    }

    fn append(&self, _message_id: &str, id: Option<&str>, kind: &str, name: &str, mime: &str, size: i64) -> Result<String, String> {
        let id = id.map(str::to_string).unwrap_or_else(crate::ai_chat::turns::files::new_id);
        if !self.writable(&id) {
            return Err("その id のファイルは、このターンのものではありません".to_string());
        }
        let row = FileRow { id: id.clone(), name: crate::ai_chat::turns::files::clean_name(name), mime: crate::ai_chat::turns::files::sniff::clean_mime(mime), kind: kind.to_string(), size };
        let mut made = self.made.lock();
        let stored = made.get(&id).is_some_and(|made| made.stored);
        if stored {
            self.store.describe(self.holder.uid, &id, &row.name, &row.mime, told_kind(kind, &row.mime));
        }
        let size = made.get(&id).filter(|made| made.stored).map_or(size, |made| made.row.size);
        made.insert(id.clone(), Made { row: FileRow { size, ..row }, stored });
        Ok(id)
    }
}

/// The store's kind of what a tool said (`image`, `text`, `document`), with its
/// type for the sound and the video the loop calls documents.
fn told_kind(kind: &str, mime: &str) -> Kind {
    match Kind::parse(kind).unwrap_or(Kind::Document) {
        Kind::Document if mime.starts_with("audio/") => Kind::Audio,
        Kind::Document if mime.starts_with("video/") => Kind::Video,
        kind => kind,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai_chat::turns::files::Conversation;
    use ai_harness::ChatFiles;

    const ALICE: u32 = 2000;
    const BOB: u32 = 2001;

    /// The store of a test's own, over `room` bytes for `ALICE`.
    fn turn_files(room: u64) -> (TurnFiles, Files, std::path::PathBuf) {
        let dir = crate::ai_chat::turns::db::test_dir();
        let store = Files::open(Db::open_in_memory(), crate::ai_chat::turns::config::FilesConfig::in_dir(dir.join("files"))).unwrap();
        let holder = Holder { uid: ALICE, room, ttl_seconds: 60, conversation: Conversation::named("") };
        (TurnFiles::new(store.clone(), holder, "turn_a".into()), store, dir)
    }

    /// What a tool makes is kept in the store as the holder's, under the id the
    /// model reads it by, as its bytes come: read back by the turn, listed as the
    /// assistant's, kept after the turn (`settle` names it), within the room.
    #[tokio::test]
    async fn a_tools_file_is_the_holders_in_the_store_from_its_bytes_on() {
        let (files, store, dir) = turn_files(10);
        let id = files.append("m", None, "image", "../plot.png", "image/png", 8).unwrap();
        assert!(id.starts_with("file_") && id.len() == 37, "{id}");
        assert!(files.write_bytes("turn_a", &id, b"12345678").await);
        let path = files.path_of("turn_a", &id).expect("its bytes are in the store");
        assert_eq!(std::fs::read(&path).unwrap(), b"12345678");
        assert_eq!(files.find(0, &format!("chat:{id}")).unwrap().unwrap().1.name, "plot.png", "the name's last part only");
        assert_eq!(files.list(0, "turn_a").unwrap().len(), 1);
        assert!(files.list(0, "turn_b").unwrap().is_empty() && files.path_of("turn_b", &id).is_none(), "another turn's are not found");
        assert!(!files.write_bytes("turn_a", "f2", b"abc").await, "past the holder's room");
        assert!(files.write_bytes("turn_a", &id, b"0123456789").await, "a file written again counts once");
        // The bytes first, then what they are (a search's way, an MCP tool's).
        assert!(!files.write_bytes("turn_a", "later", b"x").await, "no room left");
        let (kept, lost) = files.settle();
        assert_eq!((kept.len(), kept[0].id.as_str(), kept[0].bytes, kept[0].filename.as_str(), kept[0].purpose.as_str()), (1, id.as_str(), 10, "plot.png", "output"));
        assert!(lost.is_empty());
        assert!(store.get_now(ALICE, &id).is_some(), "kept after the turn, until it runs out");
        assert!(store.get_now(BOB, &id).is_none(), "the holder's alone");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// The bytes may come before what the tool says of them; a file said and never
    /// written is named as not kept; a search's thumbnails are named too, for the
    /// conversation to keep.
    #[tokio::test]
    async fn the_bytes_and_the_row_come_in_either_order() {
        let (files, store, dir) = turn_files(1 << 20);
        let id = "7d6a1f2e-0000-4000-8000-000000000001";
        assert!(files.write_bytes("turn_a", id, b"%PDF-1.7").await);
        assert_eq!(store.get_now(ALICE, id).unwrap().name, id, "a name till the tool says one");
        files.append("m", Some(id), "document", "report.pdf", "application/pdf", 8).unwrap();
        let record = store.get_now(ALICE, id).unwrap();
        assert_eq!((record.name.as_str(), record.mime.as_str(), record.bytes), ("report.pdf", "application/pdf", 8));
        files.append("m", None, "image", "never.png", "image/png", 3).unwrap();
        let thumb = "7d6a1f2e-0000-4000-8000-000000000002";
        assert!(files.write_bytes("turn_a", thumb, b"\x89PNG").await);
        files.append("m", Some(thumb), "image", &format!("{}1.webp", ai_harness::SEARCH_THUMBNAIL_PREFIX), "image/webp", 4).unwrap();
        let (kept, lost) = files.settle();
        let mut named: Vec<&str> = kept.iter().map(|file| file.id.as_str()).collect();
        named.sort_unstable();
        assert_eq!(named, [id, thumb]);
        assert_eq!(lost, ["never.png"]);
        assert!(store.get_now(ALICE, thumb).is_some(), "the thumbnail is read by its id after the turn");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// A file of the holder's that this turn did not make is not written over,
    /// whatever id a tool gives; another holder's id is not taken either.
    #[tokio::test]
    async fn a_tool_writes_over_no_file_it_did_not_make() {
        let (files, store, dir) = turn_files(1 << 20);
        let theirs = Holder { uid: BOB, room: 1 << 20, ttl_seconds: 60, conversation: Conversation::named("") };
        let bobs = store.put(&theirs, None, b"bob's", "bob.txt", "text/plain", Kind::Text).await.unwrap();
        let mine = store.put(files.holder(), None, b"mine", "mine.txt", "text/plain", Kind::Text).await.unwrap();
        for id in [&mine.id, &bobs.id] {
            assert!(!files.write_bytes("turn_a", id, b"over").await, "{id}");
            assert!(files.append("m", Some(id), "text", "x", "text/plain", 4).is_err(), "{id}");
        }
        assert_eq!(store.read_now(ALICE, &mine.id).unwrap(), b"mine");
        assert_eq!(store.read_now(BOB, &bobs.id).unwrap(), b"bob's");
        assert!(files.find(0, &bobs.id).unwrap().is_none(), "another holder's is not found");
        assert!(files.find(0, &mine.id).unwrap().is_some(), "the holder's own is, for the model to name");
        std::fs::remove_dir_all(dir).unwrap();
    }

    fn holder_of_conversation(uid: u32, conversation: &str) -> Holder {
        Holder { uid, room: 1 << 20, ttl_seconds: 60, conversation: Conversation::named(conversation) }
    }

    /// The session `id` of `uid`'s, as the chat makes one before a turn of it.
    fn session(db: &Db, id: &str, uid: u32) {
        db.with(|conn| Ok(conn.execute("INSERT INTO ai_chat_sessions (id, owner_uid, created_at, updated_at) VALUES (?1, ?2, 1, 1)", params![id, uid])?)).unwrap();
    }

    /// What of a file the tools find, as the turn of `holder`: by its id, as the model is
    /// told of the files before it, as a miss offers candidates, and by the loop's port.
    fn sees(files: &TurnFiles, id: &str) -> [bool; 5] {
        [
            files.input(&format!("chat:{id}")).is_some(),
            ai_harness::ChatFiles::find(files, 0, id).unwrap().is_some(),
            files.earlier_note().is_some_and(|note| note.contains(id)),
            files.candidates(&[Kind::Image]).iter().any(|line| line.contains(id)),
            files.path_of("turn_x", id).is_some(),
        ]
    }

    /// A conversation's file is found by the tools of that conversation, and by the
    /// tools of the same user's other conversation in none of the five ways: not by
    /// its id, not in the note of the files before, not among a miss's candidates, not
    /// by the port. The answer to an id that is another conversation's is the answer
    /// to one that never was.
    #[tokio::test]
    async fn a_file_is_not_found_by_the_tools_of_another_conversation() {
        let dir = crate::ai_chat::turns::db::test_dir();
        let db = Db::open_in_memory();
        session(&db, "conv_a", ALICE);
        session(&db, "conv_b", ALICE);
        let store = Files::open(db, crate::ai_chat::turns::config::FilesConfig::in_dir(dir.join("files"))).unwrap();
        let a = TurnFiles::new(store.clone(), holder_of_conversation(ALICE, "conv_a"), "turn_x".into());
        let b = TurnFiles::new(store.clone(), holder_of_conversation(ALICE, "conv_b"), "turn_x".into());
        let record = store.put(a.holder(), None, b"secret", "plan.png", "image/png", Kind::Image).await.unwrap();
        assert_eq!(sees(&a, &record.id), [true; 5], "its own conversation finds it every way");
        assert_eq!(sees(&b, &record.id), [false; 5], "the same user's other conversation finds it no way");
        assert!(b.read_input(&record.id, 100).await.is_err());
        assert!(store.get_in(b.holder(), &record.id).is_none());
        assert!(!b.write_bytes("turn_x", &record.id, b"over").await, "nor writes over it");
        assert_eq!(sees(&b, "file_00000000000000000000000000000000"), [false; 5], "an id that never was is answered alike");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Another user's tools do not find it either, though they name the same conversation.
    #[tokio::test]
    async fn a_file_is_not_found_by_the_tools_of_another_user() {
        let dir = crate::ai_chat::turns::db::test_dir();
        let db = Db::open_in_memory();
        session(&db, "conv_a", ALICE);
        session(&db, "conv_b", ALICE);
        let store = Files::open(db, crate::ai_chat::turns::config::FilesConfig::in_dir(dir.join("files"))).unwrap();
        let a = TurnFiles::new(store.clone(), holder_of_conversation(ALICE, "conv_a"), "turn_x".into());
        let bob = TurnFiles::new(store.clone(), holder_of_conversation(BOB, "conv_a"), "turn_x".into());
        let record = store.put(a.holder(), None, b"secret", "plan.png", "image/png", Kind::Image).await.unwrap();
        assert_eq!(sees(&a, &record.id), [true; 5]);
        assert_eq!(sees(&bob, &record.id), [false; 5]);
        assert!(bob.read_input(&record.id, 100).await.is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Tools of one turn that write at once never pass the room together: it is
    /// taken in the transaction that records each file.
    #[tokio::test]
    async fn tools_that_write_at_once_keep_to_the_room() {
        let (files, store, dir) = turn_files(100);
        let files = Arc::new(files);
        let writes: Vec<_> = (0..16)
            .map(|at| {
                let files = files.clone();
                tokio::spawn(async move { files.write_bytes("turn_a", &format!("file_{at:032x}"), &[at as u8; 30]).await })
            })
            .collect();
        let mut kept = 0;
        for write in writes {
            kept += usize::from(write.await.unwrap());
        }
        assert_eq!(kept, 3, "30 bytes each in a room of 100");
        assert_eq!(store.held(), 90);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// chat-http-request-files-2026-11-30.md: the room left shrinks as the
    /// holder keeps files; a file written at the scratch path is taken in by a
    /// rename, told as the turn's under the name the tool gives it; one past the
    /// room is not, and its path is the caller's to remove.
    #[tokio::test]
    async fn a_downloaded_file_is_taken_in_to_the_room_left() {
        use ai_harness::ChatFiles;
        let (files, _store, dir) = turn_files(100);
        assert_eq!(files.room_left(), Some(100));
        let path = files.scratch_path().unwrap();
        std::fs::write(&path, [7u8; 60]).unwrap();
        let id = crate::ai_chat::turns::files::new_id();
        assert!(files.adopt("turn_a", &id, &path).await);
        assert!(!path.exists(), "moved, not copied");
        files.append("m", Some(&id), "image", "photo.png", "image/png", 60).unwrap();
        assert_eq!(files.room_left(), Some(40));
        let found = files.find(0, &id).unwrap().unwrap().1;
        assert_eq!((found.name.as_str(), found.size), ("photo.png", 60));
        let path = files.scratch_path().unwrap();
        std::fs::write(&path, [8u8; 50]).unwrap();
        assert!(!files.adopt("turn_a", &crate::ai_chat::turns::files::new_id(), &path).await, "50 bytes in the 40 left");
        let _ = std::fs::remove_file(&path);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// What a tool writes for the turn (C3): a scratch dropped leaves nothing; one
    /// past its cap is refused and removed; one kept is the holder's file, moved
    /// rather than copied, told as the turn's; a tool's input is the holder's file
    /// alone.
    #[tokio::test]
    async fn a_tools_scratch_is_kept_whole_or_not_at_all() {
        let (files, store, dir) = turn_files(100);
        let scratch = files.scratch().unwrap();
        std::fs::write(scratch.path(), b"x").unwrap();
        let path = scratch.path().to_path_buf();
        drop(scratch);
        assert!(!path.exists(), "a scratch nobody kept is gone");

        let scratch = files.scratch().unwrap();
        assert_eq!(scratch.cap(), 100, "the holder's room");
        std::fs::write(scratch.path(), [0u8; 101]).unwrap();
        let path = scratch.path().to_path_buf();
        assert!(matches!(files.keep(scratch, "big.bin", "application/octet-stream", Kind::Document).await, Err(FileError::TooLarge)));
        assert!(!path.exists(), "what was past the cap is removed");

        let scratch = files.scratch().unwrap();
        std::fs::write(scratch.path(), b"hello").unwrap();
        let path = scratch.path().to_path_buf();
        let record = files.keep(scratch, "../made.txt", "text/plain", Kind::Text).await.unwrap();
        assert_eq!((record.name.as_str(), record.bytes), ("made.txt", 5));
        assert!(!path.exists(), "taken in by a rename");
        assert_eq!(store.read_now(ALICE, &record.id).unwrap(), b"hello");
        let pictured = files.keep_bytes(b"\x89PNG", "p.png", "image/png", Kind::Image).await.unwrap();
        let (kept, lost) = files.settle();
        assert_eq!((kept.len(), lost.len()), (2, 0), "told as what the turn made");
        assert!(kept.iter().any(|file| file.id == pictured.id));

        assert_eq!(files.input(&format!("chat:{}", record.id)).map(|(found, _)| found.id), Some(record.id.clone()));
        let bob = Holder { uid: BOB, room: 100, ttl_seconds: 60, conversation: Conversation::named("") };
        let bobs = store.put(&bob, None, b"bob's", "bob.txt", "text/plain", Kind::Text).await.unwrap();
        assert!(files.input(&bobs.id).is_none(), "another holder's file is not a tool's input");
        assert!(files.read_input(&bobs.id, 100).await.is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// What the machine says of AI-Router's services is what AI-Router said for the
    /// turn's token: a service it may use that AI-Router found up, or not (not
    /// asked yet is not offered: C6); nothing known without AI-Router.
    #[test]
    fn ai_routers_services_are_what_it_said() {
        let capabilities: ai_router_client::Capabilities = serde_json::from_value(serde_json::json!({
            "router": {"version": "0.2.0"},
            "token": {"id": "t", "name": "chat", "default_class": "interactive", "max_class": "interactive", "classes": ["interactive"],
                      "concurrency": {"interactive": 1, "user_job": 1, "batch": 1}, "rate_per_minute": 60, "external_providers": false, "jobs": false, "memo": false},
            "services": [{"kind": "whisper", "state": "up", "rows": 1, "up": 1}, {"kind": "music", "state": "down", "rows": 1, "up": 0}, {"kind": "search", "state": "unknown", "rows": 0, "up": 0}],
            "rows": [], "tools": {"providers": {}}
        }))
        .unwrap();
        let client = ai_router_client::RouterClient::of(&reqwest::Client::new(), "http://127.0.0.1:1", "air_x").unwrap();
        let router = RouterSide::new(client, Arc::new(capabilities), Arc::new(tokio::sync::Semaphore::new(1)), ai_contract::lease::LeaseClass::Interactive);
        assert!(!router.runs_jobs());
        let reach = ChatReach { deployment: Arc::default(), router: Some(Arc::new(router)), music: Vec::new(), mesh: None, separation: Vec::new(), upscale: Vec::new(), background_removal: None };
        assert_eq!(reach.router_service(ServiceKind::Whisper), Some(true));
        assert_eq!(reach.router_service(ServiceKind::Search), Some(false), "not asked yet by AI-Router is not offered");
        assert_eq!(reach.router_service(ServiceKind::Music), Some(false), "found down");
        assert_eq!(reach.router_service(ServiceKind::ImageGen), Some(false), "not the token's");
        let alone = ChatReach { deployment: Arc::default(), router: None, music: Vec::new(), mesh: None, separation: Vec::new(), upscale: Vec::new(), background_removal: None };
        assert_eq!(alone.router_service(ServiceKind::Whisper), None);
    }

    /// What AI-Router said of the mesh engines reaches a tool through the `Arc` the
    /// turn holds the reach by (the trait's default would say nothing).
    #[test]
    fn the_mesh_engines_said_are_read_through_the_turns_arc() {
        let mesh = ai_router_client::engines::MeshEngines { trellis2: Some(Default::default()), ..Default::default() };
        let reach: Arc<ChatReach> = Arc::new(ChatReach { deployment: Arc::default(), router: None, music: Vec::new(), mesh: Some(mesh.clone()), separation: Vec::new(), upscale: Vec::new(), background_removal: None });
        assert_eq!(Reachability::mesh_engines(&reach), Some(&mesh));
        let said: &dyn Reachability = &reach;
        assert!(said.mesh_engines().is_some_and(|engines| engines.trellis2.is_some()));
    }

    /// A card that ran out is removed by the sweep, though no new
    /// card came; one still waiting stays.
    #[test]
    fn cards_that_ran_out_are_swept() {
        let db = Db::open_in_memory();
        db.with(|conn| {
            conn.execute("INSERT INTO ai_chat_engine_cards (id, owner_uid, turn_id, body, created_at, expires_at) VALUES ('old', 2000, NULL, '{\"preview\": \"secret\"}', 1, 1000)", [])?;
            conn.execute("INSERT INTO ai_chat_engine_cards (id, owner_uid, turn_id, body, created_at, expires_at) VALUES ('new', 2000, NULL, '{}', 1, 3000)", [])?;
            Ok(())
        })
        .unwrap();
        assert_eq!(sweep_cards(&db, 2000).unwrap(), 1);
        let left: Vec<String> = db.with(|conn| Ok(conn.prepare("SELECT id FROM ai_chat_engine_cards")?.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?)).unwrap();
        assert_eq!(left, ["new"]);
        assert_eq!(sweep_cards(&db, 2000).unwrap(), 0);
    }

    /// A card is its user's row, whatever number the harness knew the user by when it
    /// was made: after a restart, when the numbers begin again, the same number of
    /// another user takes nothing of it.
    #[test]
    fn a_card_is_its_users_and_not_the_harness_numbers() {
        let db = Db::open_in_memory();
        let of = |user: u32, owner_uid: u32| DbPending { db: db.clone(), user, owner_uid, ttl: Duration::from_secs(60) };
        of(1, ALICE).put("op", 1, Some("turn_a"), &serde_json::json!({"n": 1}), 0, 0).unwrap();
        assert!(of(1, ALICE).put("op2", 2, None, &Value::Null, 0, 0).is_err(), "a number that is not this turn's user");
        let bob = of(1, BOB);
        assert!(bob.peek("op").is_none());
        assert!(matches!(bob.take("op", 1, 0), Ok(PendingTake::Forbidden)));
        let alice = of(7, ALICE);
        assert_eq!(alice.peek("op"), Some((Some("turn_a".to_string()), serde_json::json!({"n": 1}))));
        assert!(matches!(alice.take("op", 7, 0), Ok(PendingTake::Found { .. })));
        assert!(matches!(alice.take("op", 7, 0), Ok(PendingTake::Missing)), "once");
    }

    /// Past the limit the oldest cards go, in the order they were made though they
    /// were made in one second; another user's stay.
    #[test]
    fn the_oldest_cards_go_past_the_limit() {
        let db = Db::open_in_memory();
        let alice = DbPending { db: db.clone(), user: 1, owner_uid: ALICE, ttl: Duration::from_secs(60) };
        let bob = DbPending { db: db.clone(), user: 2, owner_uid: BOB, ttl: Duration::from_secs(60) };
        bob.put("bobs", 2, None, &Value::Null, 0, 3).unwrap();
        // Ids that sort against the order they are made in.
        for id in ["e", "d", "c", "b", "a"] {
            alice.put(id, 1, None, &Value::Null, 0, 3).unwrap();
        }
        let left: Vec<&str> = ["e", "d", "c", "b", "a"].into_iter().filter(|id| alice.peek(id).is_some()).collect();
        assert_eq!(left, ["c", "b", "a"]);
        assert!(bob.peek("bobs").is_some());
    }

    /// A card is there for the seconds it was given and not one more.
    #[test]
    fn a_card_runs_out_at_its_time() {
        let db = Db::open_in_memory();
        let alice = DbPending { db: db.clone(), user: 1, owner_uid: ALICE, ttl: Duration::from_secs(60) };
        alice.put("op", 1, None, &Value::Null, 0, 0).unwrap();
        let (made, expires): (i64, i64) = db.read(|conn| Ok(conn.query_row("SELECT created_at, expires_at FROM ai_chat_engine_cards", [], |row| Ok((row.get(0)?, row.get(1)?)))?)).unwrap();
        assert!((now_secs() - made).abs() <= 5, "seconds");
        assert_eq!(expires - made, 60);
        assert_eq!(sweep_cards(&db, expires - 1).unwrap(), 0);
        assert_eq!(sweep_cards(&db, expires).unwrap(), 1);
    }
}
