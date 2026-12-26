//! The jobs a user waits for (`services::user_jobs`): one set of routes for
//! every kind (architecture-review-user-jobs-2026-10-18.md AR-50). The
//! conversions and the upscales had six routes each, a cancel answered 204
//! by one and JSON by the other, an event stream for one only, and a
//! download header built by hand on one side (SR-55).

use crate::api::error::AppError;
use crate::api::ApiState;
use crate::services::user_jobs::conversion_advanced::{AdvancedCapabilities, AdvancedConversion};
use crate::services::user_jobs::{ConversionRequest, StartError, StartRequest, UserJob, WorkRequest};
use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::convert::Infallible;
use std::sync::Arc;

fn yes() -> bool {
    true
}

/// A job to start, by its kind.
#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum StartJobRequest {
    /// To `target_format` at `options.quality`, or as `advanced` says (one
    /// of the two).
    Conversion {
        source_uuid: String,
        #[serde(default)]
        target_format: Option<String>,
        #[serde(default)]
        options: Option<HashMap<String, String>>,
        #[serde(default)]
        advanced: Option<Box<AdvancedConversion>>,
        #[serde(default = "yes")]
        save_to_storage: bool,
    },
    Upscale {
        source_uuid: String,
        #[serde(default)]
        model_id: Option<String>,
        #[serde(default = "yes")]
        save_to_storage: bool,
    },
    /// The stems of a recording (or of a video's sound): a model its row
    /// allows (the default when none is named), as flac, wav or mp3.
    Separation {
        source_uuid: String,
        #[serde(default)]
        model_id: Option<String>,
        #[serde(default = "default_stem_format")]
        format: String,
        #[serde(default = "yes")]
        save_to_storage: bool,
    },
    /// The picture with its background taken away, as a PNG beside it.
    #[serde(rename = "background-removal")]
    BackgroundRemoval {
        source_uuid: String,
        #[serde(default = "yes")]
        save_to_storage: bool,
    },
}

fn default_stem_format() -> String {
    "flac".to_string()
}

pub(crate) fn start_error(error: StartError) -> Response {
    let message = error.to_string();
    match error {
        StartError::Disabled | StartError::Denied => AppError::forbidden(message),
        StartError::NotFound(_) => AppError::not_found(message),
        StartError::Unsupported(_) => AppError::new(StatusCode::UNSUPPORTED_MEDIA_TYPE, message),
        StartError::BadRequest(_) => AppError::bad_request(message),
        // As many as this user (or the server) may have (SD-19).
        StartError::TooManyForUser | StartError::Busy => AppError::new(StatusCode::TOO_MANY_REQUESTS, message),
        // The disk is at its floor: 507, as an upload is (SE-59).
        StartError::DiskFull | StartError::OutputQuota => AppError::new(StatusCode::INSUFFICIENT_STORAGE, message),
        StartError::Failed(_) => AppError::internal(message),
    }
    .into_response()
}

/// `POST /jobs`: the job as it starts.
pub async fn start(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    State(state): State<Arc<ApiState>>,
    Json(request): Json<StartJobRequest>,
) -> Response {
    let (source_uuid, work, save_to_storage) = match request {
        StartJobRequest::Conversion { source_uuid, target_format, options, advanced, save_to_storage } => {
            let request = match (target_format, advanced) {
                (Some(target_format), None) => ConversionRequest::Preset { target_format, options },
                (None, Some(advanced)) => ConversionRequest::Advanced(*advanced),
                _ => return AppError::bad_request("A conversion takes a target_format or advanced settings, one of the two").into_response(),
            };
            (source_uuid, WorkRequest::Conversion(request), save_to_storage)
        }
        StartJobRequest::Upscale { source_uuid, model_id, save_to_storage } => {
            (source_uuid, WorkRequest::Upscale { model_id }, save_to_storage)
        }
        StartJobRequest::Separation { source_uuid, model_id, format, save_to_storage } => {
            let Some(format) = crate::services::user_jobs::separation::StemFormat::parse(&format) else {
                return AppError::bad_request("format is flac, wav or mp3").into_response();
            };
            (source_uuid, WorkRequest::Separation { model: model_id, format }, save_to_storage)
        }
        StartJobRequest::BackgroundRemoval { source_uuid, save_to_storage } => (source_uuid, WorkRequest::BackgroundRemoval, save_to_storage),
    };
    let source = match state.metadata.get_inode_by_uuid(source_uuid.trim()) {
        Ok(Some(source)) => source,
        Ok(None) => return AppError::not_found("Source file not found").into_response(),
        Err(error) => return AppError::internal(error.to_string()).into_response(),
    };
    match crate::services::user_jobs::start_job(&state, uid, StartRequest { source, work, save_to_storage, into: None }).await {
        Ok(job) => Json(job).into_response(),
        Err(error) => start_error(error),
    }
}

