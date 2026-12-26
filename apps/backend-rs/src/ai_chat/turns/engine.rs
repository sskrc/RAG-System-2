//! The turn engine as the chat (`chat_turn`) calls it: in this process, for one
//! user at a time. It keeps the shape of the calls the chat made of the chat
//! server (a turn's events as `TurnEvent`s, the answers to its calls, a card's
//! decision, the stop, a file put and read), so the chat's own code changes its
//! source and not its logic (ai-chat-move-back-2026-11-20.md C2).
//!
//! [`Engine`] is what is made once (the turns, the engine's files); [`ChatLine`]
//! is the engine as one user of a conversation asks it: the user is the logged-in
//! user (`uid`), and the caller of the turn engine is made of the settings.

use super::caller::{owner_of, Caller};
use super::capabilities;
use super::config::Config;
use super::db::Db;
use super::files::{FileError, FileRecord, Files, Holder};
use super::liveness::Liveness;
use super::refusal::Refusal;
use super::request::{parse_body, Decision};
use super::run::start;
use super::Turns;
use crate::common::settings::Settings;
use crate::stores::settings_store::SettingsStore;
use ai_harness::HostToolOutcome;
use futures::{Stream, StreamExt};
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;
use tokio::io::AsyncReadExt;

/// What the engine says went wrong: a refusal with its code, or what could not be
/// read or done in words for a log.
#[derive(Debug, Clone)]
pub enum Error {
    Refused(Refusal),
    Unreadable(String),
}

impl Error {
    /// The refusal's code, when it is one.
    pub fn code(&self) -> Option<&str> {
        match self {
            Error::Refused(refusal) => Some(refusal.code()),
            Error::Unreadable(_) => None,
        }
    }

    /// Whether trying again later may work: the refusal says when.
    pub fn is_temporary(&self) -> bool {
        self.retry_after_seconds().is_some()
    }

    /// How long to wait before trying again, when the refusal says.
    pub fn retry_after(&self) -> Option<std::time::Duration> {
        self.retry_after_seconds().map(std::time::Duration::from_secs)
    }

    /// Seconds to wait before trying again, when the refusal says.
    pub fn retry_after_seconds(&self) -> Option<u64> {
        match self {
            Error::Refused(refusal) => refusal.retry_after_seconds(),
            Error::Unreadable(_) => None,
        }
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Refused(refusal) => write!(f, "{refusal}"),
            Error::Unreadable(why) => f.write_str(why),
        }
    }
}

impl std::error::Error for Error {}

impl From<Refusal> for Error {
    fn from(refusal: Refusal) -> Self {
        Error::Refused(refusal)
    }
}

impl From<FileError> for Error {
    fn from(error: FileError) -> Self {
        match error {
            FileError::NotAllowed | FileError::Full | FileError::TooLarge | FileError::Busy | FileError::NotFound | FileError::Taken => Error::Refused(Refusal::new(error.code())),
            FileError::Failed(why) => Error::Unreadable(why),
        }
    }
}

pub type Result<T> = std::result::Result<T, Error>;

/// One event of a turn: its number, its type and its body.
#[derive(Debug, Clone, PartialEq)]
pub struct TurnEvent {
    /// Its number in the turn, from 0: where to follow it from after a break.
    pub seq: u64,
    /// `turn_started`, `content`, `tool_start`, `host_tool_call`, `turn_end`, ...
    pub kind: String,
    /// The event as the engine made it, `type` and `seq` among its fields.
    pub data: Value,
}

/// The events of a turn, read as they are made.
pub struct TurnStream {
    turn_id: String,
    events: Pin<Box<dyn Stream<Item = Value> + Send>>,
}

impl std::fmt::Debug for TurnStream {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TurnStream").field("turn_id", &self.turn_id).finish()
    }
}

