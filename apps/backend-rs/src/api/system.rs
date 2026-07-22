use crate::api::ApiState;
use axum::body::Bytes;
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode, Uri};
use axum::response::sse::{Event, Sse};
use axum::{extract::State, response::IntoResponse, Json};
use futures::stream::Stream;
use std::convert::Infallible;
use std::fs::read_to_string;
use std::sync::Arc;
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::StreamExt;

const COLLABORA_UPSTREAM_BASE_URL: &str = "https://127.0.0.1:9980";

pub async fn stream_events(
    State(state): State<Arc<ApiState>>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let rx = state.event_tx.subscribe();
    let stream = BroadcastStream::new(rx)
        .filter_map(|res| res.ok())
        .map(|event| Ok::<Event, Infallible>(Event::default().json_data(event).unwrap()));

    Sse::new(stream).keep_alive(axum::response::sse::KeepAlive::default())
}

pub async fn stream_summary_events(
    axum::extract::Path(uuid): axum::extract::Path<String>,
    State(state): State<Arc<ApiState>>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let rx = state.event_tx.subscribe();
    let stream = BroadcastStream::new(rx).filter_map(move |res| {
        if let Ok(crate::common::event::FsEvent::SummaryUpdate { file_uuid, event }) = res {
            if file_uuid == uuid {
                return Some(Ok::<Event, Infallible>(
                    Event::default().json_data(event).unwrap(),
                ));
            }
        }
        None
    });

    Sse::new(stream).keep_alive(axum::response::sse::KeepAlive::default())
}

#[derive(serde::Deserialize)]
pub struct SummaryPushRequest {
    pub event: crate::common::event::SummaryEvent,
}

pub async fn push_summary_event(
    axum::extract::Path(uuid): axum::extract::Path<String>,
    State(state): State<Arc<ApiState>>,
    Json(payload): Json<SummaryPushRequest>,
) -> impl IntoResponse {
    let _ = state
        .event_tx
        .send(crate::common::event::FsEvent::SummaryUpdate {
            file_uuid: uuid,
            event: payload.event,
        });
    axum::http::StatusCode::OK
}

pub async fn get_speed_test(headers: HeaderMap) -> impl IntoResponse {
    // 100KB incompressible buffer; client can request a small range
    const TOTAL_SIZE: usize = 100 * 1024;
    let mut data = vec![0u8; TOTAL_SIZE];
    // Fill with random bytes to avoid compression shrinking the payload
    use rand::RngCore;
    rand::thread_rng().fill_bytes(&mut data);

    // Parse Range: bytes=start-end
    let mut start: usize = 0;
    let mut end: usize = TOTAL_SIZE - 1;
    if let Some(range_header) = headers.get(axum::http::header::RANGE) {
        if let Ok(range_str) = range_header.to_str() {
            if let Some(range_spec) = range_str.strip_prefix("bytes=") {
                let mut parts = range_spec.split('-');
                if let (Some(s), Some(e)) = (parts.next(), parts.next()) {
                    if let (Ok(sv), Ok(ev)) = (s.parse::<usize>(), e.parse::<usize>()) {
                        if sv <= ev && sv < TOTAL_SIZE {
                            start = sv;
                            end = ev.min(TOTAL_SIZE - 1);
                        }
                    }
                }
            }
        }
    }

    let slice = &data[start..=end];
    let content_length = slice.len();

    let mut headers = HeaderMap::new();
    headers.insert(
        axum::http::header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    headers.insert(
        axum::http::header::CACHE_CONTROL,
        HeaderValue::from_static("no-cache, no-store, must-revalidate"),
    );
    headers.insert(
        axum::http::header::CONTENT_LENGTH,
        HeaderValue::from_str(&content_length.to_string()).unwrap(),
    );
    headers.insert(
        axum::http::header::CONTENT_ENCODING,
        HeaderValue::from_static("identity"),
    );
    headers.insert(
        axum::http::header::ACCEPT_RANGES,
        HeaderValue::from_static("bytes"),
    );

    if start == 0 && end == TOTAL_SIZE - 1 {
        (StatusCode::OK, headers, data)
    } else {
        headers.insert(
            axum::http::header::CONTENT_RANGE,
            HeaderValue::from_str(&format!("bytes {}-{}/{}", start, end, TOTAL_SIZE)).unwrap(),
        );
        (StatusCode::PARTIAL_CONTENT, headers, slice.to_vec())
    }
}

pub async fn get_system_stats(State(state): State<Arc<ApiState>>) -> impl IntoResponse {
    let cpu_model = get_cpu_model();
    let (mem_total, mem_avail) = get_mem_info();
    let storage_stats = state.storage.get_pool_stats();
    let fuse_perf = state.storage.get_fuse_performance();
    let os_info = get_os_info();
    let uptime = get_uptime();

    Json(serde_json::json!({
        "cpu": {
            "model": cpu_model,
        },
        "memory": {
            "total_bytes": mem_total,
            "available_bytes": mem_avail,
            "used_bytes": mem_total.saturating_sub(mem_avail),
        },
        "storage": {
            "pools": storage_stats,
            "fuse_performance": fuse_perf
        },
        "system": {
            "os": os_info,
            "uptime_seconds": uptime,
        },
        "config": {
            "db_type": state.db_type,
            "mount_point": state.mount_point,
        }
    }))
}

pub async fn get_office_status(State(_state): State<Arc<ApiState>>) -> impl IntoResponse {
    let office_url = std::env::var("FS_COLLABORA_INTERNAL_URL")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "http://127.0.0.1:28080".to_string());
    let discovery_url = format!("{}/hosting/discovery", office_url.trim_end_matches('/'));

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()
        .unwrap();

    let (status, error) = match client.get(&discovery_url).send().await {
        Ok(resp) if resp.status().is_success() => ("operational", None),
        Ok(resp)
            if matches!(
                resp.status(),
                StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN
            ) =>
        {
            ("unauthorized", Some(format!("HTTP {}", resp.status())))
        }
        Ok(resp) => ("down", Some(format!("HTTP {}", resp.status()))),
        Err(e) => ("down", Some(e.to_string())),
    };

    Json(serde_json::json!({
        "url": office_url,
        "status": status,
        "error": error
    }))
}

