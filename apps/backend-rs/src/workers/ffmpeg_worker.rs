use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::Command;

use crate::common::inode::{Acl, FileKind};
use crate::common::metadata::MetadataStore;
use crate::task_queue::TaskQueue;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub enum JobStatus {
    Pending,
    Running,
    Completed,
    Failed(String),
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConversionJob {
    pub id: String,
    pub source: String,
    pub target: String,
    pub status: JobStatus,
    pub progress: f32,
    pub created_at: u64,
    pub output_uuid: Option<String>,
    pub output_filename: Option<String>,
    pub parent_ino: Option<u64>,
    pub save_to_storage: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConversionActivity {
    pub pending: usize,
    pub running: usize,
    pub active: usize,
    pub total: usize,
}

pub struct ConversionManager {
    jobs: Arc<Mutex<HashMap<String, ConversionJob>>>,
    active_tasks: Arc<Mutex<HashMap<String, tokio::task::JoinHandle<()>>>>,
    semaphore: Arc<tokio::sync::Semaphore>,
    metadata: Arc<dyn MetadataStore>,
    task_queue: Option<Arc<TaskQueue>>,
    auto_index: bool,
    ai_processing_enabled: bool,
    event_tx: tokio::sync::broadcast::Sender<crate::common::event::FsEvent>,
}

impl ConversionManager {
    pub fn new(
        metadata: Arc<dyn MetadataStore>,
        task_queue: Option<Arc<TaskQueue>>,
        auto_index: bool,
        ai_processing_enabled: bool,
        event_tx: tokio::sync::broadcast::Sender<crate::common::event::FsEvent>,
        max_concurrent_jobs: usize,
    ) -> Self {
        let manager = Self {
            jobs: Arc::new(Mutex::new(HashMap::new())),
            active_tasks: Arc::new(Mutex::new(HashMap::new())),
            semaphore: Arc::new(tokio::sync::Semaphore::new(max_concurrent_jobs)),
            metadata,
            task_queue,
            auto_index,
            ai_processing_enabled,
            event_tx,
        };

        manager
    }

    pub fn spawn_background_tasks(&self) {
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
        let jobs = self.jobs.lock().unwrap();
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

    pub fn start_job(
        &self,
        source: String,
        format: String,
        options: Option<HashMap<String, String>>,
        output_filename: String,
        parent_ino: u64,
        owner_uid: u32,
        save_to_storage: bool,
    ) -> String {
        let job_id = uuid::Uuid::new_v4().to_string();

        // Use temp dir for ffmpeg output
        let temp_dir = std::env::temp_dir().join("rag_conversions");
        let _ = std::fs::create_dir_all(&temp_dir);
        let temp_output = temp_dir.join(&format!("{}_{}", job_id, output_filename));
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
        };

        {
            let mut jobs = self.jobs.lock().unwrap();
            jobs.insert(job_id.clone(), job);
        }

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

        // Log job start
        let _ = self.metadata.log_audit(crate::common::audit::AuditEntry {
            id: None,
            timestamp: std::time::SystemTime::now(),
            uid: owner_uid,
            gid: 1000,
            action: "START".to_string(),
            path: source.clone(),
            status: 0,
            detail: Some(format!(
                "service=FFMPEG; Job ID: {}, Format: {}",
                job_id, format
            )),
        });

        let jobs_clone = self.jobs.clone();
        let active_tasks_clone = self.active_tasks.clone();
        let semaphore_clone = self.semaphore.clone();
        let job_id_clone = job_id.clone();
        let metadata = self.metadata.clone();
        let task_queue = self.task_queue.clone();
        let auto_index = self.auto_index;
        let ai_processing_enabled = self.ai_processing_enabled;
        let event_tx = self.event_tx.clone();

        let handle = tokio::spawn(async move {
            // Wait for a permit from the semaphore (concurrency limit)
            let _permit = match semaphore_clone.acquire().await {
                Ok(p) => p,
                Err(_) => return, // Semaphore closed
            };

            // Run ffmpeg
            Self::run_ffmpeg(
                jobs_clone.clone(),
                job_id_clone.clone(),
                source,
                temp_output_str.clone(),
                format,
                options,
                metadata.clone(),
            )
            .await;

            // Check if completed successfully
            let (completed, save) = {
                let jobs_guard = jobs_clone.lock().unwrap();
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
                        &task_queue,
                        auto_index,
                        ai_processing_enabled,
                        event_tx,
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
                let mut tasks = active_tasks_clone.lock().unwrap();
                tasks.remove(&job_id_clone);
            }
        });

        {
            let mut tasks = self.active_tasks.lock().unwrap();
            tasks.insert(job_id.clone(), handle);
        }

        job_id
    }

    pub fn cancel_job(&self, job_id: &str) {
        let mut tasks = self.active_tasks.lock().unwrap();
        if let Some(handle) = tasks.remove(job_id) {
            handle.abort();

            let mut jobs = self.jobs.lock().unwrap();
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
        let temp_dir = std::env::temp_dir().join("rag_conversions");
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
            let jobs_guard = jobs.lock().unwrap();
            for job in jobs_guard.values() {
                if now - job.created_at > 86400 {
                    to_remove.push(job.id.clone());
                }
            }
        }

        for id in to_remove {
            let target_path = {
                let mut jobs_guard = jobs.lock().unwrap();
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

    async fn register_to_vfs(
        jobs: Arc<Mutex<HashMap<String, ConversionJob>>>,
        job_id: &str,
        temp_path: &str,
        output_filename: &str,
        parent_ino: u64,
        owner_uid: u32,
        metadata: &Arc<dyn MetadataStore>,
        task_queue: &Option<Arc<TaskQueue>>,
        auto_index: bool,
        ai_processing_enabled: bool,
        event_tx: tokio::sync::broadcast::Sender<crate::common::event::FsEvent>,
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
            let mut jobs_guard = jobs.lock().unwrap();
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
                let mut jobs_guard = jobs.lock().unwrap();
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
                let mut jobs_guard = jobs.lock().unwrap();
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
        while parent.children.contains_key(&final_filename) {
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
                let mut jobs_guard = jobs.lock().unwrap();
                if let Some(job) = jobs_guard.get_mut(job_id) {
                    job.status = JobStatus::Failed(format!("Failed to import output: {}", e));
                }
                return;
            }
        };
        let new_ino_id = new_inode.id;
        let new_uuid = new_inode.file_uuid.clone();
        let full_path = crate::util::get_full_path(metadata.as_ref(), new_ino_id)
            .unwrap_or_else(|_| final_filename.clone());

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
            let mut jobs_guard = jobs.lock().unwrap();
            if let Some(job) = jobs_guard.get_mut(job_id) {
                job.output_uuid = new_uuid.clone();
                job.output_filename = Some(final_filename.clone());
            }
        }

        // Clean up temp file
        let _ = tokio::fs::remove_file(temp_path).await;

        // Enqueue RAG index task for auto-indexing
        if auto_index && ai_processing_enabled {
            if let Some(tq) = task_queue {
                let is_indexable = std::path::Path::new(&final_filename)
                    .extension()
                    .and_then(|s| s.to_str())
                    .map(|ext| {
                        matches!(
                            ext.to_lowercase().as_str(),
                            "jpg"
                                | "jpeg"
                                | "jfif"
                                | "png"
                                | "webp"
                                | "bmp"
                                | "gif"
                                | "tif"
                                | "tiff"
                                | "mp4"
                                | "webm"
                                | "mkv"
                                | "avi"
                                | "mov"
                                | "mp3"
                                | "wav"
                                | "ogg"
                                | "flac"
                                | "m4a"
                        )
                    })
                    .unwrap_or(false);
                if is_indexable {
                    if let Some(file_uuid) = new_uuid.as_ref() {
                        let task = crate::task_queue::Task {
                            id: uuid::Uuid::new_v4().to_string(),
                            task_type: "rag_index".to_string(),
                            payload: serde_json::json!({
                                "uuid": file_uuid,
                                "filename": final_filename.clone(),
                                "path": full_path.clone()
                            }),
                        };
                        match tq.enqueue(&task).await {
                            Ok(_) => crate::util::log_event(
                                metadata.as_ref(),
                                "AI_index",
                                "START",
                                "INFO",
                                new_ino_id,
                                Some(file_uuid),
                                Some(&full_path),
                                &format!(
                                    "Auto-queued RAG index task for converted file {}",
                                    final_filename
                                ),
                            ),
                            Err(e) => crate::util::log_event(
                                metadata.as_ref(),
                                "AI_index",
                                "ERROR",
                                "ERROR",
                                new_ino_id,
                                Some(file_uuid),
                                Some(&full_path),
                                &format!(
                                    "Failed to auto-queue RAG index task for {}: {}",
                                    final_filename, e
                                ),
                            ),
                        }
                    }
                }
            }
        }

        // Broadcast Event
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
        let jobs = self.jobs.lock().unwrap();
        jobs.get(job_id).cloned()
    }

    pub fn get_all_jobs(&self) -> Vec<ConversionJob> {
        let jobs = self.jobs.lock().unwrap();
        jobs.values().cloned().collect()
    }

    async fn get_duration(source: &str) -> Option<f64> {
        let output = Command::new("ffprobe")
            .args(&[
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                source,
            ])
            .output()
            .await
            .ok()?;

        if output.status.success() {
            let duration_str = String::from_utf8_lossy(&output.stdout);
            duration_str.trim().parse::<f64>().ok()
        } else {
            None
        }
    }

    async fn run_ffmpeg(
        jobs: Arc<Mutex<HashMap<String, ConversionJob>>>,
        job_id: String,
        source: String,
        target: String,
        format: String,
        options: Option<HashMap<String, String>>,
        metadata: Arc<dyn MetadataStore>,
    ) {
        let duration = Self::get_duration(&source).await.unwrap_or(0.0);

        {
            let mut jobs_guard = jobs.lock().unwrap();
            if let Some(job) = jobs_guard.get_mut(&job_id) {
                job.status = JobStatus::Running;
            }
        }

        let mut cmd = Command::new("ffmpeg");
        cmd.arg("-y");

        // Basic Hardware Acceleration Detection (VAAPI)
        let has_vaapi = std::path::Path::new("/dev/dri/renderD128").exists();
        if has_vaapi {
            cmd.args(&[
                "-hwaccel",
                "vaapi",
                "-hwaccel_device",
                "/dev/dri/renderD128",
                "-hwaccel_output_format",
                "vaapi",
            ]);
        }

        cmd.arg("-i").arg(&source);
        cmd.arg("-progress").arg("pipe:1");

        let mut vcodec_set = false;
        if let Some(opts) = options {
            if let Some(q) = opts.get("quality") {
                match q.as_str() {
                    "high" => {
                        if has_vaapi && target.ends_with(".mp4") {
                            cmd.args(&["-c:v", "h264_vaapi", "-qp", "18"]);
                            vcodec_set = true;
                        } else {
                            cmd.args(&["-crf", "18"]);
                        }
                    }
                    "medium" => {
                        if has_vaapi && target.ends_with(".mp4") {
                            cmd.args(&["-c:v", "h264_vaapi", "-qp", "23"]);
                            vcodec_set = true;
                        } else {
                            cmd.args(&["-crf", "23"]);
                        }
                    }
                    "low" => {
                        if has_vaapi && target.ends_with(".mp4") {
                            cmd.args(&["-c:v", "h264_vaapi", "-qp", "28"]);
                            vcodec_set = true;
                        } else {
                            cmd.args(&["-crf", "28"]);
                        }
                    }
                    _ => {}
                }
            }
        }

        // Ensure some defaults if no encoder specified
        if has_vaapi && target.ends_with(".mp4") && !vcodec_set {
            cmd.args(&["-c:v", "h264_vaapi"]);
        }

        if requires_single_frame_image_output(&format) {
            cmd.args(&["-frames:v", "1"]);
        }

        cmd.arg(&target);
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());

        match cmd.spawn() {
            Ok(mut child) => {
                let stdout = child.stdout.take().unwrap();
                let stderr = child.stderr.take();
                let stderr_task = tokio::spawn(async move {
                    let mut text = String::new();
                    if let Some(mut stderr) = stderr {
                        let _ = stderr.read_to_string(&mut text).await;
                    }
                    text
                });
                let mut reader = BufReader::new(stdout).lines();

                while let Ok(Some(line)) = reader.next_line().await {
                    let line = line.trim().to_string();
                    if line.starts_with("out_time_us=") {
                        if let Ok(us) = line["out_time_us=".len()..].parse::<u64>() {
                            let current_seconds = us as f64 / 1_000_000.0;
                            if duration > 0.0 {
                                let progress =
                                    (current_seconds / duration * 100.0).min(99.0) as f32;
                                let mut jobs_guard = jobs.lock().unwrap();
                                if let Some(job) = jobs_guard.get_mut(&job_id) {
                                    job.progress = progress;
                                }
                            }
                        }
                    }
                    if line == "progress=end" {
                        break;
                    }
                }

                let stderr_text = stderr_task.await.unwrap_or_default();
                match child.wait().await {
                    Ok(status) => {
                        let mut jobs_guard = jobs.lock().unwrap();
                        if let Some(job) = jobs_guard.get_mut(&job_id) {
                            if status.success() {
                                job.status = JobStatus::Completed;
                                job.progress = 100.0;
                            } else {
                                let detail = stderr_text
                                    .lines()
                                    .rev()
                                    .find(|line| !line.trim().is_empty())
                                    .unwrap_or("")
                                    .trim();
                                let err_msg = if detail.is_empty() {
                                    format!("FFMPEG exited with {}", status)
                                } else {
                                    format!("FFMPEG exited with {}: {}", status, detail)
                                };
                                job.status = JobStatus::Failed(err_msg.clone());
                                // Log failure
                                let _ = metadata.log_audit(crate::common::audit::AuditEntry {
                                    id: None,
                                    timestamp: std::time::SystemTime::now(),
                                    uid: 1000, // Should probably pass UID to run_ffmpeg, but for now 1000
                                    gid: 1000,
                                    action: "ERROR".to_string(),
                                    path: source.clone(),
                                    status: status.code().unwrap_or(1),
                                    detail: Some(format!("service=FFMPEG; {}", err_msg)),
                                });
                            }
                        }
                    }
                    Err(e) => {
                        let mut jobs_guard = jobs.lock().unwrap();
                        if let Some(job) = jobs_guard.get_mut(&job_id) {
                            job.status = JobStatus::Failed(e.to_string());
                        }
                    }
                }
            }
            Err(e) => {
                let mut jobs_guard = jobs.lock().unwrap();
                if let Some(job) = jobs_guard.get_mut(&job_id) {
                    job.status = JobStatus::Failed(e.to_string());
                }
            }
        }
    }
}

fn requires_single_frame_image_output(format: &str) -> bool {
    matches!(format, "jpg" | "png")
}

#[cfg(test)]
mod tests {
    use super::requires_single_frame_image_output;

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
