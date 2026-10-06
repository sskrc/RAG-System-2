//! Running the external tools — ffmpeg, ffprobe, magick, pdftotext, soffice,
//! yt-dlp — so that a wedged or abandoned one is killed and reaped, never left
//! running (audit stage 11).
//!
//! Every runner here puts a time limit on the child and marks it
//! `kill_on_drop`, so a request that goes away takes its child with it. A
//! child that outlives its limit is killed and waited for before the call
//! returns — and so before a media-job slot held around it is released:
//! freeing the slot while the process still ran let the gate admit more work
//! than it was sized for (PA-99).

use crate::workers::media_jobs::MediaJobClass;
use std::process::Output;
use std::time::{Duration, Instant};

#[derive(Debug)]
pub enum RunError {
    Spawn(std::io::Error),
    Wait(std::io::Error),
    /// Killed after running for this long.
    TimedOut(Duration),
}

impl std::fmt::Display for RunError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RunError::Spawn(error) => write!(f, "could not start: {error}"),
            RunError::Wait(error) => write!(f, "failed while running: {error}"),
            RunError::TimedOut(limit) => write!(f, "timed out after {}s and was killed", limit.as_secs().max(1)),
        }
    }
}

impl std::error::Error for RunError {}

/// Where a media command waits for its turn. The one gate today is this
/// process's `media_jobs`; PA-203 shares it between processes, which is a new
/// implementation of this, not a change to the callers.
#[async_trait::async_trait]
pub trait MediaGate: Send + Sync {
    /// Hold a slot for `class` until the returned value is dropped.
    async fn enter(&self, class: MediaJobClass) -> Box<dyn Send>;
}

struct LocalGate;

#[async_trait::async_trait]
impl MediaGate for LocalGate {
    async fn enter(&self, class: MediaJobClass) -> Box<dyn Send> {
        Box::new(crate::workers::media_jobs::acquire(class).await)
    }
}

/// The gate media commands take their turn at.
pub fn media_gate() -> &'static dyn MediaGate {
    &LocalGate
}

/// Names a child keeps when its environment is emptied: where programs and
/// libraries are, the locale, the user's home and the temporary directory.
const CHILD_ENV_NAMES: &[&str] = &[
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "LANG",
    "LANGUAGE",
    "TZ",
    "TMPDIR",
    "LD_LIBRARY_PATH",
    "GPU_DEVICE_ORDINAL",
];

/// Prefixes of the names a child keeps too: the locale's parts, the XDG
/// directories (soffice's profile), and the GPU runtimes' own variables
/// (device selection and driver paths for CUDA, ROCm, Vulkan, VA-API, ggml).
const CHILD_ENV_PREFIXES: &[&str] = &[
    "LC_", "XDG_", "CUDA_", "NVIDIA_", "GGML_", "HIP_", "ROCR_", "HSA_", "VK_", "LIBVA_", "OMP_",
];

/// Whether a child started through [`clear_environment`] keeps `name`. No key
/// or token of this system has one of these names.
pub fn child_keeps_variable(name: &str) -> bool {
    CHILD_ENV_NAMES.contains(&name)
        || CHILD_ENV_PREFIXES
            .iter()
            .any(|prefix| name.len() > prefix.len() && name.starts_with(prefix))
}

/// Empty `command`'s environment down to what [`child_keeps_variable`] lets
/// through, keeping what was set (or removed) on `command` itself, whichever
/// side of this call that was done on. A child inherits the whole of its
/// parent's environment otherwise: in the index worker that is the full
/// internal token, `QDRANT_API_KEY` and the AI token, for any code that runs
/// inside a parser to read with getenv (security-review-2026-10-06.md SR-38).
pub fn clear_environment(command: &mut std::process::Command) {
    let own: Vec<(std::ffi::OsString, Option<std::ffi::OsString>)> = command
        .get_envs()
        .map(|(name, value)| (name.to_owned(), value.map(|value| value.to_owned())))
        .collect();
    command.env_clear();
    for (name, value) in crate::common::env::environment_matching(child_keeps_variable) {
        command.env(name, value);
    }
    for (name, value) in own {
        match value {
            Some(value) => command.env(name, value),
            None => command.env_remove(name),
        };
    }
}

/// Run `command` to completion, collecting its output, killing it after
/// `limit`. stdout and stderr are piped; stdin is left as the caller set it.
pub async fn run(mut command: tokio::process::Command, limit: Duration) -> Result<Output, RunError> {
    use std::process::Stdio;
    use tokio::io::AsyncReadExt;
    command.kill_on_drop(true).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = command.spawn().map_err(RunError::Spawn)?;
    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();
    let finished = tokio::time::timeout(limit, async {
        let read_out = async {
            let mut buffer = Vec::new();
            if let Some(pipe) = stdout.as_mut() {
                let _ = pipe.read_to_end(&mut buffer).await;
            }
            buffer
        };
        let read_err = async {
            let mut buffer = Vec::new();
            if let Some(pipe) = stderr.as_mut() {
                let _ = pipe.read_to_end(&mut buffer).await;
            }
            buffer
        };
        let (status, stdout, stderr) = tokio::join!(child.wait(), read_out, read_err);
        status.map(|status| Output { status, stdout, stderr })
    })
    .await;
    match finished {
        Ok(output) => output.map_err(RunError::Wait),
        Err(_) => {
            // Kill and reap before returning, so a slot held around this call
            // is freed only once the process is really gone.
            let _ = child.kill().await;
            Err(RunError::TimedOut(limit))
        }
    }
}

