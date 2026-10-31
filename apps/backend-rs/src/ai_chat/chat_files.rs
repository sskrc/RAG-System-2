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
use crate::stores::ai_chat_store::{MessageRole, SessionFile};

/// The head of the name a tool is given in place of a path.
pub(super) const PREFIX: &str = "chat:";

/// The name the pictures of a web search's results are filed under; they are
/// the search's own thumbnails, not files of the conversation.
pub(super) const SEARCH_THUMBNAIL_PREFIX: &str = "search-thumbnail-";

/// How many of the files made or sent before this turn are named in the
/// turn's prompt; `list_chat_files` has them all.
const RECENT_FILES: usize = 12;

/// The most files `list_chat_files` names in one answer.
const LISTED_FILES: usize = 100;

/// Whose a file is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Maker {
    /// The user attached it.
    User,
    /// A tool made it for the conversation.
    Assistant,
}

impl Maker {
    fn label(self) -> &'static str {
        match self {
            Maker::User => "利用者の添付",
            Maker::Assistant => "AI が作成",
        }
    }
}

/// A file of the conversation, found and ready to read.
#[derive(Debug, Clone)]
pub(super) struct ChatFile {
    pub id: String,
    pub name: String,
    pub mime: String,
    /// `image`, `text` or `document`, as the conversation stores it.
    pub kind: String,
    pub size: u64,
    pub path: PathBuf,
    pub made_by: Maker,
}

impl ChatFile {
    /// How a tool names it, as the model is told.
    pub(super) fn reference(&self) -> String {
        reference(&self.id)
    }

    pub(super) fn extension(&self) -> String {
        file_ext_lower(&self.name)
    }
}

pub(super) fn reference(id: &str) -> String {
    format!("{PREFIX}{id}")
}

/// The id of a `chat:<id>` target; `None` for a path.
pub(super) fn reference_id(target: &str) -> Option<&str> {
    target.trim().strip_prefix(PREFIX).map(str::trim)
}

/// An id as the model may write it: with the head, or without.
pub(super) fn bare_id(id: &str) -> &str {
    reference_id(id).unwrap_or(id.trim())
}

/// Whether a row is a file of the conversation: not a search's thumbnail,
/// and not the marker a shared camera frame leaves.
fn is_file(row: &crate::stores::ai_chat_store::ChatAttachmentRow) -> bool {
    !(row.name.starts_with(SEARCH_THUMBNAIL_PREFIX) || row.mime == CAMERA_FRAME_MIME)
}

fn maker_of(role: MessageRole) -> Maker {
    if role == MessageRole::User {
        Maker::User
    } else {
        Maker::Assistant
    }
}

/// The file `id` of the conversation `session` that `uid` owns.
///
/// `session` is the conversation the call runs in. With none, only an upload
/// not yet sent with a message is found (the recording a message is about to
/// carry): a call that belongs to no conversation reads none of them. A file
/// of another conversation, even the same user's, is refused, and so is
/// another user's.
pub(super) fn resolve(state: &ChatContext, uid: u32, session: Option<&str>, id: &str) -> Result<ChatFile, ToolError> {
    let id = bare_id(id);
    if id.is_empty() {
        return Err("chat:<id> の id がありません".into());
    }
    let found = state.ai_chat_store.get_attachment(id, uid).map_err(|error| error.to_string())?;
    let Some((owner_session, row)) = found else {
        // Not on a message yet: the upload the next message carries.
        let staged = super::uploads::staged_upload(state, uid, id).ok_or_else(|| ToolError::from(format!("chat:{id} が見つかりません")))?;
        return Ok(ChatFile {
            id: id.to_string(),
            name: staged.name,
            mime: staged.mime,
            kind: "document".to_string(),
            size: staged.size,
            path: staged.path,
            made_by: Maker::User,
        });
    };
    if session != Some(owner_session.as_str()) {
        return Err(ToolError::final_error(format!("chat:{id} はこの会話のファイルではありません。list_chat_files で、この会話のファイルを確かめてください")));
    }
    if !is_file(&row) {
        return Err(ToolError::final_error(format!("chat:{id} は会話のファイルではありません")));
    }
    let path = state
        .storage
        .ai_chat_attachment_paths(&owner_session, &row.id)
        .into_iter()
        .find(|path| path.exists())
        .ok_or_else(|| ToolError::from(format!("chat:{id} の実体が見つかりません (会話のファイルは消えたか、期限切れです)")))?;
    let made_by = state
        .ai_chat_store
        .list_session_files(&owner_session, uid)
        .map_err(|error| error.to_string())?
        .into_iter()
        .find(|file| file.row.id == row.id)
        .map_or(Maker::Assistant, |file| maker_of(file.made_by));
    Ok(ChatFile { id: row.id, name: row.name, mime: row.mime, kind: row.kind, size: row.size.max(0) as u64, path, made_by })
}

