use crate::api::error::AppError;
use crate::api::ApiState;
use crate::common::env::env_opt_in;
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

const DEFAULT_COLLABORA_UPSTREAM_BASE_URL: &str = "http://127.0.0.1:9980";

/// The version of a filesystem event `uid` may see, or `None`. Listing
/// clients only need to know which directory to refresh, but the events carry
/// names: a created or renamed entry is passed through only when the entry
/// itself is visible (a directory being visible says nothing about each of its
/// children), and a deletion -- whose entry is already gone and cannot be
/// checked -- only as "something under this visible directory went away",
/// without its name or uuid. Per-inode events (modify/ACL/attributes) carry no
/// names and pass when the inode or its parent is visible. Summary and photo
/// events have their own access-checked streams and are never forwarded here.
fn fs_event_for_viewer(
    state: &ApiState,
    uid: u32,
    event: &crate::common::event::FsEvent,
) -> Option<crate::common::event::FsEvent> {
    use crate::common::event::FsEvent;
    let visible = |ino: u64| {
        state
            .metadata
            .get_inode(ino)
            .ok()
            .flatten()
            .is_some_and(|inode| crate::api::util::check_visible(state, &inode, uid))
    };
    match event {
        FsEvent::FileCreated { ino, .. }
        | FsEvent::DirectoryCreated { ino, .. }
        | FsEvent::Renamed { ino, .. } => visible(*ino).then(|| event.clone()),
        FsEvent::FileDeleted { ino, parent_ino, .. } => visible(*parent_ino).then(|| {
            FsEvent::FileDeleted {
                ino: *ino,
                parent_ino: *parent_ino,
                name: String::new(),
                file_uuid: None,
                readers: Vec::new(),
                path: String::new(),
            }
        }),
        FsEvent::DirectoryDeleted { ino, parent_ino, .. } => visible(*parent_ino).then(|| {
            FsEvent::DirectoryDeleted {
                ino: *ino,
                parent_ino: *parent_ino,
                name: String::new(),
            }
        }),
        FsEvent::FileModified { ino, parent_ino }
        | FsEvent::AclUpdated { ino, parent_ino }
        | FsEvent::AttributesChanged { ino, parent_ino } => {
            (visible(*ino) || visible(*parent_ino)).then(|| event.clone())
        }
        FsEvent::SummaryUpdate { .. } | FsEvent::PhotoUpdate { .. } => None,
    }
}

pub async fn stream_events(
    headers: HeaderMap,
    State(state): State<Arc<ApiState>>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let uid = crate::api::util::extract_uid(&headers);
    let rx = state.event_tx.subscribe();
    let stream = BroadcastStream::new(rx).filter_map(move |res| {
        let event = res.ok()?;
        let event = fs_event_for_viewer(&state, uid, &event)?;
        Event::default()
            .json_data(event)
            .ok()
            .map(Ok::<Event, Infallible>)
    });

    Sse::new(stream).keep_alive(axum::response::sse::KeepAlive::default())
}

pub async fn stream_summary_events(
    headers: HeaderMap,
    axum::extract::Path(uuid): axum::extract::Path<String>,
    State(state): State<Arc<ApiState>>,
) -> axum::response::Response {
    // Same visibility rule as GET /ai/summary/:uuid: the stream carries the
    // summary text itself, so an invisible file must look like it does not exist.
    if let Err(response) = crate::api::ai::ensure_file_visible(&headers, &state, &uuid) {
        return response;
    }
    let uid = crate::api::util::extract_uid(&headers);
    let rx = state.event_tx.subscribe();
    let file = uuid.clone();
    let stream = BroadcastStream::new(rx)
        .filter_map(move |res| match res {
            Ok(crate::common::event::FsEvent::SummaryUpdate { file_uuid, event }) if file_uuid == file => {
                Some(event)
            }
            _ => None,
        })
        // Asked again for every event, as `stream_events` does: checked only
        // on connect, a reader whose access was taken away kept receiving the
        // summaries of what was written afterwards. The stream ends instead
        // (security-review-fixes-2026-10-06.md SR-73).
        .map_while(move |event| {
            let visible = state
                .metadata
                .get_inode_by_uuid(&uuid)
                .ok()
                .flatten()
                .is_some_and(|inode| crate::api::util::check_visible(&state, &inode, uid));
            visible.then(|| Event::default().json_data(event).ok())
        })
        .filter_map(|event| event.map(Ok::<Event, Infallible>));

    Sse::new(stream)
        .keep_alive(axum::response::sse::KeepAlive::default())
        .into_response()
}

#[derive(serde::Deserialize)]
pub struct SummaryPushRequest {
    pub event: crate::common::event::SummaryEvent,
}

/// Worker-only: the RAG index worker streams summary progress through here.
/// Without the internal token any logged-in user could inject fake summaries
/// into other viewers' screens.
pub async fn push_summary_event(
    headers: HeaderMap,
    axum::extract::Path(uuid): axum::extract::Path<String>,
    State(state): State<Arc<ApiState>>,
    Json(payload): Json<SummaryPushRequest>,
) -> impl IntoResponse {
    if let Err(response) = crate::api::util::ensure_internal_request(&headers, &state) {
        return response;
    }
    let _ = state
        .event_tx
        .send(crate::common::event::FsEvent::SummaryUpdate {
            file_uuid: uuid,
            event: payload.event,
        });
    axum::http::StatusCode::OK.into_response()
}