impl TurnStream {
    fn of(turn: &Arc<super::live::LiveTurn>, after: Option<u64>) -> Self {
        Self { turn_id: turn.id.clone(), events: Box::pin(turn.events(after)) }
    }

    /// A stream of events made by something other than the engine (a test's
    /// scripted line).
    #[cfg(test)]
    pub fn from_events(turn_id: &str, events: impl Stream<Item = Value> + Send + 'static) -> Self {
        Self { turn_id: turn_id.to_string(), events: Box::pin(events) }
    }

    /// The turn's id, to follow it again, answer its calls and stop it by.
    pub fn turn_id(&self) -> Option<&str> {
        Some(self.turn_id.as_str())
    }

    /// The next event; None when the turn is over.
    pub async fn next(&mut self) -> Option<Result<TurnEvent>> {
        let data = self.events.next().await?;
        let kind = data.get("type").and_then(Value::as_str).unwrap_or("message").to_string();
        let seq = data.get("seq").and_then(Value::as_u64).unwrap_or(0);
        Some(Ok(TurnEvent { seq, kind, data }))
    }
}

/// What makes the copy of a picture a model is shown: this backend's own
/// converters (`image_copy`), as the files' tools make theirs.
pub struct FsPictures;

#[async_trait::async_trait]
impl ai_harness::ImageCopies for FsPictures {
    async fn copy_bytes(&self, bytes: Vec<u8>, mime: &str) -> std::result::Result<ai_harness::ImageCopy, String> {
        super::super::image_copy::from_bytes(bytes, mime).await
    }

    async fn copy_thumbnail(&self, bytes: Vec<u8>, coder: &'static str) -> std::result::Result<ai_harness::ImageCopy, String> {
        super::super::image_copy::thumbnail_from_bytes(bytes, coder).await
    }
}

/// What draws a design for the model that made it: this backend's browser, as the
/// design area draws it (`design::view`, design-capture-for-model-2026-12-01.md).
pub struct FsDesigns(pub crate::services::context::AppContext);

impl FsDesigns {
    /// The drawing for a turn of the user `uid` (the backend's user: the turn's end user,
    /// `Caller::of_user`), in that user's browser.
    pub fn for_user(&self, uid: u32) -> UserDesigns {
        UserDesigns { app: self.0.clone(), uid }
    }
}

/// [`FsDesigns`] for one user's turn.
pub struct UserDesigns {
    app: crate::services::context::AppContext,
    uid: u32,
}

#[async_trait::async_trait]
impl ai_harness::DesignViews for UserDesigns {
    async fn draw(&self, html: &str) -> std::result::Result<ai_harness::DesignShots, String> {
        super::super::design::view::draw_design(&self.app, self.uid, html).await
    }

    async fn run(&self, html: &str, script: &str) -> std::result::Result<ai_harness::DesignRun, String> {
        super::super::design::view::run_in_design(&self.app, self.uid, html, script).await
    }
}

/// What a turn can do as last worked out, and when (`Engine::heard`).
type Heard = Arc<parking_lot::RwLock<Option<(std::time::Instant, Arc<ai_harness::capabilities::Capabilities>)>>>;

/// What is made once: the turns, the engine's rows and files, and the settings
/// every call reads its caller from.
#[derive(Clone)]
pub struct Engine {
    pub turns: Arc<Turns>,
    pub db: Db,
    pub files: Files,
    settings: Arc<SettingsStore>,
    /// What a turn can do, as it was last worked out (`refresh_capabilities`), for
    /// the readers that cannot wait for it (the status, the model menu).
    heard: Heard,
    /// Ends the background tasks of this engine ([`Self::retire`]).
    stop: tokio_util::sync::CancellationToken,
}

/// How long an engine that was replaced waits for its running turns before its
/// MCP connections are closed all the same.
const RETIRE_WAIT_MAX: std::time::Duration = std::time::Duration::from_secs(30 * 60);

