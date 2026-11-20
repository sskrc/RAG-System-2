//! The turns a restart cut off (ai-chat-s4-fixes-2026-11-14.md).
//!
//! A turn ran on the chat server whether or not anyone read it, so a restart of
//! this process left it running there, with nobody to answer its calls, and each
//! had to be stopped. The turn engine is in this process now (ai-chat-move-back-2026-11-20.md
//! C2): a restart ends its turns with it, and what is left is the record of them.
//!
//! The turns being read are kept in `ai_chat_running_turns` from the start of the
//! stream to its end; at start-up the rows they were writing are marked
//! (`AiChatStore::sweep_orphan_streaming`, with [`RESTART_NOTE`]) and the record
//! of each turn left in the table is taken off here. The turn is not taken up
//! again: what it needs to go on (the cards it issued, the notes of its previews,
//! the call of our tool it was waiting on) lived in the process that is gone. The
//! user sees an answer that stopped, and asks again.

use super::*;

/// What a conversation's row says of a turn the restart cut off.
pub(crate) const RESTART_NOTE: &str = "(エラー: サーバーが再起動したため、このターンは中断されました。もう一度送ってください)";

/// The turns the previous process left on the record (the turn and its user),
/// listed before anything is served: a turn this process starts is in the table
/// too, and is not one to take off.
pub(crate) fn turns_left_running(state: &ServerChat) -> Vec<(String, u32)> {
    state.app.ai_chat_store.running_turns().unwrap_or_else(|error| {
        tracing::warn!(%error, "AI chat: the turns a restart cut off could not be listed");
        Vec::new()
    })
}

/// Takes the record of each of `left` off: the turns ended with the process.
pub(crate) async fn stop_interrupted_turns(state: ServerChat, left: Vec<(String, u32)>) {
    let store = &state.app.ai_chat_store;
    for (turn_id, uid) in left {
        match store.end_running_turn(&turn_id) {
            Ok(()) => tracing::info!(turn_id, uid, "AI chat: a turn a restart cut off is off the record"),
            Err(error) => tracing::warn!(%error, turn_id, "AI chat: a turn a restart cut off could not be taken off the record"),
        }
    }
}
