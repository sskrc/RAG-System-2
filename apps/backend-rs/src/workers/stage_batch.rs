//! Stage-major batches under AI-Router's windows, for both index workers
//! (ai-router-2026-11-01.md section 4, step C2; before it, the batches held a
//! GPU group of the backend's arbiter).
//!
//! The list of work is the worker's own (the task queue); AI-Router is told how
//! much there is and for which model, and says when a batch may be sent
//! (a window: the model loaded, for as long as nobody more urgent needs the
//! room). The procedure is one: look for work, ask for a window for the
//! stage's model, claim a batch, work through it one item at a time under the
//! window (`X-AI-Window`) with the leases and the window kept alive, stop at
//! the item in hand when the router asks the window back (`yield`), and give
//! the window back. What the router decides is the order of the models and who
//! may take the room; what a stage does with its items is the worker's
//! ([`StageProcessor`]).
//!
//! A batch sends one request at a time, which is within any window's number
//! of calls at once; the window's `max_in_flight` is for a worker that would
//! send more.

use crate::services::index_router::{self, HeldWindow};
use crate::services::task_queue::protocol::{ClaimRequest, Depth, QueueClient, QueueResult, WaitRequest};
use crate::stores::task_kind::{Stage, StageFailure, Task, TaskKind};
use ai_router_client::windows::{Demand, WindowWork};
use ai_router_client::{CallOptions, RouterClient};
use std::sync::Arc;
use std::time::Duration;

/// How often a claimed batch's leases are renewed.
pub const LEASE_RENEWAL: Duration = Duration::from_secs(120);

/// How long tasks wait in the queue when no row of their stage answers.
pub const UNREACHABLE_RELEASE_DELAY_SECONDS: u64 = 60;

/// What a stage is run on.
pub enum StageWork {
    /// A window for this row or model.
    Window(WindowWork),
    /// The token has no row for the stage: its tasks are dealt with
    /// ([`StageProcessor::without_endpoint`]): run without a model, or failed.
    NoRow,
    /// There are rows, and none answers now: the work waits in the queue.
    Down,
}

/// What a worker's stages do with their items.
#[async_trait::async_trait]
pub trait StageProcessor: Send + Sync + 'static {
    /// The worker's name, for the logs.
    fn name(&self) -> &'static str;
    /// The router as the settings now say (`None`: none is set).
    fn router(&self) -> Option<RouterClient>;
    /// What a window is asked for to run `stage`, from what the router last
    /// said the token has.
    fn work(&self, stage: Stage) -> StageWork;
    /// The tasks of a stage with no row at all: run without a model, or
    /// failed (a token with no row for the service has no such service).
    async fn without_endpoint(&self, stage: Stage, batch: Vec<Task>);
    /// One batch, under the window `turn` holds. Between items it asks
    /// [`WindowTurn::must_stop`] and, when the router wants the window back,
    /// gives the items it has not begun back to the queue
    /// ([`release_unfinished`]) and returns.
    async fn run(&self, stage: Stage, turn: Arc<WindowTurn>, batch: Vec<Task>);
}

/// A batch's window: what it sends goes under it.
pub struct WindowTurn {
    window: HeldWindow,
    pub stage: Stage,
}

impl std::fmt::Debug for WindowTurn {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WindowTurn").field("stage", &self.stage).field("row", &self.window.row()).finish()
    }
}

impl WindowTurn {
    pub fn new(window: HeldWindow, stage: Stage) -> Self {
        Self { window, stage }
    }

    /// The row the window holds: what a call under it names.
    pub fn row(&self) -> &str {
        self.window.row()
    }

    #[cfg(test)]
    pub fn window_id(&self) -> &str {
        self.window.id()
    }

    /// A call under the window (`batch`, `X-AI-Window`).
    pub fn options(&self) -> CallOptions {
        self.window.options()
    }

    /// Whether the router asked the window back (a chat, or a job a person
    /// waits for, needs the room; or the window has been held as long as it
    /// may be), or it lapsed: finish the item in hand and begin no other.
    pub fn must_stop(&self) -> bool {
        self.window.must_stop()
    }

