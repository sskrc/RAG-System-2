//! The call mode's full-duplex dialogue (voice-call-dialogue-2026-11-21.md): the page's call talks
//! to a speech-to-speech model (haru-server's Haru-4B) through AI-Router's `GET /v1/dialogue`
//! (dialogue-haru-2026-11-21.md, haru-server.md of AI-Router; the backend is sskrc/haru-server).
//!
//! The door is `api::ai_chat_dialogue`, a WebSocket; this is what runs behind it, over channels,
//! so the relay is tested without one. It is a relay, not a proxy: the page's first message is
//! `{"type":"start","language":"ja"}` and nothing else of it reaches the router (the `card` is made
//! here from the `ai_chat_dialogue_*` settings; the chat's system prompt and its tools are not told
//! to the model, which neither follows instructions nor calls tools). What the router says
//! (`wait`, `ready`, `text`, `error`, `end`, and the frames of the model's voice) goes to the page
//! unchanged, and what the page says (the frames of the user's voice, `end`) goes to the router,
//! after the length of each frame is checked: a frame of another length is `error` (`invalid`) and
//! the end, nothing is cut or padded.
//!
//! The model's words (`text`) are kept as they come, and when the call ends, by whatever means (the
//! page left, the login ended, the router ended it), they are written into the conversation: a
//! hidden user row that says a call was made (a row of an assistant that follows no user row would
//! break the next turn's history for some providers) and an assistant row with the transcript,
//! its `row_id` being [`DIALOGUE_ROW`], which is how the page shows it came from a call. The user's
//! own voice is not turned into words by this mode, so it is not in the conversation.

use super::*;
use ai_router_client::dialogue::{Control, Start, FRAME_BYTES, LANGUAGES, START_WAIT_SECONDS};
use ai_router_client::{DialogueEvent, DialogueOptions};
use futures::StreamExt;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

/// The `row_id` of the assistant message a call leaves in the conversation.
pub(crate) const DIALOGUE_ROW: &str = "dialogue";

/// What the hidden user row says to the model that reads the conversation afterwards.
const CALL_NOTE: &str = "(利用者は音声で通話した。この通話では利用者の声は文字にされていない。次の発言は、通話の中でのあなたの発言の記録。)";

/// The users with a dialogue open: one each.
#[derive(Default)]
pub(super) struct DialogueCalls {
    running: crate::common::keyed_locks::KeyedLocks<u32>,
}

/// Why a dialogue was not opened: said before the WebSocket is upgraded.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum DialogueRefusal {
    /// The setting is off, or AI-Router serves no `dialogue`.
    Unavailable,
    /// The conversation is not the caller's, or is not there.
    SessionNotFound,
    /// This user's other call is still open.
    Busy,
}

/// What a message of the page or the router is, on the channels between the door and the relay.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Wire {
    Text(String),
    Binary(Vec<u8>),
}

/// Whether the call is offered: the setting is on and AI-Router serves the kind
/// (`/ai/status`'s `dialogue`).
pub(super) fn dialogue_available(state: &ServerChat) -> bool {
    state.settings.current().ai_chat_dialogue_enabled && state.liveness.router().serves(ai_contract::ai_services::ServiceKind::Dialogue)
}

/// The place of a dialogue, taken before the upgrade: it is held until the call ends.
pub(crate) struct DialogueTicket {
    session_id: String,
    _one_at_a_time: tokio::sync::OwnedMutexGuard<()>,
}

/// Everything that is refused with a status, before the upgrade.
pub(crate) fn reserve_dialogue(state: &ServerChat, uid: u32, session_id: &str) -> Result<DialogueTicket, DialogueRefusal> {
    if !dialogue_available(state) {
        return Err(DialogueRefusal::Unavailable);
    }
    match state.app.ai_chat_store.get_session(session_id, uid) {
        Ok(Some(_)) => {}
        Ok(None) => return Err(DialogueRefusal::SessionNotFound),
        Err(error) => {
            tracing::warn!(%error, uid, "AI chat dialogue: the conversation could not be read");
            return Err(DialogueRefusal::SessionNotFound);
        }
    }
    let Some(one_at_a_time) = state.chat.dialogue_calls.running.try_lock(uid) else {
        return Err(DialogueRefusal::Busy);
    };
    Ok(DialogueTicket { session_id: session_id.to_string(), _one_at_a_time: one_at_a_time })
}

/// What the page's `start` says (`language` is the only thing of it that is read).
#[derive(serde::Deserialize)]
struct PageStart {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    language: Option<String>,
}

