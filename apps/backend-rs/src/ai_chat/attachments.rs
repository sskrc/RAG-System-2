use super::*;

pub(super) fn is_image_attachment(att: &ChatAttachment) -> bool {
    let ext = file_ext_lower(&att.name);
    let mime = att.mime.to_ascii_lowercase();
    att.kind.eq_ignore_ascii_case("image")
        || mime.starts_with("image/")
        || image_exts().contains(ext.as_str())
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
    document_exts().contains(ext.as_str())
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
    state: &Arc<ApiState>,
    uid: u32,
    request: &ChatRequest,
    query_text: &str,
    progress: &Progress,
) -> ChatAttachmentContext {
    let mut text_blocks = Vec::new();
    let mut total_text_chars = 0usize;
    let needs_image_analysis =
        request.image.is_some() || request.attachments.iter().any(is_image_attachment);
    let caption_model = if needs_image_analysis {
        match resolve_image_model(state, request.model_id.as_deref()).await {
            Ok(model) => Some(model),
            Err(error) => {
                tracing::warn!(%error, "chat image model resolution failed");
                None
            }
        }
    } else {
        None
    };

    if let Some(image_data) = request.image.as_ref() {
        if let Some((mime, bytes)) = parse_data_url(image_data) {
            if mime.starts_with("image/") {
                if let Some(model) = caption_model.as_ref() {
                    // A converted copy, not the bytes sent (SC-25).
                    let copy = super::image_copy::from_bytes(bytes, &mime).await;
                    if let Ok(caption) = match copy {
                        Ok(copy) => analyze_image(state, model, &copy.bytes, copy.mime, query_text).await,
                        Err(error) => Err(error),
                    } {
                        if !caption.trim().is_empty() {
                            text_blocks.push(format!("添付画像の解析結果:\n{}", caption.trim()));
                        }
                    }
                } else {
                    text_blocks
                        .push("添付画像の解析結果:\n画像を読み取れませんでした。".to_string());
                }
            }
        }
    }

    for att in &request.attachments {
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

        let payload = att
            .content.as_deref()
            .or(att.data.as_deref())
            .or(att.data_url.as_deref());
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
            if is_image_attachment(att) {
                if let Some(model) = caption_model.as_ref() {
                    // A converted copy, not the bytes sent (SC-25).
                    let copy = super::image_copy::from_bytes(bytes, &mime_l).await;
                    if let Ok(caption) = match copy {
                        Ok(copy) => analyze_image(state, model, &copy.bytes, copy.mime, query_text).await,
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

pub(super) async fn analyze_image_with_ollama(
    state: &ApiState,
    base_url: &str,
    model: &str,
    bytes: &[u8],
    mime: &str,
    query_text: &str,
) -> Result<String, String> {
    let model = model.trim();
    if model.is_empty() {
        return Err("Ollama image model is empty".to_string());
    }
    let image_b64 = BASE64_STANDARD.encode(bytes);
    let messages = vec![json!({
        "role": "user",
        "content": format!(
            "この画像を日本語で簡潔に説明してください。必要なら画像内テキストもできるだけ抽出してください。質問の文脈: {}",
            trim_text(query_text, 400)
        ),
        "images": [image_b64],
    })];

    let body = json!({
        "model": model,
        "messages": messages,
        "stream": false,
        "options": {
            "temperature": 0.2
        }
    });
    let response = state
        .ai_client
        .post(ollama_url(base_url, "/api/chat"))
        .json(&body)
        .timeout(crate::common::http::INFERENCE_REQUEST_TIMEOUT)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!(
            "ollama vision request failed: HTTP {}",
            response.status()
        ));
    }
    // Read up to a limit, as the OpenAI-compatible side is (SE-60).
    let payload: Value = crate::common::http::read_json_as_capped(
        response,
        crate::common::http::AI_RESPONSE_MAX_BYTES,
    )
    .await?;
    let text = payload
        .get("message")
        .and_then(Value::as_object)
        .and_then(|msg| msg.get("content"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let thinking = payload
        .get("message")
        .and_then(Value::as_object)
        .and_then(|msg| msg.get("thinking"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let mut out = String::new();
    if !text.is_empty() {
        out.push_str(&text);
    }
    if !thinking.is_empty() && out.is_empty() {
        out.push_str(&thinking);
    }
    if out.is_empty() {
        out.push_str("画像の解析結果を取得できませんでした。");
    }
    let _ = mime;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::http::{endless_server, AI_RESPONSE_MAX_BYTES};

    /// SE-60: the reply to a vision request is read up to a limit, as the
    /// OpenAI-compatible side is; an Ollama that never ends the body does not
    /// fill the root backend's memory.
    #[tokio::test]
    async fn an_endless_ollama_vision_reply_is_cut_at_the_limit() {
        let state = crate::api::test_support::test_state();
        let server = endless_server::serve().await;
        let result = endless_server::within(analyze_image_with_ollama(
            &state, &server.url, "m", b"x", "image/png", "q",
        ))
        .await;
        assert!(result.unwrap_err().contains("larger than"));
        server.assert_read_at_most(AI_RESPONSE_MAX_BYTES);
    }
}
