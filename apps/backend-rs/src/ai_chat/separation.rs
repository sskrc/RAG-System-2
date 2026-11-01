//! The chat's `separate_audio` (chat-features-2026-10-22.md U).
//!
//! A call is a card: the recording is split into stems by the engine of the
//! row the admin set up, on a GPU that others wait for, and the stems are
//! written beside the recording. The card says which model and which files
//! will be made; the click starts the user's job
//! (`services::user_jobs::separation`), the same one the file browser
//! starts, and the chat's transfer widget follows it.

use super::operations::chat_job;
use super::*;
use crate::services::user_jobs::separation::{allowed_models, choose_model, stem_file_name, StemFormat};
use crate::services::user_jobs::{start_job, StartRequest, WorkRequest};

/// The format of the stems when the call names none.
const DEFAULT_FORMAT: StemFormat = StemFormat::Flac;

fn format_of(args: &Value) -> Result<StemFormat, ToolError> {
    match field_str(args, "format") {
        None => Ok(DEFAULT_FORMAT),
        Some(text) => StemFormat::parse(text).ok_or_else(|| ToolError::final_error("format は flac・wav・mp3 のどれかです")),
    }
}

/// The source of a call: a recording's path (sound, or a video's sound) in a
/// folder the user may write, said before a card asks for a click that would
/// fail.
async fn source_of(state: &ServerChat, uid: u32, args: &Value) -> Result<(Arc<Inode>, String), ToolError> {
    let path = field_str(args, "source").ok_or_else(|| ToolError::from("source is required".to_string()))?;
    if !path.starts_with('/') {
        return Err("source は / から始まるストレージ絶対 path で指定してください".to_string().into());
    }
    let path = normalize_virtual_path(path);
    let inode = resolve_inode_by_path(state, &path, uid).await?;
    if inode.kind == FileKind::Directory {
        return Err("source はファイルである必要があります".to_string().into());
    }
    let reads = crate::common::media_types::extension_lower(&inode.name)
        .and_then(|extension| crate::common::media_types::conversion_extensions_map().get(&extension).cloned())
        .is_some_and(|kind| kind == "audio" || kind == "video");
    if !reads {
        return Err(ToolError::final_error("音を分けられるのは、音声か動画のファイルです"));
    }
    ensure_conversion_output_writable(state, uid, &path).await?;
    Ok((inode, path))
}

/// The model a call asks for among the ones its rows allow.
async fn chosen_model(state: &ServerChat, args: &Value) -> Result<crate::common::ai_service_client::SeparationModel, ToolError> {
    let allowed = allowed_models(&state.app).await.map_err(|error| ToolError::final_error(error.to_string()))?.models();
    let chosen = choose_model(&allowed, field_str_any(args, &["model", "model_id"])).map_err(|error| {
        let usable = allowed.iter().map(|model| model.id.as_str()).collect::<Vec<_>>().join(", ");
        ToolError::final_error(format!("{error}。使える model: {usable}"))
    })?;
    Ok(chosen.clone())
}

/// A recording of the conversation: split now, into the conversation, with
/// no card (nothing of the storage is written).
async fn separate_in_chat(state: &ServerChat, uid: u32, call: &ToolCall, step: usize, turn: Option<&TurnRecord>, id: &str) -> Result<ToolResult, ToolError> {
    let file = super::chat_lookup::resolve(state, uid, turn.map(|turn| turn.session_id.as_str()), id)?;
    if super::media::media_kind_of(&file.name, Some(&file.mime)).is_none() {
        return Err(ToolError::final_error("音を分けられるのは、音声か動画のファイルです"));
    }
    let format = format_of(&call.arguments)?;
    let chosen = chosen_model(state, &call.arguments).await?;
    super::chat_file_jobs::make_in_chat(
        state,
        uid,
        turn,
        call,
        step,
        std::slice::from_ref(&file),
        || WorkRequest::Separation { model: Some(chosen.id.clone()), format },
        "音の分離",
    )
    .await
}

/// The card of a call. Nothing is made here.
pub(super) async fn separation_pending(state: &ServerChat, uid: u32, call: &ToolCall, step: usize, turn: Option<&TurnRecord>) -> Result<ToolResult, ToolError> {
    if let Some(id) = field_str(&call.arguments, "source").and_then(super::chat_lookup::reference_id) {
        return separate_in_chat(state, uid, call, step, turn, id).await;
    }
    let (inode, path) = source_of(state, uid, &call.arguments).await?;
    let format = format_of(&call.arguments)?;
    let chosen = chosen_model(state, &call.arguments).await?;
    let names: Vec<String> = chosen.stems.iter().map(|stem| stem_file_name(&inode.name, stem, format)).collect();
    let summary = format!("音を分けます ({}、{}): {path}", chosen.label.as_deref().unwrap_or(&chosen.id), format.extension());
    let args = json!({
        "source": path,
        "source_uuid": inode.file_uuid,
        "model": chosen.id,
        "format": format.extension(),
    });
    let mut pending = pending_operation(
        "separate_audio",
        args,
        path.clone(),
        names.first().cloned().unwrap_or_default(),
        summary.clone(),
        "音を分けるのは確認待ち操作です。音声は設定した分離サーバーに送られます。GPU を使い、数分かかることがあります。分けたファイルは元のファイルと同じフォルダに書かれます。",
    );
    if let Some(preview) = pending.get_mut("preview").and_then(Value::as_object_mut) {
        preview.insert("arguments".to_string(), Value::String(names.join("\n")));
    }
    Ok(ToolResult::pending(&call.name, &call.id, step, summary, pending))
}

