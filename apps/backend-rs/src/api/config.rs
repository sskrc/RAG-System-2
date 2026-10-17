use crate::api::error::AppError;
use crate::api::ApiState;
use crate::common::settings::{Invalid, Kind, SettingError, Settings, SettingsLayer, SETTINGS};
use axum::{extract::State, response::IntoResponse, routing::get, Json, Router};
use serde::Serialize;
use std::sync::Arc;

/// Every setting, secrets included (the OIDC client secret, a Google Drive
/// client secret and refresh token). Admin only: the regular UI reads the
/// public rows from `/public/config/shell` instead, and the index worker
/// calls this with the internal token.
pub async fn get_config(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    if !state.is_admin_uid(uid) {
        return AppError::forbidden("Admin privileges required")
            .into_response();
    }
    Json(state.settings.current().as_ref().clone()).into_response()
}

/// The slice of the config an AI worker actually consumes.
///
/// The worker used to read the full admin `/config` with the shared internal
/// token, which is why an AI node needed admin-equivalent credentials at all.
/// These switches and the OCR device are the only keys
/// its `DEFAULT_REMOTE_CONFIG` merge ever picks up; the rest of its settings
/// come from its own environment. Nothing here is user-specific, so the
/// handler never looks at the caller's uid.
#[derive(Serialize)]
pub struct AiWorkerConfigResponse {
    pub yomitoku_ocr_enabled: bool,
    pub photo_face_detection_enabled: bool,
    pub photo_similarity_detection_enabled: bool,
    /// The photo worker loads the image embedding model when either the
    /// similarity detector or the semantic search needs it, so it has to see
    /// both switches, not just the one that used to own the model.
    pub photo_semantic_search_enabled: bool,
    /// The device YomiToku runs on. The worker rebuilds its OCR when this
    /// changes, so the admin screen's choice applies from the next OCR
    /// (doc-code-mismatches-2026-10-06.md).
    pub ai_ocr_device: String,
}

/// GET /api/v1/worker/ai/worker-config — AI feature switches for workers.
pub async fn get_ai_worker_config(
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    let app = state.settings.current();
    Json(AiWorkerConfigResponse {
        yomitoku_ocr_enabled: app.yomitoku_ocr_enabled,
        photo_face_detection_enabled: app.photo_face_detection_enabled,
        photo_similarity_detection_enabled: app.photo_similarity_detection_enabled,
        photo_semantic_search_enabled: app.photo_semantic_search_enabled,
        ai_ocr_device: app.ai_ocr_device.clone(),
    })
    .into_response()
}

#[derive(Serialize)]
pub struct PublicLanguageResponse {
    pub default_language: crate::common::language::Language,
    pub instance_name: String,
}

pub async fn get_public_language(State(state): State<Arc<ApiState>>) -> impl IntoResponse {
    let settings = state.settings.current();
    Json(PublicLanguageResponse {
        default_language: settings.default_language,
        instance_name: settings.instance_name.clone(),
    })
}

/// The external services setting as the browser gets it. The reverse
/// geocoder's URL is for the backend alone (security-review-2026-10-06.md
/// SR-85), and an address on the LAN has no business reaching a share's
/// anonymous visitor. Anything else goes as stored.
fn browser_external_services(raw: &str) -> String {
    match serde_json::from_str::<serde_json::Value>(raw) {
        Ok(serde_json::Value::Object(mut settings)) => {
            settings.remove("geocodingUrl");
            serde_json::Value::Object(settings).to_string()
        }
        _ => raw.to_string(),
    }
}

/// The public rows of the settings (`Kind::Public`): the page needs them
/// before it renders anything, and a share's visitor, who has not signed in,
/// too. Host names and switches, nothing secret.
pub async fn get_public_shell_config(State(state): State<Arc<ApiState>>) -> impl IntoResponse {
    let settings = state.settings.current();
    let mut public = settings.public();
    public.insert(
        "external_services".into(),
        serde_json::Value::String(browser_external_services(&settings.external_services)),
    );
    Json(public)
}