pub async fn get_speed_test(headers: HeaderMap) -> impl IntoResponse {
    // 100KB incompressible buffer; client can request a small range
    const TOTAL_SIZE: usize = 100 * 1024;
    let mut data = vec![0u8; TOTAL_SIZE];
    // Fill with random bytes to avoid compression shrinking the payload
    use rand::RngCore;
    rand::thread_rng().fill_bytes(&mut data);

    // The shared parser (PA-120); a range it cannot use sends everything.
    let range = headers
        .get(axum::http::header::RANGE)
        .and_then(|value| value.to_str().ok());
    let (start, end) = match crate::common::http::parse_byte_range(range, TOTAL_SIZE as u64) {
        crate::common::http::ByteRange::Partial { start, end } => (start as usize, end as usize),
        _ => (0, TOTAL_SIZE - 1),
    };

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

/// Where the mount's last measure is kept in the system's settings.
const FUSE_BENCHMARK_PARAM: &str = "fuse_benchmark";

/// The mount's last measure: its numbers, and when (seconds since the epoch).
#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct FuseBenchmark {
    #[serde(flatten)]
    pub stats: crate::storage::PerformanceStats,
    pub measured_at: u64,
}

/// `POST /system/fuse-benchmark` (admin): measures the mount now, in its
/// benchmark folder, and keeps the numbers for the dashboard
/// (architecture-review-benchmark-2026-10-17.md, AR-23). It used to run at
/// every start, writing at the mount's root. One measure at a time.
pub async fn run_fuse_benchmark(
    State(state): State<Arc<ApiState>>,
    headers: HeaderMap,
) -> Result<Json<FuseBenchmark>, AppError> {
    static RUNNING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let Ok(_running) = RUNNING.try_lock() else {
        return Err(AppError::new(StatusCode::CONFLICT, "The mount is being measured already"));
    };
    let ctx = crate::fsops::OpCtx::new(
        crate::fsops::Actor::User { uid: crate::api::util::extract_uid(&headers) },
        crate::fsops::Source::Web,
    );
    let measured = tokio::task::spawn_blocking(move || {
        let mount_point = state.mount_point.clone();
        if !crate::storage::wait_for_fuse_mount(&mount_point, std::time::Duration::ZERO) {
            return Err(AppError::new(StatusCode::SERVICE_UNAVAILABLE, "The mount is not up"));
        }
        let (_, path) = state.files.benchmark_folder(&ctx)?;
        let folder = std::path::Path::new(&mount_point).join(path.trim_start_matches('/'));
        let stats = crate::storage::benchmarks::measure_mount(&folder).map_err(AppError::internal)?;
        let measured_at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|elapsed| elapsed.as_secs())
            .unwrap_or(0);
        let record = FuseBenchmark { stats, measured_at };
        let json = serde_json::to_string(&record).map_err(|e| AppError::internal(e.to_string()))?;
        state
            .system
            .set_system_param(FUSE_BENCHMARK_PARAM.to_string(), json)
            .map_err(|e| AppError::internal(e.to_string()))?;
        Ok(record)
    })
    .await
    .map_err(|e| AppError::internal(e.to_string()))??;
    Ok(Json(measured))
}

