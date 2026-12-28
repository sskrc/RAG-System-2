//! The task queue's protocol: each operation's request, its answer and its
//! path, for the routes (`api::tasks`) and the clients alike
//! (architecture-review-task-protocol-2026-10-17.md). The index worker, a
//! process of its own, speaks it over HTTP; the photo index runs in the
//! backend and calls the queue. Both go through [`QueueClient`], so an
//! operation is one request type, one route and one method of each side,
//! not five hand copies that drifted apart (AR-45).

use crate::stores::task_kind::{Claim, Stage, StageFailure, Task};
use serde::{Deserialize, Serialize};

pub use crate::stores::task_kind::ChildResult;

/// The paths, under the workers' router (`/api/v1/worker/`).
pub mod path {
    pub const CLAIM: &str = "tasks/claim";
    pub const WAIT: &str = "tasks/wait";
    pub const COMPLETE: &str = "tasks/complete";
    pub const FAIL: &str = "tasks/fail";
    pub const RELEASE: &str = "tasks/release";
    pub const HEARTBEAT: &str = "tasks/heartbeat";
    pub const RESET_WORKER: &str = "tasks/worker-reset";
    pub const SPAWN_CHILDREN: &str = "tasks/spawn-children";
    pub const COMPLETE_CHILD: &str = "tasks/complete-child";
    pub const CHILD_RESULTS: &str = "tasks/results";
    pub const DEPTH: &str = "tasks/depth";
}

/// The longest a claim or a wait may hold the request open; below the
/// worker's request timeout (30 s on top of the wait).
pub const MAX_WAIT_SECONDS: u64 = 20;
/// The most tasks one claim hands out.
pub const MAX_CLAIM: usize = 256;
/// The longest lease a claim or a heartbeat may ask for.
pub const MAX_LEASE_SECONDS: u64 = 4 * 3600;

/// Claim up to `limit` tasks from `queues` (the earlier first), waiting up
/// to `wait_seconds` while there are none.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClaimRequest {
    pub queues: Vec<String>,
    pub worker_id: String,
    pub lease_seconds: u64,
    pub limit: usize,
    #[serde(default)]
    pub wait_seconds: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ClaimAnswer {
    pub tasks: Vec<Task>,
}

/// Wait up to `wait_seconds` for work on `queues`, claiming nothing.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WaitRequest {
    pub queues: Vec<String>,
    pub wait_seconds: u64,
}

impl WaitRequest {
    /// Whether `queues` has work now, without waiting.
    pub fn has_work_now(queues: &[&str]) -> Self {
        Self { queues: queues.iter().map(|queue| queue.to_string()).collect(), wait_seconds: 0 }
    }
}

/// How much waits on a queue: what a window is asked for with
/// (ai-router-2026-11-01.md section 4).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DepthRequest {
    pub queue: String,
}

/// The tasks due now on a queue, and how long the oldest has waited.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Depth {
    pub pending: u64,
    pub oldest_age_seconds: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WaitAnswer {
    /// Whether one of the queues has work now.
    pub ready: bool,
}

/// How a task ended for its kind (what the queue's outcomes record).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AckStatus {
    #[default]
    Ok,
    /// Done, with a stage that failed: recorded as such and run again later
    /// (PA-95).
    Partial,
    /// Nothing was done (AI processing off): nothing is recorded, so the
    /// task is found again once it is on (PA-36).
    Skipped,
}

/// What the worker says with a task's end.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct Ack {
    #[serde(default)]
    pub status: AckStatus,
    /// The content version of the file as the worker read it: stamping the
    /// one it has now would mark a file written during the run as current.
    #[serde(default)]
    pub indexed_version: Option<u64>,
    /// For a video: where the moments of the frame captions it indexed came
    /// from (`None`: it made none).
    #[serde(default)]
    pub frames: Option<crate::common::video_frames::FrameSource>,
    /// The model stages the file was asked for but no row served, so the
    /// run left them out (ai-feature-availability-2026-10-27.md).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unserved: Vec<Stage>,
}

