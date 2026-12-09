//! The events a turn's loop makes, as serde types that go to JSON as they are
//! (ai-types-turn-events-2026-11-01.md). An app's screen reads them as they
//! come (an app's chat), and AI-Router carries them over its stream under
//! the names of its plan (`router/src/turns/events.rs`). The TypeScript types
//! are made from these by the router's test (`ts` feature), so the screen, the
//! SDK and the loop say the same.
//!
//! A tool's result (`tool_result`, `tool_error`) is `ToolResult`, which has its
//! own `type`; every other event is a [`LoopEvent`]. The closing events
//! (`metadata`, `done`) are the caller's to send, once the turn is over.

use super::*;
use ai_contract::call::ContextUsage;

/// An event of the loop, but a tool's result (`ToolResult`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "ts", ts(optional_fields))]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum LoopEvent {
    /// A piece of the answer that stands (an error told as the answer, the
    /// limit reached).
    Token { content: String },
    /// A piece of a step's text as it streams. The step's `assistant_text` can
    /// still take it back (ai-chat-answer-streaming-2026-09-28.md).
    DraftToken {
        content: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        step: Option<usize>,
    },
    /// A piece of the model's reasoning.
    Thinking {
        content: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        step: Option<usize>,
    },
    /// A file the model is writing: which, how many lines so far, never the text.
    ToolDraft {
        /// The call's slot in the reply.
        index: u64,
        tool: String,
        lines: usize,
        bytes: usize,
        /// The file, once its name has been read in full.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        step: Option<usize>,
    },
    /// A call begins.
    ToolStart {
        tool: String,
        /// The name the screen shows.
        label: String,
        /// The arguments, shortened for the card.
        detail: String,
        call_id: String,
        step: usize,
        /// A sub-agent's call carries the sub-agent's id and name
        /// (`tag_agent`).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        agent_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        agent_label: Option<String>,
    },
    /// Step `step`'s `draft_token`s were not the answer: they leave it, and
    /// this text (unless blank) joins the trace. `discarded` names the
    /// reprompt that threw a finished-looking reply away.
    AssistantText {
        content: String,
        step: usize,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        discarded: Option<String>,
    },
    /// A message the user sent while the turn answered reached the model,
    /// before step `step` (chat-steer-and-stop-restore-2026-11-23.md). `id` is
    /// the screen's own: the screen knows by it which of its messages got in.
    Steer { id: String, content: String, step: usize },
    /// How full the model's window is for step `step`: the gauge replaces its
    /// reading with this. `estimated`: guessed before the step, until the
    /// server says.
    Context {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        step: Option<usize>,
        prompt_tokens: u64,
        completion_tokens: u64,
        /// None: no ring is drawn, rather than a guessed one.
        #[cfg_attr(feature = "ts", ts(optional = false))]
        context_length: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        estimated: Option<bool>,
    },
    /// The turn's list of things to do, as it stands.
    Todo {
        /// `id`, `content`, `status` (`pending`, `in_progress`, `completed`,
        /// `cancelled`) and `priority` (`high`, `medium`, `low`) of each.
        #[cfg_attr(feature = "ts", ts(type = "Array<unknown>"))]
        items: Vec<Value>,
        step: usize,
        call_id: String,
    },
    /// What the turn waits on before its first word, or while a tool runs.
    Status {
        /// `slot_wait`, `queue_wait`, `inference`, `model_loading`,
        /// `model_downloading`, `transcribing`, `step_retry` (the step failed in
        /// a way that may pass and is asked again: chat-upstream-errors-2026-12-09.md).
        stage: String,
        /// `slot_wait`, `queue_wait`: how many calls are ahead.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ahead: Option<usize>,
        /// `model_downloading`: the pulled blob's bytes. `step_retry`: which
        /// retry this is (1 for the first) of `total`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        completed: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        total: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        detail: Option<String>,
        /// `step_retry`: the step asked again. What it streamed (its thinking,
        /// its tool drafts) was not the answer, and leaves the screen.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        step: Option<usize>,
    },
    /// A `task` sub-agent starts. Its tool events come tagged with `agent_id`.
    SubagentStart {
        agent_id: String,
        description: String,
        agent: String,
        model_id: String,
        model_label: String,
        group: String,
        step: usize,
        call_id: String,
    },
    SubagentDone {
        agent_id: String,
        description: String,
        agent: String,
        model_id: String,
        model_label: String,
        report: String,
        steps: usize,
        tool_calls: usize,
        #[cfg_attr(feature = "ts", ts(optional = false))]
        error: Option<String>,
        /// It stopped on a card the user has to answer.
        pending: bool,
        duration_ms: u64,
        step: usize,
        call_id: String,
    },
    /// A long tool (a transcription, a job of AI-Router's) says what it is
    /// waiting on: the running card shows the latest line. `state` says where an
    /// AI-Router job stands in the words of the screen (`queued`, `loading`,
    /// `running`) and `ahead` how many jobs are before a queued one: the screen
    /// has the words for them, and `message` is only what the job itself says
    /// (the percent, its stage) while it runs.
    ToolProgress {
        call_id: String,
        message: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        state: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ahead: Option<usize>,
    },
    /// The app has stored this turn's rows (or named the conversation): the
    /// numbers editing a message needs, and the title it was given. Not made
    /// by the loop: an app that keeps conversations says it; AI-Router, which
    /// keeps none, does not.
    Session {
        session_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        user_seq: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        assistant_seq: Option<i64>,
        /// The rows' ids: a message just sent can be edited, and its answer's
        /// parts opened, without reading the conversation again
        /// (chat-message-edit-branch-2026-11-30.md).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        user_message_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        assistant_message_id: Option<String>,
        /// The row that answers.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        row_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        /// What a camera frame showed, under the marker's id.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        camera: Option<CameraWords>,
    },
    /// The turn's closing event: what the answer cites and shows, and how full
    /// the context is.
    Metadata {
        phase: String,
        #[cfg_attr(feature = "ts", ts(type = "Array<unknown>"))]
        sources: Vec<Value>,
        #[cfg_attr(feature = "ts", ts(type = "Array<unknown>"))]
        presented_files: Vec<Value>,
        #[cfg_attr(feature = "ts", ts(optional = false))]
        context_usage: Option<UsageReading>,
        /// How fast the turn wrote, when it was timed.
        #[cfg_attr(feature = "ts", ts(optional = false))]
        generation: Option<GenerationSpeed>,
    },
    /// The end of the stream. The reader takes it as the end and does not pass it on.
    Done,
}

