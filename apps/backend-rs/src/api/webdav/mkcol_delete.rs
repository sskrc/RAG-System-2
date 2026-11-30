//! MKCOL and DELETE.

use super::*;

pub(super) async fn handle_mkcol(
    uid: u32,
    state: Arc<crate::api::ApiState>,
    segments: Vec<String>,
    body: Bytes,
) -> Response {
    if !body.is_empty() {
        return (
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "MKCOL request bodies are not supported",
        )
            .into_response();
    }

    if resolve_existing(&state, &segments, uid).is_ok() {
        return (StatusCode::METHOD_NOT_ALLOWED, "Collection already exists").into_response();
    }

    let (parent, dirname) = match resolve_parent(&state, &segments, uid) {
        Ok(result) => result,
        Err(err) if err.status == StatusCode::NOT_FOUND => {
            return (StatusCode::CONFLICT, "Parent path does not exist").into_response()
        }
        Err(err) => return err.response(),
    };

    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::WebDav);
    match state.files.mkdir(&ctx, parent.id, &dirname, None) {
        Ok(_) => {}
        // RFC 4918 9.3.1: MKCOL on a mapped name is 405.
        Err(crate::common::fs_error::FsError::AlreadyExists { .. }) => {
            return (StatusCode::METHOD_NOT_ALLOWED, "Collection already exists").into_response()
        }
        Err(error) => return refused(error),
    }
    empty_response(StatusCode::CREATED)
}

pub(super) async fn handle_delete(
    uid: u32,
    headers: &HeaderMap,
    state: Arc<crate::api::ApiState>,
    segments: Vec<String>,
) -> Response {
    let Some(name) = segments.last().cloned() else {
        return (StatusCode::METHOD_NOT_ALLOWED, "Cannot delete WebDAV root").into_response();
    };
    // The name in the request, in the directory the request names (SR-59).
    let (parent, inode) = match resolve_with_parent(&state, &segments, uid) {
        Ok(found) => found,
        Err(err) => return err.response(),
    };

    if inode.kind == FileKind::Directory {
        match parse_depth_header(headers) {
            Ok(None) | Ok(Some(DavDepth::Infinity)) => {}
            Ok(Some(_)) => {
                return (
                    StatusCode::BAD_REQUEST,
                    "DELETE on a collection only supports Depth: infinity",
                )
                    .into_response()
            }
            Err(err) => return err.response(),
        }
    }

    // The parent's Write and sticky bit, and everything below a collection
    // (PA-8), asked by the delete.
    let named = Inode {
        parent_id: parent.id,
        name,
        ..(*inode).clone()
    };
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::WebDav);
    if let Err(error) = state.files.delete(&ctx, &named).await {
        return refused(error);
    }

    empty_response(StatusCode::NO_CONTENT)
}
