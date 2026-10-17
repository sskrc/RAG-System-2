//! The index worker's client of the AI services, and what it learned of them
//! lately: what the LLM servers said of their models (`/api/show`,
//! `/props`) and which endpoints answered (architecture-review-2026-10-10.md
//! AR-7). Made once by `run` and handed down; it derefs to the HTTP client,
//! so a step that only asks takes it as one.

use super::*;
use crate::common::llm::{LlmClient, LlmHttp, LlmServer, ModelCatalog};
use std::collections::HashMap;
use std::sync::Mutex;

pub(super) struct AiServices {
    /// The AI client (`Clients::ai`) and the external one: an LLM row is
    /// called through the one its family takes (`common::llm`).
    pub(super) llm: LlmHttp,
    /// What the LLM servers said of their models in the last minute; a
    /// missing Ollama model is pulled by our backend (`BackendPull`).
    pub(super) models: ModelCatalog<BackendPull>,
    /// The scheduler's probes, by endpoint (`scheduler::REACHABILITY_TTL`).
    pub(super) reachability: Mutex<HashMap<String, (Instant, bool)>>,
}

/// A missing Ollama model, pulled by the backend (the chat's progress
/// table, one pull per model at a time): this worker asks it and waits.
pub(super) struct BackendPull(Option<BackendClient>);

impl crate::common::ollama::PullModel for BackendPull {
    async fn pull(&self, ollama: &crate::common::ollama::Ollama, model: &str) -> Result<(), String> {
        let Some(backend) = &self.0 else {
            return Err(format!("{model} is not on {} and there is no backend to pull it", ollama.base_url()));
        };
        backend
            .post_json(
                "llm/ready",
                &json!({ "base_url": ollama.base_url(), "model": model }),
                Duration::from_secs(DEFAULT_OLLAMA_PULL_TIMEOUT_SECONDS),
            )
            .await
            .map(|_| ())
    }
}

impl AiServices {
    pub(super) fn new(clients: &crate::common::http::Clients) -> Self {
        Self {
            llm: LlmHttp::of(clients),
            models: ModelCatalog::new(BackendPull(None)),
            reachability: Mutex::default(),
        }
    }

    /// Pulls go through `backend`.
    pub(super) fn pulling_through(mut self, backend: BackendClient) -> Self {
        self.models = ModelCatalog::new(BackendPull(Some(backend)));
        self
    }

    /// An LLM row, ready to call.
    pub(super) fn llm(&self, row: &crate::common::config::LlmModel) -> LlmClient {
        LlmClient::new(row, &self.llm)
    }

    /// The LLM server of an endpoint row; `None` when it is not one.
    pub(super) fn llm_server(&self, endpoint: &crate::common::config::AiEndpoint) -> Option<LlmServer> {
        LlmServer::for_endpoint(endpoint, &self.llm)
    }
}

impl std::ops::Deref for AiServices {
    type Target = reqwest::Client;

    fn deref(&self) -> &reqwest::Client {
        &self.llm.ai
    }
}
