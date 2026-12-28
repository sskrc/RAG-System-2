//! Inside an archive: its entries, one entry's bytes, and whether a ZIP
//! is a ROM set.

use super::*;

/// An archive's entries, and whether a limit cut the list short: in the body,
/// where every reader of the entries finds it (it was a header nobody read;
/// feature-gaps-2026-12-28.md 69).
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ArchiveContents {
    pub entries: Vec<crate::common::archive::ArchiveEntry>,
    pub truncated: bool,
}

pub async fn list_archive_contents(
    access: crate::api::file_access::FileAccess,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    let inode = access.inode().clone();

    // 2. Open physical file (as its backend opened it: SR-91)
    let Some(readable) = state.files.read(&inode).ok() else {
        return AppError::from(StatusCode::NOT_FOUND).into_response();
    };
    let path = readable.path().to_path_buf();

    // As named: the one entry of a compressed file takes its name from it.
    let filename = inode.name.clone();

    // 3. Read entries based on extension, one of a few heavy reads at a time.
    // The slot goes into the thread that reads, not this future: a client
    // that hangs up drops the future, and the thread - up to 256 MiB of
    // decompression - used to run on with the slot already given back
    // (SD-1). It is told to stop instead.
    let Some(slot) = crate::common::heavy_read::enter().await else {
        return AppError::from(crate::common::heavy_read::Busy).into_response();
    };
    let cancel = crate::common::heavy_read::Cancel::default();
    let _stop_when_dropped = cancel.on_drop();
    let res = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        list_archive(&path, &filename, ARCHIVE_LIST_MAX_READ, &cancel)
    })
    .await;

    match res {
        Ok(Ok(listing)) => {
            (StatusCode::OK, Json(ArchiveContents { entries: listing.entries, truncated: listing.truncated })).into_response()
        }
        Ok(Err(e)) => AppError::internal(e).into_response(),
        Err(e) => AppError::internal(e.to_string()).into_response(),
    }
}

/// The folders and messages of an Outlook data file or an Outlook for Mac
/// export, read in the parser helper (`common::mail_archive`).
pub async fn mail_archive(
    access: crate::api::file_access::FileAccess,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    let inode = access.inode().clone();
    let Some(readable) = state.files.read(&inode).ok() else {
        return AppError::from(StatusCode::NOT_FOUND).into_response();
    };
    let path = readable.path().to_path_buf();
    let kind = inode.name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    let Some(slot) = crate::common::heavy_read::enter().await else {
        return AppError::from(crate::common::heavy_read::Busy).into_response();
    };
    let limit = archive_extract_max_bytes();
    let res = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        crate::common::parse_helper::mail_archive(&kind, &path, limit)
    })
    .await;
    match res {
        Ok(Ok(archive)) => (StatusCode::OK, Json(archive)).into_response(),
        Ok(Err(e)) if e.starts_with(crate::common::archive::ARCHIVE_UNSUPPORTED_METHOD) => {
            AppError::new(StatusCode::UNPROCESSABLE_ENTITY, e).into_response()
        }
        Ok(Err(e)) => AppError::internal(e).into_response(),
        Err(e) => AppError::internal(e.to_string()).into_response(),
    }
}

pub async fn detect_rom_type(
    access: crate::api::file_access::FileAccess,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    let inode = access.inode().clone();

    let filename = inode.name.to_ascii_lowercase();
    if !filename.ends_with(".zip") {
        return (
            StatusCode::OK,
            Json(RomDetectionResponse {
                is_mame_rom: false,
                system: None,
                confidence: 0.0,
                reason: "Only .zip detection is supported".to_string(),
            }),
        )
            .into_response();
    }

    // As its backend opened it (security-review-fixes-2026-10-06.md SR-91).
    let Some(readable) = state.files.read(&inode).ok() else {
        return AppError::not_found("File not found in any storage pool").into_response();
    };
    let path = readable.path().to_path_buf();

    // Reads a ZIP's whole central directory, for whoever asks (a share link
    // reaches this without an account): one of a few heavy reads at a time,
    // the slot held by the thread that reads (SD-8).
    let Some(slot) = crate::common::heavy_read::enter().await else {
        return AppError::from(crate::common::heavy_read::Busy).into_response();
    };
    let result = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        detect_rom_from_zip_path(&path)
    })
    .await;
    match result {
        Ok(Ok(detection)) => (StatusCode::OK, Json(detection)).into_response(),
        Ok(Err(e)) => AppError::internal(e).into_response(),
        Err(e) => AppError::internal(e.to_string()).into_response(),
    }
}

