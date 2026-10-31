use super::*;

pub(super) fn image_upscale_output_filename(source_name: &str, model_id: &str) -> String {
    crate::services::user_jobs::upscale_output_name(source_name, model_id)
}

fn image_upscale_output_filename_from_name(name: &str) -> String {
    let stem = FsPath::new(name).file_stem().and_then(|stem| stem.to_str()).unwrap_or_default();
    format!("{}.png", crate::services::user_jobs::sanitize_name_piece(stem, "upscaled"))
}

fn join_virtual_path(parent: &str, name: &str) -> String {
    let normalized_parent = normalize_virtual_path(parent);
    let trimmed_name = name.trim_matches('/');
    if normalized_parent == "/" {
        format!("/{}", trimmed_name)
    } else {
        format!(
            "{}/{}",
            normalized_parent.trim_end_matches('/'),
            trimmed_name
        )
    }
}

#[derive(Debug, Clone)]
pub(super) struct ImageUpscaleOutputDestination {
    pub parent_ino: u64,
    pub parent_path: String,
    pub output_filename: String,
    pub output_path: String,
}

pub(super) async fn resolve_image_upscale_output_destination(
    state: &ChatContext,
    uid: u32,
    default_parent_path: &str,
    source_name: &str,
    model_id: &str,
    args: &Value,
    save_to_storage: bool,
) -> Result<ImageUpscaleOutputDestination, String> {
    let requested_output_path = field_str_any(args, &["output_path"]).unwrap_or("");
    let requested_parent_path = field_str(args, "parent_path").unwrap_or(default_parent_path);
    let fallback_parent_path = if requested_parent_path.trim().is_empty() {
        "/"
    } else {
        requested_parent_path
    };

    if !save_to_storage && !requested_output_path.is_empty() {
        return Err("output_path は save_to_storage=true のときだけ指定できます".to_string());
    }

    if !requested_output_path.is_empty() {
        let normalized_output = normalize_virtual_path(requested_output_path);
        match resolve_inode_by_path(state, &normalized_output, uid).await {
            Ok(inode) if inode.kind == FileKind::Directory => {
                if !check_writable(state, &inode, uid) {
                    return Err("Write access denied".to_string());
                }
                let output_filename = image_upscale_output_filename(source_name, model_id);
                let output_path = join_virtual_path(&normalized_output, &output_filename);
                return Ok(ImageUpscaleOutputDestination {
                    parent_ino: inode.id,
                    parent_path: normalized_output,
                    output_filename,
                    output_path,
                });
            }
            Ok(_) => return Err("Output file already exists".to_string()),
            Err(_) => {
                let (parent_path, name) = virtual_parent_and_name(&normalized_output);
                let parent = resolve_inode_by_path(state, &parent_path, uid).await?;
                if parent.kind != FileKind::Directory {
                    return Err("Output destination is not a directory".to_string());
                }
                if !check_writable(state, &parent, uid) {
                    return Err("Write access denied".to_string());
                }
                let output_filename = image_upscale_output_filename_from_name(&name);
                let output_path = join_virtual_path(&parent_path, &output_filename);
                return Ok(ImageUpscaleOutputDestination {
                    parent_ino: parent.id,
                    parent_path,
                    output_filename,
                    output_path,
                });
            }
        }
    }

    let normalized_parent = normalize_virtual_path(fallback_parent_path);
    let parent = resolve_inode_by_path(state, &normalized_parent, uid).await?;
    if parent.kind != FileKind::Directory {
        return Err("Output destination is not a directory".to_string());
    }
    if !check_writable(state, &parent, uid) {
        return Err("Write access denied".to_string());
    }

    let output_filename = image_upscale_output_filename(source_name, model_id);
    let output_path = join_virtual_path(&normalized_parent, &output_filename);
    Ok(ImageUpscaleOutputDestination {
        parent_ino: parent.id,
        parent_path: normalized_parent,
        output_filename,
        output_path,
    })
}

/// The picture the model asks `image_upscale` to work on: a storage path,
/// like every other file argument (doc-code-mismatches-2026-10-06.md).
/// Returns the inode, its blob uuid and its full path.
pub(super) async fn resolve_image_upscale_source(
    state: &ChatContext,
    uid: u32,
    args: &Value,
) -> Result<(Arc<Inode>, String, String), String> {
    let source = field_str_any(args, &["source", "path", "file", "target"])
        .map(str::trim)
        .filter(|source| !source.is_empty())
        .ok_or_else(|| "source is required".to_string())?;
    let inode = resolve_inode_by_path(state, source, uid).await?;
    image_upscale_source_parts(state, inode, source)
}

/// The picture an approved `image_upscale` card works on. The card keeps the
/// file's uuid rather than its path, so a rename between the card and the
/// click still upscales the file the user saw. The server writes that uuid
/// into the card and the model never sees it. The file's current path is
/// walked again from the root, so every folder above it is checked the way
/// a path argument is.
pub(super) async fn resolve_pinned_image_upscale_source(
    state: &ChatContext,
    uid: u32,
    args: &Value,
) -> Result<(Arc<Inode>, String, String), String> {
    let source_uuid = field_str(args, "source_uuid")
        .map(str::trim)
        .filter(|uuid| !uuid.is_empty())
        .ok_or_else(|| "source_uuid is missing".to_string())?;
    let pinned = state
        .metadata
        .get_inode_by_uuid(source_uuid)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Source file not found".to_string())?;
    let path =
        state.metadata.full_path(pinned.id).map_err(|e| e.to_string())?;
    let inode = resolve_inode_by_path(state, &path, uid).await?;
    if inode.id != pinned.id {
        return Err("Source file not found".to_string());
    }
    image_upscale_source_parts(state, inode, &path)
}

fn image_upscale_source_parts(
    state: &ChatContext,
    inode: Arc<Inode>,
    requested: &str,
) -> Result<(Arc<Inode>, String, String), String> {
    if inode.kind == FileKind::Directory {
        return Err("source is a directory".to_string());
    }
    let source_uuid = inode.file_uuid.clone();
    let source_path = state.metadata.full_path(inode.id)
        .unwrap_or_else(|_| requested.to_string());
    Ok((inode, source_uuid, source_path))
}

/// A failed edit as `dispatch_tool` hands it back. One made of the file's
/// content is a result that carries both texts (`ToolResult::error_for_model`
/// picks by the row); any other is the plain error, as before.
fn edit_error_outcome(
    call: &ToolCall,
    step: usize,
    error: EditError,
) -> Result<ToolResult, ToolError> {
    if error.file_free.is_some() {
        Ok(ToolResult::err_of_file(&call.name, &call.id, step, &error))
    } else {
        Err(error.message.into())
    }
}