/// The files of the conversation, newest first.
fn files_of(state: &ChatContext, uid: u32, session: &str) -> Result<Vec<SessionFile>, ToolError> {
    let mut files = state.ai_chat_store.list_session_files(session, uid).map_err(|error| error.to_string())?;
    files.retain(|file| is_file(&file.row));
    Ok(files)
}

/// What the files are, in a word.
fn kind_label(name: &str, mime: &str, kind: &str) -> &'static str {
    match super::media::media_kind_of(name, Some(mime)) {
        Some(super::media::MediaKind::Video) => "動画",
        Some(super::media::MediaKind::Audio) => "音声",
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
fn line_of(file: &SessionFile) -> String {
    format!(
        "- {} ({}, {}, {}) {}",
        file.row.name,
        kind_label(&file.row.name, &file.row.mime, &file.row.kind),
        size_label(file.row.size),
        maker_of(file.made_by).label(),
        reference(&file.row.id),
    )
}

/// The model's note of the files the conversation held before this turn: the
/// newest few, named by `chat:<id>`. Its own message ahead of the turn's, kept
/// out of the history, so what the earlier turns sent is not rewritten.
/// `None` when there are none.
pub(super) fn recent_note(state: &ChatContext, uid: u32, session: &str, this_turn: &[String]) -> Option<String> {
    let files = files_of(state, uid, session).ok()?;
    let before: Vec<&SessionFile> = files.iter().filter(|file| !this_turn.contains(&file.row.id)).collect();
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
pub(super) fn list_chat_files(state: &ChatContext, uid: u32, call: &ToolCall, step: usize, turn: Option<&TurnRecord>) -> Result<ToolResult, ToolError> {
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
        let bytes = super::fs_helpers::read_capped(&file.path, super::fs_helpers::read_tool_max_file_bytes())
            .await
            .map_err(ToolError::final_error)?;
        return super::attachments::document_words(&file.name, bytes, max_chars).await.map_err(ToolError::final_error);
    }
    let is_text = file.kind == "text"
        || file.mime.starts_with("text/")
        || crate::common::media_types::ext_info_at_async(&ext, &file.path)
            .await
            .is_some_and(crate::common::media_types::ExtInfo::is_text)
        || file.name.ends_with(".log")
        || file.name.ends_with(".json");
    if !is_text {
        if let Some(kind) = super::media::media_kind_of(&file.name, Some(&file.mime)) {
            return Ok(format!(
                "{} は{}のファイルです。中身は media_transcript{} に {} を渡すと読めます。",
                file.name,
                if kind == super::media::MediaKind::Video { "動画" } else { "音声" },
                if kind == super::media::MediaKind::Video { " / video_frames" } else { "" },
                file.reference(),
            ));
        }
        if file.kind == "image" || file.mime.starts_with("image/") {
            return Ok(format!("{} は画像です。中身は open_original_file に {} を渡すと見られます。", file.name, file.reference()));
        }
    }
    read_text_file_blocking(&file.path, max_chars).map_err(ToolError::from)
}

/// `open_original_file` for a file of the conversation: a picture is shown
/// to the model as a storage's picture is, the rest is read.
pub(super) async fn open_original(
    state: &ChatContext,
    uid: u32,
    file: &ChatFile,
    query: &str,
    max_chars: usize,
    models: &TurnModels,
    language: super::language::Language,
) -> Result<OriginalFileContent, ToolError> {
    if super::image_copy::can_copy(&file.extension()) {
        return Ok(super::fs_helpers::analyze_image_at(state, uid, &file.name, &file.path, &file.extension(), query, models, language).await?);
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
pub(super) async fn save_into(state: &ChatContext, uid: u32, id: &str, folder: &Inode, parent_path: &str) -> Result<Value, ToolError> {
    // Found as the owner's, wherever in their conversations it is: the user
    // chose the file and the folder on the screen, or a card named them.
    let Some((session, row)) = state.ai_chat_store.get_attachment(bare_id(id), uid).map_err(|error| error.to_string())? else {
        return Err("ファイルが見つかりません (会話が消えたか、期限切れです)".to_string().into());
    };
    if !is_file(&row) {
        return Err("このファイルは保存できません".to_string().into());
    }
    let source = state
        .storage
        .ai_chat_attachment_paths(&session, &row.id)
        .into_iter()
        .find(|path| path.exists())
        .ok_or_else(|| ToolError::from("ファイルの実体が見つかりません".to_string()))?;
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Chat);
    let written = state
        .files
        .create_unique(&ctx, folder.id, &row.name, crate::fsops::Origin::Kept(&source))
        .await
        .map_err(|error| error.to_string())?;
    let inode = written.inode;
    let path = state.metadata.full_path(inode.id).unwrap_or_else(|_| format!("{}/{}", parent_path.trim_end_matches('/'), inode.name));
    Ok(json!({ "path": path, "filename": inode.name, "uuid": inode.file_uuid, "size": inode.size, "is_dir": false }))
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
pub(crate) async fn save_to_folder(state: &ChatContext, uid: u32, id: &str, parent_path: &str) -> Result<Value, SaveRefusal> {
    if state.ai_chat_store.get_attachment(id, uid).ok().flatten().is_none() {
        return Err(SaveRefusal::NotFound("Attachment not found".to_string()));
    }
    let path = normalize_virtual_path(if parent_path.trim().is_empty() { "/" } else { parent_path });
    let folder = resolve_inode_by_path(state, &path, uid).await.map_err(SaveRefusal::NotFound)?;
    if folder.kind != FileKind::Directory {
        return Err(SaveRefusal::BadRequest("The destination is not a folder".to_string()));
    }
    if !check_writable(state, &folder, uid) {
        return Err(SaveRefusal::Denied("Write access denied".to_string()));
    }
    save_into(state, uid, id, &folder, &path).await.map_err(|error| SaveRefusal::Failed(error.message))
}

/// A conversation of `uid` for the tests: a user's message carrying `sent`
/// and the assistant's carrying `made` (name, MIME type, bytes), the bytes on
/// disk; the turn that stands for it, and the two ids.
#[cfg(test)]
pub(super) async fn test_conversation(
    state: &ChatContext,
    uid: u32,
    sent: (&str, &str, &[u8]),
    made: (&str, &str, &[u8]),
) -> (TurnRecord, String, String) {
    use crate::stores::ai_chat_store::MessageStatus;
    let session = state.ai_chat_store.create_session(uid, None, None).unwrap().id;
    let (user_message, user_seq) =
        state.ai_chat_store.append_message(&session, uid, MessageRole::User, "見て", None, MessageStatus::Complete, false).unwrap();
    let (assistant_message, _) =
        state.ai_chat_store.append_message(&session, uid, MessageRole::Assistant, "", None, MessageStatus::Streaming, false).unwrap();
    let kind = |mime: &str| if mime.starts_with("image/") { "image" } else if mime.starts_with("text/") { "text" } else { "document" };
    let sent_id = state.ai_chat_store.add_attachment(&user_message, 0, kind(sent.1), sent.0, sent.1, sent.2.len() as i64, false, None).unwrap();
    assert!(super::persistence::write_attachment_bytes(state, &session, &sent_id, sent.2).await);
    let made_id = state.ai_chat_store.append_attachment(&assistant_message, kind(made.1), made.0, made.1, made.2.len() as i64).unwrap();
    assert!(super::persistence::write_attachment_bytes(state, &session, &made_id, made.2).await);
    let turn = TurnRecord { session_id: session, assistant_message_id: assistant_message, user_seq, appending: false, auto_title: None };
    (turn, sent_id, made_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    const OWNER: u32 = 2000;

    async fn conversation(state: &ChatContext, uid: u32) -> (TurnRecord, String, String) {
        test_conversation(state, uid, ("memo.txt", "text/plain", b"hello"), ("chart.png", "image/png", b"png")).await
    }

    /// A chat with a pool to write to, and the disk floor out of the way.
    fn chat() -> (ChatContext, std::path::PathBuf, crate::common::disk_floor::FloorForTest) {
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
        assert!(error.contains("この会話のファイルではありません"), "{error}");
        assert_eq!(error.kind, Failure::Final);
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
            .ai_chat_store
            .append_attachment(&turn.assistant_message_id, "image", "search-thumbnail-1.webp", "image/webp", 3)
            .unwrap();
        super::super::persistence::write_attachment_bytes(&state, &turn.session_id, &thumbnail, b"x").await;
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
        let folder = state.files.mkdir(&crate::fsops::OpCtx::user(0, crate::fsops::Source::Web), ROOT_INODE, "docs", None).unwrap();
        state.metadata.update_inode(folder.id, &crate::common::metadata::InodeUpdate { owner_uid: Some(OWNER), ..Default::default() }).unwrap();
        let (turn, sent, _) = conversation(&state, OWNER).await;
        let saved = save_to_folder(&state, OWNER, &sent, "/docs").await.unwrap();
        assert_eq!(saved["path"], "/docs/memo.txt");
        let again = save_to_folder(&state, OWNER, &sent, "/docs").await.unwrap();
        assert_ne!(again["path"], "/docs/memo.txt", "the free name after it");
        assert!(state.metadata.lookup(folder.id, "memo.txt").unwrap().is_some());
        assert!(resolve(&state, OWNER, Some(&turn.session_id), &sent).is_ok(), "the conversation keeps its own");
        assert!(matches!(save_to_folder(&state, 3000, &sent, "/docs").await, Err(SaveRefusal::NotFound(_))), "another user's file");
        assert!(matches!(save_to_folder(&state, OWNER, &sent, "/docs/memo.txt").await, Err(SaveRefusal::BadRequest(_))), "not a folder");
        assert!(matches!(save_to_folder(&state, OWNER, &sent, "/nowhere").await, Err(SaveRefusal::NotFound(_))));
        let _ = std::fs::remove_dir_all(pool);
    }
}
