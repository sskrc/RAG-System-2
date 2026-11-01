//! The cards AI-Router stopped a turn for, as this side keeps them
//! (chat-on-ai-router-2026-11-01.md).
//!
//! The router keeps the card (its own table, for a period: the token's and the
//! end user's). This side keeps what it needs to answer the user's click: which
//! turn the card is of (the answer is sent to that turn), and for a card of
//! our own tools (the files') what runs on the click. They are in the table
//! the cards of the loop were in (`ai_chat_pending_operations`), so a restart
//! of this server leaves the card where it was.
//!
//! A card of our own tools runs on the click, here, as it always did: the user
//! sees what it did at once, and a failure puts the card back to be answered
//! again. What it said is kept (`ran`) for the router's `Execute` that the
//! decision then causes, which gets the same answer without the files being
//! changed twice. A card of the router's own (a web search, an MCP call, a
//! delegation) runs when the decision reaches the router.

use super::*;
use ai_harness::{approved_outcome, HostPhase, HostToolCall, HostToolOutcome, HostTools};

/// The `kind` of the record, so one is never taken for an operation of the
/// shapes the loop stored here before.
pub(super) const ROUTER_CARD_KIND: &str = "router_card";

/// What a click on a card of our own tools runs.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct HostRef {
    pub tool: String,
    pub call_id: String,
    pub arguments: Value,
    pub operation_ref: Option<String>,
}

/// A card of a turn on the router, as this side keeps it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct CardRecord {
    pub operation_id: String,
    pub kind: String,
    /// The router's turn the card was made in: the decision goes to it.
    pub turn_id: String,
    /// The router's kind of the card (`host_tool`, `web_search`, `ask_user`...).
    pub router_kind: String,
    pub approval_key: String,
    /// Set for a card of our own tools.
    #[serde(default)]
    pub host: Option<HostRef>,
    /// The questions of an `ask_user` card, which the answers are checked against.
    #[serde(default)]
    pub questions: Option<Value>,
}

fn ttl_seconds(state: &ServerChat) -> i64 {
    let _ = state;
    super::deployment_env::pending_ttl_secs()
}

/// Keeps the card for the click and the decision.
pub(super) fn keep(state: &ServerChat, uid: u32, session_id: Option<&str>, record: &CardRecord) {
    let Ok(operation) = serde_json::to_value(record) else { return };
    if let Err(error) = state.pending.put(&record.operation_id, uid, session_id, &operation, ttl_seconds(state), ai_harness::MAX_PENDING_OPERATIONS_PER_USER) {
        tracing::warn!(%error, operation_id = record.operation_id, "AI chat: keeping a card of the router failed");
    }
}

/// What a card is: its record, and the conversation it was made in. The record
/// leaves the store (`keep` puts it back).
pub(super) fn take(state: &ServerChat, uid: u32, operation_id: &str) -> Result<(CardRecord, Option<String>), String> {
    let taken = ai_harness::take_pending_in(&*state.pending, ttl_seconds(state), operation_id, uid)?;
    let record: CardRecord = serde_json::from_value(taken.operation).map_err(|_| "この確認待ち操作は、いまの仕組みで作られたものではありません。AI に再度依頼して新しい確認待ち操作を作成してください。".to_string())?;
    if record.kind != ROUTER_CARD_KIND {
        return Err("この確認待ち操作は、いまの仕組みで作られたものではありません。AI に再度依頼して新しい確認待ち操作を作成してください。".to_string());
    }
    Ok((record, taken.session_id))
}

/// The key a card's run is kept under: the id our tool's `Preview` gave the
/// operation, which `operation_ref` holds (it is what the router's `Execute`
/// brings back).
fn ran_key(operation_ref: &str) -> Option<String> {
    let pinned: Value = serde_json::from_str(operation_ref).ok()?;
    pinned.get("operation_id").and_then(Value::as_str).map(|id| format!("ran:{id}"))
}

/// What a click's run said, kept for the `Execute` the decision brings.
pub(super) fn keep_ran(state: &ServerChat, uid: u32, session_id: Option<&str>, operation_ref: &str, outcome: &HostToolOutcome) {
    let (Some(key), Ok(value)) = (ran_key(operation_ref), serde_json::to_value(outcome)) else { return };
    if let Err(error) = state.pending.put(&key, uid, session_id, &value, ttl_seconds(state), ai_harness::MAX_PENDING_OPERATIONS_PER_USER) {
        tracing::warn!(%error, "AI chat: keeping what a card's click did failed");
    }
}

/// What the click on the card said, when the card was run already: the answer
/// to its `Execute`.
pub(super) fn take_ran(state: &ServerChat, uid: u32, operation_ref: &str) -> Option<HostToolOutcome> {
    let key = ran_key(operation_ref)?;
    match state.pending.take(&key, uid, ttl_seconds(state)) {
        Ok(ai_harness::PendingTake::Found { operation, .. }) => serde_json::from_value(operation).ok(),
        _ => None,
    }
}

/// The click on a card of our own tools: what it pinned, run as the files'
/// tools run it, and its result as the screen has always been given it. A
/// failure is the error's words.
pub(super) async fn run_own(state: &ServerChat, uid: u32, session_id: Option<&str>, host: &HostRef) -> Result<Value, ToolError> {
    let Some(operation_ref) = host.operation_ref.as_deref() else {
        return Err(ToolError::final_error("operation_ref がありません"));
    };
    let tool = FsHost::for_card(state, uid);
    let call = HostToolCall { call_id: host.call_id.clone(), name: host.tool.clone(), arguments: host.arguments.clone(), phase: HostPhase::Execute, operation_ref: Some(operation_ref.to_string()) };
    let outcome = tool.call(call).await;
    let result = approved_outcome(tool.id(), &host.tool, outcome.clone())?;
    keep_ran(state, uid, session_id, operation_ref, &outcome);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_run_of_a_click_is_found_by_the_operation_the_card_pinned() {
        let reference = json!({"operation_id": "inner-1", "kind": "write_file"}).to_string();
        assert_eq!(ran_key(&reference).as_deref(), Some("ran:inner-1"));
        assert_eq!(ran_key("not json"), None);
    }

    #[test]
    fn a_record_keeps_what_runs_on_the_click() {
        let record = CardRecord {
            operation_id: "o".into(),
            kind: ROUTER_CARD_KIND.into(),
            turn_id: "t".into(),
            router_kind: "host_tool".into(),
            approval_key: "host:app:write_file".into(),
            host: Some(HostRef { tool: "write_file".into(), call_id: "c".into(), arguments: json!({}), operation_ref: None }),
            questions: None,
        };
        assert!(record.host.is_some());
        let back: CardRecord = serde_json::from_value(serde_json::to_value(&record).unwrap()).unwrap();
        assert_eq!(back.turn_id, "t");
    }
}
