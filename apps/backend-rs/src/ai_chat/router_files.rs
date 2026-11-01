//! The files a turn on AI-Router takes in and brings back
//! (chat-on-ai-router-2026-11-01.md).
//!
//! Going in: what the model is to read by `chat:<id>` of a picture or a
//! recording is put in the router's store when the turn needs it (the files of
//! this turn's message). The conversation's file keeps its id and the router's
//! id of it is kept beside it, so the tools of both sides find it by the one
//! the model is told. Documents and text are not files to the router: their
//! words are in the message.
//!
//! Coming back: the files the router's tools made (`files` of the turn) are
//! copied into the conversation, each under an id of ours, with the router's
//! kept beside it, on the answer's message.

use super::*;
use ai_router_client::RouterClient;

/// The most one file the router made is taken in at: it is read into memory to
/// be written under the floor of the disk (`ChatFiles::write_bytes`).
const MAX_BROUGHT_BYTES: usize = 256 * 1024 * 1024;

/// Why a file could not be given to the router, in the words the answer shows.
fn refused(name: &str, error: &ai_router_client::Error) -> String {
    match error.code() {
        Some("files_full") => format!("{name} を AI-Router の置き場に置けませんでした (置き場がいっぱいです)。"),
        Some("file_too_large") => format!("{name} は AI-Router の 1 ファイルの大きさの上限を超えています。"),
        Some("unsupported_file") | Some("unsupported_media_type") => format!("{name} は AI-Router が読めない形式です。"),
        _ if error.status() == Some(415) => format!("{name} は AI-Router が読めない形式です。"),
        _ => format!("{name} を AI-Router に渡せませんでした: {error}"),
    }
}

/// The router's id of each of the request's attachments that was given to it,
/// by the attachment's place in the request: a picture the message carries and
/// a recording uploaded ahead. A shared camera frame (words only) and the
/// documents (their words are in the message) are not.
pub(super) async fn send_attachments(state: &ServerChat, router: &RouterClient, uid: u32, request: &ChatRequest) -> Result<Vec<Option<String>>, String> {
    let mut ids = Vec::with_capacity(request.attachments.len());
    for att in &request.attachments {
        ids.push(send_one(state, router, uid, att).await?);
    }
    Ok(ids)
}

async fn send_one(state: &ServerChat, router: &RouterClient, uid: u32, att: &ChatAttachment) -> Result<Option<String>, String> {
    if att.live {
        return Ok(None);
    }
    let name = att.name.trim();
    if let Some(upload_id) = att.upload_id.as_deref().map(str::trim).filter(|id| !id.is_empty()) {
        let Some(staged) = staged_upload(&state.app.storage, uid, upload_id) else {
            return Ok(None);
        };
        let file = fs::File::open(&staged.path).await.map_err(|error| format!("{name}: {error}"))?;
        let length = file.metadata().await.map_err(|error| format!("{name}: {error}"))?.len();
        let body = reqwest::Body::wrap_stream(tokio_util::io::ReaderStream::new(file));
        let stored = router.upload_file_body(&staged.name, length, body).await.map_err(|error| refused(&staged.name, &error))?;
        return Ok(Some(stored.id));
    }
    if !is_image_attachment(att) {
        return Ok(None);
    }
    let Some(payload) = att.data.as_deref() else {
        return Ok(None);
    };
    let Some((declared_mime, bytes)) = parse_data_url(payload) else {
        return Ok(None);
    };
    let mime = if att.mime.trim().is_empty() { declared_mime } else { att.mime.trim().to_ascii_lowercase() };
    // A converted copy, not the bytes sent (SC-25): what the router is given is
    // a picture the converter read and wrote again.
    let copy = super::image_copy::from_bytes(bytes, &mime).await.map_err(|error| format!("{name}: {error}"))?;
    let stored = router.upload_file(name, copy.bytes).await.map_err(|error| refused(name, &error))?;
    Ok(Some(stored.id))
}

/// What the screen draws of a file of the conversation a tool made (the card's
/// `generated`).
fn generated_of(id: &str, name: &str, mime: &str, kind: &str, size: usize) -> Value {
    json!({"id": id, "name": name, "mime": mime, "kind": kind, "size": size})
}

/// Takes the files the router's tools made into the conversation: their bytes
/// from the router, written under their ids, and a row on `message_id` for
/// each. The files taken, as the screen draws them; one that could not be
/// taken is left out (the router keeps it until its period ends).
pub(super) async fn bring_in(state: &ServerChat, router: &RouterClient, session_id: &str, message_id: &str, files: &[Value]) -> Vec<Value> {
    let mut brought = Vec::new();
    for file in files {
        let Some(id) = file.get("id").and_then(Value::as_str) else { continue };
        let text = |key: &str| file.get(key).and_then(Value::as_str).unwrap_or_default();
        let bytes = match router.file_content(id, MAX_BROUGHT_BYTES).await {
            Ok(bytes) => bytes,
            Err(error) => {
                tracing::warn!(%error, id, "AI chat: a file the router made could not be taken in");
                continue;
            }
        };
        let name = if text("filename").is_empty() { id } else { text("filename") };
        let mime = if text("mime_type").is_empty() { "application/octet-stream" } else { text("mime_type") };
        let kind = if text("kind") == "image" { "image" } else { "document" };
        let ours = Uuid::new_v4().to_string();
        if !state.chat_files.write_bytes(session_id, &ours, &bytes).await {
            tracing::warn!(id, "AI chat: a file the router made went nowhere");
            continue;
        }
        if let Err(error) = state.chat_files.append(message_id, Some(&ours), kind, name, mime, bytes.len() as i64) {
            tracing::warn!(%error, id, "AI chat: recording a file the router made failed");
            continue;
        }
        if let Err(error) = state.app.ai_chat_store.set_router_file(&ours, id) {
            tracing::warn!(%error, id, "AI chat: recording the router's id of a file failed");
        }
        brought.push(generated_of(&ours, name, mime, kind, bytes.len()));
    }
    brought
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refused_file_says_why_in_words() {
        let full = ai_router_client::Error::Status { status: 507, code: "files_full".into(), retry_after_seconds: None };
        assert!(refused("a.png", &full).contains("いっぱい"));
        let odd = ai_router_client::Error::Status { status: 415, code: String::new(), retry_after_seconds: None };
        assert!(refused("a.xyz", &odd).contains("読めない形式"));
    }
}
