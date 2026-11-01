//! The chat's generation tools: `generate_image`, and the music tools
//! `generate_music` and `generate_music_turbo` (chat-features-2026-10-22.md
//! N, R; their asks are read in `music`).
//!
//! A call that files the work in a folder (`output=file`) is a card, cut to
//! the row's limits so the card says what will be written. The click starts
//! a user's job (`services::user_jobs::generation`), the same one the API
//! starts; the chat's transfer widget follows it, the files go into the
//! folder one by one, and `present_files` shows them once they are there.
//!
//! A call that only shows the work in the conversation (`output=chat`)
//! writes nothing of the user's, so it asks nothing: it is made there and
//! then, inside the turn, which waits for the files. The conversation is
//! busy meanwhile and stopping the turn cancels the job
//! (chat-generation-blocking-and-display-2026-10-28.md).

use super::operations::chat_job;
use super::*;
use crate::services::user_jobs::JobState;
use crate::services::user_jobs::generation::{
    fit_image, name_stem, start_generation, Ask, CoverRequest, Destination, Fitted, GenerationRequest, ImageAsk,
};

/// The most bytes of one file the chat keeps for a conversation: the file is
/// read whole to be filed, so a longer piece is made into a folder instead.
const CHAT_FILE_MAX_BYTES: u64 = 256 * 1024 * 1024;

/// Where the call asks for the made files.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Output {
    /// Into a folder of the user's: a card.
    File,
    /// Kept with the conversation and shown in it, made without a card;
    /// `save_chat_files` files them in a folder afterwards.
    Chat,
}

fn output_of(args: &Value) -> Output {
    match field_str(args, "output").map(str::trim) {
        Some("chat") => Output::Chat,
        _ => Output::File,
    }
}

/// How much of the prompt the card shows.
const CARD_PROMPT_CHARS: usize = 500;

/// A number argument as the model may write it (a number or a numeral).
pub(super) fn number(args: &Value, key: &str) -> Option<u64> {
    match args.get(key)? {
        Value::Number(number) => number.as_u64(),
        Value::String(text) => text.trim().parse().ok(),
        _ => None,
    }
}

fn seed_of(args: &Value) -> Option<u32> {
    number(args, "seed").and_then(|seed| u32::try_from(seed).ok())
}

fn clipped(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

/// The image the call asks for, before it is cut to the row.
fn image_ask(args: &Value, row: &crate::common::config::AiEndpoint) -> Result<ImageAsk, ToolError> {
    let prompt = field_str(args, "prompt").ok_or_else(|| ToolError::from("prompt is required".to_string()))?.to_string();
    let side = row.image_side_limit().min(1024);
    let size = |key: &str| number(args, key).map_or(side, |value| u32::try_from(value).unwrap_or(u32::MAX));
    Ok(ImageAsk {
        prompt,
        negative: field_str_any(args, &["negative_prompt", "negative"]).map(str::to_string),
        width: size("width"),
        height: size("height"),
        count: number(args, "count").map_or(1, |value| u32::try_from(value).unwrap_or(u32::MAX)),
        seed: seed_of(args),
        steps: number(args, "steps").and_then(|steps| u32::try_from(steps).ok()),
    })
}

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

fn row_of(state: &ServerChat, tool: MediaTool) -> Result<crate::common::config::AiEndpoint, ToolError> {
    let family = super::music::family_of(tool).unwrap_or(crate::common::ai_services::Family::ImageGen);
    // The card is cut to what some row makes; the job goes to that row.
    crate::common::config::widest_row(&state.settings.current().family_rows(family)).ok_or_else(|| tool.spec().switch.off_error(tool.name()))
}

/// A generation call: made now into the conversation, or a card for a
/// folder.
pub(super) async fn generation_call(
    state: &ServerChat,
    uid: u32,
    tool: MediaTool,
    call: &ToolCall,
    step: usize,
    selected_parent_path: &str,
    turn: Option<&TurnRecord>,
) -> Result<ToolResult, ToolError> {
    match output_of(&call.arguments) {
        Output::Chat => generate_into_chat(state, uid, tool, call, step, turn).await,
        Output::File => generation_pending(state, uid, tool, call, step, selected_parent_path).await,
    }
}

/// The card of a generation call into a folder. Nothing is made here.
async fn generation_pending(
    state: &ServerChat,
    uid: u32,
    tool: MediaTool,
    call: &ToolCall,
    step: usize,
    selected_parent_path: &str,
) -> Result<ToolResult, ToolError> {
    let row = row_of(state, tool)?;
    let parent_path = output_folder(state, uid, &call.arguments, selected_parent_path).await?.1;
    let place = format!("保存先={parent_path}");
    let title = field_str(&call.arguments, "title").map(str::to_string);
    let (args, summary, first_name, shown) = match tool {
        MediaTool::CoverMusic => {
            let music = super::music::music_call(state, uid, tool, &call.arguments).await?;
            let cover = super::music::cover_source(state, uid, &call.arguments, false).await?;
            let stem = name_stem(title.as_deref().unwrap_or(&music.ask.tags), "cover");
            let range = match (cover.start, cover.end) {
                (None, None) => String::new(),
                (start, end) => format!(" ({}〜{} 秒)", start.unwrap_or(0.0).round(), end.map_or("最後".to_string(), |end| end.round().to_string())),
            };
            let summary = format!("カバーを作ります (YuE2-Turbo): {}{range} / {place}\n元の曲の権利はユーザーが確かめてください。音は YuE2-Turbo の機械に送られ、そこにしばらく残ります。", cover.path);
            let mut args = call.arguments.clone();
            if let Some(fields) = args.as_object_mut() {
                fields.insert("source".to_string(), json!(cover.path));
                fields.insert("source_uuid".to_string(), json!(cover.source.file_uuid));
                fields.insert("parent_path".to_string(), json!(parent_path));
                fields.insert("title".to_string(), json!(title));
            }
            (args, summary, format!("{stem}.flac"), music.ask.tags)
        }
        MediaTool::GenerateMusic | MediaTool::GenerateMusicTurbo => {
            let music = super::music::music_call(state, uid, tool, &call.arguments).await?;
            let ask = &music.ask;
            let stem = name_stem(title.as_deref().unwrap_or(&ask.tags), "music");
            let engine = if tool == MediaTool::GenerateMusicTurbo { "YuE2-Turbo" } else { "YuE2 単体" };
            let what = if ask.only_score { "楽譜だけを作ります" } else { "音楽を生成します" };
            let mut summary = format!("{what} ({engine}{}) / {place}", if ask.score.is_some() { "・楽譜に従う" } else { "" });
            if let Some(edit) = &music.edit {
                summary.push_str(&format!("\n元との違い: {edit}"));
            }
            let mut args = call.arguments.clone();
            if let Some(fields) = args.as_object_mut() {
                fields.insert("parent_path".to_string(), json!(parent_path));
                fields.insert("title".to_string(), json!(title));
            }
            let first = if ask.only_score { format!("{stem}.abc") } else { format!("{stem}.flac") };
            (args, summary, first, ask.tags.clone())
        }
        _ => {
            let ask = image_ask(&call.arguments, &row)?;
            let fit = fit_image(&ask, &row);
            let stem = name_stem(title.as_deref().unwrap_or(&ask.prompt), "image");
            let changed = (fit.width, fit.height, fit.count) != (ask.width, ask.height, ask.count);
            let summary = format!(
                "画像を生成します: {} 枚 {}x{}{} / {place}",
                fit.count,
                fit.width,
                fit.height,
                if changed { format!(" (行の上限に合わせて {}x{}・{} 枚から変更)", ask.width, ask.height, ask.count) } else { String::new() },
            );
            let args = json!({
                "prompt": fit.prompt, "negative_prompt": fit.negative, "width": fit.width, "height": fit.height,
                "count": fit.count, "seed": fit.seed, "steps": fit.steps, "title": title, "parent_path": parent_path,
            });
            (args, summary, format!("{stem}.png"), fit.prompt)
        }
    };
    let mut pending = pending_operation(
        tool.name(),
        args,
        parent_path,
        first_name,
        summary.clone(),
        "生成は確認待ち操作です。入力した文は、設定した生成サーバーに送られます。GPU を使い、数分かかることがあります。",
    );
    if let Some(preview) = pending.get_mut("preview").and_then(Value::as_object_mut) {
        preview.insert("arguments".to_string(), Value::String(clipped(&shown, CARD_PROMPT_CHARS)));
    }
    Ok(ToolResult::pending(&call.name, &call.id, step, summary, pending))
}

/// How often the call looks at its job.
const JOB_POLL: Duration = Duration::from_millis(500);

/// Cancels the job when its wait goes away, however it ends (a job that is
/// over is left as it is): the turn's own `select!` drops a call the user
/// stopped, which may come before the wait sees the stop.
struct CancelUnlessOver<'a> {
    state: &'a ServerChat,
    id: &'a str,
}