pub async fn get_archive_file_content(
    access: crate::api::file_access::FileAccess,
    axum::extract::Query(params): axum::extract::Query<std::collections::HashMap<String, String>>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    let target_path = match params.get("path") {
        Some(p) => p.clone(),
        None => return AppError::bad_request("Missing path parameter").into_response(),
    };
    let inode = access.inode().clone();

    // 2. Open physical file
    // Held while the archive is read (a host folder's file is read through
    // its descriptor).
    let readable = match state.files.read(&inode) {
        Ok(readable) => readable,
        Err(_) => return AppError::from(StatusCode::NOT_FOUND).into_response(),
    };
    let physical_path = readable.path().to_path_buf();

    let filename = inode.name.to_lowercase();

    // 3. Extract content (bounded: see archive_extract_max_bytes), one of a
    // few heavy reads at a time, streamed out as it is decompressed (SC-2).
    let Some(slot) = crate::common::heavy_read::enter().await else {
        return AppError::from(crate::common::heavy_read::Busy).into_response();
    };
    let target_path_for_mime = target_path.clone();
    let limit = archive_extract_max_bytes();
    let (head_tx, head_rx) = tokio::sync::oneshot::channel();
    let (outlet, chunk_rx) =
        crate::common::heavy_read::outlet(ARCHIVE_STREAM_CHUNKS_IN_FLIGHT, crate::common::heavy_read::stall_limit());
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        let mut sink = ArchiveEntrySink { head: Some(head_tx), chunks: outlet, limit };
        let result = extract_archive_entry(&physical_path, &filename, &target_path, &mut sink);
        sink.finish(result);
    });
    let res = head_rx.await;

    match res {
        Ok(Ok(())) => {
            let mime = served_content_type(&crate::common::media_types::content_type_for_name(
                &target_path_for_mime,
            ));
            // Also reached anonymously through a public share's
            // /archive/extract, so an HTML entry inside a zip is exactly the
            // stored-XSS case the guard exists for.
            guard_user_content(axum::response::Response::builder(), &mime)
                .header("Content-Type", mime)
                .body(Body::from_stream(chunk_rx))
                .unwrap()
                .into_response()
        }
        Ok(Err(e)) => {
            if e == ARCHIVE_SKIP_TOO_LARGE {
                AppError::new(StatusCode::PAYLOAD_TOO_LARGE, format!(
                        "This solid archive would have to be decompressed past {} bytes to reach the entry",
                        ARCHIVE_SOLID_SKIP_MAX_BYTES
                    ))
                    .into_response()
            } else if e.starts_with("FILE_NOT_FOUND:") {
                AppError::not_found(e).into_response()
            } else if e == ARCHIVE_ENTRY_ENCRYPTED {
                AppError::new(StatusCode::UNPROCESSABLE_ENTITY, "Archive entry is encrypted; opening it needs a password")
                    .into_response()
            } else if e.starts_with(crate::common::archive::ARCHIVE_UNSUPPORTED_METHOD) {
                AppError::new(StatusCode::UNPROCESSABLE_ENTITY, format!("This archive entry cannot be opened: {e}")).into_response()
            } else if e == ARCHIVE_ENTRY_TOO_LARGE {
                AppError::new(StatusCode::PAYLOAD_TOO_LARGE, format!(
                        "Archive entry exceeds the preview limit of {} bytes",
                        limit
                    ))
                    .into_response()
            } else {
                AppError::internal(e).into_response()
            }
        }
        Err(e) => AppError::internal(e.to_string()).into_response(),
    }
}
