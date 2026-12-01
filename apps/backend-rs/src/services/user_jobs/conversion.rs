//! A conversion's work: ffmpeg from the source into the job's output, at the
//! media gate, with the hardware decoder and encoder when there are ones
//! (and the software pipeline once more when they fail).

use std::collections::HashMap;
use std::path::Path;
use std::process::Stdio;
use tokio::process::Command;

use crate::common::arbiter::media::{self, MediaJobClass};
use crate::common::converter::Converter;
use crate::common::hwaccel::FfmpegHwAccel;
use crate::common::process::{self, GroupedChild};

use super::conversion_advanced::{failure_reason, AdvancedPlan};
use super::JobRun;

/// The longest line of ffmpeg's `-progress` output that is read (a real one
/// is a few tens of bytes).
const PROGRESS_LINE_MAX: usize = 4096;

/// How often a running conversion's disk is looked at for the free-space
/// floor (SE-59): ffmpeg writes at most some hundred MB a second.
const DISK_FLOOR_LOOK_EVERY: std::time::Duration = std::time::Duration::from_secs(2);

pub struct Conversion {
    /// Held until the work is over: for a file its backend opened, its path
    /// names the open descriptor, and ffmpeg reads that file, not whatever
    /// took its place since the request was checked (SR-93).
    pub source: crate::storage::local_read::LocalRead,
    /// `audio`, `video` or `image` (`media_types`).
    pub media_type: &'static str,
    /// The source's extension (its name's): a picture ffmpeg does not read is
    /// decoded first (`media_types`' `full_png`).
    pub source_extension: String,
    pub target: Target,
}

/// What a conversion makes.
pub enum Target {
    /// One of the targets of the source's kind (`media_types`), at a quality.
    Preset {
        /// The target's extension.
        format: String,
        options: Option<HashMap<String, String>>,
    },
    /// The advanced mode's container, encoders and settings, checked.
    Advanced(Box<AdvancedPlan>),
}

impl Target {
    /// The output's extension.
    pub fn extension(&self) -> &str {
        match self {
            Target::Preset { format, .. } => format,
            Target::Advanced(plan) => plan.extension(),
        }
    }

    /// What the job's start row says of it.
    pub fn describe(&self) -> String {
        match self {
            Target::Preset { format, .. } => format!("Format: {format}"),
            Target::Advanced(plan) => format!("Format: {} (advanced)", plan.extension()),
        }
    }
}

/// How long a conversion of `duration` seconds of sound or video may run:
/// half an hour, and twenty times the length (a software encoder is slower
/// than the sound it writes), a day at most. Past it ffmpeg is stopped, and
/// the slot is free for the next (SD-19).
pub(super) fn conversion_time_limit(duration: f64) -> std::time::Duration {
    let seconds = if duration.is_finite() && duration > 0.0 { duration } else { 0.0 };
    std::time::Duration::from_secs_f64((1800.0 + 20.0 * seconds).min(24.0 * 3600.0))
}

/// Which slot class a conversion queues under. Image inputs finish in seconds,
/// so they go ahead of video/audio; both go ahead of the upload pipeline and
/// the indexers (see `common::arbiter::media`).
fn job_class(media_type: &str) -> MediaJobClass {
    if media_type == "image" {
        MediaJobClass::ConvertImage
    } else {
        MediaJobClass::ConvertMedia
    }
}

fn requires_single_frame_image_output(format: &str) -> bool {
    matches!(format, "jpg" | "png")
}

