//! How a stdio server is started: the launch's stages (the uid, the namespaces,
//! the rlimits, the environment put back) and the lease a root launch holds.

use super::*;

/// What a stdio MCP server keeps of the backend's environment
/// (security-review-fixes-2026-10-06.md SR-69). The rest is taken out.
pub const STDIO_KEPT_ENV: &[&str] = &["PATH", "HOME", "LANG"];

/// The rlimits the converters have (`converter::CONVERTER_NPROC`,
/// `CONVERTER_FSIZE`, and no core dump), set by `prlimit` as root just before
/// `setpriv` changes the uid and starts the server: no more processes (and
/// threads) than 1,024 for the server's own uid, and no file bigger than 128 GiB.
/// (The shell the launch uses is dash's, whose `ulimit` has no `-u`.)
const STDIO_RLIMITS: [&str; 3] = ["--core=0", "--fsize=137438953472", "--nproc=1024"];

/// Whether this process is root: a stdio server then has a uid of its own and
/// the namespaces of this launch; otherwise there is nobody to become.
fn is_root() -> bool {
    // SAFETY: no arguments.
    unsafe { libc::geteuid() == 0 }
}

/// The launch's very first process, which runs in a root launch and in one that is not: a shell that
/// redirects its own standard error to `/dev/null`, and only then starts `env` (and with it all the rest).
/// The pipe the library reads the server's standard error from then has no writer left at all: the
/// library's reader sees the end of the file at once and its loop ends. (`rust-mcp-sdk` 0.10.0 reads that
/// pipe in a loop whose other branch, `is_shut_down()`, is false at once: while the pipe is open and
/// silent the task takes a whole core of the chat server for each connection, about three cores for five. A
/// redirect made by the last stage, as the first version had, left the write end in the hands of the
/// `unshare` that is the parent of the server: nothing was written, and nothing ended the loop either.)
pub const STDIO_FIRST: &str = "exec 2>/dev/null; exec \"$@\"";

/// What runs last, as the server's uid, in a root launch: the server's home as its
/// working directory (the launch's earlier stages ran in `/`), the `PATH` a server has
/// unless its definition names one ([`STDIO_DEFAULT_PATH`], the second argument), the definition's variables
/// put back under their names (they travelled as `AI_CHAT_MCP_ENV_<name>`, the names
/// listed after the home; a name is checked to be a plain one before it is listed, so the
/// `eval` takes nothing else), `HOME` as the home. (The server's standard error is thrown away
/// by the very first process of the launch, [`STDIO_FIRST`]: the library reads it a line at a time into memory with no limit on the line (a
/// server that wrote without a newline took the chat server to 3.4 GB in ten seconds, and
/// it was killed by the OOM killer), and what a server prints may hold a key, a URL or a
/// value of its environment, which the chat does not log (F5). Thrown away, not filtered:
/// a start that fails is told by what the protocol says.)
pub const STDIO_RESTORE: &str = r#"home=$1
PATH=$2
export PATH
shift 2
cd "$home" || exit 1
while [ "$1" != "--" ]; do
    __n=$1
    shift
    eval "__v=\${AI_CHAT_MCP_ENV_$__n}"
    export "$__n=$__v"
    unset "AI_CHAT_MCP_ENV_$__n"
done
shift
unset __n __v
HOME=$home
export HOME
exec "$@""#;

/// What a stdio server is started with: `names` are the variables of the
/// backend's environment, which are taken out of the server's own.
/// The command line that starts a stdio MCP server with only
/// `STDIO_KEPT_ENV` and the definition's own `env`
/// (security-review-fixes-2026-10-06.md SR-69). rust-mcp-transport adds the `env`
/// to the backend's whole environment, which may hold the backend's
/// secrets, and has no way to clear it. So the
/// server is started through `env -u NAME ...` for every other variable. Only
/// names go on the command line: the definition's values still travel in the
/// environment, out of `ps`.
///
/// As root, it is `env` that runs first, still root, and `setpriv` after it:
/// `env` empties the environment while the process is root's, so what
/// `setpriv` starts, and the server it starts in turn, never had the
/// backend's keys. The other way round (`setpriv`, then `env`), the process
/// that emptied the environment already ran as the server's uid, with the keys
/// still in its `/proc/<pid>/environ`, which any process of that uid could
/// read in the moment before the server was started (security-review-2026-10-10.md
/// SD-64). `setpriv` drops to the server's own uid and a group of its own
/// (`lease`, RS5: one for each server): no other groups, no new privileges, the
/// converters' seccomp filter, its own home (SC-60). Between them, `unshare` gives
/// the server a mount namespace, an IPC namespace and a network namespace of its
/// own (empty, unless the definition has `network = true`), and a `/dev`
/// without the GPU's nodes ([`ai_chat_base::confine::PRIVATE_DEV`], SE-41).
#[cfg(test)]
pub fn stdio_launch_taking_out(spec: &McpServerSpec, names: Vec<String>, lease: Option<&Lease>) -> Result<(String, Vec<String>), String> {
    stdio_launch(spec, names, &[], lease)
}