/// How long a file of a conversation that does not exist is left before the sweep
/// removes it (a turn may write one just as its conversation is made or deleted).
const ORPHAN_GRACE_MS: i64 = 10 * 60 * 1000;

/// How long what a turn can do is taken as it was before it is worked out again.
const CAPABILITIES_FRESH: std::time::Duration = std::time::Duration::from_secs(15);

impl Engine {
    /// The engine over the backend's handles. `data_dir`: where its files and its
    /// trace are kept. An error is why the files' store could not be opened (a
    /// directory that is not the engine's own).
    pub fn open(app: &crate::services::context::AppContext, data_dir: &Path) -> super::error::Result<Self> {
        let settings = app.settings.clone();
        let config = Config::from_settings(&settings.current(), data_dir);
        let db = Db::new(app.ai_chat_store.database());
        let files = Files::open(db.clone(), config.files.clone())?;
        let clients = rag_core::http::ChatClients::new().map_err(super::error::Error::Invalid)?;
        let liveness = Liveness::new(app.liveness.clone());
        let turns = Turns::new(clients, &config, liveness, rag_core::converter_sandbox::hidden_dirs, Some(Arc::new(FsPictures)), Some(Arc::new(FsDesigns(app.clone()))));
        tracing::info!(media = turns.confines_children, "what the converters of this machine run for the chat's tools");
        Ok(Self { turns, db, files, settings, heard: Arc::default(), stop: tokio_util::sync::CancellationToken::new() })
    }

    /// What a turn can do, as last worked out; none before the first time.
    pub fn peek_capabilities(&self) -> Option<Arc<ai_harness::capabilities::Capabilities>> {
        self.heard.read().as_ref().map(|(_, capabilities)| capabilities.clone())
    }

    /// A test's way of saying what a turn can do.
    #[cfg(test)]
    pub fn heard_as(&self, capabilities: ai_harness::capabilities::Capabilities) {
        *self.heard.write() = Some((std::time::Instant::now(), Arc::new(capabilities)));
    }

    /// What a turn can do, worked out again when it is older than a round.
    pub async fn capabilities_cached(&self) -> Arc<ai_harness::capabilities::Capabilities> {
        if let Some((at, capabilities)) = self.heard.read().as_ref() {
            if at.elapsed() < CAPABILITIES_FRESH {
                return capabilities.clone();
            }
        }
        self.refresh_capabilities().await
    }

    /// Work out what a turn can do now and keep it for the readers.
    pub async fn refresh_capabilities(&self) -> Arc<ai_harness::capabilities::Capabilities> {
        let capabilities = Arc::new(self.capabilities(0).await);
        *self.heard.write() = Some((std::time::Instant::now(), capabilities.clone()));
        capabilities
    }

    /// The tasks that keep the engine tidy and that hear the sandbox broker; run
    /// while the backend runs.
    pub fn spawn_background(&self) {
        let (turns, db, files, stop) = (self.turns.clone(), self.db.clone(), self.files.clone(), self.stop.clone());
        tokio::spawn(async move {
            let mut every = tokio::time::interval(std::time::Duration::from_secs(60));
            loop {
                tokio::select! {
                    _ = stop.cancelled() => break,
                    _ = every.tick() => {}
                }
                turns.sweep();
                match db.run(|db| super::ports::sweep_cards(db, super::util::now_ms())).await {
                    Ok(0) => {}
                    Ok(swept) => tracing::info!(swept, "cards of the chat's tools that ran out were removed"),
                    Err(error) => tracing::warn!(%error, "the cards that ran out could not be removed"),
                }
            }
        });
        let (sweeper, stop) = (files.clone(), self.stop.clone());
        tokio::spawn(async move {
            let mut every = tokio::time::interval(sweeper.config().sweep_every());
            loop {
                tokio::select! {
                    _ = stop.cancelled() => break,
                    _ = every.tick() => {}
                }
                let swept = sweeper.sweep().await;
                if swept > 0 {
                    tracing::info!(swept, "files of the chat's that ran out were removed");
                }
                let orphans = sweeper.sweep_orphans(ORPHAN_GRACE_MS).await;
                if orphans > 0 {
                    tracing::info!(orphans, "files of conversations that are gone were removed");
                }
            }
        });
        let (engine, stop) = (self.clone(), self.stop.clone());
        tokio::spawn(async move {
            let mut every = tokio::time::interval(CAPABILITIES_FRESH);
            loop {
                tokio::select! {
                    _ = stop.cancelled() => break,
                    _ = every.tick() => {}
                }
                engine.turns.round_externals().await;
                engine.refresh_capabilities().await;
            }
        });
        if self.turns.config.code_sandbox {
            let (turns, stop) = (self.turns.clone(), self.stop.clone());
            tokio::spawn(async move {
                tokio::select! {
                    _ = stop.cancelled() => {}
                    _ = turns.watch_sandbox() => {}
                }
            });
        }
    }

