//! Worker configuration: env parsing, the runtime handles, and the flags fetched from the backend.
//!
//! Split out of the former single workers/rag_index_worker.rs (6,628 lines).

use super::*;

pub(super) const DEFAULT_INTERNAL_API_URL: &str = "http://127.0.0.1:3000/api/v1/internal";
pub(super) const DEFAULT_QDRANT_URL: &str = "http://127.0.0.1:6333";
pub(super) const DEFAULT_COLLECTION_NAME: &str = "rag_units_v3";
pub(super) const DEFAULT_VECTOR_SIZE: usize = 1024;
pub(super) const DEFAULT_EMBEDDING_NATIVE_MODEL: &str = "ggml-org/bge-m3-Q8_0-GGUF:Q8_0";
pub(super) const DEFAULT_EMBEDDING_NATIVE_THREADS: usize = 4;
pub(super) const DEFAULT_EMBEDDING_NATIVE_CONTEXT: usize = 8192;
pub(super) const DEFAULT_EMBEDDING_NATIVE_BATCH: usize = 8192;
pub(super) const DEFAULT_EMBEDDING_NATIVE_UBATCH: usize = 8192;
pub(super) const DEFAULT_EMBEDDING_NATIVE_GPU_LAYERS: usize = 999;
pub(super) const DEFAULT_YOMITOKU_SERVICE_URL: &str = "http://127.0.0.1:8601";
pub(super) const DEFAULT_OLLAMA_CHAT_MODEL: &str = "llama3.2:3b";
pub(super) const DEFAULT_OLLAMA_VISION_MODEL: &str = "llava:7b";
pub(super) const DEFAULT_WHISPER_CPP_BIN: &str = "whisper-cli";
pub(super) const DEFAULT_WHISPER_CPP_THREADS: usize = 4;
pub(super) const DEFAULT_WHISPER_CPP_MAX_LEN: usize = 0;
/// whisper-server defaults to greedy sampling (beam_size = -1), which
/// collapses long Japanese audio into a repeated hallucinated phrase.
/// Match whisper-cli's default beam search instead.
pub(super) const DEFAULT_WHISPER_CPP_BEAM_SIZE: usize = 5;
pub(super) const INDEX_QUEUE_NAME: &str = "tasks:rag_index";
pub(super) const DELETE_QUEUE_NAME: &str = "tasks:rag_delete";
/// Renames / moves land here instead of on the index queue: updating the
/// stored name and path needs no GPU stage (remaining.md 2 / 5).
pub(super) const REPATH_QUEUE_NAME: &str = "tasks:rag_repath";
pub(super) const DEFAULT_AI_INDEX_MAX_IMAGE_PIXELS: u64 = 1_572_864;
pub(super) const DEFAULT_PDFTOTEXT_TIMEOUT_SECONDS: u64 = 60;
pub(super) const DEFAULT_SOFFICE_TIMEOUT_SECONDS: u64 = 60;
pub(super) const DEFAULT_REMOTE_CONFIG_REFRESH_SECONDS: u64 = 30;
pub(super) const DEFAULT_IMAGE_CAPTION_TIMEOUT_SECONDS: u64 = 180;
pub(super) const DEFAULT_IMAGE_OCR_TIMEOUT_SECONDS: u64 = 300;
pub(super) const DEFAULT_OLLAMA_PULL_TIMEOUT_SECONDS: u64 = 1800;
pub(super) const TEXT_PAYLOAD_TRIM_LIMIT: usize = 12_000;
pub(super) const TRANSCRIPTION_SAMPLE_RATE: u32 = 16_000;
pub(super) const VIDEO_FIRST_FRAME_SECONDS: f64 = 5.0;

pub(super) fn elapsed_ms(started: &Instant) -> u128 {
    started.elapsed().as_millis()
}

pub(super) const TEXT_EXTENSIONS: &[&str] = &[
    "txt", "md", "markdown", "rst", "json", "toml", "yaml", "yml", "xml", "csv", "tsv", "log",
    "ini", "conf", "py", "rs", "ts", "tsx", "js", "jsx", "c", "cpp", "h", "hpp", "java", "go",
    "php", "css", "scss", "html", "sql", "sh", "ps1",
];

pub(super) const DOCUMENT_EXTENSIONS: &[&str] = &[
    "pdf", "doc", "docx", "ppt", "pptx", "xls", "xlsx", "odt", "ods", "odp", "rtf",
];

