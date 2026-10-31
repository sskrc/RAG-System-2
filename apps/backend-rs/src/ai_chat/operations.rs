use super::*;
use crate::common::env::env_positive_usize;

pub(super) async fn apply_text_edit(
    state: &ChatContext,
    uid: u32,
    target: &str,
    content: String,
) -> Result<Value, ToolError> {
    let inode = resolve_inode_by_path(state, target, uid).await?;
    if inode.kind == FileKind::Directory {
        return Err("target is a directory".to_string().into());
    }
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Chat);
    state.files.plan_replace(&ctx, inode.id).map_err(|_| ToolError::final_error("write access denied"))?;
    let uuid = inode.file_uuid.as_str();
    let normalized_target = normalize_virtual_path(target);
    let backup_path = backup_inode_file(state, inode.as_ref(), &normalized_target, "edit")?;
    let hash = sha256_text(&content);
    let updated = state
        .files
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
    state: &ChatContext,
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
            .metadata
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
    if !check_writable(state, &parent, uid) {
        return Err(ToolError::final_error("destination forbidden"));
    }
    if matches!(state.metadata.lookup(parent.id, &name), Ok(Some(_))) {
        return Err("destination name already exists".to_string().into());
    }
    let parent_path = state.metadata.full_path(parent.id)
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
    state: &ChatContext,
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
        .metadata
        .get_inode(ROOT_INODE)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "root not found".to_string())?;
    let mut base_path = "/".to_string();
    let mut existing = 0;
    for name in &names {
        let Some(ino) = state
            .metadata
            .lookup(base.id, name)
            .map_err(|e| e.to_string())?
        else {
            break;
        };
        let child_path = format!("{}/{name}", base_path.trim_end_matches('/'));
        let child = state
            .metadata
            .get_inode(ino)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("path not found: {child_path}"))?;
        // Someone else's name: a name taken only where the caller may
        // create, else as any folder it may not create in (SC-55).
        if !check_visible(state, &child, uid) {
            if !check_writable(state, &base, uid) {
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
    if !missing.is_empty() && !check_writable(state, &base, uid) {
        return Err(ToolError::final_error(format!("{base_path} にフォルダを作成する書き込み権限がありません")));
    }
    // The longest path this makes is the last level's: measure each level
    // as the Web mkdir does (SD-12), from the existing parent down, so a
    // card is never made for a path the approval would have to refuse
    // (SE-79).
    let mut parent_path = base_path.clone();
    for (index, name) in missing.iter().enumerate() {
        if index == 0 {
            crate::services::access::ensure_new_folder_fits(state, base.id, name)?;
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
    state: &ChatContext,
    uid: u32,
    args: &Value,
) -> Result<Value, ToolError> {
    let plan = plan_create_directory(state, uid, directory_target(args)?).await?;
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Chat);
    let names: Vec<&str> = plan.missing.iter().map(String::as_str).collect();
    let chain = state
        .files
        .mkdir_p(&ctx, plan.base.id, &names)
        .map_err(|e| format!("{} を作成できませんでした: {e}", plan.path))?;
    let created: Vec<String> = chain
        .created
        .iter()
        .map(|dir| state.metadata.get_path(dir.id).ok().flatten().unwrap_or_else(|| dir.name.clone()))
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
    state: &ChatContext,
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
        .metadata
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
    state.files.rename(&ctx, &inode, dest_parent_ino, &final_name).map_err(|error| {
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
    state: &ChatContext,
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
        .metadata
        .get_inode(inode_arc.parent_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "parent not found".to_string())?;
    authorize_unlink(state, &parent, &inode_arc, uid, true)?;
    let normalized_target = normalize_virtual_path(target);
    let backup = backup_tree_for_delete(state, inode_arc.as_ref(), &normalized_target)?;
    state.chat.reads.forget(uid, &normalized_target);
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Chat);
    state.files.delete(&ctx, inode_arc.as_ref()).await.map_err(|e| e.to_string())?;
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

/// A conversion writes its result next to the source, so the source's
/// folder has to be writable by the caller -- seeing the video is not enough
/// (the Web `/convert` endpoint asks the same). Checked when the confirmation
/// card is prepared and again when it is executed.
pub(super) async fn ensure_conversion_output_writable(
    state: &ChatContext,
    uid: u32,
    source: &str,
) -> Result<Arc<Inode>, ToolError> {
    let inode = resolve_inode_by_path(state, source, uid).await?;
    let parent = state
        .metadata
        .get_inode(inode.parent_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("{source} の親フォルダが見つかりません"))?;
    if !check_writable(state, &parent, uid) {
        return Err(format!(
            "{source} の変換結果を保存するフォルダに書き込み権限がありません"
        ).into());
    }
    Ok(inode)
}

/// The formats a download may pick: over HTTP(S) (DASH included) or HLS that
/// yt-dlp fetches itself. A page could name a format on rtmp, rtsp or an
/// HLS that ffmpeg fetches, and the program yt-dlp handed it to connected
/// straight to the address it named, past the egress proxy, which carries
/// HTTP only (security-review-fixes-2026-10-07.md SC-48). With `--downloader
/// native` and no live stream, nothing but yt-dlp itself fetches.
pub(super) const YTDLP_VIDEO_FORMATS: &str = "bv*[protocol^=http]+ba[protocol^=http]/b[protocol^=http]/bv*[protocol=m3u8_native]+ba[protocol=m3u8_native]/b[protocol=m3u8_native]";
pub(super) const YTDLP_AUDIO_FORMATS: &str = "ba[protocol^=http]/b[protocol^=http]/ba[protocol=m3u8_native]/b[protocol=m3u8_native]";

/// Most files one `ffmpeg_convert` card converts (SC-58).
pub(super) const MAX_CONVERSIONS_PER_CARD: usize = 20;

pub(super) fn check_conversion_count(count: usize) -> Result<(), ToolError> {
    if count > MAX_CONVERSIONS_PER_CARD {
        return Err(ToolError::final_error(format!(
            "一度に変換できるのは {MAX_CONVERSIONS_PER_CARD} 件までです ({count} 件が指定されました)。分けて依頼してください。"
        )));
    }
    Ok(())
}


pub(super) async fn execute_ffmpeg_operation(
    state: &ChatContext,
    uid: u32,
    operation: &Value,
) -> Result<Value, ToolError> {
    let args = operation.get("arguments").unwrap_or(&Value::Null);
    let conversion = ffmpeg_conversion_from_args(args)?;
    let sources = {
        let mut out = parse_source_values(args.get("source"));
        out.extend(parse_source_values(args.get("sources")));
        out.extend(parse_source_values(args.get("files")));
        out.sort();
        out.dedup();
        out
    };
    if sources.is_empty() {
        return Err("source is required".to_string().into());
    }
    check_conversion_count(sources.len())?;
    for source in &sources {
        if !source.starts_with('/') {
            return Err(
                "ffmpeg source は / から始まるストレージ絶対 path で指定してください".to_string().into()
            );
        }
    }
    let target_format = ffmpeg_conversion_label(&conversion);
    let mut jobs = Vec::new();
    let mut lines = vec![format!(
        "変換を開始しました ({target_format})。変換後のファイルは元と同じフォルダに保存されます。"
    )];
    for source in sources {
        let inode = ensure_conversion_output_writable(state, uid, &source).await?;
        // What the API starts too (`services::user_jobs::start_job`).
        let request = crate::services::user_jobs::StartRequest {
            source: inode,
            work: crate::services::user_jobs::WorkRequest::Conversion(conversion.clone()),
            save_to_storage: true,
            into: None,
        };
        let job = crate::services::user_jobs::start_job(state, uid, request)
            .await
            .map_err(|error| error.to_string())?;
        lines.push(format!("- {source}"));
        jobs.push(chat_job(&job, &source));
    }
    Ok(json!({
        "status": "executed",
        "action": "ffmpeg_convert",
        "context": lines.join("\n"),
        "jobs": jobs,
    }))
}

pub(super) async fn execute_image_upscale_operation(
    state: &ChatContext,
    uid: u32,
    operation: &Value,
) -> Result<Value, ToolError> {
    let args = operation.get("arguments").unwrap_or(&Value::Null);
    let model_id = field_str_any(args, &["model_id", "model"])
        .map(str::to_string)
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| {
            crate::common::image_upscale::default_image_upscale_model_id().to_string()
        });
    if crate::common::image_upscale::image_upscale_model_spec(&model_id).is_none() {
        return Err(ToolError::final_error("Unsupported image upscale model"));
    }
    let save_to_storage = as_bool(
        args.get("save_to_storage")
            .or_else(|| args.get("saveToStorage")),
    )
    .unwrap_or(true);
    if !save_to_storage && field_str_any(args, &["output_path"]).is_some() {
        return Err("output_path は save_to_storage=true のときだけ指定できます".to_string().into());
    }

    // A file of the conversation, saved into the folder the card named.
    if field_str(args, "source").is_some_and(|source| super::chat_files::reference_id(source).is_some()) {
        return super::chat_file_jobs::execute_upscale(state, uid, args, model_id).await;
    }
    let (inode, _source_uuid, source_path) =
        resolve_pinned_image_upscale_source(state, uid, args).await?;
    let source_name = inode.name.clone();
    let (into, output_path) = if save_to_storage {
        let source_parent_path = virtual_parent_and_name(&source_path).0;
        let destination = resolve_image_upscale_output_destination(
            state,
            uid,
            source_parent_path.as_str(),
            &source_name,
            &model_id,
            args,
            true,
        )
        .await?;
        (Some((destination.parent_ino, destination.output_filename)), Some(destination.output_path))
    } else {
        (None, None)
    };
    // What the API starts too (`services::user_jobs::start_job`).
    let request = crate::services::user_jobs::StartRequest {
        source: inode,
        work: crate::services::user_jobs::WorkRequest::Upscale { model_id: Some(model_id) },
        save_to_storage,
        into,
    };
    let job = crate::services::user_jobs::start_job(state, uid, request)
        .await
        .map_err(|error| format!("Failed to start image upscale job: {error}"))?;
    let output_path = output_path.unwrap_or_else(|| job.output_name().to_string());
    let context = if save_to_storage {
        format!("画像の高解像度化を開始しました。保存先: {output_path}")
    } else {
        format!("画像の高解像度化を開始しました。ダウンロード名: {}", job.output_name())
    };
    Ok(json!({
        "status": "executed",
        "action": "image_upscale",
        "context": context,
        "target": {
            "path": output_path,
            "name": job.output_name(),
        },
        "jobs": [chat_job(&job, &source_path)],
    }))
}

/// A job the chat started, as its tool event carries it: the transfer
/// widget tracks it by `job_id` (which the model does not see).
pub(super) fn chat_job(job: &crate::services::user_jobs::UserJob, source: &str) -> Value {
    json!({
        "job_id": job.id,
        "kind": job.kind,
        "source": source,
        "output_name": job.output_name(),
        "save_to_storage": job.save_to_storage,
    })
}

async fn resolve_ytdlp_destination(
    state: &ChatContext,
    uid: u32,
    parent_path: &str,
    output_path: &str,
    overwrite: bool,
) -> Result<(Arc<Inode>, Option<String>, String), ToolError> {
    let normalized_parent = normalize_virtual_path(parent_path);
    let raw_output = normalize_whitespace(output_path).replace('\\', "/");
    let mut dest_path = if normalized_parent.is_empty() {
        "/".to_string()
    } else {
        normalized_parent
    };
    let mut output_filename = None;

    if !raw_output.trim().is_empty() {
        if raw_output.starts_with('/') {
            let normalized_output = normalize_virtual_path(&raw_output);
            match resolve_inode_by_path(state, &normalized_output, uid).await {
                Ok(inode) if inode.kind == FileKind::Directory => {
                    dest_path = normalized_output;
                }
                Ok(inode) => {
                    if !overwrite {
                        return Err(
                            "出力先ファイルは既に存在します。上書きする場合は overwrite=true を指定してください。"
                                .to_string().into()
                        );
                    }
                    let (parent, _name) = virtual_parent_and_name(&normalized_output);
                    dest_path = parent;
                    output_filename = Some(safe_ytdlp_output_filename(&inode.name)?);
                }
                Err(_) => {
                    let (parent, name) = virtual_parent_and_name(&normalized_output);
                    dest_path = parent;
                    output_filename = Some(safe_ytdlp_output_filename(&name)?);
                }
            }
        } else {
            output_filename = Some(safe_ytdlp_output_filename(&raw_output)?);
        }
    }

    let dest_dir = resolve_inode_by_path(state, &dest_path, uid).await?;
    if dest_dir.kind != FileKind::Directory {
        return Err("保存先はディレクトリである必要があります".to_string().into());
    }
    if !check_writable(state, &dest_dir, uid) {
        return Err(ToolError::final_error("write access denied"));
    }
    Ok((dest_dir, output_filename, dest_path))
}

/// The last component of what the model asked for, held to the one rule
/// every created name follows (PA-263): this checked only empty, `.`/`..`
/// and NUL, and let control characters and over-long names through.
fn safe_ytdlp_output_filename(name: &str) -> Result<String, String> {
    let cleaned = name.trim().replace('\\', "/");
    let filename = cleaned.rsplit('/').next().unwrap_or("").trim().to_string();
    crate::common::names::validate_component_name(&filename)
        .map_err(|_| "有効な出力ファイル名を指定してください".to_string())?;
    Ok(filename)
}

/// The floor for starting a download on the disk under `output_root`
/// (security-review-2026-10-12.md SE-59): nothing is reserved, since what is
/// downloaded is written outside the data directory and its size is not
/// known yet.
fn admit_ytdlp_start(output_root: &std::path::Path) -> Result<(), String> {
    crate::common::disk_floor::admit_server_write(output_root.to_path_buf(), 0)
        .map(drop)
        .map_err(|_| "ディスクの空きが足りないため、yt-dlp のダウンロードを始められませんでした".to_string())
}

/// The floor for copying one downloaded file of `len` bytes into
/// `output_root`: held until the guard is dropped, which is after the copy.
fn admit_ytdlp_take_in(
    output_root: &std::path::Path,
    filename: &str,
    len: u64,
) -> Result<crate::common::disk_floor::ServerWrite, String> {
    crate::common::disk_floor::admit_server_write(output_root.to_path_buf(), len).map_err(|_| {
        format!("ディスクの空きが足りないため、ダウンロードしたファイルを取り込めませんでした ({filename})")
    })
}

fn ytdlp_max_file_mb() -> usize {
    env_positive_usize("AI_YTDLP_MAX_FILE_MB", 2048)
}

pub(super) async fn execute_yt_dlp_operation(
    state: &ChatContext,
    uid: u32,
    operation: &Value,
) -> Result<Value, ToolError> {
    let args = operation.get("arguments").unwrap_or(&Value::Null);
    let target_format = field_str_any(args, &["target_format", "audio_format"]).unwrap_or("");
    let output_path = field_str_any(args, &["path", "output_path"]).unwrap_or("");
    let parent_path = field_str(args, "parent_path").unwrap_or("/");
    let overwrite = as_bool(args.get("overwrite")).unwrap_or(false);
    let search_source = field_str_any(args, &["search_source", "source"]);
    let urls = {
        let mut out = parse_string_list(args.get("urls"));
        if let Some(url) = field_str(args, "url") {
            out.push(url.to_string());
        }
        if out.is_empty() {
            if let Some(query_text) = field_str(args, "query") {
                if let Some(url) = extract_http_url(query_text) {
                    out.push(url);
                }
            }
        }
        out
    };
    let queries = {
        let mut out = parse_string_list(args.get("queries"));
        if let Some(query) = field_str(args, "query") {
            if extract_http_url(query).as_deref().is_none_or(|url| url != query) {
                out.push(query.to_string());
            }
        }
        out
    };
    let format_mode = field_str_any(args, &["format", "media_format"])
        .unwrap_or("best")
        .to_string();
    let mut uploaded = Vec::new();
    // Removed on every way out, success included: what was not taken in
    // stayed in /tmp before (PA-53). On the data disk, so the take-in below
    // is a rename.
    let output_scratch = crate::common::scratch::ScratchPath::directory_in(
        &crate::common::scratch::work_dir(super::CHAT_WORK_KIND),
        "ytdlp",
    )
    .map_err(|e| e.to_string())?;
    let output_root = output_scratch.path().to_path_buf();
    // Not started on a disk at its free-space floor, as an upload is not
    // taken (security-review-2026-10-12.md SE-59); what is copied out of the
    // download below is held to it again, file by file.
    admit_ytdlp_start(&output_root)?;
    // yt-dlp runs as the converter user and downloads into its workspace;
    // what it leaves there is copied out, without following links, before
    // it is taken in (security-review-2026-10-06.md SR-44).
    let download = crate::common::converter::Workspace::new()
        .map_err(|e| format!("yt-dlp を起動できませんでした: {e}"))?;

    let has_direct_urls = !urls.is_empty();
    let mut targets = urls;
    let search_target_limit = as_usize(args.get("limit"), 1).clamp(1, 20);
    if targets.is_empty() && !queries.is_empty() {
        for query in queries {
            targets.push(build_ytdlp_search_source(
                search_source,
                &query,
                search_target_limit,
            )?);
        }
    }
    if targets.is_empty() {
        return Err("url or query is required".to_string().into());
    }
    let target_label = targets.first().cloned().unwrap_or_default();
    // What is done to the download after yt-dlp, by converters of the
    // workspace with no network (SD-20): the format of the sound, or the
    // container of a video whose streams were left apart.
    let mut post_audio_format: Option<String> = None;
    let mut post_container: Option<String> = None;
    let (dest_dir, output_filename_override, save_path) =
        resolve_ytdlp_destination(state, uid, parent_path, output_path, overwrite).await?;
    for target in targets {
        // The form yt-dlp gets is the form that was checked
        // (security-review-2026-10-06.md SR-23).
        let target = checked_ytdlp_target(&target).await?;
        let mut ytdlp_args = vec![
            // yt-dlp's own downloaders, and no live stream: what the egress
            // proxy sees (security-review-fixes-2026-10-07.md SC-48).
            "--downloader".to_string(),
            "native".to_string(),
            "--match-filter".to_string(),
            "!is_live".to_string(),
            "--no-playlist".to_string(),
            "--no-progress".to_string(),
            "--no-warnings".to_string(),
            "--trim-filenames".to_string(),
            "180".to_string(),
            "--max-filesize".to_string(),
            format!("{}M", ytdlp_max_file_mb()),
            // It downloads and does nothing more: no ffmpeg of its own (there
            // is none where it looks), no fix-ups. Merging the streams and
            // taking the sound out are done after, by converters that have
            // no network (ytdlp_post.rs, SD-20).
            "--ffmpeg-location".to_string(),
            super::ytdlp_post::NO_FFMPEG_FOR_YTDLP.to_string(),
            "--fixup".to_string(),
            "never".to_string(),
            "--output".to_string(),
            // Relative: the workspace is yt-dlp's working directory.
            "%(title).180B.%(ext)s".to_string(),
        ];
        if !has_direct_urls {
            ytdlp_args.extend([
                "--playlist-end".to_string(),
                search_target_limit.to_string(),
            ]);
        }
        let target_format_l = target_format.to_ascii_lowercase();
        let audio_requested = matches!(
            format_mode.to_ascii_lowercase().as_str(),
            "audio" | "bestaudio" | "mp3" | "m4a" | "wav" | "flac" | "opus"
        ) || matches!(
            target_format_l.as_str(),
            "mp3" | "m4a" | "wav" | "flac" | "opus"
        );
        if audio_requested {
            let audio_format = if matches!(
                target_format_l.as_str(),
                "mp3" | "m4a" | "wav" | "flac" | "opus" | "best"
            ) {
                target_format_l.as_str()
            } else {
                "mp3"
            };
            ytdlp_args.extend(["-f".to_string(), YTDLP_AUDIO_FORMATS.to_string()]);
            post_audio_format = Some(audio_format.to_string());
        } else {
            ytdlp_args.extend(["-f".to_string(), YTDLP_VIDEO_FORMATS.to_string()]);
            if matches!(target_format_l.as_str(), "mp4" | "webm" | "mkv") {
                post_container = Some(target_format_l.clone());
            }
        }
        // End-of-options separator so a `-`-leading target cannot be parsed as
        // a yt-dlp option flag (config-location/exec/output injection).
        ytdlp_args.push("--".to_string());
        ytdlp_args.push(target.clone());
        // What a download may write into the workspace is held to the floor of
        // the disk the workspace is on: a file is at most `--max-filesize`.
        let _workspace_room = crate::common::disk_floor::admit_server_write(
            download.path().to_path_buf(),
            (ytdlp_max_file_mb() as u64).saturating_mul(1024 * 1024),
        )
        .map_err(|_| "ディスクの空きが足りないため、yt-dlp のダウンロードを続けられませんでした".to_string())?;
        // Dropped at a stop: yt-dlp's process group is killed, and the
        // workspace and the scratch above are removed on the way out.
        let output = unless_turn_stopped(async { Ok(run_ytdlp_download(&ytdlp_args, &download).await?) }).await?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).trim().to_string().into());
        }
    }
    unless_turn_stopped(async {
        super::ytdlp_post::finish_download(
            &download,
            match post_audio_format.as_deref() {
                Some(format) => super::ytdlp_post::Want::Audio(format),
                None => super::ytdlp_post::Want::Video { container: post_container.as_deref() },
            },
        )
        .await
        .map_err(ToolError::from)
    })
    .await?;
    // What a well-behaved yt-dlp would have stopped at, with room for the
    // container around a merged stream.
    let copy_cap = (ytdlp_max_file_mb() as u64).saturating_mul(2 * 1024 * 1024);
    let mut downloaded_files = Vec::new();
    for filename in download.names().map_err(|e| e.to_string())? {
        if !super::ytdlp_post::is_download(&filename) {
            continue;
        }
        // A regular file of yt-dlp's own, or nothing: not a link, not a
        // directory.
        let Ok(file) = download.open(&filename) else {
            continue;
        };
        let downloaded_len = file.metadata().map(|meta| meta.len()).unwrap_or(0);
        if downloaded_len == 0 {
            continue;
        }
        drop(file);
        // The copy out is the bytes written to the data disk: held to the
        // floor before it is made (SE-59).
        let _reserved = admit_ytdlp_take_in(&output_root, &filename, downloaded_len.min(copy_cap))?;
        let path = output_root.join(&filename);
        let mut copy = crate::common::converter::create_output(&path).map_err(|e| e.to_string())?;
        download
            .copy_out(&filename, &mut copy, copy_cap)
            .map_err(|e| format!("ダウンロードしたファイルを取り込めませんでした ({filename}): {e}"))?;
        downloaded_files.push(path);
    }
    drop(download);
    downloaded_files.sort_by_key(|path| {
        std::cmp::Reverse(path.metadata().map(|metadata| metadata.len()).unwrap_or(0))
    });
    if downloaded_files.is_empty() {
        return Err("ダウンロード済みファイルを見つけられませんでした".to_string().into());
    }

    for path in downloaded_files.iter() {
        let filename = if downloaded_files.len() == 1 {
            match output_filename_override.as_deref() {
                // The model names a folder that does not exist yet
                // ("/double_hana_minato_ne") as often as a file; either way
                // the bytes are still a WebM, and a bare name is read as text
                // by everything downstream, so keep the real extension.
                Some(name) if std::path::Path::new(name).extension().is_none() => {
                    match path.extension() {
                        Some(ext) => format!("{name}.{}", ext.to_string_lossy()),
                        None => name.to_string(),
                    }
                }
                Some(name) => name.to_string(),
                None => path
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_string(),
            }
        } else {
            path.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_string()
        };
        // With `overwrite`, a file of that name has its contents replaced
        // (it keeps its shares and links). Taking it in used to refuse a
        // taken name whatever `overwrite` said.
        let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Chat);
        let plan = state.files.plan_create(&ctx, dest_dir.id, &filename, overwrite).map_err(|error| match error {
            crate::common::fs_error::FsError::AlreadyExists { .. } => format!(
                "保存先に同名ファイルが既に存在します: {}/{}",
                save_path.trim_end_matches('/'),
                filename
            ),
            other => other.to_string(),
        })?;
        let imported = state
            .files
            .commit_create(&ctx, &plan, crate::fsops::Origin::Spent(path))
            .await
            .map_err(|error| error.to_string())?
            .inode;
        let path_str = state.metadata.full_path(imported.id)
            .unwrap_or_else(|_| format!("{}/{}", save_path.trim_end_matches('/'), filename));
        // The card of a just-made file: its thumbnail comes later, by the inode.
        uploaded.push(build_presented_file(&path_str, Some(&imported), "", "yt_dlp_download"));
    }
    let mut lines = vec![
        "yt-dlp ダウンロードを完了しました。".to_string(),
        format!("URL/検索: {target_label}"),
        format!("保存ファイル数: {}", uploaded.len()),
    ];
    for item in &uploaded {
        let path = item
            .get("path")
            .and_then(Value::as_str)
            .unwrap_or("(unknown)");
        let size = item.get("size").and_then(Value::as_u64).unwrap_or(0);
        lines.push(format!("- {path} (size={size})"));
    }
    let sources = uploaded
        .iter()
        .map(|item| {
            let path = item.get("path").and_then(Value::as_str).unwrap_or("");
            let filename = item.get("filename").and_then(Value::as_str).unwrap_or(path);
            let uuid = item.get("uuid").and_then(Value::as_str).unwrap_or("");
            build_file_source(
                path,
                filename,
                uuid,
                "yt_dlp_download",
                item.get("size").and_then(Value::as_u64),
            )
        })
        .collect::<Vec<_>>();
    let operation_result = json!({
        "status": "executed",
        "action": "download",
        "uploaded_count": uploaded.len(),
        "uploaded": uploaded,
    });
    Ok(json!({
        "context": trim_text(&lines.join("\n"), 5000),
        "sources": sources,
        "uploaded": operation_result.get("uploaded").cloned().unwrap_or_else(|| json!([])),
        "uploaded_count": operation_result.get("uploaded_count").cloned().unwrap_or(Value::Null),
        "operation_result": operation_result,
        "meta": {
            "operation": "download",
            "pending_operation": Value::Null,
            "operation_result": operation_result,
        },
    }))
}

