//! What a chat host answers to the chat's screen, besides the conversations
//! (`conversations`): the model menu and the status behind it, the user's own
//! instructions, and the words a recording became. The chat (`apps/chat-ui`)
//! and the SDK that serves it for another app (`apps/chat-sdk-ts`) read
//! these; the TypeScript is written by this crate's test (`chatApi.generated.ts`
//! of `apps/chat-types`), so the chat owns the shape and an app that hosts
//! the chat answers it.

use ai_contract::thinking::{ThinkingLevel, ThinkingSupport};
use serde::{Deserialize, Serialize};

/// What a menu entry is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum ChatModelKind {
    /// A row of AI-Router's table.
    Row,
    /// Rows AI-Router's administrator declared to be one model.
    Bundle,
}

/// One LLM row, or one bundle of rows, as the chat's model menu reads it from
/// the status (`AiStatus`, what `ChatTransport.fetchStatus` answers).
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub struct ChatModelRow {
    pub id: String,
    pub label: String,
    /// A bundle's entry takes the kind's name, `bundle`, for its provider.
    pub provider: String,
    /// A bundle's: its first available member's model.
    pub model: String,
    /// A bundle's: empty (its members are on groups of their own).
    pub group: String,
    pub kind: ChatModelKind,
    /// A bundle's members, by row id, in the order they are tried; empty
    /// for a row.
    pub members: Vec<String>,
    pub chat_default: bool,
    /// Whether the row's server answered the last round; null is not asked
    /// yet. A row whose server was found down is not listed at all
    /// (`chat_model_rows`).
    pub reachable: Option<bool>,
    /// How the model thinks (chat-features-2026-10-22.md T): the row's own
    /// setting, else what its server said. The chat offers "off" for a
    /// `toggle` row only; null is not asked yet.
    pub thinking: Option<ThinkingSupport>,
    /// The depths the user may choose from on this row (the admin's list,
    /// where a depth is sent at all); empty = the user does not choose.
    pub thinking_levels: Vec<ThinkingLevel>,
    /// The row's own depth, when it is one of `thinking_levels`: the chat
    /// checks it until the user picks one. Null: the server's default, or
    /// not one of the choices.
    pub thinking_level: Option<ThinkingLevel>,
    /// Whether the model takes images (its server, else the row); null is
    /// not asked yet.
    pub images: Option<bool>,
    /// The window the admin wrote on the row, in tokens (the gauge's own
    /// answer is the server's, while the call runs); null where none is
    /// written. A bundle's: the shortest of its members', null when one of
    /// them has none.
    pub context_length: Option<u64>,
    /// Where the row's server is: an admin's only (SR-51).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub url: Option<String>,
}

/// What the chat's screen asks first (`ChatTransport.fetchStatus`): the models
/// it may offer, and whether it can hear and speak. What the chat can do is
/// the chat server's capabilities (`ChatTransport.fetchCapabilities`).
#[derive(Debug, Serialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub struct AiStatus {
    /// `online`.
    pub status: &'static str,
    pub models: AiModels,
    /// Whether the composer's microphone can be used: voice input is on and
    /// the whisper service was not found down (chat-media-input-2026-10-24.md).
    /// Whether the page is a secure context is the browser's to say.
    pub voice_input: bool,
    /// Whether answers can be read aloud: a `tts` row answers. With
    /// `voice_input`, what opens the spoken conversation
    /// (ai-feature-availability-2026-10-27.md).
    pub speech_output: bool,
    /// Whether the call can be a full-duplex dialogue with a speech-to-speech model
    /// (AI-Router serves `dialogue` and the setting is on): the call then needs neither
    /// `voice_input` nor `speech_output` (voice-call-dialogue-2026-11-21.md).
    pub dialogue: bool,
    /// Whether the chat has its browser (the `browser_*` tools and the live view of
    /// a conversation's page): the setting is on, the machine has the browser and
    /// users sign in (browser-server-chromium-2026-11-29.md).
    pub browser: bool,
}

#[derive(Debug, Serialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub struct AiModels {
    pub chat: ChatModelState,
}

/// The chat's default row (`disabled` / `none` without one), and every row
/// the model menu offers.
#[derive(Debug, Serialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "ts", ts(optional_fields))]
pub struct ChatModelState {
    pub provider: String,
    pub model: String,
    /// Where the default row's server is: the admin's.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    pub available: Vec<ChatModelRow>,
}

/// What the box gets.
#[derive(Debug, Serialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub struct VoiceTranscript {
    pub text: String,
    /// The language whisper heard, as it names it (`ja`, `en`); empty when it did not say.
    pub language: String,
}

