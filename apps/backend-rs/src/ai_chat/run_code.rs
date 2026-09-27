//! The `run_code` tool: model-written Python in a throwaway container
//! (chat-code-execution-2026-09-24.md).
//!
//! The isolation itself is `common::code_sandbox`. What lives here is the
//! part that has to know about this system: which files the user is allowed
//! to hand in, where the pictures that come back are kept, and the fact that
//! nothing the container produced may reach storage without the user saying
//! so.

use super::*;
use crate::common::code_sandbox::{
    preflight, run_python, safe_file_name, save_to_storage_enabled, SandboxInput, SandboxLimits,
    SandboxRun,
};

/// Reading a file for the sandbox is a read like any other: it goes through
/// the same resolution and the same ACL check as `read_file`, and the
/// container gets a copy rather than a path.
async fn collect_inputs(
    state: &Arc<ApiState>,
    uid: u32,
    targets: &[String],
    limits: &SandboxLimits,
) -> Result<(Vec<SandboxInput>, Vec<String>), String> {
    let mut inputs = Vec::new();
    let mut notes = Vec::new();
    let mut total: u64 = 0;

    for target in targets {
        let target = target.trim();
        if target.is_empty() {
            continue;
        }
        let inode = resolve_input_inode(state, uid, target).await?;
        if inode.kind == FileKind::Directory {
            return Err(format!("{target} はディレクトリです。ファイルを指定してください"));
        }
        let Some(uuid) = inode.file_uuid.as_deref() else {
            return Err(format!("{target} の file_uuid がありません"));
        };
        let path = state
            .storage
            .get_read_path(uuid)
            .or_else(|| state.metadata.get_local_path(inode.id))
            .ok_or_else(|| format!("{target} の実体が見つかりません"))?;
        // The budget is checked before the read, and the read cannot exceed
        // it: `input_files` may name any visible file, videos included.
        let over_budget = || {
            format!(
                "input_files の合計が上限 ({} bytes) を超えました",
                limits.max_input_bytes
            )
        };
        let remaining = limits.max_input_bytes.saturating_sub(total);
        if inode.size > remaining {
            return Err(over_budget());
        }
        let bytes = read_capped(&path, remaining)
            .await
            .map_err(|error| format!("{target} を読めません: {error}"))?;
        total = total.saturating_add(bytes.len() as u64);
        // The note below is what the model opens, so it has to say the name
        // that is actually there. Two things can move it: the runner's own
        // sanitising, and a collision with a file of the same name from
        // another directory, which would otherwise land on top of the first.
        let name = safe_file_name(&inode.name)
            .ok_or_else(|| format!("{} はサンドボックスに渡せない名前です", inode.name))?;
        let name = unique_name(&name, &inputs);
        notes.push(format!("{} ({} bytes)", name, bytes.len()));
        inputs.push(SandboxInput { name, bytes });
    }

    Ok((inputs, notes))
}

/// `name`, or `name-2` / `name-3` ... if the run already has one.
fn unique_name(name: &str, taken: &[SandboxInput]) -> String {
    if !taken.iter().any(|input| input.name == name) {
        return name.to_string();
    }
    let path = FsPath::new(name);
    let stem = path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or(name);
    let ext = path.extension().and_then(|ext| ext.to_str());
    for index in 2..100 {
        let candidate = match ext {
            Some(ext) => format!("{stem}-{index}.{ext}"),
            None => format!("{stem}-{index}"),
        };
        if !taken.iter().any(|input| input.name == candidate) {
            return candidate;
        }
    }
    format!("{stem}-{}", Uuid::new_v4().simple())
}

/// `path`, `uuid:<id>` or a bare uuid, the way every other file-taking tool
/// accepts them.
pub(super) async fn resolve_input_inode(
    state: &Arc<ApiState>,
    uid: u32,
    target: &str,
) -> Result<Arc<Inode>, String> {
    if let Some(uuid) = target.strip_prefix("uuid:") {
        return inode_by_uuid(state, uid, uuid.trim()).await;
    }
    if !target.starts_with('/') {
        if let Ok(inode) = inode_by_uuid(state, uid, target).await {
            return Ok(inode);
        }
    }
    resolve_inode_by_path(state, target, uid).await
}

async fn inode_by_uuid(state: &Arc<ApiState>, uid: u32, uuid: &str) -> Result<Arc<Inode>, String> {
    match state.metadata.get_inode_by_uuid(uuid) {
        Ok(Some(inode)) => {
            if !check_visible(state, &inode, uid) {
                return Err("Read access denied".to_string());
            }
            Ok(inode)
        }
        Ok(None) => Err(format!("{uuid} が見つかりません")),
        Err(error) => Err(error.to_string()),
    }
}