impl Drop for CancelUnlessOver<'_> {
    fn drop(&mut self) {
        self.state.app.user_jobs.cancel(self.id);
    }
}

/// The job as it is once it is over. The user stopping the turn cancels the
/// job (the engine is told, and stops its work on the device); a job that
/// failed or was cancelled is the call's error.
pub(super) async fn wait_for_job(state: &ServerChat, uid: u32, id: &str) -> Result<crate::services::user_jobs::UserJob, ToolError> {
    let _cancel = CancelUnlessOver { state, id };
    let stopped = super::turn_stop::until_turn_stopped();
    tokio::pin!(stopped);
    loop {
        let job = state.app.user_jobs.get(id, uid, false).ok_or_else(|| ToolError::from("the job is gone".to_string()))?;
        match job.state {
            JobState::Completed => return Ok(job),
            JobState::Failed => return Err(format!("生成に失敗しました: {}", job.error.unwrap_or_default()).into()),
            JobState::Cancelled => return Err("生成は取り消されました".to_string().into()),
            JobState::Pending | JobState::Running => {}
        }
        tokio::select! {
            _ = tokio::time::sleep(JOB_POLL) => {}
            _ = &mut stopped => return Err("生成は取り消されました".to_string().into()),
        }
    }
}

/// What was made, as the model is told it, and the note when it was cut to
/// the row.
fn made(fitted: Fitted) -> (String, Option<String>) {
    match fitted {
        Fitted::Image { width, height, count, changed } => (
            format!("画像 {count} 枚 ({width}x{height})"),
            changed.then(|| "行の上限に合わせて大きさと枚数を変えています。".to_string()),
        ),
        Fitted::Music { seconds: Some(seconds), changed } => (
            format!("音楽 {seconds} 秒"),
            changed.then(|| "行の上限に合わせて長さを変えています。".to_string()),
        ),
        Fitted::Music { seconds: None, changed } => (
            "音楽 (長さは歌詞の量で決まります)".to_string(),
            changed.then(|| "このエンジンは長さを指定できないので、指定した長さは使っていません。".to_string()),
        ),
    }
}

/// The type of a generated file, from the name the engine's kind gave it.
fn mime_of(name: &str) -> String {
    match name.rsplit('.').next().map(str::to_ascii_lowercase).as_deref() {
        Some("png") => "image/png".to_string(),
        Some("flac") => "audio/flac".to_string(),
        Some("wav") => "audio/wav".to_string(),
        Some("mp3") => "audio/mpeg".to_string(),
        Some("ogg") => "audio/ogg".to_string(),
        Some("abc") => "text/vnd.abc".to_string(),
        // What a conversion or a separation made: by its name, as the
        // storage serves it.
        _ => crate::common::media_types::content_type_for_name_opt(name).unwrap_or_else(|| "application/octet-stream".to_string()),
    }
}