impl Ack {
    pub const OK: Ack = Ack { status: AckStatus::Ok, indexed_version: None, frames: None, unserved: Vec::new() };
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompleteRequest {
    pub claim: Claim,
    #[serde(default)]
    pub ack: Ack,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FailRequest {
    pub claim: Claim,
    /// What went wrong. A child out of attempts reports it to its parent.
    pub failure: StageFailure,
    /// Retry (an attempt spent) rather than park.
    pub requeue: bool,
}

/// Give tasks back without spending an attempt, claimable again after
/// `delay_seconds`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReleaseRequest {
    pub claims: Vec<Claim>,
    #[serde(default)]
    pub delay_seconds: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HeartbeatRequest {
    pub claims: Vec<Claim>,
    pub lease_seconds: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResetWorkerRequest {
    pub worker_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpawnChildrenRequest {
    pub parent: Claim,
    /// Each goes to its kind's queue.
    pub children: Vec<Task>,
}

/// A child's result: what its stage produced, in the type its worker reads
/// it back with (the report's `done`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompleteChildRequest {
    pub claim: Claim,
    pub result: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChildResultsQuery {
    pub id: String,
}

/// A failure of the queue (its database) or of the way to it (HTTP).
pub type QueueResult<T> = Result<T, String>;

/// The queue's operations, as a worker sees them: the backend's own queue
/// ([`super::TaskQueue`]) and the index worker's HTTP client both implement
/// it. What ends a run names it by its [`Claim`]; one that no longer holds
/// its task changes nothing.
#[async_trait::async_trait]
pub trait QueueClient: Send + Sync {
    async fn claim(&self, request: &ClaimRequest) -> QueueResult<Vec<Task>>;
    async fn wait(&self, request: &WaitRequest) -> QueueResult<bool>;
    /// The tasks due on `queue` now, and the age of the oldest.
    async fn depth(&self, queue: &str) -> QueueResult<Depth>;
    async fn complete(&self, claim: &Claim, ack: Ack) -> QueueResult<()>;
    async fn fail(&self, claim: &Claim, failure: &StageFailure, requeue: bool) -> QueueResult<()>;
    async fn release(&self, claims: &[Claim], delay_seconds: u64) -> QueueResult<()>;
    async fn heartbeat(&self, claims: &[Claim], lease_seconds: u64) -> QueueResult<()>;
    async fn reset_worker(&self, worker_id: &str) -> QueueResult<()>;
    async fn spawn_children(&self, parent: &Claim, children: &[Task]) -> QueueResult<()>;
    async fn complete_child(&self, child: &Claim, result: &serde_json::Value) -> QueueResult<()>;
    async fn child_results(&self, parent_id: &str) -> QueueResult<Vec<ChildResult>>;
}

#[cfg(test)]
mod tests {
    /// AR-45: a path of the protocol is written here and nowhere else: the
    /// routes and the HTTP client take it from [`super::path`].
    #[test]
    fn the_paths_are_written_here_only() {
        use crate::common::source_scan::{production_lines, rust_sources};
        let literal = regex::Regex::new(r#""(?:/api/v1/worker/)?tasks/(?:claim|wait|depth|complete|fail|release|heartbeat|worker-reset|spawn-children|complete-child|results)"#).unwrap();
        let mut found = Vec::new();
        for (rel, file) in rust_sources() {
            if rel == "src/services/task_queue/protocol.rs" {
                continue;
            }
            let text = std::fs::read_to_string(&file).unwrap();
            for (n, line) in production_lines(&text) {
                if literal.is_match(line) {
                    found.push(format!("{rel}:{}: {}", n + 1, line.trim()));
                }
            }
        }
        assert!(found.is_empty(), "a task queue path written outside the protocol:\n{}", found.join("\n"));
    }
}
