//! A version of a design the user made on the canvas (design-workspace-2026-11-23.md
//! D6, D7): the page goes into the conversation as the line's attachment, without
//! the model; the next turn is told which version is the newest.

use crate::ai_chat::ServerChat;
use crate::stores::ai_chat_store::{CanvasLineRefused, MessageRole, SessionKind};
use ai_host_contract::chat_files::ChatFiles;
use serde_json::{json, Value};

/// How the user made the version, as the line says it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum CanvasMade {
    /// Words changed on the canvas.
    Edit,
    /// The tweak controls' values kept.
    Tweaks,
}

impl CanvasMade {
    fn label(self) -> &'static str {
        match self {
            CanvasMade::Edit => "キャンバスで編集",
            CanvasMade::Tweaks => "つまみの値で残す",
        }
    }
}

/// The trace line's tool: not a tool the model has; the screen draws its page.
pub(crate) const CANVAS_TOOL: &str = "canvas_edit";

#[derive(Debug)]
pub(crate) enum CanvasRefusal {
    NotFound(&'static str),
    BadRequest(String),
    TooLarge,
    TurnRunning,
    Failed,
}

/// Files `html` as a new version of `source` in the user's design conversation; the
/// line's `simulation` (what the screen draws: id, title, size, source).
pub(crate) async fn save_canvas_version(
    state: &ServerChat,
    uid: u32,
    session: &str,
    source: &str,
    html: &str,
    title: Option<&str>,
    made: CanvasMade,
) -> Result<Value, CanvasRefusal> {
    let store = &state.app.ai_chat_store;
    let conversation = store.get_session(session, uid).map_err(|_| CanvasRefusal::Failed)?.ok_or(CanvasRefusal::NotFound("Chat session not found"))?;
    if conversation.kind != SessionKind::Design {
        return Err(CanvasRefusal::BadRequest("not a design conversation".to_string()));
    }
    if html.trim().is_empty() {
        return Err(CanvasRefusal::BadRequest("html is empty".to_string()));
    }
    if html.len() > ai_harness::SIMULATION_MAX_BYTES {
        return Err(CanvasRefusal::TooLarge);
    }
    let source = source.strip_prefix("chat:").unwrap_or(source);
    let (_, row) = state
        .chat_files
        .find_in(uid, Some(session), source)
        .map_err(|_| CanvasRefusal::Failed)?
        .ok_or(CanvasRefusal::NotFound("Design not found"))?;
    if row.mime != "text/html" {
        return Err(CanvasRefusal::BadRequest("the source is not a design".to_string()));
    }
    let title = title.map(|text| text.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|text| !text.is_empty());
    let title: String = title.unwrap_or_else(|| row.name.trim_end_matches(".html").to_string()).chars().take(ai_harness::TITLE_MAX_CHARS).collect();
    let line = |simulation: Value| json!({"type": "tool_result", "tool": CANVAS_TOOL, "call_id": format!("canvas-{}", made.label()), "label": made.label(), "content": "", "simulation": simulation});
    let message = match store.append_canvas_line(session, uid, &line(Value::Null)).map_err(|_| CanvasRefusal::Failed)? {
        Ok(message) => message,
        Err(CanvasLineRefused::NotFound) => return Err(CanvasRefusal::NotFound("Chat session not found")),
        Err(CanvasLineRefused::TurnRunning) => return Err(CanvasRefusal::TurnRunning),
    };
    let name = format!("{}.html", title.replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "-"));
    // A line whose page did not land is taken back, so the thread holds no empty one.
    let failed = || {
        let _ = store.remove_canvas_line(&message);
        CanvasRefusal::Failed
    };
    let id = state.chat_files.append(&message, None, "document", &name, "text/html", html.len() as i64).map_err(|_| failed())?;
    if !state.chat_files.write_bytes(session, &id, html.as_bytes()).await {
        return Err(failed());
    }
    let simulation = json!({"id": id, "title": title, "size": html.len(), "source": row.id});
    store.set_canvas_trace(&message, &line(simulation.clone())).map_err(|_| CanvasRefusal::Failed)?;
    Ok(simulation)
}