/// The files of the finished job, filed as attachments of the turn's
/// message, and what the call's card shows of them.
pub(super) async fn keep_in_chat(state: &ServerChat, turn: &TurnRecord, job: &crate::services::user_jobs::UserJob) -> Result<Vec<Value>, ToolError> {
    let (session_id, message_id) = (turn.session_id.as_str(), turn.assistant_message_id.as_str());
    let mut kept = Vec::new();
    for index in 0..job.outputs.len() {
        let (path, name) = state.app.user_jobs.download(&job.id, index).ok_or_else(|| ToolError::from("the file is gone".to_string()))?;
        let size = tokio::fs::metadata(&path).await.map_err(|error| error.to_string())?.len();
        if size > CHAT_FILE_MAX_BYTES {
            return Err(ToolError::final_error("できたファイルが大きすぎてチャット欄に置けません。output を省いてフォルダに保存してください"));
        }
        let bytes = tokio::fs::read(&path).await.map_err(|error| error.to_string())?;
        let mime = mime_of(&name);
        let kind = if mime.starts_with("image/") { "image" } else { "document" };
        let id = state.chat_files.append(message_id, None, kind, &name, &mime, bytes.len() as i64)?;
        if !state.chat_files.write_bytes(session_id, &id, &bytes).await {
            return Err("できたファイルを会話に置けませんでした (空き容量を確かめてください)".to_string().into());
        }
        kept.push(json!({ "id": id, "name": name, "mime": mime, "size": bytes.len(), "kind": kind }));
    }
    Ok(kept)
}

/// The ask of a call, cut to `row` when the job starts, what an edit
/// changes, and a cover's recording (`pinned`: the file a card pinned).
async fn ask_of(
    state: &ServerChat,
    uid: u32,
    tool: MediaTool,
    args: &Value,
    row: &crate::common::config::AiEndpoint,
    pinned: bool,
) -> Result<(Ask, Option<String>, Option<CoverRequest>), ToolError> {
    Ok(match super::music::family_of(tool) {
        Some(_) => {
            let music = super::music::music_call(state, uid, tool, args).await?;
            let cover = if tool == MediaTool::CoverMusic { Some(super::music::cover_source(state, uid, args, pinned).await?) } else { None };
            (Ask::Music(music.ask), music.edit, cover)
        }
        None => (Ask::Image(image_ask(args, row)?), None, None),
    })
}

/// The click: the job starts, with the limits as they are now, and the call
/// ends when the files are in the folder.
pub(super) async fn execute_generation_operation(state: &ServerChat, uid: u32, tool: MediaTool, operation: &Value) -> Result<Value, ToolError> {
    let args = operation.get("arguments").unwrap_or(&Value::Null);
    let row = row_of(state, tool)?;
    let (folder, parent_path) = output_folder(state, uid, args, "/").await?;
    let (ask, edit, cover) = ask_of(state, uid, tool, args, &row, true).await?;
    let request = GenerationRequest {
        ask,
        cover,
        destination: Destination::Folder(folder.id),
        stem: field_str(args, "title").map(str::to_string),
        beside_turn: true,
    };
    let started = start_generation(&state.app, uid, request).await.map_err(|error| error.to_string())?;
    // The call ends when the files are made, as a download's does: a turn
    // that runs the card (full access) does not go on to the chat's model
    // while the engine has the device.
    let job = wait_for_job(state, uid, &started.job.id).await?;
    let (what, fitted) = made(started.fitted);
    let saved: Vec<&str> = job.outputs.iter().map(|output| output.name.as_str()).collect();
    let mut lines = vec![format!("生成が終わりました ({what})。{parent_path} に保存しました: {}。チャット欄にも出ています。", saved.join(", "))];
    lines.extend(fitted);
    if super::music::family_of(tool).is_some() {
        lines.extend(edit.map(|edit| format!("元との違い: {edit}")));
        lines.extend(super::music::music_lines(&super::music::job_scores(state, &job).await, &job));
    }
    Ok(json!({
        "status": "executed",
        "action": tool.name(),
        "context": lines.join("\n"),
        "jobs": [chat_job(&job, &parent_path)],
    }))
}

