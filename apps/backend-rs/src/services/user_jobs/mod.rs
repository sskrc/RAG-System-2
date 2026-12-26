//! What a user starts and waits for — a conversion, an upscale, a heavy AI
//! service's job (stems, images, music) — in one framework
//! (architecture-review-user-jobs-2026-10-18.md AR-50).
//!
//! The two had a manager, six routes, a start from the chat and a provider in
//! the frontend each, and what was fixed in one did not reach the other: the
//! cancel that waits for the tool to end (PA-99), the limits per user
//! (SD-19), the download's header (SR-55). The framework owns the job: its
//! row and its news, the limits, the cancel, the output taken into the
//! folder or kept for download, the failure in the app's log, the hourly
//! sweep. A kind is its work ([`Work`]): what it reads, how it makes the
//! outputs, what it says while it runs. The API and the chat start a job with
//! the same [`start_job`].
//!
//! A job makes one file or several (a separation's stems, a generation's
//! images: chat-features-2026-10-22.md S). Its names are known when it
//! starts, and each output is taken in on its own through
//! `FileOps::create_unique`; nothing is zipped.

pub mod background_removal;
pub mod conversion;
pub mod dubbing;
pub mod conversion_advanced;
#[cfg(test)]
pub(crate) mod fake_router;
pub mod router_job;
pub mod separation;
pub mod upscale;

use parking_lot::Mutex;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio_util::sync::CancellationToken;

/// The jobs' working directories (`$RAG_DATA_DIR/tmp/user-jobs/<id>/`):
/// outputs as large as their sources (and an upscale's sixteen times the
/// pixels), on the data disk, not the RAM-backed /tmp (PA-103).
pub const USER_JOBS_WORK_KIND: &str = "user-jobs";

/// How long a finished job, and an output nobody downloaded, is kept.
const RETENTION: Duration = Duration::from_secs(24 * 3600);

/// How many jobs one user may have running or waiting, how many of them may
/// run at once (the rest wait for their own to end, holding nothing anyone
/// else waits for), and how many there may be in all. A user could start as
/// many as they liked, each holding a slot of the media gate for as long as
/// the video was long (security-review-2026-10-10.md SD-19).
const MAX_ACTIVE_JOBS_PER_USER: usize = 8;
const MAX_RUNNING_JOBS_PER_USER: usize = 2;
const MAX_ACTIVE_JOBS: usize = 64;

/// How often a running job kept for download is measured against what its owner may hold.
const HELD_LOOK_EVERY: Duration = Duration::from_secs(5);

// What the chat lists and follows of a job is the contract's (its test writes the
// TypeScript); what the app does with a kind is here.
pub use ai_contract::user_jobs::{JobKind, JobOutput, JobState, UserJob};

/// The source its log rows name for a job of `kind`.
fn source_of(kind: JobKind) -> crate::fsops::Source {
    match kind {
        JobKind::Conversion => crate::fsops::Source::Conversion,
        JobKind::Upscale => crate::fsops::Source::Upscale,
        JobKind::Separation => crate::fsops::Source::Separation,
        JobKind::Dubbing => crate::fsops::Source::Dubbing,
        JobKind::BackgroundRemoval => crate::fsops::Source::BackgroundRemoval,
    }
}

/// Why a job was not started.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StartError {
    /// Its kind is switched off.
    Disabled,
    /// The source, the folder: not there, or not the caller's to see.
    NotFound(&'static str),
    /// The caller may not write the folder the output goes into.
    Denied,
    /// The source is not something this kind reads.
    Unsupported(String),
    BadRequest(String),
    /// The user has as many running or waiting as they may.
    TooManyForUser,
    /// All users together do.
    Busy,
    /// The disk the output is written to has no room above the free-space
    /// floor (security-review-2026-10-12.md SE-59).
    DiskFull,
    /// What the user already holds for download, with what this job would
    /// add, is past what one user may hold (`user_job_downloads_max_bytes_per_user`).
    OutputQuota,
    Failed(String),
}

impl std::fmt::Display for StartError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            StartError::Disabled => write!(f, "This kind of job is switched off"),
            StartError::NotFound(what) => write!(f, "{what}"),
            StartError::Denied => write!(f, "Write access denied"),
            StartError::Unsupported(message) | StartError::BadRequest(message) | StartError::Failed(message) => {
                write!(f, "{message}")
            }
            StartError::TooManyForUser => write!(
                f,
                "Too many jobs of yours are running or waiting (at most {MAX_ACTIVE_JOBS_PER_USER}); wait for one to finish or cancel one"
            ),
            StartError::Busy => write!(f, "The server has as many jobs running or waiting as it takes; try again later"),
            StartError::DiskFull => write!(f, "Not enough free disk space"),
            // Both languages: the screens show this as it is.
            StartError::OutputQuota => write!(
                f,
                "ダウンロード用に抱えられる出力の上限に達しています。出力を保存するか、終わったジョブを消してからやり直してください / \
                 You are holding as much output for download as one user may; download or remove finished jobs and try again"
            ),
        }
    }
}

/// What a kind does: reads its source, writes the outputs where the job says
/// ([`JobRun::outputs`]), says how far it is, and stops on the job's cancel
/// (killing and waiting for its tools before it returns, PA-99).
pub enum Work {
    Conversion(conversion::Conversion),
    Upscale(upscale::Upscale),
    /// A recording's stems, in the user's format (`separation`).
    Separation(Box<separation::Separation>),
    /// The instrumental of a video's sound, a minute at a time.
    Dubbing(Box<dubbing::Dubbing>),
    /// A picture with its background taken away (`background-removal`).
    BackgroundRemoval(background_removal::BackgroundRemoval),
}

impl Work {
    fn kind(&self) -> JobKind {
        match self {
            Work::Conversion(_) => JobKind::Conversion,
            Work::Upscale(_) => JobKind::Upscale,
            Work::Separation(_) => JobKind::Separation,
            Work::Dubbing(_) => JobKind::Dubbing,
            Work::BackgroundRemoval(_) => JobKind::BackgroundRemoval,
        }
    }

    /// About what the outputs take on the data disk: the source's bytes for
    /// a kind that makes a file like its source, the work's own estimate
    /// otherwise.
    fn expected_bytes(&self) -> u64 {
        let source_bytes = |path: &Path| std::fs::metadata(path).map(|meta| meta.len()).unwrap_or(0);
        match self {
            Work::Conversion(work) => source_bytes(work.source.path()),
            Work::Upscale(work) => source_bytes(work.source.path()),
            Work::Separation(work) => work.expected_bytes(),
            Work::Dubbing(work) => work.expected_bytes(),
            // A PNG with an alpha channel: about four bytes a pixel, more than a compressed source.
            Work::BackgroundRemoval(work) => source_bytes(work.source.path()).saturating_mul(4),
        }
    }

    /// What its start row says of it.
    fn describe(&self) -> String {
        match self {
            Work::Conversion(work) => work.target.describe(),
            Work::Upscale(work) => format!("Model: {}", work.model_id),
            Work::Separation(work) => work.describe(),
            Work::Dubbing(work) => work.describe(),
            Work::BackgroundRemoval(_) => "Background removal".to_string(),
        }
    }

    async fn run(self, run: &JobRun) -> Result<(), String> {
        match self {
            Work::Conversion(work) => work.run(run).await,
            Work::Upscale(work) => work.run(run).await,
            Work::Separation(work) => work.run(run).await,
            Work::Dubbing(work) => work.run(run).await,
            Work::BackgroundRemoval(work) => work.run(run).await,
        }
    }
}

/// Where the outputs go: into the folder `parent_ino` under `names` (each
/// the first free name like it), or kept for download under them.
pub struct Output {
    pub names: Vec<String>,
    pub parent_ino: u64,
    pub save: bool,
}

impl Output {
    /// One file, named `name`.
    pub fn one(name: String, parent_ino: u64, save: bool) -> Self {
        Self { names: vec![name], parent_ino, save }
    }
}

struct Entry {
    job: UserJob,
    owner_uid: u32,
    cancel: CancellationToken,
    /// The job's working directory; each output is `dir/<its name>` until it
    /// is taken in.
    dir: PathBuf,
    /// The outputs its work did not make after all (one of a pair of songs
    /// the engine failed), by their place: the job completes with the rest.
    forgone: Vec<usize>,
    /// What it is counted for toward its owner's downloads: what the work
    /// was admitted to write (its `expected_bytes`), more once it has written
    /// more, and what it did write once it is finished.
    expected: u64,
}

/// The jobs, and the news of their changes.
struct Table {
    entries: Mutex<HashMap<String, Entry>>,
    /// Every change of a job, with its owner: an event stream reads its own.
    news: tokio::sync::broadcast::Sender<(u32, UserJob)>,
    /// The owner's other screens, which show a job they did not start without a stream of their
    /// own (a browser holds few connections to one server): told when a job begins, when its state
    /// or stage changes, and at each tenth of its progress (live-sync-tail-2026-12-15.md T3).
    user_news: crate::common::user_news::UserNews,
}

/// Whether the change from `before` to `after` is one the owner's other screens are told of.
fn worth_telling(before: &UserJob, after: &UserJob) -> bool {
    let tenth = |job: &UserJob| (job.progress / 10.0).floor() as i64;
    before.state != after.state || before.stage != after.stage || tenth(before) != tenth(after)
}

