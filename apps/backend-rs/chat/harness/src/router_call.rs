//! A step on AI-Router: its compatible API in Anthropic's form
//! (`POST /v1/messages`), with the extension headers of R1 to R3
//! (chat-product-split-2026-11-07.md section 2, C2; the headers are AI-Router's,
//! described in its own repository).
//!
//! `llm-wire`'s Anthropic wire builds the body, converts the messages and the
//! tools, sends the step and reads its answer (`send_message`, the one reader of
//! the stream: chat-product-split-l2b-2026-11-08.md), and binds the thoughts to
//! the row that made them. AI-Router's extensions are spelled by
//! `ai-router-client` (`extensions`), which the wire names none of. What is the
//! chat's here:
//!
//! - who the step is for (`metadata.user_id`, R1): the chat's names of users take
//!   any script, which the header `X-AI-End-User` (ASCII) does not, and the body's
//!   field is read as the same name;
//! - the waits (`X-AI-Wait-Events: 1`, R3): for a slot, for the GPU's turn, for the
//!   model to load, told as AI-Router's `ai_router_wait` events (`stage`: `slot`,
//!   `queue`, `loading`), which the wire hands on as events it does not read
//!   ([`Waits`]). They come before the reply's first piece and again in a later
//!   step of the same stream (a server tool's answer, then the step after it);
//! - the class (`X-AI-Priority`);
//! - the tools whose calls are drafted: the turn's (its apps say which).
//!
//! What the step read is the wire's to take: AI-Router says it in
//! `message_delta` (its `message_start` holds 0 for a row that counts only at
//! the end, which most do). No `max_tokens` is sent: AI-Router reads it as a
//! limit for the row, and the chat's steps have none of their own. What fails is
//! said by AI-Router's code alone, without its address or its message (a reqwest
//! error names the URL it was sending to, and AI-Router's message may say what
//! the step named): the wire hands the failure over apart ([`said`]).

use super::*;
use crate::step_retry::StepFailure;
use ai_contract::lease::LeaseClass;
use ai_contract::thinking::ThinkingMode;
use ai_router_client::extensions::{Extensions, Wait};
use llm_wire::anthropic_compat::{self as ant, MessageCall, MessageError};
use llm_wire::llm::ReplySink;
use llm_wire::openai_compat as oai;
use llm_wire::tool_draft::ToolDraft;
use std::future::Future;

/// How long a streamed step may go without a byte from AI-Router (its answer's
/// head, a wait, a piece) before it is given up; each byte starts it again.
/// AI-Router's longest silent stretch is the wait for its row's model to be free
/// on the GPU and loaded (`MODEL_WAIT`, 600 seconds, then the load), after the
/// wait for a slot, which it tells as it goes and whose own silence (the count
/// ahead not changing) is up to `SLOT_WAIT`, 600 seconds; a step AI-Router will
/// still answer is not cut, and a connection that hangs ends. Not the whole step:
/// a long answer, or a long queue AI-Router tells of, goes on.
pub const ROUTER_IDLE: Duration = Duration::from_secs(900);

/// How long a step that is not streamed may take in all: AI-Router says nothing
/// until it has the whole reply, after its waits (600 and 600 seconds).
const WHOLE_STEP: Duration = Duration::from_secs(1800);

/// What a step asks of AI-Router besides its messages.
#[derive(Debug, Clone, Copy)]
pub struct RouterAsk<'a> {
    /// The request's `model`: the row, or the bundle (one model to a caller),
    /// the turn names.
    pub model: &'a str,
    pub end_user: Option<&'a str>,
    pub class: LeaseClass,
    /// The window the step's usage is counted against.
    pub window: Option<u64>,
    /// How long a streamed step may go without a byte ([`ROUTER_IDLE`]).
    pub idle: Duration,
    /// The tools whose calls are drafted as their arguments stream in.
    pub drafted: &'a Drafted,
}

/// Where a step's pieces go, and the waits AI-Router tells of.
pub trait RouterSink: ReplySink {
    /// AI-Router's `ai_router_wait`: what the step waits for (`wait.stage`), how
    /// many go first (`wait.ahead`), or that this wait is over (`wait.done`).
    fn waiting(&mut self, wait: Wait) -> impl Future<Output = ()> + Send;
}

