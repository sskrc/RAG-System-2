use crate::api::ApiState;
use crate::common::config::Config;
use crate::common::inode::FileKind;
use crate::common::media_types::{
    conversion_extensions_map, conversion_formats_map, conversion_media_type_for_extension,
    conversion_target_allowed, extension_lower, normalize_conversion_target_format,
};
use crate::common::metadata::ROOT_INODE;
use axum::{
    extract::{Json, Path, State},
    http::StatusCode,
    response::IntoResponse,
};
use serde_json::json;
use std::sync::Arc;

use super::util::{check_visible, extract_uid};

fn media_conversion_enabled(state: &ApiState) -> bool {
    state
        .config_store
        .load()
        .ok()
        .flatten()
        .and_then(|cfg| cfg.media_conversion_enabled)
        .or_else(|| {
            Config::load_from_env()
                .ok()
                .and_then(|cfg| cfg.media_conversion_enabled)
        })
        .unwrap_or(true)
}

#[derive(serde::Deserialize)]
pub struct ConvertRequest {
    pub source: String,
    pub target_format: String,
    pub save_to_storage: Option<bool>,
    pub options: Option<std::collections::HashMap<String, String>>,
}

pub async fn convert_media(
    State(state): State<Arc<ApiState>>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<ConvertRequest>,
) -> impl IntoResponse {
    if !media_conversion_enabled(&state) {
        return (StatusCode::FORBIDDEN, "Media conversion is disabled").into_response();
    }

    let uid = extract_uid(&headers);
    let save_to_storage = payload.save_to_storage.unwrap_or(true);

    // Resolve source to physical path and get parent info
    let (source, parent_ino, source_filename) = if payload.source.starts_with("uuid:") {
        let uuid = &payload.source[5..];
        let inode = match state.metadata.get_inode_by_uuid(uuid) {
            Ok(Some(i)) => i,
            _ => return (StatusCode::NOT_FOUND, "Source file not found").into_response(),
        };

        if !check_visible(&state, &inode, uid) {
            return (StatusCode::FORBIDDEN, "Read access denied").into_response();
        }

        // Opened now and held by the job: a path checked here and opened
        // by ffmpeg later let a directory swapped for a symlink in between
        // send root's ffmpeg outside an fs backend's root
        // (security-review-2026-10-06.md SR-93).
        let source = match crate::storage::local_read::local_read(
            &state.storage,
            state.metadata.as_ref(),
            Some(uuid),
            inode.id,
        ) {
            Some(source) => source,
            None => return (StatusCode::NOT_FOUND, "Physical file not found").into_response(),
        };

        (source, inode.parent_id, inode.name.clone())
    } else {
        if !state.is_admin_uid(uid) {
            return (
                StatusCode::FORBIDDEN,
                "Direct path usage restricted to admins",
            )
                .into_response();
        }
        let p = std::path::Path::new(&payload.source);
        let name = p
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        (
            crate::storage::local_read::LocalRead::at(std::path::PathBuf::from(&payload.source)),
            ROOT_INODE,
            name,
        )
    };

    let source_ext = match extension_lower(&source_filename) {
        Some(ext) => ext,
        None => {
            return (
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                "Source file has no extension",
            )
                .into_response()
        }
    };
    let source_media_type = match conversion_media_type_for_extension(&source_ext) {
        Some(media_type) => media_type,
        None => {
            return (
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                format!("Unsupported conversion input extension: {source_ext}"),
            )
                .into_response()
        }
    };
    let target_format = match normalize_conversion_target_format(&payload.target_format) {
        Some(format) => format,
        None => return (StatusCode::BAD_REQUEST, "Unsupported target format").into_response(),
    };
    if !conversion_target_allowed(source_media_type, &target_format) {
        return (
            StatusCode::BAD_REQUEST,
            format!(
                "Target format {target_format} is not supported for {source_media_type} inputs"
            ),
        )
            .into_response();
    }

    // Generate output filename
    let source_stem = std::path::Path::new(&source_filename)
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let output_filename = format!("{}.{}", source_stem, target_format);

    if save_to_storage {
        let parent = match state.metadata.get_inode(parent_ino) {
            Ok(Some(parent)) => parent,
            Ok(None) => {
                return (StatusCode::NOT_FOUND, "Output directory not found").into_response();
            }
            Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
        };

        match super::util::write_denial(&state, &parent, uid) {
            None => {}
            Some(StatusCode::FORBIDDEN) => {
                return (StatusCode::FORBIDDEN, "Write access denied").into_response()
            }
            Some(status) => return (status, "Output directory not found").into_response(),
        }

        if parent.kind != FileKind::Directory {
            return (
                StatusCode::BAD_REQUEST,
                "Output destination is not a directory",
            )
                .into_response();
        }
    }

    let job_id = match state.conversion_manager.start_job(
        source,
        source_media_type,
        target_format,
        payload.options,
        output_filename,
        parent_ino,
        uid,
        save_to_storage,
    ) {
        Ok(job_id) => job_id,
        // The disk is at its floor: 507, as an upload is (SE-59).
        Err(refused @ crate::workers::ffmpeg_worker::StartRefused::DiskFull) => {
            return (StatusCode::INSUFFICIENT_STORAGE, refused.to_string()).into_response()
        }
        // As many as this user (or the server) may have: not started
        // (security-review-2026-10-10.md SD-19).
        Err(refused) => return (StatusCode::TOO_MANY_REQUESTS, refused.to_string()).into_response(),
    };

    Json(json!({ "job_id": job_id })).into_response()
}

