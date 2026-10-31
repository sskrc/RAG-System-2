//! What each model row's server said of its model, asked by the liveness
//! round (chat-features-2026-10-22.md T, decision 4).
//!
//! `/ai/status` tells the chat whether a row's model thinks and takes
//! images. Asking the server inside that request is what the liveness round
//! replaced (ai-liveness-polling-2026-10-16.md): one row whose server does
//! not answer held up the menu. So the round asks, every
//! [`REFRESH_INTERVAL`] and at once after the settings are saved, each row
//! whose server it found up, and keeps the answer here; the request reads
//! it. The read never pulls a missing model (`LlmClient::facts_without_pull`).

use crate::common::config::LlmModel;
use crate::common::llm::{LlmClient, LlmHttp, ModelFacts};
use crate::common::thinking::ThinkingSupport;
use crate::services::context::AppContext;
use crate::services::liveness::Reach;
use parking_lot::RwLock;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

/// How often a row's server is asked again.
pub const REFRESH_INTERVAL: Duration = Duration::from_secs(10 * 60);
/// What one row's question waits: a slow server costs its own row's
/// answer, not the round.
const ASK_TIMEOUT: Duration = Duration::from_secs(10);

/// What a row's server said of its model.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ModelAnswer {
    pub facts: ModelFacts,
    asked_at: Instant,
}

/// The answers, by the row's server and model (an edited row is a new
/// question, whatever its id).
#[derive(Default)]
pub struct ModelAnswers {
    answers: RwLock<HashMap<String, ModelAnswer>>,
    /// The settings were saved: ask every row again, now.
    due: AtomicBool,
}

fn key(row: &LlmModel) -> String {
    format!("{}|{}|{}", row.provider.as_str(), row.url.trim_end_matches('/'), row.model)
}

impl ModelAnswers {
    /// What the server of `row` said last; `None` before it was asked.
    pub fn of(&self, row: &LlmModel) -> Option<ModelFacts> {
        self.answers.read().get(&key(row)).map(|answer| answer.facts)
    }

    /// Ask every row again at the next round (the settings were saved).
    pub fn refresh_all(&self) {
        self.due.store(true, Ordering::Relaxed);
    }

    /// How the row's model thinks, as the chat reads it: the row's own
    /// setting, else what its server said; `None` while neither says.
    pub fn thinking(&self, row: &LlmModel, refused: bool) -> Option<ThinkingSupport> {
        if refused {
            return Some(ThinkingSupport::Unsupported);
        }
        row.thinking.or_else(|| {
            let facts = self.of(row)?;
            Some(facts.thinking.support.unwrap_or(ThinkingSupport::Unsupported))
        })
    }

    /// The depths the user may choose from on the row: the admin's list
    /// where the model thinks and its way of saying it carries them
    /// (`thinking::choosable_levels`), less those its server refused;
    /// empty before the server was asked.
    pub fn choosable_levels(&self, row: &LlmModel, refused: bool, refused_levels: &[crate::common::thinking::ThinkingLevel]) -> Vec<crate::common::thinking::ThinkingLevel> {
        let facts = self.of(row);
        let wire = row.thinking_wire.or(facts.and_then(|facts| facts.thinking.wire)).or_else(|| row.provider.thinking_wires().first().copied());
        crate::common::thinking::choosable_levels(self.thinking(row, refused), row.provider.levels_on(wire), &row.thinking_levels, refused_levels)
    }

    /// Whether the row's model takes images (`LlmClient::image_capability`
    /// on the kept answer); `None` before its server was asked.
    pub fn images(&self, row: &LlmModel) -> Option<bool> {
        let facts = self.of(row)?;
        Some(facts.images.or(row.images).unwrap_or(row.caption))
    }

    pub(crate) fn put(&self, row: &LlmModel, facts: ModelFacts, now: Instant) {
        let mut answers = self.answers.write();
        answers.insert(key(row), ModelAnswer { facts, asked_at: now });
    }

