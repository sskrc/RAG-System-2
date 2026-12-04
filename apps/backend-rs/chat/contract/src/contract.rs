//! The wire between a turn and the app that calls it: serde types that go to
//! JSON as they are (AI-Router's turn API carries them over its SSE stream and
//! its POSTs) and the trait an app implements (ai-router-2026-11-01.md section 7,
//! B3a). Nothing of the loop is used here.
//!
//! What the loop makes of them (the set a turn holds, the card, the run of an
//! approved card) is `host_tools`.

use crate::tool_error::ToolError;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
/// When a call of a tool is a card the user answers.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum HostApproval {
    /// Never: the call runs at once (`Execute`).
    #[default]
    None,
    /// Always.
    Always,
    /// Only once the conversation has read something (what a tool read, an
    /// attachment): before that, the call holds only what the user wrote.
    AfterRead,
}

/// What becomes of the sources a tool's result carries
/// (`HostToolOutcome::Done::sources`): the files and hits the answer rests on.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum Sources {
    /// Kept for the answer, and shown with the tool's event.
    Kept,
    /// Kept for the answer only (a tool that draws its own cards).
    AnswerOnly,
    /// Not sources of the answer.
    #[default]
    Dropped,
}

impl Sources {
    pub fn is_dropped(&self) -> bool {
        *self == Sources::Dropped
    }
}

/// One tool of the caller, as it is offered to the model.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "ts", ts(optional_fields))]
pub struct HostToolSpec {
    /// What the model calls it. Not a name of a built-in tool.
    pub name: String,
    pub description: String,
    /// JSON Schema of the arguments (an object).
    #[cfg_attr(feature = "ts", ts(type = "unknown"))]
    pub input_schema: Value,
    #[serde(default)]
    pub approval: HostApproval,
    /// A call brings in what the user can see: it counts as a read for
    /// `after_read` and for the web search's card, and on a row that
    /// confirms reads it is a card.
    #[serde(default)]
    pub reads: bool,
    /// The app makes the card's content (`Preview`). Otherwise the turn makes
    /// a card of the arguments and calls `Execute` alone.
    #[serde(default)]
    pub preview: bool,
    /// Given in full from the turn's start. Every other tool starts named in
    /// one line of the prompt, its definition loaded when the model asks
    /// (`tool_search`) or calls it by name: the app says this of a tool for
    /// one turn, not of the tool (the browser's main tools, in a conversation
    /// whose page is open: chat-tools-on-demand-2026-11-30.md).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(feature = "ts", ts(optional, as = "Option<bool>"))]
    pub up_front: bool,
    /// The name the screen shows for a call.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display: Option<String>,
    /// The arguments that name what a call changes (the first one the call
    /// has): a call that failed is work left undone until the same is done on
    /// the same place, and the turn is not let end on it without a word
    /// (`FileOperationLedger`). Empty: the tool is not tracked.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(feature = "ts", ts(optional, as = "Option<Vec<String>>"))]
    pub target_args: Vec<String>,
    /// Tools of one family stand for each other: a failed call is settled by
    /// the success of any tool of its family on the same place (an edit for a
    /// failed write). Left out, a tool is its own family.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub family: Option<String>,
    /// The tools loaded with this one (`tool_search`, or a call by name): a
    /// tool that is used after another (an edit after its read) comes with
    /// it, so the model has its definition when it wants it. A model given
    /// only the read called the read again where it meant the edit
    /// (claude-sheet-collabora-2026-12-04.md).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(feature = "ts", ts(optional, as = "Option<Vec<String>>"))]
    pub loads_with: Vec<String>,
    /// The model writes a file's text into a call's arguments, at length:
    /// while they stream in, the screen is shown the call as it is written
    /// (`tool_draft`: the file, as the argument `target`, `path` or `file`
    /// names it, and how many lines so far; never the text), and an API that
    /// holds a call's arguments back until they are whole (Anthropic's) is
    /// asked to stream them. Which tools write a file is the app's to say: the
    /// chat names none of an app's tools (chat-product-split-l2b-2026-11-08.md).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(feature = "ts", ts(optional, as = "Option<bool>"))]
    pub drafts: bool,
    /// What becomes of the sources of a call's result. Left out, they are
    /// none of the answer's: which of an app's results the answer rests on
    /// (a search's hits, not a folder's listing) is the app's to say
    /// (chat-answer-sources-2026-11-24.md).
    #[serde(default, skip_serializing_if = "Sources::is_dropped")]
    #[cfg_attr(feature = "ts", ts(optional, as = "Option<Sources>"))]
    pub sources: Sources,
}