/// The first message of the page, read: its `language` (none: Japanese), or why it is not a `start`.
fn read_page_start(text: &str) -> Result<String, &'static str> {
    let start: PageStart = serde_json::from_str(text).map_err(|_| "the first message is not a start")?;
    if start.kind != "start" {
        return Err("the first message is not a start");
    }
    match start.language.as_deref().map(str::trim).filter(|language| !language.is_empty()) {
        None => Ok("ja".to_string()),
        Some(language) if LANGUAGES.contains(&language) => Ok(language.to_string()),
        Some(_) => Err("the language is not one the model speaks"),
    }
}

/// The router's `start`, made from the settings: the card of the model, the voice. A setting that
/// is empty leaves its field out.
pub(crate) fn start_from_settings(settings: &crate::common::settings::Settings, language: &str) -> Start {
    let field = |text: &str| Some(text.trim().to_string()).filter(|text| !text.is_empty());
    let mut start = Start::default();
    start.card.language = Some(language.to_string());
    start.card.persona = field(&settings.ai_chat_dialogue_persona);
    start.card.name = field(&settings.ai_chat_dialogue_name);
    start.card.gender = field(&settings.ai_chat_dialogue_gender);
    start.card.backchannel = field(&settings.ai_chat_dialogue_backchannel);
    start.card.relationship = field(&settings.ai_chat_dialogue_relationship);
    start.card.situation = field(&settings.ai_chat_dialogue_situation);
    start.voice = field(&settings.ai_chat_dialogue_voice);
    start
}

fn error_text(code: &str, message: &str) -> Wire {
    Wire::Text(Control::error(code, message).to_text())
}

/// What the page is told when the router did not open the call: the router's code where the page
/// has a word for it.
fn open_failure(error: &ai_router_client::Error) -> (&'static str, String) {
    let code = match error.code() {
        Some("busy" | "rows_busy" | "model_busy" | "queue_full" | "too_many_running" | "rate_limited") => "busy",
        Some("model_down") => "model_down",
        Some("service_not_allowed") => "not_allowed",
        _ if error.is_temporary() => "busy",
        _ => "engine_failed",
    };
    (code, super::router_user::router_trouble(error))
}

/// Run one call: `from_page` is what the page sent, `to_page` what it is sent; the call ends when
/// this returns (the door then closes the socket), and what the model said is in the conversation
/// before that. `stop` ends it from outside (the login it was opened with ended).
pub(crate) async fn run_dialogue(
    state: ServerChat,
    uid: u32,
    ticket: DialogueTicket,
    mut from_page: mpsc::Receiver<Wire>,
    to_page: mpsc::Sender<Wire>,
    stop: CancellationToken,
) {
    let said = relay(&state, uid, &mut from_page, &to_page, &stop).await;
    save_transcript(&state, uid, &ticket.session_id, &said);
}

/// What ends a call from outside: a token that is cancelled when the login it was opened with
/// ends (a logout, an expiry, authentication turning on under a no-auth call), and the task
/// that watches for it (to be aborted when the call is over).
pub(crate) fn bind_to_login(state: &ServerChat, binding: Option<super::TurnBinding>) -> (CancellationToken, Option<tokio::task::JoinHandle<()>>) {
    let stop = CancellationToken::new();
    let (watcher, _alive) = super::runtime::bind_turn_to_session(state, &stop, binding);
    (stop, watcher)
}