/// The MIME type of the marker a shared camera frame leaves in a
/// conversation's row in place of the picture. The frontend says the same
/// (`cameraCapture.ts`).
pub const CAMERA_FRAME_MIME: &str = "application/x-camera-frame";

/// The words a camera frame showed, under the id of its marker in the
/// conversation (`Session::camera`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub struct CameraWords {
    pub id: String,
    pub words: String,
}

/// What one step read, as the gauge shows it (`ContextUsage`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub struct UsageReading {
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    #[cfg_attr(feature = "ts", ts(optional = false))]
    pub context_length: Option<u64>,
}

/// How fast a turn's answer was written (chat-generation-speed-2026-11-26.md):
/// the tokens the model wrote while the clock ran and for how long it ran,
/// over the steps that were timed. The clock of a step runs from the first
/// piece of it that came (thinking, text, a file being written) to the end of
/// its call, and stands still while the step waits; the first token of each
/// run is outside it, as it came when the clock started. Queues, loading the
/// model and reading the prompt are before the first piece, so they are not
/// in it. The screen says `tokens / ms` per second.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub struct GenerationSpeed {
    pub tokens: u64,
    pub ms: u64,
}

impl GenerationSpeed {
    /// The fewest milliseconds a step is timed in: a shorter one says no speed
    /// (AI-Router's benchmark does the same, `tokens_per_second`).
    pub const LEAST_MS: u64 = 1;

    /// A step's speed: `written` tokens (the server's count) over `runs` runs
    /// of the clock that came to `ran`. None when nothing was timed: no piece
    /// came, the server did not count, or fewer tokens than runs were written.
    pub fn of_step(written: u64, runs: u64, ran: std::time::Duration) -> Option<Self> {
        let tokens = written.checked_sub(runs).filter(|tokens| *tokens > 0)?;
        let ms = u64::try_from(ran.as_micros().div_ceil(1000)).unwrap_or(u64::MAX);
        (runs > 0 && ran >= std::time::Duration::from_millis(Self::LEAST_MS)).then_some(Self { tokens, ms })
    }

    /// This and `other` together: a turn of several steps, or a turn that
    /// goes on after an answered card.
    pub fn and(self, other: Self) -> Self {
        Self { tokens: self.tokens.saturating_add(other.tokens), ms: self.ms.saturating_add(other.ms) }
    }

    /// `a` and `b`, either of them missing.
    pub fn joined(a: Option<Self>, b: Option<Self>) -> Option<Self> {
        match (a, b) {
            (Some(a), Some(b)) => Some(a.and(b)),
            (a, b) => a.or(b),
        }
    }
}