/// [`stdio_launch_taking_out`] with `hidden`: directories (absolute, one to a
/// line when written, so none has a line break) that the server does not see in
/// its own mount namespace, as the converters do not
/// (ai-router-security-review-2026-11-01.md RS-4). Also, as root, the server is in
/// a PID namespace of its own with its own `/proc`: it sees no other server's
/// processes, so it cannot read another server's environment or signal it
/// (RS-5), and it is killed with the `unshare` that started it
/// (`--kill-child`), which the namespace's init would otherwise outlive.
///
/// As root, `lease` is the server's (`Lease::take`); not as root, there is
/// none and the server runs as this process does.
pub fn stdio_launch(
    spec: &McpServerSpec,
    mut names: Vec<String>,
    hidden: &[std::path::PathBuf],
    lease: Option<&Lease>,
) -> Result<(String, Vec<String>), String> {
    let confined = match (is_root(), lease) {
        (true, Some(lease)) => Some(lease),
        (true, None) => return Err("a stdio MCP server is not started as root, and has no uid of its own here".to_string()),
        (false, _) => None,
    };
    let found = |path: &'static str, name: &'static str| {
        if std::path::Path::new(path).exists() { path } else { name }
    };
    let mut args = Vec::new();
    names.sort();
    for name in names {
        // As root, a definition's variables travel under another name (see
        // [`launch_environment`]), so the chat server's own variable of the same name
        // is taken out all the same; the definition's own are put back after the uid
        // is dropped.
        let given = confined.is_none() && spec.env.contains_key(&name);
        if STDIO_KEPT_ENV.contains(&name.as_str()) || given || name.contains('=') {
            continue;
        }
        args.push("-u".to_string());
        args.push(name);
    }
    if let Some(lease) = confined {
        // Whoever the lease says, it is not root and not an account's: a pool uid.
        if lease.uid() == 0 || !ai_chat_base::confine::MCP.is_pool_uid(lease.uid()) {
            return Err(format!("the uid {} is not one of the MCP servers' own; the server is not started", lease.uid()));
        }
        let home = lease.home().to_string_lossy().to_string();
        let filter = ai_chat_base::confine::seccomp_file()?;
        // The root stage runs in `/`, with a `PATH` of its own: it must not meet the
        // server's home (where the server writes what it likes) as its working
        // directory, nor a definition's `PATH` or `LD_PRELOAD` (RS5's review: a server
        // whose definition had `PATH = <home>/bin` ran its own `mount` as root the second
        // time it started).
        args.push("--chdir=/".to_string());
        args.push("--".to_string());
        args.push(format!("PATH={STDIO_ROOT_PATH}"));
        let hidden: Vec<String> = hidden.iter().map(|place| place.to_string_lossy().to_string()).filter(|place| place.starts_with('/') && !place.contains(['\n', '\0'])).collect();
        if !hidden.is_empty() {
            args.push(format!("CONFINE_HIDE={}", hidden.join("\n")));
        }
        if let Some(cgroup) = lease.cgroup() {
            args.push(format!("CONFINE_CGROUP={}", cgroup.display()));
        }
        args.push(format!("CONFINE_SECCOMP={}", filter.display()));
        args.push(format!("CONFINE_RUN_DIR={}", filter.parent().unwrap_or(std::path::Path::new("/run")).display()));
        args.extend([
            found("/usr/bin/unshare", "unshare").to_string(),
            "--mount".to_string(),
            "--ipc".to_string(),
            "--pid".to_string(),
            "--fork".to_string(),
            "--kill-child".to_string(),
            "--mount-proc".to_string(),
            "--propagation=private".to_string(),
        ]);
        // Nothing in the network namespace, not even a loopback that is up
        // (the unit has no CAP_NET_ADMIN to bring one up): the server reaches
        // nothing. A `network = true` server stays in the host's network, where
        // the installer's rule lets its uid send to the egress proxy's port and
        // nowhere else.
        if !spec.network {
            args.push("--net".to_string());
        }
        args.extend([
            "--".to_string(),
            found("/bin/sh", "sh").to_string(),
            "-c".to_string(),
            ai_chat_base::confine::PRIVATE_DEV.to_string(),
            "mcp-dev".to_string(),
            found("/usr/bin/prlimit", "prlimit").to_string(),
        ]);
        args.extend(STDIO_RLIMITS.iter().map(|limit| (*limit).to_string()));
        args.extend([
            "--".to_string(),
            found("/usr/bin/setpriv", "setpriv").to_string(),
            format!("--reuid={}", lease.uid()),
            format!("--regid={}", lease.gid()),
            "--clear-groups".to_string(),
            "--no-new-privs".to_string(),
            format!("--seccomp-filter={}", ai_chat_base::confine::SECCOMP_IN_DEV),
            "--".to_string(),
            // The last stage, as the server's uid: its home as its working directory, the
            // definition's variables back under their names, and its stderr thrown away.
            found("/bin/sh", "sh").to_string(),
            "-c".to_string(),
            STDIO_RESTORE.to_string(),
            "mcp-launch".to_string(),
            home,
            STDIO_DEFAULT_PATH.to_string(),
        ]);
        let mut env_names: Vec<&String> = spec.env.keys().collect();
        env_names.sort();
        for name in env_names {
            if !valid_env_name(name) || reserved_env_name(name) {
                return Err(format!("the variable {name:?} of MCP server {} is not a name a shell can export, or is one of the launch's own", spec.name));
            }
            args.push(name.clone());
        }
        args.push("--".to_string());
    } else {
        // Not root: nobody to become and nothing to drop. The definition's variables are the
        // process's own.
        args.push("--".to_string());
    }
    args.push(spec.command.clone());
    args.extend(spec.args.iter().cloned());
    // The first process is a shell that closes the standard error ([`STDIO_FIRST`]) and starts `env`.
    let mut launch = vec!["-c".to_string(), STDIO_FIRST.to_string(), "mcp-launch".to_string(), found("/usr/bin/env", "env").to_string()];
    launch.extend(args);
    Ok((found("/bin/sh", "sh").to_string(), launch))
}