/// The caller's instructions as the settings page shows them.
#[derive(Debug, Serialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub struct ChatPreferences {
    /// Empty: none.
    pub custom_instructions: String,
    /// Off: the admin took the feature out, and no turn uses them.
    pub enabled: bool,
    pub max_chars: usize,
    /// What the model is given for them, after the rules (empty for none).
    pub prompt_section: String,
}

#[derive(Debug, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub struct ChatPreferencesUpdate {
    pub custom_instructions: String,
}

/// A note the chat remembers of the user (chat-design-memory-schedule-2026-11-23.md M1).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub struct ChatMemory {
    pub id: String,
    pub text: String,
    pub created_at: i64,
    pub updated_at: i64,
}

/// The caller's notes, oldest first, and whether the chat uses them.
#[derive(Debug, Serialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub struct ChatMemories {
    pub memories: Vec<ChatMemory>,
    /// The user's own switch: off, no turn carries or adds to them.
    pub enabled: bool,
    /// Off: the admin took the feature out.
    pub allowed: bool,
    /// The longest a note may be, and the most they may hold together.
    pub max_chars: usize,
    pub max_total_chars: usize,
}

/// A note the user writes themselves.
#[derive(Debug, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub struct ChatMemoryInput {
    pub text: String,
}

/// A schedule of the user's (chat-design-memory-schedule-2026-11-23.md S1): what
/// is sent, when, and how its last run went.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub struct ChatSchedule {
    pub id: String,
    /// The conversation the runs answer in.
    pub session_id: String,
    pub title: String,
    pub prompt: String,
    #[cfg_attr(feature = "ts", ts(type = "'once' | 'daily' | 'weekly' | 'hourly'"))]
    pub repeat: String,
    /// `once`: the local date and time (`2026-11-24T07:00`).
    pub at: Option<String>,
    /// `daily`, `weekly`: the local time (`07:00`).
    pub time: Option<String>,
    /// `weekly`: the days, 0 Monday … 6 Sunday.
    pub weekdays: Vec<u8>,
    /// `hourly`: every so many hours.
    pub every_hours: Option<u32>,
    pub time_zone: String,
    /// The model a run asks, an id of the chat's model menu; none: the chat's default.
    pub model_id: Option<String>,
    pub enabled: bool,
    /// When it runs next (unix seconds); none when nothing is due.
    pub next_run_at: Option<i64>,
    pub last_run_at: Option<i64>,
    #[cfg_attr(feature = "ts", ts(type = "'ok' | 'failed' | 'busy' | 'stopped' | null"))]
    pub last_status: Option<String>,
    pub last_error: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    /// The folders a run may write, delete or move in without a click (`/`:
    /// all of them; none: every such change waits for the owner). Everything
    /// else a run does needs no click (schedule-unattended-access-2026-11-28.md).
    pub writable_places: Vec<String>,
}

/// The caller's schedules, the newest first.
#[derive(Debug, Serialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub struct ChatSchedules {
    pub schedules: Vec<ChatSchedule>,
    /// Off: the admin took the feature out (none runs).
    pub allowed: bool,
    /// The most one user keeps.
    pub max: usize,
    /// The admin lets runs skip the click (`ai_chat_full_access_enabled`): off,
    /// every card of a run waits for its owner, whatever the schedule lets.
    pub unattended: bool,
}

/// What a schedule is made or changed with, by the screen or the model's
/// `schedule_create`: the fields its `repeat` needs.
#[derive(Debug, Clone, Default, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "ts", ts(optional_fields))]
pub struct ChatScheduleInput {
    pub title: String,
    pub prompt: String,
    #[cfg_attr(feature = "ts", ts(type = "'once' | 'daily' | 'weekly' | 'hourly'"))]
    pub repeat: String,
    #[serde(default)]
    pub at: Option<String>,
    #[serde(default)]
    pub time: Option<String>,
    #[serde(default)]
    pub weekdays: Option<Vec<u8>>,
    #[serde(default)]
    pub every_hours: Option<u32>,
    pub time_zone: String,
    /// The model a run asks, an id of the chat's model menu. Left out: unchanged
    /// (a new schedule has the chat's default); empty: the chat's default.
    #[serde(default)]
    pub model_id: Option<String>,
    #[serde(default)]
    pub enabled: Option<bool>,
    /// The folders a run may write, delete or move in without a click (`/`:
    /// all). Left out: none for a new schedule, unchanged for one changed.
    #[serde(default)]
    pub writable_places: Option<Vec<String>>,
}

/// The user's switch of the chat's memory.
#[derive(Debug, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub struct ChatMemorySwitch {
    pub enabled: bool,
}
