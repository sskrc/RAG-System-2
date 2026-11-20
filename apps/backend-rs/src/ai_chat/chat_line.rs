//! A user's line to the chat server, and what the user is told when the chat
//! server will not take a call (ai-chat-turns-s3-2026-11-13.md).
//!
//! Every call the chat makes for a user goes through the user's line: a turn,
//! its stream, the answers to its calls, a decision, the stop, a file put or
//! read. The line is the user's short token (`services::chat_server::UserLine`),
//! made by the app's token for that user alone. There is no call made for a user
//! under the app's own token: that token may name any user and touch any turn,
//! so a mistake here would cross users, where under the user's own token the
//! chat server refuses it.

use super::*;
use crate::services::chat_server::{Error as ChatError, UserLine};

/// The user `uid` as the chat server knows them: one user of ours is one end
/// user there, whichever conversation or browser.
pub(super) fn end_user_of(uid: u32) -> String {
    uid.to_string()
}

/// The line of `uid` to the chat server the settings name. The words of why not
/// when none is set: the app has no chat then.
pub(super) fn chat_line(state: &ServerChat, uid: u32) -> Result<UserLine, String> {
    let settings = state.settings.current();
    let Some(app) = crate::services::chat_server::configured(&state.app.clients, &settings) else {
        return Err("チャットサーバーがつながっていません。設定のチャットサーバーに URL とトークンの両方を入れてください。".to_string());
    };
    // The user's token is asked to skip confirmations only while the app's token
    // may, as the chat server last said (not known is no).
    let wants_skip = state.liveness.chat_server().skips_confirmation();
    Ok(UserLine::new(app, state.chat.user_tokens.clone(), &end_user_of(uid), wants_skip))
}

/// Fetches a file held on the chat server for `uid` (used during streaming before
/// `bring_in` copies the turn's files into local storage at `turn_end`).
pub(crate) async fn fetch_server_file(
    state: &ServerChat,
    uid: u32,
    file_id: &str,
    max_bytes: usize,
) -> Option<Vec<u8>> {
    if !file_id.starts_with("file_") {
        return None;
    }
    let line = chat_line(state, uid).ok()?;
    let id = file_id.to_string();
    line.call(|server| {
        let id = id.clone();
        async move { server.file_content(&id, max_bytes).await }
    })
    .await
    .ok()
}

/// The user's sessions ended everywhere (a forced logout, a user who left the
/// directory): their short token is kept here no longer, and every short token
/// of theirs is revoked at the chat server, which stops a turn of theirs that
/// is still running there before its next step (the turns this server knows of
/// are stopped by their own stop: `ServerState::stop_turns_of`). The other
/// users' tokens stay.
pub(crate) fn end_line_of(state: &ServerChat, uid: u32) {
    let end_user = end_user_of(uid);
    state.chat.user_tokens.forget(&end_user);
    let settings = state.settings.current();
    let Some(app) = crate::services::chat_server::configured(&state.app.clients, &settings) else {
        return;
    };
    let Ok(runtime) = tokio::runtime::Handle::try_current() else {
        return;
    };
    runtime.spawn(async move {
        match app.revoke_session_tokens(&end_user).await {
            Ok(revoked) if revoked > 0 => tracing::info!(source = "API", uid, revoked, "revoked the chat server's short tokens of a user whose sessions ended"),
            Ok(_) => {}
            Err(error) => tracing::warn!(%error, uid, "AI chat: the chat server's short tokens of a user whose sessions ended were not revoked"),
        }
    });
}

