//! `GET /config/ai-backends`: what the settings screen needs to draw the AI
//! besides the saved settings (chat-features-2026-10-22.md W1).
//!
//! Where each purpose goes now, what a purpose can be assigned, which
//! settings the environment pins, and AI-Router and what its token can use.
//! The endpoint table is AI-Router's (its admin screen edits it), not this
//! app's (ai-removed-from-rag-system-2026-11-01.md). Nothing is probed here
//! (ai-liveness-polling-2026-10-16.md).

use crate::api::ApiState;
use crate::common::ai_backends::{AiAssignments, Purpose};
use crate::common::settings::{Setting, SettingsLayer};
use crate::services::ai_router::AiRouterStatus;
use crate::services::chat_server::ChatServerStatus;
use crate::services::assignments::{self, AssignableModel};
use axum::{extract::State, Json};
use serde::Serialize;
use std::sync::Arc;

/// The answer of `GET /config/ai-backends`.
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct AiBackendsReport {
    /// Where each purpose goes now, the defaults applied: ids of `models`.
    pub purposes: Vec<PurposeRows>,
    /// What a purpose can be assigned: AI-Router's LLM rows and bundles, as the
    /// token may use them and as the router last said (ai-router-2026-11-01.md
    /// C5a). Empty until the router has answered, or when it cannot be reached
    /// (`router`): the screen shows what is saved.
    pub models: Vec<AssignableModel>,
    /// The settings the environment sets: what the screen saves for them is
    /// replaced by the environment's value at the next start.
    pub pinned: Vec<PinnedSetting>,
    /// AI-Router, and what its token can use: the AI the app offers is what
    /// this says (ai-router-2026-11-01.md C1).
    pub router: AiRouterStatus,
    /// The chat server, and what its token may do: the chat's turns run there,
    /// and without it there is no chat (ai-chat-turns-s3-2026-11-13.md).
    pub chat_server: ChatServerStatus,
}

/// The models a use goes to now (ids of the router's `models`, a row's or a
/// bundle's), and whether that is the admin's choice.
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct PurposeRows {
    pub purpose: Purpose,
    pub models: Vec<String>,
    /// The admin assigned it; otherwise the models are its default.
    pub assigned: bool,
}

/// A setting the environment sets, and the variable it comes from.
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct PinnedSetting {
    pub key: String,
    pub env: String,
}

/// GET /api/fs/config/ai-backends (admin only, by the route's layer).
pub async fn get_ai_backends(State(state): State<Arc<ApiState>>) -> Json<AiBackendsReport> {
    let settings = state.settings.current();
    let router_state = state.liveness.router();
    let mut router = router_state.status();
    router.embedding = router.configured.then(|| crate::services::index_router::status_line(&state));
    let assignable = router_state.capabilities().map(assignments::models).unwrap_or_default();
    let chat_server = state.liveness.chat_server().status();
    Json(report(&settings.ai_assignments, assignable, &state.settings.environment().explicit, router, chat_server))
}

fn report(saved: &AiAssignments, models: Vec<AssignableModel>, explicit: &SettingsLayer, router: AiRouterStatus, chat_server: ChatServerStatus) -> AiBackendsReport {
    AiBackendsReport {
        router,
        chat_server,
        purposes: Purpose::ALL
            .iter()
            .map(|purpose| PurposeRows {
                purpose: *purpose,
                models: assignments::effective(*purpose, saved, &models),
                assigned: saved.assigned(*purpose).is_some(),
            })
            .collect(),
        models,
        pinned: explicit
            .keys()
            .into_iter()
            .filter_map(Setting::named)
            .map(|setting| PinnedSetting { key: setting.key.to_string(), env: setting.env.to_string() })
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Each use says where it goes; the environment's settings are named with
    /// their variables.
    #[test]
    fn the_report_says_where_each_use_goes() {
        // The uses are assigned the router's models.
        let capabilities = {
            let mut value = crate::services::fake_router::llm_capabilities();
            value["rows"] = serde_json::json!([
                {"id": "gemma", "service": "ollama", "kind": "llm", "state": "up", "external": false, "model": "gemma4:e4b", "images": true},
                {"id": "qwen", "service": "ollama", "kind": "llm", "state": "up", "external": false, "model": "qwen3"},
            ]);
            value["bundles"] = serde_json::json!([{"name": "qwens", "label": "Qwens", "state": "up", "rows": 2, "up": 2, "external": false}]);
            serde_json::from_value::<ai_router_client::Capabilities>(value).unwrap()
        };
        let explicit = SettingsLayer { ai_assignments: Some(AiAssignments::default()), ..Default::default() };
        let assignments = AiAssignments { chat: Some("qwens".into()), ..Default::default() };
        let report = report(&assignments, assignments::models(&capabilities), &explicit, crate::services::ai_router::RouterState::unconfigured("").status(), crate::services::chat_server::ChatServerState::default().status());

        let chat = report.purposes.iter().find(|row| row.purpose == Purpose::Chat).unwrap();
        assert_eq!((chat.models.clone(), chat.assigned), (vec!["qwens".to_string()], true), "a bundle of the router's");
        let caption = report.purposes.iter().find(|row| row.purpose == Purpose::Caption).unwrap();
        assert_eq!((caption.models.clone(), caption.assigned), (vec!["gemma".to_string()], false), "the default: the first row off the hosted APIs that can caption");
        assert_eq!(report.models.iter().map(|model| model.id.as_str()).collect::<Vec<_>>(), ["gemma", "qwen", "qwens"]);
        assert_eq!(report.pinned.len(), 1);
        assert_eq!((report.pinned[0].key.as_str(), report.pinned[0].env.as_str()), ("ai_assignments", "AI_ASSIGNMENTS"));
    }
}
