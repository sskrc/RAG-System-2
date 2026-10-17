//! The index worker's client of the AI services, and what it learned of them
//! lately: the Ollama models' `/api/show` answers and which endpoints
//! answered (architecture-review-2026-10-10.md AR-7). Made once by `run`
//! and handed down; it derefs to the HTTP client, so a step that only asks
//! takes it as one.

use super::*;
use std::collections::HashMap;
use std::sync::Mutex;

pub(super) struct AiServices {
    /// The AI client (`Clients::ai`): the AI token in every request.
    pub(super) http: reqwest::Client,
    /// Third parties and the OpenAI-compatible servers (`Clients::external`):
    /// no token.
    pub(super) external: reqwest::Client,
    /// The Ollama models' `/api/show` answers of the last minute.
    pub(super) shows: crate::common::ollama::ShowCache,
    /// The scheduler's probes, by endpoint (`scheduler::REACHABILITY_TTL`).
    pub(super) reachability: Mutex<HashMap<String, (Instant, bool)>>,
    /// Our backend, which pulls a missing Ollama model for us
    /// (`common::ollama::PullModel`).
    pub(super) puller: Option<BackendClient>,
}

impl AiServices {
    pub(super) fn new(clients: &crate::common::http::Clients) -> Self {
        Self {
            http: clients.ai.clone(),
            external: clients.external.clone(),
            shows: Default::default(),
            reachability: Mutex::default(),
            puller: None,
        }
    }

    /// Pulls go through `backend`.
    pub(super) fn pulling_through(mut self, backend: BackendClient) -> Self {
        self.puller = Some(backend);
        self
    }
}

impl std::ops::Deref for AiServices {
    type Target = reqwest::Client;

    fn deref(&self) -> &reqwest::Client {
        &self.http
    }
}
