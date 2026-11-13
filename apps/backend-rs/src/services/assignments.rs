//! 用途の割り当て: which model of AI-Router each use asks (ai-router-2026-11-01.md
//! C5a, assignments-on-router-models-2026-11-01.md).
//!
//! The setting `ai_assignments` holds the `id` of a model as AI-Router lists it
//! (`GET /v1/models`, which is the LLM rows and the bundles of `capabilities`):
//! a row's id or a bundle's name. A request names it in `model` as it is, and
//! the router resolves it, a bundle to one of its rows by its own `row_choice`.
//! The app's own endpoint table does not come into it.
//!
//! One place decides what a use goes to, from what is saved and what the router
//! has: the settings screen's report, the chat's default, the captions of the
//! index and the translation of subtitles all ask here. A saved id the router
//! does not have (an old value, a row since taken out of the router) is passed
//! over, as an id that names no row always was: the use goes back to its
//! default. Nothing is written for it.
//!
//! The defaults are the chat's (an answering bundle, else the first answering
//! row), and for the captions and the subtitles the chat's model when it is a
//! row on this side of the network, else the first such row that answers. A
//! hosted API is passed over: the index sends every image and video frame, which
//! an API bills, and a transcript is not sent out unasked
//! (open-research-priority-fixes-2026-10-26.md). A bundle's rows are not said by
//! `capabilities`, so a bundle is only ever an explicit choice for them.

use crate::common::ai_backends::{AiAssignments, Purpose};
use ai_router_client::{Availability, Capabilities, Reach, ServiceKind};
use serde::Serialize;

/// What a listed model is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum ModelKind {
    /// A row of the router's table.
    Row,
    /// Rows the router's administrator declared to be one model.
    Bundle,
}

/// One model a use can be assigned: a row or a bundle of AI-Router, as the
/// token may see it.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
// Every `Option` here is left out when it is none.
#[cfg_attr(test, ts(optional_fields))]
pub struct AssignableModel {
    /// What a request names: the row's id or the bundle's name.
    pub id: String,
    pub label: String,
    pub kind: ModelKind,
    /// Whether it answers now. `unavailable` is never listed.
    #[cfg_attr(test, ts(type = "'up' | 'down' | 'unknown' | 'unavailable'"))]
    pub state: Availability,
    /// A row on a hosted API: what is sent to it leaves the network and is
    /// billed. Not said of a bundle.
    pub external: bool,
    /// A row's model.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Whether it takes images, as far as the router says.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub images: Option<bool>,
    /// A bundle's rows the token may use, and how many of them answer.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rows: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub up: Option<usize>,
    /// The uses it can serve: the captions need a model that is not said not to
    /// read images.
    pub purposes: Vec<Purpose>,
}

impl AssignableModel {
    /// Whether work may be given to it: it answers, or has not been asked yet.
    pub fn answers(&self) -> bool {
        self.state.answers()
    }

    fn serves(&self, purpose: Purpose) -> bool {
        self.purposes.contains(&purpose)
    }
}

fn purposes_of(images: Option<bool>) -> Vec<Purpose> {
    Purpose::ALL.into_iter().filter(|purpose| *purpose != Purpose::Caption || images != Some(false)).collect()
}

/// The models the token may use: the router's LLM rows, then its bundles, as it
/// listed them. A row found down is in the list (a saved choice that is down is
/// still shown), a bundle the token may use no row of is not.
pub fn models(capabilities: &Capabilities) -> Vec<AssignableModel> {
    let rows = capabilities.rows_of(ServiceKind::Llm).map(|row| AssignableModel {
        id: row.id.clone(),
        label: row.label.clone().or_else(|| row.model.clone()).unwrap_or_else(|| row.id.clone()),
        kind: ModelKind::Row,
        state: match row.state {
            Reach::Up => Availability::Up,
            Reach::Down => Availability::Down,
            Reach::Unknown => Availability::Unknown,
        },
        external: row.external,
        model: row.model.clone(),
        images: row.images,
        rows: None,
        up: None,
        purposes: purposes_of(row.images),
    });
    let bundles = capabilities.bundles.iter().filter(|bundle| bundle.state != Availability::Unavailable).map(|bundle| AssignableModel {
        id: bundle.name.clone(),
        label: bundle.label.clone(),
        kind: ModelKind::Bundle,
        state: bundle.state,
        // One of its rows is on a hosted API, as the router says.
        external: bundle.external,
        model: None,
        images: bundle.images,
        rows: Some(bundle.rows),
        up: Some(bundle.up),
        purposes: purposes_of(bundle.images),
    });
    rows.chain(bundles).collect()
}