pub fn public_router() -> Router<Arc<ApiState>> {
    Router::new()
        .route("/api/v1/public/config/language", get(get_public_language))
        .route("/api/v1/public/config/shell", get(get_public_shell_config))
}

/// What a PATCH asks for, over what has been saved: refused, with every
/// value that is wrong named, when the result is not settings the server
/// takes. A setting read when the server starts may only be sent as it is.
fn patched(state: &ApiState, patch: SettingsLayer) -> Result<(SettingsLayer, Settings), Vec<SettingError>> {
    let before = state.settings.current();
    let at_setup: Vec<SettingError> = SETTINGS
        .iter()
        .filter(|setting| setting.is(Kind::Boot))
        .filter(|setting| {
            let sent = serde_json::to_value(&patch).ok().and_then(|sent| sent.get(setting.key).cloned());
            let now = serde_json::to_value(before.as_ref()).ok().and_then(|now| now.get(setting.key).cloned());
            sent.is_some_and(|sent| Some(sent) != now)
        })
        .map(|setting| SettingError::new(setting.key, Invalid::SetAtSetup))
        .collect();
    if !at_setup.is_empty() {
        return Err(at_setup);
    }
    let saved = state.settings.stored().overlay(patch);
    let after = state.settings.environment().all().overlay(saved.clone()).resolve();
    let errors = after.validate();
    if errors.is_empty() {
        Ok((saved, after))
    } else {
        Err(errors)
    }
}

pub async fn update_config(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    State(state): State<Arc<ApiState>>,
    Json(patch): Json<SettingsLayer>,
) -> impl IntoResponse {
    if !state.is_admin_uid(uid) {
        return AppError::forbidden("Admin privileges required")
            .into_response();
    }
    let before = state.settings.current();
    // The screen does not turn authentication off where the setup would not
    // have started it that way (SD-49).
    if crate::common::no_auth::switch_off_refused(
        before.auth_enabled,
        patch.auth_enabled,
        crate::common::no_auth::switching_off_is_allowed(),
    ) {
        return AppError::forbidden("Authentication cannot be turned off here: this deployment is served on an address other than the loopback, and the setup was not told to allow no authentication there (ALLOW_NO_AUTH_REMOTE)")
            .into_response();
    }
    let (saved, after) = match patched(&state, patch) {
        Ok(patched) => patched,
        Err(errors) => return AppError::invalid_settings(&errors).into_response(),
    };
    if let Err(e) = state.settings.save(&saved) {
        return AppError::internal(format!("Failed to save config: {}", e))
            .into_response();
    }
    apply_changes(&state, uid, &before, &after).await;
    (axum::http::StatusCode::OK, "Config updated").into_response()
}

