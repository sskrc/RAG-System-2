//! Stage-major batches, for both index workers
//! (architecture-review-stage-batch-2026-10-17.md AR-43): a stage's tasks are
//! claimed as a batch and run with its model resident on a GPU group the
//! arbiter lends, while the other groups run batches of their own.
//!
//! The procedure is one: look for work, take a free group (least contended
//! first), claim the batch, take a use of the stage's model, keep the leases
//! alive, step aside for a chat at each item, give the model and the group
//! back. Emptying the group is the arbiter's table's (`arbiter::models`,
//! ai-router-2026-11-01.md section 3): the batch holds its model while it
//! works, and whoever needs the room next has the idle one unloaded. The RAG
//! and the photo index each wrote the procedure, and it drifted: only the RAG
//! ran groups side by side, and the photo index neither emptied the group when
//! it stepped aside for a chat nor after. What a stage does with its items
//! is the worker's ([`StageProcessor`]).

use crate::common::arbiter::gpu::LeaseClass;
use crate::common::arbiter::models::{ModelKey, ModelRenewed};
use crate::common::arbiter::protocol::{GpuClient, GpuRequest, ModelRequest, MAX_WAIT_SECONDS};
use crate::common::config::AiEndpoint;
use crate::services::task_queue::protocol::{ClaimRequest, QueueClient, QueueResult, WaitRequest};
use crate::stores::task_kind::{Stage, StageFailure, Task, TaskKind};
use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

/// How often a claimed batch's leases (and its group's hold) are renewed.
pub const LEASE_RENEWAL: Duration = Duration::from_secs(120);

/// How long a hold of a GPU group lasts without a renewal: a worker that
/// dies gives it back within this.
pub const GPU_LEASE_SECONDS: u64 = 300;

/// How long tasks wait in the queue when no endpoint of their stage answers.
pub const UNREACHABLE_RELEASE_DELAY_SECONDS: u64 = 60;

/// What a worker's stages do with their items.
#[async_trait::async_trait]
pub trait StageProcessor: Send + Sync + 'static {
    /// The worker's name, for the logs.
    fn name(&self) -> &'static str;
    /// The endpoints a stage is configured to run on, before any probing.
    fn configured(&self, stage: Stage) -> Vec<AiEndpoint>;
    /// Whether the worker already knows `endpoint` to be down. Unknown
    /// counts as up, so a stage is never held back by what nobody asked.
    fn known_down(&self, _endpoint: &AiEndpoint) -> bool {
        false
    }
    /// The configured endpoints a batch can use now (reachable, able).
    async fn usable(&self, stage: Stage, configured: Vec<AiEndpoint>) -> Vec<AiEndpoint>;
    /// The tasks of a stage with no endpoint at all: run without a model,
    /// or failed (a table with no row for the service has no such service).
    async fn without_endpoint(&self, stage: Stage, batch: Vec<Task>);
    /// One batch, on the group `turn` holds, with the use of its model the
    /// runner took. Calls [`GroupTurn::yield_to_chat`] between items.
    async fn run(&self, stage: Stage, turn: Arc<GroupTurn>, batch: Vec<Task>);
}

/// A batch's hold of a group: the endpoint it runs on, its use of the
/// endpoint's model, and the means to step aside for a chat.
pub struct GroupTurn {
    pub gpu: Arc<dyn GpuClient>,
    pub chosen: AiEndpoint,
    pub holder: String,
    /// The id of the batch's use of its model at the arbiter, while it has
    /// one (never held across an await: the lease keeper reads it).
    model_use: parking_lot::Mutex<Option<String>>,
}

impl std::fmt::Debug for GroupTurn {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("GroupTurn").field("group", &self.chosen.group).field("url", &self.chosen.url).field("holder", &self.holder).finish()
    }
}

impl GroupTurn {
    pub fn new(gpu: Arc<dyn GpuClient>, chosen: AiEndpoint, holder: &str) -> Self {
        Self { gpu, chosen, holder: holder.to_string(), model_use: parking_lot::Mutex::new(None) }
    }

    /// Whether the batch runs on a device of ours: a hosted API holds no
    /// local GPU, and pausing for a chat would free nothing.
    pub fn is_local(&self) -> bool {
        crate::common::gpu_group::takes_gpu(&self.chosen.url)
    }

    fn model_key(&self) -> ModelKey {
        crate::common::gpu_group::endpoint_key(&self.chosen)
    }

    /// Take a use of the batch's model, waiting as long as it takes: the
    /// arbiter lets the models in use finish and unloads the idle ones. The
    /// group's hold is kept alive meanwhile by [`LeaseKeeper`]. A batch on a
    /// hosted API has no model of ours to take.
    pub async fn take_model(&self) {
        if !self.is_local() || self.model_use.lock().is_some() {
            return;
        }
        let request = ModelRequest {
            key: self.model_key(),
            holder: self.holder.clone(),
            class: LeaseClass::Batch,
            lease_seconds: GPU_LEASE_SECONDS,
            wait_seconds: MAX_WAIT_SECONDS,
        };
        loop {
            match self.gpu.acquire_model(&request).await {
                Ok(Some(granted)) => {
                    *self.model_use.lock() = Some(granted);
                    return;
                }
                Ok(None) => {}
                Err(error) => {
                    tracing::warn!(group = self.chosen.group, %error, "batch could not ask the arbiter for its model");
                    tokio::time::sleep(Duration::from_secs(2)).await;
                }
            }
        }
    }

