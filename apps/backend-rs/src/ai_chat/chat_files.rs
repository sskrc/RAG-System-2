//! The conversation's files: what the user attached and what the tools made
//! there, told to the model by id and read back by `chat:<id>`
//! (chat-files-2026-10-30.md).
//!
//! The two used to differ: an attachment of the user's had no id for the
//! model, a made one did, and no tool that reads a file took either. Here
//! they are one thing. A file of the conversation is named `chat:<id>` where
//! a tool takes a path, and the one door in is [`resolve`]: it finds the file
//! among the conversations this user owns and refuses one of another
//! conversation, so a tool never reads what the conversation does not hold.
//! The door only reads. Nothing reaches the user's storage unless the user
//! chooses a folder for it (`save_chat_files`, the screen's "save to folder").

use super::*;

pub(super) use ai_host_contract::chat_files::{reference, SEARCH_THUMBNAIL_PREFIX};

/// The file `id` of the conversation `session` that `uid` owns, found among
/// the conversation's files (`ai_host_contract::chat_files::resolve_chat_file`).
pub(super) fn resolve(state: &ServerChat, uid: u32, session: Option<&str>, id: &str) -> Result<ChatFile, ToolError> {
    resolve_chat_file(&*state.chat_files, uid, session, id)
}

/// How many of the files made or sent before this turn are named in the
/// turn's prompt; `list_chat_files` has them all.
const RECENT_FILES: usize = 12;

/// The most files `list_chat_files` names in one answer.
const LISTED_FILES: usize = 100;

/// The files of the conversation, newest first.
fn files_of(state: &ServerChat, uid: u32, session: &str) -> Result<Vec<ListedFile>, ToolError> {
    let mut files = state.chat_files.list(uid, session)?;
    files.retain(|file| is_file(&file.row));
    Ok(files)
}

/// What the files are, in a word.
fn kind_label(name: &str, mime: &str, kind: &str) -> &'static str {
    match super::media_kind::media_kind_of(name, Some(mime)) {
        Some(super::media_kind::MediaKind::Video) => "動画",
        Some(super::media_kind::MediaKind::Audio) => "音声",
        None => match kind {
            "image" => "画像",
            "text" => "テキスト",
            _ => "文書",
        },
    }
}

fn size_label(bytes: i64) -> String {
    let bytes = bytes.max(0) as f64;
    if bytes >= 1024.0 * 1024.0 {
        format!("{:.1} MB", bytes / (1024.0 * 1024.0))
    } else if bytes >= 1024.0 {
        format!("{:.0} KB", bytes / 1024.0)
    } else {
        format!("{bytes:.0} B")
    }
}

/// One line of a list: the name, what it is, how big, whose, and the
/// `chat:<id>` a tool takes.
fn line_of(file: &ListedFile) -> String {
    format!(
        "- {} ({}, {}, {}) {}",
        file.row.name,
        kind_label(&file.row.name, &file.row.mime, &file.row.kind),
        size_label(file.row.size),
        file.made_by.label(),
        reference(&file.row.id),
    )
}

/// The model's note of the files the conversation held before this turn: the
/// newest few, named by `chat:<id>`. Its own message ahead of the turn's, kept
/// out of the history, so what the earlier turns sent is not rewritten.
/// `None` when there are none.
pub(super) fn recent_note(state: &ServerChat, uid: u32, session: &str, this_turn: &[String]) -> Option<String> {
    let files = files_of(state, uid, session).ok()?;
    let before: Vec<&ListedFile> = files.iter().filter(|file| !this_turn.contains(&file.row.id)).collect();
    if before.is_empty() {
        return None;
    }
    let mut lines = vec![format!(
        "この会話のファイル (利用者の添付と、AI が作ったもの。新しい順に {} 件)。ツールの path の代わりに chat:<id> を渡すと読めます。全部は list_chat_files で引けます。",
        before.len().min(RECENT_FILES)
    )];
    lines.extend(before.iter().take(RECENT_FILES).map(|file| line_of(file)));
    if before.len() > RECENT_FILES {
        lines.push(format!("… ほか {} 件", before.len() - RECENT_FILES));
    }
    Some(lines.join("\n"))
}

