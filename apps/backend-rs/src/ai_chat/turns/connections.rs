//! Where a turn's model is called: AI-Router, through the one token of the
//! settings, and the external APIs the settings name (`ai_chat_connections`),
//! which the engine calls itself through `llm-wire`'s client. Every user may
//! use all of them. A model's row key is written `<connection>/<model>`
//! (`router/<model>` for AI-Router's).

use ai_harness::ModelRow;
use llm_wire::llm::{LlmProvider, LlmRow};
use crate::common::chat_connections::{ConnectionConfig, ConnectionKind, ModelConfig};

/// An external API's key. Its `Debug` says nothing.
#[derive(Clone, PartialEq, Eq)]
pub struct ApiKey(String);

impl ApiKey {
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for ApiKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ApiKey(..)")
    }
}

/// What a connection reaches.
#[derive(Debug, Clone)]
pub enum Reach {
    /// AI-Router (`ai_router_url`), with the token of the settings.
    Router,
    /// An external API, called by the engine itself.
    Direct { provider: LlmProvider, url: String, api_key: Option<ApiKey>, models: Vec<ModelConfig> },
}

/// One connection.
#[derive(Debug, Clone)]
pub struct Connection {
    pub name: String,
    /// Whether what a read returns waits for the user's click (SR-25).
    pub confirm_reads: bool,
    pub reach: Reach,
}

impl Connection {
    /// The models of an external API's connection, as a turn's rows. None for
    /// AI-Router, whose rows are asked of it.
    pub fn direct_rows(&self) -> Vec<ModelRow> {
        let Reach::Direct { provider, url, api_key, models } = &self.reach else {
            return Vec::new();
        };
        models
            .iter()
            .map(|model| {
                let wire = LlmRow {
                    // The row's key (`ModelRow::direct` writes it).
                    id: String::new(),
                    provider: *provider,
                    url: url.clone(),
                    api_key: api_key.as_ref().map(|key| key.expose().to_string()),
                    model: model.model.clone(),
                    temperature: None,
                    context_length: model.context_length,
                    images: model.images,
                    thinking: model.thinking,
                    thinking_level: model.thinking_level,
                    thinking_levels: ai_contract::thinking::offered_levels(model.thinking_levels.clone()),
                    thinking_wire: None,
                };
                // What it is sent leaves the operator's network (`direct` says so). Shown
                // by the operator's label, else the name a turn gives it: never the API's
                // name of the model.
                let mut row = ModelRow::direct(&self.name, &model.id, wire, self.confirm_reads);
                row.label = model.label.clone().unwrap_or_else(|| model.id.clone());
                row
            })
            .collect()
    }
}

/// The connections of the engine: AI-Router's first, then the settings'.
#[derive(Debug, Clone)]
pub struct Connections(Vec<Connection>);

impl Default for Connections {
    fn default() -> Self {
        Self::from_config(&[])
    }
}

impl Connections {
    /// AI-Router's connection and the external APIs of `configs` (checked by
    /// `chat_connections::parse`).
    pub fn from_config(configs: &[ConnectionConfig]) -> Self {
        let mut all = vec![Connection { name: super::caller::ROUTER_CONNECTION.to_string(), confirm_reads: true, reach: Reach::Router }];
        for config in configs {
            all.push(Connection {
                name: config.name.clone(),
                confirm_reads: config.confirm_reads,
                reach: Reach::Direct {
                    provider: if config.kind == ConnectionKind::Openai { LlmProvider::OpenAi } else { LlmProvider::Anthropic },
                    url: config.url.clone(),
                    api_key: config.api_key.clone().map(ApiKey),
                    models: config.models.clone(),
                },
            });
        }
        Self(all)
    }

    pub fn get(&self, name: &str) -> Option<&Connection> {
        self.0.iter().find(|connection| connection.name == name)
    }

    pub fn iter(&self) -> impl Iterator<Item = &Connection> {
        self.0.iter()
    }

    pub fn names(&self) -> impl Iterator<Item = &str> {
        self.0.iter().map(|connection| connection.name.as_str())
    }
}

/// What a round last heard an external API say.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExternalState {
    Up,
    Down,
    /// It refused the key.
    Refused,
}

/// An external API as the round last found it, and what its server said of each
/// model (by the model's name for a turn).
#[derive(Debug, Clone)]
pub struct External {
    pub state: ExternalState,
    pub at_ms: i64,
    pub abilities: std::collections::HashMap<String, llm_wire::llm::Abilities>,
}

