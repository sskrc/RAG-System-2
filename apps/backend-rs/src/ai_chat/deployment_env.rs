//! What this machine says to the chat, read from the environment: how long a
//! card waits for its click, and whether and how large a picture a tool made is
//! shown to the model as it is. (What the machine says to the loop of a turn
//! (the web search, the MCP servers, the sandbox of the model's code, the step
//! limits) is AI-Router's, which reads its own file: ai-router-split-2026-11-02.md.)
//! Each answer is read when it is asked, so a variable changed while the
//! backend runs is seen at the next ask.

use crate::common::env::{env_opt_out, env_positive_u64, env_usize};

/// Whether a picture a tool made is shown to the model as it is, and the
/// largest that is: for what the backend's own tools of the files and the media
/// show a model (`fs_helpers`, `media`).
pub(crate) fn direct_image_input_enabled() -> bool {
    env_opt_out("AI_CHAT_DIRECT_IMAGE_INPUT")
}

pub(crate) fn direct_image_max_bytes() -> usize {
    env_usize("AI_CHAT_DIRECT_IMAGE_MAX_BYTES", 20 * 1024 * 1024)
}

/// How long a card waits for its click, in seconds.
pub(crate) fn pending_ttl_secs() -> i64 {
    env_positive_u64("AI_PENDING_OPERATION_TTL_SECS", 6 * 60 * 60).min(i64::MAX as u64) as i64
}
