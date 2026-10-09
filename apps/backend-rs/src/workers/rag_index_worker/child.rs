//! The one way this worker starts a program (security-review-2026-10-06.md
//! SR-38).
//!
//! pdftotext, soffice, ffprobe, ffmpeg and whisper.cpp read files anyone can
//! upload. This process holds the full internal token, `QDRANT_API_KEY` and
//! the AI token in its environment, and a child inherits all of it unless told
//! otherwise: code run inside a parser had the keys for a getenv. Every child
//! is made through [`contained`], which empties its environment down to what
//! `common::process::clear_environment` keeps.
//!
//! That alone does not close it. The children run as this process's user
//! (rag-index), and a process may read `/proc/<pid>/environ` and `mem` of
//! another of its own user. [`forbid_inspection`] makes this process
//! undumpable at its start, and the kernel then refuses both to anything
//! without `CAP_SYS_PTRACE`. A child becomes dumpable again at its exec; that
//! is fine, it holds nothing.

use super::*;

/// A command this worker can start: std's or tokio's.
pub(super) trait ChildCommand {
    fn std_mut(&mut self) -> &mut std::process::Command;
}

impl ChildCommand for std::process::Command {
    fn std_mut(&mut self) -> &mut std::process::Command {
        self
    }
}

impl ChildCommand for Command {
    fn std_mut(&mut self) -> &mut std::process::Command {
        self.as_std_mut()
    }
}

/// `command`, to start with an emptied environment. Every program this worker
/// runs is built inside a call to this (`every_child_is_contained` checks).
pub(super) fn contained<C: ChildCommand>(mut command: C) -> C {
    crate::common::process::clear_environment(command.std_mut());
    command
}

