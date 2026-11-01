mod ai_chat;
mod app;
mod api;
mod bootstrap;
mod common;
mod fsops;
mod search;
mod benchmarks;
mod services;
mod storage;
mod stores;
mod vfs;
mod workers;

/// What the binaries start, and nothing else: the backend (main.rs) and the
/// index worker. With every module private, rustc's dead_code sees the whole
/// crate, so a `pub` item nothing uses fails clippy instead of piling up
/// (architecture-review-lib-surface-2026-10-19.md). What rag-core holds, the
/// binaries take from rag-core.
pub mod entry {
    pub use crate::app::start;
    pub use crate::bootstrap::setup::start_setup_server;
    pub use crate::common::embedding_profile::warn_about_unprofiled_models;
    pub use crate::common::parse_run::main as rag_parse_main;
    pub use crate::storage::create_mount_point;
    pub use crate::stores::settings_store::SettingsStore;
    pub use crate::vfs::FuseDispatcher;
    pub use crate::workers::rag_index_worker;
}

/// The layers, lowest first. A module names the modules below it and not
/// those above, so a change in a handler cannot change what a worker or the
/// mount does, and the lower layers can be tested and linked without the
/// upper ones (architecture-review-2026-10-10.md AR-5).
#[cfg(test)]
mod layering {
    use crate::common::source_scan::{production_lines, rust_sources};

    const LAYERS: &[&str] =
        &["common", "stores", "storage", "fsops", "services", "search", "benchmarks", "workers", "ai_chat", "vfs", "api", "bootstrap", "app"];

    fn rank(module: &str) -> Option<usize> {
        LAYERS.iter().position(|layer| *layer == module)
    }

    #[test]
    fn a_layer_names_only_the_layers_below_it() {
        let path = regex::Regex::new(r"\bcrate::([a-z_]+)").unwrap();
        let mut found = Vec::new();
        for (rel, file) in rust_sources() {
            let Some(own) = rel.strip_prefix("src/").and_then(|rest| rest.split(['/', '.']).next()) else {
                continue;
            };
            let Some(own_rank) = rank(own) else {
                continue;
            };
            let text = std::fs::read_to_string(&file).unwrap();
            for (n, line) in production_lines(&text) {
                let code = line.split("//").next().unwrap_or_default();
                for hit in path.captures_iter(code) {
                    if rank(&hit[1]).is_some_and(|target| target > own_rank) {
                        found.push(format!("{rel}:{}: {} names {}", n + 1, own, line.trim()));
                    }
                }
            }
        }
        assert!(found.is_empty(), "a layer names one above it:\n{}", found.join("\n"));
    }

    /// Every module of the crate has its place in [`LAYERS`]: a new one is
    /// placed on purpose, not left outside the check.
    #[test]
    fn every_module_is_in_a_layer() {
        let lib = include_str!("lib.rs");
        let modules: Vec<&str> = lib
            .lines()
            .filter_map(|line| line.strip_prefix("mod ")?.strip_suffix(';'))
            .collect();
        assert!(modules.len() >= LAYERS.len(), "{modules:?}");
        for module in modules {
            assert!(rank(module).is_some(), "the module {module} has no layer");
        }
    }
}

/// What the chat's loop may reach. The loop (the turn's steps, the prompt, the
/// approval, the tools it runs itself) is given the earlier turns and a few
/// handles (`ChatContext`: the settings, the HTTP clients, the models' state,
/// the cards and the conversation's files through `ports`), and gives back what
/// happened; it moves to a crate of its own that cannot name the server's
/// stores, the tree or the pools (ai-router-2026-11-01.md B4, B5). Until it
/// does, this reads its sources for the server's handles and for the driver's
/// own functions (`turn_driver`, `persistence`): a loop file that names one has
/// taken the conversation's store or the tree back into the loop.
#[cfg(test)]
mod loop_boundary {
    use crate::common::source_scan::{production_lines, rust_sources};

    /// The loop's files, under `src/ai_chat/` (and the helpers it shares that
    /// need nothing of the server).
    const LOOP: &[&str] = &[
        "agent_step", "approval", "args", "ask_user", "config", "error_text", "events", "followup", "host_tools", "http_request", "image_copy",
        "loop_guard", "llm_calls", "loop_support", "mcp", "pending", "prompt", "result", "schema", "searxng", "simulation", "subagent",
        "todo_tool", "tool_index", "tool_set", "tool_spec", "trace", "turn_loop", "turn_stop",
    ];