pub(super) async fn execute_mcp_operation(state: &ChatContext, operation: &Value, file_to: Option<&FileTo>) -> Result<Value, ToolError> {
    // No models: what the card ran is told to the model after the click, and
    // a picture in it is the model's to open (`open_original_file`).
    let sink = McpSink { state, file_to, models: None };
    state.chat.mcp.execute_operation(&state.settings.current().ai_tool_policy, operation.clone(), Some(&sink)).await
}

pub(super) async fn execute_edit_operation(
    state: &ChatContext,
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
                let plan = state.files.plan_create(&ctx, parent.id, &name, false).map_err(|error| match error {
                    crate::common::fs_error::FsError::AlreadyExists { .. } => name_taken_error(&normalized).into(),
                    crate::common::fs_error::FsError::Denied(_) => ToolError::final_error("write access denied"),
                    other => ToolError::from(other.to_string()),
                })?;
                let tmp = crate::common::scratch::ScratchPath::new(
                    crate::common::scratch::work_dir(super::CHAT_WORK_KIND)
                        .join(format!("ai-chat-write-{}.txt", Uuid::new_v4())),
                );
                fs::write(tmp.path(), content).await.map_err(|e| e.to_string())?;
                let imported = state.files.commit_create(&ctx, &plan, crate::fsops::Origin::Spent(tmp.path())).await;
                drop(tmp);
                let inode = imported.map_err(|e| e.to_string())?.inode;
                let path = state.metadata.full_path(inode.id)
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

#[cfg(test)]
pub(super) async fn execute_pending_operation(
    state: &ChatContext,
    uid: u32,
    operation: &Value,
) -> Result<Value, ToolError> {
    execute_pending_operation_in(state, uid, operation, None).await
}

/// [`execute_pending_operation`] for a card that knows its message: what it
/// makes in the conversation (an MCP result's pictures and sounds) goes under
/// `file_to`.
pub(super) async fn execute_pending_operation_in(
    state: &ChatContext,
    uid: u32,
    operation: &Value,
    file_to: Option<&FileTo>,
) -> Result<Value, ToolError> {
    let kind = field_str(operation, "kind").ok_or_else(|| "kind is required".to_string())?;
    if let Some(tool) = Tool::named(kind) {
        // A card made before the admin took its tool out does not run after
        // (SR-4, SE-78): the switch of the tool's row, at the click as at the
        // card.
        let settings = state.settings.current();
        if let Some(refused) = tool.refusal(&Offer::new(&settings, &state.liveness, &[])) {
            return Err(refused);
        }
        return match tool {
            Tool::EditFileReplace
            | Tool::EditFileLines
            | Tool::WriteFile
            | Tool::MoveFile
            | Tool::DeleteFile
            | Tool::CreateDirectory => execute_edit_operation(state, uid, operation).await,
            Tool::FfmpegConvert => execute_ffmpeg_operation(state, uid, operation).await,
            Tool::ImageUpscale => execute_image_upscale_operation(state, uid, operation).await,
            Tool::SeparateAudio => super::separation::execute_separation_operation(state, uid, operation).await,
            Tool::GenerateImage | Tool::GenerateMusic | Tool::GenerateMusicTurbo | Tool::CoverMusic => {
                super::generation::execute_generation_operation(state, uid, tool, operation).await
            }
            Tool::SaveChatFiles => super::generation::execute_save_chat_files(state, uid, operation).await,
            // What only waits on a program or a server stops with the turn
            // (the card clicked, or run at once under full access); a change
            // of files is not dropped half way (CS1).
            Tool::YtDlpInfo => unless_turn_stopped(async { Ok(execute_yt_dlp_info_operation(operation).await?) }).await,
            Tool::YtDlpSearch => unless_turn_stopped(async { Ok(execute_yt_dlp_search_operation(operation).await?) }).await,
            Tool::YtDlpDownload | Tool::YtDlpDownloadSearch => execute_yt_dlp_operation(state, uid, operation).await,
            Tool::WebSearch => unless_turn_stopped(async { Ok(execute_web_search_operation(state, operation).await?) }).await,
            Tool::HttpRequest => unless_turn_stopped(async { Ok(execute_http_request_operation(state, operation).await?) }).await,
            // The tools whose calls are not cards.
            Tool::SearchRag
            | Tool::SearchFiles
            | Tool::ListFiles
            | Tool::ListChatFiles
            | Tool::ReadFile
            | Tool::OpenOriginalFile
            | Tool::InspectFile
            | Tool::GrepFiles
            | Tool::PhotoSearch
            | Tool::RunCode
            | Tool::MediaTranscript
            | Tool::VideoFrames
            | Tool::PresentFiles
            | Tool::TodoWrite
            | Tool::AskUser
            | Tool::Task
            | Tool::SearchTools
            | Tool::CreateSimulation => Err(ToolError::final_error(format!("unsupported operation kind: {kind}"))),
        };
    }
    match kind {
        "mcp_call" => unless_turn_stopped(execute_mcp_operation(state, operation, file_to)).await,
        HOST_TOOL_KIND => unless_turn_stopped(execute_host_operation(state, uid, operation)).await,
        READ_TOOL_KIND => execute_read_tool_operation(state, uid, operation).await,
        TASK_DELEGATE_KIND => Ok(execute_task_delegate_operation(state, uid, operation).await?),
        "code_sandbox_save" => Ok(execute_code_sandbox_save(state, uid, operation).await?),
        _ => Err(ToolError::final_error(format!("unsupported operation kind: {kind}"))),
    }
}

/// Whether `uid` may take `target`'s name out of `parent` (and, with
/// `with_contents`, everything below it): the tree's policy, said as the
/// tools' error text.
fn authorize_unlink(
    state: &ChatContext,
    parent: &Inode,
    target: &Inode,
    uid: u32,
    with_contents: bool,
) -> Result<(), String> {
    state.files.policy().authorize_unlink(parent, target, uid, with_contents).map_err(|denied| match denied {
        crate::common::fs_error::FsError::NotFound => "File not found".to_string(),
        other => other.to_string(),
    })
}

#[cfg(test)]
mod conversion_output_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_chat};
    use crate::common::inode::Permission;
    use crate::common::metadata::ROOT_INODE;

    #[tokio::test]
    async fn converting_needs_write_access_to_the_folder_the_result_lands_in() {
        let state = test_chat();
        // bob's folder is readable by everyone; the video in it too.
        let mut folder = make_inode(2, ROOT_INODE, "bob", FileKind::Directory, 12000);
        folder.acl.entries.insert("*".into(), vec![Permission::Read, Permission::Execute]);
        let mut video = make_inode(3, 2, "clip.mp4", FileKind::File, 12000);
        video.acl.entries.insert("*".into(), vec![Permission::Read]);
        for inode in [folder, video] {
            let (parent, name, id) = (inode.parent_id, inode.name.clone(), inode.id);
            state.metadata.save_inode(Arc::new(inode)).unwrap();
            state.metadata.link_child(parent, &name, id).unwrap();
        }
        let err = ensure_conversion_output_writable(&state, 10000, "/bob/clip.mp4")
            .await
            .unwrap_err();
        assert!(err.contains("書き込み権限"), "{err}");
        assert!(ensure_conversion_output_writable(&state, 12000, "/bob/clip.mp4").await.is_ok());
    }
}