    /// This engine is replaced by another (the settings changed): its background
    /// tasks end now, and its MCP connections close once its running turns have
    /// ended (a turn is never cut for it; at the latest after [`RETIRE_WAIT_MAX`]).
    pub async fn retire(self: Arc<Self>) {
        self.stop.cancel();
        let started = std::time::Instant::now();
        while self.turns.running() > 0 && started.elapsed() < RETIRE_WAIT_MAX {
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        }
        self.turns.chat.mcp.close_all().await;
    }

    /// The settings now.
    pub fn settings(&self) -> Arc<Settings> {
        self.settings.current()
    }

    /// The caller of the user `uid`: the settings' policy and AI-Router token.
    pub fn caller(&self, uid: u32) -> Caller {
        Caller::of_user(uid, &self.settings())
    }

    /// What a turn of the user `uid` can do now (`GET /v1/capabilities` of the
    /// server it was): the tools, the models, the limits.
    pub async fn capabilities(&self, uid: u32) -> ai_harness::capabilities::Capabilities {
        let caller = self.caller(uid);
        let end_user = caller.end_user.clone();
        let holder = Holder::of(&caller, Some(&end_user), "").expect("the caller's own user");
        capabilities::answer(self, &caller, Some(&end_user), holder).await
    }

    /// Every file of the conversation `conversation` (a chat session's id) of the
    /// user `uid` removed from the engine's store, and its copies no other
    /// conversation of the user holds. How many files went.
    pub async fn delete_conversation_files(&self, uid: u32, conversation: &str) -> usize {
        let owner = super::caller::owner_of(&self.caller(uid));
        self.files.delete_conversation(&owner, conversation).await
    }

    /// The engine as `uid` asks it, for the conversation `conversation` ('' when
    /// none is known yet).
    pub fn line(self: &Arc<Self>, uid: u32, conversation: &str) -> ChatLine {
        // A call that names no conversation is a conversation of its own: the
        // empty name is no bucket every such call shares (files are found by
        // owner and conversation both).
        let conversation = if conversation.trim().is_empty() { format!("{}{}", super::files::UNSCOPED_PREFIX, uuid::Uuid::new_v4()) } else { conversation.to_string() };
        ChatLine::new(Arc::new(EngineLine { engine: self.clone(), caller: self.caller(uid), conversation }))
    }
}