    /// The files on the server's side, which the loop does not name (it is
    /// given what they make): the tools of the files and the media, the cards'
    /// runs, the driver of a turn and what it writes, the uploads, the API's
    /// answers. `chat_files` (the lookups the loop makes go through
    /// `ports::ChatFiles`; the save into the user's storage is the server's)
    /// and `run_code` (its inputs are read from the user's files and its
    /// outputs saved into them; the sandbox is not) hold both, and B5 splits
    /// them. `tools` is the loop's dispatch to every tool, the server's among
    /// them (the media tools become a host in B5).
    const SERVER_SIDE: &[&str] = &[
        "attachments", "chat_file_jobs", "chat_files", "context", "edit_match", "fs_helpers", "fs_host", "generation", "grep_tool", "live_turns",
        "media", "media_host", "mod", "music", "operations", "persistence", "provider", "rag_search", "run_code", "runtime", "safety", "separation", "server_ports",
        "status_payload", "text_diff", "tools", "turn_driver", "uploads", "util", "voice", "ytdlp_post",
    ];

    /// The server's handles, and the driver's functions that read or write the
    /// conversation.
    const SERVER: &str = r"\.app\b|\bAppContext\b|\bai_chat_store\b|\bAiChatStore\b|\bcrate::(stores|storage|fsops|vfs|api)\b|\bTreeStore\b|\bFileOps\b|\bbegin_turn\b|\bfinish_turn\b|\bread_history\b|\brecord_card_outcome\b|\bmark_conversation_read\b|\bconversation_has_read\b|\bcustom_instructions_for\b|\bname_first_turn\b|\brecord_answer\b|\bOpenTurn\b|\blookup_path\b|\bresolve_inode_by_path\b|\bcheck_visible\b|\bcheck_writable\b";

    #[test]
    fn the_loop_does_not_name_the_servers_handles() {
        let server = regex::Regex::new(SERVER).unwrap();
        let mut found = Vec::new();
        for (rel, file) in rust_sources() {
            let Some(name) = rel.strip_prefix("src/ai_chat/").and_then(|rest| rest.strip_suffix(".rs")) else {
                continue;
            };
            if !LOOP.contains(&name) {
                continue;
            }
            let text = std::fs::read_to_string(&file).unwrap();
            for (n, line) in production_lines(&text) {
                let code = line.split("//").next().unwrap_or_default();
                if let Some(hit) = server.find(code) {
                    found.push(format!("{rel}:{}: names `{}`: {}", n + 1, hit.as_str(), line.trim()));
                }
            }
        }
        assert!(
            found.is_empty(),
            "the chat's loop names what the server owns; take it through `ports` or give it to the driver (turn_driver.rs):\n{}",
            found.join("\n")
        );
    }

    /// Every file of the chat is on a side, on purpose: a new one is placed,
    /// not left outside the check.
    #[test]
    fn every_file_of_the_chat_has_a_side() {
        let present: Vec<String> = rust_sources()
            .into_iter()
            .filter_map(|(rel, _)| rel.strip_prefix("src/ai_chat/").and_then(|rest| rest.strip_suffix(".rs")).map(str::to_string))
            .collect();
        for name in LOOP.iter().chain(SERVER_SIDE) {
            assert!(present.iter().any(|file| file == name), "{name} is not a file of the chat");
        }
        for name in &present {
            let sides = LOOP.iter().chain(SERVER_SIDE).filter(|listed| *listed == name).count();
            assert_eq!(sides, 1, "{name} must be in LOOP or SERVER_SIDE, once");
        }
    }
}

/// Every static that holds more than a value computed once is listed here,
/// with why it is the process's (architecture-review-2026-10-10.md AR-7).
/// What the work keeps between calls (registries of what is running, caches
/// of answers, the news one task gives another) belongs to its owner: the
/// API's state (`ApiState`), the shared handles (`AppContext`), the chat's
/// state (`ChatState`), a store, or a worker's own run, where a test makes
/// its own and a reader sees whose it is. A static is for what the process or the machine has once: the
/// environment, a probe of the hardware and the installed programs, a bound
/// on the machine's resources (CPU, memory, disks, the converters' uids),
/// the process's metrics, and values computed once (a key, a client, a
/// regex), which need no listing.
#[cfg(test)]
mod mutable_statics {
    use crate::common::source_scan::{production_lines, rust_sources};

