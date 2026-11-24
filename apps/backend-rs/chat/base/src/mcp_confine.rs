//! What a stdio MCP server runs as, and where (RS5,
//! chat-product-split-rs5-2026-11-14.md).
//!
//! The chat server runs as root, and a stdio MCP server is a program an operator
//! named (often an `npx` or `uvx` package fetched on the way), which reads what a
//! model sent it and what the web answers it. One that was taken over had what
//! its uid had. They all ran as one user (one account), so the first one to fall
//! read the home, the environment (`/proc/<pid>/environ`) and the files of every
//! other, and killed or replaced them. So each server runs as a uid of its own:
//!
//! - **A uid for each server, for good.** The pool is [`MCP_UID_BASE`] and the
//!   [`MCP_UID_COUNT`] - 1 above it, apart from the converters' (3,100,000) and
//!   from AI-Router's and RAG-System's (3,000,000): no account has one, and root
//!   may become any. The uid is the owner of the server's home,
//!   `<MCP_HOME>/<name>` (0700), so it is the same each time the server starts and
//!   what the server keeps there stays its own; a server with no home yet takes
//!   the first uid that no home has. `MCP_HOME` is root's and 0711: a server
//!   reaches its own directory by name and cannot list the others'.
//! - **Claimed against the other processes of this machine** (`MCP_UID_CLAIMS`,
//!   a file for each uid held with `flock` while the server runs), as the
//!   converters' uids are: what ends a server is a kill of everything of its uid,
//!   and a second process (a test, a run by hand) that took the same uid would
//!   kill the first's server.
//! - **One lease for each name at a time**, shared by what runs the server
//!   together (a listing and a call may open it twice): the server's processes are
//!   killed when the last lease is dropped, and not before. That is the server's
//!   life: from the chat server starting it to its stopping it (idle, failed,
//!   replaced by a changed definition, or the chat server ending).
//! - **A cgroup for each server** (`<unit's cgroup>/mcp/<uid>`, made when the unit
//!   delegates its own: `converter::prepare_cgroup`), with a cap on its tasks and
//!   memory of its own; the server joins it before it starts. Ending the server
//!   writes `cgroup.kill`, which takes every task of it at once, the ones a fork
//!   bomb is still making too; the kill of the uid's processes (`kill -9 -1`
//!   as the uid) follows, for the machine with no cgroup to use.
//! - **What is left running by a chat server that was killed** is killed at the
//!   next start ([`sweep_orphans`]): the servers' processes outlive their parent
//!   only until their PID namespace's init (`unshare --kill-child`) goes, but a
//!   process that escaped it would wait for the next server of its uid.
//!
//! The rest of what a converter has, a stdio server has too, and the harness's
//! launch (`mcp.rs`) puts it together: an empty network namespace (unless the
//! definition says `network = true`: then the host's, held by the installer's
//! nft rule to the egress proxy's one port), mount, IPC and PID namespaces of its
//! own, a `/dev` of its own, an empty `/run` (every socket the machine's services
//! listen on there, the resolver's and the journal's among them, is out of sight)
//! and `/tmp` and `/var/tmp` of its own, `no_new_privs`, the converters' seccomp
//! filter ([`seccomp_file`]) and rlimits.
//!
//! Not root (tests, a run by hand): nobody to become, and no lease is made
//! ([`McpLease::take`] answers `None`). Root where the uids are not mapped (a
//! user namespace that maps less than the pool): nothing starts, rather than
//! the server as root.

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io;
use std::os::fd::AsRawFd;
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::Duration;

/// The uids the stdio MCP servers run as: `MCP_UID_BASE` and the `MCP_UID_COUNT - 1`
/// above it, one for each server (for as many servers as there are homes).
///
/// Apart from the converters' (3,100,000 and the 4,095 above it,
/// `converter::CONVERTER_UID_BASE`) and from the pool of AI-Router's and
/// RAG-System's converters (3,000,000 and the 4,095 above it; RAG-System's setup
/// keeps its LDAP uids from there, and its gids are only kept above its uids' start,
/// so a gid range that reaches this block is for the operator to avoid: docs/setup.md): a sweep kills
/// everything of a uid, and the claims of two pools are kept in places of
/// their own. The installer holds these uids to the loopback
/// (`meta skuid … drop`, after the one `accept` below) and lets them reach the egress
/// proxy's port alone.
pub const MCP_UID_BASE: u32 = 3_110_000;
pub const MCP_UID_COUNT: u32 = 1024;

/// The pool the tests use: apart from the machine's (a throwaway container where the
/// installer ran has servers of its own at [`MCP_UID_BASE`], and a test that took one
/// of their uids would read their homes and kill their processes). Only the
/// `test-support` builds have it.
#[cfg(any(test, feature = "test-support"))]
pub const TEST_UID_BASE: u32 = 3_120_000;

/// The pool this build takes uids from: the machine's, or the tests' own.
#[cfg(not(any(test, feature = "test-support")))]
fn pool() -> (u32, u32) {
    (MCP_UID_BASE, MCP_UID_COUNT)
}
#[cfg(any(test, feature = "test-support"))]
fn pool() -> (u32, u32) {
    (TEST_UID_BASE, MCP_UID_COUNT)
}

/// What one server's cgroup holds at most: tasks and memory. Smaller than the
/// `mcp` cgroup's, which is all the servers' together.
const SERVER_TASKS_MAX: &str = "1024";
const SERVER_MEMORY_MAX: &str = "2G";
/// And one core's worth of CPU time (`cpu.max`: quota and period, microseconds),
/// the `mcp` cgroup's two (`converter::MCP_CPU_MAX`).
const SERVER_CPU_MAX: &str = "100000 100000";

/// The longest name of a server that has a home: the name is the directory's.
const NAME_MAX: usize = 64;

/// The tests have places of their own, not the machine's: a throwaway container
/// where the installer ran has a server of its own at the real ones.
#[cfg(not(any(test, feature = "test-support")))]
fn homes_dir() -> PathBuf {
    PathBuf::from(crate::setup_constants::MCP_HOME)
}
#[cfg(any(test, feature = "test-support"))]
fn homes_dir() -> PathBuf {
    // Not under /tmp or /var/tmp: the launch gives a server tmpfs of its own there, and the server
    // starts in its home.
    // One directory for each process that runs tests (the uids are claimed against
    // the others, the homes are not shared), and the ones of processes that are gone
    // are removed the first time: a run leaves its homes until the next, not for good.
    static OWN: OnceLock<PathBuf> = OnceLock::new();
    OWN.get_or_init(|| {
        let top = Path::new("/var/lib/rag-system-mcp-test");
        for entry in std::fs::read_dir(top).into_iter().flatten().flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if let Some(pid) = name.strip_prefix("homes-").and_then(|pid| pid.parse::<u32>().ok()) {
                if !Path::new(&format!("/proc/{pid}")).exists() {
                    let _ = std::fs::remove_dir_all(entry.path());
                }
            }
        }
        top.join(format!("homes-{}", std::process::id()))
    })
    .clone()
}

