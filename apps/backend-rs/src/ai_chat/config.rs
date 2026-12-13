/// The most past messages a turn's prompt reads.
///
/// This used to be a hard 8 on both sides of the wire, and the client chose
/// which 8. The history now comes from the session's rows, and how much of
/// it goes in is decided by what the window has left (`turn_loop::fit_previous`); this
/// is only the ceiling (ai-chat-session-storage-remaining-2026-09-28.md). The rows
/// past it, after the conversation's last summary, are summarized by the turn
/// rather than dropped (`held_back`, chat-context-compaction-2026-12-13.md).
pub(super) fn chat_history_messages() -> i64 {
    crate::common::env::env_usize("AI_CHAT_HISTORY_MESSAGES", 40) as i64
}

/// Conversations kept per user; the oldest unpinned ones above this go.
pub fn chat_max_sessions_per_user() -> i64 {
    crate::common::env::env_usize("AI_CHAT_MAX_SESSIONS_PER_USER", 200).max(1) as i64
}

/// How long a conversation with nothing in it survives. Opening the chat
/// creates one; walking away without typing should not leave a row behind.
pub fn chat_empty_session_ttl_secs() -> i64 {
    crate::common::env::env_positive_u64("AI_CHAT_EMPTY_SESSION_TTL_SECS", 3600) as i64
}