pub(super) async fn dispatch_tool(
    state: &ChatContext,
    uid: u32,
    call: &ToolCall,
    step: usize,
    selected_parent_path: &str,
    // The rows the turn runs with: what a tool that shows the model a
    // picture asks whether its row takes images.
    models: &TurnModels,
    // `run_code` files its pictures under the turn's assistant message, so
    // they survive a reload instead of living in the event stream.
    turn: Option<&TurnRecord>,
    // What a vision model is asked for in a tool's image descriptions.
    language: super::language::Language,
) -> Result<ToolResult, ToolError> {
    let settings = state.settings.current();
    let Some(tool) = Tool::named(&call.name) else {
        if call.name.starts_with("mcp__") {
            // The pictures and sounds of the result go under the turn's message,
            // and a picture is shown to the model when its row takes them.
            let file_to = turn.map(FileTo::of_turn);
            let sink = McpSink { state, file_to: file_to.as_ref(), models: Some(models) };
            let mut result = state.chat.mcp.call_tool(&settings.ai_tool_policy, Some(&sink), &call.name, call.arguments.clone()).await?;
            result.tool = call.name.clone();
            result.call_id = call.id.clone();
            result.step = step;
            return Ok(result);
        }
        return Err(ToolError::final_error(format!("Unknown tool: {}", call.name)));
    };
    // The switch of the tool's row and the policy, now: a tool the admin took
    // out while the turn ran does not run (the dispatch used to look again in
    // some arms).
    let delegable = delegable_rows(models.rows(), Some(models.row()), &state.liveness);
    if let Some(refused) = tool.refusal(&Offer::new(&settings, &state.liveness, &delegable)) {
        return Err(refused);
    }
    // The conversation the call runs in: where a `chat:<id>` is looked for.
    let session = turn.map(|turn| turn.session_id.as_str());
    match tool {
        Tool::RunCode => Ok(run_code_impl(state, uid, call, step, selected_parent_path, models, turn).await?),
        // A sub-agent reaches these here, with nowhere to report progress;
        // the conversation runs them in its loop (`AgentLoop`).
        Tool::MediaTranscript => Ok(media_transcript_impl(state, uid, call, step, session, Progress::Silent).await?),
        Tool::VideoFrames => Ok(video_frames_impl(state, uid, call, step, models, turn, language, Progress::Silent).await?),
        Tool::SearchRag => Ok(rag_search_impl(state, uid, &call.arguments, &call.id, step).await?),
        Tool::SearchFiles => {
            let query = field_str_any(
                &call.arguments,
                &["query", "filename", "name", "target", "path", "file"],
            )
            .map(str::to_string)
            .unwrap_or_else(|| query_text_from_value(&call.arguments));
            let max_results = as_usize(
                call.arguments.get("max_results"),
                DEFAULT_MAX_SEARCH_RESULTS,
            )
            .clamp(1, 25);
            let max_scan_dirs =
                as_usize(call.arguments.get("max_scan_dirs"), DEFAULT_MAX_SCAN_DIRS).clamp(1, 5000);
            let max_depth =
                as_usize(call.arguments.get("max_depth"), DEFAULT_MAX_SEARCH_DEPTH).clamp(0, 64);
            let exact_name = as_bool(call.arguments.get("exact_name")).unwrap_or(false);
            let include_dirs = as_bool(call.arguments.get("include_dirs")).unwrap_or(true);
            let search = search_files_impl(
                state,
                uid,
                &query,
                max_results,
                max_scan_dirs,
                max_depth,
                exact_name,
                include_dirs,
            )
            .await?;
            let items = search.files;
            let mut lines = vec![
                format!("search_files 結果: query={query}"),
                format!("走査ディレクトリ数: {}", search.scanned_dirs),
            ];
            if search.truncated {
                lines.push("注記: 走査上限に達したため結果は一部です。".to_string());
            }
            if items.is_empty() {
                lines.push("一致するファイルは見つかりませんでした。".to_string());
            }
            for item in &items {
                let path = item.get("path").and_then(Value::as_str).unwrap_or("");
                let kind = item.get("kind").and_then(Value::as_str).unwrap_or("");
                let size = item.get("size").and_then(Value::as_u64).unwrap_or(0);
                lines.push(format!("- {path} ({kind}, {size} bytes)"));
            }
            let mut result = ToolResult::ok(&call.name, &call.id, step, lines.join("\n"));
            result.sources = items
                .iter()
                .map(|item| {
                    let path = item.get("path").and_then(Value::as_str).unwrap_or("");
                    let filename = item.get("name").and_then(Value::as_str).unwrap_or(path);
                    let uuid = item.get("uuid").and_then(Value::as_str).unwrap_or("");
                    let kind = item.get("kind").and_then(Value::as_str).unwrap_or("file");
                    build_file_source(
                        path,
                        filename,
                        uuid,
                        kind,
                        item.get("size").and_then(Value::as_u64),
                    )
                })
                .collect();
            result.source_count = Some(result.sources.len());
            result.raw = Some(json!({
                "files": items,
                "stats": {
                    "scanned_dirs": search.scanned_dirs,
                    "truncated": search.truncated,
                    "max_scan_dirs": max_scan_dirs,
                    "max_depth": max_depth,
                    "exact_name": exact_name,
                    "include_dirs": include_dirs,
                }
            }));
            Ok(result)
        }
        Tool::ListChatFiles => Ok(super::chat_files::list_chat_files(state, uid, call, step, turn)?),
        Tool::ListFiles => {
            let target = field_str_any(&call.arguments, &["target", "path", "file"]).unwrap_or("/");
            let max_entries = as_usize(call.arguments.get("max_entries"), 80).clamp(1, 200);
            let inode = resolve_inode_by_path(state, target, uid).await?;
            if inode.kind != FileKind::Directory {
                return Err("target is not a directory".to_string().into());
            }
            let children = list_children_as_values(state, &inode, uid, max_entries).await?;
            let mut lines = vec![format!("list_files: {target}")];
            for item in children.iter().take(max_entries) {
                let path = item.get("path").and_then(Value::as_str).unwrap_or("");
                let kind = item.get("kind").and_then(Value::as_str).unwrap_or("");
                lines.push(format!("- {path} ({kind})"));
            }
            let mut result = ToolResult::ok(&call.name, &call.id, step, lines.join("\n"));
            result.raw = Some(
                json!({"files": children.iter().take(max_entries).cloned().collect::<Vec<_>>() }),
            );
            Ok(result)
        }
        Tool::ReadFile => {
            let target = field_str_any(&call.arguments, &["target", "path", "file"])
                .ok_or_else(|| "target is required".to_string())?;
            let max_chars = as_usize(call.arguments.get("max_chars"), DEFAULT_MAX_READ_CHARS);
            if let Some(id) = super::chat_files::reference_id(target) {
                let file = super::chat_files::resolve(state, uid, session, id)?;
                let window = line_window_from_args(&call.arguments)?;
                let numbered = as_bool(call.arguments.get("line_numbers")).unwrap_or(window.is_some());
                let text = if numbered {
                    let full = super::chat_files::read_text(&file, READ_WINDOW_SOURCE_CHARS).await?;
                    render_numbered_lines(target, &full, window, max_chars)
                } else {
                    let content = super::chat_files::read_text(&file, max_chars).await?;
                    format!("read_file: {target}\n\n{}", trim_text(&content, max_chars))
                };
                return Ok(ToolResult::ok(&call.name, &call.id, step, text));
            }
            let inode = resolve_inode_by_path(state, target, uid).await?;
            if inode.kind == FileKind::Directory {
                return Err(directory_read_error(target).into());
            }
            // A line window (or an explicit ask) gets `NNN| ` numbered lines,
            // so grep_files hits and edit_file_lines agree on the numbers
            // (chat-agent-upgrade-2026-09-20.md). A plain read stays as it was.
            let window = line_window_from_args(&call.arguments)?;
            let numbered = as_bool(call.arguments.get("line_numbers")).unwrap_or(window.is_some());
            let result_text = if numbered {
                let full = read_file_content(state, &inode, READ_WINDOW_SOURCE_CHARS).await?;
                render_numbered_lines(target, &full, window, max_chars)
            } else {
                let content = read_file_content(state, &inode, max_chars).await?;
                format!("read_file: {target}\n\n{}", trim_text(&content, max_chars))
            };
            let mut result = ToolResult::ok(&call.name, &call.id, step, result_text);
            let path = state.metadata.full_path(inode.id)
                .unwrap_or_else(|_| target.to_string());
            record_text_read_for_edit(state, uid, &inode, &path);
            result.sources = vec![build_file_source(
                &path,
                &inode.name,
                &inode.file_uuid,
                "file",
                Some(inode.size),
            )];
            result.source_count = Some(1);
            Ok(result)
        }
        Tool::OpenOriginalFile => {
            let target = field_str_any(&call.arguments, &["target", "path", "file"])
                .ok_or_else(|| "target is required".to_string())?;
            let max_chars = as_usize(call.arguments.get("max_chars"), DEFAULT_MAX_READ_CHARS);
            let query = field_str(&call.arguments, "query").unwrap_or("");
            if let Some(id) = super::chat_files::reference_id(target) {
                let file = super::chat_files::resolve(state, uid, session, id)?;
                let content = super::chat_files::open_original(state, uid, &file, query, max_chars, models, language).await?;
                let mut result = ToolResult::ok(
                    &call.name,
                    &call.id,
                    step,
                    format!("open_original_file: {target}\n\n{}", trim_text(&content.text, max_chars)),
                );
                result.llm_images = content.llm_images;
                return Ok(result);
            }
            let inode = resolve_inode_by_path(state, target, uid).await?;
            if inode.kind == FileKind::Directory {
                return Err(directory_read_error(target).into());
            }
            let content =
                analyze_original_file(state, uid, &inode, query, max_chars, models, language).await?;
            let mut result = ToolResult::ok(
                &call.name,
                &call.id,
                step,
                format!(
                    "open_original_file: {target}\n\n{}",
                    trim_text(&content.text, max_chars)
                ),
            );
            result.llm_images = content.llm_images;
            let path = state.metadata.full_path(inode.id)
                .unwrap_or_else(|_| target.to_string());
            if !super::image_copy::can_copy(&file_ext_lower(&inode.name)) {
                record_text_read_for_edit(state, uid, &inode, &path);
            }
            result.sources = vec![build_file_source(
                &path,
                &inode.name,
                &inode.file_uuid,
                "file",
                Some(inode.size),
            )];
            result.source_count = Some(1);
            Ok(result)
        }
        Tool::GrepFiles => Ok(grep_files_impl(state, uid, &call.arguments, &call.id, step).await?),
        Tool::InspectFile => {
            let target = field_str_any(&call.arguments, &["target", "path", "file"])
                .ok_or_else(|| "target is required".to_string())?;
            if let Some(id) = super::chat_files::reference_id(target) {
                let file = super::chat_files::resolve(state, uid, session, id)?;
                return Ok(ToolResult::ok(&call.name, &call.id, step, super::chat_files::describe(&file)));
            }
            let inode = resolve_inode_by_path(state, target, uid).await?;
            let path = state.metadata.full_path(inode.id)
                .unwrap_or_else(|_| target.to_string());
            let text = summarize_file(&inode, &path);
            let mut result = ToolResult::ok(&call.name, &call.id, step, text);
            result.sources = vec![build_file_source(
                &path,
                &inode.name,
                &inode.file_uuid,
                if inode.kind == FileKind::Directory {
                    "directory"
                } else {
                    "file"
                },
                Some(inode.size),
            )];
            result.source_count = Some(1);
            Ok(result)
        }
        Tool::EditFileReplace => {
            let target = field_str_any(&call.arguments, &["target", "path", "file"])
                .ok_or_else(|| "target is required".to_string())?;
            let inode = resolve_inode_by_path(state, target, uid).await?;
            let current = Arc::new(read_edit_text_for_inode(state, inode.as_ref())?);
            let expected_sha256 = sha256_text(&current);
            state.chat.reads.verify_before_edit(uid, target, &expected_sha256)?;
            let outcome = match prepare_edit_replace_text_blocking(
                Arc::clone(&current),
                call.arguments.clone(),
            )
            .await
            {
                Ok(outcome) => outcome,
                Err(error) => return edit_error_outcome(call, step, error),
            };
            let (parent, name) = virtual_parent_and_name(target);
            let mut summary = format!(
                "{target} の SEARCH/REPLACE を {} 箇所適用",
                outcome.replacements
            );
            let notes = outcome
                .strategies
                .iter()
                .filter_map(|strategy| strategy_note(strategy))
                .collect::<Vec<_>>();
            if !notes.is_empty() {
                summary.push_str(&format!(" ({})", notes.join("、")));
            }
            let mut pending = pending_operation(
                "edit_file_replace",
                call.arguments.clone(),
                normalize_virtual_path(&parent),
                name,
                summary.clone(),
                "編集は確認待ち操作です。",
            );
            set_pending_expected_sha256(&mut pending, expected_sha256);
            set_pending_diff(&mut pending, &current, &outcome.text);
            if let Some(preview) = pending.get_mut("preview").and_then(Value::as_object_mut) {
                preview.insert(
                    "replacement_count".to_string(),
                    json!(outcome.replacements),
                );
                preview.insert("strategies".to_string(), json!(outcome.strategies));
            }
            Ok(ToolResult::pending(
                &call.name, &call.id, step, summary, pending,
            ))
        }
        Tool::EditFileLines => {
            let target = field_str_any(&call.arguments, &["target", "path", "file"])
                .ok_or_else(|| "target is required".to_string())?;
            let inode = resolve_inode_by_path(state, target, uid).await?;
            let current = read_edit_text_for_inode(state, inode.as_ref())?;
            let expected_sha256 = sha256_text(&current);
            state.chat.reads.verify_before_edit(uid, target, &expected_sha256)?;
            let (new_content, start_line, end_line) =
                match prepare_edit_lines_text(&current, &call.arguments) {
                    Ok(prepared) => prepared,
                    Err(error) => return edit_error_outcome(call, step, error),
                };
            let (parent, name) = virtual_parent_and_name(target);
            let summary = format!("{target} の {start_line}-{end_line} 行目を置換");
            let mut pending = pending_operation(
                "edit_file_lines",
                call.arguments.clone(),
                normalize_virtual_path(&parent),
                name,
                summary.clone(),
                "編集は確認待ち操作です。",
            );
            set_pending_expected_sha256(&mut pending, expected_sha256);
            set_pending_diff(&mut pending, &current, &new_content);
            if let Some(preview) = pending.get_mut("preview").and_then(Value::as_object_mut) {
                preview.insert("start_line".to_string(), json!(start_line));
                preview.insert("end_line".to_string(), json!(end_line));
            }
            Ok(ToolResult::pending(
                &call.name, &call.id, step, summary, pending,
            ))
        }
        Tool::WriteFile => {
            let normalized_target = write_file_destination(&call.arguments)?;
            let overwrite = as_bool(call.arguments.get("overwrite")).unwrap_or(false);
            let existing = resolve_inode_by_path(state, &normalized_target, uid).await.ok();
            let mut expected_sha256 = String::new();
            let mut existing_text = String::new();
            if let Some(inode) = existing.as_ref() {
                if inode.kind == FileKind::Directory {
                    return Err(write_file_directory_error(&normalized_target).into());
                }
                if !overwrite {
                    return Err(
                        "対象ファイルは既に存在します。全体を上書きする場合は overwrite=true を明示してください。部分的な変更なら edit_file_replace / edit_file_lines を使ってください。"
                            .to_string()
                            .into(),
                    );
                }
                let current = read_edit_text_for_inode(state, inode.as_ref())?;
                expected_sha256 = sha256_text(&current);
                state.chat.reads.verify_before_edit(uid, &normalized_target, &expected_sha256).map_err(
                    |error| {
                        format!(
                            "{normalized_target} は既にあるファイルです。{error} 新しいファイルを作るつもりなら、まだ無い path を target に指定してください。"
                        )
                    },
                )?;
                existing_text = current;
            } else {
                // A new file: check the folder it goes into now, as the
                // approval will, instead of showing a card that fails with
                // "path not found" (ai-chat-create-directory-2026-09-27.md).
                let (parent_path, name) = virtual_parent_and_name(&normalized_target);
                crate::common::names::validate_component_name(&name)?;
                let parent = lookup_path(state, &parent_path, uid).map_err(|missing| match missing {
                    PathMissing::NotFound(_) => format!("保存先フォルダ {parent_path} がありません。先に create_directory で作成してください。"),
                    failed => failed.to_string(),
                })?;
                if parent.kind != FileKind::Directory {
                    return Err(format!("{parent_path} はフォルダではありません").into());
                }
                if !check_writable(state, &parent, uid) {
                    return Err(ToolError::final_error("write access denied"));
                }
                if matches!(state.metadata.lookup(parent.id, &name), Ok(Some(_))) {
                    return Err(name_taken_error(&normalized_target).into());
                }
            }
            let new_text = file_content_arg(&call.arguments).to_string();
            let (parent, name) = virtual_parent_and_name(&normalized_target);
            let summary = format!("ファイルを書き込みます: {normalized_target}");
            // The approval writes where this card says, whichever argument
            // shape the model used.
            let mut arguments = call.arguments.clone();
            if let Some(object) = arguments.as_object_mut() {
                for alias in ["path", "file", "filename", "name"] {
                    object.remove(alias);
                }
                object.insert("target".to_string(), json!(normalized_target));
            }
            let mut pending = pending_operation(
                "write_file",
                arguments,
                normalize_virtual_path(&parent),
                name.clone(),
                summary.clone(),
                "書き込みは確認待ち操作です。",
            );
            set_pending_expected_sha256(&mut pending, expected_sha256);
            set_pending_expected_absent(&mut pending, existing.is_none());
            set_pending_diff(&mut pending, &existing_text, &new_text);
            set_pending_create_plan(
                &mut pending,
                json!({
                    "mode": if existing.is_some() { "update" } else { "create" },
                    "path": normalized_target,
                    "parent_path": parent,
                    "filename": name,
                    "overwrite": overwrite,
                }),
            );
            Ok(ToolResult::pending(
                &call.name, &call.id, step, summary, pending,
            ))
        }
        Tool::MoveFile => {
            let target = field_str_any(&call.arguments, &["target", "path", "file"])
                .ok_or_else(|| "target is required".to_string())?;
            // Resolve so existence/permission are enforced at proposal time.
            // Unlike delete_file, a move does not require a prior read_file:
            // the content is untouched (reversible by moving back) and most
            // move targets are binaries (video/image/archive) that cannot be
            // read_file'd anyway (ai-chat-move-without-read-2026-09-20.md).
            let inode = resolve_inode_by_path(state, target, uid).await?;
            // The destination is resolved now too, so the card says where the
            // item goes and a move bound to fail is refused before it is shown
            // (ai-chat-create-directory-2026-09-27.md).
            let destination = resolve_move_destination(state, uid, &inode, &call.arguments).await?;
            let (_, name) = virtual_parent_and_name(target);
            let summary = if destination.parent.id == inode.parent_id {
                format!("{target} を {} にリネームします。", destination.name)
            } else {
                format!("{target} を {} へ移動します。", destination.path)
            };
            let mut pending = pending_operation(
                "move_file",
                call.arguments.clone(),
                target.to_string(),
                name,
                summary.clone(),
                "移動/リネームは確認待ち操作です。",
            );
            if let Some(preview) = pending.get_mut("preview").and_then(Value::as_object_mut) {
                preview.insert("destination".to_string(), json!(destination.path));
            }
            Ok(ToolResult::pending(
                &call.name, &call.id, step, summary, pending,
            ))
        }
        Tool::CreateDirectory => {
            let plan = plan_create_directory(state, uid, directory_target(&call.arguments)?).await?;
            let created = plan.created_paths();
            if created.is_empty() {
                return Ok(ToolResult::ok(
                    &call.name,
                    &call.id,
                    step,
                    format!("{} は既にフォルダとして存在します。作成は不要です。", plan.path),
                ));
            }
            let summary = if created.len() == 1 {
                format!("フォルダを作成します: {}", plan.path)
            } else {
                format!(
                    "フォルダを {} 個作成します: {}",
                    created.len(),
                    created.join(", ")
                )
            };
            let (_, name) = virtual_parent_and_name(&plan.path);
            let mut pending = pending_operation(
                "create_directory",
                call.arguments.clone(),
                plan.path.clone(),
                name,
                summary.clone(),
                "フォルダの作成は確認待ち操作です。",
            );
            if let Some(preview) = pending.get_mut("preview").and_then(Value::as_object_mut) {
                preview.insert("directories".to_string(), json!(created));
            }
            Ok(ToolResult::pending(
                &call.name, &call.id, step, summary, pending,
            ))
        }
        Tool::DeleteFile => {
            let target = field_str_any(&call.arguments, &["target", "path", "file"])
                .ok_or_else(|| "target is required".to_string())?;
            // Resolve first (existence/permission), then require a prior read for
            // file targets so the model can't propose deleting something it never
            // inspected. Directories are exempt (they can't be read_file'd).
            let inode = resolve_inode_by_path(state, target, uid).await?;
            if inode.kind != FileKind::Directory {
                state.chat.reads.verify_before_destructive(uid, target, "削除")?;
            }
            let (_, name) = virtual_parent_and_name(target);
            let summary = format!("{target} を削除します。");
            let pending = pending_operation(
                "delete_file",
                call.arguments.clone(),
                target.to_string(),
                name,
                summary.clone(),
                "削除は確認待ち操作です。",
            );
            Ok(ToolResult::pending(
                &call.name, &call.id, step, summary, pending,
            ))
        }
        // Every yt-dlp call sends a request to a site the model picked, so
        // each one is a card, the lookups included: a URL can carry what the
        // model has read (security-review-2026-10-06.md SR-4).
        Tool::YtDlpSearch => {
            let query = query_text_from_value(&call.arguments);
            let search_source = field_str_any(&call.arguments, &["search_source", "source"]);
            let limit = as_usize(call.arguments.get("limit"), 5).clamp(1, 20);
            Ok(yt_dlp_search_pending(&call.id, step, &query, search_source, limit)?)
        }
        Tool::YtDlpInfo => {
            let url =
                field_str(&call.arguments, "url").ok_or_else(|| "url is required".to_string())?;
            Ok(yt_dlp_info_pending(&call.id, step, url)?)
        }
        Tool::YtDlpDownload => Ok(yt_dlp_download_pending(&call.name, &call.id, step, &call.arguments, false, 5, selected_parent_path)?),
        Tool::YtDlpDownloadSearch => Ok(yt_dlp_download_pending(&call.name, &call.id, step, &call.arguments, true, 1, selected_parent_path)?),
        Tool::PhotoSearch => Ok(photo_search_impl(state, uid, &call.arguments, &call.id, step).await?),
        Tool::FfmpegConvert => {
            let sources = {
                let mut out = parse_source_values(call.arguments.get("source"));
                out.extend(parse_source_values(call.arguments.get("sources")));
                out.extend(parse_source_values(call.arguments.get("files")));
                out.sort();
                out.dedup();
                out
            };
            if sources.is_empty() {
                return Err("ffmpeg source is required".to_string().into());
            }
            check_conversion_count(sources.len())?;
            // Files of the conversation: converted now, into the
            // conversation, with no card (nothing of the storage is written).
            if super::chat_file_jobs::all_chat_files(&sources)? {
                let mut files = Vec::new();
                for source in &sources {
                    files.push(super::chat_files::resolve(state, uid, session, super::chat_files::reference_id(source).unwrap_or(""))?);
                }
                let conversion = ffmpeg_conversion_from_args(&call.arguments)?;
                return super::chat_file_jobs::make_in_chat(
                    state,
                    uid,
                    turn,
                    call,
                    step,
                    &files,
                    || crate::services::user_jobs::WorkRequest::Conversion(conversion.clone()),
                    "変換",
                )
                .await;
            }
            for source in &sources {
                if !source.starts_with('/') {
                    return Err(
                        "ffmpeg source は / から始まるストレージ絶対 path で指定してください"
                            .to_string()
                            .into(),
                    );
                }
                // Refuse before a confirmation card asks the user to approve
                // something that would fail (or, before this check, succeed
                // in someone else's folder).
                ensure_conversion_output_writable(state, uid, source).await?;
            }
            let conversion = ffmpeg_conversion_from_args(&call.arguments)?;
            let target_format = ffmpeg_conversion_label(&conversion);
            let mut pending_args = json!({
                "source": sources.first().cloned().unwrap_or_default(),
                "sources": sources,
                "save_to_storage": true,
            });
            match &conversion {
                crate::services::user_jobs::ConversionRequest::Preset { target_format, options } => {
                    pending_args["target_format"] = json!(target_format);
                    pending_args["quality"] =
                        json!(options.as_ref().and_then(|options| options.get("quality")).cloned().unwrap_or_default());
                    pending_args["options"] = json!(options.clone().unwrap_or_default());
                }
                crate::services::user_jobs::ConversionRequest::Advanced(advanced) => {
                    pending_args["advanced"] = json!(advanced);
                }
            }
            let target = pending_args
                .get("source")
                .and_then(Value::as_str)
                .unwrap_or("/")
                .to_string();
            let (_, name) = virtual_parent_and_name(&target);
            // Every file, not the first: the card said "convert <one file>"
            // and the click converted all of them (SC-58).
            let summary = if sources.len() == 1 {
                format!("ffmpeg 変換を開始します ({target_format}): {target}")
            } else {
                format!(
                    "ffmpeg 変換を開始します ({target_format}、{} 件): {target} ほか {} 件",
                    sources.len(),
                    sources.len() - 1
                )
            };
            let mut pending = pending_operation(
                "ffmpeg_convert",
                pending_args,
                target,
                name,
                summary.clone(),
                "ffmpeg 変換は確認待ち操作です。変換後のファイルは、それぞれ元と同じフォルダに書かれます。",
            );
            if let Some(preview) = pending.get_mut("preview").and_then(Value::as_object_mut) {
                preview.insert("arguments".to_string(), Value::String(sources.join("\n")));
                preview.insert("source_count".to_string(), json!(sources.len()));
            }
            Ok(ToolResult::pending(
                &call.name, &call.id, step, summary, pending,
            ))
        }
        Tool::ImageUpscale => {
            let model_id = field_str_any(&call.arguments, &["model_id", "model"])
                .map(str::to_string)
                .filter(|value| !value.trim().is_empty())
                .unwrap_or_else(|| {
                    crate::common::image_upscale::default_image_upscale_model_id().to_string()
                });
            if crate::common::image_upscale::image_upscale_model_spec(&model_id).is_none() {
                return Err(ToolError::final_error("Unsupported image upscale model"));
            }

            let save_to_storage = as_bool(
                call.arguments
                    .get("save_to_storage")
                    .or_else(|| call.arguments.get("saveToStorage")),
            )
            .unwrap_or(true);
            if !save_to_storage && field_str_any(&call.arguments, &["output_path"]).is_some() {
                return Err(
                    "output_path は save_to_storage=true のときだけ指定できます".to_string()
                .into());
            }
            // A file of the conversation: made now, into the conversation,
            // unless the call names a folder to save it in (a card).
            if let Some(id) = field_str_any(&call.arguments, &["source", "path", "file", "target"]).and_then(super::chat_files::reference_id) {
                let file = super::chat_files::resolve(state, uid, session, id)?;
                if !crate::common::image_upscale::is_image_upscale_supported_extension(&file.extension()) {
                    return Err(ToolError::final_error("Unsupported image file for high resolution"));
                }
                if field_str_any(&call.arguments, &["output_path"]).is_some() {
                    let default_parent = if selected_parent_path.trim().is_empty() { "/" } else { selected_parent_path };
                    return super::chat_file_jobs::upscale_pending(state, uid, turn, call, step, &file, &model_id, default_parent).await;
                }
                return super::chat_file_jobs::make_in_chat(
                    state,
                    uid,
                    turn,
                    call,
                    step,
                    std::slice::from_ref(&file),
                    || crate::services::user_jobs::WorkRequest::Upscale { model_id: Some(model_id.clone()) },
                    "高解像度化",
                )
                .await;
            }
            let (inode, source_uuid, source_path) =
                resolve_image_upscale_source(state, uid, &call.arguments).await?;
            let source_name = inode.name.clone();
            let source_ext = crate::common::media_types::extension_lower(&source_name);
            if source_ext
                .as_deref()
                .map(crate::common::image_upscale::is_image_upscale_supported_extension)
                != Some(true)
            {
                return Err(ToolError::final_error("Unsupported image file for high resolution"));
            }

            let scale = crate::common::image_upscale::image_upscale_model_spec(&model_id)
                .map(|spec| spec.scale);
            let source_parent_path = virtual_parent_and_name(&source_path).0;
            let default_parent_path =
                if selected_parent_path.trim().is_empty() || selected_parent_path.trim() == "/" {
                    source_parent_path.as_str()
                } else {
                    selected_parent_path
                };
            if save_to_storage {
                let destination = resolve_image_upscale_output_destination(
                    state,
                    uid,
                    default_parent_path,
                    &source_name,
                    &model_id,
                    &call.arguments,
                    true,
                )
                .await?;
                let output_path = destination.output_path.clone();
                let output_filename = destination.output_filename.clone();
                let parent_path = destination.parent_path.clone();
                let pending_args = json!({
                    "source": source_path.clone(),
                    "source_uuid": source_uuid.clone(),
                    "model_id": model_id.clone(),
                    "save_to_storage": true,
                    "parent_path": parent_path,
                    "output_path": output_path,
                });
                let summary = format!(
                    "画像高解像度化を開始します: {} / model={} / 保存先={}",
                    source_name, model_id, output_path
                );
                let pending = pending_operation(
                    "image_upscale",
                    pending_args,
                    output_path.clone(),
                    output_filename.clone(),
                    summary.clone(),
                    "画像高解像度化は確認待ち操作です。",
                );
                let mut result =
                    ToolResult::pending(&call.name, &call.id, step, summary.clone(), pending);
                result.summary = Some(summary);
                result.payload = ToolPayload::Job(JobPayload {
                    source_uuid: Some(source_uuid),
                    source_path: Some(source_path),
                    source_label: Some(source_name),
                    model_id: Some(model_id),
                    scale,
                    save_to_storage: Some(true),
                    target_format: Some(crate::common::image_upscale::IMAGE_UPSCALE_OUTPUT_FORMAT.to_string()),
                    ..Default::default()
                });
                return Ok(result);
            }
            let output_filename = image_upscale_output_filename(&source_name, &model_id);
            let pending_args = json!({
                "source": source_path.clone(),
                "source_uuid": source_uuid.clone(),
                "model_id": model_id.clone(),
                "save_to_storage": false,
            });
            let summary = format!(
                "画像高解像度化を開始します: {} / model={} / save_to_storage=false / download={}",
                source_name, model_id, output_filename
            );
            let pending = pending_operation(
                "image_upscale",
                pending_args,
                output_filename.clone(),
                output_filename.clone(),
                summary.clone(),
                "画像高解像度化は確認待ち操作です。",
            );
            let mut result =
                ToolResult::pending(&call.name, &call.id, step, summary.clone(), pending);
            result.summary = Some(summary);
            result.payload = ToolPayload::Job(JobPayload {
                source_uuid: Some(source_uuid),
                source_path: Some(source_path),
                source_label: Some(source_name),
                model_id: Some(model_id),
                scale,
                save_to_storage: Some(false),
                target_format: Some(crate::common::image_upscale::IMAGE_UPSCALE_OUTPUT_FORMAT.to_string()),
                ..Default::default()
            });
            Ok(result)
        }
        Tool::SeparateAudio => Ok(super::separation::separation_pending(state, uid, call, step, turn).await?),
        Tool::GenerateImage | Tool::GenerateMusic | Tool::GenerateMusicTurbo | Tool::CoverMusic => {
            Ok(super::generation::generation_call(state, uid, tool, call, step, selected_parent_path, turn).await?)
        }
        Tool::SaveChatFiles => Ok(super::generation::save_chat_files_pending(state, uid, call, step, selected_parent_path).await?),
        Tool::PresentFiles => {
            let mut paths = Vec::new();
            for value in [
                call.arguments.get("path"),
                call.arguments.get("paths"),
                call.arguments.get("target"),
                call.arguments.get("targets"),
            ] {
                for path in parse_source_values(value) {
                    if !paths.contains(&path) {
                        paths.push(path);
                    }
                }
            }
            if paths.is_empty() {
                return Err("path or paths is required".to_string().into());
            }
            let note = field_str_any(&call.arguments, &["note", "description"])
                .map(|value| trim_text(value, 240))
                .unwrap_or_default();
            let mut lines = vec!["ユーザーへ提示するファイル:".to_string()];
            let mut result = ToolResult::ok(&call.name, &call.id, step, String::new());
            let mut presented_files = Vec::new();
            let mut errors = Vec::new();
            for path in paths.into_iter().take(20) {
                match resolve_inode_by_path(state, &path, uid).await {
                    Ok(inode) => {
                        let suffix = if inode.kind == FileKind::Directory {
                            "/"
                        } else {
                            ""
                        };
                        lines.push(format!("- {path}{suffix}"));
                        presented_files.push(build_presented_file(
                            &path,
                            Some(&inode),
                            &note,
                            "present_files",
                        ));
                    }
                    Err(error) => errors.push(format!("{path}: {error}")),
                }
            }
            if presented_files.is_empty() {
                return Err(errors
                    .into_iter()
                    .next()
                    .unwrap_or_else(|| "提示できるファイルがありません".to_string()).into());
            }
            if !note.is_empty() {
                lines.push(format!("note: {note}"));
            }
            if !errors.is_empty() {
                lines.push("一部の path は提示できませんでした:".to_string());
                lines.extend(
                    errors
                        .iter()
                        .take(5)
                        .map(|error| format!("- {}", trim_text(error, 300))),
                );
            }
            result.content = lines.join("\n");
            result.file_count = Some(presented_files.len());
            result.raw = Some(json!({
                "presented_files": presented_files.clone(),
                "error_count": errors.len(),
            }));
            result.payload = ToolPayload::Presented(PresentedPayload { presented_files });
            Ok(result)
        }
        Tool::WebSearch => Ok(run_web_search(state, &call.arguments, &call.id, step, turn).await?),
        Tool::HttpRequest => Ok(run_http_request(state, &call.arguments, &call.id, step).await?),
        Tool::CreateSimulation => create_simulation_impl(state, call, step, turn).await,
        // The turn's own tools run in its loop (`AgentLoop`).
        Tool::TodoWrite | Tool::AskUser | Tool::Task | Tool::SearchTools => Err(ToolError::final_error(format!("{} is the conversation's own tool", tool.name()))),
    }
}

