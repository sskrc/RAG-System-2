//! The cards the chat server stopped a turn for, as this side keeps them
//! (ai-chat-turns-s3-2026-11-13.md).
//!
//! The chat server keeps the card (its own table, for a period: the holder's).
//! This side keeps what it needs to answer the user's click: which turn the card
//! is of (the decision is sent to that turn), and for a card of our own tools
//! (the files') what runs on the click. They are in the table of the cards
//! waiting for a click (`ai_chat_pending_operations`), by the user who owns
//! them, so a restart of this server leaves the card where it was, and a card
//! is taken by its owner alone.
//!
//! Who is responsible for what, with a card of our own tools:
//!
//! - the chat server decides *whether* a call is a card (the tool's `approval`,
//!   the conversation's reads, the user's "always allow" and "full access" when
//!   the token may skip confirmations), shows it, and keeps the user's decision;
//! - this side decides *what runs*, and checks it when it runs: `Preview` pins
//!   the operation (the file by uuid and SHA-256, whether it was there, what
//!   would be made: `operation_ref`), and `Execute` runs what was pinned through
//!   the same safety layer whoever let it run (`safety.rs`: the file read
//!   before an edit, unchanged since the card, a backup first). An `Execute` that
//!   brings a mark runs only an operation this side issued (a `Preview` of the
//!   same turn, or the card the user just approved), with the tool and the
//!   arguments it was issued with (`chat_turn::Issued`): a mark the chat server
//!   made up, or one of another turn or user, runs nothing.
//!
//! A card of our own tools runs on the click, here, as it always did: the user
//! sees what it did at once, and a failure puts the card back to be answered
//! again. What it said is kept (`ran`) for the chat server's `Execute` that the
//! decision then causes, which gets the same answer without the files being
//! changed twice. A card of the chat server's own (a web search, an MCP call, a
//! delegation) runs when the decision reaches the chat server.

use super::*;
use crate::stores::ai_chat_store::PendingTake;
use std::sync::Mutex as StdMutex;

/// What a click on a card of our own tools runs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(super) struct HostRef {
    pub tool: String,
    pub call_id: String,
    pub arguments: Value,
    pub operation_ref: Option<String>,
}

/// A card of a turn on the chat server, as this side keeps it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct CardRecord {
    pub operation_id: String,
    /// The chat server's turn the card was made in: the decision goes to it.
    pub turn_id: String,
    /// The chat server's kind of the card (`host_tool`, `web_search`, `ask_user`...).
    pub server_kind: String,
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
    if let Err(error) = state.pending.put(&record.operation_id, uid, session_id, &operation, ttl_seconds(state), MAX_PENDING_OPERATIONS_PER_USER) {
        tracing::warn!(%error, operation_id = record.operation_id, "AI chat: keeping a card of the chat server failed");
    }
}

/// What a card is: its record, and the conversation it was made in. The record
/// leaves the store (`keep` puts it back).
pub(super) fn take(state: &ServerChat, uid: u32, operation_id: &str) -> Result<(CardRecord, Option<String>), String> {
    let (operation, session_id) = take_pending(state, operation_id, uid)?;
    let record: CardRecord = serde_json::from_value(operation).map_err(|_| "この確認待ち操作は、いまの仕組みで作られたものではありません。AI に再度依頼して新しい確認待ち操作を作成してください。".to_string())?;
    Ok((record, session_id))
}

/// A card taken out of the store for its click, and the conversation it was
/// made in (none for a card tied to none). Someone else's is refused and left
/// where it is.
fn take_pending(state: &ServerChat, operation_id: &str, uid: u32) -> Result<(Value, Option<String>), String> {
    let operation_id = operation_id.trim();
    if operation_id.is_empty() {
        return Err("operation_id がありません。".to_string());
    }
    match state.pending.take(operation_id, uid, ttl_seconds(state)) {
        Ok(PendingTake::Found { operation, session_id }) => Ok((operation, session_id)),
        Ok(PendingTake::Missing) => Err("この確認待ち操作はサーバーに存在しないか期限切れです。AI に再度依頼して新しい確認待ち操作を作成してください。".to_string()),
        Ok(PendingTake::Forbidden) => Err("この確認待ち操作を実行する権限がありません。".to_string()),
        Err(error) => {
            tracing::warn!(%error, operation_id, "AI chat: reading an approval card failed");
            Err("pending operation store is unavailable".to_string())
        }
    }
}

