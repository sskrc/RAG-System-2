//! The next message the chat's box offers to type, in a pale colour, after an
//! answer (chat-input-suggestion-2026-11-28.md). The page asks once when a turn
//! it read ends; nothing is kept.
//!
//! It is guessed only after an answer that ended well (`complete`), from the
//! last few messages the conversation shows, as their bubbles show them (no
//! attachment, no tool's record). The model is the use's
//! (`Purpose::PromptSuggestion`) when the admin assigned one. Unset, it is the
//! row that just answered when that row is on this side of the network: it is
//! loaded already, and another model on its GPU would push it out after every
//! answer (on dev, Gemma4-12B and Inkling-2Mini reloaded each other each
//! time, 5 to 11 s). Else the use's default, a row on this side of the network
//! as the subtitles' is, so a conversation is not sent to a hosted API unasked
//! and each turn is not billed twice. It is asked as a job a person
//! waits for (`user_job`), so it takes no place from the chat's turns; thinking
//! is off and the call is cut at [`CALL_TIMEOUT`]: a late guess is no use.
//! Every failure is "no suggestion".

use crate::common::ai_backends::Purpose;
use crate::stores::ai_chat_store::ShownMessage;
use ai_host_contract::conversations::{MessageRole, MessageStatus};
use ai_router_client::{CallOptions, LeaseClass, RouterClient};
use serde_json::{json, Value};
use std::time::Duration;

/// How long the guess may take: past it the user has started typing.
const CALL_TIMEOUT: Duration = Duration::from_secs(20);
/// Low: the likeliest next message, not a varied one.
const TEMPERATURE: f64 = 0.3;
/// How many of the newest messages the guess reads.
pub const TAIL_MESSAGES: i64 = 6;
/// How much of each message it reads (the start of a long answer says what it was about).
const MESSAGE_CHARS: usize = 1500;
/// The longest suggestion shown: a longer answer is not a message to send as it is.
pub const MAX_CHARS: usize = 120;

const SYSTEM_PROMPT: &str = "You predict the next message the user will type in a chat with an AI assistant.\n\
Read the conversation and write the one message the user is most likely to send next, as the user would write it: \
in the user's language and tone, short (one line, about 60 characters at most), and something the user could send as it is.\n\
It is the user's words, not the assistant's: never answer the user, offer help or explain. \
A follow-up request, the next step of the task, or a short reaction (thanks, a confirmation) is typical.\n\
If nothing natural comes next, answer with nothing.\n\
Answer with the message only: no quotes, no label, no explanation.";

/// The models that may guess: the use's, as AI-Router has them, in the saved
/// order. Empty while the router has said nothing, or when the admin turned the
/// suggestions off.
fn suggestion_models(app: &crate::services::context::AppContext) -> Vec<String> {
    let router = app.liveness.router();
    crate::services::assignments::for_work(Purpose::PromptSuggestion, &app.settings.current().ai_assignments, router.capabilities())
}

/// The model a guess asks now. With nothing assigned, the row that wrote the
/// answer (`answered_by`) when the router lists it on this side of the network
/// and it answers; else, and with a choice saved, the first of the use's that
/// answers. None when the use is turned off.
pub fn suggestion_model(app: &crate::services::context::AppContext, answered_by: Option<&str>) -> Option<String> {
    let router = app.liveness.router();
    let capabilities = router.capabilities()?;
    let listed = crate::services::assignments::models(capabilities);
    if app.settings.current().ai_assignments.prompt_suggestion.is_none() {
        let answering = answered_by.and_then(|id| listed.iter().find(|model| model.id == id));
        if let Some(model) = answering.filter(|model| !model.external && model.answers()) {
            return Some(model.id.clone());
        }
    }
    crate::services::assignments::first_answering(&suggestion_models(app), &listed)
}

fn clipped(text: &str) -> String {
    let text = text.trim();
    match text.char_indices().nth(MESSAGE_CHARS) {
        Some((at, _)) => format!("{}…", &text[..at]),
        None => text.to_string(),
    }
}

/// What the model is asked, from the conversation's newest messages (oldest
/// first, `ChatStore::shown_tail`); `None` when the last one is not an answer
/// that ended well with words in it (a stopped or failed answer, a message the
/// user sent last, an empty conversation).
pub fn ask_of(tail: &[ShownMessage]) -> Option<Vec<Value>> {
    let last = tail.last()?;
    if last.role != MessageRole::Assistant || last.status != MessageStatus::Complete || last.content.trim().is_empty() {
        return None;
    }
    let mut conversation = String::from("<conversation>\n");
    for message in tail {
        if message.content.trim().is_empty() {
            continue;
        }
        let who = if message.role == MessageRole::Assistant { "Assistant" } else { "User" };
        conversation.push_str(&format!("{who}: {}\n\n", clipped(&message.content)));
    }
    conversation.push_str("</conversation>\n\nThe user's next message:");
    Some(vec![json!({"role": "system", "content": SYSTEM_PROMPT}), json!({"role": "user", "content": conversation})])
}

