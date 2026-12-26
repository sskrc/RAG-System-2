//! What an app sends the turn engine and what the engine answers, as types:
//! the body of a turn and of a decision, a short token's request and answer, the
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
use crate::contract::{AppRules, HostToolOutcome, HostToolSpec};
use crate::tool_policy::ToolGrant;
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
/// The most a body of `POST /v1/turns` may be (the server's own bound on it).
pub const MAX_TURN_BODY_BYTES: usize = 32 * 1024 * 1024;

/// What `Decision::outcome` may say.
pub const DECISION_OUTCOMES: [&str; 4] = ["approved", "rejected", "answered", "skipped"];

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
    /// The user approved the card.
    pub fn approved(operation_id: impl Into<String>) -> Self {
        Self::of(operation_id, "approved")
    }

    /// The user rejected the card.
    pub fn rejected(operation_id: impl Into<String>) -> Self {
        Self::of(operation_id, "rejected")
    }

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

/// The body of `POST /v1/turns/{id}/host-results`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct HostResult {
    pub call_id: String,
    pub outcome: HostToolOutcome,
}

/// What `host-results` answers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub struct HostResultAnswer {
    pub turn_id: String,
    pub call_id: String,
    /// Always `true`: a call that was not waiting is a 404.
    pub accepted: bool,
}

/// What `stop` answers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub struct StopAnswer {
    pub turn_id: String,
    /// Whether the turn was running (it had ended already when not).
    pub stopped: bool,
}

/// How a short token is narrower than the token it stands on (step 3 of the
/// steps of section 3, and the rest of what a page may be given). What it does
/// not say is the token's own, but `skip_confirmation`, which is off unless it
/// says otherwise (the token a page holds does not skip a click unless the app
/// says so). Every entry has to be inside what the token has: one that is not is
/// refused (`narrowing_widens`), never read as narrower.
///
/// The token's counts (`rate_per_minute`, `concurrency`) are not narrowed: a
/// short token's turns are counted among its token's. One end user's turns at
/// once (`concurrency_per_user`) may be.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "ts", ts(optional_fields))]
#[serde(deny_unknown_fields)]
pub struct Narrowing {
    /// The token's connections it keeps (in the token's order).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connections: Option<Vec<String>>,
    /// The built-in tools, as the token's `tools` is written (`ToolGrant`): a
    /// built-in provider it does not name is off.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional, type = "{ providers?: { [key in string]?: boolean }, tools?: { [key in string]?: boolean } }"))]
    pub tools: Option<ToolGrant>,
    /// The token's MCP servers it keeps.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp_servers: Option<Vec<String>>,
    /// Whether the holder may have a turn run what asks first without a click:
    /// `true` only for a token that may.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skip_confirmation: Option<bool>,
    /// What the end user may keep of the chat's files, in bytes: no more than the
    /// token gives one end user (`files_bytes_per_user`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files_bytes: Option<u64>,
    /// How long a file the end user keeps is kept: no longer than the token's, and
    /// a second at least.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files_ttl_seconds: Option<u64>,
    /// The token's origins (`cors_origins`) a page may call from with it (`[]`: none).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cors_origins: Option<Vec<String>>,
    /// How many turns of the end user's may run at once: no more than the token
    /// lets one end user (`concurrency_per_user`), and one at least.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub concurrency_per_user: Option<u32>,
}

impl Narrowing {
    /// What is wrong with it as a narrowing, whatever the token: a grant that
    /// names no provider or tool, a time of nothing.
    pub fn problems(&self) -> Vec<String> {
        let mut problems = self.tools.as_ref().map(|grant| grant.problems("narrow.tools")).unwrap_or_default();
        if self.files_ttl_seconds == Some(0) {
            problems.push("narrow.files_ttl_seconds: 0 would keep no file".to_string());
        }
        if self.concurrency_per_user == Some(0) {
            problems.push("narrow.concurrency_per_user: 0 would refuse every turn".to_string());
        }
        problems
    }
}

/// The body of `POST /v1/session-tokens`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "ts", ts(optional_fields))]
#[serde(deny_unknown_fields)]
pub struct SessionTokenRequest {
    /// The end user it is for: the app's name of the user, in the one form every
    /// place keeps it in (`tokens::end_user_name`).
    pub end_user: String,
    /// How long it lasts: 1 to 86,400 seconds (one hour when not said).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ttl_seconds: Option<u64>,
    #[serde(default, skip_serializing_if = "is_default_narrowing")]
    #[cfg_attr(feature = "ts", ts(optional, as = "Option<Narrowing>"))]
    pub narrow: Narrowing,
}

