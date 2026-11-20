//! A user's job run on AI-Router (file-jobs-on-ai-router-2026-11-01.md, step
//! C4): what the kinds that need an AI engine share.
//!
//! The engines, and the order they are given the GPU in, are AI-Router's.
//! This app asks for the job (`POST /v1/jobs`, through `services::router_jobs`,
//! the one caller of jobs that the chat's tools share), with what the job reads
//! (a recording cut and shrunk by its own ffmpeg, a picture) in the request, and
//! takes each output into its own file as it comes; the file's place in a folder,
//! the job's row and its news, the limits and the cancel stay the framework's
//! (`super`). A cancel ends the request, which stops the engine's work. AI-Router
//! keeps nothing of a job, so nothing is taken out of it afterwards
//! (ai-chat-move-back-c8-2026-11-20.md).
//!
//! The class a job is asked for is the chat's when a turn waits for it
//! (`beside_turn`: `interactive`), a user's job otherwise. The router orders
//! the GPU; this app holds no group for it, so a chat turn that waits for a job
//! inside its turn is not kept waiting by a claim of the turn's own
//! (chat-jobs-beside-turn-2026-11-01.md).

use super::JobRun;
use crate::services::router_jobs::{self, InputFile, JobFault, JobSink, JobState, OutputHead, Place, Progress};
use ai_contract::engine::OutputShape;
use ai_router_client::jobs::JobRequest;
use ai_router_client::{LeaseClass, RouterClient};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// The router the settings name, to give a job to; none when no address or no
/// token is set (an app with no AI features).
pub fn router_of(app: &crate::services::context::AppContext) -> Option<RouterClient> {
    let settings = app.settings.current();
    crate::services::ai_router::router_client(&app.clients, &settings.ai_router_url, &settings.ai_router_token)
}

/// Give a work the `run` of one that deals with the router: `on_router` is
/// the work. The work holds `router`; `$class` is what the router is asked in.
macro_rules! runs_on_router {
    ($work:ty, $class:expr) => {
        impl $work {
            pub(super) async fn run(self, run: &super::JobRun) -> Result<(), String> {
                let remote = super::router_job::Remote::new(run, &self.router, $class);
                self.on_router(run, &remote).await
            }
        }
    };
}
pub(super) use runs_on_router;

/// The longest a job may take, queued and running, before it is ended: an
/// engine that says `running` for ever would hold the user's place for as long.
const JOB_MAX_WAIT: Duration = Duration::from_secs(3 * 3600);

/// What a job's output is expected to be.
#[derive(Debug, Clone, Copy)]
pub struct Expect {
    pub shape: OutputShape,
    pub max_bytes: u64,
}

impl Expect {
    /// An output of `shape` within `max_bytes`, taken as it is.
    pub fn new(shape: OutputShape, max_bytes: u64) -> Self {
        Self { shape, max_bytes }
    }
}

/// What a code of the router's says, for the user: one of a job that failed
/// or of a request it refused.
fn code_text(code: &str) -> Option<String> {
    Some(
        match code {
            "engine_failed" => "The AI engine failed",
            "conversion_failed" => "AI-Router could not read the input",
            "model_busy" => "The AI engine stayed busy; try again in a moment",
            "model_down" | "model_unavailable" => "The AI engine is down",
            "router_restarted" => "AI-Router restarted while the job was running",
            "jobs_not_allowed" => "AI-Router does not let this app ask for jobs",
            "unreadable_image" => "The image could not be read",
            "image_too_large" => "The image is too large",
            "audio_too_long" => "The sound is too long for the engine",
            "too_many_running" => "AI-Router has as many of your jobs running as it takes; try again in a moment",
            _ => return None,
        }
        .to_string(),
    )
}

/// What the router's code of a failed job says, for the user.
pub fn failure_text(code: &str) -> String {
    code_text(code).unwrap_or_else(|| format!("AI-Router's job failed ({code})"))
}