/// Labels a model puts before the message, though asked not to.
const LABELS: [&str; 8] = ["The user's next message:", "Next message:", "User:", "user:", "ユーザー:", "ユーザー：", "利用者:", "利用者："];
/// Quotes around the whole message.
const QUOTES: [(char, char); 5] = [('"', '"'), ('\'', '\''), ('“', '”'), ('「', '」'), ('『', '』')];

/// The suggestion in a model's answer: its first line that has words, without
/// a thinking block, a label or quotes around it; `None` when nothing is left
/// or it is longer than [`MAX_CHARS`].
pub fn clean(answer: &str) -> Option<String> {
    let answer = answer.rsplit_once("</think>").map_or(answer, |(_, after)| after);
    let mut line = answer.lines().map(str::trim).find(|line| !line.is_empty())?.to_string();
    for label in LABELS {
        if let Some(rest) = line.strip_prefix(label) {
            line = rest.trim().to_string();
        }
    }
    for (open, close) in QUOTES {
        let mut chars = line.chars();
        if line.chars().count() >= 2 && chars.next() == Some(open) && chars.next_back() == Some(close) {
            // Only quotes around the whole: 「a」と「b」 keeps its own.
            let inner = chars.as_str();
            if !inner.contains(open) && !inner.contains(close) {
                line = inner.trim().to_string();
            }
            break;
        }
    }
    (!line.is_empty() && line.chars().count() <= MAX_CHARS).then_some(line)
}

/// The model's guess of the next message, or `None` (it failed, took too long,
/// or said nothing usable).
pub async fn suggest(router: &RouterClient, model: &str, messages: &[Value]) -> Option<String> {
    let options = CallOptions::class(LeaseClass::UserJob);
    match tokio::time::timeout(CALL_TIMEOUT, router.chat(model, messages, false, Some(TEMPERATURE), &options)).await {
        Ok(Ok(answer)) => clean(&answer),
        Ok(Err(error)) => {
            tracing::debug!(error = %crate::services::user_jobs::router_job::error_text(&error), "no input suggestion");
            None
        }
        Err(_) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(role: MessageRole, status: MessageStatus, text: &str) -> ShownMessage {
        ShownMessage { role, status, content: text.to_string(), row_id: None }
    }

    #[test]
    fn only_an_answer_that_ended_well_is_followed() {
        let user = said(MessageRole::User, MessageStatus::Complete, "札幌の天気は?");
        let answer = |status| said(MessageRole::Assistant, status, "晴れです。");
        assert!(ask_of(&[user.clone(), answer(MessageStatus::Complete)]).is_some());
        assert!(ask_of(&[user.clone(), answer(MessageStatus::Stopped)]).is_none(), "stopped");
        assert!(ask_of(&[user.clone(), answer(MessageStatus::Error)]).is_none(), "failed");
        assert!(ask_of(&[user.clone(), said(MessageRole::Assistant, MessageStatus::Complete, "  ")]).is_none(), "no words");
        assert!(ask_of(std::slice::from_ref(&user)).is_none(), "the user spoke last");
        assert!(ask_of(&[]).is_none());
    }

    #[test]
    fn the_conversation_is_read_in_order_and_cut() {
        let long = "あ".repeat(MESSAGE_CHARS + 10);
        let messages = ask_of(&[said(MessageRole::User, MessageStatus::Complete, "一つ目"), said(MessageRole::Assistant, MessageStatus::Complete, &long)]).unwrap();
        let text = messages[1]["content"].as_str().unwrap();
        assert!(text.find("User: 一つ目").unwrap() < text.find("Assistant: ").unwrap());
        assert!(text.contains(&format!("{}…", "あ".repeat(MESSAGE_CHARS))));
        assert!(!text.contains(&"あ".repeat(MESSAGE_CHARS + 1)));
    }

    #[test]
    fn the_answer_is_one_clean_line() {
        assert_eq!(clean("ありがとう、次は東京も調べて\n説明"), Some("ありがとう、次は東京も調べて".into()));
        assert_eq!(clean("\n  「東京は?」 "), Some("東京は?".into()));
        assert_eq!(clean("User: \"What about Tokyo?\""), Some("What about Tokyo?".into()));
        assert_eq!(clean("<think>hm</think>\nユーザー: 続けて"), Some("続けて".into()));
        assert_eq!(clean("「」"), None);
        assert_eq!(clean("   \n"), None);
        assert_eq!(clean(&"a".repeat(MAX_CHARS + 1)), None, "too long to send as it is");
        assert_eq!(clean("「a」と「b」"), Some("「a」と「b」".into()), "quotes inside are kept");
    }
}
