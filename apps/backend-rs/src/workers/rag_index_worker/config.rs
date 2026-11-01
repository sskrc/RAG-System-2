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
pub(super) const DEFAULT_VECTOR_SIZE: usize = 1024;
/// Inputs per embeddings request (see `EmbeddingRuntime::embed_texts`). At
/// ~0.15 s per 1,800-char chunk this keeps a query's wait to a few seconds.
pub(super) const EMBEDDING_REQUEST_INPUTS: usize = 16;
pub(super) const INDEX_QUEUE_NAME: &str = TaskKind::RagIndex.queue();
pub(super) const DELETE_QUEUE_NAME: &str = TaskKind::RagDelete.queue();
/// Renames / moves land here instead of on the index queue: updating the
/// stored name and path needs no GPU stage.
pub(super) const REPATH_QUEUE_NAME: &str = TaskKind::RagRepath.queue();
pub(super) const DEFAULT_REMOTE_CONFIG_REFRESH_SECONDS: u64 = 30;
pub(super) const DEFAULT_IMAGE_CAPTION_TIMEOUT_SECONDS: u64 = 180;
pub(super) const DEFAULT_IMAGE_OCR_TIMEOUT_SECONDS: u64 = 300;
pub(super) const TEXT_PAYLOAD_TRIM_LIMIT: usize = 12_000;

pub(super) fn elapsed_ms(started: &Instant) -> u128 {
    started.elapsed().as_millis()
}

#[derive(Debug, Clone)]
pub(super) struct RuntimeConfig {
    pub(super) internal_api_url: String,
    /// The clients: the full token to our own backend (`internal_api_url`),
    /// none to the AI services, which may be a separate node (a call there
    /// carries its row's key).
    pub(super) clients: crate::common::http::Clients,
    /// The embedding's dimensions: the RAG collection is created with it.
    pub(super) vector_size: usize,
    pub(super) embedding: EmbeddingRuntime,
    pub(super) remote_config_refresh_seconds: u64,
    pub(super) document_text: crate::common::document_text::DocumentTextConfig,
}

/// What the worker reads from the backend's settings, and what the batch
/// it runs decides.
#[derive(Debug, Clone, Default)]
pub(super) struct RemoteFlags {
    /// The backend's settings, as `GET /config` answers (refreshed every
    /// `remote_config_refresh_seconds`), with the switches of the kinds of
    /// work the router's token may not use off (`in_effect`).
    pub(super) settings: crate::common::settings::Settings,
    /// The kinds of work the AI-Router token may use, as the router last said
    /// (`services::ai_router::capabilities_of`); what `settings` and `stages` follow.
    pub(super) offered: crate::common::ai_services::Offered,
    /// What the router last said the token has (rows, their states and models).
    pub(super) capabilities: Option<ai_router_client::Capabilities>,
    /// The model stages the switches ask for, each with whether the token may
    /// use a row to serve it (`rag_index_state::rag_stages`, read before `in_effect`).
    pub(super) stages: Vec<crate::workers::rag_index_state::RagStage>,
    /// Model rows checked for RAG index captions (`caption: true`), in table
    /// order. The batch picks one whose group is free and that takes images
    /// (llm-model-rows-2026-09-20.md). Empty = index without captions.
    pub(super) caption_candidates: Vec<crate::common::config::LlmModel>,
    /// The row the current caption batch runs on (set per batch).
    pub(super) active_caption: Option<ActiveCaption>,
    /// AI-Router, as the settings say.
    pub(super) router: Option<ai_router_client::RouterClient>,
    /// The router's chat, which the captions go through.
    pub(super) chat: Option<crate::services::index_router::ChatRoute>,
    /// The window the current batch works under (set per batch by the
    /// runner), which says when to stop.
    pub(super) turn: Option<std::sync::Arc<crate::workers::stage_batch::WindowTurn>>,
}

pub(super) use crate::common::env::{env_optional_string, env_positive_usize, env_string, env_u64};

impl RuntimeConfig {
    pub(super) fn from_env() -> Result<Self, String> {
        // The full token: this one is for our own backend, which is the only
        // caller allowed to pick a uid. An AI endpoint gets its row's key.
        let clients = crate::common::http::Clients::from_env()?;
        let embedding = EmbeddingRuntime::new(clients.clone());

        Ok(Self {
            internal_api_url: env_optional_string("INTERNAL_BACKEND_API_URL")
                .unwrap_or_else(default_internal_api_url),
            vector_size: env_positive_usize("AI_VECTOR_SIZE", DEFAULT_VECTOR_SIZE),
            embedding,
            clients,
            remote_config_refresh_seconds: env_u64(
                "AI_INDEX_REMOTE_CONFIG_REFRESH_SECONDS",
                DEFAULT_REMOTE_CONFIG_REFRESH_SECONDS,
            ),
            document_text: crate::common::document_text::DocumentTextConfig::from_env(WORK_KIND),
        })
    }
}

/// The settings as the backend has them now, and what follows from them. A
/// backend that does not answer leaves the last ones.
pub(super) async fn fetch_remote_flags(backend: &BackendClient, clients: &crate::common::http::Clients, current: &RemoteFlags) -> RemoteFlags {
    let mut flags = current.clone();
    match backend.get_json("config").await {
        Ok(Some(value)) => match serde_json::from_value::<crate::common::settings::Settings>(value) {
            // The switches of the kinds of work the router's token may not use
            // are off here: their work would go nowhere (AR-40, C1).
            Ok(settings) => {
                let capabilities = crate::services::ai_router::capabilities_of(clients, &settings, &flags.capabilities).await;
                let offered = crate::services::ai_router::offered_of(&capabilities);
                flags.stages = crate::workers::rag_index_state::rag_stages(&settings, &offered);
                flags.settings = settings.in_effect(&offered);
                flags.offered = offered;
                flags.capabilities = capabilities;
                flags.router = ai_router_client::RouterClient::of(clients, &settings.ai_router_url, &settings.ai_router_token);
                flags.chat = crate::services::index_router::ChatRoute::new(clients.ai.clone(), &settings.ai_router_url, &settings.ai_router_token);
            }
            Err(error) => tracing::warn!(%error, "the backend's settings do not read; the last ones stay"),
        },
        Ok(None) => {}
        Err(error) => tracing::debug!(%error, "the backend's settings could not be fetched; the last ones stay"),
    }
    let models = flags.settings.llm_models();
    flags.caption_candidates = crate::common::config::caption_models(&models).into_iter().cloned().collect();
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