impl Table {
    fn new() -> Self {
        Self { entries: Mutex::new(HashMap::new()), news: tokio::sync::broadcast::channel(256).0, user_news: Default::default() }
    }

    fn update(&self, id: &str, change: impl FnOnce(&mut UserJob)) {
        let changed = {
            let mut entries = self.entries.lock();
            let Some(entry) = entries.get_mut(id) else { return };
            let before = entry.job.clone();
            change(&mut entry.job);
            (entry.job != before).then(|| (entry.owner_uid, entry.job.clone(), worth_telling(&before, &entry.job)))
        };
        if let Some((owner_uid, job, tell)) = changed {
            if tell {
                self.user_news.jobs(owner_uid);
            }
            let _ = self.news.send((owner_uid, job));
        }
    }

    /// The outputs of job `id` its work did not make.
    fn forgone(&self, id: &str) -> Vec<usize> {
        self.entries.lock().get(id).map(|entry| entry.forgone.clone()).unwrap_or_default()
    }

    /// The job `id` without the outputs its work did not make: what its owner
    /// is shown once it ends.
    fn drop_forgone(&self, id: &str) {
        let forgone = self.forgone(id);
        if forgone.is_empty() {
            return;
        }
        self.update(id, |job| {
            let mut index = 0;
            job.outputs.retain(|_| {
                let keep = !forgone.contains(&index);
                index += 1;
                keep
            });
        });
    }

    /// The name output `index` of job `id` has now.
    fn output_name(&self, id: &str, index: usize) -> Option<String> {
        self.entries.lock().get(id)?.job.outputs.get(index).map(|output| output.name.clone())
    }

    #[cfg(test)]
    fn job(&self, id: &str) -> Option<UserJob> {
        self.entries.lock().get(id).map(|entry| entry.job.clone())
    }
}

/// What a running work has of its job.
pub struct JobRun {
    id: String,
    table: Arc<Table>,
    /// The user's cancel.
    cancelled: CancellationToken,
    /// What stops the work: the user's cancel, or the framework's own stop (what the job
    /// wrote is past what its owner may hold), which is a failure and not a cancel.
    cancel: CancellationToken,
    dir: PathBuf,
    /// Where each output is written, in the order of the job's names.
    outputs: Vec<PathBuf>,
}

impl JobRun {
    fn new(id: String, table: Arc<Table>, cancel: CancellationToken, dir: PathBuf, names: &[String]) -> Self {
        let outputs = names.iter().map(|name| dir.join(name)).collect();
        Self { id, table, cancel: cancel.child_token(), cancelled: cancel, dir, outputs }
    }

    /// What stops the job: the work stops on it, its tools killed and waited
    /// for.
    pub fn cancel(&self) -> &CancellationToken {
        &self.cancel
    }

    /// Where the work writes what it makes: the first output, the one of a
    /// kind that makes one file.
    pub fn output(&self) -> &Path {
        self.outputs.first().map_or(self.dir.as_path(), PathBuf::as_path)
    }

    /// Where the work writes each of its outputs, in order.
    pub fn outputs(&self) -> &[PathBuf] {
        &self.outputs
    }

    /// The job's working directory.
    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    /// It has left the queue. A job that was cancelled meanwhile stays
    /// cancelled.
    pub fn running(&self, stage: impl Into<String>) {
        let stage = stage.into();
        self.table.update(&self.id, |job| {
            if job.state != JobState::Cancelled {
                job.state = JobState::Running;
                job.stage = Some(stage);
            }
        });
    }

    /// The output `index` is whole: it may be fetched before the job ends.
    pub fn output_ready(&self, index: usize) {
        self.table.update(&self.id, |job| {
            if let Some(output) = job.outputs.get_mut(index) {
                output.ready = true;
            }
        });
    }

    pub fn progress(&self, percent: f32) {
        self.table.update(&self.id, |job| job.progress = percent.clamp(0.0, 100.0));
    }

    /// The job will tell the user `code` (see [`UserJob::warnings`]), once.
    pub fn warn(&self, code: &str) {
        self.table.update(&self.id, |job| {
            if !job.warnings.iter().any(|warning| warning == code) {
                job.warnings.push(code.to_string());
            }
        });
    }

    pub fn stage(&self, stage: impl Into<String>) {
        let stage = stage.into();
        self.table.update(&self.id, |job| job.stage = Some(stage));
    }

}

#[cfg(test)]
impl JobRun {
    /// A run of no job, for a work run outside the framework (the tests):
    /// what it says goes nowhere.
    pub fn detached(output: PathBuf) -> Self {
        let dir = output.parent().map(Path::to_path_buf).unwrap_or_default();
        Self { outputs: vec![output], ..Self::new(String::new(), Arc::new(Table::new()), CancellationToken::new(), dir, &[]) }
    }
}

pub struct UserJobManager {
    table: Arc<Table>,
    /// Per user, the places for their jobs to run at once
    /// ([`MAX_RUNNING_JOBS_PER_USER`]).
    user_turns: Mutex<HashMap<u32, Arc<tokio::sync::Semaphore>>>,
    /// Where an output goes in: the owner's Write on the folder is asked
    /// again then, which can be hours after the request was checked (SC-37).
    files: Arc<crate::fsops::FileOps>,
    /// What ffmpeg answered when asked whether it writes a conversion's
    /// advanced settings.
    combinations: conversion_advanced::CombinationAnswers,
    /// Where the limit of what one user holds for download is read, as it
    /// stands when a job starts.
    settings: Arc<crate::stores::settings_store::SettingsStore>,
    /// Where the owner's other screens hear that a job began (`with_news`); nobody listens to the
    /// default one.
    news: crate::common::user_news::UserNews,
}

impl UserJobManager {
    pub fn new(files: Arc<crate::fsops::FileOps>, settings: Arc<crate::stores::settings_store::SettingsStore>) -> Self {
        Self {
            settings,
            table: Arc::new(Table::new()),
            user_turns: Mutex::new(HashMap::new()),
            files,
            combinations: Default::default(),
            news: Default::default(),
        }
    }

    /// Tell the owner's screens on `news` when a job of theirs begins and as it goes
    /// (live-sync-tail-2026-12-15.md T2). Before any job: the table is not shared yet.
    pub fn with_news(mut self, news: crate::common::user_news::UserNews) -> Self {
        Arc::get_mut(&mut self.table).expect("no job yet").user_news = news.clone();
        self.news = news;
        self
    }

    /// Start `work` for `owner_uid`, on `source_name` (none for a work that
    /// reads no file), making `output`.
    pub fn start(
        self: &Arc<Self>,
        owner_uid: u32,
        source_name: Option<String>,
        work: Work,
        output: Output,
    ) -> Result<UserJob, StartError> {
        if output.names.is_empty() {
            return Err(StartError::Failed("a job makes at least one file".to_string()));
        }
        // The outputs are written under the work directory, about as large as
        // the source. The floor is held before the job is made, as an
        // upload's is, and what the job is admitted for stays reserved until
        // its work is over, so the jobs waiting in the queue are not all
        // measured against the same free space. A work that grows past it is
        // stopped by its own look while it runs (SE-59).
        let expected = work.expected_bytes();
        let reserved = crate::common::disk_floor::admit_server_write(
            crate::common::scratch::work_dir(USER_JOBS_WORK_KIND),
            expected,
        )
        .map_err(|_| StartError::DiskFull)?;
        let kind = work.kind();
        let id = uuid::Uuid::new_v4().simple().to_string();
        let dir = crate::common::scratch::work_dir(USER_JOBS_WORK_KIND).join(&id);
        let cancel = CancellationToken::new();
        let job = UserJob {
            id: id.clone(),
            kind,
            state: JobState::Pending,
            error: None,
            progress: 0.0,
            stage: Some("queued".to_string()),
            created_at: now_seconds(),
            source_name,
            outputs: output.names.iter().map(|name| JobOutput { name: name.clone(), uuid: None, ready: false }).collect(),
            save_to_storage: output.save,
            warnings: Vec::new(),
        };
        {
            // The count and the insert under one lock, so that requests at
            // the same moment cannot each see room.
            let mut entries = self.table.entries.lock();
            let (mut all, mut mine) = (0, 0);
            for entry in entries.values().filter(|entry| !entry.job.state.is_over()) {
                all += 1;
                mine += usize::from(entry.owner_uid == owner_uid);
            }
            if mine >= MAX_ACTIVE_JOBS_PER_USER {
                return Err(StartError::TooManyForUser);
            }
            if all >= MAX_ACTIVE_JOBS {
                return Err(StartError::Busy);
            }
            if !output.save {
                let limit = self.settings.current().user_job_downloads_max_bytes_per_user;
                if limit != 0 && downloads_held(&entries, owner_uid).saturating_add(expected) > limit {
                    return Err(StartError::OutputQuota);
                }
            }
            std::fs::create_dir_all(&dir).map_err(|error| StartError::Failed(format!("the job's directory: {error}")))?;
            entries.insert(id.clone(), Entry { job: job.clone(), owner_uid, cancel: cancel.clone(), dir: dir.clone(), forgone: Vec::new(), expected });
        }
        let _ = self.table.news.send((owner_uid, job.clone()));
        // The owner's other screens, which did not start it, follow it too.
        self.news.jobs(owner_uid);
        // The owner reads this row: the name of what is made, not the server
        // path it is made from (SC-37).
        let _ = self.files.system().log_audit(
            crate::common::audit::AuditEntry::by(owner_uid, kind.as_str(), "start", output.names.join(", "))
                .gid(crate::fsops::actor::primary_gid(owner_uid))
                .detail(format!("Job ID: {id}, {}", work.describe())),
        );
        tracing::info!(job = %id, kind = kind.as_str(), uid = owner_uid, outputs = %output.names.join(", "), "a user job started");

        let turns = self
            .user_turns
            .lock()
            .entry(owner_uid)
            .or_insert_with(|| Arc::new(tokio::sync::Semaphore::new(MAX_RUNNING_JOBS_PER_USER)))
            .clone();
        let manager = self.clone();
        tokio::spawn(async move {
            // The user's own turn first: their jobs beyond
            // `MAX_RUNNING_JOBS_PER_USER` wait here (SD-19).
            let turn = tokio::select! {
                turn = turns.acquire_owned() => turn.ok(),
                _ = cancel.cancelled() => None,
            };
            let run = JobRun::new(id.clone(), manager.table.clone(), cancel.clone(), dir, &output.names);
            let result = match turn {
                Some(_turn) if output.save => work.run(&run).await,
                Some(_turn) => manager.run_within_limit(&run, owner_uid, expected, work.run(&run)).await,
                None => Err("cancelled".to_string()),
            };
            // The work is done with its source and with what it was
            // admitted to write; taking the output in is measured on its own.
            drop(reserved);
            manager.finish(&run, owner_uid, kind, output, result).await;
        });
        Ok(job)
    }