pub async fn get_system_stats(State(state): State<Arc<ApiState>>) -> impl IntoResponse {
    let cpu_model = get_cpu_model();
    let (mem_total, mem_avail) = get_mem_info();
    let storage_stats = state.storage.get_pool_stats();
    let fuse_perf = state
        .system
        .get_system_param(FUSE_BENCHMARK_PARAM)
        .ok()
        .flatten()
        .and_then(|json| serde_json::from_str::<FuseBenchmark>(&json).ok());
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
        // Contention on the single SQLite write connection. A rising p99 here
        // is what "the photo scan is stalling the mount" looks like before
        // anyone notices it as slowness (sqlite-writer-hold-leftovers-2026-10-13.md).
        "database": {
            "writer_wait": crate::stores::db::writer_wait_stats(),
            "writer_hold": crate::stores::db::writer_hold_stats(),
            "checkpoint": crate::stores::db::checkpoint_stats(),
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
    let office_url =
        crate::common::env::env_string("FS_COLLABORA_INTERNAL_URL", "http://127.0.0.1:28080");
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
    let wopi_callback_base = crate::common::env::env_optional_string("FS_WOPI_CALLBACK_URL")
        .map(|value| value.trim_end_matches('/').to_string())
        .filter(|value| !value.is_empty());
    let (upstream_query, ws_origin_override) =
        build_upstream_query(uri.query(), wopi_callback_base.as_deref());
    let public_socket_origin = public_socket_origin(ws_origin_override, &headers);

    // Certificate verification for the internal Collabora link stays on by
    // default. It can be relaxed only when the operator explicitly opts in
    // (e.g. a self-signed cert on a trusted localhost link) via
    // FS_COLLABORA_ACCEPT_INVALID_CERTS=1.
    let accept_invalid_certs = env_opt_in("FS_COLLABORA_ACCEPT_INVALID_CERTS");
    let client = match reqwest::Client::builder()
        .danger_accept_invalid_certs(accept_invalid_certs)
        .connect_timeout(std::time::Duration::from_secs(3))
        .timeout(std::time::Duration::from_secs(10))
        .build()
    {
        Ok(client) => client,
        Err(error) => {
            return AppError::internal(format!("Failed to create Collabora client: {}", error))
                .into_response();
        }
    };

    let forwarded_proto = forwarded_proto(&headers);
    let forwarded_host = forwarded_host(&headers);
    let mut response = None;
    let mut attempt_errors: Vec<String> = Vec::new();
    // Transient connect failures happen (nested-container networking, coolwsd
    // mid-restart), so retry each upstream candidate a few times before
    // falling back to the other scheme.
    'candidates: for upstream_base in collabora_upstream_candidates() {
        let upstream_url = if upstream_query.is_empty() {
            format!("{}{}", upstream_base, uri.path())
        } else {
            format!("{}{}?{}", upstream_base, uri.path(), upstream_query)
        };

        for attempt in 0..3u32 {
            if attempt > 0 {
                tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            }

            let mut request = client.request(method.clone(), upstream_url.clone());
            for (name, value) in headers.iter() {
                if should_skip_forwarded_header(name) {
                    continue;
                }
                request = request.header(name, value);
            }
            request = request
                .header(header::HOST, forwarded_host.clone())
                .header("X-Forwarded-Host", forwarded_host.clone())
                .header("X-Forwarded-Proto", forwarded_proto.clone())
                .header(header::ACCEPT_ENCODING, "identity");
            if !body.is_empty() {
                request = request.body(body.to_vec());
            }

            match request.send().await {
                Ok(resp) => {
                    response = Some(resp);
                    break 'candidates;
                }
                Err(error) => {
                    let mut chain = error.to_string();
                    let mut source = std::error::Error::source(&error);
                    while let Some(cause) = source {
                        chain.push_str(": ");
                        chain.push_str(&cause.to_string());
                        source = cause.source();
                    }
                    tracing::warn!(
                        attempt = attempt + 1,
                        upstream = %upstream_base,
                        error = %chain,
                        "Collabora proxy attempt failed"
                    );
                    attempt_errors.push(format!("{} ({})", upstream_base, chain));
                }
            }
        }
    }

    let Some(response) = response else {
        let header_names: Vec<&str> = headers.keys().map(|name| name.as_str()).collect();
        tracing::error!(
            headers = %header_names.join(", "),
            "Collabora proxy: all attempts failed"
        );
        return AppError::new(StatusCode::BAD_GATEWAY, format!(
                "Failed to fetch Collabora HTML: {}",
                attempt_errors.join("; ")
            ))
            .into_response();
    };

    let status = response.status();
    let mut out_headers = cool_html_response_headers(response.headers());

    let mut bytes = match response.bytes().await {
        Ok(bytes) => bytes,
        Err(error) => {
            return AppError::new(StatusCode::BAD_GATEWAY, format!("Failed to read Collabora HTML: {}", error))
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

/// The headers cool.html goes out with: Collabora's, less the ones the relay
/// re-makes, and its CSP with the framing rule rewritten ([`cool_html_csp`]).
fn cool_html_response_headers(upstream: &HeaderMap) -> HeaderMap {
    let mut out = HeaderMap::new();
    for (name, value) in upstream {
        if should_skip_response_header(name) {
            continue;
        }
        out.append(name.clone(), value.clone());
    }
    let policies: Vec<&str> = upstream
        .get_all(header::CONTENT_SECURITY_POLICY)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .collect();
    for policy in cool_html_csp(&policies) {
        let value = HeaderValue::from_str(&policy)
            .unwrap_or_else(|_| HeaderValue::from_static("frame-ancestors 'self'"));
        out.append(header::CONTENT_SECURITY_POLICY, value);
    }
    out
}

/// cool.html's CSP: each of Collabora's policies with `frame-ancestors` set
/// to `'self'`. Collabora names the hosts that may frame it as it sees them,
/// while the page is always framed by the app on its own origin (everything
/// goes through the single entry point). The rest stays: dropping the whole
/// policy left the client, which runs on the app's origin with its cookies,
/// free to load and send anywhere (security-review-2026-10-06.md SR-14).
/// Without an upstream policy, the framing rule alone.
fn cool_html_csp(upstream: &[&str]) -> Vec<String> {
    const FRAMING: &str = "frame-ancestors 'self'";
    if upstream.is_empty() {
        return vec![FRAMING.to_string()];
    }
    upstream
        .iter()
        .map(|policy| {
            let mut directives: Vec<String> = policy
                .split(';')
                .map(|directive| directive.split_ascii_whitespace().collect::<Vec<_>>().join(" "))
                .filter(|directive| {
                    let name = directive.split(' ').next().unwrap_or("");
                    !name.is_empty() && !name.eq_ignore_ascii_case("frame-ancestors")
                })
                .collect();
            directives.push(FRAMING.to_string());
            directives.join("; ")
        })
        .collect()
}

fn collabora_upstream_candidates() -> Vec<String> {
    let configured = crate::common::env::env_url(
        "FS_COLLABORA_UPSTREAM_URL",
        DEFAULT_COLLABORA_UPSTREAM_BASE_URL,
    );
    upstream_candidates_from(&configured)
}

/// Collabora can terminate TLS itself or run plain HTTP behind the proxy.
/// Try the configured scheme first, then the opposite one so a mismatch in
/// deployment configuration never takes the office feature down.
fn upstream_candidates_from(configured: &str) -> Vec<String> {
    if let Some(rest) = configured.strip_prefix("https://") {
        vec![configured.to_string(), format!("http://{}", rest)]
    } else if let Some(rest) = configured.strip_prefix("http://") {
        vec![configured.to_string(), format!("https://{}", rest)]
    } else {
        vec![configured.to_string()]
    }
}

/// Rebuilds the query string forwarded to Collabora:
/// - strips the app-private `app_ws_origin` parameter and returns its
///   validated value so data-host can be rewritten to the origin the browser
///   actually uses,
/// - rewrites the WOPISrc origin to `wopi_callback_base` (when configured) so
///   Collabora always calls back on a fixed internal URL, independent of the
///   public host name the app is published under.
fn build_upstream_query(
    query: Option<&str>,
    wopi_callback_base: Option<&str>,
) -> (String, Option<String>) {
    let Some(query) = query else {
        return (String::new(), None);
    };

    let mut ws_origin = None;
    let mut serializer = url::form_urlencoded::Serializer::new(String::new());
    for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
        match key.as_ref() {
            "app_ws_origin" => {
                if is_valid_ws_origin(&value) {
                    ws_origin = Some(value.into_owned());
                }
            }
            "WOPISrc" => {
                let rewritten = wopi_callback_base
                    .and_then(|base| rewrite_wopi_src(&value, base))
                    .unwrap_or_else(|| value.into_owned());
                serializer.append_pair("WOPISrc", &rewritten);
            }
            _ => {
                serializer.append_pair(&key, &value);
            }
        }
    }
    (serializer.finish(), ws_origin)
}

fn rewrite_wopi_src(original: &str, callback_base: &str) -> Option<String> {
    let parsed = url::Url::parse(original).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    let mut rewritten = format!("{}{}", callback_base, parsed.path());
    if let Some(query) = parsed.query() {
        rewritten.push('?');
        rewritten.push_str(query);
    }
    Some(rewritten)
}

fn is_valid_ws_origin(value: &str) -> bool {
    let Some(host) = value
        .strip_prefix("wss://")
        .or_else(|| value.strip_prefix("ws://"))
    else {
        return false;
    };
    !host.is_empty()
        && host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '[' | ']' | '_'))
}

