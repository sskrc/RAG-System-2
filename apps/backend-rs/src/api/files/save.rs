//! A file's contents replaced (`PUT /files/:uuid`), and a picture turned
//! by its EXIF orientation.

use super::*;

/// How many JSON saves of `PUT /files/:uuid` are parsed at once (SD-9): each
/// holds the text it makes, up to the JSON limit.
fn json_content_slots() -> &'static tokio::sync::Semaphore {
    static SLOTS: std::sync::OnceLock<tokio::sync::Semaphore> = std::sync::OnceLock::new();
    SLOTS.get_or_init(|| tokio::sync::Semaphore::new(4))
}

/// `PUT /files/:uuid` — replace a file's contents.
///
/// Accepts either the legacy JSON body `{"content": "<text>"}` (text editors,
/// draw.io) or, for any non-JSON `Content-Type` such as
/// `application/octet-stream`, the raw request body as the new file bytes
/// (binary editors such as the Scratch viewer saving an `.sb3`).
///
/// The body is read last, streamed to a temp file with a cap: a `Bytes`
/// argument collected up to 1 GiB in memory before the file or the caller's
/// Write was looked at, for any uuid, existing or not
/// (security-review-fixes-2026-10-06.md SR-88, the shape of SR-2).
pub async fn update_file_content(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid, headers: axum::http::HeaderMap,
    Path(uuid): Path<String>,
    State(state): State<Arc<crate::api::ApiState>>,
    request: axum::extract::Request,
) -> impl IntoResponse {

    let is_json = headers
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|ct| {
            ct.split(';')
                .next()
                .unwrap_or("")
                .trim()
                .eq_ignore_ascii_case("application/json")
        })
        .unwrap_or(false);

    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Web);
    let inode = match state.metadata.get_inode_by_uuid(&uuid) {
        Ok(Some(i)) => i,
        Ok(None) => return AppError::not_found("File not found").into_response(),
        Err(e) => return AppError::internal(e.to_string()).into_response(),
    };
    if let Err(error) = state.files.plan_replace(&ctx, inode.id) {
        return AppError::from(error).into_response();
    }

    // The JSON form is a text editor's save: the same size the editor opens
    // for (SD-9). It is parsed into a String, so a 1 GiB body of it held
    // about 2 GiB per request; the raw form is only copied from the file.
    let limit = if is_json {
        crate::api::editor_collab::collab_save_body_limit()
    } else {
        crate::api::BODY_LIMIT_FILE as u64
    };
    let declared = headers
        .get(axum::http::header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok());
    if declared.is_some_and(|length| length > limit) {
        return AppError::new(StatusCode::PAYLOAD_TOO_LARGE, "Request body is too large").into_response();
    }
    let staged = match Staged::receive(request.into_body().into_data_stream(), Cap::at_most(limit)).await {
        Ok(staged) => staged,
        Err(error) => return AppError::from(error).into_response(),
    };

    // The JSON form is parsed from the staged file off the async threads,
    // and only a few at once, each holding the text it makes until it is
    // written; the raw form is copied from the file into the blob in place.
    let _parse_slot = if is_json {
        match json_content_slots().acquire().await {
            Ok(permit) => Some(permit),
            Err(_) => return AppError::new(StatusCode::SERVICE_UNAVAILABLE, "Try again").into_response(),
        }
    } else {
        None
    };
    let contents = if is_json {
        let payload = staged.path().to_path_buf();
        let parsed = tokio::task::spawn_blocking(move || {
            // Read from the file as it is parsed: reading it whole first
            // held the body twice.
            let file = std::fs::File::open(&payload).map_err(|e| AppError::internal(e.to_string()))?;
            serde_json::from_reader::<_, UpdateFileRequest>(std::io::BufReader::new(file))
                .map_err(|e| AppError::bad_request(format!("Invalid JSON payload: {}", e)))
        })
        .await
        .unwrap_or_else(|e| Err(AppError::internal(e.to_string())));
        match parsed {
            Ok(parsed) => crate::fsops::Contents::Bytes(parsed.content.into_bytes()),
            Err(refusal) => return refusal.into_response(),
        }
    } else {
        crate::fsops::Contents::File(staged.path().to_path_buf())
    };
    // The collab watcher pulls the new content into any open editor
    // session on the FileModified this sends.
    let replaced = state.files.replace_contents(&ctx, inode.id, contents).await;
    staged.discard().await;
    if let Err(error) = replaced {
        return AppError::from(error).into_response();
    }

    (StatusCode::OK, "File updated successfully").into_response()
}

pub async fn rotate_image_file(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(uuid): Path<String>,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<RotateFileRequest>,
) -> impl IntoResponse {

    let inode = match state.metadata.get_inode_by_uuid(&uuid) {
        Ok(Some(i)) => i,
        Ok(None) => return AppError::not_found("File not found").into_response(),
        Err(e) => return AppError::internal(e.to_string()).into_response(),
    };
    if !check_visible(&state, &inode, uid) {
        return AppError::not_found("File not found").into_response();
    }

    let ext = inode.name.rsplit('.').next().unwrap_or("").to_lowercase();
    if !crate::common::media_types::is_exif_rotatable_extension(&ext) {
        return AppError::new(StatusCode::UNSUPPORTED_MEDIA_TYPE, "This file format does not support EXIF rotation")
            .into_response();
    }

    // The tag is read and written in the file's turn, so rotations sent
    // together each count (PA-149). The date stays: a turn changes how the
    // picture is shown, and a photo with no capture time would move to today
    // in the timeline. The content version moves, so the thumbnail, the
    // previews, the caption and the index are made again from the turned
    // picture, as after any write.
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Web);
    let delta_degrees = payload.delta_degrees;
    let rotated = state
        .files
        .rewrite(&ctx, inode.id, crate::storage::native::Mtime::Keep, move |path| {
            use crate::common::exif_orientation as exif;
            let current = exif::orientation_to_degrees(exif::read_orientation_numeric(path));
            let turned = exif::degrees_to_orientation(exif::normalize_degrees(current as i32 + delta_degrees));
            exif::write_orientation(path, turned)?;
            Ok(turned)
        })
        .await;
    let new_orientation = match rotated {
        Ok((_, orientation)) => orientation,
        Err(error) => return AppError::from(error).into_response(),
    };
    // The listings read the orientation from the media row; the media worker
    // writes the same once it reads the file again.
    let _ = state.media_metadata_store.update_orientation(
        &uuid,
        crate::common::exif_orientation::numeric_to_orientation_string(new_orientation),
    );

    let rotated_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    (
        StatusCode::OK,
        Json(RotateFileResponse {
            orientation_degrees: crate::common::exif_orientation::orientation_to_degrees(new_orientation),
            rotated_at,
        }),
    )
        .into_response()
}