    /// The rows to ask now: on a server the round found up, never asked or
    /// asked longer ago than the interval, or all of them when the settings
    /// were saved.
    fn due_rows(&self, rows: Vec<LlmModel>, reach: impl Fn(&LlmModel) -> Reach, now: Instant) -> Vec<LlmModel> {
        let all = self.due.swap(false, Ordering::Relaxed);
        let answers = self.answers.read();
        rows.into_iter()
            .filter(|row| reach(row) == Reach::Up)
            .filter(|row| {
                all || answers.get(&key(row)).is_none_or(|answer| now.duration_since(answer.asked_at) >= REFRESH_INTERVAL)
            })
            .collect()
    }

    /// Forget the rows the table no longer has.
    fn keep_only(&self, rows: &[LlmModel]) {
        let wanted: std::collections::HashSet<String> = rows.iter().map(key).collect();
        self.answers.write().retain(|key, _| wanted.contains(key));
    }
}

/// Ask the rows that are due (after a liveness round).
pub async fn refresh(app: &AppContext) {
    let rows = app.settings.current().llm_models();
    let answers = &app.liveness.models;
    answers.keep_only(&rows);
    let now = Instant::now();
    let due = answers.due_rows(rows, |row| app.liveness.reach_of(row.provider.as_str(), &row.url), now);
    let http = LlmHttp::of(&app.clients);
    let asked = due.into_iter().map(|row| {
        let http = http.clone();
        async move {
            let client = LlmClient::new(&row, &http);
            let facts = tokio::time::timeout(ASK_TIMEOUT, client.facts_without_pull(&app.llm_models)).await;
            (row, facts)
        }
    });
    for (row, facts) in futures::future::join_all(asked).await {
        match facts {
            Ok(Ok(facts)) => answers.put(&row, facts, Instant::now()),
            Ok(Err(error)) => tracing::debug!(model = row.model, %error, "the model's server did not say what it takes"),
            Err(_) => tracing::debug!(model = row.model, "the model's server did not answer in time"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::thinking::ThinkingFacts;
    use serde_json::json;

    fn rows(spec: serde_json::Value) -> Vec<LlmModel> {
        crate::common::config::llm_models(&crate::common::config::parse_ai_endpoints(&spec.to_string()), &Default::default())
    }

    /// The depths the user may choose from are the admin's list, where the
    /// model thinks and its way of saying it has a depth: none before the
    /// server was asked, none for a model that does not think or a llama-server
    /// (`chat_template_kwargs`), none when the field was refused.
    #[test]
    fn the_depths_offered_follow_what_the_row_can_carry() {
        use crate::common::thinking::{ThinkingLevel::{High, Low}, ThinkingWire};
        let rows = rows(json!([
            {"service": "ollama", "url": "http://127.0.0.1:11434", "group": "gpu1", "model": "a", "thinking_levels": ["low", "high"]},
            {"service": "openai", "url": "http://127.0.0.1:8080/v1", "group": "gpu1", "model": "b", "thinking": "toggle", "thinking_levels": ["low", "high"]},
            {"service": "openai", "url": "https://api.example.com/v1", "group": "cloud", "model": "c", "thinking": "toggle", "thinking_wire": "reasoning_effort", "thinking_levels": ["low"]},
            {"service": "ollama", "url": "http://127.0.0.1:11434", "group": "gpu1", "model": "d", "thinking": "toggle"},
        ]));
        let answers = ModelAnswers::default();
        assert!(answers.choosable_levels(&rows[0], false, &[]).is_empty(), "not asked yet");
        let now = Instant::now();
        let toggle = |wire| ModelFacts { images: None, context_length: None, thinking: ThinkingFacts { support: Some(ThinkingSupport::Toggle), wire } };
        answers.put(&rows[0], toggle(None), now);
        assert_eq!(answers.choosable_levels(&rows[0], false, &[]), vec![Low, High]);
        assert_eq!(answers.choosable_levels(&rows[0], false, &[High]), vec![Low], "less a refused depth");
        assert!(answers.choosable_levels(&rows[0], true, &[]).is_empty(), "the field was refused");
        answers.put(&rows[1], toggle(Some(ThinkingWire::ChatTemplateKwargs)), now);
        assert!(answers.choosable_levels(&rows[1], false, &[]).is_empty(), "no depth on that wire");
        assert_eq!(answers.choosable_levels(&rows[2], false, &[]), vec![Low], "the row's own setting needs no answer");
        assert!(answers.choosable_levels(&rows[3], false, &[]).is_empty(), "nothing offered");
    }

    /// The row's own setting wins; otherwise the kept answer, and nothing
    /// before one; a server that says nothing is a model that does not
    /// think; a refused field reads as not thinking.
    #[test]
    fn the_answer_is_the_row_then_its_server() {
        let rows = rows(json!([
            {"service": "ollama", "url": "http://127.0.0.1:11434", "group": "gpu1", "model": "a"},
            {"service": "ollama", "url": "http://127.0.0.1:11434", "group": "gpu1", "model": "b", "thinking": "always"},
            {"service": "openai", "url": "https://api.example.com/v1", "group": "cloud", "model": "c", "images": true},
        ]));
        let answers = ModelAnswers::default();
        assert_eq!(answers.thinking(&rows[0], false), None);
        assert_eq!(answers.thinking(&rows[1], false), Some(ThinkingSupport::Always));
        assert_eq!(answers.images(&rows[0]), None);
        let now = Instant::now();
        let toggle = ModelFacts { images: Some(true), context_length: None, thinking: ThinkingFacts { support: Some(ThinkingSupport::Toggle), wire: None } };
        answers.put(&rows[0], toggle, now);
        answers.put(&rows[2], ModelFacts::default(), now);
        assert_eq!(answers.thinking(&rows[0], false), Some(ThinkingSupport::Toggle));
        assert_eq!(answers.thinking(&rows[0], true), Some(ThinkingSupport::Unsupported));
        assert_eq!(answers.images(&rows[0]), Some(true));
        assert_eq!(answers.thinking(&rows[2], false), Some(ThinkingSupport::Unsupported));
        assert_eq!(answers.images(&rows[2]), Some(true), "a server that says nothing leaves images to the row");
    }

    /// Only rows on a server found up are asked: once, then again after the
    /// interval, and all at once after a save; a row taken out is forgotten.
    #[test]
    fn a_row_is_asked_when_it_is_due() {
        let rows = rows(json!([
            {"service": "ollama", "url": "http://127.0.0.1:11434", "group": "gpu1", "model": "a"},
            {"service": "ollama", "url": "http://127.0.0.1:9", "group": "gpu1", "model": "b"},
        ]));
        let reach = |row: &LlmModel| if row.url.ends_with(":9") { Reach::Down } else { Reach::Up };
        let answers = ModelAnswers::default();
        let now = Instant::now();
        let due = answers.due_rows(rows.clone(), reach, now);
        assert_eq!(due.iter().map(|row| row.model.as_str()).collect::<Vec<_>>(), ["a"]);
        answers.put(&rows[0], ModelFacts::default(), now);
        assert!(answers.due_rows(rows.clone(), reach, now + Duration::from_secs(60)).is_empty());
        assert_eq!(answers.due_rows(rows.clone(), reach, now + REFRESH_INTERVAL).len(), 1);
        answers.refresh_all();
        assert_eq!(answers.due_rows(rows.clone(), reach, now).len(), 1);
        assert!(answers.due_rows(rows.clone(), reach, now).is_empty(), "the save asks once");
        answers.keep_only(&rows[1..]);
        assert!(answers.of(&rows[0]).is_none());
    }
}