/// Make this process undumpable, so that the children it starts, which run as
/// the same user, cannot read its environment or memory through `/proc`. Call
/// it first thing at the start of the process.
pub fn forbid_inspection() -> std::io::Result<()> {
    // SAFETY: PR_SET_DUMPABLE takes one integer argument and touches no memory
    // of ours.
    let result = unsafe { libc::prctl(libc::PR_SET_DUMPABLE, 0, 0, 0, 0) };
    if result == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A child gets none of the worker's secrets, keeps what it needs to run
    /// (PATH), and keeps what the caller set on the command, whether before or
    /// after `contained`.
    #[tokio::test]
    async fn a_child_starts_without_the_workers_keys() {
        const SECRET: &str = "RAG_SR38_PROBE_INTERNAL_TOKEN";
        crate::common::env::set_for_test(SECRET, Some("full-token-value"));
        let mut before = Command::new("env");
        before.env("GGML_BACKEND_STATE_DIR", "/run/state");
        let mut command = contained(before);
        command.env("WHISPER_MARK", "set-after");
        let output = command.output().await.unwrap();
        let printed = String::from_utf8_lossy(&output.stdout).to_string();
        // The document extraction's blocking runner.
        let extracted = run_extraction_command("env", &[], 10).unwrap();
        let extracted = String::from_utf8_lossy(&extracted.stdout).to_string();
        crate::common::env::set_for_test(SECRET, None);

        for listing in [&printed, &extracted] {
            assert!(!listing.contains(SECRET), "{listing}");
            assert!(!listing.contains("full-token-value"), "{listing}");
            assert!(listing.lines().any(|line| line.starts_with("PATH=")), "{listing}");
            for line in listing.lines() {
                let name = line.split('=').next().unwrap_or_default();
                assert!(
                    crate::common::process::child_keeps_variable(name)
                        || name == "WHISPER_MARK",
                    "{name} reached the child"
                );
            }
        }
        assert!(printed.contains("GGML_BACKEND_STATE_DIR=/run/state"), "{printed}");
        assert!(printed.contains("WHISPER_MARK=set-after"), "{printed}");
    }

    /// Every program this worker starts is built inside `contained`, or is a
    /// converter (ffmpeg / ffprobe) started through `common::converter`,
    /// which empties the environment itself (its own tests check); the
    /// embedding CLI, in `common`, clears its environment itself too. A new
    /// call site that builds a command any other way fails here.
    #[test]
    fn every_child_is_contained() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/workers/rag_index_worker");
        let converters = ["ffmpeg::ffmpeg(", "ffmpeg::ffprobe(", "Converter::new(", "Converter::in_workspace(", "Converter::with_network("];
        let (mut contained_seen, mut converters_seen) = (0, 0);
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            let source = std::fs::read_to_string(&path).unwrap();
            // The code, not its tests.
            let code = source.split("#[cfg(test)]").next().unwrap_or_default();
            for line in code.lines() {
                if converters.iter().any(|maker| line.contains(maker)) {
                    converters_seen += 1;
                } else if line.contains("Command::new(") {
                    contained_seen += 1;
                    assert!(
                        line.contains("contained("),
                        "{}: a command not built through contained: {}",
                        path.display(),
                        line.trim()
                    );
                }
            }
        }
        // pdftotext/soffice and the two whisper.cpp binaries; ffprobe and
        // ffmpeg for frames, ffmpeg for transcription.
        assert!(contained_seen >= 3, "found only {contained_seen} commands; did the files move?");
        assert!(converters_seen >= 3, "found only {converters_seen} converters; did the files move?");

        let embedding = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/common/embedding_native.rs"),
        )
        .unwrap();
        let cli = embedding
            .split("async fn run_llama_embedding_cli(")
            .nth(1)
            .and_then(|rest| rest.split("\nasync fn ").next())
            .unwrap();
        assert!(cli.contains("clear_environment("), "the embedding CLI keeps the worker's environment");
    }

    /// A child of the same user can read this process's `/proc/<pid>/environ`
    /// until the process makes itself undumpable, and cannot after.
    ///
    /// Run in a copy of the test binary: being undumpable would stop the
    /// other tests here from handing a child a `/proc/<pid>/fd` path.
    #[test]
    fn a_child_cannot_read_the_workers_environment() {
        const COPY: &str = "RAG_SR38_UNDUMPABLE_COPY";
        if crate::common::env::env_raw(COPY).is_some() {
            in_the_copy();
            return;
        }
        let name = concat!(module_path!(), "::a_child_cannot_read_the_workers_environment");
        let name = name.split_once("::").map(|(_, rest)| rest).unwrap_or(name);
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", name, "--nocapture", "--test-threads=1"])
            .env(COPY, "1")
            .output()
            .unwrap();
        let report = format!(
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(output.status.success(), "{report}");
        assert!(report.contains("1 passed"), "the copy did not run the test: {report}");
    }

    fn in_the_copy() {
        // CAP_SYS_PTRACE passes the check whatever the flag says. The worker's
        // user has no capabilities, but the dev container runs these tests as
        // root.
        // SAFETY: no arguments.
        if unsafe { libc::geteuid() } == 0 {
            drop_ptrace_capability();
        }
        // This thread's entry: capabilities belong to a thread, and the one
        // that dropped CAP_SYS_PTRACE is this one, not the harness's main
        // thread. The environment and the flag belong to the whole process.
        // SAFETY: no arguments.
        let thread = unsafe { libc::gettid() };
        let environ = format!("/proc/{}/task/{thread}/environ", std::process::id());
        let read = || {
            contained(std::process::Command::new("cat"))
                .arg(&environ)
                .output()
                .unwrap()
        };
        let before = read();
        assert!(
            before.status.success(),
            "a child should read it before: {}",
            String::from_utf8_lossy(&before.stderr)
        );
        assert!(String::from_utf8_lossy(&before.stdout).contains("RAG_SR38_UNDUMPABLE_COPY"));

        forbid_inspection().unwrap();
        let after = read();
        assert!(!after.status.success(), "a child read the environment of an undumpable parent");
        assert!(after.stdout.is_empty());
        assert!(
            String::from_utf8_lossy(&after.stderr).contains("Permission denied"),
            "{}",
            String::from_utf8_lossy(&after.stderr)
        );
    }

    /// Take CAP_SYS_PTRACE out of this thread (effective and permitted) and
    /// out of the bounding set, so the root children it starts go without it
    /// too. Both sides have to lose it: the kernel also refuses a reader
    /// whose capabilities are not a superset of its target's.
    fn drop_ptrace_capability() {
        const CAP_SYS_PTRACE: u32 = 19;
        const VERSION_3: u32 = 0x2008_0522;
        #[repr(C)]
        struct Header {
            version: u32,
            pid: libc::c_int,
        }
        #[repr(C)]
        #[derive(Clone, Copy, Default)]
        struct Data {
            effective: u32,
            permitted: u32,
            inheritable: u32,
        }
        // SAFETY: plain integer arguments.
        let dropped =
            unsafe { libc::prctl(libc::PR_CAPBSET_DROP, CAP_SYS_PTRACE as libc::c_ulong, 0, 0, 0) };
        assert_eq!(dropped, 0, "{}", std::io::Error::last_os_error());
        let mut header = Header { version: VERSION_3, pid: 0 };
        let mut data = [Data::default(); 2];
        // SAFETY: a version-3 header and the two data words it describes.
        let got = unsafe { libc::syscall(libc::SYS_capget, &mut header, data.as_mut_ptr()) };
        assert_eq!(got, 0, "{}", std::io::Error::last_os_error());
        data[0].effective &= !(1 << CAP_SYS_PTRACE);
        data[0].permitted &= !(1 << CAP_SYS_PTRACE);
        // SAFETY: as above.
        let set = unsafe { libc::syscall(libc::SYS_capset, &mut header, data.as_ptr()) };
        assert_eq!(set, 0, "{}", std::io::Error::last_os_error());
        // Losing a capability makes a process undumpable on its own; the test
        // wants to see the flag do that, so start from dumpable again.
        // SAFETY: plain integer arguments.
        let dumpable = unsafe { libc::prctl(libc::PR_SET_DUMPABLE, 1, 0, 0, 0) };
        assert_eq!(dumpable, 0, "{}", std::io::Error::last_os_error());
    }
}