/// `GET /jobs`: the caller's jobs.
pub async fn list(crate::api::util::AuthUid(uid): crate::api::util::AuthUid, State(state): State<Arc<ApiState>>) -> Json<Vec<UserJob>> {
    Json(state.user_jobs.list(uid))
}

/// `GET /jobs/:id`: theirs, or anyone's for an admin; 404 for the others,
/// so the ids of other users' jobs cannot be probed.
pub async fn get(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(id): Path<String>,
    State(state): State<Arc<ApiState>>,
) -> Response {
    match state.user_jobs.get(&id, uid, state.is_admin_uid(uid)) {
        Some(job) => Json(job).into_response(),
        None => AppError::not_found("Job not found").into_response(),
    }
}

/// `DELETE /jobs/:id`: cancel it.
pub async fn cancel(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(id): Path<String>,
    State(state): State<Arc<ApiState>>,
) -> Response {
    if state.user_jobs.get(&id, uid, state.is_admin_uid(uid)).is_none() {
        return AppError::not_found("Job not found").into_response();
    }
    state.user_jobs.cancel(&id);
    StatusCode::NO_CONTENT.into_response()
}

/// Which output of a job to download: its index in the job's `outputs`
/// (the first when absent).
#[derive(Debug, Deserialize)]
pub struct DownloadQuery {
    #[serde(default)]
    output: usize,
}

/// `GET /jobs/:id/download?output=<n>`: an output of a finished job kept for
/// download.
pub async fn download(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(id): Path<String>,
    Query(query): Query<DownloadQuery>,
    State(state): State<Arc<ApiState>>,
) -> Response {
    let Some(job) = state.user_jobs.get(&id, uid, state.is_admin_uid(uid)) else {
        return AppError::not_found("Job not found").into_response();
    };
    // A dub's instrumental is the owner's alone, an admin's reading of other
    // jobs aside.
    if job.kind == crate::services::user_jobs::JobKind::Dubbing && state.user_jobs.get(&id, uid, false).is_none() {
        return AppError::not_found("Job not found").into_response();
    }
    let Some((path, name)) = state.user_jobs.download(&id, query.output) else {
        return AppError::bad_request("The job has no output to download").into_response();
    };
    let file = match tokio::fs::File::open(&path).await {
        Ok(file) => file,
        Err(_) => return AppError::not_found("The output expired or was removed").into_response(),
    };
    // The name is the source's stem, which can hold a quote or a control
    // character: the header is made by the one function that escapes it
    // (security-review-fixes-2026-10-06.md SR-55).
    let disposition = axum::http::HeaderValue::from_str(&crate::api::util::attachment_disposition(&name))
        .unwrap_or_else(|_| axum::http::HeaderValue::from_static("attachment"));
    let content_type = crate::common::media_types::content_type_for_name(&name);
    (
        [(header::CONTENT_DISPOSITION, disposition), (header::CONTENT_TYPE, content_type.parse().unwrap_or(header::HeaderValue::from_static("application/octet-stream")))],
        axum::body::Body::from_stream(crate::services::zip::file_chunks(file, None)),
    )
        .into_response()
}