impl Conversion {
    pub(super) async fn run(self, run: &JobRun) -> Result<(), String> {
        // Queue for a media slot. The job stays pending (and shows as queued)
        // until one frees up; a job cancelled while it waits never takes one.
        let _permit = tokio::select! {
            permit = media::acquire(job_class(self.media_type)) => permit,
            _ = run.cancel().cancelled() => return Err("cancelled".to_string()),
        };
        // A picture ffmpeg does not read (JPEG XR, HEIF, a float DDS, …) is made the
        // whole PNG its high-quality view is made of, and ffmpeg converts that
        // (browser-unreadable-images-hdr-2026-12-01.md).
        let decoded = run.dir().join("decoded-source.png");
        let full_png = self.media_type == "image" && crate::common::media_types::ext_info(&self.source_extension).is_some_and(|row| row.full_png);
        if full_png {
            run.running("decoding");
            let (from, extension, to) = (self.source.path().to_path_buf(), self.source_extension.clone(), decoded.clone());
            tokio::task::spawn_blocking(move || crate::services::photo_derivatives::write_full_png(&from, &extension, &to))
                .await
                .map_err(|error| error.to_string())?
                .map_err(|error| format!("the picture could not be decoded: {error}"))?;
        }
        let source = if full_png { decoded.as_path() } else { self.source.path() };
        let duration = get_duration(source).await.unwrap_or(0.0);
        if run.cancel().is_cancelled() {
            return Err("cancelled".to_string());
        }
        run.running("converting");

        // Hardware acceleration for video inputs only: forcing hwaccel onto
        // image decoders (mjpeg/png/...) or cover-art streams in audio files
        // makes ffmpeg abort with "No device available for decoder". The probe
        // verifies the driver stack actually works, and a failed hardware
        // attempt still falls back to the software pipeline once.
        // The advanced mode decodes in software, and uses the GPU only for
        // the hardware encoder it names, with no second try without it.
        let preset = matches!(self.target, Target::Preset { .. });
        let mut hw = if preset && self.media_type == "video" { crate::common::hwaccel::ffmpeg_hwaccel() } else { None };

        // Made here and handed to ffmpeg open (see build_ffmpeg_command);
        // emptied before each attempt.
        let target = run.output();
        let target_file = crate::common::converter::create_output(target);
        loop {
            // A hardware decode and NVENC encode use the machine's GPU beside
            // whatever AI-Router has on it: the router keeps a margin of its
            // VRAM for them (`[arbiter] margin_mb`), so nothing is asked for
            // here.
            let attempt = match &target_file {
                Ok(file) => match crate::common::converter::rewind_output(file)
                    .map_err(|error| error.to_string())
                    .and_then(|()| build_ffmpeg_command(source, file, &self.target, hw))
                {
                    Ok(cmd) => execute_ffmpeg(run, cmd, duration, conversion_time_limit(duration), target.parent()).await,
                    Err(error) => Err(std::io::Error::other(error)),
                },
                Err(error) => Err(std::io::Error::new(error.kind(), format!("could not create the output: {error}"))),
            };
            if run.cancel().is_cancelled() {
                return Err("cancelled".to_string());
            }
            let attempt_kind = attempt.as_ref().err().map(std::io::Error::kind);
            let (message, exit_code) = match attempt {
                Ok((status, _)) if status.success() => {
                    run.progress(100.0);
                    return Ok(());
                }
                Ok((status, stderr_text)) => {
                    // The line that says why, not the follow-ups after it.
                    let detail = failure_reason(&stderr_text).unwrap_or_default();
                    let message = if detail.is_empty() {
                        format!("FFMPEG exited with {status}")
                    } else {
                        format!("FFMPEG exited with {status}: {detail}")
                    };
                    (message, status.code().unwrap_or(1))
                }
                Err(error) => (error.to_string(), 1),
            };
            // Out of time is not the hardware's doing: no second try, with
            // the whole limit again (SD-19). Nor is a disk at its floor
            // (SE-59), which a second try writes into again.
            let final_failure = matches!(&attempt_kind, Some(std::io::ErrorKind::TimedOut | std::io::ErrorKind::StorageFull));
            if let (Some(accel), false) = (hw, final_failure) {
                hw = None;
                tracing::warn!(job = run.id(), accel = accel.name(), error = %message, "a hardware conversion failed; once more in software");
                run.progress(0.0);
                continue;
            }
            return Err(match exit_code {
                0 | 1 => message,
                code => format!("{message} (exit {code})"),
            });
        }
    }
}

pub(super) async fn get_duration(source: &Path) -> Option<f64> {
    let mut command = crate::common::ffmpeg::ffprobe(source);
    command.args(["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1"]);
    // A header read; a probe that hangs is killed, not waited on forever.
    let output = command.run(std::time::Duration::from_secs(60)).await.ok()?;
    if output.status.success() {
        String::from_utf8_lossy(&output.stdout).trim().parse::<f64>().ok()
    } else {
        None
    }
}

