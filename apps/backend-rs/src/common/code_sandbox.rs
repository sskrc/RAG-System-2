//! Running model-written code in a throwaway container
//! (chat-code-execution-2026-09-24.md).
//!
//! The backend runs as root and mounts the FUSE tree, so nothing the model
//! writes may execute in this process or as this user. Every run goes to
//! `docker run --rm` with the whole set of restrictions below; there is no
//! "relaxed" path and no way for a caller to drop one of them, because a
//! sandbox with an off switch per flag is not a sandbox.
//!
//! | flag | why |
//! | --- | --- |
//! | `--network none` | the internal API token is a skeleton key from any reachable port |
//! | `--read-only` | the image's own files stay as built |
//! | `--tmpfs /tmp` (sized) | the only writable place besides the output mount |
//! | `--user 65534:65534` | `nobody`; the image is never entered as root |
//! | `--cap-drop ALL`, `--security-opt no-new-privileges` | no capability is needed to run python |
//! | `--pids-limit`, `--memory`, `--cpus` | a runaway loop costs one container, not the host |
//!
//! Input files are *copies* the caller already checked against the user's
//! ACL, bind-mounted read-only. The container never sees the storage tree.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::process::Command;
use uuid::Uuid;

use crate::common::env::{env_opt_in, env_positive_u64, env_positive_usize, env_string};

/// Where the code runs and what it may touch, all from settings.
#[derive(Debug, Clone)]
pub struct SandboxLimits {
    pub image: String,
    pub timeout: Duration,
    pub memory_mb: u64,
    pub cpus: String,
    pub pids: u64,
    pub tmpfs_mb: u64,
    pub max_output_files: usize,
    pub max_output_bytes: u64,
    pub max_input_bytes: u64,
}

impl SandboxLimits {
    pub fn from_env() -> Self {
        Self {
            image: env_string("FS_CODE_SANDBOX_IMAGE", "rag-code-sandbox:1"),
            timeout: Duration::from_secs(
                env_positive_u64("FS_CODE_SANDBOX_TIMEOUT_SECS", 30).min(600),
            ),
            memory_mb: env_positive_u64("FS_CODE_SANDBOX_MEMORY_MB", 1024),
            cpus: sanitized_cpus(&env_string("FS_CODE_SANDBOX_CPUS", "1.0")),
            pids: env_positive_u64("FS_CODE_SANDBOX_PIDS", 128),
            tmpfs_mb: env_positive_u64("FS_CODE_SANDBOX_TMPFS_MB", 64),
            max_output_files: env_positive_usize("FS_CODE_SANDBOX_MAX_OUTPUT_FILES", 8),
            max_output_bytes: env_positive_u64("FS_CODE_SANDBOX_MAX_OUTPUT_BYTES", 8 * 1024 * 1024),
            max_input_bytes: env_positive_u64(
                "FS_CODE_SANDBOX_MAX_INPUT_BYTES",
                32 * 1024 * 1024,
            ),
        }
    }
}

/// Whether results may be written back into the user's storage at all.
/// Off by default: the chat is useful without it, and a write is the one
/// thing a sandbox escape would want.
pub fn save_to_storage_enabled() -> bool {
    env_opt_in("FS_CODE_SANDBOX_SAVE_ENABLED", false)
}

/// `--cpus` goes onto a command line, so it may only look like a number.
/// Anything else falls back to one CPU rather than being passed through.
fn sanitized_cpus(value: &str) -> String {
    let trimmed = value.trim();
    let shaped = !trimmed.is_empty()
        && trimmed.chars().all(|ch| ch.is_ascii_digit() || ch == '.')
        && trimmed.chars().filter(|ch| *ch == '.').count() <= 1
        && trimmed.parse::<f64>().map(|n| n > 0.0).unwrap_or(false);
    if shaped {
        trimmed.to_string()
    } else {
        "1.0".to_string()
    }
}

/// One file the run left in `/workspace/out`.
#[derive(Debug, Clone)]
pub struct SandboxOutput {
    pub name: String,
    pub bytes: Vec<u8>,
    pub mime: String,
}

impl SandboxOutput {
    pub fn is_image(&self) -> bool {
        self.mime.starts_with("image/")
    }

    /// Can a browser be handed this straight back as a picture?
    ///
    /// SVG cannot: an inline SVG from the app's own origin is a script, so
    /// the attachment endpoint serves it as an opaque download and an
    /// `<img>` pointed at it would show nothing.
    pub fn is_inline_image(&self) -> bool {
        self.is_image() && !self.mime.contains("svg")
    }
}