/// What a call of the router that did not go through says, for the user.
pub fn error_text(error: &ai_router_client::Error) -> String {
    use ai_router_client::Error;
    match error {
        Error::Unreachable(_) => "AI-Router did not answer".to_string(),
        Error::Status { code, .. } if code_text(code).is_some() => code_text(code).unwrap_or_default(),
        Error::Status { status: 401 | 403, .. } => "AI-Router does not let this app use that".to_string(),
        Error::Status { code, .. } if !code.is_empty() => format!("AI-Router refused the job ({code})"),
        other => other.to_string(),
    }
}

/// The stage of a job that waits, as a code the screen has the words for
/// (`queued`, `queued:3` with how many jobs are ahead, `loading`: the model is
/// being loaded); none for one that runs, whose stage is the router's own word.
/// `UserJob.stage` is the one place the contract has for it.
pub fn wait_stage(update: &Progress) -> Option<String> {
    match update.state {
        JobState::Queued => Some(update.ahead.map_or_else(|| "queued".to_string(), |ahead| format!("queued:{ahead}"))),
        JobState::Loading => Some("loading".to_string()),
        JobState::Running => None,
    }
}

/// What a job that failed or was cut says, for the user.
pub fn fault_text(fault: &JobFault) -> String {
    match fault {
        JobFault::Cancelled => "cancelled".to_string(),
        JobFault::TimedOut => "AI-Router's job took too long".to_string(),
        JobFault::Router(error) => error_text(error),
        JobFault::Failed { code } => failure_text(code),
        JobFault::TooLarge { name } => format!("the output {name} is larger than its limit"),
        JobFault::NotWhatItSays { name } => format!("the output {name} is not what it says it is"),
        JobFault::WrongSize { name } => format!("the output {name} is not the size the job said"),
        JobFault::Disk => "failed to read the input or to write the output".to_string(),
        JobFault::Refused(said) => said.clone(),
    }
}

/// One work's dealings with the router: its job, in the job's class.
pub struct Remote<'a> {
    run: &'a JobRun,
    router: &'a RouterClient,
    class: LeaseClass,
}

/// The sink of a user's job: the stage and the progress are the framework's
/// job's, each output goes where the work says.
struct UserSink<'a, F> {
    run: &'a JobRun,
    from: f32,
    span: f32,
    place: F,
}

impl<F: FnMut(&OutputHead) -> Option<(PathBuf, Expect)>> JobSink for UserSink<'_, F> {
    /// The work has left this app's queue before it asks (`JobRun::running`);
    /// what the router is doing is the stage: its own word while it runs, and a
    /// code of the screen's while it waits ([`wait_stage`]).
    fn progress(&mut self, update: &Progress) {
        self.run.stage(wait_stage(update).or_else(|| update.stage.clone()).unwrap_or_else(|| "working".to_string()));
        if let Some(fraction) = update.fraction {
            self.run.progress(self.from + fraction as f32 * self.span);
        }
    }

    fn open(&mut self, head: &OutputHead) -> Result<Option<Place>, JobFault> {
        let Some((path, expect)) = (self.place)(head) else { return Ok(None) };
        let file = std::fs::File::create(&path).map_err(|_| JobFault::Disk)?;
        Ok(Some(Place { file, path, cap: expect.max_bytes, shape: Some(expect.shape) }))
    }
}

impl<'a> Remote<'a> {
    pub fn new(run: &'a JobRun, router: &'a RouterClient, class: LeaseClass) -> Self {
        Self { run, router, class }
    }

    /// The job `request` (in this job's class unless it names one) run to its
    /// end: `input` goes in the request; its state is the framework's job's
    /// stage, its progress is `from + progress * span` (percent); `place` says
    /// where each output goes (`None`: it is left out). A cancel ends the job at
    /// the router. The outputs are written when this returns, and the warnings
    /// are the job's own.
    pub async fn job(
        &self,
        mut request: JobRequest,
        input: Option<(&Path, &str, &str)>,
        from: f32,
        span: f32,
        place: impl FnMut(&OutputHead) -> Option<(PathBuf, Expect)>,
    ) -> Result<router_jobs::Finished, String> {
        request.class.get_or_insert(self.class);
        if self.run.cancel().is_cancelled() {
            return Err("cancelled".to_string());
        }
        let input = input.map(|(path, filename, content_type)| InputFile { path, filename, content_type });
        let mut sink = UserSink { run: self.run, from, span, place };
        router_jobs::run(self.router, &request, input, &mut sink, JOB_MAX_WAIT, Some(self.run.cancel())).await.map_err(|fault| fault_text(&fault))
    }
}

