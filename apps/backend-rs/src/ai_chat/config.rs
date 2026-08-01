use super::*;

pub(super) fn ollama_config(state: &ApiState) -> OllamaConfig {
    let config = state.config_store.load().ok().flatten();
    let base_url = config
        .as_ref()
        .and_then(|cfg| cfg.ollama_base_url.clone())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .or_else(|| normalized_env_value("OLLAMA_BASE_URL"))
        .unwrap_or_else(|| DEFAULT_OLLAMA_BASE_URL.to_string());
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
    let num_ctx = ollama_chat_num_ctx();
    // Multiple endpoints may be configured (comma separated). Chat always
    // uses the FIRST one; batch index workers spread over the list from the
    // END by slot ordinal, so on multi-instance setups chat and indexing
    // naturally land on different Ollama processes.
    let base_url = crate::common::config::parse_endpoint_list(&base_url)
        .into_iter()
        .next()
        .unwrap_or_else(|| DEFAULT_OLLAMA_BASE_URL.to_string());
    OllamaConfig {
        base_url,
        chat_model,
        vision_model,
        num_ctx,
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

fn ollama_chat_num_ctx() -> usize {
    let min = env_usize("AI_OLLAMA_NUM_CTX_MIN").unwrap_or(8192);
    let max = env_usize("AI_OLLAMA_NUM_CTX_MAX").unwrap_or(32768).max(min);
    let setting = std::env::var("AI_OLLAMA_NUM_CTX")
        .ok()
        .map(|value| value.trim().to_ascii_lowercase())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "auto".to_string());
    if matches!(setting.as_str(), "auto" | "default") {
        return max;
    }
    setting
        .parse::<usize>()
        .ok()
        .map(|value| value.clamp(min, max))
        .unwrap_or(max)
}

fn env_usize(key: &str) -> Option<usize> {
    std::env::var(key)
        .ok()
        .and_then(|value| value.trim().parse::<usize>().ok())
}

fn normalized_env_value(key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}
