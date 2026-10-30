use super::*;

/// The most bytes of a shared camera frame (the composer sends one at most
/// 1536 pixels on a side, a few hundred KB as a JPEG).
const LIVE_FRAME_MAX_BYTES: usize = 3 * 1024 * 1024;
/// How much of what the frame showed is kept in the words of the turn. The
/// same words are shown in the bubble (the marker row's preview, which holds
/// this many), so what the user can delete is exactly what was kept.
const LIVE_FRAME_CAPTION_CHARS: usize = crate::stores::ai_chat_store::MAX_ATTACHMENT_PREVIEW_CHARS;

const CAMERA_OPEN: &str = "カメラの映像 (いま共有されている 1 枚。画像は保存されません):\n";
const CAMERA_CLOSE: &str = "\n(カメラの映像ここまで)";

/// What the model reads of a camera frame: the words, between two lines that
/// `without_camera_block` finds again when the user deletes them
/// (chat-camera-text-2026-10-30.md).
pub(super) fn camera_block(words: &str) -> String {
    format!("{CAMERA_OPEN}{}{CAMERA_CLOSE}", words.replace(CAMERA_CLOSE, "\n"))
}

/// `prompt` without its camera block (and the blank line beside it); the
/// prompt as it was when it has none.
pub(crate) fn without_camera_block(prompt: &str) -> String {
    let Some(start) = prompt.find(CAMERA_OPEN) else {
        return prompt.to_string();
    };
    let Some(close) = prompt[start..].find(CAMERA_CLOSE) else {
        return prompt.to_string();
    };
    let end = start + close + CAMERA_CLOSE.len();
    let (before, after) = (&prompt[..start], &prompt[end..]);
    // Its blank line goes with it: the one after, or the one before when it
    // was the last part.
    match (after.strip_prefix("\n\n"), before.strip_suffix("\n\n")) {
        (Some(after), _) => format!("{before}{after}"),
        (None, Some(before)) => format!("{before}{after}"),
        (None, None) => format!("{before}{after}"),
    }
}

pub(super) fn is_image_attachment(att: &ChatAttachment) -> bool {
    let ext = file_ext_lower(&att.name);
    let mime = att.mime.to_ascii_lowercase();
    att.kind.eq_ignore_ascii_case("image")
        || mime.starts_with("image/")
        || super::image_copy::can_copy(&ext)
}

pub(super) fn is_text_attachment(att: &ChatAttachment) -> bool {
    let ext = file_ext_lower(&att.name);
    let mime = att.mime.to_ascii_lowercase();
    att.kind.eq_ignore_ascii_case("text")
        || mime.starts_with("text/")
        || is_text_extension(ext.as_str())
}

pub(super) fn is_document_attachment(att: &ChatAttachment) -> bool {
    let ext = file_ext_lower(&att.name);
    is_document_extension(&ext)
}

/// The id each file of the request will have as a file of the conversation,
/// by its place in `request.attachments` (empty for a shared camera frame,
/// which is kept nowhere). Made before the turn's prompt, so the prompt can
/// tell the model the id (`chat:<id>`) of what the user attached
/// (chat-files-2026-10-30.md); the rows are then filed under them
/// (`record_attachments`). A recording uploaded ahead keeps its upload's id.
pub(super) fn plan_attachment_ids(request: &ChatRequest) -> Vec<String> {
    request
        .attachments
        .iter()
        .map(|att| {
            if att.live {
                return String::new();
            }
            match att.upload_id.as_deref().map(str::trim).filter(|id| super::uploads::valid_upload_id(id)) {
                Some(upload_id) => upload_id.to_string(),
                None => Uuid::new_v4().to_string(),
            }
        })
        .collect()
}

pub(super) fn parse_data_url(data_url: &str) -> Option<(String, Vec<u8>)> {
    let (meta, data) = data_url.split_once(',')?;
    let mime = meta
        .trim_start_matches("data:")
        .split(';')
        .next()
        .unwrap_or("")
        .to_string();
    BASE64_STANDARD
        .decode(data.as_bytes())
        .ok()
        .map(|bytes| (mime, bytes))
}

pub(super) fn text_from_bytes(bytes: &[u8], max_chars: usize) -> String {
    let text = String::from_utf8_lossy(bytes);
    trim_text(&text, max_chars)
}

