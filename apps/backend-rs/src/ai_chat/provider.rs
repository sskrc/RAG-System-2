//! Which LLM serves this chat turn: Ollama's native API or an
//! OpenAI-compatible server (openai-compatible-chat-provider-2026-09-19.md).
//!
//! Everything in the agent loop that used to call `ollama_*` directly goes
//! through here, so the loop itself stays provider-neutral. The Ollama
//! implementations keep their names in `ollama.rs` / `attachments.rs`; the
//! OpenAI ones live in `openai.rs`.

use super::*;
use crate::common::app_config::AppConfig;
use crate::common::config::{chat_endpoint, LlmProvider};
use crate::common::openai_compat as oai;

#[derive(Debug, Clone)]
pub(super) struct OpenAiConfig {
    pub(super) endpoint: oai::Endpoint,
    /// Resource group of the endpoint row (`cloud` for a hosted API, the GPU
    /// group for a local llama-server).
    pub(super) group: String,
    pub(super) chat_model: String,
    /// Resolved: the configured vision model, else the chat model.
    pub(super) vision_model: String,
    /// `None` when the operator blanked `openai_temperature`.
    pub(super) temperature: Option<f64>,
}

#[derive(Debug, Clone)]
pub(super) enum ChatBackend {
    Ollama(OllamaConfig),
    OpenAi(OpenAiConfig),
}

impl ChatBackend {
    pub(super) fn chat_model(&self) -> &str {
        match self {
            Self::Ollama(cfg) => &cfg.chat_model,
            Self::OpenAi(cfg) => &cfg.chat_model,
        }
    }

    /// Resource group the chat turn claims priority on. A hosted API sits in
    /// its own group, so the claim then pauses nothing.
    pub(super) fn group(&self) -> &str {
        match self {
            Self::Ollama(cfg) => &cfg.group,
            Self::OpenAi(cfg) => &cfg.group,
        }
    }
}

pub(super) fn openai_config_from_app(app: &AppConfig) -> OpenAiConfig {
    let row = chat_endpoint(Some(&app.ai_endpoints), LlmProvider::OpenAi);
    let chat_model = app.openai_chat_model.trim().to_string();
    let vision_model = {
        let configured = app.openai_vision_model.trim();
        if configured.is_empty() {
            chat_model.clone()
        } else {
            configured.to_string()
        }
    };
    let temperature = {
        let text = app.openai_temperature.trim();
        if text.is_empty() {
            None
        } else {
            text.parse::<f64>().ok()
        }
    };
    OpenAiConfig {
        endpoint: oai::Endpoint::from_ai_endpoint(&row),
        group: row.group,
        chat_model,
        vision_model,
        temperature,
    }
}

pub(super) fn resolve_chat_backend(state: &ApiState) -> ChatBackend {
    let app = crate::api::config::resolve_app_config(state);
    match LlmProvider::parse(Some(&app.ai_chat_provider)) {
        LlmProvider::Ollama => ChatBackend::Ollama(ollama_config(state)),
        LlmProvider::OpenAi => ChatBackend::OpenAi(openai_config_from_app(&app)),
    }
}

/// One model step of the agent loop.
#[allow(clippy::too_many_arguments)]
pub(super) async fn chat_once(
    state: &ApiState,
    messages: Vec<Value>,
    tools: Option<Vec<Value>>,
    model: String,
    stream: bool,
    content_tx: Option<&mpsc::Sender<Value>>,
    thinking_tx: Option<&mpsc::Sender<Value>>,
    thinking_step: Option<usize>,
) -> Result<AssistantReply, String> {
    match resolve_chat_backend(state) {
        ChatBackend::Ollama(_) => {
            ollama_chat_once(
                state,
                messages,
                tools,
                model,
                stream,
                content_tx,
                thinking_tx,
                thinking_step,
            )
            .await
        }
        ChatBackend::OpenAi(cfg) => {
            openai_chat_once(
                &cfg,
                messages,
                tools,
                &model,
                stream,
                content_tx,
                thinking_tx,
                thinking_step,
            )
            .await
        }
    }
}

/// Whether the chat model itself takes images (so tool results can attach
/// them directly instead of captioning first).
pub(super) async fn chat_model_supports_images(state: &ApiState) -> bool {
    match resolve_chat_backend(state) {
        ChatBackend::Ollama(_) => ollama_chat_model_supports_images(state).await,
        ChatBackend::OpenAi(cfg) => {
            let model = cfg.chat_model.trim();
            !model.is_empty() && openai_model_supports_images(&cfg, model).await
        }
    }
}

/// The model to caption an image with: the chat model when it takes images,
/// else the configured vision model.
pub(super) async fn resolve_image_model(state: &ApiState) -> Result<String, String> {
    match resolve_chat_backend(state) {
        ChatBackend::Ollama(_) => resolve_ollama_image_model(state).await,
        ChatBackend::OpenAi(cfg) => resolve_openai_image_model(&cfg).await,
    }
}

pub(super) async fn analyze_image(
    state: &ApiState,
    model: &str,
    bytes: &[u8],
    mime: &str,
    query_text: &str,
) -> Result<String, String> {
    match resolve_chat_backend(state) {
        ChatBackend::Ollama(_) => {
            analyze_image_with_ollama(state, model, bytes, mime, query_text).await
        }
        ChatBackend::OpenAi(cfg) => {
            let prompt = format!(
                "この画像を日本語で簡潔に説明してください。必要なら画像内テキストもできるだけ抽出してください。質問の文脈: {}",
                trim_text(query_text, 400)
            );
            openai_analyze_image(&cfg, model, bytes, mime, &prompt).await
        }
    }
}