#[cfg(test)]
mod ytdlp_format_tests {
    use super::*;

    /// SC-48: every alternative of the download formats names its protocol:
    /// HTTP(S) or the HLS yt-dlp fetches itself.
    #[test]
    fn every_download_format_names_its_protocol() {
        for formats in [YTDLP_VIDEO_FORMATS, YTDLP_AUDIO_FORMATS] {
            for alternative in formats.split('/') {
                for part in alternative.split('+') {
                    assert!(
                        part.ends_with("[protocol^=http]") || part.ends_with("[protocol=m3u8_native]"),
                        "{part} in {formats}"
                    );
                }
            }
        }
    }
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
            state.metadata.save_inode(Arc::new(inode)).unwrap();
            state.metadata.link_child(parent, &name, id).unwrap();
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
mod conversion_card_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_chat};
    use crate::common::metadata::ROOT_INODE;

    /// SC-58: the card says how many files it converts and lists each one;
    /// more than the cap is refused, at the card and at the click.
    #[tokio::test]
    async fn a_conversion_card_shows_every_file_and_has_a_cap() {
        let state = test_chat();
        let folder = make_inode(2, ROOT_INODE, "mine", FileKind::Directory, 1000);
        state.metadata.save_inode(Arc::new(folder)).unwrap();
        state.metadata.link_child(ROOT_INODE, "mine", 2).unwrap();
        for index in 0..=MAX_CONVERSIONS_PER_CARD {
            let id = 10 + index as u64;
            let name = format!("v{index:02}.mov");
            state.metadata.save_inode(Arc::new(make_inode(id, 2, &name, FileKind::File, 1000))).unwrap();
            state.metadata.link_child(2, &name, id).unwrap();
        }
        let call = |count: usize| ToolCall {
            id: "c1".into(),
            name: "ffmpeg_convert".into(),
            arguments: json!({
                "sources": (0..count).map(|index| format!("/mine/v{index:02}.mov")).collect::<Vec<_>>(),
                "target_format": "mp4",
            }),
        };
        let card = dispatch_tool(&state, 1000, &call(3), 1, "/", &TurnModels::for_test(&state), None, language::Language::Ja).await.unwrap();
        let pending = card.pending_operation.unwrap();
        let summary = pending["preview"]["summary"].as_str().unwrap();
        assert!(summary.contains("3 件") && summary.contains("ほか 2 件"), "{summary}");
        let listed = pending["preview"]["arguments"].as_str().unwrap();
        assert_eq!(listed.lines().count(), 3, "{listed}");
        assert!(listed.contains("/mine/v02.mov"));

        let error = dispatch_tool(&state, 1000, &call(MAX_CONVERSIONS_PER_CARD + 1), 1, "/", &TurnModels::for_test(&state), None, language::Language::Ja)
            .await
            .unwrap_err();
        assert!(error.contains("20 件まで"), "{error}");
        let mut too_many = pending.clone();
        too_many["arguments"]["sources"] =
            json!((0..=MAX_CONVERSIONS_PER_CARD).map(|index| format!("/mine/v{index:02}.mov")).collect::<Vec<_>>());
        let error = execute_ffmpeg_operation(&state, 1000, &too_many).await.unwrap_err();
        assert!(error.contains("20 件まで"), "{error}");
    }

    /// SE-78: `media_conversion_enabled` is read at the click too. A card made
    /// before the admin stopped conversion does not start a job after.
    #[tokio::test]
    async fn a_conversion_card_made_before_the_switch_does_not_run_after() {
        let state = test_chat();
        let folder = make_inode(2, ROOT_INODE, "mine", FileKind::Directory, 1000);
        state.metadata.save_inode(Arc::new(folder)).unwrap();
        state.metadata.link_child(ROOT_INODE, "mine", 2).unwrap();
        state.metadata.save_inode(Arc::new(make_inode(10, 2, "v.mov", FileKind::File, 1000))).unwrap();
        state.metadata.link_child(2, "v.mov", 10).unwrap();
        let call = ToolCall {
            id: "c1".into(),
            name: "ffmpeg_convert".into(),
            arguments: json!({"sources": ["/mine/v.mov"], "target_format": "mp4"}),
        };
        let card = dispatch_tool(&state, 1000, &call, 1, "/", &TurnModels::for_test(&state), None, language::Language::Ja)
            .await
            .unwrap()
            .pending_operation
            .unwrap();

        let mut config = state.settings.stored();
        config.media_conversion_enabled = Some(false);
        state.settings.save(&config).unwrap();
        // The switch of the tool's row, final either way.
        let off = Switch::MediaConversion.off_error("ffmpeg_convert");
        assert_eq!(off.kind, Failure::Final);
        let error = dispatch_tool(&state, 1000, &call, 1, "/", &TurnModels::for_test(&state), None, language::Language::Ja).await.unwrap_err();
        assert_eq!(error, off);
        let error = execute_pending_operation(&state, 1000, &card).await.unwrap_err();
        assert_eq!(error, off);
    }
}

