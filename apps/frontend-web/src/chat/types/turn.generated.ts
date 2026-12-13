// Made from apps/backend-rs/harness/src/wire.rs, apps/backend-rs/server/src/turns/wire.rs and
// apps/backend-rs/host-contract/src/turn_api.rs
// by the test `the_frontend_types_are_generated_from_the_turn_wire`. Not to be edited: in
// apps/backend-rs run `AI_CHAT_WRITE_GENERATED=1 cargo test -p ai-chat-server --lib -- the_frontend_types` and commit it.

import type { GenerationSpeed, ThinkingLevel } from './chatApi.generated';
import type { ApprovalCard, HostToolCall, HostToolOutcome, HostToolSpec } from './hostTools.generated';

// ---- What the loop makes (the screen of an app that runs the loop itself reads these as they are).

/**
 * A summary the turn made: the caller keeps it and sends it back as the
 * turn body's `summary`, with the messages after the first `summarized`.
 */
export type Compaction = { summary: string, 
/**
 * How many of the turn's earlier messages it covers, from the first.
 */
summarized: number, };

export type LeaseClass = "interactive" | "user_job" | "batch";

export type ToolEventKind = "tool_result" | "tool_error";

export type ToolResultFields = { type: ToolEventKind, tool: string, call_id: string, step: number, content: string, summary?: string, error?: string, retryable?: boolean, detail?: string, duration_ms?: number, source_count?: number, file_count?: number, unit_count?: number, mode?: string, sources?: Array<unknown>, images?: Array<unknown>, pending_operation?: unknown, 
/**
 * Set when the pending operation ran without the user's click:
 * `full_access` or `always` (chat-agent-upgrade-2026-09-20.md).
 */
auto_approved?: string, operation_result?: unknown, raw?: unknown, 
/**
 * A sub-agent's call carries the sub-agent's id and name (`tag_agent`).
 */
agent_id?: string, agent_label?: string, };

export type ToolResult = ToolResultFields & Partial<JobPayload & UploadsPayload & CodePayload & FramesPayload & PresentedPayload & SimulationPayload & BrowserPayload & GeneratedPayload>;

export type JobPayload = { source_label?: string, model_id?: string, scale?: number, target_format?: string, 
/**
 * Whether the first job's outputs go into the app (`save_to_app` of the
 * job's row) or are a download only.
 */
save_to_app?: boolean, output_filename?: string, 
/**
 * The first job's id, which the trace's card follows (an upscale's
 * progress).
 */
job_id?: string, jobs: Array<unknown>, };

export type UploadsPayload = { uploaded: Array<unknown>, uploaded_count: number, };

export type CodePayload = { 
/**
 * The code `run_code` ran, so the screen can show what was executed.
 */
code: string, 
/**
 * Pictures it drew, as rows pointing at the conversation's attachment
 * store. The bytes never ride in the trace: a JSON column over
 * `MAX_JSON_CHARS` is dropped whole on the way into SQLite.
 */
figures: Array<unknown>, 
/**
 * The other files it left (a deck, a sheet, a PDF), as rows of the
 * conversation's files: the conversation takes them in as the call ends,
 * as any tool's `generated` (chat-turn-fits-window-2026-11-30.md).
 */
generated: Array<unknown>, 
/**
 * Whether its outputs go into the app (a card asks), when they were
 * asked to.
 */
save_to_app?: boolean, };

export type FramesPayload = { figures: Array<unknown>, };

export type PresentedPayload = { presented_files: Array<unknown>, };

export type SimulationPayload = { 
/**
 * `id`, `title`, `size` of the page the conversation holds.
 */
simulation: unknown, };

export type BrowserPayload = { 
/**
 * `{ url, title, screenshot_id }` of the browser viewport after the action.
 */
browser_screen: unknown, };

export type GeneratedPayload = { generated: Array<unknown>, };

export type UsageReading = { prompt_tokens: number, completion_tokens: number, context_length: number | null, };

