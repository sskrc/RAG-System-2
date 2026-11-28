//! A turn request as the chat server reads it (`POST /v1/turns`, and the body a
//! decision carries to continue a turn): the same fields as AI-Router's turn API.
//!
//! The body is held to its fields: one the server does not know is refused,
//! so a caller that misspells `approval_mode` is told rather than run in the
//! default mode.

use crate::ai_chat::turns::refusal::Refusal;
use ai_contract::lease::LeaseClass;
use serde_json::Value;

// The body and its limits are the host contract's: the chat server reads what
// the Rust client writes as one type (`ai_host_contract::turn_api`).
pub use ai_host_contract::turn_api::{Decision, TurnBody, MAX_ALWAYS_ALLOW, MAX_FILES, MAX_HOST_TOOLS, MAX_MESSAGES, MAX_TEXT_BYTES};

/// The most places an unattended turn may be let write (a schedule keeps at most
/// as many: `ai_chat::schedules`), and the longest path of one.
pub const MAX_WRITABLE_PLACES: usize = 16;
pub const MAX_PLACE_BYTES: usize = 1024;

fn invalid(code: &'static str) -> Refusal {
    Refusal::new(code)
}

/// A class as a request names it.
pub fn parse_class(text: &str) -> Option<LeaseClass> {
    match text.trim().to_ascii_lowercase().replace('-', "_").as_str() {
        "interactive" => Some(LeaseClass::Interactive),
        "user_job" => Some(LeaseClass::UserJob),
        "batch" => Some(LeaseClass::Batch),
        _ => None,
    }
}

/// The roles of the messages a caller sends back.
const ROLES: [&str; 4] = ["user", "assistant", "tool", "system"];

/// The keys of a message the loop reads: the rest is dropped, so a caller does
/// not make a message the server never wrote say what it likes in a field the
/// model's server reads.
const MESSAGE_KEYS: [&str; 5] = ["role", "content", "tool_calls", "tool_call_id", llm_wire::llm::WIRE_BLOCKS];

/// A turn request read from its bytes and checked.
/// A turn request read from its bytes and checked.
pub fn parse_body(bytes: &[u8]) -> Result<TurnBody, Refusal> {
    let mut body: TurnBody = serde_json::from_slice(bytes).map_err(|error| {
        // Where it did not read and what kind of fault, never serde's sentence:
        // it quotes the value it met, which may be what a user wrote.
        tracing::debug!(category = ?error.classify(), line = error.line(), column = error.column(), "a turn request that does not read");
        invalid("invalid_turn")
    })?;
    check(&body)?;
    // The name in the one form every place keeps it in (`tokens::end_user_name`).
    if let Some(named) = body.end_user.take() {
        body.end_user = Some(crate::ai_chat::turns::caller::end_user_name(&named).ok_or_else(|| invalid("invalid_end_user"))?);
    }
    Ok(body)
}

fn check(body: &TurnBody) -> Result<(), Refusal> {
    if body.model.trim().is_empty() {
        return Err(invalid("model_missing"));
    }
    if body.messages.len() > MAX_MESSAGES {
        return Err(invalid("too_many_messages"));
    }
    if body.input.files.len() > MAX_FILES {
        return Err(invalid("too_many_files"));
    }
    if body.input.text.len() > MAX_TEXT_BYTES {
        return Err(invalid("input_too_long"));
    }
    if body.tools.len() > MAX_HOST_TOOLS || body.always_allow.len() > MAX_ALWAYS_ALLOW {
        return Err(invalid("too_many_tools"));
    }
    if body.app_prompt.as_ref().is_some_and(|rules| !rules.within_limits()) {
        return Err(invalid("invalid_app_prompt"));
    }
    if let Some(mode) = &body.approval_mode {
        if !matches!(mode.trim().to_ascii_lowercase().as_str(), "ask" | "full" | "unattended") {
            return Err(invalid("invalid_approval_mode"));
        }
    }
    // The places an unattended turn may write: only with that mode, absolute, and few.
    let unattended = body.approval_mode.as_deref().is_some_and(|mode| mode.trim().eq_ignore_ascii_case("unattended"));
    if !body.writable_places.is_empty()
        && (!unattended || body.writable_places.len() > MAX_WRITABLE_PLACES || body.writable_places.iter().any(|place| !place.trim().starts_with('/') || place.len() > MAX_PLACE_BYTES))
    {
        return Err(invalid("invalid_writable_places"));
    }
    if let Some(priority) = &body.priority {
        if parse_class(priority).is_none() {
            return Err(invalid("invalid_priority"));
        }
    }
    for message in &body.messages {
        let role = message.get("role").and_then(Value::as_str).unwrap_or_default();
        if !ROLES.contains(&role) {
            return Err(invalid("invalid_message"));
        }
    }
    Ok(())
}

/// The messages of `body` kept to what the loop reads (`MESSAGE_KEYS`).
pub fn earlier(body: &TurnBody) -> Vec<Value> {
    body.messages
        .iter()
        .filter_map(Value::as_object)
        .map(|message| Value::Object(message.iter().filter(|(key, _)| MESSAGE_KEYS.contains(&key.as_str())).map(|(key, value)| (key.clone(), value.clone())).collect()))
        .collect()
}

/// The language a turn answers in, as the chat's own type has it.
pub fn language_of(body: &TurnBody) -> rag_core::language::Language {
    match body.language {
        Some(ai_host_contract::turn_api::TurnLanguage::En) => rag_core::language::Language::En,
        Some(ai_host_contract::turn_api::TurnLanguage::Ja) | None => rag_core::language::Language::Ja,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// What a message carries beyond what the loop reads is dropped, so a
    /// caller cannot put a field of its own before the model's server.
    #[test]
    fn a_message_is_kept_to_what_the_loop_reads() {
        let body = parse_body(json!({"model": "m", "messages": [{"role": "assistant", "content": "x", "tool_calls": [], "name": "forged", "wire_blocks": [1]}]}).to_string().as_bytes()).ok().unwrap();
        let earlier = earlier(&body);
        let keys: Vec<&String> = earlier[0].as_object().unwrap().keys().collect();
        assert_eq!(keys, ["content", "role", "tool_calls", "wire_blocks"]);
    }

    #[test]
    fn the_classes_are_spelled_as_they_are_asked_for() {
        assert_eq!(parse_class(" User-Job "), Some(LeaseClass::UserJob));
        assert_eq!(parse_class("interactive"), Some(LeaseClass::Interactive));
        assert_eq!(parse_class("urgent"), None);
        let refused = |body: Value| parse_body(body.to_string().as_bytes()).err().map(|error| error.code());
        assert_eq!(refused(json!({"model": "m", "end_user": "  "})), Some("invalid_end_user"));
        assert_eq!(refused(json!({"model": "m", "input": {"files": vec!["f"; MAX_FILES + 1]}})), Some("too_many_files"));
        assert_eq!(parse_body(json!({"model": "m", "end_user": " team/alice "}).to_string().as_bytes()).ok().unwrap().end_user.as_deref(), Some("team/alice"));
    }
}
