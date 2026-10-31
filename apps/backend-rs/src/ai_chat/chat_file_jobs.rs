//! The jobs the chat starts on a file of the conversation: a high
//! resolution, a conversion, a separation (chat-files-2026-10-30.md).
//!
//! The input is read from the conversation's own copy (`chat_files::resolve`)
//! and nothing is written to the user's storage, so the call asks nothing:
//! the job runs inside the turn, which waits for it as it does for a
//! generation made into the conversation, and the output is filed under the
//! turn's message, where the next call can take it as `chat:<id>`. Stopping
//! the turn cancels the job (`generation::wait_for_job`). The one exception is
//! a high resolution given an `output_path`: a card, as for a stored file,
//! whose click writes into that folder.

use super::chat_files::{self, ChatFile};
use super::generation::{keep_in_chat, wait_for_job, GeneratedPayload};
use super::operations::chat_job;
use super::*;
use crate::services::user_jobs::{start_job_on, JobInput, WorkRequest};

fn input_of(file: &ChatFile) -> JobInput {
    // The conversation's own copy: nobody but root writes there.
    JobInput { read: crate::storage::local_read::LocalRead::at(file.path.clone()), name: file.name.clone(), parent_ino: None }
}

/// Whether a call's sources are files of the conversation: all of them, or
/// none. A call that names both is refused, since the one is made in the
/// conversation without a card and the other is a card.
pub(super) fn all_chat_files(sources: &[String]) -> Result<bool, ToolError> {
    let chat = sources.iter().filter(|source| chat_files::reference_id(source).is_some()).count();
    match chat {
        0 => Ok(false),
        count if count == sources.len() => Ok(true),
        _ => Err(ToolError::final_error("chat:<id> と / から始まる path は、同じ呼び出しに混ぜられません。分けて呼び出してください")),
    }
}

/// Makes the output of `work` on each file now and files it in the
/// conversation: what the call returns, with the files in its card.
pub(super) async fn make_in_chat(
    state: &ChatContext,
    uid: u32,
    turn: Option<&TurnRecord>,
    call: &ToolCall,
    step: usize,
    files: &[ChatFile],
    work: impl Fn() -> WorkRequest,
    what: &str,
) -> Result<ToolResult, ToolError> {
    let turn = turn.ok_or_else(|| ToolError::from("この呼び出しはチャット欄に出せません".to_string()))?;
    let mut generated = Vec::new();
    for file in files {
        // Beside the turn's claim: the turn waits for the job below.
        let job = start_job_on(&state.app, uid, input_of(file), work(), false, None, true)
            .await
            .map_err(|error| ToolError::from(format!("{} を{what}できません: {error}", file.name)))?;
        let job = wait_for_job(state, uid, &job.id).await?;
        generated.extend(keep_in_chat(state, turn, &job).await?);
    }
    let names: Vec<String> = generated
        .iter()
        .map(|file| format!("{} ({})", file["name"].as_str().unwrap_or(""), chat_files::reference(file["id"].as_str().unwrap_or(""))))
        .collect();
    let mut result = ToolResult::ok(
        &call.name,
        &call.id,
        step,
        format!(
            "{what}が終わりました。会話のファイルにしました: {}。フォルダに保存するよう頼まれたら、この id で save_chat_files を使います。",
            names.join(", ")
        ),
    );
    result.payload = ToolPayload::Generated(GeneratedPayload { generated });
    Ok(result)
}

/// A high resolution of a file of the conversation saved into a folder (the
/// call named an `output_path`): the card. The file is named by `chat:<id>`
/// with the conversation it is in, so the click finds it as the call did.
pub(super) async fn upscale_pending(
    state: &ChatContext,
    uid: u32,
    turn: Option<&TurnRecord>,
    call: &ToolCall,
    step: usize,
    file: &ChatFile,
    model_id: &str,
    default_parent_path: &str,
) -> Result<ToolResult, ToolError> {
    let session = turn.map(|turn| turn.session_id.as_str()).ok_or_else(|| ToolError::from("この呼び出しは会話の外なので、会話のファイルを使えません".to_string()))?;
    let destination = super::tools::resolve_image_upscale_output_destination(state, uid, default_parent_path, &file.name, model_id, &call.arguments, true).await?;
    let scale = crate::common::image_upscale::image_upscale_model_spec(model_id).map(|spec| spec.scale);
    let pending_args = json!({
        "source": file.reference(),
        "chat_session": session,
        "model_id": model_id,
        "save_to_storage": true,
        "parent_path": destination.parent_path,
        "output_path": destination.output_path,
    });
    let summary = format!("画像高解像度化を開始します: {} / model={} / 保存先={}", file.name, model_id, destination.output_path);
    let pending = pending_operation(
        "image_upscale",
        pending_args,
        destination.output_path.clone(),
        destination.output_filename.clone(),
        summary.clone(),
        "画像高解像度化は確認待ち操作です。",
    );
    let mut result = ToolResult::pending(&call.name, &call.id, step, summary.clone(), pending);
    result.summary = Some(summary);
    result.payload = ToolPayload::Job(JobPayload {
        source_path: Some(file.reference()),
        source_label: Some(file.name.clone()),
        model_id: Some(model_id.to_string()),
        scale,
        save_to_storage: Some(true),
        target_format: Some(crate::common::image_upscale::IMAGE_UPSCALE_OUTPUT_FORMAT.to_string()),
        ..Default::default()
    });
    Ok(result)
}