#[cfg(not(any(test, feature = "test-support")))]
fn claims_dir() -> PathBuf {
    PathBuf::from(crate::setup_constants::MCP_UID_CLAIMS)
}
#[cfg(any(test, feature = "test-support"))]
fn claims_dir() -> PathBuf {
    PathBuf::from("/var/tmp/rag-system-mcp-test/claims")
}

#[cfg(not(any(test, feature = "test-support")))]
fn seccomp_path() -> PathBuf {
    Path::new(crate::setup_constants::MCP_UID_CLAIMS).with_file_name("mcp-seccomp.bpf")
}
#[cfg(any(test, feature = "test-support"))]
fn seccomp_path() -> PathBuf {
    PathBuf::from("/var/tmp/rag-system-mcp-test/seccomp.bpf")
}

/// Whether `name` may be a server's: it is a directory's name under `MCP_HOME`,
/// and a cgroup's and a shell's argument, so letters, digits, `_`, `-` and `.`
/// only, not starting with a dot.
pub fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= NAME_MAX
        && !name.starts_with('.')
        && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'))
}

/// Whether `uid` is one of the pool's.
pub fn is_pool_uid(uid: u32) -> bool {
    let (base, count) = pool();
    (base..base + count).contains(&uid)
}

fn is_root() -> bool {
    // SAFETY: no arguments.
    unsafe { libc::geteuid() == 0 }
}

/// Whether this process's user namespace maps every uid and gid of the pool (an
/// LXD container maps a range of its own).
fn pool_is_mapped() -> bool {
    static MAPPED: OnceLock<bool> = OnceLock::new();
    *MAPPED.get_or_init(|| {
        let covers = |file: &str| {
            std::fs::read_to_string(file).is_ok_and(|map| {
                map.lines().any(|line| {
                    let fields: Vec<u64> = line.split_whitespace().filter_map(|field| field.parse().ok()).collect();
                    fields.len() == 3
                        && fields[0] <= u64::from(pool().0)
                        && fields[0] + fields[2] >= u64::from(pool().0) + u64::from(pool().1)
                })
            })
        };
        let mapped = covers("/proc/self/uid_map") && covers("/proc/self/gid_map");
        if !mapped {
            tracing::error!(
                base = pool().0,
                count = pool().1,
                "the MCP servers' own uids are not mapped in this user namespace; stdio MCP servers do not start"
            );
        }
        mapped
    })
}

/// `uid` claimed against the other processes of this host, or `Ok(None)` where
/// another holds it; `Ok(Some(None))` when claims cannot be made here (the
/// directory cannot be made), and the registry of this process alone decides.
fn claim_uid(uid: u32) -> io::Result<Option<Option<File>>> {
    static DIRECTORY: OnceLock<bool> = OnceLock::new();
    let usable = *DIRECTORY.get_or_init(|| {
        let made = std::fs::DirBuilder::new().recursive(true).mode(0o700).create(claims_dir());
        if let Err(error) = &made {
            tracing::warn!(%error, "MCP uids are not claimed against other processes of this host");
        }
        made.is_ok()
    });
    if !usable {
        return Ok(Some(None));
    }
    let file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .mode(0o600)
        .open(claims_dir().join(uid.to_string()))?;
    // SAFETY: flock on a descriptor this function owns.
    if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
        return Ok(Some(Some(file)));
    }
    let error = io::Error::last_os_error();
    if error.kind() == io::ErrorKind::WouldBlock {
        Ok(None)
    } else {
        Err(error)
    }
}

/// What runs for a server while it has a lease.
struct Running {
    uid: u32,
    cgroup: Option<PathBuf>,
    /// Held until the server's processes are gone (it is let go by being dropped).
    #[allow(dead_code)]
    claim: Option<File>,
    leases: usize,
}

fn running() -> &'static Mutex<HashMap<String, Running>> {
    static RUNNING: OnceLock<Mutex<HashMap<String, Running>>> = OnceLock::new();
    RUNNING.get_or_init(|| Mutex::new(HashMap::new()))
}

fn locked() -> std::sync::MutexGuard<'static, HashMap<String, Running>> {
    running().lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// The names whose last lease went and whose processes are being ended now, and
/// the signal that one of them is done. A lease of such a name waits for its
/// end (it would find the uid still claimed); a lease of any other name does not
/// (github-issues-2-13-2026-11-24.md A15). Locked after `running()`, never before.
fn ending() -> &'static (Mutex<HashSet<String>>, Condvar) {
    static ENDING: OnceLock<(Mutex<HashSet<String>>, Condvar)> = OnceLock::new();
    ENDING.get_or_init(|| (Mutex::new(HashSet::new()), Condvar::new()))
}

/// `work`, on a thread the async runtime may block: the runtime's other tasks
/// move off a worker of a multi-threaded runtime while it runs. Elsewhere (no
/// runtime, a current-thread one) it just runs.
fn blocking<R>(work: impl FnOnce() -> R) -> R {
    match tokio::runtime::Handle::try_current() {
        Ok(handle) if handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread => tokio::task::block_in_place(work),
        _ => work(),
    }
}

/// The right to run one server as its uid: its uid and gid (the same number: a
/// group of its own), its home, and the cgroup it joins. The server's processes
/// are killed and its cgroup and claim let go when the last lease of the name is
/// dropped.
#[derive(Debug)]
pub struct McpLease {
    name: String,
    uid: u32,
    home: PathBuf,
    cgroup: Option<PathBuf>,
}

impl McpLease {
    /// A lease for the server `name`, or `Ok(None)` when this process is not
    /// root (nobody to become). Root where the server cannot have a uid of its
    /// own is an error, never the server as root.
    pub fn take(name: &str) -> Result<Option<McpLease>, String> {
        if !is_root() {
            return Ok(None);
        }
        if !valid_name(name) {
            return Err(format!(
                "the MCP server name {name:?} is not one a home can have (letters, digits, _ - and . up to {NAME_MAX}, not starting with a dot); stdio MCP servers are not run as root"
            ));
        }
        if !pool_is_mapped() {
            return Err("the MCP servers' own uids are not mapped here; stdio MCP servers are not run as root".to_string());
        }
        let homes = homes_dir();
        let mut running = locked();
        // A name whose server is still being ended: wait for that end, without
        // holding the other names' lock.
        loop {
            let (names, done) = ending();
            let names = names.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            if !names.contains(name) {
                break;
            }
            drop(running);
            blocking(|| {
                let _ended = done
                    .wait_while(names, |names| names.contains(name))
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
            });
            running = locked();
        }
        if let Some(found) = running.get_mut(name) {
            found.leases += 1;
            return Ok(Some(McpLease { name: name.to_string(), uid: found.uid, home: homes.join(name), cgroup: found.cgroup.clone() }));
        }
        ensure_homes_dir(&homes)?;
        let owners = owners_in(&homes)?;
        // A name that is there and has no uid of the pool is not a home of ours (an
        // operator's directory, a link): not a server's to be given.
        let owned = owners.values().any(|names| names.iter().any(|home| home == name));
        if !owned && std::fs::symlink_metadata(homes.join(name)).is_ok() {
            return Err(format!("{} exists and is no home of an MCP server (a directory of a uid of the pool); remove it or rename the server", homes.join(name).display()));
        }
        let (uid, claim) = match owners.iter().find(|(_, names)| names.iter().any(|home| home == name)).map(|(uid, _)| *uid) {
            Some(uid) => {
                if owners[&uid].len() > 1 {
                    return Err(format!("the homes {:?} of the MCP servers are all owned by uid {uid}; each server has a uid of its own", owners[&uid]));
                }
                let claim = match claim_uid(uid).map_err(|error| format!("claiming uid {uid}: {error}"))? {
                    Some(claim) => claim,
                    None => return Err(format!("another process of this machine is running the MCP server {name} (uid {uid})")),
                };
                (uid, claim)
            }
            None => {
                let taken: HashSet<u32> = owners.keys().copied().collect();
                let (uid, claim) = free_uid(&taken, claim_uid)?;
                make_home(&homes, name, uid)?;
                (uid, claim)
            }
        };
        let home = homes.join(name);
        mend_home(&home, uid)?;
        let cgroup = make_cgroup(uid);
        running.insert(name.to_string(), Running { uid, cgroup: cgroup.clone(), claim, leases: 1 });
        Ok(Some(McpLease { name: name.to_string(), uid, home, cgroup }))
    }

