//! What the AI units see of the storage, kept up to date
//! (security-review-2026-10-10.md SD-54).
//!
//! The units that parse what users put in (rag-yomitoku, rag-face, rag-clip,
//! rag-whisper, rag-llama-embedding, rag-index-worker, Ollama, and the
//! converter broker's `rag-convert@`) run with the data directory out of
//! sight and, by a drop-in of each (`storage-hide.conf`), with the storage
//! that lies outside it: the fs backends' directories, the objects' pools and
//! databases, the Google caches, the settings DB. The setup writes the drop-ins
//! from `FS_BACKENDS`. Storage the admin adds from the settings screen is
//! not in that, so this runs the tool the setup installed
//! (`apply-storage-hide`, the setup's own functions) when the settings are
//! saved and when the backend starts: it writes the drop-ins again and
//! restarts the units whose file changed, because systemd reads a drop-in only
//! when it starts a unit.
//!
//! The converters the backend starts itself are covered in-process
//! (`converter_sandbox`, SD-15).

use crate::common::config::{BackendConfig, Config};
use parking_lot::Mutex;
use serde_json::json;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

/// Where the setup installs the tool (`install_storage_hide_tool`).
const TOOL: &str = "/usr/local/lib/rag-system/apply-storage-hide";

/// Restarting a GPU service takes a while; the tool waits for each.
const TOOL_LIMIT: Duration = Duration::from_secs(600);

/// What the tool is run with.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Request {
    /// `FS_BACKENDS`: only what the tool reads (the paths), never a key.
    backends: String,
    mount_point: String,
    config_db: Option<PathBuf>,
}

impl Request {
    fn for_config(config: &Config) -> Request {
        Request {
            backends: storage_json(config.backends.as_deref().unwrap_or_default()),
            mount_point: config.mount_point.trim().to_string(),
            config_db: crate::common::env::env_path("FS_SYSTEM_CONFIG_DB"),
        }
    }
}

/// The places of `backends` that the setup's `storage_paths_outside_data_dir`
/// reads from `FS_BACKENDS`, in the names it reads them by. Not the Google
/// client's secret or token, which the tool does not need and the
/// environment of a process is no place for.
fn storage_json(backends: &[BackendConfig]) -> String {
    let backends: Vec<_> = backends
        .iter()
        .map(|backend| {
            json!({
                "name": backend.name,
                "backend_type": backend.backend_type,
                "path": backend.path,
                "db_connection": backend.db_connection,
                "google_cache_dir": backend.google_cache_dir,
                "storage_pools": backend.storage_pools.iter().flatten().map(|pool| json!({"path": pool.path, "group": pool.group})).collect::<Vec<_>>(),
            })
        })
        .collect();
    serde_json::Value::Array(backends).to_string()
}

/// What is waiting to be applied, and whether a thread is applying.
#[derive(Default)]
struct Queue {
    waiting: Option<Request>,
    running: bool,
}

static QUEUE: Mutex<Queue> = Mutex::new(Queue { waiting: None, running: false });

/// Hide what `config` names from the AI units, from now on: called when the
/// backend has its configuration, and again whenever the admin saves it. It
/// runs on a thread of its own (restarting a service takes seconds), and a
/// request that arrives while another runs replaces the ones waiting: only
/// the latest settings matter.
pub fn hide_storage_from_ai_units(config: &Config) {
    let request = Request::for_config(config);
    {
        let mut queue = QUEUE.lock();
        queue.waiting = Some(request);
        if queue.running {
            return;
        }
        queue.running = true;
    }
    let spawned = std::thread::Builder::new().name("ai-unit-storage".into()).spawn(|| loop {
        let request = {
            let mut queue = QUEUE.lock();
            match queue.waiting.take() {
                Some(request) => request,
                None => {
                    queue.running = false;
                    return;
                }
            }
        };
        match apply(Path::new(TOOL), &request) {
            Ok(true) => {}
            Ok(false) => tracing::debug!("{TOOL} is not there; the AI units' view of the storage is the setup's"),
            Err(error) => tracing::warn!(%error, "the AI units' view of the storage could not be brought up to date; storage added from the settings screen shows in them until the setup is run again"),
        }
    });
    if spawned.is_err() {
        QUEUE.lock().running = false;
    }
}