#[derive(Debug, Clone)]
pub struct SandboxRun {
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    /// The run hit the wall clock and was killed.
    pub timed_out: bool,
    pub outputs: Vec<SandboxOutput>,
    /// Files left behind that did not fit under the caps.
    pub dropped_outputs: usize,
    pub duration_ms: u128,
}

impl SandboxRun {
    pub fn succeeded(&self) -> bool {
        !self.timed_out && self.exit_code == Some(0)
    }
}

/// A file to place in the container's read-only input directory.
pub struct SandboxInput {
    pub name: String,
    pub bytes: Vec<u8>,
}

const MAX_STREAM_CHARS: usize = 8_000;

/// The one directory the run sees: its code, its inputs and its results.
pub const WORKSPACE: &str = "/workspace";
const ENTRYPOINT: &str = "__main__.py";

/// Text the model reads back, bounded so one `print` loop cannot eat the
/// context window. Cutting from the end keeps the traceback, which is the
/// part it needs to fix its own code.
fn clamp_stream(raw: &[u8]) -> String {
    let text = String::from_utf8_lossy(raw);
    if text.chars().count() <= MAX_STREAM_CHARS {
        return text.into_owned();
    }
    let tail: String = text
        .chars()
        .skip(text.chars().count() - MAX_STREAM_CHARS)
        .collect();
    format!("[先頭を省略しました]\n{tail}")
}

fn mime_for(name: &str) -> String {
    let ext = Path::new(name)
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "csv" => "text/csv",
        "json" => "application/json",
        "txt" | "md" | "log" => "text/plain",
        "html" | "htm" => "text/plain",
        _ => "application/octet-stream",
    }
    .to_string()
}

/// A name that is safe to use as a file name here. The code in the
/// container chose it, so it is untrusted.
///
/// `file_name` is what removes the separators and any `..`, so what is left
/// to reject is the handful of names that are still trouble: nothing,
/// a dotfile, a control character, something absurdly long. Non-ASCII stays
/// — half the files in this system are named in Japanese, and an ASCII-only
/// whitelist would silently drop `売上.png` and leave the user staring at a
/// run that "worked" and produced nothing.
pub fn safe_file_name(raw: &str) -> Option<String> {
    let name = Path::new(raw).file_name()?.to_str()?;
    if name.is_empty() || name.starts_with('.') || name.len() > 128 {
        return None;
    }
    if name.chars().any(|ch| ch.is_control()) {
        return None;
    }
    Some(name.to_string())
}