/// For a design conversation's next turn: the newest version, when the user made
/// it on the canvas (the model has not seen it).
pub(crate) fn canvas_note(state: &ServerChat, session: &str) -> Option<String> {
    let messages = state.app.ai_chat_store.list_messages(session).ok()?;
    let newest = messages
        .iter()
        .filter(|message| message.role == MessageRole::Assistant)
        .filter_map(|message| message.tool_trace.as_ref()?.as_array())
        .flatten()
        .filter(|item| item.get("simulation").is_some_and(Value::is_object))
        .last()?;
    if newest["tool"] != CANVAS_TOOL {
        return None;
    }
    let page = &newest["simulation"];
    Some(format!(
        "利用者がキャンバスで新しい版を作りました ({}): chat:{} (元の版 chat:{})。次に直すときは、この版を元にしてください。",
        newest["label"].as_str().unwrap_or("キャンバス"),
        page["id"].as_str().unwrap_or(""),
        page["source"].as_str().unwrap_or("")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stores::ai_chat_store::MessageStatus;

    const UID: u32 = 1000;

    /// A design conversation whose model made one page; its id.
    async fn design_with_page(state: &ServerChat) -> (String, String) {
        let store = &state.app.ai_chat_store;
        let session = store.create_session_of(UID, None, None, SessionKind::Design).unwrap().id;
        store.append_message(&session, UID, MessageRole::User, "LP", None, MessageStatus::Complete, false).unwrap();
        let (answer, _) = store.append_message(&session, UID, MessageRole::Assistant, "作りました", None, MessageStatus::Complete, false).unwrap();
        let page = state.chat_files.append(&answer, None, "document", "LP.html", "text/html", 10).unwrap();
        assert!(state.chat_files.write_bytes(&session, &page, b"<h1>v1</h1>").await);
        (session, page)
    }

    #[tokio::test]
    async fn a_canvas_version_is_a_line_of_the_conversation_and_the_next_turn_is_told() {
        // The pool the bytes land in lives as long as the test.
        let (state, _pool) = crate::api::test_support::test_chat_with_pool();
        let (session, page) = design_with_page(&state).await;
        assert!(canvas_note(&state, &session).is_none(), "nothing made on the canvas yet");
        let made = save_canvas_version(&state, UID, &session, &format!("chat:{page}"), "<h1>v2</h1>", None, CanvasMade::Edit).await.unwrap();
        assert_eq!(made["source"], page.as_str());
        assert_eq!(made["title"], "LP");
        let id = made["id"].as_str().unwrap();
        let (_, row) = state.chat_files.find_in(UID, Some(&session), id).unwrap().unwrap();
        assert_eq!((row.name.as_str(), row.mime.as_str()), ("LP.html", "text/html"));
        let messages = state.app.ai_chat_store.list_messages(&session).unwrap();
        let line = messages.last().unwrap();
        assert_eq!((line.role, line.content.as_str()), (MessageRole::Assistant, ""));
        assert_eq!(line.tool_trace.as_ref().unwrap()[0]["simulation"]["id"], id);
        // Nothing of the line is sent back as words of the model's.
        let prompt = state.app.ai_chat_store.transcript_for_prompt(&session, i64::MAX, 50).unwrap();
        assert!(!serde_json::to_string(&prompt).unwrap().contains(id));
        let note = canvas_note(&state, &session).unwrap();
        assert!(note.contains(&format!("chat:{id}")) && note.contains(&format!("chat:{page}")), "{note}");
    }

    #[tokio::test]
    async fn only_a_design_of_the_users_design_conversation_takes_a_version() {
        let (state, _pool) = crate::api::test_support::test_chat_with_pool();
        let (session, page) = design_with_page(&state).await;
        let refused = |result: Result<Value, CanvasRefusal>| format!("{:?}", result.unwrap_err());
        assert!(refused(save_canvas_version(&state, UID + 1, &session, &page, "<p>x</p>", None, CanvasMade::Edit).await).contains("NotFound"));
        assert!(refused(save_canvas_version(&state, UID, &session, "file_missing", "<p>x</p>", None, CanvasMade::Edit).await).contains("NotFound"));
        let big = "a".repeat(ai_harness::SIMULATION_MAX_BYTES + 1);
        assert!(refused(save_canvas_version(&state, UID, &session, &page, &big, None, CanvasMade::Edit).await).contains("TooLarge"));
        let chat = state.app.ai_chat_store.create_session(UID, None, None).unwrap().id;
        assert!(refused(save_canvas_version(&state, UID, &chat, &page, "<p>x</p>", None, CanvasMade::Edit).await).contains("BadRequest"));
        // A turn writing the conversation: the line would land inside its answer.
        state.app.ai_chat_store.append_message(&session, UID, MessageRole::Assistant, "", None, MessageStatus::Streaming, false).unwrap();
        assert!(refused(save_canvas_version(&state, UID, &session, &page, "<p>x</p>", None, CanvasMade::Tweaks).await).contains("TurnRunning"));
    }
}