/// What one question of the round waits, well inside a round.
const ASK_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);
/// What one API is given in a round, the abilities of its models included.
const EXTERNAL_DEADLINE: std::time::Duration = std::time::Duration::from_secs(8);

impl super::Turns {
    /// What the round last heard of the external API `name`.
    pub fn external(&self, name: &str) -> Option<External> {
        self.external.read().get(name).cloned()
    }

    /// One round of the external APIs, each at once within [`EXTERNAL_DEADLINE`].
    pub async fn round_externals(&self) {
        let names: Vec<String> = self.connections.iter().filter(|connection| matches!(connection.reach, Reach::Direct { .. })).map(|connection| connection.name.clone()).collect();
        if names.is_empty() {
            return;
        }
        let heard = futures::future::join_all(names.into_iter().map(|name| async move {
            let heard = self.probe(&name).await;
            (name, heard)
        }))
        .await;
        *self.external.write() = heard.into_iter().filter_map(|(name, heard)| heard.map(|heard| (name, heard))).collect();
    }

    async fn probe(&self, name: &str) -> Option<External> {
        use llm_wire::llm::{LlmClient, LlmServer, ServerState};
        let connection = self.connections.get(name)?;
        let Reach::Direct { provider, url, api_key, .. } = &connection.reach else { return None };
        let started = tokio::time::Instant::now();
        let http = ai_harness::llm_http(&self.clients);
        let server = LlmServer::new(*provider, url, api_key.as_ref().map(|key| key.expose().to_string()), &http);
        let state = match server.probe(ASK_TIMEOUT).await.state {
            ServerState::Up { .. } => ExternalState::Up,
            ServerState::Refused { status, .. } if status.as_u16() == 401 || status.as_u16() == 403 => ExternalState::Refused,
            // What the server said (it may name the address) is not kept.
            ServerState::Refused { .. } | ServerState::Down(_) => ExternalState::Down,
        };
        let mut abilities = std::collections::HashMap::new();
        if state == ExternalState::Up {
            let until = started + EXTERNAL_DEADLINE;
            let asked = futures::future::join_all(connection.direct_rows().into_iter().map(|row| {
                let client = LlmClient::new(&row.wire, &http);
                async move { (row.name.clone(), tokio::time::timeout_at(until, self.models.abilities(&client)).await) }
            }))
            .await;
            abilities.extend(asked.into_iter().filter_map(|(name, found)| found.ok().and_then(Result::ok).map(|found| (name, found))));
        }
        Some(External { state, at_ms: super::util::now_ms(), abilities })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn configs() -> Vec<ConnectionConfig> {
        crate::common::chat_connections::parse(
            r#"[{"name":"cloud","kind":"openai","url":"https://api.example.com/v1","api_key":"sk-test-key",
                 "models":[{"id":"gpt","model":"gpt-x","images":true,"thinking_levels":["high","low"]}]}]"#,
        )
        .unwrap()
    }

    /// An external API's models are rows of their own connection, on a hosted
    /// API, with the key kept out of every `Debug`; AI-Router's connection has
    /// no rows of the settings'.
    #[test]
    fn an_external_apis_models_are_its_rows() {
        let connections = Connections::from_config(&configs());
        assert_eq!(connections.names().collect::<Vec<_>>(), ["router", "cloud"]);
        assert!(connections.get("router").unwrap().direct_rows().is_empty());
        let rows = connections.get("cloud").unwrap().direct_rows();
        let row = &rows[0];
        assert_eq!((row.id.as_str(), row.name.as_str(), row.connection.as_str(), row.wire.model.as_str(), row.wire.id.as_str()), ("cloud/gpt", "gpt", "cloud", "gpt-x", "cloud/gpt"));
        assert_eq!(row.label, "gpt", "no label: its name, never the API's name of the model");
        assert_eq!((row.wire.provider, row.wire.api_key.as_deref(), row.external, row.confirm_reads, row.on_router()), (LlmProvider::OpenAi, Some("sk-test-key"), true, false, false));
        assert_eq!(row.wire.thinking_levels, [ai_contract::thinking::ThinkingLevel::Low, ai_contract::thinking::ThinkingLevel::High]);
        assert!(!format!("{connections:?}").contains("sk-test-key") && !format!("{row:?}").contains("sk-test-key"));
    }
}
