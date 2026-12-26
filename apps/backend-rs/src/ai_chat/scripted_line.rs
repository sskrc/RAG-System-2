//! A scripted line to the turn engine, for the tests of the chat's turn
//! (`chat_turn_tests`): it plays the events of a turn the test writes, as the
//! engine would stream them, and keeps what the chat asked of it. It stands
//! where `turns::engine::EngineLine` does (`ServerState::scripted`), so the chat
//! code under test is the real one: the loop that reads the events, runs the
//! app's tools for `host_tool_call`, keeps the rows and the cards.
//!
//! What it holds to, as the engine does: a `host_tool_call` waits for the answer
//! to it; a follow reads the turn's log from after the number it is given; a stop
//! ends a turn that waits for it.

use super::turns::engine::{Error, Line, Result, SteerTaken, TurnStream};
use super::turns::files::FileRecord;
use super::turns::refusal::Refusal;
use ai_harness::HostToolOutcome;
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::{mpsc, oneshot, Notify};

/// What the script does at one point of a turn.
#[derive(Clone)]
pub(super) enum Step {
    /// Say an event (its `seq` is the script's).
    Say(Value),
    /// Say an event under the number it brings, not the next one: an event that
    /// comes again.
    SayAs(Value),
    /// Say a `host_tool_call` and wait for the answer to it.
    Call(Value),
    /// A `host_tool_call` of the phase `execute` that brings the `operation_ref`
    /// the answer to the call `call_id` gave (the click on its card).
    CallRef(Value, String),
    /// The card of the call `call_id`, made of what the app answered to its
    /// preview: the end of the call, then the card.
    CardOf { call_id: String, operation_id: String },
    /// Wait for the stop.
    UntilStopped,
    /// Cut the stream the turn was started on, the turn going on: what it says
    /// after is in its log, for whoever follows it.
    Cut,
}

/// What the line was asked, and what it will do.
#[derive(Default)]
pub(super) struct Script {
    /// The steps of the next turn that starts (a start or a decision), in order.
    pub turns: VecDeque<Vec<Step>>,
    /// The body of each start and decision, with the route (`turns`, `decisions/<turn>`).
    pub started: Vec<(String, Value)>,
    /// The answers the line got for its calls, by call id.
    pub answers: Vec<(String, Value)>,
    /// From which number the stream of a turn was followed again.
    pub follows: Vec<u64>,
    pub stops: usize,
    /// The messages sent to the running turn (`steer`): the screen's id and the text.
    pub steers: Vec<(String, String)>,
    /// The files given to it (name, size), and what it can give back by id.
    pub uploads: Vec<(String, usize)>,
    pub files: HashMap<String, Vec<u8>>,
    /// The names the files given to it came with (a file a test put in by id has its id).
    names: HashMap<String, String>,
    next_turn: usize,
    next_file: usize,
}

struct Turn {
    log: Vec<Value>,
    over: bool,
}

#[derive(Clone)]
struct Shared {
    script: Arc<Mutex<Script>>,
    turns: Arc<Mutex<HashMap<String, Turn>>>,
    waiting: Arc<Mutex<HashMap<String, oneshot::Sender<Value>>>>,
    stopped: Arc<Notify>,
}

/// The scripted line: put it in `state.chat.scripted` (`install`).
pub(super) struct ScriptedLine {
    pub script: Arc<Mutex<Script>>,
    shared: Shared,
    user: String,
}

impl ScriptedLine {
    pub fn new(user: &str) -> Self {
        let script = Arc::new(Mutex::new(Script::default()));
        let shared = Shared { script: script.clone(), turns: Arc::default(), waiting: Arc::default(), stopped: Arc::default() };
        Self { script, shared, user: user.to_string() }
    }

    /// The steps of the next turn that starts.
    pub fn plan(&self, steps: Vec<Step>) {
        self.script.lock().turns.push_back(steps);
    }

    /// The body of every turn and decision the chat sent, with its route.
    pub fn started(&self) -> Vec<(String, Value)> {
        self.script.lock().started.clone()
    }

    /// What the chat answered to the call `call_id`, the first time.
    pub fn answer_of(&self, call_id: &str) -> Option<Value> {
        self.script.lock().answers.iter().find(|(id, _)| id == call_id).map(|(_, answer)| answer.clone())
    }

    /// A file the line can give back by `id` (a tool's output).
    pub fn have_file(&self, id: &str, bytes: &[u8]) {
        self.script.lock().files.insert(id.to_string(), bytes.to_vec());
    }

