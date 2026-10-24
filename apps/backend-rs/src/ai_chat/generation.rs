//! The chat's generation tools: `generate_image` and `generate_music`
//! (chat-features-2026-10-22.md N, R).
//!
//! A call is a card (the prompt goes to the engine of a row the admin set
//! up, on a GPU that others wait for), cut to the row's limits so the card
//! says what will be made. The click starts a user's job
//! (`services::user_jobs::generation`), the same one the API starts; the
//! chat's transfer widget follows it, the files go into the folder one by
//! one, and `present_files` shows them once they are there.

use super::operations::chat_job;
use super::*;
use crate::services::user_jobs::JobState;
use crate::services::user_jobs::generation::{
    fit_image, fit_music, name_stem, start_generation, Ask, Fitted, GenerationRequest, ImageAsk, MusicAsk,
};

/// How much of the prompt the card shows.
const CARD_PROMPT_CHARS: usize = 500;

/// A number argument as the model may write it (a number or a numeral).
fn number(args: &Value, key: &str) -> Option<u64> {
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

fn music_ask(args: &Value, row: &crate::common::config::AiEndpoint) -> Result<MusicAsk, ToolError> {
    let tags = field_str(args, "tags").ok_or_else(|| ToolError::from("tags is required".to_string()))?.to_string();
    let default = row.music_seconds_limit().min(60);
    Ok(MusicAsk {
        tags,
        lyrics: field_str(args, "lyrics").map(str::to_string),
        duration: number(args, "duration").map_or(default, |value| u32::try_from(value).unwrap_or(u32::MAX)),
        seed: seed_of(args),
    })
}

/// The folder the files go into: the call's `parent_path`, else the
/// folder the user has open. It must be there and the user's to write,
/// said before a card asks for a click that would fail.
async fn output_folder(state: &ChatContext, uid: u32, args: &Value, selected_parent_path: &str) -> Result<(Arc<Inode>, String), ToolError> {
    let asked = field_str(args, "parent_path").unwrap_or(selected_parent_path);
    let path = normalize_virtual_path(if asked.trim().is_empty() { "/" } else { asked });
    let folder = resolve_inode_by_path(state, &path, uid).await?;
    if folder.kind != FileKind::Directory {
        return Err("保存先はフォルダである必要があります".to_string().into());
    }
    if !check_writable(state, &folder, uid) {
        return Err(ToolError::final_error("Write access denied"));
    }
    Ok((folder, path))
}

fn row_of(state: &ChatContext, tool: Tool) -> Result<crate::common::config::AiEndpoint, ToolError> {
    let purpose = match tool {
        Tool::GenerateMusic => crate::common::ai_backends::Purpose::MusicGeneration,
        _ => crate::common::ai_backends::Purpose::ImageGeneration,
    };
    state
        .settings
        .current()
        .assigned_row(purpose)
        .ok_or_else(|| tool.spec().switch.off_error(tool.name()))
}

/// The card of a generation call. Nothing is made here.
pub(super) async fn generation_pending(
    state: &ChatContext,
    uid: u32,
    tool: Tool,
    call: &ToolCall,
    step: usize,
    selected_parent_path: &str,
) -> Result<ToolResult, ToolError> {
    let row = row_of(state, tool)?;
    let (_, parent_path) = output_folder(state, uid, &call.arguments, selected_parent_path).await?;
    let title = field_str(&call.arguments, "title").map(str::to_string);
    let (args, summary, first_name, shown) = match tool {
        Tool::GenerateMusic => {
            let ask = music_ask(&call.arguments, &row)?;
            let fit = fit_music(&ask, &row);
            let stem = name_stem(title.as_deref().unwrap_or(&ask.tags), "music");
            let summary = format!(
                "音楽を生成します: {} 秒{} / 保存先={parent_path}",
                fit.duration,
                if fit.duration != ask.duration { format!(" (行の上限に合わせて {} 秒から変更)", ask.duration) } else { String::new() },
            );
            let args = json!({
                "tags": fit.tags, "lyrics": fit.lyrics, "duration": fit.duration, "seed": fit.seed,
                "title": title, "parent_path": parent_path,
            });
            (args, summary, format!("{stem}.flac"), fit.tags)
        }
        _ => {
            let ask = image_ask(&call.arguments, &row)?;
            let fit = fit_image(&ask, &row);
            let stem = name_stem(title.as_deref().unwrap_or(&ask.prompt), "image");
            let changed = (fit.width, fit.height, fit.count) != (ask.width, ask.height, ask.count);
            let summary = format!(
                "画像を生成します: {} 枚 {}x{}{} / 保存先={parent_path}",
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

/// The job as it is once it is over. The user stopping the turn cancels the
/// job (the engine is told, and stops its work on the device); a job that
/// failed or was cancelled is the call's error.
async fn wait_for_job(state: &ChatContext, uid: u32, id: &str) -> Result<crate::services::user_jobs::UserJob, ToolError> {
    let stopped = super::persistence::until_turn_stopped();
    tokio::pin!(stopped);
    loop {
        let job = state.user_jobs.get(id, uid, false).ok_or_else(|| ToolError::from("the job is gone".to_string()))?;
        match job.state {
            JobState::Completed => return Ok(job),
            JobState::Failed => return Err(format!("生成に失敗しました: {}", job.error.unwrap_or_default()).into()),
            JobState::Cancelled => return Err("生成は取り消されました".to_string().into()),
            JobState::Pending | JobState::Running => {}
        }
        tokio::select! {
            _ = tokio::time::sleep(JOB_POLL) => {}
            _ = &mut stopped => {
                state.user_jobs.cancel(id);
                return Err("生成は取り消されました".to_string().into());
            }
        }
    }
}

/// The click: the job starts, with the limits as they are now.
pub(super) async fn execute_generation_operation(state: &ChatContext, uid: u32, tool: Tool, operation: &Value) -> Result<Value, ToolError> {
    let args = operation.get("arguments").unwrap_or(&Value::Null);
    let row = row_of(state, tool)?;
    let (folder, parent_path) = output_folder(state, uid, args, "/").await?;
    let ask = match tool {
        Tool::GenerateMusic => Ask::Music(music_ask(args, &row)?),
        _ => Ask::Image(image_ask(args, &row)?),
    };
    let request = GenerationRequest { ask, parent_ino: folder.id, stem: field_str(args, "title").map(str::to_string), beside_turn: true };
    let started = start_generation(state, uid, request).await.map_err(|error| error.to_string())?;
    // The call ends when the files are made, as a download's does: the turn
    // (the chat's model) does not go on while the engine has the device.
    let job = wait_for_job(state, uid, &started.job.id).await?;
    let (what, fitted) = match started.fitted {
        Fitted::Image { width, height, count, changed } => (
            format!("画像 {count} 枚 ({width}x{height})"),
            changed.then(|| "行の上限に合わせて大きさと枚数を変えています。".to_string()),
        ),
        Fitted::Music { seconds, changed } => (
            format!("音楽 {seconds} 秒"),
            changed.then(|| "行の上限に合わせて長さを変えています。".to_string()),
        ),
    };
    let saved: Vec<&str> = job.outputs.iter().map(|output| output.name.as_str()).collect();
    let mut lines = vec![format!(
        "生成が終わりました ({what})。{parent_path} に保存しました: {}。present_files で見せられます。",
        saved.join(", ")
    )];
    lines.extend(fitted);
    Ok(json!({
        "status": "executed",
        "action": tool.name(),
        "context": lines.join("\n"),
        "jobs": [chat_job(&job, &parent_path)],
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai_chat::operations::execute_pending_operation;
    use crate::ai_chat::tool_spec::{Offer, Switch};
    use crate::common::ai_service_client::mock::MockEngine;
    use crate::common::config::AiEndpoint;
    use crate::services::user_jobs::JobState;

    const USER: u32 = 2000;

    fn call(name: &str, arguments: Value) -> ToolCall {
        ToolCall { id: format!("call-{name}"), name: name.to_string(), arguments }
    }

    /// A chat whose folder `/art` is `USER`'s.
    fn chat_with_folder() -> (ChatContext, u64, std::path::PathBuf) {
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let folder = state.files.mkdir(&crate::fsops::OpCtx::user(0, crate::fsops::Source::Web), ROOT_INODE, "art", None).unwrap();
        state.metadata.update_inode(folder.id, &crate::common::metadata::InodeUpdate { owner_uid: Some(USER), ..Default::default() }).unwrap();
        (state, folder.id, pool)
    }

    fn rows(state: &ChatContext, rows: Vec<AiEndpoint>) {
        let mut layer = state.settings.stored();
        layer.ai_endpoints = Some(rows);
        state.settings.save(&layer).unwrap();
    }

    fn row(service: &str, engine: &MockEngine) -> AiEndpoint {
        AiEndpoint {
            max_images: Some(2),
            max_image_side: Some(128),
            max_duration: Some(30),
            ..AiEndpoint::new(service, &engine.url, &format!("test-{}", uuid::Uuid::new_v4().simple()))
        }
    }

    async fn dispatch(state: &ChatContext, uid: u32, name: &str, args: Value) -> Result<ToolResult, ToolError> {
        dispatch_tool(state, uid, &call(name, args), 1, "/", &TurnModels::for_test(state), None, language::Language::Ja).await
    }

    async fn finished(state: &ChatContext, result: &Value) -> crate::services::user_jobs::UserJob {
        let id = result["jobs"][0]["job_id"].as_str().expect("a job").to_string();
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        loop {
            let job = state.user_jobs.get(&id, USER, false).expect("the job");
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
        let offer = |state: &ChatContext| {
            let settings = state.settings.current();
            let offered = Offer { settings: &settings, delegable: &[] };
            (Switch::ImageGeneration.on(&offered), (Tool::GenerateImage.spec().definition)(&offered))
        };
        assert!(!offer(&state).0, "no row, no tool");
        let refused = dispatch(&state, USER, "generate_image", json!({"prompt": "a lighthouse"})).await.unwrap_err();
        assert_eq!(refused, Switch::ImageGeneration.off_error("generate_image"));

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
        assert!(engine.last_body("generate").is_none(), "nothing is made by the call");

        let started = execute_pending_operation(&state, USER, &card).await.unwrap();
        assert_eq!(started["action"], "generate_image");
        let id = started["jobs"][0]["job_id"].as_str().unwrap();
        assert!(state.user_jobs.get(id, USER, false).unwrap().state.is_over(), "the call ends when the files are made, not when the job starts");
        assert!(started["context"].as_str().unwrap().contains("a-lighthouse-at-dawn-1.png"), "{started}");
        let job = finished(&state, &started).await;
        assert_eq!(job.state, JobState::Completed, "{:?}", job.error);
        let names: Vec<&str> = job.outputs.iter().map(|output| output.name.as_str()).collect();
        assert_eq!(names, ["a-lighthouse-at-dawn-1.png", "a-lighthouse-at-dawn-2.png"]);
        for name in names {
            let ino = state.metadata.lookup(folder, name).unwrap().expect("the file is in the folder");
            let inode = state.metadata.get_inode(ino).unwrap().unwrap();
            assert!(inode.size > 0 && inode.owner_uid == USER);
        }
        let body = engine.last_body("generate").unwrap();
        assert_eq!((body["width"].as_u64(), body["height"].as_u64(), body["count"].as_u64()), (Some(128), Some(64), Some(2)));
        assert_eq!(engine.jobs(), 0, "the engine's job is gone");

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
        assert_eq!(gone, Switch::ImageGeneration.off_error("generate_image"));
        let _ = std::fs::remove_dir_all(pool);
    }

    /// The user stopping the turn ends the call and cancels the job: the
    /// engine's job is deleted and the group is let go.
    #[tokio::test]
    async fn stopping_the_turn_cancels_the_generation() {
        use crate::common::ai_service_client::mock::Behavior;
        let (state, _folder, pool) = chat_with_folder();
        let engine = MockEngine::start().await;
        engine.set(Behavior { polls_to_finish: 10_000, ..Behavior::default() });
        let image_row = row("image-gen", &engine);
        let group = image_row.group.clone();
        rows(&state, vec![image_row]);
        let card = dispatch(&state, USER, "generate_image", json!({"prompt": "a lighthouse", "parent_path": "/art"}))
            .await
            .unwrap()
            .pending_operation
            .unwrap();
        let stop = tokio_util::sync::CancellationToken::new();
        let call = {
            let (state, stop) = (state.clone(), stop.clone());
            tokio::spawn(async move {
                crate::ai_chat::persistence::run_turn_bound(stop, None, async move { execute_pending_operation(&state, USER, &card).await }).await
            })
        };
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        while engine.requests("generate") == 0 {
            assert!(std::time::Instant::now() < deadline, "the engine never got the job");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(!call.is_finished(), "the call waits while the engine works");
        stop.cancel();
        let error = call.await.unwrap().unwrap_err();
        assert!(error.message.contains("取り消"), "{}", error.message);
        let gpu = &crate::common::arbiter::arbiter().gpu;
        assert!(gpu.wait_yielded(&group, Duration::from_secs(10)).await, "the group is free again");
        let _ = std::fs::remove_dir_all(pool);
    }

    /// Music is cut to the row's length, and the file is named by what the
    /// engine made it as.
    #[tokio::test]
    async fn music_is_cut_to_the_length_and_named_by_its_kind() {
        let (state, folder, pool) = chat_with_folder();
        let engine = MockEngine::start().await;
        rows(&state, vec![row("music-gen", &engine)]);
        let args = json!({"tags": "jazz, piano", "lyrics": "[verse]\nla la la la la", "duration": 600, "parent_path": "/art"});
        let card = dispatch(&state, USER, "generate_music", args).await.unwrap().pending_operation.expect("a card");
        assert_eq!(card["arguments"]["duration"], 30);
        let started = execute_pending_operation(&state, USER, &card).await.unwrap();
        let job = finished(&state, &started).await;
        assert_eq!(job.state, JobState::Completed, "{:?}", job.error);
        assert_eq!(job.outputs[0].name, "jazz-piano.wav", "the mock's engine makes WAVs");
        assert!(state.metadata.lookup(folder, "jazz-piano.wav").unwrap().is_some());
        assert_eq!(engine.last_body("generate").unwrap()["duration"], 30);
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
        assert!(music_ask(&json!({"lyrics": "la"}), &row).is_err());
    }
}
