//! What a user starts and waits for — a conversion, an upscale — in one
//! framework (architecture-review-user-jobs-2026-10-18.md AR-50).
//!
//! The two had a manager, six routes, a start from the chat and a provider in
//! the frontend each, and what was fixed in one did not reach the other: the
//! cancel that waits for the tool to end (PA-99), the limits per user
//! (SD-19), the download's header (SR-55). The framework owns the job: its
//! row and its news, the limits, the cancel, the output taken into the
//! folder or kept for download, the failure in the app's log, the hourly
//! sweep. A kind is its work ([`Work`]): what it reads, how it makes the
//! output, what it says while it runs. The API and the chat start a job with
//! the same [`start_job`].

pub mod conversion;
pub mod upscale;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "lowercase")]
pub enum JobKind {
    Conversion,
    Upscale,
}

impl JobKind {
    /// The name its rows of the app's log carry.
    pub fn as_str(self) -> &'static str {
        match self {
            JobKind::Conversion => "conversion",
            JobKind::Upscale => "upscale",
        }
    }

    fn source(self) -> crate::fsops::Source {
        match self {
            JobKind::Conversion => crate::fsops::Source::Conversion,
            JobKind::Upscale => crate::fsops::Source::Upscale,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "lowercase")]
pub enum JobState {
    Pending,
    Running,
    Completed,
    Failed,
    Cancelled,
}

impl JobState {
    pub fn is_over(self) -> bool {
        matches!(self, JobState::Completed | JobState::Failed | JobState::Cancelled)
    }
}

/// A job as its owner reads it. It names no server path (SC-37).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UserJob {
    pub id: String,
    pub kind: JobKind,
    pub state: JobState,
    /// Why it failed.
    pub error: Option<String>,
    /// 0 to 100.
    pub progress: f32,
    /// What it is doing now, as its work says it ("queued", "upscaling").
    pub stage: Option<String>,
    /// Unix seconds.
    pub created_at: u64,
    /// The source file's name.
    pub source_name: String,
    /// What it makes: the file's name once taken in (the first free one),
    /// the download's otherwise.
    pub output_name: String,
    /// The file it made, once taken in.
    pub output_uuid: Option<String>,
    pub save_to_storage: bool,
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
        }
    }
}

/// What a kind does: reads its source, writes the output where the job says
/// ([`JobRun::output`]), says how far it is, and stops on the job's cancel
/// (killing and waiting for its tools before it returns, PA-99).
pub enum Work {
    Conversion(conversion::Conversion),
    Upscale(upscale::Upscale),
}

impl Work {
    fn kind(&self) -> JobKind {
        match self {
            Work::Conversion(_) => JobKind::Conversion,
            Work::Upscale(_) => JobKind::Upscale,
        }
    }

    /// The source's bytes: about what the output takes on the data disk.
    fn source_path(&self) -> &Path {
        match self {
            Work::Conversion(work) => work.source.path(),
            Work::Upscale(work) => work.source.path(),
        }
    }

    /// What its start row says of it.
    fn describe(&self) -> String {
        match self {
            Work::Conversion(work) => format!("Format: {}", work.format),
            Work::Upscale(work) => format!("Model: {}", work.model_id),
        }
    }

    async fn run(self, run: &JobRun) -> Result<(), String> {
        match self {
            Work::Conversion(work) => work.run(run).await,
            Work::Upscale(work) => work.run(run).await,
        }
    }
}

/// Where the output goes: into the folder `parent_ino` as `name` (the first
/// free name like it), or kept for download under `name`.
pub struct Output {
    pub name: String,
    pub parent_ino: u64,
    pub save: bool,
}

struct Entry {
    job: UserJob,
    owner_uid: u32,
    cancel: CancellationToken,
    /// The job's working directory; the output is `dir/<output_name>` until
    /// it is taken in.
    dir: PathBuf,
}

/// The jobs, and the news of their changes.
struct Table {
    entries: Mutex<HashMap<String, Entry>>,
    /// Every change of a job, with its owner: an event stream reads its own.
    news: tokio::sync::broadcast::Sender<(u32, UserJob)>,
}

