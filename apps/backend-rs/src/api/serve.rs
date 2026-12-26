//! One file's bytes as an HTTP answer (architecture-review-serve-2026-10-17.md,
//! AR-29). The downloads, WebDAV's GET and HEAD, the published pages, the
//! photo previews and the chat's attachments each built their own 200, 206
//! and 416, and only WebDAV answered HEAD and only the previews an ETag.

use crate::api::error::AppError;
use axum::body::Body;
use axum::http::{header, response::Builder, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};

/// Answers `request` with the bytes of `file`, an open file the caller has
/// already decided the caller may read:
///
/// - one `Range` (`common::http::parse_byte_range`): 206 with the part, 416
///   past the end; anything else is the whole file, 200;
/// - an ETag of the file's modification time (to the nanosecond: two saves
///   within a second are two versions) and size, unless `base`
///   already carries one (WebDAV's, of the inode), and 304 for a request
///   without a range whose `If-None-Match` names it;
/// - a range only of the version `If-Range` names, when it is sent: a
///   download taken up again after the file changed gets all of the new one,
///   not its end behind the old one's start (project-review-fixes-2026-12-26.md);
/// - `head_only`: the same headers and no body.
///
/// `base` is the caller's answer so far (its content type, cache rules,
/// guards); the status, the lengths, `Accept-Ranges` and the ETag are set
/// here. The size and the time are the opened file's, not whatever its path
/// names later.
pub(crate) async fn serve_ranged(file: tokio::fs::File, request: &HeaderMap, head_only: bool, base: Builder) -> Response {
    use tokio::io::{AsyncReadExt, AsyncSeekExt};
    let meta = match file.metadata().await {
        Ok(meta) => meta,
        Err(error) => return AppError::internal(error.to_string()).into_response(),
    };
    let size = meta.len();
    let etag = match base.headers_ref().and_then(|headers| headers.get(header::ETAG)) {
        Some(etag) => etag.clone(),
        None => {
            let mtime = meta
                .modified()
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|elapsed| elapsed.as_nanos())
                .unwrap_or(0);
            match axum::http::HeaderValue::from_str(&format!("\"{mtime:x}-{size:x}\"")) {
                Ok(value) => value,
                Err(error) => return AppError::internal(error.to_string()).into_response(),
            }
        }
    };
    // Set, not added: the caller's builder may carry either already.
    let mut base = base;
    if let Some(headers) = base.headers_mut() {
        headers.insert(header::ETAG, etag.clone());
        headers.insert(header::ACCEPT_RANGES, axum::http::HeaderValue::from_static("bytes"));
    }
    let range = request.get(header::RANGE).and_then(|value| value.to_str().ok());
    if range.is_none() && request.get(header::IF_NONE_MATCH).is_some_and(|wanted| *wanted == etag) {
        return finish(base.status(StatusCode::NOT_MODIFIED), Body::empty());
    }
    // A date is no answer to it: a file saved twice within a second has one
    // for both, and the ETag is what these answers give.
    let range = range.filter(|_| request.get(header::IF_RANGE).is_none_or(|version| *version == etag));
    match crate::common::http::parse_byte_range(range, size) {
        crate::common::http::ByteRange::NotSatisfiable => finish(
            Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{size}"))
                .header(header::ACCEPT_RANGES, "bytes"),
            Body::empty(),
        ),
        crate::common::http::ByteRange::Full => {
            let body = if head_only { Body::empty() } else { Body::from_stream(crate::services::zip::file_chunks(file, Some(size))) };
            finish(base.header(header::CONTENT_LENGTH, size), body)
        }
        crate::common::http::ByteRange::Partial { start, end } => {
            let length = end - start + 1;
            let base = base
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"))
                .header(header::CONTENT_LENGTH, length);
            if head_only {
                return finish(base, Body::empty());
            }
            let mut file = file;
            if let Err(error) = file.seek(std::io::SeekFrom::Start(start)).await {
                return AppError::internal(error.to_string()).into_response();
            }
            finish(base, Body::from_stream(crate::services::zip::file_chunks(file.take(length), Some(length))))
        }
    }
}

fn finish(builder: Builder, body: Body) -> Response {
    builder.body(body).unwrap_or_else(|error| AppError::internal(error.to_string()).into_response())
}

#[cfg(test)]
mod tests {
    use super::serve_ranged;
    use axum::http::{header, HeaderMap, StatusCode};