impl HostToolSpec {
    /// A tool that runs at once and reads nothing: the plain form
    /// (`approval: none`, no preview, loaded when asked, no drafts).
        pub fn new(name: impl Into<String>, description: impl Into<String>, input_schema: Value) -> Self {
        Self {
            name: name.into(),
            description: description.into(),
            input_schema,
            approval: HostApproval::None,
            reads: false,
            preview: false,
            up_front: false,
            display: None,
            target_args: Vec::new(),
            family: None,
            loads_with: Vec::new(),
            drafts: false,
            sources: Sources::Dropped,
        }
    }

    /// Whether a call is a card now. `has_read`: the conversation has read
    /// something. `confirm_reads`: the row that sees the result wants each
    /// read confirmed (a row on another node).
    pub fn needs_card(&self, has_read: bool, confirm_reads: bool) -> bool {
        let by_approval = match self.approval {
            HostApproval::None => false,
            HostApproval::Always => true,
            HostApproval::AfterRead => has_read,
        };
        by_approval || (self.reads && confirm_reads)
    }
}

/// Which of the two calls of a tool this is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum HostPhase {
    /// Say what the call would do, and change nothing.
    Preview,
    /// Do it.
    Execute,
}

/// The turn's request to the caller to run a tool.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "ts", ts(optional_fields))]
pub struct HostToolCall {
    /// The model's call. Its `Preview` and its `Execute` carry the same one.
    pub call_id: String,
    pub name: String,
    #[cfg_attr(feature = "ts", ts(type = "unknown"))]
    pub arguments: Value,
    pub phase: HostPhase,
    /// What `Preview` answered, given back to `Execute` of an approved card.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub operation_ref: Option<String>,
}

/// How the card's `preview` is written.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum CardFormat {
    Diff,
    Markdown,
    Json,
    Text,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub struct CardPreview {
    pub format: CardFormat,
    pub body: String,
}

/// What the user is asked to approve. The same shape for every app: the
/// screen draws it from these fields, or by `kind` when the app has
/// registered its own way of drawing it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "ts", ts(optional_fields))]
pub struct ApprovalCard {
    pub title: String,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview: Option<CardPreview>,
    /// What "always allow" is remembered by. Left out, it is the tool.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approval_key: Option<String>,
    /// The app's own kind of card.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// What the app's own kind of card is drawn from: the screen reads
    /// these when it has registered a way to draw `kind`, and draws the
    /// fields above when it has not.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(type = "unknown"))]
    pub fields: Option<Value>,
}

/// The caller's answer to a [`HostToolCall`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "ts", ts(optional_fields))]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum HostToolOutcome {
    /// To `Preview`: the card, and the mark that pins the operation.
    Preview {
        card: ApprovalCard,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        operation_ref: Option<String>,
    },
    /// To `Execute`: what the model reads, and what the user is shown of it
    /// (the content, cut, when left out). To `Preview`, when there is
    /// nothing to approve (the folder is there already): the call is done
    /// and no card is made.
    Done {
        content: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        summary: Option<String>,
        /// What the answer rests on, as the screen lists them
        /// (files, hits): the answer's sources, if the tool says so.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        #[cfg_attr(feature = "ts", ts(type = "Array<unknown>"))]
        sources: Vec<Value>,
        /// Pictures the model is shown with the result (base64).
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        images: Vec<String>,
        /// The result's other fields, an object: they go to the screen's
        /// event as they are (`source_count`, `file_count`,
        /// `unit_count`, `raw`, `presented_files`). The same for an approved
        /// card's `Execute`: the model reads `content`, not these.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts", ts(type = "unknown"))]
        data: Option<Value>,
        /// Files the tool hands the conversation: ids of the chat's files
        /// (`chat:<id>`, or the bare id) the app kept for the turn's holder
        /// (`POST /v1/files` under the turn's token and end user) after it checked
        /// the user may have them. The model is told them and can give them to
        /// its tools (`run_code`, the media tools), and the screen shows them.
        /// One that is not the turn's holder's is not handed (the model is told
        /// how many were not).
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        #[cfg_attr(feature = "ts", ts(optional, as = "Option<Vec<String>>"))]
        files: Vec<String>,
    },
    /// The tool failed. `retryable`: other arguments may do it.
    Failed {
        message: String,
        #[serde(default = "retryable")]
        retryable: bool,
        /// `message` without what it quotes of the user's files, for a
        /// row whose reads wait for a click (what an edit that did not
        /// match shows of the file is the user's, not the model's).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        message_without_content: Option<String>,
    },
}

