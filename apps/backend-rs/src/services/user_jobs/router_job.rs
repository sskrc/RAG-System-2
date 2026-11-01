//! A user's job run on AI-Router (file-jobs-on-ai-router-2026-11-01.md, step
//! C4): what the kinds that need an AI engine share.
//!
//! The engines, and the order they are given the GPU in, are AI-Router's.
//! This app puts what a job reads in the router's store (a recording cut and
//! shrunk by its own ffmpeg, a picture), asks for the job (`POST /v1/jobs`),
//! asks how far it is, and takes each output from the store into its own
//! file; the file's place in a folder, the job's row and its news, the
//! limits and the cancel stay the framework's (`super`). A cancel is the
//! router's job deleted, which stops the engine's work.
//!
//! What a job put in the router's store (its input, the job and so its
//! outputs) is taken out again when its work ends, whichever way it ends
//! ([`Remote::clear`]): the store is small and keeps only what is being
//! worked on (ai-router-2026-11-01.md section 8).
//!
//! The class a job is asked for is the chat's when a turn waits for it
//! (`beside_turn`: `interactive`), a user's job otherwise. The router orders
//! the GPU; this app holds no group for it, so a chat turn that waits for a job
//! inside its turn is not kept waiting by a claim of the turn's own
//! (chat-jobs-beside-turn-2026-11-01.md).

use super::{output_check, JobRun};
use ai_router_client::files::StoredFile;
use ai_router_client::jobs::{Job, JobOutput, JobRequest, JobState};
use ai_router_client::{CallOptions, LeaseClass, RouterClient};
use crate::common::ai_service_client::OutputShape;
use parking_lot::Mutex;
use std::path::Path;
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;

/// The router the settings name, to give a job to; none when no address or no
/// token is set (an app with no AI features).
pub fn router_of(app: &crate::services::context::AppContext) -> Option<RouterClient> {
    let settings = app.settings.current();
    RouterClient::of(&app.clients, &settings.ai_router_url, &settings.ai_router_token)
}

/// The router's row of the engine `service` (the name of a row's service in
/// the endpoint table: `music-gen`, `yue2-turbo`, ...) that a job is asked to
/// run on: one the router found up, else one it has not asked yet, else any.
/// `None` when the router has not said what it has (the job names no row, and
/// the router takes the first it can use); an error when it said and has no
/// row of that engine.
pub fn row_of(app: &crate::services::context::AppContext, service: &str) -> Result<Option<String>, super::StartError> {
    use ai_router_client::Reach;
    let state = app.liveness.router();
    let Some(capabilities) = state.capabilities() else {
        return Ok(None);
    };
    let rows: Vec<_> = capabilities.rows.iter().filter(|row| row.service == service).collect();
    let best = [Reach::Up, Reach::Unknown, Reach::Down].into_iter().find_map(|reach| rows.iter().find(|row| row.state == reach));
    match best {
        Some(row) => Ok(Some(row.id.clone())),
        None => Err(super::StartError::Failed(format!("AI-Router has no engine {service} for this app"))),
    }
}

/// The jobs the router still has of this app, removed: the previous run's,
/// whose outputs nobody will take (the app's table of jobs is in memory), and
/// which would keep an engine busy for as long as they run. Best effort: a
/// router that does not answer is not waited for.
pub async fn remove_left_jobs(router: RouterClient) {
    // Only those made before this run: a job a user starts while this is
    // asking is theirs and stays.
    let started = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |since| since.as_secs() as i64);
    let jobs = match router.jobs().await {
        Ok(jobs) => jobs,
        Err(error) => {
            tracing::debug!(%error, "AI-Router's jobs of the previous run were not looked at");
            return;
        }
    };
    let mut removed = 0;
    for job in jobs.into_iter().filter(|job| job.created_at < started) {
        if router.delete_job(&job.id).await.is_ok() {
            removed += 1;
        }
    }
    if removed > 0 {
        tracing::info!(removed, "AI-Router: removed the jobs the previous run left");
    }
}