/// What the model reads back. The exit status comes first because that is
/// what decides whether it should try again.
fn model_report(run: &SandboxRun, input_notes: &[String], figures_shown: bool) -> String {
    let mut lines = Vec::new();
    if run.timed_out {
        lines.push("結果: 時間切れで打ち切りました。処理を軽くするか、対象を絞ってください。".to_string());
    } else if run.succeeded() {
        lines.push(format!("結果: 正常終了 ({} ms)", run.duration_ms));
    } else {
        lines.push(format!(
            "結果: 異常終了 (exit={}) — 下の stderr を読んで直してください",
            run.exit_code
                .map(|code| code.to_string())
                .unwrap_or_else(|| "不明".to_string())
        ));
    }
    if !input_notes.is_empty() {
        lines.push(format!("渡したファイル: {}", input_notes.join(", ")));
    }
    if !run.stdout.trim().is_empty() {
        lines.push(format!("stdout:\n{}", run.stdout.trim_end()));
    }
    if !run.stderr.trim().is_empty() {
        lines.push(format!("stderr:\n{}", run.stderr.trim_end()));
    }
    if run.stdout.trim().is_empty() && run.stderr.trim().is_empty() && run.succeeded() {
        lines.push("stdout は空でした。数値を答えに使うなら print してください。".to_string());
    }
    if !run.outputs.is_empty() {
        let names = run
            .outputs
            .iter()
            .map(|output| output.name.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        // Only claim the user can see them when they were actually filed.
        // Telling the model a picture is on screen when it is not makes it
        // answer "as you can see in the chart above" about nothing.
        let shown = if figures_shown {
            " (画像はそのままユーザーの画面に出ています)"
        } else {
            ""
        };
        lines.push(format!("作業ディレクトリに残ったファイル: {names}{shown}"));
    }
    if run.dropped_outputs > 0 {
        lines.push(format!(
            "注記: 上限を超えたため {} 件の出力を捨てました",
            run.dropped_outputs
        ));
    }
    lines.join("\n")
}

/// Park what the run produced in the conversation's attachment store.
///
/// The bytes cannot ride in the trace: a JSON column over `MAX_JSON_CHARS`
/// is dropped whole on the way into SQLite, so one chart would take the
/// turn's whole trace with it. Filing them as attachments also gives the
/// save path (below) somewhere to copy from without holding megabytes in
/// the pending-operation store.
async fn store_outputs(
    state: &Arc<ApiState>,
    turn: Option<&TurnRecord>,
    run: &SandboxRun,
) -> Vec<Value> {
    let Some(turn) = turn else {
        return Vec::new();
    };
    let mut stored = Vec::new();
    for output in &run.outputs {
        let kind = if output.is_inline_image() {
            "image"
        } else if output.mime.starts_with("text/") || output.mime == "application/json" {
            "text"
        } else {
            "document"
        };
        let attachment_id = match state.ai_chat_store.append_attachment(
            &turn.assistant_message_id,
            kind,
            &output.name,
            &output.mime,
            output.bytes.len() as i64,
        ) {
            Ok(id) => id,
            Err(error) => {
                tracing::warn!(%error, "run_code: recording an output failed");
                continue;
            }
        };
        if !write_attachment_bytes(state, &turn.session_id, &attachment_id, &output.bytes).await {
            tracing::warn!(attachment_id, "run_code: output bytes went nowhere");
            continue;
        }
        stored.push(json!({
            "id": attachment_id,
            "name": output.name,
            "mime": output.mime,
            "size": output.bytes.len(),
            "kind": kind,
        }));
    }
    stored
}

/// The confirmation card for writing results into the user's storage.
///
/// Nothing is written here. The bytes are already in the attachment store,
/// so the operation carries ids, and the copy happens in
/// `execute_code_sandbox_save` once the user (or their standing permission)
/// says yes -- the same road every other file-changing tool takes.
async fn build_save_operation(
    state: &Arc<ApiState>,
    uid: u32,
    args: &Value,
    selected_parent_path: &str,
    stored: &[Value],
) -> Result<Value, String> {
    if stored.is_empty() {
        return Err(
            "保存できる成果物がありません。作業ディレクトリに新しいファイルを書いてください (例: plt.savefig('chart.png'))。渡した入力ファイルと同じ名前のものは成果物として扱わないので、変更したものを返すときは別名で保存してください"
                .to_string(),
        );
    }
    let requested = field_str_any(args, &["output_parent_path", "parent_path", "output_path"])
        .unwrap_or("")
        .trim()
        .to_string();
    let parent_path = if requested.is_empty() {
        if selected_parent_path.trim().is_empty() {
            "/".to_string()
        } else {
            selected_parent_path.to_string()
        }
    } else {
        requested
    };

    let parent = resolve_inode_by_path(state, &parent_path, uid).await?;
    if parent.kind != FileKind::Directory {
        return Err(format!("{parent_path} はディレクトリではありません"));
    }
    if !check_writable(state, &parent, uid) {
        return Err("Write access denied".to_string());
    }
    for file in stored {
        let name = file.get("name").and_then(Value::as_str).unwrap_or("");
        if matches!(state.metadata.lookup(parent.id, name), Ok(Some(_))) {
            return Err(format!(
                "保存先に同名ファイルが既にあります: {}/{name}。コード側で別の名前にしてください",
                parent_path.trim_end_matches('/')
            ));
        }
    }

    let names = stored
        .iter()
        .filter_map(|file| file.get("name").and_then(Value::as_str))
        .collect::<Vec<_>>()
        .join(", ");
    let summary = format!("{parent_path} に {} 件保存します: {names}", stored.len());
    let mut pending = pending_operation(
        "code_sandbox_save",
        json!({
            "parent_path": parent_path,
            "files": stored,
        }),
        parent_path.clone(),
        names,
        summary,
        "コード実行の成果物をストレージへ書き込みます。",
    );
    set_pending_expected_absent(&mut pending, true);
    Ok(pending)
}

/// The approved half of `code_sandbox_save`.
///
/// Ownership is re-checked here rather than trusted from the operation:
/// `get_attachment` only returns a row whose conversation belongs to this
/// uid, so an operation replayed with someone else's ids finds nothing.
pub(super) async fn execute_code_sandbox_save(
    state: &Arc<ApiState>,
    uid: u32,
    operation: &Value,
) -> Result<Value, String> {
    if !save_to_storage_enabled() {
        return Err("成果物のストレージ保存は無効です".to_string());
    }
    let args = operation
        .get("arguments")
        .ok_or_else(|| "arguments is required".to_string())?;
    let parent_path = field_str(args, "parent_path").unwrap_or("/").to_string();
    let files = args
        .get("files")
        .and_then(Value::as_array)
        .ok_or_else(|| "files is required".to_string())?;

    let parent = resolve_inode_by_path(state, &parent_path, uid).await?;
    if parent.kind != FileKind::Directory {
        return Err(format!("{parent_path} はディレクトリではありません"));
    }
    if !check_writable(state, &parent, uid) {
        return Err("Write access denied".to_string());
    }

    let mut uploaded = Vec::new();
    for file in files {
        let attachment_id = field_str(file, "id").unwrap_or("");
        let Some((session_id, row)) = state
            .ai_chat_store
            .get_attachment(attachment_id, uid)
            .map_err(|error| error.to_string())?
        else {
            return Err("成果物が見つかりません (会話が消えたか、期限切れです)".to_string());
        };
        let source = state
            .storage
            .ai_chat_attachment_paths(&session_id, &row.id)
            .into_iter()
            .find(|path| path.exists())
            .ok_or_else(|| "成果物の実体が見つかりません".to_string())?;
        if matches!(state.metadata.lookup(parent.id, &row.name), Ok(Some(_))) {
            return Err(format!(
                "保存先に同名ファイルが既にあります: {}/{}",
                parent_path.trim_end_matches('/'),
                row.name
            ));
        }
        let acl = inherited_acl(parent.as_ref());
        let owner_gid = if parent.acl.inherit_owner {
            parent.owner_gid
        } else {
            get_user_default_gid(uid)
        };
        let imported = state
            .metadata
            .import_file(parent.id, &row.name, &source, uid, owner_gid, 0o644, acl, None)
            .map_err(|error| error.to_string())?;
        let path_str = crate::util::get_full_path(state.metadata.as_ref(), imported.id)
            .unwrap_or_else(|_| format!("{}/{}", parent_path.trim_end_matches('/'), row.name));
        let _ = state
            .event_tx
            .send(crate::common::event::FsEvent::FileCreated {
                ino: imported.id,
                parent_ino: parent.id,
                name: row.name.clone(),
            });
        uploaded.push(json!({
            "path": path_str,
            "filename": row.name,
            "uuid": imported.file_uuid.clone().unwrap_or_default(),
            "size": imported.size,
            "is_dir": false,
        }));
    }

    let context = format!("{} に {} 件保存しました", parent_path, uploaded.len());
    Ok(json!({
        "status": "ok",
        "context": context,
        "uploaded_count": uploaded.len(),
        "uploaded": uploaded,
    }))
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn run_code_impl(
    state: &Arc<ApiState>,
    uid: u32,
    call: &ParsedToolCall,
    step: usize,
    selected_parent_path: &str,
    chat_model_id: Option<&str>,
    turn: Option<&TurnRecord>,
) -> Result<ToolResult, String> {
    if !code_sandbox_enabled(state) {
        return Err("コード実行は管理者が無効にしています".to_string());
    }

    let code = field_str_any(&call.arguments, &["code", "source", "script", "python"])
        .unwrap_or("")
        .trim()
        .to_string();
    if code.is_empty() {
        return Err("code is required".to_string());
    }

    let limits = SandboxLimits::from_env();
    preflight(&limits).await?;

    let targets = ["input_files", "inputs", "files"]
        .iter()
        .flat_map(|key| parse_string_list(call.arguments.get(*key)))
        .collect::<Vec<_>>();
    let (inputs, input_notes) = collect_inputs(state, uid, &targets, &limits).await?;

    // Asking to save where saving is switched off is not a reason to refuse
    // the calculation: the chart in the conversation is most of the value.
    // Run it, then say why the file did not land.
    let save_requested = as_bool(call.arguments.get("save_outputs")).unwrap_or(false);
    let save_blocked = (save_requested && !save_to_storage_enabled()).then_some(
        "このインスタンスでは成果物をストレージに保存できません (管理者設定)。結果は会話の中にだけ残ります",
    );

    let run = run_python(&code, &inputs, &limits).await?;
    let stored = store_outputs(state, turn, &run).await;
    let figures = stored
        .iter()
        .filter(|file| {
            file.get("kind")
                .and_then(Value::as_str)
                .map(|kind| kind == "image")
                .unwrap_or(false)
        })
        .cloned()
        .collect::<Vec<_>>();

    let mut result = ToolResult::ok(
        &call.name,
        &call.id,
        step,
        model_report(&run, &input_notes, !figures.is_empty()),
    );
    result.summary = Some(if run.timed_out {
        "時間切れ".to_string()
    } else if run.succeeded() {
        format!("正常終了 ({} ms)", run.duration_ms)
    } else {
        "異常終了".to_string()
    });
    if !run.succeeded() {
        // Not an error result: a traceback is exactly what the model needs
        // to write the next attempt, and an error result would push it into
        // the "same tool failed twice" cutoff instead.
        result.detail = Some("コードの実行に失敗しました".to_string());
    }
    result.duration_ms = Some(run.duration_ms);
    result.file_count = Some(run.outputs.len());

    // A vision model can look at its own chart and notice the axis is wrong.
    if !figures.is_empty() && chat_model_supports_images(state, chat_model_id).await {
        result.llm_images = run
            .outputs
            .iter()
            .filter(|output| output.is_inline_image())
            .map(|output| BASE64_STANDARD.encode(&output.bytes))
            .collect();
    }

    result.raw = Some(json!({
        "exit_code": run.exit_code,
        "timed_out": run.timed_out,
        "outputs": run
            .outputs
            .iter()
            .map(|output| json!({"name": output.name, "mime": output.mime, "size": output.bytes.len()}))
            .collect::<Vec<_>>(),
        "dropped_outputs": run.dropped_outputs,
    }));
    result.figures = figures;
    // The trace is a JSON column with a size cap, and a column over it is
    // dropped whole. A long generated script must not be what costs the
    // turn its trace, so the panel gets a readable prefix.
    result.code = Some(trim_text(&code, 8_000));

    // Only now, and only when asked: the run is over, the bytes are parked,
    // and writing them into the user's tree is a separate decision they
    // confirm (chat-code-execution-2026-09-24.md).
    //
    // A problem on the save side is reported *inside* the result, never
    // instead of it. Returning `Err` here threw away a run that had already
    // happened -- its stdout, its traceback, its chart -- and handed the
    // model a bare "cannot save", which it answered by running the same code
    // again. The run is the result; the save is a request about it.
    if let Some(reason) = save_blocked {
        result.content = format!("{}\n{reason}", result.content);
        result.save_to_storage = Some(false);
    } else if save_requested && run.succeeded() {
        match build_save_operation(state, uid, &call.arguments, selected_parent_path, &stored).await
        {
            Ok(pending) => {
                result.pending_operation = Some(pending);
                result.save_to_storage = Some(true);
            }
            Err(error) => {
                result.content =
                    format!("{}\nストレージへの保存はできませんでした: {error}", result.content);
                result.save_to_storage = Some(false);
            }
        }
    }

    Ok(result)
}
