//! What the user sends while the turn answers: the turn's inbox
//! (chat-steer-and-stop-restore-2026-11-23.md).
//!
//! The loop looks in it between steps. A step's tools have run by then, so a
//! message goes to the model before it is asked again, as a user message of
//! its own, and never into a tool that is running (Claude Code's queue does
//! the same). A reply that would end the turn does not while a message
//! waits: the loop asks the model once more with it.
//!
//! The loop closes the inbox when it has decided to end. Looking and closing
//! are one step under the lock, so a message is either taken by the loop or
//! refused to whoever sent it: none is accepted and then dropped.

use parking_lot::Mutex;
use serde_json::{json, Value};
use std::sync::Arc;

/// The longest message the inbox takes, in characters.
pub const STEER_MAX_CHARS: usize = 20_000;
/// The most messages that wait at once.
pub const STEER_MAX_WAITING: usize = 16;

/// One message the user sent while the turn answered.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Steer {
    /// The screen's id of it: the screen knows by it which of its messages
    /// reached the model.
    pub id: String,
    pub text: String,
}

/// Why the inbox did not take a message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SteerRefusal {
    /// The loop has ended (or is ending): the message is the next turn's.
    Closed,
    /// Empty, too long, or too many waiting.
    Unfit,
}

#[derive(Default)]
struct Inbox {
    waiting: Vec<Steer>,
    closed: bool,
}

/// The turn's inbox. Cloned between whoever puts in and the loop.
#[derive(Clone, Default)]
pub struct SteerInbox(Arc<Mutex<Inbox>>);

impl SteerInbox {
    pub fn new() -> Self {
        Self::default()
    }

    /// Puts a message in for the loop to take at its next step.
    pub fn put(&self, id: &str, text: &str) -> Result<(), SteerRefusal> {
        let text = text.trim();
        if text.is_empty() || text.chars().count() > STEER_MAX_CHARS || id.trim().is_empty() || id.len() > 128 {
            return Err(SteerRefusal::Unfit);
        }
        let mut inbox = self.0.lock();
        if inbox.closed {
            return Err(SteerRefusal::Closed);
        }
        if inbox.waiting.len() >= STEER_MAX_WAITING {
            return Err(SteerRefusal::Unfit);
        }
        inbox.waiting.push(Steer { id: id.trim().to_string(), text: text.to_string() });
        Ok(())
    }

    /// What waits, taken out; the inbox stays open.
    pub fn take(&self) -> Vec<Steer> {
        std::mem::take(&mut self.0.lock().waiting)
    }

    /// What waits, taken out; the inbox is closed when nothing did. The loop
    /// asks this when it would end: anything taken keeps it going.
    pub fn take_or_close(&self) -> Vec<Steer> {
        let mut inbox = self.0.lock();
        let waiting = std::mem::take(&mut inbox.waiting);
        if waiting.is_empty() {
            inbox.closed = true;
        }
        waiting
    }

    /// No more messages: the loop has ended. What still waited is dropped
    /// (the screen sends what it was not told was taken as the next turn).
    pub fn close(&self) {
        let mut inbox = self.0.lock();
        inbox.closed = true;
        inbox.waiting.clear();
    }
}

/// Closes the inbox when dropped: the loop holds one for as long as it runs,
/// however it ends.
pub struct ClosesInbox(pub SteerInbox);

impl Drop for ClosesInbox {
    fn drop(&mut self) {
        self.0.close();
    }
}

/// The message the model reads for one the user sent while it worked.
pub fn steer_message(steer: &Steer) -> Value {
    json!({
        "role": "user",
        "content": format!(
            "作業の途中で、ユーザーから次のメッセージが届きました。いまの作業に反映してください (前の依頼を取り消すとは限りません)。\nユーザー依頼:\n{}",
            steer.text
        ),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_message_is_taken_or_refused_never_dropped() {
        let inbox = SteerInbox::new();
        inbox.put("a", " 短くして ").unwrap();
        assert_eq!(inbox.take(), [Steer { id: "a".into(), text: "短くして".into() }]);
        assert!(inbox.take().is_empty());
        inbox.put("b", "英語で").unwrap();
        // Something waits: the loop goes on, and the inbox stays open.
        assert_eq!(inbox.take_or_close().len(), 1);
        inbox.put("c", "もう一つ").unwrap();
        assert_eq!(inbox.take_or_close().len(), 1);
        // Nothing waits: closed, and what comes after is refused.
        assert!(inbox.take_or_close().is_empty());
        assert_eq!(inbox.put("d", "遅い"), Err(SteerRefusal::Closed));
    }

    #[test]
    fn an_empty_or_long_message_is_unfit() {
        let inbox = SteerInbox::new();
        assert_eq!(inbox.put("a", "  "), Err(SteerRefusal::Unfit));
        assert_eq!(inbox.put("", "x"), Err(SteerRefusal::Unfit));
        assert_eq!(inbox.put("a", &"x".repeat(STEER_MAX_CHARS + 1)), Err(SteerRefusal::Unfit));
        for at in 0..STEER_MAX_WAITING {
            inbox.put(&at.to_string(), "x").unwrap();
        }
        assert_eq!(inbox.put("z", "x"), Err(SteerRefusal::Unfit));
    }
}
