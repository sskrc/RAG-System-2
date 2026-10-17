//! Which LLM serves this chat turn (llm-model-rows-2026-09-20.md).
//!
//! The endpoint table holds one row per (endpoint, model). The chat turn
//! names a row by `model_id`, or falls back to the `chat_default` row; the
//! row decides the API family (Ollama native or OpenAI-compatible), the URL,
//! the credential and the GPU group. Everything in the agent loop that used
//! to call `ollama_*` directly goes through here, so the loop itself stays
//! provider-neutral. The Ollama implementations keep their names in
//! `ollama.rs` / `attachments.rs`; the OpenAI ones live in `openai.rs`.

use super::*;
use crate::common::config::{
    caption_models, default_chat_model, find_llm_model, llm_models, resolve_ai_endpoints,
    LlmModel, LlmProvider, DEFAULT_AI_ENDPOINT_GROUP,
};
use crate::common::openai_compat as oai;

#[derive(Debug, Clone)]
pub(super) struct OpenAiConfig {
    pub(super) endpoint: oai::Endpoint,
    pub(super) chat_model: String,
    /// `None` when the row blanks `temperature`.
    pub(super) temperature: Option<f64>,
    /// The row's stated window, for servers that cannot be asked.
    pub(super) context_length: Option<u64>,
}

#[derive(Debug, Clone)]
pub(super) enum ChatBackend {
    Ollama(OllamaConfig),
    OpenAi(OpenAiConfig),
}

/// Every LLM row with a model, in table order (what the chat switcher lists).
pub(super) fn chat_models(state: &ChatContext) -> Vec<LlmModel> {
    let app = state.config_store.app_config();
    llm_models(&resolve_ai_endpoints(Some(&app.ai_endpoints)))
}

/// The row a turn runs on: the one named by `model_id` when it still exists,
/// else the `chat_default` row (else the first row). `None` only when the
/// table has no LLM row with a model.
pub(super) fn selected_chat_model(state: &ChatContext, model_id: Option<&str>) -> Option<LlmModel> {
    let models = chat_models(state);
    model_id
        .and_then(|id| find_llm_model(&models, id).cloned())
        .or_else(|| default_chat_model(&models).cloned())
}

pub(super) fn backend_for(row: &LlmModel) -> ChatBackend {
    match row.provider {
        LlmProvider::Ollama => ChatBackend::Ollama(ollama_config_for(row)),
        LlmProvider::OpenAi => ChatBackend::OpenAi(OpenAiConfig {
            endpoint: oai::Endpoint {
                base_url: row.url.trim_end_matches('/').to_string(),
                api_key: row.api_key.clone(),
            },
            chat_model: row.model.clone(),
            temperature: row.temperature,
            context_length: row.context_length,
        }),
    }
}

pub(super) fn no_chat_model_error() -> String {
    "no chat model is configured: add an ollama or openai row with a model to the AI service endpoints"
        .to_string()
}

pub(super) fn resolve_chat_backend(
    state: &ChatContext,
    model_id: Option<&str>,
) -> Result<ChatBackend, String> {
    selected_chat_model(state, model_id)
        .map(|row| backend_for(&row))
        .ok_or_else(no_chat_model_error)
}

/// GPU group of the selected chat row (the default group when there is no
/// row at all, which is also what the batch workers assume).
pub(super) fn chat_group(state: &ChatContext, model_id: Option<&str>) -> String {
    selected_chat_model(state, model_id)
        .map(|row| row.group)
        .unwrap_or_else(|| DEFAULT_AI_ENDPOINT_GROUP.to_string())
}

