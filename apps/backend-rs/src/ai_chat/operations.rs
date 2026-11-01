use super::*;

pub(super) async fn apply_text_edit(
    state: &ServerChat,
    uid: u32,
    target: &str,
    content: String,
) -> Result<Value, ToolError> {
    let inode = resolve_inode_by_path(state, target, uid).await?;
    if inode.kind == FileKind::Directory {
        return Err("target is a directory".to_string().into());
    }
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Chat);
    state.app.files.plan_replace(&ctx, inode.id).map_err(|_| ToolError::final_error("write access denied"))?;
    let uuid = inode.file_uuid.as_str();
    let normalized_target = normalize_virtual_path(target);
    let backup_path = backup_inode_file(state, inode.as_ref(), &normalized_target, "edit")?;
    let hash = sha256_text(&content);
    let updated = state
        .app.files
        .replace_contents(&ctx, inode.id, crate::fsops::Contents::Bytes(content.into_bytes()))
        .await
        .map_err(|e| e.to_string())?;
    // 直後の連続編集が read の再実行なしで通るように、新内容のハッシュを記録する
    state.chat.reads.record(uid, &normalized_target, &hash);
    Ok(json!({
        "status": "executed",
        "target": {"path": target},
        "uuid": uuid,
        "ino": updated.id,
        "backup_path": backup_path,
    }))
}

/// Where a `move_file` lands.
pub(super) struct MoveDestination {
    pub(super) parent: Arc<Inode>,
    pub(super) name: String,
    /// The item's full path after the move, for the confirmation card.
    pub(super) path: String,
}

/// Reads `destination` / `new_name` the way `move_file` always has: an
/// existing directory receives the item, any other path is "its parent +
/// a new name". What changed is that a destination which reads as a folder
/// is no longer turned into a new name: a model that wants the item in a
/// new folder names one that does not exist yet (`/動画/2026/`), and read
/// as "parent + new name" the video became an extension-less file called
/// `2026`. Those are refused with a pointer to create_directory instead.
///
/// Called when the card is prepared and again when it is approved, so the
/// user never approves a move that fails (ai-chat-create-directory-2026-09-27.md).
pub(super) async fn resolve_move_destination(
    state: &ServerChat,
    uid: u32,
    inode: &Inode,
    args: &Value,
) -> Result<MoveDestination, ToolError> {
    let dest_text = field_str_any(args, &["destination", "destination_dir", "to"])
        .unwrap_or("")
        .trim();
    let new_name = field_str_any(args, &["new_name", "rename_to"])
        .unwrap_or("")
        .trim();
    let (parent, name) = if dest_text.is_empty() {
        let parent = state
            .app.metadata
            .get_inode(inode.parent_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "parent not found".to_string())?;
        (parent, new_name.to_string())
    } else {
        match resolve_inode_by_path(state, dest_text, uid).await {
            Ok(dest) if dest.kind == FileKind::Directory => {
                let name = if new_name.is_empty() {
                    inode.name.clone()
                } else {
                    new_name.to_string()
                };
                (dest, name)
            }
            Ok(_) if !new_name.is_empty() => {
                return Err(
                    "new_name を指定するときは destination に移動先のフォルダを指定してください"
                        .to_string().into()
                );
            }
            found => {
                let (parent_path, name) = virtual_parent_and_name(dest_text);
                let loses_extension = inode.kind != FileKind::Directory
                    && FsPath::new(&inode.name).extension().is_some()
                    && FsPath::new(&name).extension().is_none();
                if found.is_err()
                    && (dest_text.ends_with('/') || !new_name.is_empty() || loses_extension)
                {
                    return Err(format!(
                        "移動先フォルダ {} がありません。フォルダへ移すなら先に create_directory で作成してください。名前を変えるだけなら destination に既存のフォルダ、new_name に拡張子を含む新しい名前を指定してください。",
                        normalize_virtual_path(dest_text)
                    ).into());
                }
                (resolve_inode_by_path(state, &parent_path, uid).await?, name)
            }
        }
    };
    crate::common::names::validate_component_name(&name)?;
    if parent.kind != FileKind::Directory {
        return Err("destination is not a directory".to_string().into());
    }
    if !check_writable(&state.app, &parent, uid) {
        return Err(ToolError::final_error("destination forbidden"));
    }
    if matches!(state.app.metadata.lookup(parent.id, &name), Ok(Some(_))) {
        return Err("destination name already exists".to_string().into());
    }
    let parent_path = state.app.metadata.full_path(parent.id)
        .unwrap_or_else(|_| "/".to_string());
    let path = format!("{}/{name}", parent_path.trim_end_matches('/'));
    Ok(MoveDestination { parent, name, path })
}

/// What `create_directory` does for one path: the deepest directory that
/// already exists on the way, and the names still missing under it,
/// outermost first (`mkdir -p`). Built the same way when the card is
/// prepared and when it is approved (ai-chat-create-directory-2026-09-27.md).
pub(super) struct DirectoryPlan {
    /// The normalized path that exists once the plan has run.
    pub(super) path: String,
    base: Arc<Inode>,
    base_path: String,
    missing: Vec<String>,
}

impl DirectoryPlan {
    /// Every directory the plan creates, as full paths, outermost first.
    pub(super) fn created_paths(&self) -> Vec<String> {
        let mut current = self.base_path.trim_end_matches('/').to_string();
        self.missing
            .iter()
            .map(|name| {
                current = format!("{current}/{name}");
                current.clone()
            })
            .collect()
    }
}