#[derive(Debug, Clone)]
struct PhotoMediaFilters {
    query_terms: Vec<String>,
    /// Queries past `MAX_RAG_QUERIES` that were not searched
    /// (security-review-2026-10-06.md SR-86).
    dropped_queries: usize,
    query_match_all: bool,
    cameras: Vec<String>,
    camera_match_all: bool,
    places: Vec<String>,
    place_match_all: bool,
    people: Vec<String>,
    people_match_all: bool,
    date_from: Option<String>,
    date_to: Option<String>,
    media_type: Option<String>,
    dir_prefixes: Vec<String>,
    limit: usize,
}

fn match_of(all: bool) -> crate::stores::photo_store::Match {
    if all {
        crate::stores::photo_store::Match::All
    } else {
        crate::stores::photo_store::Match::Any
    }
}

impl PhotoMediaFilters {
    fn from_args(args: &Value) -> Self {
        let (mut query_terms, inferred_query_match_all) =
            boolean_text_list_from_keys(args, &["queries", "query", "q"]);
        // Each term is its own run of the three retrievers, one after another
        // on the single-slot embedding server, so the count is cut like
        // search_rag's (security-review-2026-10-06.md SR-86).
        let dropped_queries = query_terms.len().saturating_sub(MAX_RAG_QUERIES);
        query_terms.truncate(MAX_RAG_QUERIES);
        let (cameras, inferred_camera_match_all) =
            boolean_text_list_from_keys(args, &["camera", "cameras", "camera_model"]);
        let (places, inferred_place_match_all) =
            boolean_text_list_from_keys(args, &["place", "places", "location"]);
        let (people, inferred_people_match_all) =
            boolean_text_list_from_keys(args, &["person", "people", "person_name", "person_names"]);
        Self {
            query_terms,
            dropped_queries,
            query_match_all: explicit_match_mode(args, &["query_match"])
                .or(inferred_query_match_all)
                .unwrap_or(false),
            cameras,
            camera_match_all: explicit_match_mode(args, &["camera_match"])
                .or(inferred_camera_match_all)
                .unwrap_or(false),
            places,
            place_match_all: explicit_match_mode(args, &["place_match"])
                .or(inferred_place_match_all)
                .unwrap_or(false),
            people,
            people_match_all: explicit_match_mode(args, &["people_match", "person_match"])
                .or(inferred_people_match_all)
                .unwrap_or(false),
            date_from: optional_text_from_keys(args, &["date_from", "from"]),
            date_to: optional_text_from_keys(args, &["date_to", "to"]),
            media_type: optional_text_from_keys(args, &["media_type"]),
            dir_prefixes: text_list_from_keys(args, &["dir_prefix", "dir_prefixes"])
                .into_iter()
                .map(|path| normalize_virtual_path(&path))
                .filter(|path| !path.is_empty())
                .collect(),
            limit: as_usize(args.get("limit").or_else(|| args.get("max_results")), 20).clamp(1, 80),
        }
    }