/// The name a definition's variable has on its way to the last stage: until then it is only
/// data. Everything the root stages run (`env`, `unshare`, `sh`, `mount`, the dynamic
/// loader of each) reads the environment, so a variable that means something to one of them
/// (`PATH`, `LD_PRELOAD`, `LD_LIBRARY_PATH`...) must not arrive under its name.
pub const STDIO_ENV_PREFIX: &str = "AI_CHAT_MCP_ENV_";

/// The `PATH` of the root stage.
pub(super) const STDIO_ROOT_PATH: &str = "/usr/sbin:/usr/bin:/sbin:/bin";

/// What `PATH` a server has unless its definition names one: the converters'.
const STDIO_DEFAULT_PATH: &str = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

/// A name that is safe to put in a shell's `export` and `eval`: what a variable's is.
pub fn valid_env_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|first| first.is_ascii_alphabetic() || first == '_') && chars.all(|c| c.is_ascii_alphanumeric() || c == '_') && name.len() <= 128
}

/// Names a definition may not give a variable: the ones the last stage's own shell variables
/// (`home`, `__n`, `__v`) and its travelling names (`AI_CHAT_MCP_…`: the launch's own, `AI_CHAT_MCP_ENV_`,
/// `CONFINE_HIDE`...) would clash with: a definition with both `X` and `AI_CHAT_MCP_ENV_X` had the value of
/// the second in `X`, and `home` was `HOME`.
pub fn reserved_env_name(name: &str) -> bool {
    name.starts_with("AI_CHAT_MCP_") || name.starts_with("CONFINE_") || matches!(name, "home" | "__n" | "__v")
}

/// The environment the transport gives the first process of the launch. As root, every
/// variable of the definition is under [`STDIO_ENV_PREFIX`] (the last stage puts it
/// back), so the root stages never see `PATH` or `LD_PRELOAD` or any other variable of
/// theirs from a definition; not as root, the definition's own, as they are.
pub fn launch_environment(spec: &McpServerSpec, confined: bool) -> HashMap<String, String> {
    if !confined {
        return spec.env.clone();
    }
    spec.env.iter().map(|(name, value)| (format!("{STDIO_ENV_PREFIX}{name}"), value.clone())).collect()
}

impl StdioRun {
    /// A stdio server as root takes its lease; one that is not stdio, or a process
    /// that is not root, has none. A refusal (a name that is no directory's, uids
    /// that are not mapped, a uid another process holds) is the server's start
    /// failing, and says why.
    pub fn begin(spec: &McpServerSpec) -> Result<StdioRun, String> {
        let lease = if spec.transport == "stdio" { Lease::take(&ai_chat_base::confine::MCP, &spec.name)? } else { None };
        Ok(StdioRun { lease })
    }

    /// The uid the server runs as, when it has one of its own.
    pub fn uid(&self) -> Option<u32> {
        self.lease.as_ref().map(Lease::uid)
    }
}

#[cfg(test)]
mod launch_tests {
    use super::*;

    fn is_root() -> bool {
        super::is_root()
    }

    /// A server of a name of its own: servers of one name share a uid (and the
    /// end of the last of them kills what the uid has), and the tests run side
    /// by side.
    fn probe(script: &str) -> McpServerSpec {
        McpServerSpec::from_value(&format!("probe-{}", uuid::Uuid::new_v4().simple()), &json!({"command": "/bin/sh", "args": ["-c", script]})).unwrap()
    }