pub(super) fn directory_target(args: &Value) -> Result<&str, String> {
    field_str_any(args, &["target", "path", "directory", "dir"])
        .ok_or_else(|| "target is required".to_string())
}

/// The file a `write_file` call writes, as a normalized path. Used when the
/// card is prepared and again when it is approved
/// (ai-chat-write-file-args-2026-09-27.md).
///
/// `target` is the file's full path, but models read `target` + `filename`
/// as folder + name — gemma4:e4b and qwen3.8 both try that first, and it used
/// to fail as "target is a directory" however often it was retried. The pair
/// means one thing, so it is taken that way. A bare `filename` on its own is
/// not guessed at: it would land in `/`, on whatever file of that name
/// already lives there.
pub(super) fn write_file_destination(args: &Value) -> Result<String, String> {
    let target = field_str_any(args, &["target", "path", "file"]);
    let filename = field_str_any(args, &["filename", "name"]);
    match (target, filename) {
        (Some(target), None) => Ok(normalize_virtual_path(target)),
        (None, Some(name)) if name.starts_with('/') => Ok(normalize_virtual_path(name)),
        (None, Some(name)) => Err(format!(
            "filename だけでは保存先のフォルダが分かりません。target に / から始まる完全な path を指定してください (例: /フォルダ/{name})。"
        )),
        (None, None) => Err(
            "target が必要です。作成するファイルの / から始まる完全な path を target に指定してください (例: /フォルダ/memo.txt)。"
                .to_string(),
        ),
        (Some(target), Some(name)) => {
            let target = normalize_virtual_path(target);
            if name.starts_with('/') {
                let name = normalize_virtual_path(name);
                if name == target || target == "/" || name.starts_with(&format!("{target}/")) {
                    return Ok(name);
                }
                return Err(format!(
                    "target ({target}) と filename ({name}) が別の場所を指しています。target に作成するファイルの完全な path だけを指定してください。"
                ));
            }
            if name.contains('/') || name.contains('\\') {
                return Err(format!(
                    "filename にはファイル名だけを指定してください。フォルダを含めるなら target に完全な path を指定します (例: {target}/{})。",
                    name.trim_start_matches(['/', '\\'])
                ));
            }
            // The name repeated after the full path (`/a/index.html` + `index.html`).
            if virtual_parent_and_name(&target).1 == name {
                return Ok(target);
            }
            Ok(normalize_virtual_path(&format!("{target}/{name}")))
        }
    }
}

/// `write_file` aimed at a folder, with what to send instead.
pub(super) fn write_file_directory_error(path: &str) -> String {
    format!(
        "{path} はフォルダです。target にはフォルダではなく、作成するファイルの完全な path を指定してください (例: {}/index.html)。",
        path.trim_end_matches('/')
    )
}

pub(super) async fn plan_create_directory(
    state: &ServerChat,
    uid: u32,
    path: &str,
) -> Result<DirectoryPlan, ToolError> {
    let normalized = normalize_virtual_path(path);
    let names = normalized
        .split('/')
        .filter(|name| !name.is_empty())
        .collect::<Vec<_>>();
    if names.is_empty() {
        return Err("作成するフォルダを / から始まる path で指定してください".to_string().into());
    }
    for name in &names {
        crate::common::names::validate_component_name(name)?;
    }
    let mut base = state
        .app.metadata
        .get_inode(ROOT_INODE)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "root not found".to_string())?;
    let mut base_path = "/".to_string();
    let mut existing = 0;
    for name in &names {
        let Some(ino) = state
            .app.metadata
            .lookup(base.id, name)
            .map_err(|e| e.to_string())?
        else {
            break;
        };
        let child_path = format!("{}/{name}", base_path.trim_end_matches('/'));
        let child = state
            .app.metadata
            .get_inode(ino)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("path not found: {child_path}"))?;
        // Someone else's name: a name taken only where the caller may
        // create, else as any folder it may not create in (SC-55).
        if !check_visible(&state.app, &child, uid) {
            if !check_writable(&state.app, &base, uid) {
                return Err(ToolError::final_error(format!("{base_path} にフォルダを作成する書き込み権限がありません")));
            }
            return Err(name_taken_error(&child_path).into());
        }
        if child.kind != FileKind::Directory {
            return Err(format!(
                "{child_path} はフォルダではなくファイルです。別の名前を指定してください"
            ).into());
        }
        base = child;
        base_path = child_path;
        existing += 1;
    }
    let missing = names[existing..]
        .iter()
        .map(|name| name.to_string())
        .collect::<Vec<_>>();
    // The same answer, final too, as for a hidden name above (SC-55).
    if !missing.is_empty() && !check_writable(&state.app, &base, uid) {
        return Err(ToolError::final_error(format!("{base_path} にフォルダを作成する書き込み権限がありません")));
    }
    // The longest path this makes is the last level's: measure each level
    // as the Web mkdir does (SD-12), from the existing parent down, so a
    // card is never made for a path the approval would have to refuse
    // (SE-79).
    let mut parent_path = base_path.clone();
    for (index, name) in missing.iter().enumerate() {
        if index == 0 {
            crate::services::access::ensure_new_folder_fits(&state.app, base.id, name)?;
        } else {
            crate::common::names::ensure_path_fits(&parent_path, name)?;
        }
        parent_path = format!("{}/{name}", parent_path.trim_end_matches('/'));
    }
    Ok(DirectoryPlan {
        path: normalized,
        base,
        base_path,
        missing,
    })
}

