//! COPY and MOVE, with the `Destination` and `Overwrite` headers.

use super::*;

pub(super) async fn handle_copy_move(
    uid: u32,
    headers: &HeaderMap,
    state: Arc<crate::api::ApiState>,
    source_segments: Vec<String>,
    is_move: bool,
) -> Response {
    use crate::common::fs_error::FsError;
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::WebDav);
    let Some(source_name) = source_segments.last().cloned() else {
        return (
            StatusCode::METHOD_NOT_ALLOWED,
            "Cannot copy or move WebDAV root",
        )
            .into_response();
    };
    // The name in the request, in the directory the request names: a MOVE
    // takes that name out, not the inode's first one (SR-59).
    let (source_parent, source) = match resolve_with_parent(&state, &source_segments, uid) {
        Ok(found) => found,
        Err(err) => return err.response(),
    };
    let source = Inode { parent_id: source_parent.id, name: source_name, ..(*source).clone() };

    let depth = match parse_depth_header(headers) {
        Ok(depth) => depth,
        Err(err) => return err.response(),
    };

    let dest_segments = match destination_segments(headers) {
        Ok(segments) => segments,
        Err(err) => return err.response(),
    };
    let (dest_parent, dest_name) = match resolve_parent(&state, &dest_segments, uid) {
        Ok(result) => result,
        Err(err) if err.status == StatusCode::NOT_FOUND => {
            return (StatusCode::CONFLICT, "Destination parent does not exist").into_response()
        }
        Err(err) => return err.response(),
    };

    let copy_depth = match (source.kind == FileKind::Directory, is_move, depth) {
        (false, _, _) | (true, true, None) | (true, true, Some(DavDepth::Infinity)) => crate::fsops::CopyDepth::Tree,
        (true, true, Some(_)) => {
            return (StatusCode::BAD_REQUEST, "MOVE on a collection only supports Depth: infinity").into_response()
        }
        (true, false, None) | (true, false, Some(DavDepth::Infinity)) => crate::fsops::CopyDepth::Tree,
        (true, false, Some(DavDepth::Zero)) => crate::fsops::CopyDepth::Entry,
        (true, false, Some(DavDepth::One)) => {
            return (StatusCode::BAD_REQUEST, "COPY on a collection only supports Depth: 0 or infinity").into_response()
        }
    };

    let existing_dest = state.metadata.lookup(dest_parent.id, &dest_name).ok().flatten();
    let set_aside = match existing_dest {
        None => None,
        Some(existing_ino) if existing_ino == source.id => {
            if is_move {
                return empty_response(StatusCode::NO_CONTENT);
            }
            return (StatusCode::PRECONDITION_FAILED, "Destination is the same as source").into_response();
        }
        Some(_) if !overwrite_enabled(headers) => {
            return (StatusCode::PRECONDITION_FAILED, "Destination already exists").into_response();
        }
        Some(existing_ino) => {
            // Replacing a collection that holds the source (MOVE
            // a/Photos/Photos onto a/Photos) would delete the source with it
            // (PA-10).
            if state.files.is_within(source.id, existing_ino).unwrap_or(true) {
                return (StatusCode::CONFLICT, "The destination contains the source").into_response();
            }
            let existing = match state.files.inode(existing_ino) {
                Ok(existing) => existing,
                Err(error) => return refused(error),
            };
            let named = Inode { parent_id: dest_parent.id, name: dest_name.clone(), ..(*existing).clone() };
            match state.files.set_aside(&ctx, dest_parent.id, &dest_name, &named) {
                Ok(aside) => Some(aside),
                Err(error) => return refused(error),
            }
        }
    };

    let result = if is_move {
        state.files.rename(&ctx, &source, dest_parent.id, &dest_name)
    } else {
        state
            .files
            .copy(&ctx, source.id, dest_parent.id, crate::fsops::CopyName::Exact(&dest_name), copy_depth)
            .await
            .map(|_| ())
    };
    let created_status = if set_aside.is_some() { StatusCode::NO_CONTENT } else { StatusCode::CREATED };
    match (result, set_aside) {
        (Ok(()), None) => empty_response(created_status),
        (Ok(()), Some(aside)) => {
            if let Err(error) = state.files.drop_set_aside(&ctx, aside).await {
                tracing::warn!(%error, "WebDAV: the replaced destination could not be removed");
            }
            empty_response(created_status)
        }
        (Err(error), aside) => {
            if let Some(aside) = aside {
                if let Err(restore) = state.files.restore(aside) {
                    tracing::error!(%restore, "WebDAV: the old destination could not be put back");
                }
            }
            match error {
                FsError::IntoItself => {
                    (StatusCode::FORBIDDEN, "Cannot copy or move a collection into itself").into_response()
                }
                FsError::CrossDevice => refused_move_across(),
                FsError::Denied(_) | FsError::NotPermitted(_) => (StatusCode::FORBIDDEN, error.to_string()).into_response(),
                other => refused(other),
            }
        }
    }
}

/// RFC 4918's answer to a MOVE into "another repository".
fn refused_move_across() -> Response {
    (StatusCode::BAD_GATEWAY, "Moving between storage backends is not supported").into_response()
}

fn destination_segments(headers: &HeaderMap) -> Result<Vec<String>, DavError> {
    let raw = headers
        .get("destination")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| DavError::new(StatusCode::BAD_REQUEST, "Missing Destination header"))?;
    let path = match url::Url::parse(raw) {
        Ok(url) => url.path().to_string(),
        Err(_) => raw.split('?').next().unwrap_or(raw).to_string(),
    };
    let Some(rest) = path.strip_prefix("/dav") else {
        return Err(DavError::new(
            StatusCode::BAD_REQUEST,
            "Destination must be under /dav",
        ));
    };
    normalize_dav_path(rest)
}

fn overwrite_enabled(headers: &HeaderMap) -> bool {
    headers
        .get("overwrite")
        .and_then(|v| v.to_str().ok())
        .map(|v| !v.eq_ignore_ascii_case("F"))
        .unwrap_or(true)
}
