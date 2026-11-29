//! How a user's Chromium is started (browser-server-chromium-2026-11-29.md K3–K5).
//!
//! As root, through the same stages as a stdio MCP server's
//! (`ai_chat_base::confine`): `env -i` (nothing of the backend's environment),
//! `unshare` (mount, IPC and PID namespaces of its own; the host's network, which
//! the installer's nft rule holds the pool's uids to the browsers' egress proxy
//! in), [`PRIVATE_DEV`](ai_chat_base::confine::PRIVATE_DEV) (its cgroup, its own
//! `/dev`, `/tmp`, `/var/tmp` and an empty `/run`, the places of the machine's
//! storage covered, every descriptor from 5 up closed), `prlimit`, and `setpriv`
//! to the user's browser's uid with no groups, no new privileges and the
//! converters' seccomp filter. Chromium's own sandbox does not run under that
//! filter (it makes user namespaces), so it is off (`--no-sandbox`) and this is
//! the sandbox. Its descriptors 3 and 4 are the CDP pipe ([`super::cdp`]).

use ai_chat_base::confine::{Lease, SECCOMP_IN_DEV};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::path::{Path, PathBuf};
use tokio::net::unix::pipe;

/// Chromium, as the installer puts it.
pub fn chromium() -> PathBuf {
    Path::new(ai_chat_base::setup_constants::BROWSER_DIR).join("current/chrome-headless-shell")
}

/// The size of the browser's `/dev/shm`: what its processes share their pictures in.
const SHM: &str = "512m";

/// The browser's flags. The proxy is the only way out: the loopback is not
/// bypassed (`<-loopback>`), so a page that asks for `127.0.0.1` asks the proxy,
/// which refuses it, and no QUIC or WebRTC's own UDP goes round it (the nft rule
/// drops it anyway). What talks to Google's services (updates, sync, metrics,
/// translations) is off.
pub fn flags(profile: &Path, proxy_port: u16) -> Vec<String> {
    let mut flags: Vec<String> = [
        "--remote-debugging-pipe",
        "--no-sandbox",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-gpu",
        "--disable-quic",
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
        "--proxy-bypass-list=<-loopback>",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-sync",
        "--disable-breakpad",
        "--disable-crash-reporter",
        "--disable-domain-reliability",
        "--disable-client-side-phishing-detection",
        "--disable-features=Translate,MediaRouter,OptimizationHints,DialMediaRouteProvider,AutofillServerCommunication",
        "--metrics-recording-only",
        "--password-store=basic",
        "--mute-audio",
        "--hide-scrollbars",
        "--lang=ja",
    ]
    .into_iter()
    .map(str::to_string)
    .collect();
    flags.push(format!("--user-data-dir={}", profile.display()));
    flags.push(format!("--proxy-server=http://127.0.0.1:{proxy_port}"));
    flags.push("about:blank".to_string());
    flags
}