impl HostToolOutcome {
    /// A result that is the text alone.
        pub fn done(content: impl Into<String>) -> Self {
        Self::Done { content: content.into(), summary: None, sources: Vec::new(), images: Vec::new(), data: None, files: Vec::new() }
    }

    /// A failure that is the message alone.
        pub fn failed(message: impl Into<String>, retryable: bool) -> Self {
        Self::Failed { message: message.into(), retryable, message_without_content: None }
    }
}

pub fn retryable() -> bool {
    true
}

/// What an app says of itself and of how its tools are used, as rules the
/// turn puts among its own (`app_prompt` of a turn's request). They are the
/// app's, and weigh above the user's instructions (`user_instructions_section`
/// says the user's weigh less than all of them): nothing the user writes, and
/// no policy of the token, takes them out. Not a place for what the router's
/// own lines and the tools' guides already say.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "ts", ts(optional_fields))]
#[serde(deny_unknown_fields)]
pub struct AppRules {
    /// The first sentence: who the assistant is. Left out, the router's own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity: Option<String>,
    /// Lines (without their dash) among the rules of the tools.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rules: Vec<String>,
    /// Lines with the warnings about untrusted data.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cautions: Vec<String>,
    /// Lines in the prompt of a task's child.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub child_rules: Vec<String>,
    /// Lines the app puts under a tool's own guide, by the tool's name: the
    /// model reads them only where it reads the tool's guide (the prompt of a
    /// turn that has the tool up front, and the answer that loads it), so a
    /// turn that never uses the tool does not carry them
    /// (chat-design-memory-schedule-2026-11-23.md). An app's tool that is not
    /// up front has its lines here (chat-tools-on-demand-2026-11-30.md).
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub tool_guides: std::collections::BTreeMap<String, Vec<String>>,
}

impl AppRules {
    /// The most lines of each kind, and the longest one.
    pub const MAX_LINES: usize = 32;
    pub const MAX_LINE_CHARS: usize = 2_000;

    /// Whether it is within the limits a request may carry.
    pub fn within_limits(&self) -> bool {
        let fits = |lines: &[String]| lines.len() <= Self::MAX_LINES && lines.iter().all(|line| line.chars().count() <= Self::MAX_LINE_CHARS);
        fits(&self.rules)
            && fits(&self.cautions)
            && fits(&self.child_rules)
            // The guides are by tool, one for each tool a request may carry: every app's tool
            // that is not up front has its lines there (chat-tools-on-demand-2026-11-30.md).
            && self.tool_guides.len() <= crate::turn_api::MAX_HOST_TOOLS
            && self.tool_guides.iter().all(|(name, lines)| name.chars().count() <= 128 && fits(lines))
            && self.identity.as_ref().is_none_or(|identity| identity.chars().count() <= Self::MAX_LINE_CHARS)
    }
}

/// An app's tools. A turn holds any number of them.
#[async_trait::async_trait]
pub trait HostTools: Send + Sync {
    /// Names the app's tools to the cards it made: an approved card is
    /// run by the same one.
    fn id(&self) -> &str;

    /// The tools, read once when the turn starts.
    fn tools(&self) -> Vec<HostToolSpec>;

