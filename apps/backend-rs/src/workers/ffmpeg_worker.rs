use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::process::Stdio;
use parking_lot::Mutex;
use std::sync::Arc;
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

use crate::common::converter::Converter;
use crate::common::process::{self, GroupedChild};
use crate::common::hwaccel::FfmpegHwAccel;
use crate::common::inode::{Acl, FileKind};
use crate::common::metadata::MetadataStore;
use crate::workers::media_jobs::{self, MediaJobClass};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub enum JobStatus {
    Pending,
    Running,
    Completed,
    Failed(String),
    Cancelled,
}

/// A server path in a job, kept for the worker and sent as "": the job's
/// owner reads the job, and it named the storage pool, the blob and the data
/// directory (security-review-2026-10-07.md SC-37).
fn not_sent<S: serde::Serializer>(_: &str, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_str("")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConversionJob {
    pub id: String,
    #[serde(serialize_with = "not_sent")]
    pub source: String,
    #[serde(serialize_with = "not_sent")]
    pub target: String,
    pub status: JobStatus,
    pub progress: f32,
    pub created_at: u64,
    pub output_uuid: Option<String>,
    pub output_filename: Option<String>,
    pub parent_ino: Option<u64>,
    pub save_to_storage: bool,
    /// uid that started the job; status/cancel/download are restricted to this
    /// user (or an admin).
    #[serde(default)]
    pub owner_uid: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConversionActivity {
    pub pending: usize,
    pub running: usize,
    pub active: usize,
    pub total: usize,
}

/// Where conversion outputs wait to be saved or downloaded
/// (`$RAG_DATA_DIR/tmp/conversions`): a converted video is as large as its
/// source, and the RAM-backed /tmp held it until the 24-hour sweep (PA-103).
const CONVERSION_WORK_KIND: &str = "conversions";

/// The longest line of ffmpeg's `-progress` output that is read (a real one
/// is a few tens of bytes).
const PROGRESS_LINE_MAX: usize = 4096;

/// How many conversions one user may have running or waiting, and how many of
/// them may run at once (the rest wait for their own to end, holding no slot
/// of the media-job gate), and how many there may be in all. A user could
/// start as many as they liked, each holding a slot for as long as the video
/// is long, and the thumbnails, previews and index extraction of everyone
/// else waited (security-review-2026-10-10.md SD-19).
/// How often a running conversion's disk is looked at for the free-space floor
/// (SE-59): ffmpeg writes at most some hundred MB a second.
const DISK_FLOOR_LOOK_EVERY: std::time::Duration = std::time::Duration::from_secs(2);
const MAX_ACTIVE_JOBS_PER_USER: usize = 8;
const MAX_RUNNING_JOBS_PER_USER: usize = 2;
const MAX_ACTIVE_JOBS: usize = 64;

/// Why a conversion was not started.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartRefused {
    /// The user has as many running or waiting as they may.
    TooManyForUser,
    /// All users together do.
    Busy,
    /// The disk the output is written to has no room above the free-space
    /// floor (security-review-2026-10-12.md SE-59).
    DiskFull,
}

impl std::fmt::Display for StartRefused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            StartRefused::TooManyForUser => write!(
                f,
                "Too many conversions of yours are running or waiting (at most {MAX_ACTIVE_JOBS_PER_USER}); wait for one to finish or cancel one"
            ),
            StartRefused::Busy => write!(f, "The server has as many conversions running or waiting as it takes; try again later"),
            StartRefused::DiskFull => write!(f, "Not enough free disk space to convert"),
        }
    }
}

/// How long a conversion of `duration` seconds of sound or video may run:
/// half an hour, and twenty times the length (a software encoder is slower
/// than the sound it writes), a day at most. Past it ffmpeg is stopped, and
/// the slot is free for the next: a conversion that would not end held it
/// for good, with no limit but its owner's cancel (SD-19).
fn conversion_time_limit(duration: f64) -> std::time::Duration {
    let seconds = if duration.is_finite() && duration > 0.0 { duration } else { 0.0 };
    std::time::Duration::from_secs_f64((1800.0 + 20.0 * seconds).min(24.0 * 3600.0))
}

type ActiveTasks = Arc<Mutex<HashMap<String, (tokio::task::JoinHandle<()>, CancellationToken)>>>;

/// Whether `uid` may still write the folder an output goes to. Asked again
/// when the output goes in, which can be hours after the request was checked
/// (SC-37). The API sets it once its state exists.
pub type WriteCheck = Arc<dyn Fn(&crate::common::inode::Inode, u32) -> bool + Send + Sync>;

pub struct ConversionManager {
    jobs: Arc<Mutex<HashMap<String, ConversionJob>>>,
    write_check: Arc<parking_lot::RwLock<Option<WriteCheck>>>,
    /// A running job's task and its cancel signal. Cancelling signals rather
    /// than aborting: aborting dropped the task with ffmpeg still running and
    /// its media slot already free (PA-99).
    active_tasks: ActiveTasks,
    /// Per user, the places for their conversions to run at once
    /// ([`MAX_RUNNING_JOBS_PER_USER`]); taken before a media-job slot.
    user_slots: Arc<Mutex<HashMap<u32, Arc<tokio::sync::Semaphore>>>>,
    metadata: Arc<dyn MetadataStore>,
    event_tx: tokio::sync::broadcast::Sender<crate::common::event::FsEvent>,
}

/// Which slot class a conversion queues under. Image inputs finish in seconds,
/// so they go ahead of video/audio; both go ahead of the upload pipeline and
/// the indexers (see `workers::media_jobs`).
fn job_class(source_media_type: &str) -> MediaJobClass {
    if source_media_type == "image" {
        MediaJobClass::ConvertImage
    } else {
        MediaJobClass::ConvertMedia
    }
}

impl ConversionManager {
    pub fn new(
        metadata: Arc<dyn MetadataStore>,
        event_tx: tokio::sync::broadcast::Sender<crate::common::event::FsEvent>,
    ) -> Self {
        Self {
            jobs: Arc::new(Mutex::new(HashMap::new())),
            write_check: Arc::new(parking_lot::RwLock::new(None)),
            active_tasks: Arc::new(Mutex::new(HashMap::new())),
            user_slots: Arc::new(Mutex::new(HashMap::new())),
            metadata,
            event_tx,
        }
    }

    /// How a finished job asks whether its owner may still write the folder.
    pub fn set_write_check(&self, check: WriteCheck) {
        *self.write_check.write() = Some(check);
    }