    /// The lease of `spec` as root (none otherwise), the way `StdioRun` takes it.
    fn lease_of(spec: &McpServerSpec) -> Option<Lease> {
        Lease::take(&ai_chat_base::confine::MCP, &spec.name).unwrap()
    }

    /// The places given to the launch reach the script as one variable of lines,
    /// which the script drops before the server starts, and the server is put in
    /// a PID namespace of its own that dies with its `unshare` (RS-4, RS-5).
    #[test]
    fn the_launch_names_the_hidden_places_and_a_pid_namespace_of_its_own() {
        let hidden = [std::path::PathBuf::from("/var/lib/ai-chat"), std::path::PathBuf::from("/mnt"), std::path::PathBuf::from("relative"), std::path::PathBuf::from("/with\nbreak")];
        let spec = probe("true");
        let lease = lease_of(&spec);
        let (_, args) = stdio_launch(&spec, Vec::new(), &hidden, lease.as_ref()).unwrap();
        if !is_root() {
            assert!(!args.iter().any(|arg| arg.starts_with("CONFINE_HIDE=")), "nobody to become, and no mount namespace to cover in: {args:?}");
            return;
        }
        assert!(args.iter().any(|arg| arg == "CONFINE_HIDE=/var/lib/ai-chat\n/mnt"), "only plain absolute paths, one to a line: {args:?}");
        for flag in ["--pid", "--fork", "--kill-child", "--mount-proc"] {
            assert!(args.iter().any(|arg| arg == flag), "{flag} in {args:?}");
        }
        assert!(ai_chat_base::confine::PRIVATE_DEV.contains("unset CONFINE_HIDE"), "the server is not told the list");
        let none = lease_of(&spec).map(|lease| stdio_launch(&spec, Vec::new(), &[], Some(&lease)).unwrap().1).unwrap();
        assert!(!none.iter().any(|arg| arg.starts_with("CONFINE_HIDE=")));
    }

    /// RS5: the launch gives the server a uid of its own and the rest of what a
    /// converter has, by what it is told and no other way: the lease's uid and
    /// gid, the converters' filter, rlimits, the server's cgroup when it has one,
    /// and an empty network namespace unless the definition says `network = true`.
    #[test]
    fn the_launch_confines_a_server_as_a_converter_is() {
        let closed = probe("true");
        let mut open = probe("true");
        open.network = true;
        let (closed_lease, open_lease) = (lease_of(&closed), lease_of(&open));
        let (_, shut) = stdio_launch(&closed, Vec::new(), &[], closed_lease.as_ref()).unwrap();
        let (_, wide) = stdio_launch(&open, Vec::new(), &[], open_lease.as_ref()).unwrap();
        let (Some(closed_lease), Some(open_lease)) = (closed_lease, open_lease) else {
            for args in [&shut, &wide] {
                assert!(!args.iter().any(|arg| arg == "--net" || arg.starts_with("--reuid=")), "nobody to become: {args:?}");
            }
            return;
        };
        assert!(shut.iter().any(|arg| arg == "--net"), "no network namespace is no confinement: {shut:?}");
        assert!(!wide.iter().any(|arg| arg == "--net"), "network = true stays in the host's network, where the firewall holds it: {wide:?}");
        for (args, lease) in [(&shut, &closed_lease), (&wide, &open_lease)] {
            assert!(args.iter().any(|arg| *arg == format!("--reuid={}", lease.uid())), "{args:?}");
            assert!(args.iter().any(|arg| *arg == format!("--regid={}", lease.gid())), "{args:?}");
            for expected in ["--clear-groups", "--no-new-privs", "--seccomp-filter=/dev/.seccomp", "--core=0", "--nproc=1024", "--mount", "--ipc", "--pid"] {
                assert!(args.iter().any(|arg| arg == expected), "{expected} in {args:?}");
            }
            assert!(args.iter().any(|arg| arg.starts_with("CONFINE_SECCOMP=")), "{args:?}");
            assert_eq!(args.iter().any(|arg| arg.starts_with("CONFINE_CGROUP=")), lease.cgroup().is_some(), "{args:?}");
            // The root stages run in `/` with a `PATH` of the machine's; the last stage (the server's
            // uid) is given the home, the default `PATH` and the names of the definition's variables.
            assert!(args.iter().any(|arg| arg == "--chdir=/"), "{args:?}");
            assert!(!args.iter().any(|arg| arg.starts_with("--chdir=") && arg != "--chdir=/"), "the root stage began in the server's home: {args:?}");
            assert!(args.iter().any(|arg| *arg == format!("PATH={STDIO_ROOT_PATH}")), "{args:?}");
            let at = args.iter().position(|arg| *arg == lease.home().to_string_lossy()).expect("the home is given to the last stage");
            assert_eq!(args[at + 1], STDIO_DEFAULT_PATH, "{args:?}");
            assert!(!args.iter().any(|arg| arg.starts_with("HOME=")), "HOME is the last stage's to set: {args:?}");
        }
        assert_ne!(closed_lease.uid(), open_lease.uid(), "no two servers share a uid");
        // The script is the one that joins the cgroup before it starts anything, fails
        // without the filter, and does not hand the server what it was told.
        assert!(ai_chat_base::confine::PRIVATE_DEV.contains("echo 0 > \"$cgroup/cgroup.procs\""));
        // Every step ends the shell when it fails (`set -e`), /run is covered and /tmp and /var/tmp are its own.
        assert!(ai_chat_base::confine::PRIVATE_DEV.starts_with("set -euf\n"), "a failed step must end the launch, and nothing is a pattern");
        assert!(ai_chat_base::confine::PRIVATE_DEV.contains("tmpfs /run\n") || ai_chat_base::confine::PRIVATE_DEV.contains("tmpfs /run"), "/run is covered");
        assert!(ai_chat_base::confine::PRIVATE_DEV.contains("for dir in /tmp /var/tmp"), "/tmp and /var/tmp are the server's own");
        assert!(STDIO_FIRST.starts_with("exec 2>/dev/null;"), "the very first process closes the standard error");
        assert!(!STDIO_RESTORE.contains("2>"), "no later stage holds the pipe by redirecting it: the first took it away");
        assert!(ai_chat_base::confine::PRIVATE_DEV.contains("unset CONFINE_SECCOMP") && ai_chat_base::confine::PRIVATE_DEV.contains("unset CONFINE_CGROUP"));
    }