/// A call with `output=chat`: the job runs now, beside the turn's claim on
/// the device, and the files are filed under the turn's message. The result
/// carries them (`generated`) and no job: the transfer widget is for what
/// is saved or downloaded, and these are neither.
async fn generate_into_chat(state: &ServerChat, uid: u32, tool: MediaTool, call: &ToolCall, step: usize, turn: Option<&TurnRecord>) -> Result<ToolResult, ToolError> {
    let row = row_of(state, tool)?;
    let turn = turn.ok_or_else(|| ToolError::from("この呼び出しはチャット欄に出せません。output を省いてフォルダに保存してください".to_string()))?;
    let (ask, edit, cover) = ask_of(state, uid, tool, &call.arguments, &row, false).await?;
    let request = GenerationRequest {
        ask,
        cover,
        destination: Destination::Kept,
        stem: field_str(&call.arguments, "title").map(str::to_string),
        beside_turn: true,
    };
    let started = start_generation(&state.app, uid, request).await.map_err(|error| error.to_string())?;
    let job = wait_for_job(state, uid, &started.job.id).await?;
    let music = super::music::family_of(tool).is_some();
    let scores = if music { super::music::job_scores(state, &job).await } else { Vec::new() };
    let generated = keep_in_chat(state, turn, &job).await?;
    let (what, fitted) = made(started.fitted);
    let names: Vec<String> = generated.iter().map(|file| format!("{} (id={})", file["name"].as_str().unwrap_or(""), file["id"].as_str().unwrap_or(""))).collect();
    let mut lines = vec![format!(
        "生成が終わりました ({what})。チャット欄に出しました: {}。フォルダに保存するよう頼まれたら、この id で save_chat_files を使います。",
        names.join(", ")
    )];
    lines.extend(fitted.clone());
    if music {
        lines.extend(edit.map(|edit| format!("元との違い: {edit}")));
        lines.extend(super::music::music_lines(&scores, &job));
    }
    let mut result = ToolResult::ok(&call.name, &call.id, step, lines.join("\n"));
    // The card says only what the user would not see in the files.
    result.summary = fitted;
    result.payload = ToolPayload::Generated(GeneratedPayload { generated });
    Ok(result)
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai_chat::execute_pending_operation;
    use crate::ai_chat::tool_spec::Offer;
    use crate::common::ai_service_client::mock::MockEngine;
    use crate::common::config::AiEndpoint;
    use crate::services::user_jobs::fake_router::{Behavior as RouterBehavior, FakeRouter};
    use crate::services::user_jobs::JobState;

    const USER: u32 = 2000;

    /// The router the chat's jobs run on (what is asked of the engines is
    /// read from it: the rows' engines are only asked what they make).
    async fn router_of(state: &ServerChat) -> FakeRouter {
        let router = FakeRouter::start().await;
        router.attach(&state.app.settings);
        router
    }

    fn call(name: &str, arguments: Value) -> ToolCall {
        ToolCall { id: format!("call-{name}"), name: name.to_string(), arguments }
    }

    /// A chat whose folder `/art` is `USER`'s.
    fn chat_with_folder() -> (ServerChat, u64, std::path::PathBuf) {
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let folder = state.app.files.mkdir(&crate::fsops::OpCtx::user(0, crate::fsops::Source::Web), ROOT_INODE, "art", None).unwrap();
        state.app.metadata.update_inode(folder.id, &crate::common::metadata::InodeUpdate { owner_uid: Some(USER), ..Default::default() }).unwrap();
        (state, folder.id, pool)
    }

    fn rows(state: &ServerChat, rows: Vec<AiEndpoint>) {
        let mut layer = state.app.settings.stored();
        layer.ai_endpoints = Some(rows);
        state.app.settings.save(&layer).unwrap();
    }

    fn row(service: &str, engine: &MockEngine) -> AiEndpoint {
        AiEndpoint {
            max_images: Some(2),
            max_image_side: Some(128),
            max_duration: Some(30),
            ..AiEndpoint::new(service, &engine.url, &format!("test-{}", uuid::Uuid::new_v4().simple()))
        }
    }

    async fn dispatch(state: &ServerChat, uid: u32, name: &str, args: Value) -> Result<ToolResult, ToolError> {
        dispatch_tool(state, uid, &call(name, args), 1, "/", &TurnModels::for_test(state), None, language::Language::Ja).await
    }

    async fn finished(state: &ServerChat, result: &Value) -> crate::services::user_jobs::UserJob {
        let id = result["jobs"][0]["job_id"].as_str().expect("a job").to_string();
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        loop {
            let job = state.app.user_jobs.get(&id, USER, false).expect("the job");
            if job.state.is_over() {
                return job;
            }
            assert!(std::time::Instant::now() < deadline, "the job never ended: {job:?}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// No row, no tool: it is not offered, and a call is refused. With a
    /// row it is offered, said with the row's limits, and a call is a card
    /// cut to them; the click makes the files, the engine told only what
    /// the row allows; a card does not outlive the row.
    #[tokio::test]
    async fn an_image_comes_from_the_row_through_a_card_into_the_folder() {
        let (state, folder, pool) = chat_with_folder();
        let engine = MockEngine::start().await;
        let router = router_of(&state).await;
        let offer = |state: &ServerChat| {
            let settings = state.settings.current();
            let offered = Offer::new(&settings, &state.liveness, &[]);
            (HostSwitch::ImageGeneration.on(&offered), (MediaTool::GenerateImage.spec().definition)(&offered))
        };
        assert!(!offer(&state).0, "no row, no tool");
        let refused = dispatch(&state, USER, "generate_image", json!({"prompt": "a lighthouse"})).await.unwrap_err();
        assert_eq!(refused, HostSwitch::ImageGeneration.off_error("generate_image"));

        rows(&state, vec![row("image-gen", &engine)]);
        let (on, definition) = offer(&state);
        assert!(on);
        assert!(definition.description.contains("長辺 128 px") && definition.description.contains("2 枚"), "{}", definition.description);

        let args = json!({"prompt": "a lighthouse at dawn", "width": 512, "height": 256, "count": 5, "parent_path": "/art"});
        let card = dispatch(&state, USER, "generate_image", args).await.unwrap().pending_operation.expect("a card");
        assert_eq!(card["kind"], "generate_image");
        let said = &card["arguments"];
        assert_eq!((said["width"].as_u64(), said["height"].as_u64(), said["count"].as_u64()), (Some(128), Some(64), Some(2)), "the card says what will be made");
        assert!(card["preview"]["summary"].as_str().unwrap().contains("行の上限"), "{card}");
        assert!(router.last("images").is_none(), "nothing is made by the call");

        let started = execute_pending_operation(&state, USER, &card).await.unwrap();
        assert_eq!(started["action"], "generate_image");
        let id = started["jobs"][0]["job_id"].as_str().unwrap();
        assert!(state.app.user_jobs.get(id, USER, false).unwrap().state.is_over(), "the call ends when the files are made, not when the job starts");
        assert!(started["context"].as_str().unwrap().contains("a-lighthouse-at-dawn-1.png"), "{started}");
        let job = finished(&state, &started).await;
        assert_eq!(job.state, JobState::Completed, "{:?}", job.error);
        let names: Vec<&str> = job.outputs.iter().map(|output| output.name.as_str()).collect();
        assert_eq!(names, ["a-lighthouse-at-dawn-1.png", "a-lighthouse-at-dawn-2.png"]);
        for name in names {
            let ino = state.app.metadata.lookup(folder, name).unwrap().expect("the file is in the folder");
            let inode = state.app.metadata.get_inode(ino).unwrap().unwrap();
            assert!(inode.size > 0 && inode.owner_uid == USER);
        }
        let asked = router.calls("images").remove(0);
        // The call ends when the files are made, inside the turn that waits for it: the chat's class.
        assert_eq!((asked.body["size"].as_str(), asked.body["n"].as_u64(), asked.class.as_deref()), (Some("128x64"), Some(2), Some("interactive")));
        assert_eq!(router.files(), 0, "the pictures the router kept are taken out");

        // The same words again do not land among the first ones.
        let again = dispatch(&state, USER, "generate_image", json!({"prompt": "a lighthouse at dawn", "count": 2, "parent_path": "/art"}))
            .await
            .unwrap()
            .pending_operation
            .unwrap();
        let second = execute_pending_operation(&state, USER, &again).await.unwrap();
        assert!(second["context"].as_str().unwrap().contains("a-lighthouse-at-dawn (2)-1.png"), "{second}");
        assert_eq!(finished(&state, &second).await.state, JobState::Completed);

        // Another user's folder is not a place for a card, and a card does
        // not outlive the row.
        let denied = dispatch(&state, 3000, "generate_image", json!({"prompt": "x", "parent_path": "/art"})).await.unwrap_err();
        assert_eq!(denied.message, "path not found: /art", "a folder the user cannot see is not there for them");
        rows(&state, Vec::new());
        let gone = execute_pending_operation(&state, USER, &card).await.unwrap_err();
        assert_eq!(gone, HostSwitch::ImageGeneration.off_error("generate_image"));
        let _ = std::fs::remove_dir_all(pool);
    }

    /// A row whose engine the liveness round found down is as no row: the
    /// tool is not offered, and a card made while it answered does not run
    /// (ai-feature-availability-2026-10-27.md).
    #[tokio::test]
    async fn an_engine_found_down_takes_the_tool_away() {
        use crate::services::liveness::Reach;
        let (state, _, pool) = chat_with_folder();
        let engine = MockEngine::start().await;
        let router = router_of(&state).await;
        let offered = |state: &ServerChat| {
            let settings = state.settings.current();
            HostSwitch::MusicGeneration.on(&Offer::new(&settings, &state.liveness, &[]))
        };
        rows(&state, vec![row("music-gen", &engine)]);
        assert!(offered(&state), "not asked yet counts as up");
        let card = dispatch(&state, USER, "generate_music", json!({"tags": "piano", "parent_path": "/art"})).await.unwrap().pending_operation.expect("a card");

        state.liveness.found("music-gen", &engine.url, Reach::Down);
        assert!(!offered(&state));
        let refused = dispatch(&state, USER, "generate_music", json!({"tags": "piano", "parent_path": "/art"})).await.unwrap_err();
        assert_eq!(refused, HostSwitch::MusicGeneration.off_error("generate_music"));
        let stale = execute_pending_operation(&state, USER, &card).await.unwrap_err();
        assert_eq!(stale, HostSwitch::MusicGeneration.off_error("generate_music"));
        assert!(router.last("jobs").is_none(), "the router was asked nothing");

        state.liveness.found("music-gen", &engine.url, Reach::Up);
        assert!(offered(&state));
        let _ = std::fs::remove_dir_all(pool);
    }

    /// The user stopping the turn ends the call and cancels the job: the
    /// router's call is cut, which stops the engine's work there.
    #[tokio::test]
    async fn stopping_the_turn_cancels_the_generation() {
        let (state, _folder, pool) = chat_with_folder();
        let engine = MockEngine::start().await;
        let router = router_of(&state).await;
        router.set(RouterBehavior { image_delay_ms: 600_000, ..Default::default() });
        rows(&state, vec![row("image-gen", &engine)]);
        let card = dispatch(&state, USER, "generate_image", json!({"prompt": "a lighthouse", "parent_path": "/art"}))
            .await
            .unwrap()
            .pending_operation
            .unwrap();
        let stop = tokio_util::sync::CancellationToken::new();
        let call = {
            let (state, stop) = (state.clone(), stop.clone());
            tokio::spawn(async move {
                crate::ai_chat::turn_stop::run_turn_bound(stop, None, async move { execute_pending_operation(&state, USER, &card).await }).await
            })
        };
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        while router.calls("images").is_empty() {
            assert!(std::time::Instant::now() < deadline, "the router never got the call");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(!call.is_finished(), "the call waits while the engine works");
        stop.cancel();
        let error = call.await.unwrap().unwrap_err();
        assert!(error.message.contains("取り消"), "{}", error.message);
        while router.images_cut() == 0 {
            assert!(std::time::Instant::now() < deadline, "the router's call was never cut");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let _ = std::fs::remove_dir_all(pool);
    }

    /// An `output=chat` call runs inside the turn, which waits for it. The
    /// loop races each call with the stop and drops the call when the stop
    /// wins (`agent_step.rs`): the job is cancelled all the same.
    #[tokio::test]
    async fn stopping_the_turn_cancels_a_generation_into_the_chat() {
        let (state, _folder, pool) = chat_with_folder();
        let engine = MockEngine::start().await;
        let router = router_of(&state).await;
        router.set(RouterBehavior { polls_to_finish: 10_000, ..Default::default() });
        rows(&state, vec![row("music-gen", &engine)]);
        let turn = turn_of(&state);
        let stop = tokio_util::sync::CancellationToken::new();
        let call = {
            let (state, stop) = (state.clone(), stop.clone());
            tokio::spawn(async move {
                crate::ai_chat::turn_stop::run_turn_bound(stop, None, async move {
                    let models = TurnModels::for_test(&state);
                    let asked = call("generate_music", json!({"tags": "piano", "lyrics": "[Verse]\nla", "output": "chat"}));
                    let made = dispatch_tool(&state, USER, &asked, 1, "/", &models, Some(&turn), language::Language::Ja);
                    // The stop first, as the loop's `select!` may take it.
                    tokio::select! {
                        biased;
                        _ = crate::ai_chat::turn_stop::until_turn_stopped() => None,
                        made = made => Some(made),
                    }
                })
                .await
            })
        };
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        while router.calls("jobs").is_empty() {
            assert!(std::time::Instant::now() < deadline, "the router never got the job");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(router.last("jobs").unwrap().class.as_deref(), Some("interactive"), "the job a turn waits for is asked in the chat's class");
        assert!(!call.is_finished(), "the turn waits while the engine works");
        stop.cancel();
        assert!(call.await.unwrap().is_none(), "the loop dropped the call");
        let jobs = state.app.user_jobs.list(USER);
        assert_eq!(jobs.len(), 1);
        assert_eq!(jobs[0].state, JobState::Cancelled, "the dropped call's job is cancelled");
        while router.deleted_jobs().is_empty() {
            assert!(std::time::Instant::now() < deadline, "the router's job was never deleted");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let _ = std::fs::remove_dir_all(pool);
    }

    /// Music is cut to what the engine makes: YuE2's length follows its
    /// lyrics and its score comes beside the song; an engine that makes a
    /// length is cut to the row's. The song is named by what the engine made
    /// it as.
    #[tokio::test]
    async fn music_is_cut_to_the_engine_and_named_by_its_kind() {
        use crate::common::ai_service_client::mock::timed_music;
        let (state, folder, pool) = chat_with_folder();
        let engine = MockEngine::start().await;
        let router = router_of(&state).await;
        rows(&state, vec![row("music-gen", &engine)]);
        let args = json!({"tags": "jazz, piano", "lyrics": "[verse]\nla la la la la", "duration": 600, "parent_path": "/art"});
        let card = dispatch(&state, USER, "generate_music", args.clone()).await.unwrap().pending_operation.expect("a card");
        let started = execute_pending_operation(&state, USER, &card).await.unwrap();
        let job = finished(&state, &started).await;
        assert_eq!(job.state, JobState::Completed, "{:?}", job.error);
        let names: Vec<&str> = job.outputs.iter().map(|output| output.name.as_str()).collect();
        assert_eq!(names, ["jazz-piano.wav", "jazz-piano.abc"], "the mock's engine makes WAVs, and YuE2 a score");
        assert!(state.app.metadata.lookup(folder, "jazz-piano.abc").unwrap().is_some());
        assert!(router.last("jobs").unwrap().body["params"]["duration"].is_null(), "YuE2 is asked no length");
        let told = started["context"].as_str().unwrap();
        assert!(told.contains("楽譜 (YuE2 の ABC の方言): 4 小節") && told.contains("```abc\nX:1"), "the model is given the score: {told}");
        assert!(!told.contains("rag-music"), "without its record");
        assert!(started["context"].as_str().unwrap().contains("長さを指定できない"), "{started}");

        // The router's engine now makes a length, up to 30 seconds.
        let mut engines = crate::services::ai_router::test_engines();
        let timed = serde_json::from_value(timed_music()).unwrap();
        engines.music.as_mut().unwrap().engines[0] = ai_router_client::engines::MusicEngine { family: crate::common::ai_services::Family::MusicGen, capabilities: timed, limit_seconds: 30 };
        state.app.liveness.set_router(crate::services::ai_router::RouterState::with_engines(engines));
        let card = dispatch(&state, USER, "generate_music", args).await.unwrap().pending_operation.expect("a card");
        let job = finished(&state, &execute_pending_operation(&state, USER, &card).await.unwrap()).await;
        assert_eq!(job.state, JobState::Completed, "{:?}", job.error);
        assert_eq!(router.last("jobs").unwrap().body["params"]["duration"], 30, "cut to the engines' longest");
        assert_eq!(router.last("jobs").unwrap().body["engine"], "music-gen", "no row is named: the family is");
        let _ = std::fs::remove_dir_all(pool);
    }

    /// Each music tool is offered while its own engine answers: one down
    /// leaves the other, both down leave none.
    #[tokio::test]
    async fn each_music_tool_follows_its_own_engine() {
        use crate::common::ai_service_client::mock_turbo::MockTurbo;
        use crate::services::liveness::Reach;
        let (state, _, pool) = chat_with_folder();
        let engine = MockEngine::start().await;
        let turbo = MockTurbo::start("a-key-of-sixteen-chars").await;
        let mut turbo_row = row("yue2-turbo", &engine);
        turbo_row.url = turbo.url.clone();
        rows(&state, vec![row("music-gen", &engine), turbo_row]);
        let offered = |state: &ServerChat| {
            let settings = state.settings.current();
            let offer = Offer::new(&settings, &state.liveness, &[]);
            (HostSwitch::MusicGeneration.on(&offer), HostSwitch::MusicTurbo.on(&offer))
        };
        assert_eq!(offered(&state), (true, true));
        state.liveness.found("yue2-turbo", &turbo.url, Reach::Down);
        assert_eq!(offered(&state), (true, false));
        state.liveness.found("music-gen", &engine.url, Reach::Down);
        assert_eq!(offered(&state), (false, false));
        state.liveness.found("yue2-turbo", &turbo.url, Reach::Up);
        assert_eq!(offered(&state), (false, true));
        let _ = std::fs::remove_dir_all(pool);
    }

    /// A song, then an edit of its score: the card says what changed, the
    /// engine is sent the new score with the words and the seed of the first,
    /// and a score alone comes back as one file.
    #[tokio::test]
    async fn a_song_is_edited_through_its_score() {
        use crate::common::ai_service_client::mock::SAMPLE_SCORE;
        let (state, folder, pool) = chat_with_folder();
        let engine = MockEngine::start().await;
        let router = router_of(&state).await;
        rows(&state, vec![row("music-gen", &engine)]);
        let first = json!({"tags": "piano pop", "lyrics": "[Verse]\nla la", "seed": 7, "parent_path": "/art"});
        let card = dispatch(&state, USER, "generate_music", first).await.unwrap().pending_operation.expect("a card");
        let job = finished(&state, &execute_pending_operation(&state, USER, &card).await.unwrap()).await;
        assert_eq!(job.state, JobState::Completed, "{:?}", job.error);
        assert!(state.app.metadata.lookup(folder, "piano-pop.abc").unwrap().is_some());

        let jazz = SAMPLE_SCORE.replace("\"G\"D4F4G8", "\"G7\"D4F4G8");
        let edit = json!({"based_on": "/art/piano-pop.abc", "score": jazz, "tags": "jazz piano", "parent_path": "/art"});
        let card = dispatch(&state, USER, "generate_music", edit).await.unwrap().pending_operation.expect("a card");
        let said = card["preview"]["summary"].as_str().unwrap_or_default().to_string();
        assert!(said.contains("歌の旋律: 同じ") && said.contains("和音: 2 小節の 1 か所") && said.contains("スタイル: piano pop → jazz piano"), "{said}");
        let done = execute_pending_operation(&state, USER, &card).await.unwrap();
        assert_eq!(finished(&state, &done).await.state, JobState::Completed);
        let sent = router.last("jobs").unwrap().body["params"].clone();
        assert_eq!((sent["seed"].as_u64(), sent["lyrics"].as_str(), sent["plan"].as_str()), (Some(7), Some("[Verse]\nla la"), Some("full")));
        assert!(sent["score"].as_str().unwrap().starts_with("X:1") && sent["score"].as_str().unwrap().contains("\"G7\""));
        assert!(done["context"].as_str().unwrap().contains("元との違い"), "{done}");

        let broken = json!({"based_on": "/art/piano-pop.abc", "score": "X:1\nT:\n", "parent_path": "/art"});
        let refused = dispatch(&state, USER, "generate_music", broken).await.unwrap_err();
        assert!(refused.message.contains("方言として読めません"), "{}", refused.message);

        let only = json!({"tags": "piano", "lyrics": "[Verse]\nla", "only_score": true, "title": "plan", "parent_path": "/art"});
        let card = dispatch(&state, USER, "generate_music", only).await.unwrap().pending_operation.expect("a card");
        let job = finished(&state, &execute_pending_operation(&state, USER, &card).await.unwrap()).await;
        assert_eq!(job.outputs.iter().map(|output| output.name.as_str()).collect::<Vec<_>>(), ["plan.abc"]);
        let _ = std::fs::remove_dir_all(pool);
    }

    /// The Turbo tool makes a song and its score on YuE2-Turbo.
    #[tokio::test]
    async fn the_turbo_tool_makes_a_song_on_turbo() {
        let (state, folder, pool) = chat_with_folder();
        let router = router_of(&state).await;
        let row = AiEndpoint {
            api_key: Some("a-key-of-sixteen-chars".to_string()),
            ..AiEndpoint::new("yue2-turbo", "http://127.0.0.1:9", &format!("test-{}", uuid::Uuid::new_v4().simple()))
        };
        rows(&state, vec![row]);
        let args = json!({"tags": "city pop", "lyrics": "[Verse]\nla", "parent_path": "/art"});
        let card = dispatch(&state, USER, "generate_music_turbo", args).await.unwrap().pending_operation.expect("a card");
        assert!(card["preview"]["summary"].as_str().unwrap_or_default().contains("YuE2-Turbo"), "{card}");
        let job = finished(&state, &execute_pending_operation(&state, USER, &card).await.unwrap()).await;
        if crate::common::converter::installed("ffmpeg") {
            assert_eq!(job.state, JobState::Completed, "{:?}", job.error);
            assert!(state.app.metadata.lookup(folder, "city-pop.wav").unwrap().is_some(), "named by the container the router's engine made");
            assert!(state.app.metadata.lookup(folder, "city-pop.abc").unwrap().is_some());
        }
        assert_eq!(router.calls("jobs").len(), 1);
        let _ = std::fs::remove_dir_all(pool);
    }

    /// A cover of the user's recording: the card pins it and says its part;
    /// the click sends Turbo a FLAC made of it (never the file) with the new
    /// words, and the melody's score comes back beside the song. Without
    /// lyrics there is no card.
    #[tokio::test]
    async fn a_recording_is_covered_on_turbo() {
        use crate::common::ai_service_client::mock::wav_bytes;
        if !crate::common::converter::installed("ffmpeg") {
            crate::common::converter::skipped("no ffmpeg");
            return;
        }
        let (state, folder, pool) = chat_with_folder();
        let upload = pool.join("song.wav");
        std::fs::write(&upload, wav_bytes(48_000)).unwrap();
        state.app.files.sources().native().import_file(folder, "song.wav", &upload, USER, USER, 0o600, crate::common::inode::Acl::default()).unwrap();
        let router = router_of(&state).await;
        let row = AiEndpoint {
            api_key: Some("a-key-of-sixteen-chars".to_string()),
            ..AiEndpoint::new("yue2-turbo", "http://127.0.0.1:9", &format!("test-{}", uuid::Uuid::new_v4().simple()))
        };
        rows(&state, vec![row]);

        let missing = dispatch(&state, USER, "cover_music", json!({"source": "/art/song.wav", "tags": "jazz", "parent_path": "/art"})).await.unwrap_err();
        assert!(missing.message.contains("media_transcript"), "{}", missing.message);
        let args = json!({"source": "/art/song.wav", "start": "0:00", "end": 1.5, "tags": "jazz, sax", "lyrics": "[Verse]\nla la", "parent_path": "/art"});
        let card = dispatch(&state, USER, "cover_music", args).await.unwrap().pending_operation.expect("a card");
        let said = card["preview"]["summary"].as_str().unwrap_or_default();
        assert!(said.contains("/art/song.wav (0〜2 秒)") && said.contains("権利"), "{said}");
        assert!(card["arguments"]["source_uuid"].as_str().is_some(), "the recording is pinned");
        let job = finished(&state, &execute_pending_operation(&state, USER, &card).await.unwrap()).await;
        assert_eq!(job.state, JobState::Completed, "{:?}", job.error);
        let sent = router.uploads().pop().unwrap();
        assert!(sent.starts_with(b"fLaC"), "a FLAC made of the recording is sent");
        let asked = router.last("jobs").unwrap();
        assert_eq!((asked.body["kind"].as_str(), asked.body["params"]["lyrics"].as_str()), (Some("cover"), Some("[Verse]\nla la")));
        let score = state.app.metadata.lookup(folder, "jazz-sax.abc").unwrap().expect("the melody's score");
        let inode = state.app.metadata.get_inode(score).unwrap().unwrap();
        let text = std::fs::read_to_string(state.app.files.read(&inode).unwrap().path()).unwrap();
        assert!(text.contains("% rag-music source: /art/song.wav"), "{text}");
        let _ = std::fs::remove_dir_all(pool);
    }

    /// A song of the user's MusicXML: its melody becomes the score sent
    /// (chords off for the melody plan), its words are sung when the call
    /// gives none, and the card says what was made of the file.
    #[tokio::test]
    async fn a_musicxml_file_is_sung() {
        let (state, folder, pool) = chat_with_folder();
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Voice</part-name></score-part></part-list>
<part id="P1"><measure number="1"><attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
<harmony><root><root-step>C</root-step></root><kind>major</kind></harmony>
<note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type><lyric><syllable>single</syllable><text>la</text></lyric></note>
<note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type><lyric><syllable>single</syllable><text>la</text></lyric></note>
<note><pitch><step>G</step><octave>4</octave></pitch><duration>2</duration><type>half</type><lyric><syllable>single</syllable><text>sun</text></lyric></note>
</measure></part></score-partwise>"#;
        let upload = pool.join("tune.musicxml");
        std::fs::write(&upload, xml).unwrap();
        state.app.files.sources().native().import_file(folder, "tune.musicxml", &upload, USER, USER, 0o600, crate::common::inode::Acl::default()).unwrap();
        let engine = MockEngine::start().await;
        let router = router_of(&state).await;
        rows(&state, vec![row("music-gen", &engine)]);
        let args = json!({"score_path": "/art/tune.musicxml", "plan": "melody", "tags": "folk", "parent_path": "/art"});
        let card = dispatch(&state, USER, "generate_music", args).await.unwrap().pending_operation.expect("a card");
        let said = card["preview"]["summary"].as_str().unwrap_or_default();
        assert!(said.contains("tune.musicxml の") && said.contains("歌詞は元のファイル"), "{said}");
        let job = finished(&state, &execute_pending_operation(&state, USER, &card).await.unwrap()).await;
        assert_eq!(job.state, JobState::Completed, "{:?}", job.error);
        let sent = router.last("jobs").unwrap().body["params"].clone();
        let score = sent["score"].as_str().unwrap();
        assert!(!score.contains("\"C\""), "the melody plan is sent without chords: {score}");
        assert!(crate::common::music_score::parse(score).is_ok());
        assert!(sent["lyrics"].as_str().unwrap().contains("la la sun"), "{sent}");
        let _ = std::fs::remove_dir_all(pool);
    }

    #[tokio::test]
    async fn the_arguments_are_read_as_a_model_may_write_them() {
        let engine = MockEngine::start().await;
        let row = row("image-gen", &engine);
        let ask = image_ask(&json!({"prompt": " a cat ", "width": "512", "height": 128, "count": "3", "seed": 4294967296u64}), &row).unwrap();
        assert_eq!((ask.prompt.as_str(), ask.width, ask.height, ask.count, ask.seed), ("a cat", 512, 128, 3, None));
        let default = image_ask(&json!({"prompt": "a cat"}), &row).unwrap();
        assert_eq!((default.width, default.height, default.count), (128, 128, 1), "a side within the row's limit");
        assert!(image_ask(&json!({"prompt": "  "}), &row).is_err());
    }

    /// A turn of `USER`'s, as the loop has it: the conversation and its
    /// assistant message.
    fn turn_of(state: &ServerChat) -> TurnRecord {
        let session = state.app.ai_chat_store.create_session(USER, None, None).unwrap();
        let (assistant, _) = state
            .app.ai_chat_store
            .append_message(&session.id, USER, crate::stores::ai_chat_store::MessageRole::Assistant, "", None, MessageStatus::Streaming, false)
            .unwrap();
        TurnRecord { session_id: session.id, assistant_message_id: assistant }
    }

    /// `output=chat`: no card, nothing goes to a folder. The call makes the
    /// files there and then and files them under the turn's message; the
    /// result shows them and hands no job to the transfer widget (which
    /// downloads a finished job it is not told was saved).
    /// `save_chat_files` files them in a folder afterwards, as often as
    /// asked, under free names, and only for their owner.
    #[tokio::test]
    async fn music_kept_in_the_chat_is_saved_to_a_folder_when_asked() {
        let (state, folder, pool) = chat_with_folder();
        let engine = MockEngine::start().await;
        let router = router_of(&state).await;
        rows(&state, vec![row("music-gen", &engine)]);
        let turn = turn_of(&state);
        let models = TurnModels::for_test(&state);

        let args = json!({"tags": "jazz, piano", "lyrics": "[Verse]\nla la", "plan": "off", "output": "chat"});
        let without_turn = dispatch(&state, USER, "generate_music", args.clone()).await.unwrap_err();
        assert!(without_turn.message.contains("チャット欄に出せません"), "{}", without_turn.message);
        assert!(router.last("jobs").is_none(), "nothing was asked of the router");
        let made = dispatch_tool(&state, USER, &call("generate_music", args), 1, "/", &models, Some(&turn), language::Language::Ja).await.unwrap();
        assert!(made.pending_operation.is_none(), "no card");
        let event = serde_json::to_value(&made).unwrap();
        assert!(event.get("jobs").is_none() && event.get("job_id").is_none(), "no job for the transfer widget: {event}");
        assert!(state.app.metadata.lookup(folder, "jazz-piano.wav").unwrap().is_none(), "nothing is written to a folder");
        let generated = event["generated"].as_array().unwrap();
        assert_eq!(generated.len(), 1);
        let (id, mime) = (generated[0]["id"].as_str().unwrap().to_string(), generated[0]["mime"].as_str().unwrap());
        assert_eq!((mime, generated[0]["name"].as_str().unwrap()), ("audio/wav", "jazz-piano.wav"));
        assert!(made.content.contains(&id), "the model is told the id: {}", made.content);
        let (found_session, row) = state.app.ai_chat_store.get_attachment(&id, USER).unwrap().expect("filed under the conversation");
        assert_eq!((found_session.as_str(), row.mime.as_str()), (turn.session_id.as_str(), "audio/wav"));
        assert!(state.app.ai_chat_store.get_attachment(&id, 3000).unwrap().is_none(), "another user cannot reach it");

        // Saved twice: the second takes a free name.
        let ask = |ids: Value| json!({"ids": ids, "parent_path": "/art"});
        for _ in 0..2 {
            let card = dispatch(&state, USER, "save_chat_files", ask(json!([id]))).await.unwrap().pending_operation.expect("a card");
            assert_eq!(card["kind"], "save_chat_files");
            let saved = execute_pending_operation(&state, USER, &card).await.unwrap();
            assert_eq!(saved["uploaded_count"], 1);
        }
        let first = state.app.metadata.lookup(folder, "jazz-piano.wav").unwrap().expect("the file is in the folder");
        assert!(state.app.metadata.get_inode(first).unwrap().unwrap().size > 0);
        assert!(state.app.metadata.lookup(folder, "jazz-piano_1.wav").unwrap().is_some(), "the second copy has its own name");
        assert!(state.app.ai_chat_store.get_attachment(&id, USER).unwrap().is_some(), "the conversation keeps its own");

        // Not someone else's file, and not a file that is not there.
        assert!(dispatch(&state, 3000, "save_chat_files", ask(json!([id]))).await.is_err());
        assert!(dispatch(&state, USER, "save_chat_files", ask(json!(["nope"]))).await.is_err());
        assert!(dispatch(&state, USER, "save_chat_files", ask(json!([]))).await.is_err());
        let _ = std::fs::remove_dir_all(pool);
    }
}