/// `list_chat_files`: every file of the conversation, with the id a tool
/// takes.
pub(super) fn list_chat_files(state: &ServerChat, uid: u32, call: &ToolCall, step: usize, turn: Option<&TurnRecord>) -> Result<ToolResult, ToolError> {
    let Some(turn) = turn else {
        return Ok(ToolResult::ok(&call.name, &call.id, step, "この呼び出しには会話がないので、会話のファイルはありません。".to_string()));
    };
    let files = files_of(state, uid, &turn.session_id)?;
    if files.is_empty() {
        return Ok(ToolResult::ok(&call.name, &call.id, step, "この会話には、まだファイルがありません。".to_string()));
    }
    let mut lines = vec![format!(
        "この会話のファイル {} 件 (新しい順)。ツールの path の代わりに chat:<id> を渡すと読めます:",
        files.len()
    )];
    lines.extend(files.iter().take(LISTED_FILES).map(line_of));
    if files.len() > LISTED_FILES {
        lines.push(format!("… ほか {} 件", files.len() - LISTED_FILES));
    }
    let mut result = ToolResult::ok(&call.name, &call.id, step, lines.join("\n"));
    result.file_count = Some(files.len().min(LISTED_FILES));
    Ok(result)
}

/// A text the file reads as, for `read_file`: what is text is read, a
/// recording is told to be read with the media tools, a document gives its
/// words (a document that gives none is an error), and the rest is its bytes
/// as text, as a file of the storage is.
pub(super) async fn read_text(file: &ChatFile, max_chars: usize) -> Result<String, ToolError> {
    let ext = file.extension();
    if is_document_extension(&ext) {
        // Its words, not its bytes (a PDF's bytes are no text), whatever MIME
        // type it was sent as.
        return super::fs_helpers::read_document_words(&file.name, &file.path, max_chars).await;
    }
    let is_text = file.kind == "text"
        || file.mime.starts_with("text/")
        || crate::common::media_types::ext_info_at_async(&ext, &file.path)
            .await
            .is_some_and(crate::common::media_types::ExtInfo::is_text)
        || file.name.ends_with(".log")
        || file.name.ends_with(".json");
    if !is_text {
        if let Some(kind) = super::media_kind::media_kind_of(&file.name, Some(&file.mime)) {
            let probe = crate::common::media_probe::probe_media(&file.path).await;
            return Ok(media_pointer(&file.name, kind, &file.reference(), probe.as_ref()));
        }
        if file.kind == "image" || file.mime.starts_with("image/") {
            return Ok(format!("{} は画像です。中身は open_original_file に {} を渡すと見られます。", file.name, file.reference()));
        }
    }
    read_text_file_blocking(&file.path, max_chars).map_err(ToolError::from)
}

/// What `read_file` says of a recording or a video: its words are not in its
/// bytes, so the tools that read it are named. A video the probe found no sound
/// in has nothing for `media_transcript` to write, and says so, instead of the
/// transcript failing without a reason (ai-chat-s4-fixes-2026-11-14.md).
fn media_pointer(name: &str, kind: super::media_kind::MediaKind, reference: &str, probe: Option<&crate::common::media_probe::MediaProbe>) -> String {
    use super::media_kind::MediaKind;
    if kind == MediaKind::Video && probe.is_some_and(|probe| probe.has_video() && probe.audio_codec.is_none()) {
        return format!("{name} は動画のファイルで、音声がありません (media_transcript で読めるものはありません)。場面は video_frames に {reference} を渡すと見られます。");
    }
    format!(
        "{name} は{}のファイルです。中身は media_transcript{} に {reference} を渡すと読めます。",
        if kind == MediaKind::Video { "動画" } else { "音声" },
        if kind == MediaKind::Video { " / video_frames" } else { "" },
    )
}