pub async fn proxy_collabora_cool_html(
    method: Method,
    headers: HeaderMap,
    uri: Uri,
    body: Bytes,
) -> impl IntoResponse {
    let forwarded_proto = forwarded_proto(&headers);
    let forwarded_host = forwarded_host(&headers);
    let public_socket_scheme = if forwarded_proto.eq_ignore_ascii_case("https") {
        "wss"
    } else {
        "ws"
    };
    let public_socket_origin = format!("{}://{}", public_socket_scheme, forwarded_host);

    let upstream_url = format!(
        "{}{}",
        COLLABORA_UPSTREAM_BASE_URL,
        uri.path_and_query()
            .map(|path_and_query| path_and_query.as_str())
            .unwrap_or(uri.path())
    );

    let client = match reqwest::Client::builder()
        .danger_accept_invalid_certs(true)
        .timeout(std::time::Duration::from_secs(10))
        .build()
    {
        Ok(client) => client,
        Err(error) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to create Collabora client: {}", error),
            )
                .into_response();
        }
    };

    let mut request = client.request(method, upstream_url);
    for (name, value) in headers.iter() {
        if should_skip_forwarded_header(name) {
            continue;
        }
        request = request.header(name, value);
    }
    request = request
        .header(header::HOST, forwarded_host.clone())
        .header("X-Forwarded-Host", forwarded_host)
        .header("X-Forwarded-Proto", forwarded_proto)
        .header(header::ACCEPT_ENCODING, "identity");
    if !body.is_empty() {
        request = request.body(body.to_vec());
    }

    let response = match request.send().await {
        Ok(response) => response,
        Err(error) => {
            return (
                StatusCode::BAD_GATEWAY,
                format!("Failed to fetch Collabora HTML: {}", error),
            )
                .into_response();
        }
    };

    let status = response.status();
    let mut out_headers = HeaderMap::new();
    for (name, value) in response.headers() {
        if should_skip_response_header(name) {
            continue;
        }
        out_headers.append(name.clone(), value.clone());
    }

    let mut bytes = match response.bytes().await {
        Ok(bytes) => bytes,
        Err(error) => {
            return (
                StatusCode::BAD_GATEWAY,
                format!("Failed to read Collabora HTML: {}", error),
            )
                .into_response();
        }
    };

    if let Some(content_type) = out_headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
    {
        if content_type.to_ascii_lowercase().contains("text/html") {
            if let Ok(html) = String::from_utf8(bytes.to_vec()) {
                let rewritten = rewrite_collabora_data_host(&html, &public_socket_origin);
                if rewritten != html {
                    bytes = Bytes::from(rewritten.into_bytes());
                }
            }
        }
    }

    if !out_headers.contains_key(header::CONTENT_TYPE) {
        out_headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/html; charset=utf-8"),
        );
    }

    (status, out_headers, bytes).into_response()
}

fn forwarded_proto(headers: &HeaderMap) -> String {
    headers
        .get("x-forwarded-proto")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(',').next())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "http".to_string())
}

fn forwarded_host(headers: &HeaderMap) -> String {
    headers
        .get("x-forwarded-host")
        .or_else(|| headers.get(header::HOST))
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(',').next())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "127.0.0.1:28080".to_string())
}