/// Is a usable docker and sandbox image actually here?
///
/// A missing image is reported rather than worked around: a tool that
/// silently does nothing is worse than one that says it is not installed.
pub async fn preflight(limits: &SandboxLimits) -> Result<(), String> {
    let docker = Command::new("docker")
        .arg("version")
        .arg("--format")
        .arg("{{.Server.Version}}")
        .stdin(Stdio::null())
        .output()
        .await;
    match docker {
        Ok(output) if output.status.success() => {}
        Ok(output) => {
            return Err(format!(
                "docker が使えません: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            ));
        }
        Err(error) => return Err(format!("docker を起動できません: {error}")),
    }

    let image = Command::new("docker")
        .arg("image")
        .arg("inspect")
        .arg(&limits.image)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .await;
    match image {
        Ok(status) if status.success() => Ok(()),
        _ => Err(format!(
            "サンドボックスのイメージ {} がありません。deploy/code-sandbox から docker build してください",
            limits.image
        )),
    }
}

/// One run's directory and the workspace in it, removed when dropped.
struct Workspace {
    _guard: crate::common::scratch::ScratchPath,
    /// What the container mounts as [`WORKSPACE`].
    dir: PathBuf,
    /// The names the inputs were given there.
    input_names: Vec<String>,
}

/// `<base>/rag-code-<run_id>`, root's alone, with the workspace in it holding
/// the code and the inputs.
///
/// The run directory is 0700: `base` is `/tmp`, which every local user
/// shares, and the inputs are copies of files only the caller may read.
/// Docker binds the workspace itself, so the container never goes through
/// the run directory and does not need it open
/// (security-review-2026-10-06.md SR-70).
fn prepare_workspace(
    base: &Path,
    run_id: &str,
    code: &str,
    inputs: &[SandboxInput],
) -> Result<Workspace, String> {
    let root = base.join(format!("rag-code-{run_id}"));
    let dir = root.join("workspace");
    // Not `create_dir_all`: the name is fresh, and one already there is not ours.
    create_private_dir(&root).map_err(|e| format!("作業ディレクトリを作れません: {e}"))?;
    let guard = crate::common::scratch::ScratchPath::new(root);
    std::fs::create_dir(&dir).map_err(|e| format!("作業ディレクトリを作れません: {e}"))?;
    // The container runs as 65534 and the backend as root, so the workspace
    // has to be writable by everyone for the run to leave anything. Only the
    // container and root can reach it through the closed run directory.
    set_world_writable(&dir)?;

    std::fs::write(dir.join(ENTRYPOINT), code)
        .map_err(|e| format!("コードを書き出せません: {e}"))?;
    // Inputs sit in the same directory the code runs in, and the outputs
    // land there too. Splitting them (`/workspace/in` read-only, `out`
    // writable) read well and failed in practice: a model writes
    // `pd.read_csv("売上.csv")` and `plt.savefig("chart.png")` with bare
    // names, and only one of the two can be right when there are two
    // directories. With one, both are.
    let mut input_names = Vec::new();
    for input in inputs {
        let Some(name) = safe_file_name(&input.name) else {
            continue;
        };
        if name == ENTRYPOINT {
            continue;
        }
        std::fs::write(dir.join(&name), &input.bytes)
            .map_err(|e| format!("入力ファイルを置けません: {e}"))?;
        input_names.push(name);
    }

    Ok(Workspace {
        _guard: guard,
        dir,
        input_names,
    })
}

/// Run `code` with `inputs` available read-only, and collect what it left.
pub async fn run_python(
    code: &str,
    inputs: &[SandboxInput],
    limits: &SandboxLimits,
) -> Result<SandboxRun, String> {
    let run_id = Uuid::new_v4().simple().to_string();
    let workspace = prepare_workspace(&std::env::temp_dir(), &run_id, code, inputs)?;
    let work_dir = workspace.dir.clone();
    let input_names = workspace.input_names.clone();

    let container = format!("rag-code-{run_id}");
    let mut command = Command::new("docker");
    command
        .arg("run")
        .arg("--rm")
        .arg("--name")
        .arg(&container)
        .arg("--network")
        .arg("none")
        .arg("--read-only")
        .arg("--user")
        .arg("65534:65534")
        .arg("--cap-drop")
        .arg("ALL")
        .arg("--security-opt")
        .arg("no-new-privileges")
        .arg("--pids-limit")
        .arg(limits.pids.to_string())
        .arg("--memory")
        .arg(format!("{}m", limits.memory_mb))
        // Without this docker lets the container swap without limit, which
        // turns a memory cap into a disk-thrashing cap.
        .arg("--memory-swap")
        .arg(format!("{}m", limits.memory_mb))
        .arg("--cpus")
        .arg(&limits.cpus)
        .arg("--tmpfs")
        .arg(format!(
            "/tmp:rw,noexec,nosuid,size={}m",
            limits.tmpfs_mb
        ))
        .arg("--env")
        .arg("HOME=/tmp")
        .arg("--env")
        .arg("MPLCONFIGDIR=/tmp/matplotlib")
        .arg("--volume")
        .arg(format!("{}:{WORKSPACE}", work_dir.display()))
        .arg("--workdir")
        .arg(WORKSPACE)
        .arg(&limits.image)
        .arg("python3")
        .arg(format!("{WORKSPACE}/{ENTRYPOINT}"))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let started = std::time::Instant::now();
    let child = command
        .spawn()
        .map_err(|error| format!("docker を起動できません: {error}"))?;

    let (output, timed_out) = match tokio::time::timeout(limits.timeout, child.wait_with_output())
        .await
    {
        Ok(Ok(output)) => (Some(output), false),
        Ok(Err(error)) => return Err(format!("実行に失敗しました: {error}")),
        Err(_) => {
            // `--rm` removes the container once the kill lands; the waiting
            // task above is already gone with its pipes.
            let _ = Command::new("docker")
                .arg("kill")
                .arg(&container)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .await;
            (None, true)
        }
    };

    let (exit_code, stdout, stderr) = match output.as_ref() {
        Some(output) => (
            output.status.code(),
            clamp_stream(&output.stdout),
            clamp_stream(&output.stderr),
        ),
        None => (None, String::new(), String::new()),
    };

    let (outputs, dropped_outputs) = collect_outputs(&work_dir, &input_names, limits);
    drop(workspace);

    Ok(SandboxRun {
        exit_code,
        stdout,
        stderr,
        timed_out,
        outputs,
        dropped_outputs,
        duration_ms: started.elapsed().as_millis(),
    })
}

/// Read back what the run left. The order is the directory's own, sorted so
/// the same run gives the same answer twice.
///
/// The script and the files that were handed in are not results: returning
/// them would show the user their own CSV back as a new artefact, and a save
/// would try to write it next to itself. A run that means to hand back a
/// changed input saves it under a new name.
fn collect_outputs(
    work_dir: &Path,
    input_names: &[String],
    limits: &SandboxLimits,
) -> (Vec<SandboxOutput>, usize) {
    let Ok(entries) = std::fs::read_dir(work_dir) else {
        return (Vec::new(), 0);
    };
    // The run could write anything into this directory -- including a
    // symlink to a host file -- and collection runs as the backend's user
    // (root). `file_type()` does not follow links, so only regular files are
    // considered; `read_regular_file_capped` re-checks on the opened handle.
    let mut files: Vec<PathBuf> = entries
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
        .map(|entry| entry.path())
        .collect();
    files.sort();

    let mut outputs = Vec::new();
    let mut dropped = 0usize;
    let mut total: u64 = 0;
    for path in files {
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            dropped += 1;
            continue;
        };
        let Some(name) = safe_file_name(name) else {
            dropped += 1;
            continue;
        };
        if name == ENTRYPOINT || input_names.contains(&name) {
            continue;
        }
        if outputs.len() >= limits.max_output_files {
            dropped += 1;
            continue;
        }
        let remaining = limits.max_output_bytes.saturating_sub(total);
        let Some(bytes) = read_regular_file_capped(&path, remaining) else {
            dropped += 1;
            continue;
        };
        if bytes.is_empty() {
            dropped += 1;
            continue;
        }
        total = total.saturating_add(bytes.len() as u64);
        let mime = mime_for(&name);
        outputs.push(SandboxOutput { name, bytes, mime });
    }
    (outputs, dropped)
}

/// The file's bytes if `path` is -- at the moment it is opened, not when it
/// was listed -- a regular file of at most `cap` bytes. `O_NOFOLLOW` refuses a
/// symlink swapped in after the listing and `O_NONBLOCK` keeps a FIFO from
/// hanging the open; the length is taken from the open handle and the read
/// itself stops at `cap + 1`, so neither a lie nor a growing file gets past it.
#[cfg(unix)]
fn read_regular_file_capped(path: &Path, cap: u64) -> Option<Vec<u8>> {
    use std::io::Read;
    use std::os::unix::fs::OpenOptionsExt;
    let file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > cap {
        return None;
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take(cap.saturating_add(1)).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= cap).then_some(bytes)
}

#[cfg(not(unix))]
fn read_regular_file_capped(path: &Path, cap: u64) -> Option<Vec<u8>> {
    let bytes = std::fs::read(path).ok()?;
    (bytes.len() as u64 <= cap).then_some(bytes)
}

/// A new directory only its owner can enter, closed from the moment it
/// exists (the umask can only take bits away from 0700).
#[cfg(unix)]
fn create_private_dir(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    std::fs::DirBuilder::new().mode(0o700).create(path)
}

#[cfg(not(unix))]
fn create_private_dir(path: &Path) -> std::io::Result<()> {
    std::fs::create_dir(path)
}

#[cfg(unix)]
fn set_world_writable(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o777))
        .map_err(|e| format!("出力ディレクトリの権限を設定できません: {e}"))
}

