//! Which resource group a stage runs on, and which stages may run at once.
//!
//! A group is one physical resource (`gpu1`, `H100`, a hosted API), and a
//! group runs one batch at a time. Everything here is about choosing
//! *which* group a stage takes when it has more than one to choose from,
//! and about letting stages that landed on different groups overlap
//! (index-group-aware-scheduling-2026-09-21.md).

use super::*;
use crate::common::config::AiEndpoint;

/// How contended `group` is for a stage of `service`: the number of OTHER
/// services configured on it. `gpu1` with whisper, yomitoku, face and clip
/// beside Ollama scores 4; a box that only serves LLM rows scores 0.
///
/// Rows of the same service do not count: several model rows on one Ollama
/// are still one queue's worth of work, and they are already serialised by
/// the group slot.
pub(super) fn group_contention(endpoints: &[AiEndpoint], group: &str, service: &str) -> usize {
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
pub(super) fn rank_by_group_contention(
    candidates: Vec<AiEndpoint>,
    all_endpoints: &[AiEndpoint],
) -> Vec<AiEndpoint> {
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

/// How long a reachability answer is reused. A stage rescans every time a
/// batch anywhere finishes, and a box that is down costs a 5 s timeout per
/// probe, so without this a dead endpoint would be probed again and again
/// — and its stage would claim a batch each time only to hand it back.
const REACHABILITY_TTL: Duration = Duration::from_secs(30);

fn cache_key(endpoint: &AiEndpoint) -> String {
    format!("{}|{}", endpoint.service, endpoint.url)
}

/// `service_reachable` with that short cache (`AiServices::reachability`).
/// Only the scheduler uses it: the batches keep probing fresh before each
/// item, which is what catches a service that dies mid-batch.
async fn endpoint_reachable_cached(http: &AiServices, endpoint: &AiEndpoint) -> bool {
    let key = cache_key(endpoint);
    if let Ok(cache) = http.reachability.lock() {
        if let Some((at, reachable)) = cache.get(&key) {
            if at.elapsed() < REACHABILITY_TTL {
                return *reachable;
            }
        }
    }
    let reachable = service_reachable(http, &endpoint.service, &endpoint.url).await;
    if let Ok(mut cache) = http.reachability.lock() {
        if cache.len() > 64 {
            cache.retain(|_, (at, _)| at.elapsed() < REACHABILITY_TTL);
        }
        cache.insert(key, (Instant::now(), reachable));
    }
    reachable
}

/// Whether the cache already says this endpoint is down. Unknown counts as
/// up, so a stage is never held back by something we have not asked about.
fn known_unreachable(ai: &AiServices, endpoint: &AiEndpoint) -> bool {
    ai.reachability
        .lock()
        .ok()
        .and_then(|cache| {
            cache
                .get(&cache_key(endpoint))
                .filter(|(at, _)| at.elapsed() < REACHABILITY_TTL)
                .map(|(_, reachable)| !*reachable)
        })
        .unwrap_or(false)
}

/// Test hook: pretend a probe just came back with `reachable`.
#[cfg(test)]
pub(super) fn set_reachability_for_test(ai: &AiServices, endpoint: &AiEndpoint, reachable: bool) {
    if let Ok(mut cache) = ai.reachability.lock() {
        cache.insert(cache_key(endpoint), (Instant::now(), reachable));
    }
}

/// Whether a stage has anywhere to run right now: an endpoint whose group
/// is not already running a batch of ours and that is not known to be
/// down. Decided from the endpoint table and the cache alone, so a stage
/// that cannot start costs nothing — no claim, no probe.
pub(super) fn has_startable_endpoint(ai: &AiServices, configured: &[AiEndpoint], busy: &HashSet<String>) -> bool {
    configured
        .iter()
        .any(|endpoint| !busy.contains(&endpoint.group) && !known_unreachable(ai, endpoint))
}

/// The groups of the ranked candidates, in rank order, less the ones this
/// worker is already running a batch on.
fn free_candidate_groups(ranked: &[AiEndpoint], busy: &HashSet<String>) -> Vec<String> {
    let mut groups: Vec<String> = Vec::new();
    for endpoint in ranked {
        if !busy.contains(&endpoint.group) && !groups.contains(&endpoint.group) {
            groups.push(endpoint.group.clone());
        }
    }
    groups
}

/// Take the slot of the first ranked candidate's group that is free, in one
/// request; or, when none is, the groups to wait for. `busy` holds the
/// groups this worker is already running a batch on: the slot table grants
/// a *renewal* to a holder that already has the group, so without this
/// check a second batch of ours would be waved onto a resource that is
/// already busy.
pub(super) async fn take_slot(
    backend: &BackendClient,
    ranked: &[AiEndpoint],
    busy: &HashSet<String>,
    worker_id: &str,
    lease_seconds: u64,
) -> Result<AiEndpoint, Vec<String>> {
    let groups = free_candidate_groups(ranked, busy);
    if groups.is_empty() {
        return Err(groups);
    }
    let request = SlotRequest { groups: groups.clone(), holder: worker_id.to_string(), lease_seconds, wait_seconds: 0 };
    match backend.acquire_slot(&request).await {
        Ok(Some(granted)) => match ranked.iter().find(|endpoint| endpoint.group == granted) {
            Some(endpoint) => Ok(endpoint.clone()),
            None => Err(groups),
        },
        Ok(None) => Err(groups),
        Err(error) => {
            tracing::warn!(%error, "RAG index worker slot error");
            Err(groups)
        }
    }
}

/// The endpoints a queue is configured to run on, before any probing.
/// Captions answer from the checked model rows; the other stages from the
/// service's rows. A table with no row for the service has no such service
/// (AR-40): its tasks fail rather than go to a built-in address.
pub(super) fn configured_endpoints_for_stage(flags: &RemoteFlags, stage: Stage) -> Vec<AiEndpoint> {
    let Some(service) = stage.service() else {
        return flags
            .caption_candidates
            .iter()
            .map(|row| row.to_endpoint())
            .collect();
    };
    crate::common::config::endpoints_for_service(&flags.settings.ai_endpoints, service)
}

/// Narrow the configured endpoints to the ones this batch can actually use:
/// reachable, and for captions also able to read images. A stage that is
/// switched off needs no service, so its endpoints pass untouched — the
/// batch completes with a disabled result rather than waiting for a server
/// nobody is running.
pub(super) async fn usable_endpoints_for_stage(
    http: &AiServices,
    flags: &RemoteFlags,
    stage: Stage,
    configured: Vec<AiEndpoint>,
) -> Vec<AiEndpoint> {
    let needs_service = match stage {
        Stage::Ocr => flags.settings.yomitoku_ocr_enabled,
        Stage::Caption => flags.settings.image_ai_processing_enabled,
        Stage::Transcription => flags.settings.whisper_transcription_enabled,
        Stage::Face | Stage::Clip => true,
    };
    if !needs_service {
        return configured;
    }
    let mut reachable = Vec::new();
    for endpoint in &configured {
        if endpoint_reachable_cached(http, endpoint).await {
            reachable.push(endpoint.clone());
        }
    }
    if stage != Stage::Caption {
        return reachable;
    }
    // A checked row whose model turns out to be text-only is skipped (and
    // logged) rather than run.
    let rows: Vec<crate::common::config::LlmModel> = reachable
        .iter()
        .filter_map(|endpoint| {
            flags
                .caption_candidates
                .iter()
                .find(|row| Some(row.id.as_str()) == endpoint.id.as_deref())
                .cloned()
        })
        .collect();
    vision_capable_caption_rows(http, &rows)
        .await
        .into_iter()
        .map(|row| row.to_endpoint())
        .collect()
}

/// How many tasks one batch of a stage takes: an even share of the batch
/// size across the groups that can serve the stage. With one group that is
/// the whole batch size, as before. With two, the first batch used to take
/// every queued caption (128 by default) and the other group sat idle until
/// it finished, the better part of an hour
/// (index-group-aware-scheduling-remaining-2026-09-28.md).
///
/// A group already known to be down does not count, so the one that is up
/// is not held to half a batch. The share is not a split of what is
/// queued, which the worker cannot see: ten captions still go to one group.
pub(super) fn claim_share(ai: &AiServices, configured: &[AiEndpoint], batch_limit: usize) -> usize {
    let groups: HashSet<&str> = configured
        .iter()
        .filter(|endpoint| !known_unreachable(ai, endpoint))
        .map(|endpoint| endpoint.group.as_str())
        .collect();
    batch_limit.div_ceil(groups.len().max(1)).max(1)
}

/// Claim up to `limit` tasks from `queue_name` in one request.
async fn claim_batch(ctx: &StageContext<'_>, queue_name: &str, limit: usize) -> Vec<Task> {
    match claim_now(ctx.backend, queue_name, ctx.worker_id, ctx.lease_seconds, limit).await {
        Ok(batch) => batch,
        Err(error) => {
            tracing::error!(queue = %queue_name, %error, "RAG index worker claim error");
            Vec::new()
        }
    }
}

/// What one attempt to start a stage did.
pub(super) enum StageOutcome {
    /// A batch is now running on this group.
    Started(String),
    /// Tasks were claimed and dealt with here (no row checked for captions,
    /// no endpoint configured, nothing reachable, or handed back).
    Handled,
    /// Nothing to do: no free group for this stage, or an empty queue.
    Idle,
    /// Work, but every group it can run on is held by another worker: the
    /// idle wait waits for one of these to be free.
    Blocked(Vec<String>),
}

/// Everything a stage needs to start, gathered once per pass of the loop.
pub(super) struct StageContext<'a> {
    pub(super) backend: &'a BackendClient,
    pub(super) embedding_client: &'a std::sync::Arc<AiServices>,
    pub(super) ocr_client: &'a BackendClient,
    pub(super) flags: &'a RemoteFlags,
    pub(super) all_endpoints: &'a [AiEndpoint],
    pub(super) worker_id: &'a str,
    pub(super) batch_limit: usize,
    pub(super) lease_seconds: u64,
}

/// What starts one stage's batch. The loop's is `start_stage_batch` on the
/// live queues; the tests drive `dispatch_stages` with a fake.
pub(super) trait StageStarter {
    async fn start(
        &mut self,
        stage: Stage,
        in_flight: &[(Stage, String)],
    ) -> StageOutcome;
}

pub(super) struct LiveStages<'a, 'b> {
    pub(super) ctx: &'a StageContext<'b>,
    pub(super) running: &'a mut tokio::task::JoinSet<(Stage, String)>,
    /// The groups the stages found held by another worker this pass.
    pub(super) blocked: Vec<String>,
}

impl StageStarter for LiveStages<'_, '_> {
    async fn start(
        &mut self,
        stage: Stage,
        in_flight: &[(Stage, String)],
    ) -> StageOutcome {
        let outcome = start_stage_batch(self.ctx, stage, in_flight, self.running).await;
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

/// Hand the free groups to the stages, in two passes. Returns whether any
/// stage did something: started a batch, or dealt with its tasks on the
/// spot.
///
/// First refusal: a stage with nothing running gets a group before any
/// stage takes a second one, so no stage is crowded out. Then fill: a group
/// still free after that round is one no other stage could use, so it goes
/// to whatever stage still has work, including one that is already running
/// on another machine.
pub(super) async fn dispatch_stages(
    stages: &[Stage],
    in_flight: &mut Vec<(Stage, String)>,
    starter: &mut impl StageStarter,
) -> bool {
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

/// Take a free group for `stage`, claim its batch and start it there, if
/// there is work and a group.
///
/// `in_flight` is what this worker is already running, as (queue, group).
/// A group in it is off limits — the slot table would grant it to us again,
/// since we are the holder. Nothing is claimed before a group is ours, so
/// nothing has to be handed back when none is free.
pub(super) async fn start_stage_batch(
    ctx: &StageContext<'_>,
    stage: Stage,
    in_flight: &[(Stage, String)],
    running: &mut tokio::task::JoinSet<(Stage, String)>,
) -> StageOutcome {
    let busy: HashSet<String> = in_flight.iter().map(|(_, group)| group.clone()).collect();
    // Nowhere to run: every group this stage could use is busy with a batch
    // of ours, or its endpoint is known to be down. Leave the tasks queued.
    // An empty table is the misconfiguration below, which still claims so
    // the tasks fail visibly instead of sitting there.
    let configured = configured_endpoints_for_stage(ctx.flags, stage);
    if !configured.is_empty() && !has_startable_endpoint(ctx.embedding_client, &configured, &busy) {
        return StageOutcome::Idle;
    }

    let queue_name = TaskKind::Stage(stage).queue();
    match ctx.backend.wait(&WaitRequest::has_work_now(&[queue_name])).await {
        Ok(true) => {}
        Ok(false) => return StageOutcome::Idle,
        Err(error) => {
            tracing::error!(queue = %queue_name, %error, "RAG index worker could not look at a queue");
            return StageOutcome::Idle;
        }
    }
    let limit = claim_share(ctx.embedding_client, &configured, ctx.batch_limit);

    // The rows that answer captions are the model rows checked for RAG
    // index (llm-model-rows-2026-09-20.md). No row checked = index without
    // captions, which is a setting, not a failure.
    let is_caption_queue = stage == Stage::Caption;
    if is_caption_queue && ctx.flags.caption_candidates.is_empty() {
        let batch = claim_batch(ctx, queue_name, limit).await;
        let mut flags = ctx.flags.clone();
        flags.active_caption = None;
        process_ollama_batch(ctx.backend, ctx.embedding_client, &batch, &flags).await;
        return StageOutcome::Handled;
    }
    if configured.is_empty() {
        let batch = claim_batch(ctx, queue_name, limit).await;
        tracing::error!(%stage, "no endpoint configured; failing the batch");
        for task in &batch {
            let _ = ctx.backend.fail(&task.id, "no endpoint configured", true).await;
        }
        return StageOutcome::Handled;
    }
    // 到達可能なエンドポイントだけ残す。全滅ならタスクを消費せずキューへ
    // 返してサービス復帰を待つ (空結果で完了させると再インデックスまで
    // 直らないため)。
    let usable =
        usable_endpoints_for_stage(ctx.embedding_client, ctx.flags, stage, configured)
            .await;
    if usable.is_empty() {
        // The whole share goes back with the delay, so it does not come
        // straight back round on the next pass.
        let batch = claim_batch(ctx, queue_name, limit).await;
        release_batch(ctx.backend, &batch, &format!("no reachable {stage} endpoint")).await;
        return StageOutcome::Handled;
    }
    // Least contended group first: captions go to the box that serves
    // nothing but LLM rows, so a shared GPU stays free for the stages that
    // have nowhere else to run.
    let ranked = rank_by_group_contention(usable, ctx.all_endpoints);
    let chosen = match take_slot(ctx.backend, &ranked, &busy, ctx.worker_id, ctx.lease_seconds).await {
        Ok(endpoint) => endpoint,
        Err(groups) => return StageOutcome::Blocked(groups),
    };
    let batch = claim_batch(ctx, queue_name, limit).await;
    if batch.is_empty() {
        if let Err(error) = ctx.backend.release_slot(&chosen.group, ctx.worker_id).await {
            tracing::error!(group = chosen.group, %error, "RAG index worker failed to release the slot");
        }
        return StageOutcome::Idle;
    }
    tracing::info!(
        %stage,
        claimed = batch.len(),
        endpoint = chosen.url,
        group = chosen.group,
        "RAG index worker running a batch"
    );

    let batch_flags = {
        let mut flags = ctx.flags.clone();
        flags.active_group = chosen.group.clone();
        if is_caption_queue {
            flags.active_caption = ctx
                .flags
                .caption_candidates
                .iter()
                .find(|row| Some(row.id.as_str()) == chosen.id.as_deref())
                .cloned();
        }
        flags.active_group_is_local_resource = !(chosen.service == "openai"
            && crate::common::openai_compat::Endpoint::from_ai_endpoint(&chosen).looks_remote());
        flags
    };
    let group = chosen.group.clone();
    running.spawn(run_model_batch(
        ctx.backend.clone(),
        ctx.embedding_client.clone(),
        ctx.ocr_client.clone(),
        ctx.worker_id.to_string(),
        ctx.lease_seconds,
        BatchRun {
            stage,
            chosen,
            batch,
            flags: batch_flags,
        },
    ));
    StageOutcome::Started(group)
}

/// One stage's worth of work, ready to run on the group whose slot we hold.
pub(super) struct BatchRun {
    pub(super) stage: Stage,
    pub(super) chosen: AiEndpoint,
    pub(super) batch: Vec<Task>,
    pub(super) flags: RemoteFlags,
}

/// Run one stage batch on the group whose slot the caller took, then give
/// the slot back. Returns the queue and group so the caller can mark both
/// free again; that is also why a panicking stage is caught here rather
/// than left to abort the task — an aborted task would leave the group
/// marked busy and its slot held until the lease expires.
pub(super) async fn run_model_batch(
    backend: BackendClient,
    embedding_client: std::sync::Arc<AiServices>,
    ocr_client: BackendClient,
    worker_id: String,
    lease_seconds: u64,
    run: BatchRun,
) -> (Stage, String) {
    use futures::FutureExt;

    let BatchRun {
        stage,
        chosen,
        batch,
        flags,
    } = run;

    // The chosen endpoint's group is one physical resource: evict whatever
    // another service left resident there first.
    unload_group_endpoints(&embedding_client, &flags, &chosen.group).await;
    crate::common::mem::trim_heap_throttled();

    let batch_ocr_client = if stage == Stage::Ocr {
        Some(BackendClient::new(chosen.url.clone(), embedding_client.http.clone()))
    } else {
        None
    };
    let batch_ocr_client = batch_ocr_client.as_ref().unwrap_or(&ocr_client);
    if stage == Stage::Ocr {
        // Warm the OCR model while we hold the resource.
        let _ = batch_ocr_client
            .post_json_value(
                &format!("api/ai/load?{}", crate::common::config::ocr_device_query(&flags.settings.ai_ocr_device)),
                &json!({}),
                Duration::from_secs(600),
            )
            .await;
    }

    // Keep leases and the group slot alive while the batch runs.
    let leases = LeaseKeeper::start(&backend, &batch, &worker_id, lease_seconds, Some(&chosen.group));

    let processed = std::panic::AssertUnwindSafe(async {
        match stage {
            Stage::Caption => process_ollama_batch(&backend, &embedding_client, &batch, &flags).await,
            Stage::Ocr => {
                process_yomitoku_batch(
                    &backend,
                    batch_ocr_client,
                    &embedding_client,
                    &chosen.url,
                    &batch,
                    &flags,
                )
                .await
            }
            Stage::Transcription => {
                process_whisper_batch(&backend, &embedding_client, &chosen.url, &batch, &flags)
                    .await;
                // Evict the whisper model before handing the resource on.
                unload_group_endpoints(&embedding_client, &flags, &chosen.group)
                    .await;
                crate::common::mem::trim_heap_throttled();
            }
            _ => {}
        }
    })
    .catch_unwind()
    .await;
    if processed.is_err() {
        tracing::error!(
            %stage,
            group = chosen.group,
            "RAG index worker batch panicked; its tasks return to the queue when the lease expires"
        );
    }

    drop(leases);
    if let Err(error) = backend.release_slot(&chosen.group, &worker_id).await {
        tracing::error!(group = chosen.group, %error, "RAG index worker failed to release the slot");
    }
    (stage, chosen.group)
}

#[cfg(test)]
mod tests {
    use super::*;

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
        let ai = AiServices::new(&crate::common::http::Clients::new(None, None).unwrap());
        let local = endpoint("ollama", "http://127.0.0.1:11434", "gpu1");
        let remote = endpoint("ollama", "http://10.0.0.9:11434", "H100");
        let configured = vec![local.clone(), remote.clone()];
        set_reachability_for_test(&ai, &local, true);
        set_reachability_for_test(&ai, &remote, true);

        let nothing_busy: HashSet<String> = HashSet::new();
        assert!(has_startable_endpoint(&ai, &configured, &nothing_busy));

        let gpu1_busy: HashSet<String> = ["gpu1".to_string()].into_iter().collect();
        assert!(
            has_startable_endpoint(&ai, &configured, &gpu1_busy),
            "H100 is free and up, so the stage can still start"
        );

        set_reachability_for_test(&ai, &remote, false);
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
        let ai = AiServices::new(&crate::common::http::Clients::new(None, None).unwrap());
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

        set_reachability_for_test(&ai, &remote, false);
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

    /// An endpoint nobody has probed yet counts as up, so a fresh worker
    /// never sits on its hands waiting for knowledge it does not have.
    #[test]
    fn an_unprobed_endpoint_counts_as_up() {
        let ai = AiServices::new(&crate::common::http::Clients::new(None, None).unwrap());
        let fresh = endpoint("yomitoku", "http://never-probed:8601", "gpu9");
        assert!(has_startable_endpoint(&ai, &[fresh], &HashSet::new()));
    }
}