/// The click of that card: the job starts on the conversation's copy, and
/// the output goes into the folder the card named.
pub(super) async fn execute_upscale(state: &ChatContext, uid: u32, args: &Value, model_id: String) -> Result<Value, ToolError> {
    let id = field_str(args, "source").and_then(chat_files::reference_id).ok_or_else(|| ToolError::from("source is missing".to_string()))?;
    // The conversation the card was made in: another's file is refused.
    let file = chat_files::resolve(state, uid, field_str(args, "chat_session"), id)?;
    let destination = super::tools::resolve_image_upscale_output_destination(state, uid, "/", &file.name, &model_id, args, true).await?;
    let job = start_job_on(
        &state.app,
        uid,
        input_of(&file),
        WorkRequest::Upscale { model_id: Some(model_id) },
        true,
        Some((destination.parent_ino, destination.output_filename)),
        // A click's job is not waited for by a turn.
        false,
    )
    .await
    .map_err(|error| format!("Failed to start image upscale job: {error}"))?;
    Ok(json!({
        "status": "executed",
        "action": "image_upscale",
        "context": format!("画像の高解像度化を開始しました。保存先: {}", destination.output_path),
        "target": {
            "path": destination.output_path,
            "name": job.output_name(),
        },
        "jobs": [chat_job(&job, &file.reference())],
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai_chat::chat_files::test_conversation;

    const USER: u32 = 2000;

    async fn dispatch(state: &ChatContext, uid: u32, turn: Option<&TurnRecord>, name: &str, arguments: Value) -> Result<ToolResult, ToolError> {
        let call = ToolCall { id: format!("call-{name}"), name: name.to_string(), arguments };
        dispatch_tool(state, uid, &call, 1, "/", &TurnModels::for_test(state), turn, language::Language::Ja).await
    }

    /// The read tools take `chat:<id>` where they take a path: the text of
    /// what the user attached, its description, and the list that names
    /// both. A file of another conversation, or of another user, is not
    /// read, and a call with no conversation reads none.
    #[tokio::test]
    async fn the_read_tools_take_a_file_of_the_conversation_and_no_other() {
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        let (turn, sent, made) = test_conversation(&state, USER, ("memo.txt", "text/plain", b"one\ntwo\nthree\n"), ("chart.png", "image/png", b"png")).await;
        let (other, other_sent, _) = test_conversation(&state, USER, ("secret.txt", "text/plain", b"not here"), ("x.png", "image/png", b"x")).await;
        let reference = chat_files::reference(&sent);

        let read = dispatch(&state, USER, Some(&turn), "read_file", json!({"target": reference})).await.unwrap();
        assert!(read.content.contains("one\ntwo\nthree"), "{}", read.content);
        let window = dispatch(&state, USER, Some(&turn), "read_file", json!({"target": reference, "start_line": 2, "end_line": 2})).await.unwrap();
        assert!(window.content.contains("2| two") && !window.content.contains("one"), "{}", window.content);
        let inspected = dispatch(&state, USER, Some(&turn), "inspect_file", json!({"target": chat_files::reference(&made)})).await.unwrap();
        assert!(inspected.content.contains("chart.png") && inspected.content.contains("AI が作成"), "{}", inspected.content);
        let listed = dispatch(&state, USER, Some(&turn), "list_chat_files", json!({})).await.unwrap();
        assert!(listed.content.contains(&reference) && listed.content.contains(&chat_files::reference(&made)), "{}", listed.content);
        assert!(!listed.content.contains("secret.txt"), "the other conversation's file is not listed");

        let other_ref = chat_files::reference(&other_sent);
        for tool in ["read_file", "inspect_file", "open_original_file"] {
            let refused = dispatch(&state, USER, Some(&turn), tool, json!({"target": other_ref})).await.unwrap_err();
            assert!(refused.contains("この会話のファイルではありません"), "{tool}: {refused}");
            assert!(dispatch(&state, 3000, Some(&turn), tool, json!({"target": reference})).await.is_err(), "{tool}: another user's");
            assert!(dispatch(&state, USER, None, tool, json!({"target": reference})).await.is_err(), "{tool}: no conversation");
        }
        assert!(dispatch(&state, USER, Some(&other), "read_file", json!({"target": reference})).await.is_err(), "the first conversation's file from the other");
        let _ = std::fs::remove_dir_all(pool);
    }

    /// A call that names a file of the conversation and a path of the
    /// storage in one go is refused, and so is one made with no
    /// conversation to put the output in.
    #[tokio::test]
    async fn a_job_call_does_not_mix_the_two_and_needs_a_conversation() {
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        let mut layer = state.app.settings.stored();
        layer.media_conversion_enabled = Some(true);
        state.app.settings.save(&layer).unwrap();
        let (turn, sent, _) = test_conversation(&state, USER, ("talk.wav", "audio/wav", b"RIFF"), ("chart.png", "image/png", b"png")).await;
        let reference = chat_files::reference(&sent);
        let mixed = dispatch(&state, USER, Some(&turn), "ffmpeg_convert", json!({"sources": [reference, "/a.wav"], "target_format": "mp3"})).await.unwrap_err();
        assert!(mixed.contains("混ぜられません"), "{mixed}");
        let outside = dispatch(&state, USER, None, "ffmpeg_convert", json!({"source": reference, "target_format": "mp3"})).await.unwrap_err();
        assert!(outside.contains("この会話のファイルではありません"), "no conversation, no chat file: {outside}");
        let _ = std::fs::remove_dir_all(pool);
    }
}