    /// Give the model back: it stays loaded until another needs the room.
    pub async fn give_model(&self) {
        let id = self.model_use.lock().take();
        if let Some(id) = id {
            if let Err(error) = self.gpu.release_model(&id, &self.holder).await {
                tracing::warn!(group = self.chosen.group, %error, "batch could not give its model back");
            }
        }
    }

    /// Extend the use of the model, and learn whether another model asks the
    /// batch to let go (`None`: it holds no use, or the arbiter did not answer).
    async fn renew_model(&self) -> Option<ModelRenewed> {
        let id = self.model_use.lock().clone()?;
        match self.gpu.renew_model(&id, &self.holder, GPU_LEASE_SECONDS).await {
            Ok(renewed) => Some(renewed),
            Err(error) => {
                tracing::warn!(group = self.chosen.group, %error, "batch could not renew its model");
                None
            }
        }
    }

    /// Pause at an item boundary while a chat claims the group, or a model
    /// of a more urgent class waits for the room (the arbiter says so when it
    /// renews the use): give the model back, mark the hold as yielded (the
    /// chat's turn waits for that), wait for the claim to end, and take the
    /// model again behind whoever waits. A chat turn only ever waits for the
    /// one item in flight.
    pub async fn yield_to_chat(&self) {
        if !self.is_local() {
            return;
        }
        let group = self.chosen.group.as_str();
        let claimed = self.gpu.wait_claims_over(group, 0).await.unwrap_or(false);
        let asked = match self.renew_model().await {
            Some(renewed) if !renewed.renewed => {
                // The use lapsed (the arbiter restarted, or the batch could
                // not renew): ask again, behind whoever waits.
                self.model_use.lock().take();
                self.take_model().await;
                false
            }
            Some(renewed) => renewed.yield_requested,
            None => false,
        };
        if !claimed && !asked {
            return;
        }
        tracing::info!(group, holder = self.holder, claimed, "batch pausing: a chat wants the group");
        self.give_model().await;
        let _ = self.gpu.set_yielded(group, &self.holder, true).await;
        if claimed {
            loop {
                match self.gpu.wait_claims_over(group, MAX_WAIT_SECONDS).await {
                    Ok(true) => {}
                    Ok(false) => break,
                    Err(error) => {
                        tracing::warn!(group, %error, "batch could not ask about the chat's claim");
                        tokio::time::sleep(Duration::from_secs(2)).await;
                    }
                }
            }
        }
        self.take_model().await;
        let _ = self.gpu.set_yielded(group, &self.holder, false).await;
        tracing::info!(group, holder = self.holder, "batch resuming: the group is its own again");
    }
}

/// Keeps a claimed batch's leases, and the hold of the group it runs on,
/// alive while it is worked through; stops when dropped.
pub struct LeaseKeeper(tokio::task::JoinHandle<()>);

impl LeaseKeeper {
    /// `turn`: the group the batch holds and its use of its model, renewed
    /// along with the tasks.
    pub fn start(queue: Arc<dyn QueueClient>, turn: Option<Arc<GroupTurn>>, tasks: &[Task], holder: &str, lease_seconds: u64) -> Self {
        let ids: Vec<String> = tasks.iter().map(|task| task.id.clone()).collect();
        let holder = holder.to_string();
        Self(tokio::spawn(async move {
            loop {
                tokio::time::sleep(LEASE_RENEWAL).await;
                let _ = queue.heartbeat(&ids, &holder, lease_seconds).await;
                if let Some(turn) = &turn {
                    let group = turn.chosen.group.as_str();
                    match turn.gpu.renew_gpu(group, &holder, GPU_LEASE_SECONDS).await {
                        Ok(true) => {}
                        // Another took it while ours had lapsed (a backend
                        // restart): the batch cannot stop mid-model, but it
                        // says so.
                        Ok(false) => tracing::warn!(group, holder, "a batch lost its hold of the group"),
                        Err(error) => tracing::warn!(group, holder, %error, "a batch could not renew its hold"),
                    }
                    // A use that lapsed is asked for again at the next item
                    // boundary (`GroupTurn::yield_to_chat`).
                    turn.renew_model().await;
                }
            }
        }))
    }
}