/// `GET /jobs/events`: the caller's jobs as they change. First
/// `{"snapshot": [...]}` with all of them (and again after the stream fell
/// behind), then `{"job": ...}` per change of one of them. A job the client
/// follows that a snapshot does not name is one the server no longer has (it
/// restarted, or the job expired).
pub async fn events(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    State(state): State<Arc<ApiState>>,
) -> Response {
    let slot = match crate::api::open_counts::take_user_stream(&state.user_streams, uid, "job-events") {
        Ok(slot) => slot,
        Err(response) => return response,
    };
    // Subscribed before the snapshot is read: a change between the two is
    // sent after it, never lost.
    let news = state.user_jobs.news();
    let snapshot = |jobs: Vec<UserJob>| Event::default().data(serde_json::json!({ "snapshot": jobs }).to_string());
    let first = snapshot(state.user_jobs.list(uid));
    let stream = futures::stream::unfold((Some(first), news, state), move |(pending, mut news, state)| async move {
        if let Some(event) = pending {
            return Some((Ok::<Event, Infallible>(event), (None, news, state)));
        }
        loop {
            match news.recv().await {
                Ok((owner, job)) if owner == uid => {
                    let event = Event::default().data(serde_json::json!({ "job": job }).to_string());
                    return Some((Ok(event), (None, news, state)));
                }
                Ok(_) => continue,
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                    let event = snapshot(state.user_jobs.list(uid));
                    return Some((Ok(event), (None, news, state)));
                }
                Err(tokio::sync::broadcast::error::RecvError::Closed) => return None,
            }
        }
    });
    // The place is held for as long as the stream is.
    let stream = futures::StreamExt::map(stream, move |item| {
        let _held = &slot;
        item
    });
    Sse::new(stream).keep_alive(KeepAlive::default()).into_response()
}

#[derive(Debug, Serialize)]
pub struct ConversionCapabilities {
    /// Extension → what a conversion reads it as (audio, video, image).
    pub extensions: HashMap<String, String>,
    /// audio, video, image → the targets.
    pub formats: HashMap<String, Vec<String>>,
    /// The advanced mode's containers and encoders; `null` until this
    /// server's ffmpeg has been asked, or when there is none.
    pub advanced: Option<AdvancedCapabilities>,
}

#[derive(Debug, Serialize)]
pub struct UpscaleCapabilities {
    /// The first of `models`: the router's own default.
    pub default_model_id: String,
    pub output_format: &'static str,
    pub supported_input_extensions: Vec<&'static str>,
    /// What the router's upscaler lists (`GET /v1/engines`), as it says them.
    pub models: Vec<ai_router_client::engines::UpscaleModel>,
}

/// What a separation takes. The models are asked for on their own
/// (`GET /jobs/separation/models`): they are the engine's to say.
#[derive(Debug, Serialize)]
pub struct SeparationCapabilities {
    /// The extensions of the sound and video files it reads.
    pub extensions: Vec<String>,
    /// What the stems can be written as.
    pub formats: Vec<&'static str>,
    /// The longest recording it takes.
    pub max_minutes: u64,
}

/// What a background removal reads: the pictures the job decodes.
#[derive(Debug, Serialize)]
pub struct BackgroundRemovalCapabilities {
    pub extensions: Vec<&'static str>,
}