/// The command line that starts the browser as `lease`'s uid, confined: the
/// program and its arguments. `hidden` are the places of the machine it does not
/// see.
pub fn confined_command(lease: &Lease, seccomp: &Path, hidden: &[PathBuf], proxy_port: u16) -> Result<(String, Vec<String>), String> {
    if lease.uid() == 0 || !ai_chat_base::confine::BROWSER.is_pool_uid(lease.uid()) {
        return Err(format!("the uid {} is not one of the browsers' own; the browser is not started", lease.uid()));
    }
    let home = lease.home();
    let mut args: Vec<String> = vec!["-i".to_string(), "PATH=/usr/sbin:/usr/bin:/sbin:/bin".to_string()];
    let hidden: Vec<String> = hidden.iter().map(|place| place.to_string_lossy().to_string()).filter(|place| place.starts_with('/') && !place.contains(['\n', '\0'])).collect();
    if !hidden.is_empty() {
        args.push(format!("CONFINE_HIDE={}", hidden.join("\n")));
    }
    if let Some(cgroup) = lease.cgroup() {
        args.push(format!("CONFINE_CGROUP={}", cgroup.display()));
    }
    args.push(format!("CONFINE_SECCOMP={}", seccomp.display()));
    args.push(format!("CONFINE_RUN_DIR={}", seccomp.parent().unwrap_or(Path::new("/run")).display()));
    args.push(format!("CONFINE_SHM={SHM}"));
    args.push("CONFINE_KEEP_FDS=2".to_string());
    args.extend(
        ["/usr/bin/unshare", "--mount", "--ipc", "--pid", "--fork", "--kill-child", "--mount-proc", "--propagation=private", "--", "/bin/sh", "-c"]
            .into_iter()
            .map(str::to_string),
    );
    args.push(ai_chat_base::confine::PRIVATE_DEV.to_string());
    args.push("browser-dev".to_string());
    args.extend(["/usr/bin/prlimit", "--core=0", "--nproc=4096", "--"].into_iter().map(str::to_string));
    args.extend([
        "/usr/bin/setpriv".to_string(),
        format!("--reuid={}", lease.uid()),
        format!("--regid={}", lease.gid()),
        "--clear-groups".to_string(),
        "--no-new-privs".to_string(),
        format!("--seccomp-filter={SECCOMP_IN_DEV}"),
        "--".to_string(),
    ]);
    // The last stage, as the browser's uid: its home as its working directory and `HOME`, an
    // environment of its own (the language is Japanese, the time the machine's).
    args.extend([
        "/usr/bin/env".to_string(),
        "-i".to_string(),
        format!("--chdir={}", home.display()),
        format!("HOME={}", home.display()),
        "PATH=/usr/bin:/bin".to_string(),
        "LANG=ja_JP.UTF-8".to_string(),
        chromium().display().to_string(),
    ]);
    args.extend(flags(&home.join("profile"), proxy_port));
    Ok(("/usr/bin/env".to_string(), args))
}

/// A pipe: (the end to read, the end to write), both closed on exec.
fn pipe_pair() -> std::io::Result<(OwnedFd, OwnedFd)> {
    let mut fds = [0; 2];
    // SAFETY: an array of two descriptors for the call to fill.
    if unsafe { libc::pipe2(fds.as_mut_ptr(), libc::O_CLOEXEC) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: both were just made and are owned here alone.
    Ok(unsafe { (OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1])) })
}

/// A started browser: its process (the first stage's) and the CDP pipe's two ends.
pub struct Started {
    pub child: tokio::process::Child,
    pub to: pipe::Sender,
    pub from: pipe::Receiver,
}