/// What follows a save, for the settings it changed.
async fn apply_changes(state: &Arc<ApiState>, uid: u32, before: &Settings, after: &Settings) {
    use crate::workers::photo_reconcile::PhotoIndexSettings;
    let changed = after.changed_from(before);
    let changed = |key: &str| changed.contains(&key);

    // A switch turned on asks for what the photos indexed before lack (faces,
    // vectors); the catch-up pass finds them with the check the startup scan
    // uses. Off needs nothing done: the index reads the switches per task.
    if PhotoIndexSettings::of(after) != PhotoIndexSettings::of(before) {
        state.catch_ups.photos.request();
    }

    // The storage the admin set is out of the converters' sight from now on,
    // not from the next restart (SD-15, SD-54), and out of the AI units',
    // which read their drop-in when they start: it is written again and the
    // ones it changed restart.
    if changed("backends") {
        crate::common::converter_sandbox::hide_from_converters(&state.mount_point, &after.backends);
        crate::common::ai_unit_storage::hide_storage_from_ai_units(&state.mount_point, &after.backends);
    }

    // The mount reads the switch at once, so turning authentication off or
    // on moves the no-auth admin grant with it (common::no_auth). The
    // streams and sockets opened without a sign-in look at once, so turning
    // authentication on does not wait for their periodic look
    // (security-review-fixes-2026-10-12.md SE-30).
    state.admins.auth().set_disabled(!after.auth_enabled);
    state.session_news.announce();

    // The mount reads the shared handle, so the new level applies without a
    // remount.
    state.audit_level.set(after.audit_level);

    // A real change drops the derivative cache. That is one operation with
    // the status reset and the reconcile kick, never the file deletion alone:
    // the files went away while every asset stayed `ready`
    // (photo-preview-cache-loss-2026-09-20.md).
    let previews = changed("photo_preview_max_edge") || changed("photo_preview_webp_quality") || changed("photo_preview_video_crf");
    let heic = changed("photo_heic_high_quality_enabled");
    if previews || heic {
        crate::api::photos::invalidate_photo_derivatives(state, previews, heic, "config_update").await;
    }

    // The external mounts follow the settings at once: new ones attached,
    // dropped ones detached, changed ones opened again (段 S13f). The native
    // store's pools are read at the start only.
    if changed("backends") {
        let files = state.files.clone();
        let backends = after.backends.clone();
        let _ = tokio::task::spawn_blocking(move || files.attach_configured(&backends)).await;
    }

    // Re-run startup benchmarks so dashboard metrics reflect the new config.
    crate::ai_chat::spawn_startup_benchmarks(state.chat_context());

    let _ = state.system.log_audit(
        crate::common::audit::AuditEntry::by(uid, "web", "config", "settings")
            .gid(crate::fsops::actor::primary_gid(uid))
            .detail("Updated one or more system configuration entries"),
    );
}

/// The external mounts, the ones the settings no longer name too (admin
/// only, by the route's layer).
pub async fn list_mounts(State(state): State<Arc<ApiState>>) -> Result<Json<Vec<crate::fsops::mounts::MountListing>>, AppError> {
    let files = state.files.clone();
    let listed = tokio::task::spawn_blocking(move || files.list_external_mounts()).await.map_err(|error| AppError::internal(error.to_string()))??;
    Ok(Json(listed))
}

/// Remove a mount the settings no longer name, with every entry the tree
/// keeps for it (architecture-review-2026-10-16.md 段 S13f). The host
/// folder's and the Drive's own files stay.
pub async fn delete_mount(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    State(state): State<Arc<ApiState>>,
    axum::extract::Path(id): axum::extract::Path<u64>,
) -> Result<Json<serde_json::Value>, AppError> {
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Web);
    let files = state.files.clone();
    let removed = tokio::task::spawn_blocking(move || files.delete_mount(&ctx, id)).await.map_err(|error| AppError::internal(error.to_string()))??;
    Ok(Json(serde_json::json!({ "removed": removed })))
}

#[cfg(test)]
mod tests {
    use axum::response::IntoResponse;