impl Drop for LeaseKeeper {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// Claim up to `limit` tasks from `queue_name` now.
pub async fn claim_now(
    queue: &dyn QueueClient,
    queue_name: &str,
    holder: &str,
    lease_seconds: u64,
    limit: usize,
) -> QueueResult<Vec<Task>> {
    let request = ClaimRequest {
        queues: vec![queue_name.to_string()],
        worker_id: holder.to_string(),
        lease_seconds,
        limit,
        wait_seconds: 0,
    };
    queue.claim(&request).await
}

/// How contended `group` is for a stage of `service`: the number of OTHER
/// services configured on it. `gpu1` with whisper, yomitoku, face and clip
/// beside Ollama scores 4; a box that only serves LLM rows scores 0.
///
/// Rows of the same service do not count: several model rows on one Ollama
/// are still one queue's worth of work, and they are already serialised by
/// the group's hold.
pub fn group_contention(endpoints: &[AiEndpoint], group: &str, service: &str) -> usize {
    let mut others: HashSet<&str> = HashSet::new();
    for endpoint in endpoints {
        if endpoint.group == group && endpoint.service != service {
            others.insert(endpoint.service.as_str());
        }
    }
    others.len()
}

/// Order the candidates a stage may run on: least contended group first,
/// ties in table order. This is what sends captions to the LLM-only box and
/// leaves the shared GPU to the stages that have nowhere else to go; with a
/// single group configured the order is unchanged.
pub fn rank_by_group_contention(candidates: Vec<AiEndpoint>, all_endpoints: &[AiEndpoint]) -> Vec<AiEndpoint> {
    let mut ranked: Vec<(usize, usize, AiEndpoint)> = candidates
        .into_iter()
        .enumerate()
        .map(|(order, endpoint)| {
            let contention = group_contention(all_endpoints, &endpoint.group, &endpoint.service);
            (contention, order, endpoint)
        })
        .collect();
    ranked.sort_by_key(|(contention, order, _)| (*contention, *order));
    ranked.into_iter().map(|(_, _, endpoint)| endpoint).collect()
}

/// The groups of the ranked candidates, in rank order, less the ones this
/// worker is already running a batch on.
pub fn free_candidate_groups(ranked: &[AiEndpoint], busy: &HashSet<String>) -> Vec<String> {
    let mut groups: Vec<String> = Vec::new();
    for endpoint in ranked {
        if !busy.contains(&endpoint.group) && !groups.contains(&endpoint.group) {
            groups.push(endpoint.group.clone());
        }
    }
    groups
}

/// How many tasks one batch of a stage takes: an even share of the batch
/// size across the groups that can serve the stage. With one group that is
/// the whole batch size. With two, the first batch used to take every
/// queued caption (128 by default) and the other group sat idle until it
/// finished, the better part of an hour
/// (index-group-aware-scheduling-remaining-2026-09-28.md).
///
/// A group already known to be down does not count, so the one that is up
/// is not held to half a batch. The share is not a split of what is
/// queued, which the worker cannot see: ten captions still go to one group.
pub fn claim_share(processor: &dyn StageProcessor, configured: &[AiEndpoint], batch_limit: usize) -> usize {
    let groups: HashSet<&str> = configured
        .iter()
        .filter(|endpoint| !processor.known_down(endpoint))
        .map(|endpoint| endpoint.group.as_str())
        .collect();
    batch_limit.div_ceil(groups.len().max(1)).max(1)
}

/// Whether a stage has anywhere to run right now: an endpoint whose group
/// is not already running a batch of ours and that is not known to be
/// down. Decided from the table and what the worker knows, so a stage that
/// cannot start costs nothing: no claim, no probe.
pub fn has_startable_endpoint(processor: &dyn StageProcessor, configured: &[AiEndpoint], busy: &HashSet<String>) -> bool {
    configured.iter().any(|endpoint| !busy.contains(&endpoint.group) && !processor.known_down(endpoint))
}

/// What one attempt to start a stage did.
pub enum StageOutcome {
    /// A batch is now running on this group.
    Started(String),
    /// Tasks were claimed and dealt with here (no endpoint, nothing
    /// reachable).
    Handled,
    /// Nothing to do: no free group for this stage, or an empty queue.
    Idle,
    /// Work, but every group it can run on is held by another: the idle
    /// wait waits for one of these to be free.
    Blocked(Vec<String>),
}

/// What starts one stage's batch. The runner's is [`StageRunner`]'s; the
/// tests drive [`dispatch_stages`] with a fake.
pub(crate) trait StageStarter {
    async fn start(&mut self, stage: Stage, in_flight: &[(Stage, String)]) -> StageOutcome;
}

/// Hand the free groups to the stages, in two passes. Returns whether any
/// stage did something: started a batch, or dealt with its tasks on the
/// spot.
///
/// First refusal: a stage with nothing running gets a group before any
/// stage takes a second one, so no stage is crowded out. Then fill: a group
/// still free after that round is one no other stage could use, so it goes
/// to whatever stage still has work, including one that is already running
/// on another machine.
pub(crate) async fn dispatch_stages(stages: &[Stage], in_flight: &mut Vec<(Stage, String)>, starter: &mut impl StageStarter) -> bool {
    let mut progressed = false;
    for &stage in stages {
        if in_flight.iter().any(|(running, _)| *running == stage) {
            continue;
        }
        match starter.start(stage, in_flight).await {
            StageOutcome::Started(group) => {
                in_flight.push((stage, group));
                progressed = true;
            }
            StageOutcome::Handled => progressed = true,
            StageOutcome::Idle | StageOutcome::Blocked(_) => {}
        }
    }
    loop {
        let mut filled = false;
        for &stage in stages {
            match starter.start(stage, in_flight).await {
                StageOutcome::Started(group) => {
                    in_flight.push((stage, group));
                    progressed = true;
                    filled = true;
                }
                StageOutcome::Handled => progressed = true,
                StageOutcome::Idle | StageOutcome::Blocked(_) => {}
            }
        }
        if !filled {
            break;
        }
    }
    progressed
}

/// What a pass of [`StageRunner::dispatch`] did.
pub struct Dispatch {
    pub progressed: bool,
    /// The groups the stages found held by another: the idle wait waits for
    /// one of them to be free.
    pub blocked: Vec<String>,
}

/// A worker's batches in flight, and how it starts new ones.
pub struct StageRunner {
    queue: Arc<dyn QueueClient>,
    gpu: Arc<dyn GpuClient>,
    holder: String,
    lease_seconds: u64,
    running: tokio::task::JoinSet<(Stage, String)>,
    in_flight: Vec<(Stage, String)>,
}

impl StageRunner {
    pub fn new(queue: Arc<dyn QueueClient>, gpu: Arc<dyn GpuClient>, holder: &str, lease_seconds: u64) -> Self {
        Self {
            queue,
            gpu,
            holder: holder.to_string(),
            lease_seconds,
            running: tokio::task::JoinSet::new(),
            in_flight: Vec::new(),
        }
    }