impl Table {
    fn new() -> Self {
        Self { entries: Mutex::new(HashMap::new()), news: tokio::sync::broadcast::channel(256).0 }
    }

    fn update(&self, id: &str, change: impl FnOnce(&mut UserJob)) {
        let changed = {
            let mut entries = self.entries.lock();
            let Some(entry) = entries.get_mut(id) else { return };
            let before = entry.job.clone();
            change(&mut entry.job);
            (entry.job != before).then(|| (entry.owner_uid, entry.job.clone()))
        };
        if let Some(changed) = changed {
            let _ = self.news.send(changed);
        }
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
    cancel: CancellationToken,
    output: PathBuf,
}

impl JobRun {
    /// The job's cancel: the work stops on it, its tools killed and waited
    /// for.
    pub fn cancel(&self) -> &CancellationToken {
        &self.cancel
    }

    /// Where the work writes what it makes.
    pub fn output(&self) -> &Path {
        &self.output
    }

    /// The job's working directory.
    pub fn dir(&self) -> &Path {
        self.output.parent().unwrap_or(&self.output)
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    /// It has left the queue.
    pub fn running(&self, stage: impl Into<String>) {
        let stage = stage.into();
        self.table.update(&self.id, |job| {
            job.state = JobState::Running;
            job.stage = Some(stage);
        });
    }

    pub fn progress(&self, percent: f32) {
        self.table.update(&self.id, |job| job.progress = percent.clamp(0.0, 100.0));
    }

    pub fn stage(&self, stage: impl Into<String>) {
        let stage = stage.into();
        self.table.update(&self.id, |job| job.stage = Some(stage));
    }

    /// A run of no job, for a work run outside the framework (the start-up
    /// benchmark, the tests): what it says goes nowhere.
    pub fn detached(output: PathBuf) -> Self {
        Self { id: String::new(), table: Arc::new(Table::new()), cancel: CancellationToken::new(), output }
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
}

impl UserJobManager {
    pub fn new(files: Arc<crate::fsops::FileOps>) -> Self {
        Self { table: Arc::new(Table::new()), user_turns: Mutex::new(HashMap::new()), files }
    }

    /// Start `work` for `owner_uid`, on `source_name`, making `output`.
    pub fn start(
        self: &Arc<Self>,
        owner_uid: u32,
        source_name: String,
        work: Work,
        output: Output,
    ) -> Result<UserJob, StartError> {
        // The output is written under the work directory, about as large as
        // the source. The floor is held before the job is made, as an
        // upload's is, and what the job is admitted for stays reserved until
        // its work is over, so the jobs waiting in the queue are not all
        // measured against the same free space. A work that grows past it is
        // stopped by its own look while it runs (SE-59).
        let expected = std::fs::metadata(work.source_path()).map(|meta| meta.len()).unwrap_or(0);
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
            output_name: output.name.clone(),
            output_uuid: None,
            save_to_storage: output.save,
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
            std::fs::create_dir_all(&dir).map_err(|error| StartError::Failed(format!("the job's directory: {error}")))?;
            entries.insert(id.clone(), Entry { job: job.clone(), owner_uid, cancel: cancel.clone(), dir: dir.clone() });
        }
        let _ = self.table.news.send((owner_uid, job.clone()));
        // The owner reads this row: the name of what is made, not the server
        // path it is made from (SC-37).
        let _ = self.files.system().log_audit(
            crate::common::audit::AuditEntry::by(owner_uid, kind.as_str(), "start", output.name.clone())
                .gid(crate::fsops::actor::primary_gid(owner_uid))
                .detail(format!("Job ID: {id}, {}", work.describe())),
        );
        tracing::info!(job = %id, kind = kind.as_str(), uid = owner_uid, output = %output.name, "a user job started");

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
            let run = JobRun { id: id.clone(), table: manager.table.clone(), cancel: cancel.clone(), output: dir.join(&output.name) };
            let result = match turn {
                Some(_turn) => work.run(&run).await,
                None => Err("cancelled".to_string()),
            };
            // The work is done with its source and with what it was
            // admitted to write; taking the output in is measured on its own.
            drop(reserved);
            manager.finish(&run, owner_uid, kind, output, result).await;
        });
        Ok(job)
    }

