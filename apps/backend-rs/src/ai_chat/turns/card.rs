//! The card of a call that waits for a click (`HostToolOutcome::Preview`), made
//! one way for every tool that has one (new-backends-2026-11-15.md section 3,
//! C1). A tool says only what its own card holds ([`Card`]): where the call goes,
//! what "always allow" is kept by, the words the user reads. What every card has
//! alike is made here: the pending operation the screen draws, the arguments
//! shown as they were sent, and the key.
//!
//! The tools with a card are named in [`super::media::card_of`], each with its
//! own function: yt-dlp's (`ytdlp::card`) and the video's (`video::card`).

use ai_harness::*;
use serde_json::Value;

/// What one tool's card holds.
pub struct Card {
    /// The kind of the card (`pending_operation`'s): what the screen draws it as.
    pub kind: &'static str,
    /// Where the call goes (a site, a query, the engine), shown as its target.
    pub target: String,
    /// What "always allow" is kept by besides the tool: the site, or the search's
    /// site, so a click for one lets no other through. None: the tool alone.
    pub scope: Option<String>,
    /// What the user reads.
    pub summary: String,
    /// The line that tells the user what to look for before the click.
    pub caution: &'static str,
    /// Whether what the call brings back is data from outside (`outside_data`):
    /// after the click it goes to the row the card was made on alone (SE-33).
    pub outside_data: bool,
}

/// The card of `call` as `card` says it: the pending operation, its arguments
/// shown as the model sent them, and the key "always allow" is remembered by
/// (the tool, and the scope when the card has one).
pub fn preview(call: &HostToolCall, card: Card) -> HostToolOutcome {
    let name = call.name.as_str();
    let key = match &card.scope {
        Some(scope) => format!("{name}:{scope}"),
        None => name.to_string(),
    };
    let mut pending = pending_operation(card.kind, call.arguments.clone(), card.target, call.name.clone(), card.summary.clone(), card.caution);
    if let Some(object) = pending.as_object_mut() {
        object.insert("approval_key".to_string(), Value::String(key.clone()));
        if card.outside_data {
            object.insert(OUTSIDE_DATA_FIELD.to_string(), Value::Bool(true));
        }
    }
    let body = serde_json::to_string_pretty(&call.arguments).unwrap_or_else(|_| "{}".to_string());
    if let Some(shown) = pending.get_mut("preview").and_then(Value::as_object_mut) {
        shown.insert("arguments".to_string(), Value::String(body.clone()));
    }
    HostToolOutcome::Preview {
        card: ApprovalCard { title: call.name.clone(), summary: card.summary, preview: Some(CardPreview { format: CardFormat::Json, body }), approval_key: Some(key), kind: Some(card.kind.to_string()), fields: Some(pending) },
        operation_ref: None,
    }
}