/// What each kind takes; `null` for a kind switched off.
#[derive(Debug, Serialize)]
pub struct Capabilities {
    pub conversion: Option<ConversionCapabilities>,
    pub upscale: Option<UpscaleCapabilities>,
    /// `null` while no row of the endpoint table serves the use, or none
    /// of them answers (ai-feature-availability-2026-10-27.md).
    pub separation: Option<SeparationCapabilities>,
    /// Whether the video player offers the dub: separation, speech and
    /// translation all answer (`user_jobs::dubbing_offered`).
    pub dubbing: bool,
    /// `null` while AI-Router has no background removal engine for the token.
    pub background_removal: Option<BackgroundRemovalCapabilities>,
    /// Whether the player's transcript offers to translate the subtitles: a
    /// translation row answers. Not a job, but shown by the same screens.
    pub subtitle_translation: bool,
}

/// `GET /jobs/capabilities`.
pub async fn capabilities(State(state): State<Arc<ApiState>>) -> Json<Capabilities> {
    let settings = state.settings.current();
    let conversion = settings.media_conversion_enabled.then(|| ConversionCapabilities {
        extensions: crate::common::media_types::conversion_extensions_map(),
        formats: crate::common::media_types::conversion_formats_map()
            .into_iter()
            .map(|(kind, formats)| (kind, formats.into_iter().map(str::to_string).collect()))
            .collect(),
        advanced: crate::services::user_jobs::conversion_advanced::capabilities(),
    });
    let upscale = crate::services::user_jobs::upscale_served(&settings, &state.liveness).then(|| {
        let models = state.liveness.router().upscale_models();
        UpscaleCapabilities {
            default_model_id: models.first().map(|model| model.id.clone()).unwrap_or_default(),
            output_format: crate::common::image_upscale::IMAGE_UPSCALE_OUTPUT_FORMAT,
            supported_input_extensions: crate::common::image_upscale::image_upscale_input_extensions().collect(),
            models,
        }
    });
    let separation = crate::services::user_jobs::separation_offered(&state).then(|| {
        let mut extensions: Vec<String> = crate::common::media_types::conversion_extensions_map()
            .into_iter()
            .filter(|(_, kind)| kind == "audio" || kind == "video")
            .map(|(extension, _)| extension)
            .collect();
        extensions.sort();
        SeparationCapabilities {
            extensions,
            formats: crate::services::user_jobs::separation::StemFormat::ALL.iter().map(|format| format.extension()).collect(),
            max_minutes: settings.separation_max_minutes,
        }
    });
    let dubbing = crate::services::user_jobs::dubbing_offered(&state);
    let background_removal = crate::services::user_jobs::background_removal_served(&state.liveness)
        .then(|| BackgroundRemovalCapabilities { extensions: crate::common::image_upscale::image_upscale_input_extensions().collect() });
    let subtitle_translation = crate::services::subtitle_translate::translation_available(&state);
    Json(Capabilities { conversion, upscale, separation, dubbing, background_removal, subtitle_translation })
}