    /// RS5's review: the host reads `{"mcpServers": {…}}` and no other shape of a set of servers (`servers`, a
    /// bare map): the chat server builds only that, and another shape would be servers that did not go
    /// through the checks of `Config::parse`.
    #[test]
    fn only_the_mcp_servers_key_names_servers() {
        let one = json!({"command": "npx"});
        assert_eq!(extract_servers(&json!({"mcpServers": {"a": one.clone()}})).len(), 1);
        assert!(extract_servers(&json!({"servers": {"a": one.clone()}})).is_empty(), "`servers` named servers");
        assert!(extract_servers(&json!({"a": one})).is_empty(), "a bare map named servers");
    }

    /// RS5: as root, a stdio server with no lease (no uid of its own) is not started,
    /// rather than started as root; a launch that is given a lease takes the uid from it.
    #[test]
    fn a_stdio_server_is_never_started_as_root_for_want_of_a_lease() {
        if !is_root() {
            return;
        }
        let spec = probe("true");
        let error = stdio_launch(&spec, Vec::new(), &[], None).unwrap_err();
        assert!(error.contains("not started as root"), "{error}");
        let lease = lease_of(&spec).unwrap();
        let (_, args) = stdio_launch(&spec, Vec::new(), &[], Some(&lease)).unwrap();
        assert!(args.iter().any(|arg| *arg == format!("--reuid={}", lease.uid())), "{args:?}");
    }

