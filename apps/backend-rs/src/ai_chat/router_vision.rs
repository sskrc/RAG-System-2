//! What a picture is described by, and whether the model takes it itself: AI-Router's
//! (chat-on-ai-router-2026-11-01.md). The files' tools and the camera's one frame
//! show a model a picture, or tell it in words what is in it; the words are made by
//! a model that takes images, asked through the router's compatible chat
//! (`/v1/chat/completions`, the class `interactive`), so this side holds no model of
//! its own for it.

use super::*;
use ai_router_client::{CallOptions, Capabilities, LeaseClass, Reach, ServiceKind};
use base64::engine::general_purpose::STANDARD;

/// Whether the router's row or bundle `row` takes images (what the router says of
/// it). A turn whose row is not known takes none: it is told in words.
pub(super) fn takes_images(state: &ServerChat, row: Option<&str>) -> bool {
    let router = state.liveness.router();
    match (router.capabilities(), row) {
        (Some(capabilities), Some(row)) => row_takes_images(capabilities, row),
        _ => false,
    }
}

fn row_takes_images(capabilities: &Capabilities, row: &str) -> bool {
    capabilities.rows_of(ServiceKind::Llm).any(|llm| llm.id == row && llm.images == Some(true))
        || capabilities.bundles.iter().any(|bundle| bundle.name == row && bundle.images == Some(true))
}

/// Whether the row or bundle `id` may take images: its abilities say so, or say
/// nothing (the router knows only what the admin wrote; an Ollama model says what it
/// takes when it is asked, and a picture sent to one that does not is answered in words
/// that say so).
fn may_take_images(capabilities: &Capabilities, id: &str) -> bool {
    capabilities.rows_of(ServiceKind::Llm).any(|llm| llm.id == id && llm.images != Some(false) && llm.state != Reach::Down)
        || capabilities.bundles.iter().any(|bundle| bundle.name == id && bundle.images != Some(false) && bundle.state.answers())
}

/// The model that describes: `prefer` when it may take images, else a row that is
/// said to take them, else one that is not said not to, never one found down; else a
/// bundle of the same.
pub(super) fn vision_model(capabilities: &Capabilities, prefer: Option<&str>) -> Option<String> {
    if let Some(prefer) = prefer.filter(|row| may_take_images(capabilities, row)) {
        return Some(prefer.to_string());
    }
    let rows = || capabilities.rows_of(ServiceKind::Llm).filter(|row| row.state != Reach::Down);
    rows()
        .find(|row| row.images == Some(true))
        .or_else(|| rows().find(|row| row.images.is_none()))
        .map(|row| row.id.clone())
        .or_else(|| capabilities.bundles.iter().find(|bundle| bundle.images != Some(false) && bundle.state.answers()).map(|bundle| bundle.name.clone()))
}

/// What the picture `bytes` of type `mime` shows, in the words `prompt` asks for.
pub(super) async fn describe(state: &ServerChat, uid: u32, bytes: &[u8], mime: &str, prompt: &str, prefer: Option<&str>) -> Result<String, String> {
    let router = state.liveness.router();
    let model = router
        .capabilities()
        .and_then(|capabilities| vision_model(capabilities, prefer))
        .ok_or_else(|| "画像を読めるモデルが AI-Router にありません".to_string())?;
    let line = super::router_turn::router_line(state, &uid.to_string()).await?;
    let url = format!("data:{mime};base64,{}", base64::Engine::encode(&STANDARD, bytes));
    let message = json!({"role": "user", "content": [{"type": "text", "text": prompt}, {"type": "image_url", "image_url": {"url": url}}]});
    line.client
        .chat(&model, &[message], false, None, &CallOptions::class(LeaseClass::Interactive))
        .await
        .map_err(|error| super::router_turn::router_trouble(&error))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn capabilities(rows: Value, bundles: Value) -> Capabilities {
        let mut value = super::super::fake_turns::capabilities();
        value["rows"] = rows;
        value["bundles"] = bundles;
        serde_json::from_value(value).unwrap()
    }

    /// The model that describes is the turn's own when it takes images, else one of the
    /// router's that does, never one found down; none when none does.
    #[test]
    fn the_description_is_made_by_a_model_that_takes_images() {
        let rows = json!([
            {"id": "text", "service": "ollama", "kind": "llm", "state": "up", "external": false, "images": false},
            {"id": "down", "service": "ollama", "kind": "llm", "state": "down", "external": false, "images": true},
            {"id": "eyes", "service": "ollama", "kind": "llm", "state": "up", "external": false, "images": true},
        ]);
        let capabilities = capabilities(rows, json!([]));
        assert_eq!(vision_model(&capabilities, Some("text")).as_deref(), Some("eyes"), "the turn's row does not, another does");
        let unsaid = self::capabilities(json!([{"id": "unsaid", "service": "ollama", "kind": "llm", "state": "up", "external": false}]), json!([]));
        assert_eq!(vision_model(&unsaid, Some("unsaid")).as_deref(), Some("unsaid"), "a row that is not said not to take images may");
        assert!(!row_takes_images(&unsaid, "unsaid"), "but is not shown a picture straight: only a row that is said to");
        assert_eq!(vision_model(&capabilities, Some("eyes")).as_deref(), Some("eyes"));
        assert_eq!(vision_model(&capabilities, None).as_deref(), Some("eyes"), "not the one found down");
        let blind = self::capabilities(json!([{"id": "text", "service": "ollama", "kind": "llm", "state": "up", "external": false, "images": false}]), json!([]));
        assert_eq!(vision_model(&blind, None), None);
        assert!(row_takes_images(&capabilities, "eyes") && !row_takes_images(&capabilities, "text"));
    }
}
