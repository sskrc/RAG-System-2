//! The Chrome DevTools Protocol over the pipe Chromium is started with
//! (`--remote-debugging-pipe`: it reads the commands on its descriptor 3 and
//! writes the answers and the events on 4), not over a port: a loopback port is
//! open to every local user, and whoever finds it drives a browser that holds a
//! user's logins (browser-server-chromium-2026-11-29.md K4).
//!
//! A message is a JSON object ended by a NUL byte. A command carries an `id`
//! (and the `sessionId` of the page it is for: one connection, every page's
//! session on it, "flatten" mode); its answer carries the same `id` and a
//! `result` or an `error`. The rest are events, sent to the page they name, or to
//! the browser's own when they name none.

use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::unix::pipe;
use tokio::sync::{mpsc, oneshot};
use tokio_util::sync::CancellationToken;

/// The biggest message taken from the browser: a screenshot of a large page, in
/// base64, is the biggest that comes. One past it ends the connection (the
/// browser is then not one to trust).
const MAX_MESSAGE: usize = 64 * 1024 * 1024;

/// How long a command waits for its answer unless it says otherwise.
pub const COMMAND_WAIT: Duration = Duration::from_secs(30);

/// Why a command has no answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CdpError {
    /// The browser answered with an error (its own words).
    Answered(String),
    /// No answer in time.
    Timeout(String),
    /// The browser is gone (its pipe closed: it ended, crashed or was killed).
    Closed,
}

impl std::fmt::Display for CdpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CdpError::Answered(words) => write!(f, "{words}"),
            CdpError::Timeout(method) => write!(f, "{method} did not answer in time"),
            CdpError::Closed => write!(f, "the browser is gone"),
        }
    }
}

/// An event of the browser: its method, its parameters, and the page session it is for.
#[derive(Debug, Clone)]
pub struct Event {
    pub method: String,
    pub params: Value,
}

/// One browser's connection.
pub struct Cdp {
    writer: tokio::sync::Mutex<pipe::Sender>,
    next: AtomicU64,
    waiting: Mutex<HashMap<u64, oneshot::Sender<Result<Value, CdpError>>>>,
    /// Where each page session's events go, by the session's id.
    sessions: Mutex<HashMap<String, mpsc::UnboundedSender<Event>>>,
    /// The browser's own events (none names a session).
    browser: mpsc::UnboundedSender<Event>,
    closed: CancellationToken,
}

impl Cdp {
    /// A connection over `to` (the browser's descriptor 3) and `from` (its 4),
    /// with the receiver of the browser's own events. The reading runs on a task
    /// of its own until the browser closes its end.
    pub fn start(to: pipe::Sender, from: pipe::Receiver) -> (std::sync::Arc<Cdp>, mpsc::UnboundedReceiver<Event>) {
        let (browser, events) = mpsc::unbounded_channel();
        let cdp = std::sync::Arc::new(Cdp {
            writer: tokio::sync::Mutex::new(to),
            next: AtomicU64::new(1),
            waiting: Mutex::new(HashMap::new()),
            sessions: Mutex::new(HashMap::new()),
            browser,
            closed: CancellationToken::new(),
        });
        let reader = cdp.clone();
        tokio::spawn(async move {
            reader.read(BufReader::with_capacity(1 << 16, from)).await;
            reader.close();
        });
        (cdp, events)
    }

    /// The connection is over: every command that waits fails, and the pages'
    /// events end.
    fn close(&self) {
        self.closed.cancel();
        for (_, waiting) in self.waiting.lock().drain() {
            let _ = waiting.send(Err(CdpError::Closed));
        }
        self.sessions.lock().clear();
    }

    /// Cancelled when the browser is gone.
    pub fn closed(&self) -> CancellationToken {
        self.closed.clone()
    }

    pub fn is_closed(&self) -> bool {
        self.closed.is_cancelled()
    }

    async fn read(&self, mut from: BufReader<pipe::Receiver>) {
        let mut message = Vec::new();
        loop {
            message.clear();
            // `take` holds a message to the limit: a browser that never ends one cannot take the server's memory.
            let read = (&mut from).take(MAX_MESSAGE as u64 + 1).read_until(0, &mut message).await;
            match read {
                Ok(0) | Err(_) => return,
                Ok(_) => {}
            }
            if message.last() != Some(&0) {
                tracing::warn!(bytes = message.len(), "a message of the browser is too long or unfinished; the connection ends");
                return;
            }
            message.pop();
            let Ok(value) = serde_json::from_slice::<Value>(&message) else {
                tracing::warn!("a message of the browser is not JSON; the connection ends");
                return;
            };
            self.deliver(value);
        }
    }

    /// An answer to the command that waits for it, or an event to whom it is for.
    fn deliver(&self, mut value: Value) {
        if let Some(id) = value.get("id").and_then(Value::as_u64) {
            let Some(waiting) = self.waiting.lock().remove(&id) else { return };
            let answer = match value.get("error") {
                Some(error) => Err(CdpError::Answered(error.get("message").and_then(Value::as_str).unwrap_or("error").to_string())),
                None => Ok(value.get_mut("result").map(Value::take).unwrap_or(Value::Null)),
            };
            let _ = waiting.send(answer);
            return;
        }
        let Some(method) = value.get("method").and_then(Value::as_str).map(str::to_string) else { return };
        let params = value.get_mut("params").map(Value::take).unwrap_or(Value::Null);
        let event = Event { method, params };
        match value.get("sessionId").and_then(Value::as_str) {
            Some(session) => {
                let sessions = self.sessions.lock();
                if let Some(to) = sessions.get(session) {
                    let _ = to.send(event);
                }
            }
            None => {
                let _ = self.browser.send(event);
            }
        }
    }