#[cfg(test)]
mod tests {
    use super::super::fake_router::{Behavior, FakeRouter};
    use super::*;
    use ai_router_client::jobs::JobKind;

    fn a_run() -> (crate::common::scratch::ScratchPath, JobRun) {
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-router-job").unwrap();
        let run = JobRun::detached(dir.path().join("out"));
        (dir, run)
    }

    /// A router that is not there is told in words, and the job is asked for
    /// nothing more; the code of a refusal is the user's reason.
    #[tokio::test]
    async fn a_router_that_is_away_or_refuses_is_told_in_words() {
        let (dir, run) = a_run();
        let to = dir.path().join("o");
        let want = |_: &OutputHead| Some((to.clone(), Expect::new(OutputShape::Audio, 1 << 20)));
        let away = RouterClient::of(&crate::common::http::Clients::new(None).unwrap().ai, "http://127.0.0.1:9", "air_x").unwrap();
        let error = Remote::new(&run, &away, LeaseClass::UserJob).job(JobRequest::new(JobKind::Music), None, 0.0, 100.0, want).await.unwrap_err();
        assert_eq!(error, "AI-Router did not answer");

        let router = FakeRouter::start().await;
        let client = router.client();
        for (code, said) in [("model_down", "The AI engine is down"), ("jobs_not_allowed", "AI-Router does not let this app ask for jobs"), ("invalid_params", "AI-Router refused the job (invalid_params)")] {
            router.set(Behavior { refuse_jobs: Some((400, code)), ..Behavior::default() });
            let error = Remote::new(&run, &client, LeaseClass::UserJob).job(JobRequest::new(JobKind::Music), None, 0.0, 100.0, want).await.unwrap_err();
            assert_eq!(error, said);
        }
        assert_eq!(failure_text("router_restarted"), "AI-Router restarted while the job was running");
        assert_eq!(failure_text("something_new"), "AI-Router's job failed (something_new)");
    }

    /// A job that waits says so in codes: queued with how many are ahead, loading.
    #[test]
    fn a_job_that_waits_has_a_stage_code() {
        let waiting = |state, ahead| wait_stage(&Progress { state, stage: Some("queued".to_string()), fraction: None, ahead });
        assert_eq!(waiting(JobState::Queued, Some(3)).as_deref(), Some("queued:3"));
        assert_eq!(waiting(JobState::Queued, None).as_deref(), Some("queued"));
        assert_eq!(waiting(JobState::Loading, None).as_deref(), Some("loading"));
        assert_eq!(waiting(JobState::Running, None), None, "a running job's stage is the router's word");
    }

    /// A job that waits in the router's queue first still gives its outputs, and
    /// an output the work does not ask for is left out.
    #[tokio::test]
    async fn a_job_that_waits_first_gives_the_outputs_asked_for() {
        let router = FakeRouter::start().await;
        router.set(Behavior { states: vec![serde_json::json!({"type": "progress", "state": "queued", "ahead": 2})], polls_to_finish: 2, ..Behavior::default() });
        let (dir, run) = a_run();
        let to = dir.path().join("o.wav");
        let client = router.client();
        let done = Remote::new(&run, &client, LeaseClass::UserJob)
            .job(JobRequest::new(JobKind::Separation), None, 10.0, 80.0, |head| (head.name == "vocals.wav").then(|| (to.clone(), Expect::new(OutputShape::Audio, 1 << 20))))
            .await
            .unwrap();
        assert_eq!(done.outputs.len(), 1);
        assert!(to.exists());
    }
}