/// `GET /jobs/separation/models`: the models of the separation engines that
/// users may pick, as the engines say them (asked here: the engines', not a
/// list kept).
pub async fn separation_models(
    crate::api::util::AuthUid(_uid): crate::api::util::AuthUid,
    State(state): State<Arc<ApiState>>,
) -> Response {
    match crate::services::user_jobs::separation::allowed_models(&state).await {
        Ok(offer) => Json(offer.models()).into_response(),
        Err(error) => start_error(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::metadata::ROOT_INODE;

    /// SE-59: a job asked for on a disk at its free-space floor is answered
    /// 507 (and not 429 or 500), and starts nothing; one on a source the
    /// caller cannot see is 404.
    #[tokio::test]
    async fn a_job_on_a_disk_at_its_floor_is_answered_507() {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let upload = pool.join("upload");
        std::fs::write(&upload, b"x").unwrap();
        let clip = state
            .files
            .sources()
            .native()
            .import_file(ROOT_INODE, "clip.mp4", &upload, 1000, 1000, 0o600, crate::common::inode::Acl::default())
            .unwrap();
        let request = || StartJobRequest::Conversion {
            source_uuid: clip.file_uuid.clone(),
            target_format: Some("webm".to_string()),
            options: None,
            advanced: None,
            save_to_storage: false,
        };
        {
            let _floor = crate::common::disk_floor::FloorForTest::set(1 << 60);
            let response = start(crate::api::util::AuthUid(1000), State(state.clone()), Json(request())).await;
            assert_eq!(response.status(), StatusCode::INSUFFICIENT_STORAGE);
        }
        assert!(state.user_jobs.list(1000).is_empty(), "no job was made");
        let response = start(crate::api::util::AuthUid(20_777), State(state.clone()), Json(request())).await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "another user's file is not found");
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// The kinds are told by their `kind`, and an unknown one is refused.
    #[test]
    fn a_request_names_its_kind() {
        let conversion: StartJobRequest =
            serde_json::from_value(serde_json::json!({"kind": "conversion", "source_uuid": "u", "target_format": "mp3"})).unwrap();
        assert!(matches!(conversion, StartJobRequest::Conversion { save_to_storage: true, .. }));
        let upscale: StartJobRequest =
            serde_json::from_value(serde_json::json!({"kind": "upscale", "source_uuid": "u", "save_to_storage": false})).unwrap();
        assert!(matches!(upscale, StartJobRequest::Upscale { save_to_storage: false, model_id: None, .. }));
        assert!(serde_json::from_value::<StartJobRequest>(serde_json::json!({"kind": "transcription", "source_uuid": "u"})).is_err());
    }

    /// A conversion takes a preset's format or the advanced settings, not
    /// both and not neither; the advanced settings take only their typed
    /// fields.
    #[tokio::test]
    async fn a_conversion_names_one_target() {
        let state = crate::api::test_support::test_state();
        for body in [
            serde_json::json!({"kind": "conversion", "source_uuid": "u"}),
            serde_json::json!({"kind": "conversion", "source_uuid": "u", "target_format": "mp3", "advanced": {"container": "mkv"}}),
        ] {
            let request: StartJobRequest = serde_json::from_value(body).unwrap();
            let response = start(crate::api::util::AuthUid(1000), State(state.clone()), Json(request)).await;
            assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        }
        let unknown = serde_json::json!({"kind": "conversion", "source_uuid": "u", "advanced": {"container": "mkv", "filter": "movie=/etc/passwd"}});
        assert!(serde_json::from_value::<StartJobRequest>(unknown).is_err());
    }

    /// A dub's instrumental is its owner's alone: not another user's, and
    /// not an admin's (whose reading of other jobs stands for the rest).
    #[tokio::test]
    async fn a_dubs_instrumental_is_only_its_owners() {
        use crate::services::user_jobs::{JobKind, JobOutput, JobState};
        let state = crate::api::test_support::test_state();
        state.set_oidc_admin_uid(3000, true, u64::MAX);
        let dir = std::env::temp_dir().join(format!("rag-dub-api-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("instrumental-0000.wav"), b"RIFF....WAVE").unwrap();
        for (id, kind) in [("dub", JobKind::Dubbing), ("conversion", JobKind::Conversion)] {
            state.user_jobs.adopt_for_test(
                UserJob {
                    id: id.to_string(),
                    kind,
                    state: JobState::Running,
                    error: None,
                    progress: 0.0,
                    stage: None,
                    created_at: 0,
                    source_name: None,
                    outputs: vec![JobOutput { name: "instrumental-0000.wav".to_string(), uuid: None, ready: true }],
                    save_to_storage: false,
                    warnings: Vec::new(),
                },
                1000,
                dir.clone(),
            );
        }
        let fetch = |uid: u32, id: &str| {
            let state = state.clone();
            let id = id.to_string();
            async move { download(crate::api::util::AuthUid(uid), Path(id), Query(DownloadQuery { output: 0 }), State(state)).await.status() }
        };
        assert_eq!(fetch(1000, "dub").await, StatusCode::OK, "the owner reads the minute that is done");
        assert_eq!(fetch(2000, "dub").await, StatusCode::NOT_FOUND, "another user does not");
        assert_eq!(fetch(3000, "dub").await, StatusCode::NOT_FOUND, "nor an admin");
        assert_eq!(fetch(3000, "conversion").await, StatusCode::OK, "an admin still reads the other kinds");
        assert_eq!(fetch(2000, "conversion").await, StatusCode::NOT_FOUND);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// SR-55: a result named after a source with a quote, a control
    /// character or non-ASCII text still gets a valid header.
    #[tokio::test]
    async fn a_download_of_any_name_has_a_valid_header() {
        for name in ["report\".mp3", "line\nbreak.mp4", "議事録.mp3"] {
            let value = crate::api::util::attachment_disposition(name);
            assert!(axum::http::HeaderValue::from_str(&value).is_ok(), "{value}");
        }
    }

    /// A separation is offered while the router's engines offer a model: the
    /// capabilities say the extensions it reads, the formats and the length, and
    /// the models are those the router offers; its request is read, and a format it
    /// does not write is a 400.
    #[tokio::test]
    async fn a_separation_is_offered_while_the_router_offers_a_model() {
        use crate::services::ai_router::{test_engines, RouterState};
        let state = crate::api::test_support::test_state();
        state.liveness.set_router(RouterState::with_engines(Default::default()));
        assert!(capabilities(State(state.clone())).await.0.separation.is_none(), "no model on offer, no separation");

        let mut engines = test_engines();
        engines.separation.as_mut().unwrap().models.retain(|model| model.id == "four-stems");
        state.liveness.set_router(RouterState::with_engines(engines));
        let separation = capabilities(State(state.clone())).await.0.separation.expect("the router offers a model");
        assert_eq!(separation.formats, ["flac", "wav", "mp3"]);
        assert_eq!(separation.max_minutes, 30);
        assert!(separation.extensions.iter().any(|extension| extension == "mp3") && separation.extensions.iter().any(|extension| extension == "mp4"));
        assert!(!separation.extensions.iter().any(|extension| extension == "png"), "only sound and video");

        let response = separation_models(crate::api::util::AuthUid(1000), State(state.clone())).await;
        assert_eq!(response.status(), StatusCode::OK);
        let body: serde_json::Value = serde_json::from_slice(&axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
        assert_eq!(body.as_array().unwrap().iter().map(|model| model["id"].as_str().unwrap()).collect::<Vec<_>>(), ["four-stems"]);

        let request: StartJobRequest = serde_json::from_value(serde_json::json!({"kind": "separation", "source_uuid": "u", "format": "ogg"})).unwrap();
        assert_eq!(start(crate::api::util::AuthUid(1000), State(state.clone()), Json(request)).await.status(), StatusCode::BAD_REQUEST);
        let default: StartJobRequest = serde_json::from_value(serde_json::json!({"kind": "separation", "source_uuid": "u"})).unwrap();
        assert!(matches!(default, StartJobRequest::Separation { save_to_storage: true, ref format, model_id: None, .. } if format == "flac"));
    }

    /// The models an upscale is offered with, and the one it starts with, are what the router's
    /// upscaler lists: they follow its answer, and with none listed there is no upscale to offer.
    #[tokio::test]
    async fn an_upscale_is_offered_with_the_models_the_router_lists() {
        use crate::services::ai_router::{test_engines, RouterState};
        use ai_router_client::engines::UpscaleModel;
        let state = crate::api::test_support::test_state();
        async fn listed(state: &std::sync::Arc<crate::api::ApiState>) -> Option<(String, Vec<String>, &'static str)> {
            let upscale = capabilities(State(state.clone())).await.0.upscale?;
            Some((upscale.default_model_id, upscale.models.into_iter().map(|model| model.id).collect(), upscale.output_format))
        }
        state.liveness.set_router(RouterState::with_engines(test_engines()));
        let (default, models, format) = listed(&state).await.expect("the router's upscaler lists models");
        assert_eq!((default.as_str(), models.len(), format), ("caidas/swin2SR-lightweight-x2-64", 2, "png"));

        let mut engines = test_engines();
        engines.upscale.as_mut().unwrap().models = vec![UpscaleModel { id: "x4".to_string(), scale: 4, label: "X4".to_string(), description: "four times".to_string() }];
        state.liveness.set_router(RouterState::with_engines(engines));
        assert_eq!(listed(&state).await.unwrap(), ("x4".to_string(), vec!["x4".to_string()], "png"), "the choices are the router's, its first the default");

        let mut engines = test_engines();
        engines.upscale.as_mut().unwrap().models.clear();
        state.liveness.set_router(RouterState::with_engines(engines));
        assert!(listed(&state).await.is_none(), "an upscaler with no model is not offered");
        let mut engines = test_engines();
        engines.upscale = None;
        state.liveness.set_router(RouterState::with_engines(engines));
        assert!(listed(&state).await.is_none(), "an older router says nothing of it");
    }

    /// ai-feature-availability-2026-10-27.md: the translation is offered
    /// while a translation row answers, and the dub only while the
    /// separation, the speech and the translation all do: one missing, or
    /// found down, and there is no dub. The separation and the speech are the
    /// router's engines: what they say they offer.
    #[tokio::test]
    async fn the_dub_is_offered_only_while_every_engine_it_takes_answers() {
        use crate::services::ai_router::{test_engines, RouterState};
        let state = crate::api::test_support::test_state();
        let offered = |state: &std::sync::Arc<crate::api::ApiState>| {
            let state = state.clone();
            async move {
                let answer = capabilities(State(state)).await.0;
                (answer.subtitle_translation, answer.dubbing)
            }
        };
        // The model that translates is the router's: `llm` is the state of its one
        // LLM row (none: it lists no row).
        let router = |separation: bool, speech: bool, llm: Option<&str>| {
            let mut engines = test_engines();
            if !separation {
                engines.separation = None;
            }
            if !speech {
                engines.tts = None;
            }
            let mut capabilities = crate::services::fake_router::llm_capabilities();
            capabilities["rows"] = serde_json::json!(llm.map(|reach| serde_json::json!({"id": "m", "service": "ollama", "kind": "llm", "state": reach, "external": false, "model": "m"})).into_iter().collect::<Vec<_>>());
            capabilities["services"] = serde_json::json!([{"kind": "llm", "state": llm.map_or("unavailable", |reach| reach), "rows": usize::from(llm.is_some()), "up": usize::from(llm == Some("up"))}]);
            state.liveness.set_router(RouterState::with_engines(engines).with_capabilities(serde_json::from_value(capabilities).unwrap()));
        };

        router(true, true, None);
        assert_eq!(offered(&state).await, (false, false), "nothing to translate with");
        router(false, false, Some("up"));
        assert_eq!(offered(&state).await, (true, false), "a translation, but no separation or speech");
        router(true, false, Some("up"));
        assert_eq!(offered(&state).await, (true, false), "no speech");
        router(false, true, Some("up"));
        assert_eq!(offered(&state).await, (true, false), "no separation");
        router(true, true, None);
        assert_eq!(offered(&state).await, (false, false), "no translation");
        router(true, true, Some("up"));
        assert_eq!(offered(&state).await, (true, true));

        router(true, true, Some("down"));
        assert_eq!(offered(&state).await, (false, false), "the translation model found down");
        router(true, true, Some("up"));
        assert_eq!(offered(&state).await, (true, true));

        // The admin's switch for the separation takes it and the dub away,
        // the rows answering or not.
        let mut layer = state.settings.stored();
        layer.audio_separation_enabled = Some(false);
        state.settings.save(&layer).unwrap();
        assert_eq!(offered(&state).await, (true, false), "the separation switched off");
        assert!(capabilities(State(state.clone())).await.0.separation.is_none());
    }
}