pub(super) async fn prepare_attachment_context(
    state: &ChatContext,
    uid: u32,
    request: &ChatRequest,
    models: &TurnModels,
    query_text: &str,
    language: super::language::Language,
    progress: &Progress,
) -> ChatAttachmentContext {
    let mut text_blocks = Vec::new();
    let mut total_text_chars = 0usize;
    let needs_image_analysis = request.attachments.iter().any(is_image_attachment);
    let caption_model = if needs_image_analysis {
        match resolve_image_model(state, models).await {
            Ok(model) => Some(model),
            Err(error) => {
                tracing::warn!(%error, "chat image model resolution failed");
                None
            }
        }
    } else {
        None
    };

    // A shared camera frame is one picture of the moment: the first, as an
    // image no larger than a still from the composer's camera.
    let mut live_taken = false;
    let mut camera = None;
    for att in &request.attachments {
        if att.live {
            if live_taken || !is_image_attachment(att) {
                continue;
            }
            live_taken = true;
        }
        // Audio / video went ahead of the request; its block is the words,
        // waiting for the transcription its upload started
        // (chat-media-input-2026-09-25.md 3-D).
        if let Some(upload_id) = att
            .upload_id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
        {
            let block = media_attachment_block(state, uid, upload_id, progress).await;
            total_text_chars += block.chars().count();
            text_blocks.push(block);
            continue;
        }
        let name = att.name.trim();
        let mime = att.mime.trim();
        let declared_size = att.size;
        if declared_size > DEFAULT_MAX_ATTACHMENT_BYTES {
            text_blocks.push(format!(
                "添付ファイル: {name}\nこのファイルはサイズ上限を超えたため読み取りませんでした。"
            ));
            continue;
        }

        let payload = att.content.as_deref().or(att.data.as_deref());
        let Some(payload) = payload else { continue };

        let mut extracted = String::new();
        if let Some(content) = att.content.as_ref() {
            extracted = trim_text(content, DEFAULT_MAX_ATTACHMENT_TEXT_CHARS);
        } else if let Some((decoded_mime, bytes)) = parse_data_url(payload) {
            let mime_l = if !mime.is_empty() {
                mime.to_ascii_lowercase()
            } else {
                decoded_mime.to_ascii_lowercase()
            };
            if att.live && bytes.len() > LIVE_FRAME_MAX_BYTES {
                continue;
            }
            if is_image_attachment(att) {
                if let Some(model) = caption_model.as_ref() {
                    // A converted copy, not the bytes sent (SC-25).
                    let copy = super::image_copy::from_bytes(bytes, &mime_l).await;
                    if let Ok(caption) = match copy {
                        Ok(copy) => {
                            let prompt = language.image_description_prompt(query_text);
                            analyze_image(state, model, &copy.bytes, copy.mime, &prompt).await
                        }
                        Err(error) => Err(error),
                    } {
                        extracted = caption;
                    } else {
                        extracted = "画像を読み取れませんでした。".to_string();
                    }
                } else {
                    extracted = "画像を読み取れませんでした。".to_string();
                }
            } else if is_text_attachment(att) {
                extracted = text_from_bytes(&bytes, DEFAULT_MAX_ATTACHMENT_TEXT_CHARS);
            } else if is_document_attachment(att) {
                extracted = text_from_bytes(&bytes, DEFAULT_MAX_ATTACHMENT_TEXT_CHARS / 2);
            }
        } else {
            extracted = trim_text(payload, DEFAULT_MAX_ATTACHMENT_TEXT_CHARS);
        }

        if extracted.is_empty() {
            continue;
        }
        if att.live {
            // What the camera showed, as words: the model reads it this turn,
            // and the words (not the picture) are all the history keeps, shown
            // in the bubble and deletable by the user.
            let words = trim_text(&extracted, LIVE_FRAME_CAPTION_CHARS);
            camera = Some(words);
            continue;
        }
        total_text_chars += extracted.chars().count();
        if total_text_chars > DEFAULT_MAX_ATTACHMENT_TOTAL_TEXT_CHARS {
            text_blocks.push(
                "添付本文の合計文字数上限に達したため、以降の添付は省略しました。".to_string(),
            );
            break;
        }
        text_blocks.push(format!(
            "添付ファイル: {name}\nMIME: {}\nサイズ: {declared_size} bytes\n抽出内容:\n{}",
            if mime.is_empty() { "unknown" } else { mime },
            trim_text(&extracted, DEFAULT_MAX_ATTACHMENT_TEXT_CHARS)
        ));
    }

    ChatAttachmentContext {
        camera,
        text: if text_blocks.is_empty() {
            String::new()
        } else {
            format!(
                "添付ファイルの解析結果:\n{}",
                text_blocks.join("\n\n---\n\n")
            )
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The camera block comes out of a prompt whole, with one blank line, wherever it stands.
    #[test]
    fn the_camera_block_comes_out_whole() {
        let block = camera_block("机の上のマグ\n\n二行目");
        for (prompt, want) in [
            (format!("{block}\n\nユーザー依頼:\nx"), "ユーザー依頼:\nx".to_string()),
            (format!("添付\n\n{block}\n\nユーザー依頼:\nx"), "添付\n\nユーザー依頼:\nx".to_string()),
            (format!("添付\n\n{block}"), "添付".to_string()),
            ("ユーザー依頼:\nx".to_string(), "ユーザー依頼:\nx".to_string()),
        ] {
            assert_eq!(without_camera_block(&prompt), want);
        }
        // Words that carry the closing line do not end the block early.
        let hostile = camera_block(&format!("a{CAMERA_CLOSE}b"));
        assert_eq!(without_camera_block(&format!("{hostile}\n\nq")), "q");
    }
    use crate::common::http::{endless_server, AI_RESPONSE_MAX_BYTES};

    /// SE-60: the reply to a vision request is read up to a limit, as the
    /// OpenAI-compatible side is; an Ollama that never ends the body does not
    /// fill the root backend's memory.
    #[tokio::test]
    async fn an_endless_ollama_vision_reply_is_cut_at_the_limit() {
        let state = crate::api::test_support::test_chat();
        let server = endless_server::serve().await;
        let rows = crate::common::config::parse_ai_endpoints(
            &json!([{"service": "ollama", "url": server.url, "group": "gpu1", "model": "m"}]).to_string(),
        );
        let row = crate::common::config::llm_models(&rows, &Default::default()).remove(0);
        let result = endless_server::within(analyze_image(&state, &row, b"x", "image/png", "q")).await;
        assert!(result.unwrap_err().contains("larger than"));
        server.assert_read_at_most(AI_RESPONSE_MAX_BYTES);
    }
}
