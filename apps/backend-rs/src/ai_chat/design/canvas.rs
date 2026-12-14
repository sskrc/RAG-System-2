//! A version of a design the user made on the canvas (design-workspace-2026-11-23.md
//! D6, D7): the page goes into the conversation as the line's attachment, without
//! the model; the next turn is told which version is the newest. A slide deck of the
//! conversation made a new design by the user's button is such a line too, its slides'
//! pictures its attachments with the page (pptx-into-design-2026-12-11.md).

use crate::ai_chat::ServerChat;
use crate::stores::ai_chat_store::{CanvasLineRefused, MessageRole};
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
    /// A slide deck made a new design ([`import_canvas_design`]); never a version the screen sends.
    #[serde(skip_deserializing)]
    Import,
}

impl CanvasMade {
    fn label(self) -> &'static str {
        match self {
            CanvasMade::Edit => "デザイン領域で編集",
            CanvasMade::Tweaks => "つまみの値で残す",
            CanvasMade::Import => "PPTX から読み込み",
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
    /// The deck could not be made a design: why, in words.
    Unreadable(String),
    Failed,
}

/// Files `html` as a new version of `source` in the user's conversation; the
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
    store.get_session(session, uid).map_err(|_| CanvasRefusal::Failed)?.ok_or(CanvasRefusal::NotFound("Chat session not found"))?;
    if html.trim().is_empty() {
        return Err(CanvasRefusal::BadRequest("html is empty".to_string()));
    }
    if html.len() > ai_harness::PAGE_MAX_BYTES {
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
    file_canvas_line(state, uid, session, made, &title, html, &[], Some(&row.id), None).await
}

/// The slide deck `source` of the user's conversation made a new design, filed as a line
/// of the conversation with the slides' pictures (pptx-into-design-2026-12-11.md); the
/// line's `simulation`, its `pictures` the slides'.
pub(crate) async fn import_canvas_design(state: &ServerChat, uid: u32, session: &str, source: &str) -> Result<Value, CanvasRefusal> {
    let store = &state.app.ai_chat_store;
    store.get_session(session, uid).map_err(|_| CanvasRefusal::Failed)?.ok_or(CanvasRefusal::NotFound("Chat session not found"))?;
    let source = source.strip_prefix("chat:").unwrap_or(source);
    let (owner, row) = state
        .chat_files
        .find_in(uid, Some(session), source)
        .map_err(|_| CanvasRefusal::Failed)?
        .filter(|(owner, _)| owner == session)
        .ok_or(CanvasRefusal::NotFound("Slide deck not found"))?;
    let (stem, extension) = row.name.rsplit_once('.').unwrap_or((row.name.as_str(), ""));
    if !super::import::takes(extension) {
        return Err(CanvasRefusal::BadRequest("the file is not a slide deck".to_string()));
    }
    let path = state.chat_files.path_of(&owner, &row.id).ok_or(CanvasRefusal::NotFound("Slide deck not found"))?;
    let title: String = stem.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(ai_harness::TITLE_MAX_CHARS).collect();
    let title = if title.is_empty() { "slides".to_string() } else { title };
    let deck = super::import::import_deck(path, extension.to_string(), title.clone(), None).await.map_err(CanvasRefusal::Unreadable)?;
    file_canvas_line(state, uid, session, CanvasMade::Import, &title, &deck.html, &deck.pictures, None, Some(&row.id)).await
}

/// Files `html` (and `pictures`, named in it by `chat:{{bg:<slide>}}`) as a line of the user's
/// conversation: a version of the design `source`, or a new design (`imported` from the deck
/// of that id). The line's `simulation` (what the screen draws: id, title, size, source,
/// pictures).
#[allow(clippy::too_many_arguments)]
async fn file_canvas_line(
    state: &ServerChat,
    uid: u32,
    session: &str,
    made: CanvasMade,
    title: &str,
    html: &str,
    pictures: &[ai_harness::SlidePicture],
    source: Option<&str>,
    imported: Option<&str>,
) -> Result<Value, CanvasRefusal> {
    // Refused before anything is filed: the page with its pictures' ids in it.
    if html.len() + pictures.len() * 64 > ai_harness::PAGE_MAX_BYTES {
        return Err(CanvasRefusal::TooLarge);
    }
    let store = &state.app.ai_chat_store;
    let line = |simulation: Value| {
        let mut line = json!({"type": "tool_result", "tool": CANVAS_TOOL, "call_id": format!("canvas-{}", made.label()), "label": made.label(), "content": "", "simulation": simulation});
        if let Some(imported) = imported {
            line["imported"] = json!(imported);
        }
        line
    };
    let message = match store.append_canvas_line(session, uid, &line(Value::Null)).map_err(|_| CanvasRefusal::Failed)? {
        Ok(message) => message,
        Err(CanvasLineRefused::NotFound) => return Err(CanvasRefusal::NotFound("Chat session not found")),
        Err(CanvasLineRefused::TurnRunning) => return Err(CanvasRefusal::TurnRunning),
    };
    // A line whose page did not land is taken back (its files with it), so the thread holds no empty one.
    let failed = || {
        let _ = store.remove_canvas_line(&message);
        CanvasRefusal::Failed
    };
    let mut ids = std::collections::HashMap::new();
    for picture in pictures {
        let name = format!("slide-{}.{}", picture.slide, if picture.mime == "image/png" { "png" } else { "jpg" });
        let id = state.chat_files.append(&message, None, "image", &name, picture.mime, picture.bytes.len() as i64).map_err(|_| failed())?;
        if !state.chat_files.write_bytes(session, &id, &picture.bytes).await {
            return Err(failed());
        }
        ids.insert(picture.slide, id);
    }
    let html = if ids.is_empty() { html.to_string() } else { ai_harness::with_slide_pictures(html, &ids) };
    let name = format!("{}.html", title.replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "-"));
    let id = state.chat_files.append(&message, None, "document", &name, "text/html", html.len() as i64).map_err(|_| failed())?;
    if !state.chat_files.write_bytes(session, &id, html.as_bytes()).await {
        return Err(failed());
    }
    let mut simulation = json!({"id": id, "title": title, "size": html.len()});
    if let Some(source) = source {
        simulation["source"] = json!(source);
    }
    if !ids.is_empty() {
        simulation["pictures"] = json!(pictures.iter().filter_map(|picture| ids.get(&picture.slide)).collect::<Vec<_>>());
    }
    store.set_canvas_trace(&message, &line(simulation.clone())).map_err(|_| CanvasRefusal::Failed)?;
    // The line holds its page now: the owner's other screens read the conversation again (chat-live-sync-2026-12-15.md).
    store.news().chat(uid, session, crate::common::user_news::ChatChange::Messages);
    Ok(simulation)
}

