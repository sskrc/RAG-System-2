//! The external APIs the chat's models may be called through, next to
//! AI-Router: the setting `ai_chat_connections` (a JSON array, secret: it
//! holds the keys). The chat calls such an API itself, through `llm-wire`'s
//! client; its models are the ones this lists, and every user may use them.
//!
//! ```json
//! [{"name": "cloud", "kind": "openai", "url": "https://api.example.com/v1",
//!   "api_key": "sk-...", "confirm_reads": false,
//!   "models": [{"id": "gpt", "model": "gpt-x", "images": true}]}]
//! ```

use crate::settings::{Invalid, SettingError};
use ai_contract::thinking::{ThinkingLevel, ThinkingSupport};
use serde::Deserialize;

/// The name AI-Router's own connection goes by; no external API takes it.
pub const ROUTER_NAME: &str = "router";

/// The longest name of a connection or of a model of one.
const MAX_NAME_CHARS: usize = 64;

/// What an external API speaks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectionKind {
    /// An OpenAI-compatible API.
    Openai,
    /// Anthropic's Messages API.
    Anthropic,
}

/// One external API.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConnectionConfig {
    /// What a model's key is written with (`<name>/<model id>`).
    pub name: String,
    pub kind: ConnectionKind,
    /// The base URL (an OpenAI-compatible one with its `/v1`).
    pub url: String,
    /// The key; none for an API that asks for none.
    #[serde(default)]
    pub api_key: Option<String>,
    /// Whether what a read returns waits for the user's click before the model
    /// reads it. Not given: no (the operator chose to send there).
    #[serde(default)]
    pub confirm_reads: bool,
    pub models: Vec<ModelConfig>,
}

/// A model of an external API.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelConfig {
    /// What a turn's `model` names it by.
    pub id: String,
    /// The API's name of it.
    pub model: String,
    #[serde(default)]
    pub label: Option<String>,
    /// What the API's server does not say of it.
    #[serde(default)]
    pub context_length: Option<u64>,
    #[serde(default)]
    pub images: Option<bool>,
    #[serde(default)]
    pub thinking: Option<ThinkingSupport>,
    #[serde(default)]
    pub thinking_level: Option<ThinkingLevel>,
    #[serde(default)]
    pub thinking_levels: Vec<ThinkingLevel>,
}

/// A name a model's key can be written with: letters, digits, `-`, `_`, `.`.
fn plain_name(name: &str) -> bool {
    !name.is_empty() && name.chars().count() <= MAX_NAME_CHARS && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

fn is_web_url(url: &str) -> bool {
    url::Url::parse(url).is_ok_and(|url| matches!(url.scheme(), "http" | "https") && url.host().is_some())
}

/// The connections the text says; what is wrong with it as the rows of the
/// setting's errors. Blank is none.
pub fn parse(text: &str) -> Result<Vec<ConnectionConfig>, Vec<SettingError>> {
    let key = "ai_chat_connections";
    let bad = |field: String| vec![SettingError::new(field, Invalid::Malformed)];
    if text.trim().is_empty() {
        return Ok(Vec::new());
    }
    let mut connections: Vec<ConnectionConfig> = serde_json::from_str(text).map_err(|_| bad(key.to_string()))?;
    let mut names = std::collections::HashSet::new();
    for (index, connection) in connections.iter_mut().enumerate() {
        let at = format!("{key}.{index}");
        connection.url = connection.url.trim().trim_end_matches('/').to_string();
        connection.api_key = connection.api_key.take().map(|key| key.trim().to_string()).filter(|key| !key.is_empty());
        if !plain_name(&connection.name) || connection.name == ROUTER_NAME || !names.insert(connection.name.clone()) {
            return Err(bad(format!("{at}.name")));
        }
        if !is_web_url(&connection.url) {
            return Err(bad(format!("{at}.url")));
        }
        if connection.api_key.as_ref().is_some_and(|key| key.len() > 4096 || !key.bytes().all(|byte| byte.is_ascii_graphic())) {
            return Err(bad(format!("{at}.api_key")));
        }
        if connection.models.is_empty() {
            return Err(bad(format!("{at}.models")));
        }
        let mut ids = std::collections::HashSet::new();
        for (m, model) in connection.models.iter().enumerate() {
            if !plain_name(&model.id) || !ids.insert(model.id.clone()) || model.model.trim().is_empty() {
                return Err(bad(format!("{at}.models.{m}")));
            }
        }
    }
    Ok(connections)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_connection_is_read_and_checked() {
        let text = r#"[{"name":"cloud","kind":"openai","url":"https://api.example.com/v1/","api_key":" sk-1 ","models":[{"id":"gpt","model":"gpt-x","images":true}]}]"#;
        let connections = parse(text).unwrap();
        assert_eq!((connections[0].url.as_str(), connections[0].api_key.as_deref(), connections[0].confirm_reads), ("https://api.example.com/v1", Some("sk-1"), false));
        assert!(parse("").unwrap().is_empty());
        for bad in [
            r#"[{"name":"router","kind":"openai","url":"https://x/v1","models":[{"id":"m","model":"m"}]}]"#,
            r#"[{"name":"a b","kind":"openai","url":"https://x/v1","models":[{"id":"m","model":"m"}]}]"#,
            r#"[{"name":"a","kind":"openai","url":"ftp://x","models":[{"id":"m","model":"m"}]}]"#,
            r#"[{"name":"a","kind":"openai","url":"https://x","models":[]}]"#,
            r#"[{"name":"a","kind":"openai","url":"https://x","models":[{"id":"m","model":"m"},{"id":"m","model":"n"}]}]"#,
            r#"[{"name":"a","kind":"ai_router","url":"https://x","models":[{"id":"m","model":"m"}]}]"#,
            "{}",
        ] {
            assert!(parse(bad).is_err(), "{bad}");
        }
    }
}