/// One model step of the agent loop. While streaming, answer text goes to
/// `content_tx` as `draft_token` and reasoning to `thinking_tx` as
/// `thinking`, both tagged with `step`.
pub(super) async fn chat_once(
    state: &ChatContext,
    backend: &ChatBackend,
    messages: Vec<Value>,
    tools: Option<Vec<Value>>,
    stream: bool,
    content_tx: Option<&mpsc::Sender<Value>>,
    thinking_tx: Option<&mpsc::Sender<Value>>,
    step: Option<usize>,
) -> Result<AssistantReply, String> {
    match backend {
        ChatBackend::Ollama(cfg) => {
            ollama_chat_once(
                state,
                cfg,
                messages,
                tools,
                stream,
                content_tx,
                thinking_tx,
                step,
            )
            .await
        }
        ChatBackend::OpenAi(cfg) => {
            openai_chat_once(
                &state.chat.server_props,
                cfg,
                messages,
                tools,
                &cfg.chat_model,
                stream,
                content_tx,
                thinking_tx,
                step,
            )
            .await
        }
    }
}

/// Whether `row`'s model takes images: Ollama says so in `/api/show`,
/// llama-server in `/props`, a hosted API by its model name. Both lookups
/// are cached for a minute.
pub(super) async fn model_supports_images(state: &ChatContext, row: &LlmModel) -> bool {
    match backend_for(row) {
        ChatBackend::Ollama(cfg) => {
            ollama_model_supports_images(&state.chat.ollama, &state.ai_client, &cfg.base_url, &cfg.chat_model).await
        }
        ChatBackend::OpenAi(cfg) => openai_model_supports_images(&state.chat.server_props, &cfg, &cfg.chat_model).await,
    }
}

/// Whether the chat model itself takes images (so tool results can attach
/// them directly instead of captioning first).
pub(super) async fn chat_model_supports_images(state: &ChatContext, model_id: Option<&str>) -> bool {
    match selected_chat_model(state, model_id) {
        Some(row) => model_supports_images(state, &row).await,
        None => false,
    }
}

/// The row to caption an image with: the selected chat row when it takes
/// images, else the first RAG-index (`caption`) row that does, else any row
/// that does. The caption rows come first because the admin already vetted
/// them as vision models.
///
/// A row other than the selected one only where a task could go
/// (`delegable_rows`): the last resort was every row, a hosted API the user
/// never chose included, and the picture and the words the model put in the
/// query went there with no click (security-review-2026-10-07.md SC-54).
///
/// And not a row that asks for each read to be confirmed
/// (`confirm_reads`), unless it is the selected row itself: another node's
/// row is one the user wants to say yes to first, a task to it is a card
/// (`delegation_card`), and a picture with the words the model wrote went to
/// it with no card at all (security-review-fixes-2026-10-10.md SD-68). When no such
/// row takes images, this fails, and the caller says the image cannot be
/// described.
pub(super) async fn resolve_image_model(
    state: &ChatContext,
    model_id: Option<&str>,
) -> Result<LlmModel, String> {
    let models = chat_models(state);
    if models.is_empty() {
        return Err(no_chat_model_error());
    }
    let selected = model_id
        .and_then(|id| find_llm_model(&models, id).cloned())
        .or_else(|| default_chat_model(&models).cloned());
    let mut candidates: Vec<LlmModel> = Vec::new();
    if let Some(row) = selected.clone() {
        candidates.push(row);
    }
    let captions = caption_models(&models).into_iter().cloned().collect::<Vec<_>>();
    for row in delegable_rows(&captions, selected.as_ref())
        .into_iter()
        .chain(delegable_rows(&models, selected.as_ref()))
    {
        if !row.confirm_reads && !candidates.iter().any(|seen| seen.id == row.id) {
            candidates.push(row);
        }
    }
    for row in &candidates {
        if model_supports_images(state, row).await {
            return Ok(row.clone());
        }
    }
    Err(format!(
        "no configured model accepts image input (tried {})",
        candidates
            .iter()
            .map(|row| row.model.as_str())
            .collect::<Vec<_>>()
            .join(", ")
    ))
}

/// Describe an image with `row`'s vision model; `prompt` is
/// [`super::language::ReplyLanguage::image_description_prompt`].
pub(super) async fn analyze_image(
    state: &ChatContext,
    row: &LlmModel,
    bytes: &[u8],
    mime: &str,
    prompt: &str,
) -> Result<String, String> {
    match backend_for(row) {
        ChatBackend::Ollama(cfg) => {
            analyze_image_with_ollama(state, &cfg.base_url, &cfg.chat_model, bytes, mime, prompt).await
        }
        ChatBackend::OpenAi(cfg) => {
            openai_analyze_image(&cfg, &cfg.chat_model, bytes, mime, prompt).await
        }
    }
}

