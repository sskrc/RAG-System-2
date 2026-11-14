//! The files a turn on the chat server takes in and brings back
//! (ai-chat-turns-s3-2026-11-13.md; ai-chat's `chat-protocol.md` 4.5 and 5).
//!
//! Going in: what the model is to read by `chat:<id>` of a picture or a
//! recording is put in the chat server's store when the turn needs it (the
//! files of this turn's message). The conversation's file keeps its id and the
//! chat server's id of it is kept beside it, so the tools of both sides find it
//! by the one the model is told. Documents and text are not files to the chat
//! server: their words are in the message.
//!
//! Handed over: a file of the user's folders that a tool of the chat server's is
//! to work on (`run_code`, the media tools) is put there by the app's own tool
//! `copy_to_chat`, after the user's right to read it is checked here, and named
//! in the tool's answer (`files`). It stays a file of the folders: nothing of it
//! is kept in the conversation.
//!
//! Coming back: the files the chat server's tools made (`files` of the turn)
//! are copied into the conversation, each under an id of ours, with the chat
//! server's kept beside it, on the answer's message.
//!
//! Every one of these is the user's at the chat server: put and read under the
//! user's short token (`chat_line`), never the app's own.

use super::*;
use crate::services::chat_server::{Error as ChatError, UserLine};

/// The most one file the chat server made is taken in at: it is read into
/// memory to be written under the floor of the disk (`ChatFiles::write_bytes`).
const MAX_BROUGHT_BYTES: usize = 256 * 1024 * 1024;

/// How many files one call of `copy_to_chat` hands over.
pub(super) const MAX_HANDED_FILES: usize = 8;

/// The name of the tool that hands files of the folders to the conversation.
pub(super) const COPY_TO_CHAT: &str = "copy_to_chat";

/// Why a file could not be given to the chat server, in the words the answer shows.
fn refused(name: &str, error: &ChatError) -> String {
    match error.code() {
        Some("files_full") => format!("{name} をチャットサーバーの置き場に置けませんでした (置き場がいっぱいです)。"),
        Some("file_too_large") => format!("{name} はチャットサーバーの 1 ファイルの大きさの上限を超えています。"),
        Some("files_not_allowed") => format!("{name} を置けません。このサーバーのチャットサーバーのトークンは、ファイルを置くことを許していません。"),
        _ => format!("{name} をチャットサーバーに渡せませんでした。{}", super::chat_line::chat_trouble(error)),
    }
}

/// Puts the file at `path` in the chat server's store as the user's, streamed.
/// The file is opened for each try (a token made anew sends it again).
async fn put_path(line: &UserLine, name: &str, path: &Path) -> Result<crate::services::chat_server::StoredFile, ChatError> {
    line.call(|server| async move {
        let unreadable = |_| ChatError::Unreadable("the file could not be opened".to_string());
        let file = fs::File::open(path).await.map_err(unreadable)?;
        let length = file.metadata().await.map_err(unreadable)?.len();
        let body = reqwest::Body::wrap_stream(tokio_util::io::ReaderStream::new(file));
        server.upload_file_body(name, length, body).await
    })
    .await
}

/// The chat server's id of each of the request's attachments that was given to
/// it, by the attachment's place in the request: a picture the message carries
/// and a recording uploaded ahead. A shared camera frame (words only) and the
/// documents (their words are in the message) are not.
pub(super) async fn send_attachments(state: &ServerChat, line: &UserLine, uid: u32, request: &ChatRequest) -> Result<Vec<Option<String>>, String> {
    let mut ids = Vec::with_capacity(request.attachments.len());
    for att in &request.attachments {
        ids.push(send_one(state, line, uid, att).await?);
    }
    Ok(ids)
}