/// Give a work the `run` of one that deals with the router: `on_router` is
/// the work, and what it put in the router's store is taken out at the end,
/// however it ends. The work holds `router` and `beside_turn`.
macro_rules! runs_on_router {
    ($work:ty) => {
        impl $work {
            pub(super) async fn run(self, run: &super::JobRun) -> Result<(), String> {
                let remote = super::router_job::Remote::new(run, &self.router, self.beside_turn);
                let made = self.on_router(run, &remote).await;
                remote.clear().await;
                made
            }
        }
    };
}
pub(super) use runs_on_router;

/// How often a running job is asked about.
const POLL_INTERVAL: Duration = Duration::from_secs(1);
/// How many answers in a row may fail before the job is given up (the router
/// restarting, a network that drops for a while).
const POLL_FAILURES_MAX: u32 = 60;
/// The longest a job may take, queued and running, before it is deleted: an
/// engine that says `running` for ever would hold the user's place for as long.
const JOB_MAX_WAIT: Duration = Duration::from_secs(3 * 3600);
/// How many times the router is asked to delete what a job put there.
const CLEAR_TRIES: u32 = 3;

/// What a fetched output is looked at for, beyond its first bytes. The
/// router has checked it; it is still a machine on the network
/// (docs/ai-service-protocols.md, "形の確かめ").
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OutputCheck {
    None,
    /// A PNG that decodes, no larger than `max_side` either way.
    Picture { max_side: u32 },
    /// Audio that ffmpeg decodes to its end, no longer than `max_seconds`.
    Sound { max_seconds: u32 },
}

/// What a job's output is expected to be.
#[derive(Debug, Clone, Copy)]
pub struct Expect {
    pub shape: OutputShape,
    pub max_bytes: u64,
    pub check: OutputCheck,
}

impl Expect {
    /// An output of `shape` within `max_bytes`, taken as it is.
    pub fn new(shape: OutputShape, max_bytes: u64) -> Self {
        Self { shape, max_bytes, check: OutputCheck::None }
    }
}

