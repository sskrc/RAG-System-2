//! The model menu of the chat: what the screen offers to switch to, and how
//! reachable each row is (`/ai/status`). The rows a turn runs on, and the calls
//! to them, are `llm_calls.rs`.

use crate::common::thinking::ThinkingLevel;

pub use ai_contract::chat_api::{ChatModelKind, ChatModelRow};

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

/// The model a turn without a choice is asked: the one the settings' assignment
/// names (an id of the router's `/v1/models`, a row or a bundle) when the router
/// has it and it answers, else the first bundle, else the first row of the
/// router's that answers (`services::assignments`).
pub fn default_router_model(settings: &crate::common::settings::Settings, capabilities: Option<&ai_router_client::Capabilities>) -> Option<String> {
    crate::services::assignments::chat_default(&settings.ai_assignments, &crate::services::assignments::models(capabilities?))
}