/// The folders are made as the Web makes them ([`crate::fsops::FileOps::mkdir_p`]):
/// owner, group, mode and ACL by the folder they are made in, and Write
/// asked again at each level, since what a new folder inherits is not always
/// a grant to the caller.
pub(super) async fn execute_create_directory(
    state: &ServerChat,
    uid: u32,
    args: &Value,
) -> Result<Value, ToolError> {
    let plan = plan_create_directory(state, uid, directory_target(args)?).await?;
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Chat);
    let names: Vec<&str> = plan.missing.iter().map(String::as_str).collect();
    let chain = state
        .app.files
        .mkdir_p(&ctx, plan.base.id, &names)
        .map_err(|e| format!("{} を作成できませんでした: {e}", plan.path))?;
    let created: Vec<String> = chain
        .created
        .iter()
        .map(|dir| state.app.metadata.get_path(dir.id).ok().flatten().unwrap_or_else(|| dir.name.clone()))
        .collect();
    let context = if created.is_empty() {
        format!("{} は既にあります。", plan.path)
    } else {
        format!("フォルダを作成しました: {}", created.join(", "))
    };
    Ok(json!({
        "status": "executed",
        "action": "create_directory",
        "context": context,
        "target": {"path": plan.path},
        "created": created,
    }))
}

pub(super) async fn execute_move_file(
    state: &ServerChat,
    uid: u32,
    args: &Value,
) -> Result<Value, ToolError> {
    let target = field_str_any(args, &["target", "path", "file"])
        .ok_or_else(|| "target is required".to_string())?;
    let inode_arc = resolve_inode_by_path(state, target, uid).await?;
    if inode_arc.id == ROOT_INODE {
        return Err(ToolError::final_error("cannot move root"));
    }
    // Moving takes the name out of the old parent: its Write and sticky bit,
    // the same as the Web move (PA-307). This used to check the item's own
    // Write and the destination only.
    let source_parent = state
        .app.metadata
        .get_inode(inode_arc.parent_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "parent not found".to_string())?;
    authorize_unlink(state, &source_parent, &inode_arc, uid, false)?;
    let inode = (*inode_arc).clone();
    let destination = resolve_move_destination(state, uid, &inode, args).await?;
    let dest_parent_ino = destination.parent.id;
    let final_name = destination.name;
    // Only if the name still points at the inode that was authorized above;
    // `resolve_move_destination` awaited in between (SE-19).
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Chat);
    state.app.files.rename(&ctx, &inode, dest_parent_ino, &final_name).map_err(|error| {
        use crate::common::fs_error::FsError;
        match error {
            FsError::Changed => "移動の対象の名前が、確認した後に別のものを指すようになったため、移動しませんでした".to_string(),
            FsError::PathTooLong => "移動先のパスが長すぎる (フォルダのパスは 4096 バイトまで) ため、移動しませんでした".to_string(),
            FsError::AlreadyExists { .. } => "移動先の名前が、確認した後に使われたため、移動しませんでした".to_string(),
            other => other.to_string(),
        }
    })?;
    state.chat.reads.forget(uid, &normalize_virtual_path(target));
    Ok(json!({
        "status": "executed",
        "action": "move_file",
        "target": {"path": target},
        "destination": {"parent_ino": dest_parent_ino, "name": final_name},
    }))
}

pub(super) async fn execute_delete_file(
    state: &ServerChat,
    uid: u32,
    args: &Value,
) -> Result<Value, ToolError> {
    let target = field_str_any(args, &["target", "path", "file"])
        .ok_or_else(|| "target is required".to_string())?;
    let inode_arc = resolve_inode_by_path(state, target, uid).await?;
    if inode_arc.id == ROOT_INODE {
        return Err(ToolError::final_error("cannot delete root"));
    }
    // The parent's Write and sticky bit, and everything below a folder - the
    // same as the Web delete. This used to check only the target's own Write
    // (PA-8).
    let parent = state
        .app.metadata
        .get_inode(inode_arc.parent_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "parent not found".to_string())?;
    authorize_unlink(state, &parent, &inode_arc, uid, true)?;
    let normalized_target = normalize_virtual_path(target);
    let backup = backup_tree_for_delete(state, inode_arc.as_ref(), &normalized_target)?;
    state.chat.reads.forget(uid, &normalized_target);
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Chat);
    state.app.files.delete(&ctx, inode_arc.as_ref()).await.map_err(|e| e.to_string())?;
    Ok(json!({
        "status": "executed",
        "action": "delete_file",
        "target": {"path": target},
        "backup": {
            "backed_up": backup.backed_up,
            "skipped": backup.skipped,
        },
    }))
}