/// The class a job is asked for: the chat's while a turn waits for it.
pub fn class_of(beside_turn: bool) -> LeaseClass {
    if beside_turn {
        LeaseClass::Interactive
    } else {
        LeaseClass::UserJob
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
            "files_full" | "file_too_large" => "AI-Router has no room for the files",
            "restarted" => "AI-Router restarted while the job was running",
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

/// One work's dealings with the router: what it put there, to take away at
/// the end.
pub struct Remote<'a> {
    run: &'a JobRun,
    router: &'a RouterClient,
    class: LeaseClass,
    /// The ids of the files and the jobs the work put in the router's store.
    held: Mutex<Held>,
}

#[derive(Default)]
struct Held {
    files: Vec<String>,
    jobs: Vec<String>,
}

impl<'a> Remote<'a> {
    pub fn new(run: &'a JobRun, router: &'a RouterClient, beside_turn: bool) -> Self {
        Self { run, router, class: class_of(beside_turn), held: Mutex::new(Held::default()) }
    }

    /// The options of a call of the service API made for this job.
    pub fn options(&self) -> CallOptions {
        CallOptions::class(self.class)
    }

    fn cancelled(&self) -> Result<(), String> {
        if self.run.cancel().is_cancelled() {
            Err("cancelled".to_string())
        } else {
            Ok(())
        }
    }

    /// The file at `path` put in the router's store, named `name`, streamed
    /// from the disk. A cancel breaks the upload, which leaves nothing there.
    pub async fn upload(&self, path: &Path, name: &str) -> Result<StoredFile, String> {
        let file = tokio::fs::File::open(path).await.map_err(|error| format!("could not read the input: {error}"))?;
        let length = file.metadata().await.map_err(|error| format!("could not read the input: {error}"))?.len();
        let body = reqwest::Body::wrap_stream(tokio_util::io::ReaderStream::new(file));
        let sent = tokio::select! {
            sent = self.router.upload_file_body(name, length, body) => sent,
            _ = self.run.cancel().cancelled() => return Err("cancelled".to_string()),
        };
        let stored = sent.map_err(|error| error_text(&error))?;
        self.held.lock().files.push(stored.id.clone());
        Ok(stored)
    }

    /// The job `request` asked for (in this job's class unless it names one)
    /// and followed to its end: its state is the framework's job's stage, its
    /// progress is `from + progress * span` (percent). A cancel deletes the
    /// router's job. The finished job, with its outputs.
    pub async fn job(&self, mut request: JobRequest, from: f32, span: f32) -> Result<Job, String> {
        request.class.get_or_insert(self.class);
        self.cancelled()?;
        // The job is asked for to its answer and not dropped on a cancel: the
        // answer holds the id, and a request dropped after the router made the
        // job would leave a job nothing can name (ai-router-job-cancel-race-2026-11-01.md).
        let created = self.router.create_job(&request).await.map_err(|error| error_text(&error))?;
        let id = created.id.clone();
        self.held.lock().jobs.push(id.clone());
        let started = Instant::now();
        let mut failures = 0;
        let mut job = created;
        loop {
            if self.run.cancel().is_cancelled() {
                self.delete_job(&id).await;
                return Err("cancelled".to_string());
            }
            // The work has left this app's queue before it asks (`JobRun::running`);
            // what the router is doing is the stage.
            match job.state {
                JobState::Done => return Ok(job),
                JobState::Failed => return Err(failure_text(job.error.as_ref().map_or("", |error| error.code.as_str()))),
                JobState::Running => self.run.stage(job.stage.clone().unwrap_or_else(|| "working".to_string())),
                JobState::Queued => self.run.stage(job.stage.clone().unwrap_or_else(|| "queued".to_string())),
            }
            if let Some(progress) = job.progress {
                self.run.progress(from + progress as f32 * span);
            }
            if started.elapsed() > JOB_MAX_WAIT {
                self.delete_job(&id).await;
                return Err("AI-Router's job took too long".to_string());
            }
            tokio::select! {
                _ = tokio::time::sleep(POLL_INTERVAL) => {}
                _ = self.run.cancel().cancelled() => continue,
            }
            match self.router.job(&id).await {
                Ok(next) => {
                    failures = 0;
                    job = next;
                }
                Err(error) if error.code() == Some("job_not_found") => return Err("The job is gone from AI-Router (it was restarted?)".to_string()),
                Err(error) => {
                    failures += 1;
                    if failures >= POLL_FAILURES_MAX || (!error.is_temporary() && !error.is_unreachable()) {
                        return Err(error_text(&error));
                    }
                }
            }
        }
    }

    /// The output `output` of a finished job taken to `path`: only while it
    /// stays within `expect.max_bytes`, is what it says it is, and (for a
    /// picture or a sound) is looked at. Nothing is left on a failure.
    pub async fn fetch(&self, output: &JobOutput, expect: Expect, path: &Path) -> Result<u64, String> {
        self.fetch_file(&output.file_id, &output.name, output.bytes, expect, path).await
    }

    /// A file of the router's store (`file_id`, said to be `bytes` long) taken
    /// to `path`, as [`Self::fetch`] takes an output.
    pub async fn fetch_file(&self, file_id: &str, name: &str, bytes: u64, expect: Expect, path: &Path) -> Result<u64, String> {
        let fetched = tokio::select! {
            fetched = self.fetch_into(file_id, name, bytes, expect, path) => fetched,
            _ = self.run.cancel().cancelled() => Err("cancelled".to_string()),
        };
        let checked = match fetched {
            Ok(bytes) => tokio::select! {
                looked = output_check::look(expect.check, path) => looked.map(|()| bytes),
                _ = self.run.cancel().cancelled() => Err("cancelled".to_string()),
            },
            Err(error) => Err(error),
        };
        if checked.is_err() {
            let _ = tokio::fs::remove_file(path).await;
        }
        checked
    }

    async fn fetch_into(&self, file_id: &str, name: &str, bytes: u64, expect: Expect, path: &Path) -> Result<u64, String> {
        if bytes > expect.max_bytes {
            return Err(format!("the output {name} is larger than its limit"));
        }
        let mut response = self.router.file_content_response(file_id).await.map_err(|error| error_text(&error))?;
        if response.content_length().is_some_and(|length| length != bytes) {
            return Err(format!("the output {name} is not the size the job said"));
        }
        let content_type = response.headers().get(reqwest::header::CONTENT_TYPE).and_then(|value| value.to_str().ok()).unwrap_or_default().to_string();
        let mut file = tokio::fs::File::create(path).await.map_err(|error| format!("failed to write the output: {error}"))?;
        let (mut written, mut head) = (0u64, Vec::with_capacity(16));
        while let Some(chunk) = response.chunk().await.map_err(|_| "AI-Router did not finish the output".to_string())? {
            written += chunk.len() as u64;
            if written > bytes {
                return Err(format!("the output {name} is larger than the job said"));
            }
            if head.len() < 16 {
                head.extend_from_slice(&chunk[..chunk.len().min(16 - head.len())]);
            }
            file.write_all(&chunk).await.map_err(|error| format!("failed to write the output: {error}"))?;
        }
        file.flush().await.map_err(|error| format!("failed to write the output: {error}"))?;
        if written != bytes {
            return Err(format!("the output {name} is not the size the job said"));
        }
        if !expect.shape.accepts(&content_type, &head) {
            return Err(format!("the output {name} is not what it says it is"));
        }
        Ok(written)
    }

    /// The file `id` of the router's store is this work's to take out at the
    /// end (a picture a call kept there).
    pub fn adopt_file(&self, id: &str) {
        self.held.lock().files.push(id.to_string());
    }

    async fn delete_job(&self, id: &str) {
        for attempt in 0..CLEAR_TRIES {
            match self.router.delete_job(id).await {
                Ok(()) => break,
                Err(error) if error.code() == Some("job_not_found") => break,
                Err(error) if attempt + 1 < CLEAR_TRIES => {
                    tracing::warn!(job = %self.run.id(), %error, "AI-Router's job could not be deleted; trying again");
                    tokio::time::sleep(Duration::from_secs(2)).await;
                }
                Err(error) => tracing::warn!(job = %self.run.id(), %error, "AI-Router's job was not deleted (it is removed when its time is out)"),
            }
        }
        self.held.lock().jobs.retain(|held| held != id);
    }

    /// Everything the work put in the router's store, taken out: the jobs
    /// (with their outputs) and the input files. Best effort: what is left
    /// is removed by the router when its time is out.
    pub async fn clear(&self) {
        let (jobs, files) = {
            let mut held = self.held.lock();
            (std::mem::take(&mut held.jobs), std::mem::take(&mut held.files))
        };
        for id in jobs {
            self.delete_job(&id).await;
        }
        for id in files {
            match self.router.delete_file(&id).await {
                Ok(()) => {}
                Err(error) if error.code() == Some("file_not_found") => {}
                Err(error) => tracing::warn!(job = %self.run.id(), %error, "a file was not taken out of AI-Router (it is removed when its time is out)"),
            }
        }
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

    async fn until(what: &str, mut done: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(30);
        while !done() {
            assert!(Instant::now() < deadline, "{what}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// A cancel that comes while the router is still answering the request for
    /// a job does not leave the job it made: the answer is waited for (it holds
    /// the id), and the job is deleted (ai-router-job-cancel-race-2026-11-01.md).
    #[tokio::test]
    async fn a_cancel_while_the_router_answers_deletes_the_job_it_made() {
        let router = FakeRouter::start().await;
        router.set(Behavior { hold_job_answer: true, ..Behavior::default() });
        let (_dir, run) = a_run();
        let client = router.client();
        let remote = Remote::new(&run, &client, false);
        let asked = remote.job(JobRequest::new(JobKind::Music), 0.0, 100.0);
        let cancelling = async {
            router.job_made().await;
            run.cancel().cancel();
            router.release();
        };
        let (answer, ()) = tokio::join!(asked, cancelling);
        assert_eq!(answer.unwrap_err(), "cancelled");
        until("the router's job was never deleted", || router.jobs() == 0).await;
        assert_eq!(router.deleted_jobs().len(), 1);
    }

    /// Everything the work put in the router's store goes at the end, and what
    /// was already deleted is not an error.
    #[tokio::test]
    async fn what_the_work_put_there_is_taken_out_at_the_end() {
        let router = FakeRouter::start().await;
        let (dir, run) = a_run();
        let input = dir.path().join("in.wav");
        std::fs::write(&input, crate::common::ai_service_client::mock::wav_bytes(100)).unwrap();
        let client = router.client();
        let remote = Remote::new(&run, &client, false);
        let stored = remote.upload(&input, "in.wav").await.unwrap();
        let mut request = JobRequest::new(JobKind::Separation);
        request.input_file_id = Some(stored.id.clone());
        let job = remote.job(request, 0.0, 100.0).await.unwrap();
        assert_eq!(job.outputs.len(), 2);
        assert_eq!((router.jobs(), router.files()), (1, 3));
        client.delete_job(&job.id).await.unwrap();
        remote.clear().await;
        assert_eq!((router.jobs(), router.files()), (0, 0));
    }

    /// A router that is not there is told in words, and the job is asked for
    /// nothing more; the code of a refusal is the user's reason.
    #[tokio::test]
    async fn a_router_that_is_away_or_refuses_is_told_in_words() {
        let (_dir, run) = a_run();
        let away = RouterClient::of(&crate::common::http::Clients::new(None).unwrap(), "http://127.0.0.1:9", "air_x").unwrap();
        let error = Remote::new(&run, &away, false).job(JobRequest::new(JobKind::Music), 0.0, 100.0).await.unwrap_err();
        assert_eq!(error, "AI-Router did not answer");

        let router = FakeRouter::start().await;
        let client = router.client();
        for (code, said) in [("model_down", "The AI engine is down"), ("files_full", "AI-Router has no room for the files"), ("invalid_params", "AI-Router refused the job (invalid_params)")] {
            router.set(Behavior { refuse_jobs: Some((400, code)), ..Behavior::default() });
            let error = Remote::new(&run, &client, false).job(JobRequest::new(JobKind::Music), 0.0, 100.0).await.unwrap_err();
            assert_eq!(error, said);
        }
        assert_eq!(failure_text("restarted"), "AI-Router restarted while the job was running");
        assert_eq!(failure_text("something_new"), "AI-Router's job failed (something_new)");
    }

    /// The jobs the previous run left are removed at the start.
    #[tokio::test]
    async fn the_jobs_the_previous_run_left_are_removed() {
        let router = FakeRouter::start().await;
        let client = router.client();
        for _ in 0..2 {
            client.create_job(&JobRequest::new(JobKind::Music)).await.unwrap();
        }
        assert_eq!(router.jobs(), 2);
        remove_left_jobs(client).await;
        assert_eq!(router.jobs(), 0);
        let away = RouterClient::of(&crate::common::http::Clients::new(None).unwrap(), "http://127.0.0.1:9", "air_x").unwrap();
        remove_left_jobs(away).await;
    }

    /// The router's row a job is asked to run on is that of the engine the app's
    /// row names: one found up before one not asked yet before one down; none
    /// named when the router has not said what it has; an error when it said it
    /// has none of that engine.
    #[tokio::test]
    async fn the_routers_row_is_of_the_engine_the_apps_row_names() {
        use crate::services::ai_router::RouterState;
        let state = crate::api::test_support::test_state();
        assert_eq!(row_of(&state, "music-gen").unwrap(), None, "the router has not said what it has");
        let row = |id: &str, service: &str, state: &str| serde_json::json!({"id": id, "service": service, "kind": "music", "state": state, "external": false});
        let said: ai_router_client::Capabilities = serde_json::from_value(serde_json::json!({
            "router": {"version": "0.1.0"},
            "token": {"id": "t", "name": "rag-system", "default_class": "interactive", "max_class": "batch",
                      "classes": ["interactive", "user_job", "batch"], "concurrency": {"interactive": 4, "user_job": 2, "batch": 2},
                      "rate_per_minute": 600, "external_providers": false, "files_bytes": 1, "files_ttl_seconds": 3600},
            "services": [], "bundles": [], "tools": {"providers": {}, "off": []},
            "rows": [row("a", "music-gen", "down"), row("b", "music-gen", "up"), row("c", "yue2-turbo", "unknown"), row("d", "yue2-turbo", "down")],
        }))
        .unwrap();
        state.liveness.set_router(RouterState::answered("http://router", said));
        assert_eq!(row_of(&state, "music-gen").unwrap().as_deref(), Some("b"));
        assert_eq!(row_of(&state, "yue2-turbo").unwrap().as_deref(), Some("c"));
        assert!(row_of(&state, "kokoro").is_err(), "it has no such engine for this app");
    }
}
