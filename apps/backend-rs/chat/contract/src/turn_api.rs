//! What an app sends the turn engine and what the engine answers, as types:
//! the body of a turn and of a decision, the
//! app's answer to a call of its tool, a stop's answer, and a chat file's record.
//! These types are the wire: the engine (`ai_chat::turns`) and the app's side
//! (`ai_chat::chat_turn`) both speak them, and the TypeScript of
//! `apps/frontend-web/src/chat/types` is written from them by the tests. (The
//! wire was described by ai-chat's own document while the chat ran there; it came
//! back on 2026-11-20, ai-chat-move-back-2026-11-20.md.)
//!
//! The limits a body is held to are here as constants; what refuses a body that
//! goes past them is the server (`400 too_many_messages`, ...).

use crate::answers::QuestionAnswer;
use crate::contract::{AppRules, HostToolSpec};
use ai_contract::thinking::ThinkingLevel;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The most messages a caller sends back. The files a turn is given are not
/// counted: the body's bound holds them (Issue #27).
pub const MAX_MESSAGES: usize = 4_000;
/// The most the user's text may be.
pub const MAX_TEXT_BYTES: usize = 1 << 20;
/// The most tools a caller defines, and the most `always_allow` keys.
pub const MAX_HOST_TOOLS: usize = 128;
pub const MAX_ALWAYS_ALLOW: usize = 256;

/// A file of the chat's, as an answer shows it (`/v1/files`, and the files a
/// turn's tools made in its `files` event): OpenAI's file object with the chat's
/// fields, the shape of AI-Router's (`files::FileRecord::object`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub struct FileObject {
    pub id: String,
    /// Always `file`.
    #[cfg_attr(feature = "ts", ts(type = "\"file\""))]
    pub object: String,
    pub bytes: u64,
    pub created_at: i64,
    pub expires_at: i64,
    pub filename: String,
    /// `input` (the caller's upload) or `output` (what a tool made).
    #[cfg_attr(feature = "ts", ts(type = "\"input\" | \"output\""))]
    pub purpose: String,
    /// The type found in the bytes (an upload's), or the one the tool gave, held
    /// to one type.
    pub mime_type: String,
    /// `image`, `audio`, `video`, `text` or `document`.
    #[cfg_attr(feature = "ts", ts(type = "\"image\" | \"audio\" | \"video\" | \"text\" | \"document\""))]
    pub kind: String,
    /// The SHA-256 of the content, in hex.
    pub sha256: String,
}

/// What the user sent: their words, and the chat's files kept for the token
/// that they refer to (C4).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "ts", ts(optional_fields))]
#[serde(deny_unknown_fields)]
pub struct Input {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    #[cfg_attr(feature = "ts", ts(optional, as = "Option<String>"))]
    pub text: String,
    /// Ids of the chat's files kept for the token (`/v1/files`, C4).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(feature = "ts", ts(optional, as = "Option<Vec<String>>"))]
    pub files: Vec<String>,
    /// The app's lines about the message (when it was sent,
    /// chat-design-memory-schedule-2026-11-23.md T1), put at its head, outside
    /// the label of the user's own words. Kept in the record with the message.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(feature = "ts", ts(optional, as = "Option<Vec<String>>"))]
    pub notes: Vec<String>,
}

impl Input {
    /// The most notes a message carries, and the longest one.
    pub const MAX_NOTES: usize = 8;
    pub const MAX_NOTE_CHARS: usize = 2_000;
}

/// How the user answered a card (the body of a decision).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "ts", ts(optional_fields))]
#[serde(deny_unknown_fields)]
pub struct Decision {
    pub operation_id: String,
    /// `approved`, `rejected`, `answered` or `skipped`.
    #[cfg_attr(feature = "ts", ts(type = "'approved' | 'rejected' | 'answered' | 'skipped'"))]
    pub outcome: String,
    /// A question's answers, one for each of its questions.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(feature = "ts", ts(optional, as = "Option<Vec<QuestionAnswer>>"))]
    pub answers: Vec<QuestionAnswer>,
}

impl Decision {
    /// The user answered the question.
    pub fn answered(operation_id: impl Into<String>, answers: Vec<QuestionAnswer>) -> Self {
        Self { answers, ..Self::of(operation_id, "answered") }
    }