pub(super) async fn execute_edit_operation(
    state: &ServerChat,
    uid: u32,
    operation: &Value,
) -> Result<Value, ToolError> {
    let kind = field_str(operation, "kind").unwrap_or("");
    let args = operation.get("arguments").unwrap_or(&Value::Null);
    let expected_sha256 = field_str(operation, "expected_sha256").unwrap_or("");
    let expected_absent = as_bool(operation.get("expected_absent")).unwrap_or(false);
    match kind {
        "edit_file_replace" => {
            let target = field_str_any(args, &["target", "path", "file"])
                .ok_or_else(|| "target is required".to_string())?;
            let inode = resolve_inode_by_path(state, target, uid).await?;
            if inode.kind == FileKind::Directory {
                return Err("target is a directory".to_string().into());
            }
            let content = Arc::new(read_edit_text_for_inode(state, inode.as_ref())?);
            assert_expected_hash(&content, expected_sha256)?;
            // What the model is told of the run is this text (`OperationRun`),
            // and the file is the same as when the card was made, so a
            // failure here is rare; it gets the sentence without the file.
            let outcome = prepare_edit_replace_text_blocking(Arc::clone(&content), args.clone())
                .await
                .map_err(|error| error.without_file().to_string())?;
            let (added, removed) = change_counts(&content, &outcome.text);
            apply_text_edit(state, uid, target, outcome.text).await?;
            Ok(json!({
                "status": "executed",
                "action": "edit_file_replace",
                "target": {"path": target},
                "replacement_count": outcome.replacements,
                "strategies": outcome.strategies,
                "added_lines": added,
                "removed_lines": removed,
            }))
        }
        "edit_file_lines" => {
            let target = field_str_any(args, &["target", "path", "file"])
                .ok_or_else(|| "target is required".to_string())?;
            let inode = resolve_inode_by_path(state, target, uid).await?;
            let content = read_edit_text_for_inode(state, inode.as_ref())?;
            assert_expected_hash(&content, expected_sha256)?;
            let (new_content, start_line, end_line) = prepare_edit_lines_text(&content, args)
                .map_err(|error| error.without_file().to_string())?;
            apply_text_edit(state, uid, target, new_content).await?;
            Ok(json!({
                "status": "executed",
                "action": "edit_file_lines",
                "target": {"path": target},
                "start_line": start_line,
                "end_line": end_line,
            }))
        }
        "write_file" => {
            let normalized = write_file_destination(args)?;
            let content = file_content_arg(args);
            let overwrite = as_bool(args.get("overwrite")).unwrap_or(false);
            let existing = resolve_inode_by_path(state, &normalized, uid).await.ok();
            if let Some(existing) = existing {
                if expected_absent {
                    return Err(
                        "確認待ちの間に作成予定パスへファイルが作成されました。上書きしてよい場合は再度 write_file を作成してください。"
                            .to_string().into()
                    );
                }
                if existing.kind == FileKind::Directory {
                    return Err(write_file_directory_error(&normalized).into());
                }
                if !overwrite {
                    return Err(
                        "対象ファイルは既に存在します。上書きする場合は overwrite=true を指定してください。"
                            .to_string().into()
                    );
                }
                let old_text = read_edit_text_for_inode(state, existing.as_ref())?;
                assert_expected_hash(&old_text, expected_sha256)?;
                apply_text_edit(state, uid, &normalized, content.to_string()).await?;
            } else {
                let (parent_path, name) = virtual_parent_and_name(&normalized);
                crate::common::names::validate_component_name(&name)?;
                let parent = resolve_inode_by_path(state, &parent_path, uid).await?;
                if parent.kind != FileKind::Directory {
                    return Err("parent is not a directory".to_string().into());
                }
                // Made as the Web makes a file: owner, group and ACL by the
                // folder, and the requester recorded as the writer (AR-14).
                let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Chat);
                let plan = state.app.files.plan_create(&ctx, parent.id, &name, false).map_err(|error| match error {
                    crate::common::fs_error::FsError::AlreadyExists { .. } => name_taken_error(&normalized).into(),
                    crate::common::fs_error::FsError::Denied(_) => ToolError::final_error("write access denied"),
                    other => ToolError::from(other.to_string()),
                })?;
                let tmp = crate::common::scratch::ScratchPath::new(
                    crate::common::scratch::work_dir(super::CHAT_WORK_KIND)
                        .join(format!("ai-chat-write-{}.txt", Uuid::new_v4())),
                );
                // What is written is held to the free-space floor of the disk the scratch is on.
                let _room = crate::common::disk_floor::admit_server_write(crate::common::scratch::work_dir(super::CHAT_WORK_KIND), content.len() as u64)
                    .map_err(|_| ToolError::final_error("ディスクの空きが足りないため、ファイルを書けませんでした"))?;
                fs::write(tmp.path(), content).await.map_err(|e| e.to_string())?;
                let imported = state.app.files.commit_create(&ctx, &plan, crate::fsops::Origin::Spent(tmp.path())).await;
                drop(tmp);
                let inode = imported.map_err(|e| e.to_string())?.inode;
                let path = state.app.metadata.full_path(inode.id)
                    .unwrap_or_else(|_| normalized.clone());
                // 作成した内容は AI が既知なので、続けて編集できるように read 記録を残す
                state.chat.reads.record(uid, &normalized, &sha256_text(content));
                return Ok(json!({
                    "status": "executed",
                    "action": "write_file",
                    "target": {"path": path},
                    "created": true,
                }));
            }
            Ok(json!({
                "status": "executed",
                "action": "write_file",
                "target": {"path": normalized},
                "created": false,
            }))
        }
        "move_file" => execute_move_file(state, uid, args).await,
        "delete_file" => execute_delete_file(state, uid, args).await,
        "create_directory" => execute_create_directory(state, uid, args).await,
        _ => Err(ToolError::final_error(format!("unsupported edit operation kind: {kind}"))),
    }
}

