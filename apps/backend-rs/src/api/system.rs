use crate::api::error::AppError;
use crate::api::ApiState;
use crate::common::build_version::{BuildVersion, BUILD_VERSION};
use axum::body::Bytes;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::sse::{Event, Sse};
use axum::{extract::State, response::IntoResponse, Json};
use std::convert::Infallible;
use std::fs::read_to_string;
use std::sync::Arc;
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::StreamExt;

/// The version of a filesystem event `uid` may see, or `None`. Listing
/// clients only need to know which directory to refresh, but the events carry
/// names: a created or renamed entry is passed through only when the entry
/// itself is visible (a directory being visible says nothing about each of its
/// children), and a deletion -- whose entry is already gone and cannot be
/// checked -- only as "something under this visible directory went away",
/// without its name or uuid. Per-inode events (modify/ACL/attributes) carry no
/// names and pass when the inode or its parent is visible. Summary and photo
/// events have their own access-checked streams and are never forwarded here.
/// `seen` keeps the answers for the events judged together (`tree_events`).
pub(super) fn fs_event_for_viewer(
    app: &crate::services::context::AppContext,
    uid: u32,
    event: &crate::common::event::FsEvent,
    seen: &mut std::collections::HashMap<u64, bool>,
) -> Option<crate::common::event::FsEvent> {
    use crate::common::event::FsEvent;
    let mut visible = |ino: u64| {
        *seen.entry(ino).or_insert_with(|| {
            app.metadata
                .get_inode(ino)
                .ok()
                .flatten()
                .is_some_and(|inode| crate::services::access::check_visible(app, &inode, uid))
        })
    };
    match event {
        FsEvent::FileCreated { ino, .. }
        | FsEvent::DirectoryCreated { ino, .. } => visible(*ino).then(|| event.clone()),
        FsEvent::Renamed { ino, old_parent_ino, new_parent_ino, .. } => {
            if visible(*ino) {
                return Some(event.clone());
            }
            // Moved to where the viewer does not see it: gone from the folder it
            // was in, told as a deletion is (the row used to stay in the list;
            // live-sync-audit-remaining-2026-12-21.md B3).
            if old_parent_ino == new_parent_ino || !visible(*old_parent_ino) {
                return None;
            }
            let is_dir = app.metadata.get_inode(*ino).ok().flatten().is_some_and(|inode| inode.kind == crate::common::inode::FileKind::Directory);
            let (ino, parent_ino, name) = (*ino, *old_parent_ino, String::new());
            Some(if is_dir {
                FsEvent::DirectoryDeleted { ino, parent_ino, name }
            } else {
                FsEvent::FileDeleted { ino, parent_ino, name, file_uuid: None, readers: Vec::new(), path: String::new() }
            })
        }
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
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    State(state): State<Arc<ApiState>>,
) -> axum::response::Response {
    let slot = match crate::api::open_counts::take_user_stream(&state.user_streams, uid, "fs-events") {
        Ok(slot) => slot,
        Err(response) => return response,
    };
    // Judged once for all of the user's screens (`tree_events`).
    let heard = state.tree_feeds.subscribe(&state.app, uid);
    let stream = BroadcastStream::new(heard).map(move |res| {
        // Held for as long as the stream is.
        let _held = &slot;
        // Fell behind the feed: what was missed is not known, so the screen reads its folder again
        // (live-sync-photos-2026-12-15.md P1).
        Ok::<Event, Infallible>(res.unwrap_or_else(|_| crate::api::util::resync_event()))
    });

    Sse::new(stream).keep_alive(axum::response::sse::KeepAlive::default()).into_response()
}

pub async fn stream_summary_events(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    axum::extract::Path(uuid): axum::extract::Path<String>,
    State(state): State<Arc<ApiState>>,
) -> axum::response::Response {
    // Same visibility rule as GET /ai/summary/:uuid: the stream carries the
    // summary text itself, so an invisible file must look like it does not exist.
    if let Err(response) = crate::api::ai::ensure_file_visible(uid, &state, &uuid) {
        return response;
    }
    let slot = match crate::api::open_counts::take_user_stream(&state.user_streams, uid, "summary-events") {
        Ok(slot) => slot,
        Err(response) => return response,
    };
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
                .is_some_and(|inode| crate::services::access::check_visible(&state, &inode, uid));
            visible.then(|| Event::default().json_data(event).ok())
        })
        .filter_map(|event| event.map(Ok::<Event, Infallible>))
        .map(move |item| {
            // Held for as long as the stream is.
            let _held = &slot;
            item
        });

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
    axum::http::StatusCode::OK.into_response()
}