fn find<'a>(models: &'a [AssignableModel], id: &str) -> Option<&'a AssignableModel> {
    models.iter().find(|model| model.id == id)
}

/// What the chat opens on, and what a turn without a choice asks: the model the
/// settings name, when the router has it and it answers; else the first bundle
/// that answers, else the first row that does.
pub fn chat_default(assignments: &AiAssignments, models: &[AssignableModel]) -> Option<String> {
    let named = assignments.chat.as_deref().and_then(|id| find(models, id)).filter(|model| model.answers());
    named
        .or_else(|| models.iter().find(|model| model.kind == ModelKind::Bundle && model.answers()))
        .or_else(|| models.iter().find(|model| model.kind == ModelKind::Row && model.answers()))
        .map(|model| model.id.clone())
}

/// The chat's model as the settings screen shows it: the one the settings name
/// while the router has it, answering or not, else what a turn would ask.
fn chat_shown(assignments: &AiAssignments, models: &[AssignableModel]) -> Option<String> {
    assignments.chat.as_deref().and_then(|id| find(models, id)).map(|model| model.id.clone()).or_else(|| chat_default(assignments, models))
}

/// What the captions and the subtitles go to when nothing is assigned.
fn default_for(purpose: Purpose, assignments: &AiAssignments, models: &[AssignableModel]) -> Vec<String> {
    let usable = |model: &&AssignableModel| model.kind == ModelKind::Row && !model.external && model.serves(purpose);
    let chat = chat_shown(assignments, models).and_then(|id| models.iter().find(|model| model.id == id));
    chat.filter(usable)
        .or_else(|| models.iter().filter(usable).find(|model| model.answers()))
        .map(|model| vec![model.id.clone()])
        .unwrap_or_default()
}

/// The models `purpose` goes to, in the order they are tried, the saved choice
/// applied to what the router has. Down models are in it: whether one answers is
/// asked when work is given out ([`first_answering`]), so what the screen shows
/// does not move with a round of the router's liveness.
///
/// The chat's is one model (the one the settings name, else what a turn would
/// ask). A saved list for the captions or the subtitles keeps the ids the router
/// has that can serve the use, in the saved order; none left is the default. The
/// captions' empty list is "no captions" (only they can be turned off).
pub fn effective(purpose: Purpose, assignments: &AiAssignments, models: &[AssignableModel]) -> Vec<String> {
    if purpose == Purpose::Chat {
        return chat_shown(assignments, models).into_iter().collect();
    }
    if let Some(saved) = assignments.assigned(purpose) {
        if saved.is_empty() && purpose == Purpose::Caption {
            return Vec::new();
        }
        let kept: Vec<String> = saved.into_iter().filter(|id| find(models, id).is_some_and(|model| model.serves(purpose))).collect();
        if !kept.is_empty() {
            return kept;
        }
    }
    default_for(purpose, assignments, models)
}

/// The first of `ids` that answers. One of several assigned models is asked at a
/// time; sharing a use over machines is a bundle's work, in the router.
pub fn first_answering(ids: &[String], models: &[AssignableModel]) -> Option<String> {
    ids.iter().find(|id| find(models, id).is_some_and(AssignableModel::answers)).cloned()
}