    /// The end of a job's work: the output taken in, kept or removed, and
    /// the job's last state.
    async fn finish(&self, run: &JobRun, owner_uid: u32, kind: JobKind, output: Output, result: Result<(), String>) {
        let remove_dir = || {
            let _ = std::fs::remove_dir_all(run.dir());
        };
        if run.cancel.is_cancelled() {
            // Its tools are killed and reaped by now; what they wrote goes.
            remove_dir();
            return;
        }
        let fail = |error: String| {
            self.files.ops_log().job_failure(kind.as_str(), owner_uid, &output.name, &error);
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
        if !output.save {
            tracing::info!(job = %run.id, "a user job finished (for download)");
            self.table.update(&run.id, |job| {
                job.state = JobState::Completed;
                job.progress = 100.0;
                job.stage = None;
            });
            return;
        }
        if !run.output.exists() {
            remove_dir();
            fail("the output is missing".to_string());
            return;
        }
        // Under the first free name of `out.wav`, `out_1.wav`, ...: an output
        // never takes the place of what is there.
        let ctx = crate::fsops::OpCtx::user(owner_uid, kind.source());
        let written = self
            .files
            .create_unique(&ctx, output.parent_ino, &output.name, crate::fsops::Origin::Spent(&run.output))
            .await;
        remove_dir();
        match written {
            Ok(written) => {
                tracing::info!(job = %run.id, ino = written.inode.id, name = %written.inode.name, "a user job's output was taken in");
                self.table.update(&run.id, |job| {
                    job.state = JobState::Completed;
                    job.progress = 100.0;
                    job.stage = None;
                    job.output_uuid = Some(written.inode.file_uuid.clone());
                    job.output_name = written.inode.name.clone();
                });
            }
            Err(error) => {
                use crate::common::fs_error::FsError;
                fail(match error {
                    FsError::NotFound => "The folder is gone".to_string(),
                    FsError::NotADirectory => "The destination is not a folder".to_string(),
                    FsError::Denied(_) => "Write access to the folder was taken away".to_string(),
                    other => format!("The output was not taken in: {other}"),
                });
            }
        }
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

    /// The output of a finished job kept for download, and its name.
    pub fn download(&self, id: &str) -> Option<(PathBuf, String)> {
        let entries = self.table.entries.lock();
        let entry = entries.get(id)?;
        (entry.job.state == JobState::Completed && !entry.job.save_to_storage)
            .then(|| (entry.dir.join(&entry.job.output_name), entry.job.output_name.clone()))
    }

    /// Every hour, the jobs finished more than a day ago and what is left of
    /// them, and the directories no job names. (The previous run's are
    /// cleared at the start: `app::startup`.)
    pub async fn run_cleanup(self: Arc<Self>) {
        let mut every = tokio::time::interval(Duration::from_secs(3600));
        loop {
            every.tick().await;
            self.sweep(now_seconds());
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
    Conversion { target_format: String, options: Option<HashMap<String, String>> },
    Upscale { model_id: Option<String> },
}

/// Start a job for `uid`: what the API and the chat both call. The source
/// must be theirs to see, the kind switched on, the source a type the kind
/// reads, and the folder theirs to write when the output goes into one.
pub async fn start_job(
    app: &crate::services::context::AppContext,
    uid: u32,
    request: StartRequest,
) -> Result<UserJob, StartError> {
    let settings = app.settings.current();
    let source = request.source;
    let enabled = match &request.work {
        WorkRequest::Conversion { .. } => settings.media_conversion_enabled,
        WorkRequest::Upscale { .. } => settings.image_upscale_offered(),
    };
    if !enabled {
        return Err(StartError::Disabled);
    }
    if !crate::services::access::check_visible(app, &source, uid) {
        return Err(StartError::NotFound("Source file not found"));
    }
    if source.kind != crate::common::inode::FileKind::File {
        return Err(StartError::BadRequest("A folder cannot be the source".to_string()));
    }
    // Opened now and held by the job: a path checked here and opened by the
    // tool later could lead outside an fs backend's root by then
    // (security-review-fixes-2026-10-06.md SR-93).
    let source_read = app.files.read(&source).map_err(|_| StartError::NotFound("Physical file not found"))?;
    let extension = crate::common::media_types::extension_lower(&source.name)
        .ok_or_else(|| StartError::Unsupported("The source has no extension".to_string()))?;
    let (work, default_name) = match request.work {
        WorkRequest::Conversion { target_format, options } => {
            let format = crate::common::media_types::normalize_conversion_target_format(&target_format)
                .ok_or_else(|| StartError::BadRequest(format!("Unsupported target format: {target_format}")))?;
            let media_type = crate::common::media_types::conversion_media_type_at(&extension, source_read.path())
                .await
                .ok_or_else(|| StartError::Unsupported(format!("Unsupported conversion input: .{extension}")))?;
            if !crate::common::media_types::conversion_target_allowed(media_type, &format) {
                return Err(StartError::BadRequest(format!("{format} is not a target for {media_type} inputs")));
            }
            let name = format!("{}.{format}", stem_of(&source.name, "converted"));
            (Work::Conversion(conversion::Conversion { source: source_read, media_type, format, options }), name)
        }
        WorkRequest::Upscale { model_id } => {
            let model_id = model_id
                .map(|model| model.trim().to_string())
                .filter(|model| !model.is_empty())
                .unwrap_or_else(|| crate::common::image_upscale::default_image_upscale_model_id().to_string());
            if crate::common::image_upscale::image_upscale_model_spec(&model_id).is_none() {
                return Err(StartError::BadRequest(format!("Unsupported image upscale model: {model_id}")));
            }
            if !crate::common::image_upscale::is_image_upscale_supported_extension(&extension) {
                return Err(StartError::Unsupported(format!("Unsupported image for high resolution: .{extension}")));
            }
            let name = upscale_output_name(&source.name, &model_id);
            let work = upscale::Upscale::new(Arc::new(source_read), source.name.clone(), model_id);
            (Work::Upscale(work), name)
        }
    };
    let (parent_ino, name) = request.into.unwrap_or((source.parent_id, default_name));
    if request.save_to_storage {
        let parent = app
            .metadata
            .get_inode(parent_ino)
            .map_err(|error| StartError::Failed(error.to_string()))?
            .ok_or(StartError::NotFound("Output folder not found"))?;
        if parent.kind != crate::common::inode::FileKind::Directory {
            return Err(StartError::BadRequest("The destination is not a folder".to_string()));
        }
        app.files.policy().require_write(&parent, uid).map_err(|_| StartError::Denied)?;
    }
    app.user_jobs.start(uid, source.name.clone(), work, Output { name, parent_ino, save: request.save_to_storage })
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
            format: "webm".to_string(),
            options: None,
        })
    }

    fn output(save: bool) -> Output {
        Output { name: "out.webm".to_string(), parent_ino: crate::common::metadata::ROOT_INODE, save }
    }

    fn manager() -> (Arc<UserJobManager>, Arc<crate::api::ApiState>) {
        let state = crate::api::test_support::test_state();
        (Arc::new(UserJobManager::new(state.files.clone())), state)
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
        let start = |uid: u32| manager.start(uid, "clip.mp4".to_string(), a_conversion(PathBuf::from("/nonexistent/clip.mp4")), output(false));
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

    /// SE-59: a job writes to the data disk, so it is not started when that
    /// disk is at its floor, and a refused one leaves no job; what one is
    /// admitted for stays reserved while it waits, and comes back when it is
    /// over.
    #[tokio::test]
    async fn a_job_reserves_the_disk_until_its_work_is_over() {
        let (manager, _state) = manager();
        {
            let _floor = crate::common::disk_floor::FloorForTest::set(1 << 60);
            let refused = manager.start(7, "clip.mp4".to_string(), a_conversion(PathBuf::from("/nonexistent/clip.mp4")), output(false));
            assert_eq!(refused.unwrap_err(), StartError::DiskFull);
            assert!(manager.list(7).is_empty(), "nothing was made for it");
        }
        let work = crate::common::scratch::work_dir(USER_JOBS_WORK_KIND);
        let free = crate::common::scratch::free_bytes(&work).unwrap();
        let each = free / 4;
        let source = work.join(format!("source-{}", uuid::Uuid::new_v4()));
        std::fs::File::create(&source).unwrap().set_len(each).unwrap();
        let _floor = crate::common::disk_floor::FloorUnderForTest::set(&work, free - each * 3 / 2);
        let _turns = manager.hold_turns(7);
        let start = || manager.start(7, "clip.mp4".to_string(), a_conversion(source.clone()), output(false));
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
        let job = manager.start(0, "source.mp4".to_string(), a_conversion(source), output(false)).unwrap();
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
            format: "mp3".to_string(),
            options: None,
        });
        let job = manager.start(2000, "not-media".to_string(), work, Output { name: "out.mp3".to_string(), parent_ino: 1, save: false }).unwrap();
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
        let manager = Arc::new(UserJobManager::new(state.files.clone()));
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
                    source_name: "talk.m4a".to_string(),
                    output_name: "out.wav".to_string(),
                    output_uuid: None,
                    save_to_storage: true,
                };
                manager.table.entries.lock().insert(id.clone(), Entry { job, owner_uid: 2000, cancel: CancellationToken::new(), dir: dir.clone() });
                let run = JobRun { id: id.clone(), table: manager.table.clone(), cancel: CancellationToken::new(), output: dir.join("out.wav") };
                std::fs::write(run.output(), b"RIFF").unwrap();
                manager.finish(&run, 2000, JobKind::Conversion, Output { name: "out.wav".to_string(), parent_ino, save: true }, Ok(())).await;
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
        assert_eq!((taken.state, taken.output_name.as_str()), (JobState::Completed, "out.wav"), "{:?}", taken.error);
        assert!(state.metadata.lookup(folder.id, "out.wav").unwrap().is_some());
        let sent = serde_json::to_string(&taken).unwrap();
        assert!(!sent.contains(crate::common::scratch::work_dir(USER_JOBS_WORK_KIND).to_str().unwrap()), "{sent}");
        assert!(manager.get(&taken.id, 2001, false).is_none(), "another user's job is not found");
        assert!(manager.get(&taken.id, 2001, true).is_some(), "an admin finds it");
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// The news of a job's changes goes out with its owner, once per change.
    #[tokio::test]
    async fn every_change_of_a_job_is_news() {
        let (manager, _state) = manager();
        let mut news = manager.news();
        let _turns = manager.hold_turns(7);
        let job = manager.start(7, "clip.mp4".to_string(), a_conversion(PathBuf::from("/nonexistent/clip.mp4")), output(false)).unwrap();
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
        let manager = UserJobManager::new(state.files.clone());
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
                source_name: String::new(),
                output_name: String::new(),
                output_uuid: None,
                save_to_storage: false,
            };
            manager.table.entries.lock().insert(id.to_string(), Entry { job, owner_uid: 1, cancel: CancellationToken::new(), dir });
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