/// What a user's line to the engine does: the calls the chat makes of the engine
/// for one user in one conversation. [`EngineLine`] is the engine's own; a test
/// puts a scripted one behind [`ChatLine`] (`ai_chat::scripted_line`).
#[async_trait::async_trait]
pub trait Line: Send + Sync {
    /// The user, as a turn is told them.
    fn end_user(&self) -> &str;
    /// What a turn can do now, worked out again when it is older than a round.
    async fn capabilities_cached(&self) -> Arc<ai_harness::capabilities::Capabilities>;
    /// Whether the user's turns may skip confirmations.
    fn skips(&self) -> bool;
    async fn start_turn(&self, body: Value) -> Result<TurnStream>;
    async fn decide(&self, turn_id: &str, body: Value) -> Result<TurnStream>;
    async fn follow_turn(&self, id: &str, after: Option<u64>) -> Result<TurnStream>;
    async fn answer_host_call(&self, turn_id: &str, call_id: &str, outcome: HostToolOutcome) -> Result<()>;
    async fn stop_turn(&self, id: &str) -> Result<bool>;
    /// A message the user sent while the turn `id` answers, for its loop.
    async fn steer(&self, id: &str, message_id: &str, text: &str) -> Result<SteerTaken>;
    async fn upload_file_path(&self, name: &str, path: &Path) -> Result<FileRecord>;
    /// The file `file`, open already, up to `most` bytes of it (a longer one is an error).
    async fn upload_open_file(&self, name: &str, file: std::fs::File, most: u64) -> Result<FileRecord>;
    async fn upload_file(&self, name: &str, bytes: &[u8]) -> Result<FileRecord>;
    /// The bytes of a file of this conversation, up to `max_bytes`.
    async fn file_content(&self, id: &str, max_bytes: usize) -> Result<Vec<u8>>;
    /// A file of this conversation, and where its bytes lie.
    async fn file_path(&self, id: &str) -> Result<(FileRecord, PathBuf)>;
}

/// The engine as one user of one conversation asks it.
#[derive(Clone)]
pub struct ChatLine(Arc<dyn Line>);

impl ChatLine {
    pub fn new(line: Arc<dyn Line>) -> Self {
        Self(line)
    }

    /// The user, as a turn is told them.
    pub fn end_user(&self) -> &str {
        self.0.end_user()
    }

    /// What a turn can do now, worked out again when it is older than a round.
    pub async fn capabilities_cached(&self) -> Arc<ai_harness::capabilities::Capabilities> {
        self.0.capabilities_cached().await
    }

    /// Whether the user's turns may skip confirmations: the settings' full
    /// access.
    pub fn skips(&self) -> bool {
        self.0.skips()
    }

    /// Start a turn and read its events. Dropping the stream does not stop the
    /// turn: it runs to its end and can be followed again; [`Self::stop_turn`]
    /// stops it.
    pub async fn start_turn(&self, body: &impl Serialize) -> Result<TurnStream> {
        self.0.start_turn(value_of(body)?).await
    }

    /// The user's decision on the card that stopped the turn `turn_id`: a turn's
    /// body with `decision` in it, and the events of the turn that goes on from it.
    pub async fn decide(&self, turn_id: &str, body: &impl Serialize) -> Result<TurnStream> {
        self.0.decide(turn_id, value_of(body)?).await
    }

    /// The events of the turn `id` after the number `after`, and those still to
    /// come. None is from the first.
    pub async fn follow_turn(&self, id: &str, after: Option<u64>) -> Result<TurnStream> {
        self.0.follow_turn(id, after).await
    }

    /// The app's answer to a call of its tool. `call_not_waiting` is an error: the
    /// turn stopped waiting, or was answered already.
    pub async fn answer_host_call(&self, turn_id: &str, call_id: &str, outcome: HostToolOutcome) -> Result<()> {
        self.0.answer_host_call(turn_id, call_id, outcome).await
    }

    /// Stop the turn `id`. Whether it was still running.
    pub async fn stop_turn(&self, id: &str) -> Result<bool> {
        self.0.stop_turn(id).await
    }

    /// A message the user sent while the turn `id` answers: its loop reads it
    /// before it next asks the model (chat-steer-and-stop-restore-2026-11-23.md).
    pub async fn steer(&self, id: &str, message_id: &str, text: &str) -> Result<SteerTaken> {
        self.0.steer(id, message_id, text).await
    }