/// The WebSocket origin written into cool.html's data-host. The page's own
/// `app_ws_origin` wins (it knows the scheme the browser really uses), but
/// only when it names the host this request came to: the link is
/// unauthenticated, and any other host pointed the Collabora client — which
/// runs in the app's origin — at someone else's server (SR-11). Otherwise
/// the forwarded headers decide.
fn public_socket_origin(app_ws_origin: Option<String>, headers: &HeaderMap) -> String {
    let request_host = forwarded_host(headers);
    app_ws_origin
        .filter(|origin| ws_origin_names_host(origin, &request_host))
        .unwrap_or_else(|| {
            let scheme = if forwarded_proto(headers).eq_ignore_ascii_case("https") {
                "wss"
            } else {
                "ws"
            };
            format!("{scheme}://{request_host}")
        })
}

/// Whether a `ws://` / `wss://` origin's host is `host`, ignoring case and
/// the scheme's default port (a browser leaves it out, a Host header may not).
fn ws_origin_names_host(origin: &str, host: &str) -> bool {
    let (origin_host, default_port) = match origin.strip_prefix("wss://") {
        Some(rest) => (rest, ":443"),
        None => match origin.strip_prefix("ws://") {
            Some(rest) => (rest, ":80"),
            None => return false,
        },
    };
    let normalize = |value: &str| {
        let value = value.to_ascii_lowercase();
        value.strip_suffix(default_port).map(str::to_string).unwrap_or(value)
    };
    !host.is_empty() && normalize(origin_host) == normalize(host)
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
    name == header::HOST
        || name == header::CONTENT_LENGTH
        || name == header::ACCEPT_ENCODING
        || name == header::CONNECTION
        || name == header::UPGRADE
        // Collabora never uses the app's cookies (WOPI auth travels in
        // access_token), and oversized cookie headers (e.g. Authentik
        // sessions, shared per-host across ports) push the request over
        // coolwsd's header size limit, which makes it hang without replying.
        || name == header::COOKIE
        || name.as_str().starts_with("proxy-")
        || name.as_str().starts_with("x-forwarded-")
}

fn should_skip_response_header(name: &header::HeaderName) -> bool {
    name == header::CONTENT_LENGTH
        || name == header::CONTENT_ENCODING
        || name == header::TRANSFER_ENCODING
        || name == header::ETAG
        // Re-made by cool_html_csp, framing rule rewritten.
        || name == header::CONTENT_SECURITY_POLICY
        || name == header::X_FRAME_OPTIONS
}

/// Serialized disk-usage tree per uid, plus the per-uid lock that makes the
/// walk single-flight. The walk touches every inode the user can see, so it is
/// slow and pure CPU: without the lock, N dashboard tabs started N identical
/// full-tree walks, and `spawn_blocking` does not cancel when the client gives
/// up.
#[derive(Default)]
struct DiskUsageCache {
    ready: parking_lot::Mutex<std::collections::HashMap<u32, (std::time::Instant, Bytes)>>,
    walks: parking_lot::Mutex<std::collections::HashMap<u32, Arc<tokio::sync::Mutex<()>>>>,
}

impl DiskUsageCache {
    fn fresh(&self, uid: u32) -> Option<Bytes> {
        let ready = self.ready.lock();
        ready
            .get(&uid)
            .filter(|(computed_at, _)| computed_at.elapsed() < DISK_USAGE_CACHE_TTL)
            .map(|(_, body)| body.clone())
    }

    /// The lock a walk for `uid` must hold. Shared, so a second request waits
    /// for the first walk instead of starting its own.
    fn walk_lock(&self, uid: u32) -> Arc<tokio::sync::Mutex<()>> {
        self.walks.lock().entry(uid).or_default().clone()
    }

    fn store(&self, uid: u32, body: Bytes) {
        let mut ready = self.ready.lock();
        ready.retain(|_, (computed_at, _)| computed_at.elapsed() < DISK_USAGE_CACHE_TTL);
        ready.insert(uid, (std::time::Instant::now(), body));
        drop(ready);
        // Drop the locks nobody is waiting on, so the map does not grow with
        // every uid that ever loaded the dashboard.
        self.walks
            .lock()
            .retain(|_, lock| Arc::strong_count(lock) > 1);
    }
}