    /// Offer the free groups to `stages` and start what can start.
    pub async fn dispatch(
        &mut self,
        processor: Arc<dyn StageProcessor>,
        stages: &[Stage],
        all_endpoints: &[AiEndpoint],
        batch_limit: usize,
    ) -> Dispatch {
        let mut in_flight = std::mem::take(&mut self.in_flight);
        let mut starter = LiveStarter { runner: self, processor, all_endpoints, batch_limit, blocked: Vec::new() };
        let progressed = dispatch_stages(stages, &mut in_flight, &mut starter).await;
        let blocked = starter.blocked;
        self.in_flight = in_flight;
        Dispatch { progressed, blocked }
    }

    /// Whether a batch of ours is running.
    pub fn busy(&self) -> bool {
        !self.in_flight.is_empty()
    }

    /// Wait for a batch to end, but no longer than `wait`: the loop goes
    /// round to drain the cheap queues and fill a freed group. `join_next`
    /// is cancel safe, so a timeout loses nothing.
    pub async fn wait_for_a_batch(&mut self, wait: Duration) {
        match tokio::time::timeout(wait, self.running.join_next()).await {
            Err(_) => {}
            Ok(Some(Ok((stage, group)))) => self.in_flight.retain(|held| held != &(stage, group.clone())),
            Ok(Some(Err(error))) => {
                tracing::error!(%error, holder = self.holder, "a stage batch ended abnormally");
                if self.running.is_empty() {
                    self.in_flight.clear();
                }
            }
            Ok(None) => self.in_flight.clear(),
        }
    }

    /// Take a free group for `stage`, claim its batch and start it there, if
    /// there is work and a group. A group in `in_flight` is off limits: the
    /// arbiter would grant it to us again, since we hold it. Nothing is
    /// claimed before a group is ours, so nothing has to be handed back.
    async fn start(
        &mut self,
        processor: &Arc<dyn StageProcessor>,
        stage: Stage,
        in_flight: &[(Stage, String)],
        all_endpoints: &[AiEndpoint],
        batch_limit: usize,
    ) -> StageOutcome {
        let name = processor.name();
        let busy: HashSet<String> = in_flight.iter().map(|(_, group)| group.clone()).collect();
        // Nowhere to run: every group this stage could use is busy with a
        // batch of ours, or known to be down. An empty table still claims,
        // so the tasks are dealt with instead of sitting there.
        let configured = processor.configured(stage);
        if !configured.is_empty() && !has_startable_endpoint(processor.as_ref(), &configured, &busy) {
            return StageOutcome::Idle;
        }
        let queue_name = TaskKind::Stage(stage).queue();
        match self.queue.wait(&WaitRequest::has_work_now(&[queue_name])).await {
            Ok(true) => {}
            Ok(false) => return StageOutcome::Idle,
            Err(error) => {
                tracing::error!(worker = name, queue = %queue_name, %error, "could not look at a queue");
                return StageOutcome::Idle;
            }
        }
        let limit = claim_share(processor.as_ref(), &configured, batch_limit);
        if configured.is_empty() {
            let batch = self.claim(name, queue_name, limit).await;
            processor.without_endpoint(stage, batch).await;
            return StageOutcome::Handled;
        }
        let usable = processor.usable(stage, configured).await;
        if usable.is_empty() {
            // The whole share goes back with the delay, so it does not come
            // straight back round on the next pass, and no attempt is spent:
            // the work waits for the service.
            let batch = self.claim(name, queue_name, limit).await;
            let ids: Vec<String> = batch.iter().map(|task| task.id.clone()).collect();
            if let Err(error) = self.queue.release(&ids, UNREACHABLE_RELEASE_DELAY_SECONDS).await {
                tracing::error!(worker = name, %error, "could not release a batch");
            }
            tracing::warn!(worker = name, %stage, released = ids.len(), "no reachable endpoint; the batch waits in the queue");
            return StageOutcome::Handled;
        }
        let ranked = rank_by_group_contention(usable, all_endpoints);
        let chosen = match self.take_group(name, &ranked, &busy).await {
            Ok(endpoint) => endpoint,
            Err(groups) => return StageOutcome::Blocked(groups),
        };
        let batch = self.claim(name, queue_name, limit).await;
        if batch.is_empty() {
            if let Err(error) = self.gpu.release_gpu(&chosen.group, &self.holder).await {
                tracing::error!(worker = name, group = chosen.group, %error, "could not release the group");
            }
            return StageOutcome::Idle;
        }
        tracing::info!(worker = name, %stage, claimed = batch.len(), endpoint = chosen.url, group = chosen.group, "running a batch");
        let group = chosen.group.clone();
        let turn = Arc::new(GroupTurn::new(self.gpu.clone(), chosen, &self.holder));
        self.running.spawn(run_batch(processor.clone(), self.queue.clone(), stage, turn, batch, self.lease_seconds));
        StageOutcome::Started(group)
    }

    async fn claim(&self, name: &str, queue_name: &str, limit: usize) -> Vec<Task> {
        match claim_now(self.queue.as_ref(), queue_name, &self.holder, self.lease_seconds, limit).await {
            Ok(batch) => batch,
            Err(error) => {
                tracing::error!(worker = name, queue = %queue_name, %error, "claim error");
                Vec::new()
            }
        }
    }

