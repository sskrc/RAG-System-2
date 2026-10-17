//! Worker configuration: env parsing, the runtime handles, and the flags fetched from the backend.
//!
//! Split out of the former single workers/rag_index_worker.rs (6,628 lines).

use super::*;

/// Our own backend's internal API when `INTERNAL_BACKEND_API_URL` is not set.
/// Built from the backend's port setting (`FS_API_PORT`, also in backend.env)
/// rather than a fixed 3000, so moving the backend's port does not strand the
/// worker (PA-248). The table default in async-setup.sh and ai-worker's
/// fallback are the same shape.
pub(super) fn default_internal_api_url() -> String {
    let port = crate::common::settings::Environment::read().unwrap_or_default().all().resolve().api_port;
    format!("http://127.0.0.1:{port}/api/v1/worker")
}
pub(super) const DEFAULT_QDRANT_URL: &str = "http://127.0.0.1:6333";
pub(super) const DEFAULT_COLLECTION_NAME: &str = "rag_units_v3";
pub(super) const DEFAULT_VECTOR_SIZE: usize = 1024;
/// Inputs per embeddings request (see `EmbeddingRuntime::embed_texts`). At
/// ~0.15 s per 1,800-char chunk this keeps a query's wait to a few seconds.
pub(super) const EMBEDDING_REQUEST_INPUTS: usize = 16;
pub(super) const INDEX_QUEUE_NAME: &str = TaskKind::RagIndex.queue();
pub(super) const DELETE_QUEUE_NAME: &str = TaskKind::RagDelete.queue();
/// Renames / moves land here instead of on the index queue: updating the
/// stored name and path needs no GPU stage.
pub(super) const REPATH_QUEUE_NAME: &str = TaskKind::RagRepath.queue();
pub(super) const DEFAULT_PDFTOTEXT_TIMEOUT_SECONDS: u64 = 60;
pub(super) const DEFAULT_SOFFICE_TIMEOUT_SECONDS: u64 = 60;
pub(super) const DEFAULT_REMOTE_CONFIG_REFRESH_SECONDS: u64 = 30;
pub(super) const DEFAULT_IMAGE_CAPTION_TIMEOUT_SECONDS: u64 = 180;
pub(super) const DEFAULT_IMAGE_OCR_TIMEOUT_SECONDS: u64 = 300;
pub(super) const DEFAULT_OLLAMA_PULL_TIMEOUT_SECONDS: u64 = 1800;
pub(super) const TEXT_PAYLOAD_TRIM_LIMIT: usize = 12_000;
pub(super) use crate::common::transcription::TRANSCRIPTION_SAMPLE_RATE;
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
    /// The clients: the full token to our own backend (`internal_api_url`),
    /// the AI token to the AI services, which may be a separate node.
    pub(super) clients: crate::common::http::Clients,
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

/// What the worker reads from the backend's settings, and what the batch
/// it runs decides.
#[derive(Debug, Clone)]
pub(super) struct RemoteFlags {
    /// The backend's settings, as `GET /config` answers (refreshed every
    /// `remote_config_refresh_seconds`).
    pub(super) settings: crate::common::settings::Settings,
    /// Resource group the current batch runs on (set per batch).
    pub(super) active_group: String,
    /// Model rows checked for RAG index captions (`caption: true`), in table
    /// order. The batch picks one whose group is free and that takes images
    /// (llm-model-rows-2026-09-20.md). Empty = index without captions.
    pub(super) caption_candidates: Vec<crate::common::config::LlmModel>,
    /// The row the current caption batch runs on (set per batch).
    pub(super) active_caption: Option<crate::common::config::LlmModel>,
    /// False when the batch runs against a hosted API: no local GPU is
    /// involved, so pausing for an interactive chat turn would free nothing.
    pub(super) active_group_is_local_resource: bool,
}

impl Default for RemoteFlags {
    fn default() -> Self {
        Self {
            settings: crate::common::settings::Settings::default(),
            active_group: crate::common::config::DEFAULT_AI_ENDPOINT_GROUP.to_string(),
            caption_candidates: Vec::new(),
            active_caption: None,
            active_group_is_local_resource: true,
        }
    }
}

pub(super) use crate::common::env::{env_optional_string, env_positive_usize, env_string, env_u64};

impl RuntimeConfig {
    pub(super) fn from_env() -> Result<Self, String> {
        // The full token: this one is for our own backend, which is the only
        // caller allowed to pick a uid. AI endpoints get the AI token.
        let clients = crate::common::http::Clients::from_env()?;
        let embedding = EmbeddingRuntime::from_env(clients.support.clone());

        Ok(Self {
            internal_api_url: env_optional_string("INTERNAL_BACKEND_API_URL")
                .unwrap_or_else(default_internal_api_url),
            ocr_api_url: crate::common::config::default_service_url("yomitoku").unwrap_or_default(),
            collection_name: env_string("RAG_COLLECTION_NAME", DEFAULT_COLLECTION_NAME),
            vector_size: env_positive_usize("AI_VECTOR_SIZE", DEFAULT_VECTOR_SIZE),
            qdrant_url: env_string("QDRANT_URL", DEFAULT_QDRANT_URL),
            qdrant_api_key: env_optional_string("QDRANT_API_KEY"),
            embedding,
            whisper: WhisperRuntime::from_env(super::WORK_KIND, clients.ai.clone()),
            clients,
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
        })
    }
}

/// The settings as the backend has them now, and what follows from them. A
/// backend that does not answer leaves the last ones.
pub(super) async fn fetch_remote_flags(backend: &BackendClient, current: &RemoteFlags) -> RemoteFlags {
    let mut flags = current.clone();
    match backend.get_json("config").await {
        Ok(Some(value)) => match serde_json::from_value::<crate::common::settings::Settings>(value) {
            // The switches of the services the table has no row for are off
            // here: their work would go nowhere (AR-40).
            Ok(settings) => flags.settings = settings.in_effect(),
            Err(error) => tracing::warn!(%error, "the backend's settings do not read; the last ones stay"),
        },
        Ok(None) => {}
        Err(error) => tracing::debug!(%error, "the backend's settings could not be fetched; the last ones stay"),
    }
    let models = crate::common::config::llm_models(&flags.settings.ai_endpoints);
    flags.caption_candidates = crate::common::config::caption_models(&models).into_iter().cloned().collect();
    flags.active_group = crate::common::config::default_chat_group(&flags.settings.ai_endpoints);
    flags
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn internal_api_url_default_follows_the_backend_port() {
        use crate::common::env::set_for_test;
        let saved = std::env::var("FS_API_PORT").ok();
        set_for_test("FS_API_PORT", Some("3100"));
        assert_eq!(default_internal_api_url(), "http://127.0.0.1:3100/api/v1/worker");
        set_for_test("FS_API_PORT", None);
        assert_eq!(default_internal_api_url(), "http://127.0.0.1:3000/api/v1/worker");
        set_for_test("FS_API_PORT", saved.as_deref());
    }
}