fn disk_usage_cache() -> &'static DiskUsageCache {
    static CACHE: std::sync::OnceLock<DiskUsageCache> = std::sync::OnceLock::new();
    CACHE.get_or_init(DiskUsageCache::default)
}

/// Longer than the dashboard's own 60 s refresh, so a poll lands on a warm
/// cache instead of arriving exactly as the previous entry expires.
const DISK_USAGE_CACHE_TTL: std::time::Duration = std::time::Duration::from_secs(300);

/// How deep the returned tree goes. The treemap nests 5 levels from the node in
/// view and drills into what it was given; deeper directories still contribute
/// their full size, they just stop being listed.
const DISK_USAGE_MAX_DEPTH: usize = 4;

/// Children listed per directory before the rest fold into one `others` node.
/// The treemap already hides anything under 2 % of its parent, so the long tail
/// was never rendered — only its total size matters.
const DISK_USAGE_MAX_CHILDREN: usize = 16;

pub async fn get_disk_usage(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    let uid = crate::api::util::extract_uid(&headers);
    if let Some(body) = disk_usage_cache().fresh(uid) {
        return disk_usage_response(body);
    }

    let walk_lock = disk_usage_cache().walk_lock(uid);
    let _walking = walk_lock.lock().await;
    // Another request may have finished the walk while we waited for the lock.
    if let Some(body) = disk_usage_cache().fresh(uid) {
        return disk_usage_response(body);
    }

    // The recursive walk is synchronous metadata access; keep it off the
    // async workers.
    let walk_state = state.clone();
    let root_node = match tokio::task::spawn_blocking(move || {
        calculate_usage(&walk_state, crate::common::metadata::ROOT_INODE, uid, 0)
    })
    .await
    {
        Ok(node) => node,
        Err(e) => return AppError::internal(e.to_string()).into_response(),
    };

    let body = match serde_json::to_vec(&root_node) {
        Ok(bytes) => Bytes::from(bytes),
        Err(e) => return AppError::internal(e.to_string()).into_response(),
    };
    disk_usage_cache().store(uid, body.clone());
    disk_usage_response(body)
}

/// The tree is cached pre-serialized, so it is handed out as bytes rather than
/// re-encoded per request.
fn disk_usage_response(body: Bytes) -> axum::response::Response {
    (
        StatusCode::OK,
        [(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/json"),
        )],
        body,
    )
        .into_response()
}

/// One node of the disk-usage tree. A struct rather than a `serde_json::Value`
/// so the walk does not build a map per inode, and so the depth and child caps
/// can be applied while walking.
#[derive(serde::Serialize)]
struct UsageNode {
    name: String,
    kind: &'static str,
    size: u64,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    children: Vec<UsageNode>,
}

impl UsageNode {
    fn leaf(name: String, kind: &'static str, size: u64) -> Self {
        Self {
            name,
            kind,
            size,
            children: Vec::new(),
        }
    }
}

/// A folder `calculate_usage` is adding up: what it has so far, and the
/// entries left to look at.
struct UsageFrame {
    inode: std::sync::Arc<crate::common::inode::Inode>,
    depth: usize,
    total_size: u64,
    children: Vec<UsageNode>,
    entries: std::vec::IntoIter<crate::common::metadata::DirEntry>,
}

/// One entry's usage: a leaf for what is not a folder, or the folder's frame
/// to fill.
fn open_usage(state: &ApiState, ino: u64, uid: u32, depth: usize) -> Result<UsageNode, UsageFrame> {
    let Ok(Some(inode)) = state.metadata.get_inode(ino) else {
        return Ok(UsageNode::leaf("unknown".to_string(), "error", 0));
    };
    if !crate::api::util::check_visible(state, &inode, uid) {
        // Nameless: the caller drops these, and an entry the user cannot see
        // must not reach them by name through the usage tree either.
        return Ok(UsageNode::leaf(String::new(), "denied", 0));
    }
    if inode.kind != crate::common::inode::FileKind::Directory {
        return Ok(UsageNode::leaf(inode.name.clone(), "file", inode.size));
    }
    Err(UsageFrame {
        entries: state.metadata.readdir(ino).unwrap_or_default().into_iter(),
        inode,
        depth,
        total_size: 0,
        children: Vec::new(),
    })
}

/// The usage of the folder tree at `ino`, below which `uid` sees what it
/// sees. A work list of the folders being added up, not a call per level: a
/// tree can be as deep as the paths that were allowed, and a call per level
/// takes the stack of the thread with it (SE-54).
fn calculate_usage(state: &ApiState, ino: u64, uid: u32, depth: usize) -> UsageNode {
    let mut stack = Vec::new();
    let mut finished = match open_usage(state, ino, uid, depth) {
        Ok(leaf) => return leaf,
        Err(frame) => {
            stack.push(frame);
            None
        }
    };
    loop {
        let Some(frame) = stack.last_mut() else {
            // The top folder went out with its node.
            return finished.unwrap_or_else(|| UsageNode::leaf("unknown".to_string(), "error", 0));
        };
        // A folder that was finished just now is one more entry of this one.
        if let Some(child_node) = finished.take() {
            if child_node.kind != "denied" {
                frame.total_size += child_node.size;
                // At the cap the directory is still walked (its size has to
                // be exact) but its children are dropped instead of
                // collected.
                if frame.depth < DISK_USAGE_MAX_DEPTH {
                    frame.children.push(child_node);
                }
            }
        }
        let next = loop {
            let Some(entry) = frame.entries.next() else {
                break None;
            };
            let (name, child_ino) = (entry.name, entry.ino);
            if name == "." || name == ".." || child_ino == frame.inode.id {
                continue;
            }
            match open_usage(state, child_ino, uid, frame.depth + 1) {
                Ok(leaf) => {
                    if leaf.kind != "denied" {
                        frame.total_size += leaf.size;
                        if frame.depth < DISK_USAGE_MAX_DEPTH {
                            frame.children.push(leaf);
                        }
                    }
                }
                Err(child_frame) => break Some(child_frame),
            }
        };
        match next {
            Some(child_frame) => stack.push(child_frame),
            None => {
                let Some(mut frame) = stack.pop() else {
                    continue;
                };
                collapse_extra_children(&mut frame.children);
                finished = Some(UsageNode {
                    name: if frame.inode.id == crate::common::metadata::ROOT_INODE {
                        "/".to_string()
                    } else {
                        frame.inode.name.clone()
                    },
                    kind: "directory",
                    size: frame.total_size,
                    children: frame.children,
                });
            }
        }
    }
}