/// Starts `program` with `args`, its standard streams on `/dev/null`, the CDP
/// pipe on its descriptors 3 (what it reads) and 4 (what it writes), and no other
/// descriptor.
pub fn spawn(program: &str, args: &[String]) -> std::io::Result<Started> {
    let (command_read, command_write) = pipe_pair()?;
    let (answer_read, answer_write) = pipe_pair()?;
    let (child_in, child_out) = (command_read.as_raw_fd(), answer_write.as_raw_fd());
    let mut command = tokio::process::Command::new(program);
    command.args(args).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).kill_on_drop(true);
    // SAFETY: between fork and exec only async-signal-safe calls (fcntl, dup2) on
    // descriptors this process owns. Each end is first copied above 10 (a copy
    // closed on exec), so that an end that is itself 3 or 4 is not overwritten by
    // the other's `dup2` before it is moved; `dup2` then gives 3 and 4 without
    // close-on-exec.
    unsafe {
        command.pre_exec(move || {
            let high_in = libc::fcntl(child_in, libc::F_DUPFD_CLOEXEC, 10);
            let high_out = libc::fcntl(child_out, libc::F_DUPFD_CLOEXEC, 10);
            if high_in < 0 || high_out < 0 || libc::dup2(high_in, 3) < 0 || libc::dup2(high_out, 4) < 0 {
                return Err(std::io::Error::last_os_error());
            }
            // Nothing else of this process's goes with it, a descriptor someone left without
            // close-on-exec too (the confined launch closes them again, as root).
            libc::syscall(libc::SYS_close_range, 5u32, u32::MAX, 0u32);
            Ok(())
        });
    }
    let child = command.spawn()?;
    // The child's ends are its own now: closed here, so that its end of the pipe is
    // the only one and its exit ends the reading.
    drop(command_read);
    drop(answer_write);
    let to = pipe::Sender::from_owned_fd(command_write)?;
    let from = pipe::Receiver::from_owned_fd(answer_read)?;
    Ok(Started { child, to, from })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_proxy_is_the_only_way_out_and_nothing_talks_home() {
        let flags = flags(Path::new("/var/lib/rag-system-browser/1000/profile"), 18412);
        for wanted in [
            "--remote-debugging-pipe",
            "--proxy-server=http://127.0.0.1:18412",
            "--proxy-bypass-list=<-loopback>",
            "--disable-quic",
            "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
            "--user-data-dir=/var/lib/rag-system-browser/1000/profile",
            "--disable-background-networking",
            "--disable-sync",
        ] {
            assert!(flags.iter().any(|flag| flag == wanted), "{wanted} is missing: {flags:?}");
        }
        assert!(!flags.iter().any(|flag| flag.starts_with("--remote-debugging-port")), "no port: the pipe alone");
    }

    #[test]
    fn the_launch_drops_to_the_pools_uid_with_the_filter_and_keeps_the_pipe() {
        let lease = Lease::forged("1000", 3_140_005, PathBuf::from("/var/lib/rag-system-browser-test/homes-1/1000"));
        let (program, args) = confined_command(&lease, Path::new("/run/rag-system/confine-seccomp.bpf"), &[PathBuf::from("/srv/data"), PathBuf::from("bad\nline")], 18412).unwrap();
        assert_eq!(program, "/usr/bin/env");
        assert_eq!(args[0], "-i", "nothing of the backend's environment");
        for wanted in ["CONFINE_KEEP_FDS=2", "CONFINE_SHM=512m", "CONFINE_HIDE=/srv/data", "--reuid=3140005", "--regid=3140005", "--clear-groups", "--no-new-privs", "--seccomp-filter=/dev/.seccomp", "--kill-child", "--pid"] {
            assert!(args.iter().any(|arg| arg == wanted), "{wanted} is missing: {args:?}");
        }
        assert!(!args.iter().any(|arg| arg == "--net"), "the host's network, held by the nft rule to the proxy");
        assert!(args.iter().position(|arg| arg == "--no-new-privs") < args.iter().position(|arg| arg.ends_with("chrome-headless-shell")));
        let refused = Lease::forged("1000", 0, PathBuf::from("/root"));
        assert!(confined_command(&refused, Path::new("/run/x"), &[], 18412).is_err(), "never as root");
        let mcp = Lease::forged("1000", 3_120_001, PathBuf::from("/x"));
        assert!(confined_command(&mcp, Path::new("/run/x"), &[], 18412).is_err(), "never as another pool's uid");
    }

    /// The pipe is the child's 3 and 4, and nothing else of this process's goes with it.
    #[tokio::test]
    async fn the_child_has_the_pipe_on_3_and_4() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let mut started = spawn("/bin/sh", &["-c".to_string(), "head -c 5 <&3 >&4; ls /proc/self/fd | wc -l >&4".to_string()]).unwrap();
        started.to.write_all(b"hello").await.unwrap();
        let mut answer = String::new();
        started.from.read_to_string(&mut answer).await.unwrap();
        assert!(answer.starts_with("hello"), "{answer:?}");
        let count: usize = answer.trim_start_matches("hello").trim().parse().unwrap();
        // 0, 1, 2, 3, 4 and the one `ls` opens to list them.
        assert_eq!(count, 6, "only the standard streams and the pipe: {answer:?}");
        let _ = started.child.wait().await;
    }
}