impl RouterSink for () {
    async fn waiting(&mut self, _: Wait) {}
}

/// Why a request to AI-Router did not get an answer, without the URL a reqwest
/// error names.
fn unreached(error: &reqwest::Error) -> String {
    if error.is_timeout() {
        "AI-Router did not answer in time".to_string()
    } else if error.is_connect() {
        "AI-Router could not be reached".to_string()
    } else {
        "the request to AI-Router failed".to_string()
    }
}

/// AI-Router's code of why not, when it is one: lower-case letters, digits and
/// `_`, 1 to 64 of them (`files_full`, `rate_limited`). What a tool of AI-Router's
/// services tells the model and the logs is this or a word of the chat's own
/// (`http_<status>`, `job_failed`): an AI-Router that is broken or not to be
/// trusted could put an address or a sentence where the code goes.
pub fn plain_code(code: &str) -> Option<&str> {
    (!code.is_empty() && code.len() <= 64 && code.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')).then_some(code)
}

/// The code of AI-Router's error (`{"type": "error", "error": {"code", ...}}`, or
/// the `error` object itself), else its type: never its message, which may say
/// what the step named.
fn code_in(error: &Value) -> Option<String> {
    let error = error.get("error").unwrap_or(error);
    let code = error.get("code").or_else(|| error.get("type")).and_then(Value::as_str)?;
    let code: String = code.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').take(64).collect();
    (!code.is_empty()).then_some(code)
}

fn code_of(body: &str) -> Option<String> {
    code_in(&serde_json::from_str(body).ok()?)
}

/// A step's failure in the chat's words: AI-Router's code, never its message,
/// nor reqwest's words or what could not be read (which may name the URL).
fn said(error: &MessageError) -> String {
    match error {
        MessageError::Unreached(error) => unreached(error),
        MessageError::Silent(idle) => format!("AI-Router said nothing for {} s", idle.as_secs()),
        MessageError::Refused { status, body } => match code_of(body) {
            Some(code) => format!("AI-Router refused the step: HTTP {} {code}", status.as_u16()),
            None => format!("AI-Router refused the step: HTTP {}", status.as_u16()),
        },
        MessageError::BrokeOff(_) => "the stream from AI-Router broke off".to_string(),
        MessageError::Failed(error) => match code_in(error) {
            Some(code) => format!("AI-Router failed the step: {code}"),
            None => "AI-Router failed the step".to_string(),
        },
        // Too long (a stream cut at a limit too), not JSON, not a message.
        MessageError::Unreadable(_) => "AI-Router's answer could not be read".to_string(),
    }
}

/// A step's failure in the chat's words ([`said`]), and whether the same step
/// asked again may pass (chat-upstream-errors-2026-12-09.md): AI-Router not
/// reached, its stream broken off, a proxy before it that could not reach it
/// (502, 503, 504 without AI-Router's code), or AI-Router's code of a failure
/// that may pass (`StepFailure::of_code`). Not a silence of [`ROUTER_IDLE`], an
/// answer that could not be read, or a refusal of the request.
fn failure_of(error: &MessageError) -> StepFailure {
    let said = said(error);
    match error {
        MessageError::Unreached(_) | MessageError::BrokeOff(_) => StepFailure::passing(said, Duration::ZERO),
        MessageError::Refused { status, body } => match code_of(body) {
            None if matches!(status.as_u16(), 502..=504) => StepFailure::passing(said, Duration::ZERO),
            code => StepFailure::of_code(said, code.as_deref()),
        },
        MessageError::Failed(error) => StepFailure::of_code(said, code_in(error).as_deref()),
        MessageError::Silent(_) | MessageError::Unreadable(_) => StepFailure::last(said),
    }
}

/// The step's sink as the wire fills it: AI-Router's waits are events the wire
/// does not read, handed on in their place among the pieces, wherever they come
/// (AI-Router tells the waits of a later step of the same stream too: a
/// server tool's answer, then the model's wait for the step after it).
struct Waits<'a, S> {
    sink: &'a mut S,
}