export type CameraWords = { id: string, words: string, };

export type LoopEvent = { "type": "token", content: string, } | { "type": "draft_token", content: string, step?: number, } | { "type": "thinking", content: string, step?: number, } | { "type": "tool_draft", 
/**
 * The call's slot in the reply.
 */
index: number, tool: string, lines: number, bytes: number, 
/**
 * The file, once its name has been read in full.
 */
target?: string, step?: number, } | { "type": "tool_start", tool: string, 
/**
 * The name the screen shows.
 */
label: string, 
/**
 * The arguments, shortened for the card.
 */
detail: string, call_id: string, step: number, 
/**
 * A sub-agent's call carries the sub-agent's id and name
 * (`tag_agent`).
 */
agent_id?: string, agent_label?: string, } | { "type": "assistant_text", content: string, step: number, discarded?: string, } | { "type": "steer", id: string, content: string, step: number, } | { "type": "context", step?: number, prompt_tokens: number, completion_tokens: number, 
/**
 * None: no ring is drawn, rather than a guessed one.
 */
context_length: number | null, estimated?: boolean, } | { "type": "todo", 
/**
 * `id`, `content`, `status` (`pending`, `in_progress`, `completed`,
 * `cancelled`) and `priority` (`high`, `medium`, `low`) of each.
 */
items: Array<unknown>, step: number, call_id: string, } | { "type": "status", 
/**
 * `slot_wait`, `queue_wait`, `inference`, `model_loading`,
 * `model_downloading`, `transcribing`, `step_retry` (the step failed in
 * a way that may pass and is asked again: chat-upstream-errors-2026-12-09.md).
 */
stage: string, 
/**
 * `slot_wait`, `queue_wait`: how many calls are ahead.
 */
ahead?: number, 
/**
 * `model_downloading`: the pulled blob's bytes. `step_retry`: which
 * retry this is (1 for the first) of `total`.
 */
completed?: number, total?: number, detail?: string, 
/**
 * `step_retry`: the step asked again. What it streamed (its thinking,
 * its tool drafts) was not the answer, and leaves the screen.
 */
step?: number, } | { "type": "subagent_start", agent_id: string, description: string, agent: string, model_id: string, model_label: string, group: string, step: number, call_id: string, } | { "type": "subagent_done", agent_id: string, description: string, agent: string, model_id: string, model_label: string, report: string, steps: number, tool_calls: number, error: string | null, 
/**
 * It stopped on a card the user has to answer.
 */
pending: boolean, duration_ms: number, step: number, call_id: string, } | { "type": "tool_progress", call_id: string, message: string, 
/**
 * `queued`, `loading`, `running`: where an AI-Router job stands; the screen has
 * the words for them (`message` is what the job itself says while it runs).
 */
state?: string, 
/**
 * How many jobs are before a queued one.
 */
ahead?: number, } | { "type": "session", session_id: string, user_seq?: number, assistant_seq?: number, 
/**
 * The rows' ids: a message just sent can be edited, and its answer's
 * parts opened, without reading the conversation again
 * (chat-message-edit-branch-2026-11-30.md).
 */
user_message_id?: string, assistant_message_id?: string, 
/**
 * The row that answers.
 */
row_id?: string, title?: string, 
/**
 * What a camera frame showed, under the marker's id.
 */
camera?: CameraWords, } | { "type": "metadata", phase: string, sources: Array<unknown>, presented_files: Array<unknown>, context_usage: UsageReading | null, generation: GenerationSpeed | null, } | { "type": "done" };

/** Everything the loop makes: a tool's result and the other events. */
export type ScreenEvent = LoopEvent | ToolResult;

// ---- What the chat server sends of a turn (`GET /v1/turns/{id}/stream`).

export type Question = { question: string, 
/**
 * A short heading for the card (`形式`, `保存先`).
 */
header?: string, 
/**
 * None: the free text is the answer.
 */
options?: Array<QuestionOption>, multi_select?: boolean, 
/**
 * The answer is a place in storage, chosen from the folder tree.
 */
pick?: Pick, };

