//! The turns a restart cut off (ai-chat-s4-fixes-2026-11-14.md).
//!
//! A turn runs on the chat server whether or not anyone reads it. When this
//! process restarts in the middle of one, its reader is gone, and the calls the
//! turn makes of our tools get no answer; but the turn goes on there until the
//! model is done (a minute, in the one that was seen), holding a place of the
//! user's (`concurrency_per_user`) and the model's time. The conversation's row
//! it was writing stayed empty, `stopped`, and said nothing.
//!
//! This ends them. The turns being read are kept in `ai_chat_running_turns`
//! from the start of the stream to its end; at start-up the rows they were
//! writing are marked (`AiChatStore::sweep_orphan_streaming`, with
//! [`RESTART_NOTE`]) and each turn left in the table is stopped here. The
//! user's short token is made anew (the stop is allowed under any short token
//! of the same user: ai-chat's `chat-protocol.md`).
//!
//! The turn is not taken up again (`GET /stream?after=`) because what it needs
//! to go on is not kept: the cards this turn issued (`Issued`) and the notes
//! of its previews, the words the screen had drawn, the open row's record and
//! the call of our tool it was waiting on all lived in the process that is
//! gone. A turn rebuilt from the chat server's log would write the
//! conversation from events the user never saw, and run our tools again for
//! calls whose answers it cannot tell from new ones. A stop is the honest end:
//! the user sees an answer that stopped, and asks again.

use super::chat_line::chat_line;
use super::*;

/// What a conversation's row says of a turn the restart cut off.
pub(crate) const RESTART_NOTE: &str = "(エラー: サーバーが再起動したため、このターンは中断されました。もう一度送ってください)";

/// How many times a stop is tried, and how long to wait between two, while the
/// chat server cannot be reached (it may be starting too).
const STOP_ATTEMPTS: usize = 12;
const STOP_PAUSE: Duration = Duration::from_secs(10);

/// The turns the previous process left running (the turn and its user), listed
/// before anything is served: a turn this process starts is in the table too, and
/// is not one to stop.
pub(crate) fn turns_left_running(state: &ServerChat) -> Vec<(String, u32)> {
    state.app.ai_chat_store.running_turns().unwrap_or_else(|error| {
        tracing::warn!(%error, "AI chat: the turns a restart cut off could not be listed");
        Vec::new()
    })
}

/// Stops each of `left`. A turn the chat server no longer knows is done with;
/// one that cannot be reached is tried again, and given up on after
/// [`STOP_ATTEMPTS`] (the chat server ends it itself when the model is done).
pub(crate) async fn stop_interrupted_turns(state: ServerChat, left: Vec<(String, u32)>) {
    stop_left_turns(&state, left, STOP_ATTEMPTS, STOP_PAUSE).await;
}

pub(super) async fn stop_left_turns(state: &ServerChat, mut left: Vec<(String, u32)>, attempts: usize, pause: Duration) {
    let store = &state.app.ai_chat_store;
    for attempt in 1..=attempts {
        let mut again = Vec::new();
        for (turn_id, uid) in left {
            match stop_one(state, &turn_id, uid).await {
                Stopped::Done => {}
                Stopped::Later => again.push((turn_id, uid)),
            }
        }
        left = again;
        if left.is_empty() {
            return;
        }
        if attempt < attempts {
            tokio::time::sleep(pause).await;
        }
    }
    for (turn_id, _) in &left {
        tracing::warn!(turn_id, "AI chat: a turn a restart cut off could not be stopped on the chat server: it ends when the model is done");
        let _ = store.end_running_turn(turn_id);
    }
}

enum Stopped {
    /// Stopped, or nothing there to stop: the record is removed.
    Done,
    Later,
}

async fn stop_one(state: &ServerChat, turn_id: &str, uid: u32) -> Stopped {
    let store = &state.app.ai_chat_store;
    let forget = || {
        if let Err(error) = store.end_running_turn(turn_id) {
            tracing::warn!(%error, turn_id, "AI chat: a stopped turn could not be taken off the record");
        }
    };
    // No chat server is set (it was taken out since): there is nothing to stop.
    let line = match chat_line(state, uid) {
        Ok(line) => line,
        Err(_) => {
            forget();
            return Stopped::Done;
        }
    };
    match line.call(|server| async move { server.stop_turn(turn_id).await }).await {
        Ok(stopped) => {
            tracing::info!(turn_id, uid, stopped, "AI chat: stopped a turn a restart cut off");
            forget();
            Stopped::Done
        }
        Err(error) if error.is_temporary() => Stopped::Later,
        Err(error) => {
            // It is not there (done, or past what the chat server keeps), or it is not ours to stop.
            tracing::info!(%error, turn_id, uid, "AI chat: a turn a restart cut off is not on the chat server");
            forget();
            Stopped::Done
        }
    }
}