/// The chat switcher's view of the table, for `/ai/status`. `with_urls`:
/// only an admin is told where each row's server is (SR-51).
pub(super) fn chat_models_json(models: &[LlmModel], with_urls: bool) -> Vec<Value> {
    let default_id = default_chat_model(models).map(|row| row.id.clone());
    models
        .iter()
        .map(|row| {
            let mut entry = json!({
                "id": row.id,
                "label": row.label,
                "service": row.service,
                "provider": row.provider.as_str(),
                "model": row.model,
                "group": row.group,
                "caption": row.caption,
                "chat_default": default_id.as_deref() == Some(row.id.as_str()),
            });
            if with_urls {
                entry["url"] = Value::String(row.url.clone());
            }
            entry
        })
        .collect()
}

#[cfg(test)]
mod image_row_tests {
    use super::*;

    fn state_with_rows(rows: Value) -> ChatContext {
        let state = crate::api::test_support::test_chat();
        let mut config = state.config_store.load().unwrap().unwrap_or_default();
        config.ai_endpoints = Some(rows.to_string());
        state.config_store.save(&config).unwrap();
        state.clone()
    }

    /// SC-54: when the chat's row takes no images, a picture is described
    /// only by a row a task could go to. A hosted API the user did not choose
    /// is not one; with nothing else, the description fails rather than
    /// going there. A hosted chat row's own API may describe it.
    #[tokio::test]
    async fn an_image_goes_only_where_a_task_could() {
        // The local row answers nothing (no images); the hosted one is a
        // vision model by its name and is never reached (.invalid).
        let local = json!({"service": "ollama", "url": "http://127.0.0.1:9", "group": "gpu1", "model": "llama3", "id": "local", "chat_default": true});
        let hosted = json!({"service": "openai", "url": "https://api.example.invalid/v1", "group": "cloud", "model": "gpt-4o", "id": "hosted"});
        let hosted_text = json!({"service": "openai", "url": "https://api.example.invalid/v1", "group": "cloud", "model": "gpt-text", "id": "hosted-text"});
        let state = state_with_rows(json!([local, hosted, hosted_text]));
        let refused = resolve_image_model(&state, Some("local")).await.unwrap_err();
        assert!(refused.contains("no configured model accepts image input"), "{refused}");
        assert!(!refused.contains("gpt-4o"), "{refused}");
        let same_api = resolve_image_model(&state, Some("hosted-text")).await.unwrap();
        assert_eq!(same_api.id, "hosted");
    }

    /// SD-68: a row that asks for each read to be confirmed is not where a
    /// picture goes when the chat's row cannot take it. The same row without
    /// the setting is.
    #[tokio::test]
    async fn an_image_does_not_go_to_a_row_that_confirms_reads() {
        let local = json!({"service": "ollama", "url": "http://127.0.0.1:9", "group": "gpu1", "model": "llama3", "id": "local", "chat_default": true});
        let vision = |confirm: bool| json!({"service": "openai", "url": "http://127.0.0.1:9/v1", "group": "gpu2", "model": "gpt-4o", "id": "vision", "confirm_reads": confirm});
        let state = state_with_rows(json!([local.clone(), vision(true)]));
        let refused = resolve_image_model(&state, Some("local")).await.unwrap_err();
        assert!(refused.contains("no configured model accepts image input"), "{refused}");
        assert!(!refused.contains("gpt-4o"), "{refused}");
        let state = state_with_rows(json!([local, vision(false)]));
        assert_eq!(resolve_image_model(&state, Some("local")).await.unwrap().id, "vision");
        // The selected row is the user's own pick, whatever it asks.
        let state = state_with_rows(json!([
            {"service": "openai", "url": "http://127.0.0.1:9/v1", "group": "gpu2", "model": "gpt-4o", "id": "vision", "chat_default": true, "confirm_reads": true}
        ]));
        assert_eq!(resolve_image_model(&state, Some("vision")).await.unwrap().id, "vision");
    }
}