    pub fn uid(&self) -> u32 {
        self.uid
    }

    /// A lease that was not taken, for a test of what a launch does with a uid it should not run a server as.
    #[cfg(any(test, feature = "test-support"))]
    pub fn forged(name: &str, uid: u32, home: PathBuf) -> McpLease {
        McpLease { name: name.to_string(), uid, home, cgroup: None }
    }

    /// The group is the uid's own number.
    pub fn gid(&self) -> u32 {
        self.uid
    }

    /// `<MCP_HOME>/<name>`: the server's `HOME` and where it starts.
    pub fn home(&self) -> &Path {
        &self.home
    }

    /// The server's cgroup, when the unit delegated one to split.
    pub fn cgroup(&self) -> Option<&Path> {
        self.cgroup.as_deref()
    }
}

impl Drop for McpLease {
    fn drop(&mut self) {
        let mut running = locked();
        let Some(found) = running.get_mut(&self.name) else { return };
        found.leases = found.leases.saturating_sub(1);
        if found.leases > 0 {
            return;
        }
        let Some(ended) = running.remove(&self.name) else { return };
        // Marked as ending under the lock: a lease of the name taken meanwhile
        // waits for the end of this one, and does not find the uid claimed. The
        // end itself (a kill, a fork, a cgroup that takes a moment to empty) runs
        // without the lock, so the other names' leases do not wait for it, and
        // off the async runtime's worker. It is over when `drop` returns.
        let (names, done) = ending();
        names.lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(self.name.clone());
        drop(running);
        blocking(|| end_server(&ended));
        // The claim goes with `ended`, before the name is let go.
        drop(ended);
        names.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(&self.name);
        done.notify_all();
    }
}

/// Everything of the server's uid killed, its cgroup removed, its claim let go.
fn end_server(ended: &Running) {
    if let Some(cgroup) = &ended.cgroup {
        // The kernel's own: every task of the cgroup, together (Linux 5.14).
        let _ = std::fs::write(cgroup.join("cgroup.kill"), "1");
    }
    sweep_uid(ended.uid, ended.uid);
    if let Some(cgroup) = &ended.cgroup {
        // A cgroup goes only once its tasks have: they are on their way.
        for _ in 0..100 {
            match std::fs::remove_dir(cgroup) {
                Ok(()) => break,
                Err(error) if error.kind() == io::ErrorKind::NotFound => break,
                Err(_) => std::thread::sleep(Duration::from_millis(20)),
            }
        }
    }
}

/// Kill every process of `uid`: `kill -9 -1` as that user reaches them all, the
/// ones that left their process group too, and the ones in a PID namespace below
/// this one's.
pub fn sweep_uid(uid: u32, gid: u32) {
    // The converters' own way of running the kill (`kill -9 -1` as the uid,
    // in an emptied environment): the one place of the crate that starts a program.
    rag_core::converter::kill_everything_of_ids(uid, gid);
}

/// At the start of the chat server: whatever a server of an earlier run left, as a
/// pool uid that has a home, is killed (a process that got out of its PID
/// namespace would wait for the next server of its uid). A uid another process of
/// this machine holds is not touched. Returns how many uids had something running, and were swept.
pub fn sweep_orphans() -> usize {
    if !is_root() || !pool_is_mapped() {
        return 0;
    }
    // The places a launch that was killed in the middle left in the chat's own place of `/run`
    // (empty directories: the mounts went with its namespace).
    for entry in std::fs::read_dir(claims_dir().parent().unwrap_or(Path::new("/run/rag-system"))).into_iter().flatten().flatten() {
        if entry.file_name().to_string_lossy().starts_with("mcp-dev.") {
            let _ = std::fs::remove_dir(entry.path());
        }
    }
    let Ok(owners) = owners_in(&homes_dir()) else { return 0 };
    let held = locked().values().map(|running| running.uid).collect::<HashSet<_>>();
    let mut swept = 0;
    for uid in owners.keys().copied().filter(|uid| !held.contains(uid)) {
        if let Ok(Some(_claim)) = claim_uid(uid) {
            // Only a uid that has something running is swept (and counted): the others have nothing to kill.
            if has_processes(uid) {
                sweep_uid(uid, uid);
                swept += 1;
            }
        }
    }
    swept
}

/// Whether any process runs as `uid` (one of the pool's: root sees them all, in its own PID namespace and
/// the ones below).
fn has_processes(uid: u32) -> bool {
    std::fs::read_dir("/proc").into_iter().flatten().flatten().any(|entry| {
        entry.file_name().to_string_lossy().bytes().all(|byte| byte.is_ascii_digit()) && entry.metadata().is_ok_and(|meta| meta.uid() == uid)
    })
}

/// `MCP_HOME`, made root's and 0711 when it is not there; one that someone else
/// owns, or that others may write in, is refused (a home made in it would be
/// theirs to replace).
fn ensure_homes_dir(dir: &Path) -> Result<(), String> {
    match std::fs::symlink_metadata(dir) {
        Ok(meta) => {
            if !meta.is_dir() || meta.uid() != 0 || meta.mode() & 0o022 != 0 {
                return Err(format!("{} is not a directory of root's that only root writes in", dir.display()));
            }
            if meta.mode() & 0o777 != 0o711 {
                std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o711)).map_err(|error| format!("{}: {error}", dir.display()))?;
            }
            Ok(())
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            std::fs::DirBuilder::new()
                .recursive(true)
                .mode(0o711)
                .create(dir)
                .map_err(|error| format!("making {}: {error}", dir.display()))?;
            // The mode of a directory made is what the umask leaves of it.
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o711)).map_err(|error| format!("{}: {error}", dir.display()))
        }
        Err(error) => Err(format!("{}: {error}", dir.display())),
    }
}

/// Which directories of `dir` are owned by which uid of the pool.
fn owners_in(dir: &Path) -> Result<HashMap<u32, Vec<String>>, String> {
    let mut owners: HashMap<u32, Vec<String>> = HashMap::new();
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(owners),
        Err(error) => return Err(format!("{}: {error}", dir.display())),
    };
    for entry in entries.flatten() {
        let Ok(meta) = std::fs::symlink_metadata(entry.path()) else { continue };
        if meta.is_dir() && is_pool_uid(meta.uid()) {
            owners.entry(meta.uid()).or_default().push(entry.file_name().to_string_lossy().to_string());
        }
    }
    Ok(owners)
}