    fn has_primary_photo_filter(&self) -> bool {
        !self.query_terms.is_empty()
            || !self.cameras.is_empty()
            || !self.places.is_empty()
            || !self.people.is_empty()
            || self.date_from.is_some()
            || self.date_to.is_some()
    }

    fn limit_i64(&self) -> i64 {
        self.limit as i64
    }

    /// The line telling the model which queries were left out, if any.
    fn dropped_queries_note(&self) -> Option<String> {
        (self.dropped_queries > 0).then(|| {
            format!(
                "注記: queries は 1 回に {MAX_RAG_QUERIES} 件までです。先頭の {MAX_RAG_QUERIES} 件だけを検索し、残りの {} 件は検索していません。",
                self.dropped_queries
            )
        })
    }

    fn describe(&self) -> Option<String> {
        let mut filters = Vec::new();
        if !self.query_terms.is_empty() {
            filters.push(format!(
                "semantic({})={}",
                match_label(self.query_match_all),
                self.query_terms.join(", ")
            ));
        }
        if !self.cameras.is_empty() {
            filters.push(format!(
                "camera({})={}",
                match_label(self.camera_match_all),
                self.cameras.join(", ")
            ));
        }
        if !self.places.is_empty() {
            filters.push(format!(
                "place({})={}",
                match_label(self.place_match_all),
                self.places.join(", ")
            ));
        }
        if self.date_from.is_some() || self.date_to.is_some() {
            filters.push(format!(
                "date={}..{}",
                self.date_from.as_deref().unwrap_or("*"),
                self.date_to.as_deref().unwrap_or("*")
            ));
        }
        if let Some(media_type) = &self.media_type {
            filters.push(format!("media_type={media_type}"));
        }
        if !self.dir_prefixes.is_empty() {
            filters.push(format!(
                "dir={}",
                self.dir_prefixes
                    .iter()
                    .take(4)
                    .cloned()
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
        }
        if filters.is_empty() {
            None
        } else {
            Some(format!("条件: {}", filters.join(" / ")))
        }
    }

    fn query_payload(&self, include_people: bool) -> Value {
        let mut payload = Map::new();
        if !self.query_terms.is_empty() {
            payload.insert("queries".to_string(), json!(self.query_terms));
            payload.insert(
                "query_match".to_string(),
                Value::String(match_label(self.query_match_all).to_string()),
            );
        }
        if !self.cameras.is_empty() {
            payload.insert("cameras".to_string(), json!(self.cameras));
            payload.insert(
                "camera_match".to_string(),
                Value::String(match_label(self.camera_match_all).to_string()),
            );
        }
        if !self.places.is_empty() {
            payload.insert("places".to_string(), json!(self.places));
            payload.insert(
                "place_match".to_string(),
                Value::String(match_label(self.place_match_all).to_string()),
            );
        }
        if include_people && !self.people.is_empty() {
            payload.insert("people".to_string(), json!(self.people));
            payload.insert(
                "person_match".to_string(),
                Value::String(match_label(self.people_match_all).to_string()),
            );
        }
        if let Some(date_from) = &self.date_from {
            payload.insert("date_from".to_string(), Value::String(date_from.clone()));
        }
        if let Some(date_to) = &self.date_to {
            payload.insert("date_to".to_string(), Value::String(date_to.clone()));
        }
        if let Some(media_type) = &self.media_type {
            payload.insert("media_type".to_string(), Value::String(media_type.clone()));
        }
        if !self.dir_prefixes.is_empty() {
            payload.insert("dir_prefixes".to_string(), json!(self.dir_prefixes));
        }
        payload.insert("limit".to_string(), json!(self.limit));
        Value::Object(payload)
    }
}

fn text_list_from_keys(args: &Value, keys: &[&str]) -> Vec<String> {
    let mut out = Vec::new();
    for key in keys {
        for value in parse_string_list(args.get(*key)) {
            if !out.contains(&value) {
                out.push(value);
            }
        }
    }
    out
}

fn explicit_match_mode(args: &Value, keys: &[&str]) -> Option<bool> {
    keys.iter().find_map(|key| {
        args.get(*key)
            .and_then(Value::as_str)
            .map(|value| matches!(value.trim().to_ascii_lowercase().as_str(), "all" | "and"))
    })
}

fn boolean_text_list_from_keys(args: &Value, keys: &[&str]) -> (Vec<String>, Option<bool>) {
    let mut out = Vec::new();
    let mut inferred_match_all = None;
    for key in keys {
        for value in parse_string_list(args.get(*key)) {
            let (parts, inferred) = split_boolean_search_text(&value);
            if inferred_match_all.is_none() {
                inferred_match_all = inferred;
            }
            for part in parts {
                if !out.contains(&part) {
                    out.push(part);
                }
            }
        }
    }
    (out, inferred_match_all)
}

fn split_boolean_search_text(value: &str) -> (Vec<String>, Option<bool>) {
    let or_delimiters = ["||", " or ", "または", "又は", "もしくは"];
    for delimiter in or_delimiters {
        if let Some(parts) = split_case_insensitive(value, delimiter, false) {
            return (parts, Some(false));
        }
    }
    if let Some(parts) = split_case_insensitive(value, "or", true) {
        return (parts, Some(false));
    }

    let and_delimiters = ["&&", " and ", "かつ", "且つ"];
    for delimiter in and_delimiters {
        if let Some(parts) = split_case_insensitive(value, delimiter, false) {
            return (parts, Some(true));
        }
    }
    if let Some(parts) = split_case_insensitive(value, "and", true) {
        return (parts, Some(true));
    }
    (vec![normalize_whitespace(value)], None)
}

fn split_case_insensitive(
    value: &str,
    delimiter: &str,
    require_non_ascii_neighbors: bool,
) -> Option<Vec<String>> {
    let lowered = value.to_ascii_lowercase();
    let delimiter = delimiter.to_ascii_lowercase();
    let positions = lowered
        .match_indices(&delimiter)
        .filter_map(|(index, _)| {
            if !require_non_ascii_neighbors {
                return Some(index);
            }
            let before = value[..index].chars().next_back();
            let after = value[index + delimiter.len()..].chars().next();
            matches!((before, after), (Some(left), Some(right)) if !left.is_ascii() && !right.is_ascii())
                .then_some(index)
        })
        .collect::<Vec<_>>();
    if positions.is_empty() {
        return None;
    }
    let mut parts = Vec::new();
    let mut start = 0;
    for index in positions {
        let part = normalize_whitespace(&value[start..index]);
        if !part.is_empty() {
            parts.push(part);
        }
        start = index + delimiter.len();
    }
    let part = normalize_whitespace(&value[start..]);
    if !part.is_empty() {
        parts.push(part);
    }
    (parts.len() >= 2).then_some(parts)
}

fn optional_text_from_keys(args: &Value, keys: &[&str]) -> Option<String> {
    keys.iter()
        .find_map(|key| field_str(args, key).map(|value| value.to_string()))
}

fn match_label(match_all: bool) -> &'static str {
    if match_all {
        "all"
    } else {
        "any"
    }
}

fn media_detail_suffix(
    captured_at: Option<&str>,
    camera: Option<&str>,
    place: Option<&str>,
    face_count: Option<i64>,
    iso: Option<&str>,
    f_number: Option<&str>,
    exposure_time: Option<&str>,
    focal_length: Option<&str>,
) -> String {
    let mut details = Vec::new();
    if let Some(value) = captured_at.filter(|value| !value.trim().is_empty()) {
        details.push(format!("撮影={value}"));
    }
    if let Some(value) = camera.filter(|value| !value.trim().is_empty()) {
        details.push(format!("カメラ={value}"));
    }
    if let Some(value) = place.filter(|value| !value.trim().is_empty()) {
        details.push(format!("場所={value}"));
    }
    if let Some(value) = face_count.filter(|value| *value > 0) {
        details.push(format!("顔={value}"));
    }
    if let Some(value) = iso.filter(|value| !value.trim().is_empty()) {
        details.push(format!("ISO={value}"));
    }
    if let Some(value) = f_number.filter(|value| !value.trim().is_empty()) {
        details.push(format!("F値={value}"));
    }
    if let Some(value) = exposure_time.filter(|value| !value.trim().is_empty()) {
        details.push(format!("露光={value}"));
    }
    if let Some(value) = focal_length.filter(|value| !value.trim().is_empty()) {
        details.push(format!("焦点距離={value}"));
    }
    if details.is_empty() {
        String::new()
    } else {
        format!(" ({})", details.join(" / "))
    }
}

#[derive(Debug, Default)]
struct ResolvedPhotoPeople {
    people: Vec<Value>,
    /// `MediaFilter::person_groups`: one group per name with `all`, else one
    /// group of every match.
    person_groups: Vec<Vec<i64>>,
    unresolved_terms: Vec<String>,
}

/// Resolve `requested` names among the people `uid` can see, by the rule the
/// gallery's search names people with
/// (architecture-review-person-names-2026-10-18.md): other users' named
/// people (and their faces and cluster keys) used to come back in the result
/// and its raw meta (PA-18).
fn resolve_photo_people(
    state: &ChatContext,
    uid: u32,
    requested: &[String],
    match_all: bool,
) -> ResolvedPhotoPeople {
    let mut resolved = ResolvedPhotoPeople::default();
    let mut seen_people = HashSet::new();
    let mut any_of: Vec<i64> = Vec::new();

    for requested_name in requested {
        if requested_name.trim().is_empty() {
            continue;
        }
        let matches = crate::services::photo_visibility::people_named(state, requested_name, uid);
        if matches.is_empty() {
            resolved.unresolved_terms.push(requested_name.clone());
            continue;
        }
        let mut group = matches.iter().map(|person| person.id).collect::<Vec<_>>();
        group.sort_unstable();
        group.dedup();
        if match_all {
            resolved.person_groups.push(group);
        } else {
            any_of.extend(group);
        }
        for person in &matches {
            if seen_people.insert(person.id) {
                resolved.people.push(build_person_value(person));
            }
        }
    }

    // `any`: one group, so any of the matches will do.
    any_of.sort_unstable();
    any_of.dedup();
    if !any_of.is_empty() {
        resolved.person_groups.push(any_of);
    }
    resolved
}

fn empty_photo_search_result(
    call_id: &str,
    step: usize,
    filters: &PhotoMediaFilters,
    resolved_people: Vec<Value>,
    unresolved_people: &[String],
    semantic_candidate_count: usize,
) -> ToolResult {
    let mut lines = vec!["統合写真検索結果:".to_string()];
    if let Some(line) = filters.describe() {
        lines.push(line);
    }
    let resolved_names = resolved_people
        .iter()
        .filter_map(|person| person.get("display_name").and_then(Value::as_str))
        .take(8)
        .collect::<Vec<_>>();
    if !resolved_names.is_empty() {
        lines.push(format!(
            "解決した人物({}): {}",
            match_label(filters.people_match_all),
            resolved_names.join(", ")
        ));
    }
    if !unresolved_people.is_empty() {
        lines.push(format!("未解決の人物名: {}", unresolved_people.join(", ")));
    }
    lines.push("件数: 0".to_string());
    lines.extend(filters.dropped_queries_note());
    let mut result = ToolResult::ok("photo_search", call_id, step, lines.join("\n"));
    result.source_count = Some(0);
    result.raw = Some(json!({
        "meta": {
            "operation": "photo_search",
            "query": filters.query_payload(true),
            "result_count": 0,
            "assets": [],
            "resolved_people": resolved_people,
            "unresolved_people": unresolved_people,
            "semantic_candidate_count": semantic_candidate_count,
        }
    }));
    result
}


/// Run the unified photo search once per `query` term and merge.
///
/// `queries` with `any` is a union ordered by fused rank; with `all` it is an
/// intersection. A single term — the common case — is one call.
async fn unified_photo_records(
    state: &ChatContext,
    uid: u32,
    filters: &PhotoMediaFilters,
    resolved: &ResolvedPhotoPeople,
) -> Result<(Vec<crate::stores::photo_store::PhotoAsset>, usize), String> {
    use crate::search::photos::{filtered_newest_first, ranked_assets, SearchPhotosRequest, SearchScope};

    let scope = SearchScope::owner(state, uid);
    let build = |query: Option<String>| SearchPhotosRequest {
        query,
        filter: crate::stores::photo_store::MediaFilter {
            media_type: filters.media_type.clone(),
            cameras: filters.cameras.clone(),
            camera_match: match_of(filters.camera_match_all),
            places: filters.places.clone(),
            place_match: match_of(filters.place_match_all),
            date_from: filters.date_from.clone(),
            date_to: filters.date_to.clone(),
            dir_prefixes: filters.dir_prefixes.clone(),
            person_groups: resolved.person_groups.clone(),
            ..Default::default()
        },
        limit: Some(filters.limit_i64()),
        offset: Some(0),
    };

    if filters.query_terms.is_empty() {
        // People, places, cameras or dates alone — what the prompt tells the
        // model to send for "佐藤さんの写真". The gallery's path for that, not
        // the retrievers, which have nothing to rank by (PA-19).
        let (assets, _, _) =
            filtered_newest_first(state, &scope, &build(None), filters.limit_i64(), 0)
                .map_err(|error| error.to_string())?;
        return Ok((assets, 0));
    }

    let mut per_term: Vec<Vec<crate::stores::photo_store::PhotoAsset>> = Vec::new();
    for term in &filters.query_terms {
        let (rows, _) = ranked_assets(state, &scope, &build(Some(term.clone())))
            .await
            .map_err(|error| error.to_string())?;
        per_term.push(rows.into_iter().map(|row| row.asset).collect());
    }
    let candidate_count: usize = per_term.iter().map(Vec::len).sum();

    let mut by_ino: HashMap<i64, crate::stores::photo_store::PhotoAsset> = HashMap::new();
    let mut rankings: Vec<Vec<i64>> = Vec::new();
    for rows in per_term {
        let mut ids = Vec::with_capacity(rows.len());
        for asset in rows {
            ids.push(asset.id);
            by_ino.entry(asset.id).or_insert(asset);
        }
        rankings.push(ids);
    }
    let fused = crate::common::rank_fusion::fuse(
        &rankings
            .iter()
            .map(|ids| crate::common::rank_fusion::Ranking {
                name: "query",
                weight: 1.0,
                ids,
            })
            .collect::<Vec<_>>(),
    );
    let required = if filters.query_match_all {
        rankings.len()
    } else {
        1
    };
    let records = fused
        .into_iter()
        .filter(|row| {
            rankings
                .iter()
                .filter(|ids| ids.contains(&row.id))
                .count()
                >= required
        })
        .filter_map(|row| by_ino.remove(&row.id))
        .take(filters.limit)
        .collect();
    Ok((records, candidate_count))
}

pub(super) async fn photo_search_impl(
    state: &ChatContext,
    uid: u32,
    args: &Value,
    call_id: &str,
    step: usize,
) -> Result<ToolResult, String> {
    let filters = PhotoMediaFilters::from_args(args);
    if !filters.has_primary_photo_filter() {
        return Err(
            "photo_search には query/queries, camera/cameras, person/people, place/places, date_from/date_to のいずれかが必要です"
                .to_string(),
        );
    }

    let resolved = resolve_photo_people(state, uid, &filters.people, filters.people_match_all);
    let people_cannot_match = !filters.people.is_empty()
        && (resolved.person_groups.is_empty()
            || filters.people_match_all && !resolved.unresolved_terms.is_empty());
    if people_cannot_match {
        return Ok(empty_photo_search_result(
            call_id,
            step,
            &filters,
            resolved.people,
            &resolved.unresolved_terms,
            0,
        ));
    }

    // One retrieval path for the chat tool and the gallery: the image vector,
    // the caption/OCR vectors and the lexical index, fused by rank, then the
    // metadata and person filters as SQL. The tool used to build its own
    // candidate set out of the RAG hits alone, which is why a photo findable
    // in the gallery could be invisible to the assistant.
    let (records, semantic_candidate_count) =
        unified_photo_records(state, uid, &filters, &resolved).await?;
    if !filters.query_terms.is_empty() && records.is_empty() {
        return Ok(empty_photo_search_result(
            call_id,
            step,
            &filters,
            resolved.people,
            &resolved.unresolved_terms,
            semantic_candidate_count,
        ));
    }

    let mut lines = vec!["統合写真検索結果:".to_string()];
    if let Some(line) = filters.describe() {
        lines.push(line);
    }
    let resolved_names = resolved
        .people
        .iter()
        .filter_map(|person| person.get("display_name").and_then(Value::as_str))
        .take(8)
        .collect::<Vec<_>>();
    if !resolved_names.is_empty() {
        lines.push(format!(
            "解決した人物({}): {}",
            if filters.people_match_all {
                "all"
            } else {
                "any"
            },
            resolved_names.join(", ")
        ));
    }
    if !resolved.unresolved_terms.is_empty() {
        lines.push(format!(
            "未解決の人物名: {}",
            resolved.unresolved_terms.join(", ")
        ));
    }
    let mut result = ToolResult::ok("photo_search", call_id, step, String::new());
    let mut visible_assets = Vec::new();
    for asset in records {
        let inode_visible = state
            .metadata
            .get_inode(asset.ino)
            .ok()
            .flatten()
            .map(|inode| check_visible(state, &inode, uid))
            .unwrap_or(false);
        if !inode_visible {
            continue;
        }
        // Fused rank, not a retriever score: the three retrievers' numbers
        // are not comparable, so position is all that survives the merge.
        // Expressed as a descending 1.0..0 so the chat UI's sort still works.
        let relevance = 1.0 - (visible_assets.len() as f64 / (filters.limit.max(1) as f64 * 2.0));
        let matched_queries = json!(filters.query_terms);
        visible_assets.push(serde_json::to_value(&asset).unwrap_or_else(|_| json!({})));
        lines.push(format!(
            "{}. {}{}",
            visible_assets.len(),
            asset.virtual_path,
            media_detail_suffix(
                asset.captured_at.as_deref(),
                asset.camera_model.as_deref(),
                asset.place_label.as_deref(),
                Some(asset.face_count),
                asset.iso.as_deref(),
                asset.f_number.as_deref(),
                asset.exposure_time.as_deref(),
                asset.focal_length.as_deref(),
            )
        ));
        result.sources.push(json!({
            "source_key": format!("{}:photo_asset", asset.virtual_path),
            "filename": asset.filename,
            "uuid": asset.file_uuid,
            "path": asset.virtual_path,
            "unit_index": Value::Null,
            "unit_type": "photo_asset",
            "search_role": "photo_search",
            "display_role_ja": "写真検索",
            "score": relevance,
            "relevance": relevance,
            "match_reason": if filters.query_terms.is_empty() { "metadata/person filters" } else { "image vector + caption/OCR + lexical, fused; then metadata/person filters" },
            "matched_queries": matched_queries,
        }));
    }
    let insert_at = 1
        + usize::from(filters.describe().is_some())
        + usize::from(!resolved_names.is_empty())
        + usize::from(!resolved.unresolved_terms.is_empty());
    lines.insert(insert_at, format!("件数: {}", visible_assets.len()));
    lines.extend(filters.dropped_queries_note());
    result.content = lines.join("\n");
    result.source_count = Some(result.sources.len());
    result.raw = Some(json!({
        "meta": {
            "operation": "photo_search",
            "query": filters.query_payload(true),
            "result_count": visible_assets.len(),
            "assets": visible_assets,
            "resolved_people": resolved.people,
            "unresolved_people": resolved.unresolved_terms,
            "semantic_candidate_count": semantic_candidate_count,
        }
    }));
    Ok(result)
}


/// What every yt-dlp card warns: the request goes to a site the model chose,
/// and whatever it put in the URL or the search words goes with it.
const YTDLP_REQUEST_WARNING: &str =
    "外部サイトへ要求を送ります。URL や検索語に、読んだファイルの内容が入っていないか確かめてください。";

/// The target of a card that runs now: its shape again (`ytdlp_target`),
/// and a URL's host resolved and refused when it is private. A card is made
/// with `ytdlp_target` alone, in the form yt-dlp will get: resolving the host
/// then would already send the name, and whatever the model put in it, to a
/// DNS server before the click (security-review-2026-10-06.md SR-4).
pub(super) async fn checked_ytdlp_target(source: &str) -> Result<String, String> {
    let target = ytdlp_target(source)?;
    if is_http_url_like(&target) {
        validate_public_http_url(&target).await?;
    }
    Ok(target)
}

async fn yt_dlp_fetch_info(source: &str) -> Result<Value, String> {
    let source = checked_ytdlp_target(source).await?;
    let output = run_ytdlp_command(&[
        "--dump-single-json",
        "--no-playlist",
        "--no-warnings",
        "--skip-download",
        // End-of-options: everything after is treated as a positional URL/term.
        "--",
        source.as_str(),
    ])
    .await?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    parse_ytdlp_json(&output.stdout)
}

fn parse_ytdlp_json(bytes: &[u8]) -> Result<Value, String> {
    let raw = String::from_utf8_lossy(bytes);
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("yt-dlp から情報 JSON が返りませんでした".to_string());
    }
    let mut candidates = vec![trimmed.to_string()];
    candidates.extend(
        trimmed
            .lines()
            .map(str::trim)
            .filter(|line| line.starts_with('{'))
            .map(str::to_string),
    );
    for candidate in candidates.into_iter().rev() {
        if let Ok(value) = serde_json::from_str::<Value>(&candidate) {
            if value.is_object() {
                return Ok(value);
            }
        }
    }
    Err("yt-dlp の情報 JSON を解析できませんでした".to_string())
}