    /// `work`, the work of a job kept for download, stopped when what it
    /// writes takes its owner past what one user may hold: it was admitted for
    /// an estimate (`admitted`), and a small source can make a far larger
    /// output (project-review-fixes-2026-12-26.md).
    async fn run_within_limit(&self, run: &JobRun, owner_uid: u32, admitted: u64, work: impl std::future::Future<Output = Result<(), String>>) -> Result<(), String> {
        tokio::pin!(work);
        let past_limit = async {
            loop {
                tokio::time::sleep(HELD_LOOK_EVERY).await;
                if !self.within_limit(run, owner_uid, admitted, false).await {
                    return;
                }
            }
        };
        tokio::select! {
            result = &mut work => {
                result?;
                if self.within_limit(run, owner_uid, admitted, true).await {
                    return Ok(());
                }
            }
            _ = past_limit => {
                // The work kills its tools and waits for them before it returns.
                run.cancel.cancel();
                let _ = work.await;
            }
        }
        Err(StartError::OutputQuota.to_string())
    }

    /// Measure what the job wrote and count it for that much. Whether it may
    /// be kept: it wrote no more than it was admitted for, or its owner still
    /// holds no more than one user may.
    async fn within_limit(&self, run: &JobRun, owner_uid: u32, admitted: u64, finished: bool) -> bool {
        let dir = run.dir.clone();
        let written = tokio::task::spawn_blocking(move || directory_bytes(&dir)).await.unwrap_or(0);
        let limit = self.settings.current().user_job_downloads_max_bytes_per_user;
        let mut entries = self.table.entries.lock();
        if let Some(entry) = entries.get_mut(&run.id) {
            entry.expected = if finished { written } else { written.max(admitted) };
        }
        limit == 0 || written <= admitted || downloads_held(&entries, owner_uid) <= limit
    }

    /// The end of a job's work: the outputs taken in one by one, kept or
    /// removed, and the job's last state.
    async fn finish(&self, run: &JobRun, owner_uid: u32, kind: JobKind, output: Output, result: Result<(), String>) {
        let remove_dir = || {
            let _ = std::fs::remove_dir_all(run.dir());
        };
        if run.cancelled.is_cancelled() {
            // Its tools are killed and reaped by now; what they wrote goes.
            remove_dir();
            return;
        }
        let names = output.names.join(", ");
        let fail = |error: String| {
            self.files.ops_log().job_failure(kind.as_str(), owner_uid, &names, &error);
            self.table.update(&run.id, |job| {
                job.state = JobState::Failed;
                job.error = Some(error);
                job.stage = None;
            });
        };
        if let Err(error) = result {
            remove_dir();
            fail(error);
            return;
        }
        let forgone = self.table.forgone(&run.id);
        if forgone.len() >= output.names.len() {
            remove_dir();
            fail("no output was made".to_string());
            return;
        }
        if !output.save {
            tracing::info!(job = %run.id, "a user job finished (for download)");
            self.table.drop_forgone(&run.id);
            self.table.update(&run.id, |job| {
                job.state = JobState::Completed;
                job.progress = 100.0;
                job.stage = None;
            });
            return;
        }
        // The names the work left them (an output may have been named by
        // what it turned out to be).
        let kept: Vec<usize> = (0..output.names.len()).filter(|index| !forgone.contains(index)).collect();
        let names_now: Vec<String> =
            kept.iter().map(|&index| self.table.output_name(&run.id, index).unwrap_or_else(|| output.names[index].clone())).collect();
        let paths_now: Vec<PathBuf> = names_now.iter().map(|name| run.dir().join(name)).collect();
        if paths_now.iter().any(|path| !path.exists()) {
            remove_dir();
            fail("an output is missing".to_string());
            return;
        }
        // Each under the first free name of `out.wav`, `out_1.wav`, ...: an
        // output never takes the place of what is there. One that cannot go
        // in ends the job; those before it stay where they went.
        let ctx = crate::fsops::OpCtx::user(owner_uid, source_of(kind));
        for (&index, (path, name)) in kept.iter().zip(paths_now.iter().zip(&names_now)) {
            let written = self.files.create_unique(&ctx, output.parent_ino, name, crate::fsops::Origin::Spent(path)).await;
            match written {
                Ok(written) => {
                    tracing::info!(job = %run.id, ino = written.inode.id, name = %written.inode.name, "a user job's output was taken in");
                    self.table.update(&run.id, |job| {
                        if let Some(output) = job.outputs.get_mut(index) {
                            output.uuid = Some(written.inode.file_uuid.clone());
                            output.name = written.inode.name.clone();
                        }
                    });
                }
                Err(error) => {
                    use crate::common::fs_error::FsError;
                    remove_dir();
                    fail(match error {
                        FsError::NotFound => "The folder is gone".to_string(),
                        FsError::NotADirectory => "The destination is not a folder".to_string(),
                        FsError::Denied(_) => "Write access to the folder was taken away".to_string(),
                        other => format!("The output was not taken in: {other}"),
                    });
                    return;
                }
            }
        }
        remove_dir();
        self.table.drop_forgone(&run.id);
        self.table.update(&run.id, |job| {
            job.state = JobState::Completed;
            job.progress = 100.0;
            job.stage = None;
        });
    }

    /// The job `id`, when `uid` may see it: theirs, or anyone's for an
    /// admin. Unknown and foreign jobs are both `None`, so the ids of other
    /// users' jobs cannot be probed.
    pub fn get(&self, id: &str, uid: u32, admin: bool) -> Option<UserJob> {
        let entries = self.table.entries.lock();
        entries.get(id).filter(|entry| admin || entry.owner_uid == uid).map(|entry| entry.job.clone())
    }