    /// The events of a page's session, from now on (until [`Cdp::forget`] or the browser goes).
    pub fn listen(&self, session: &str) -> mpsc::UnboundedReceiver<Event> {
        let (to, events) = mpsc::unbounded_channel();
        self.sessions.lock().insert(session.to_string(), to);
        events
    }

    pub fn forget(&self, session: &str) {
        self.sessions.lock().remove(session);
    }

    /// `method` with `params`, for the page `session` (or the browser), and its result.
    pub async fn call(&self, session: Option<&str>, method: &str, params: Value) -> Result<Value, CdpError> {
        self.call_within(session, method, params, COMMAND_WAIT).await
    }

    pub async fn call_within(&self, session: Option<&str>, method: &str, params: Value, wait: Duration) -> Result<Value, CdpError> {
        if self.is_closed() {
            return Err(CdpError::Closed);
        }
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let mut command = json!({ "id": id, "method": method, "params": params });
        if let Some(session) = session {
            command["sessionId"] = Value::String(session.to_string());
        }
        let mut bytes = serde_json::to_vec(&command).map_err(|error| CdpError::Answered(error.to_string()))?;
        bytes.push(0);
        let (answer, answered) = oneshot::channel();
        self.waiting.lock().insert(id, answer);
        let sent = async {
            let mut writer = self.writer.lock().await;
            writer.write_all(&bytes).await
        };
        if sent.await.is_err() {
            self.waiting.lock().remove(&id);
            self.close();
            return Err(CdpError::Closed);
        }
        match tokio::time::timeout(wait, answered).await {
            Ok(Ok(answer)) => answer,
            Ok(Err(_)) => Err(CdpError::Closed),
            Err(_) => {
                self.waiting.lock().remove(&id);
                Err(CdpError::Timeout(method.to_string()))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::fd::{FromRawFd, OwnedFd};

    fn pipe_pair() -> (OwnedFd, OwnedFd) {
        let mut fds = [0; 2];
        // SAFETY: an array of two descriptors for the call to fill.
        assert_eq!(unsafe { libc::pipe2(fds.as_mut_ptr(), libc::O_CLOEXEC) }, 0);
        // SAFETY: both were just made and are owned here alone.
        unsafe { (OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1])) }
    }

    /// A browser that answers `Echo` with its params, sends one event for the
    /// session `s1` and one of its own, and answers `Fail` with an error.
    async fn fake() -> (std::sync::Arc<Cdp>, mpsc::UnboundedReceiver<Event>, tokio::task::JoinHandle<()>) {
        let (cmd_read, cmd_write) = pipe_pair();
        let (out_read, out_write) = pipe_pair();
        let to = pipe::Sender::from_owned_fd(cmd_write).unwrap();
        let from = pipe::Receiver::from_owned_fd(out_read).unwrap();
        let (cdp, events) = Cdp::start(to, from);
        let browser = tokio::spawn(async move {
            let mut commands = BufReader::new(pipe::Receiver::from_owned_fd(cmd_read).unwrap());
            let mut out = pipe::Sender::from_owned_fd(out_write).unwrap();
            let mut message = Vec::new();
            loop {
                message.clear();
                if commands.read_until(0, &mut message).await.unwrap_or(0) == 0 {
                    return;
                }
                message.pop();
                let command: Value = serde_json::from_slice(&message).unwrap();
                let id = command["id"].as_u64().unwrap();
                let mut answers = Vec::new();
                match command["method"].as_str().unwrap() {
                    "Echo" => {
                        answers.push(json!({"method": "Page.loadEventFired", "params": {"n": 1}, "sessionId": "s1"}));
                        answers.push(json!({"method": "Target.targetCreated", "params": {"n": 2}}));
                        answers.push(json!({"id": id, "result": command["params"].clone()}));
                    }
                    "Fail" => answers.push(json!({"id": id, "error": {"code": -32000, "message": "no such thing"}})),
                    "Quit" => return,
                    _ => {}
                }
                for answer in answers {
                    let mut bytes = serde_json::to_vec(&answer).unwrap();
                    bytes.push(0);
                    out.write_all(&bytes).await.unwrap();
                }
            }
        });
        (cdp, events, browser)
    }

    #[tokio::test]
    async fn a_command_has_its_answer_and_the_events_go_to_whom_they_are_for() {
        let (cdp, mut browser_events, _browser) = fake().await;
        let mut page = cdp.listen("s1");
        let answer = cdp.call(Some("s1"), "Echo", json!({"a": "x\0y"})).await.unwrap();
        assert_eq!(answer, json!({"a": "x\0y"}), "a NUL inside a string is JSON's escape, not the end of the message");
        assert_eq!(page.recv().await.unwrap().method, "Page.loadEventFired");
        assert_eq!(browser_events.recv().await.unwrap().method, "Target.targetCreated");
        assert_eq!(cdp.call(None, "Fail", json!({})).await, Err(CdpError::Answered("no such thing".to_string())));
        let quiet = cdp.call_within(None, "Nothing", json!({}), Duration::from_millis(100)).await;
        assert_eq!(quiet, Err(CdpError::Timeout("Nothing".to_string())));
    }

    #[tokio::test]
    async fn a_browser_that_is_gone_fails_what_waits_and_what_comes() {
        let (cdp, _events, browser) = fake().await;
        let closed = cdp.closed();
        let _ = cdp.call_within(None, "Quit", json!({}), Duration::from_millis(50)).await;
        browser.await.unwrap();
        tokio::time::timeout(Duration::from_secs(5), closed.cancelled()).await.expect("the end of the pipe ends the connection");
        assert_eq!(cdp.call(None, "Echo", json!({})).await, Err(CdpError::Closed));
    }
}