    /// Hold the first ranked candidate's group that is free, in one request
    /// to the arbiter; or, when none is, the groups to wait for. `busy`
    /// holds the groups this worker already runs a batch on: the arbiter
    /// grants a renewal to a holder that has the group already, so without
    /// this check a second batch of ours would be waved onto a busy device.
    async fn take_group(&self, name: &str, ranked: &[AiEndpoint], busy: &HashSet<String>) -> Result<AiEndpoint, Vec<String>> {
        let groups = free_candidate_groups(ranked, busy);
        if groups.is_empty() {
            return Err(groups);
        }
        let request = GpuRequest {
            groups: groups.clone(),
            holder: self.holder.clone(),
            class: LeaseClass::Batch,
            lease_seconds: GPU_LEASE_SECONDS,
            wait_seconds: 0,
        };
        match self.gpu.acquire_gpu(&request).await {
            Ok(Some(granted)) => ranked.iter().find(|endpoint| endpoint.group == granted).cloned().ok_or(groups),
            Ok(None) => Err(groups),
            Err(error) => {
                tracing::warn!(worker = name, %error, "could not ask the arbiter for a group");
                Err(groups)
            }
        }
    }
}

struct LiveStarter<'a> {
    runner: &'a mut StageRunner,
    processor: Arc<dyn StageProcessor>,
    all_endpoints: &'a [AiEndpoint],
    batch_limit: usize,
    blocked: Vec<String>,
}

impl StageStarter for LiveStarter<'_> {
    async fn start(&mut self, stage: Stage, in_flight: &[(Stage, String)]) -> StageOutcome {
        let outcome = self.runner.start(&self.processor, stage, in_flight, self.all_endpoints, self.batch_limit).await;
        if let StageOutcome::Blocked(groups) = &outcome {
            for group in groups {
                if !self.blocked.contains(group) {
                    self.blocked.push(group.clone());
                }
            }
        }
        outcome
    }
}

/// Run one batch on the group its turn holds, then give the group back.
/// Returns the stage and the group so the runner can mark both free again;
/// that is also why a panicking stage is caught here rather than left to
/// abort the task, which would leave the group marked busy and held until
/// its lease ran out.
async fn run_batch(
    processor: Arc<dyn StageProcessor>,
    queue: Arc<dyn QueueClient>,
    stage: Stage,
    turn: Arc<GroupTurn>,
    batch: Vec<Task>,
    lease_seconds: u64,
) -> (Stage, String) {
    use futures::FutureExt;
    let group = turn.chosen.group.clone();
    let leases = LeaseKeeper::start(queue, Some(turn.clone()), &batch, &turn.holder, lease_seconds);
    // The group is one device: the model in use finishes first, and the idle
    // ones are unloaded for this one (the arbiter's table). The leases are
    // kept alive while it waits.
    turn.take_model().await;
    crate::common::mem::trim_heap_throttled();
    let processed = std::panic::AssertUnwindSafe(processor.run(stage, turn.clone(), batch)).catch_unwind().await;
    if processed.is_err() {
        tracing::error!(worker = processor.name(), %stage, group, "a batch panicked; its tasks return to the queue when the lease expires");
    }
    drop(leases);
    // The model is given back before the device is handed on; it stays
    // loaded until another needs the room.
    turn.give_model().await;
    crate::common::mem::trim_heap_throttled();
    if let Err(error) = turn.gpu.release_gpu(&group, &turn.holder).await {
        tracing::error!(worker = processor.name(), group, %error, "could not release the group");
    }
    (stage, group)
}

