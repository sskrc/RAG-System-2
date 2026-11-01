//! `save_chat_files`: the files the conversation holds (what the user attached
//! and what AI-Router's tools made) written into a folder of the user's
//! storage, by a card the user clicks. The files' tool `FsHost` runs it.

use super::*;

/// The folder the files go into: the call's `parent_path`, else the
/// folder the user has open. It must be there and the user's to write,
/// said before a card asks for a click that would fail.
async fn output_folder(state: &ServerChat, uid: u32, args: &Value, selected_parent_path: &str) -> Result<(Arc<Inode>, String), ToolError> {
    let asked = field_str(args, "parent_path").unwrap_or(selected_parent_path);
    let path = normalize_virtual_path(if asked.trim().is_empty() { "/" } else { asked });
    let folder = resolve_inode_by_path(state, &path, uid).await?;
    if folder.kind != FileKind::Directory {
        return Err("保存先はフォルダである必要があります".to_string().into());
    }
    if !check_writable(&state.app, &folder, uid) {
        return Err(ToolError::final_error("Write access denied"));
    }
    Ok((folder, path))
}

/// The attachment ids a `save_chat_files` call names: `ids` (a list), or
/// `id`.
fn attachment_ids(args: &Value) -> Vec<String> {
    let mut ids: Vec<String> = args
        .get("ids")
        .and_then(Value::as_array)
        .map(|list| list.iter().filter_map(Value::as_str).map(|id| id.trim().to_string()).collect())
        .unwrap_or_default();
    ids.extend(field_str(args, "id").map(str::to_string));
    // `chat:<id>`, as the conversation's files are named, is the id too.
    let mut ids: Vec<String> = ids.iter().map(|id| super::chat_lookup::bare_id(id).to_string()).collect();
    ids.retain(|id| !id.is_empty());
    ids.dedup();
    ids
}

/// The card that files what the chat kept (`generate_*` with
/// `output=chat`) in a folder. The bytes are in the attachment store, so
/// the card carries ids; the copy is made at the click.
pub(super) async fn save_chat_files_pending(
    state: &ServerChat,
    uid: u32,
    call: &ToolCall,
    step: usize,
    selected_parent_path: &str,
) -> Result<ToolResult, ToolError> {
    let ids = attachment_ids(&call.arguments);
    if ids.is_empty() {
        return Err("ids is required (the ids of the files in the chat)".to_string().into());
    }
    let (_, parent_path) = output_folder(state, uid, &call.arguments, selected_parent_path).await?;
    let mut files = Vec::new();
    for id in &ids {
        // Only the user's own conversations' attachments are found.
        let Some((_, row)) = state.app.ai_chat_store.get_attachment(id, uid).map_err(|error| error.to_string())? else {
            return Err(format!("チャット欄にそのファイルはありません: {id}").into());
        };
        if row.name.starts_with(super::chat_files::SEARCH_THUMBNAIL_PREFIX) || row.mime == CAMERA_FRAME_MIME {
            return Err(format!("会話のファイルではありません: {id}").into());
        }
        files.push(json!({ "id": row.id, "name": row.name }));
    }
    let names = files.iter().filter_map(|file| file["name"].as_str()).collect::<Vec<_>>().join(", ");
    let summary = format!("{parent_path} に {} 件保存します: {names}", files.len());
    let pending = pending_operation(
        FileTool::SaveChatFiles.name(),
        json!({ "parent_path": parent_path, "files": files }),
        parent_path,
        names,
        summary.clone(),
        "会話のファイルをストレージへ書き込みます。同じ名前があれば、番号を付けた別の名前で保存します。",
    );
    Ok(ToolResult::pending(&call.name, &call.id, step, summary, pending))
}

/// The click: each file copied (the conversation keeps its own) into the
/// folder, under the first free name.
pub(super) async fn execute_save_chat_files(state: &ServerChat, uid: u32, operation: &Value) -> Result<Value, ToolError> {
    let args = operation.get("arguments").unwrap_or(&Value::Null);
    let (folder, parent_path) = output_folder(state, uid, args, "/").await?;
    let files = args.get("files").and_then(Value::as_array).ok_or_else(|| ToolError::from("files is required".to_string()))?;
    let mut uploaded = Vec::new();
    for file in files {
        // Looked up again, as the owner's: a card carrying another user's id
        // finds nothing.
        uploaded.push(super::chat_files::save_into(state, uid, field_str(file, "id").unwrap_or(""), &folder, &parent_path).await?);
    }
    Ok(json!({
        "status": "ok",
        "context": format!("{parent_path} に {} 件保存しました", uploaded.len()),
        "uploaded_count": uploaded.len(),
        "uploaded": uploaded,
    }))
}
