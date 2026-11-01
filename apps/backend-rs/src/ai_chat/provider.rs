//! The model menu of the chat: what the screen offers to switch to, and how
//! reachable each row is (`/ai/status`). The rows a turn runs on, and the calls
//! to them, are `llm_calls.rs`.

use super::*;
use crate::common::config::LlmModel;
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
    pub provider: &'static str,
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

/// The rows the chat's model menu offers: those whose server was not found
/// down by the last liveness round (one not asked yet is offered), then the
/// bundles that still have a member that is. A row that does not answer is
/// not shown, as a feature whose engine does not answer is not
/// (ai-feature-availability-2026-10-27.md); it comes back with its server.
///
/// A bundle offers what every one of its available members does
/// (`llm_bundles::Capabilities::least`): a member that is down cannot take a
/// turn, so it does not hold the others back.
pub fn chat_model_rows(
    settings: &crate::common::settings::Settings,
    models: &[LlmModel],
    with_urls: bool,
    liveness: &crate::services::liveness::Liveness,
    catalog: &crate::common::llm::ModelCatalog<crate::common::ollama::Pulls>,
) -> Vec<ChatModelRow> {
    use crate::common::llm_bundles::Capabilities;
    use crate::services::liveness::Reach;
    let default_id = settings
        .chat_default_bundle()
        .map(|bundle| bundle.id.clone())
        .or_else(|| crate::common::config::default_chat_model(models).map(|row| row.id.clone()));
    let facts = |row: &LlmModel| {
        let thinking_levels = liveness.models.choosable_levels(row, catalog.refuses_thinking(&row.id), &catalog.refused_levels(&row.id));
        (thinking_levels, liveness.models.thinking(row, catalog.refuses_thinking(&row.id)), liveness.models.images(row))
    };
    let mut entries: Vec<ChatModelRow> = models
        .iter()
        .filter(|row| liveness.answers(row.provider.as_str(), &row.url))
        .map(|row| {
            let (thinking_levels, thinking, images) = facts(row);
            ChatModelRow {
                id: row.id.clone(),
                label: row.label.clone(),
                provider: row.provider.as_str(),
                model: row.model.clone(),
                group: row.group.clone(),
                kind: ChatModelKind::Row,
                members: Vec::new(),
                caption: row.caption,
                chat_default: default_id.as_deref() == Some(row.id.as_str()),
                reachable: (liveness.reach_of(row.provider.as_str(), &row.url) == Reach::Up).then_some(true),
                thinking,
                thinking_level: row.thinking_level.filter(|level| thinking_levels.contains(level)),
                thinking_levels,
                images,
                context_length: row.context_length,
                url: with_urls.then(|| row.url.clone()),
            }
        })
        .collect();
    for bundle in &settings.ai_model_bundles {
        let members: Vec<&LlmModel> = bundle.rows(models).into_iter().filter(|row| liveness.answers(row.provider.as_str(), &row.url)).collect();
        let Some(first) = members.first() else { continue };
        let least = Capabilities::least(members.iter().map(|row| {
            let (thinking_levels, thinking, images) = facts(row);
            Capabilities { images, thinking, thinking_levels, context_length: row.context_length }
        }))
        .expect("a bundle with a member has capabilities");
        entries.push(ChatModelRow {
            id: bundle.id.clone(),
            label: bundle.display_label().to_string(),
            provider: "bundle",
            model: first.model.clone(),
            group: String::new(),
            kind: ChatModelKind::Bundle,
            members: bundle.members.clone(),
            caption: false,
            chat_default: default_id.as_deref() == Some(bundle.id.as_str()),
            reachable: members.iter().any(|row| liveness.reach_of(row.provider.as_str(), &row.url) == Reach::Up).then_some(true),
            thinking: least.thinking,
            // The depth the row offers in common: a member's own default
            // is not the bundle's, so none is checked.
            thinking_level: None,
            thinking_levels: least.thinking_levels,
            images: least.images,
            context_length: least.context_length,
            url: None,
        });
    }
    entries
}