impl<S: RouterSink> ReplySink for Waits<'_, S> {
    async fn content(&mut self, text: &str) {
        self.sink.content(text).await;
    }

    async fn thinking(&mut self, text: &str) {
        self.sink.thinking(text).await;
    }

    async fn tool_draft(&mut self, draft: &ToolDraft) {
        self.sink.tool_draft(draft).await;
    }

    /// Said before the reply only when the row said it then (an Anthropic row
    /// behind AI-Router); the wire does not hand on AI-Router's 0.
    async fn prompt_read(&mut self, usage: ContextUsage) {
        self.sink.prompt_read(usage).await;
    }

    async fn other_event(&mut self, event: &Value) {
        match Wait::of(event) {
            Some(wait) => self.sink.waiting(wait).await,
            None => self.sink.other_event(event).await,
        }
    }
}

/// One step on AI-Router at `endpoint` (its base URL and the bound AI-Router
/// token): `messages` and `tools` in, the reply out.
/// While streaming, the pieces and the waits go to `sink`, and `stop` ends the
/// step where it is (closing the connection stops the row).
pub async fn call(
    http: &reqwest::Client,
    endpoint: &oai::Endpoint,
    ask: &RouterAsk<'_>,
    messages: &[Value],
    tools: Option<&[Value]>,
    thinking: ThinkingMode,
    stream: bool,
    sink: &mut impl RouterSink,
    stop: impl Future<Output = ()>,
) -> Result<AssistantReply, StepFailure> {
    // The thoughts sent back were made under the name the turn calls
    // (`bind_blocks`): AI-Router keeps the conversation on its row.
    let mut body = ant::build_chat_body_with(&ant::ChatBody { model: ask.model, row: ask.model, messages, tools, max_tokens: None, stream }, ask.drafted);
    if let Some(object) = body.as_object_mut() {
        object.remove("max_tokens");
    }
    ant::apply_thinking(&mut body, thinking, None);
    ant::apply_user(&mut body, ask.end_user);
    let call = MessageCall {
        headers: Extensions { class: Some(ask.class), wait_events: stream }.headers(),
        // A streamed step's head comes with AI-Router's first wait or piece; one
        // that is not streamed says nothing until its reply is whole.
        idle: stream.then_some(ask.idle),
        timeout: (!stream).then_some(WHOLE_STEP),
        window: ask.window,
        drafted: ask.drafted.clone(),
    };
    let answer = ant::send_message(http, endpoint, &body, &call, &mut Waits { sink }, stop).await.map_err(|error| failure_of(&error))?;
    let mut reply = answer.reply;
    ant::bind_blocks(&mut reply, &body, ask.model);
    Ok(AssistantReply::from_wire(reply, ask.window))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What is asked again (chat-upstream-errors-2026-12-09.md): a proxy before
    /// AI-Router that could not reach it, AI-Router's failures that may pass;
    /// not a refusal of the request, nor a silence.
    #[test]
    fn a_failure_is_asked_again_when_it_may_pass() {
        let refused = |status: u16, body: &str| failure_of(&MessageError::Refused { status: reqwest::StatusCode::from_u16(status).unwrap(), body: body.to_string() }).again.is_some();
        assert!(refused(502, ""), "a proxy before AI-Router that could not reach it");
        assert!(refused(504, "<html>gateway</html>"));
        assert!(refused(502, r#"{"type": "error", "error": {"code": "upstream_error"}}"#));
        assert!(refused(503, r#"{"type": "error", "error": {"code": "model_busy"}}"#));
        assert!(!refused(502, r#"{"type": "error", "error": {"code": "upstream_refused"}}"#));
        assert!(!refused(502, r#"{"type": "error", "error": {"code": "upstream_silent"}}"#));
        assert!(!refused(400, ""), "a refusal of the request");
        assert!(!refused(404, r#"{"type": "error", "error": {"code": "model_not_found"}}"#));
        let failed = |code: &str| failure_of(&MessageError::Failed(json!({"type": "error", "error": {"code": code}}))).again.is_some();
        assert!(failed("upstream_error") && failed("rows_busy"));
        assert!(!failed("upstream_refused") && !failed("upstream_silent"));
        assert_eq!(failure_of(&MessageError::Silent(ROUTER_IDLE)).again, None, "a silence of 900 s is not waited out again");
    }

    #[test]
    fn a_code_is_said_only_when_it_is_one() {
        for code in ["files_full", "rate_limited", "job_failed", "http_429", "a"] {
            assert_eq!(plain_code(code), Some(code));
        }
        for not in ["", "Rate_limited", "rate limited", "rate_limited http://127.0.0.1:1/x", "x\u{7}", "コード", &"a".repeat(65)] {
            assert_eq!(plain_code(not), None, "{not:?}");
        }
    }

    #[test]
    fn a_refusal_says_its_code_and_nothing_else() {
        assert_eq!(code_of(r#"{"type": "error", "error": {"type": "rate_limit_error", "code": "too_many_running", "message": "x"}}"#).as_deref(), Some("too_many_running"));
        assert_eq!(code_of(r#"{"type": "error", "error": {"type": "overloaded_error"}}"#).as_deref(), Some("overloaded_error"));
        assert_eq!(code_of(r#"{"type": "error", "error": {"code": "<script>http://x/"}}"#).as_deref(), Some("scripthttpx"));
        assert_eq!(code_of("not json"), None);
    }

    /// Each failure the wire hands over is said in the chat's words: the code
    /// alone, and nothing of the message, the address or what could not be read.
    #[test]
    fn a_failure_is_said_by_its_code_alone() {
        let refused = |status: u16, body: &str| said(&MessageError::Refused { status: reqwest::StatusCode::from_u16(status).unwrap(), body: body.to_string() });
        assert_eq!(refused(429, r#"{"type": "error", "error": {"code": "too_many_running", "message": "at http://127.0.0.1:1/x"}}"#), "AI-Router refused the step: HTTP 429 too_many_running");
        assert_eq!(refused(503, ""), "AI-Router refused the step: HTTP 503", "a body that did not come");
        let failed = said(&MessageError::Failed(json!({"type": "overloaded_error", "code": "rows_busy", "message": "rows_busy at http://127.0.0.1:1/secret"})));
        assert_eq!(failed, "AI-Router failed the step: rows_busy");
        assert_eq!(said(&MessageError::Failed(json!({"message": "say nothing"}))), "AI-Router failed the step");
        assert_eq!(said(&MessageError::Unreadable("error decoding response body from http://127.0.0.1:1/v1/messages".into())), "AI-Router's answer could not be read");
        assert_eq!(said(&MessageError::Silent(Duration::from_secs(900))), "AI-Router said nothing for 900 s");
    }

    /// What a sink is told, in order.
    #[derive(Default)]
    struct Told(Vec<String>);

    impl ReplySink for Told {
        async fn content(&mut self, text: &str) {
            self.0.push(format!("content {text}"));
        }

        async fn thinking(&mut self, text: &str) {
            self.0.push(format!("thinking {text}"));
        }

        async fn other_event(&mut self, event: &Value) {
            self.0.push(format!("other {}", event["type"].as_str().unwrap_or_default()));
        }
    }

    impl RouterSink for Told {
        async fn waiting(&mut self, wait: Wait) {
            self.0.push(format!("wait {:?} {} {}", wait.stage, wait.ahead, wait.done));
        }
    }

    /// AI-Router's waits, among the events the wire hands on, are told wherever
    /// they come: before the reply's first piece and again after it (a later
    /// step of the same stream), each with what it waits for; an event of a
    /// server's own goes on to the sink as it came.
    #[tokio::test]
    async fn a_wait_is_told_before_the_reply_and_after_it() {
        let wait = |stage: &str, ahead: u64, done: bool| json!({"type": "ai_router_wait", "stage": stage, "ahead": ahead, "done": done});
        let mut told = Told::default();
        let mut waits = Waits { sink: &mut told };
        waits.other_event(&wait("slot", 2, false)).await;
        waits.other_event(&wait("slot", 0, true)).await;
        waits.thinking("考える").await;
        waits.other_event(&wait("queue", 1, false)).await;
        waits.other_event(&wait("loading", 0, false)).await;
        waits.content("はい").await;
        waits.other_event(&json!({"type": "server_note"})).await;
        waits.other_event(&json!({"type": "ai_router_wait", "ahead": 3, "done": false})).await;
        assert_eq!(
            told.0,
            ["wait Slot 2 false", "wait Slot 0 true", "thinking 考える", "wait Queue 1 false", "wait Loading 0 false", "content はい", "other server_note", "wait Slot 3 false"],
            "a wait with no stage is the slot's"
        );
    }
}