/// `yt_dlp_info`: a card that looks the URL up once the user clicks.
pub(super) fn yt_dlp_info_pending(
    call_id: &str,
    step: usize,
    url: &str,
) -> Result<ToolResult, String> {
    let url = url.trim();
    if url.is_empty() {
        return Err("url is required".to_string());
    }
    let url = ytdlp_target(url)?;
    let summary = format!("yt-dlp で次の URL の情報を取得します: {url}");
    let pending = pending_operation(
        "yt_dlp_info",
        json!({"url": url}),
        url.clone(),
        url.clone(),
        summary.clone(),
        YTDLP_REQUEST_WARNING,
    );
    Ok(ToolResult::pending("yt_dlp_info", call_id, step, summary, pending))
}

/// Runs an approved `yt_dlp_info` card. `context` is what the model reads.
pub(super) async fn execute_yt_dlp_info_operation(operation: &Value) -> Result<Value, String> {
    let args = operation.get("arguments").unwrap_or(&Value::Null);
    let url = field_str(args, "url")
        .map(str::trim)
        .filter(|url| !url.is_empty())
        .ok_or_else(|| "url is required".to_string())?;
    let payload = yt_dlp_fetch_info(url).await?;
    let mut lines = vec!["yt_dlp_info:".to_string()];
    if let Some(title) = payload.get("title").and_then(Value::as_str) {
        lines.push(format!("title: {title}"));
    }
    if let Some(uploader) = payload.get("uploader").and_then(Value::as_str) {
        lines.push(format!("uploader: {uploader}"));
    }
    if let Some(duration) = payload.get("duration").and_then(Value::as_f64) {
        lines.push(format!("duration: {:.0}s", duration));
    }
    if let Some(webpage_url) = payload.get("webpage_url").and_then(Value::as_str) {
        lines.push(format!("url: {webpage_url}"));
    }
    Ok(json!({
        "status": "executed",
        "action": "yt_dlp_info",
        "context": lines.join("\n"),
        "target": {"path": url},
    }))
}

