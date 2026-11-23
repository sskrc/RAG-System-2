//! A turn that is running or has just run: the events it made, in order, for
//! whoever follows it, and the calls it has put to the caller.
//!
//! The turn does not depend on a reader: it runs on its own task and the log is
//! what a reader (the one that started it, or one that comes back with
//! `stream?after=`) is given. A reader that goes away leaves the turn running;
//! `stop` ends it.

use ai_harness::HostToolOutcome;
use futures::Stream;
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Instant;
use tokio::sync::{oneshot, Notify};
use tokio_util::sync::CancellationToken;

/// How many events a turn's log keeps. Past it, the events that only stream
/// text (`content`, `thinking`, `tool_draft`) are no longer logged: the turn's
/// end still carries the answer whole.
pub const LOG_LIMIT: usize = 50_000;

#[derive(Default)]
struct Log {
    events: Vec<Value>,
    ended: Option<Instant>,
}

pub struct LiveTurn {
    pub id: String,
    /// Whose the turn is to follow: the token, or a short token's end user
    /// (`tokens::owner_of`).
    pub holder: String,
    /// The token whose turns it is counted among (`Turns::admit`): a short
    /// token's turn is its token's.
    pub token: String,
    /// The end user it runs for (a short token's, or the one the app named), whose
    /// turns it is counted among too; none: the token's own.
    pub end_user: Option<String>,
    pub stop: CancellationToken,
    /// What the user sends while the turn answers, for its loop to take
    /// between steps (chat-steer-and-stop-restore-2026-11-23.md).
    pub steer: ai_harness::SteerInbox,
    log: Mutex<Log>,
    wake: Notify,
    /// The calls put to the caller that wait for an answer, by call id.
    waiting: Mutex<HashMap<String, oneshot::Sender<HostToolOutcome>>>,
}

impl LiveTurn {
    pub fn new(id: String, holder: String, token: String, end_user: Option<String>) -> Arc<Self> {
        Arc::new(Self { id, holder, token, end_user, stop: CancellationToken::new(), steer: ai_harness::SteerInbox::new(), log: Mutex::default(), wake: Notify::new(), waiting: Mutex::default() })
    }

    /// Adds an event to the log, numbered (`seq`). Returns its number.
    pub fn emit(&self, mut event: Value) -> u64 {
        let mut log = self.log.lock();
        let streams_text = matches!(event.get("type").and_then(Value::as_str), Some("content" | "thinking" | "tool_draft"));
        if log.events.len() >= LOG_LIMIT && streams_text {
            return log.events.len() as u64;
        }
        let seq = log.events.len() as u64;
        if let Some(fields) = event.as_object_mut() {
            fields.insert("seq".to_string(), json!(seq));
        }
        log.events.push(event);
        drop(log);
        self.wake.notify_waiters();
        seq
    }

    /// No more events: the readers drain the log and end.
    pub fn end(&self) {
        let mut log = self.log.lock();
        log.ended.get_or_insert_with(Instant::now);
        drop(log);
        self.wake.notify_waiters();
    }

    pub fn ended_at(&self) -> Option<Instant> {
        self.log.lock().ended
    }

    /// The events after `after` (all of them for none), each with its `seq`
    /// and `type`, as they were logged.
    pub fn events(self: &Arc<Self>, after: Option<u64>) -> impl Stream<Item = Value> {
        struct Reader {
            turn: Arc<LiveTurn>,
            next: usize,
        }
        let reader = Reader { turn: self.clone(), next: after.map_or(0, |after| after as usize + 1) };
        futures::stream::unfold(reader, |mut reader| async move {
            loop {
                // Asked for before the log is looked at, so an event made in
                // between is not missed.
                let turn = reader.turn.clone();
                let woken = turn.wake.notified();
                tokio::pin!(woken);
                woken.as_mut().enable();
                let next = {
                    let log = turn.log.lock();
                    match log.events.get(reader.next) {
                        Some(event) => Some(Some(event.clone())),
                        None if log.ended.is_some() => Some(None),
                        None => None,
                    }
                };
                match next {
                    Some(Some(event)) => {
                        reader.next += 1;
                        return Some((event, reader));
                    }
                    Some(None) => return None,
                    None => {}
                }
                woken.await;
            }
        })
    }

    /// The next call put to the caller waits here for its answer.
    pub fn await_answer(&self, call_id: &str) -> oneshot::Receiver<HostToolOutcome> {
        let (sender, receiver) = oneshot::channel();
        self.waiting.lock().insert(call_id.to_string(), sender);
        receiver
    }

    /// The caller's answer to the call `call_id`. Whether a call was waiting.
    pub fn answer(&self, call_id: &str, outcome: HostToolOutcome) -> bool {
        match self.waiting.lock().remove(call_id) {
            Some(sender) => sender.send(outcome).is_ok(),
            None => false,
        }
    }

    /// The call `call_id` is not waited for any more (it ran out of time, or
    /// the turn went on without it).
    pub fn forget(&self, call_id: &str) {
        self.waiting.lock().remove(call_id);
    }

    /// The calls still waiting for an answer.
    pub fn waiting_calls(&self) -> Vec<String> {
        self.waiting.lock().keys().cloned().collect()
    }

    /// The answers that will not come: the waiting calls fail.
    pub fn abandon_calls(&self) {
        self.waiting.lock().clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures::StreamExt;

    /// A reader gets what was logged before it came and what comes after, in
    /// order, and ends when the turn does; `after` skips what it has.
    #[tokio::test]
    async fn a_reader_gets_the_log_and_what_follows() {
        let turn = LiveTurn::new("t".into(), "o".into(), "o".into(), None);
        turn.emit(json!({"type": "turn_started"}));
        turn.emit(json!({"type": "content", "content": "a"}));
        let late = turn.clone();
        let reader = tokio::spawn(async move { late.events(None).collect::<Vec<_>>().await });
        let resumed = turn.clone();
        let resumed = tokio::spawn(async move { resumed.events(Some(1)).collect::<Vec<_>>().await });
        tokio::task::yield_now().await;
        turn.emit(json!({"type": "turn_end", "status": "done"}));
        turn.end();
        let all = reader.await.unwrap();
        assert_eq!(all.len(), 3);
        assert!(all[0]["seq"] == 0 && all[0]["type"] == "turn_started" && all[2]["seq"] == 2 && all[2]["type"] == "turn_end", "{all:?}");
        let rest = resumed.await.unwrap();
        assert_eq!(rest.len(), 1, "after the second event only the third is sent: {rest:?}");
    }

    /// An answer reaches the call that waits for it, once.
    #[tokio::test]
    async fn an_answer_reaches_the_call_that_waits() {
        let turn = LiveTurn::new("t".into(), "o".into(), "o".into(), None);
        let waiting = turn.await_answer("c1");
        assert!(!turn.answer("other", HostToolOutcome::done("x")));
        assert!(turn.answer("c1", HostToolOutcome::done("ok")));
        assert!(!turn.answer("c1", HostToolOutcome::done("twice")));
        assert!(matches!(waiting.await, Ok(HostToolOutcome::Done { content, .. }) if content == "ok"));
    }
}