/// How long what a failed click said is kept for the turn that tells the model,
/// and how many at most for one user (the user's own count: a limit shared by
/// everyone let one user's cards push another's answered card out,
/// security-review-fixes-2026-10-10.md SD-71).
const FAILED_CLICK_TTL: std::time::Duration = std::time::Duration::from_secs(60 * 60);
const FAILED_CLICKS_PER_USER: usize = 200;

/// What the click on a card that failed to run said, by user and card, for the
/// turn that follows (`chat_turn::failed_run_note`). In the chat's state.
#[derive(Default)]
pub(crate) struct FailedClicks(StdMutex<HashMap<(u32, String), (Instant, String)>>);

impl FailedClicks {
    pub(super) fn record(&self, uid: u32, operation_id: &str, error: String) {
        let Ok(mut clicks) = self.0.lock() else { return };
        clicks.retain(|_, (at, _)| at.elapsed() < FAILED_CLICK_TTL);
        let key = (uid, operation_id.to_string());
        // A click recorded again under its own id does not count twice.
        if !clicks.contains_key(&key) {
            let mine = clicks.iter().filter(|((owner, _), _)| *owner == uid).count();
            if mine >= FAILED_CLICKS_PER_USER {
                let oldest = clicks.iter().filter(|((owner, _), _)| *owner == uid).min_by_key(|(_, (at, _))| *at).map(|(key, _)| key.clone());
                if let Some(oldest) = oldest {
                    clicks.remove(&oldest);
                }
            }
        }
        clicks.insert(key, (Instant::now(), error));
    }

    pub(super) fn take(&self, uid: u32, operation_id: &str) -> Option<String> {
        let mut clicks = self.0.lock().ok()?;
        clicks.remove(&(uid, operation_id.to_string())).filter(|(at, _)| at.elapsed() < FAILED_CLICK_TTL).map(|(_, error)| error)
    }
}

/// The key a card's run is kept under: the id our tool's `Preview` gave the
/// operation, which `operation_ref` holds (it is what the chat server's
/// `Execute` brings back).
fn ran_key(operation_ref: &str) -> Option<String> {
    let pinned: Value = serde_json::from_str(operation_ref).ok()?;
    pinned.get("operation_id").and_then(Value::as_str).map(|id| format!("ran:{id}"))
}

/// What a click's run said, kept for the `Execute` the decision brings.
pub(super) fn keep_ran(state: &ServerChat, uid: u32, session_id: Option<&str>, operation_ref: &str, outcome: &HostToolOutcome) {
    let (Some(key), Ok(value)) = (ran_key(operation_ref), serde_json::to_value(outcome)) else { return };
    if let Err(error) = state.pending.put(&key, uid, session_id, &value, ttl_seconds(state), MAX_PENDING_OPERATIONS_PER_USER) {
        tracing::warn!(%error, "AI chat: keeping what a card's click did failed");
    }
}

/// What the click on the card said, when the card was run already: the answer
/// to its `Execute`.
pub(super) fn take_ran(state: &ServerChat, uid: u32, operation_ref: &str) -> Option<HostToolOutcome> {
    let key = ran_key(operation_ref)?;
    match state.pending.take(&key, uid, ttl_seconds(state)) {
        Ok(PendingTake::Found { operation, .. }) => serde_json::from_value(operation).ok(),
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
            turn_id: "t".into(),
            server_kind: "host_tool".into(),
            approval_key: "host:app:write_file".into(),
            host: Some(HostRef { tool: "write_file".into(), call_id: "c".into(), arguments: json!({}), operation_ref: None }),
            questions: None,
        };
        assert!(record.host.is_some());
        let back: CardRecord = serde_json::from_value(serde_json::to_value(&record).unwrap()).unwrap();
        assert_eq!(back.turn_id, "t");
    }
}