/// For a conversation's next turn: the newest version, when the user made
/// it on the canvas (the model has not seen it).
pub(crate) fn canvas_note(state: &ServerChat, session: &str) -> Option<String> {
    let messages = state.app.ai_chat_store.list_messages(session).ok()?;
    let newest = messages
        .iter()
        .filter(|message| message.role == MessageRole::Assistant)
        .filter_map(|message| message.tool_trace.as_ref()?.as_array())
        .flatten()
        .rfind(|item| item.get("simulation").is_some_and(Value::is_object))?;
    if newest["tool"] != CANVAS_TOOL {
        return None;
    }
    let page = &newest["simulation"];
    if let Some(deck) = newest["imported"].as_str() {
        return Some(format!(
            "利用者がスライド (chat:{deck}) からデザイン chat:{} を作りました (デザイン領域の「デザインで開く」)。紙は data-design-id=\"s<スライド>\"、文字のブロックは class=\"t\" と data-design-id=\"s<スライド>-<図形>\"、背景はスライドの絵 (img.bg) です。直すときは、この版を元に design_update で直してください。",
            page["id"].as_str().unwrap_or("")
        ));
    }
    Some(format!(
        "利用者がデザイン領域で新しい版を作りました ({}): chat:{} (元の版 chat:{})。次に直すときは、この版を元にしてください。",
        newest["label"].as_str().unwrap_or("デザイン領域"),
        page["id"].as_str().unwrap_or(""),
        page["source"].as_str().unwrap_or("")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stores::ai_chat_store::MessageStatus;

    const UID: u32 = 1000;

    /// A conversation whose model made one page; its id.
    async fn design_with_page(state: &ServerChat) -> (String, String) {
        let store = &state.app.ai_chat_store;
        let session = store.create_session(UID, None, None).unwrap().id;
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

    /// pptx-into-design-2026-12-11.md: a deck made a design by the user's button is a new design
    /// (no source), its slides' pictures filed with it and named in it, and the next turn is told.
    #[tokio::test]
    async fn an_imported_deck_is_a_new_design_and_the_next_turn_is_told() {
        let (state, _pool) = crate::api::test_support::test_chat_with_pool();
        let (session, _) = design_with_page(&state).await;
        let pictures = [ai_harness::SlidePicture { slide: 2, bytes: b"\x89PNG\r\n\x1a\n".to_vec(), mime: "image/png" }];
        let html = "<section data-design-page data-design-id=\"s2\"><img class=\"bg\" src=\"chat:{{bg:2}}\"></section>";
        let made = file_canvas_line(&state, UID, &session, CanvasMade::Import, "講義", html, &pictures, None, Some("file_deck")).await.unwrap();
        assert!(made.get("source").is_none(), "a new design: {made}");
        let picture = made["pictures"][0].as_str().unwrap();
        let (_, row) = state.chat_files.find_in(UID, Some(&session), picture).unwrap().unwrap();
        assert_eq!((row.name.as_str(), row.kind.as_str()), ("slide-2.png", "image"));
        let path = state.chat_files.path_of(&session, made["id"].as_str().unwrap()).unwrap();
        assert!(std::fs::read_to_string(path).unwrap().contains(&format!("src=\"chat:{picture}\"")));
        let note = canvas_note(&state, &session).unwrap();
        assert!(note.contains("chat:file_deck") && note.contains(&format!("chat:{}", made["id"].as_str().unwrap())) && note.contains("design_update"), "{note}");
        // Not while a turn writes the conversation.
        state.app.ai_chat_store.append_message(&session, UID, MessageRole::Assistant, "", None, MessageStatus::Streaming, false).unwrap();
        let refused = file_canvas_line(&state, UID, &session, CanvasMade::Import, "講義", html, &pictures, None, Some("file_deck")).await.unwrap_err();
        assert!(matches!(refused, CanvasRefusal::TurnRunning), "{refused:?}");
        // Only a slide deck of the conversation is imported.
        assert!(matches!(import_canvas_design(&state, UID, &session, "file_none").await.unwrap_err(), CanvasRefusal::NotFound(_)));
    }

    #[tokio::test]
    async fn only_a_design_of_the_users_conversation_takes_a_version() {
        let (state, _pool) = crate::api::test_support::test_chat_with_pool();
        let (session, page) = design_with_page(&state).await;
        let refused = |result: Result<Value, CanvasRefusal>| format!("{:?}", result.unwrap_err());
        assert!(refused(save_canvas_version(&state, UID + 1, &session, &page, "<p>x</p>", None, CanvasMade::Edit).await).contains("NotFound"));
        assert!(refused(save_canvas_version(&state, UID, &session, "file_missing", "<p>x</p>", None, CanvasMade::Edit).await).contains("NotFound"));
        let big = "a".repeat(ai_harness::PAGE_MAX_BYTES + 1);
        assert!(refused(save_canvas_version(&state, UID, &session, &page, &big, None, CanvasMade::Edit).await).contains("TooLarge"));
        // Another conversation's page is not found in this one.
        let other = state.app.ai_chat_store.create_session(UID, None, None).unwrap().id;
        assert!(refused(save_canvas_version(&state, UID, &other, &page, "<p>x</p>", None, CanvasMade::Edit).await).contains("NotFound"));
        // A turn writing the conversation: the line would land inside its answer.
        state.app.ai_chat_store.append_message(&session, UID, MessageRole::Assistant, "", None, MessageStatus::Streaming, false).unwrap();
        assert!(refused(save_canvas_version(&state, UID, &session, &page, "<p>x</p>", None, CanvasMade::Tweaks).await).contains("TurnRunning"));
    }
}