    fn begin(&self, route: String, body: Value) -> Result<TurnStream> {
        let (steps, id) = {
            let mut script = self.script.lock();
            script.started.push((route, body));
            script.next_turn += 1;
            (script.turns.pop_front(), format!("turn_{}", script.next_turn))
        };
        let Some(steps) = steps else {
            return Err(Refusal::new("invalid_turn").into());
        };
        self.shared.turns.lock().insert(id.clone(), Turn { log: Vec::new(), over: false });
        let (sender, receiver) = mpsc::unbounded_channel::<Value>();
        let (task, turn_id) = (self.shared.clone(), id.clone());
        tokio::spawn(async move { play(task, turn_id, steps, sender).await });
        Ok(TurnStream::from_events(&id, tokio_stream::wrappers::UnboundedReceiverStream::new(receiver)))
    }
}

fn numbered(seq: usize, mut event: Value) -> Value {
    event["seq"] = json!(seq);
    event
}

/// Plays the steps of a turn: each event goes in the turn's log and on the stream.
async fn play(shared: Shared, id: String, steps: Vec<Step>, sender: mpsc::UnboundedSender<Value>) {
    let sender = Mutex::new(Some(sender));
    let say = |event: Value| {
        let event = {
            let mut turns = shared.turns.lock();
            let turn = turns.get_mut(&id).unwrap();
            let event = numbered(turn.log.len(), event);
            turn.log.push(event.clone());
            event
        };
        if let Some(sender) = sender.lock().as_ref() {
            let _ = sender.send(event);
        }
    };
    for step in steps {
        match step {
            Step::Say(event) => say(event),
            Step::SayAs(event) => {
                if let Some(sender) = sender.lock().as_ref() {
                    let _ = sender.send(event);
                }
            }
            Step::Call(event) => call(&shared, &say, event).await,
            Step::CallRef(mut event, first) => {
                let reference = shared.script.lock().answers.iter().find(|(id, _)| *id == first).and_then(|(_, answer)| answer.get("operation_ref").cloned());
                if let Some(reference) = reference {
                    event["operation_ref"] = reference;
                }
                call(&shared, &say, event).await
            }
            Step::CardOf { call_id, operation_id } => {
                let answer = shared.script.lock().answers.iter().find(|(id, _)| *id == call_id).map(|(_, answer)| answer.clone()).unwrap_or(Value::Null);
                let mut card = answer.get("card").cloned().unwrap_or(Value::Null);
                let key = format!("host:app:{}", card.get("approval_key").and_then(Value::as_str).or(card["title"].as_str()).unwrap_or(&call_id));
                card["approval_key"] = json!(key);
                say(json!({"type": "tool_end", "ok": true, "tool": card["title"], "call_id": call_id, "step": 1, "content": "確認待ちです"}));
                say(json!({"type": "approval_required", "operation_id": operation_id, "kind": "host_tool", "approval_key": key, "card": card}));
            }
            Step::UntilStopped => {
                let _ = tokio::time::timeout(std::time::Duration::from_secs(20), shared.stopped.notified()).await;
            }
            Step::Cut => *sender.lock() = None,
        }
    }
    if let Some(turn) = shared.turns.lock().get_mut(&id) {
        turn.over = true;
    }
}

async fn call(shared: &Shared, say: &impl Fn(Value), event: Value) {
    let (answer_to, answered) = oneshot::channel();
    shared.waiting.lock().insert(event["call_id"].as_str().unwrap_or_default().to_string(), answer_to);
    say(event);
    let _ = tokio::time::timeout(std::time::Duration::from_secs(20), answered).await;
}

#[async_trait::async_trait]
impl Line for ScriptedLine {
    fn end_user(&self) -> &str {
        &self.user
    }

    async fn capabilities_cached(&self) -> Arc<ai_harness::capabilities::Capabilities> {
        Arc::new(super::turns::testing::capabilities_typed())
    }

    fn skips(&self) -> bool {
        true
    }

    async fn start_turn(&self, body: Value) -> Result<TurnStream> {
        self.begin("turns".to_string(), body)
    }

    async fn decide(&self, turn_id: &str, body: Value) -> Result<TurnStream> {
        self.begin(format!("decisions/{turn_id}"), body)
    }