    /// The process's or the machine's, by design: (file, name).
    const PROCESS_WIDE: &[(&str, &str)] = &[
        // The environment, read once; a warning said once per name.
        ("core/src/env.rs", "CACHE"),
        ("core/src/env.rs", "WARNED"),
        // Per thread or per task, never shared: who a read is for, the stop
        // of the turn being run.
        ("src/common/heavy_read.rs", "REQUESTER"),
        ("src/ai_chat/turn_stop.rs", "TURN_STOP"),
        // The hardware and the installed programs, probed once.
        ("core/src/native_binaries.rs", "CACHE"),
        ("src/common/embedding_native.rs", "LAST_GOOD"),
        // Bounds on the machine's resources: CPU (Argon2, the editor's
        // merges), memory (the JSON saves), the disks' reads, the arbiter
        // (the GPU groups, the media tools' slots and their leases), the
        // code sandbox's containers.
        ("core/src/util.rs", "SLOTS"),
        ("src/api/editor_collab.rs", "INTEGRATION_SLOTS"),
        ("src/api/files.rs", "SLOTS"),
        ("src/common/heavy_read.rs", "READ"),
        ("src/common/heavy_read.rs", "STREAM"),
        ("core/src/arbiter/mod.rs", "ARBITER"),
        ("core/src/arbiter/media.rs", "BACKEND_GATE"),
        ("core/src/arbiter/media.rs", "TABLE"),
        ("src/common/code_sandbox.rs", "GATE"),
        ("src/common/code_sandbox.rs", "ACTIVE"),
        // The machine's own set-up: the converters' uids, what they must not
        // see, the AI units' drop-ins (rewritten one at a time), the disks'
        // free-space meters, the MCP servers' one user (whose leftover
        // processes are swept when the last of its servers is done).
        ("core/src/converter.rs", "POOL"),
        ("core/src/converter.rs", "TOLD"),
        ("core/src/converter_sandbox.rs", "HIDDEN"),
        ("src/common/ai_unit_storage.rs", "QUEUE"),
        ("src/common/disk_floor.rs", "METERS"),
        ("src/ai_chat/mcp.rs", "STDIO_RUNS"),
        // The process's heap and its metrics.
        ("src/common/mem.rs", "LAST_TRIM_MS"),
        ("src/stores/db.rs", "WRITER_WAIT"),
        ("src/stores/db.rs", "CHECKPOINTS"),
        ("src/stores/db.rs", "WRITER_HOLD"),
    ];

    /// A value computed once: a constant's type, or one of these behind a
    /// `OnceLock` (or a `Once`, which holds nothing).
    fn computed_once(ty: &str) -> bool {
        let frozen = regex::Regex::new(
            r"^(&('static )?str|\[&('static )?str; \d+\]|bool|u8|u16|u32|u64|usize|i32|i64|f32|f64|String|PathBuf|(std::time::)?Duration|\[u8; \d+\]|Vec<u8>|\(\)|(regex::)?Regex|\[Regex; \d+\]|(reqwest::)?Client|Option<File>|Identity|Option<FfmpegHwAccel>|FfmpegCapabilities|SetupConstants|GpuInventory|Vec<libc::sock_filter>|Vec<AiServiceSpec>|Vec<&'static str>)$",
        )
        .unwrap();
        let ty = ty.trim();
        if matches!(ty, "Once" | "std::sync::Once") {
            return true;
        }
        let unqualified = ty.strip_prefix("std::sync::").unwrap_or(ty);
        let inner = unqualified
            .strip_prefix("OnceLock<")
            .or_else(|| unqualified.strip_prefix("LazyLock<"))
            .and_then(|rest| rest.strip_suffix('>'))
            .unwrap_or(ty);
        frozen.is_match(inner.trim())
    }

    /// Each production `static`'s file, name and type (its declaration
    /// joined up to the `=`).
    fn statics() -> Vec<(String, String, String)> {
        let item = regex::Regex::new(r"^\s*(pub(\([a-z]+\))? )?static (mut )?([A-Z_0-9]+)\s*:(.*)$").unwrap();
        let mut found = Vec::new();
        for (rel, file) in rust_sources() {
            let text = std::fs::read_to_string(&file).unwrap();
            let lines = production_lines(&text);
            for (i, (_, line)) in lines.iter().enumerate() {
                let Some(captures) = item.captures(line) else { continue };
                let mut declaration = captures[5].to_string();
                let mut next = i + 1;
                while !declaration.contains('=') && !declaration.trim_end().ends_with(';') && next < lines.len() {
                    declaration.push(' ');
                    declaration.push_str(lines[next].1.trim());
                    next += 1;
                }
                // Up to the `=`, or the `;` of a declaration without a value
                // (a task-local's).
                let ty = match declaration.split_once('=') {
                    Some((ty, _)) => ty,
                    None => declaration.trim_end().trim_end_matches(';'),
                };
                let ty = ty.split_whitespace().collect::<Vec<_>>().join(" ").replace("< ", "<").replace(" >", ">");
                found.push((rel.clone(), captures[4].to_string(), ty.trim_end_matches(',').trim().to_string()));
            }
        }
        found
    }

