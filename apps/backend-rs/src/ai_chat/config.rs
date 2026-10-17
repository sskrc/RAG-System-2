use super::*;

/// Chat-side settings for an Ollama model row. The context window comes
/// from `AI_OLLAMA_NUM_CTX`, as before.
pub(super) fn ollama_config_for(row: &crate::common::config::LlmModel) -> OllamaConfig {
    let (num_ctx, num_ctx_auto) = ollama_chat_num_ctx();
    OllamaConfig {
        base_url: row.url.trim_end_matches('/').to_string(),
        chat_model: row.model.clone(),
        num_ctx,
        num_ctx_auto,
    }
}

pub(super) fn ollama_url(base_url: &str, path: &str) -> String {
    format!(
        "{}/{}",
        base_url.trim_end_matches('/'),
        path.trim_start_matches('/')
    )
}

fn resolve_config_bool<F>(state: &ChatContext, getter: F, default: bool) -> bool
where
    F: Fn(&crate::common::config::Config) -> Option<bool>,
{
    state
        .config_store
        .load()
        .ok()
        .flatten()
        .and_then(|cfg| getter(&cfg))
        .or_else(|| {
            crate::common::config::Config::load_from_env()
                .ok()
                .and_then(|cfg| getter(&cfg))
        })
        .unwrap_or(default)
}

pub(super) fn media_conversion_enabled(state: &ChatContext) -> bool {
    resolve_config_bool(state, |cfg| cfg.media_conversion_enabled, true)
}

pub(super) fn image_upscale_enabled(state: &ChatContext) -> bool {
    resolve_config_bool(state, |cfg| cfg.image_upscale_enabled, true)
}

pub(super) fn photo_explorer_enabled(state: &ChatContext) -> bool {
    resolve_config_bool(state, |cfg| cfg.photo_explorer_enabled, true)
}

/// Admin switch for `run_code` (chat-code-execution-2026-09-24.md). Off by
/// default: it needs docker and a built image, so a fresh install must not
/// offer the model a tool that always fails.
pub(super) fn code_sandbox_enabled(state: &ChatContext) -> bool {
    resolve_config_bool(state, |cfg| cfg.code_sandbox_enabled, false)
}

/// Admin switch for the yt-dlp tools (security-review-2026-10-06.md SR-4).
/// On by default; every call still waits for the user's click, because
/// each one sends a request to a site the model picked.
pub(super) fn chat_ytdlp_enabled(state: &ChatContext) -> bool {
    resolve_config_bool(state, |cfg| cfg.ai_chat_ytdlp_enabled, true)
}

/// Admin switch for the composer's "full access" mode
/// (chat-agent-upgrade-2026-09-20.md). Off = every user confirms each operation.
pub(super) fn chat_full_access_enabled(state: &ChatContext) -> bool {
    resolve_config_bool(state, |cfg| cfg.ai_chat_full_access_enabled, true)
}

/// The chat context window, and whether it is still to be decided.
///
/// `AI_OLLAMA_NUM_CTX=auto` (the default) used to mean "ask for the maximum",
/// which is not what the name says and asks a small model for a window it
/// does not have (rag-score-threshold-2026-10-13.md). It now means what it reads
/// like: the caller looks the model's own context length up from
/// `/api/show` and clamps it to the configured bounds. The returned `usize`
/// is the fallback for when that lookup fails.
fn ollama_chat_num_ctx() -> (usize, bool) {
    let (min, max) = ollama_chat_num_ctx_bounds();
    let setting = crate::common::env::env_string("AI_OLLAMA_NUM_CTX", "auto").to_ascii_lowercase();
    if matches!(setting.as_str(), "auto" | "default") {
        return (max, true);
    }
    let explicit = setting
        .parse::<usize>()
        .ok()
        .map(|value| value.clamp(min, max))
        .unwrap_or(max);
    (explicit, false)
}

/// The most past messages a turn's prompt reads.
///
/// This used to be a hard 8 on both sides of the wire, and the client chose
/// which 8. The history now comes from the session's rows, and how much of
/// it goes in is decided by what the window has left (`load_history`); this
/// is only the ceiling (ai-chat-session-storage-remaining-2026-09-28.md).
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

pub(super) fn ollama_chat_num_ctx_bounds() -> (usize, usize) {
    let min = env_optional_usize("AI_OLLAMA_NUM_CTX_MIN").unwrap_or(8192);
    let max = env_optional_usize("AI_OLLAMA_NUM_CTX_MAX").unwrap_or(32768).max(min);
    (min, max)
}

use crate::common::env::env_optional_usize;
