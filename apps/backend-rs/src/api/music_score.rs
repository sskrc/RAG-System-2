//! `POST …/music/score/render`: a score in YuE2's ABC dialect as the score
//! viewer draws it — its MusicXML, its summary, or why it is not one — from
//! the text it is sent, kept nowhere (yue2-music-backends-2026-10-29.md §6).
//!
//! The viewer sends the text as it stands in its editor, so an edit is drawn
//! before it is saved. The dialect is read by `common::music_score` alone:
//! what the viewer draws is what the engines will be sent, and a problem
//! shows at the line the tools would report it at.
//!
//! A signed-in user reaches it under `/api/fs`, a share's visitor under the
//! share's root (`file_access::Reader`: a share that is open and unlocked),
//! as a file's own routes are: a visitor opens a shared score in the same
//! viewer. The text is the caller's own and nothing is read or kept, so the
//! share opens no file to it; the work is bounded by the length and runs in
//! a heavy-read slot, counted against the address and the share like an
//! archive's listing.

use crate::api::error::{AppError, ErrorCode};
use crate::api::file_access::Reader;
use crate::common::music_score::{self, Problem, Summary};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::{Deserialize, Serialize};

/// The longest score drawn, in characters: the longest an engine is sent.
pub const MAX_SCORE_CHARS: usize = crate::common::ai_service_client::heavy::SCORE_MAX_CHARS;

/// The request's body at most: the text with every character escaped
/// (`\u0001`, six bytes), and the field around it.
pub const BODY_LIMIT: usize = 6 * MAX_SCORE_CHARS + 1024;

#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ScoreRenderRequest {
    /// The score's text; the lines before `X:` (a score's request) are skipped.
    pub abc: String,
}

/// What the viewer draws: the score, or why there is none.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ScoreRender {
    /// MusicXML 4.0 (P1 the vocal melody with its chords, P2 the
    /// instrumental one); `None` when the text is not a score of the dialect.
    pub musicxml: Option<String>,
    pub summary: Option<Summary>,
    /// Why it is not (at most fifty, each where it is); empty when it is.
    pub problems: Vec<Problem>,
}

impl ScoreRender {
    /// The answer for `text`.
    pub fn of(text: &str) -> Self {
        match music_score::parse(text) {
            Ok(score) => Self { musicxml: Some(score.to_musicxml()), summary: Some(score.summary()), problems: Vec::new() },
            Err(problems) => Self { musicxml: None, summary: None, problems },
        }
    }
}

