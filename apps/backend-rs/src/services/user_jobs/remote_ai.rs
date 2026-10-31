//! A job of a heavy AI service's engine — a separation's stems, a
//! generation's images — as a user's job (chat-features-2026-10-22.md S):
//! the frame the kinds share, each kind's request built by its caller.
//! Music has its own work (`music`), as it speaks two protocols.
//!
//! The engine is the row's, named by the row's protocol (its family) and
//! never by its name. The work holds the row's GPU group as a user's job
//! (`LeaseClass::UserJob`: ahead of the batches, after the chat), takes a
//! use of the engine's model in the arbiter's table (the models in use
//! finish, the idle ones are unloaded), runs the engine's job to its end (its
//! progress the job's, the job's cancel the engine's), and fetches each output
//! to its file within its limit and of its kind.

use super::{output_check, JobKind, JobRun};
use crate::common::ai_service_client::{AiService, ImageRequest, OutputShape, RemoteJob, SeparationOptions};
use crate::common::ai_services::Family;
use crate::common::config::AiEndpoint;
use std::path::PathBuf;
use std::time::Duration;

/// How long the request that starts a job may take (a separation's upload
/// of an hour of WAV), and the fetch of one output.
const TRANSFER_TIMEOUT: Duration = Duration::from_secs(600);

/// What the engine is asked to do.
pub enum RemoteStart {
    /// The stems of the WAV at `wav` (made by the backend's ffmpeg; the
    /// engine is never given the user's file).
    Separate { wav: PathBuf, options: SeparationOptions },
    Image(ImageRequest),
}

impl RemoteStart {
    fn kind(&self) -> JobKind {
        match self {
            RemoteStart::Separate { .. } => JobKind::Separation,
            RemoteStart::Image(_) => JobKind::ImageGeneration,
        }
    }

    fn family(&self) -> Family {
        match self {
            RemoteStart::Separate { .. } => Family::Separation,
            RemoteStart::Image(_) => Family::ImageGen,
        }
    }
}

/// One output the job takes from the engine: the engine's output of that
/// name (or at that place when no name is asked for), of a kind and within
/// a size.
pub struct ExpectedOutput {
    pub remote_name: Option<String>,
    pub shape: OutputShape,
    pub max_bytes: u64,
    /// What the file is looked at for once it is fetched, beyond its first
    /// bytes.
    pub check: OutputCheck,
}

impl ExpectedOutput {
    /// An output of `shape` within `max_bytes`, taken as it is.
    pub fn new(remote_name: Option<String>, shape: OutputShape, max_bytes: u64) -> Self {
        Self { remote_name, shape, max_bytes, check: OutputCheck::None }
    }
}

/// What a fetched output is looked at for. The engine is a machine on the
/// network: its picture is decoded, and its music read by ffmpeg, before
/// either is kept (docs/ai-service-protocols.md, "形の確かめ").
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OutputCheck {
    None,
    /// A PNG that decodes, no larger than `max_side` either way.
    Picture { max_side: u32 },
    /// Audio that ffmpeg decodes to its end, no longer than `max_seconds`.
    Sound { max_seconds: u32 },
}