/// `open_original_file` for a file of the conversation: a picture is shown
/// to the model as a storage's picture is, a document's pages too, the rest is read.
pub(super) async fn open_original(
    state: &ServerChat,
    uid: u32,
    file: &ChatFile,
    query: &str,
    pages: Option<&str>,
    max_chars: usize,
    row: Option<&str>,
    language: super::language::Language,
) -> Result<OriginalFileContent, ToolError> {
    if super::image_copy::can_copy(&file.extension()) {
        return Ok(super::fs_helpers::analyze_image_at(state, uid, &file.name, &file.path, &file.extension(), query, row, language).await?);
    }
    if is_document_extension(&file.extension()) {
        return super::fs_helpers::analyze_document_at(state, &file.name, &file.path, &file.extension(), pages, max_chars, row).await;
    }
    Ok(OriginalFileContent { text: read_text(file, max_chars).await?, llm_images: Vec::new() })
}

/// `inspect_file` for a file of the conversation.
pub(super) fn describe(file: &ChatFile) -> String {
    format!(
        "path: {}\nname: {}\nkind: {}\nmime: {}\nsize: {} bytes\nmade by: {}\n",
        file.reference(),
        file.name,
        kind_label(&file.name, &file.mime, &file.kind),
        file.mime,
        file.size,
        file.made_by.label(),
    )
}

/// Copies the file into the folder `folder` of the user's storage, under the
/// first free name there, as the user chose it. The conversation keeps its
/// own. The one place a file of the conversation becomes a file of the
/// storage.
pub(super) async fn save_into(state: &ServerChat, uid: u32, session: &str, id: &str, folder: &Inode, parent_path: &str) -> Result<Value, ToolError> {
    // Found as the owner's, in the conversation the user chose the file in on the
    // screen, or the card named: not in another of theirs.
    let Some((session, row)) = state.chat_files.find_in(uid, Some(session), bare_id(id))? else {
        return Err("ファイルが見つかりません (会話が消えたか、期限切れです)".to_string().into());
    };
    if !is_file(&row) {
        return Err("このファイルは保存できません".to_string().into());
    }
    let source = state
        .chat_files
        .path_of(&session, &row.id)
        .ok_or_else(|| ToolError::from("ファイルの実体が見つかりません".to_string()))?;
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Chat);
    let written = state
        .app.files
        .create_unique(&ctx, folder.id, &row.name, crate::fsops::Origin::Kept(&source))
        .await
        .map_err(|error| error.to_string())?;
    let inode = written.inode;
    let path = state.app.metadata.full_path(inode.id).unwrap_or_else(|_| format!("{}/{}", parent_path.trim_end_matches('/'), inode.name));
    // The file as the chat's screen names one (a card's `uploaded`); `path` is what the save's own route answers.
    let mut row = app_file_row(&inode, &path, "");
    super::fs_helpers::say_kind_by_head(state, &inode, &mut row).await;
    Ok(row)
}

/// Why the screen's "save to folder" was not done.
#[derive(Debug)]
pub(crate) enum SaveRefusal {
    NotFound(String),
    BadRequest(String),
    Denied(String),
    Failed(String),
}

/// The screen's "save to folder": the file `id` into the folder at
/// `parent_path`, which the user chose in the picker and may write. What the
/// model's `save_chat_files` does at its card's click, for any file of the
/// user's conversations.
pub(crate) async fn save_to_folder(state: &ServerChat, uid: u32, session: &str, id: &str, parent_path: &str) -> Result<Value, SaveRefusal> {
    if state.chat_files.find_in(uid, Some(session), id).ok().flatten().is_none() {
        return Err(SaveRefusal::NotFound("Attachment not found".to_string()));
    }
    let path = normalize_virtual_path(if parent_path.trim().is_empty() { "/" } else { parent_path });
    let folder = resolve_inode_by_path(state, &path, uid).await.map_err(SaveRefusal::NotFound)?;
    if folder.kind != FileKind::Directory {
        return Err(SaveRefusal::BadRequest("The destination is not a folder".to_string()));
    }
    if !check_writable(&state.app, &folder, uid) {
        return Err(SaveRefusal::Denied("Write access denied".to_string()));
    }
    save_into(state, uid, session, id, &folder, &path).await.map_err(|error| SaveRefusal::Failed(error.message))
}

