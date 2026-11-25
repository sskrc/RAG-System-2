//! The user's line to the turn engine, and what the user is told when the
//! engine will not take a call (ai-chat-move-back-2026-11-20.md C2).
//!
//! Every call the chat makes for a user goes through the user's line
//! (`turns::engine::ChatLine`): a turn, its stream, the answers to its calls, a
//! decision, the stop, a file put or read. The line is the logged-in user's and
//! no one else's: the engine is in this process, so there is no token to make
//! and nothing to cross a network with.

use super::*;
use crate::ai_chat::turns::engine::{ChatLine, Error as ChatError};

/// The line of `uid` to the engine, for the conversation `conversation` ('' when
/// none is known yet). The words of why not when the engine did not start.
pub(super) fn chat_line(state: &ServerChat, uid: u32, conversation: &str) -> Result<ChatLine, String> {
    #[cfg(test)]
    if let Some(line) = state.chat.scripted.lock().clone() {
        return Ok(ChatLine::new(line));
    }
    let Some(engine) = state.engine.as_ref() else {
        return Err("チャットのエンジンを起動できませんでした。バックエンドのログを確かめてください。".to_string());
    };
    Ok(engine.line(uid, conversation))
}

/// Fetches a file held by the turn engine for `uid` in the conversation `session_id` (never another
/// conversation's: the engine finds a file by its owner and its conversation both; used during streaming before
/// `bring_in` copies the turn's files into local storage at `turn_end`). Any id: a file a tool made is `file_*`,
/// a search's thumbnail a uuid of its own (chat-search-thumbnails-2026-11-25.md).
pub(crate) async fn fetch_server_file(
    state: &ServerChat,
    uid: u32,
    session_id: &str,
    file_id: &str,
    max_bytes: usize,
) -> Option<Vec<u8>> {
    if session_id.trim().is_empty() {
        return None;
    }
    let line = chat_line(state, uid, session_id).ok()?;
    line.file_content(file_id, max_bytes).await.ok()
}

/// What the user is told of a call the engine did not take: its code, in words.
pub(super) fn chat_trouble(error: &ChatError) -> String {
    let code = error.code().unwrap_or_default();
    match code {
        "model_not_found" => "選んだモデルがありません。モデルを選び直してください。".to_string(),
        "model_down" => "モデルがいま使えません。しばらくしてからもう一度送ってください。".to_string(),
        "busy" | "too_many_running" | "rate_limited" | "uploads_busy" => format!("チャットが混み合っています ({code})。しばらくしてからもう一度送ってください。"),
        "router_unavailable" => "AI-Router からまだ答えを得ていません (router_unavailable)。しばらくしてからもう一度送ってください。".to_string(),
        "router_token_missing" | "router_token_refused" | "connection_not_allowed" | "connection_not_configured" => {
            format!("モデルの接続が用意されていません ({code})。設定の AI-Router (URL とトークン) を確かめてください。")
        }
        "approval_mode_not_allowed" => "確認を省くことは、この設定では許していません (approval_mode_not_allowed)。".to_string(),
        "files_not_allowed" | "files_full" | "file_too_large" => format!("チャットのファイルの置き場にファイルを置けません ({code})。"),
        "" => "チャットの答えを読めませんでした。".to_string(),
        code => format!("チャットが要求を受け付けませんでした ({code})。"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn refused(code: &'static str) -> ChatError {
        ChatError::Refused(crate::ai_chat::turns::refusal::Refusal::new(code))
    }

    /// The words are of the engine's code, and hold nothing but the code.
    #[test]
    fn the_words_are_the_codes() {
        assert!(chat_trouble(&refused("model_not_found")).contains("選び直して"));
        assert!(chat_trouble(&refused("model_down")).contains("しばらく"));
        assert!(chat_trouble(&refused("approval_mode_not_allowed")).contains("approval_mode_not_allowed"));
        assert!(chat_trouble(&refused("some_new_code")).contains("some_new_code"));
        assert!(!chat_trouble(&ChatError::Unreadable("https://secret.example/key".to_string())).contains("secret"));
    }
}
