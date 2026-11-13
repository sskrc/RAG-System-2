use crate::api::error::AppError;
use crate::api::ApiState;
use crate::common::settings::{Invalid, Kind, SettingError, Settings, SettingsLayer, SETTINGS};
use axum::{extract::State, response::IntoResponse, routing::get, Json, Router};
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

/// What the index worker is given of the settings (`/api/v1/worker/config`):
/// every setting but the app's own AI-Router token, which the worker, the
/// least-trusted process that reads the files, does not hold: it asks with
/// the token of its own (ai-router-finishing-2026-11-01.md).
pub async fn get_worker_config(crate::api::util::AuthUid(uid): crate::api::util::AuthUid, State(state): State<Arc<ApiState>>) -> impl IntoResponse {
    if !state.is_admin_uid(uid) {
        return AppError::forbidden("Admin privileges required").into_response();
    }
    Json(state.settings.current().for_index_worker()).into_response()
}

/// The public rows of the settings (`Kind::Public`): the page needs them
/// before it renders anything, and a share's visitor, who has not signed in,
/// too (the instance's name and language among them). Host names and
/// switches, nothing secret. Upscaling shows as on only where it is offered
/// (AI-Router has an upscaler that answers), so the page offers nothing that
/// cannot run.
pub async fn get_public_shell_config(State(state): State<Arc<ApiState>>) -> impl IntoResponse {
    let settings = state.settings.current();
    let mut public = settings.public();
    public.insert("image_upscale_enabled".into(), crate::services::user_jobs::upscale_served(&settings, &state.liveness).into());
    Json(public)
}