pub async fn get_activity(State(state): State<Arc<ApiState>>) -> impl IntoResponse {
    if !media_conversion_enabled(&state) {
        return (StatusCode::FORBIDDEN, "Media conversion is disabled").into_response();
    }

    Json(json!(state.conversion_manager.get_activity())).into_response()
}

/// Look up a job and make sure the caller owns it (or is an admin). Unknown and
/// foreign jobs both yield 404 so job ids of other users cannot be probed.
fn load_owned_job(
    state: &ApiState,
    headers: &axum::http::HeaderMap,
    job_id: &str,
) -> Result<crate::workers::ffmpeg_worker::ConversionJob, axum::response::Response> {
    let uid = extract_uid(headers);
    match state.conversion_manager.get_job(job_id) {
        Some(job) if job.owner_uid == uid || state.is_admin_uid(uid) => Ok(job),
        _ => Err((StatusCode::NOT_FOUND, "Job not found").into_response()),
    }
}

pub async fn get_job_status(
    State(state): State<Arc<ApiState>>,
    headers: axum::http::HeaderMap,
    Path(job_id): Path<String>,
) -> impl IntoResponse {
    if !media_conversion_enabled(&state) {
        return (StatusCode::FORBIDDEN, "Media conversion is disabled").into_response();
    }

    match load_owned_job(&state, &headers, &job_id) {
        Ok(job) => Json(json!(job)).into_response(),
        Err(response) => response,
    }
}

pub async fn cancel_job(
    State(state): State<Arc<ApiState>>,
    headers: axum::http::HeaderMap,
    Path(job_id): Path<String>,
) -> impl IntoResponse {
    if !media_conversion_enabled(&state) {
        return (StatusCode::FORBIDDEN, "Media conversion is disabled").into_response();
    }

    if let Err(response) = load_owned_job(&state, &headers, &job_id) {
        return response;
    }
    state.conversion_manager.cancel_job(&job_id);
    StatusCode::NO_CONTENT.into_response()
}

#[derive(serde::Serialize)]
pub struct Capabilities {
    pub extensions: std::collections::HashMap<String, String>, // ext -> type (audio/video/image)
    pub formats: std::collections::HashMap<String, Vec<String>>, // type -> target formats
}

pub async fn get_capabilities(State(state): State<Arc<ApiState>>) -> impl IntoResponse {
    if !media_conversion_enabled(&state) {
        return (StatusCode::FORBIDDEN, "Media conversion is disabled").into_response();
    }

    let extensions = conversion_extensions_map();
    let formats = conversion_formats_map()
        .into_iter()
        .map(|(media_type, formats)| {
            (
                media_type,
                formats.into_iter().map(str::to_string).collect::<Vec<_>>(),
            )
        })
        .collect();

    Json(Capabilities {
        extensions,
        formats,
    })
    .into_response()
}