/// Whether `uid` may take `target`'s name out of `parent` (and, with
/// `with_contents`, everything below it): the tree's policy, said as the
/// tools' error text.
fn authorize_unlink(
    state: &ServerChat,
    parent: &Inode,
    target: &Inode,
    uid: u32,
    with_contents: bool,
) -> Result<(), String> {
    state.app.files.policy().authorize_unlink(parent, target, uid, with_contents).map_err(|denied| match denied {
        crate::common::fs_error::FsError::NotFound => "File not found".to_string(),
        other => other.to_string(),
    })
}

#[cfg(test)]
mod hidden_name_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_chat};
    use crate::common::inode::Permission;
    use crate::common::metadata::ROOT_INODE;

    /// SC-55: a name 1000 cannot see answers as a missing one. In `/shared`
    /// (1000 reads, may not write) reading it, writing it and making a
    /// folder of it say what they say for a name that is not there; in
    /// `/mine` (1000's) a write or a folder of the name is refused as taken.
    #[tokio::test]
    async fn a_hidden_name_answers_as_a_missing_one() {
        let state = test_chat();
        let mut shared = make_inode(2, ROOT_INODE, "shared", FileKind::Directory, 2000);
        shared.acl.entries.insert("1000".into(), vec![Permission::Read, Permission::Execute]);
        let mine = make_inode(3, ROOT_INODE, "mine", FileKind::Directory, 1000);
        let mut secret = make_inode(4, 2, "secret.txt", FileKind::File, 2000);
        secret.mode = 0o600;
        let mut theirs = make_inode(5, 3, "theirs.txt", FileKind::File, 2000);
        theirs.mode = 0o600;
        for inode in [shared, mine, secret, theirs] {
            let (parent, name, id) = (inode.parent_id, inode.name.clone(), inode.id);
            state.app.metadata.save_inode(Arc::new(inode)).unwrap();
            state.app.metadata.link_child(parent, &name, id).unwrap();
        }
        let read = |path: &'static str| {
            let state = state.clone();
            async move {
                let call = ToolCall { id: "r".into(), name: "read_file".into(), arguments: json!({"target": path}) };
                dispatch_tool(&state, 1000, &call, 1, "/", &TurnModels::for_test(&state), None, language::Language::Ja).await.unwrap_err()
            }
        };
        assert_eq!(read("/shared/secret.txt").await.message, read("/shared/nothing.txt").await.replace("nothing", "secret"));
        assert!(read("/shared/secret.txt").await.starts_with("path not found"));

        let write = |path: &'static str| {
            let state = state.clone();
            async move {
                let call = ToolCall { id: "w".into(), name: "write_file".into(), arguments: json!({"target": path, "content": "x"}) };
                dispatch_tool(&state, 1000, &call, 1, "/", &TurnModels::for_test(&state), None, language::Language::Ja).await
            }
        };
        assert_eq!(write("/shared/secret.txt").await.unwrap_err(), write("/shared/nothing.txt").await.unwrap_err());
        assert!(write("/mine/theirs.txt").await.unwrap_err().contains("同じ名前のもの"));
        assert!(write("/mine/new.txt").await.is_ok());

        let folder_error = |path: &'static str| {
            let state = state.clone();
            async move { plan_create_directory(&state, 1000, path).await.err().unwrap_or_default() }
        };
        assert_eq!(folder_error("/shared/secret.txt").await, folder_error("/shared/new").await);
        assert!(folder_error("/mine/theirs.txt").await.contains("同じ名前のもの"));
    }
}