#[derive(Debug, Clone)]
pub(super) struct RuntimeConfig {
    pub(super) internal_api_url: String,
    /// For our own backend (`internal_api_url`).
    pub(super) internal_api_token: Option<String>,
    /// For AI services, which may be a separate node.
    pub(super) ai_internal_api_token: Option<String>,
    pub(super) ocr_api_url: String,
    pub(super) collection_name: String,
    pub(super) vector_size: usize,
    pub(super) qdrant_url: String,
    pub(super) qdrant_api_key: Option<String>,
    pub(super) embedding: EmbeddingRuntime,
    pub(super) whisper: WhisperRuntime,
    pub(super) remote_config_refresh_seconds: u64,
    pub(super) pdf_to_text_timeout_seconds: u64,
    pub(super) soffice_timeout_seconds: u64,
}

#[derive(Debug, Clone)]
pub(super) struct RemoteFlags {
    pub(super) ai_processing_enabled: bool,
    pub(super) image_ai_processing_enabled: bool,
    pub(super) yomitoku_ocr_enabled: bool,
    pub(super) whisper_transcription_enabled: bool,
    pub(super) ai_index_max_image_pixels: u64,
    pub(super) ai_index_video_frame_interval_seconds: u64,
    pub(super) ai_index_batch_size: u64,
    /// AI endpoint table (JSON: [{service, url, group}]).
    pub(super) ai_endpoints: String,
    /// Resource group the current batch runs on (set per batch; defaults to
    /// the chat Ollama endpoint's group).
    pub(super) active_group: String,
    pub(super) ollama_base_url: String,
    pub(super) ollama_chat_model: String,
    pub(super) ollama_vision_model: String,
    /// Which API family captions images (`ai_caption_provider`). The queue
    /// is still called `tasks:ollama`; only the service behind it changes
    /// (openai-compatible-chat-provider-2026-09-19.md §10-5).
    pub(super) caption_provider: crate::common::config::LlmProvider,
    /// The `openai` row the caption batch runs on (set per batch, like
    /// `ollama_base_url`). `base_url` is empty when no row is configured.
    pub(super) openai: crate::common::openai_compat::Endpoint,
    pub(super) openai_chat_model: String,
    /// Resolved: the configured vision model, else the chat model.
    pub(super) openai_vision_model: String,
    pub(super) openai_temperature: Option<f64>,
    /// False when the batch runs against a hosted API: no local GPU is
    /// involved, so pausing for an interactive chat turn would free nothing.
    pub(super) active_group_is_local_resource: bool,
    pub(super) default_language: String,
}

impl Default for RemoteFlags {
    fn default() -> Self {
        Self {
            ai_processing_enabled: true,
            image_ai_processing_enabled: true,
            yomitoku_ocr_enabled: true,
            whisper_transcription_enabled: true,
            ai_index_max_image_pixels: DEFAULT_AI_INDEX_MAX_IMAGE_PIXELS,
            ai_index_video_frame_interval_seconds: DEFAULT_AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS,
            ai_index_batch_size: crate::common::config::DEFAULT_AI_INDEX_BATCH_SIZE,
            ai_endpoints: crate::common::config::default_ai_endpoints_json(),
            active_group: crate::common::config::chat_ollama_endpoint(None).group,
            ollama_base_url: crate::common::config::chat_ollama_endpoint(None).url,
            ollama_chat_model: DEFAULT_OLLAMA_CHAT_MODEL.to_string(),
            ollama_vision_model: DEFAULT_OLLAMA_VISION_MODEL.to_string(),
            caption_provider: crate::common::config::LlmProvider::Ollama,
            openai: crate::common::openai_compat::Endpoint::from_ai_endpoint(
                &crate::common::config::chat_endpoint(
                    None,
                    crate::common::config::LlmProvider::OpenAi,
                ),
            ),
            openai_chat_model: String::new(),
            openai_vision_model: String::new(),
            openai_temperature: crate::common::config::DEFAULT_OPENAI_TEMPERATURE
                .parse::<f64>()
                .ok(),
            active_group_is_local_resource: true,
            default_language: "ja".to_string(),
        }
    }
}

// Env readers live in `common::env` (remaining.md 26). `env_bool` here was
// the opt-in spelling and `env_usize` rejected 0, so the aliases keep this
// module's meaning explicit rather than silently picking a different one.
pub(super) use crate::common::env::{
    env_opt_in as env_bool, env_optional_string, env_positive_usize as env_usize, env_string,
    env_u64,
};