/// Keep the biggest [`DISK_USAGE_MAX_CHILDREN`] entries and fold the rest into
/// one `others` node, reusing the `__grouped:<n>` name the treemap already
/// renders (and translates) for its own client-side grouping.
fn collapse_extra_children(children: &mut Vec<UsageNode>) {
    if children.len() <= DISK_USAGE_MAX_CHILDREN {
        return;
    }
    children.sort_unstable_by_key(|node| std::cmp::Reverse(node.size));
    let folded = children.split_off(DISK_USAGE_MAX_CHILDREN);
    let size = folded.iter().map(|node| node.size).sum();
    children.push(UsageNode::leaf(
        format!("__grouped:{}", folded.len()),
        "others",
        size,
    ));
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

    #[test]
    fn upstream_candidates_fall_back_to_the_other_scheme() {
        assert_eq!(
            upstream_candidates_from("http://127.0.0.1:9980"),
            vec!["http://127.0.0.1:9980", "https://127.0.0.1:9980"]
        );
        assert_eq!(
            upstream_candidates_from("https://127.0.0.1:9980"),
            vec!["https://127.0.0.1:9980", "http://127.0.0.1:9980"]
        );
    }

    #[test]
    fn rewrites_wopi_src_to_callback_base() {
        assert_eq!(
            rewrite_wopi_src(
                "http://100.89.33.65:28080/api/wopi/files/abc-123",
                "http://host.docker.internal:28080"
            )
            .as_deref(),
            Some("http://host.docker.internal:28080/api/wopi/files/abc-123")
        );
        assert_eq!(
            rewrite_wopi_src("not a url", "http://host.docker.internal:28080"),
            None
        );
    }

    #[test]
    fn extracts_ws_origin_and_rewrites_wopi_src_in_query() {
        let query = "WOPISrc=http%3A%2F%2F100.89.33.65%3A28080%2Fapi%2Fwopi%2Ffiles%2Fabc&access_token=tok&lang=ja&app_ws_origin=wss%3A%2F%2Fexample.com%3A8443";
        let (rebuilt, ws_origin) =
            build_upstream_query(Some(query), Some("http://host.docker.internal:28080"));

        assert_eq!(ws_origin.as_deref(), Some("wss://example.com:8443"));
        assert!(!rebuilt.contains("app_ws_origin"));
        assert!(rebuilt.contains(
            "WOPISrc=http%3A%2F%2Fhost.docker.internal%3A28080%2Fapi%2Fwopi%2Ffiles%2Fabc"
        ));
        assert!(rebuilt.contains("access_token=tok"));
        assert!(rebuilt.contains("lang=ja"));
    }

    #[test]
    fn keeps_wopi_src_untouched_without_callback_base() {
        let query = "WOPISrc=http%3A%2F%2Fexample.com%2Fapi%2Fwopi%2Ffiles%2Fabc";
        let (rebuilt, _) = build_upstream_query(Some(query), None);
        assert!(rebuilt.contains("WOPISrc=http%3A%2F%2Fexample.com%2Fapi%2Fwopi%2Ffiles%2Fabc"));
    }

    /// SR-14: Collabora's CSP is kept, with only its framing rule turned to
    /// 'self'; a response without one gets the framing rule alone.
    #[test]
    fn cool_html_keeps_collaboras_csp_but_frames_only_in_the_app() {
        // As coolwsd sends it (dev, 2026-10-06), spacing and trailing `;` too.
        let upstream = "media-src  'self' blob: https://dev.example:8080; object-src  'self'; style-src  'self'; \
            script-src  'self' 'unsafe-eval'; frame-ancestors  dev.example:*; img-src  'self' data: dev.example:*; \
            connect-src  'self' wss://dev.example:8080 https://dev.example:8080; font-src  'self'; default-src  'none'; ";
        let mut headers = HeaderMap::new();
        headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_str(upstream).unwrap());
        headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
        headers.insert(header::CONTENT_LENGTH, HeaderValue::from_static("10992"));
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        let out = cool_html_response_headers(&headers);
        let policies: Vec<&str> =
            out.get_all(header::CONTENT_SECURITY_POLICY).iter().map(|value| value.to_str().unwrap()).collect();
        assert_eq!(policies.len(), 1);
        let policy = policies[0];
        for kept in ["default-src 'none'", "script-src 'self' 'unsafe-eval'", "object-src 'self'", "connect-src 'self' wss://dev.example:8080"] {
            assert!(policy.contains(kept), "{kept} in {policy}");
        }
        assert_eq!(policy.matches("frame-ancestors").count(), 1, "{policy}");
        assert!(policy.ends_with("frame-ancestors 'self'"), "{policy}");
        assert!(out.get(header::X_FRAME_OPTIONS).is_none());
        assert!(out.get(header::CONTENT_LENGTH).is_none());
        assert_eq!(out[header::CACHE_CONTROL], "no-store");

        assert_eq!(cool_html_csp(&[]), vec!["frame-ancestors 'self'".to_string()]);
        assert_eq!(
            cool_html_csp(&["default-src 'none'; Frame-Ancestors https://x"]),
            vec!["default-src 'none'; frame-ancestors 'self'".to_string()]
        );
    }

    /// SR-11: the page's origin is used only when it names the host the
    /// request came to; a link carrying another host gets the request's own.
    #[test]
    fn app_ws_origin_is_used_only_for_the_requests_own_host() {
        let headers = |pairs: &[(&'static str, &str)]| {
            let mut map = HeaderMap::new();
            for (name, value) in pairs {
                map.insert(*name, value.parse().unwrap());
            }
            map
        };
        let behind_caddy = headers(&[
            ("host", "127.0.0.1:3000"),
            ("x-forwarded-host", "files.example.com"),
            ("x-forwarded-proto", "http"),
        ]);
        // An outer TLS proxy: the browser is on https, the forwarded proto says http.
        assert_eq!(
            public_socket_origin(Some("wss://files.example.com".to_string()), &behind_caddy),
            "wss://files.example.com"
        );
        assert_eq!(
            public_socket_origin(Some("wss://FILES.example.com:443".to_string()), &behind_caddy),
            "wss://FILES.example.com:443"
        );
        // Another host is not taken; the request's own is.
        for foreign in ["wss://attacker.example", "wss://files.example.com.attacker.example", "ws://files.example.com:8080"] {
            assert_eq!(
                public_socket_origin(Some(foreign.to_string()), &behind_caddy),
                "ws://files.example.com",
                "{foreign}"
            );
        }
        // Without X-Forwarded-Host, Host is the request's host.
        let direct = headers(&[("host", "100.89.33.65:28080")]);
        assert_eq!(
            public_socket_origin(Some("ws://100.89.33.65:28080".to_string()), &direct),
            "ws://100.89.33.65:28080"
        );
        assert_eq!(
            public_socket_origin(Some("ws://evil.example:28080".to_string()), &direct),
            "ws://100.89.33.65:28080"
        );
        assert_eq!(public_socket_origin(None, &direct), "ws://100.89.33.65:28080");
    }

    #[test]
    fn rejects_malformed_ws_origins() {
        assert!(is_valid_ws_origin("ws://localhost:5173"));
        assert!(is_valid_ws_origin("wss://app.example.com"));
        assert!(!is_valid_ws_origin("https://example.com"));
        assert!(!is_valid_ws_origin("ws://"));
        assert!(!is_valid_ws_origin("wss://evil.com/\"><script>"));
    }

    /// The dev tree has no directory wide enough to fold, so the cap is pinned
    /// here: sizes must survive the collapse, or the treemap's areas lie.
    #[test]
    fn extra_children_fold_into_one_others_node_without_losing_size() {
        let mut children: Vec<UsageNode> = (0..DISK_USAGE_MAX_CHILDREN as u64 + 5)
            .map(|i| UsageNode::leaf(format!("f{i}"), "file", i + 1))
            .collect();
        let total: u64 = children.iter().map(|node| node.size).sum();

        collapse_extra_children(&mut children);

        assert_eq!(children.len(), DISK_USAGE_MAX_CHILDREN + 1);
        assert_eq!(children.iter().map(|node| node.size).sum::<u64>(), total);
        let folded = children.last().unwrap();
        assert_eq!(folded.kind, "others");
        assert_eq!(folded.name, "__grouped:5");
        // The five smallest were the ones folded away.
        assert_eq!(folded.size, 1 + 2 + 3 + 4 + 5);
    }

    #[test]
    fn children_at_or_below_the_cap_are_left_alone() {
        let mut children: Vec<UsageNode> = (0..DISK_USAGE_MAX_CHILDREN as u64)
            .map(|i| UsageNode::leaf(format!("f{i}"), "file", i + 1))
            .collect();
        collapse_extra_children(&mut children);
        assert_eq!(children.len(), DISK_USAGE_MAX_CHILDREN);
        assert!(children.iter().all(|node| node.kind == "file"));
    }
}