/// The first uid of the pool that no home has and that no other process holds,
/// with its claim.
fn free_uid(
    taken: &HashSet<u32>,
    mut claim: impl FnMut(u32) -> io::Result<Option<Option<File>>>,
) -> Result<(u32, Option<File>), String> {
    let (base, count) = pool();
    for uid in base..base + count {
        if taken.contains(&uid) {
            continue;
        }
        match claim(uid) {
            Ok(Some(claim)) => return Ok((uid, claim)),
            Ok(None) => continue,
            Err(error) => return Err(format!("claiming uid {uid}: {error}")),
        }
    }
    Err(format!("every uid of the MCP pool ({count}) has a home or is in use; remove the homes of servers that are gone"))
}

/// A home made for `name`, the uid's and 0700: root's until it is the uid's, so
/// no one else can enter it between the two.
fn make_home(homes: &Path, name: &str, uid: u32) -> Result<(), String> {
    let home = homes.join(name);
    std::fs::DirBuilder::new().mode(0o700).create(&home).map_err(|error| format!("making {}: {error}", home.display()))?;
    std::os::unix::fs::lchown(&home, Some(uid), Some(uid)).map_err(|error| format!("{}: {error}", home.display()))
}

/// A home that is there: its mode and owner as they should be (the server may
/// have changed its own mode), and not a link.
fn mend_home(home: &Path, uid: u32) -> Result<(), String> {
    let meta = std::fs::symlink_metadata(home).map_err(|error| format!("{}: {error}", home.display()))?;
    if !meta.is_dir() || meta.uid() != uid {
        return Err(format!("{} is not a directory of uid {uid}", home.display()));
    }
    std::os::unix::fs::lchown(home, Some(uid), Some(uid)).map_err(|error| format!("{}: {error}", home.display()))?;
    if meta.mode() & 0o7777 != 0o700 {
        std::fs::set_permissions(home, std::fs::Permissions::from_mode(0o700)).map_err(|error| format!("{}: {error}", home.display()))?;
    }
    Ok(())
}

/// The server's cgroup, made in the `mcp` one with caps of its own, or `None`
/// where the unit did not delegate its cgroup (the rlimits still apply).
fn make_cgroup(uid: u32) -> Option<PathBuf> {
    make_cgroup_in(rag_core::converter::mcp_cgroup()?, uid)
}

/// [`make_cgroup`] in `base`.
fn make_cgroup_in(base: &Path, uid: u32) -> Option<PathBuf> {
    let cgroup = base.join(uid.to_string());
    let made = (|| -> io::Result<()> {
        match std::fs::create_dir(&cgroup) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
        std::fs::write(cgroup.join("pids.max"), SERVER_TASKS_MAX)?;
        std::fs::write(cgroup.join("memory.max"), SERVER_MEMORY_MAX)
    })();
    // The CPU's cap is best-effort: a machine without the controller still has the
    // two above.
    let _ = std::fs::write(cgroup.join("cpu.max"), SERVER_CPU_MAX);
    match made {
        Ok(()) => Some(cgroup),
        Err(error) => {
            tracing::error!(%error, cgroup = %cgroup.display(), "an MCP server's cgroup could not be made; it runs without caps of its own");
            None
        }
    }
}

/// The seccomp program the converters install on themselves (`converter_sandbox`,
/// SD-61), as `setpriv --seccomp-filter` reads it: the `struct sock_filter`s one
/// after another, in the machine's byte order.
pub fn seccomp_bytes() -> Vec<u8> {
    let mut bytes = Vec::new();
    for step in rag_core::converter_sandbox::seccomp::filter() {
        bytes.extend_from_slice(&step.code.to_ne_bytes());
        bytes.push(step.jt);
        bytes.push(step.jf);
        bytes.extend_from_slice(&step.k.to_ne_bytes());
    }
    bytes
}

/// [`seccomp_bytes`] in a file of root's (0600), made the first time and put in
/// place whole: the launch copies it into the server's own `/dev` (where it is root's
/// and 0400), because the launch covers `/run` before `setpriv` runs, and `setpriv`
/// loads it there while it is still root (util-linux 2.41.3 opens the file, sets the
/// filter, and only then changes the uid: checked with strace).
pub fn seccomp_file() -> Result<PathBuf, String> {
    static WRITTEN: OnceLock<PathBuf> = OnceLock::new();
    if let Some(path) = WRITTEN.get() {
        if path.exists() {
            return Ok(path.clone());
        }
    }
    let path = seccomp_path();
    let write = || -> io::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
        }
        let part = path.with_extension(format!("part{}", std::process::id()));
        let _ = std::fs::remove_file(&part);
        let mut file = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&part)?;
        io::Write::write_all(&mut file, &seccomp_bytes())?;
        drop(file);
        std::fs::rename(&part, &path)
    };
    write().map_err(|error| format!("writing {}: {error}", path.display()))?;
    let _ = WRITTEN.set(path.clone());
    Ok(path)
}

/// The proxy variables of a stdio server that has `network = true`, which the
/// launch sets in its environment: every request an HTTP client of the
/// runtimes makes goes to the egress proxy, the one place the installer's rule
/// lets the servers' uids connect to. `NODE_USE_ENV_PROXY` is Node's own switch
/// (22.21 and up) for `fetch` and `https`, which do not read the others.
pub fn proxy_environment(proxy_url: &str) -> Vec<(String, String)> {
    let mut variables = Vec::new();
    for name in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"] {
        variables.push((name.to_string(), proxy_url.to_string()));
    }
    variables.push(("NODE_USE_ENV_PROXY".to_string(), "1".to_string()));
    variables
}

/// Why the MCP library's HTTP clients cannot be trusted to go through the egress
/// proxy, or `None` when they do. `rust_mcp_transport` makes a client of its own
/// (`reqwest::Client::new()`: the environment's proxy, redirects followed) for an
/// HTTP or SSE server, and takes none from the caller; the one door that
/// reaches it is the process's environment, which the unit sets
/// (`HTTP_PROXY`, `HTTPS_PROXY`). `get` reads a variable.
pub fn library_proxy_problem(get: impl Fn(&str) -> Option<String>) -> Option<String> {
    let expected = format!("http://127.0.0.1:{}", crate::setup_constants::MCP_EGRESS_PORT);
    // Each of the two kinds, and each spelling that is set (upper case and lower): the library's client reads one
    // of them, and which one is its own affair (and has differed between versions), so a spelling that names
    // anything but the egress proxy is a problem whatever the other says.
    for name in ["HTTP_PROXY", "HTTPS_PROXY"] {
        let lower = name.to_lowercase();
        let spellings = [get(name), get(&lower)];
        if spellings.iter().all(Option::is_none) {
            return Some(format!("{name} is not set: the chat server's HTTP and SSE MCP clients would reach any address and follow redirects to it"));
        }
        for (spelled, value) in [name, lower.as_str()].into_iter().zip(&spellings) {
            if value.as_deref().is_some_and(|value| value.trim().trim_end_matches('/') != expected) {
                return Some(format!("{spelled} is not {expected}: the chat server's HTTP and SSE MCP clients would reach any address and follow redirects to it"));
            }
        }
    }
    for name in ["NO_PROXY", "no_proxy"] {
        if get(name).is_some_and(|value| !value.trim().is_empty()) {
            return Some(format!("{name} is set: the MCP library's requests to the hosts it names would not go through the egress proxy"));
        }
    }
    // hyper-util's client (what reqwest reads the environment with) drops every proxy
    // variable when `REQUEST_METHOD` is set, as a CGI program's: the requests would go
    // out directly (RS5's review, checked on the machine).
    if get("REQUEST_METHOD").is_some() {
        return Some("REQUEST_METHOD is set: the MCP library's HTTP client ignores every proxy variable then (it takes the process for a CGI program)".to_string());
    }
    None
}