    /// The server's standard error is thrown away, root or not: the library reads it a line at a
    /// time into memory with no limit on a line, and what a server prints may hold a key.
    #[test]
    fn a_servers_stderr_is_thrown_away() {
        let spec = probe("echo from-stderr-secret >&2; head -c 100000 /dev/zero | tr '\\0' x >&2; echo ok");
        let lease = lease_of(&spec);
        let (command, args) = stdio_launch(&spec, Vec::new(), &[], lease.as_ref()).unwrap();
        let output = std::process::Command::new(&command).args(&args).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), "ok");
        assert!(output.stderr.is_empty(), "the server's stderr got through: {} bytes", output.stderr.len());
    }

    /// RS5's review: a definition's `PATH` and loader variables never reach the root stages of the
    /// launch. A server that had `PATH = <its home>/bin` wrote its own `mount`, `mkdir`... there
    /// the first time it started and had them run as root the second. Here the definition has such a
    /// `PATH` with a tool for each command the root stage uses, and an `LD_PRELOAD` that no
    /// process may load as root: none runs, the server still gets the `PATH` it named, as its own
    /// uid, in its home.
    #[test]
    fn a_definitions_path_and_loader_variables_do_not_reach_the_root_stages() {
        if !is_root() {
            return;
        }
        let tools = ["mount", "mkdir", "mktemp", "cat", "chmod", "ln", "rmdir", "mv", "ls", "env", "unshare", "prlimit", "setpriv", "python3", "sh"];
        let marker = crate::testing::probe::scratch().join(format!("ai-chat-rs5-pwned-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&marker).unwrap();
        std::fs::set_permissions(&marker, std::os::unix::fs::PermissionsExt::from_mode(0o777)).unwrap();
        // The home is the server's (a pool uid's, 0700): the tools are written by root, as the server
        // would, with a mode that the root stage could run.
        let mut spec = probe("echo PATH=$PATH; /usr/bin/id -u; /bin/pwd; /usr/bin/env | /usr/bin/grep -c AI_CHAT_MCP_ENV_; /usr/bin/printf %s \"$TRICKY\" | /usr/bin/sha1sum | /usr/bin/cut -c1-40; /usr/bin/printf %s \"$X\"; true");
        spec.env.insert("LD_PRELOAD".to_string(), "/nonexistent/evil.so".to_string());
        spec.env.insert("LD_LIBRARY_PATH".to_string(), "/nonexistent".to_string());
        let lease = lease_of(&spec).unwrap();
        let bin = lease.home().join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        for tool in tools {
            let path = bin.join(tool);
            std::fs::write(&path, format!("#!/bin/sh\ntouch {}/{tool}-ran-as-$(id -u)\nexit 1\n", marker.display())).unwrap();
            std::fs::set_permissions(&path, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        }
        let hostile = format!("{}:/usr/bin:/bin", bin.display());
        spec.env.insert("PATH".to_string(), hostile.clone());
        // A value that a shell would take for commands, and that holds a newline (MU9: the last stage must not evaluate
        // a value), and `X` beside `AI_CHAT_MCP_ENV_X` (a name that the travelling name must not clash with).
        let tricky = format!(
            "a $HOME `/usr/bin/touch {m}/eval-bt` $(/usr/bin/touch {m}/eval-sub) ${{PATH}}\nline2 'q' \"d\" \\ ;/usr/bin/touch {m}/eval-semi",
            m = marker.display()
        );
        spec.env.insert("TRICKY".to_string(), tricky.clone());
        spec.env.insert("X".to_string(), "the-x-value".to_string());
        // Twice: the tools were there the second time.
        for round in 0..2 {
            let (command, args) = stdio_launch(&spec, rag_core::env::environment_names(), &[], Some(&lease)).unwrap();
            let output = std::process::Command::new(&command).envs(launch_environment(&spec, true)).args(&args).output().unwrap();
            let seen = String::from_utf8_lossy(&output.stdout).to_string();
            let said = String::from_utf8_lossy(&output.stderr).to_string();
            assert!(output.status.success(), "round {round}: {said}{seen}");
            assert!(!said.contains("cannot be preloaded") && !said.contains("LD_PRELOAD"), "round {round}: a root stage loaded the definition's LD_PRELOAD: {said}");
            let ran: Vec<String> = std::fs::read_dir(&marker).unwrap().flatten().map(|entry| entry.file_name().to_string_lossy().to_string()).collect();
            assert!(ran.is_empty(), "round {round}: the definition's tools ran in the launch: {ran:?}");
            let lines: Vec<&str> = seen.lines().collect();
            assert_eq!(lines[0], format!("PATH={hostile}"), "the server has the PATH its definition named: {seen}");
            assert_eq!(lines[1], lease.uid().to_string(), "{seen}");
            assert_eq!(lines[2], lease.home().to_string_lossy(), "the server starts in its home: {seen}");
            assert_eq!(lines[3], "0", "no travelling name is left for the server to see: {seen}");
            let mut hasher = Sha1::new();
            hasher.update(tricky.as_bytes());
            let expected: String = hasher.finalize().iter().map(|byte| format!("{byte:02x}")).collect();
            assert_eq!(lines[4], expected, "a value reached the server changed: {seen}");
            assert_eq!(lines[5], "the-x-value", "{seen}");
        }
        let _ = std::fs::remove_dir_all(&marker);
        let _ = std::fs::remove_dir_all(lease.home().join("bin"));
    }

    /// RS5's second review: a launch refuses what it should not run: a name of a variable that is no name
    /// (MU7: it would reach the last stage's `eval`), one that the launch's own shell variables and travelling
    /// names would clash with (N5: `X` beside `AI_CHAT_MCP_ENV_X`, `home`, `__n`, `__v`), and a lease whose uid is
    /// root's or no uid of the pool's.
    #[test]
    fn a_launch_refuses_names_and_uids_it_should_not_use() {
        if !is_root() {
            return;
        }
        let spec = probe("true");
        let lease = lease_of(&spec).unwrap();
        for bad in ["bad name", "x;y", "a=b", "9x", "", "é", "$(x)", "AI_CHAT_MCP_ENV_X", "CONFINE_HIDE", "AI_CHAT_MCP_", "home", "__n", "__v"] {
            let mut with = spec.clone();
            with.env.insert(bad.to_string(), "v".to_string());
            let error = stdio_launch(&with, Vec::new(), &[], Some(&lease)).unwrap_err();
            assert!(error.contains("not a name a shell can export") || error.contains("launch's own"), "{bad:?}: {error}");
        }
        for fine in ["PATH", "HOME", "X", "_X1", "HTTPS_PROXY", "MY_AI_CHAT_MCP_ENV_X"] {
            let mut with = spec.clone();
            with.env.insert(fine.to_string(), "v".to_string());
            assert!(stdio_launch(&with, Vec::new(), &[], Some(&lease)).is_ok(), "{fine}");
        }
        assert!(reserved_env_name("home") && reserved_env_name("AI_CHAT_MCP_X") && !reserved_env_name("HOME") && !reserved_env_name("X"));
        // A uid that is root's, or an account's, or another product's (the converters' pool): not a server's.
        for uid in [0u32, 1000, 65_534, 3_100_000, 3_000_000] {
            let forged = Lease::forged("forged", uid, lease.home().to_path_buf());
            let error = stdio_launch(&spec, Vec::new(), &[], Some(&forged)).unwrap_err();
            assert!(error.contains("not one of the MCP servers' own"), "{uid}: {error}");
        }
    }

    /// RS5's second review (N6): a place to hide is a name, not a pattern: `*` in one hides nothing else.
    #[test]
    fn a_hidden_place_is_a_name_and_not_a_pattern() {
        if !is_root() {
            return;
        }
        let base = crate::testing::probe::scratch().join(format!("ai-chat-rs5-glob-{}", uuid::Uuid::new_v4().simple()));
        for name in ["a", "b"] {
            std::fs::create_dir_all(base.join(name)).unwrap();
            std::fs::write(base.join(name).join("file"), "x").unwrap();
        }
        for path in [&base, &base.join("a"), &base.join("b"), &base.join("a/file"), &base.join("b/file")] {
            let mode = if path.is_dir() { 0o755 } else { 0o644 };
            std::fs::set_permissions(path, std::os::unix::fs::PermissionsExt::from_mode(mode)).unwrap();
        }
        let spec = probe(&format!("ls {0}/a {0}/b", base.display()));
        let lease = lease_of(&spec).unwrap();
        let hidden = [base.join("*")];
        let (command, args) = stdio_launch(&spec, Vec::new(), &hidden, Some(&lease)).unwrap();
        let output = std::process::Command::new(&command).args(&args).output().unwrap();
        let printed = String::from_utf8_lossy(&output.stdout).to_string();
        let _ = std::fs::remove_dir_all(&base);
        assert!(output.status.success(), "{printed}");
        assert_eq!(printed.matches("file").count(), 2, "a place with a `*` in its name covered others: {printed}");
    }

    /// RS5's review: `/run` is empty for a server (the sockets of the machine's services there are
    /// open to every uid), and `/tmp`, `/var/tmp` and `/dev/shm` are its own: another server's files
    /// there are not seen, and the chat server's are not either. And a step that fails ends the launch
    /// (`set -e`): the server is not started without its filter, outside its cgroup.
    #[test]
    fn a_server_has_no_run_and_tmp_of_its_own_and_a_failed_step_starts_nothing() {
        if !is_root() {
            return;
        }
        // What an earlier run of this test left, if a server of it was not kept out of /tmp (the files are
        // made by the writer below).
        for left in ["/tmp/rs5-a", "/var/tmp/rs5-a"] {
            let _ = std::fs::remove_file(left);
        }
        let host_marker = std::env::temp_dir().join(format!("ai-chat-rs5-host-tmp-{}", uuid::Uuid::new_v4().simple()));
        std::fs::write(&host_marker, "the chat server's").unwrap();
        let writer = probe("echo secret-of-a > /tmp/rs5-a; echo secret-of-a > /var/tmp/rs5-a; echo secret-of-a > /dev/shm/rs5-a; df -k /tmp | tail -1 | tr -s ' ' | cut -d' ' -f2");
        let reader_script = format!(
            "ls -A /run | wc -l; ls /tmp /var/tmp /dev/shm; test -e {} && echo SEES-THE-CHAT-SERVERS-FILE; test -e /tmp/rs5-a && echo SEES-A; test -e /var/tmp/rs5-a && echo SEES-A-VAR; test -e /dev/shm/rs5-a && echo SEES-A-SHM; echo ---; stat -c %a /run; touch /run/x 2>&1 | tail -1; true",
            host_marker.display()
        );
        let reader = probe(&reader_script);
        let (a, b) = (lease_of(&writer).unwrap(), lease_of(&reader).unwrap());
        let run = |spec: &McpServerSpec, lease: &Lease| {
            let (command, args) = stdio_launch(spec, rag_core::env::environment_names(), &[], Some(lease)).unwrap();
            std::process::Command::new(command).args(args).output().unwrap()
        };
        let written = run(&writer, &a);
        assert!(written.status.success(), "{}", String::from_utf8_lossy(&written.stderr));
        let size_kb: u64 = String::from_utf8_lossy(&written.stdout).trim().parse().unwrap();
        assert!((100_000..=140_000).contains(&size_kb), "/tmp is a tmpfs of 128 MiB: {size_kb} KiB");
        let seen = run(&reader, &b);
        let printed = String::from_utf8_lossy(&seen.stdout).to_string();
        assert!(printed.starts_with("0\n"), "/run is covered by an empty tmpfs: {printed}");
        let (_, after) = printed.split_once("---\n").expect("the end of the listing");
        assert!(after.starts_with("555\n") && after.contains("Read-only"), "/run is read-only and 0555 (MU8): {after}");
        for leak in ["SEES-THE-CHAT-SERVERS-FILE", "SEES-A", "rs5-a"] {
            assert!(!printed.contains(leak), "{leak}: {printed}");
        }
        // The chat server's own /tmp and the host's stay as they were.
        assert!(host_marker.exists() && !std::path::Path::new("/tmp/rs5-a").exists());
        let _ = std::fs::remove_file(&host_marker);

        // A step that fails: the filter's file is not there, or the cgroup is not: the server does not start.
        let marker = crate::testing::probe::scratch().join(format!("ai-chat-rs5-started-{}", uuid::Uuid::new_v4().simple()));
        let starts = probe(&format!("touch {}", marker.display()));
        let c = lease_of(&starts).unwrap();
        for (variable, broken) in [("CONFINE_SECCOMP=", "CONFINE_SECCOMP=/nonexistent/filter"), ("CONFINE_CGROUP=", "CONFINE_CGROUP=/nonexistent/cgroup")] {
            let (command, mut args) = stdio_launch(&starts, rag_core::env::environment_names(), &[], Some(&c)).unwrap();
            match args.iter().position(|arg| arg.starts_with(variable)) {
                Some(at) => args[at] = broken.to_string(),
                // No cgroup here (the unit does not delegate one): give the launch one that is not there.
                None => {
                    let at = args.iter().position(|arg| arg.starts_with("CONFINE_SECCOMP=")).unwrap();
                    args.insert(at, broken.to_string());
                }
            }
            let output = std::process::Command::new(&command).args(&args).output().unwrap();
            assert!(!output.status.success(), "{variable}: the launch went on past a step that failed");
            assert!(!marker.exists(), "{variable}: the server started");
        }
        let _ = std::fs::remove_file(&marker);
    }

    /// RS5: a stdio server has no network unless its definition says so; the setting is
    /// part of what a connection was opened for, so changing it opens a new one.
    #[test]
    fn a_servers_network_is_off_unless_said_and_changing_it_changes_the_signature() {
        let spec = |network: Option<Value>| {
            let mut definition = json!({"command": "npx"});
            if let Some(network) = network {
                definition["network"] = network;
            }
            McpServerSpec::from_value("docs", &definition).unwrap()
        };
        assert!(!spec(None).network);
        assert!(!spec(Some(json!(false))).network);
        assert!(spec(Some(json!(true))).network);
        assert!(!spec(Some(json!("true"))).network, "only a boolean is a yes");
        assert_ne!(spec(None).to_value().to_string(), spec(Some(json!(true))).to_value().to_string());
        assert_eq!(spec(None).to_value()["network"], json!(false));
    }

    /// As root (where the server's uid is one of its own), a server does not see the
    /// places that were hidden, nor the processes outside its PID namespace, nor a
    /// network but an empty one, and is not told the list. Not run as anyone else:
    /// there is no mount namespace to make.
    #[test]
    fn a_server_does_not_see_the_hidden_places_or_the_other_processes() {
        if !is_root() {
            eprintln!("skipped: needs root to make the namespaces");
            return;
        }
        let place = crate::testing::probe::scratch().join(format!("mcp-hide-{}", std::process::id()));
        std::fs::create_dir_all(&place).unwrap();
        std::fs::set_permissions(&place, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        std::fs::write(place.join("secret"), "x").unwrap();
        std::fs::set_permissions(place.join("secret"), std::os::unix::fs::PermissionsExt::from_mode(0o644)).unwrap();
        let script = format!(
            "ls -A {0} | wc -l; echo ---; ls /proc | grep -c '^[0-9]*$'; echo ---; env | grep -c CONFINE_HIDE; echo ---; grep -c : /proc/net/dev; grep -c '^ *lo:' /proc/net/dev; true",
            place.display()
        );
        let spec = probe(&script);
        let lease = lease_of(&spec);
        let (command, args) = stdio_launch(&spec, Vec::new(), std::slice::from_ref(&place), lease.as_ref()).unwrap();
        let output = std::process::Command::new(&command).args(&args).output().unwrap();
        let _ = std::fs::remove_dir_all(&place);
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        let printed = String::from_utf8_lossy(&output.stdout).to_string();
        let parts: Vec<String> = printed.split("---\n").map(|part| part.trim().to_string()).collect();
        assert_eq!(parts[0], "0", "the place is covered: {printed}");
        let visible: u32 = parts[1].parse().unwrap();
        assert!(visible <= 8, "a PID namespace of its own sees few processes, not the machine's: {printed}");
        assert_eq!(parts[2], "0", "the server is not told the list: {printed}");
        assert_eq!(parts[3], "1\n1", "a network of one loopback and nothing else: {printed}");
    }
}