    /// Whether this app runs in the server's own process, in the server's
    /// own name (the files). Its calls are not timed (the tools wait on
    /// what they wait on), its cards take the `kind` they name and are
    /// kept by that kind ("always allow" remembers the kind), and a click
    /// on one is run by a host built for it (`local_host`), not by one a
    /// turn left in the registry: it needs no connection. An app that
    /// the server only talks to is never in process.
    fn in_process(&self) -> bool {
        false
    }

    /// Runs one call. Never returns while it waits for a person: the user's
    /// click is the turn's, not the app's.
    async fn call(&self, call: HostToolCall) -> HostToolOutcome;
}

/// The kind of the card a call of an app's tool becomes. The app's own kind
/// of card is `card.kind`, inside it.
pub const HOST_TOOL_KIND: &str = "host_tool";

/// Where a card of an app that runs in this process says what runs on the
/// click: `{host, tool, call_id, operation_ref}`. It is top level, beside the
/// card's own fields, which are the ones the screen has always read.
pub const HOST_CALL_FIELD: &str = "host_call";

/// Where a card of an app that runs in this process keeps what the card's
/// event carries beyond the card (`{summary, payload}`): the app puts it there
/// in its `Preview`, and the turn takes it off before the card is kept.
pub const EVENT_FIELDS: &str = "event_fields";

/// The failure of a call, for the model.
pub fn failure(message: String, retryable: bool) -> ToolError {
    if retryable {
        ToolError::from(message)
    } else {
        ToolError::final_error(message)
    }
}

/// An app's answer that is not the kind the call asked for.
pub fn broke_the_contract(host: &str, tool: &str, phase: HostPhase) -> ToolError {
    ToolError::final_error(format!("{tool}: {host} の答えが {phase:?} への答えの形ではありません"))
}

/// What an approved card's `Execute` came to, as the card's result: the fields
/// the app said of what it did (`data`, which the screen reads), and what the
/// model reads of it (`content`) as the result's `context`, with the sources
/// beside it. An app answers the `Execute` of a card as it answers a call that
/// was none (a read made a card by the row's `confirm_reads` is not told so), so
/// its words for the model are kept whatever fields it gave: they used to be
/// dropped when it gave any, and the model read the fields' names alone
/// (chat-product-split-fx2-2026-11-14.md). The pictures it shows the model ride
/// beside the result, not in it ([`approved_pictures`]).
pub fn approved_outcome(host_id: &str, tool: &str, outcome: HostToolOutcome) -> Result<Value, ToolError> {
    match outcome {
        HostToolOutcome::Done { content, summary, sources, data, .. } => {
            let mut result = match data {
                Some(Value::Object(data)) => data,
                _ => Map::new(),
            };
            result.entry("status").or_insert_with(|| json!("executed"));
            result.entry("action").or_insert_with(|| json!(tool));
            // The words are the model's whatever the fields say: a field of the
            // screen's named `context` does not stand in for them.
            if !content.trim().is_empty() {
                result.insert("context".to_string(), Value::String(content));
            }
            if let Some(summary) = summary {
                result.entry("summary").or_insert(Value::String(summary));
            }
            if !sources.is_empty() {
                result.entry("sources").or_insert(Value::Array(sources));
            }
            Ok(Value::Object(result))
        }
        HostToolOutcome::Failed { message, retryable, .. } => Err(failure(message, retryable)),
        HostToolOutcome::Preview { .. } => Err(broke_the_contract(host_id, tool, HostPhase::Execute)),
    }
}