/// The relay itself; the model's words, whatever way it ended.
async fn relay(
    state: &ServerChat,
    uid: u32,
    from_page: &mut mpsc::Receiver<Wire>,
    to_page: &mpsc::Sender<Wire>,
    stop: &CancellationToken,
) -> String {
    let mut said = String::new();
    // The router's clock for `start` begins when this connects, so the page's own wait is kept here.
    let first = tokio::select! {
        first = tokio::time::timeout(std::time::Duration::from_secs(START_WAIT_SECONDS), from_page.recv()) => first,
        () = stop.cancelled() => return said,
    };
    let language = match first {
        Ok(Some(Wire::Text(text))) => read_page_start(&text),
        Ok(Some(Wire::Binary(_))) => Err("the first message is not a start"),
        Ok(None) => return said,
        Err(_) => Err("no start came in time"),
    };
    let language = match language {
        Ok(language) => language,
        Err(why) => {
            let _ = to_page.send(error_text("invalid", why)).await;
            return said;
        }
    };
    let settings = state.settings.current();
    let start = start_from_settings(&settings, &language);
    if let Some(problem) = start.problem() {
        tracing::warn!(problem, uid, "AI chat dialogue: the card made from the settings is not one the router takes");
        let _ = to_page.send(error_text("invalid", "対話モードの設定 (カード) が正しくありません。管理者に知らせてください。")).await;
        return said;
    }
    let router = match super::router_user::router_line(state, uid) {
        Ok(router) => router,
        Err(message) => {
            let _ = to_page.send(error_text("engine_failed", &message)).await;
            return said;
        }
    };
    let options = DialogueOptions { model: None, call: ai_router_client::CallOptions::class(ai_router_client::LeaseClass::Interactive) };
    let opened = tokio::select! {
        opened = router.dialogue(&start, &options) => opened,
        () = stop.cancelled() => return said,
    };
    let dialogue = match opened {
        Ok(dialogue) => dialogue,
        Err(error) => {
            let (code, message) = open_failure(&error);
            tracing::info!(uid, code, %error, "AI chat dialogue: the router did not open the call");
            let _ = to_page.send(error_text(code, &message)).await;
            return said;
        }
    };
    let (mut sender, mut events) = dialogue.split();
    let started = std::time::Instant::now();
    loop {
        tokio::select! {
            () = stop.cancelled() => {
                let _ = sender.end().await;
                break;
            }
            message = from_page.recv() => match message {
                // The page left: the router is told it is over, and gives its place back.
                None => {
                    let _ = sender.end().await;
                    break;
                }
                Some(Wire::Binary(frame)) => {
                    if frame.len() != FRAME_BYTES {
                        let _ = to_page.send(error_text("invalid", "音声の 1 枠の長さが正しくありません。")).await;
                        let _ = sender.end().await;
                        break;
                    }
                    if sender.audio(&frame).await.is_err() {
                        // The router's side is gone: what it said is the next event, or the end.
                        continue;
                    }
                }
                Some(Wire::Text(text)) => match serde_json::from_str::<Control>(&text) {
                    Ok(Control::End { .. }) => {
                        let _ = sender.end().await;
                        break;
                    }
                    _ => {
                        let _ = to_page.send(error_text("invalid", "対話の途中で受け付けない指示です。")).await;
                        let _ = sender.end().await;
                        break;
                    }
                },
            },
            event = events.next() => match event {
                None => break,
                Some(Err(error)) => {
                    tracing::info!(uid, %error, "AI chat dialogue: the router's connection broke");
                    let _ = to_page.send(error_text("engine_failed", &super::router_user::router_trouble(&error))).await;
                    break;
                }
                Some(Ok(event)) => {
                    let (wire, over) = match event {
                        DialogueEvent::Audio(frame) => (Wire::Binary(frame.to_vec()), false),
                        DialogueEvent::Wait { stage, ahead } => (Wire::Text(Control::Wait { stage, ahead }.to_text()), false),
                        DialogueEvent::Ready { sample_rate, frame_samples, max_seconds } => {
                            (Wire::Text(Control::Ready { sample_rate, frame_samples, max_seconds }.to_text()), false)
                        }
                        DialogueEvent::Text(text) => {
                            said.push_str(&text);
                            (Wire::Text(Control::Text { text }.to_text()), false)
                        }
                        DialogueEvent::Error { code, message } => (error_text(&code, &message), true),
                        DialogueEvent::End(reason) => (Wire::Text(Control::End { reason }.to_text()), true),
                    };
                    if to_page.send(wire).await.is_err() {
                        // The page is gone.
                        let _ = sender.end().await;
                        break;
                    }
                    if over {
                        break;
                    }
                }
            },
        }
    }
    tracing::info!(uid, seconds = started.elapsed().as_secs(), chars = said.chars().count(), "AI chat dialogue ended");
    // Whatever way it ended, the router is told.
    let _ = sender.close().await;
    said
}

/// The call's words into the conversation (nothing when the model said nothing).
fn save_transcript(state: &ServerChat, uid: u32, session_id: &str, said: &str) {
    use crate::stores::ai_chat_store::{MessageRole, MessageStatus};
    let said = said.trim();
    if said.is_empty() {
        return;
    }
    let store = &state.app.ai_chat_store;
    let written = store
        .append_message(session_id, uid, MessageRole::User, "(音声通話)", Some(CALL_NOTE), MessageStatus::Complete, true)
        .and_then(|_| store.append_message(session_id, uid, MessageRole::Assistant, said, None, MessageStatus::Complete, false))
        .and_then(|(message_id, _)| store.set_message_row(&message_id, DIALOGUE_ROW));
    if let Err(error) = written {
        tracing::warn!(%error, uid, "AI chat dialogue: the call's words could not be written into the conversation");
    }
}

#[cfg(test)]
mod tests;