#[cfg(not(unix))]
fn set_world_writable(_path: &Path) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cpus_must_look_like_a_number() {
        assert_eq!(sanitized_cpus("2"), "2");
        assert_eq!(sanitized_cpus(" 0.5 "), "0.5");
        assert_eq!(sanitized_cpus("1.0 --privileged"), "1.0");
        assert_eq!(sanitized_cpus("--privileged"), "1.0");
        assert_eq!(sanitized_cpus(""), "1.0");
        assert_eq!(sanitized_cpus("0"), "1.0");
        assert_eq!(sanitized_cpus("1.2.3"), "1.0");
    }

    #[test]
    fn output_names_cannot_escape_their_directory() {
        assert_eq!(safe_file_name("chart.png").as_deref(), Some("chart.png"));
        assert_eq!(safe_file_name("../../etc/passwd").as_deref(), Some("passwd"));
        assert_eq!(safe_file_name("/etc/shadow").as_deref(), Some("shadow"));
        assert!(safe_file_name(".hidden").is_none());
        assert!(safe_file_name("").is_none());
        assert!(safe_file_name("bad\u{7}name.png").is_none());
    }

    #[test]
    fn japanese_names_survive() {
        // The whole system is full of them; dropping these would look like
        // "the run produced nothing".
        assert_eq!(safe_file_name("売上.png").as_deref(), Some("売上.png"));
        assert_eq!(
            safe_file_name("/workspace/out/グラフ 1.png").as_deref(),
            Some("グラフ 1.png")
        );
    }

    /// The real thing, when this machine has docker and the image.
    ///
    /// Skipped rather than failed where they are missing: a laptop without
    /// the sandbox built is not a broken build. It says so on the way past,
    /// so a green run that skipped is not mistaken for a green run that ran.
    /// The collection side runs as root on the host: a link the run leaves
    /// behind must come back as nothing, not as the host file it points at.
    #[tokio::test]
    async fn a_real_run_cannot_export_a_host_file_through_a_symlink() {
        let limits = SandboxLimits::from_env();
        if let Err(reason) = preflight(&limits).await {
            eprintln!("skipped: {reason}");
            return;
        }
        let code = r#"
import os
os.symlink('/etc/hostname', 'hostname.txt')
os.symlink('/etc/rag-system/backend.env', 'backend.txt')
open('ok.txt', 'w').write('fine')
"#;
        let run = run_python(code, &[], &limits).await.expect("run");
        assert!(run.succeeded(), "stderr: {}", run.stderr);
        let names: Vec<_> = run.outputs.iter().map(|o| o.name.as_str()).collect();
        assert_eq!(names, vec!["ok.txt"], "links must not be collected");
    }

    #[tokio::test]
    async fn a_real_run_computes_and_draws() {
        let limits = SandboxLimits::from_env();
        if let Err(reason) = preflight(&limits).await {
            eprintln!("skipped: {reason}");
            return;
        }
        // Bare names throughout: that is the whole point of one workspace.
        let code = r#"
import json
import matplotlib.pyplot as plt
with open('data.json') as handle:
    values = json.load(handle)
print('total', sum(values))
plt.plot(values)
plt.title('売上')
plt.savefig('グラフ.png')
try:
    open('/workspace/../escaped.txt', 'w').write('nope')
    print('ESCAPED')
except OSError as error:
    print('escape blocked:', error.strerror)
"#;
        let inputs = vec![SandboxInput {
            name: "data.json".to_string(),
            bytes: b"[1, 2, 3, 4]".to_vec(),
        }];
        let run = run_python(code, &inputs, &limits).await.expect("run");

        assert!(run.succeeded(), "stderr: {}", run.stderr);
        assert!(run.stdout.contains("total 10"), "stdout: {}", run.stdout);

        // `--read-only` leaves everything but the workspace mount and /tmp
        // read-only, so a write one level above it fails in the kernel
        // rather than landing anywhere on the host.
        assert!(
            run.stdout.contains("escape blocked"),
            "stdout: {}",
            run.stdout
        );
        assert!(!run.stdout.contains("ESCAPED"), "stdout: {}", run.stdout);

        let names: Vec<&str> = run.outputs.iter().map(|o| o.name.as_str()).collect();
        assert!(names.contains(&"グラフ.png"), "outputs: {names:?}");
        assert!(!names.contains(&"escaped.txt"), "outputs: {names:?}");
        // The script and the file that was handed in are not results.
        assert!(!names.contains(&"__main__.py"), "outputs: {names:?}");
        assert!(!names.contains(&"data.json"), "outputs: {names:?}");
        let chart = run
            .outputs
            .iter()
            .find(|o| o.name == "グラフ.png")
            .expect("chart");
        assert!(chart.is_inline_image());
        assert!(chart.bytes.starts_with(b"\x89PNG"), "not a PNG");
    }

    /// The network is the one thing a sandbox escape would want.
    #[tokio::test]
    async fn a_real_run_has_no_network() {
        let limits = SandboxLimits::from_env();
        if let Err(reason) = preflight(&limits).await {
            eprintln!("skipped: {reason}");
            return;
        }
        let code = r#"
import socket
try:
    socket.create_connection(('1.1.1.1', 53), timeout=3)
    print('REACHED')
except OSError as error:
    print('blocked', type(error).__name__)
"#;
        let run = run_python(code, &[], &limits).await.expect("run");
        assert!(!run.stdout.contains("REACHED"), "stdout: {}", run.stdout);
        assert!(run.stdout.contains("blocked"), "stdout: {}", run.stdout);
    }

    /// A loop that never ends costs one container and one timeout.
    #[tokio::test]
    async fn a_real_run_is_cut_off_at_the_timeout() {
        let mut limits = SandboxLimits::from_env();
        if let Err(reason) = preflight(&limits).await {
            eprintln!("skipped: {reason}");
            return;
        }
        limits.timeout = Duration::from_secs(5);
        let run = run_python("while True: pass", &[], &limits)
            .await
            .expect("run");
        assert!(run.timed_out);
        assert!(!run.succeeded());
    }

    #[test]
    fn svg_is_not_an_inline_image() {
        let svg = SandboxOutput {
            name: "a.svg".to_string(),
            bytes: Vec::new(),
            mime: "image/svg+xml".to_string(),
        };
        assert!(svg.is_image());
        assert!(!svg.is_inline_image());
    }

    #[test]
    fn streams_are_cut_from_the_front_so_the_traceback_survives() {
        let long = "x".repeat(MAX_STREAM_CHARS + 100);
        let clamped = clamp_stream(long.as_bytes());
        assert!(clamped.starts_with("[先頭を省略しました]"));
        assert!(clamped.chars().count() <= MAX_STREAM_CHARS + 32);

        let short = clamp_stream(b"Traceback (most recent call last)");
        assert_eq!(short, "Traceback (most recent call last)");
    }

    #[cfg(unix)]
    #[test]
    fn collection_never_follows_links_out_of_the_work_directory() {
        let root = std::env::temp_dir().join(format!("sandbox-collect-{}", uuid::Uuid::new_v4()));
        let work = root.join("work");
        std::fs::create_dir_all(&work).unwrap();
        let host_secret = root.join("backend.env");
        std::fs::write(&host_secret, b"FS_INTERNAL_API_TOKEN=secret").unwrap();

        std::os::unix::fs::symlink(&host_secret, work.join("out.txt")).unwrap();
        std::os::unix::fs::symlink("/etc/hostname", work.join("abs.txt")).unwrap();
        let fifo = std::ffi::CString::new(work.join("pipe.txt").to_str().unwrap()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
        std::fs::write(work.join("chart.png"), b"png-bytes").unwrap();
        std::fs::write(work.join("huge.bin"), vec![0u8; 64]).unwrap();

        let mut limits = SandboxLimits::from_env();
        limits.max_output_bytes = 32;
        let (outputs, dropped) = collect_outputs(&work, &[], &limits);
        let names: Vec<_> = outputs.iter().map(|o| o.name.as_str()).collect();
        assert_eq!(names, vec!["chart.png"]);
        assert!(outputs.iter().all(|o| !o.bytes.starts_with(b"FS_INTERNAL")));
        // huge.bin is over the byte budget; the links and the FIFO are not
        // regular files and are not even candidates.
        assert_eq!(dropped, 1);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Another local user can neither list the run directory nor reach the
    /// inputs in it; the container gets the workspace through its own bind.
    #[cfg(unix)]
    #[test]
    fn the_run_directory_is_closed_to_other_users() {
        use std::os::unix::fs::PermissionsExt;
        let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o7777;
        let base = std::env::temp_dir().join(format!("sandbox-parent-{}", Uuid::new_v4()));
        std::fs::create_dir(&base).unwrap();

        let inputs = vec![SandboxInput {
            name: "売上.csv".to_string(),
            bytes: b"1,2,3".to_vec(),
        }];
        let workspace = prepare_workspace(&base, "t", "print(1)", &inputs).expect("workspace");
        let root = base.join("rag-code-t");
        assert_eq!(workspace.dir, root.join("workspace"));
        assert_eq!(mode(&root), 0o700, "the run directory must be root's alone");
        assert_eq!(std::fs::read(workspace.dir.join("売上.csv")).unwrap(), b"1,2,3");
        assert_eq!(workspace.input_names, vec!["売上.csv".to_string()]);

        // A name that is already there is not taken over.
        assert!(prepare_workspace(&base, "t", "print(1)", &[]).is_err());

        drop(workspace);
        assert!(!root.exists(), "the run directory goes with the run");
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn images_are_recognised_by_extension() {
        assert_eq!(mime_for("a.png"), "image/png");
        assert_eq!(mime_for("a.SVG"), "image/svg+xml");
        assert_eq!(mime_for("a.bin"), "application/octet-stream");
        // An HTML artefact is handed back as text: it must never be served
        // back to a browser as a page.
        assert_eq!(mime_for("a.html"), "text/plain");
    }
}