impl RuntimeConfig {
    pub(super) fn from_env() -> Self {
        let embedding = EmbeddingRuntime::from_env();

        Self {
            internal_api_url: env_string("INTERNAL_BACKEND_API_URL", DEFAULT_INTERNAL_API_URL),
            // The full token: this one is for our own backend, which is the
            // only caller allowed to pick a uid. AI endpoints get
            // `ai_internal_api_token` instead (remaining.md 12).
            internal_api_token: crate::common::http::internal_api_token_from_env(),
            ai_internal_api_token: crate::common::http::ai_internal_api_token_from_env(),
            ocr_api_url: env_string("YOMITOKU_SERVICE_URL", DEFAULT_YOMITOKU_SERVICE_URL),
            collection_name: env_string("RAG_COLLECTION_NAME", DEFAULT_COLLECTION_NAME),
            vector_size: env_usize("AI_VECTOR_SIZE", DEFAULT_VECTOR_SIZE),
            qdrant_url: env_string("QDRANT_URL", DEFAULT_QDRANT_URL),
            qdrant_api_key: env_optional_string("QDRANT_API_KEY"),
            embedding,
            whisper: WhisperRuntime::from_env(),
            remote_config_refresh_seconds: env_u64(
                "AI_INDEX_REMOTE_CONFIG_REFRESH_SECONDS",
                DEFAULT_REMOTE_CONFIG_REFRESH_SECONDS,
            ),
            pdf_to_text_timeout_seconds: env_u64(
                "AI_DOCUMENT_PDFTOTEXT_TIMEOUT_SECONDS",
                DEFAULT_PDFTOTEXT_TIMEOUT_SECONDS,
            ),
            soffice_timeout_seconds: env_u64(
                "AI_DOCUMENT_SOFFICE_TIMEOUT_SECONDS",
                DEFAULT_SOFFICE_TIMEOUT_SECONDS,
            ),
        }
    }
}

pub(super) async fn fetch_remote_flags(backend: &BackendClient, current: &RemoteFlags) -> RemoteFlags {
    let mut flags = current.clone();
    if let Ok(Some(value)) = backend.get_json("config").await {
        if let Some(enabled) = value.get("ai_processing_enabled").and_then(Value::as_bool) {
            flags.ai_processing_enabled = enabled;
        }
        if let Some(enabled) = value
            .get("image_ai_processing_enabled")
            .and_then(Value::as_bool)
        {
            flags.image_ai_processing_enabled = enabled;
        }
        if let Some(enabled) = value.get("yomitoku_ocr_enabled").and_then(Value::as_bool) {
            flags.yomitoku_ocr_enabled = enabled;
        }
        if let Some(enabled) = value
            .get("whisper_transcription_enabled")
            .and_then(Value::as_bool)
        {
            flags.whisper_transcription_enabled = enabled;
        }
        if let Some(max_pixels) = value
            .get("ai_index_max_image_pixels")
            .and_then(Value::as_u64)
        {
            flags.ai_index_max_image_pixels = max_pixels.max(1);
        }
        if let Some(interval_seconds) = value
            .get("ai_index_video_frame_interval_seconds")
            .and_then(Value::as_u64)
        {
            flags.ai_index_video_frame_interval_seconds = interval_seconds.max(1);
        }
        if let Some(batch_size) = value.get("ai_index_batch_size").and_then(Value::as_u64) {
            flags.ai_index_batch_size = batch_size.max(1);
        }
        if let Some(endpoints) = value
            .get("ai_endpoints")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            flags.ai_endpoints = endpoints.to_string();
        }
        let chat_endpoint = crate::common::config::chat_ollama_endpoint(Some(&flags.ai_endpoints));
        flags.ollama_base_url = chat_endpoint.url;
        flags.active_group = chat_endpoint.group;
        if let Some(model) = value
            .get("ollama_chat_model")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            flags.ollama_chat_model = model.to_string();
        }
        if let Some(model) = value
            .get("ollama_vision_model")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            flags.ollama_vision_model = model.to_string();
        }
        flags.caption_provider = crate::common::config::LlmProvider::parse(
            value.get("ai_caption_provider").and_then(Value::as_str),
        );
        let openai_row = crate::common::config::chat_endpoint(
            Some(&flags.ai_endpoints),
            crate::common::config::LlmProvider::OpenAi,
        );
        flags.openai = crate::common::openai_compat::Endpoint::from_ai_endpoint(&openai_row);
        let openai_chat_model = value
            .get("openai_chat_model")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_string();
        let openai_vision_model = value
            .get("openai_vision_model")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_string();
        flags.openai_vision_model = if openai_vision_model.is_empty() {
            openai_chat_model.clone()
        } else {
            openai_vision_model
        };
        flags.openai_chat_model = openai_chat_model;
        if let Some(temperature) = value.get("openai_temperature").and_then(Value::as_str) {
            let temperature = temperature.trim();
            flags.openai_temperature = if temperature.is_empty() {
                None
            } else {
                temperature.parse::<f64>().ok()
            };
        }
        if let Some(language) = value
            .get("default_language")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            flags.default_language = language.to_string();
        }
    }
    flags
}

pub(super) async fn refresh_remote_flags(backend: &BackendClient, current: &RemoteFlags) -> RemoteFlags {
    fetch_remote_flags(backend, current).await
}
