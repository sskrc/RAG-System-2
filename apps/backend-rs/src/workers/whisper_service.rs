//! Standalone whisper transcription service.
//!
//! Always-on HTTP API that manages a `whisper-server` child process: the
//! model is loaded by spawning the child (POST /api/ai/load or lazily on the
//! first request) and evicted by killing it (POST /api/ai/unload) — process
//! exit is a hard guarantee that the memory is back. Requests are handled
//! strictly one at a time; concurrent callers queue on the session lock.

use axum::extract::{DefaultBodyLimit, Multipart, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::json;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;
use uuid::Uuid;

use super::rag_index_worker::{
    transcription_looks_degenerate, WhisperRuntime, WhisperServerSession,
};

struct ServiceState {
    runtime: WhisperRuntime,
    /// Also serves as the inference lock: held for the whole transcription,
    /// so requests run one at a time in arrival order.
    session: Mutex<Option<WhisperServerSession>>,
    internal_token: Option<String>,
}

fn check_token(state: &ServiceState, headers: &HeaderMap) -> Result<(), (StatusCode, String)> {
    let Some(expected) = state.internal_token.as_deref() else {
        return Err((
            StatusCode::SERVICE_UNAVAILABLE,
            "Internal API token is not configured".to_string(),
        ));
    };
    let provided = headers
        .get("X-Internal-Token")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    if provided != expected {
        return Err((StatusCode::FORBIDDEN, "Invalid internal token".to_string()));
    }
    Ok(())
}

async fn status(
    headers: HeaderMap,
    State(state): State<Arc<ServiceState>>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    check_token(&state, &headers)?;
    let loaded = state.session.lock().await.is_some();
    Ok(Json(json!({
        "status": "ok",
        "mode": "whisper",
        "enabled": state.runtime.is_enabled(),
        "loaded": loaded,
        "model": state.runtime.model_path(),
    })))
}

async fn load(
    headers: HeaderMap,
    State(state): State<Arc<ServiceState>>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    check_token(&state, &headers)?;
    let mut session = state.session.lock().await;
    if session.is_none() {
        *session = state.runtime.start_server().await;
    }
    let loaded = session.is_some();
    Ok(Json(json!({"status": "ok", "loaded": loaded})))
}

async fn unload(
    headers: HeaderMap,
    State(state): State<Arc<ServiceState>>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    check_token(&state, &headers)?;
    let mut session = state.session.lock().await;
    if let Some(active) = session.take() {
        // Killing the child is the hard memory-eviction guarantee.
        active.shutdown().await;
    }
    Ok(Json(json!({"status": "ok"})))
}

async fn transcribe(
    headers: HeaderMap,
    State(state): State<Arc<ServiceState>>,
    mut multipart: Multipart,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    check_token(&state, &headers)?;
    if !state.runtime.is_enabled() {
        return Err((
            StatusCode::SERVICE_UNAVAILABLE,
            "whisper model is not configured".to_string(),
        ));
    }

    // Persist the uploaded media to a temp file (any container format; the
    // runtime normalizes it with ffmpeg).
    let mut media_path: Option<PathBuf> = None;
    let mut suffix = ".bin".to_string();
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|error| (StatusCode::BAD_REQUEST, error.to_string()))?
    {
        if field.name() != Some("file") {
            continue;
        }
        if let Some(file_name) = field.file_name() {
            if let Some(extension) = std::path::Path::new(file_name)
                .extension()
                .and_then(|value| value.to_str())
            {
                suffix = format!(".{extension}");
            }
        }
        let bytes = field
            .bytes()
            .await
            .map_err(|error| (StatusCode::BAD_REQUEST, error.to_string()))?;
        let path = std::env::temp_dir().join(format!("whisper-svc-{}{suffix}", Uuid::new_v4()));
        let mut file = tokio::fs::File::create(&path)
            .await
            .map_err(|error| (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
        file.write_all(&bytes)
            .await
            .map_err(|error| (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
        file.flush()
            .await
            .map_err(|error| (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
        media_path = Some(path);
        break;
    }
    let Some(media_path) = media_path else {
        return Err((
            StatusCode::BAD_REQUEST,
            "multipart field 'file' is required".to_string(),
        ));
    };

    // One transcription at a time; the child server is started lazily and
    // stays resident until an explicit unload.
    let mut session = state.session.lock().await;
    if session.is_none() {
        *session = state.runtime.start_server().await;
    }
    let outcome = match session.as_ref() {
        Some(active) => {
            let result = state
                .runtime
                .transcribe_via_server(active, &media_path)
                .await;
            if result.is_err() {
                // The child may be wedged; kill it so the next request
                // starts fresh, then fall back to the CLI for this one.
                if let Some(active) = session.take() {
                    active.shutdown().await;
                }
            }
            result
        }
        None => Err("whisper-server failed to start".to_string()),
    };
    let outcome = match outcome {
        // whisper-server's decoder state degrades across requests: the same
        // audio that decodes fine on a fresh server collapses into one
        // hallucinated phrase per window after a few files. Treat a
        // degenerate result like a failure — kill the server so the next
        // file starts clean, and redo this file via the CLI.
        Ok(result) if transcription_looks_degenerate(&result) => {
            eprintln!(
                "whisper service: server output looks like a repetition loop; restarting server and using CLI fallback"
            );
            if let Some(active) = session.take() {
                active.shutdown().await;
            }
            match state
                .runtime
                .transcribe_media_file(&media_path, "upload", "media")
                .await
            {
                Ok(cli_result) => Ok(cli_result),
                Err(error) => {
                    eprintln!(
                        "whisper service: CLI fallback failed ({error}); keeping server output"
                    );
                    Ok(result)
                }
            }
        }
        Ok(result) => Ok(result),
        Err(server_error) => {
            eprintln!("whisper service: server path failed ({server_error}); using CLI fallback");
            state
                .runtime
                .transcribe_media_file(&media_path, "upload", "media")
                .await
        }
    };
    drop(session);
    let _ = tokio::fs::remove_file(&media_path).await;

    match outcome {
        Ok(result) => Ok(Json(serde_json::to_value(result).unwrap_or_default())),
        Err(error) => Err((StatusCode::INTERNAL_SERVER_ERROR, error)),
    }
}

pub async fn run() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let state = Arc::new(ServiceState {
        runtime: WhisperRuntime::from_env(),
        session: Mutex::new(None),
        internal_token: std::env::var("FS_INTERNAL_API_TOKEN")
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty()),
    });

    let app = Router::new()
        .route("/api/ai/status", get(status))
        .route("/api/ai/load", post(load))
        .route("/api/ai/unload", post(unload))
        .route("/api/ai/transcribe", post(transcribe))
        .layer(DefaultBodyLimit::max(8 * 1024 * 1024 * 1024))
        .with_state(state);

    let host = std::env::var("WHISPER_SERVICE_HOST").unwrap_or_else(|_| "127.0.0.1".to_string());
    let port: u16 = std::env::var("WHISPER_SERVICE_PORT")
        .ok()
        .and_then(|value| value.trim().parse().ok())
        .unwrap_or(8604);
    let listener = tokio::net::TcpListener::bind((host.as_str(), port)).await?;
    println!("Whisper service listening on {host}:{port}");
    axum::serve(listener, app).await?;
    Ok(())
}