    /// The user went on to the next message without answering.
    pub fn skipped(operation_id: impl Into<String>) -> Self {
        Self::of(operation_id, "skipped")
    }

    fn of(operation_id: impl Into<String>, outcome: &str) -> Self {
        Self { operation_id: operation_id.into(), outcome: outcome.to_string(), answers: Vec::new() }
    }
}

/// The languages a turn answers in. On the wire, its primary subtag (`ja`, `en`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TurnLanguage {
    Ja,
    En,
}

impl TurnLanguage {
    /// The primary subtag (`ja`, `en`).
    pub fn tag(self) -> &'static str {
        match self {
            Self::Ja => "ja",
            Self::En => "en",
        }
    }
}

/// The body of `POST /v1/turns`, and of `POST /v1/turns/{id}/decisions` (with
/// `decision`).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "ts", ts(optional_fields))]
#[serde(deny_unknown_fields)]
pub struct TurnBody {
    /// The model to call: a row's id or a bundle's name of AI-Router's.
    #[serde(default)]
    pub model: String,
    /// What the turns before this one added (`transcript_append`), in order,
    /// as the caller kept them. Sent back as they came.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(feature = "ts", ts(optional, type = "Array<unknown>"))]
    pub messages: Vec<Value>,
    #[serde(default, skip_serializing_if = "is_empty_input")]
    #[cfg_attr(feature = "ts", ts(optional, as = "Option<Input>"))]
    pub input: Input,
    /// The caller's tools.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(feature = "ts", ts(optional, as = "Option<Vec<HostToolSpec>>"))]
    pub tools: Vec<HostToolSpec>,
    /// Which built-in tools this turn may use, within what the token allows:
    /// providers (`builtin:web`, `mcp:<server>`) and tool names. Not given: all
    /// the token allows. An empty list: none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub builtin: Option<Vec<String>>,
    /// `ask` (the default), `full`, or `unattended`: nobody watches (a
    /// schedule's run), every card runs without a click but those that write,
    /// delete or move outside `writable_places`
    /// (schedule-unattended-access-2026-11-28.md).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional, type = "'ask' | 'full' | 'unattended'"))]
    pub approval_mode: Option<String>,
    /// The approval keys the user answered "always allow" for.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(feature = "ts", ts(optional, as = "Option<Vec<String>>"))]
    pub always_allow: Vec<String>,
    /// `unattended`, or `ask`: the folders (absolute paths of the app) under
    /// which a card may write, delete or move without a click; `/` is all of
    /// them. An asking turn still asks for everything else. Not with `full`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(feature = "ts", ts(optional, as = "Option<Vec<String>>"))]
    pub writable_places: Vec<String>,
    /// The app's instructions to the model: they stand where the user's own
    /// instructions do, below the rules.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
    /// What the app remembers of the user, one note a line (`[<id>] <text>`):
    /// the turn carries it as `<user_memory>`, below the user's instructions
    /// (chat-design-memory-schedule-2026-11-23.md M1).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memory: Option<String>,
    /// A summary of the conversation before `messages`, which the model reads
    /// in place of it (chat-context-compaction-2026-12-13.md).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    /// How many of the first `messages` are past the caller's limit of the
    /// history: the turn summarizes them with `summary` rather than send them.
    #[serde(default, skip_serializing_if = "is_zero")]
    #[cfg_attr(feature = "ts", ts(optional, as = "Option<usize>"))]
    pub held_back: usize,
    /// The conversation read something in a turn before, or this message
    /// carries what was read (a file's words among the user's): what leaves the
    /// machine after it is asked about. `messages` alone does not say so.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(feature = "ts", ts(optional, as = "Option<bool>"))]
    pub has_read: bool,
    /// The app's rules (who the assistant is, how its tools are used): among
    /// the turn's own rules, above `instructions`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app_prompt: Option<AppRules>,
    /// Who the turn is for, in the caller's words: the cards and the turn's
    /// fairness are kept apart for each.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_user: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional, type = "'ja' | 'en'"))]
    pub language: Option<TurnLanguage>,
    /// The class: `interactive` or `user_job` (`batch` is refused).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional, type = "'interactive' | 'user_job'"))]
    pub priority: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking_level: Option<ThinkingLevel>,
    /// How the user answered the card that stopped the turn before (only in a
    /// decision).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decision: Option<Decision>,
}