fn rewrite_collabora_data_host(html: &str, public_socket_origin: &str) -> String {
    let Some(attribute_start) = html.find("data-host") else {
        return html.to_string();
    };
    let Some(open_quote_offset) = html[attribute_start..].find('"') else {
        return html.to_string();
    };
    let value_start = attribute_start + open_quote_offset + 1;
    let Some(close_quote_offset) = html[value_start..].find('"') else {
        return html.to_string();
    };
    let value_end = value_start + close_quote_offset;

    let mut rewritten = String::with_capacity(html.len() + public_socket_origin.len());
    rewritten.push_str(&html[..value_start]);
    rewritten.push_str(public_socket_origin);
    rewritten.push_str(&html[value_end..]);
    rewritten
}

fn should_skip_forwarded_header(name: &header::HeaderName) -> bool {
    name == &header::HOST
        || name == &header::CONTENT_LENGTH
        || name == &header::ACCEPT_ENCODING
        || name == &header::CONNECTION
        || name == &header::UPGRADE
        || name.as_str().starts_with("proxy-")
        || name.as_str().starts_with("x-forwarded-")
}

fn should_skip_response_header(name: &header::HeaderName) -> bool {
    name == &header::CONTENT_LENGTH
        || name == &header::CONTENT_ENCODING
        || name == &header::TRANSFER_ENCODING
        || name == &header::ETAG
}

pub async fn get_disk_usage(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    let uid = crate::api::util::extract_uid(&headers);
    let root_node = calculate_usage_recursive(&state, 1, uid);
    Json(root_node)
}

fn calculate_usage_recursive(state: &ApiState, ino: u64, uid: u32) -> serde_json::Value {
    if let Ok(Some(inode)) = state.metadata.get_inode(ino) {
        if !crate::api::util::check_visible(state, &inode, uid) {
            return serde_json::json!({ "name": inode.name, "size": 0, "kind": "denied" });
        }

        match inode.kind {
            crate::common::inode::FileKind::Directory => {
                let mut children = Vec::new();
                let mut total_size = 0;
                for (name, &child_ino) in &inode.children {
                    if name == "." || name == ".." || child_ino == ino {
                        continue;
                    }
                    let child_node = calculate_usage_recursive(state, child_ino, uid);
                    total_size += child_node["size"].as_u64().unwrap_or(0);
                    children.push(child_node);
                }
                serde_json::json!({
                    "name": if inode.id == 1 { "/" } else { &inode.name },
                    "kind": "directory",
                    "size": total_size,
                    "children": children
                })
            }
            _ => {
                serde_json::json!({
                    "name": inode.name,
                    "kind": "file",
                    "size": inode.size
                })
            }
        }
    } else {
        serde_json::json!({ "name": "unknown", "size": 0, "kind": "error" })
    }
}

fn get_os_info() -> String {
    if let Ok(content) = read_to_string("/etc/os-release") {
        for line in content.lines() {
            if line.starts_with("PRETTY_NAME=") {
                return line
                    .trim_start_matches("PRETTY_NAME=")
                    .trim_matches('"')
                    .to_string();
            }
        }
    }
    "Linux".to_string()
}

fn get_uptime() -> u64 {
    if let Ok(content) = read_to_string("/proc/uptime") {
        if let Some(uptime_str) = content.split_whitespace().next() {
            return uptime_str.parse::<f64>().unwrap_or(0.0) as u64;
        }
    }
    0
}

fn get_cpu_model() -> String {
    if let Ok(content) = read_to_string("/proc/cpuinfo") {
        for line in content.lines() {
            if line.starts_with("model name") {
                return line
                    .split(':')
                    .nth(1)
                    .unwrap_or("Unknown")
                    .trim()
                    .to_string();
            }
        }
    }
    "Unknown".to_string()
}

fn get_mem_info() -> (u64, u64) {
    let mut total = 0;
    let mut avail = 0;
    if let Ok(content) = read_to_string("/proc/meminfo") {
        for line in content.lines() {
            if line.starts_with("MemTotal:") {
                total = parse_kb(line);
            } else if line.starts_with("MemAvailable:") {
                avail = parse_kb(line);
            }
        }
    }
    (total, avail)
}

fn parse_kb(line: &str) -> u64 {
    line.split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0)
        .saturating_mul(1024)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewrites_collabora_data_host_to_public_socket_origin() {
        let html = r#"<!doctype html><html><body>
      data-host = "wss://127.0.0.1:9980"
    </body></html>"#;

        let rewritten = rewrite_collabora_data_host(html, "ws://100.89.33.65:28080");
        assert!(rewritten.contains(r#"data-host = "ws://100.89.33.65:28080""#));
        assert!(!rewritten.contains(r#"wss://127.0.0.1:9980"#));
    }

    #[test]
    fn leaves_html_without_data_host_unchanged() {
        let html = "<html><body>No host here</body></html>";
        assert_eq!(rewrite_collabora_data_host(html, "ws://example.com"), html);
    }
}