/// Fail a batch for good: `reason`, with no retry.
pub async fn fail_batch(queue: &dyn QueueClient, batch: &[Task], reason: &str) {
    for task in batch {
        let _ = queue.fail(&task.id, &StageFailure::processing(reason), false).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A worker that knows some endpoints to be down, by URL.
    struct KnownDown(std::sync::Mutex<HashSet<String>>);

    impl KnownDown {
        fn none() -> Self {
            Self(std::sync::Mutex::new(HashSet::new()))
        }

        fn set(&self, endpoint: &AiEndpoint, reachable: bool) {
            let mut down = self.0.lock().unwrap();
            if reachable {
                down.remove(&endpoint.url);
            } else {
                down.insert(endpoint.url.clone());
            }
        }
    }

    #[async_trait::async_trait]
    impl StageProcessor for KnownDown {
        fn name(&self) -> &'static str {
            "test"
        }
        fn configured(&self, _: Stage) -> Vec<AiEndpoint> {
            Vec::new()
        }
        fn known_down(&self, endpoint: &AiEndpoint) -> bool {
            self.0.lock().unwrap().contains(&endpoint.url)
        }
        async fn usable(&self, _: Stage, configured: Vec<AiEndpoint>) -> Vec<AiEndpoint> {
            configured
        }
        async fn without_endpoint(&self, _: Stage, _: Vec<Task>) {}
        async fn run(&self, _: Stage, _: Arc<GroupTurn>, _: Vec<Task>) {}
    }

    fn endpoint(service: &str, url: &str, group: &str) -> AiEndpoint {
        AiEndpoint::new(service, url, group)
    }

    fn dev_table() -> Vec<AiEndpoint> {
        vec![
            endpoint("ollama", "http://127.0.0.1:11434", "gpu1"),
            endpoint("whisper", "http://127.0.0.1:8604", "gpu1"),
            endpoint("yomitoku", "http://127.0.0.1:8601", "gpu1"),
            endpoint("face", "http://127.0.0.1:8602", "gpu1"),
            endpoint("clip", "http://127.0.0.1:8603", "gpu1"),
            endpoint("ollama", "http://10.0.0.9:11434", "H100"),
        ]
    }

    #[test]
    fn a_group_that_only_serves_llm_rows_is_uncontended() {
        let all = dev_table();
        assert_eq!(group_contention(&all, "gpu1", "ollama"), 4);
        assert_eq!(group_contention(&all, "H100", "ollama"), 0);
    }

    #[test]
    fn captions_prefer_the_box_that_has_nothing_else_to_do() {
        let all = dev_table();
        let candidates = vec![
            endpoint("ollama", "http://127.0.0.1:11434", "gpu1"),
            endpoint("ollama", "http://10.0.0.9:11434", "H100"),
        ];
        let ranked = rank_by_group_contention(candidates, &all);
        assert_eq!(ranked[0].group, "H100");
        assert_eq!(ranked[1].group, "gpu1");
    }

    /// One machine: nothing to prefer, so the table order must survive
    /// untouched (the ranking may not reshuffle a single-group deployment).
    #[test]
    fn a_single_group_keeps_table_order() {
        let all = vec![
            endpoint("ollama", "http://127.0.0.1:11434", "gpu1"),
            endpoint("yomitoku", "http://127.0.0.1:8601", "gpu1"),
        ];
        let candidates = vec![
            endpoint("ollama", "http://127.0.0.1:11434", "gpu1"),
            endpoint("ollama", "http://127.0.0.1:11435", "gpu1"),
        ];
        let ranked = rank_by_group_contention(candidates, &all);
        assert_eq!(ranked[0].url, "http://127.0.0.1:11434");
        assert_eq!(ranked[1].url, "http://127.0.0.1:11435");
    }

    /// Equally contended groups keep table order too, so the admin's
    /// ordering stays the tie-breaker it has always been.
    #[test]
    fn equal_contention_keeps_table_order() {
        let all = vec![
            endpoint("ollama", "http://a:11434", "a"),
            endpoint("clip", "http://a:8603", "a"),
            endpoint("ollama", "http://b:11434", "b"),
            endpoint("clip", "http://b:8603", "b"),
        ];
        let candidates = vec![
            endpoint("ollama", "http://b:11434", "b"),
            endpoint("ollama", "http://a:11434", "a"),
        ];
        let ranked = rank_by_group_contention(candidates, &all);
        assert_eq!(ranked[0].group, "b");
        assert_eq!(ranked[1].group, "a");
    }

    /// The whole point of the pre-check: a stage whose only free group is a
    /// box we already know is down must not claim a batch just to hand it
    /// back on every rescan.
    #[test]
    fn a_stage_whose_free_group_is_down_has_nowhere_to_run() {
        let ai = KnownDown::none();
        let local = endpoint("ollama", "http://127.0.0.1:11434", "gpu1");
        let remote = endpoint("ollama", "http://10.0.0.9:11434", "H100");
        let configured = vec![local.clone(), remote.clone()];

        let nothing_busy: HashSet<String> = HashSet::new();
        assert!(has_startable_endpoint(&ai, &configured, &nothing_busy));

        let gpu1_busy: HashSet<String> = ["gpu1".to_string()].into_iter().collect();
        assert!(
            has_startable_endpoint(&ai, &configured, &gpu1_busy),
            "H100 is free and up, so the stage can still start"
        );

        ai.set(&remote, false);
        assert!(
            !has_startable_endpoint(&ai, &configured, &gpu1_busy),
            "gpu1 busy and H100 down leaves nowhere to run"
        );
        assert!(
            has_startable_endpoint(&ai, &configured, &nothing_busy),
            "gpu1 is still up, so the stage runs there"
        );
    }

    /// Two groups for captions: each batch takes half, so the second group
    /// has work of its own instead of watching the first take everything.
    #[test]
    fn each_group_that_can_serve_a_stage_gets_its_share_of_a_batch() {
        let ai = KnownDown::none();
        let local = endpoint("ollama", "http://share-local:11434", "share-gpu1");
        let second_row = endpoint("ollama", "http://share-local:11435", "share-gpu1");
        let remote = endpoint("ollama", "http://share-remote:11434", "share-P40");
        assert_eq!(claim_share(&ai, std::slice::from_ref(&local), 128), 128);
        assert_eq!(
            claim_share(&ai, &[local.clone(), second_row.clone()], 128),
            128,
            "two rows on one box are still one group"
        );
        assert_eq!(claim_share(&ai, &[local.clone(), second_row.clone(), remote.clone()], 128), 64);
        assert_eq!(claim_share(&ai, &[local.clone(), remote.clone()], 5), 3);
        assert_eq!(claim_share(&ai, &[], 128), 128);

        ai.set(&remote, false);
        assert_eq!(
            claim_share(&ai, &[local, remote], 128),
            128,
            "a group known to be down leaves the whole batch to the other"
        );
    }

    /// Stands in for the live queues: each stage has the groups it can run
    /// on (best first) and a number of batches of work left.
    struct FakeStages {
        groups: std::collections::HashMap<Stage, Vec<&'static str>>,
        work: std::collections::HashMap<Stage, usize>,
    }

    impl FakeStages {
        fn new(stages: &[(Stage, &[&'static str], usize)]) -> Self {
            Self {
                groups: stages.iter().map(|(queue, groups, _)| (*queue, groups.to_vec())).collect(),
                work: stages.iter().map(|(queue, _, work)| (*queue, *work)).collect(),
            }
        }
    }

    impl StageStarter for FakeStages {
        async fn start(
            &mut self,
            stage: Stage,
            in_flight: &[(Stage, String)],
        ) -> StageOutcome {
            let Some(left) = self.work.get_mut(&stage).filter(|left| **left > 0) else {
                return StageOutcome::Idle;
            };
            let busy: HashSet<&str> = in_flight.iter().map(|(_, group)| group.as_str()).collect();
            match self.groups[&stage].iter().find(|group| !busy.contains(**group)) {
                Some(group) => {
                    *left -= 1;
                    StageOutcome::Started(group.to_string())
                }
                None => StageOutcome::Idle,
            }
        }
    }

    const QUEUES: [Stage; 3] = Stage::RAG;
    use Stage::{Caption, Ocr, Transcription};

    fn held(in_flight: &[(Stage, String)]) -> Vec<(Stage, &str)> {
        in_flight.iter().map(|(stage, group)| (*stage, group.as_str())).collect()
    }

    /// Captions could take both boxes, but OCR can only run on gpu1: OCR
    /// gets gpu1 and captions stay on the box that serves nothing else.
    #[tokio::test]
    async fn every_stage_gets_a_group_before_any_stage_takes_a_second() {
        let mut stages = FakeStages::new(&[
            (Caption, &["P40", "gpu1"], 2),
            (Ocr, &["gpu1"], 1),
            (Transcription, &["gpu1"], 0),
        ]);
        let mut in_flight = Vec::new();
        assert!(dispatch_stages(&QUEUES, &mut in_flight, &mut stages).await);
        assert_eq!(held(&in_flight), vec![(Caption, "P40"), (Ocr, "gpu1")]);
    }

    /// With nothing else waiting, the second box goes to captions too: this
    /// is the overlap stage 10 looked for on dev.
    #[tokio::test]
    async fn a_group_no_other_stage_wants_goes_to_a_stage_already_running() {
        let mut stages = FakeStages::new(&[
            (Caption, &["P40", "gpu1"], 2),
            (Ocr, &["gpu1"], 0),
            (Transcription, &["gpu1"], 0),
        ]);
        let mut in_flight = Vec::new();
        assert!(dispatch_stages(&QUEUES, &mut in_flight, &mut stages).await);
        assert_eq!(held(&in_flight), vec![(Caption, "P40"), (Caption, "gpu1")]);
    }

    /// A later pass, captions already running on P40: gpu1 frees up and
    /// both OCR and captions want it. OCR has nothing running, so it wins.
    #[tokio::test]
    async fn a_stage_already_running_waits_behind_one_that_is_not() {
        let mut stages = FakeStages::new(&[
            (Caption, &["P40", "gpu1"], 5),
            (Ocr, &["gpu1"], 1),
            (Transcription, &["gpu1"], 0),
        ]);
        let mut in_flight = vec![(Caption, "P40".to_string())];
        assert!(dispatch_stages(&QUEUES, &mut in_flight, &mut stages).await);
        assert_eq!(held(&in_flight), vec![(Caption, "P40"), (Ocr, "gpu1")]);
    }

    #[tokio::test]
    async fn nothing_to_start_is_not_progress() {
        let mut stages = FakeStages::new(&[
            (Caption, &["P40", "gpu1"], 0),
            (Ocr, &["gpu1"], 0),
            (Transcription, &["gpu1"], 3),
        ]);
        // whisper has work, but gpu1 is busy with a batch of ours.
        let mut in_flight = vec![(Ocr, "gpu1".to_string())];
        assert!(!dispatch_stages(&QUEUES, &mut in_flight, &mut stages).await);
        assert_eq!(held(&in_flight), vec![(Ocr, "gpu1")]);
    }

    /// A stage that deals with its tasks on the spot (handed back, no row
    /// checked) is progress, but it must not keep the fill pass going round.
    #[tokio::test]
    async fn a_stage_that_only_hands_work_back_does_not_spin_the_fill_pass() {
        struct AlwaysHandled(usize);
        impl StageStarter for AlwaysHandled {
            async fn start(
                &mut self,
                _: Stage,
                _: &[(Stage, String)],
            ) -> StageOutcome {
                self.0 += 1;
                StageOutcome::Handled
            }
        }
        let mut stages = AlwaysHandled(0);
        let mut in_flight = Vec::new();
        assert!(dispatch_stages(&QUEUES, &mut in_flight, &mut stages).await);
        assert!(in_flight.is_empty());
        assert_eq!(stages.0, 6, "one first-refusal round and one fill round");
    }

    /// The groups a stage asks the slot of: in rank order, once each, and
    /// none this worker already runs a batch on.
    #[test]
    fn the_free_candidate_groups_skip_our_own_and_repeat_none() {
        let ranked = vec![
            endpoint("ollama", "http://10.0.0.9:11434", "H100"),
            endpoint("ollama", "http://10.0.0.9:11435", "H100"),
            endpoint("ollama", "http://127.0.0.1:11434", "gpu1"),
            endpoint("ollama", "http://10.0.0.7:11434", "P40"),
        ];
        let busy: HashSet<String> = ["gpu1".to_string()].into();
        assert_eq!(free_candidate_groups(&ranked, &busy), ["H100", "P40"]);
        assert!(free_candidate_groups(&ranked[2..3], &busy).is_empty());
    }

    /// A batch on a hosted API holds no device of ours: it does not step
    /// aside for a chat.
    #[test]
    fn a_hosted_api_is_not_a_local_device() {
        let turn = |endpoint: AiEndpoint| GroupTurn::new(Arc::new(crate::common::arbiter::gpu::GpuGroups::default()), endpoint, "w");
        assert!(turn(endpoint("ollama", "http://127.0.0.1:11434", "gpu1")).is_local());
        assert!(!turn(endpoint("openai", "https://api.example.com/v1", "cloud")).is_local());
    }

    /// A batch's use of its model, as the arbiter's table shows it.
    fn users_of(groups: &crate::common::arbiter::gpu::GpuGroups, group: &str, service: &str, model: &str) -> Option<usize> {
        let snapshot = groups.snapshot();
        let group = snapshot.iter().find(|candidate| candidate.group == group)?;
        group.models.iter().find(|row| row.service == service && row.model == model).map(|row| row.users)
    }

    fn vision_row(group: &str) -> AiEndpoint {
        AiEndpoint { model: Some("vision".to_string()), ..endpoint("ollama", "http://127.0.0.1:11434", group) }
    }

    /// A chat call waits for the room while the batch holds its model: the
    /// batch hears it when it renews at an item boundary, gives the model
    /// back, takes it again behind the call, and the call ran meanwhile.
    #[tokio::test]
    async fn a_batch_gives_its_model_to_a_call_that_waits_and_takes_it_back() {
        use crate::common::arbiter::gpu::{GpuGroups, LeaseClass};
        use crate::common::arbiter::models::ModelKey;
        let group = "batch-yield-test";
        let groups = Arc::new(GpuGroups::default());
        let turn = GroupTurn::new(groups.clone(), vision_row(group), "worker");
        turn.take_model().await;
        assert_eq!(users_of(&groups, group, "ollama", "vision"), Some(1), "the batch holds its model");

        let chat_key = ModelKey::new(group, "ollama", "chat");
        let chat = groups.use_model(&chat_key, LeaseClass::Interactive, Duration::from_secs(30));
        tokio::pin!(chat);
        assert!(tokio::time::timeout(Duration::from_millis(100), &mut chat).await.is_err(), "the call waits for the batch's model");

        let during_the_call = async {
            let call = chat.as_mut().await.expect("the call is granted once the batch has given its model back");
            let seen = (users_of(&groups, group, "ollama", "chat"), users_of(&groups, group, "ollama", "vision"));
            drop(call);
            seen
        };
        let (_, (chat_users, vision_users)) = tokio::join!(turn.yield_to_chat(), during_the_call);
        assert_eq!((chat_users, vision_users), (Some(1), None), "the batch's model was not under the call");
        assert_eq!(users_of(&groups, group, "ollama", "vision"), Some(1), "the batch has its model again behind the call");
        assert_eq!(users_of(&groups, group, "ollama", "chat"), None, "the call's model went for it");
    }

    /// A chat claim on the group makes the batch give its model back and wait
    /// for the claim to end; nothing to do without one.
    #[tokio::test]
    async fn a_batch_gives_its_model_back_for_the_length_of_a_claim() {
        use crate::common::arbiter::gpu::GpuGroups;
        let group = "batch-claim-test";
        let groups = Arc::new(GpuGroups::default());
        let turn = GroupTurn::new(groups.clone(), vision_row(group), "worker");
        turn.take_model().await;
        turn.yield_to_chat().await;
        assert_eq!(users_of(&groups, group, "ollama", "vision"), Some(1), "nobody asks: the batch goes on");

        assert!(groups.claim_interactive(group, "chat", Duration::from_secs(30)));
        let during_the_claim = async {
            tokio::time::sleep(Duration::from_millis(150)).await;
            let held = users_of(&groups, group, "ollama", "vision");
            groups.end_interactive(group, "chat", Duration::ZERO);
            held
        };
        let (_, held) = tokio::join!(turn.yield_to_chat(), during_the_claim);
        assert_eq!(held, Some(0), "the model is given back while the claim lasts");
        assert_eq!(users_of(&groups, group, "ollama", "vision"), Some(1), "and taken again when it ends");
    }

    /// A use that lapsed (the arbiter restarted) is asked for again at the
    /// next item boundary.
    #[tokio::test]
    async fn a_batch_whose_use_lapsed_asks_again() {
        use crate::common::arbiter::gpu::GpuGroups;
        let group = "batch-lapse-test";
        let groups = Arc::new(GpuGroups::default());
        let turn = GroupTurn::new(groups.clone(), vision_row(group), "worker");
        turn.take_model().await;
        groups.release_holder("worker");
        assert_eq!(users_of(&groups, group, "ollama", "vision"), Some(0));
        turn.yield_to_chat().await;
        assert_eq!(users_of(&groups, group, "ollama", "vision"), Some(1));
    }

    /// A batch on a hosted API takes no use.
    #[tokio::test]
    async fn a_batch_on_a_hosted_api_takes_no_model() {
        use crate::common::arbiter::gpu::GpuGroups;
        let groups = Arc::new(GpuGroups::default());
        let turn = GroupTurn::new(groups.clone(), AiEndpoint { model: Some("gpt".to_string()), ..endpoint("openai", "https://api.example.com/v1", "cloud-batch") }, "worker");
        turn.take_model().await;
        turn.yield_to_chat().await;
        assert!(groups.snapshot().iter().all(|group| group.models.is_empty()));
    }
}