#[cfg(test)]
mod visibility_leak_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::event::FsEvent;
    use crate::common::inode::{FileKind, Permission};
    use crate::common::metadata::ROOT_INODE;

    /// /shared (2000, *: Read) holds bob's private folder (3) and a file
    /// everyone can read (4).
    fn seed(state: &Arc<ApiState>) {
        for (id, parent, name, kind, open) in [
            (2u64, ROOT_INODE, "shared", FileKind::Directory, true),
            (3, 2, "bob-private-plans", FileKind::Directory, false),
            (4, 2, "readme.txt", FileKind::File, true),
        ] {
            let mut inode = make_inode(id, parent, name, kind, 2000);
            if open {
                inode.acl.entries.insert("*".into(), vec![Permission::Read]);
            }
            state.metadata.save_inode(Arc::new(inode)).unwrap();
            state.metadata.link_child(parent, name, id).unwrap();
        }
    }

    #[test]
    fn a_visible_directory_does_not_reveal_its_hidden_children_on_the_event_stream() {
        let state = test_state();
        seed(&state);
        let created = |ino, name: &str| FsEvent::DirectoryCreated {
            ino,
            parent_ino: 2,
            name: name.into(),
        };
        assert!(fs_event_for_viewer(&state, 10000, &created(3, "bob-private-plans")).is_none());
        assert!(fs_event_for_viewer(&state, 10000, &created(4, "readme.txt")).is_some());

        let deleted = FsEvent::FileDeleted {
            ino: 9,
            parent_ino: 2,
            name: "bob-salary.xlsx".into(),
            file_uuid: Some("u-9".into()),
            readers: vec!["12000".into()],
            path: "/bob/bob-salary.xlsx".into(),
        };
        let seen = serde_json::to_string(&fs_event_for_viewer(&state, 10000, &deleted).unwrap()).unwrap();
        assert!(!seen.contains("bob-salary") && !seen.contains("u-9"), "{seen}");
    }

    /// SR-73: the summary stream asks for each event whether the reader can
    /// still see the file, and ends once it cannot.
    #[tokio::test]
    async fn the_summary_stream_ends_when_the_file_is_taken_away() {
        use crate::common::event::SummaryEvent;
        let state = test_state();
        seed(&state);
        let mut headers = HeaderMap::new();
        headers.insert("X-User-ID", "10002".parse().unwrap());
        let response =
            stream_summary_events(headers, axum::extract::Path("uuid-4".to_string()), State(state.clone()))
                .await;
        assert_eq!(response.status(), StatusCode::OK);
        let mut body = response.into_body().into_data_stream();
        let summary = |text: &str| FsEvent::SummaryUpdate {
            file_uuid: "uuid-4".to_string(),
            event: SummaryEvent::Completed { summary: text.to_string() },
        };
        async fn next(body: &mut axum::body::BodyDataStream) -> Option<Result<Bytes, axum::Error>> {
            tokio::time::timeout(std::time::Duration::from_secs(5), body.next())
                .await
                .expect("the stream answered in time")
        }

        state.event_tx.send(summary("written while shared")).unwrap();
        let frame = next(&mut body).await.expect("an event").unwrap();
        assert!(String::from_utf8_lossy(&frame).contains("written while shared"));

        let revoke = crate::common::metadata::InodeUpdate {
            acl: Some(crate::common::inode::Acl::default()),
            ..Default::default()
        };
        assert!(state.metadata.update_inode(4, &revoke).unwrap());
        state.event_tx.send(summary("written after")).unwrap();
        match next(&mut body).await {
            None => {}
            Some(frame) => panic!(
                "the stream went on: {}",
                String::from_utf8_lossy(&frame.unwrap())
            ),
        }
    }

    #[test]
    fn the_usage_tree_leaves_out_what_the_user_cannot_see() {
        let state = test_state();
        seed(&state);
        let tree = serde_json::to_string(&calculate_usage(&state, 2, 10000, 0)).unwrap();
        assert!(tree.contains("readme.txt"));
        assert!(!tree.contains("bob-private-plans"), "{tree}");
        assert!(!tree.contains("denied"), "{tree}");
    }
}