    /// The jobs of `uid`, the oldest first.
    pub fn list(&self, uid: u32) -> Vec<UserJob> {
        let mut jobs: Vec<UserJob> = self
            .table
            .entries
            .lock()
            .values()
            .filter(|entry| entry.owner_uid == uid)
            .map(|entry| entry.job.clone())
            .collect();
        jobs.sort_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)));
        jobs
    }

    /// Every change of a job, with its owner.
    pub fn news(&self) -> tokio::sync::broadcast::Receiver<(u32, UserJob)> {
        self.table.news.subscribe()
    }

    /// Cancel a job still waiting or running. Its work kills its tools,
    /// waits for them and removes what they wrote; the job reads cancelled
    /// from now on.
    pub fn cancel(&self, id: &str) {
        let cancel = {
            let entries = self.table.entries.lock();
            match entries.get(id) {
                Some(entry) if !entry.job.state.is_over() => entry.cancel.clone(),
                _ => return,
            }
        };
        cancel.cancel();
        self.table.update(id, |job| {
            job.state = JobState::Cancelled;
            job.stage = None;
        });
        tracing::info!(job = id, "a user job was cancelled");
    }

    /// The output `index` of a finished job kept for download, and its name.
    pub fn download(&self, id: &str, index: usize) -> Option<(PathBuf, String)> {
        let entries = self.table.entries.lock();
        let entry = entries.get(id)?;
        let output = entry.job.outputs.get(index)?;
        // A finished job's, or one of a running job's outputs that says it is
        // whole (and, a cancelled job's, none).
        let served = match entry.job.state {
            JobState::Completed => true,
            JobState::Running => output.ready,
            _ => false,
        };
        (served && !entry.job.save_to_storage).then(|| (entry.dir.join(&output.name), output.name.clone()))
    }

    /// Every hour, the jobs finished more than a day ago and what is left of
    /// them, and the directories no job names. (The previous run's are
    /// cleared at the start: `app::startup`.)
    pub async fn run_cleanup(self: Arc<Self>) {
        let mut every = tokio::time::interval(Duration::from_secs(3600));
        loop {
            every.tick().await;
            // The directories removed can hold gigabytes: off the async workers.
            let manager = self.clone();
            let _ = tokio::task::spawn_blocking(move || manager.sweep(now_seconds())).await;
        }
    }

    fn sweep(&self, now: u64) {
        let retention = RETENTION.as_secs();
        let (stale, known): (Vec<PathBuf>, std::collections::HashSet<PathBuf>) = {
            let mut entries = self.table.entries.lock();
            let stale_ids: Vec<String> = entries
                .iter()
                .filter(|(_, entry)| entry.job.state.is_over() && now.saturating_sub(entry.job.created_at) > retention)
                .map(|(id, _)| id.clone())
                .collect();
            let stale = stale_ids.iter().filter_map(|id| entries.remove(id)).map(|entry| entry.dir).collect();
            (stale, entries.values().map(|entry| entry.dir.clone()).collect())
        };
        for dir in stale {
            let _ = std::fs::remove_dir_all(dir);
        }
        let root = crate::common::scratch::work_dir(USER_JOBS_WORK_KIND);
        for entry in std::fs::read_dir(&root).into_iter().flatten().flatten() {
            let path = entry.path();
            let old = entry
                .metadata()
                .and_then(|meta| meta.modified())
                .ok()
                .and_then(|modified| modified.elapsed().ok())
                .is_some_and(|age| age > RETENTION);
            if old && !known.contains(&path) {
                let _ = std::fs::remove_dir_all(&path);
            }
        }
    }

    /// A job in the table as it is, owned by `owner_uid`, its files in `dir`
    /// (the tests of what is served of a job).
    #[cfg(test)]
    pub(crate) fn adopt_for_test(&self, job: UserJob, owner_uid: u32, dir: PathBuf) {
        let id = job.id.clone();
        let expected = directory_bytes(&dir);
        self.table.entries.lock().insert(id, Entry { job, owner_uid, cancel: CancellationToken::new(), dir, forgone: Vec::new(), expected });
    }

    #[cfg(test)]
    fn hold_turns(&self, uid: u32) -> tokio::sync::OwnedSemaphorePermit {
        let turns = self
            .user_turns
            .lock()
            .entry(uid)
            .or_insert_with(|| Arc::new(tokio::sync::Semaphore::new(MAX_RUNNING_JOBS_PER_USER)))
            .clone();
        turns.try_acquire_many_owned(MAX_RUNNING_JOBS_PER_USER as u32).unwrap()
    }
}

/// What `owner_uid`'s jobs hold for download: what each running or finished
/// one is counted for (security-leftovers-fixes-2026-10-30.md 46b). A job that
/// is failed or cancelled removed its directory; one that took its outputs into
/// a folder holds none. No directory is read here, under the table's lock:
/// the job measures its own as it goes and when it ends.
fn downloads_held(entries: &HashMap<String, Entry>, owner_uid: u32) -> u64 {
    entries
        .values()
        .filter(|entry| entry.owner_uid == owner_uid && !entry.job.save_to_storage)
        .map(|entry| match entry.job.state {
            JobState::Pending | JobState::Running | JobState::Completed => entry.expected,
            JobState::Failed | JobState::Cancelled => 0,
        })
        .fold(0, u64::saturating_add)
}

/// The bytes of the files directly in `dir` (a job's outputs are files of
/// one directory).
fn directory_bytes(dir: &Path) -> u64 {
    std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| entry.metadata().ok())
        .filter(|meta| meta.is_file())
        .map(|meta| meta.len())
        .fold(0, u64::saturating_add)
}

fn now_seconds() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs()
}

/// What is asked of a new job.
pub struct StartRequest {
    /// The file it reads.
    pub source: Arc<crate::common::inode::Inode>,
    pub work: WorkRequest,
    /// Taken into a folder, or kept for download.
    pub save_to_storage: bool,
    /// The folder and the name it goes into, when the caller chose them
    /// (the chat's `output_path`); the source's folder and the kind's name
    /// otherwise.
    pub into: Option<(u64, String)>,
}

pub enum WorkRequest {
    Conversion(ConversionRequest),
    Upscale { model_id: Option<String> },
    /// The stems of a recording: a model its row allows (the first the
    /// engine lists when none is named), in a format.
    Separation { model: Option<String>, format: separation::StemFormat },
    /// The instrumental of the source's sound, for a dub.
    Dubbing,
    /// The picture with its background taken away, `<stem>-nobg.png`.
    BackgroundRemoval,
}

/// A conversion to one of the targets of the source's kind, or the advanced
/// mode's (`conversion_advanced`).
#[derive(Debug, Clone)]
pub enum ConversionRequest {
    Preset { target_format: String, options: Option<HashMap<String, String>> },
    Advanced(conversion_advanced::AdvancedConversion),
}

/// Whether a separation can be made now: switched on, and the router has a
/// separation engine that answers and offers a model.
pub fn separation_offered(app: &crate::services::context::AppContext) -> bool {
    separation_served(&app.settings.current(), &app.liveness)
}

/// What the separation goes by where engines are asked by name
/// (`Liveness::answers`): the router's engines say what they offer, and no row
/// of the endpoint table stands for it.
pub const SEPARATION_ENGINE: &str = "separation";

/// The same, from the settings and the liveness the caller holds (the
/// chat's tool list).
pub fn separation_served(settings: &crate::common::settings::Settings, liveness: &crate::services::liveness::Liveness) -> bool {
    settings.audio_separation_enabled && liveness.answers(SEPARATION_ENGINE, "")
}

/// What the upscaler goes by where engines are asked by name
/// (`Liveness::answers`): it is a program of the router's machine, not a row
/// of the endpoint table, so AI-Router's answer is all there is of it.
pub const UPSCALE_ENGINE: &str = "upscale";

/// Whether an upscale can be made now: switched on, and AI-Router has an
/// upscaler for the token that answers, from the settings and the liveness the
/// caller holds (the chat's tool list among them).
pub fn upscale_served(settings: &crate::common::settings::Settings, liveness: &crate::services::liveness::Liveness) -> bool {
    settings.image_upscale_enabled && liveness.answers(UPSCALE_ENGINE, "")
}

/// Whether a background can be taken away now: AI-Router said it has a
/// background removal engine (`GET /v1/engines`, `background-removal`) for the token.
pub fn background_removal_served(liveness: &crate::services::liveness::Liveness) -> bool {
    liveness.router().engines().is_some_and(|engines| engines.background_removal.is_some())
}

/// Whether a dub can be made now: every engine it takes answers — a
/// separation engine for the instrumental, a speech engine for the voice and a
/// translation row for the words. One missing, and there is no dub to offer
/// (ai-feature-availability-2026-10-27.md).
pub fn dubbing_offered(app: &crate::services::context::AppContext) -> bool {
    separation_offered(app)
        && app.liveness.router().can_speak()
        && crate::services::subtitle_translate::translation_available(app)
}

/// Whether the kind of job `work` asks for is switched on and served now.
fn job_enabled(app: &crate::services::context::AppContext, work: &WorkRequest) -> bool {
    let settings = app.settings.current();
    match work {
        WorkRequest::Conversion(_) => settings.media_conversion_enabled,
        WorkRequest::Upscale { .. } => upscale_served(&settings, &app.liveness),
        WorkRequest::Separation { .. } => separation_offered(app),
        WorkRequest::Dubbing => dubbing_offered(app),
        WorkRequest::BackgroundRemoval => background_removal_served(&app.liveness),
    }
}

/// What a job reads: a file open for reading, its name, and the folder its
/// output goes beside when no folder is chosen. A file of the storage has
/// all three; a file of a chat conversation has no folder
/// ([`start_job_on`]).
pub struct JobInput {
    pub read: crate::storage::local_read::LocalRead,
    pub name: String,
    pub parent_ino: Option<u64>,
}

/// Start a job for `uid`: what the API and the chat both call. The source
/// must be theirs to see, the kind switched on, the source a type the kind
/// reads, and the folder theirs to write when the output goes into one.
pub async fn start_job(
    app: &crate::services::context::AppContext,
    uid: u32,
    request: StartRequest,
) -> Result<UserJob, StartError> {
    if !job_enabled(app, &request.work) {
        return Err(StartError::Disabled);
    }
    let source = request.source;
    if !crate::services::access::check_visible(app, &source, uid) {
        return Err(StartError::NotFound("Source file not found"));
    }
    if source.kind != crate::common::inode::FileKind::File {
        return Err(StartError::BadRequest("A folder cannot be the source".to_string()));
    }
    // Opened now and held by the job: a path checked here and opened by the
    // tool later could lead outside an fs backend's root by then
    // (security-review-fixes-2026-10-06.md SR-93).
    let read = app.files.read(&source).map_err(|_| StartError::NotFound("Physical file not found"))?;
    start_job_on(app, uid, JobInput { read, name: source.name.clone(), parent_ino: Some(source.parent_id) }, request.work, request.save_to_storage, request.into).await
}