export type QuestionOption = { label: string, description?: string, };

export type Pick = "folder" | "file";

export type QuestionAnswer = { selected: Array<string>, text: string, path: string, };

export type FileObject = { id: string, 
/**
 * Always `file`.
 */
object: "file", bytes: number, created_at: number, expires_at: number, filename: string, 
/**
 * `input` (the caller's upload) or `output` (what a tool made).
 */
purpose: "input" | "output", 
/**
 * The type found in the bytes (an upload's), or the one the tool gave, held
 * to one type.
 */
mime_type: string, 
/**
 * `image`, `audio`, `video`, `text` or `document`.
 */
kind: "image" | "audio" | "video" | "text" | "document", 
/**
 * The SHA-256 of the content, in hex.
 */
sha256: string, };

export type TurnStatus = "done" | "stopped" | "waiting_approval" | "waiting_answer" | "failed";

export type OperationStatus = "executed" | "failed";

export type TurnEvent = { "type": "turn_started", turn_id: string, model: string, row: string, class: LeaseClass, } | { "type": "content", content: string, step?: number, } | { "type": "host_tool_call" } & HostToolCall | { "type": "approval_required", operation_id: string, kind: string, approval_key: string, card: ApprovalCard, } | { "type": "ask_user", operation_id: string, questions: Array<Question>, card: ApprovalCard, } | { "type": "operation_done", operation_id: string, status: OperationStatus, error?: string, } | { "type": "files", files: Array<FileObject>, not_kept: Array<string>, } | { "type": "error", code: string, message: string, } | { "type": "turn_end", status: TurnStatus, answer: string, thinking: string, 
/**
 * What this turn adds to what the model reads next time, in the order
 * it read it (user message, calls with their thinking signatures,
 * results, the answer). Kept and sent back as it is.
 */
transcript_append: Array<unknown>, 
/**
 * The cards that wait for an answer.
 */
operations: Array<string>, sources: Array<unknown>, presented_files: Array<unknown>, todos: Array<unknown>, context_usage: UsageReading | null, 
/**
 * How fast the turn wrote, when it was timed.
 */
generation: GenerationSpeed | null, 
/**
 * The row that answered.
 */
row: string, 
/**
 * The summary the turn made of the conversation's older part, which
 * the caller keeps and sends back as `summary`
 * (chat-context-compaction-2026-12-13.md).
 */
compaction?: Compaction, };

export type ToolEndKind = "tool_end";

export type ToolEndFields = { type: ToolEndKind, ok: boolean, tool: string, call_id: string, step: number, content: string, summary?: string, error?: string, retryable?: boolean, detail?: string, duration_ms?: number, source_count?: number, file_count?: number, unit_count?: number, mode?: string, sources?: Array<unknown>, images?: Array<unknown>, auto_approved?: string, operation_result?: unknown, raw?: unknown, agent_id?: string, agent_label?: string, };

export type ToolEnd = ToolEndFields & Partial<JobPayload & UploadsPayload & CodePayload & FramesPayload & PresentedPayload & SimulationPayload & BrowserPayload & GeneratedPayload>;

/** An event of the stream, but for the number every one has. The loop's `tool_result` and `tool_error`, `draft_token` and `token` are `tool_end` and `content` here, and `metadata`, `done` and `session` are not sent. */
export type TurnStreamEvent = (
    | TurnEvent
    | ToolEnd
    | Extract<LoopEvent, { type: 'thinking' | 'tool_draft' | 'tool_start' | 'tool_progress' | 'assistant_text' | 'steer' | 'context' | 'todo' | 'status' | 'subagent_start' | 'subagent_done' }>
) & { seq: number };

// ---- What a caller sends.