    #[test]
    fn every_static_that_changes_is_the_process_s() {
        let listed: std::collections::BTreeSet<(String, String)> =
            PROCESS_WIDE.iter().map(|(file, name)| (file.to_string(), name.to_string())).collect();
        let mut changing = std::collections::BTreeSet::new();
        let mut unlisted = Vec::new();
        for (file, name, ty) in statics() {
            if computed_once(&ty) {
                continue;
            }
            changing.insert((file.clone(), name.clone()));
            if !listed.contains(&(file.clone(), name.clone())) {
                unlisted.push(format!("{file}: {name}: {ty}"));
            }
        }
        assert!(
            unlisted.is_empty(),
            "a static that changes; put the state in its owner (ApiState, AppContext, ChatState, a store, the worker's run) instead:\n{}",
            unlisted.join("\n")
        );
        let stale: Vec<_> = listed.difference(&changing).collect();
        assert!(stale.is_empty(), "listed but no longer there; take them off the list: {stale:?}");
    }
}

/// No function is written twice: a body that is the same, less spaces and
/// comments, as another function's in another place is one function with two
/// names, and fixing one copy leaves the other as it was (Ollama's vision
/// check in the chat and the index split that way;
/// architecture-review-lib-surface-2026-10-19.md, AR-119). A short body (a
/// getter, a forwarding call) is not counted.
#[cfg(test)]
mod duplicate_functions {
    use crate::common::source_scan::{classify, production_lines, rust_sources, Class};
    use std::collections::BTreeMap;

    /// Bodies shorter than this, less spaces, are not compared.
    const MIN_BODY: usize = 80;

    /// The functions of `code` as (name, body without the code's spaces and
    /// without comments). A literal is kept as it is, and a brace in one does
    /// not end a body.
    fn functions(code: &str) -> Vec<(String, String)> {
        let class = classify(code);
        let bytes = code.as_bytes();
        let fn_re = regex::Regex::new(r"\bfn\s+([A-Za-z_][A-Za-z0-9_]*)").unwrap();
        let mut out = Vec::new();
        for found in fn_re.captures_iter(code) {
            let whole = found.get(0).unwrap();
            if class[whole.start()] != Class::Code {
                continue;
            }
            // The body: the first `{` of the code after the signature at depth
            // 0 of its parentheses; a `;` first is a declaration.
            let (mut i, mut parens) = (whole.end(), 0i32);
            let open = loop {
                match (bytes.get(i), class.get(i)) {
                    (None, _) => break None,
                    (Some(byte), Some(Class::Code)) => match byte {
                        b'(' | b'[' => parens += 1,
                        b')' | b']' => parens -= 1,
                        b';' if parens == 0 => break None,
                        b'{' if parens == 0 => break Some(i),
                        _ => {}
                    },
                    _ => {}
                }
                i += 1;
            };
            let Some(open) = open else { continue };
            let (mut depth, mut body) = (0i32, String::new());
            for j in open..bytes.len() {
                match class[j] {
                    Class::Comment => continue,
                    Class::Literal => body.push(bytes[j] as char),
                    Class::Code => {
                        match bytes[j] {
                            b'{' => depth += 1,
                            b'}' => depth -= 1,
                            _ => {}
                        }
                        if !bytes[j].is_ascii_whitespace() {
                            body.push(bytes[j] as char);
                        }
                        if depth == 0 {
                            break;
                        }
                    }
                }
            }
            out.push((found[1].to_string(), body));
        }
        out
    }

    #[test]
    fn no_function_body_is_written_twice() {
        let mut bodies: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for (rel, path) in rust_sources() {
            let text = std::fs::read_to_string(&path).unwrap();
            let code: String = production_lines(&text).into_iter().map(|(_, line)| format!("{line}\n")).collect();
            for (name, body) in functions(&code) {
                if body.len() >= MIN_BODY {
                    bodies.entry(body).or_default().push(format!("{rel}: fn {name}"));
                }
            }
        }
        let copies: Vec<&Vec<String>> = bodies.values().filter(|places| places.len() > 1).collect();
        assert!(copies.is_empty(), "the same body in more than one place (make it one function): {copies:#?}");
    }

    #[test]
    fn the_scan_finds_a_copy_and_skips_what_is_not_code() {
        let code = "fn a(x: u32) -> u32 {\n    // one }\n    let y = \"}\";\n    x + y.len() as u32\n}\nfn b(x: u32) -> u32 { let y = \"}\"; x + y.len() as u32 }\nfn c();\nconst S: &str = \"fn d() {}\";\n";
        let found = functions(code);
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].1, found[1].1, "the same body, less spaces and comments");
        assert_eq!(found[0].1, "{lety=\"}\";x+y.len()asu32}");
    }
}