    async fn served(content: &[u8], request: &[(&str, &str)], head_only: bool) -> (StatusCode, HeaderMap, Vec<u8>) {
        let dir = std::env::temp_dir().join(format!("serve-ranged-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("f");
        std::fs::write(&path, content).unwrap();
        // One version, however often it is written here.
        std::fs::File::options().write(true).open(&path).unwrap().set_modified(std::time::UNIX_EPOCH).unwrap();
        let mut headers = HeaderMap::new();
        for (name, value) in request {
            headers.insert(axum::http::HeaderName::from_bytes(name.as_bytes()).unwrap(), value.parse().unwrap());
        }
        let file = tokio::fs::File::open(&path).await.unwrap();
        let base = axum::response::Response::builder()
            .header(header::CONTENT_TYPE, "text/plain")
            .header(header::ACCEPT_RANGES, "bytes");
        let response = serve_ranged(file, &headers, head_only, base).await;
        let (parts, body) = response.into_parts();
        let bytes = axum::body::to_bytes(body, usize::MAX).await.unwrap().to_vec();
        let _ = std::fs::remove_dir_all(&dir);
        (parts.status, parts.headers, bytes)
    }

    /// AR-29: the whole file, a part, past the end, HEAD, and the ETag that
    /// a revalidation answers with 304.
    #[tokio::test]
    async fn one_file_is_served_whole_in_part_or_not_at_all() {
        let (status, headers, body) = served(b"0123456789", &[], false).await;
        assert_eq!((status, body.as_slice()), (StatusCode::OK, &b"0123456789"[..]));
        assert_eq!(headers[header::CONTENT_LENGTH], "10");
        assert_eq!(headers.get_all(header::ACCEPT_RANGES).iter().count(), 1, "set once");
        assert_eq!(headers.get_all(header::ETAG).iter().count(), 1);
        assert_eq!(headers[header::CONTENT_TYPE], "text/plain");
        let etag = headers[header::ETAG].to_str().unwrap().to_string();

        let (status, headers, body) = served(b"0123456789", &[("range", "bytes=2-4")], false).await;
        assert_eq!((status, body.as_slice()), (StatusCode::PARTIAL_CONTENT, &b"234"[..]));
        assert_eq!(headers[header::CONTENT_RANGE], "bytes 2-4/10");
        assert_eq!(headers[header::CONTENT_LENGTH], "3");

        let (status, headers, _) = served(b"0123456789", &[("range", "bytes=20-")], false).await;
        assert_eq!(status, StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(headers[header::CONTENT_RANGE], "bytes */10");

        let (status, headers, body) = served(b"0123456789", &[], true).await;
        assert_eq!((status, body.len()), (StatusCode::OK, 0));
        assert_eq!(headers[header::CONTENT_LENGTH], "10");

        let (status, _, body) = served(b"0123456789", &[("if-none-match", etag.as_str())], false).await;
        assert_eq!((status, body.len()), (StatusCode::NOT_MODIFIED, 0));
        // A range is answered, whatever the tag says.
        let (status, _, _) = served(b"0123456789", &[("if-none-match", etag.as_str()), ("range", "bytes=0-0")], false).await;
        assert_eq!(status, StatusCode::PARTIAL_CONTENT);
    }

    /// A range is of the version `If-Range` names: any other, a weak tag or a
    /// date gets the whole file, even where the range is past its end
    /// (project-review-fixes-2026-12-26.md).
    #[tokio::test]
    async fn a_range_is_only_of_the_version_it_was_begun_on() {
        let dir = std::env::temp_dir().join(format!("serve-if-range-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("f");
        let ask = |request: Vec<(&'static str, String)>| {
            let path = path.clone();
            async move {
                let mut headers = HeaderMap::new();
                for (name, value) in request {
                    headers.insert(name, value.parse().unwrap());
                }
                let file = tokio::fs::File::open(&path).await.unwrap();
                let response = serve_ranged(file, &headers, false, axum::response::Response::builder()).await;
                let etag = response.headers()[header::ETAG].to_str().unwrap_or_default().to_string();
                let status = response.status();
                (status, etag, axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap().to_vec())
            }
        };
        let saved_at = |nanos: u32| {
            std::fs::File::options().write(true).open(&path).unwrap().set_modified(std::time::UNIX_EPOCH + std::time::Duration::new(1_790_000_000, nanos)).unwrap();
        };
        std::fs::write(&path, b"old contents").unwrap();
        saved_at(1_000);
        let (_, old, _) = ask(vec![]).await;
        let rest = || ("range", "bytes=4-".to_string());
        assert_eq!(ask(vec![rest(), ("if-range", old.clone())]).await, (StatusCode::PARTIAL_CONTENT, old.clone(), b"contents".to_vec()));

        // Saved again within the second, as long as before.
        std::fs::write(&path, b"new contents").unwrap();
        saved_at(2_000);
        let (status, new, body) = ask(vec![rest(), ("if-range", old.clone())]).await;
        assert_eq!((status, body.as_slice()), (StatusCode::OK, &b"new contents"[..]));
        assert_ne!(new, old);
        assert_eq!(ask(vec![("if-none-match", old.clone())]).await.0, StatusCode::OK, "no 304 for the old one");
        for other in [format!("W/{new}"), "Mon, 21 Sep 2026 14:13:20 GMT".to_string()] {
            assert_eq!(ask(vec![rest(), ("if-range", other)]).await.0, StatusCode::OK);
        }
        assert_eq!(ask(vec![("range", "bytes=99-".to_string()), ("if-range", old)]).await.0, StatusCode::OK);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod guard_tests {
    use crate::common::source_scan::{production_lines, rust_sources};

    /// Routes that answer a part of something that is not a file.
    const NOT_FILES: &[(&str, &str)] =
        &[("src/api/system.rs", "the speed test's bytes are made in memory, not read from a file")];

    /// AR-29: a 206 is answered in one place. Another route that writes its
    /// own `Content-Range` for a part is a second copy of the Range answer.
    #[test]
    fn ranges_are_answered_by_serve_ranged() {
        let part = regex::Regex::new(r#"format!\("bytes \{[^}]*\}-\{[^}]*\}/"#).unwrap();
        let mut found = Vec::new();
        for (rel, path) in rust_sources() {
            if rel == "src/api/serve.rs" || NOT_FILES.iter().any(|(listed, _)| *listed == rel) {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            for (n, line) in production_lines(&text) {
                if part.is_match(line) || line.contains("PARTIAL_CONTENT") {
                    found.push(format!("{rel}:{}: {}", n + 1, line.trim()));
                }
            }
        }
        assert!(found.is_empty(), "answer a file's bytes with api::serve::serve_ranged:\n{}", found.join("\n"));
    }
}