    /// Put the file at `path` in the engine's store as the user's, streamed: its
    /// type is read off its bytes. The same bytes of the same user are one file.
    pub async fn upload_file_path(&self, name: &str, path: &Path) -> Result<FileRecord> {
        self.0.upload_file_path(name, path).await
    }

    /// [`Self::upload_file_path`] for a file open already: one whose name is another
    /// user's to change (a download of the browser's) is read through its descriptor,
    /// up to `most` bytes (a longer one is an error).
    pub async fn upload_open_file(&self, name: &str, file: std::fs::File, most: u64) -> Result<FileRecord> {
        self.0.upload_open_file(name, file, most).await
    }

    /// Put `bytes` in the engine's store as the user's file `name`.
    pub async fn upload_file(&self, name: &str, bytes: impl AsRef<[u8]>) -> Result<FileRecord> {
        self.0.upload_file(name, bytes.as_ref()).await
    }

    /// The bytes of a file of this conversation, up to `max_bytes` (a longer one is
    /// an error: the caller names what it will keep in memory).
    pub async fn file_content(&self, id: &str, max_bytes: usize) -> Result<Vec<u8>> {
        self.0.file_content(id, max_bytes).await
    }

    /// A file of this conversation (its name, its size) and where its bytes
    /// lie: for a copy made file to file, of a file too large to hold in memory.
    /// The place is the engine's: it is read, never written, moved or linked.
    pub async fn file_path(&self, id: &str) -> Result<(FileRecord, PathBuf)> {
        self.0.file_path(id).await
    }
}

/// What came of a message sent to a running turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SteerTaken {
    /// In the turn's inbox: the loop reads it before it next asks the model.
    Taken,
    /// The loop has ended, or is ending: the message is the next turn's.
    Ending,
    /// Empty, too long, or too many waiting.
    Unfit,
}

fn value_of(body: &impl Serialize) -> Result<Value> {
    serde_json::to_value(body).map_err(|error| Error::Unreadable(error.to_string()))
}

/// The engine's own line: one user's, in one conversation.
pub struct EngineLine {
    engine: Arc<Engine>,
    caller: Caller,
    conversation: String,
}

#[async_trait::async_trait]
impl Line for EngineLine {
    fn end_user(&self) -> &str {
        &self.caller.end_user
    }

    async fn capabilities_cached(&self) -> Arc<ai_harness::capabilities::Capabilities> {
        self.engine.capabilities_cached().await
    }

    fn skips(&self) -> bool {
        self.caller.policy.skip_confirmation
    }

    async fn start_turn(&self, body: Value) -> Result<TurnStream> {
        let body = body_of(&body)?;
        if body.decision.is_some() {
            return Err(Refusal::new("invalid_turn").into());
        }
        let turn = start(self.engine.as_ref().clone(), self.caller.clone(), &self.conversation, body, None, None).await?;
        Ok(TurnStream::of(&turn, None))
    }

    async fn decide(&self, turn_id: &str, body: Value) -> Result<TurnStream> {
        let body = body_of(&body)?;
        let Some(decision) = body.decision.clone() else {
            return Err(Refusal::new("decision_missing").into());
        };
        let decision: Decision = decision;
        if !matches!(decision.outcome.as_str(), "approved" | "rejected" | "answered" | "skipped") {
            return Err(Refusal::new("invalid_decision").into());
        }
        let turn = start(self.engine.as_ref().clone(), self.caller.clone(), &self.conversation, body, Some(decision), Some(turn_id)).await?;
        Ok(TurnStream::of(&turn, None))
    }

    async fn follow_turn(&self, id: &str, after: Option<u64>) -> Result<TurnStream> {
        Ok(TurnStream::of(&self.turn(id)?, after))
    }

    async fn answer_host_call(&self, turn_id: &str, call_id: &str, outcome: HostToolOutcome) -> Result<()> {
        if self.turn(turn_id)?.answer(call_id, outcome) {
            Ok(())
        } else {
            Err(Refusal::new("call_not_waiting").into())
        }
    }