/// The click: the job starts, on the file the card pinned.
pub(super) async fn execute_separation_operation(state: &ServerChat, uid: u32, operation: &Value) -> Result<Value, ToolError> {
    let args = operation.get("arguments").unwrap_or(&Value::Null);
    let format = format_of(args)?;
    let (inode, _uuid, path) = super::tools::resolve_pinned_image_upscale_source(state, uid, args).await?;
    let request = StartRequest {
        source: inode,
        work: WorkRequest::Separation { model: field_str(args, "model").map(str::to_string), format },
        save_to_storage: true,
        into: None,
    };
    let job = start_job(&state.app, uid, request).await.map_err(|error| error.to_string())?;
    let names: Vec<&str> = job.outputs.iter().map(|output| output.name.as_str()).collect();
    Ok(json!({
        "status": "executed",
        "action": "separate_audio",
        "context": format!(
            "音を分け始めました。終わると元のファイルと同じフォルダに保存されます: {}。数分かかることがあります。終わるとチャット欄で聴けます。",
            names.join(", ")
        ),
        "jobs": [chat_job(&job, &path)],
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai_chat::execute_pending_operation;
    use crate::ai_chat::tool_spec::Offer;
    use crate::common::ai_service_client::mock::{wav_bytes, MockEngine};
    use crate::common::config::AiEndpoint;
    use crate::services::user_jobs::fake_router::FakeRouter;
    use crate::services::user_jobs::JobState;

    const USER: u32 = 2000;

    fn call(arguments: Value) -> ToolCall {
        ToolCall { id: "call-separate".to_string(), name: "separate_audio".to_string(), arguments }
    }

    /// A chat whose `/music` is `USER`'s, with a recording and a text file in it.
    fn chat_with_recording() -> (ServerChat, u64, std::path::PathBuf) {
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let folder = state.app.files.mkdir(&crate::fsops::OpCtx::user(0, crate::fsops::Source::Web), ROOT_INODE, "music", None).unwrap();
        state.app.metadata.update_inode(folder.id, &crate::common::metadata::InodeUpdate { owner_uid: Some(USER), ..Default::default() }).unwrap();
        for (name, bytes) in [("song.wav", wav_bytes(24_000)), ("notes.txt", b"words".to_vec())] {
            let upload = pool.join(name);
            std::fs::write(&upload, bytes).unwrap();
            state.app.files.sources().native().import_file(folder.id, name, &upload, USER, USER, 0o600, crate::common::inode::Acl::default()).unwrap();
        }
        (state, folder.id, pool)
    }

    fn rows(state: &ServerChat, rows: Vec<AiEndpoint>) {
        let mut layer = state.app.settings.stored();
        layer.ai_endpoints = Some(rows);
        state.app.settings.save(&layer).unwrap();
    }

    async fn dispatch(state: &ServerChat, uid: u32, args: Value) -> Result<ToolResult, ToolError> {
        dispatch_tool(state, uid, &call(args), 1, "/", &TurnModels::for_test(state), None, language::Language::Ja).await
    }

    /// No row, no tool. With one it is offered, and a call is a card that says
    /// the model and the files; a model that may not be used, a file that is not
    /// a recording and another user's file make no card; the click makes the
    /// stems beside the recording.
    #[tokio::test]
    async fn a_recording_is_separated_through_a_card() {
        if !crate::common::converter::installed("ffmpeg") {
            crate::common::converter::skipped("no ffmpeg");
            return;
        }
        let (state, folder, pool) = chat_with_recording();
        let engine = MockEngine::start().await;
        let router = FakeRouter::start().await;
        router.attach(&state.app.settings);
        let offered = |state: &ServerChat| {
            let settings = state.settings.current();
            HostSwitch::Separation.on(&Offer::new(&settings, &state.liveness, &[]))
        };
        rows(&state, Vec::new());
        assert!(!offered(&state), "no row, no tool");
        let refused = dispatch(&state, USER, json!({"source": "/music/song.wav"})).await.unwrap_err();
        assert_eq!(refused, HostSwitch::Separation.off_error("separate_audio"));

        rows(&state, vec![AiEndpoint::new("separator", &engine.url, &format!("test-{}", uuid::Uuid::new_v4().simple()))]);
        assert!(offered(&state));
        let card = dispatch(&state, USER, json!({"source": "/music/song.wav", "format": "mp3"})).await.unwrap().pending_operation.expect("a card");
        assert_eq!(card["kind"], "separate_audio");
        assert_eq!(card["arguments"]["model"], "two-stems");
        assert_eq!(card["preview"]["arguments"], "song (ボーカル).mp3\nsong (伴奏).mp3", "the card says the files");
        assert!(router.last("jobs").is_none(), "nothing is made by the call");

        for (args, why) in [
            (json!({"source": "/music/song.wav", "model": "four-stems"}), "a model the row does not allow"),
            (json!({"source": "/music/song.wav", "format": "ogg"}), "a format it does not write"),
            (json!({"source": "/music/notes.txt"}), "a file that is not a recording"),
            (json!({"source": "music/song.wav"}), "a path that is not absolute"),
            (json!({"source": "/music"}), "a folder"),
        ] {
            assert!(dispatch(&state, USER, args).await.is_err(), "{why}");
        }
        let other = dispatch(&state, 3000, json!({"source": "/music/song.wav"})).await.unwrap_err();
        assert!(other.message.contains("not found"), "another user's file is not there for them: {}", other.message);

        let started = execute_pending_operation(&state, USER, &card).await.unwrap();
        assert_eq!(started["action"], "separate_audio");
        let id = started["jobs"][0]["job_id"].as_str().expect("a job").to_string();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
        let job = loop {
            let job = state.app.user_jobs.get(&id, USER, false).expect("the job");
            if job.state.is_over() {
                break job;
            }
            assert!(std::time::Instant::now() < deadline, "the job never ended: {job:?}");
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        };
        assert_eq!(job.state, JobState::Completed, "{:?}", job.error);
        for name in ["song (ボーカル).mp3", "song (伴奏).mp3"] {
            assert!(state.app.metadata.lookup(folder, name).unwrap().is_some(), "{name} is in the folder");
        }
        rows(&state, Vec::new());
        let gone = execute_pending_operation(&state, USER, &card).await.unwrap_err();
        assert_eq!(gone, HostSwitch::Separation.off_error("separate_audio"), "a card does not outlive the row");
        let _ = std::fs::remove_dir_all(pool);
    }

    /// A recording of the conversation is separated without a card: the
    /// stems are made at once and filed in the conversation, where they are
    /// `chat:<id>` files like any other, and nothing is written to the
    /// storage. Another conversation's recording is refused.
    #[tokio::test]
    async fn a_recording_of_the_conversation_is_separated_into_the_conversation() {
        if !crate::common::converter::installed("ffmpeg") {
            crate::common::converter::skipped("no ffmpeg");
            return;
        }
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        let engine = MockEngine::start().await;
        FakeRouter::start().await.attach(&state.app.settings);
        rows(&state, vec![AiEndpoint::new("separator", &engine.url, &format!("test-{}", uuid::Uuid::new_v4().simple()))]);
        let (turn, sent, _) = crate::ai_chat::chat_files::test_conversation(&state, USER, ("song.wav", "audio/wav", &wav_bytes(24_000)), ("chart.png", "image/png", b"png")).await;
        let (_, other, _) = crate::ai_chat::chat_files::test_conversation(&state, USER, ("other.wav", "audio/wav", &wav_bytes(24_000)), ("y.png", "image/png", b"y")).await;
        let run = |uid: u32, id: &str| {
            let call = call(json!({"source": crate::ai_chat::chat_files::reference(id), "format": "mp3"}));
            let state = state.clone();
            let turn = turn.clone();
            async move { dispatch_tool(&state, uid, &call, 1, "/", &TurnModels::for_test(&state), Some(&turn), language::Language::Ja).await }
        };
        assert!(run(USER, &other).await.is_err(), "another conversation's recording");
        assert!(run(3000, &sent).await.is_err(), "another user's");

        let made = run(USER, &sent).await.unwrap();
        assert!(made.pending_operation.is_none(), "no card: nothing of the storage is written");
        let files = state.app.ai_chat_store.list_session_files(&turn.session_id, USER).unwrap();
        for name in ["song (ボーカル).mp3", "song (伴奏).mp3"] {
            let file = files.iter().find(|file| file.row.name == name).unwrap_or_else(|| panic!("{name} is filed in the conversation"));
            assert_eq!(file.made_by, crate::stores::ai_chat_store::MessageRole::Assistant);
            assert!(made.content.contains(&crate::ai_chat::chat_files::reference(&file.row.id)), "the result names it: {}", made.content);
        }
        assert!(state.app.metadata.lookup(ROOT_INODE, "song (ボーカル).mp3").unwrap().is_none(), "nothing in the storage");
        let _ = std::fs::remove_dir_all(pool);
    }
}