    pub fn spawn_background_tasks(&self) {
        // Outputs of the previous run: its jobs lived in memory and are gone,
        // so nobody can download these any more.
        crate::common::scratch::clear_work_dir(CONVERSION_WORK_KIND);
        let jobs_clone = self.jobs.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(std::time::Duration::from_secs(3600)); // Every hour
            loop {
                interval.tick().await;
                Self::cleanup_old_temp_files(&jobs_clone).await;
            }
        });
    }

    pub fn get_activity(&self) -> ConversionActivity {
        let jobs = self.jobs.lock();
        let pending = jobs
            .values()
            .filter(|job| matches!(job.status, JobStatus::Pending))
            .count();
        let running = jobs
            .values()
            .filter(|job| matches!(job.status, JobStatus::Running))
            .count();

        ConversionActivity {
            pending,
            running,
            active: pending + running,
            total: jobs.len(),
        }
    }

    /// `source` is held until the job is over: for a file its backend
    /// opened, its path names the open descriptor, and the job reads that
    /// file, not whatever took its place since the request was checked
    /// (security-review-2026-10-06.md SR-93).
    pub fn start_job(
        &self,
        source_read: crate::storage::local_read::LocalRead,
        source_media_type: &'static str,
        format: String,
        options: Option<HashMap<String, String>>,
        output_filename: String,
        parent_ino: u64,
        owner_uid: u32,
        save_to_storage: bool,
    ) -> Result<String, StartRefused> {
        // Where the output is written, and about as large as the source (a
        // converted video is; a sound written as PCM can be larger). The
        // floor is held before the job is made, as an upload's is, so a job
        // that cannot be written is not started at all, and what it is
        // admitted for stays reserved until it has run, so that the jobs
        // waiting in the queue are not all measured against the same free
        // space. A job that grows past it is stopped by the look kept while
        // it runs (SE-59).
        let expected = std::fs::metadata(source_read.path()).map(|meta| meta.len()).unwrap_or(0);
        let reserved = crate::common::disk_floor::admit_server_write(
            crate::common::scratch::work_dir(CONVERSION_WORK_KIND),
            expected,
        )
        .map_err(|_| StartRefused::DiskFull)?;
        // The count and the insert under one lock, so that requests at the
        // same moment cannot each see room.
        let mut jobs = self.jobs.lock();
        let waiting_or_running = |status: &JobStatus| matches!(status, JobStatus::Pending | JobStatus::Running);
        let (mut all, mut mine) = (0, 0);
        for job in jobs.values().filter(|job| waiting_or_running(&job.status)) {
            all += 1;
            mine += usize::from(job.owner_uid == owner_uid);
        }
        if mine >= MAX_ACTIVE_JOBS_PER_USER {
            return Err(StartRefused::TooManyForUser);
        }
        if all >= MAX_ACTIVE_JOBS {
            return Err(StartRefused::Busy);
        }
        let job_id = uuid::Uuid::new_v4().to_string();
        let source = source_read.path().to_string_lossy().into_owned();

        // Use temp dir for ffmpeg output
        let temp_dir = crate::common::scratch::work_dir(CONVERSION_WORK_KIND);
        let _ = std::fs::create_dir_all(&temp_dir);
        let temp_output = temp_dir.join(format!("{}_{}", job_id, output_filename));
        let temp_output_str = temp_output.to_string_lossy().into_owned();

        let job = ConversionJob {
            id: job_id.clone(),
            source: source.clone(),
            target: temp_output_str.clone(),
            status: JobStatus::Pending,
            progress: 0.0,
            created_at: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_secs(),
            output_uuid: None,
            output_filename: Some(output_filename.clone()),
            parent_ino: Some(parent_ino),
            save_to_storage,
            owner_uid,
        };

        jobs.insert(job_id.clone(), job);
        drop(jobs);

        crate::util::log_event(
            self.metadata.as_ref(),
            "FFMPEG",
            "START",
            "INFO",
            0,
            None,
            Some(&source),
            &format!("Starting conversion to {} (Job: {})", format, job_id),
        );

        // Log job start. The owner reads this row: the name of what is
        // made, not the server path it is made from (SC-37).
        let _ = self.metadata.log_audit(crate::common::audit::AuditEntry {
            id: None,
            timestamp: std::time::SystemTime::now(),
            uid: owner_uid,
            gid: 1000,
            action: "START".to_string(),
            path: output_filename.clone(),
            status: 0,
            detail: Some(format!(
                "service=FFMPEG; Job ID: {}, Format: {}",
                job_id, format
            )),
        });

        let jobs_clone = self.jobs.clone();
        let active_tasks_clone = self.active_tasks.clone();
        let job_id_clone = job_id.clone();
        let cancel = CancellationToken::new();
        let task_cancel = cancel.clone();
        let metadata = self.metadata.clone();
        let event_tx = self.event_tx.clone();
        let write_check = self.write_check.read().clone();
        let user_slots = self
            .user_slots
            .lock()
            .entry(owner_uid)
            .or_insert_with(|| Arc::new(tokio::sync::Semaphore::new(MAX_RUNNING_JOBS_PER_USER)))
            .clone();

        let handle = tokio::spawn(async move {
            // The user's own turn first: their conversions beyond
            // `MAX_RUNNING_JOBS_PER_USER` wait here, holding no slot of the
            // gate for the others (SD-19).
            let _user_turn = tokio::select! {
                turn = user_slots.acquire_owned() => turn,
                _ = task_cancel.cancelled() => {
                    active_tasks_clone.lock().remove(&job_id_clone);
                    return;
                }
            };
            // Queue for a media slot. The job stays `Pending` (and shows as
            // queued in the UI) until one frees up; conversions outrank the
            // upload pipeline and the indexers, images outrank everything,
            // though they hold only part of the gate between them.
            // A job cancelled while it waits never takes a slot.
            let _permit = tokio::select! {
                permit = media_jobs::acquire(job_class(source_media_type)) => permit,
                _ = task_cancel.cancelled() => {
                    active_tasks_clone.lock().remove(&job_id_clone);
                    return;
                }
            };

            // Run ffmpeg
            Self::run_ffmpeg(
                jobs_clone.clone(),
                job_id_clone.clone(),
                source,
                source_media_type,
                temp_output_str.clone(),
                format,
                options,
                metadata.clone(),
                owner_uid,
                &task_cancel,
            )
            .await;
            // ffmpeg is done with the source, and with what it was admitted
            // to write: the output is on the disk now, and taking it in
            // below is measured on its own.
            drop(source_read);
            drop(reserved);
            if task_cancel.is_cancelled() {
                // ffmpeg is killed and reaped by now; what it wrote goes, and
                // only then does the slot (`_permit`) come free.
                let _ = tokio::fs::remove_file(&temp_output_str).await;
                active_tasks_clone.lock().remove(&job_id_clone);
                return;
            }

            // Check if completed successfully
            let (completed, save) = {
                let jobs_guard = jobs_clone.lock();
                if let Some(j) = jobs_guard.get(&job_id_clone) {
                    (j.status == JobStatus::Completed, j.save_to_storage)
                } else {
                    (false, false)
                }
            };

            if completed {
                if save {
                    // Register output to VFS
                    Self::register_to_vfs(
                        jobs_clone,
                        &job_id_clone,
                        &temp_output_str,
                        &output_filename,
                        parent_ino,
                        owner_uid,
                        &metadata,
                        event_tx,
                        write_check,
                    )
                    .await;
                } else {
                    crate::util::log_event(
                        metadata.as_ref(),
                        "FFMPEG",
                        "STOP",
                        "INFO",
                        0,
                        None,
                        None,
                        &format!("Conversion job {} completed (download only)", job_id_clone),
                    );
                }
            }

            // Remove from active tasks
            {
                let mut tasks = active_tasks_clone.lock();
                tasks.remove(&job_id_clone);
            }
        });

        {
            let mut tasks = self.active_tasks.lock();
            tasks.insert(job_id.clone(), (handle, cancel));
        }

        Ok(job_id)
    }

    pub fn cancel_job(&self, job_id: &str) {
        let tasks = self.active_tasks.lock();
        if let Some((_, cancel)) = tasks.get(job_id) {
            // The task kills ffmpeg, waits for it, removes the partial output
            // and then releases its slot (PA-99).
            cancel.cancel();

            let mut jobs = self.jobs.lock();
            if let Some(job) = jobs.get_mut(job_id) {
                job.status = JobStatus::Cancelled;
            }

            crate::util::log_event(
                self.metadata.as_ref(),
                "FFMPEG",
                "CANCEL",
                "INFO",
                0,
                None,
                None,
                &format!("Conversion job {} cancelled by user", job_id),
            );
        }
    }

    async fn cleanup_old_temp_files(jobs: &Arc<Mutex<HashMap<String, ConversionJob>>>) {
        let temp_dir = crate::common::scratch::work_dir(CONVERSION_WORK_KIND);
        if !temp_dir.exists() {
            return;
        }

        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();

        // Remove jobs older than 24 hours from memory and disk
        let mut to_remove = Vec::new();
        {
            let jobs_guard = jobs.lock();
            for job in jobs_guard.values() {
                if now - job.created_at > 86400 {
                    to_remove.push(job.id.clone());
                }
            }
        }

        for id in to_remove {
            let target_path = {
                let mut jobs_guard = jobs.lock();
                jobs_guard.remove(&id).map(|j| j.target)
            };
            if let Some(path) = target_path {
                let _ = tokio::fs::remove_file(path).await;
            }
        }

        // Also scan temp dir for orphaned files not in jobs map
        if let Ok(mut entries) = tokio::fs::read_dir(&temp_dir).await {
            while let Ok(Some(entry)) = entries.next_entry().await {
                if let Ok(meta) = entry.metadata().await {
                    if let Ok(modified) = meta.modified() {
                        if let Ok(elapsed) = modified.elapsed() {
                            if elapsed.as_secs() > 86400 {
                                let _ = tokio::fs::remove_file(entry.path()).await;
                            }
                        }
                    }
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn register_to_vfs(
        jobs: Arc<Mutex<HashMap<String, ConversionJob>>>,
        job_id: &str,
        temp_path: &str,
        output_filename: &str,
        parent_ino: u64,
        owner_uid: u32,
        metadata: &Arc<dyn MetadataStore>,
        event_tx: tokio::sync::broadcast::Sender<crate::common::event::FsEvent>,
        write_check: Option<WriteCheck>,
    ) {
        if !Path::new(temp_path).exists() {
            crate::util::log_event(
                metadata.as_ref(),
                "FFMPEG",
                "ERROR",
                "ERROR",
                0,
                None,
                Some(temp_path),
                &format!("Converted file does not exist: {}", temp_path),
            );
            let mut jobs_guard = jobs.lock();
            if let Some(job) = jobs_guard.get_mut(job_id) {
                job.status = JobStatus::Failed("Converted file missing".to_string());
            }
            return;
        }

        // Determine actual filename (handle conflicts)
        let mut final_filename = output_filename.to_string();
        let parent = match metadata.get_inode(parent_ino) {
            Ok(Some(parent)) if parent.kind == FileKind::Directory => parent,
            Ok(Some(_)) => {
                crate::util::log_structured_error(
                    metadata.as_ref(),
                    parent_ino,
                    None,
                    None,
                    "Conversion output parent is not a directory",
                );
                let mut jobs_guard = jobs.lock();
                if let Some(job) = jobs_guard.get_mut(job_id) {
                    job.status = JobStatus::Failed("Parent is not a directory".to_string());
                }
                return;
            }
            Ok(None) => {
                crate::util::log_structured_error(
                    metadata.as_ref(),
                    parent_ino,
                    None,
                    None,
                    "Conversion output parent not found",
                );
                let mut jobs_guard = jobs.lock();
                if let Some(job) = jobs_guard.get_mut(job_id) {
                    job.status = JobStatus::Failed("Parent not found".to_string());
                }
                return;
            }
            Err(e) => {
                crate::util::log_structured_error(
                    metadata.as_ref(),
                    parent_ino,
                    None,
                    None,
                    &format!("Failed to read conversion output parent: {}", e),
                );
                return;
            }
        };

        // The owner's write access, asked again now: it was checked when the
        // job was asked for, and taking it away since did not stop the
        // output going in (SC-37).
        if write_check.as_ref().is_some_and(|may_write| !may_write(&parent, owner_uid)) {
            crate::util::log_structured_error(
                metadata.as_ref(),
                parent_ino,
                None,
                None,
                "Conversion output refused: the owner can no longer write the folder",
            );
            let _ = tokio::fs::remove_file(temp_path).await;
            let mut jobs_guard = jobs.lock();
            if let Some(job) = jobs_guard.get_mut(job_id) {
                job.status = JobStatus::Failed("Write access to the folder was taken away".to_string());
            }
            return;
        }

        let mut counter = 1;
        let stem = std::path::Path::new(output_filename)
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let ext = std::path::Path::new(output_filename)
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("");
        while matches!(metadata.lookup(parent.id, &final_filename), Ok(Some(_))) {
            final_filename = if ext.is_empty() {
                format!("{}_{}", stem, counter)
            } else {
                format!("{}_{}.{}", stem, counter, ext)
            };
            counter += 1;
        }

        let mut acl = Acl::default();
        if parent.acl.inherit {
            acl.entries = parent.acl.entries.clone();
            acl.inherit = true;
            acl.inherit_owner = parent.acl.inherit_owner;
        }
        let (owner_uid, owner_gid) = if parent.acl.inherit_owner {
            (parent.owner_uid, parent.owner_gid)
        } else {
            let owner_gid = if (parent.mode & 0o2000) != 0 {
                parent.owner_gid
            } else {
                1000
            };
            (owner_uid, owner_gid)
        };

        let new_inode = match metadata.import_file(
            parent_ino,
            &final_filename,
            Path::new(temp_path),
            owner_uid,
            owner_gid,
            0o644,
            acl,
            None,
        ) {
            Ok(inode) => inode,
            Err(e) => {
                crate::util::log_structured_error(
                    metadata.as_ref(),
                    parent_ino,
                    None,
                    Some(temp_path),
                    &format!("Failed to import conversion output: {}", e),
                );
                let mut jobs_guard = jobs.lock();
                if let Some(job) = jobs_guard.get_mut(job_id) {
                    job.status = JobStatus::Failed(format!("Failed to import output: {}", e));
                }
                return;
            }
        };
        let new_ino_id = new_inode.id;
        let new_uuid = new_inode.file_uuid.clone();

        if new_uuid.is_none() {
            crate::util::log_structured_error(
                metadata.as_ref(),
                new_ino_id,
                None,
                None,
                "Imported conversion output has no backend file id",
            );
        }

        // Update job with output info
        {
            let mut jobs_guard = jobs.lock();
            if let Some(job) = jobs_guard.get_mut(job_id) {
                job.output_uuid = new_uuid.clone();
                job.output_filename = Some(final_filename.clone());
            }
        }

        // Clean up temp file
        let _ = tokio::fs::remove_file(temp_path).await;

        // Broadcast Event (the RAG event worker picks FileCreated up and
        // queues the rag_index task)
        let _ = event_tx.send(crate::common::event::FsEvent::FileCreated {
            ino: new_ino_id,
            parent_ino,
            name: final_filename.clone(),
        });

        // Log registration
        let _ = metadata.log_audit(crate::common::audit::AuditEntry {
            id: None,
            timestamp: std::time::SystemTime::now(),
            uid: owner_uid,
            gid: 1000,
            action: "STOP".to_string(),
            path: final_filename.clone(),
            status: 0,
            detail: Some(format!(
                "service=FFMPEG; Job {} registered as backend id {:?}",
                job_id, new_uuid
            )),
        });

        crate::util::log_event(
            metadata.as_ref(),
            "FFMPEG",
            "STOP",
            "INFO",
            new_ino_id,
            new_uuid.as_deref(),
            Some(&final_filename),
            &format!("Conversion job {} completed and registered to VFS", job_id),
        );
    }

    pub fn get_job(&self, job_id: &str) -> Option<ConversionJob> {
        let jobs = self.jobs.lock();
        jobs.get(job_id).cloned()
    }

    pub fn get_all_jobs(&self) -> Vec<ConversionJob> {
        let jobs = self.jobs.lock();
        jobs.values().cloned().collect()
    }

    async fn get_duration(source: &str) -> Option<f64> {
        let mut command = crate::common::ffmpeg::ffprobe(Path::new(source));
        command.args([
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
        ]);
        // A header read; a probe that hangs is killed, not waited on forever.
        let output = command.run(std::time::Duration::from_secs(60)).await.ok()?;

        if output.status.success() {
            let duration_str = String::from_utf8_lossy(&output.stdout);
            duration_str.trim().parse::<f64>().ok()
        } else {
            None
        }
    }

    /// ffmpeg converting `source` into `target`, a file this process made
    /// and hands over open: ffmpeg runs as the converter user, who cannot
    /// write in the conversions' scratch directory
    /// (security-review-2026-10-06.md SR-44). Without an extension to go by,
    /// the output's muxer is named from `format`.
    fn build_ffmpeg_command(
        source: &str,
        target: &std::fs::File,
        format: &str,
        options: Option<&HashMap<String, String>>,
        hw: Option<FfmpegHwAccel>,
    ) -> Result<Converter, String> {
        let output_format = crate::common::ffmpeg::output_format_args(format)
            .ok_or_else(|| format!("no output format for .{format}"))?;
        let mut cmd = crate::common::ffmpeg::ffmpeg();
        if hw.is_some() {
            // The hardware decoder opens the GPU's nodes; a software
            // conversion has no use for them (security-review-2026-10-12.md SE-40).
            cmd.with_gpu();
        }
        // Errors only, and no statistics line: the failure is the end of
        // stderr (the job reports the last line of it), and what it writes
        // otherwise grows with the length of the video (SD-18).
        cmd.args(["-hide_banner", "-loglevel", "error", "-nostats"]);
        cmd.arg("-nostdin");

        let hw_mp4_encode = format == "mp4";
        match hw {
            Some(FfmpegHwAccel::Cuda) => {
                // NVDEC decode; frames return to system memory so any encoder
                // (h264_nvenc included — it uploads internally) can consume them.
                cmd.args(["-hwaccel", "cuda"]);
            }
            Some(FfmpegHwAccel::Vaapi) => {
                cmd.args(["-hwaccel", "vaapi", "-hwaccel_device", "/dev/dri/renderD128"]);
                if hw_mp4_encode {
                    // h264_vaapi consumes VAAPI surfaces; keep frames on the GPU.
                    // For software targets (webm/gif/...) frames must come back
                    // to system memory, so no output format is forced there.
                    cmd.args(["-hwaccel_output_format", "vaapi"]);
                }
            }
            None => {}
        }

        cmd.ffmpeg_input(Path::new(source));
        cmd.arg("-progress").arg("pipe:1");

        let mut vcodec_set = false;
        if let Some(opts) = options {
            if let Some(q) = opts.get("quality") {
                let qp = match q.as_str() {
                    "high" => Some("18"),
                    "medium" => Some("23"),
                    "low" => Some("28"),
                    _ => None,
                };
                if let Some(qp) = qp {
                    match hw {
                        Some(FfmpegHwAccel::Cuda) if hw_mp4_encode => {
                            cmd.args(["-c:v", "h264_nvenc", "-cq", qp]);
                            vcodec_set = true;
                        }
                        Some(FfmpegHwAccel::Vaapi) if hw_mp4_encode => {
                            cmd.args(["-c:v", "h264_vaapi", "-qp", qp]);
                            vcodec_set = true;
                        }
                        _ => {
                            cmd.args(["-crf", qp]);
                        }
                    }
                }
            }
        }

        // Ensure some defaults if no encoder specified
        if hw_mp4_encode && !vcodec_set {
            match hw {
                Some(FfmpegHwAccel::Cuda) => {
                    cmd.args(["-c:v", "h264_nvenc"]);
                }
                Some(FfmpegHwAccel::Vaapi) => {
                    cmd.args(["-c:v", "h264_vaapi"]);
                }
                None => {}
            }
        }

        if requires_single_frame_image_output(format) {
            cmd.args(["-frames:v", "1"]);
        }

        cmd.ffmpeg_output(target, output_format);
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());
        Ok(cmd)
    }

    /// Run one ffmpeg attempt, reporting progress. On `cancel`, ffmpeg is
    /// killed and waited for, and this returns `Interrupted`.
    async fn execute_ffmpeg(
        jobs: &Arc<Mutex<HashMap<String, ConversionJob>>>,
        job_id: &str,
        cmd: Converter,
        duration: f64,
        limit: std::time::Duration,
        cancel: &CancellationToken,
        output_dir: Option<&Path>,
    ) -> std::io::Result<(std::process::ExitStatus, String)> {
        let cancelled = || std::io::Error::new(std::io::ErrorKind::Interrupted, "cancelled");
        // The workspace stays until ffmpeg is gone.
        let (cmd, _workspace) = cmd.into_command()?;
        // Its own process group, killed when the job ends or is cancelled
        // (and when this task goes): what ffmpeg started does not outlive it
        // (SD-18).
        let mut running = GroupedChild::spawn(Command::from(cmd))?;
        let stdout = running.take_stdout().expect("the command pipes stdout");
        // Its end only, where the error is, as every converter's (SC-14): a
        // converter that a crafted file took over could write without end.
        let stderr = running.take_stderr();
        let stderr_task = tokio::spawn(async move {
            match stderr {
                Some(stderr) => process::read_tail(stderr).await,
                None => Vec::new(),
            }
        });

        // `-progress pipe:1` lines (`key=value`), each cut at the most one
        // may be: a line with no end is not held in memory.
        let progress = process::for_each_line(stdout, PROGRESS_LINE_MAX, |line| {
            let line = line.trim();
            if let Some(value) = line.strip_prefix("out_time_us=") {
                if let Ok(us) = value.parse::<u64>() {
                    let current_seconds = us as f64 / 1_000_000.0;
                    if duration > 0.0 {
                        let progress = (current_seconds / duration * 100.0).min(99.0) as f32;
                        let mut jobs_guard = jobs.lock();
                        if let Some(job) = jobs_guard.get_mut(job_id) {
                            job.progress = progress;
                        }
                    }
                }
            }
        });
        let status = tokio::select! {
            (_, status) = async { tokio::join!(progress, running.wait()) } => status?,
            _ = cancel.cancelled() => {
                running.kill().await;
                return Err(cancelled());
            }
            // Out of time: ffmpeg and what it started are stopped, and the
            // job's slot is free for the next (SD-19).
            _ = tokio::time::sleep(limit) => {
                running.kill().await;
                return Err(std::io::Error::new(
                    std::io::ErrorKind::TimedOut,
                    format!("the conversion ran longer than {} minutes and was stopped", limit.as_secs() / 60),
                ));
            }
            // ffmpeg writes its output on the data disk by itself, and a
            // small source can make a far larger output (a long silence as
            // PCM): the disk is looked at while it runs, at once when it
            // leaves the queue and then every few seconds, and the job is
            // stopped at the floor (security-review-2026-10-12.md SE-59).
            _ = async {
                match output_dir {
                    Some(dir) => crate::common::disk_floor::until_under_floor(dir.to_path_buf(), DISK_FLOOR_LOOK_EVERY).await,
                    None => std::future::pending().await,
                }
            } => {
                running.kill().await;
                return Err(std::io::Error::new(
                    std::io::ErrorKind::StorageFull,
                    "the disk ran down to its free-space floor and the conversion was stopped",
                ));
            }
        };
        let stderr_text = String::from_utf8_lossy(&stderr_task.await.unwrap_or_default()).into_owned();
        Ok((status, stderr_text))
    }

    async fn run_ffmpeg(
        jobs: Arc<Mutex<HashMap<String, ConversionJob>>>,
        job_id: String,
        source: String,
        source_media_type: &'static str,
        target: String,
        format: String,
        options: Option<HashMap<String, String>>,
        metadata: Arc<dyn MetadataStore>,
        owner_uid: u32,
        cancel: &CancellationToken,
    ) {
        let duration = Self::get_duration(&source).await.unwrap_or(0.0);
        if cancel.is_cancelled() {
            return;
        }

        {
            let mut jobs_guard = jobs.lock();
            if let Some(job) = jobs_guard.get_mut(&job_id) {
                job.status = JobStatus::Running;
            }
        }

        // Hardware acceleration for video inputs only: forcing hwaccel onto
        // image decoders (mjpeg/png/...) or cover-art streams in audio files
        // makes ffmpeg abort with "No device available for decoder". The probe
        // verifies the driver stack actually works, and a failed hardware
        // attempt still falls back to the software pipeline once.
        let mut hw = if source_media_type == "video" {
            crate::common::hwaccel::ffmpeg_hwaccel()
        } else {
            None
        };

        // Made here and handed to ffmpeg open (see build_ffmpeg_command);
        // emptied before each attempt.
        let target_file = crate::common::converter::create_output(Path::new(&target));
        loop {
            let attempt = match &target_file {
                Ok(file) => match crate::common::converter::rewind_output(file)
                    .map_err(|error| error.to_string())
                    .and_then(|()| Self::build_ffmpeg_command(&source, file, &format, options.as_ref(), hw))
                {
                    Ok(cmd) => {
                        Self::execute_ffmpeg(
                            &jobs,
                            &job_id,
                            cmd,
                            duration,
                            conversion_time_limit(duration),
                            cancel,
                            Path::new(&target).parent(),
                        )
                        .await
                    }
                    Err(error) => Err(std::io::Error::other(error)),
                },
                Err(error) => Err(std::io::Error::new(error.kind(), format!("could not create the output: {error}"))),
            };
            // Cancelled: the status is already `Cancelled`; no retry, no failure.
            if cancel.is_cancelled() {
                return;
            }
            let attempt_kind = attempt.as_ref().err().map(std::io::Error::kind);
            let (err_msg, exit_code) = match attempt
            {
                Ok((status, _)) if status.success() => {
                    let mut jobs_guard = jobs.lock();
                    if let Some(job) = jobs_guard.get_mut(&job_id) {
                        job.status = JobStatus::Completed;
                        job.progress = 100.0;
                    }
                    return;
                }
                Ok((status, stderr_text)) => {
                    let detail = stderr_text
                        .lines()
                        .rev()
                        .find(|line| !line.trim().is_empty())
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    let err_msg = if detail.is_empty() {
                        format!("FFMPEG exited with {}", status)
                    } else {
                        format!("FFMPEG exited with {}: {}", status, detail)
                    };
                    (err_msg, status.code().unwrap_or(1))
                }
                Err(e) => (e.to_string(), 1),
            };

            // Out of time is not the hardware's doing: no second try, with
            // the whole limit again (SD-19).
            // Nor is a disk at its floor (SE-59), which a second try writes
            // into again.
            let timed_out = matches!(&attempt_kind, Some(std::io::ErrorKind::TimedOut | std::io::ErrorKind::StorageFull));
            if let (Some(accel), false) = (hw, timed_out) {
                hw = None;
                crate::util::log_event(
                    metadata.as_ref(),
                    "FFMPEG",
                    "RETRY",
                    "WARN",
                    0,
                    None,
                    Some(&source),
                    &format!(
                        "{} attempt failed for job {}, retrying with software pipeline: {}",
                        accel.name(),
                        job_id,
                        err_msg
                    ),
                );
                let mut jobs_guard = jobs.lock();
                if let Some(job) = jobs_guard.get_mut(&job_id) {
                    job.progress = 0.0;
                }
                continue;
            }

            {
                let mut jobs_guard = jobs.lock();
                if let Some(job) = jobs_guard.get_mut(&job_id) {
                    job.status = JobStatus::Failed(err_msg.clone());
                }
            }
            // What was written before the stop is not kept: it would stay
            // in the work directory for a day, on the disk that ran out.
            if matches!(&attempt_kind, Some(std::io::ErrorKind::StorageFull)) {
                let _ = std::fs::remove_file(&target);
            }
            // Log failure, as the row of the user who started the job (like
            // its START row): it names the source blob and ffmpeg's error,
            // and was written as uid 1000 for anyone with that uid to read
            // (security-review-2026-10-06.md SR-34).
            let _ = metadata.log_audit(crate::common::audit::AuditEntry {
                id: None,
                timestamp: std::time::SystemTime::now(),
                uid: owner_uid,
                gid: 1000,
                action: "ERROR".to_string(),
                path: source.clone(),
                status: exit_code,
                detail: Some(format!("service=FFMPEG; {}", err_msg)),
            });
            return;
        }
    }
}

fn requires_single_frame_image_output(format: &str) -> bool {
    matches!(format, "jpg" | "png")
}

#[cfg(test)]
mod tests {
    use super::requires_single_frame_image_output;
    use std::collections::HashMap;
    use std::sync::Arc;

    /// SE-40: a conversion asks for the GPU only when it is a hardware one;
    /// a software conversion has no use for the GPU's nodes.
    #[test]
    fn only_a_hardware_conversion_asks_for_the_gpu() {
        use crate::common::hwaccel::FfmpegHwAccel;
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-se40-ffmpeg").unwrap();
        let source = dir.path().join("source.mp4");
        std::fs::write(&source, b"not a video").unwrap();
        let target = std::fs::File::create(dir.path().join("target.mp4")).unwrap();
        let build = |hw| super::ConversionManager::build_ffmpeg_command(source.to_str().unwrap(), &target, "mp4", None, hw).unwrap();
        assert!(!build(None).uses_gpu());
        assert!(build(Some(FfmpegHwAccel::Cuda)).uses_gpu());
        assert!(build(Some(FfmpegHwAccel::Vaapi)).uses_gpu());
    }

    /// PA-99: cancelling a running conversion stops ffmpeg and removes what
    /// it had written. (A small source: the suite runs time-limited sandbox
    /// tests alongside.)
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_cancelled_conversion_stops_ffmpeg_and_removes_its_output() {
        let dir = std::env::temp_dir().join(format!("rag-convert-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("source.mp4");
        let made = std::process::Command::new("ffmpeg")
            .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=25:duration=10"])
            .args(["-c:v", "mpeg4", "-q:v", "5"])
            .arg(&source)
            .status()
            .unwrap();
        assert!(made.success());

        let state = crate::api::test_support::test_state();
        let manager = super::ConversionManager::new(state.metadata.clone(), state.event_tx.clone());
        let job_id = manager.start_job(
            crate::storage::local_read::LocalRead::at(source.clone()),
            "video",
            "webm".to_string(),
            None,
            "out.webm".to_string(),
            1,
            0,
            false,
        )
        .unwrap();
        let target = manager.get_job(&job_id).unwrap().target;
        // Until ffmpeg is really at work.
        for _ in 0..100 {
            if std::path::Path::new(&target).exists() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        assert!(std::path::Path::new(&target).exists(), "ffmpeg never started writing");

        manager.cancel_job(&job_id);
        for _ in 0..100 {
            if manager.active_tasks.lock().is_empty() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        assert!(manager.active_tasks.lock().is_empty(), "the job's task did not finish");
        assert!(matches!(manager.get_job(&job_id).unwrap().status, super::JobStatus::Cancelled));
        assert!(!std::path::Path::new(&target).exists(), "the partial output is removed");
        let still_running = std::process::Command::new("pgrep")
            .args(["-f", &target])
            .output()
            .unwrap();
        assert!(still_running.stdout.is_empty(), "ffmpeg is still running");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A job's `ConversionJob` for `execute_ffmpeg` to report progress on.
    fn a_job(id: &str) -> Arc<parking_lot::Mutex<HashMap<String, super::ConversionJob>>> {
        let job = super::ConversionJob {
            id: id.to_string(),
            source: String::new(),
            target: String::new(),
            status: super::JobStatus::Running,
            progress: 0.0,
            created_at: 0,
            output_uuid: None,
            output_filename: None,
            parent_ino: None,
            save_to_storage: false,
            owner_uid: 0,
        };
        Arc::new(parking_lot::Mutex::new(HashMap::from([(id.to_string(), job)])))
    }

    /// A converter running `script` in place of ffmpeg, its stdout and
    /// stderr piped as the job's are.
    fn a_script(script: &str) -> crate::common::converter::Converter {
        let mut command = crate::common::converter::Converter::new("sh");
        command.args(["-c", script]);
        command.stdout(std::process::Stdio::piped());
        command.stderr(std::process::Stdio::piped());
        command
    }

    /// SD-19: one user may have only so many conversions running or waiting,
    /// all users together only so many; a conversion refused is not started
    /// and counts for nothing; and cancelling one makes room.
    #[tokio::test]
    async fn conversions_are_counted_for_each_user_and_in_all() {
        let state = crate::api::test_support::test_state();
        let manager = super::ConversionManager::new(state.metadata.clone(), state.event_tx.clone());
        // Every user's turns are taken, so that what they start waits, as
        // if their conversions ran for long.
        let hold = |uid: u32| {
            let slots = manager
                .user_slots
                .lock()
                .entry(uid)
                .or_insert_with(|| Arc::new(tokio::sync::Semaphore::new(super::MAX_RUNNING_JOBS_PER_USER)))
                .clone();
            slots.try_acquire_many_owned(super::MAX_RUNNING_JOBS_PER_USER as u32).unwrap()
        };
        let start = |uid: u32| {
            manager.start_job(
                crate::storage::local_read::LocalRead::at(std::path::PathBuf::from("/nonexistent/clip.mp4")),
                "video",
                "webm".to_string(),
                None,
                "out.webm".to_string(),
                1,
                uid,
                false,
            )
        };
        let turns = hold(7);
        let mut mine = Vec::new();
        for _ in 0..super::MAX_ACTIVE_JOBS_PER_USER {
            mine.push(start(7).unwrap());
        }
        assert_eq!(start(7).unwrap_err(), super::StartRefused::TooManyForUser);
        assert_eq!(manager.get_activity().pending, super::MAX_ACTIVE_JOBS_PER_USER, "the refused one is not started");
        // Another user is not held up by it.
        let others = hold(8);
        assert!(start(8).is_ok());
        // One cancelled makes room.
        manager.cancel_job(&mine[0]);
        assert!(start(7).is_ok());
        assert_eq!(start(7).unwrap_err(), super::StartRefused::TooManyForUser);

        // All users together: the server's total.
        let mut held = vec![turns, others];
        for uid in 100..200 {
            if manager.get_activity().active >= super::MAX_ACTIVE_JOBS {
                break;
            }
            held.push(hold(uid));
            for _ in 0..super::MAX_ACTIVE_JOBS_PER_USER {
                if start(uid).is_err() {
                    break;
                }
            }
        }
        assert_eq!(manager.get_activity().active, super::MAX_ACTIVE_JOBS);
        assert_eq!(start(5000).unwrap_err(), super::StartRefused::Busy);
        for id in manager.get_all_jobs().iter().map(|job| job.id.clone()).collect::<Vec<_>>() {
            manager.cancel_job(&id);
        }
        drop(held);
    }

    /// SE-59: a conversion writes to the data disk, so it is not started
    /// when that disk is at its free-space floor, and a refused one leaves
    /// no job.
    #[tokio::test]
    async fn a_conversion_is_not_started_on_a_disk_at_its_floor() {
        let state = crate::api::test_support::test_state();
        let manager = super::ConversionManager::new(state.metadata.clone(), state.event_tx.clone());
        let start = || {
            manager.start_job(
                crate::storage::local_read::LocalRead::at(std::path::PathBuf::from("/nonexistent/clip.mp4")),
                "video",
                "webm".to_string(),
                None,
                "out.webm".to_string(),
                1,
                7,
                false,
            )
        };
        {
            let _floor = crate::common::disk_floor::FloorForTest::set(1 << 60);
            assert_eq!(start().unwrap_err(), super::StartRefused::DiskFull);
            assert!(manager.get_all_jobs().is_empty(), "nothing was made for it");
        }
        let _floor = crate::common::disk_floor::FloorForTest::set(0);
        let id = start().unwrap();
        manager.cancel_job(&id);
    }

    /// SE-59: what a conversion is admitted for stays reserved while it waits
    /// and runs, so that conversions queued at the same moment are not each
    /// measured against the same free space; the room comes back when the
    /// job is over.
    #[tokio::test]
    async fn queued_conversions_reserve_the_disk_together() {
        let state = crate::api::test_support::test_state();
        let manager = super::ConversionManager::new(state.metadata.clone(), state.event_tx.clone());
        let work = crate::common::scratch::work_dir(super::CONVERSION_WORK_KIND);
        std::fs::create_dir_all(&work).unwrap();
        let free = crate::common::scratch::free_bytes(&work).unwrap();
        let each = free / 4;
        // A source of that size (sparse), and a floor with room for one and
        // half of the next.
        let source = work.join(format!("source-{}", uuid::Uuid::new_v4()));
        std::fs::File::create(&source).unwrap().set_len(each).unwrap();
        let _floor = crate::common::disk_floor::FloorUnderForTest::set(&work, free - each * 3 / 2);
        let start = || {
            manager.start_job(
                crate::storage::local_read::LocalRead::at(source.clone()),
                "video",
                "webm".to_string(),
                None,
                "out.webm".to_string(),
                1,
                7,
                false,
            )
        };
        // The user's turns are taken, so that the first waits as it would
        // behind other conversions.
        let slots = manager
            .user_slots
            .lock()
            .entry(7)
            .or_insert_with(|| Arc::new(tokio::sync::Semaphore::new(super::MAX_RUNNING_JOBS_PER_USER)))
            .clone();
        let _turns = slots.try_acquire_many_owned(super::MAX_RUNNING_JOBS_PER_USER as u32).unwrap();
        let first = start().expect("room for the first");
        assert_eq!(start().unwrap_err(), super::StartRefused::DiskFull, "the first's room is not offered again");
        // Over (cancelled while it waits): the room is back.
        manager.cancel_job(&first);
        tokio::time::timeout(std::time::Duration::from_secs(10), async {
            loop {
                if manager.active_tasks.lock().is_empty() {
                    return;
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("the cancelled job's task ends");
        let again = start().expect("room again once the first is over");
        manager.cancel_job(&again);
        let _ = std::fs::remove_file(&source);
    }

    /// SE-59: a conversion whose output grows until the disk is at its floor
    /// is stopped while it runs (the output is written by ffmpeg itself, so
    /// the start-up check cannot see it), and one on a disk with room is not.
    #[tokio::test]
    async fn a_conversion_is_stopped_when_its_disk_reaches_the_floor() {
        let dir = std::env::temp_dir().join(format!("rag-se59-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let jobs = a_job("j");
        let cancel = tokio_util::sync::CancellationToken::new();
        let _scarce = crate::common::disk_floor::FloorUnderForTest::set(&dir, u64::MAX);
        let started = std::time::Instant::now();
        let error = super::ConversionManager::execute_ffmpeg(
            &jobs,
            "j",
            a_script("sleep 60"),
            10.0,
            std::time::Duration::from_secs(60),
            &cancel,
            Some(&dir),
        )
        .await
        .unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::StorageFull, "{error}");
        assert!(started.elapsed() < std::time::Duration::from_secs(10), "{:?}", started.elapsed());
        drop(_scarce);

        let _plenty = crate::common::disk_floor::FloorUnderForTest::set(&dir, 1);
        let (status, _) = super::ConversionManager::execute_ffmpeg(
            &jobs,
            "j",
            a_script("printf 'progress=end\\n'"),
            10.0,
            std::time::Duration::from_secs(60),
            &cancel,
            Some(&dir),
        )
        .await
        .unwrap();
        assert!(status.success());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// SD-19: how long a conversion may run follows the length of what it
    /// converts, and ffmpeg is stopped at it, with what it started.
    #[tokio::test]
    async fn a_conversion_is_stopped_at_its_limit() {
        use super::conversion_time_limit as limit;
        let minutes = |duration: f64| limit(duration).as_secs() / 60;
        assert_eq!(minutes(0.0), 30, "no length known");
        assert_eq!(minutes(f64::NAN), 30);
        assert_eq!(minutes(-5.0), 30);
        assert_eq!(minutes(600.0), 30 + 200, "ten minutes of video");
        assert_eq!(limit(1e9), std::time::Duration::from_secs(24 * 3600), "a day at most");

        let dir = std::env::temp_dir().join(format!("rag-sd19-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::set_permissions(&dir, std::os::unix::fs::PermissionsExt::from_mode(0o777)).unwrap();
        let pid_file = dir.join("child");
        let jobs = a_job("j");
        let cancel = tokio_util::sync::CancellationToken::new();
        let command = a_script(&format!("sleep 60 & echo $! > {}; wait", pid_file.display()));
        let started = std::time::Instant::now();
        let error = super::ConversionManager::execute_ffmpeg(&jobs, "j", command, 10.0, std::time::Duration::from_millis(500), &cancel, None)
            .await
            .unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::TimedOut, "{error}");
        assert!(started.elapsed() < std::time::Duration::from_secs(10));
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        let pid: i32 = std::fs::read_to_string(&pid_file).unwrap().trim().parse().unwrap();
        // SAFETY: signal 0 only asks whether the process exists.
        assert_ne!(unsafe { libc::kill(pid, 0) }, 0, "what it started is gone");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// SD-18: what ffmpeg writes is read with a cap. stderr keeps its end (the
    /// error is there); a progress line that never ends is cut, and a good
    /// line after it is still read; and the job's progress is what the
    /// `out_time_us` lines say.
    #[tokio::test]
    async fn ffmpegs_output_is_read_with_a_cap() {
        let jobs = a_job("j");
        let cancel = tokio_util::sync::CancellationToken::new();
        // 60 MB of stderr and of a line with no end, then the lines that
        // count.
        let command = a_script(
            "head -c 60000000 /dev/zero | tr '\\0' 'e' >&2; printf 'LAST ERROR\\n' >&2; \
             printf 'out_time_us=2000000\\n'; head -c 60000000 /dev/zero | tr '\\0' 'x'; printf '\\nout_time_us=5000000\\nprogress=end\\n'",
        );
        let (status, stderr) = super::ConversionManager::execute_ffmpeg(&jobs, "j", command, 10.0, std::time::Duration::from_secs(60), &cancel, None).await.unwrap();
        assert!(status.success());
        assert!(stderr.len() <= crate::common::process::STDERR_TAIL, "{} bytes", stderr.len());
        assert!(stderr.trim_end().ends_with("LAST ERROR"));
        assert!((jobs.lock()["j"].progress - 50.0).abs() < 0.01, "{}", jobs.lock()["j"].progress);
    }

    /// SD-18: what ffmpeg started goes with it, when it ends and when the
    /// job is cancelled: a background child holding the pipes does not keep
    /// the job (nor its slot) waiting, and is gone afterwards.
    #[tokio::test]
    async fn what_ffmpeg_started_goes_with_it() {
        let dir = std::env::temp_dir().join(format!("rag-sd18-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        // The converter is another user as root: it writes its pid here.
        std::fs::set_permissions(&dir, std::os::unix::fs::PermissionsExt::from_mode(0o777)).unwrap();
        let alive = |pid_file: &std::path::Path| {
            let pid: i32 = std::fs::read_to_string(pid_file).unwrap().trim().parse().unwrap();
            // SAFETY: signal 0 only asks whether the process exists.
            unsafe { libc::kill(pid, 0) == 0 }
        };
        // It ends, and leaves a child that holds stdout.
        let pid_file = dir.join("ended");
        let jobs = a_job("j");
        let cancel = tokio_util::sync::CancellationToken::new();
        let command = a_script(&format!("sleep 60 & echo $! > {}; printf 'progress=end\\n'", pid_file.display()));
        let started = std::time::Instant::now();
        let (status, _) = super::ConversionManager::execute_ffmpeg(&jobs, "j", command, 10.0, std::time::Duration::from_secs(60), &cancel, None).await.unwrap();
        assert!(status.success() && started.elapsed() < std::time::Duration::from_secs(10), "{:?}", started.elapsed());
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        assert!(!alive(&pid_file), "the child it left is killed when it ends");

        // It is cancelled while it runs, with a child of its own.
        let pid_file = dir.join("cancelled");
        let command = a_script(&format!("sleep 60 & echo $! > {}; wait", pid_file.display()));
        let stop = cancel.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            stop.cancel();
        });
        let error = super::ConversionManager::execute_ffmpeg(&jobs, "j", command, 10.0, std::time::Duration::from_secs(60), &cancel, None).await.unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::Interrupted);
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        assert!(!alive(&pid_file), "the child is killed with the job");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// SR-93: a conversion reads the file the fs backend opened when the
    /// request was checked. Swapping a directory on the way for a symlink to
    /// the outside before the job runs changes nothing it converts; the
    /// path, opened again by the job, would have led out.
    #[tokio::test]
    async fn a_conversion_reads_the_file_opened_when_it_was_asked_for() {
        use crate::common::metadata::{MetadataStore, ROOT_INODE};
        use std::os::unix::fs::symlink;
        let base = std::env::temp_dir().join(format!("rag-convert-sr93-{}", uuid::Uuid::new_v4()));
        let (root, outside) = (base.join("root"), base.join("outside"));
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let tone = |path: &std::path::Path, seconds: u32| {
            let made = std::process::Command::new("ffmpeg")
                .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi"])
                .arg("-i")
                .arg(format!("sine=duration={seconds}"))
                .arg(path)
                .status()
                .unwrap();
            assert!(made.success());
        };
        tone(&root.join("sub").join("clip.wav"), 1);
        tone(&outside.join("clip.wav"), 6);
        let backend = crate::storage::local_fs_backend::LocalFSBackend::new(
            root.clone(),
            crate::storage::backend_access::BackendAccess::admin_only(),
        );
        let sub = backend.lookup(ROOT_INODE, "sub").unwrap().unwrap();
        let file = backend.lookup(sub, "clip.wav").unwrap().unwrap();
        let source = crate::storage::local_read::local_read(
            &crate::storage::Storage::empty(),
            &backend,
            None,
            file,
        )
        .unwrap();
        std::fs::rename(root.join("sub"), base.join("moved")).unwrap();
        symlink(&outside, root.join("sub")).unwrap();

        let state = crate::api::test_support::test_state();
        let manager = super::ConversionManager::new(state.metadata.clone(), state.event_tx.clone());
        let job_id = manager.start_job(source, "audio", "wav".to_string(), None, "out.wav".to_string(), 1, 0, false).unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
        let job = loop {
            let job = manager.get_job(&job_id).unwrap();
            if matches!(job.status, super::JobStatus::Completed | super::JobStatus::Failed(_)) {
                break job;
            }
            assert!(std::time::Instant::now() < deadline, "the conversion did not finish");
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        };
        assert!(matches!(job.status, super::JobStatus::Completed), "{:?}", job.status);
        let seconds = super::ConversionManager::get_duration(&job.target).await.unwrap();
        assert!(seconds < 2.0, "converted {seconds}s: the file outside, not the one opened");
        let _ = std::fs::remove_dir_all(&base);
    }

    /// SC-37: an output goes in only while its owner may still write the
    /// folder, and the job as the owner reads it names no server path.
    #[tokio::test]
    async fn an_output_goes_in_only_while_the_folder_is_writable() {
        use crate::common::metadata::ROOT_INODE;
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let manager = super::ConversionManager::new(state.metadata.clone(), state.event_tx.clone());
        let jobs = manager.jobs.clone();
        let output = pool.join("converted.wav");
        let job = super::ConversionJob {
            id: "j1".to_string(),
            source: "/pool/blob-uuid".to_string(),
            target: output.to_string_lossy().into_owned(),
            status: super::JobStatus::Completed,
            progress: 100.0,
            created_at: 0,
            output_uuid: None,
            output_filename: Some("out.wav".to_string()),
            parent_ino: Some(ROOT_INODE),
            save_to_storage: true,
            owner_uid: 2000,
        };
        let sent = serde_json::to_value(&job).unwrap();
        assert_eq!((sent["source"].as_str(), sent["target"].as_str()), (Some(""), Some("")));
        jobs.lock().insert("j1".to_string(), job);

        std::fs::write(&output, b"RIFF").unwrap();
        let refuse: super::WriteCheck = std::sync::Arc::new(|_, _| false);
        super::ConversionManager::register_to_vfs(
            jobs.clone(), "j1", output.to_str().unwrap(), "out.wav", ROOT_INODE, 2000,
            &state.metadata, state.event_tx.clone(), Some(refuse),
        )
        .await;
        assert!(matches!(jobs.lock()["j1"].status, super::JobStatus::Failed(_)));
        assert!(state.metadata.lookup(ROOT_INODE, "out.wav").unwrap().is_none());
        assert!(!output.exists(), "the refused output is removed");

        std::fs::write(&output, b"RIFF").unwrap();
        let allow: super::WriteCheck = std::sync::Arc::new(|_, _| true);
        super::ConversionManager::register_to_vfs(
            jobs.clone(), "j1", output.to_str().unwrap(), "out.wav", ROOT_INODE, 2000,
            &state.metadata, state.event_tx.clone(), Some(allow),
        )
        .await;
        assert!(state.metadata.lookup(ROOT_INODE, "out.wav").unwrap().is_some());
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SR-34: a failed conversion's audit row belongs to the user who
    /// started the job, not to uid 1000.
    #[tokio::test]
    async fn a_failed_conversion_is_logged_as_its_owners_row() {
        let dir = std::env::temp_dir().join(format!("rag-convert-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("not-media");
        std::fs::write(&source, b"plain text, not a sound").unwrap();
        let state = crate::api::test_support::test_state();
        let manager = super::ConversionManager::new(state.metadata.clone(), state.event_tx.clone());
        let job_id = manager.start_job(
            crate::storage::local_read::LocalRead::at(source.clone()),
            "audio",
            "mp3".to_string(),
            None,
            "out.mp3".to_string(),
            1,
            2000,
            false,
        )
        .unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        let error_rows = loop {
            let rows: Vec<_> = state
                .metadata
                .get_audit_logs(50, None, None)
                .unwrap()
                .into_iter()
                .filter(|row| row.action == "ERROR")
                .collect();
            if !rows.is_empty() {
                break rows;
            }
            assert!(std::time::Instant::now() < deadline, "the failure was not logged");
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        };
        assert!(matches!(manager.get_job(&job_id).unwrap().status, super::JobStatus::Failed(_)));
        assert!(error_rows.iter().all(|row| row.uid == 2000), "{error_rows:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A conversion whose source is a concat list naming another blob
    /// converts nothing (security-review-2026-10-06.md SR-5); the blob
    /// itself still converts.
    #[tokio::test]
    async fn a_concat_list_converts_nothing() {
        let (pool, blob, list) = crate::common::ffmpeg::concat_list_beside_a_blob();
        let convert = |source: &std::path::Path, name: &str| {
            let target = pool.join(name);
            let file = crate::common::converter::create_output(&target).unwrap();
            let command = super::ConversionManager::build_ffmpeg_command(
                source.to_str().unwrap(),
                &file,
                "wav",
                None,
                None,
            )
            .unwrap();
            async move {
                // Run to the end, output collected: the progress goes to a
                // pipe.
                let output = command.run(std::time::Duration::from_secs(60)).await.unwrap();
                output.status.success() && std::fs::metadata(&target).is_ok_and(|meta| meta.len() > 0)
            }
        };
        assert!(!convert(&list, "from-list.wav").await);
        assert!(convert(&blob, "from-blob.wav").await);
        let _ = std::fs::remove_dir_all(&pool);
    }

    #[test]
    fn single_frame_outputs_force_a_single_frame() {
        assert!(requires_single_frame_image_output("jpg"));
        assert!(requires_single_frame_image_output("png"));
    }

    #[test]
    fn animated_friendly_outputs_keep_their_defaults() {
        assert!(!requires_single_frame_image_output("gif"));
        assert!(!requires_single_frame_image_output("webp"));
        assert!(!requires_single_frame_image_output("mp4"));
    }
}
