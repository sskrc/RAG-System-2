//! A message of the user's edited and sent again is a new version beside the
//! old one (chat-message-edit-branch-2026-11-30.md): the line the conversation
//! shows goes on from the new version, and the old one, with what followed it,
//! is set aside, to be picked again.

use super::*;

/// The edited message `edit_of` of `uid`'s conversation `session_id`, as its
/// new version is sent: where it stands (`seq`; the turn's history is what
/// comes before it) and its files, staged again as if sent ahead, so the new
/// version carries them to the model as the first one did. A camera frame was
/// never kept and goes with nothing. `None` when `edit_of` is no message of the
/// user's on the line.
pub(super) async fn edited_message(state: &ServerChat, uid: u32, session_id: &str, edit_of: &str) -> Result<Option<(i64, Vec<ChatAttachment>)>, String> {
    let Some((seq, files)) = state.app.ai_chat_store.version_target(session_id, uid, edit_of).map_err(|error| error.to_string())? else {
        return Ok(None);
    };
    let mut carried = Vec::new();
    for file in files {
        if file.mime == CAMERA_FRAME_MIME {
            continue;
        }
        let Some(path) = state.app.storage.ai_chat_attachment_paths(session_id, &file.id).into_iter().find(|path| path.exists()) else {
            tracing::warn!(id = %file.id, "AI chat: an edited message's file is gone");
            continue;
        };
        let upload_id = super::uploads::stage_again(&state.app.storage, uid, &path, &file.name, &file.mime).await?;
        carried.push(ChatAttachment {
            kind: file.kind.clone(),
            name: file.name.clone(),
            mime: file.mime.clone(),
            size: usize::try_from(file.size).unwrap_or(0),
            upload_id: Some(upload_id),
            ..Default::default()
        });
    }
    Ok(Some((seq, carried)))
}

/// Why a version was not picked.
#[derive(Debug)]
pub(crate) enum VersionRefusal {
    /// The conversation is answering: what it writes belongs to the line it began on.
    Busy,
    /// No such version, or not one whose place is on the line.
    Refused(String),
}

/// The version `chosen` of a message of the user's put back on the line of
/// `uid`'s conversation `session_id` (`AiChatStore::switch_version`), while
/// the conversation is held as a turn holds it, so no turn writes to the line
/// being changed. `false` when it was on the line already.
pub(crate) fn switch_version(state: &ServerChat, uid: u32, session_id: &str, chosen: &str) -> Result<bool, VersionRefusal> {
    let limits = TurnLimits::of(&state.settings.current());
    let _held = SessionTurnGuard::acquire_within(&state.chat.active_turns, Some(session_id), uid, limits).map_err(|_| VersionRefusal::Busy)?;
    state.app.ai_chat_store.switch_version(session_id, uid, chosen).map_err(|error| VersionRefusal::Refused(error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stores::ai_chat_store::{MessageRole, MessageStatus};

    /// The edited message's files go with its new version, staged again with the
    /// same bytes; a message that is not the user's on the line is no edit.
    #[tokio::test]
    async fn an_edited_messages_files_go_with_its_new_version() {
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let store = &state.app.ai_chat_store;
        let session = store.create_session(1000, None, None).unwrap().id;
        let (asked, seq) = store.append_message(&session, 1000, MessageRole::User, "見て", None, MessageStatus::Complete, false).unwrap();
        let (answered, _) = store.append_message(&session, 1000, MessageRole::Assistant, "はい", None, MessageStatus::Complete, false).unwrap();
        let deck = b"PK\x03\x04 deck".to_vec();
        let mime = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
        let id = store.add_attachment(&asked, 0, "document", "plan.pptx", mime, deck.len() as i64, false, None).unwrap();
        assert!(state.chat_files.write_bytes(&session, &id, &deck).await);

        let (at, files) = edited_message(&state, 1000, &session, &asked).await.unwrap().expect("the user's message on the line");
        assert_eq!(at, seq);
        assert_eq!(files.len(), 1);
        assert_eq!((files[0].kind.as_str(), files[0].name.as_str(), files[0].mime.as_str()), ("document", "plan.pptx", mime));
        let staged = super::super::uploads::staged_upload(&state.app.storage, 1000, files[0].upload_id.as_deref().unwrap()).expect("staged");
        assert_eq!(std::fs::read(&staged.path).unwrap(), deck);
        assert_eq!(staged.name, "plan.pptx");

        assert!(edited_message(&state, 1000, &session, &answered).await.unwrap().is_none(), "an answer");
        assert!(edited_message(&state, 2000, &session, &asked).await.unwrap().is_none(), "another user's");
        let _ = std::fs::remove_dir_all(pool);
    }
}