impl From<ContextUsage> for UsageReading {
    fn from(usage: ContextUsage) -> Self {
        Self { prompt_tokens: usage.prompt_tokens, completion_tokens: usage.completion_tokens, context_length: usage.context_length }
    }
}

impl LoopEvent {
    /// The event as it goes on the stream.
    pub fn into_value(self) -> Value {
        serde_json::to_value(self).unwrap_or_else(|_| json!({}))
    }

    /// The window's gauge, from what a step read.
    pub fn context(step: Option<usize>, usage: ContextUsage, estimated: bool) -> Self {
        Self::Context {
            step,
            prompt_tokens: usage.prompt_tokens,
            completion_tokens: usage.completion_tokens,
            context_length: usage.context_length,
            estimated: estimated.then_some(true),
        }
    }

    /// Only a stage: the others of a status are for the stage that has them.
    pub fn stage(stage: &str) -> Self {
        Self::Status { stage: stage.to_string(), ahead: None, completed: None, total: None, detail: None, step: None }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The events go to JSON with the names and the fields the screens read:
    /// what is left out is left out, and what is `null` is `null`.
    #[test]
    fn the_events_are_the_json_the_screens_read() {
        assert_eq!(LoopEvent::DraftToken { content: "a".into(), step: Some(2) }.into_value(), json!({"type": "draft_token", "content": "a", "step": 2}));
        assert_eq!(LoopEvent::Thinking { content: "t".into(), step: None }.into_value(), json!({"type": "thinking", "content": "t"}));
        assert_eq!(LoopEvent::Done.into_value(), json!({"type": "done"}));
        let usage = ContextUsage { prompt_tokens: 10, completion_tokens: 2, context_length: None };
        assert_eq!(
            LoopEvent::context(Some(1), usage, false).into_value(),
            json!({"type": "context", "step": 1, "prompt_tokens": 10, "completion_tokens": 2, "context_length": null}),
            "no window is `null`, and `estimated` is only said when it is so"
        );
        assert_eq!(LoopEvent::context(None, usage, true).into_value()["estimated"], true);
        assert_eq!(LoopEvent::stage("inference").into_value(), json!({"type": "status", "stage": "inference"}));
        let done = LoopEvent::SubagentDone {
            agent_id: "task-1".into(),
            description: "d".into(),
            agent: "explore".into(),
            model_id: "m".into(),
            model_label: "M".into(),
            report: "r".into(),
            steps: 1,
            tool_calls: 2,
            error: None,
            pending: false,
            duration_ms: 5,
            step: 1,
            call_id: "c".into(),
        }
        .into_value();
        assert!(done["error"].is_null() && done.as_object().unwrap().contains_key("error"), "{done}");
        let read: LoopEvent = serde_json::from_value(done).unwrap();
        assert!(matches!(read, LoopEvent::SubagentDone { tool_calls: 2, .. }));
    }

    /// A step is timed from its first piece: the first token of each run of
    /// the clock is outside it, and a step with nothing timed says nothing.
    #[test]
    fn a_steps_speed_leaves_out_the_first_token_of_each_run() {
        use std::time::Duration;
        assert_eq!(GenerationSpeed::of_step(81, 1, Duration::from_millis(1400)), Some(GenerationSpeed { tokens: 80, ms: 1400 }));
        assert_eq!(GenerationSpeed::of_step(10, 2, Duration::from_micros(200_400)), Some(GenerationSpeed { tokens: 8, ms: 201 }), "two runs, and the milliseconds rounded up");
        assert_eq!(GenerationSpeed::of_step(1, 1, Duration::from_millis(50)), None, "one token is not a speed");
        assert_eq!(GenerationSpeed::of_step(0, 1, Duration::from_millis(50)), None, "the server did not count");
        assert_eq!(GenerationSpeed::of_step(30, 0, Duration::ZERO), None, "no piece came");
        assert_eq!(GenerationSpeed::of_step(30, 1, Duration::from_micros(900)), None, "under a millisecond");
        let a = GenerationSpeed { tokens: 80, ms: 1400 };
        let b = GenerationSpeed { tokens: 20, ms: 600 };
        assert_eq!(GenerationSpeed::joined(Some(a), Some(b)), Some(GenerationSpeed { tokens: 100, ms: 2000 }));
        assert_eq!(GenerationSpeed::joined(None, Some(b)), Some(b));
        assert_eq!(GenerationSpeed::joined(None, None), None);
    }
}