    async fn follow_turn(&self, id: &str, after: Option<u64>) -> Result<TurnStream> {
        self.script.lock().follows.push(after.unwrap_or(u64::MAX));
        if !self.shared.turns.lock().contains_key(id) {
            return Err(Refusal::new("turn_not_found").into());
        }
        let (sender, receiver) = mpsc::unbounded_channel::<Value>();
        let (shared, turn_id) = (self.shared.clone(), id.to_string());
        tokio::spawn(async move {
            // The numbers start at 0: no `after` is from the first event.
            let mut sent = after.map(|after| after as usize + 1).unwrap_or(0);
            loop {
                let (events, over) = {
                    let turns = shared.turns.lock();
                    let turn = turns.get(&turn_id).unwrap();
                    (turn.log[sent.min(turn.log.len())..].to_vec(), turn.over)
                };
                for event in &events {
                    sent += 1;
                    if sender.send(event.clone()).is_err() {
                        return;
                    }
                }
                if over && events.is_empty() {
                    return;
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
        });
        Ok(TurnStream::from_events(id, tokio_stream::wrappers::UnboundedReceiverStream::new(receiver)))
    }

    async fn answer_host_call(&self, _turn_id: &str, call_id: &str, outcome: HostToolOutcome) -> Result<()> {
        let outcome = serde_json::to_value(&outcome).map_err(|error| Error::Unreadable(error.to_string()))?;
        self.script.lock().answers.push((call_id.to_string(), outcome.clone()));
        match self.shared.waiting.lock().remove(call_id) {
            Some(answer) => {
                let _ = answer.send(outcome);
                Ok(())
            }
            None => Err(Refusal::new("call_not_waiting").into()),
        }
    }

    async fn stop_turn(&self, _id: &str) -> Result<bool> {
        self.script.lock().stops += 1;
        self.shared.stopped.notify_waiters();
        self.shared.stopped.notify_one();
        Ok(true)
    }

    async fn steer(&self, _id: &str, message_id: &str, text: &str) -> Result<SteerTaken> {
        self.script.lock().steers.push((message_id.to_string(), text.to_string()));
        Ok(SteerTaken::Taken)
    }

    async fn upload_file_path(&self, name: &str, path: &Path) -> Result<FileRecord> {
        let bytes = std::fs::read(path).map_err(|error| Error::Unreadable(error.to_string()))?;
        self.upload_file(name, &bytes).await
    }

    async fn upload_open_file(&self, name: &str, file: std::fs::File, most: u64) -> Result<FileRecord> {
        use std::io::Read;
        let mut bytes = Vec::new();
        file.take(most).read_to_end(&mut bytes).map_err(|error| Error::Unreadable(error.to_string()))?;
        self.upload_file(name, &bytes).await
    }

    async fn upload_file(&self, name: &str, bytes: &[u8]) -> Result<FileRecord> {
        let mut script = self.script.lock();
        script.next_file += 1;
        let id = format!("file_{:032x}", script.next_file);
        script.uploads.push((name.to_string(), bytes.len()));
        script.files.insert(id.clone(), bytes.to_vec());
        script.names.insert(id.clone(), name.to_string());
        let mime = if bytes.starts_with(b"\x89PNG") { "image/png" } else { "audio/mpeg" };
        Ok(FileRecord::for_test(&id, name, mime, bytes.len() as u64))
    }

    async fn file_content(&self, id: &str, max_bytes: usize) -> Result<Vec<u8>> {
        let bytes = self.script.lock().files.get(id).cloned().ok_or_else(|| Error::Refused(Refusal::new("file_not_found")))?;
        if bytes.len() > max_bytes {
            return Err(Refusal::new("file_too_large").into());
        }
        Ok(bytes)
    }

    /// The file's bytes, written out where the test's temporary files go (the
    /// engine's lie in its store).
    async fn file_path(&self, id: &str) -> Result<(FileRecord, PathBuf)> {
        let (bytes, name) = {
            let script = self.script.lock();
            let bytes = script.files.get(id).cloned().ok_or_else(|| Error::Refused(Refusal::new("file_not_found")))?;
            (bytes, script.names.get(id).cloned().unwrap_or_else(|| id.to_string()))
        };
        let path = crate::common::scratch::test_root().join(format!("scripted-line-{}-{id}", uuid::Uuid::new_v4()));
        std::fs::write(&path, &bytes).map_err(|error| Error::Unreadable(error.to_string()))?;
        Ok((FileRecord::for_test(id, &name, "application/octet-stream", bytes.len() as u64), path))
    }
}

/// Puts a scripted line in `state`'s place of the engine's, and returns it.
pub(super) fn install(state: &super::ServerChat, user: u32) -> Arc<ScriptedLine> {
    let line = Arc::new(ScriptedLine::new(&user.to_string()));
    *state.chat.scripted.lock() = Some(line.clone());
    line
}
