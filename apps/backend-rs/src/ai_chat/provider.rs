//! The model menu of the chat: what the screen offers to switch to, and how
//! reachable each row is (`/ai/status`). The rows a turn runs on, and the calls
//! to them, are `llm_calls.rs`.

use super::*;
use crate::common::thinking::ThinkingLevel;

/// What a menu entry is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum ChatModelKind {
    /// A row of the endpoint table.
    Row,
    /// Rows the admin declared to be one model (`common::llm_bundles`).
    Bundle,
}

/// One LLM row, or one bundle of rows, as the chat's model menu (and the
/// dashboard) reads it from `/ai/status`.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ChatModelRow {
    pub id: String,
    pub label: String,
    /// A bundle's entry takes the kind's name, `bundle`, for its provider.
    pub provider: String,
    /// A bundle's: its first available member's model.
    pub model: String,
    /// A bundle's: empty (its members are on groups of their own).
    pub group: String,
    pub kind: ChatModelKind,
    /// A bundle's members, by row id, in the order they are tried; empty
    /// for a row.
    pub members: Vec<String>,
    /// Checked for the RAG index's captions.
    pub caption: bool,
    pub chat_default: bool,
    /// Whether the row's server answered the last round; null is not asked
    /// yet. A row whose server was found down is not listed at all
    /// (`chat_model_rows`).
    pub reachable: Option<bool>,
    /// How the model thinks (chat-features-2026-10-22.md T): the row's own
    /// setting, else what its server said. The chat offers "off" for a
    /// `toggle` row only; null is not asked yet.
    pub thinking: Option<crate::common::thinking::ThinkingSupport>,
    /// The depths the user may choose from on this row (the admin's list,
    /// where a depth is sent at all); empty = the user does not choose.
    pub thinking_levels: Vec<ThinkingLevel>,
    /// The row's own depth, when it is one of `thinking_levels`: the chat
    /// checks it until the user picks one. Null: the server's default, or
    /// not one of the choices.
    pub thinking_level: Option<ThinkingLevel>,
    /// Whether the model takes images (its server, else the row); null is
    /// not asked yet.
    pub images: Option<bool>,
    /// The window the admin wrote on the row, in tokens (the gauge's own
    /// answer is the server's, while the call runs); null where none is
    /// written. A bundle's: the shortest of its members', null when one of
    /// them has none.
    pub context_length: Option<u64>,
    /// Where the row's server is: an admin's only (SR-51).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub url: Option<String>,
}

/// The rows and bundles AI-Router offers the chat (`GET /v1/capabilities`,
/// which is what the token may use): the model menu of the chat. A row or a
/// bundle that is found down is not shown, as a feature whose engine does not
/// answer is not; it comes back with its server. The router says what each can
/// do (images, thinking, the window); where it is, is not said.
pub fn router_model_rows(settings: &crate::common::settings::Settings, capabilities: Option<&ai_router_client::Capabilities>) -> Vec<ChatModelRow> {
    use ai_router_client::{Availability, Reach, ServiceKind};
    let Some(capabilities) = capabilities else {
        return Vec::new();
    };
    let default_id = default_router_model(settings, Some(capabilities));
    let levels = |levels: &Option<Vec<ThinkingLevel>>| levels.clone().unwrap_or_default();
    let mut entries: Vec<ChatModelRow> = capabilities
        .rows_of(ServiceKind::Llm)
        .filter(|row| row.state != Reach::Down)
        .map(|row| ChatModelRow {
            id: row.id.clone(),
            label: row.label.clone().or_else(|| row.model.clone()).unwrap_or_else(|| row.id.clone()),
            provider: row.service.clone(),
            model: row.model.clone().unwrap_or_default(),
            group: String::new(),
            kind: ChatModelKind::Row,
            members: Vec::new(),
            caption: false,
            chat_default: default_id.as_deref() == Some(row.id.as_str()),
            reachable: (row.state == Reach::Up).then_some(true),
            thinking: row.thinking,
            thinking_level: None,
            thinking_levels: levels(&row.thinking_levels),
            images: row.images,
            context_length: row.context_length,
            url: None,
        })
        .collect();
    entries.extend(capabilities.bundles.iter().filter(|bundle| bundle.state.answers() && bundle.state != Availability::Unavailable).map(|bundle| ChatModelRow {
        id: bundle.name.clone(),
        label: bundle.label.clone(),
        provider: "bundle".to_string(),
        model: String::new(),
        group: String::new(),
        kind: ChatModelKind::Bundle,
        members: Vec::new(),
        caption: false,
        chat_default: default_id.as_deref() == Some(bundle.name.as_str()),
        reachable: (bundle.state == Availability::Up).then_some(true),
        thinking: bundle.thinking,
        thinking_level: None,
        thinking_levels: levels(&bundle.thinking_levels),
        images: bundle.images,
        context_length: bundle.context_length,
        url: None,
    }));
    entries
}

/// Whether the router has the row or the bundle `id` (found down or not).
pub fn router_offers(capabilities: &ai_router_client::Capabilities, id: &str) -> bool {
    use ai_router_client::{Reach, ServiceKind};
    capabilities.bundles.iter().any(|bundle| bundle.name == id) || capabilities.rows_of(ServiceKind::Llm).any(|row| row.id == id && row.state != Reach::Down)
}

/// The model a turn without a choice is asked: the settings' default (the
/// bundle the assignments name, else the default row) when the router has it,
/// else the first bundle, else the first row of the router's that answers.
pub fn default_router_model(settings: &crate::common::settings::Settings, capabilities: Option<&ai_router_client::Capabilities>) -> Option<String> {
    use ai_router_client::{Reach, ServiceKind};
    let capabilities = capabilities?;
    let has = |id: &str| capabilities.bundles.iter().any(|bundle| bundle.name == id && bundle.state.answers()) || capabilities.rows_of(ServiceKind::Llm).any(|row| row.id == id && row.state != Reach::Down);
    let wanted = settings.chat_default_bundle().map(|bundle| bundle.id.clone()).or_else(|| crate::common::config::default_chat_model(&settings.llm_models()).map(|row| row.id.clone()));
    if let Some(id) = wanted.filter(|id| has(id)) {
        return Some(id);
    }
    capabilities
        .bundles
        .iter()
        .find(|bundle| bundle.state.answers())
        .map(|bundle| bundle.name.clone())
        .or_else(|| capabilities.rows_of(ServiceKind::Llm).find(|row| row.state != Reach::Down).map(|row| row.id.clone()))
}
