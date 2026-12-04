// Made from apps/backend-rs/host-contract/src/{chat_api,conversations}.rs and
// apps/backend-rs/contract/src/thinking.rs by the test
// `the_frontend_types_are_generated_from_the_chat_host_answers`. Not to be edited: in
// apps/backend-rs run `AI_CHAT_WRITE_GENERATED=1 cargo test -p ai-host-contract --features ts -- the_frontend_types` and commit it.

export type ThinkingSupport = "toggle" | "always" | "none";

export type ThinkingLevel = "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export type ChatModelKind = "row" | "bundle";

export type ChatModelRow = { id: string, label: string, 
/**
 * A bundle's entry takes the kind's name, `bundle`, for its provider.
 */
provider: string, 
/**
 * A bundle's: its first available member's model.
 */
model: string, 
/**
 * A bundle's: empty (its members are on groups of their own).
 */
group: string, kind: ChatModelKind, 
/**
 * A bundle's members, by row id, in the order they are tried; empty
 * for a row.
 */
members: Array<string>, chat_default: boolean, 
/**
 * Whether the row's server answered the last round; null is not asked
 * yet. A row whose server was found down is not listed at all
 * (`chat_model_rows`).
 */
reachable: boolean | null, 
/**
 * How the model thinks (chat-features-2026-10-22.md T): the row's own
 * setting, else what its server said. The chat offers "off" for a
 * `toggle` row only; null is not asked yet.
 */
thinking: ThinkingSupport | null, 
/**
 * The depths the user may choose from on this row (the admin's list,
 * where a depth is sent at all); empty = the user does not choose.
 */
thinking_levels: Array<ThinkingLevel>, 
/**
 * The row's own depth, when it is one of `thinking_levels`: the chat
 * checks it until the user picks one. Null: the server's default, or
 * not one of the choices.
 */
thinking_level: ThinkingLevel | null, 
/**
 * Whether the model takes images (its server, else the row); null is
 * not asked yet.
 */
images: boolean | null, 
/**
 * The window the admin wrote on the row, in tokens (the gauge's own
 * answer is the server's, while the call runs); null where none is
 * written. A bundle's: the shortest of its members', null when one of
 * them has none.
 */
context_length: number | null, 
/**
 * Where the row's server is: an admin's only (SR-51).
 */
url?: string, };

export type ChatModelState = { provider: string, model: string, 
/**
 * Where the default row's server is: the admin's.
 */
base_url?: string, id?: string, label?: string, group?: string, available: Array<ChatModelRow>, };

export type AiModels = { chat: ChatModelState, };

export type AiStatus = { 
/**
 * `online`.
 */
status: string, models: AiModels, 
/**
 * Whether the composer's microphone can be used: voice input is on and
 * the whisper service was not found down (chat-media-input-2026-10-24.md).
 * Whether the page is a secure context is the browser's to say.
 */
voice_input: boolean, 
/**
 * Whether answers can be read aloud: a `tts` row answers. With
 * `voice_input`, what opens the spoken conversation
 * (ai-feature-availability-2026-10-27.md).
 */
speech_output: boolean, 
/**
 * Whether the call can be a full-duplex dialogue with a speech-to-speech model
 * (AI-Router serves `dialogue` and the setting is on): the call then needs neither
 * `voice_input` nor `speech_output` (voice-call-dialogue-2026-11-21.md).
 */
dialogue: boolean, 
/**
 * Whether the chat has its browser (the `browser_*` tools and the live view of
 * a conversation's page): the setting is on, the machine has the browser and
 * users sign in (browser-server-chromium-2026-11-29.md).
 */
browser: boolean, };

export type VoiceTranscript = { text: string, 
/**
 * The language whisper heard, as it names it (`ja`, `en`); empty when it did not say.
 */
language: string, };

export type ChatPreferences = { 
/**
 * Empty: none.
 */
custom_instructions: string, 
/**
 * Off: the admin took the feature out, and no turn uses them.
 */
enabled: boolean, max_chars: number, 
/**
 * What the model is given for them, after the rules (empty for none).
 */
prompt_section: string, };

export type ChatPreferencesUpdate = { custom_instructions: string, };

export type ChatMemory = { id: string, text: string, created_at: number, updated_at: number, };

export type ChatMemories = { memories: Array<ChatMemory>, 
/**
 * The user's own switch: off, no turn carries or adds to them.
 */
enabled: boolean, 
/**
 * Off: the admin took the feature out.
 */
allowed: boolean, 
/**
 * The longest a note may be, and the most they may hold together.
 */
max_chars: number, max_total_chars: number, };

export type ChatMemoryInput = { text: string, };

export type ChatMemorySwitch = { enabled: boolean, };