/// Run `tool` for `request`. `Ok(false)`: there is no tool (a host that was
/// not set up with it, an AI node).
fn apply(tool: &Path, request: &Request) -> Result<bool, String> {
    if !tool.is_file() {
        return Ok(false);
    }
    let mut command = Command::new(tool);
    command.arg("--restart");
    // Empty, but for PATH and the like: the tool starts systemctl as root.
    crate::common::process::clear_environment(&mut command);
    command.env("FS_BACKENDS", &request.backends);
    command.env("FS_MOUNT_POINT", &request.mount_point);
    match &request.config_db {
        Some(path) => command.env("FS_SYSTEM_CONFIG_DB", path),
        None => command.env_remove("FS_SYSTEM_CONFIG_DB"),
    };
    command.stdin(std::process::Stdio::null());
    let output = crate::common::process::run_blocking(command, TOOL_LIMIT).map_err(|error| error.to_string())?;
    let said = String::from_utf8_lossy(&output.stderr);
    for line in said.lines().filter(|line| !line.trim().is_empty()) {
        tracing::warn!("{TOOL}: {line}");
    }
    if output.status.success() {
        Ok(true)
    } else {
        Err(format!("{TOOL} {}", output.status))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::config::StoragePool;
    use std::os::unix::fs::PermissionsExt;

    fn backend(json: serde_json::Value) -> BackendConfig {
        serde_json::from_value(json).unwrap()
    }

    /// The tool reads these names, and only the places, not a key.
    #[test]
    fn the_tool_is_given_the_places_of_the_storage_and_no_key() {
        let backends = [
            backend(json!({"name": "files", "backend_type": "fs", "path": "/srv/a"})),
            backend(json!({
                "name": "o", "backend_type": "object", "db_connection": "/srv/o/meta.db",
                "storage_pools": [{"path": "/srv/o/pool", "group": "g"}],
            })),
            backend(json!({
                "name": "drive", "backend_type": "gdrive", "google_cache_dir": "/srv/cache",
                "google_client_secret": "very-secret", "google_refresh_token": "refresh-token",
            })),
        ];
        let text = storage_json(&backends);
        assert!(!text.contains("very-secret") && !text.contains("refresh-token"), "{text}");
        let parsed: Vec<serde_json::Value> = serde_json::from_str(&text).unwrap();
        assert_eq!(parsed[0]["path"], "/srv/a");
        assert_eq!(parsed[1]["db_connection"], "/srv/o/meta.db");
        assert_eq!(parsed[1]["storage_pools"][0]["path"], "/srv/o/pool");
        assert_eq!(parsed[2]["google_cache_dir"], "/srv/cache");
        // `StoragePool` is the shape the tool's python reads a pool in.
        let _ = StoragePool { path: String::new(), group: String::new() };
    }

    fn request(backends: &str) -> Request {
        Request { backends: backends.to_string(), mount_point: "/mnt/rag".into(), config_db: Some("/srv/db".into()) }
    }

    /// The tool is run as the setup wrote it: `--restart`, the places in its
    /// environment, and nothing else of the backend's.
    #[test]
    fn the_tool_is_run_with_the_places_in_an_otherwise_empty_environment() {
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "ai-unit-storage").unwrap();
        let record = dir.path().join("record");
        let tool = dir.path().join("tool");
        std::fs::write(
            &tool,
            format!(
                "#!/bin/sh\n{{ echo \"args=$*\"; echo \"backends=$FS_BACKENDS\"; echo \"mount=$FS_MOUNT_POINT\"; echo \"db=$FS_SYSTEM_CONFIG_DB\"; echo \"token=${{FS_INTERNAL_API_TOKEN:-}}\"; }} >{}\necho 'WARNING: a place that cannot be hidden' >&2\n",
                record.display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o755)).unwrap();
        crate::common::env::set_for_test("FS_INTERNAL_API_TOKEN", Some("must-not-reach-the-tool"));

        assert_eq!(apply(&tool, &request("[]")), Ok(true));
        let said = std::fs::read_to_string(&record).unwrap();
        assert!(said.contains("args=--restart\n"), "{said}");
        assert!(said.contains("backends=[]\n") && said.contains("mount=/mnt/rag\n") && said.contains("db=/srv/db\n"), "{said}");
        assert!(said.contains("token=\n"), "the backend's token went along: {said}");

        // A tool that fails is an error, one that is not there is not.
        std::fs::write(&tool, "#!/bin/sh\nexit 3\n").unwrap();
        assert!(apply(&tool, &request("[]")).is_err());
        assert_eq!(apply(&dir.path().join("absent"), &request("[]")), Ok(false));
        crate::common::env::set_for_test("FS_INTERNAL_API_TOKEN", None);
    }

    /// The setup installs the tool where the backend looks for it, from the
    /// functions that write the drop-ins at setup, and the units no longer
    /// carry what lies outside the data directory in their own text.
    #[test]
    fn the_setup_installs_the_tool_the_backend_runs() {
        let script = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../async-setup.sh")).unwrap();
        assert!(script.contains(&format!("tool={TOOL}")), "the setup's path is not {TOOL}");
        let install = script.split("\ninstall_storage_hide_tool() {\n").nth(1).expect("install_storage_hide_tool");
        let install = &install[..install.find("\n}\n").unwrap()];
        for function in [
            "unit_may_hide",
            "unit_may_hide_parent",
            "storage_paths_outside_data_dir",
            "ai_unit_hide_lines",
            "ai_hiding_units",
            "apply_storage_hide",
            "apply_storage_hide_locked",
        ] {
            assert!(install.contains(function), "the tool lacks {function}");
        }
        // The drop-ins come from the same functions, before the units start.
        let write = script.split("\nwrite_systemd_services() {\n").nth(1).expect("write_systemd_services");
        let write = &write[..write.find("\n}\n").unwrap()];
        assert!(write.contains("install_storage_hide_tool\n  apply_storage_hide\n"), "{write}");
        assert!(write.find("apply_storage_hide\n").unwrap() < write.find("systemctl restart rag-convert.socket").unwrap());
        assert!(!write.contains("$hide") && !write.contains("${hide}") && !write.contains("ai_unit_hide_lines"));
        assert!(script.contains("  apply_storage_hide ollama\n"));
        let sandbox = script.split("\nai_unit_sandbox_lines() {").nth(1).expect("ai_unit_sandbox_lines");
        let sandbox = &sandbox[..sandbox.find("\n}\n").unwrap()];
        assert!(!sandbox.contains("InaccessiblePaths") && sandbox.contains("TemporaryFileSystem=%s:ro"), "{sandbox}");
        // Every unit that carried the hide lines has a drop-in.
        let units = script.split("\nai_hiding_units() {\n").nth(1).unwrap();
        let units = &units[..units.find("\n}\n").unwrap()];
        for unit in [
            "ollama", "rag-llama-embedding", "rag-index-worker", "rag-yomitoku", "rag-face", "rag-clip", "rag-whisper",
            "rag-convert@",
        ] {
            assert!(units.contains(unit), "{unit} does not hide the storage");
        }
    }

    /// The setup's own functions, run: `unit_may_hide_parent` and
    /// `ai_unit_hide_lines` (extracted from async-setup.sh as written) on a tree under
    /// the home directory. A directory in the table that holds nothing the units
    /// need is hidden whole, with what is put beside the storage later; a
    /// database, and storage whose directory may not be hidden, by name.
    #[test]
    fn a_directory_that_holds_storage_is_hidden_whole() {
        let Some(home) = std::env::var_os("HOME").map(PathBuf::from).filter(|home| {
            home.is_dir()
                && home.to_string_lossy().chars().all(|c| c.is_ascii_alphanumeric() || "._@+/-".contains(c))
                && home.components().count() > 1
                && !["/tmp", "/var", "/run", "/dev", "/opt", "/etc", "/usr"].iter().any(|place| home.starts_with(place))
        }) else {
            return;
        };
        if Command::new("python3").arg("-c").arg("pass").status().map(|s| !s.success()).unwrap_or(true) {
            return;
        }
        let script = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../async-setup.sh")).unwrap();
        let function = |name: &str| -> String {
            let from = script.find(&format!("\n{name}() {{")).unwrap_or_else(|| panic!("{name}")) + 1;
            let rest = &script[from..];
            rest[..rest.find("\n}\n").unwrap() + 3].to_string()
        };
        let tree = crate::common::scratch::ScratchPath::directory_in(&home, ".rag-ai-unit-storage-test").unwrap();
        let (held, other, data) = (tree.path().join("held"), tree.path().join("other"), tree.path().join("data"));
        for dir in [held.join("a"), held.join("b"), other.join("c"), data.clone()] {
            std::fs::create_dir_all(dir).unwrap();
        }
        let backends = json!([
            {"name": "a", "backend_type": "fs", "path": held.join("a")},
            {"name": "o", "backend_type": "object", "db_connection": other.join("meta.db"), "storage_pools": [{"path": other.join("c"), "group": "g"}]},
            {"name": "gone", "backend_type": "fs", "path": tree.path().join("not/yet/there")},
            {"name": "inside", "backend_type": "fs", "path": data.join("files")},
        ]);
        let program = format!(
            "set -u\nlog() {{ echo \"$*\" >&2; }}\n{}\n{}\n{}\n{}\nai_unit_hide_lines\n",
            function("unit_may_hide"),
            function("unit_may_hide_parent"),
            function("storage_paths_outside_data_dir"),
            function("ai_unit_hide_lines"),
        );
        let run = |places: &str| {
            let output = Command::new("bash")
                .arg("-c")
                .arg(&program)
                .env_clear()
                .env("PATH", std::env::var_os("PATH").unwrap_or_default())
                .env("RAG_CONTAINER_DATA_DIR", &data)
                .env("RAG_STATE_DIR", "/var/lib/rag-system")
                .env("RAG_AI_HOME", "/var/lib/rag-ai")
                .env("RAG_INDEX_HOME", "/var/lib/rag-index")
                .env("RAG_STORAGE_HIDE_PLACES", places)
                .env("FS_MOUNT_POINT", "/mnt/rag")
                .env("FS_BACKENDS", backends.to_string())
                .env("FS_SYSTEM_CONFIG_DB", data.join("system.db"))
                .output()
                .unwrap();
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
            String::from_utf8(output.stdout).unwrap().lines().map(str::to_string).collect::<Vec<_>>()
        };
        let lines = run(&tree.path().to_string_lossy());
        let has = |line: String| assert!(lines.contains(&line), "{line} is not in {lines:#?}");
        has("TemporaryFileSystem=/mnt:ro".to_string());
        has(format!("TemporaryFileSystem={}:ro", held.display()));
        has(format!("TemporaryFileSystem={}:ro", other.display()));
        // The directory that is not there yet is hidden by its name; the
        // pool's own line does not repeat what its parent's covers.
        has(format!("InaccessiblePaths=-{}", tree.path().join("not/yet/there").display()));
        assert!(!lines.iter().any(|line| line.contains("meta.db")), "a file under a hidden directory: {lines:#?}");
        assert!(!lines.iter().any(|line| line.contains(&data.to_string_lossy().to_string())), "{lines:#?}");

        // With no place in the table, nothing is hidden whole: by name.
        let lines = run("/nowhere");
        assert!(!lines.contains(&format!("TemporaryFileSystem={}:ro", held.display())), "{lines:#?}");
        assert!(lines.contains(&format!("InaccessiblePaths=-{}", held.join("a").display())), "{lines:#?}");
        assert!(lines.contains(&format!("InaccessiblePaths=-{}", other.join("meta.db").display())), "{lines:#?}");
    }
}