    /// The frontend's types are this module's: made by this test.
    #[test]
    fn the_frontend_types_are_generated_from_the_jobs() {
        use ts_rs::TS;
        let cfg = ts_rs::Config::new().with_large_int("number");
        let exported = |declaration: String| match declaration.strip_prefix("type ") {
            Some(rest) => format!("export type {rest}\n\n"),
            None => format!("{}\n\n", declaration.replacen("\ntype ", "\nexport type ", 1)),
        };
        let mut out = String::from(
            "// Made from apps/backend-rs/src/services/user_jobs/mod.rs by its test\n\
             // `the_frontend_types_are_generated_from_the_jobs`. Not to be edited:\n\
             // run `RAG_WRITE_GENERATED=1 cargo test --lib -- the_frontend_types` and commit it.\n\n",
        );
        for declaration in [JobKind::decl(&cfg), JobState::decl(&cfg), UserJob::decl(&cfg)] {
            out.push_str(&exported(declaration));
        }
        let out = out.trim_end().to_string() + "\n";
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../frontend-web/src/types/userJobs.generated.ts");
        if std::env::var_os("RAG_WRITE_GENERATED").is_some() {
            std::fs::write(&path, &out).unwrap();
        }
        let written = std::fs::read_to_string(&path).unwrap_or_default();
        assert!(written == out, "userJobs.generated.ts is not what the jobs make: write it again with RAG_WRITE_GENERATED=1 and commit it");
    }
}