async fn send_one(state: &ServerChat, line: &UserLine, uid: u32, att: &ChatAttachment) -> Result<Option<String>, String> {
    if att.live {
        return Ok(None);
    }
    let name = att.name.trim();
    if let Some(upload_id) = att.upload_id.as_deref().map(str::trim).filter(|id| !id.is_empty()) {
        let Some(staged) = staged_upload(&state.app.storage, uid, upload_id) else {
            return Ok(None);
        };
        let stored = put_path(line, &staged.name, &staged.path).await.map_err(|error| refused(&staged.name, &error))?;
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
    // A converted copy, not the bytes sent (SC-25): what the chat server is
    // given is a picture the converter read and wrote again.
    let copy = super::image_copy::from_bytes(bytes, &mime).await.map_err(|error| format!("{name}: {error}"))?;
    let bytes = bytes::Bytes::from(copy.bytes);
    let stored = line.call(|server| { let bytes = bytes.clone(); async move { server.upload_file(name, bytes).await } }).await.map_err(|error| refused(name, &error))?;
    Ok(Some(stored.id))
}

/// `copy_to_chat`: files of the user's folders handed to the conversation, for
/// the chat server's own tools to work on. Each is one the user can read (the
/// same look-up as `read_file`: a name the user cannot see is not there), put
/// in the chat server's store as the user's, and named in the answer's `files`.
pub(super) async fn hand_over(state: &ServerChat, uid: u32, line: Option<&UserLine>, call: &ToolCall, step: usize) -> Result<ToolResult, ToolError> {
    let Some(line) = line else {
        return Err(ToolError::final_error("copy_to_chat は会話のターンの中でだけ使えます"));
    };
    let mut targets = parse_string_list(call.arguments.get("targets"));
    if targets.is_empty() {
        targets.extend(field_str_any(&call.arguments, &["target", "path", "file"]).map(str::to_string));
    }
    if targets.is_empty() {
        return Err("targets is required".to_string().into());
    }
    if targets.len() > MAX_HANDED_FILES {
        return Err(format!("一度に渡せるのは {MAX_HANDED_FILES} 個までです").into());
    }
    // What the chat server takes for one file, as it last said; it checks again.
    let limit = state.liveness.chat_server().capabilities().map(|capabilities| capabilities.token.max_file_bytes).filter(|limit| *limit > 0);
    let mut result = ToolResult::ok(&call.name, &call.id, step, String::new());
    let mut lines = vec!["会話のファイルにしました (元のファイルはそのままです):".to_string()];
    let mut errors = Vec::new();
    for target in &targets {
        match hand_one(state, uid, line, target, limit).await {
            Ok((id, source, size)) => {
                lines.push(format!("- {target} ({size} bytes)"));
                result.given_files.push(id);
                result.sources.push(source);
            }
            Err(error) => errors.push(format!("{target}: {error}")),
        }
    }
    if result.given_files.is_empty() {
        return Err(errors.into_iter().next().unwrap_or_else(|| "渡せるファイルがありません".to_string()).into());
    }
    if !errors.is_empty() {
        lines.push("渡せなかったもの:".to_string());
        lines.extend(errors.iter().map(|error| format!("- {error}")));
    }
    result.content = lines.join("\n");
    result.file_count = Some(result.given_files.len());
    result.source_count = Some(result.sources.len());
    result.summary = Some(format!("{} 個のファイルを会話に渡しました", result.given_files.len()));
    Ok(result)
}

/// One file handed over: the chat server's id of it, its row for the screen and its size.
async fn hand_one(state: &ServerChat, uid: u32, line: &UserLine, target: &str, limit: Option<u64>) -> Result<(String, Value, u64), String> {
    if reference_id(target).is_some() {
        return Err("これはもう会話のファイルです (chat:<id> のまま使えます)".to_string());
    }
    // As the user sees the tree: a name they cannot see is not there.
    let inode = resolve_inode_by_path(state, target, uid).await?;
    if inode.kind == FileKind::Directory {
        return Err("フォルダは渡せません。ファイルを指定してください".to_string());
    }
    if limit.is_some_and(|limit| inode.size > limit) {
        return Err(format!("大きすぎます ({} bytes)。チャットサーバーの 1 ファイルの上限を超えています", inode.size));
    }
    // As its backend opened it (security-review-fixes-2026-10-06.md SR-91).
    let readable = state.app.files.read(&inode).map_err(|_| "file not found".to_string())?;
    let stored = put_path(line, &inode.name, readable.path()).await.map_err(|error| refused(&inode.name, &error))?;
    let path = state.app.metadata.full_path(inode.id).unwrap_or_else(|_| target.to_string());
    Ok((stored.id, build_file_source(&path, &inode.name, &inode.file_uuid, "file", Some(inode.size), Some(inode.id)), inode.size))
}

/// What the screen draws of a file of the conversation a tool made (the card's
/// `generated`).
fn generated_of(id: &str, name: &str, mime: &str, kind: &str, size: usize) -> Value {
    json!({"id": id, "name": name, "mime": mime, "kind": kind, "size": size})
}

/// Takes the files the chat server's tools made into the conversation: their
/// bytes from the chat server (as the user's), written under their ids, and a
/// row on `message_id` for each. The files taken, as the screen draws them; one
/// that could not be taken is left out (the chat server keeps it until its
/// period ends), and one the conversation holds already is not taken twice.
pub(super) async fn bring_in(state: &ServerChat, line: &UserLine, uid: u32, session_id: &str, message_id: &str, files: &[Value]) -> Vec<Value> {
    let mut brought = Vec::new();
    for file in files {
        let Some(id) = file.get("id").and_then(Value::as_str) else { continue };
        if matches!(state.chat_files.find_in(uid, Some(session_id), id), Ok(Some(_))) {
            continue;
        }
        let text = |key: &str| file.get(key).and_then(Value::as_str).unwrap_or_default();
        let bytes = match line.call(|server| async move { server.file_content(id, MAX_BROUGHT_BYTES).await }).await {
            Ok(bytes) => bytes,
            Err(error) => {
                tracing::warn!(%error, id, "AI chat: a file the chat server made could not be taken in");
                continue;
            }
        };
        let name = if text("filename").is_empty() { id } else { text("filename") };
        let mime = if text("mime_type").is_empty() { "application/octet-stream" } else { text("mime_type") };
        let kind = if text("kind") == "image" { "image" } else { "document" };
        let ours = Uuid::new_v4().to_string();
        if !state.chat_files.write_bytes(session_id, &ours, &bytes).await {
            tracing::warn!(id, "AI chat: a file the chat server made went nowhere");
            continue;
        }
        if let Err(error) = state.chat_files.append(message_id, Some(&ours), kind, name, mime, bytes.len() as i64) {
            tracing::warn!(%error, id, "AI chat: recording a file the chat server made failed");
            continue;
        }
        if let Err(error) = state.app.ai_chat_store.set_server_file(&ours, id) {
            tracing::warn!(%error, id, "AI chat: recording the chat server's id of a file failed");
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
        let full = ChatError::Status { status: 507, code: "files_full".into(), retry_after_seconds: None };
        assert!(refused("a.png", &full).contains("いっぱい"));
        let large = ChatError::Status { status: 413, code: "file_too_large".into(), retry_after_seconds: None };
        assert!(refused("a.mov", &large).contains("上限"));
        let away = ChatError::Unreachable("connection refused".into());
        assert!(refused("a.png", &away).contains("届きません"));
    }
}