/// GET /api/fs/system/version: what this backend is built from, for everyone
/// signed in (the sidebar, build-version-2026-10-29.md).
pub async fn get_build_version() -> Json<BuildVersion> {
    Json(BUILD_VERSION)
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
#[cfg_attr(test, derive(ts_rs::TS))]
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
    crate::api::util::AuthUid(caller): crate::api::util::AuthUid,
) -> Result<Json<FuseBenchmark>, AppError> {
    let Ok(_running) = state.fuse_benchmark.clone().try_lock_owned() else {
        return Err(AppError::new(StatusCode::CONFLICT, "The mount is being measured already"));
    };
    let ctx = crate::fsops::OpCtx::new(
        crate::fsops::Actor::User { uid: caller },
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

pub async fn get_system_stats(State(state): State<Arc<ApiState>>) -> Json<SystemStats> {
    let (total_bytes, available_bytes) = get_mem_info();
    let fuse_performance = state
        .system
        .get_system_param(FUSE_BENCHMARK_PARAM)
        .ok()
        .flatten()
        .and_then(|json| serde_json::from_str::<FuseBenchmark>(&json).ok());
    Json(SystemStats {
        cpu: CpuStats { model: get_cpu_model() },
        memory: MemoryStats { total_bytes, available_bytes, used_bytes: total_bytes.saturating_sub(available_bytes) },
        storage: StorageStats { pools: state.storage.get_pool_stats(), fuse_performance },
        // Contention on the single SQLite write connection. A rising p99 here
        // is what "the photo scan is stalling the mount" looks like before
        // anyone notices it as slowness (sqlite-writer-hold-leftovers-2026-10-13.md).
        database: DatabaseStats {
            writer_wait: crate::stores::db::writer_wait_stats(),
            writer_hold: crate::stores::db::writer_hold_stats(),
            checkpoint: crate::stores::db::checkpoint_stats(),
        },
        system: HostStats { os: get_os_info(), uptime_seconds: get_uptime() },
        config: MountStats { mount_point: state.mount_point.clone() },
    })
}

/// `GET /system/stats`: the host, the storage pools and the mount's last
/// measure, and the shared writer's contention, for the dashboard.
#[derive(serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct SystemStats {
    pub cpu: CpuStats,
    pub memory: MemoryStats,
    pub storage: StorageStats,
    pub database: DatabaseStats,
    pub system: HostStats,
    pub config: MountStats,
}

#[derive(serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct CpuStats {
    pub model: String,
}

#[derive(serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct MemoryStats {
    pub total_bytes: u64,
    pub available_bytes: u64,
    pub used_bytes: u64,
}

#[derive(serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct StorageStats {
    pub pools: Vec<crate::storage::PoolStats>,
    /// The mount's last measure, when it was measured.
    pub fuse_performance: Option<FuseBenchmark>,
}

#[derive(serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct DatabaseStats {
    pub writer_wait: crate::stores::db::HistogramSnapshot,
    pub writer_hold: crate::stores::db::WriterHoldSnapshot,
    pub checkpoint: crate::stores::db::HistogramSnapshot,
}

#[derive(serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct HostStats {
    pub os: String,
    pub uptime_seconds: u64,
}

#[derive(serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct MountStats {
    pub mount_point: String,
}

/// Serialized disk-usage tree per uid, plus the per-uid lock that makes the
/// walk single-flight. The walk touches every inode the user can see, so it is
/// slow and pure CPU: without the lock, N dashboard tabs started N identical
/// full-tree walks, and `spawn_blocking` does not cancel when the client gives
/// up.
///
/// One is in the API's state.
#[derive(Default)]
pub struct DiskUsageCache {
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
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    if let Some(body) = state.disk_usage.fresh(uid) {
        return disk_usage_response(body);
    }

    let walk_lock = state.disk_usage.walk_lock(uid);
    let _walking = walk_lock.lock().await;
    // Another request may have finished the walk while we waited for the lock.
    if let Some(body) = state.disk_usage.fresh(uid) {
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
    state.disk_usage.store(uid, body.clone());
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
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UsageNode {
    name: String,
    /// `directory`, `file`, `denied` (nameless) or `error`.
    kind: &'static str,
    size: u64,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(as = "Option<Vec<UsageNode>>", optional))]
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
    if !crate::services::access::check_visible(state, &inode, uid) {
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
        let seen_by_alice = |event: &FsEvent| fs_event_for_viewer(&state, 10000, event, &mut Default::default());
        assert!(seen_by_alice(&created(3, "bob-private-plans")).is_none());
        assert!(seen_by_alice(&created(4, "readme.txt")).is_some());

        let deleted = FsEvent::FileDeleted {
            ino: 9,
            parent_ino: 2,
            name: "bob-salary.xlsx".into(),
            file_uuid: Some("u-9".into()),
            readers: vec!["12000".into()],
            path: "/bob/bob-salary.xlsx".into(),
        };
        let seen = serde_json::to_string(&seen_by_alice(&deleted).unwrap()).unwrap();
        assert!(!seen.contains("bob-salary") && !seen.contains("u-9"), "{seen}");
    }

    /// live-sync B3: what moved out of sight leaves the list it was in, with
    /// nothing told of what it is called now or where it went.
    #[test]
    fn what_moves_out_of_sight_is_gone_from_the_folder_it_was_in() {
        let state = test_state();
        seed(&state);
        let moved = |ino, old_parent_ino, new_parent_ino| FsEvent::Renamed {
            ino,
            old_parent_ino,
            new_parent_ino,
            old_name: "plans".into(),
            new_name: "bob-new-name".into(),
        };
        let seen_by_alice = |event: &FsEvent| fs_event_for_viewer(&state, 10000, event, &mut Default::default());
        let seen = seen_by_alice(&moved(3, 2, 777)).expect("the folder it was in is alice's to see");
        assert!(matches!(seen, FsEvent::DirectoryDeleted { ino: 3, parent_ino: 2, .. }), "{seen:?}");
        assert!(!format!("{seen:?}").contains("bob-new-name") && !format!("{seen:?}").contains("777"), "{seen:?}");
        // Renamed where it is, or moved between folders alice does not see.
        assert!(seen_by_alice(&moved(3, 2, 2)).is_none());
        assert!(seen_by_alice(&moved(3, 777, 2)).is_none());
        // What she sees is told as it is.
        assert!(matches!(seen_by_alice(&moved(4, 777, 2)), Some(FsEvent::Renamed { .. })));
    }

    /// SR-73: the summary stream asks for each event whether the reader can
    /// still see the file, and ends once it cannot.
    #[tokio::test]
    async fn the_summary_stream_ends_when_the_file_is_taken_away() {
        use crate::common::event::SummaryEvent;
        let state = test_state();
        seed(&state);
        let response =
            stream_summary_events(crate::api::util::AuthUid(10002), axum::extract::Path("uuid-4".to_string()), State(state.clone()))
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