/// [`start_job`] on a file the caller has opened and has already checked is
/// the user's to read: a file of the storage (above), or a file of a chat
/// conversation, which the chat finds through its one door and kept for
/// download (`save_to_storage` false). Saving into a folder needs `into`
/// when the input has no folder of its own.
///
/// The jobs run on AI-Router, which orders them (file-jobs-on-ai-router-2026-11-01.md).
pub async fn start_job_on(
    app: &crate::services::context::AppContext,
    uid: u32,
    input: JobInput,
    work: WorkRequest,
    save_to_storage: bool,
    into: Option<(u64, String)>,
) -> Result<UserJob, StartError> {
    if !job_enabled(app, &work) {
        return Err(StartError::Disabled);
    }
    let JobInput { read: source_read, name: source_name, parent_ino: source_parent } = input;
    // Beside the source, or where the caller chose: a source with no folder
    // has to be told one when the output is saved.
    let folder_of = |into: &Option<(u64, String)>| -> Result<u64, StartError> {
        into.as_ref()
            .map(|(folder, _)| *folder)
            .or(source_parent)
            .ok_or_else(|| StartError::BadRequest("Name the folder the output goes into".to_string()))
    };
    let extension = crate::common::media_types::extension_lower(&source_name)
        .ok_or_else(|| StartError::Unsupported("The source has no extension".to_string()))?;
    if let WorkRequest::Separation { model, format } = work {
        // Sound or a video's sound; the stems go beside the source (or into
        // the folder the caller chose), one file each.
        let media_type = crate::common::media_types::conversion_media_type_at(&extension, source_read.path()).await;
        if !matches!(media_type, Some("audio" | "video")) {
            return Err(StartError::Unsupported(format!("Not a recording to separate: .{extension}")));
        }
        let plan = separation::plan(app, &source_name, source_read, model.as_deref(), format).await?;
        let parent_ino = if save_to_storage { folder_of(&into)? } else { source_parent.unwrap_or(0) };
        if save_to_storage {
            require_output_folder(app, uid, parent_ino)?;
        }
        let work = plan.work;
        return app.user_jobs.start(
            uid,
            Some(source_name.clone()),
            Work::Separation(Box::new(work)),
            Output { names: plan.names, parent_ino, save: save_to_storage },
        );
    }
    if matches!(work, WorkRequest::Dubbing) {
        // Not taken into a folder: kept in the job's directory for a day.
        let media_type = crate::common::media_types::conversion_media_type_at(&extension, source_read.path())
            .await
            .filter(|kind| matches!(*kind, "video" | "audio"))
            .ok_or_else(|| StartError::Unsupported(format!("A dub is made of a video or a sound, not .{extension}")))?;
        let _ = media_type;
        let duration = crate::common::media_probe::probe_media(source_read.path())
            .await
            .and_then(|probe| probe.duration)
            .filter(|seconds| seconds.is_finite() && *seconds > 0.0)
            .ok_or_else(|| StartError::Unsupported("The length of the sound could not be read".to_string()))?;
        if duration > dubbing::MAX_SECONDS {
            return Err(StartError::BadRequest(format!("A dub is made for up to {} minutes of sound", (dubbing::MAX_SECONDS / 60.0) as u32)));
        }
        let router = router_job::router_of(app).ok_or(StartError::Disabled)?;
        let model = dubbing::instrumental_model(app).await?;
        let work = dubbing::Dubbing { source: source_read, duration, segment_seconds: dubbing::SEGMENT_SECONDS, router, model };
        let names = dubbing::segment_names(work.segments());
        return app.user_jobs.start(uid, Some(source_name.clone()), Work::Dubbing(Box::new(work)), Output { names, parent_ino: source_parent.unwrap_or(0), save: false });
    }
    let (work, default_name) = match work {
        WorkRequest::Conversion(request) => {
            let media_type = crate::common::media_types::conversion_media_type_at(&extension, source_read.path())
                .await
                .ok_or_else(|| StartError::Unsupported(format!("Unsupported conversion input: .{extension}")))?;
            let target = match request {
                ConversionRequest::Preset { target_format, options } => {
                    let format = crate::common::media_types::normalize_conversion_target_format(&target_format)
                        .ok_or_else(|| StartError::BadRequest(format!("Unsupported target format: {target_format}")))?;
                    if !crate::common::media_types::conversion_target_allowed(media_type, &format) {
                        return Err(StartError::BadRequest(format!("{format} is not a target for {media_type} inputs")));
                    }
                    conversion::Target::Preset { format, options }
                }
                // Checked against this ffmpeg, then by ffmpeg, before the
                // job is made: a combination it cannot write is refused with
                // its reason.
                ConversionRequest::Advanced(request) => conversion::Target::Advanced(Box::new(
                    conversion_advanced::plan_checked(&request, media_type, &app.user_jobs.combinations)
                        .await
                        .map_err(StartError::BadRequest)?,
                )),
            };
            let name = format!("{}.{}", stem_of(&source_name, "converted"), target.extension());
            (Work::Conversion(conversion::Conversion { source: source_read, media_type, source_extension: extension.clone(), target }), name)
        }
        WorkRequest::Separation { .. } => unreachable!("started above"),
        WorkRequest::Dubbing => unreachable!("a dub returned above"),
        WorkRequest::BackgroundRemoval => {
            // What the upscaler reads is what the decoder of the job reads (`write_png_for_router`).
            if !crate::common::image_upscale::is_image_upscale_supported_extension(&extension) {
                return Err(StartError::Unsupported(format!("Not a picture to remove the background of: .{extension}")));
            }
            let name = format!("{}-nobg.png", sanitize_name_piece(&stem_of(&source_name, "image"), "image"));
            let router = router_job::router_of(app).ok_or(StartError::Disabled)?;
            (Work::BackgroundRemoval(background_removal::BackgroundRemoval::new(Arc::new(source_read), source_name.clone(), router)), name)
        }
        WorkRequest::Upscale { model_id } => {
            let model_id = upscale::choose_model(&app.liveness.router().upscale_models(), model_id.as_deref())?;
            if !crate::common::image_upscale::is_image_upscale_supported_extension(&extension) {
                return Err(StartError::Unsupported(format!("Unsupported image for high resolution: .{extension}")));
            }
            let name = upscale_output_name(&source_name, &model_id);
            let router = router_job::router_of(app).ok_or(StartError::Disabled)?;
            let work = upscale::Upscale::new(Arc::new(source_read), source_name.clone(), model_id, router);
            (Work::Upscale(work), name)
        }
    };
    let (parent_ino, name) = match into {
        Some(chosen) => chosen,
        None => (if save_to_storage { folder_of(&None)? } else { source_parent.unwrap_or(0) }, default_name),
    };
    if save_to_storage {
        require_output_folder(app, uid, parent_ino)?;
    }
    app.user_jobs.start(uid, Some(source_name.clone()), work, Output::one(name, parent_ino, save_to_storage))
}

/// The folder `parent_ino` exists, is a folder, and `uid` may write in it.
fn require_output_folder(app: &crate::services::context::AppContext, uid: u32, parent_ino: u64) -> Result<(), StartError> {
    let parent = app
        .metadata
        .get_inode(parent_ino)
        .map_err(|error| StartError::Failed(error.to_string()))?
        .ok_or(StartError::NotFound("Output folder not found"))?;
    if parent.kind != crate::common::inode::FileKind::Directory {
        return Err(StartError::BadRequest("The destination is not a folder".to_string()));
    }
    app.files.policy().require_write(&parent, uid).map_err(|_| StartError::Denied)
}

/// A file name's stem as a piece of another name: what is not a letter, a
/// digit or `-_.()` and space becomes `_`.
pub fn sanitize_name_piece(value: &str, fallback: &str) -> String {
    let out: String = value
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() || matches!(ch, ' ' | '-' | '_' | '.' | '(' | ')') { ch } else { '_' })
        .collect();
    let trimmed = out.trim_matches(|ch: char| ch == '.' || ch == ' ' || ch == '_');
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

fn stem_of(name: &str, fallback: &str) -> String {
    Path::new(name)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .filter(|stem| !stem.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| fallback.to_string())
}