    fn set_demand(&self, depth: Depth) {
        self.window.set_demand(demand_of(depth));
    }
}

fn demand_of(depth: Depth) -> Demand {
    Demand { pending: depth.pending, oldest_age_seconds: depth.oldest_age_seconds }
}

/// Give claimed tasks that were not begun back to the queue at once, without
/// counting an attempt: the window was asked back, and they go first when the
/// next one is given.
pub async fn release_unfinished(queue: &dyn QueueClient, tasks: &[Task], reason: &str) {
    if tasks.is_empty() {
        return;
    }
    let ids: Vec<String> = tasks.iter().map(|task| task.id.clone()).collect();
    if let Err(error) = queue.release(&ids, 0).await {
        tracing::error!(%error, "could not give the tasks back");
    }
    tracing::info!(released = ids.len(), reason, "the batch stops: its unbegun tasks go back to the queue");
}

/// Keeps a claimed batch's leases alive while it is worked through; stops when
/// dropped.
pub struct LeaseKeeper(tokio::task::JoinHandle<()>);

impl LeaseKeeper {
    pub fn start(queue: Arc<dyn QueueClient>, tasks: &[Task], holder: &str, lease_seconds: u64) -> Self {
        let ids: Vec<String> = tasks.iter().map(|task| task.id.clone()).collect();
        let holder = holder.to_string();
        Self(tokio::spawn(async move {
            loop {
                tokio::time::sleep(LEASE_RENEWAL).await;
                let _ = queue.heartbeat(&ids, &holder, lease_seconds).await;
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
pub async fn claim_now(queue: &dyn QueueClient, queue_name: &str, holder: &str, lease_seconds: u64, limit: usize) -> QueueResult<Vec<Task>> {
    let request = ClaimRequest { queues: vec![queue_name.to_string()], worker_id: holder.to_string(), lease_seconds, limit, wait_seconds: 0 };
    queue.claim(&request).await
}

/// What one attempt to start a stage did.
pub enum StageOutcome {
    /// A batch is now running under a window.
    Started,
    /// Tasks were claimed and dealt with here (no row, nothing answers).
    Handled,
    /// Nothing to do: an empty queue, or a router that is away.
    Idle,
    /// Work, and the router has no window for it yet: ask again soon.
    Blocked,
}

/// What a pass of [`StageRunner::dispatch`] did.
pub struct Dispatch {
    pub progressed: bool,
    /// A stage has work and no window yet: the loop asks again in
    /// [`BLOCKED_RETRY`], and does not wait the long idle wait.
    pub blocked: bool,
}

/// How soon a stage that was not given a window asks again. The router keeps
/// the demand for a minute, so asking is how the stage keeps its place.
pub const BLOCKED_RETRY: Duration = Duration::from_secs(3);

/// A worker's batches in flight, and how it starts new ones.
pub struct StageRunner {
    queue: Arc<dyn QueueClient>,
    holder: String,
    lease_seconds: u64,
    running: tokio::task::JoinSet<Stage>,
    in_flight: Vec<Stage>,
    /// How often a window is renewed.
    renew_every: Duration,
}

impl StageRunner {
    pub fn new(queue: Arc<dyn QueueClient>, holder: &str, lease_seconds: u64) -> Self {
        Self { queue, holder: holder.to_string(), lease_seconds, running: tokio::task::JoinSet::new(), in_flight: Vec::new(), renew_every: index_router::RENEW_EVERY }
    }

    #[cfg(test)]
    fn renewing_every(mut self, every: Duration) -> Self {
        self.renew_every = every;
        self
    }

    /// Ask for a window for each of `stages` that has work and none running,
    /// and start what is given one.
    pub async fn dispatch(&mut self, processor: Arc<dyn StageProcessor>, stages: &[Stage], batch_limit: usize) -> Dispatch {
        let mut dispatch = Dispatch { progressed: false, blocked: false };
        for &stage in stages {
            if self.in_flight.contains(&stage) {
                continue;
            }
            match self.start(&processor, stage, batch_limit).await {
                StageOutcome::Started => {
                    self.in_flight.push(stage);
                    dispatch.progressed = true;
                }
                StageOutcome::Handled => dispatch.progressed = true,
                StageOutcome::Idle => {}
                StageOutcome::Blocked => dispatch.blocked = true,
            }
        }
        dispatch
    }

    /// Whether a batch of ours is running.
    pub fn busy(&self) -> bool {
        !self.in_flight.is_empty()
    }

    /// Wait for a batch to end, but no longer than `wait`: the loop goes
    /// round to drain the cheap queues and start another stage. `join_next` is
    /// cancel safe, so a timeout loses nothing.
    pub async fn wait_for_a_batch(&mut self, wait: Duration) {
        match tokio::time::timeout(wait, self.running.join_next()).await {
            Err(_) => {}
            Ok(Some(Ok(stage))) => self.in_flight.retain(|held| *held != stage),
            Ok(Some(Err(error))) => {
                tracing::error!(%error, holder = self.holder, "a stage batch ended abnormally");
                if self.running.is_empty() {
                    self.in_flight.clear();
                }
            }
            Ok(None) => self.in_flight.clear(),
        }
    }

    /// Ask for the window of `stage`, claim its batch and start it, if there
    /// is work and a window. Nothing is claimed before the window is ours, so
    /// nothing has to be handed back.
    async fn start(&mut self, processor: &Arc<dyn StageProcessor>, stage: Stage, batch_limit: usize) -> StageOutcome {
        let name = processor.name();
        let queue_name = TaskKind::Stage(stage).queue();
        match self.queue.wait(&WaitRequest::has_work_now(&[queue_name])).await {
            Ok(true) => {}
            Ok(false) => return StageOutcome::Idle,
            Err(error) => {
                tracing::error!(worker = name, queue = %queue_name, %error, "could not look at a queue");
                return StageOutcome::Idle;
            }
        }
        let limit = batch_limit.max(1);
        let work = match processor.work(stage) {
            StageWork::Window(work) => work,
            StageWork::NoRow => {
                let batch = self.claim(name, queue_name, limit).await;
                processor.without_endpoint(stage, batch).await;
                return StageOutcome::Handled;
            }
            StageWork::Down => return self.wait_for_the_service(name, stage, queue_name, limit, "no row of it answers").await,
        };
        let Some(router) = processor.router() else {
            return self.wait_for_the_service(name, stage, queue_name, limit, "no AI-Router is set").await;
        };
        let depth = self.queue.depth(queue_name).await.unwrap_or_default();
        let window = match HeldWindow::open(&router, &work, demand_of(depth), Duration::ZERO, self.renew_every).await {
            Ok(Some(window)) => window,
            Ok(None) => return StageOutcome::Blocked,
            Err(error) if error.is_temporary() => {
                tracing::debug!(worker = name, %stage, %error, "no window: AI-Router is away or busy");
                return StageOutcome::Idle;
            }
            // The router will not give this stage a window (the token may not
            // use the row, the row is not one): the work waits as it does for
            // a service that is down, and the operator sees why.
            Err(error) => {
                tracing::warn!(worker = name, %stage, %error, "AI-Router gave no window for the stage");
                return self.wait_for_the_service(name, stage, queue_name, limit, "AI-Router gave no window").await;
            }
        };
        let batch = self.claim(name, queue_name, limit).await;
        if batch.is_empty() {
            window.close().await;
            return StageOutcome::Idle;
        }
        tracing::info!(worker = name, %stage, claimed = batch.len(), row = window.row(), window = window.id(), max_in_flight = window.max_in_flight(), "running a batch");
        let turn = Arc::new(WindowTurn::new(window, stage));
        self.running.spawn(run_stage(processor.clone(), self.queue.clone(), turn, batch, limit, self.holder.clone(), self.lease_seconds));
        StageOutcome::Started
    }

    /// The whole share goes back with the delay, so it does not come
    /// straight back round on the next pass, and no attempt is spent: the
    /// work waits for the service.
    async fn wait_for_the_service(&self, name: &str, stage: Stage, queue_name: &str, limit: usize, why: &str) -> StageOutcome {
        let batch = self.claim(name, queue_name, limit).await;
        let ids: Vec<String> = batch.iter().map(|task| task.id.clone()).collect();
        if let Err(error) = self.queue.release(&ids, UNREACHABLE_RELEASE_DELAY_SECONDS).await {
            tracing::error!(worker = name, %error, "could not release a batch");
        }
        tracing::warn!(worker = name, %stage, released = ids.len(), why, "the batch waits in the queue");
        StageOutcome::Handled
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
}

/// Run batches of one stage under the window its turn holds, one after the
/// other while there is work and the window is ours, then give the window
/// back. Returns the stage so the runner can mark it free again; a panicking
/// batch is caught here rather than left to abort the task, which would leave
/// the stage marked running.
async fn run_stage(
    processor: Arc<dyn StageProcessor>,
    queue: Arc<dyn QueueClient>,
    turn: Arc<WindowTurn>,
    mut batch: Vec<Task>,
    limit: usize,
    holder: String,
    lease_seconds: u64,
) -> Stage {
    use futures::FutureExt;
    let stage = turn.stage;
    let queue_name = TaskKind::Stage(stage).queue();
    loop {
        let leases = LeaseKeeper::start(queue.clone(), &batch, &holder, lease_seconds);
        crate::common::mem::trim_heap_throttled();
        let processed = std::panic::AssertUnwindSafe(processor.run(stage, turn.clone(), batch)).catch_unwind().await;
        drop(leases);
        crate::common::mem::trim_heap_throttled();
        if processed.is_err() {
            tracing::error!(worker = processor.name(), %stage, "a batch panicked; its tasks return to the queue when the lease expires");
            break;
        }
        if turn.must_stop() {
            break;
        }
        let depth = queue.depth(queue_name).await.unwrap_or_default();
        turn.set_demand(depth);
        if depth.pending == 0 {
            break;
        }
        batch = match claim_now(queue.as_ref(), queue_name, &holder, lease_seconds, limit).await {
            Ok(batch) if !batch.is_empty() => batch,
            _ => break,
        };
    }
    if let Ok(turn) = Arc::try_unwrap(turn) {
        turn.window.close().await;
    }
    stage
}

/// Fail a batch for good: `reason`, with no retry.
pub async fn fail_batch(queue: &dyn QueueClient, batch: &[Task], reason: &str) {
    for task in batch {
        if let Err(error) = queue.fail(&task.id, &StageFailure::processing(reason), false).await {
            // The task comes back when its lease runs out (github-issues-2-13-2026-11-24.md A12).
            tracing::warn!(task_id = %task.id, %error, "stage batch: the queue did not take a task's failure");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::fake_router::FakeRouter;
    use crate::services::task_queue::protocol::Ack;
    use crate::services::task_queue::{NoOutcomes, TaskQueue};
    use crate::stores::task_queue_store::TaskQueueStore;
    use parking_lot::Mutex;

    const OCR: Stage = Stage::Ocr;

    fn queue_with(tasks: usize) -> Arc<TaskQueue> {
        let store = Arc::new(TaskQueueStore::new_in_memory().unwrap());
        for index in 0..tasks {
            store.enqueue(&Task::new(TaskKind::Stage(OCR), format!("t{index}"), &serde_json::json!({}))).unwrap();
        }
        Arc::new(TaskQueue::new(store, Arc::new(NoOutcomes)))
    }

    #[derive(Clone, Copy)]
    enum Work {
        Window,
        NoRow,
        Down,
    }

    /// A stage that finishes its items one by one under the window it is
    /// given, and after `yield_after` of them waits for the router to ask the
    /// window back.
    struct Probe {
        fake: FakeRouter,
        queue: Arc<TaskQueue>,
        work: Work,
        yield_after: Option<usize>,
        ran: Mutex<Vec<String>>,
        windows_seen: Mutex<Vec<String>>,
        without_row: Mutex<Vec<String>>,
    }

    impl Probe {
        async fn new(tasks: usize, work: Work) -> Arc<Self> {
            Arc::new(Self {
                fake: FakeRouter::start().await,
                queue: queue_with(tasks),
                work,
                yield_after: None,
                ran: Mutex::default(),
                windows_seen: Mutex::default(),
                without_row: Mutex::default(),
            })
        }

        fn yielding_after(self: Arc<Self>, items: usize) -> Arc<Self> {
            let mut probe = Arc::try_unwrap(self).ok().expect("no one else has it yet");
            probe.yield_after = Some(items);
            Arc::new(probe)
        }

        fn runner(&self) -> StageRunner {
            StageRunner::new(self.queue.clone(), "probe", 60).renewing_every(Duration::from_millis(20))
        }
    }

    #[async_trait::async_trait]
    impl StageProcessor for Probe {
        fn name(&self) -> &'static str {
            "probe"
        }
        fn router(&self) -> Option<RouterClient> {
            Some(self.fake.client())
        }
        fn work(&self, _: Stage) -> StageWork {
            match self.work {
                Work::Window => StageWork::Window(WindowWork::Row("ocr-row".to_string())),
                Work::NoRow => StageWork::NoRow,
                Work::Down => StageWork::Down,
            }
        }
        async fn without_endpoint(&self, _: Stage, batch: Vec<Task>) {
            self.without_row.lock().extend(batch.iter().map(|task| task.id.clone()));
        }
        async fn run(&self, _: Stage, turn: Arc<WindowTurn>, batch: Vec<Task>) {
            self.windows_seen.lock().push(turn.window_id().to_string());
            for (index, task) in batch.iter().enumerate() {
                if turn.must_stop() {
                    release_unfinished(self.queue.as_ref(), &batch[index..], "test").await;
                    return;
                }
                self.ran.lock().push(task.id.clone());
                self.queue.complete(&task.id, Ack::OK).await.unwrap();
                if self.yield_after == Some(index + 1) {
                    self.fake.script.lock().yield_windows = true;
                    while !turn.must_stop() {
                        tokio::time::sleep(Duration::from_millis(10)).await;
                    }
                }
            }
        }
    }

    async fn finish(runner: &mut StageRunner) {
        while runner.busy() {
            runner.wait_for_a_batch(Duration::from_secs(5)).await;
        }
    }

    /// The batch is claimed after the window is given, works under it, and
    /// the window goes back when the queue is empty: the router is told how
    /// much waits, and what is sent is under the window it gave.
    #[tokio::test]
    async fn a_batch_runs_under_the_window_the_router_gave_and_gives_it_back() {
        let probe = Probe::new(3, Work::Window).await;
        let mut runner = probe.runner();
        let dispatched = runner.dispatch(probe.clone(), &[OCR], 2).await;
        assert!(dispatched.progressed && !dispatched.blocked);
        finish(&mut runner).await;
        assert_eq!(probe.ran.lock().len(), 3, "the queue was worked through, two at a claim");
        let script = probe.fake.script.lock();
        assert_eq!(script.opened.len(), 1, "one window for the stage: the batches after the first go under it");
        assert_eq!(probe.windows_seen.lock().len(), 2, "two claims (a limit of 2), the same window");
        assert!(probe.windows_seen.lock().iter().all(|id| *id == script.opened[0]));
        assert_eq!(script.closed, script.opened, "and it was given back");
    }

    /// The router asks the window back (a chat needs the room): the item in
    /// hand is finished, what was not begun goes back to the queue at once,
    /// and the window is given back.
    #[tokio::test]
    async fn a_window_asked_back_stops_the_batch_at_the_item_and_returns_the_rest() {
        let probe = Probe::new(4, Work::Window).await.yielding_after(1);
        let mut runner = probe.runner();
        runner.dispatch(probe.clone(), &[OCR], 4).await;
        finish(&mut runner).await;
        assert_eq!(*probe.ran.lock(), ["t0"], "the item in hand was finished, no other begun");
        let depth = probe.queue.depth(TaskKind::Stage(OCR).queue()).await.unwrap();
        assert_eq!(depth.pending, 3, "the rest is due again at once, no attempt spent");
        let script = probe.fake.script.lock();
        assert_eq!(script.closed, script.opened);
    }

    /// No window free: nothing is claimed, so nothing is held, and the stage
    /// asks again soon.
    #[tokio::test]
    async fn a_stage_with_no_window_claims_nothing_and_asks_again() {
        let probe = Probe::new(2, Work::Window).await;
        probe.fake.script.lock().grant_windows = false;
        let mut runner = probe.runner();
        let dispatched = runner.dispatch(probe.clone(), &[OCR], 8).await;
        assert!(!dispatched.progressed && dispatched.blocked);
        assert!(!runner.busy());
        assert_eq!(probe.queue.depth(TaskKind::Stage(OCR).queue()).await.unwrap().pending, 2);
        assert!(probe.ran.lock().is_empty());
        // The window comes free: the same stage is started.
        probe.fake.script.lock().grant_windows = true;
        assert!(runner.dispatch(probe.clone(), &[OCR], 8).await.progressed);
        finish(&mut runner).await;
        assert_eq!(probe.ran.lock().len(), 2);
    }

    /// A router that is away is no window and no failure: the work waits.
    #[tokio::test]
    async fn a_router_that_is_away_leaves_the_work_in_the_queue() {
        let probe = Probe::new(2, Work::Window).await;
        probe.fake.script.lock().capabilities = serde_json::json!({});
        struct Away(Arc<Probe>);
        #[async_trait::async_trait]
        impl StageProcessor for Away {
            fn name(&self) -> &'static str {
                "away"
            }
            fn router(&self) -> Option<RouterClient> {
                ai_router_client::RouterClient::of(&crate::common::http::Clients::new(None).unwrap().ai, "http://127.0.0.1:9", "air_x")
            }
            fn work(&self, stage: Stage) -> StageWork {
                self.0.work(stage)
            }
            async fn without_endpoint(&self, _: Stage, _: Vec<Task>) {}
            async fn run(&self, _: Stage, _: Arc<WindowTurn>, _: Vec<Task>) {
                panic!("no window was given");
            }
        }
        let mut runner = probe.runner();
        let dispatched = runner.dispatch(Arc::new(Away(probe.clone())), &[OCR], 8).await;
        assert!(!dispatched.progressed && !runner.busy());
        assert_eq!(probe.queue.depth(TaskKind::Stage(OCR).queue()).await.unwrap().pending, 2);
    }

    /// No row of the stage's service is dealt with by the worker; rows that
    /// are all down hold the work back (a delay, no attempt).
    #[tokio::test]
    async fn no_row_is_the_workers_and_rows_that_are_down_wait() {
        let probe = Probe::new(2, Work::NoRow).await;
        let mut runner = probe.runner();
        assert!(runner.dispatch(probe.clone(), &[OCR], 8).await.progressed);
        assert_eq!(probe.without_row.lock().len(), 2);
        assert!(probe.fake.script.lock().opened.is_empty(), "no window is asked for a stage that has no row");

        let down = Probe::new(2, Work::Down).await;
        let mut runner = down.runner();
        assert!(runner.dispatch(down.clone(), &[OCR], 8).await.progressed);
        assert_eq!(down.queue.depth(TaskKind::Stage(OCR).queue()).await.unwrap().pending, 0, "held back for a minute");
        assert!(down.without_row.lock().is_empty() && down.ran.lock().is_empty());
        assert!(!runner.dispatch(down.clone(), &[OCR], 8).await.progressed, "and not claimed again at once");
    }
}
