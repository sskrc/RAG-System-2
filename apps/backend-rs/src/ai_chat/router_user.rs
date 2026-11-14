//! AI-Router, as one user of ours asks it: voice input (`voice`) and the words a
//! picture is described in (`router_vision`). These are AI-Router's own services,
//! asked with the app's token for AI-Router; the chat's turns are not here (they
//! run on the chat server: `chat_turn`, ai-chat-turns-s3-2026-11-13.md).
//!
//! One user is one end user to the router: the call names them in `X-AI-End-User`
//! (`EndUser`), and the router gives each user a turn in its queue (the compatible
//! chat; transcription takes the header and does not read it). There is no token of a
//! user's own: AI-Router makes none since the chat left it, and the app's token is
//! the only one asked with (ai-router-end-user-s2a-2026-11-14.md).

use super::*;
use crate::services::ai_router::EndUser;
use ai_router_client::{Error as RouterError, RouterClient};

/// AI-Router, as the user `uid` is to ask it: a client that names `uid`, and no
/// one else, in every call. It is made for this one call and not kept, and a call is
/// given its own `uid` (never one a caller before it had). The words of why not when
/// there is none to ask.
pub(super) fn router_line(state: &ServerChat, uid: u32) -> Result<RouterClient, String> {
    let settings = state.settings.current();
    let user = EndUser::of_uid(uid).map_err(|why| {
        tracing::warn!(why, uid, "AI chat: the user's name for AI-Router was refused by our own rule");
        "AI-Router に伝える利用者の名を作れませんでした。".to_string()
    })?;
    match crate::services::ai_router::router_client_for(&settings.ai_router_url, &settings.ai_router_token, &user) {
        Ok(Some(client)) => Ok(client),
        Ok(None) => Err("AI-Router がつながっていません。設定の AI-Router に URL とトークンを入れてください。".to_string()),
        Err(error) => {
            tracing::warn!(%error, uid, "AI chat: no client could be made for AI-Router");
            Err("AI-Router に頼む接続を作れませんでした。".to_string())
        }
    }
}

/// What the user is told of a call the router did not take: the router's own
/// code, in words, never its address or a token.
///
/// The limits that answer `429` are the app token's (`rate_per_minute` and the
/// calls running at once), shared by every user of this server: a user does not have one
/// of their own at the router. So the words say the server's, not the user's.
pub(super) fn router_trouble(error: &RouterError) -> String {
    match error.code() {
        Some("model_not_found") => "選んだモデルが AI-Router にありません。".to_string(),
        Some("model_down") | Some("rows_busy") | Some("model_busy") => "モデルがいま使えません。しばらくしてからもう一度送ってください。".to_string(),
        Some("busy") => "AI-Router が混み合っています。しばらくしてからもう一度送ってください。".to_string(),
        Some(code @ ("too_many_running" | "rate_limited" | "queue_full")) => {
            format!("このサーバーの AI-Router への要求が、AI-Router の上限に達しています ({code})。しばらくしてからもう一度送ってください。")
        }
        Some("service_not_allowed") => "このトークンでは、この機能は使えません (AI-Router のトークンの方針)。".to_string(),
        Some("invalid_end_user") => "AI-Router が、この利用者の名を受け付けませんでした (invalid_end_user)。AI-Router のバージョンを確かめてください。".to_string(),
        _ if error.is_invalid_token() => "AI-Router がこのサーバーのトークンを受け付けません。設定の AI-Router を確かめてください。".to_string(),
        _ if error.is_unreachable() => "AI-Router に届きません。AI-Router が動いているか確かめてください。".to_string(),
        // The router's code when it is a short word, else the status: the client's own text is not shown (it can carry what the connection said).
        _ => match (error.code().filter(|code| code.len() <= 64 && code.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')), error.status()) {
            (Some(code), _) => format!("AI-Router が要求を受け付けませんでした ({code})。"),
            (None, Some(status)) => format!("AI-Router が要求を受け付けませんでした (HTTP {status})。"),
            (None, None) => "AI-Router の答えを読めませんでした。AI-Router のバージョンを確かめてください。".to_string(),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn status(status: u16, code: &str) -> RouterError {
        RouterError::Status { status, code: code.to_string(), retry_after_seconds: None }
    }

    /// The words are of the router's code, and hold neither an address, nor what the
    /// connection said, nor a word the router made up past a short code.
    #[test]
    fn the_words_are_the_routers_codes_and_never_an_address() {
        for code in ["too_many_running", "rate_limited", "queue_full"] {
            let words = router_trouble(&status(429, code));
            assert!(words.contains(code) && words.contains("上限") && words.contains("しばらく") && words.contains("このサーバー"), "{words}");
        }
        assert!(router_trouble(&status(404, "model_not_found")).contains("モデルが AI-Router にありません"));
        assert!(router_trouble(&status(503, "model_busy")).contains("しばらく"));
        assert!(router_trouble(&status(400, "invalid_end_user")).contains("invalid_end_user"));
        assert!(router_trouble(&status(401, "invalid_token")).contains("トークンを受け付けません"));
        assert!(router_trouble(&status(418, "some_new_code")).contains("some_new_code"));
        assert!(router_trouble(&status(502, "")).contains("HTTP 502"));
        let unreachable = router_trouble(&RouterError::Unreachable("error sending request for url (https://router.example.com/k-KEY/v1/x): connection refused".to_string()));
        assert!(unreachable.contains("届きません") && !unreachable.contains("router.example.com") && !unreachable.contains("KEY"), "{unreachable}");
        let unreadable = router_trouble(&RouterError::Unreadable("expected value at line 1 of https://router.example.com/k-KEY".to_string()));
        assert!(!unreadable.contains("KEY") && !unreadable.contains("example.com"), "{unreadable}");
        let made_up = router_trouble(&status(418, "see https://router.example.com/k-KEY for why"));
        assert!(made_up.contains("HTTP 418") && !made_up.contains("KEY"), "{made_up}");
    }

    /// With no router set there is no line; with one there is, and it does not print the token.
    #[test]
    fn a_line_needs_an_address_and_a_token_and_does_not_show_the_token() {
        let state = crate::api::test_support::test_chat();
        assert!(router_line(&state, 1000).unwrap_err().contains("つながっていません"));
        let set = |url: &str, token: &str| {
            state.app.settings.save(&crate::common::settings::SettingsLayer { ai_router_url: Some(url.to_string()), ai_router_token: Some(token.to_string()), ..Default::default() }).unwrap();
        };
        set("http://127.0.0.1:1", "  ");
        assert!(router_line(&state, 1000).is_err(), "no token");
        set("http://127.0.0.1:1", "air_a_secret_token");
        let line = router_line(&state, 1000).unwrap();
        assert!(!format!("{line:?}").contains("air_a_secret_token"));
    }
}
