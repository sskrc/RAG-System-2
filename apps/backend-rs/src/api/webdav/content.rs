//! GET, HEAD and PUT: a file's bytes served (behind the content guard) and
//! written.

use super::*;

pub(super) async fn handle_get(
    uid: u32,
    headers: &HeaderMap,
    state: Arc<crate::api::ApiState>,
    segments: Vec<String>,
    head_only: bool,
) -> Response {
    let inode = match resolve_existing(&state, &segments, uid) {
        Ok(inode) => inode,
        Err(err) => return err.response(),
    };

    if inode.kind != FileKind::File {
        if head_only && inode.kind == FileKind::Directory {
            return common_file_builder(&inode, StatusCode::OK, "httpd/unix-directory")
                .header(header::CONTENT_LENGTH, "0")
                .body(Body::empty())
                .unwrap();
        }
        return (
            StatusCode::METHOD_NOT_ALLOWED,
            "GET is only available for files",
        )
            .into_response();
    }

    let Some(source) = source_file(&state, &inode) else {
        return (StatusCode::NOT_FOUND, "File content not found").into_response();
    };
    // Scripts as text, as on every route of the app's origin (PA-193).
    let content_type = crate::api::files::served_content_type(
        &crate::common::media_types::content_type_for_name(&inode.name),
    );
    let file = match File::open(source.path()).await {
        Ok(file) => file,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    crate::api::serve::serve_ranged(file, headers, head_only, common_file_builder(&inode, StatusCode::OK, &content_type)).await
}

pub(super) async fn handle_put(
    uid: u32,
    headers: &HeaderMap,
    state: Arc<crate::api::ApiState>,
    segments: Vec<String>,
    body: Body,
) -> Response {
    if headers.contains_key(header::CONTENT_RANGE) {
        return (
            StatusCode::NOT_IMPLEMENTED,
            "Partial PUT with Content-Range is not supported",
        )
            .into_response();
    }

    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::WebDav);
    let (parent, filename) = match resolve_parent(&state, &segments, uid) {
        Ok(result) => result,
        Err(err) if err.status == StatusCode::NOT_FOUND => {
            return (StatusCode::CONFLICT, "Parent path does not exist").into_response()
        }
        Err(err) => return err.response(),
    };
    // A PUT over a file writes its contents in place: the uuid stays, so
    // shares and links keep working. Decided before the body is read, like
    // every refusal above.
    let plan = match state.files.plan_create(&ctx, parent.id, &filename, true) {
        Ok(plan) => plan,
        Err(error) => return refused(error),
    };
    let staged = match Staged::receive(body.into_data_stream(), Cap::default()).await {
        Ok(staged) => staged,
        Err(error) => return refused(error),
    };
    let written = state.files.commit_create(&ctx, &plan, Origin::Spent(staged.path())).await;
    staged.discard().await;
    match written {
        Ok(written) if written.replaced => empty_response(StatusCode::NO_CONTENT),
        Ok(_) => empty_response(StatusCode::CREATED),
        Err(error) => refused(error),
    }
}
/// Every GET/HEAD answer for a resource. The content guard lives here so no
/// branch (Range, HEAD, full body) can hand a user's HTML or SVG to a browser
/// on the app origin without the sandbox.
pub(super) fn common_file_builder(
    inode: &Inode,
    status: StatusCode,
    content_type: &str,
) -> axum::http::response::Builder {
    crate::api::files::guard_user_content(
        Response::builder()
            .status(status)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::ETAG, etag(inode))
            .header(header::LAST_MODIFIED, http_date(inode.mtime))
            .header(header::CONTENT_TYPE, content_type),
        content_type,
    )
}
/// The file's bytes as its backend opened them (SR-91): hold it while its
/// path is read.
fn source_file(state: &Arc<crate::api::ApiState>, inode: &Inode) -> Option<crate::storage::local_read::LocalRead> {
    state.files.read(inode).ok()
}
