//! `POST files/:uuid/subtitle-translate`: a video's subtitles in another
//! language, a batch of sentences at a time (`services::subtitle_translate`,
//! chat-features-2026-10-22.md I).
//!
//! The file is the route's and read through `FileAccess`; the body names a
//! language and a range of cues, and the cues themselves are the file's own
//! stored transcription, read here and joined into sentences (units). The
//! answer is a stream of JSON lines, one per batch of units as soon as it is
//! translated (each unit is told by the number of its first cue, `index`, and
//! its last, `last`, and covers their time), then `{"done": true}`; an error
//! ends it with `{"error": "..."}` (the status was sent already).
//! A dub asks for the same with `purpose: "dub"`: the lines are made to be
//! spoken in the room each unit has (the unit carries it as `room`), and only
//! into a language the speech engine has a voice for. A subtitle's
//! translation is as it was.
//! Nothing is stored. A translation spends the server's model, so it is the
//! signed-in user's: a share's visitor is refused, and each user has one
//! running at a time of a kind (a dub's and the subtitles' at once). A
//! caller that goes away ends it at once: the model is not waited on and the
//! user's place is free for the next request.

use crate::api::error::{AppError, ErrorCode};
use crate::api::file_access::FileAccess;
use crate::services::subtitle_translate as translate;
use axum::body::Body;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

/// The most cues one request asks for.
const MAX_REQUEST_CUES: usize = 100;

/// What the translation is for.
#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Purpose {
    #[default]
    Subtitle,
    Dub,
}

#[derive(Debug, Deserialize)]
pub struct TranslateRequest {
    /// A subtitle (the default) or a dub.
    #[serde(default)]
    pub purpose: Purpose,
    /// A tag of `translate::language_name`.
    pub lang: String,
    /// The first cue (the cues in time order): the answer starts at the unit
    /// that has it, or the first after it.
    #[serde(default)]
    pub from: usize,
    /// Instead of `from`: the playback time in seconds. The first unit is
    /// the first one that has not ended by then, so a player that seeked
    /// needs no cue numbers.
    #[serde(default)]
    pub at: Option<f64>,
    /// How many cues, at most [`MAX_REQUEST_CUES`]: whole units are taken
    /// until the count is reached.
    pub count: usize,
}

fn line(value: &Value) -> Result<axum::body::Bytes, std::io::Error> {
    Ok(axum::body::Bytes::from(format!("{value}\n")))
}

