//! `save_chat_files`: the files the conversation holds (what the user attached
//! and what AI-Router's tools made) written into a folder of the user's
//! storage, by a card the user clicks. The files' tool `FsHost` runs it.

use super::*;

/// The folder the files go into, by its path. It must be there and the
/// user's to write, said before a card asks for a click that would fail, and
/// looked at again when the card runs.
async fn output_folder(state: &ServerChat, uid: u32, asked: &str) -> Result<(Arc<Inode>, String), ToolError> {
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
    let mut ids: Vec<String> = ids.iter().map(|id| bare_id(id).to_string()).collect();
    ids.retain(|id| !id.is_empty());
    ids.dedup();
    ids
}

/// The card that files what the chat kept (`generate_*` with
/// `output=chat`) in a folder. The bytes are in the attachment store, so
/// the card carries ids; the copy is made at the click.
///
/// The card's arguments are the call's, as every card's are: the click and the
/// chat server's `Execute` bring them back, and they are what the operation is
/// known by (`chat_turn::Issued`). What the call was resolved to (the folder,
/// the open one when the call named none, and each file by the id this server
/// keeps it under) is the card's plan, pinned by its mark, and the run saves
/// that (ai-chat-s4-fixes-2026-11-14.md).
pub(super) async fn save_chat_files_pending(
    state: &ServerChat,
    uid: u32,
    call: &ToolCall,
    step: usize,
    selected_parent_path: &str,
    session: Option<&str>,
) -> Result<ToolResult, ToolError> {
    // The files are the conversation's: a call outside one saves nothing.
    let session = session.ok_or_else(|| ToolError::from("save_chat_files は会話のターンの中でだけ使えます".to_string()))?;
    let ids = attachment_ids(&call.arguments);
    if ids.is_empty() {
        return Err("ids is required (the ids of the files in the chat)".to_string().into());
    }
    let (_, parent_path) = output_folder(state, uid, field_str(&call.arguments, "parent_path").unwrap_or(selected_parent_path)).await?;
    let mut files = Vec::new();
    for id in &ids {
        // Only this conversation's attachments are found.
        let Some((_, row)) = state.app.ai_chat_store.get_attachment(id, uid, session).map_err(|error| error.to_string())? else {
            return Err(format!("チャット欄にそのファイルはありません: {id}").into());
        };
        if row.name.starts_with(super::chat_files::SEARCH_THUMBNAIL_PREFIX) || row.mime == CAMERA_FRAME_MIME {
            return Err(format!("会話のファイルではありません: {id}").into());
        }
        files.push(json!({ "id": row.id, "name": row.name }));
    }
    let names = files.iter().filter_map(|file| file["name"].as_str()).collect::<Vec<_>>().join(", ");
    let summary = format!("{parent_path} に {} 件保存します: {names}", files.len());
    let mut pending = pending_operation(
        FileTool::SaveChatFiles.name(),
        call.arguments.clone(),
        parent_path.clone(),
        names,
        summary.clone(),
        "会話のファイルをストレージへ書き込みます。同じ名前があれば、番号を付けた別の名前で保存します。",
    );
    set_pending_create_plan(&mut pending, json!({ "parent_path": parent_path, "session_id": session, "files": files }));
    Ok(ToolResult::pending(&call.name, &call.id, step, summary, pending))
}

/// The click: each file of the card's plan copied (the conversation keeps its
/// own) into the plan's folder, under the first free name. A mark without a
/// plan is not a card of this tool's, and saves nothing.
pub(super) async fn execute_save_chat_files(state: &ServerChat, uid: u32, operation: &Value) -> Result<Value, ToolError> {
    let not_a_card = || ToolError::final_error("この操作は save_chat_files の確認待ち操作ではありません。もう一度依頼して、確認待ちの操作を作り直してください。");
    let plan = operation.get("create_plan").ok_or_else(not_a_card)?;
    let files = plan.get("files").and_then(Value::as_array).filter(|files| !files.is_empty()).ok_or_else(not_a_card)?;
    let (folder, parent_path) = output_folder(state, uid, field_str(plan, "parent_path").ok_or_else(not_a_card)?).await?;
    let session = field_str(plan, "session_id").ok_or_else(not_a_card)?;
    let mut uploaded = Vec::new();
    for file in files {
        // Looked up again, as the owner's: a card carrying another user's id
        // finds nothing.
        uploaded.push(super::chat_files::save_into(state, uid, session, field_str(file, "id").unwrap_or(""), &folder, &parent_path).await?);
    }
    Ok(json!({
        "status": "ok",
        "context": format!("{parent_path} に {} 件保存しました", uploaded.len()),
        "uploaded_count": uploaded.len(),
        "uploaded": uploaded,
    }))
}