/// An upscale's output name: the source's stem and the model's, as PNG
/// (`photo__upscaled-realesrgan-x4plus.png`). A name that is taken gets the
/// first free one like it when it goes in.
pub fn upscale_output_name(source_name: &str, model_id: &str) -> String {
    let stem = sanitize_name_piece(&stem_of(source_name, "upscaled"), "upscaled");
    let model = sanitize_name_piece(&model_id.rsplit('/').next().unwrap_or(model_id).to_ascii_lowercase(), "model");
    format!("{stem}__upscaled-{model}.{}", crate::common::image_upscale::IMAGE_UPSCALE_OUTPUT_FORMAT)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn a_conversion(source: PathBuf) -> Work {
        Work::Conversion(conversion::Conversion {
            source: crate::storage::local_read::LocalRead::at(source),
            media_type: "video",
            source_extension: "mp4".to_string(),
            target: conversion::Target::Preset { format: "webm".to_string(), options: None },
        })
    }

    fn output(save: bool) -> Output {
        Output::one("out.webm".to_string(), crate::common::metadata::ROOT_INODE, save)
    }

    fn manager() -> (Arc<UserJobManager>, Arc<crate::api::ApiState>) {
        let state = crate::api::test_support::test_state();
        (Arc::new(UserJobManager::new(state.files.clone(), state.settings.clone())), state)
    }

    /// A job that begins is news to its owner's other screens, which follow it from then on; to no
    /// one else's (live-sync-tail-2026-12-15.md T2). A job refused is no news.
    #[tokio::test]
    async fn a_job_that_begins_is_told_to_its_owners_screens() {
        use crate::common::user_news::UserNewsItem;
        let state = crate::api::test_support::test_state();
        let mut screens = state.user_news.subscribe();
        let job = state
            .user_jobs
            .start(1000, Some("clip.mp4".to_string()), a_conversion(PathBuf::from("/nonexistent/clip.mp4")), output(false))
            .unwrap();
        assert_eq!(screens.try_recv().unwrap(), (1000, UserNewsItem::Jobs));
        assert!(screens.try_recv().is_err(), "once, and for no one else");
        let refused = state.user_jobs.start(1000, Some("clip.mp4".to_string()), a_conversion(PathBuf::from("/x")), Output { names: Vec::new(), parent_ino: 1, save: false });
        assert!(refused.is_err());
        assert!(screens.try_recv().is_err());
        // As it goes (here, it fails: there is no such file), the screens that show it without a
        // stream of their own are told again.
        until("the job never failed", || state.user_jobs.get(&job.id, 1000, false).unwrap().state == JobState::Failed).await;
        let told: Vec<_> = std::iter::from_fn(|| screens.try_recv().ok()).collect();
        assert!(!told.is_empty() && told.iter().all(|item| *item == (1000, UserNewsItem::Jobs)), "{told:?}");
    }

    /// A screen is told of a job's state, its stage and each tenth of its progress, not of every step.
    #[test]
    fn a_jobs_news_is_its_state_its_stage_and_each_tenth_of_its_progress() {
        let job = |state: JobState, stage: Option<&str>, progress: f32| UserJob {
            id: "j".into(),
            kind: JobKind::Conversion,
            state,
            error: None,
            progress,
            stage: stage.map(str::to_string),
            created_at: 0,
            source_name: None,
            outputs: Vec::new(),
            save_to_storage: false,
            warnings: Vec::new(),
        };
        let running = job(JobState::Running, Some("encode"), 41.0);
        assert!(!worth_telling(&running, &job(JobState::Running, Some("encode"), 49.5)));
        assert!(worth_telling(&running, &job(JobState::Running, Some("encode"), 50.0)));
        assert!(worth_telling(&running, &job(JobState::Running, Some("upload"), 41.0)));
        assert!(worth_telling(&running, &job(JobState::Completed, Some("encode"), 41.0)));
    }

    /// SE-78: the administrator's switch of a kind is looked at where a job
    /// starts, which the API and the chat both go through, and nowhere else:
    /// a call that starts a job with the kind switched off is refused before
    /// the source is looked at.
    #[tokio::test]
    async fn a_kind_that_is_switched_off_starts_no_job() {
        let state = crate::api::test_support::test_state();
        let mut layer = state.settings.stored();
        layer.media_conversion_enabled = Some(false);
        layer.image_upscale_enabled = Some(false);
        state.settings.save(&layer).unwrap();
        let source = Arc::new(crate::api::test_support::make_inode(
            9,
            crate::common::metadata::ROOT_INODE,
            "clip.mp4",
            crate::common::inode::FileKind::File,
            1000,
        ));
        for work in [
            WorkRequest::Conversion(ConversionRequest::Preset { target_format: "webm".to_string(), options: None }),
            WorkRequest::Upscale { model_id: None },
        ] {
            let request = StartRequest { source: source.clone(), work, save_to_storage: false, into: None };
            let refused = start_job(&state, 1000, request).await.unwrap_err();
            assert_eq!(refused, StartError::Disabled);
        }
        assert!(state.user_jobs.list(1000).is_empty());
    }

    /// The upscaler is the router's: it is offered while the switch is on and
    /// the router has an upscaler for the token that is not found down, and
    /// not otherwise (ai-router-2026-11-01.md C4).
    #[tokio::test]
    async fn an_upscale_is_offered_while_the_router_has_an_upscaler_that_answers() {
        use crate::services::ai_router::RouterState;
        let state = crate::api::test_support::test_state();
        let capabilities = |upscale: &str| -> ai_router_client::Capabilities {
            serde_json::from_value(serde_json::json!({
                "router": {"version": "0.1.0"},
                "token": {"id": "t", "name": "rag-system", "default_class": "interactive", "max_class": "batch",
                          "classes": ["interactive", "user_job", "batch"], "concurrency": {"interactive": 4, "user_job": 2, "batch": 2},
                          "rate_per_minute": 600, "external_providers": false, "jobs": true, "memo": false},
                "services": [{"kind": "upscale", "state": upscale, "rows": 1, "up": usize::from(upscale == "up")}],
                "rows": []
            }))
            .unwrap()
        };
        let mut layer = state.settings.stored();
        layer.image_upscale_enabled = Some(true);
        state.settings.save(&layer).unwrap();
        let router = |said: &str| RouterState::answered("http://router", capabilities(said)).saying(crate::services::ai_router::test_engines());
        for (said, offered) in [("up", true), ("down", false), ("unavailable", false)] {
            state.liveness.set_router(router(said));
            assert_eq!(upscale_served(&state.settings.current(), &state.liveness), offered, "{said}");
        }
        // Up, but its upscaler lists no model (the program is not on its machine), or it has said nothing of
        // its engines (an older router): there is no model to name, so none is offered.
        let mut none = crate::services::ai_router::test_engines();
        none.upscale.as_mut().unwrap().models.clear();
        state.liveness.set_router(RouterState::answered("http://router", capabilities("up")).saying(none));
        assert!(!upscale_served(&state.settings.current(), &state.liveness), "no model listed");
        state.liveness.set_router(RouterState::answered("http://router", capabilities("up")));
        assert!(!upscale_served(&state.settings.current(), &state.liveness), "the engines unsaid");
        state.liveness.set_router(router("up"));
        layer.image_upscale_enabled = Some(false);
        state.settings.save(&layer).unwrap();
        assert!(!upscale_served(&state.settings.current(), &state.liveness), "the admin's switch");
        state.liveness.set_router(RouterState::unconfigured(""));
        layer.image_upscale_enabled = Some(true);
        state.settings.save(&layer).unwrap();
        assert!(!upscale_served(&state.settings.current(), &state.liveness), "no router, no upscale");
    }

    async fn until(what: &str, mut done: impl FnMut() -> bool) {
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        while !done() {
            assert!(std::time::Instant::now() < deadline, "{what}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// SD-19: one user may have only so many jobs running or waiting, all
    /// users together only so many, whatever their kinds; a job refused is
    /// not started and counts for nothing; and cancelling one makes room.
    #[tokio::test]
    async fn jobs_are_counted_for_each_user_and_in_all() {
        let (manager, _state) = manager();
        let start = |uid: u32| manager.start(uid, Some("clip.mp4".to_string()), a_conversion(PathBuf::from("/nonexistent/clip.mp4")), output(false));
        // Every user's turns are taken, so that what they start waits.
        let mut held = vec![manager.hold_turns(7)];
        let mut mine = Vec::new();
        for _ in 0..MAX_ACTIVE_JOBS_PER_USER {
            mine.push(start(7).unwrap());
        }
        assert_eq!(start(7).unwrap_err(), StartError::TooManyForUser);
        assert_eq!(manager.list(7).len(), MAX_ACTIVE_JOBS_PER_USER, "the refused one is not started");
        held.push(manager.hold_turns(8));
        assert!(start(8).is_ok(), "another user is not held up by it");
        manager.cancel(&mine[0].id);
        assert!(start(7).is_ok(), "one cancelled makes room");
        assert_eq!(start(7).unwrap_err(), StartError::TooManyForUser);

        let active = || manager.table.entries.lock().values().filter(|entry| !entry.job.state.is_over()).count();
        for uid in 100..200 {
            if active() >= MAX_ACTIVE_JOBS {
                break;
            }
            held.push(manager.hold_turns(uid));
            while start(uid).is_ok() {}
        }
        assert_eq!(active(), MAX_ACTIVE_JOBS);
        assert_eq!(start(5000).unwrap_err(), StartError::Busy);
        let ids: Vec<String> = manager.table.entries.lock().keys().cloned().collect();
        for id in ids {
            manager.cancel(&id);
        }
        drop(held);
    }

    /// 46b: what one user holds for download is limited, by the room the
    /// running jobs were admitted for and the bytes of the finished ones that
    /// are still there. A job that is refused is not started, another user is
    /// not held up, and what is cancelled, failed or gone gives its room back.
    #[tokio::test]
    async fn what_a_user_holds_for_download_is_limited() {
        let (manager, state) = manager();
        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        let set_limit = |bytes: u64| {
            let mut layer = state.settings.stored();
            layer.user_job_downloads_max_bytes_per_user = Some(bytes);
            state.settings.save(&layer).unwrap();
        };
        let work = crate::common::scratch::work_dir(USER_JOBS_WORK_KIND);
        let source = work.join(format!("source-{}", uuid::Uuid::new_v4()));
        std::fs::write(&source, vec![0u8; 100]).unwrap();
        let start = |uid: u32, save: bool| manager.start(uid, Some("clip.mp4".to_string()), a_conversion(source.clone()), output(save));
        set_limit(150);
        let _turns = (manager.hold_turns(7), manager.hold_turns(8), manager.hold_turns(9));

        let first = start(7, false).expect("room for the first");
        assert_eq!(start(7, false).unwrap_err(), StartError::OutputQuota, "100 held and 100 more is past 150");
        assert!(manager.list(7).len() == 1, "the refused one is not started");
        assert!(start(8, false).is_ok(), "another user is not held up by it");
        assert!(start(7, true).is_ok(), "an output that goes into a folder is held by nobody");
        manager.cancel(&first.id);
        until("the cancelled job's directory goes", || !work.join(&first.id).exists()).await;
        let again = start(7, false).expect("the cancelled one's room comes back");

        // A finished one holds what is in its directory; a failed one holds nothing.
        manager.cancel(&again.id);
        until("the cancelled job's directory goes", || !work.join(&again.id).exists()).await;
        let finished = |state: JobState, bytes: usize| {
            let id = uuid::Uuid::new_v4().simple().to_string();
            let dir = work.join(&id);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("out.webm"), vec![0u8; bytes]).unwrap();
            let job = UserJob {
                id: id.clone(),
                kind: JobKind::Conversion,
                state,
                error: None,
                progress: 100.0,
                stage: None,
                created_at: now_seconds(),
                source_name: None,
                outputs: vec![JobOutput { name: "out.webm".to_string(), uuid: None, ready: true }],
                save_to_storage: false,
                warnings: Vec::new(),
            };
            manager.adopt_for_test(job, 9, dir);
            id
        };
        let kept = finished(JobState::Completed, 120);
        let failed = finished(JobState::Failed, 4000);
        assert_eq!(start(9, false).unwrap_err(), StartError::OutputQuota, "120 kept and 100 more is past 150");
        for id in [kept, failed] {
            let gone = manager.table.entries.lock().remove(&id).unwrap();
            let _ = std::fs::remove_dir_all(gone.dir);
        }
        assert!(start(9, false).is_ok(), "the kept output gone, there is room");
        set_limit(0);
        assert!(start(9, false).is_ok(), "0 is no limit");
        let ids: Vec<String> = manager.table.entries.lock().keys().cloned().collect();
        for id in ids {
            manager.cancel(&id);
        }
        let _ = std::fs::remove_file(&source);
    }

    /// A job kept for download is held to the limit by what it wrote, not
    /// only by what it was admitted for: stopped while it runs, refused at its
    /// end, and neither reads as cancelled.
    #[tokio::test(start_paused = true)]
    async fn what_a_job_really_wrote_is_held_to_the_limit() {
        let (manager, state) = manager();
        let mut layer = state.settings.stored();
        layer.user_job_downloads_max_bytes_per_user = Some(150);
        state.settings.save(&layer).unwrap();
        let running = |bytes: usize| {
            let id = uuid::Uuid::new_v4().simple().to_string();
            let dir = crate::common::scratch::work_dir(USER_JOBS_WORK_KIND).join(&id);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("out.webm"), vec![0u8; bytes]).unwrap();
            let job = UserJob {
                id: id.clone(),
                kind: JobKind::Conversion,
                state: JobState::Running,
                error: None,
                progress: 0.0,
                stage: None,
                created_at: now_seconds(),
                source_name: None,
                outputs: vec![JobOutput { name: "out.webm".to_string(), uuid: None, ready: false }],
                save_to_storage: false,
                warnings: Vec::new(),
            };
            manager.adopt_for_test(job, 7, dir.clone());
            JobRun::new(id, manager.table.clone(), CancellationToken::new(), dir, &["out.webm".to_string()])
        };
        let held = |run: &JobRun| manager.table.entries.lock()[&run.id].expected;
        let done = |run: JobRun, result: Result<(), String>| {
            let manager = manager.clone();
            async move {
                manager.finish(&run, 7, JobKind::Conversion, output(false), result).await;
                (manager.get(&run.id, 7, false).unwrap().state, run.dir.exists())
            }
        };

        let small = running(90);
        assert_eq!(manager.run_within_limit(&small, 7, 100, async { Ok(()) }).await, Ok(()));
        assert_eq!(held(&small), 90, "a finished one is counted for what it wrote");
        let small_dir = small.dir.clone();
        assert_eq!(done(small, Ok(())).await, (JobState::Completed, true));

        let grown = running(4000);
        let result = manager.run_within_limit(&grown, 7, 10, async { Ok(()) }).await;
        assert_eq!(result, Err(StartError::OutputQuota.to_string()));
        assert_eq!(done(grown, result).await, (JobState::Failed, false));

        let growing = running(4000);
        let stop = growing.cancel().clone();
        let result = manager
            .run_within_limit(&growing, 7, 10, async move {
                stop.cancelled().await;
                Err("cancelled".to_string())
            })
            .await;
        assert_eq!(result, Err(StartError::OutputQuota.to_string()));
        assert_eq!(done(growing, result).await, (JobState::Failed, false));
        let _ = std::fs::remove_dir_all(small_dir);
    }

    /// SE-59: a job writes to the data disk, so it is not started when that
    /// disk is at its floor, and a refused one leaves no job; what one is
    /// admitted for stays reserved while it waits, and comes back when it is
    /// over.
    #[tokio::test]
    async fn a_job_reserves_the_disk_until_its_work_is_over() {
        let (manager, _state) = manager();
        {
            let _floor = crate::common::disk_floor::FloorForTest::set(1 << 60);
            let refused = manager.start(7, Some("clip.mp4".to_string()), a_conversion(PathBuf::from("/nonexistent/clip.mp4")), output(false));
            assert_eq!(refused.unwrap_err(), StartError::DiskFull);
            assert!(manager.list(7).is_empty(), "nothing was made for it");
        }
        let work = crate::common::scratch::work_dir(USER_JOBS_WORK_KIND);
        let free = crate::common::scratch::free_bytes(&work).unwrap();
        // The size a job is admitted for is its source's: a quarter of the
        // free space would be past the per-user output quota on a large
        // disk, which is another refusal than the floor's.
        let each = (free / 4).min(1 << 30);
        let source = work.join(format!("source-{}", uuid::Uuid::new_v4()));
        std::fs::File::create(&source).unwrap().set_len(each).unwrap();
        let _floor = crate::common::disk_floor::FloorUnderForTest::set(&work, free - each * 3 / 2);
        let _turns = manager.hold_turns(7);
        let start = || manager.start(7, Some("clip.mp4".to_string()), a_conversion(source.clone()), output(false));
        let first = start().expect("room for the first");
        assert_eq!(start().unwrap_err(), StartError::DiskFull, "the first's room is not offered again");
        manager.cancel(&first.id);
        let dir = work.join(&first.id);
        until("the cancelled job's directory goes", || !dir.exists()).await;
        let again = start().expect("room again once the first is over");
        manager.cancel(&again.id);
        let _ = std::fs::remove_file(&source);
    }

    /// PA-99: cancelling a running conversion stops ffmpeg, removes what it
    /// had written, and the job reads cancelled.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_cancelled_job_stops_its_tool_and_removes_its_output() {
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-user-job-cancel").unwrap();
        let source = dir.path().join("source.mp4");
        let made = std::process::Command::new("ffmpeg")
            .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=25:duration=10"])
            .args(["-c:v", "mpeg4", "-q:v", "5"])
            .arg(&source)
            .status()
            .unwrap();
        assert!(made.success());
        let (manager, _state) = manager();
        let job = manager.start(0, Some("source.mp4".to_string()), a_conversion(source), output(false)).unwrap();
        let target = crate::common::scratch::work_dir(USER_JOBS_WORK_KIND).join(&job.id).join("out.webm");
        until("ffmpeg never started writing", || target.exists()).await;
        manager.cancel(&job.id);
        until("the job's directory is removed", || !target.exists() && !target.parent().unwrap().exists()).await;
        assert_eq!(manager.get(&job.id, 0, false).unwrap().state, JobState::Cancelled);
        let still_running = std::process::Command::new("pgrep").args(["-f", target.to_str().unwrap()]).output().unwrap();
        assert!(still_running.stdout.is_empty(), "ffmpeg is still running");
    }

    /// SR-34: a failed job is a row of the user who started it, under the
    /// output it was to make; the job says why, and nothing of it is left.
    #[tokio::test]
    async fn a_failed_job_is_its_owners_row() {
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-user-job-fail").unwrap();
        let source = dir.path().join("not-media");
        std::fs::write(&source, b"plain text, not a sound").unwrap();
        let (manager, state) = manager();
        let work = Work::Conversion(conversion::Conversion {
            source: crate::storage::local_read::LocalRead::at(source),
            media_type: "audio",
            source_extension: String::new(),
            target: conversion::Target::Preset { format: "mp3".to_string(), options: None },
        });
        let job = manager.start(2000, Some("not-media".to_string()), work, Output::one("out.mp3".to_string(), 1, false)).unwrap();
        until("the job never failed", || manager.get(&job.id, 2000, false).unwrap().state == JobState::Failed).await;
        assert!(manager.get(&job.id, 2000, false).unwrap().error.is_some());
        state.system.flush_audit();
        let rows: Vec<_> = state
            .system
            .get_audit_logs(50, None, None)
            .unwrap()
            .into_iter()
            .filter(|row| row.source == "conversion" && row.action == "failed")
            .collect();
        assert!(!rows.is_empty() && rows.iter().all(|row| row.authority_uid == 2000 && row.full_path == "out.mp3"), "{rows:?}");
        assert!(!crate::common::scratch::work_dir(USER_JOBS_WORK_KIND).join(&job.id).exists());
    }

    /// SC-37: an output goes in only while its owner may still write the
    /// folder; the job as the owner reads it names no server path; another
    /// user cannot read it, an admin can.
    #[tokio::test]
    async fn an_output_goes_in_only_while_the_folder_is_writable() {
        use crate::common::metadata::ROOT_INODE;
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let manager = Arc::new(UserJobManager::new(state.files.clone(), state.settings.clone()));
        let finish = |parent_ino: u64| {
            let manager = manager.clone();
            async move {
                let id = uuid::Uuid::new_v4().simple().to_string();
                let dir = crate::common::scratch::work_dir(USER_JOBS_WORK_KIND).join(&id);
                std::fs::create_dir_all(&dir).unwrap();
                let job = UserJob {
                    id: id.clone(),
                    kind: JobKind::Conversion,
                    state: JobState::Running,
                    error: None,
                    progress: 50.0,
                    stage: None,
                    created_at: now_seconds(),
                    source_name: Some("talk.m4a".to_string()),
                    outputs: vec![JobOutput { name: "out.wav".to_string(), uuid: None, ready: false }],
                    save_to_storage: true,
                    warnings: Vec::new(),
                };
                manager.table.entries.lock().insert(id.clone(), Entry { job, owner_uid: 2000, cancel: CancellationToken::new(), dir: dir.clone(), forgone: Vec::new(), expected: 0 });
                let names = ["out.wav".to_string()];
                let run = JobRun::new(id.clone(), manager.table.clone(), CancellationToken::new(), dir.clone(), &names);
                std::fs::write(run.output(), b"RIFF").unwrap();
                manager.finish(&run, 2000, JobKind::Conversion, Output::one("out.wav".to_string(), parent_ino, true), Ok(())).await;
                assert!(!dir.exists(), "nothing of it stays in the work directory");
                manager.get(&id, 2000, false).unwrap()
            }
        };
        // uid 2000 may not write the root.
        let refused = finish(ROOT_INODE).await;
        assert_eq!(refused.state, JobState::Failed);
        assert!(state.metadata.lookup(ROOT_INODE, "out.wav").unwrap().is_none());

        let folder = state.files.mkdir(&crate::fsops::OpCtx::user(0, crate::fsops::Source::Web), ROOT_INODE, "theirs", None).unwrap();
        state
            .metadata
            .update_inode(folder.id, &crate::common::metadata::InodeUpdate { owner_uid: Some(2000), ..Default::default() })
            .unwrap();
        let taken = finish(folder.id).await;
        assert_eq!((taken.state, taken.output_name()), (JobState::Completed, "out.wav"), "{:?}", taken.error);
        assert!(state.metadata.lookup(folder.id, "out.wav").unwrap().is_some());
        let sent = serde_json::to_string(&taken).unwrap();
        assert!(!sent.contains(crate::common::scratch::work_dir(USER_JOBS_WORK_KIND).to_str().unwrap()), "{sent}");
        assert!(manager.get(&taken.id, 2001, false).is_none(), "another user's job is not found");
        assert!(manager.get(&taken.id, 2001, true).is_some(), "an admin finds it");
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// What a job serves for download: a finished job's outputs, and of a
    /// running job only those that say they are whole; never a cancelled or
    /// failed job's, nor one that was taken into a folder.
    #[test]
    fn a_running_job_serves_only_its_whole_outputs() {
        let state = crate::api::test_support::test_state();
        let manager = UserJobManager::new(state.files.clone(), state.settings.clone());
        let dir = std::env::temp_dir().join(format!("rag-serve-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let job = |state: JobState, save: bool| UserJob {
            id: format!("{state:?}-{save}"),
            kind: JobKind::Dubbing,
            state,
            error: None,
            progress: 0.0,
            stage: None,
            created_at: now_seconds(),
            source_name: None,
            outputs: vec![JobOutput { name: "a.wav".into(), uuid: None, ready: true }, JobOutput { name: "b.wav".into(), uuid: None, ready: false }],
            save_to_storage: save,
            warnings: Vec::new(),
        };
        for (job_state, save, first, second) in [
            (JobState::Running, false, true, false),
            (JobState::Completed, false, true, true),
            (JobState::Failed, false, false, false),
            (JobState::Cancelled, false, false, false),
            (JobState::Pending, false, false, false),
            (JobState::Completed, true, false, false),
        ] {
            let entry = job(job_state, save);
            let id = entry.id.clone();
            manager.adopt_for_test(entry, 1, dir.clone());
            assert_eq!((manager.download(&id, 0).is_some(), manager.download(&id, 1).is_some()), (first, second), "{job_state:?} saved={save}");
            assert!(manager.download(&id, 2).is_none(), "no such output");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The news of a job's changes goes out with its owner, once per change.
    #[tokio::test]
    async fn every_change_of_a_job_is_news() {
        let (manager, _state) = manager();
        let mut news = manager.news();
        let _turns = manager.hold_turns(7);
        let job = manager.start(7, Some("clip.mp4".to_string()), a_conversion(PathBuf::from("/nonexistent/clip.mp4")), output(false)).unwrap();
        let (owner, started) = news.recv().await.unwrap();
        assert_eq!((owner, started.state), (7, JobState::Pending));
        manager.cancel(&job.id);
        let (_, cancelled) = news.recv().await.unwrap();
        assert_eq!(cancelled.state, JobState::Cancelled);
        assert!(news.try_recv().is_err(), "nothing changed after it");
    }

    /// A finished job and its directory go after a day; one running stays.
    #[test]
    fn the_sweep_removes_what_is_a_day_old() {
        let state = crate::api::test_support::test_state();
        let manager = UserJobManager::new(state.files.clone(), state.settings.clone());
        for (id, state, age) in [("old", JobState::Completed, 2 * RETENTION.as_secs()), ("running", JobState::Running, 2 * RETENTION.as_secs()), ("new", JobState::Failed, 10)] {
            let dir = crate::common::scratch::work_dir(USER_JOBS_WORK_KIND).join(format!("sweep-{id}-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            let job = UserJob {
                id: id.to_string(),
                kind: JobKind::Upscale,
                state,
                error: None,
                progress: 0.0,
                stage: None,
                created_at: now_seconds() - age,
                source_name: None,
                outputs: Vec::new(),
                save_to_storage: false,
                warnings: Vec::new(),
            };
            manager.table.entries.lock().insert(id.to_string(), Entry { job, owner_uid: 1, cancel: CancellationToken::new(), dir, forgone: Vec::new(), expected: 0 });
        }
        let old_dir = manager.table.entries.lock()["old"].dir.clone();
        manager.sweep(now_seconds());
        let left: std::collections::BTreeSet<String> = manager.table.entries.lock().keys().cloned().collect();
        assert_eq!(left, ["new".to_string(), "running".to_string()].into());
        assert!(!old_dir.exists());
        for entry in manager.table.entries.lock().values() {
            let _ = std::fs::remove_dir_all(&entry.dir);
        }
    }

    #[test]
    fn an_upscale_is_named_after_its_source_and_model() {
        assert_eq!(upscale_output_name("My Photo.JPG", "xinntao/RealESRGAN_x4plus"), "My Photo__upscaled-realesrgan_x4plus.png");
        assert_eq!(upscale_output_name("写真.png", "x4"), "upscaled__upscaled-x4.png");
        assert_eq!(sanitize_name_piece("a/b\"c", "x"), "a_b_c");
    }

    /// The advanced conversion's types are the web app's alone, made by this
    /// test. The jobs the chat lists and follows (`ChatHost.jobs`) are an
    /// agreement of the chat's: `ai-contract` writes them (ai-types-package-2026-11-01.md).
    #[test]
    fn the_frontend_types_are_generated_from_the_advanced_conversion() {
        use crate::common::source_scan::{settle_generated, GeneratedHome};
        use ts_rs::TS;
        let cfg = ts_rs::Config::new().with_large_int("number");
        let exported = |declaration: String| match declaration.strip_prefix("type ") {
            Some(rest) => format!("export type {rest}\n\n"),
            None => format!("{}\n\n", declaration.replacen("\ntype ", "\nexport type ", 1)),
        };
        let file = |header: &str, declarations: Vec<String>| {
            let mut out = String::from(header);
            for declaration in declarations {
                out.push_str(&exported(declaration));
            }
            out.trim_end().to_string() + "\n"
        };
        use conversion_advanced::{
            AdvancedCapabilities, AdvancedConversion, AdvancedLimits, ContainerOption, EncoderKind, EncoderOption, StreamPlan,
        };
        let advanced = file(
            "// Made from apps/backend-rs/src/services/user_jobs/conversion_advanced.rs by the test\n\
             // `the_frontend_types_are_generated_from_the_advanced_conversion` (user_jobs/mod.rs). Not to be edited:\n\
             // run `RAG_WRITE_GENERATED=1 cargo test --lib -- the_frontend_types` and commit it.\n\n",
            vec![
                StreamPlan::decl(&cfg),
                AdvancedConversion::decl(&cfg),
                ContainerOption::decl(&cfg),
                EncoderKind::decl(&cfg),
                EncoderOption::decl(&cfg),
                AdvancedLimits::decl(&cfg),
                AdvancedCapabilities::decl(&cfg),
            ],
        );
        settle_generated(GeneratedHome::Web, "conversionAdvanced.generated.ts", &advanced);
    }
}