/// `POST /api/fs/music/score/render` and
/// `/api/v1/public/shares/:token/music/score/render` `{abc}` →
/// [`ScoreRender`]. A text that is no score is answered 200 with its
/// problems, which the viewer lists; one past [`MAX_SCORE_CHARS`] is 413.
pub async fn render(_reader: Reader, Json(request): Json<ScoreRenderRequest>) -> Response {
    let chars = request.abc.chars().count();
    if chars > MAX_SCORE_CHARS {
        return AppError::coded(
            StatusCode::PAYLOAD_TOO_LARGE,
            ErrorCode::PayloadTooLarge,
            format!("the score is {chars} characters; at most {MAX_SCORE_CHARS}"),
        )
        .into_response();
    }
    let Some(slot) = crate::common::heavy_read::enter().await else {
        return AppError::from(crate::common::heavy_read::Busy).into_response();
    };
    let drawn = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        ScoreRender::of(&request.abc)
    })
    .await;
    match drawn {
        Ok(drawn) => Json(drawn).into_response(),
        Err(error) => AppError::internal(format!("drawing the score failed: {error}")).into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::ai_service_client::mock::SAMPLE_SCORE;
    use axum::body::{to_bytes, Body};
    use axum::http::Request;
    use tower::ServiceExt;

    async fn answer(response: Response) -> (StatusCode, serde_json::Value) {
        let status = response.status();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null))
    }

    async fn as_owner(text: &str) -> (StatusCode, serde_json::Value) {
        answer(render(Reader::Owner { uid: 1000 }, Json(ScoreRenderRequest { abc: text.to_string() })).await).await
    }

    async fn posted(state: &std::sync::Arc<crate::api::ApiState>, path: &str, text: &str) -> (StatusCode, serde_json::Value) {
        let request = Request::post(path)
            .header("content-type", "application/json")
            .body(Body::from(serde_json::json!({ "abc": text }).to_string()))
            .unwrap();
        answer(crate::api::build_router(state.clone()).oneshot(request).await.unwrap()).await
    }

    #[tokio::test]
    async fn a_score_is_drawn_with_its_summary() {
        let (status, json) = as_owner(&format!("% rag-music engine: music-gen\n% rag-music seed: 7\n{SAMPLE_SCORE}")).await;
        assert_eq!(status, StatusCode::OK);
        let xml = json["musicxml"].as_str().unwrap();
        assert!(xml.contains("<score-partwise"), "{xml}");
        assert_eq!(json["summary"]["bars"], 4);
        assert_eq!(json["summary"]["tempo_bpm"], 96);
        assert_eq!(json["summary"]["chords"], serde_json::json!(["C", "G", "F"]));
        assert_eq!(json["summary"]["sections"][0]["name"], "verse");
        assert_eq!(json["problems"], serde_json::json!([]));
    }

    #[tokio::test]
    async fn a_broken_score_is_answered_with_its_problems_and_nothing_to_draw() {
        // Bar 2 of Vocal is one sixteenth short; the request's two lines count.
        let broken = SAMPLE_SCORE.replace("D4F4G8", "D4F4G7");
        let (status, json) = as_owner(&format!("% rag-music engine: music-gen\n% rag-music seed: 7\n{broken}")).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(json["musicxml"], serde_json::Value::Null);
        assert_eq!(json["summary"], serde_json::Value::Null);
        let problem = &json["problems"][0];
        assert_eq!(problem["voice"], "Vocal");
        assert_eq!(problem["bar"], 2);
        assert_eq!(problem["line"], 2 + 11);
        assert!(problem["message"].as_str().is_some_and(|message| !message.is_empty()), "{problem}");
        let (status, json) = as_owner("not a score").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(json["problems"][0]["code"], "header");
    }

    #[tokio::test]
    async fn a_score_longer_than_an_engine_takes_is_refused() {
        let at_most = format!("{SAMPLE_SCORE}{}", "%".repeat(MAX_SCORE_CHARS - SAMPLE_SCORE.chars().count()));
        assert_eq!(as_owner(&at_most).await.0, StatusCode::OK);
        let (status, json) = as_owner(&format!("{at_most}%")).await;
        assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(json["error"], "payload_too_large");
        // Counted in characters, not bytes.
        assert_eq!(as_owner(&"あ".repeat(MAX_SCORE_CHARS)).await.0, StatusCode::OK);
    }

    /// As the other routes of `/api/fs`: no session, no answer. A share's
    /// visitor is answered under a share that is open, and only there.
    #[tokio::test]
    async fn only_a_signed_in_user_or_a_share_s_visitor_is_answered() {
        let state = crate::api::test_support::test_state();
        state
            .settings
            .save(&crate::common::settings::SettingsLayer { auth_enabled: Some(true), ..Default::default() })
            .unwrap();
        let (status, json) = posted(&state, "/api/fs/music/score/render", SAMPLE_SCORE).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(json["musicxml"], serde_json::Value::Null);
        let (status, _) = posted(&state, "/api/v1/public/shares/nobody/music/score/render", SAMPLE_SCORE).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        use crate::common::inode::FileKind;
        use crate::common::metadata::ROOT_INODE;
        let folder = crate::api::test_support::make_inode(2, ROOT_INODE, "songs", FileKind::Directory, 1000);
        state.metadata.save_inode(std::sync::Arc::new(folder)).unwrap();
        state.metadata.link_child(ROOT_INODE, "songs", 2).unwrap();
        state
            .system
            .create_share(crate::common::metadata::Share {
                token: "tok".into(),
                target: crate::common::metadata::ShareTarget::Tree(2),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: false,
                allow_photo_mode: false,
            })
            .unwrap();
        let (status, json) = posted(&state, "/api/v1/public/shares/tok/music/score/render", SAMPLE_SCORE).await;
        assert_eq!(status, StatusCode::OK);
        assert!(json["musicxml"].as_str().is_some_and(|xml| xml.contains("<score-partwise")));
    }
}