#[cfg(test)]
mod image_upscale_source_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_chat};
    use crate::common::inode::Permission;
    use crate::common::metadata::ROOT_INODE;

    /// `/bob/pic.png` that everyone may read, inside `/bob` that only bob
    /// may enter when `bob_closed`.
    /// bob's folder and picture, open to everyone or (`bob_closed`) to bob
    /// alone. A picture everyone may read cannot sit in a folder hidden from
    /// them: the folder is seen through what is below it.
    fn state_with_picture(bob_closed: bool) -> ChatContext {
        let state = test_chat();
        let mut folder = make_inode(2, ROOT_INODE, "bob", FileKind::Directory, 12000);
        let mut picture = make_inode(3, 2, "pic.png", FileKind::File, 12000);
        if !bob_closed {
            folder.acl.entries.insert("*".into(), vec![Permission::Read, Permission::Execute]);
            picture.acl.entries.insert("*".into(), vec![Permission::Read]);
        }
        for inode in [folder, picture] {
            let (parent, name, id) = (inode.parent_id, inode.name.clone(), inode.id);
            state.metadata.save_inode(Arc::new(inode)).unwrap();
            state.metadata.link_child(parent, &name, id).unwrap();
        }
        state.clone()
    }

    /// The model names the picture by path; a uuid it sends is not a file
    /// (doc-code-mismatches-2026-10-06.md).
    #[tokio::test]
    async fn the_model_names_the_picture_by_path_only() {
        let state = state_with_picture(false);
        let (inode, uuid, path) =
            resolve_image_upscale_source(&state, 10000, &json!({"source": "/bob/pic.png"}))
                .await
                .unwrap();
        assert_eq!((inode.id, uuid.as_str(), path.as_str()), (3, "uuid-3", "/bob/pic.png"));
        for args in [
            json!({"source": "uuid:uuid-3"}),
            json!({"source": "uuid-3"}),
            json!({"source_uuid": "uuid-3"}),
        ] {
            assert!(resolve_image_upscale_source(&state, 10000, &args).await.is_err(), "{args}");
        }
    }

    /// The approved card keeps working on the file the user saw after it is
    /// renamed, and still checks every folder above it the way a path does.
    #[tokio::test]
    async fn the_card_follows_a_rename_and_checks_the_folders_above() {
        let state = state_with_picture(false);
        let card = json!({"source": "/bob/pic.png", "source_uuid": "uuid-3"});
        state.metadata.rename_entry(2, "pic.png", 2, "renamed.png").unwrap();
        let (inode, _, path) = resolve_pinned_image_upscale_source(&state, 10000, &card)
            .await
            .unwrap();
        assert_eq!((inode.id, path.as_str()), (3, "/bob/renamed.png"));

        let closed = state_with_picture(true);
        let err = resolve_pinned_image_upscale_source(&closed, 10000, &card)
            .await
            .unwrap_err();
        // Told as a missing file, not a forbidden one (SC-55).
        assert!(err.contains("path not found"), "{err}");
        assert!(resolve_pinned_image_upscale_source(&closed, 12000, &card).await.is_ok());
    }
}