fn is_zero(count: &usize) -> bool {
    *count == 0
}

fn is_empty_input(input: &Input) -> bool {
    input.text.is_empty() && input.files.is_empty()
}

impl TurnBody {
    /// A turn of `model`, the user's words and nothing else.
    pub fn new(model: impl Into<String>, text: impl Into<String>) -> Self {
        Self { model: model.into(), input: Input { text: text.into(), ..Input::default() }, ..Self::default() }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// A body of nothing but a model and the user's words is those two fields on
    /// the wire: what is left at its default is left out, as the document's example is.
    #[test]
    fn a_plain_body_is_the_fields_that_were_written() {
        let body = TurnBody::new("gemma", "こんにちは");
        assert_eq!(serde_json::to_value(&body).unwrap(), json!({"model": "gemma", "input": {"text": "こんにちは"}}));
        let full = TurnBody {
            model: "gemma".into(),
            messages: vec![json!({"role": "user", "content": "a"})],
            input: Input { text: "b".into(), files: vec!["file_1".into()], notes: Vec::new() },
            tools: vec![HostToolSpec::new("t", "d", json!({"type": "object"}))],
            builtin: Some(Vec::new()),
            approval_mode: Some("full".into()),
            always_allow: vec!["k".into()],
            writable_places: vec!["/a".into()],
            instructions: Some("i".into()),
            memory: Some("[m_1] m".into()),
            summary: Some("s".into()),
            held_back: 2,
            has_read: true,
            app_prompt: Some(AppRules { identity: Some("x".into()), ..AppRules::default() }),
            end_user: Some("u".into()),
            language: Some(TurnLanguage::En),
            priority: Some("user_job".into()),
            thinking: Some(false),
            thinking_level: Some(ThinkingLevel::High),
            decision: Some(Decision::answered("op_1", vec![QuestionAnswer { selected: vec!["a".into()], ..QuestionAnswer::default() }])),
        };
        let wire = serde_json::to_value(&full).unwrap();
        for key in ["model", "messages", "input", "tools", "builtin", "approval_mode", "always_allow", "writable_places", "instructions", "memory", "summary", "held_back", "has_read", "app_prompt", "end_user", "language", "priority", "thinking", "thinking_level", "decision"] {
            assert!(wire.get(key).is_some(), "{key}");
        }
        assert_eq!(wire["language"], "en");
        assert_eq!(wire["thinking_level"], "high");
        assert_eq!(wire["builtin"], json!([]), "an empty list is none, and is written");
        assert_eq!(serde_json::from_value::<TurnBody>(wire).unwrap(), full, "what is written reads back the same");
    }

    /// The decision is its id, its outcome and its answers; a question is answered or skipped.
    #[test]
    fn a_decision_says_what_became_of_the_question() {
        for (decision, outcome) in [(Decision::skipped("op"), "skipped"), (Decision::answered("op", Vec::new()), "answered")] {
            assert_eq!(decision.outcome, outcome);
            assert_eq!(serde_json::to_value(&decision).unwrap(), json!({"operation_id": "op", "outcome": outcome}));
        }
    }

    /// A field this version does not know is refused when read, as the server refuses it.
    #[test]
    fn a_field_of_another_name_is_not_read() {
        assert!(serde_json::from_value::<TurnBody>(json!({"model": "m", "approval": "full"})).is_err());
        assert!(serde_json::from_value::<Decision>(json!({"operation_id": "o", "outcome": "approved", "args": {}})).is_err());
        assert!(serde_json::from_value::<TurnBody>(json!({"model": "m", "language": "fr"})).is_err());
    }

    /// A chat file's record reads as the document's table has it.
    #[test]
    fn a_file_object_is_the_documents_record() {
        let record = json!({"id": "file_00ab", "object": "file", "bytes": 3, "created_at": 1, "expires_at": 2, "filename": "a.txt", "purpose": "input", "mime_type": "text/plain", "kind": "text", "sha256": "ab"});
        let file: FileObject = serde_json::from_value(record.clone()).unwrap();
        assert_eq!(serde_json::to_value(&file).unwrap(), record);
    }
}
