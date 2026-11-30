//! The one handler the router calls, by method, and the plain answers
//! (OPTIONS, 405, an empty body, a refusal).

use super::*;

pub async fn handle(
    AuthUid(uid): AuthUid,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    State(state): State<Arc<crate::api::ApiState>>,
    body: Body,
) -> Response {
    let segments = match dav_segments_from_uri(uri.path()) {
        Ok(segments) => segments,
        Err(err) => return err.response(),
    };

    // PUT streams its body to disk; the rest are small XML documents. The
    // router lifts its body limit for WebDAV, so this is where the limit
    // is: holding a PUT whole in memory capped files at 1 GiB and cost
    // more than twice their size (PA-46).
    if method.as_str() == "PUT" {
        return handle_put(uid, &headers, state, segments, body).await;
    }
    let body = match axum::body::to_bytes(body, XML_BODY_LIMIT).await {
        Ok(body) => body,
        Err(_) => {
            return (StatusCode::PAYLOAD_TOO_LARGE, "Request body is too large").into_response()
        }
    };

    match method.as_str() {
        "OPTIONS" => options_response(),
        "PROPFIND" => handle_propfind(uid, &headers, state, segments, body).await,
        "GET" => handle_get(uid, &headers, state, segments, false).await,
        "HEAD" => handle_get(uid, &headers, state, segments, true).await,
        "MKCOL" => handle_mkcol(uid, state, segments, body).await,
        "PROPPATCH" => handle_proppatch(uid, &headers, state, segments, body).await,
        "DELETE" => handle_delete(uid, &headers, state, segments).await,
        "MOVE" => handle_copy_move(uid, &headers, state, segments, true).await,
        "COPY" => handle_copy_move(uid, &headers, state, segments, false).await,
        _ => method_not_allowed_response(),
    }
}

pub(crate) fn options_response() -> Response {
    Response::builder()
        .status(StatusCode::NO_CONTENT)
        .header(header::ALLOW, DAV_ALLOW)
        .header("DAV", "1")
        .header("MS-Author-Via", "DAV")
        .header(header::CONTENT_LENGTH, "0")
        .body(Body::empty())
        .unwrap()
}

fn method_not_allowed_response() -> Response {
    Response::builder()
        .status(StatusCode::METHOD_NOT_ALLOWED)
        .header(header::ALLOW, DAV_ALLOW)
        .body(Body::empty())
        .unwrap()
}

pub(super) fn empty_response(status: StatusCode) -> Response {
    Response::builder()
        .status(status)
        .header(header::CONTENT_LENGTH, "0")
        .body(Body::empty())
        .unwrap()
}
/// A refusal in WebDAV's own form: the status and the words.
pub(super) fn refused(error: impl Into<crate::api::error::AppError>) -> Response {
    error.into().into_parts().into_response()
}