export type ChatSchedule = { id: string, 
/**
 * The conversation the runs answer in.
 */
session_id: string, title: string, prompt: string, repeat: 'once' | 'daily' | 'weekly' | 'hourly', 
/**
 * `once`: the local date and time (`2026-11-24T07:00`).
 */
at: string | null, 
/**
 * `daily`, `weekly`: the local time (`07:00`).
 */
time: string | null, 
/**
 * `weekly`: the days, 0 Monday … 6 Sunday.
 */
weekdays: Array<number>, 
/**
 * `hourly`: every so many hours.
 */
every_hours: number | null, time_zone: string, 
/**
 * The model a run asks, an id of the chat's model menu; none: the chat's default.
 */
model_id: string | null, enabled: boolean, 
/**
 * When it runs next (unix seconds); none when nothing is due.
 */
next_run_at: number | null, last_run_at: number | null, last_status: 'ok' | 'failed' | 'busy' | 'stopped' | null, last_error: string | null, created_at: number, updated_at: number, 
/**
 * The folders a run may write, delete or move in without a click (`/`:
 * all of them; none: every such change waits for the owner). Everything
 * else a run does needs no click (schedule-unattended-access-2026-11-28.md).
 */
writable_places: Array<string>, };

export type ChatSchedules = { schedules: Array<ChatSchedule>, 
/**
 * Off: the admin took the feature out (none runs).
 */
allowed: boolean, 
/**
 * The most one user keeps.
 */
max: number, 
/**
 * The admin lets runs skip the click (`ai_chat_full_access_enabled`): off,
 * every card of a run waits for its owner, whatever the schedule lets.
 */
unattended: boolean, };

export type ChatScheduleInput = { title: string, prompt: string, repeat: 'once' | 'daily' | 'weekly' | 'hourly', at?: string, time?: string, weekdays?: Array<number>, every_hours?: number, time_zone: string, 
/**
 * The model a run asks, an id of the chat's model menu. Left out: unchanged
 * (a new schedule has the chat's default); empty: the chat's default.
 */
model_id?: string, enabled?: boolean, 
/**
 * The folders a run may write, delete or move in without a click (`/`:
 * all). Left out: none for a new schedule, unchanged for one changed.
 */
writable_places?: Array<string>, };

export type ChatSession = { id: string, title: string, title_overridden: boolean, model_id: string | null, pinned: boolean, last_prompt_tokens: number | null, last_context_length: number | null, created_at: number, updated_at: number, message_count: number, 
/**
 * First line of the newest visible message, for the list's subtitle.
 */
preview: string | null, 
/**
 * A schedule's run answered in it and the owner has not opened it since
 * (chat-design-memory-schedule-2026-11-23.md S1).
 */
unread: boolean, 
/**
 * The places under which the conversation's cards write, delete or move
 * without a click while the composer asks (absolute paths; `/` is all).
 */
writable_places: Array<string>, };

export type MessageRole = "user" | "assistant" | "system";

export type MessageStatus = "complete" | "streaming" | "stopped" | "error";

export type ChatAttachmentRow = { id: string, position: number, kind: string, name: string, mime: string, size: number, truncated: boolean, 
/**
 * The opening of a text attachment, for the chip in the bubble.
 */
preview: string | null, };

export type GenerationSpeed = { tokens: number, ms: number, };

export type MessageView = { id: string, 
/**
 * The versions of a message of the user's that was edited, oldest first,
 * this one among them; left out when it has one
 * (chat-message-edit-branch-2026-11-30.md).
 */
versions?: Array<string>, seq: number, role: MessageRole, content: string, 
/**
 * How long the thinking was (0 when there was none). Its text comes
 * from `details?part=thinking`.
 */
thinking_chars: number, 
/**
 * The thinking's last line, for the folded card.
 */
thinking_tail: string | null, 
/**
 * The trace, its long strings cut.
 */
tool_trace: Array<Record<string, unknown>> | null, sources: Array<Record<string, unknown>> | null, presented_files: Array<Record<string, unknown>> | null, todos: Array<Record<string, unknown>> | null, status: MessageStatus, created_at: number, updated_at: number, 
/**
 * The endpoint-table row that answered (an assistant message); under a
 * bundle, the member that took the turn.
 */
row_id?: string, 
/**
 * How fast the answer was written, when it was timed (an assistant
 * message).
 */
generation?: GenerationSpeed, attachments: Array<ChatAttachmentRow>, };

export type SessionDetailResponse = { 
/**
 * Oldest first. The newest page, or the page before `before`.
 */
messages: Array<MessageView>, 
/**
 * Older messages remain: ask again with `before` = the first one's id.
 */
has_more: boolean, id: string, title: string, title_overridden: boolean, model_id: string | null, pinned: boolean, last_prompt_tokens: number | null, last_context_length: number | null, created_at: number, updated_at: number, message_count: number, 
/**
 * First line of the newest visible message, for the list's subtitle.
 */
preview: string | null, 
/**
 * A schedule's run answered in it and the owner has not opened it since
 * (chat-design-memory-schedule-2026-11-23.md S1).
 */
unread: boolean, 
/**
 * The places under which the conversation's cards write, delete or move
 * without a click while the composer asks (absolute paths; `/` is all).
 */
writable_places: Array<string>, };

export type MessageDetails = { 
/**
 * `part=thinking`: the first `MAX_THINKING_CHARS` the server kept;
 * `thinking_chars` says how long it was in all.
 */
thinking?: string, thinking_chars?: number, 
/**
 * `part=trace`.
 */
tool_trace: Array<Record<string, unknown>>, };