#[cfg(test)]
mod create_directory_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_chat};
    use crate::common::inode::Permission;

    /// `/bob` (uid 12000, others may read and enter, 13000 inherits full
    /// rights) holding `clip.mp4` and `notes.txt`.
    fn state_with_bob() -> ChatContext {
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
            state.metadata.save_inode(Arc::new(inode)).unwrap();
            state.metadata.link_child(parent, &name, id).unwrap();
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
mod ytdlp_floor_tests {
    use super::*;

    /// SE-59: a download is not started, and a downloaded file is not copied
    /// out, on a disk at its free-space floor.
    #[test]
    fn a_download_keeps_the_disks_floor_at_the_start_and_for_each_file() {
        let root = std::env::temp_dir().join(format!("rag-se59-ytdlp-{}", uuid::Uuid::new_v4()));
        {
            let _floor = crate::common::disk_floor::FloorUnderForTest::set(&root, u64::MAX);
            assert!(admit_ytdlp_start(&root).unwrap_err().contains("始められません"));
            let refused = admit_ytdlp_take_in(&root, "clip.webm", 4096).err().unwrap();
            assert!(refused.contains("clip.webm"), "{refused}");
        }
        let _floor = crate::common::disk_floor::FloorUnderForTest::set(&root, 1);
        assert!(admit_ytdlp_start(&root).is_ok());
        assert!(admit_ytdlp_take_in(&root, "clip.webm", 4096).is_ok());
    }
}
