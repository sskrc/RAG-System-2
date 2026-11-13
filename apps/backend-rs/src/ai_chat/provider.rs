//! The model menu of the chat: what the screen offers to switch to, and how
//! reachable each row is (`/ai/status`). The models are the chat server's: the
//! rows its capabilities list for the app's token (`services::chat_server`), each
//! named by what a turn's `model` writes.

use crate::common::ai_backends::AiAssignments;
use ai_host_contract::capabilities::{Capabilities, RowInfo, RowKind, RowState};

pub use ai_host_contract::chat_api::{ChatModelKind, ChatModelRow};

/// The rows a turn can name, in the server's order. A name on two connections is
/// the first one's (a turn's `model` is looked for in that order), so it is
/// listed once.
fn rows(capabilities: &Capabilities) -> impl Iterator<Item = &RowInfo> {
    let mut seen = std::collections::HashSet::new();
    capabilities.rows.iter().filter(move |row| seen.insert(row.name.as_str()))
}

/// The rows and bundles the chat server offers the app's token: the model menu
/// of the chat. One found down is not shown, as a feature whose engine does not
/// answer is not; it comes back with its server. Where a row's server is, is not
/// said (the chat server does not say it either).
pub fn chat_model_rows(assignments: &AiAssignments, capabilities: Option<&Capabilities>) -> Vec<ChatModelRow> {
    let Some(capabilities) = capabilities else {
        return Vec::new();
    };
    let default_id = default_model(assignments, Some(capabilities));
    rows(capabilities)
        .filter(|row| row.state != RowState::Down)
        .map(|row| ChatModelRow {
            // What the screen sends back as the turn's `model`.
            id: row.name.clone(),
            label: row.label.clone(),
            provider: if row.kind == RowKind::Bundle { "bundle".to_string() } else { row.connection.clone() },
            model: if row.kind == RowKind::Bundle { String::new() } else { row.name.clone() },
            group: String::new(),
            kind: if row.kind == RowKind::Bundle { ChatModelKind::Bundle } else { ChatModelKind::Row },
            members: Vec::new(),
            chat_default: default_id.as_deref() == Some(row.name.as_str()),
            reachable: (row.state == RowState::Up).then_some(true),
            thinking: row.thinking,
            thinking_level: None,
            thinking_levels: row.thinking_levels.clone().unwrap_or_default(),
            images: row.images,
            context_length: row.context_length,
            url: None,
        })
        .collect()
}

/// Whether the chat server has the model `name` for the token (found down or not: a
/// turn that names a model that is down is told so by the server).
pub fn offers(capabilities: &Capabilities, name: &str) -> bool {
    capabilities.rows.iter().any(|row| row.name == name)
}

/// The model a turn without a choice is asked: the one the settings' assignment
/// names when the chat server has it and it answers, else the first bundle that
/// answers, else the first row that does.
pub fn default_model(assignments: &AiAssignments, capabilities: Option<&Capabilities>) -> Option<String> {
    let capabilities = capabilities?;
    let answers = |row: &&RowInfo| row.state != RowState::Down;
    let named = assignments.chat.as_deref().and_then(|name| rows(capabilities).find(|row| row.name == name)).filter(answers);
    named
        .or_else(|| rows(capabilities).filter(answers).find(|row| row.kind == RowKind::Bundle))
        .or_else(|| rows(capabilities).find(answers))
        .map(|row| row.name.clone())
}

/// Whether the row `row` of a turn (what `turn_started` says: a model's name, or
/// a row's id) is said to take images. A row that is not known takes none: the
/// model is then told a picture in words.
pub fn row_takes_images(capabilities: &Capabilities, row: &str) -> bool {
    capabilities.rows.iter().any(|listed| (listed.name == row || listed.id == row) && listed.images == Some(true))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn capabilities(rows: Value) -> Capabilities {
        let mut value = crate::services::chat_server::testing::capabilities();
        value["rows"] = rows;
        serde_json::from_value(value).unwrap()
    }

    fn row(connection: &str, name: &str, kind: &str, state: &str) -> Value {
        json!({"id": format!("{connection}/{name}"), "name": name, "connection": connection, "label": name.to_uppercase(), "kind": kind, "state": state, "external": connection != "router"})
    }

    /// The menu's id is what a turn's `model` names (the row's name, not its
    /// `connection/name`), a name on two connections is listed once, and a row
    /// found down is not listed.
    #[test]
    fn the_menu_is_the_models_a_turn_can_name() {
        let capabilities = capabilities(json!([
            row("router", "gemma", "row", "up"),
            row("router", "gone", "row", "down"),
            row("router", "team", "bundle", "unknown"),
            row("api", "gemma", "row", "up"),
            row("api", "sonnet", "row", "up"),
        ]));
        let menu = chat_model_rows(&AiAssignments::default(), Some(&capabilities));
        assert_eq!(menu.iter().map(|row| row.id.as_str()).collect::<Vec<_>>(), ["gemma", "team", "sonnet"]);
        assert_eq!(menu.iter().map(|row| row.provider.as_str()).collect::<Vec<_>>(), ["router", "bundle", "api"]);
        assert_eq!(menu.iter().map(|row| row.reachable).collect::<Vec<_>>(), [Some(true), None, Some(true)]);
        assert!(menu.iter().all(|row| row.url.is_none() && row.group.is_empty()));
        assert!(chat_model_rows(&AiAssignments::default(), None).is_empty(), "nothing before the server has said");
    }

    /// A turn without a choice asks the assigned model while it answers, else a
    /// bundle, else a row.
    #[test]
    fn the_default_is_the_assigned_model_then_a_bundle_then_a_row() {
        let all = capabilities(json!([row("router", "gemma", "row", "up"), row("router", "team", "bundle", "up"), row("api", "sonnet", "row", "up")]));
        let assigned = AiAssignments { chat: Some("sonnet".into()), ..Default::default() };
        assert_eq!(default_model(&assigned, Some(&all)).as_deref(), Some("sonnet"));
        assert_eq!(default_model(&AiAssignments::default(), Some(&all)).as_deref(), Some("team"));
        let stale = AiAssignments { chat: Some("old".into()), ..Default::default() };
        assert_eq!(default_model(&stale, Some(&all)).as_deref(), Some("team"), "a saved name the server does not have is passed over");
        let down = capabilities(json!([row("router", "gemma", "row", "up"), row("router", "team", "bundle", "down"), row("api", "sonnet", "row", "down")]));
        assert_eq!(default_model(&assigned, Some(&down)).as_deref(), Some("gemma"));
        assert_eq!(default_model(&assigned, None), None);
        let menu = chat_model_rows(&assigned, Some(&all));
        assert_eq!(menu.iter().filter(|row| row.chat_default).map(|row| row.id.as_str()).collect::<Vec<_>>(), ["sonnet"]);
    }

    #[test]
    fn a_row_takes_images_only_when_it_is_said_to() {
        let mut eyes = row("router", "eyes", "row", "up");
        eyes["images"] = json!(true);
        let capabilities = capabilities(json!([eyes, row("router", "unsaid", "row", "up")]));
        assert!(row_takes_images(&capabilities, "eyes") && row_takes_images(&capabilities, "router/eyes"));
        assert!(!row_takes_images(&capabilities, "unsaid") && !row_takes_images(&capabilities, "nobody"));
        assert!(offers(&capabilities, "unsaid") && !offers(&capabilities, "router/unsaid"));
    }
}