fn is_default_narrowing(narrowing: &Narrowing) -> bool {
    *narrowing == Narrowing::default()
}

/// What `POST /v1/session-tokens` answers. Its `Debug` leaves the token out.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub struct SessionTokenResponse {
    /// The short token (`aics_…`), to give to the user's screen.
    pub token: String,
    /// Its id, to revoke it by (`DELETE /v1/session-tokens/{id}`).
    pub id: String,
    pub end_user: String,
    /// When it ends, in seconds since the epoch.
    pub expires_at: i64,
    pub ttl_seconds: u64,
}

impl std::fmt::Debug for SessionTokenResponse {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SessionTokenResponse").field("id", &self.id).field("expires_at", &self.expires_at).finish_non_exhaustive()
    }
}

/// What `DELETE /v1/session-tokens/{id}` and `DELETE /v1/session-tokens?end_user=`
/// answer: how many were revoked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub struct SessionTokensRevoked {
    pub revoked: u64,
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

    /// The decision is its id, its outcome and its answers; the four outcomes are the four the server takes.
    #[test]
    fn a_decision_names_one_of_the_four_outcomes() {
        for (decision, outcome) in [(Decision::approved("op"), "approved"), (Decision::rejected("op"), "rejected"), (Decision::skipped("op"), "skipped"), (Decision::answered("op", Vec::new()), "answered")] {
            assert_eq!(decision.outcome, outcome);
            assert!(DECISION_OUTCOMES.contains(&outcome));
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

    /// A short token's request is the example of the document, and the token the
    /// answer holds is not in what is printed of it.
    #[test]
    fn a_short_token_request_and_its_answer_are_the_documents() {
        let request = SessionTokenRequest { end_user: "alice".into(), ttl_seconds: Some(1800), narrow: Narrowing { skip_confirmation: Some(false), ..Narrowing::default() } };
        assert_eq!(serde_json::to_value(&request).unwrap(), json!({"end_user": "alice", "ttl_seconds": 1800, "narrow": {"skip_confirmation": false}}));
        assert_eq!(serde_json::to_value(SessionTokenRequest { end_user: "a".into(), ttl_seconds: None, narrow: Narrowing::default() }).unwrap(), json!({"end_user": "a"}));
        let answer: SessionTokenResponse = serde_json::from_value(json!({"token": "aics_1.SECRET.sig", "id": "st_1", "end_user": "alice", "expires_at": 5, "ttl_seconds": 1800})).unwrap();
        assert!(!format!("{answer:?}").contains("SECRET"));
        assert_eq!(serde_json::from_value::<SessionTokensRevoked>(json!({"revoked": 2})).unwrap().revoked, 2);
    }

    /// The app's answer to a call of its tool, and the server's answer to it, are the document's two bodies.
    #[test]
    fn a_host_result_and_its_answer_are_the_documents() {
        let result = HostResult { call_id: "c1".into(), outcome: HostToolOutcome::Failed { message: "no".into(), retryable: false, message_without_content: None } };
        assert_eq!(serde_json::to_value(&result).unwrap(), json!({"call_id": "c1", "outcome": {"status": "failed", "message": "no", "retryable": false}}));
        assert_eq!(serde_json::from_value::<HostResult>(json!({"call_id": "c1", "outcome": {"status": "failed", "message": "no", "retryable": false}})).unwrap(), result);
        assert!(serde_json::from_value::<HostResult>(json!({"call": "c1", "outcome": {"status": "failed", "message": "no"}})).is_err());
        let answer: HostResultAnswer = serde_json::from_value(json!({"turn_id": "t", "call_id": "c1", "accepted": true})).unwrap();
        assert!(answer.accepted);
        let stop: StopAnswer = serde_json::from_value(json!({"turn_id": "t", "stopped": false})).unwrap();
        assert!(!stop.stopped);
    }

    /// A chat file's record reads as the document's table has it.
    #[test]
    fn a_file_object_is_the_documents_record() {
        let record = json!({"id": "file_00ab", "object": "file", "bytes": 3, "created_at": 1, "expires_at": 2, "filename": "a.txt", "purpose": "input", "mime_type": "text/plain", "kind": "text", "sha256": "ab"});
        let file: FileObject = serde_json::from_value(record.clone()).unwrap();
        assert_eq!(serde_json::to_value(&file).unwrap(), record);
    }
}