pub fn public_router() -> Router<Arc<ApiState>> {
    Router::new()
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
    let after = state.settings.environment().resolve(&saved);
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
    let offered = state.settings.offered();
    if PhotoIndexSettings::of(&after.in_effect(&offered)) != PhotoIndexSettings::of(&before.in_effect(&offered)) {
        state.catch_ups.photos.request();
    }

    // The storage the admin set is out of the converters' sight from now on,
    // not from the next restart (SD-15, SD-54), and out of the parsing units',
    // which read their drop-in when they start: it is written again and the
    // ones it changed restart.
    if changed("backends") {
        crate::common::converter_sandbox::hide_from_converters(&state.mount_point, &after.backends);
        crate::common::parser_unit_storage::hide_storage_from_parser_units(&state.mount_point, &after.backends);
    }

    // The mount reads the switch at once, so turning authentication off or
    // on moves the no-auth admin grant with it (common::no_auth). The
    // streams and sockets opened without a sign-in look at once, so turning
    // authentication on does not wait for their periodic look
    // (security-review-fixes-2026-10-12.md SE-30).
    state.admins.auth().set_disabled(!after.auth_enabled);
    state.session_news.announce();

    // A row added or moved is asked at once, not at the next round.
    if changed("ai_router_url") || changed("ai_router_token") {
        state.liveness.wake();
    }

    // A RAG stage a row serves now that none did: the files indexed without
    // it are found by the reconcile pass, now rather than at its next round
    // (ai-feature-availability-2026-10-27.md).
    {
        use crate::workers::rag_index_state::served_rag_stages;
        let before = served_rag_stages(before, &offered);
        if served_rag_stages(after, &offered).iter().any(|stage| !before.contains(stage)) {
            state.catch_ups.rag.request();
        }
    }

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

    /// The index worker is not given the app's own AI-Router token: it asks with the token of its own, and
    /// has none rather than the app's (ai-router-finishing-2026-11-01.md).
    #[tokio::test]
    async fn the_index_worker_is_not_given_the_apps_router_token() {
        let state = crate::api::test_support::test_state();
        state.settings.save(&crate::common::settings::SettingsLayer { ai_router_token: Some("air_app".into()), ai_router_worker_token: Some("air_worker".into()), ..Default::default() }).unwrap();
        let response = super::get_worker_config(crate::api::util::AuthUid(0), axum::extract::State(state.clone())).await.into_response();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let given: crate::common::settings::Settings = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(given.ai_router_token, "");
        assert_eq!(given.worker_router_token(), "air_worker");
        assert_eq!(state.settings.current().ai_router_token, "air_app", "the app keeps its own");
    }

    /// The chat server's token, and a key in its address's path, leave the backend in the admin's own
    /// settings only (`GET /config`, every secret, as the other secrets): not in the public rows, not to the
    /// index worker, not in the AI report, not in a refusal (ai-chat-settings-s1-2026-11-12.md).
    #[tokio::test]
    async fn the_chat_servers_token_is_in_the_admins_settings_only() {
        const TOKEN: &str = "aic_CONFIGapiTOKENsecret0123456789abcdefghijklm";
        const PATH_KEY: &str = "k-CONFIGapiPATHkey";
        let state = crate::api::test_support::test_state();
        let address = crate::common::settings::ServiceUrl::new(&format!("https://chat.example.com/{PATH_KEY}"));
        state
            .settings
            .save(&crate::common::settings::SettingsLayer { ai_chat_url: Some(address.clone()), ai_chat_token: Some(TOKEN.into()), ..Default::default() })
            .unwrap();
        let text = |response: axum::response::Response| async move {
            String::from_utf8(axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap().to_vec()).unwrap()
        };
        let admin = text(super::get_config(crate::api::util::AuthUid(0), axum::extract::State(state.clone())).await.into_response()).await;
        assert!(admin.contains(TOKEN) && admin.contains(PATH_KEY), "the admin's settings hold every secret");
        let answers = [
            ("worker", text(super::get_worker_config(crate::api::util::AuthUid(0), axum::extract::State(state.clone())).await.into_response()).await),
            ("public", text(super::get_public_shell_config(axum::extract::State(state.clone())).await.into_response()).await),
            ("ai-backends", text(crate::api::ai_backends::get_ai_backends(axum::extract::State(state.clone())).await.into_response()).await),
            ("not a user", text(super::get_config(crate::api::util::AuthUid(10_001), axum::extract::State(state.clone())).await.into_response()).await),
        ];
        for (name, body) in &answers {
            assert!(!body.contains(TOKEN) && !body.contains(PATH_KEY) && !body.contains("chat.example.com"), "{name}: {body}");
        }
        // A refused PATCH names the setting and the code, never the value.
        let (status, body) = patch(&state, serde_json::json!({"ai_chat_url": format!("https://chat.example.com/{TOKEN}"), "ai_chat_token": TOKEN})).await;
        assert_eq!(status, axum::http::StatusCode::BAD_REQUEST);
        assert_eq!(body["fields"], serde_json::json!([{"field": "ai_chat_url", "code": "secret_in_url"}]));
        assert!(!body.to_string().contains(TOKEN), "{body}");
        assert_eq!(state.settings.current().ai_chat_url, address, "nothing was saved");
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

    /// ai-feature-availability-2026-10-27.md, ai-router-2026-11-01.md C1: a stage
    /// the router's token may use and the switches now ask for asks the reconcile
    /// pass for the files indexed without it; a stage the token may not use, or
    /// that the switches do not ask for, does not.
    #[tokio::test]
    async fn a_stage_the_switches_now_ask_for_and_the_token_may_use_brings_the_files_back() {
        use ai_contract::ai_services::{Offered, ServiceKind};
        let state = crate::api::test_support::test_state();
        state.settings.set_offered(Offered::of([ServiceKind::Ocr]));
        let (status, _) = patch(&state, serde_json::json!({"whisper_transcription_enabled": false, "yomitoku_ocr_enabled": false})).await;
        assert_eq!(status, axum::http::StatusCode::OK);
        state.catch_ups.rag.take_pending();
        patch(&state, serde_json::json!({"whisper_transcription_enabled": true})).await;
        assert!(!state.catch_ups.rag.is_pending(), "the token may not use whisper");
        patch(&state, serde_json::json!({"yomitoku_ocr_enabled": true})).await;
        assert!(state.catch_ups.rag.is_pending(), "the token may use OCR");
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
        assert_eq!(body["external_services"]["geocodingUrl"], "", "the geocoder is the backend's alone (SR-85)");
    }

}