/// What keeps the device for the job while it runs.
#[allow(dead_code)]
pub(super) enum GroupHold {
    Own(crate::common::arbiter::gpu::GpuHold<'static>),
    Turn(crate::common::arbiter::gpu::InteractiveLease),
    /// A service that keeps its model on the device (YuE2-Turbo) and orders
    /// its own work: counted on its group, which is its own
    /// (`Settings::validate`), never waiting.
    Shared(crate::common::arbiter::gpu::SharedUse<'static>),
}

/// The GPU group `group`, held for the job `run` until the hold is dropped:
/// beside the chat turn that waits for the job (the turn claims the group
/// itself and nothing else is granted it meanwhile, so the job takes a claim
/// of its own beside it), or as a user's job ahead of the batches. An error
/// when the job is cancelled or the turn cannot have the group.
pub(super) async fn hold_job_group(group: &str, run: &JobRun, beside_turn: bool) -> Result<GroupHold, String> {
    if beside_turn {
        let waiting = || run.stage(format!("waiting for the GPU (group {group})"));
        let Some(lease) = crate::common::arbiter::gpu::InteractiveLease::for_tool(group, run.holder(), TURN_GROUP_WAIT, waiting).await else {
            return Err("the GPU is busy; try again in a moment".to_string());
        };
        if run.cancel().is_cancelled() {
            return Err("cancelled".to_string());
        }
        Ok(GroupHold::Turn(lease))
    } else {
        let Some(hold) = run.hold_group(group).await else {
            return Err("cancelled".to_string());
        };
        Ok(GroupHold::Own(hold))
    }
}

/// The model `key`, used for the job `run` until the use is dropped: the
/// arbiter's table lets the models in use finish and unloads the idle ones
/// (ai-router-2026-11-01.md section 3). Run beside a chat turn the use is
/// the turn's class, otherwise a user's job. A cancelled job stops waiting.
pub(super) async fn use_job_model(
    key: &crate::common::arbiter::models::ModelKey,
    run: &JobRun,
    beside_turn: bool,
) -> Result<crate::common::gpu_group::ModelHeld, String> {
    use crate::common::arbiter::gpu::LeaseClass;
    let class = if beside_turn { LeaseClass::Interactive } else { LeaseClass::UserJob };
    tokio::select! {
        held = crate::common::gpu_group::use_key(key, class, crate::common::gpu_group::JOB_MODEL_WAIT) => held.map_err(|busy| busy.to_string()),
        _ = run.cancel().cancelled() => Err("cancelled".to_string()),
    }
}

pub struct RemoteAiWork {
    start: RemoteStart,
    /// One per output of the job, in the order of its names.
    expect: Vec<ExpectedOutput>,
    row: AiEndpoint,
    clients: crate::common::http::Clients,
    /// Where the outputs are fetched to instead of the job's own, when the
    /// caller makes them into the job's outputs itself (a separation writes
    /// each stem in the user's format).
    destinations: Option<Vec<PathBuf>>,
    /// A chat tool waits for this job inside its turn: the turn claims the
    /// group itself and nothing else is granted it meanwhile, so the work
    /// runs beside that claim instead of asking for a hold of its own,
    /// which the claim would keep from it until the turn ended
    /// (chat-generation-waits-2026-10-25.md).
    beside_turn: bool,
    /// The job counts on the row's group from its start to its end
    /// (`services::row_choice`).
    row_use: Option<crate::services::row_choice::RowUse>,
}

/// How long a job run beside a chat turn waits for the batches to step
/// aside.
const TURN_GROUP_WAIT: Duration = Duration::from_secs(120);

impl RemoteAiWork {
    /// The work of `start` on the engine of `row`, taking the outputs
    /// `expect`. The row must speak the protocol of what it is asked.
    pub fn new(
        start: RemoteStart,
        expect: Vec<ExpectedOutput>,
        row: AiEndpoint,
        clients: crate::common::http::Clients,
    ) -> Result<Self, String> {
        if crate::common::ai_services::family_of(&row.service) != Some(start.family()) {
            return Err(format!("the row of {} does not speak the protocol of a {} job", row.service, start.kind().as_str()));
        }
        if expect.is_empty() || expect.len() > crate::common::ai_service_client::heavy::JOB_OUTPUTS_MAX {
            return Err("a job takes 1 to 16 outputs".to_string());
        }
        Ok(Self { start, expect, row, clients, destinations: None, beside_turn: false, row_use: None })
    }

    /// Fetch the outputs to `paths`, one per expected output, in place of the
    /// job's.
    pub fn with_destinations(mut self, paths: Vec<PathBuf>) -> Self {
        self.destinations = Some(paths);
        self
    }

    /// Count on the row's group until the job ends.
    pub fn counting(mut self, row_use: crate::services::row_choice::RowUse) -> Self {
        self.row_use = Some(row_use);
        self
    }

    /// Run beside the claim of the chat turn that waits for this job.
    pub fn beside_turn(mut self) -> Self {
        self.beside_turn = true;
        self
    }

    pub(super) fn kind(&self) -> JobKind {
        self.start.kind()
    }

    /// What its outputs may take on the data disk at the most: the sum of
    /// their limits. The engine is a machine on the network and writes up to
    /// each output's limit, so the disk floor is asked for that much, not for
    /// what an honest engine would send (the callers set each limit from what
    /// they asked for: an image's pixels, a piece's seconds).
    pub(super) fn expected_bytes(&self) -> u64 {
        self.expect.iter().fold(0u64, |total, output| total.saturating_add(output.max_bytes))
    }

    /// What its start row says of it (not the prompt, which is the user's).
    pub(super) fn describe(&self) -> String {
        let what = match &self.start {
            RemoteStart::Separate { options, .. } => format!("model {}", options.model),
            RemoteStart::Image(request) => format!("{} image(s) of {}x{}", request.count, request.width, request.height),
        };
        format!("Service: {}, {what}", self.row.service)
    }

    pub(super) async fn run(self, run: &JobRun) -> Result<(), String> {
        // Held until the job ends, either way: the group's other work (the
        // chat's model among it) is not granted the device meanwhile.
        let _hold = hold_job_group(&self.row.group, run, self.beside_turn).await?;
        // The engine's model, used until the job ends: another that is in use
        // is waited for, the idle ones go.
        let _model = use_job_model(&crate::common::gpu_group::endpoint_key(&self.row), run, self.beside_turn).await?;
        run.running("starting");
        let service = AiService::for_row(self.clients.ai.clone(), &self.row);
        self.on_engine(&service, run).await
    }

    async fn on_engine(&self, service: &AiService, run: &JobRun) -> Result<(), String> {
        let started = async {
            match &self.start {
                RemoteStart::Separate { wav, options } => service.separate(wav, options, TRANSFER_TIMEOUT).await,
                RemoteStart::Image(request) => service.generate_image(request, TRANSFER_TIMEOUT).await,
            }
        };
        let job = tokio::select! {
            job = started => job?,
            _ = run.cancel().cancelled() => return Err("cancelled".to_string()),
        };
        let working = match self.kind() {
            JobKind::Separation => "separating",
            _ => "generating",
        };
        run.stage(working);
        let done = service
            .await_job(&job.id, run.cancel(), crate::common::ai_service_client::heavy::JOB_MAX_WAIT, |job| {
                if let Some(progress) = job.progress {
                    // The last part is the fetch of the outputs.
                    run.progress(progress * 95.0);
                }
                run.stage(job.stage.clone().unwrap_or_else(|| working.to_string()));
            })
            .await?;
        run.stage("receiving");
        let fetched = self.fetch_outputs(service, &done, run).await;
        let _ = service.delete_job(&done.id, Duration::from_secs(30)).await;
        fetched
    }

    /// Each expected output to its file, in order.
    async fn fetch_outputs(&self, service: &AiService, done: &RemoteJob, run: &JobRun) -> Result<(), String> {
        let paths = self.destinations.as_deref().unwrap_or(run.outputs());
        for (place, (expected, path)) in self.expect.iter().zip(paths).enumerate() {
            let found = match &expected.remote_name {
                Some(name) => done.outputs.iter().position(|output| &output.name == name),
                None => (place < done.outputs.len()).then_some(place),
            };
            let Some(index) = found else {
                return Err(format!(
                    "the engine did not make the output {}",
                    expected.remote_name.clone().unwrap_or_else(|| (place + 1).to_string())
                ));
            };
            let fetch = service.fetch_job_output(&done.id, index, &done.outputs[index], expected.shape, path, expected.max_bytes, TRANSFER_TIMEOUT);
            tokio::select! {
                fetched = fetch => { fetched?; }
                _ = run.cancel().cancelled() => return Err("cancelled".to_string()),
            }
            let looked = output_check::look(expected.check, path);
            tokio::select! {
                looked = looked => looked?,
                _ = run.cancel().cancelled() => return Err("cancelled".to_string()),
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::super::{JobState, Output, UserJobManager, Work, USER_JOBS_WORK_KIND};
    use super::*;
    use crate::common::ai_service_client::heavy::IMAGE_OUTPUT_MAX_BYTES;
    use crate::common::ai_service_client::mock::{Behavior, MockEngine};
    use std::sync::Arc;

    async fn until(what: &str, mut done: impl FnMut() -> bool) {
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        while !done() {
            assert!(std::time::Instant::now() < deadline, "{what}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// A row of `service` on the mock, in a group no other test holds.
    fn row(service: &str, engine: &MockEngine) -> AiEndpoint {
        AiEndpoint::new(service, &engine.url, &format!("test-{}", uuid::Uuid::new_v4().simple()))
    }

    fn clients() -> crate::common::http::Clients {
        crate::common::http::Clients::new(None).unwrap()
    }

    fn image(count: u32) -> RemoteStart {
        RemoteStart::Image(ImageRequest { prompt: "a lighthouse".to_string(), negative: None, width: 64, height: 64, count, seed: None, steps: None })
    }

    fn pngs(count: usize) -> Vec<ExpectedOutput> {
        (0..count).map(|_| ExpectedOutput::new(None, OutputShape::Png, IMAGE_OUTPUT_MAX_BYTES)).collect()
    }

    /// A generation reads no file: the job has no source, makes one output
    /// per image, each kept for download as the engine's PNG; the engine's
    /// job is gone afterwards.
    #[tokio::test]
    async fn a_generation_makes_one_file_per_image() {
        let engine = MockEngine::start().await;
        let row = row("image-gen", &engine);
        let state = crate::api::test_support::test_state();
        let manager = Arc::new(UserJobManager::new(state.files.clone(), state.settings.clone()));
        let work = RemoteAiWork::new(image(2), pngs(2), row.clone(), clients()).unwrap();
        let names = vec!["lighthouse.png".to_string(), "lighthouse (2).png".to_string()];
        let job = manager.start(7, None, Work::RemoteAi(Box::new(work)), Output { names, parent_ino: crate::common::metadata::ROOT_INODE, save: false }).unwrap();
        assert_eq!((job.kind, job.source_name.as_deref(), job.outputs.len()), (JobKind::ImageGeneration, None, 2));
        until("the job never completed", || manager.get(&job.id, 7, false).unwrap().state.is_over()).await;
        let finished = manager.get(&job.id, 7, false).unwrap();
        assert_eq!(finished.state, JobState::Completed, "{:?}", finished.error);
        for index in 0..2 {
            let (path, _) = manager.download(&job.id, index).unwrap();
            assert!(std::fs::read(path).unwrap().starts_with(b"\x89PNG"));
        }
        assert!(manager.download(&job.id, 2).is_none());
        assert_eq!(engine.jobs(), 0, "the engine's job was deleted");
        assert_eq!(engine.last_body("generate").unwrap()["count"], 2);
        let _ = std::fs::remove_dir_all(crate::common::scratch::work_dir(USER_JOBS_WORK_KIND).join(&job.id));
    }

    /// The outputs are taken into the folder one by one, each under a free
    /// name: a name that is taken is not written over.
    #[tokio::test]
    async fn the_outputs_go_into_the_folder_each_under_a_free_name() {
        use crate::common::metadata::ROOT_INODE;
        let engine = MockEngine::start().await;
        let row = row("image-gen", &engine);
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let manager = Arc::new(UserJobManager::new(state.files.clone(), state.settings.clone()));
        let folder = state.files.mkdir(&crate::fsops::OpCtx::user(0, crate::fsops::Source::Web), ROOT_INODE, "art", None).unwrap();
        state
            .metadata
            .update_inode(folder.id, &crate::common::metadata::InodeUpdate { owner_uid: Some(2000), ..Default::default() })
            .unwrap();
        let there = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-remote-ai-test").unwrap();
        let taken = there.path().join("taken");
        std::fs::write(&taken, b"already here").unwrap();
        let mine = crate::fsops::OpCtx::user(2000, crate::fsops::Source::Web);
        state.files.create_unique(&mine, folder.id, "a.png", crate::fsops::Origin::Kept(&taken)).await.unwrap();

        let work = RemoteAiWork::new(image(2), pngs(2), row.clone(), clients()).unwrap();
        let names = vec!["a.png".to_string(), "b.png".to_string()];
        let job = manager.start(2000, None, Work::RemoteAi(Box::new(work)), Output { names, parent_ino: folder.id, save: true }).unwrap();
        until("the job never ended", || manager.get(&job.id, 2000, false).unwrap().state.is_over()).await;
        let done = manager.get(&job.id, 2000, false).unwrap();
        assert_eq!(done.state, JobState::Completed, "{:?}", done.error);
        let names: Vec<&str> = done.outputs.iter().map(|output| output.name.as_str()).collect();
        assert_eq!(names, ["a_1.png", "b.png"]);
        assert!(done.outputs.iter().all(|output| output.uuid.is_some()));
        let kept = state.metadata.lookup(folder.id, "a.png").unwrap().unwrap();
        let kept = state.metadata.get_inode(kept).unwrap().unwrap();
        assert_eq!(kept.size, 12, "the file that was there is not written over");
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// The row must speak the protocol of what it is asked: a music
    /// engine's row is not an image engine's, and a service the list does not
    /// name speaks none.
    #[test]
    fn the_row_must_speak_the_jobs_protocol() {
        let picture = || vec![ExpectedOutput::new(None, OutputShape::Png, 1)];
        let music_row = AiEndpoint::new("music-gen", "http://127.0.0.1:1", "gpu1");
        assert!(RemoteAiWork::new(image(1), picture(), music_row, clients()).is_err());
        let unknown = AiEndpoint::new("nobody", "http://127.0.0.1:1", "gpu1");
        assert!(RemoteAiWork::new(image(1), picture(), unknown, clients()).is_err());
        let image_row = AiEndpoint::new("image-gen", "http://127.0.0.1:1", "gpu1");
        assert!(RemoteAiWork::new(image(1), Vec::new(), image_row.clone(), clients()).is_err(), "no output");
        assert!(RemoteAiWork::new(image(1), picture(), image_row, clients()).is_ok());
        // Rows are picked by the protocol, never by the engine's name: the
        // default table's one speech row is the engine this repository runs.
        let table = crate::common::config::default_ai_endpoints();
        assert_eq!(crate::common::config::endpoints_for_family(&table, Family::Tts).len(), 1);
        assert!(crate::common::config::endpoints_for_family(&table, Family::ImageGen).is_empty(), "an engine someone else hosts has no default row");
    }

    /// A picture the engine makes larger than the row allows fails the job,
    /// whatever its first bytes say; one within is kept.
    #[tokio::test]
    async fn a_picture_outside_the_limit_fails_the_job() {
        let engine = MockEngine::start().await;
        let state = crate::api::test_support::test_state();
        let manager = Arc::new(UserJobManager::new(state.files.clone(), state.settings.clone()));
        for (max_side, ends) in [(64, JobState::Completed), (32, JobState::Failed)] {
            let row = row("image-gen", &engine);
            let expect = vec![ExpectedOutput { check: OutputCheck::Picture { max_side }, ..ExpectedOutput::new(None, OutputShape::Png, IMAGE_OUTPUT_MAX_BYTES) }];
            let work = RemoteAiWork::new(image(1), expect, row.clone(), clients()).unwrap();
            let output = Output::one("a.png".to_string(), crate::common::metadata::ROOT_INODE, false);
            let job = manager.start(7, None, Work::RemoteAi(Box::new(work)), output).unwrap();
            until("the job never ended", || manager.get(&job.id, 7, false).unwrap().state.is_over()).await;
            let ended = manager.get(&job.id, 7, false).unwrap();
            assert_eq!(ended.state, ends, "{:?}", ended.error);
            if ends == JobState::Failed {
                assert!(ended.error.as_deref().unwrap_or_default().contains("limit"), "{:?}", ended.error);
                assert!(!crate::common::scratch::work_dir(USER_JOBS_WORK_KIND).join(&job.id).exists());
            } else {
                let _ = std::fs::remove_dir_all(crate::common::scratch::work_dir(USER_JOBS_WORK_KIND).join(&job.id));
            }
        }
    }

    /// A chat turn claims its group, and no hold is granted while the claim
    /// lives: a job the turn waits for takes a claim of its own beside it, at
    /// once, and a job nobody waits for waits (chat-jobs-beside-turn-2026-11-01.md).
    #[tokio::test]
    async fn a_job_the_turn_waits_for_takes_the_group_beside_the_turns_claim() {
        use crate::common::arbiter::gpu::InteractiveLease;
        let _env = crate::common::arbiter::gpu::POLICY_ENV_TEST.lock().await;
        let group = format!("test-{}", uuid::Uuid::new_v4().simple());
        let turn = InteractiveLease::for_turn(&group, "ai-chat");
        assert!(turn.claimed(), "the turn claims the group");
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-beside-turn").unwrap();
        let run = JobRun::detached(dir.path().join("out"));

        let beside = tokio::time::timeout(Duration::from_secs(5), hold_job_group(&group, &run, true)).await.expect("it waited for the turn");
        assert!(matches!(beside, Ok(GroupHold::Turn(_))));
        let own = tokio::time::timeout(Duration::from_millis(400), hold_job_group(&group, &run, false)).await;
        assert!(own.is_err(), "a hold of its own waits for the turn's claim to end");
    }

    /// A cancel stops the engine's job and leaves nothing.
    #[tokio::test]
    async fn a_cancel_stops_the_engines_job() {
        let engine = MockEngine::start().await;
        engine.set(Behavior { polls_to_finish: 1_000, ..Behavior::default() });
        let row = row("image-gen", &engine);
        let state = crate::api::test_support::test_state();
        let manager = Arc::new(UserJobManager::new(state.files.clone(), state.settings.clone()));
        let work = RemoteAiWork::new(image(1), pngs(1), row.clone(), clients()).unwrap();
        let job = manager.start(7, None, Work::RemoteAi(Box::new(work)), Output::one("a.png".to_string(), crate::common::metadata::ROOT_INODE, false)).unwrap();
        until("the engine never got the job", || engine.requests("job") > 0).await;
        manager.cancel(&job.id);
        until("the engine's job was never deleted", || engine.jobs() == 0).await;
        assert_eq!(manager.get(&job.id, 7, false).unwrap().state, JobState::Cancelled);
        let dir = crate::common::scratch::work_dir(USER_JOBS_WORK_KIND).join(&job.id);
        until("the job's directory stays", || !dir.exists()).await;
    }

    /// An output the engine did not make, or one that is not what it says,
    /// fails the job; nothing of it is left.
    #[tokio::test]
    async fn an_output_that_is_not_right_fails_the_job() {
        let engine = MockEngine::start().await;
        let state = crate::api::test_support::test_state();
        let manager = Arc::new(UserJobManager::new(state.files.clone(), state.settings.clone()));
        for (behavior, count, why) in [
            (Behavior::default(), 1, "did not make"),
            (Behavior { wrong_magic: true, ..Behavior::default() }, 2, "not what it says"),
            (Behavior { fail_jobs: true, ..Behavior::default() }, 2, "out of memory"),
        ] {
            engine.set(behavior);
            let row = row("image-gen", &engine);
            let work = RemoteAiWork::new(image(count), pngs(2), row.clone(), clients()).unwrap();
            let names = vec!["a.png".to_string(), "b.png".to_string()];
            let job = manager.start(7, None, Work::RemoteAi(Box::new(work)), Output { names, parent_ino: crate::common::metadata::ROOT_INODE, save: false }).unwrap();
            until("the job never ended", || manager.get(&job.id, 7, false).unwrap().state.is_over()).await;
            let ended = manager.get(&job.id, 7, false).unwrap();
            assert_eq!(ended.state, JobState::Failed);
            assert!(ended.error.as_deref().unwrap_or_default().contains(why), "{:?}", ended.error);
            assert!(!crate::common::scratch::work_dir(USER_JOBS_WORK_KIND).join(&job.id).exists());
        }
    }
}