/// SE-54: a tree is as deep as the paths that were allowed, and adding it up
/// must not take a call per level.
#[cfg(test)]
mod deep_usage_tests {
    use super::*;
    use crate::api::test_support::{folder_chain, make_inode, test_state};
    use crate::common::inode::FileKind;
    use crate::common::metadata::ROOT_INODE;

    #[test]
    fn a_very_deep_tree_is_added_up_whole() {
        let state = test_state();
        let chain = folder_chain(&state, ROOT_INODE, "a", 6000);
        let mut file = make_inode(9_000_000, *chain.last().unwrap(), "f.bin", FileKind::File, 0);
        file.size = 7;
        state.metadata.save_inode(Arc::new(file)).unwrap();
        state.metadata.link_child(*chain.last().unwrap(), "f.bin", 9_000_000).unwrap();

        let tree = calculate_usage(&state, ROOT_INODE, 0, 0);

        assert_eq!(tree.size, 7, "the size is exact below the cap");
        // Only DISK_USAGE_MAX_DEPTH levels are returned.
        let mut levels = 0;
        let mut node = &tree;
        while let Some(child) = node.children.first() {
            levels += 1;
            node = child;
        }
        assert_eq!(levels, DISK_USAGE_MAX_DEPTH);
        assert!(node.children.is_empty());
    }

    /// The tree an entry is added to: directories nest, sizes add, what the
    /// caller cannot see is left out, and the biggest children are kept.
    #[test]
    fn sizes_add_up_and_what_is_not_visible_is_left_out() {
        let state = test_state();
        let put = |id: u64, parent: u64, name: &str, kind: FileKind, owner: u32, size: u64| {
            let is_directory = kind == FileKind::Directory;
            let mut inode = make_inode(id, parent, name, kind, owner);
            inode.size = size;
            inode.mode = if is_directory { 0o700 } else { 0o600 };
            state.metadata.save_inode(Arc::new(inode)).unwrap();
            state.metadata.link_child(parent, name, id).unwrap();
        };
        put(10, ROOT_INODE, "mine", FileKind::Directory, 1000, 0);
        put(11, 10, "a.bin", FileKind::File, 1000, 5);
        put(12, 10, "sub", FileKind::Directory, 1000, 0);
        put(13, 12, "b.bin", FileKind::File, 1000, 7);
        put(14, ROOT_INODE, "theirs", FileKind::Directory, 2000, 0);
        put(15, 14, "c.bin", FileKind::File, 2000, 100);

        let tree = calculate_usage(&state, ROOT_INODE, 1000, 0);

        assert_eq!(tree.size, 12);
        let mine = tree.children.iter().find(|node| node.name == "mine").unwrap();
        assert_eq!((mine.size, mine.kind), (12, "directory"));
        let sub = mine.children.iter().find(|node| node.name == "sub").unwrap();
        assert_eq!(sub.size, 7);
        assert!(tree.children.iter().all(|node| node.name != "theirs"));
    }
}