/// What the user is told of a call the chat server did not take: the server's
/// own code, in words. Never its address, and nothing the server said besides
/// the code (a code is a short word: `services::chat_server::Error`).
pub(super) fn chat_trouble(error: &ChatError) -> String {
    let code = error.code().unwrap_or_default();
    match code {
        "model_not_found" => "選んだモデルがチャットサーバーにありません。モデルを選び直してください。".to_string(),
        "model_down" => "モデルがいま使えません。しばらくしてからもう一度送ってください。".to_string(),
        "busy" | "too_many_running" | "rate_limited" | "uploads_busy" => format!("チャットサーバーが混み合っています ({code})。しばらくしてからもう一度送ってください。"),
        "too_many_session_tokens" => "利用者ごとのトークンが、チャットサーバーの上限まで作られています (too_many_session_tokens)。しばらくしてからもう一度送ってください。".to_string(),
        "router_unavailable" => "チャットサーバーが AI-Router からまだ答えを得ていません (router_unavailable)。しばらくしてからもう一度送ってください。".to_string(),
        "router_token_missing" | "router_token_refused" | "connection_not_allowed" | "connection_not_configured" => {
            format!("チャットサーバーの側で、このサーバーのトークンにモデルの接続が用意されていません ({code})。チャットサーバーの運用者に確かめてください。")
        }
        "approval_mode_not_allowed" => "このサーバーのチャットサーバーのトークンは、確認を省くことを許していません (approval_mode_not_allowed)。".to_string(),
        "session_token_not_allowed" | "end_user_mismatch" | "narrowing_widens" | "invalid_session_token_request" | "invalid_end_user" | "invalid_ttl" => {
            format!("チャットサーバーが利用者ごとのトークンを受け付けませんでした ({code})。")
        }
        "files_not_allowed" | "files_full" | "file_too_large" => format!("チャットサーバーの置き場にファイルを置けません ({code})。"),
        _ if error.is_invalid_token() => "チャットサーバーがこのサーバーのトークンを受け付けません。設定のチャットサーバーを確かめてください。".to_string(),
        _ if error.is_unreachable() => "チャットサーバーに届きません。チャットサーバーが動いているか確かめてください。".to_string(),
        "" => match error.status() {
            Some(status) => format!("チャットサーバーが要求を受け付けませんでした (HTTP {status})。"),
            None => "チャットサーバーの答えを読めませんでした。チャットサーバーのバージョンを確かめてください。".to_string(),
        },
        code => format!("チャットサーバーが要求を受け付けませんでした ({code})。"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn status(status: u16, code: &str) -> ChatError {
        ChatError::Status { status, code: code.to_string(), retry_after_seconds: None }
    }

    /// The words are of the server's code, and hold neither an address nor what
    /// the connection said.
    #[test]
    fn the_words_are_the_codes_and_never_an_address() {
        assert!(chat_trouble(&status(404, "model_not_found")).contains("選び直して"));
        assert!(chat_trouble(&status(503, "model_down")).contains("しばらく"));
        assert!(chat_trouble(&status(403, "approval_mode_not_allowed")).contains("approval_mode_not_allowed"));
        assert!(chat_trouble(&status(401, "invalid_token")).contains("トークンを受け付けません"));
        assert!(chat_trouble(&status(418, "some_new_code")).contains("some_new_code"));
        assert!(chat_trouble(&status(502, "")).contains("HTTP 502"));
        let unreachable = chat_trouble(&ChatError::Unreachable("error sending request for url (https://chat.example.com/k-KEY/v1/turns): connection refused".to_string()));
        assert!(unreachable.contains("届きません") && !unreachable.contains("chat.example.com") && !unreachable.contains("KEY"), "{unreachable}");
        let unreadable = chat_trouble(&ChatError::Unreadable("expected value at line 1 of https://chat.example.com/k-KEY".to_string()));
        assert!(!unreadable.contains("KEY"), "{unreadable}");
    }

    /// With no chat server set there is no line, and the words say what to set.
    #[tokio::test]
    async fn without_a_chat_server_there_is_no_line() {
        let state = crate::api::test_support::test_chat();
        let words = chat_line(&state, 12000).unwrap_err();
        assert!(words.contains("URL とトークンの両方"), "{words}");
        state.app.settings.save(&crate::common::settings::SettingsLayer { ai_chat_token: Some(crate::services::chat_server::testing::APP_TOKEN.to_string()), ..Default::default() }).unwrap();
        assert!(chat_line(&state, 12000).is_err(), "a token alone is no chat server");
    }
}