/// [`run`], after taking a turn at the media-job gate for `class`; the slot is
/// held until the child has exited or been killed.
pub async fn run_media_command(
    command: tokio::process::Command,
    limit: Duration,
    class: MediaJobClass,
) -> Result<Output, RunError> {
    run_gated(media_gate(), command, limit, class).await
}

/// [`run_media_command`] at a given gate.
pub async fn run_gated(
    gate: &dyn MediaGate,
    command: tokio::process::Command,
    limit: Duration,
    class: MediaJobClass,
) -> Result<Output, RunError> {
    let _slot = gate.enter(class).await;
    run(command, limit).await
}

/// [`run`] for synchronous code (the index worker's document extraction,
/// thumbnailing): both pipes are drained on their own threads so a full one
/// cannot stall the child, and a child past `limit` is killed and reaped.
pub fn run_blocking(command: std::process::Command, limit: Duration) -> Result<Output, RunError> {
    run_blocking_inner(command, None, limit)
}

/// [`run_blocking`] with `input` written to the child's stdin (on its own
/// thread, so a child that writes before it has read everything cannot
/// deadlock against us).
pub fn run_blocking_with_input(
    command: std::process::Command,
    input: Vec<u8>,
    limit: Duration,
) -> Result<Output, RunError> {
    run_blocking_inner(command, Some(input), limit)
}

/// [`run_blocking`] after a turn at the media-job gate for `class`, for a
/// tool started from synchronous code outside any slot (the upscale's
/// ImageMagick fallback, PA-263). Call it from a blocking thread: it waits
/// for the gate on the current runtime. Without a runtime (plain tests) it
/// runs ungated.
pub fn run_media_command_blocking(
    command: std::process::Command,
    limit: Duration,
    class: MediaJobClass,
) -> Result<Output, RunError> {
    let _slot = tokio::runtime::Handle::try_current()
        .ok()
        .map(|runtime| runtime.block_on(media_gate().enter(class)));
    run_blocking(command, limit)
}