    async fn stop_turn(&self, id: &str) -> Result<bool> {
        let turn = self.turn(id)?;
        let running = turn.ended_at().is_none();
        turn.stop.cancel();
        Ok(running)
    }

    async fn steer(&self, id: &str, message_id: &str, text: &str) -> Result<SteerTaken> {
        Ok(match self.turn(id)?.steer.put(message_id, text) {
            Ok(()) => SteerTaken::Taken,
            Err(ai_harness::SteerRefusal::Closed) => SteerTaken::Ending,
            Err(ai_harness::SteerRefusal::Unfit) => SteerTaken::Unfit,
        })
    }

    async fn upload_file_path(&self, name: &str, path: &Path) -> Result<FileRecord> {
        let file = tokio::fs::File::open(path).await.map_err(|_| Error::Unreadable("the file could not be opened".to_string()))?;
        self.upload_open_file(name, file.into_std().await, u64::MAX).await
    }

    async fn upload_open_file(&self, name: &str, file: std::fs::File, most: u64) -> Result<FileRecord> {
        let mut file = tokio::fs::File::from_std(file);
        self.receive(name, |spool| async move {
            let mut spool = spool;
            let mut buffer = vec![0u8; 1 << 20];
            let mut left = most;
            loop {
                let read = file.read(&mut buffer).await.map_err(|error| FileError::Failed(error.to_string()))?;
                if read == 0 {
                    return Ok(spool);
                }
                left = left.checked_sub(read as u64).ok_or(FileError::TooLarge)?;
                spool.write(&buffer[..read]).await?;
            }
        })
        .await
    }

    async fn upload_file(&self, name: &str, bytes: &[u8]) -> Result<FileRecord> {
        let bytes = bytes.to_vec();
        self.receive(name, |mut spool| async move {
            spool.write(&bytes).await?;
            Ok(spool)
        })
        .await
    }

    async fn file_content(&self, id: &str, max_bytes: usize) -> Result<Vec<u8>> {
        let id = id.strip_prefix(ai_host_contract::chat_files::PREFIX).unwrap_or(id);
        let (_, bytes) = self.engine.files.read_in(&self.holder(), id, max_bytes as u64).await?;
        Ok(bytes)
    }

    async fn file_path(&self, id: &str) -> Result<(FileRecord, PathBuf)> {
        let id = id.strip_prefix(ai_host_contract::chat_files::PREFIX).unwrap_or(id);
        let record = self.engine.files.get_in(&self.holder(), id).ok_or(FileError::NotFound)?;
        let path = self.engine.files.path_of(&record);
        Ok((record, path))
    }
}

impl EngineLine {
    fn turn(&self, id: &str) -> Result<Arc<super::live::LiveTurn>> {
        self.engine.turns.get(id, &owner_of(&self.caller)).ok_or_else(|| Refusal::new("turn_not_found").into())
    }

    fn holder(&self) -> Holder {
        Holder::of(&self.caller, Some(&self.caller.end_user), &self.conversation).expect("the caller's own user")
    }

    async fn receive<F, Fut>(&self, name: &str, fill: F) -> Result<FileRecord>
    where
        F: FnOnce(super::files::Spool) -> Fut,
        Fut: std::future::Future<Output = std::result::Result<super::files::Spool, FileError>>,
    {
        let holder = self.holder();
        let files = &self.engine.files;
        let hold = files.begin(&holder)?;
        let spool = files.receive(&holder, hold).await?;
        let spooled = fill(spool).await?.finish().await?;
        Ok(files.commit_upload(&holder, spooled, name).await?)
    }
}

fn body_of(body: &impl Serialize) -> Result<super::request::TurnBody> {
    let bytes = serde_json::to_vec(body).map_err(|error| Error::Unreadable(error.to_string()))?;
    Ok(parse_body(&bytes)?)
}
