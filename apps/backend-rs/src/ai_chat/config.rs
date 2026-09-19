use super::*;

pub(super) fn ollama_config(state: &ApiState) -> OllamaConfig {
    let config = state.config_store.load().ok().flatten();
    let endpoint = crate::common::config::chat_ollama_endpoint(
        config.as_ref().and_then(|cfg| cfg.ai_endpoints.as_deref()),
    );
    let base_url = endpoint.url;
    let chat_model = config
        .as_ref()
        .and_then(|cfg| cfg.ollama_chat_model.clone())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .or_else(|| normalized_env_value("OLLAMA_CHAT_MODEL"))
        .unwrap_or_else(|| DEFAULT_CHAT_MODEL.to_string());
    let vision_model = config
        .as_ref()
        .and_then(|cfg| cfg.ollama_vision_model.clone())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .or_else(|| normalized_env_value("OLLAMA_VISION_MODEL"))
        .unwrap_or_else(|| DEFAULT_VISION_MODEL.to_string());
    let (num_ctx, num_ctx_auto) = ollama_chat_num_ctx();
    OllamaConfig {
        base_url: base_url.trim_end_matches('/').to_string(),
        group: endpoint.group,
        chat_model,
        vision_model,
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

pub(super) fn resolve_state_config(state: &ApiState) -> OllamaConfig {
    ollama_config(state)
}

fn resolve_config_bool<F>(state: &ApiState, getter: F, default: bool) -> bool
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

pub(super) fn media_conversion_enabled(state: &ApiState) -> bool {
    resolve_config_bool(state, |cfg| cfg.media_conversion_enabled, true)
}

pub(super) fn image_upscale_enabled(state: &ApiState) -> bool {
    resolve_config_bool(state, |cfg| cfg.image_upscale_enabled, true)
}

pub(super) fn photo_explorer_enabled(state: &ApiState) -> bool {
    resolve_config_bool(state, |cfg| cfg.photo_explorer_enabled, true)
}

/// The chat context window, and whether it is still to be decided.
///
/// `AI_OLLAMA_NUM_CTX=auto` (the default) used to mean "ask for the maximum",
/// which is not what the name says and asks a small model for a window it
/// does not have (remaining.md 8). It now means what it reads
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

pub(super) fn ollama_chat_num_ctx_bounds() -> (usize, usize) {
    let min = env_usize("AI_OLLAMA_NUM_CTX_MIN").unwrap_or(8192);
    let max = env_usize("AI_OLLAMA_NUM_CTX_MAX").unwrap_or(32768).max(min);
    (min, max)
}

use crate::common::env::{
    env_optional_string as normalized_env_value, env_optional_usize as env_usize,
};