fn run_blocking_inner(
    mut command: std::process::Command,
    input: Option<Vec<u8>>,
    limit: Duration,
) -> Result<Output, RunError> {
    use std::io::{Read, Write};
    use std::process::Stdio;
    if input.is_some() {
        command.stdin(Stdio::piped());
    }
    let mut child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(RunError::Spawn)?;
    if let (Some(input), Some(mut stdin)) = (input, child.stdin.take()) {
        // A write error means the child stopped reading; its exit status
        // tells the rest.
        std::thread::spawn(move || {
            let _ = stdin.write_all(&input);
        });
    }
    let drain = |pipe: Option<Box<dyn Read + Send>>| {
        std::thread::spawn(move || {
            let mut buffer = Vec::new();
            if let Some(mut pipe) = pipe {
                let _ = pipe.read_to_end(&mut buffer);
            }
            buffer
        })
    };
    let stdout = drain(child.stdout.take().map(|pipe| Box::new(pipe) as Box<dyn Read + Send>));
    let stderr = drain(child.stderr.take().map(|pipe| Box::new(pipe) as Box<dyn Read + Send>));
    let deadline = Instant::now() + limit;
    // Polled from 1 ms up to 50 ms: most of these tools finish in a few
    // milliseconds, and a fixed 50 ms step made every call that long.
    let mut pause = Duration::from_millis(1);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                break Err(RunError::TimedOut(limit));
            }
            Ok(None) => {
                std::thread::sleep(pause);
                pause = (pause * 2).min(Duration::from_millis(50));
            }
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                break Err(RunError::Wait(error));
            }
        }
    };
    let stdout = stdout.join().unwrap_or_default();
    let stderr = stderr.join().unwrap_or_default();
    status.map(|status| Output { status, stdout, stderr })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_child_past_its_limit_is_killed_and_reaped() {
        let mut command = tokio::process::Command::new("sh");
        command.args(["-c", "echo $$; sleep 30"]);
        let started = Instant::now();
        let error = run(command, Duration::from_millis(300)).await.unwrap_err();
        assert!(matches!(error, RunError::TimedOut(_)), "{error}");
        assert!(started.elapsed() < Duration::from_secs(5));

        let mut command = tokio::process::Command::new("sh");
        command.args(["-c", "printf out; printf err >&2"]);
        let output = run(command, Duration::from_secs(5)).await.unwrap();
        assert!(output.status.success());
        assert_eq!((output.stdout.as_slice(), output.stderr.as_slice()), (b"out".as_slice(), b"err".as_slice()));
    }

    #[test]
    fn the_blocking_runner_kills_too() {
        let mut command = std::process::Command::new("sleep");
        command.arg("30");
        let started = Instant::now();
        assert!(matches!(run_blocking(command, Duration::from_millis(300)), Err(RunError::TimedOut(_))));
        assert!(started.elapsed() < Duration::from_secs(5));
        let mut command = std::process::Command::new("sh");
        command.args(["-c", "printf ok"]);
        assert_eq!(run_blocking(command, Duration::from_secs(5)).unwrap().stdout, b"ok");
        let command = std::process::Command::new("cat");
        let echoed = run_blocking_with_input(command, vec![b'z'; 1 << 20], Duration::from_secs(5)).unwrap();
        assert_eq!(echoed.stdout.len(), 1 << 20, "a large input does not deadlock");
    }

    /// The slot is held while the command runs — and after a timeout, until
    /// the killed child is reaped.
    #[tokio::test]
    async fn the_media_slot_is_held_until_the_child_is_gone() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;
        struct Counting(Arc<AtomicUsize>);
        struct Held(Arc<AtomicUsize>);
        impl Drop for Held {
            fn drop(&mut self) {
                self.0.fetch_sub(1, Ordering::SeqCst);
            }
        }
        #[async_trait::async_trait]
        impl MediaGate for Counting {
            async fn enter(&self, _class: MediaJobClass) -> Box<dyn Send> {
                self.0.fetch_add(1, Ordering::SeqCst);
                Box::new(Held(self.0.clone()))
            }
        }
        let held = Arc::new(AtomicUsize::new(0));
        let gate: &'static Counting = Box::leak(Box::new(Counting(held.clone())));
        let mut command = tokio::process::Command::new("sleep");
        command.arg("0.3");
        let running = tokio::spawn(run_gated(gate, command, Duration::from_secs(5), MediaJobClass::Index));
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(held.load(Ordering::SeqCst), 1);
        running.await.unwrap().unwrap();
        assert_eq!(held.load(Ordering::SeqCst), 0);

        let mut command = tokio::process::Command::new("sleep");
        command.arg("30");
        assert!(run_gated(gate, command, Duration::from_millis(200), MediaJobClass::Index).await.is_err());
        assert_eq!(held.load(Ordering::SeqCst), 0);
    }

    /// A function that builds an ffmpeg, ffprobe, exiftool or ImageMagick
    /// command hands it to a runner here (or returns it), and never waits on
    /// it itself: the photo preview, the face crop, the frame-rate probe,
    /// exiftool and the index worker's frames did, with no limit, inside a
    /// media-job slot (security-review-2026-10-06.md SR-71). Read from the
    /// source, a function at a time.
    #[test]
    fn no_media_tool_is_waited_on_without_a_limit() {
        use crate::common::source_scan::{production_lines, rust_sources};
        const BUILDERS: &[&str] = &[
            "ffmpeg::ffmpeg(",
            "ffmpeg::ffmpeg_blocking(",
            "ffmpeg::ffprobe(",
            "ffmpeg::ffprobe_blocking(",
            "Command::new(\"exiftool\")",
            "imagemagick::command(",
        ];
        const WAITS: &[&str] = &[".output()", ".status()", ".spawn()", "wait_with_output"];
        let starts_fn = |line: &str| {
            let mut rest = line.trim_start();
            for prefix in ["pub(crate) ", "pub(super) ", "pub ", "const ", "async ", "unsafe "] {
                rest = rest.strip_prefix(prefix).unwrap_or(rest);
            }
            rest.starts_with("fn ")
        };
        let mut found = Vec::new();
        for (rel, path) in rust_sources() {
            let text = std::fs::read_to_string(&path).unwrap();
            let mut function: Option<(usize, String)> = None;
            let mut regions = Vec::new();
            for (n, line) in production_lines(&text) {
                if line.trim_start().starts_with("//") {
                    continue;
                }
                if starts_fn(line) {
                    regions.extend(function.take());
                    function = Some((n, String::new()));
                }
                if let Some((_, body)) = function.as_mut() {
                    body.push_str(line);
                    body.push('\n');
                }
            }
            regions.extend(function);
            for (n, body) in regions {
                let builds = BUILDERS.iter().any(|builder| body.contains(builder));
                let waits = WAITS.iter().any(|wait| body.contains(wait));
                if builds && waits {
                    found.push(format!("{rel}:{}", n + 1));
                }
            }
        }
        assert!(
            found.is_empty(),
            "run media tools through common::process (a limit, and the slot held until the child is gone):\n{}",
            found.join("\n")
        );
    }
}