export type AppRules = { 
/**
 * The first sentence: who the assistant is. Left out, the router's own.
 */
identity?: string, 
/**
 * Lines (without their dash) among the rules of the tools.
 */
rules: Array<string>, 
/**
 * Lines with the warnings about untrusted data.
 */
cautions: Array<string>, 
/**
 * Lines in the prompt of a task's child.
 */
child_rules: Array<string>, 
/**
 * Lines the app puts under a tool's own guide, by the tool's name: the
 * model reads them only where it reads the tool's guide (the prompt of a
 * turn that has the tool up front, and the answer that loads it), so a
 * turn that never uses the tool does not carry them
 * (chat-design-memory-schedule-2026-11-23.md). An app's tool that is not
 * up front has its lines here (chat-tools-on-demand-2026-11-30.md).
 */
tool_guides?: { [key in string]?: Array<string> }, };

export type Input = { text?: string, 
/**
 * Ids of the chat's files kept for the token (`/v1/files`, C4).
 */
files?: Array<string>, 
/**
 * The app's lines about the message (when it was sent,
 * chat-design-memory-schedule-2026-11-23.md T1), put at its head, outside
 * the label of the user's own words. Kept in the record with the message.
 */
notes?: Array<string>, };

export type Decision = { operation_id: string, 
/**
 * `approved`, `rejected`, `answered` or `skipped`.
 */
outcome: 'approved' | 'rejected' | 'answered' | 'skipped', 
/**
 * A question's answers, one for each of its questions.
 */
answers?: Array<QuestionAnswer>, };

export type TurnBody = { 
/**
 * The model to call: a row's id or a bundle's name of AI-Router's.
 */
model: string, 
/**
 * What the turns before this one added (`transcript_append`), in order,
 * as the caller kept them. Sent back as they came.
 */
messages?: Array<unknown>, input?: Input, 
/**
 * The caller's tools.
 */
tools?: Array<HostToolSpec>, 
/**
 * Which built-in tools this turn may use, within what the token allows:
 * providers (`builtin:web`, `mcp:<server>`) and tool names. Not given: all
 * the token allows. An empty list: none.
 */
builtin?: Array<string>, 
/**
 * `ask` (the default) or `full`.
 */
approval_mode?: 'ask' | 'full', 
/**
 * The approval keys the user answered "always allow" for.
 */
always_allow?: Array<string>, 
/**
 * The app's instructions to the model: they stand where the user's own
 * instructions do, below the rules.
 */
instructions?: string, 
/**
 * What the app remembers of the user, one note a line (`[<id>] <text>`):
 * the turn carries it as `<user_memory>`, below the user's instructions
 * (chat-design-memory-schedule-2026-11-23.md M1).
 */
memory?: string,
/**
 * A summary of the conversation before `messages`, which the model reads
 * in place of it (chat-context-compaction-2026-12-13.md).
 */
summary?: string,
/**
 * How many of the first `messages` are past the caller's limit of the
 * history: the turn summarizes them with `summary` rather than send them.
 */
held_back?: number,
/**
 * The app's rules (who the assistant is, how its tools are used): among
 * the turn's own rules, above `instructions`.
 */
app_prompt?: AppRules, 
/**
 * Who the turn is for, in the caller's words: the cards and the turn's
 * fairness are kept apart for each.
 */
end_user?: string, language?: 'ja' | 'en', 
/**
 * The class: `interactive` or `user_job` (`batch` is refused).
 */
priority?: 'interactive' | 'user_job', thinking?: boolean, thinking_level?: ThinkingLevel, 
/**
 * How the user answered the card that stopped the turn before (only in a
 * decision).
 */
decision?: Decision, };

export type HostResult = { call_id: string, outcome: HostToolOutcome, };

export type HostResultAnswer = { turn_id: string, call_id: string, 
/**
 * Always `true`: a call that was not waiting is a 404.
 */
accepted: boolean, };

export type StopAnswer = { turn_id: string, 
/**
 * Whether the turn was running (it had ended already when not).
 */
stopped: boolean, };