/// [`library_proxy_problem`] for this process's environment (`HTTP_PROXY` and the
/// rest, read here: the chat server reads no variable but the log's, and this is
/// the foundations').
pub fn library_proxy_problem_here() -> Option<String> {
    library_proxy_problem(crate::env::proxy_variable)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn root() -> bool {
        is_root()
    }

    /// The tests that take uids of the pool one at a time: `sweep_orphans` and the search for a
    /// free uid claim (for a moment) every uid with a home, and a test that meets another's
    /// claim finds "another process is running this server".
    fn alone() -> std::sync::MutexGuard<'static, ()> {
        static SERIAL: Mutex<()> = Mutex::new(());
        SERIAL.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn unique(prefix: &str) -> String {
        format!("{prefix}-{}", uuid::Uuid::new_v4().simple())
    }

    /// The pool is the chat's own, apart from the converters' and from AI-Router's
    /// and RAG-System's (a sweep kills everything of a uid, and the claims of two
    /// pools are in places of their own); and the pool the tests take uids from is
    /// apart from all of them and from the machine's: a test on a machine with servers
    /// must not read their homes or kill their processes.
    #[test]
    fn the_pool_is_not_the_converters_nor_ai_routers_and_the_tests_are_not_the_machines() {
        let ours = MCP_UID_BASE..MCP_UID_BASE + MCP_UID_COUNT;
        let tests = TEST_UID_BASE..TEST_UID_BASE + MCP_UID_COUNT;
        let converters = rag_core::converter::CONVERTER_UID_BASE..rag_core::converter::CONVERTER_UID_BASE + rag_core::converter::CONVERTER_UID_COUNT;
        const AI_ROUTERS_AND_RAG_SYSTEMS: std::ops::Range<u32> = 3_000_000..3_000_000 + 4096;
        for theirs in [converters.clone(), AI_ROUTERS_AND_RAG_SYSTEMS] {
            for mine in [&ours, &tests] {
                assert!(mine.end <= theirs.start || theirs.end <= mine.start, "{mine:?} meets {theirs:?}");
            }
        }
        assert!(ours.end <= tests.start || tests.end <= ours.start, "the tests' pool {tests:?} meets the machine's {ours:?}");
        // What this build takes uids from is the tests'.
        assert_eq!(pool(), (TEST_UID_BASE, MCP_UID_COUNT));
        assert!(is_pool_uid(TEST_UID_BASE) && is_pool_uid(TEST_UID_BASE + MCP_UID_COUNT - 1));
        assert!(!is_pool_uid(TEST_UID_BASE - 1) && !is_pool_uid(TEST_UID_BASE + MCP_UID_COUNT));
        assert!(!is_pool_uid(MCP_UID_BASE) && !is_pool_uid(converters.start), "a uid of the machine's servers is a test's to take");
        // Above the LDAP range of RAG-System (its uids stop at 3,000,000) and the
        // converters' own: one block of the chat's, 3,1xx,xxx.
        const { assert!(MCP_UID_BASE >= 3_100_000 + 4096) };
    }

    /// A name is a directory's, a cgroup's and a shell's argument: nothing that
    /// walks out of the homes' directory or needs quoting.
    #[test]
    fn a_server_name_is_a_plain_directory_name() {
        for good in ["docs", "my-server", "a_b.c", "x1", &"a".repeat(NAME_MAX)] {
            assert!(valid_name(good), "{good}");
        }
        for bad in ["", ".", "..", ".hidden", "a/b", "../x", "a b", "a;b", "a\nb", "é", "$(x)", &"a".repeat(NAME_MAX + 1)] {
            assert!(!valid_name(bad), "{bad:?}");
        }
    }

    /// The first uid that no home has and no other process holds; a uid another
    /// holds is skipped, not shared.
    #[test]
    fn a_uid_is_the_first_that_is_free_and_not_held_by_another() {
        let taken: HashSet<u32> = [pool().0, pool().0 + 2].into_iter().collect();
        let (uid, _) = free_uid(&taken, |_| Ok(Some(None))).unwrap();
        assert_eq!(uid, pool().0 + 1);
        let (uid, _) = free_uid(&taken, |uid| Ok(if uid == pool().0 + 1 { None } else { Some(None) })).unwrap();
        assert_eq!(uid, pool().0 + 3, "one that another holds is skipped");
        let everything: HashSet<u32> = (pool().0..pool().0 + pool().1).collect();
        assert!(free_uid(&everything, |_| Ok(Some(None))).is_err(), "a full pool is an error, not a uid out of it");
        assert!(free_uid(&HashSet::new(), |_| Ok(None)).is_err());
    }

    /// The file `setpriv --seccomp-filter` reads is the converters' program, a
    /// `sock_filter` (8 bytes) for each step, and nothing else.
    #[test]
    fn the_filter_file_is_the_converters_program() {
        let bytes = seccomp_bytes();
        let program = rag_core::converter_sandbox::seccomp::filter();
        assert_eq!(bytes.len(), program.len() * 8);
        for (index, step) in program.iter().enumerate() {
            let chunk = &bytes[index * 8..index * 8 + 8];
            assert_eq!(u16::from_ne_bytes([chunk[0], chunk[1]]), step.code);
            assert_eq!((chunk[2], chunk[3]), (step.jt, step.jf));
            assert_eq!(u32::from_ne_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]), step.k);
        }
    }

    /// A server with `network = true` is sent through the proxy by every
    /// variable a runtime reads; the library's own clients are trusted only where
    /// the environment names the proxy and exempts nothing.
    #[test]
    fn the_proxy_variables_and_the_librarys_door() {
        let variables = proxy_environment("http://127.0.0.1:18411");
        for name in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"] {
            assert!(variables.iter().any(|(set, value)| set == name && value == "http://127.0.0.1:18411"), "{name}");
        }
        assert!(variables.iter().any(|(set, value)| set == "NODE_USE_ENV_PROXY" && value == "1"));
        let port = crate::setup_constants::MCP_EGRESS_PORT;
        let good = |name: &str| match name {
            "HTTP_PROXY" | "HTTPS_PROXY" => Some(format!("http://127.0.0.1:{port}")),
            _ => None,
        };
        assert_eq!(library_proxy_problem(good), None);
        let slash = |name: &str| good(name).map(|value| format!("{value}/"));
        assert_eq!(library_proxy_problem(slash), None, "a trailing slash is the same proxy");
        assert!(library_proxy_problem(|_| None).is_some(), "no proxy is no protection");
        let other = |name: &str| if name == "HTTPS_PROXY" { Some("http://127.0.0.1:9".to_string()) } else { good(name) };
        assert!(library_proxy_problem(other).is_some(), "another proxy is not ours");
        let exempt = |name: &str| if name == "NO_PROXY" { Some("169.254.169.254".to_string()) } else { good(name) };
        assert!(library_proxy_problem(exempt).is_some(), "NO_PROXY sends a host round the proxy");
        let lower_exempt = |name: &str| if name == "no_proxy" { Some("169.254.169.254".to_string()) } else { good(name) };
        assert!(library_proxy_problem(lower_exempt).is_some(), "no_proxy (lowercase) sends a host round the proxy too");
        let cgi = |name: &str| if name == "REQUEST_METHOD" { Some("GET".to_string()) } else { good(name) };
        assert!(library_proxy_problem(cgi).is_some(), "REQUEST_METHOD makes the library's client drop every proxy variable");
        let lower = |name: &str| match name {
            "http_proxy" | "https_proxy" => Some(format!("http://127.0.0.1:{port}")),
            _ => None,
        };
        assert_eq!(library_proxy_problem(lower), None);
    }

    /// Not root: nobody to become, so no lease; a name that is no directory's is
    /// refused where it would matter (as root).
    #[test]
    fn without_root_there_is_no_lease() {
        if root() {
            rag_core::converter::skipped("root: see the tests that run as root");
            return;
        }
        assert!(McpLease::take("docs").unwrap().is_none());
        assert!(McpLease::take("../etc").unwrap().is_none());
    }

    /// As root, each server has a uid of its own from the pool, a home that is
    /// its alone (0700) under a directory that others cannot list (0711), and the
    /// same uid each time; two servers' uids differ, and a lease taken twice is
    /// one server's.
    #[test]
    fn each_server_has_a_uid_and_a_home_of_its_own() {
        if !root() || !pool_is_mapped() {
            rag_core::converter::skipped("needs root and the pool of uids mapped");
            return;
        }
        let _alone = alone();
        let (first, second) = (unique("rs5-a"), unique("rs5-b"));
        let a = McpLease::take(&first).unwrap().unwrap();
        let b = McpLease::take(&second).unwrap().unwrap();
        assert!(is_pool_uid(a.uid()) && is_pool_uid(b.uid()));
        assert_ne!(a.uid(), b.uid(), "servers share no uid");
        assert_eq!(a.gid(), a.uid());
        assert_eq!(a.home(), homes_dir().join(&first));
        let meta = std::fs::symlink_metadata(a.home()).unwrap();
        assert_eq!((meta.uid(), meta.gid(), meta.mode() & 0o7777), (a.uid(), a.uid(), 0o700), "the home is the server's alone");
        let parent = std::fs::metadata(homes_dir()).unwrap();
        assert_eq!((parent.uid(), parent.mode() & 0o7777), (0, 0o711), "the others' names cannot be listed");
        // The same name again is the same server: the same uid, one end for both.
        let again = McpLease::take(&first).unwrap().unwrap();
        assert_eq!(again.uid(), a.uid());
        let uid = a.uid();
        drop(a);
        assert!(locked().contains_key(&first), "the server runs while a lease of it is held");
        drop(again);
        assert!(!locked().contains_key(&first), "the last lease ends it");
        // Started again, the server has the uid its home has, not a new one.
        let back = McpLease::take(&first).unwrap().unwrap();
        assert_eq!(back.uid(), uid, "the uid stays with the home");
        drop(back);
        drop(b);
        for name in [&first, &second] {
            let _ = std::fs::remove_dir_all(homes_dir().join(name));
        }
    }

    /// A home that someone made for another uid, or that is a link, is not taken
    /// as a server's: the server would be handed a place that is not its own.
    #[test]
    fn a_home_that_is_not_the_servers_is_refused() {
        if !root() || !pool_is_mapped() {
            rag_core::converter::skipped("needs root and the pool of uids mapped");
            return;
        }
        let _alone = alone();
        let name = unique("rs5-link");
        let home = homes_dir().join(&name);
        ensure_homes_dir(&homes_dir()).unwrap();
        std::os::unix::fs::symlink("/etc", &home).unwrap();
        // A link is no directory of the pool's uid: it has no owner there, so the
        // server is given a uid, and making its home finds the name taken.
        let result = McpLease::take(&name);
        assert!(result.is_err(), "{result:?}");
        let _ = std::fs::remove_file(&home);
        // Two homes with one uid are two servers sharing it: refused.
        let (one, two) = (unique("rs5-one"), unique("rs5-two"));
        make_home(&homes_dir(), &one, pool().0 + 900).unwrap();
        make_home(&homes_dir(), &two, pool().0 + 900).unwrap();
        for name in [&one, &two] {
            let error = McpLease::take(name).unwrap_err();
            assert!(error.contains("each server has a uid of its own"), "{error}");
        }
        for name in [&one, &two] {
            let _ = std::fs::remove_dir_all(homes_dir().join(name));
        }
    }

    /// A server that changed its own home's mode (it owns it) has it set back.
    #[test]
    fn a_home_the_server_opened_up_is_closed_again() {
        if !root() || !pool_is_mapped() {
            rag_core::converter::skipped("needs root and the pool of uids mapped");
            return;
        }
        let _alone = alone();
        let name = unique("rs5-mode");
        let lease = McpLease::take(&name).unwrap().unwrap();
        std::fs::set_permissions(lease.home(), std::fs::Permissions::from_mode(0o755)).unwrap();
        let home = lease.home().to_path_buf();
        drop(lease);
        let lease = McpLease::take(&name).unwrap().unwrap();
        assert_eq!(std::fs::metadata(&home).unwrap().mode() & 0o7777, 0o700);
        drop(lease);
        let _ = std::fs::remove_dir_all(home);
    }

    /// Ending the server kills everything of its uid, the process that left its
    /// session too, and nothing of another's; its claim is let go (another
    /// process can take the uid then).
    #[test]
    fn ending_a_server_kills_what_it_left_and_nothing_else() {
        if !root() || !pool_is_mapped() || !Path::new("/usr/bin/setpriv").exists() {
            rag_core::converter::skipped("needs root, the pool of uids mapped and setpriv");
            return;
        }
        let _alone = alone();
        let name = unique("rs5-end");
        let lease = McpLease::take(&name).unwrap().unwrap();
        let (uid, gid) = (lease.uid(), lease.gid());
        let pid_file = std::env::temp_dir().join(format!("ai-chat-rs5-{}", uuid::Uuid::new_v4()));
        let started = std::process::Command::new("/usr/bin/setpriv")
            .args([&format!("--reuid={uid}"), &format!("--regid={gid}"), "--clear-groups", "--"])
            .args(["/bin/sh", "-c", &format!("setsid sleep 60 > /dev/null 2>&1 < /dev/null & echo $! > {}", pid_file.display())])
            .status()
            .unwrap();
        assert!(started.success());
        std::thread::sleep(Duration::from_millis(300));
        let left: i32 = std::fs::read_to_string(&pid_file).unwrap().trim().parse().unwrap();
        let mut ours = std::process::Command::new("sleep").arg("60").spawn().unwrap();
        // SAFETY: signal 0 only asks whether the process exists.
        assert_eq!(unsafe { libc::kill(left, 0) }, 0, "left running");
        let home = lease.home().to_path_buf();
        drop(lease);
        std::thread::sleep(Duration::from_millis(300));
        // SAFETY: as above.
        assert_ne!(unsafe { libc::kill(left, 0) }, 0, "ending the server kills what it left");
        assert!(ours.try_wait().unwrap().is_none(), "another uid's process is not touched");
        let _ = ours.kill();
        let _ = ours.wait();
        let _ = std::fs::remove_file(&pid_file);
        // The claim is let go: this process can claim the uid again.
        let again = claim_uid(uid).unwrap();
        assert!(again.is_some(), "the uid is still claimed after the server ended");
        drop(again);
        let _ = std::fs::remove_dir_all(home);
    }

    /// A uid another process holds is not given to a second server of the same
    /// name, nor swept as an orphan.
    #[test]
    fn a_uid_another_process_holds_is_not_taken_or_swept() {
        if !root() || !pool_is_mapped() {
            rag_core::converter::skipped("needs root and the pool of uids mapped");
            return;
        }
        let _alone = alone();
        let name = unique("rs5-held");
        let lease = McpLease::take(&name).unwrap().unwrap();
        let uid = lease.uid();
        let home = lease.home().to_path_buf();
        let pid_file = std::env::temp_dir().join(format!("ai-chat-rs5-held-{}", uuid::Uuid::new_v4()));
        let started = std::process::Command::new("/usr/bin/setpriv")
            .args([&format!("--reuid={uid}"), &format!("--regid={uid}"), "--clear-groups", "--"])
            .args(["/bin/sh", "-c", &format!("setsid sleep 60 > /dev/null 2>&1 < /dev/null & echo $! > {}", pid_file.display())])
            .status()
            .unwrap();
        assert!(started.success());
        std::thread::sleep(Duration::from_millis(300));
        let running: i32 = std::fs::read_to_string(&pid_file).unwrap().trim().parse().unwrap();
        // The orphans' sweep leaves a held uid alone (here: held by this process's lease).
        sweep_orphans();
        // SAFETY: signal 0 only asks whether the process exists.
        assert_eq!(unsafe { libc::kill(running, 0) }, 0, "a server that runs is not swept as an orphan");
        // Another process is refused the uid while the server runs: a claim made
        // on another open file (as another process would) finds it held, and the
        // search for a free uid skips it.
        assert!(claim_uid(uid).unwrap().is_none(), "a uid the server holds was claimed again");
        let taken: HashSet<u32> = owners_in(&homes_dir()).unwrap().keys().copied().filter(|owner| *owner != uid).collect();
        let (other, _) = free_uid(&taken, claim_uid).unwrap();
        assert_ne!(other, uid, "a uid that is held was given to another server");
        // SAFETY: flock on a descriptor opened here.
        let held = std::fs::OpenOptions::new().write(true).open(claims_dir().join(uid.to_string())).unwrap();
        assert_ne!(unsafe { libc::flock(held.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) }, 0, "the claim is held while the server runs");
        drop(held);
        drop(lease);
        std::thread::sleep(Duration::from_millis(300));
        // SAFETY: as above.
        assert_ne!(unsafe { libc::kill(running, 0) }, 0);
        // What a chat server that was killed left is swept at the next start.
        let started = std::process::Command::new("/usr/bin/setpriv")
            .args([&format!("--reuid={uid}"), &format!("--regid={uid}"), "--clear-groups", "--"])
            .args(["/bin/sh", "-c", &format!("setsid sleep 60 > /dev/null 2>&1 < /dev/null & echo $! > {}", pid_file.display())])
            .status()
            .unwrap();
        assert!(started.success());
        std::thread::sleep(Duration::from_millis(300));
        let orphan: i32 = std::fs::read_to_string(&pid_file).unwrap().trim().parse().unwrap();
        assert!(sweep_orphans() >= 1);
        std::thread::sleep(Duration::from_millis(300));
        // SAFETY: as above.
        assert_ne!(unsafe { libc::kill(orphan, 0) }, 0, "an orphan of a server that is gone is killed at the start");
        let _ = std::fs::remove_file(&pid_file);
        let _ = std::fs::remove_dir_all(home);
    }

    /// MU5: the library's check looks at each spelling of a proxy variable that is set (`HTTPS_PROXY` and
    /// `https_proxy`): one that is anything but the egress proxy is a problem, whichever the library's client reads.
    #[test]
    fn a_proxy_variable_in_either_spelling_that_is_not_ours_is_a_problem() {
        let port = crate::setup_constants::MCP_EGRESS_PORT;
        let ours = format!("http://127.0.0.1:{port}");
        let with = |upper: Option<&str>, lower: Option<&str>| {
            let (upper, lower) = (upper.map(str::to_string), lower.map(str::to_string));
            library_proxy_problem(move |name| match name {
                "HTTPS_PROXY" => upper.clone(),
                "https_proxy" => lower.clone(),
                "HTTP_PROXY" => Some(format!("http://127.0.0.1:{port}")),
                _ => None,
            })
        };
        assert_eq!(with(Some(&ours), None), None);
        assert_eq!(with(None, Some(&ours)), None);
        assert_eq!(with(Some(&ours), Some(&ours)), None);
        assert!(with(Some(&ours), Some("http://127.0.0.1:9")).is_some(), "the lowercase one is not ours, the uppercase one is");
        assert!(with(Some("http://127.0.0.1:9"), Some(&ours)).is_some(), "the uppercase one is not ours, the lowercase one is");
        assert!(with(None, None).is_some());
    }

    /// MU6: a directory of the homes' directory that a uid outside the pool owns is no home of ours: it is
    /// not counted among the homes (its uid is nobody's server's), and a server of its name is refused.
    #[test]
    fn a_directory_of_a_uid_outside_the_pool_is_no_home() {
        if !root() || !pool_is_mapped() {
            rag_core::converter::skipped("needs root and the pool of uids mapped");
            return;
        }
        let _alone = alone();
        let name = unique("rs5-foreign-owner");
        ensure_homes_dir(&homes_dir()).unwrap();
        let outside = homes_dir().join(&name);
        std::fs::create_dir(&outside).unwrap();
        std::os::unix::fs::chown(&outside, Some(65_534), Some(65_534)).unwrap();
        let owners = owners_in(&homes_dir()).unwrap();
        assert!(!owners.values().any(|names| names.contains(&name)), "{owners:?}");
        assert!(!owners.contains_key(&65_534));
        let error = McpLease::take(&name).unwrap_err();
        assert!(error.contains("no home of an MCP server"), "{error}");
        let _ = std::fs::remove_dir_all(&outside);
    }

    /// X1: a uid that another process of the machine holds (its claim is held on another
    /// open file, as another process's would be) is not swept as an orphan: the sweep
    /// asks the claim, not only this process's own registry.
    #[test]
    fn an_orphan_sweep_leaves_a_uid_another_process_holds() {
        if !root() || !pool_is_mapped() || !Path::new("/usr/bin/setpriv").exists() {
            rag_core::converter::skipped("needs root, the pool of uids mapped and setpriv");
            return;
        }
        let _alone = alone();
        let name = unique("rs5-foreign");
        ensure_homes_dir(&homes_dir()).unwrap();
        let taken: HashSet<u32> = owners_in(&homes_dir()).unwrap().keys().copied().collect();
        let (uid, claim) = free_uid(&taken, claim_uid).unwrap();
        make_home(&homes_dir(), &name, uid).unwrap();
        let pid_file = std::env::temp_dir().join(format!("ai-chat-rs5-foreign-{}", uuid::Uuid::new_v4()));
        let started = std::process::Command::new("/usr/bin/setpriv")
            .args([&format!("--reuid={uid}"), &format!("--regid={uid}"), "--clear-groups", "--"])
            .args(["/bin/sh", "-c", &format!("setsid sleep 60 > /dev/null 2>&1 < /dev/null & echo $! > {}", pid_file.display())])
            .status()
            .unwrap();
        assert!(started.success());
        std::thread::sleep(Duration::from_millis(300));
        let running: i32 = std::fs::read_to_string(&pid_file).unwrap().trim().parse().unwrap();
        // Nothing is swept, nor counted, where nothing runs: the other homes (and this one, held) have no process.
        assert!(claim.is_some() || !claims_dir().exists());
        // Held by `claim` (another process's, as far as the sweep can tell): left alone.
        assert!(claim.is_some() || !claims_dir().exists(), "the claim is held here");
        sweep_orphans();
        std::thread::sleep(Duration::from_millis(300));
        // SAFETY: signal 0 only asks whether the process exists.
        assert_eq!(unsafe { libc::kill(running, 0) }, 0, "a uid another process holds was swept");
        // Let go, it is an orphan's.
        drop(claim);
        assert!(sweep_orphans() >= 1);
        std::thread::sleep(Duration::from_millis(300));
        // SAFETY: as above.
        assert_ne!(unsafe { libc::kill(running, 0) }, 0, "an orphan of a uid nobody holds was left");
        assert_eq!(sweep_orphans(), 0, "a uid with nothing running was swept, or counted");
        let _ = std::fs::remove_file(&pid_file);
        let _ = std::fs::remove_dir_all(homes_dir().join(&name));
    }

    /// X7: the directory of the homes is root's and not writable by others, or the launch
    /// refuses it (a home made in a directory someone else owns would be theirs to replace);
    /// a root's 0711 is the one it makes.
    #[test]
    fn the_directory_of_the_homes_must_be_roots_and_closed() {
        if !root() {
            rag_core::converter::skipped("needs root to own and to give away a directory");
            return;
        }
        let top = std::env::temp_dir().join(format!("ai-chat-rs5-homes-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&top).unwrap();
        let dir = top.join("homes");
        // Made by the call: root's, 0711.
        ensure_homes_dir(&dir).unwrap();
        let meta = std::fs::metadata(&dir).unwrap();
        assert_eq!((meta.uid(), meta.mode() & 0o7777), (0, 0o711));
        // Someone else's: refused, whatever its mode.
        std::os::unix::fs::chown(&dir, Some(pool().0 + 5), Some(pool().0 + 5)).unwrap();
        assert!(ensure_homes_dir(&dir).is_err(), "a directory of another uid's was taken for the homes'");
        std::os::unix::fs::chown(&dir, Some(0), Some(0)).unwrap();
        // Others, or the group, may write in it: refused (MU11: not only `others`).
        for mode in [0o777, 0o702, 0o770, 0o720] {
            std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(mode)).unwrap();
            assert!(ensure_homes_dir(&dir).is_err(), "a directory of mode {mode:o}, that others or the group write in, was taken");
        }
        // A link is not a directory.
        let link = top.join("link");
        std::os::unix::fs::symlink(&dir, &link).unwrap();
        assert!(ensure_homes_dir(&link).is_err());
        let _ = std::fs::remove_dir_all(&top);
    }

    /// The server's cgroup has the caps it is given (tasks, memory, CPU), and ending the
    /// server kills what runs in it with `cgroup.kill`, a process of another uid
    /// that the kill of the uid's would not reach (X2, X3). Made in a cgroup of the
    /// test's own, under the one this process is in; skipped where cgroups cannot be
    /// made there (no controllers delegated).
    #[test]
    fn a_servers_cgroup_has_its_caps_and_ending_it_kills_what_is_in_it() {
        if !root() {
            rag_core::converter::skipped("needs root to make a cgroup");
            return;
        }
        let _alone = alone();
        let own = std::fs::read_to_string("/proc/self/cgroup").unwrap();
        let relative = own.lines().find_map(|line| line.strip_prefix("0::")).unwrap().trim().to_string();
        let here = Path::new("/sys/fs/cgroup").join(relative.trim_start_matches('/'));
        // Beside this process's cgroup if it holds processes (a cgroup that has processes cannot give controllers
        // to its children: a unit that delegates with a subgroup for its payload has them in the parent), under it otherwise.
        let mut made = None;
        for parent in [here.clone(), here.parent().map(Path::to_path_buf).unwrap_or(here.clone())] {
            let base = parent.join(format!("rs5-test-{}", uuid::Uuid::new_v4().simple()));
            if std::fs::create_dir(&base).is_ok() && std::fs::write(base.join("cgroup.subtree_control"), "+pids +memory").is_ok() {
                // The CPU's, where it can be given: the server's cap on it is checked then.
                let _ = std::fs::write(base.join("cgroup.subtree_control"), "+cpu");
                made = Some(base);
                break;
            }
            let _ = std::fs::remove_dir(&base);
        }
        let Some(base) = made else {
            rag_core::converter::skipped("cgroups cannot be made here, or have no controllers for their children");
            return;
        };
        let cgroup = make_cgroup_in(&base, 4242).expect("the server's cgroup is made");
        let read = |file: &str| std::fs::read_to_string(cgroup.join(file)).unwrap().trim().to_string();
        assert_eq!(read("pids.max"), "1024", "the server's tasks are capped");
        assert_eq!(read("memory.max"), (2u64 << 30).to_string(), "the server's memory is capped");
        // CPU: one core's worth, where the controller is delegated (the file is there then).
        if cgroup.join("cpu.max").exists() {
            assert_eq!(read("cpu.max"), "100000 100000", "the server's CPU is capped");
        }
        // A process of root's in the cgroup (the kill of a uid would not reach it).
        let mut child = std::process::Command::new("/bin/sh").args(["-c", "sleep 60"]).spawn().unwrap();
        std::fs::write(cgroup.join("cgroup.procs"), child.id().to_string()).unwrap();
        let ended = Running { uid: 4242, cgroup: Some(cgroup.clone()), claim: None, leases: 0 };
        end_server(&ended);
        std::thread::sleep(Duration::from_millis(300));
        let status = child.try_wait().unwrap();
        let _ = child.kill();
        let _ = child.wait();
        assert!(status.is_some(), "ending the server left what was in its cgroup running");
        assert!(!cgroup.exists(), "the cgroup of a server that ended is removed");
        let _ = std::fs::remove_dir(&base);
    }
}