#[cfg(test)]
mod create_directory_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_chat};
    use crate::common::inode::Permission;

    /// `/bob` (uid 12000, others may read and enter, 13000 inherits full
    /// rights) holding `clip.mp4` and `notes.txt`.
    fn state_with_bob() -> ServerChat {
        let state = test_chat();
        let mut folder = make_inode(100, ROOT_INODE, "bob", FileKind::Directory, 12000);
        folder.acl.entries.insert("*".into(), vec![Permission::Read, Permission::Execute]);
        folder.acl.entries.insert(
            "13000".into(),
            vec![Permission::Read, Permission::Write, Permission::Execute],
        );
        folder.acl.inherit = true;
        let clip = make_inode(101, 100, "clip.mp4", FileKind::File, 12000);
        let notes = make_inode(102, 100, "notes.txt", FileKind::File, 12000);
        for inode in [folder, clip, notes] {
            let (parent, name, id) = (inode.parent_id, inode.name.clone(), inode.id);
            state.app.metadata.save_inode(Arc::new(inode)).unwrap();
            state.app.metadata.link_child(parent, &name, id).unwrap();
        }
        state.clone()
    }

    fn call(name: &str, arguments: Value) -> ToolCall {
        ToolCall {
            id: "call-1".to_string(),
            name: name.to_string(),
            arguments,
        }
    }

    #[tokio::test]
    async fn creates_the_missing_levels_and_then_has_nothing_to_do() {
        let state = state_with_bob();
        let plan = plan_create_directory(&state, 12000, "/bob/2026/旅行/").await.unwrap();
        assert_eq!(plan.path, "/bob/2026/旅行");
        assert_eq!(plan.created_paths(), vec!["/bob/2026", "/bob/2026/旅行"]);

        let args = json!({"target": "/bob/2026/旅行"});
        let outcome = execute_create_directory(&state, 12000, &args).await.unwrap();
        assert_eq!(outcome["created"], json!(["/bob/2026", "/bob/2026/旅行"]));
        let made = resolve_inode_by_path(&state, "/bob/2026/旅行", 12000).await.unwrap();
        assert_eq!(made.kind, FileKind::Directory);
        assert_eq!(made.owner_uid, 12000);
        // The parent's inheritable ACL comes along, as with the Web mkdir.
        assert!(made.acl.entries.contains_key("13000"), "{:?}", made.acl);

        assert!(plan_create_directory(&state, 12000, "/bob/2026/旅行")
            .await
            .unwrap()
            .created_paths()
            .is_empty());
        let again = execute_create_directory(&state, 12000, &args).await.unwrap();
        assert_eq!(again["created"], json!([]));
    }

    #[tokio::test]
    async fn refuses_what_the_approval_would_refuse() {
        let state = state_with_bob();
        // alice (10000) can enter /bob but not write in it.
        let err = plan_create_directory(&state, 10000, "/bob/mine").await.err().unwrap();
        assert!(err.contains("書き込み権限"), "{err}");
        // Nothing to create needs no write access.
        assert!(plan_create_directory(&state, 10000, "/bob").await.is_ok());

        let err = plan_create_directory(&state, 12000, "/bob/notes.txt/sub").await.err().unwrap();
        assert!(err.contains("ファイル"), "{err}");
        assert!(plan_create_directory(&state, 12000, "/bob/../etc").await.is_err());
        assert!(plan_create_directory(&state, 12000, "/").await.is_err());
    }

    #[tokio::test]
    async fn the_tool_asks_before_creating_and_skips_the_card_when_it_exists() {
        let state = state_with_bob();
        let proposed = dispatch_tool(
            &state,
            12000,
            &call("create_directory", json!({"target": "/bob/a/b"})),
            1,
            "/",
            &TurnModels::for_test(&state),
            None,
            language::Language::Ja,
        )
        .await
        .unwrap();
        let pending = proposed.pending_operation.expect("pending");
        assert_eq!(pending["kind"], "create_directory");
        assert_eq!(pending["preview"]["directories"], json!(["/bob/a", "/bob/a/b"]));
        assert!(resolve_inode_by_path(&state, "/bob/a", 12000).await.is_err());

        execute_pending_operation(&state, 12000, &pending).await.unwrap();
        let existing = dispatch_tool(
            &state,
            12000,
            &call("create_directory", json!({"target": "/bob/a/b"})),
            2,
            "/",
            &TurnModels::for_test(&state),
            None,
            language::Language::Ja,
        )
        .await
        .unwrap();
        assert!(existing.pending_operation.is_none());
        assert!(existing.content.contains("既に"), "{}", existing.content);
    }

    /// SE-79: the path-length limit of the Web mkdir (SD-12) holds for the
    /// AI chat too. A `mkdir -p` of 20 names of 255 bytes is 5,124 bytes: it is
    /// refused when the card would be made, and again at approval.
    #[tokio::test]
    async fn a_path_longer_than_the_limit_is_refused_before_the_card() {
        let state = state_with_bob();
        let name = "n".repeat(crate::common::names::MAX_COMPONENT_BYTES);
        let deep = |levels: usize| format!("/bob/{}", vec![name.as_str(); levels].join("/"));

        // "/bob" and 255-byte names under it: 4096 bytes hold 15 of them.
        let fits = deep(15);
        assert!(fits.len() <= crate::common::names::MAX_PATH_BYTES);
        assert!(plan_create_directory(&state, 12000, &fits).await.is_ok());
        let over = deep(16);
        assert!(over.len() > crate::common::names::MAX_PATH_BYTES);
        let err = plan_create_directory(&state, 12000, &over).await.err().unwrap();
        assert!(err.contains("Path too long"), "{err}");

        let too_deep = deep(20);
        let proposed = dispatch_tool(
            &state,
            12000,
            &call("create_directory", json!({"target": too_deep})),
            1,
            "/",
            &TurnModels::for_test(&state),
            None,
            language::Language::Ja,
        )
        .await;
        match proposed {
            Err(err) => assert!(err.contains("Path too long"), "{err}"),
            Ok(result) => assert!(
                result.pending_operation.is_none(),
                "a card was made for a path over the limit"
            ),
        }

        // The approval measures again: nothing is made, not even the levels
        // that would have fit.
        let err = execute_create_directory(&state, 12000, &json!({"target": too_deep}))
            .await
            .err()
            .unwrap();
        assert!(err.contains("Path too long"), "{err}");
        assert!(resolve_inode_by_path(&state, &deep(1), 12000).await.is_err());
        assert!(resolve_inode_by_path(&state, &too_deep, 12000).await.is_err());

        // What fits is still made, down to the last level.
        let made = execute_create_directory(&state, 12000, &json!({"target": fits}))
            .await
            .unwrap();
        assert_eq!(made["created"].as_array().unwrap().len(), 15);
        assert!(resolve_inode_by_path(&state, &fits, 12000).await.is_ok());
    }

    #[tokio::test]
    async fn a_move_into_a_folder_that_is_not_there_is_refused_not_renamed() {
        let state = state_with_bob();
        let clip = resolve_inode_by_path(&state, "/bob/clip.mp4", 12000).await.unwrap();
        let dest = |args: Value| {
            let state = state.clone();
            let clip = clip.clone();
            async move { resolve_move_destination(&state, 12000, &clip, &args).await }
        };
        for args in [
            json!({"destination": "/bob/2026/"}),
            json!({"destination": "/bob/2026"}),
            json!({"destination": "/bob/2026", "new_name": "clip2.mp4"}),
        ] {
            let err = dest(args.clone()).await.err().unwrap();
            assert!(err.contains("create_directory"), "{args}: {err}");
        }
        // A new name that keeps the extension is still "parent + new name".
        let renamed = dest(json!({"destination": "/bob/renamed.mp4"})).await.unwrap();
        assert_eq!(renamed.path, "/bob/renamed.mp4");

        execute_create_directory(&state, 12000, &json!({"target": "/bob/2026"}))
            .await
            .unwrap();
        let into = dest(json!({"destination": "/bob/2026/"})).await.unwrap();
        assert_eq!(into.path, "/bob/2026/clip.mp4");

        // The card says where the file goes.
        let proposed = dispatch_tool(
            &state,
            12000,
            &call("move_file", json!({"target": "/bob/clip.mp4", "destination": "/bob/2026"})),
            1,
            "/",
            &TurnModels::for_test(&state),
            None,
            language::Language::Ja,
        )
        .await
        .unwrap();
        let pending = proposed.pending_operation.expect("pending");
        assert_eq!(pending["preview"]["destination"], "/bob/2026/clip.mp4");
        assert!(proposed.content.contains("/bob/2026/clip.mp4"), "{}", proposed.content);

        // A folder moved to a new path is still a rename.
        let folder = resolve_inode_by_path(&state, "/bob/2026", 12000).await.unwrap();
        let moved = resolve_move_destination(
            &state,
            12000,
            &folder,
            &json!({"destination": "/bob/2027"}),
        )
        .await
        .unwrap();
        assert_eq!(moved.path, "/bob/2027");
    }

    #[tokio::test]
    async fn write_file_checks_the_folder_before_asking() {
        let state = state_with_bob();
        let err = dispatch_tool(
            &state,
            12000,
            &call("write_file", json!({"target": "/bob/new/readme.md", "content": "x"})),
            1,
            "/",
            &TurnModels::for_test(&state),
            None,
            language::Language::Ja,
        )
        .await
        .err()
        .unwrap();
        assert!(err.contains("create_directory"), "{err}");

        let err = dispatch_tool(
            &state,
            10000,
            &call("write_file", json!({"target": "/bob/readme.md", "content": "x"})),
            1,
            "/",
            &TurnModels::for_test(&state),
            None,
            language::Language::Ja,
        )
        .await
        .err()
        .unwrap();
        assert!(err.contains("write access denied"), "{err}");

        let ok = dispatch_tool(
            &state,
            12000,
            &call("write_file", json!({"target": "/bob/readme.md", "content": "x"})),
            1,
            "/",
            &TurnModels::for_test(&state),
            None,
            language::Language::Ja,
        )
        .await
        .unwrap();
        assert!(ok.pending_operation.is_some());
    }

    #[test]
    fn write_file_reads_folder_plus_filename_as_the_file_inside() {
        let dest = |args: Value| write_file_destination(&args);
        assert_eq!(dest(json!({"target": "/bob/index.html"})).unwrap(), "/bob/index.html");
        // The shape gemma4:e4b sent 11 times (ai-chat-write-file-args-2026-09-27.md).
        assert_eq!(
            dest(json!({"target": "/GemmaTest", "filename": "index.html"})).unwrap(),
            "/GemmaTest/index.html"
        );
        assert_eq!(
            dest(json!({"target": "/GemmaTest/", "filename": "style.css"})).unwrap(),
            "/GemmaTest/style.css"
        );
        // The full path with its own name repeated, as qwen3.8 sent it.
        assert_eq!(
            dest(json!({"target": "/QwenTest/index3d.html", "filename": "index3d.html"})).unwrap(),
            "/QwenTest/index3d.html"
        );
        assert_eq!(
            dest(json!({"target": "/GemmaTest", "filename": "/GemmaTest/index.html"})).unwrap(),
            "/GemmaTest/index.html"
        );
        assert_eq!(dest(json!({"filename": "/a/b.txt"})).unwrap(), "/a/b.txt");

        // A bare name alone would have been `/index.html`, an unrelated file.
        let err = dest(json!({"filename": "index.html"})).unwrap_err();
        assert!(err.contains("target") && err.contains("index.html"), "{err}");
        assert!(dest(json!({"content": "x"})).unwrap_err().contains("target"));
        assert!(dest(json!({"target": "/a", "filename": "/b/c.txt"})).is_err());
        assert!(dest(json!({"target": "/a", "filename": "css/site.css"})).is_err());
        assert!(dest(json!({"target": "/a", "filename": "../etc/passwd"})).is_err());
    }

    #[tokio::test]
    async fn write_file_card_carries_the_resolved_path() {
        let state = state_with_bob();
        let proposed = dispatch_tool(
            &state,
            12000,
            &call(
                "write_file",
                json!({"target": "/bob", "filename": "index.html", "content": "<p>x</p>", "overwrite": true}),
            ),
            1,
            "/",
            &TurnModels::for_test(&state),
            None,
            language::Language::Ja,
        )
        .await
        .unwrap();
        let pending = proposed.pending_operation.expect("pending");
        assert_eq!(pending["arguments"]["target"], "/bob/index.html");
        assert!(pending["arguments"].get("filename").is_none(), "{pending}");
        assert!(proposed.content.contains("/bob/index.html"), "{}", proposed.content);

        let err = dispatch_tool(
            &state,
            12000,
            &call("write_file", json!({"target": "/bob", "content": "x"})),
            1,
            "/",
            &TurnModels::for_test(&state),
            None,
            language::Language::Ja,
        )
        .await
        .err()
        .unwrap();
        assert!(err.contains("フォルダです") && err.contains("/bob/index.html"), "{err}");

        // Not `/notes.txt`: a bare name is refused before anything is looked up.
        let err = dispatch_tool(
            &state,
            12000,
            &call("write_file", json!({"filename": "notes.txt", "content": "x"})),
            1,
            "/",
            &TurnModels::for_test(&state),
            None,
            language::Language::Ja,
        )
        .await
        .err()
        .unwrap();
        assert!(err.contains("完全な path"), "{err}");
    }

    #[tokio::test]
    async fn a_folder_given_as_a_file_says_what_to_send_instead() {
        let state = state_with_bob();
        for tool in ["read_file", "open_original_file"] {
            let err = dispatch_tool(&state, 12000, &call(tool, json!({"target": "/bob"})), 1, "/", &TurnModels::for_test(&state), None, language::Language::Ja)
                .await
                .err()
                .unwrap();
            assert!(err.contains("/bob はフォルダです") && err.contains("list_files"), "{tool}: {err}");
        }
        let err = dispatch_tool(
            &state,
            12000,
            &call("edit_file_replace", json!({"target": "/bob", "search": "a", "replace": "b"})),
            1,
            "/",
            &TurnModels::for_test(&state),
            None,
            language::Language::Ja,
        )
        .await
        .err()
        .unwrap();
        assert!(err.message.contains("編集するファイルの path"), "{}", err.message);
        assert_eq!(err.kind, Failure::Final);
    }
}