    async fn patch(state: &std::sync::Arc<crate::api::ApiState>, body: serde_json::Value) -> (axum::http::StatusCode, serde_json::Value) {
        let layer = serde_json::from_value(body).unwrap();
        let response = super::update_config(crate::api::util::AuthUid(0), axum::extract::State(state.clone()), axum::Json(layer))
            .await
            .into_response();
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null))
    }

    /// AR-36: a PATCH is checked on the server, whole: every wrong value
    /// is named with a code the screen translates, and nothing is saved.
    #[tokio::test]
    async fn a_patch_with_a_wrong_value_names_it_and_saves_nothing() {
        let state = crate::api::test_support::test_state();
        let (status, body) = patch(&state, serde_json::json!({"ai_index_batch_size": 0, "photo_preview_video_crf": 64, "allow_sharing": false})).await;
        assert_eq!(status, axum::http::StatusCode::BAD_REQUEST);
        assert_eq!(body["error"], "invalid_settings");
        let fields = body["fields"].as_array().unwrap();
        assert!(fields.contains(&serde_json::json!({"field": "ai_index_batch_size", "code": "at_least", "min": 1})), "{body}");
        assert!(fields.contains(&serde_json::json!({"field": "photo_preview_video_crf", "code": "between", "min": 0, "max": 63})), "{body}");
        assert!(state.settings.current().allow_sharing, "nothing was saved");

        let (status, _) = patch(&state, serde_json::json!({"allow_sharing": false})).await;
        assert_eq!(status, axum::http::StatusCode::OK);
        assert!(!state.settings.current().allow_sharing);
        assert_eq!(state.settings.stored().allow_sharing, Some(false));
    }

    /// A setting read when the server starts is the setup's: the screen may
    /// send it back as it is, not change it.
    #[tokio::test]
    async fn the_screen_does_not_change_what_the_server_reads_at_its_start() {
        let state = crate::api::test_support::test_state();
        let mount_point = state.settings.current().mount_point.clone();
        let (status, _) = patch(&state, serde_json::json!({"mount_point": mount_point, "instance_name": "Mine"})).await;
        assert_eq!(status, axum::http::StatusCode::OK);
        let (status, body) = patch(&state, serde_json::json!({"mount_point": "/elsewhere", "api_port": 4000})).await;
        assert_eq!(status, axum::http::StatusCode::BAD_REQUEST);
        assert_eq!(
            body["fields"],
            serde_json::json!([{"field": "mount_point", "code": "set_at_setup"}, {"field": "api_port", "code": "set_at_setup"}])
        );
    }

    /// The public shell configuration is the public rows, and the backend's
    /// geocoder is not among what it says.
    #[tokio::test]
    async fn the_public_shell_configuration_is_the_public_rows() {
        let state = crate::api::test_support::test_state();
        let response = super::get_public_shell_config(axum::extract::State(state.clone())).await.into_response();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        let keys: Vec<&str> = body.as_object().unwrap().keys().map(String::as_str).collect();
        let public: Vec<&str> = crate::common::settings::SETTINGS
            .iter()
            .filter(|setting| setting.is(crate::common::settings::Kind::Public))
            .map(|setting| setting.key)
            .collect();
        assert_eq!(keys.len(), public.len(), "{keys:?}");
        assert!(public.iter().all(|key| keys.contains(key)));
        assert!(!body["external_services"].as_str().unwrap().contains("geocodingUrl"));
    }

    /// SR-85: the public shell config carries the viewers' hosts, not the
    /// backend's geocoder.
    #[test]
    fn the_browser_is_not_told_where_the_geocoder_is() {
        let shown = super::browser_external_services(
            r#"{"enabled":true,"geocodingUrl":"http://10.0.0.5/reverse","mapTileUrl":"https://t/{z}"}"#,
        );
        let shown: serde_json::Value = serde_json::from_str(&shown).unwrap();
        assert!(shown.get("geocodingUrl").is_none(), "{shown}");
        assert_eq!(shown["mapTileUrl"], "https://t/{z}");
        assert_eq!(shown["enabled"], true);
        assert_eq!(super::browser_external_services("not json"), "not json");
    }

    /// The worker reads these settings by the names its `DEFAULT_REMOTE_CONFIG`
    /// uses (its values when the backend cannot be reached). A key sent
    /// under another name is never read, and nothing says so, so every key
    /// sent here must be one of those names.
    #[test]
    fn the_worker_knows_every_key_the_worker_config_sends() {
        let sent = serde_json::to_value(super::AiWorkerConfigResponse {
            yomitoku_ocr_enabled: true,
            photo_face_detection_enabled: true,
            photo_similarity_detection_enabled: true,
            photo_semantic_search_enabled: true,
            ai_ocr_device: "auto".to_string(),
        })
        .unwrap();
        let worker = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../ai-worker/ai_worker_common.py"),
        )
        .unwrap();
        let start = worker.find("DEFAULT_REMOTE_CONFIG = {").expect("the dict");
        let dict = &worker[start..start + worker[start..].find("\n}").expect("its end")];
        for key in sent.as_object().unwrap().keys() {
            assert!(dict.contains(&format!("\"{key}\":")), "the worker does not read {key}");
        }
    }
}