/// ffmpeg converting `source` into `target`, a file this process made and
/// hands over open: ffmpeg runs as the converter user, who cannot write in
/// the jobs' scratch directory (security-review-2026-10-06.md SR-44).
/// Without an extension to go by, the output's muxer is named: from the
/// preset's format, or the advanced mode's container. Every conversion's
/// command is made here.
fn build_ffmpeg_command(
    source: &Path,
    target: &std::fs::File,
    what: &Target,
    hw: Option<FfmpegHwAccel>,
) -> Result<Converter, String> {
    let (format, options) = match what {
        Target::Preset { format, options } => (format.as_str(), options.as_ref()),
        Target::Advanced(plan) => return Ok(build_advanced_command(source, target, plan)),
    };
    let output_format =
        crate::common::ffmpeg::output_format_args(format).ok_or_else(|| format!("no output format for .{format}"))?;
    let mut cmd = crate::common::ffmpeg::ffmpeg();
    if hw.is_some() {
        // The hardware decoder opens the GPU's nodes; a software conversion
        // has no use for them (security-review-2026-10-12.md SE-40).
        cmd.with_gpu();
    }
    // Errors only, and no statistics line: the failure is the end of stderr
    // (the job reports the last line of it), and what it writes otherwise
    // grows with the length of the video (SD-18).
    cmd.args(["-hide_banner", "-loglevel", "error", "-nostats"]);
    cmd.arg("-nostdin");

    let hw_mp4_encode = format == "mp4";
    match hw {
        Some(FfmpegHwAccel::Cuda) => {
            // NVDEC decode; frames return to system memory so any encoder
            // (h264_nvenc included — it uploads internally) can consume them.
            cmd.args(["-hwaccel", "cuda"]);
        }
        Some(FfmpegHwAccel::Vaapi(render_node)) => {
            cmd.args(["-hwaccel", "vaapi", "-hwaccel_device", render_node]);
            if hw_mp4_encode {
                // h264_vaapi consumes VAAPI surfaces; keep frames on the GPU.
                // For software targets (webm/gif/...) frames must come back
                // to system memory, so no output format is forced there.
                cmd.args(["-hwaccel_output_format", "vaapi"]);
            }
        }
        None => {}
    }

    cmd.ffmpeg_input(source);
    cmd.arg("-progress").arg("pipe:1");

    let mut vcodec_set = false;
    if let Some(qp) = options.and_then(|options| options.get("quality")).and_then(|quality| match quality.as_str() {
        "high" => Some("18"),
        "medium" => Some("23"),
        "low" => Some("28"),
        _ => None,
    }) {
        match hw {
            Some(FfmpegHwAccel::Cuda) if hw_mp4_encode => {
                cmd.args(["-c:v", "h264_nvenc", "-cq", qp]);
                vcodec_set = true;
            }
            Some(FfmpegHwAccel::Vaapi(_)) if hw_mp4_encode => {
                cmd.args(["-c:v", "h264_vaapi", "-qp", qp]);
                vcodec_set = true;
            }
            _ => {
                cmd.args(["-crf", qp]);
            }
        }
    }
    // The hardware encoder when the target is mp4 and none was named.
    if hw_mp4_encode && !vcodec_set {
        match hw {
            Some(FfmpegHwAccel::Cuda) => {
                cmd.args(["-c:v", "h264_nvenc"]);
            }
            Some(FfmpegHwAccel::Vaapi(_)) => {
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

/// [`build_ffmpeg_command`] for the advanced mode: the plan's options around
/// the same input and output.
fn build_advanced_command(source: &Path, target: &std::fs::File, plan: &AdvancedPlan) -> Converter {
    let mut cmd = crate::common::ffmpeg::ffmpeg();
    if plan.hardware().is_some() {
        cmd.with_gpu();
    }
    cmd.args(["-hide_banner", "-loglevel", "error", "-nostats", "-nostdin"]);
    cmd.args(plan.input_args());
    cmd.ffmpeg_input(source);
    cmd.arg("-progress").arg("pipe:1");
    cmd.args(plan.output_args());
    cmd.ffmpeg_output(target, &plan.format_args());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    cmd
}

/// Run one ffmpeg attempt, reporting progress. On the job's cancel ffmpeg is
/// killed and waited for, and this returns `Interrupted`.
pub(super) async fn execute_ffmpeg(
    run: &JobRun,
    cmd: Converter,
    duration: f64,
    limit: std::time::Duration,
    output_dir: Option<&Path>,
) -> std::io::Result<(std::process::ExitStatus, String)> {
    let cancelled = || std::io::Error::new(std::io::ErrorKind::Interrupted, "cancelled");
    // The workspace stays until ffmpeg is gone.
    let (cmd, _workspace) = cmd.into_command()?;
    // Its own process group, killed when the job ends or is cancelled (and
    // when this task goes): what ffmpeg started does not outlive it (SD-18).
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
    // `-progress pipe:1` lines (`key=value`), each cut at the most one may
    // be: a line with no end is not held in memory.
    let progress = process::for_each_line(stdout, PROGRESS_LINE_MAX, |line| {
        if let Some(us) = line.trim().strip_prefix("out_time_us=").and_then(|value| value.parse::<u64>().ok()) {
            if duration > 0.0 {
                run.progress((us as f64 / 1_000_000.0 / duration * 100.0).min(99.0) as f32);
            }
        }
    });
    let status = tokio::select! {
        (_, status) = async { tokio::join!(progress, running.wait()) } => status?,
        _ = run.cancel().cancelled() => {
            running.kill().await;
            return Err(cancelled());
        }
        // Out of time: ffmpeg and what it started are stopped, and the job's
        // slot is free for the next (SD-19).
        _ = tokio::time::sleep(limit) => {
            running.kill().await;
            return Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                format!("the conversion ran longer than {} minutes and was stopped", limit.as_secs() / 60),
            ));
        }
        // ffmpeg writes its output on the data disk by itself, and a small
        // source can make a far larger output (a long silence as PCM): the
        // disk is looked at while it runs, and the job is stopped at the
        // floor (security-review-2026-10-12.md SE-59).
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// A converter running `script` in place of ffmpeg, its stdout and
    /// stderr piped as the job's are.
    fn a_script(script: &str) -> Converter {
        let mut command = Converter::new("sh");
        command.args(["-c", script]);
        command.stdout(Stdio::piped());
        command.stderr(Stdio::piped());
        command
    }

    /// A run whose progress the test reads: one job in a table of its own.
    fn a_run() -> JobRun {
        let table = std::sync::Arc::new(super::super::Table::new());
        let job = super::super::UserJob {
            id: "j".to_string(),
            kind: super::super::JobKind::Conversion,
            state: super::super::JobState::Running,
            error: None,
            progress: 0.0,
            stage: None,
            created_at: 0,
            source_name: None,
            outputs: Vec::new(),
            save_to_storage: false,
            warnings: Vec::new(),
        };
        table.entries.lock().insert(
            "j".to_string(),
            super::super::Entry { job, owner_uid: 0, cancel: Default::default(), dir: PathBuf::new(), forgone: Vec::new(), expected: 0 },
        );
        JobRun::new("j".to_string(), table, Default::default(), PathBuf::new(), &[])
    }

    /// SE-40: a conversion asks for the GPU only when it is a hardware one;
    /// a software conversion has no use for the GPU's nodes.
    #[test]
    fn only_a_hardware_conversion_asks_for_the_gpu() {
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-se40-ffmpeg").unwrap();
        let source = dir.path().join("source.mp4");
        std::fs::write(&source, b"not a video").unwrap();
        let target = std::fs::File::create(dir.path().join("target.mp4")).unwrap();
        let mp4 = Target::Preset { format: "mp4".to_string(), options: None };
        let build = |hw| build_ffmpeg_command(&source, &target, &mp4, hw).unwrap();
        assert!(!build(None).uses_gpu());
        assert!(build(Some(FfmpegHwAccel::Cuda)).uses_gpu());
        assert!(build(Some(FfmpegHwAccel::Vaapi("/dev/dri/renderD129"))).uses_gpu());
    }

    /// SE-59: a conversion whose output grows until the disk is at its floor
    /// is stopped while it runs (the output is written by ffmpeg itself, so
    /// the start-up check cannot see it), and one on a disk with room is not.
    #[tokio::test]
    async fn a_conversion_is_stopped_when_its_disk_reaches_the_floor() {
        let dir = std::env::temp_dir().join(format!("rag-se59-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let run = a_run();
        let _scarce = crate::common::disk_floor::FloorUnderForTest::set(&dir, u64::MAX);
        let started = std::time::Instant::now();
        let error = execute_ffmpeg(&run, a_script("sleep 60"), 10.0, std::time::Duration::from_secs(60), Some(&dir))
            .await
            .unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::StorageFull, "{error}");
        assert!(started.elapsed() < std::time::Duration::from_secs(10), "{:?}", started.elapsed());
        drop(_scarce);

        let _plenty = crate::common::disk_floor::FloorUnderForTest::set(&dir, 1);
        let (status, _) =
            execute_ffmpeg(&run, a_script("printf 'progress=end\\n'"), 10.0, std::time::Duration::from_secs(60), Some(&dir))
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
        let run = a_run();
        let command = a_script(&format!("sleep 60 & echo $! > {}; wait", pid_file.display()));
        let started = std::time::Instant::now();
        let error = execute_ffmpeg(&run, command, 10.0, std::time::Duration::from_millis(500), None).await.unwrap_err();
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
        let run = a_run();
        // 60 MB of stderr and of a line with no end, then the lines that
        // count.
        let command = a_script(
            "head -c 60000000 /dev/zero | tr '\\0' 'e' >&2; printf 'LAST ERROR\\n' >&2; \
             printf 'out_time_us=2000000\\n'; head -c 60000000 /dev/zero | tr '\\0' 'x'; printf '\\nout_time_us=5000000\\nprogress=end\\n'",
        );
        let (status, stderr) = execute_ffmpeg(&run, command, 10.0, std::time::Duration::from_secs(60), None).await.unwrap();
        assert!(status.success());
        assert!(stderr.len() <= crate::common::process::STDERR_TAIL, "{} bytes", stderr.len());
        assert!(stderr.trim_end().ends_with("LAST ERROR"));
        let progress = run.table.job("j").unwrap().progress;
        assert!((progress - 50.0).abs() < 0.01, "{progress}");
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
        let alive = |pid_file: &Path| {
            let pid: i32 = std::fs::read_to_string(pid_file).unwrap().trim().parse().unwrap();
            // SAFETY: signal 0 only asks whether the process exists.
            unsafe { libc::kill(pid, 0) == 0 }
        };
        // It ends, and leaves a child that holds stdout.
        let pid_file = dir.join("ended");
        let run = a_run();
        let command = a_script(&format!("sleep 60 & echo $! > {}; printf 'progress=end\\n'", pid_file.display()));
        let started = std::time::Instant::now();
        let (status, _) = execute_ffmpeg(&run, command, 10.0, std::time::Duration::from_secs(60), None).await.unwrap();
        assert!(status.success() && started.elapsed() < std::time::Duration::from_secs(10), "{:?}", started.elapsed());
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        assert!(!alive(&pid_file), "the child it left is killed when it ends");

        // It is cancelled while it runs, with a child of its own.
        let pid_file = dir.join("cancelled");
        let command = a_script(&format!("sleep 60 & echo $! > {}; wait", pid_file.display()));
        let stop = run.cancel().clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            stop.cancel();
        });
        let error = execute_ffmpeg(&run, command, 10.0, std::time::Duration::from_secs(60), None).await.unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::Interrupted);
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        assert!(!alive(&pid_file), "the child is killed with the job");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A conversion whose source is a concat list naming another blob
    /// converts nothing (security-review-2026-10-06.md SR-5); the blob
    /// itself still converts.
    #[tokio::test]
    async fn a_concat_list_converts_nothing() {
        let (pool, blob, list) = crate::common::ffmpeg::concat_list_beside_a_blob();
        let convert = |source: &Path, name: &str| {
            let target = pool.join(name);
            let file = crate::common::converter::create_output(&target).unwrap();
            let wav = Target::Preset { format: "wav".to_string(), options: None };
            let command = build_ffmpeg_command(source, &file, &wav, None).unwrap();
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
        assert!(!requires_single_frame_image_output("gif"));
        assert!(!requires_single_frame_image_output("webp"));
        assert!(!requires_single_frame_image_output("mp4"));
    }
}