#[cfg(test)]
mod document_read_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_chat_with_pool};
    use crate::common::metadata::ROOT_INODE;

    const OWNER: u32 = 1000;

    /// A file of `bytes` in `/mine`, which `OWNER` owns, the way an upload leaves it.
    async fn stored(state: &ServerChat, name: &str, bytes: &[u8]) {
        if state.app.metadata.lookup(ROOT_INODE, "mine").unwrap().is_none() {
            let folder = make_inode(3, ROOT_INODE, "mine", FileKind::Directory, OWNER);
            state.app.metadata.save_inode(Arc::new(folder)).unwrap();
            state.app.metadata.link_child(ROOT_INODE, "mine", 3).unwrap();
        }
        let staging = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-document-read-tests").unwrap();
        let source = staging.path().join(name);
        std::fs::write(&source, bytes).unwrap();
        let ctx = crate::fsops::OpCtx::user(OWNER, crate::fsops::Source::Web);
        let plan = state.app.files.plan_create(&ctx, 3, name, false).unwrap();
        state.app.files.commit_create(&ctx, &plan, crate::fsops::Origin::Kept(&source)).await.unwrap();
    }

    async fn call(state: &ServerChat, tool: &str, path: &str) -> Result<ToolResult, ToolError> {
        let call = ToolCall { id: "r".into(), name: tool.into(), arguments: json!({"target": path}) };
        dispatch_tool(state, OWNER, &call, 1, "/", &TurnModels::for_test(state), None, language::Language::Ja).await
    }

    /// A PDF, a docx and a text file of the storage are read as their words by
    /// `read_file` and `open_original_file` (the extraction the index and the
    /// attachments use), never as their bytes; a document that gives no words
    /// is an error that does not repeat (ai-router-finishing-2026-11-01.md).
    #[tokio::test]
    async fn a_document_of_the_storage_is_read_as_its_words() {
        let (state, pool) = test_chat_with_pool();
        stored(&state, "memo.txt", "plain words".as_bytes()).await;
        stored(&state, "memo.docx", &super::attachments::docx_saying("Hello storage docx")).await;
        stored(&state, "broken.docx", b"not a zip SECRETBYTES").await;
        for tool in ["read_file", "open_original_file"] {
            let text = call(&state, tool, "/mine/memo.txt").await.unwrap().content;
            assert!(text.contains("plain words"), "{tool}: {text}");
            let docx = call(&state, tool, "/mine/memo.docx").await.unwrap().content;
            assert!(docx.contains("Hello storage docx") && !docx.contains("PK"), "{tool}: {docx}");
            let broken = call(&state, tool, "/mine/broken.docx").await.unwrap_err();
            assert!(broken.contains("文字を取り出せませんでした") && !broken.contains("SECRETBYTES"), "{tool}: {broken}");
            assert_eq!(broken.kind, Failure::Final, "{tool}");
        }
        let _ = std::fs::remove_dir_all(pool);
    }

    /// The PDF too, which `pdftotext` reads through the converter: skipped where
    /// the host has none.
    #[tokio::test]
    async fn a_pdf_of_the_storage_is_read_as_its_words() {
        if !crate::common::converter::installed("pdftotext") {
            crate::common::converter::skipped("no pdftotext");
            return;
        }
        let (state, pool) = test_chat_with_pool();
        stored(&state, "report.pdf", &crate::common::document_text::pdf_saying("Hello storage pdf")).await;
        for tool in ["read_file", "open_original_file"] {
            let text = call(&state, tool, "/mine/report.pdf").await.unwrap().content;
            assert!(text.contains("Hello storage pdf") && !text.contains("%PDF"), "{tool}: {text}");
        }
        let _ = std::fs::remove_dir_all(pool);
    }
}