pub async fn download_job_result(
    State(state): State<Arc<ApiState>>,
    headers: axum::http::HeaderMap,
    Path(job_id): Path<String>,
) -> impl IntoResponse {
    if !media_conversion_enabled(&state) {
        return (StatusCode::FORBIDDEN, "Media conversion is disabled").into_response();
    }

    let job = match load_owned_job(&state, &headers, &job_id) {
        Ok(job) => job,
        Err(response) => return response,
    };

    if job.status != crate::workers::ffmpeg_worker::JobStatus::Completed {
        return (StatusCode::BAD_REQUEST, "Job not completed").into_response();
    }

    // Check if file exists at target (temp path)
    if !std::path::Path::new(&job.target).exists() {
        return (StatusCode::NOT_FOUND, "Result file expired or deleted").into_response();
    }

    let file = match tokio::fs::File::open(&job.target).await {
        Ok(f) => f,
        Err(_) => {
            return (StatusCode::INTERNAL_SERVER_ERROR, "Failed to open file").into_response();
        }
    };

    let stream = tokio_util::io::ReaderStream::new(file);
    let body = axum::body::Body::from_stream(stream);

    let filename = job
        .output_filename
        .unwrap_or_else(|| "download.bin".to_string());
    (
        [(axum::http::header::CONTENT_DISPOSITION, result_disposition(&filename))],
        body,
    )
        .into_response()
}

/// The download's header. The name is the source's stem, which can hold a
/// quote or a control character (a name made over FUSE or SMB): put straight
/// into `filename="..."` it cut the name short, or made the header invalid and
/// the `unwrap` panicked the request (security-review-2026-10-06.md SR-55).
fn result_disposition(filename: &str) -> axum::http::HeaderValue {
    axum::http::HeaderValue::from_str(&super::util::attachment_disposition(filename))
        .unwrap_or_else(|_| axum::http::HeaderValue::from_static("attachment"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// SE-59: the request for a conversion on a disk at its free-space floor
    /// is answered 507 (and not 429 or 500), and starts no job.
    #[tokio::test]
    async fn a_conversion_on_a_disk_at_its_floor_is_answered_507() {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let upload = pool.join("upload");
        std::fs::write(&upload, b"x").unwrap();
        let clip = state
            .metadata
            .import_file(ROOT_INODE, "clip.mp4", &upload, 1000, 1000, 0o644, crate::common::inode::Acl::default(), None)
            .unwrap();
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("X-User-ID", "1000".parse().unwrap());
        let request = || ConvertRequest {
            source: format!("uuid:{}", clip.file_uuid.clone().unwrap()),
            target_format: "webm".to_string(),
            save_to_storage: Some(false),
            options: None,
        };
        {
            let _floor = crate::common::disk_floor::FloorForTest::set(1 << 60);
            let response = convert_media(State(state.clone()), headers.clone(), Json(request()))
                .await
                .into_response();
            assert_eq!(response.status(), StatusCode::INSUFFICIENT_STORAGE);
        }
        assert_eq!(state.conversion_manager.get_activity().total, 0, "no job was made");
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SR-55: a result named after a source with a quote, a control
    /// character or non-ASCII text still gets a valid header, with the whole
    /// name in `filename*` and nothing that ends `filename="..."` early.
    #[test]
    fn a_result_name_from_any_source_makes_a_valid_header() {
        for (name, encoded) in [
            ("report\".mp3", "report%22.mp3"),
            ("line\nbreak.mp4", "line%0Abreak.mp4"),
            ("ctrl\u{1}.wav", "ctrl%01.wav"),
            ("議事録.mp3", "%E8%AD%B0%E4%BA%8B%E9%8C%B2.mp3"),
        ] {
            let value = result_disposition(name);
            let text = value.to_str().expect("an ASCII header value");
            assert!(text.contains(&format!("filename*=UTF-8''{encoded}")), "{text}");
            let fallback = text
                .strip_prefix("attachment; filename=\"")
                .and_then(|rest| rest.split_once("\"; filename*="))
                .map(|(fallback, _)| fallback)
                .unwrap_or_else(|| panic!("one quoted fallback in {text}"));
            assert!(!fallback.contains(['"', '\\', ';']), "{text}");
            assert!(fallback.chars().all(|ch| ch.is_ascii_graphic()), "{text}");
        }
    }
}