/// A conversation of `uid` for the tests: a user's message carrying `sent`
/// and the assistant's carrying `made` (name, MIME type, bytes), the bytes on
/// disk; the turn that stands for it, and the two ids.
#[cfg(test)]
pub(super) async fn test_conversation(
    state: &ServerChat,
    uid: u32,
    sent: (&str, &str, &[u8]),
    made: (&str, &str, &[u8]),
) -> (TurnRecord, String, String) {
    use crate::stores::ai_chat_store::{MessageRole, MessageStatus};
    let session = state.app.ai_chat_store.create_session(uid, None, None).unwrap().id;
    let (user_message, _) =
        state.app.ai_chat_store.append_message(&session, uid, MessageRole::User, "見て", None, MessageStatus::Complete, false).unwrap();
    let (assistant_message, _) =
        state.app.ai_chat_store.append_message(&session, uid, MessageRole::Assistant, "", None, MessageStatus::Streaming, false).unwrap();
    let kind = |mime: &str| if mime.starts_with("image/") { "image" } else if mime.starts_with("text/") { "text" } else { "document" };
    let sent_id = state.app.ai_chat_store.add_attachment(&user_message, 0, kind(sent.1), sent.0, sent.1, sent.2.len() as i64, false, None).unwrap();
    assert!(state.chat_files.write_bytes(&session, &sent_id, sent.2).await);
    let made_id = state.app.ai_chat_store.append_attachment(&assistant_message, kind(made.1), made.0, made.1, made.2.len() as i64).unwrap();
    assert!(state.chat_files.write_bytes(&session, &made_id, made.2).await);
    let turn = TurnRecord { session_id: session, assistant_message_id: assistant_message };
    (turn, sent_id, made_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    const OWNER: u32 = 2000;

    async fn conversation(state: &ServerChat, uid: u32) -> (TurnRecord, String, String) {
        test_conversation(state, uid, ("memo.txt", "text/plain", b"hello"), ("chart.png", "image/png", b"png")).await
    }

    /// A chat with a pool to write to, and the disk floor out of the way.
    fn chat() -> (ServerChat, std::path::PathBuf, crate::common::disk_floor::FloorForTest) {
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        (state, pool, crate::common::disk_floor::FloorForTest::set(1))
    }

    #[tokio::test]
    async fn a_file_of_the_conversation_is_found_by_its_id_with_or_without_the_head() {
        let (state, pool, _floor) = chat();
        let (turn, sent, made) = conversation(&state, OWNER).await;
        let session = Some(turn.session_id.as_str());
        let file = resolve(&state, OWNER, session, &reference(&sent)).unwrap();
        assert_eq!((file.name.as_str(), file.made_by), ("memo.txt", Maker::User));
        assert_eq!(std::fs::read(&file.path).unwrap(), b"hello");
        let file = resolve(&state, OWNER, session, &made).unwrap();
        assert_eq!((file.name.as_str(), file.made_by), ("chart.png", Maker::Assistant));
        let _ = std::fs::remove_dir_all(pool);
    }

    /// The door reads the conversation's own and no other: not another user's
    /// (not found), not the same user's other conversation, and with no
    /// conversation, none at all.
    #[tokio::test]
    async fn the_door_refuses_another_user_another_conversation_and_no_conversation() {
        let (state, pool, _floor) = chat();
        let (turn, sent, _) = conversation(&state, OWNER).await;
        let (other_turn, other_sent, _) = conversation(&state, OWNER).await;
        let session = Some(turn.session_id.as_str());
        assert!(resolve(&state, 3000, session, &sent).is_err(), "another user's");
        let error = resolve(&state, OWNER, session, &other_sent).unwrap_err();
        // The answer to another conversation's id is the answer to an id that never was: it
        // does not say the file exists (chat-file-isolation-2026-11-20.md C).
        assert!(error.contains("見つかりません") && !error.contains("この会話のファイルではありません"), "{error}");
        assert_eq!(error.message, resolve(&state, OWNER, session, "nope").unwrap_err().message.replace("nope", &other_sent), "alike");
        assert!(resolve(&state, OWNER, None, &sent).is_err(), "no conversation");
        assert!(resolve(&state, OWNER, Some(other_turn.session_id.as_str()), &sent).is_err(), "the other conversation");
        assert!(resolve(&state, OWNER, session, "nope").is_err());
        let _ = std::fs::remove_dir_all(pool);
    }

    #[tokio::test]
    async fn the_list_has_both_makers_and_leaves_out_a_searchs_thumbnails() {
        let (state, pool, _floor) = chat();
        let (turn, sent, made) = conversation(&state, OWNER).await;
        let thumbnail = state
            .app.ai_chat_store
            .append_attachment(&turn.assistant_message_id, "image", "search-thumbnail-1.webp", "image/webp", 3)
            .unwrap();
        state.chat_files.write_bytes(&turn.session_id, &thumbnail, b"x").await;
        let call = ToolCall { id: "c".into(), name: "list_chat_files".into(), arguments: json!({}) };
        let listed = list_chat_files(&state, OWNER, &call, 1, Some(&turn)).unwrap().content;
        assert!(listed.contains("memo.txt") && listed.contains("利用者の添付") && listed.contains(&reference(&sent)), "{listed}");
        assert!(listed.contains("chart.png") && listed.contains("AI が作成") && listed.contains(&reference(&made)), "{listed}");
        assert!(!listed.contains("search-thumbnail"), "{listed}");
        assert!(resolve(&state, OWNER, Some(&turn.session_id), &thumbnail).is_err(), "a thumbnail is no file of the conversation");
        assert!(!list_chat_files(&state, 3000, &call, 1, Some(&turn)).unwrap().content.contains("memo.txt"), "another user sees none");
        let _ = std::fs::remove_dir_all(pool);
    }

    #[tokio::test]
    async fn the_recent_note_names_the_earlier_files_and_not_this_turns() {
        let (state, pool, _floor) = chat();
        let (turn, sent, made) = conversation(&state, OWNER).await;
        let note = recent_note(&state, OWNER, &turn.session_id, std::slice::from_ref(&sent)).unwrap();
        assert!(note.contains(&reference(&made)) && !note.contains(&reference(&sent)), "{note}");
        assert!(recent_note(&state, OWNER, &turn.session_id, &[sent, made]).is_none());
        assert!(recent_note(&state, 3000, &turn.session_id, &[]).is_none(), "another user's conversation has none for them");
        let _ = std::fs::remove_dir_all(pool);
    }

    #[tokio::test]
    async fn a_text_file_is_read_and_a_recording_points_to_the_media_tools() {
        let (state, pool, _floor) = chat();
        let (turn, sent, _) = conversation(&state, OWNER).await;
        let file = resolve(&state, OWNER, Some(&turn.session_id), &sent).unwrap();
        assert_eq!(read_text(&file, 100).await.unwrap(), "hello");
        let recording = ChatFile { name: "talk.mp3".into(), mime: "audio/mpeg".into(), kind: "document".into(), ..file };
        let said = read_text(&recording, 100).await.unwrap();
        assert!(said.contains("media_transcript") && said.contains(&recording.reference()), "{said}");
        let _ = std::fs::remove_dir_all(pool);
    }

    #[test]
    fn a_video_without_sound_is_not_sent_to_the_transcript() {
        use super::super::media_kind::MediaKind;
        use crate::common::media_probe::MediaProbe;
        let silent = MediaProbe { duration: Some(3.0), video: Some((320, 240, "h264".into())), ..Default::default() };
        let said = media_pointer("clip.mp4", MediaKind::Video, "chat:file_1", Some(&silent));
        assert!(said.contains("音声がありません") && said.contains("video_frames に chat:file_1") && !said.contains("media_transcript に"), "{said}");
        let sound = MediaProbe { audio_codec: Some("aac".into()), ..silent.clone() };
        for probe in [Some(&sound), None] {
            let said = media_pointer("clip.mp4", MediaKind::Video, "chat:file_1", probe);
            assert!(said.contains("media_transcript / video_frames に chat:file_1") && !said.contains("音声がありません"), "{said}");
        }
        // A recording is never told it has no sound by this: it is the probe of a video that says so.
        assert!(media_pointer("a.mp3", MediaKind::Audio, "chat:file_2", Some(&MediaProbe::default())).contains("media_transcript に chat:file_2"));
    }

    /// A document of the conversation reads as its words; one that gives none
    /// is an error that does not repeat, not its bytes as text.
    #[tokio::test]
    async fn a_document_is_read_as_its_words() {
        let (state, pool, _floor) = chat();
        let docx = super::super::attachments::docx_saying("Hello chat docx");
        let (turn, sent, _) = test_conversation(&state, OWNER, ("memo.docx", "application/octet-stream", &docx), ("chart.png", "image/png", b"png")).await;
        let file = resolve(&state, OWNER, Some(&turn.session_id), &sent).unwrap();
        assert_eq!(read_text(&file, 100).await.unwrap(), "Hello chat docx");
        std::fs::write(&file.path, b"not a zip SECRETBYTES").unwrap();
        let error = read_text(&file, 100).await.unwrap_err();
        assert!(error.contains("文字を取り出せませんでした") && !error.contains("SECRETBYTES"), "{error}");
        assert_eq!(error.kind, Failure::Final);
        let _ = std::fs::remove_dir_all(pool);
    }

    /// The screen's "save to folder": the user's own attachment goes into the
    /// folder they chose, the conversation keeps its copy, a name that is
    /// taken gets a number, and another user's file or a folder they may not
    /// write is refused.
    #[tokio::test]
    async fn a_file_is_saved_into_a_chosen_folder_for_its_owner_only() {
        let (state, pool, _floor) = chat();
        let folder = state.app.files.mkdir(&crate::fsops::OpCtx::user(0, crate::fsops::Source::Web), ROOT_INODE, "docs", None).unwrap();
        state.app.metadata.update_inode(folder.id, &crate::common::metadata::InodeUpdate { owner_uid: Some(OWNER), ..Default::default() }).unwrap();
        let (turn, sent, _) = conversation(&state, OWNER).await;
        let saved = save_to_folder(&state, OWNER, &turn.session_id, &sent, "/docs").await.unwrap();
        assert_eq!(saved["path"], "/docs/memo.txt");
        let again = save_to_folder(&state, OWNER, &turn.session_id, &sent, "/docs").await.unwrap();
        assert_ne!(again["path"], "/docs/memo.txt", "the free name after it");
        assert!(state.app.metadata.lookup(folder.id, "memo.txt").unwrap().is_some());
        assert!(resolve(&state, OWNER, Some(&turn.session_id), &sent).is_ok(), "the conversation keeps its own");
        assert!(matches!(save_to_folder(&state, 3000, &turn.session_id, &sent, "/docs").await, Err(SaveRefusal::NotFound(_))), "another user's file");
        assert!(matches!(save_to_folder(&state, OWNER, &turn.session_id, &sent, "/docs/memo.txt").await, Err(SaveRefusal::BadRequest(_))), "not a folder");
        assert!(matches!(save_to_folder(&state, OWNER, &turn.session_id, &sent, "/nowhere").await, Err(SaveRefusal::NotFound(_))));
        let _ = std::fs::remove_dir_all(pool);
    }
}