pub async fn translate_subtitles(
    State(state): State<Arc<super::ApiState>>,
    access: FileAccess,
    Json(request): Json<TranslateRequest>,
) -> Response {
    if access.shared().is_some() {
        return AppError::forbidden("Subtitles are translated for signed-in users only").into_response();
    }
    let Some(language) = translate::language_name(&request.lang) else {
        return AppError::bad_request("lang is not one of the offered languages").into_response();
    };
    if request.count == 0 || request.count > MAX_REQUEST_CUES {
        return AppError::bad_request(format!("count is 1..={MAX_REQUEST_CUES}")).into_response();
    }
    if request.purpose == Purpose::Dub {
        // Only into a language a voice speaks (the primary tag of both).
        let engine = state.speech.engine(&state);
        if !engine.available {
            return AppError::coded(StatusCode::SERVICE_UNAVAILABLE, ErrorCode::Unavailable, "Reading aloud is not available").into_response();
        }
        let primary = request.lang.split('-').next().unwrap_or_default();
        if !engine.voices.iter().any(|voice| voice.lang == primary) {
            return AppError::bad_request("No voice speaks that language").into_response();
        }
    }
    let uid = access.uid();
    let Some(router) = crate::services::user_jobs::router_job::router_of(&state.app) else {
        return AppError::coded(StatusCode::SERVICE_UNAVAILABLE, ErrorCode::Unavailable, "AI-Router is not set up").into_response();
    };
    let Some(model) = translate::translation_model(&state.app) else {
        return AppError::coded(StatusCode::SERVICE_UNAVAILABLE, ErrorCode::Unavailable, "No model is set up to translate with (an administrator assigns one in the settings of the AI backends)").into_response();
    };
    let uuid = access.inode().file_uuid.clone();
    let cues = crate::api::media_meta::load_transcription_payload(&state, &uuid).map(|payload| translate::cues_of(&payload)).unwrap_or_default();
    if cues.is_empty() {
        return AppError::not_found("The file has no transcript to translate").into_response();
    }
    let units = translate::units_of(&cues);
    let Some(running) = state.subtitle_translations.begin(uid, request.purpose == Purpose::Dub) else {
        return AppError::coded(StatusCode::TOO_MANY_REQUESTS, ErrorCode::TooManyRequests, "A translation is already running").into_response();
    };

    let (tx, rx) = tokio::sync::mpsc::channel::<Result<axum::body::Bytes, std::io::Error>>(4);
    let tag = request.lang.clone();
    let app = state.app.clone();
    tokio::spawn(async move {
        let running = running;
        // The router gives the model its turn, as a job a person waits for.
        let translator = translate::Translator::new(router, model, &app.subtitle_translations);
        let first = match request.at.filter(|seconds| seconds.is_finite()) {
            Some(seconds) => units.partition_point(|unit| unit.end <= seconds),
            None => units.partition_point(|unit| unit.last < request.from),
        };
        let mut end = first;
        let mut covered = 0;
        while end < units.len() && covered < request.count {
            covered += units[end].cue_count();
            end += 1;
        }
        let style = if request.purpose == Purpose::Dub { translate::Style::Dub } else { translate::Style::Subtitle };
        let mut at = first;
        while at < end {
            // A caller that went away is not waited for: the call is dropped
            // (and the router's call with it).
            let batch = tokio::select! {
                batch = translator.batch_for(style, &units, at, end - at, language, &tag) => batch,
                () = tx.closed() => return,
            };
            match batch {
                Ok(batch) => {
                    let sent = line(&json!({"total": cues.len(), "from": batch.first().map_or(0, |unit| unit.index), "cues": batch}));
                    at += batch.len().max(1);
                    if tx.send(sent).await.is_err() {
                        return;
                    }
                }
                Err(error) => {
                    tracing::warn!(%error, "subtitle translation failed");
                    let _ = tx.send(line(&json!({"error": "translation_failed"}))).await;
                    return;
                }
            }
        }
        // Let go before the stream ends, so the next request is not refused.
        drop(running);
        let _ = tx.send(line(&json!({"done": true, "total": cues.len()}))).await;
    });
    Response::builder()
        .header("Content-Type", "application/x-ndjson")
        .header("Cache-Control", "no-store")
        .body(Body::from_stream(tokio_stream::wrappers::ReceiverStream::new(rx)))
        .unwrap_or_else(|_| AppError::internal("The answer could not be made").into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::FileKind;
    use crate::common::metadata::ROOT_INODE;
    use std::time::Duration;

    /// A user's file with a transcript of `chunks` cues (each a sentence), in
    /// a folder only the owner (1000) sees, and a model that answers every
    /// request with the sentences' text upper-cased. Returns the state and
    /// the file's uuid.
    async fn state_with_talk(chunks: usize) -> (Arc<crate::api::ApiState>, String) {
        state_with_slow_talk(chunks, 0).await
    }

    /// [`state_with_talk`], the model taking `delay_ms` to answer.
    async fn state_with_slow_talk(chunks: usize, delay_ms: u64) -> (Arc<crate::api::ApiState>, String) {
        let (state, uuid, _) = state_with_router(chunks, delay_ms).await;
        (state, uuid)
    }

    /// [`state_with_slow_talk`], and the router that was asked.
    async fn state_with_router(chunks: usize, delay_ms: u64) -> (Arc<crate::api::ApiState>, String, crate::services::user_jobs::fake_router::FakeRouter) {
        let state = test_state();
        let mut dir = make_inode(2, ROOT_INODE, "private", FileKind::Directory, 1000);
        dir.mode = 0o700;
        let mut file = make_inode(3, 2, "talk.mp4", FileKind::File, 1000);
        file.mode = 0o600;
        for inode in [dir, file] {
            let (id, parent, name) = (inode.id, inode.parent_id, inode.name.clone());
            state.metadata.save_inode(Arc::new(inode)).unwrap();
            state.metadata.link_child(parent, &name, id).unwrap();
        }
        let cues: Vec<Value> = (0..chunks).map(|at| json!({"start": at as f64, "end": at as f64 + 1.0, "text": format!("line {at}.")})).collect();
        state
            .media_metadata_store
            .upsert_transcription("uuid-3", 3, &json!({"transcription": {"chunks": cues}}), crate::stores::media_metadata::ContentFingerprint { version: 0 })
            .unwrap();

        // The model that translates is the router's: it lists the row `m`, and
        // the settings assign nothing (the first model that answers).
        let router = crate::services::user_jobs::fake_router::FakeRouter::start().await;
        router.set(crate::services::user_jobs::fake_router::Behavior { echo_upper: true, chat_delay_ms: delay_ms, ..Default::default() });
        router.attach(&state.settings);
        state.liveness.set_router(crate::services::ai_router::RouterState::answered("http://router.test", router_with_m()));
        (state, "uuid-3".to_string(), router)
    }

    /// What the router says it has: one LLM row, `m`.
    fn router_with_m() -> ai_router_client::Capabilities {
        let mut capabilities = crate::services::fake_router::llm_capabilities();
        capabilities["rows"] = json!([{"id": "m", "service": "openai", "kind": "llm", "state": "up", "external": false, "model": "m"}]);
        capabilities["bundles"] = json!([]);
        serde_json::from_value(capabilities).unwrap()
    }

    async fn call(state: &Arc<crate::api::ApiState>, uid: u32, uuid: &str, request: Value) -> Result<(StatusCode, Vec<Value>), AppError> {
        let access = FileAccess::for_owner(state, uid, uuid)?;
        let response = translate_subtitles(State(state.clone()), access, Json(serde_json::from_value(request).unwrap())).await;
        let status = response.status();
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let lines = String::from_utf8_lossy(&body).lines().filter_map(|line| serde_json::from_str(line).ok()).collect();
        Ok((status, lines))
    }

    /// The batches of six units stream one line each, in order, then `done`;
    /// the units are the file's own (the request carries no text); a request
    /// by time starts at the first unit not ended by then.
    #[tokio::test]
    async fn a_range_streams_a_batch_at_a_time() {
        let (state, uuid) = state_with_talk(15).await;
        let (status, lines) = call(&state, 1000, &uuid, json!({"lang": "en", "from": 0, "count": 15})).await.unwrap();
        assert_eq!(status, StatusCode::OK);
        let from: Vec<u64> = lines.iter().filter_map(|line| line["from"].as_u64()).collect();
        assert_eq!(from, [0, 6, 12]);
        assert_eq!(lines[2]["cues"].as_array().unwrap().len(), 3);
        assert_eq!(lines[0]["cues"][0]["text"], "LINE 0.");
        assert_eq!((lines[0]["cues"][0]["index"].as_u64(), lines[0]["cues"][0]["last"].as_u64()), (Some(0), Some(0)));
        assert_eq!(lines[0]["total"], 15);
        assert_eq!(lines.last().unwrap(), &json!({"done": true, "total": 15}));

        // By time: from the first unit not ended by then; past the end, none.
        let (_, lines) = call(&state, 1000, &uuid, json!({"lang": "en", "at": 10.5, "count": 2})).await.unwrap();
        assert_eq!(lines[0]["from"], 10);
        assert_eq!(lines[0]["cues"][0]["text"], "LINE 10.");
        assert_eq!(lines[0]["cues"].as_array().unwrap().len(), 2, "the count of cues");
        let (_, lines) = call(&state, 1000, &uuid, json!({"lang": "en", "at": 500.0, "count": 5})).await.unwrap();
        assert_eq!(lines, [json!({"done": true, "total": 15})]);
    }

    /// A request for the middle of a sentence gets the whole sentence, and
    /// the units are as many as the cues asked for.
    #[tokio::test]
    async fn a_range_starts_at_the_unit_that_has_the_cue() {
        let (state, _) = state_with_talk(1).await;
        let cues: Vec<Value> = ["one", "two.", "three", "four."].iter().enumerate().map(|(at, text)| json!({"start": at as f64, "end": at as f64 + 1.0, "text": text})).collect();
        state
            .media_metadata_store
            .upsert_transcription("uuid-3", 3, &json!({"transcription": {"chunks": cues}}), crate::stores::media_metadata::ContentFingerprint { version: 1 })
            .unwrap();
        let (_, lines) = call(&state, 1000, "uuid-3", json!({"lang": "en", "from": 1, "count": 1})).await.unwrap();
        let unit = &lines[0]["cues"][0];
        assert_eq!((unit["index"].as_u64(), unit["last"].as_u64(), unit["text"].as_str()), (Some(0), Some(1), Some("ONE TWO.")));
        assert_eq!((unit["start"].as_f64(), unit["end"].as_f64()), (Some(0.0), Some(2.0)));
        assert_eq!(lines[0]["cues"].as_array().unwrap().len(), 1, "the cue count is met by the one unit");
    }

    /// A caller that goes away is let go of: the model's slow answer is not
    /// waited on, and the user can ask again at once (not a 429).
    #[tokio::test]
    async fn a_caller_that_leaves_frees_the_users_place() {
        let (state, uuid) = state_with_slow_talk(3, 30_000).await;
        let access = FileAccess::for_owner(&state, 1000, &uuid).unwrap();
        let response = translate_subtitles(State(state.clone()), access, Json(serde_json::from_value(json!({"lang": "en", "count": 3})).unwrap())).await;
        assert_eq!(response.status(), StatusCode::OK);
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(state.subtitle_translations.begin(1000, false).is_none(), "held while the model is asked");
        drop(response);
        for _ in 0..50 {
            if let Some(free) = state.subtitle_translations.begin(1000, false) {
                drop(free);
                return;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        panic!("the user's place was not freed after the caller left");
    }

    /// Another user's file is a 404, a language not offered or a count out
    /// of bounds a 400, a second translation of the same user while one
    /// runs a 429 (and free again once it ended), a file with no transcript
    /// a 404.
    #[tokio::test]
    async fn a_request_is_refused_before_anything_is_asked() {
        let (state, uuid) = state_with_talk(3).await;
        let other = call(&state, 2000, &uuid, json!({"lang": "en", "count": 3})).await;
        assert_eq!(other.err().map(|error| error.into_response().status()), Some(StatusCode::NOT_FOUND));
        for bad in [json!({"lang": "tlh", "count": 3}), json!({"lang": "en", "count": 0}), json!({"lang": "en", "count": 101})] {
            let (status, _) = call(&state, 1000, &uuid, bad).await.unwrap();
            assert_eq!(status, StatusCode::BAD_REQUEST);
        }
        let held = state.subtitle_translations.begin(1000, false).unwrap();
        let (status, _) = call(&state, 1000, &uuid, json!({"lang": "en", "count": 3})).await.unwrap();
        assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
        let (status, _) = call(&state, 1000, &uuid, json!({"purpose": "dub", "lang": "ja", "count": 3})).await.unwrap();
        assert_ne!(status, StatusCode::TOO_MANY_REQUESTS, "a dub is of another kind: it is not held up by the subtitles");
        drop(held);
        let (status, _) = call(&state, 1000, &uuid, json!({"lang": "en", "count": 3})).await.unwrap();
        assert_eq!(status, StatusCode::OK, "let go when the stream ended");

        let (empty, uuid) = state_with_talk(0).await;
        let (status, _) = call(&empty, 1000, &uuid, json!({"lang": "en", "count": 3})).await.unwrap();
        assert_eq!(status, StatusCode::NOT_FOUND);
    }

    /// What the settings assign is named to the router as it is saved: a row's id or
    /// a bundle's name goes in `model` unchanged, and the router resolves it (a
    /// bundle's row is its own choice). An id it does not have is passed over, the
    /// first model that answers asked instead.
    #[tokio::test]
    async fn the_assigned_model_is_named_to_the_router_as_saved() {
        let (state, uuid, router) = state_with_router(1, 0).await;
        let mut capabilities = crate::services::fake_router::llm_capabilities();
        capabilities["rows"] = json!([{"id": "m", "service": "openai", "kind": "llm", "state": "up", "external": false, "model": "m"}]);
        capabilities["bundles"] = json!([{"name": "pair", "label": "Pair", "state": "up", "rows": 2, "up": 2, "external": false}]);
        state.liveness.set_router(crate::services::ai_router::RouterState::answered("http://router.test", serde_json::from_value(capabilities).unwrap()));
        let model_asked = |router: &crate::services::user_jobs::fake_router::FakeRouter| router.last("chat").map(|call| call.body["model"].as_str().unwrap_or_default().to_string());
        for (saved, asked) in [("pair", "pair"), ("m", "m"), ("an-old-row-id", "m")] {
            let mut layer = state.settings.stored();
            layer.ai_assignments = Some(crate::common::ai_backends::AiAssignments { subtitle_translation: Some(vec![saved.to_string()]), ..Default::default() });
            state.settings.save(&layer).unwrap();
            let (status, _) = call(&state, 1000, &uuid, json!({"lang": "en", "from": 0, "count": 1})).await.unwrap();
            assert_eq!(status, StatusCode::OK);
            assert_eq!(model_asked(&router).as_deref(), Some(asked), "saved {saved}");
        }
    }

    /// A dub's translation is asked for with `purpose: "dub"`, only into a
    /// language the speech engine has a voice for (503 where it is not
    /// there, 400 for another language), and its cues carry the room; a
    /// subtitle's carry none.
    #[tokio::test]
    async fn a_dub_is_translated_only_into_a_language_a_voice_speaks() {
        let (state, uuid) = state_with_talk(3).await;
        state.app.liveness.set_router(crate::services::ai_router::RouterState::with_engines(Default::default()));
        let (status, _) = call(&state, 1000, &uuid, json!({"purpose": "dub", "lang": "ja", "count": 3})).await.unwrap();
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "the router has no speech engine");

        // The router's speech engine has a Japanese and an English voice.
        state.app.liveness.set_router(crate::services::ai_router::RouterState::everything().with_capabilities(router_with_m()));
        let (status, lines) = call(&state, 1000, &uuid, json!({"purpose": "dub", "lang": "ja", "count": 3})).await.unwrap();
        assert_eq!(status, StatusCode::OK);
        let rooms: Vec<f64> = lines[0]["cues"].as_array().unwrap().iter().map(|cue| cue["room"].as_f64().unwrap()).collect();
        assert_eq!(rooms, [0.85, 0.85, 2.0], "the room until the next unit; the last, its length and a second");
        let (status, _) = call(&state, 1000, &uuid, json!({"purpose": "dub", "lang": "fr", "count": 3})).await.unwrap();
        assert_eq!(status, StatusCode::BAD_REQUEST, "no voice speaks French");
        let (status, lines) = call(&state, 1000, &uuid, json!({"lang": "fr", "count": 3})).await.unwrap();
        assert_eq!(status, StatusCode::OK, "a subtitle is as it was");
        assert!(lines[0]["cues"][0].get("room").is_none());
    }
}