/// The models of `purpose` for the code that gives out work: [`effective`] from
/// what the router last said; none while it has said nothing.
pub fn for_work(purpose: Purpose, assignments: &AiAssignments, capabilities: Option<&Capabilities>) -> Vec<String> {
    capabilities.map(|capabilities| effective(purpose, assignments, &models(capabilities))).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn router(rows: serde_json::Value, bundles: serde_json::Value) -> Capabilities {
        let mut value = crate::services::fake_router::llm_capabilities();
        value["rows"] = rows;
        value["bundles"] = bundles;
        serde_json::from_value(value).unwrap()
    }

    fn row(id: &str, state: &str, external: bool, images: Option<bool>) -> serde_json::Value {
        let mut row = json!({"id": id, "service": "ollama", "kind": "llm", "state": state, "external": external, "model": format!("{id}-model")});
        if let Some(images) = images {
            row["images"] = json!(images);
        }
        row
    }

    fn bundle(name: &str, state: &str) -> serde_json::Value {
        // "hosted": a bundle with a row on a hosted API.
        json!({"name": name, "label": name, "state": state, "rows": 2, "up": 1, "external": name == "hosted"})
    }

    fn ids(purpose: Purpose, assignments: &AiAssignments, capabilities: &Capabilities) -> Vec<String> {
        effective(purpose, assignments, &models(capabilities))
    }

    /// The router's rows and bundles are what can be chosen, a row found down
    /// among them, and each says what it can serve.
    #[test]
    fn the_models_are_the_routers_rows_then_its_bundles() {
        let capabilities = router(json!([row("a", "up", false, Some(true)), row("b", "down", true, Some(false))]), json!([bundle("pair", "up"), bundle("gone", "unavailable"), bundle("hosted", "up")]));
        let listed = models(&capabilities);
        assert_eq!(listed.iter().map(|model| (model.id.as_str(), model.kind)).collect::<Vec<_>>(), [("a", ModelKind::Row), ("b", ModelKind::Row), ("pair", ModelKind::Bundle), ("hosted", ModelKind::Bundle)]);
        assert_eq!((listed[2].external, listed[3].external), (false, true), "a bundle says whether one of its rows is on a hosted API");
        assert_eq!(listed[1].state, Availability::Down);
        assert!(listed[1].external);
        assert_eq!(listed[1].purposes, [Purpose::Chat, Purpose::SubtitleTranslation], "a model said not to read images does not caption");
        assert_eq!((listed[2].rows, listed[2].up), (Some(2), Some(1)));
    }

    /// An id the settings name is the chat's while the router has it and it
    /// answers; otherwise the first bundle that answers, else the first row.
    #[test]
    fn the_chat_asks_the_named_model_else_a_bundle_else_a_row() {
        let capabilities = router(json!([row("a", "up", false, None), row("b", "up", false, None), row("c", "down", false, None)]), json!([bundle("pair", "up")]));
        let named = |id: &str| AiAssignments { chat: Some(id.to_string()), ..Default::default() };
        assert_eq!(chat_default(&named("b"), &models(&capabilities)).as_deref(), Some("b"), "a row");
        assert_eq!(chat_default(&named("pair"), &models(&capabilities)).as_deref(), Some("pair"), "a bundle, by its name");
        assert_eq!(chat_default(&AiAssignments::default(), &models(&capabilities)).as_deref(), Some("pair"), "nothing named: a bundle first");
        assert_eq!(chat_default(&named("c"), &models(&capabilities)).as_deref(), Some("pair"), "the one named is down");
        assert_eq!(chat_default(&named("old-row"), &models(&capabilities)).as_deref(), Some("pair"), "an old id the router has not: the default");
        let rows_only = router(json!([row("a", "down", false, None), row("b", "unknown", false, None)]), json!([]));
        assert_eq!(chat_default(&AiAssignments::default(), &models(&rows_only)).as_deref(), Some("b"));
        assert_eq!(chat_default(&AiAssignments::default(), &models(&router(json!([row("a", "down", false, None)]), json!([])))), None);
        // The screen shows the one named even while it is down.
        assert_eq!(ids(Purpose::Chat, &named("c"), &capabilities), ["c"]);
    }

    /// Several are kept in the saved order; an id the router has not, or a model
    /// that cannot caption, is passed over; none left is the default; an empty
    /// list of the captions is none.
    #[test]
    fn the_captions_and_the_subtitles_keep_what_is_saved_and_pass_over_the_rest() {
        let capabilities = router(json!([row("a", "up", false, Some(true)), row("b", "up", false, Some(false)), row("c", "up", false, None)]), json!([bundle("pair", "up")]));
        let caption = |ids: &[&str]| AiAssignments { caption: Some(ids.iter().map(|id| id.to_string()).collect()), ..Default::default() };
        assert_eq!(ids(Purpose::Caption, &caption(&["c", "gone", "b", "a", "pair"]), &capabilities), ["c", "a", "pair"]);
        assert_eq!(ids(Purpose::Caption, &caption(&["gone"]), &capabilities), ["a"], "an old id: the default, the chat's row");
        assert!(ids(Purpose::Caption, &caption(&[]), &capabilities).is_empty(), "turned off");
        let translating = AiAssignments { subtitle_translation: Some(vec!["b".into(), "pair".into()]), ..Default::default() };
        assert_eq!(ids(Purpose::SubtitleTranslation, &translating, &capabilities), ["b", "pair"], "a model that does not read images translates");
        let empty = AiAssignments { subtitle_translation: Some(Vec::new()), ..Default::default() };
        assert_eq!(ids(Purpose::SubtitleTranslation, &empty, &capabilities), ["a"], "an empty list of the subtitles is unset");
    }

    /// The defaults of the captions and the subtitles: the chat's model when it
    /// is a row that is not on a hosted API (and, for the captions, can read
    /// images), else the first such row that answers; never a bundle.
    #[test]
    fn the_defaults_are_a_row_off_the_hosted_apis() {
        let capabilities = router(json!([row("api", "up", true, Some(true)), row("down", "down", false, None), row("blind", "up", false, Some(false)), row("local", "up", false, Some(true))]), json!([bundle("pair", "up")]));
        let named = |id: &str| AiAssignments { chat: Some(id.to_string()), ..Default::default() };
        assert_eq!(ids(Purpose::Caption, &named("local"), &capabilities), ["local"], "the chat's row");
        assert_eq!(ids(Purpose::Caption, &named("api"), &capabilities), ["local"], "the chat's row is a hosted API: another, which answers");
        assert_eq!(ids(Purpose::Caption, &named("blind"), &capabilities), ["local"], "the chat's row cannot caption");
        assert_eq!(ids(Purpose::SubtitleTranslation, &named("blind"), &capabilities), ["blind"], "but it translates");
        assert_eq!(ids(Purpose::Caption, &named("pair"), &capabilities), ["local"], "a bundle is not a default for them");
        let only_api = router(json!([row("api", "up", true, None)]), json!([]));
        assert!(ids(Purpose::Caption, &AiAssignments::default(), &only_api).is_empty());
        assert!(ids(Purpose::SubtitleTranslation, &AiAssignments::default(), &only_api).is_empty());
        let assigned_api = AiAssignments { caption: Some(vec!["api".into()]), ..Default::default() };
        assert_eq!(ids(Purpose::Caption, &assigned_api, &only_api), ["api"], "only an explicit choice sends them to a hosted API");
    }

    /// Work goes to the first of the assigned that answers; none is known while
    /// the router has said nothing.
    #[test]
    fn work_goes_to_the_first_that_answers() {
        let capabilities = router(json!([row("a", "down", false, None), row("b", "up", false, None)]), json!([]));
        let listed = models(&capabilities);
        assert_eq!(first_answering(&["a".to_string(), "b".to_string()], &listed).as_deref(), Some("b"));
        assert_eq!(first_answering(&["a".to_string()], &listed), None);
        assert!(for_work(Purpose::SubtitleTranslation, &AiAssignments::default(), None).is_empty());
        assert_eq!(for_work(Purpose::SubtitleTranslation, &AiAssignments::default(), Some(&capabilities)), ["b"]);
    }
}