/// The pictures an app's answer shows the model (`HostToolOutcome::Done::images`).
pub fn approved_pictures(outcome: &HostToolOutcome) -> Vec<String> {
    match outcome {
        HostToolOutcome::Done { images, .. } => images.clone(),
        _ => Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn done(content: &str, data: Option<Value>) -> HostToolOutcome {
        HostToolOutcome::Done { content: content.into(), summary: Some("2 件".into()), sources: vec![json!({"path": "/a"})], images: vec!["QUJD".into()], data, files: Vec::new() }
    }

    /// The card's result keeps what the model reads beside the fields of the
    /// screen, whichever the app gave; a failure and an answer of the wrong kind
    /// are errors.
    #[test]
    fn an_approved_answer_keeps_the_words_for_the_model_beside_the_screens_fields() {
        let with_fields = approved_outcome("app", "list_files", done("a.txt\nb.txt", Some(json!({"raw": {"files": ["a.txt"]}, "file_count": 2})))).unwrap();
        assert_eq!(with_fields, json!({"status": "executed", "action": "list_files", "context": "a.txt\nb.txt", "summary": "2 件", "sources": [{"path": "/a"}], "raw": {"files": ["a.txt"]}, "file_count": 2}));
        let plain = approved_outcome("app", "list_files", done("a.txt", None)).unwrap();
        assert_eq!(plain, json!({"status": "executed", "action": "list_files", "context": "a.txt", "summary": "2 件", "sources": [{"path": "/a"}]}));
        // The app's own words for what it did stay; a field named `context` is not
        // what the model reads when the answer has words.
        let own = approved_outcome("app", "save", done("保存しました", Some(json!({"status": "saved", "action": "write_file", "summary": "1 件", "context": "FIELD", "sources": []})))).unwrap();
        assert_eq!((own["status"].as_str(), own["action"].as_str(), own["summary"].as_str(), own["context"].as_str()), (Some("saved"), Some("write_file"), Some("1 件"), Some("保存しました")));
        assert_eq!(own["sources"], json!([]));
        // No words: the fields alone, as they were.
        let silent = approved_outcome("app", "save", HostToolOutcome::Done { content: " ".into(), summary: None, sources: Vec::new(), images: Vec::new(), data: Some(json!({"saved": 1})), files: Vec::new() }).unwrap();
        assert_eq!(silent, json!({"status": "executed", "action": "save", "saved": 1}));

        assert_eq!(approved_pictures(&done("x", None)), ["QUJD"]);
        assert!(approved_pictures(&HostToolOutcome::failed("no", true)).is_empty());
        let failed = approved_outcome("app", "save", HostToolOutcome::failed("disk full", false)).unwrap_err();
        assert!(failed.message.contains("disk full"));
        let card = ApprovalCard { title: "t".into(), summary: "s".into(), preview: None, approval_key: None, kind: None, fields: None };
        assert!(approved_outcome("app", "save", HostToolOutcome::Preview { card, operation_ref: None }).is_err());
    }
}

#[cfg(all(test, feature = "ts"))]
mod ts_tests {
    use super::*;
    use ts_rs::TS;

    #[test]
    fn the_types_say_what_a_call_changes() {
        let decl = HostToolSpec::decl(&ts_rs::Config::new());
        assert!(decl.contains("target_args?") && decl.contains("family?") && decl.contains("drafts?: boolean"), "{decl}");
    }

    /// The TypeScript of the wire between a turn and the app that calls it
    /// (`apps/chat-types/src/hostTools.generated.ts`): with `AI_CHAT_WRITE_GENERATED`
    /// set this test writes it, and either way it fails when the file on disk
    /// is not what the types say.
    #[test]
    fn the_frontend_types_are_generated_from_the_card() {
        let cfg = ts_rs::Config::new().with_large_int("number");
        let exported = |declaration: String| match declaration.strip_prefix("type ") {
            Some(rest) => format!("export type {rest}\n\n"),
            None => format!("{}\n\n", declaration.replacen("\ntype ", "\nexport type ", 1)),
        };
        let mut out = String::from(
            "// Made from apps/backend-rs/host-contract/src/contract.rs by its test\n\
             // `the_frontend_types_are_generated_from_the_card`. Not to be edited:\n\
             // in apps/backend-rs run `AI_CHAT_WRITE_GENERATED=1 cargo test -p ai-host-contract --features ts -- the_frontend_types` and commit it.\n\n",
        );
        for declaration in [
            CardFormat::decl(&cfg),
            CardPreview::decl(&cfg),
            ApprovalCard::decl(&cfg),
            HostApproval::decl(&cfg),
            Sources::decl(&cfg),
            HostToolSpec::decl(&cfg),
            HostPhase::decl(&cfg),
            HostToolCall::decl(&cfg),
            HostToolOutcome::decl(&cfg),
        ] {
            out.push_str(&exported(declaration));
        }
        let out = out.trim_end().to_string() + "\n";
        crate::testing::settle_generated(&crate::testing::chat_types_dir(), "hostTools.generated.ts", &out);
    }
}