fn yt_dlp_download_pending(
    tool_name: &str,
    call_id: &str,
    step: usize,
    args: &Value,
    query_only: bool,
    default_limit: usize,
    selected_parent_path: &str,
) -> Result<ToolResult, String> {
    let limit = as_usize(
        args.get("limit").or_else(|| args.get("max_results")),
        default_limit,
    )
    .clamp(1, 20);
    let search_source = field_str_any(args, &["search_source", "source"]);
    let urls = if query_only {
        Vec::new()
    } else {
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
    // One download per approval card. The rest of a list used to be dropped
    // without a word, and the model reported them as downloaded (PA-321).
    let items = if urls.is_empty() { &queries } else { &urls };
    if items.len() > 1 {
        return Err(format!(
            "{tool_name} は 1 回の呼び出しで 1 件だけ扱います。{} 件が渡されたので、1 件ずつ別の呼び出しにしてください: {}",
            items.len(),
            items.join(", ")
        ));
    }
    let (source, label, pending_url, pending_query) = if let Some(url) = urls.first() {
        // The card holds the URL in the form yt-dlp will get.
        let url = ytdlp_target(url)?;
        (url.clone(), url.clone(), url, String::new())
    } else if let Some(query) = queries.first() {
        let source = build_ytdlp_search_source(search_source, query, limit)?;
        (source, query.clone(), String::new(), query.clone())
    } else if query_only {
        return Err("query or queries is required".to_string());
    } else {
        return Err("url, urls, query, or queries is required".to_string());
    };
    // No look-up of the title before the card any more: it was a request to
    // the same site, sent without the click (security-review-2026-10-06.md
    // SR-4). The card names the URL or the search instead.
    let source = ytdlp_target(&source)?;
    let pending_search_source = if pending_url.is_empty() {
        search_source
    } else {
        None
    };
    let output_path = field_str_any(args, &["path", "output_path"]).unwrap_or("");
    let parent_path =
        field_str(args, "parent_path").unwrap_or(if selected_parent_path.trim().is_empty() {
            "/"
        } else {
            selected_parent_path
        });
    let target_format = field_str_any(args, &["target_format", "audio_format"]).unwrap_or("");
    let format_mode = field_str_any(args, &["format", "media_format"]).unwrap_or("best");
    let pending_args = json!({
        "url": pending_url,
        "query": pending_query,
        "limit": limit,
        "search_source": pending_search_source,
        "format": format_mode,
        "target_format": target_format,
        "path": output_path,
        "parent_path": parent_path,
        "overwrite": false,
        "save_to_storage": true,
        "query_only": query_only,
    });
    let summary = format!(
        "URL/検索: {}\n保存先: {}",
        source,
        if output_path.is_empty() {
            parent_path
        } else {
            output_path
        }
    );
    let pending = pending_operation(
        tool_name,
        pending_args,
        if output_path.is_empty() {
            parent_path.to_string()
        } else {
            output_path.to_string()
        },
        label.clone(),
        format!("yt-dlp ダウンロードを開始します: {source}"),
        YTDLP_REQUEST_WARNING,
    );
    let mut result = ToolResult::pending(tool_name, call_id, step, summary, pending);
    result.raw = Some(json!({
        "operation": "download_preview",
        "title": label,
        "source": source,
        "path": output_path,
        "parent_path": parent_path,
        "search_source": pending_search_source,
    }));
    Ok(result)
}

/// `yt_dlp_search`: a card that runs the search once the user clicks.
pub(super) fn yt_dlp_search_pending(
    call_id: &str,
    step: usize,
    query: &str,
    search_source: Option<&str>,
    limit: usize,
) -> Result<ToolResult, String> {
    let search = ytdlp_target(&build_ytdlp_search_source(search_source, query, limit)?)?;
    let summary = format!("yt-dlp で検索します: {search}");
    let pending = pending_operation(
        "yt_dlp_search",
        json!({
            "query": normalize_whitespace(query),
            "search_source": search_source,
            "limit": limit.clamp(1, 20),
        }),
        search.clone(),
        search,
        summary.clone(),
        YTDLP_REQUEST_WARNING,
    );
    Ok(ToolResult::pending("yt_dlp_search", call_id, step, summary, pending))
}

/// Runs an approved `yt_dlp_search` card. `context` lists the candidates
/// for the model.
pub(super) async fn execute_yt_dlp_search_operation(operation: &Value) -> Result<Value, String> {
    let args = operation.get("arguments").unwrap_or(&Value::Null);
    let query = field_str(args, "query").unwrap_or("");
    let search_source = field_str(args, "search_source");
    let limit = as_usize(args.get("limit"), 5).clamp(1, 20);
    let search =
        checked_ytdlp_target(&build_ytdlp_search_source(search_source, query, limit)?).await?;
    let playlist_end = limit.to_string();
    let output = run_ytdlp_command(&[
        "--dump-single-json",
        "--flat-playlist",
        "--playlist-end",
        &playlist_end,
        "--no-playlist",
        "--no-warnings",
        // End-of-options: the search expression is a positional argument.
        "--",
        &search,
    ])
    .await?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    let payload: Value = serde_json::from_slice(&output.stdout).map_err(|e| e.to_string())?;
    let entries = payload
        .get("entries")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut lines = vec![format!("yt_dlp_search: {search}")];
    let mut count = 0usize;
    for (index, entry) in entries.into_iter().take(limit).enumerate() {
        let title = entry
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("(title)");
        let url = entry
            .get("webpage_url")
            .and_then(Value::as_str)
            .or_else(|| entry.get("url").and_then(Value::as_str))
            .unwrap_or("");
        let mut line = format!("{}. {} - {}", index + 1, title, url);
        if let Some(uploader) = entry.get("uploader").and_then(Value::as_str) {
            line.push_str(&format!(" ({uploader})"));
        }
        lines.push(line);
        count += 1;
    }
    if count == 0 {
        lines.push("候補は見つかりませんでした。".to_string());
    }
    Ok(json!({
        "status": "executed",
        "action": "yt_dlp_search",
        "context": lines.join("\n"),
        "result_count": count,
        "target": {"path": search},
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// PA-18: the chat's person lookup (photo_search's people) sees only the
    /// people the user can see, like the Web. Before, bob's 田中花子 came
    /// back to alice by a partial name.
    #[tokio::test]
    async fn the_chat_only_names_people_the_user_can_see() {
        use crate::api::test_support::{seed_photo_asset, test_chat};
        let state = test_chat();
        seed_photo_asset(&state, 10, "mine.jpg", "image", None);
        seed_photo_asset(&state, 11, "theirs.jpg", "image", None);
        let mut theirs = (*state.metadata.get_inode(11).unwrap().unwrap()).clone();
        theirs.owner_uid = 2000;
        theirs.mode = 0o600;
        state.metadata.save_inode(Arc::new(theirs)).unwrap();
        let mine = state.photo_store.seed_face_for_tests(10, "face_mine");
        let theirs = state.photo_store.seed_face_for_tests(11, "face_theirs");
        let taro = state
            .photo_store
            .create_person("田中太郎".to_string(), Vec::new(), vec![mine])
            .unwrap();
        state
            .photo_store
            .create_person("田中花子".to_string(), Vec::new(), vec![theirs])
            .unwrap();

        let resolved = resolve_photo_people(&state, 1000, &["田".to_string()], false);
        assert_eq!(resolved.person_groups, vec![vec![taro.id]]);
        let resolved = resolve_photo_people(&state, 1000, &["田中花子".to_string()], false);
        assert!(resolved.person_groups.is_empty());
        assert_eq!(resolved.unresolved_terms, vec!["田中花子".to_string()]);
    }

    /// PA-19 / PA-20: people alone (no words) reach the SQL filter, and
    /// `people_match=all` keeps the person filter. Before, the first came
    /// back with 0 photos and the second with no person filter at all.
    #[tokio::test]
    async fn people_without_words_are_found_and_all_means_every_one() {
        use crate::api::test_support::{seed_photo_asset, test_chat};
        let state = test_chat();
        seed_photo_asset(&state, 10, "sato.jpg", "image", None);
        seed_photo_asset(&state, 11, "suzuki.jpg", "image", None);
        seed_photo_asset(&state, 12, "both.jpg", "image", None);
        seed_photo_asset(&state, 13, "nobody.jpg", "image", None);
        let sato = state.photo_store.seed_face_for_tests(10, "face_sato");
        state.photo_store.seed_face_for_tests(12, "face_sato");
        let suzuki = state.photo_store.seed_face_for_tests(11, "face_suzuki");
        state.photo_store.seed_face_for_tests(12, "face_suzuki");
        state
            .photo_store
            .create_person("佐藤".to_string(), Vec::new(), vec![sato])
            .unwrap();
        state
            .photo_store
            .create_person("鈴木".to_string(), Vec::new(), vec![suzuki])
            .unwrap();

        let found = |args: Value| {
            let state = state.clone();
            async move {
                let result = photo_search_impl(&state, 1000, &args, "call", 0).await.unwrap();
                let mut paths: Vec<String> = result
                    .sources
                    .iter()
                    .filter_map(|source| source.get("path").and_then(Value::as_str))
                    .map(str::to_string)
                    .collect();
                paths.sort();
                paths
            }
        };
        assert_eq!(found(json!({ "people": ["佐藤"] })).await, vec!["/both.jpg", "/sato.jpg"]);
        assert_eq!(
            found(json!({ "people": ["佐藤", "鈴木"], "people_match": "any" })).await,
            vec!["/both.jpg", "/sato.jpg", "/suzuki.jpg"]
        );
        assert_eq!(
            found(json!({ "people": ["佐藤", "鈴木"], "people_match": "all" })).await,
            vec!["/both.jpg"]
        );
    }

    #[test]
    fn photo_media_filters_read_the_camera_aliases() {
        let with_camera = PhotoMediaFilters::from_args(&json!({
            "query": "夕焼けの写真",
            "camera_model": "iPhone",
        }));
        assert_eq!(with_camera.cameras, vec!["iPhone"]);
    }

    #[test]
    fn photo_media_filters_support_unified_photo_search_facets() {
        let place_only = PhotoMediaFilters::from_args(&json!({
            "place": "Tokyo",
        }));
        assert!(place_only.people.is_empty());
        assert!(place_only.has_primary_photo_filter());

        let people = PhotoMediaFilters::from_args(&json!({
            "people": ["佐藤", "鈴木"],
            "people_match": "all",
            "queries": ["船の前", "ピース"],
            "query_match": "all",
            "cameras": ["nubia Z80 Ultra", "iPhone 16 Pro"],
            "camera_match": "any",
            "places": ["千葉県", "神奈川県"],
            "place_match": "any",
        }));
        assert_eq!(people.people, vec!["佐藤", "鈴木"]);
        assert!(people.people_match_all);
        assert!(people.query_match_all);
        assert!(!people.camera_match_all);
        assert!(!people.place_match_all);
        assert_eq!(people.query_terms, vec!["船の前", "ピース"]);
    }

    #[test]
    fn photo_media_filters_parse_natural_boolean_operators() {
        let filters = PhotoMediaFilters::from_args(&json!({
            "place": "千葉県or神奈川県",
            "camera": "nubia Z80 Ultra or iPhone 16 Pro",
            "person": "佐藤and鈴木",
            "query": "船の前 and ピースしている",
        }));
        assert_eq!(filters.places, vec!["千葉県", "神奈川県"]);
        assert!(!filters.place_match_all);
        assert_eq!(filters.cameras, vec!["nubia Z80 Ultra", "iPhone 16 Pro"]);
        assert!(!filters.camera_match_all);
        assert_eq!(filters.people, vec!["佐藤", "鈴木"]);
        assert!(filters.people_match_all);
        assert_eq!(filters.query_terms, vec!["船の前", "ピースしている"]);
        assert!(filters.query_match_all);
    }

    /// security-review-2026-10-06.md SR-86: one photo_search runs at most
    /// `MAX_RAG_QUERIES` searches (as search_rag does), and the result says
    /// how many were left out.
    #[test]
    fn a_photo_search_runs_a_bounded_number_of_queries() {
        let many = (0..50).map(|index| format!("query {index}")).collect::<Vec<_>>();
        let filters = PhotoMediaFilters::from_args(&json!({"queries": many}));
        assert_eq!(filters.query_terms.len(), MAX_RAG_QUERIES);
        assert_eq!(filters.query_terms[0], "query 0");
        assert_eq!(filters.dropped_queries, 50 - MAX_RAG_QUERIES);
        let result = empty_photo_search_result("call-1", 1, &filters, Vec::new(), &[], 0);
        assert!(
            result.content.contains(&format!("残りの {} 件は検索していません", 50 - MAX_RAG_QUERIES)),
            "{}",
            result.content
        );

        // Duplicates are folded before the cut, so they do not use it up.
        let repeated = PhotoMediaFilters::from_args(&json!({"queries": ["a", "a", "a", "b"]}));
        assert_eq!(repeated.query_terms, vec!["a", "b"]);
        assert_eq!(repeated.dropped_queries, 0);
        let result = empty_photo_search_result("call-1", 1, &repeated, Vec::new(), &[], 0);
        assert!(!result.content.contains("注記"), "{}", result.content);
    }

    #[test]
    fn empty_photo_search_result_does_not_emit_sources() {
        let filters = PhotoMediaFilters::from_args(&json!({
            "person": "Nobody",
        }));
        let result =
            empty_photo_search_result("call-1", 1, &filters, Vec::new(), &["Nobody".into()], 0);
        assert!(result.sources.is_empty());
        assert_eq!(result.source_count, Some(0));
        assert!(result.content.contains("件数: 0"));
    }
}

#[cfg(test)]
mod yt_dlp_list_tests {
    use super::*;

    /// PA-321: a list of URLs or queries is refused with all of them named,
    /// instead of the first being taken and the rest dropped.
    #[tokio::test]
    async fn a_list_is_refused_not_cut_to_its_first() {
        let args = json!({"urls": ["https://example.com/a", "https://example.com/b"]});
        let error = yt_dlp_download_pending("yt_dlp_download", "c1", 1, &args, false, 5, "/")
            .unwrap_err();
        assert!(error.contains("https://example.com/a") && error.contains("https://example.com/b"), "{error}");
        let args = json!({"queries": ["cats", "dogs"]});
        let error = yt_dlp_download_pending("yt_dlp_search", "c2", 1, &args, true, 5, "/")
            .unwrap_err();
        assert!(error.contains("2 件") && error.contains("dogs"), "{error}");
    }
}

#[cfg(test)]
mod yt_dlp_card_tests {
    use super::*;

    fn call(name: &str, arguments: Value) -> ToolCall {
        ToolCall {
            id: format!("call-{name}"),
            name: name.to_string(),
            arguments,
        }
    }

    /// security-review-2026-10-06.md SR-4: every yt-dlp tool, the lookups
    /// included, hands back a card and sends nothing before the click. The
    /// hosts are `.invalid`, which never resolve: a lookup (the old title
    /// fetch, or the DNS check) would have failed the call instead.
    #[tokio::test]
    async fn every_ytdlp_tool_waits_for_the_click() {
        let state = crate::api::test_support::test_chat();
        let ask = ApprovalPolicy::default();
        for (name, arguments) in [
            ("yt_dlp_info", json!({"url": "https://leak-secret-words.invalid/watch"})),
            (
                "yt_dlp_search",
                json!({"query": "", "search_source": "https://leak-secret-words.invalid/search"}),
            ),
            ("yt_dlp_search", json!({"query": "secret words"})),
            ("yt_dlp_download", json!({"url": "https://leak-secret-words.invalid/v"})),
            ("yt_dlp_download_search", json!({"query": "secret words"})),
        ] {
            let result = tokio::time::timeout(
                std::time::Duration::from_secs(2),
                dispatch_tool(&state, 1000, &call(name, arguments.clone()), 1, "/", &TurnModels::for_test(&state), None, language::Language::Ja),
            )
            .await
            .expect("no request is waited on")
            .unwrap_or_else(|error| panic!("{name} {arguments}: {error}"));
            let pending = result.pending_operation.clone().expect("a card");
            assert_eq!(pending["kind"], name, "{arguments}");
            let warning = pending["preview"]["warning"].as_str().unwrap_or("");
            assert!(warning.contains("外部サイト"), "{name}: {warning}");
            // Ask mode leaves the card for the user.
            let (_, still_pending) = settle_pending_result(&state, 1000, &ask, None, result).await;
            assert!(still_pending.is_some(), "{name}");
        }
    }

    /// The card is where the host is first resolved: running it checks the
    /// name before yt-dlp starts.
    #[tokio::test]
    async fn the_host_is_resolved_when_the_card_runs() {
        let state = crate::api::test_support::test_chat();
        let card = call("yt_dlp_info", json!({"url": "https://leak-secret-words.invalid/watch"}));
        let pending = dispatch_tool(&state, 1000, &card, 1, "/", &TurnModels::for_test(&state), None, language::Language::Ja)
            .await
            .unwrap()
            .pending_operation
            .unwrap();
        let error = execute_pending_operation(&state, 1000, &pending).await.unwrap_err();
        assert!(error.contains("解決できません"), "{error}");
    }

    /// Values that were refused before the card still are: a private
    /// address, another port, an option flag.
    #[tokio::test]
    async fn a_card_is_not_made_for_a_refused_value() {
        let state = crate::api::test_support::test_chat();
        for url in [
            "http://127.0.0.1/x",
            "http://10.0.0.5/x",
            "https://example.com:6333/x",
            "-o/tmp/x",
            // Any spelling (security-review-2026-10-06.md SR-23).
            "HTTP://127.0.0.1:6333/collections",
            "//127.0.0.1:6333/collections",
            "127.0.0.1:6333/collections",
        ] {
            for (name, arguments) in [
                ("yt_dlp_info", json!({"url": url})),
                ("yt_dlp_download", json!({"url": url})),
                ("yt_dlp_search", json!({"search_source": url})),
            ] {
                let result =
                    dispatch_tool(&state, 1000, &call(name, arguments), 1, "/", &TurnModels::for_test(&state), None, language::Language::Ja).await;
                assert!(result.is_err(), "{name} {url}");
            }
        }
    }

    /// `ai_chat_ytdlp_enabled = false` takes the tools out of the list, and
    /// neither a call nor a card made before the switch runs.
    #[tokio::test]
    async fn the_admin_can_take_the_tools_out() {
        let state = crate::api::test_support::test_chat();
        let names = |state: &ChatContext| {
            let settings = state.settings.current();
            offered_tools(&Offer::new(&settings, &state.liveness, &[]))
                .into_iter()
                .map(Tool::name)
                .filter(|name| name.starts_with("yt_dlp_"))
                .collect::<Vec<_>>()
        };
        assert_eq!(names(&state).len(), 4);
        let card = dispatch_tool(
            &state,
            1000,
            &call("yt_dlp_info", json!({"url": "https://example.com/watch"})),
            1,
            "/",
            &TurnModels::for_test(&state),
            None,
            language::Language::Ja,
        )
        .await
        .unwrap()
        .pending_operation
        .unwrap();

        let mut config = state.settings.stored();
        config.ai_chat_ytdlp_enabled = Some(false);
        state.settings.save(&config).unwrap();
        assert!(names(&state).is_empty());
        let error = dispatch_tool(
            &state,
            1000,
            &call("yt_dlp_info", json!({"url": "https://example.com/watch"})),
            1,
            "/",
            &TurnModels::for_test(&state),
            None,
            language::Language::Ja,
        )
        .await
        .unwrap_err();
        assert_eq!(error, Switch::YtDlp.off_error("yt_dlp_info"));
        let error = execute_pending_operation(&state, 1000, &card).await.unwrap_err();
        assert_eq!(error, Switch::YtDlp.off_error("yt_dlp_info"));
    }

    /// The policy (`ai_tool_policy`) takes a tool out in the three places the
    /// switch does (ai-router-2026-11-01.md B1): the list, a call by name, and
    /// the click of a card made before. The tool's own word beats its
    /// provider's, and a tool the switch has taken out stays out whatever the
    /// policy says.
    #[tokio::test]
    async fn the_policy_takes_tools_out_of_the_list_the_call_and_the_card() {
        let state = crate::api::test_support::test_chat();
        let ytdlp = |state: &ChatContext| {
            let settings = state.settings.current();
            offered_tools(&Offer::new(&settings, &state.liveness, &[]))
                .into_iter()
                .map(Tool::name)
                .filter(|name| name.starts_with("yt_dlp_") || *name == "list_files")
                .collect::<Vec<_>>()
        };
        let policy = |json: &str| {
            let mut config = state.settings.stored();
            config.ai_tool_policy = Some(serde_json::from_str(json).unwrap());
            state.settings.save(&config).unwrap();
        };
        let run = |name: &str, arguments: Value| {
            let state = &state;
            let name = name.to_string();
            async move {
                dispatch_tool(state, 1000, &call(&name, arguments), 1, "/", &TurnModels::for_test(state), None, language::Language::Ja).await
            }
        };
        let info = json!({"url": "https://example.com/watch"});
        assert_eq!(ytdlp(&state), ["list_files", "yt_dlp_search", "yt_dlp_info", "yt_dlp_download", "yt_dlp_download_search"]);
        let card = run("yt_dlp_info", info.clone()).await.unwrap().pending_operation.unwrap();

        // The provider is off: its tools go, the others stay.
        policy(r#"{"providers": {"builtin:web": false}}"#);
        assert_eq!(ytdlp(&state), ["list_files"]);
        let refused = run("yt_dlp_info", info.clone()).await.unwrap_err();
        assert_eq!((refused.kind, refused.message.as_str()), (Failure::Final, "yt_dlp_info は方針で使えません"));
        assert_eq!(execute_pending_operation(&state, 1000, &card).await.unwrap_err(), refused, "a card made before does not run after");

        // The tool's own word beats the provider's: one of the web's tools
        // comes back, and the others stay out.
        policy(r#"{"providers": {"builtin:web": false}, "tools": {"yt_dlp_info": true}}"#);
        assert_eq!(ytdlp(&state), ["list_files", "yt_dlp_info"]);
        assert!(run("yt_dlp_info", info.clone()).await.unwrap().pending_operation.is_some());
        assert_eq!(run("yt_dlp_download", info.clone()).await.unwrap_err().kind, Failure::Final);

        // A tool off on a provider that is on, and a read tool by its name.
        policy(r#"{"tools": {"list_files": false}}"#);
        assert_eq!(ytdlp(&state), ["yt_dlp_search", "yt_dlp_info", "yt_dlp_download", "yt_dlp_download_search"]);
        let refused = run("list_files", json!({"target": "/"})).await.unwrap_err();
        assert_eq!((refused.kind, refused.message.as_str()), (Failure::Final, "list_files は方針で使えません"));

        // The switch comes first: the policy cannot offer what it has taken out.
        policy(r#"{"tools": {"yt_dlp_info": true}}"#);
        let mut config = state.settings.stored();
        config.ai_chat_ytdlp_enabled = Some(false);
        state.settings.save(&config).unwrap();
        assert_eq!(ytdlp(&state), ["list_files"]);
        let error = run("yt_dlp_info", info).await.unwrap_err();
        assert_eq!(error, Switch::YtDlp.off_error("yt_dlp_info"));
    }
}
