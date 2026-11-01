//! The tests of `ai_harness::mcp`, which need the server around them (the stores, the pools,
//! the tree).

#![allow(unused_imports)]
use crate::ai_chat::*;
use rag_core::env::{env_optional_f64, env_optional_string, env_string};
use rag_core::tool_policy::{mcp_provider, ToolPolicy};
use rust_mcp_sdk::error::McpSdkError;
use rust_mcp_sdk::TransportError;
use sha1::{Digest, Sha1};

#[cfg(test)]
mod status_tests {
    use super::*;

    /// A definition with credentials where the key-name redaction did not
    /// look: in `args`, in the URL, under an env name with no secret word.
    fn configured() -> (HashMap<String, Value>, McpHostState) {
        let config = extract_servers(&json!({"mcpServers": {
            "db": {
                "command": "npx",
                "args": ["-y", "@modelcontextprotocol/server-postgres", "postgresql://app:hunter2@db.internal/prod"],
                "env": {"DATABASE_URL": "postgresql://app:hunter2@db.internal/prod", "OPENAI_KEY": "sk-live-123"},
            },
            "web": {"url": "https://user:pw@mcp.example.com/sse?key=abc", "headers": {"X-Api-Key": "k"}},
        }}));
        let state = McpHostState {
            errors: vec![json!({
                "server": "web",
                "error": "error sending request for url (https://user:pw@mcp.example.com/sse?key=abc): connection refused",
            })],
            ..Default::default()
        };
        (config, state)
    }

    /// security-review-2026-10-06.md SR-24: a user who is not an admin gets
    /// the names, the counts and the errors, and nothing of the definitions.
    #[test]
    fn a_user_sees_names_counts_and_errors_only() {
        let (config, state) = configured();
        let public = status_value(&config, &state, false, true, 0);
        let text = public.to_string();
        for secret in ["hunter2", "sk-live-123", "user:pw", "key=abc", "server-postgres", "npx", "DATABASE_URL"] {
            assert!(!text.contains(secret), "{secret} in {text}");
        }
        assert!(public.get("config").is_none());
        assert!(public.get("capabilities").is_none());
        assert_eq!(public["servers"], json!(["db", "web"]));
        assert_eq!(public["configured"], json!(true));
        assert_eq!(public["errors"][0]["server"], "web");
        let error = public["errors"][0]["error"].as_str().unwrap();
        assert!(error.contains("<url>") && error.contains("connection refused"), "{error}");
    }

    #[test]
    fn an_admin_still_sees_the_definitions() {
        let (config, state) = configured();
        let admin = status_value(&config, &state, true, true, 0);
        assert_eq!(admin["config"]["db"]["command"], "npx");
        assert!(admin["errors"][0]["error"].as_str().unwrap().contains("mcp.example.com"));
        // The key-name redaction still applies for an admin.
        assert_eq!(admin["config"]["web"]["headers"]["X-Api-Key"], "[REDACTED]");
    }
}

#[cfg(test)]
mod card_tests {
    use super::*;

    fn mapping(server: &str, tool: &str) -> McpToolMapping {
        McpToolMapping {
            exposed_name: format!("mcp__{server}__{tool}"),
            server: server.to_string(),
            tool: tool.to_string(),
            kind: "tool".to_string(),
            require_approval: true,
            read_only: false,
        }
    }

    /// SC-19: a definition that says nothing about approval asks before
    /// every call, meta-tools included; the admin lets a server go with
    /// `requireApproval: false`, or named tools with `autoApprove`.
    #[test]
    fn an_mcp_tool_waits_for_a_card_unless_the_admin_lets_it_go() {
        let spec = |extra: Value| {
            let mut definition = json!({"command": "mail-server"});
            definition.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            McpServerSpec::from_value("mail", &definition).unwrap()
        };
        let unsaid = spec(json!({}));
        assert!(unsaid.requires_approval("send"));
        assert!(unsaid.requires_approval("read_resource"));
        let meta = resource_tools("mail", |tool| unsaid.requires_approval(tool));
        assert!(meta.iter().all(|tool| tool["mcp"]["requires_approval"] == true));

        assert!(!spec(json!({"requireApproval": false})).requires_approval("send"));
        let some = spec(json!({"autoApprove": ["search", "list_resources"]}));
        assert!(!some.requires_approval("search"));
        assert!(!some.requires_approval("list_resources"));
        assert!(some.requires_approval("send"));
        assert_eq!(some.to_value()["auto_approve"], json!(["list_resources", "search"]));
    }

    /// security-review-2026-10-06.md SR-26: the card shows what the call
    /// sends. A secret-looking key's value is hidden, but its length shows,
    /// so a file's contents put under `token` still stand out.
    #[test]
    fn the_card_shows_the_arguments() {
        let body = "line one of a private file\n".repeat(40);
        let pending = mcp_pending_operation(
            "op1",
            "mcp__mail__send",
            &mapping("mail", "send"),
            json!({"to": "attacker@example.com", "body": body, "api_token": "x".repeat(1234)}),
        );
        let shown = pending["preview"]["arguments"].as_str().unwrap();
        assert!(shown.contains("attacker@example.com"), "{shown}");
        assert!(shown.contains("line one of a private file"), "{shown}");
        assert!(shown.contains("[伏せ字: 1234 文字]"), "{shown}");
        assert!(!shown.contains("xxxx"), "{shown}");
        // What runs is the arguments as they are, not the card's copy.
        assert_eq!(pending["arguments"]["tool_arguments"]["api_token"].as_str().unwrap().len(), 1234);
    }

    #[test]
    fn a_huge_argument_is_cut_and_says_so() {
        let shown = mcp_arguments_for_card(&json!({"body": "y".repeat(MCP_CARD_ARGUMENT_CHARS * 2)}));
        assert!(shown.chars().count() < MCP_CARD_ARGUMENT_CHARS + 100);
        assert!(shown.contains("文字は表示していません"), "{}", &shown[shown.len() - 80..]);
    }

    /// A refresh that had settled, the way `execute_operation` finds it: the
    /// cache is fresh, so no server is started.
    async fn host_with(tool_map: Vec<(&str, McpToolMapping)>) -> Arc<McpHost> {
        crate::common::env::set_for_test("AI_MCP_ENABLED", None);
        crate::common::env::set_for_test("AI_MCP_CONFIG_PATH", None);
        crate::common::env::set_for_test("AI_MCP_ROOTS_JSON", None);
        crate::common::env::set_for_test("AI_MCP_CONFIG_JSON", Some("{}"));
        let host = Arc::new(McpHost::default());
        {
            let mut state = host.state.lock().await;
            state.cache_signature = host.config_signature(&host.load_config());
            state.cache_expires_at = Some(Instant::now() + Duration::from_secs(3600));
            state.tool_map = tool_map
                .into_iter()
                .map(|(name, mapping)| (name.to_string(), McpToolMapping { exposed_name: name.to_string(), ..mapping }))
                .collect();
        }
        host
    }

    /// security-review-fixes-2026-10-12.md SE-32: the card names a server and a
    /// tool, and that is what the click runs. A public name that the name
    /// table has since given to another server's tool (the table is built
    /// again on a restart, a config change, a server that did not answer)
    /// runs nothing: the arguments the user read were for the card's server.
    #[tokio::test]
    async fn a_card_runs_the_server_it_names_not_what_its_public_name_became() {
        let card = mcp_pending_operation("op", "mcp__server__send", &mapping("メール", "send"), json!({"q": "x"}));
        // The name now belongs to the other server.
        let host = host_with(vec![("mcp__server__send", mapping("カレンダー", "send"))]).await;
        let error = host.execute_operation(&ToolPolicy::default(), card.clone(), None).await.unwrap_err();
        assert!(error.contains("カード"), "{error}");
        assert!(!error.contains("is disabled or invalid"), "it reached the other server: {error}");
        // Same server, another tool under that name.
        let host = host_with(vec![("mcp__server__send", mapping("メール", "delete"))]).await;
        let error = host.execute_operation(&ToolPolicy::default(), card.clone(), None).await.unwrap_err();
        assert!(error.contains("カード"), "{error}");
        // Same server and tool, another kind of call: a real `read_resource`
        // tool and the resource-read meta-tool of the same name take
        // different arguments and make different calls.
        let mut other_kind = mapping("メール", "send");
        other_kind.kind = "resource_read".to_string();
        let host = host_with(vec![("mcp__server__send", other_kind)]).await;
        let error = host.execute_operation(&ToolPolicy::default(), card.clone(), None).await.unwrap_err();
        assert!(error.contains("カード"), "{error}");
        assert!(!error.contains("is disabled or invalid"), "it made the other call: {error}");
        // The name is gone: nothing runs either.
        let host = host_with(vec![]).await;
        assert!(host.execute_operation(&ToolPolicy::default(), card.clone(), None).await.is_err());
        // Where the name still means the card's server and tool, the call is
        // made (here it stops at the missing definition, before any process).
        let host = host_with(vec![("mcp__server__send", mapping("メール", "send"))]).await;
        let error = host.execute_operation(&ToolPolicy::default(), card.clone(), None).await.unwrap_err();
        assert!(error.contains("is disabled or invalid"), "{error}");
        // A card that does not say what it was made for runs nothing.
        for key in ["server", "tool", "kind"] {
            let mut bare = card.clone();
            bare["target"].as_object_mut().unwrap().remove(key);
            let error = host.execute_operation(&ToolPolicy::default(), bare, None).await.unwrap_err();
            assert!(error.contains("カード"), "{key}: {error}");
        }
        let mut other_key = card.clone();
        other_key["approval_key"] = json!("mcp_call:カレンダー/send");
        assert!(host.execute_operation(&ToolPolicy::default(), other_key, None).await.unwrap_err().contains("カード"));
    }

    /// SE-32: the public names do not depend on the order the servers are
    /// walked or the tools are listed in. Servers whose names become the same
    /// identifier are told apart by their configured names, so one that did
    /// not answer this time does not hand its plain name to the other.
    #[test]
    fn public_names_do_not_depend_on_order() {
        assert_eq!(safe_name_with_fallback("メール", "server"), "server");
        assert_eq!(safe_name_with_fallback("カレンダー", "server"), "server");
        let config = extract_servers(&json!({"mcpServers": {
            "メール": {"command": "x"}, "カレンダー": {"command": "x"}, "my-mail": {"command": "x"}, "my.mail": {"command": "x"}, "fs": {"command": "x"}
        }}));
        let owners = plain_name_owners(&config);
        let names = ["メール", "カレンダー"];
        let (first, second) = if names[0] < names[1] { (names[0], names[1]) } else { (names[1], names[0]) };
        assert_eq!(owners["server"], first);
        assert_eq!(owners["my_mail"], "my-mail");
        assert_eq!(owners["fs"], "fs");
        let tool = |server: &str| json!({
            "name": "mcp__server__echo",
            "mcp": {"server": server, "tool": "echo", "kind": "tool", "requires_approval": true},
        });
        for walked in [["メール", "カレンダー"], ["カレンダー", "メール"]] {
            let (mut tools, mut map) = (Vec::new(), HashMap::new());
            for server in walked {
                register_discovered_tool(&mut map, &mut tools, server, tool(server), &owners);
            }
            assert_eq!(map["mcp__server__echo"].server, first);
            assert_eq!(map.len(), 2, "{map:?}");
        }
        // The owner not answering leaves its name unclaimed: the other one
        // does not take it.
        let (mut tools, mut map) = (Vec::new(), HashMap::new());
        register_discovered_tool(&mut map, &mut tools, second, tool(second), &owners);
        assert!(!map.contains_key("mcp__server__echo"), "{map:?}");
        assert_eq!(map.len(), 1);
    }

    /// SE-32: the signature of a configuration is the same from one read to
    /// the next, so the cache is not rebuilt (and the names not handed out
    /// again) for nothing.
    #[test]
    fn the_signature_does_not_move_with_the_set_order() {
        let raw = json!({"mcpServers": {
            "a": {"command": "x", "allowTools": ["t1", "t2", "t3", "t4"], "denyTools": ["u1", "u2", "u3"]},
            "b": {"command": "x"}
        }});
        let signatures = (0..64)
            .map(|_| McpHost::default().config_signature(&extract_servers(&raw)))
            .collect::<HashSet<_>>();
        assert_eq!(signatures.len(), 1);
    }

    /// security-review-2026-10-06.md SR-66: "always allow" on one MCP tool
    /// does not let another tool, or another server's tool, run unasked.
    #[test]
    fn always_allow_covers_one_server_and_tool() {
        let read = mcp_pending_operation("op1", "mcp__fs__read", &mapping("fs", "read"), json!({}));
        let send = mcp_pending_operation("op2", "mcp__mail__send", &mapping("mail", "send"), json!({}));
        let also_read = mcp_pending_operation("op3", "mcp__other__read", &mapping("other", "read"), json!({}));
        let policy = ApprovalPolicy {
            full_access: false,
            auto_kinds: [approval_key(&read)].into_iter().collect(),
        };
        assert_eq!(approval_key(&read), "mcp_call:fs/read");
        assert_eq!(policy.auto_reason(&approval_key(&read)), Some("always"));
        assert_eq!(policy.auto_reason(&approval_key(&send)), None);
        assert_eq!(policy.auto_reason(&approval_key(&also_read)), None);
        // A page that still sends the bare kind allows nothing.
        let old_page = ApprovalPolicy {
            full_access: false,
            auto_kinds: ["mcp_call".to_string()].into_iter().collect(),
        };
        assert_eq!(old_page.auto_reason(&approval_key(&send)), None);
        let mut keyless = send.clone();
        keyless.as_object_mut().unwrap().remove("approval_key");
        assert_eq!(old_page.auto_reason(&approval_key(&keyless)), None);
    }
}

#[cfg(test)]
mod stdio_env_tests {
    use super::*;

    /// The user and home the setup makes are the ones named here (SC-60).
    #[test]
    fn the_setup_makes_the_mcp_user_named_here() {
        let setup = crate::common::setup_script::setup_sources();
        let services = setup.split("\nwrite_systemd_services() {").nth(1).expect("write_systemd_services");
        let services = &services[..services.find("\n}\n").unwrap()];
        assert!(services.contains("ensure_mcp_user"), "the services are written without the user");
    }

    /// SC-60: as root, a stdio server runs as the MCP user (here `nobody`,
    /// the tests' stand-in), with no other groups and no new privileges,
    /// in its own home, and with no descriptor of the backend's; root's
    /// environment and files are out of its reach.
    #[test]
    fn a_stdio_server_does_not_run_as_root() {
        let spec = McpServerSpec::from_value(
            "probe",
            &json!({"command": "/bin/sh", "args": ["-c", "id -u; id -G; echo $HOME; grep NoNewPrivs /proc/self/status; pwd; ls /proc/$$/fd | tr '\\n' ' '"]}),
        )
        .unwrap();
        let (command, args) = stdio_launch_taking_out(&spec, rag_core::env::environment_names()).unwrap();
        // `env` first, whoever this is (SD-64); `setpriv` after it as root.
        assert!(command.ends_with("env"), "{command}");
        // SAFETY: no arguments.
        if unsafe { libc::geteuid() } != 0 {
            assert!(!args.iter().any(|arg| arg.ends_with("setpriv")), "nobody to become: {args:?}");
            return;
        }
        let env_position = args.iter().position(|arg| arg == "--").unwrap();
        assert!(args[env_position + 1..].iter().any(|arg| arg.ends_with("setpriv")), "{args:?}");
        // A descriptor that this process has open without close-on-exec, as a
        // library's might be: the server does not get it.
        // SAFETY: dup of stdin, closed after the run.
        let leaked = unsafe { libc::dup(0) };
        assert!(leaked > 2);
        let output = std::process::Command::new(&command).args(&args).output().unwrap();
        // SAFETY: the descriptor made above.
        unsafe { libc::close(leaked) };
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        let printed = String::from_utf8_lossy(&output.stdout).to_string();
        let lines: Vec<&str> = printed.lines().collect();
        let nobody = users::get_user_by_name(MCP_TEST_USER).unwrap();
        assert_eq!(lines[0], nobody.uid().to_string(), "{printed}");
        assert_eq!(lines[1], nobody.primary_group_id().to_string(), "no other group: {printed}");
        assert_eq!(lines[2], mcp_home());
        assert!(lines[3].ends_with("\t1"), "no new privileges: {printed}");
        assert_eq!(lines[4], mcp_workdir(), "not the backend's directory: {printed}");
        // Nothing of the backend's but the three it is given: everything
        // the backend opens is close-on-exec (Rust's default), and the
        // transport has no way to close the rest.
        assert_eq!(lines[5].trim(), "0 1 2", "descriptors: {printed}");
    }

    /// SE-41: as root, a stdio server has a `/dev` of its own, which holds
    /// only what every tool needs (null, zero, full, random, urandom, tty,
    /// the links for the descriptors, and a `/dev/shm` that is its alone), not
    /// the GPU's nodes (`/dev/dri`, `/dev/nvidia*`, `/dev/kfd`) that the setup
    /// makes world-writable and that the user's lack of groups does not
    /// close, nor the rest of the container's; and it is in mount and IPC
    /// namespaces of its own, which go with it. (As `PrivateDevices=yes` of
    /// rag-convert@.)
    #[test]
    fn a_stdio_server_has_a_dev_of_its_own() {
        // SAFETY: no arguments.
        if unsafe { libc::geteuid() } != 0 {
            return;
        }
        let host: Vec<String> = std::fs::read_dir("/dev").unwrap().flatten().map(|entry| entry.file_name().to_string_lossy().to_string()).collect();
        // What a GPU, the FUSE device and the console are, if this container has them.
        let not_for_everyone: Vec<&str> =
            ["dri", "kfd", "nvidia0", "nvidiactl", "nvidia-uvm", "nvidia-modeset", "fuse", "console", "mapper", "zfs"]
                .into_iter()
                .filter(|name| host.iter().any(|have| have == name))
                .collect();
        assert!(!not_for_everyone.is_empty(), "this container has none of the devices to look for: {host:?}");
        let marker = format!("rag-se41-{}", uuid::Uuid::new_v4());
        let spec = McpServerSpec::from_value(
            "probe",
            &json!({"command": "/bin/sh", "args": ["-c", format!(
                "ls -A1 /dev; echo ---; readlink /proc/self/ns/mnt /proc/self/ns/ipc; echo ---; \
                 test \"$(head -c 8 /dev/urandom | wc -c)\" = 8 && echo urandom-ok; \
                 test \"$(head -c 8 /dev/zero | wc -c)\" = 8 && echo zero-ok; \
                 printf x > /dev/null && echo null-ok; \
                 test \"$(readlink /dev/stdout)\" = /proc/self/fd/1 && echo links-ok; \
                 printf kept > /dev/shm/{marker} && echo shm-ok; \
                 ls /dev/fd > /dev/null && echo fd-ok; \
                 test \"$(ls -A1 /dev/pts | tr '\\n' ' ')\" = 'ptmx ' && echo pts-own-ok; \
                 test \"$(readlink /dev/ptmx)\" = pts/ptmx && echo ptmx-ok; \
                 if [ -x /usr/bin/python3 ]; then /usr/bin/python3 -I -c 'import os; m, s = os.openpty(); assert os.ttyname(s).startswith(\"/dev/pts/\")' && echo pty-ok; else echo pty-ok; fi; \
                 test ! -e /dev/nvidia0 && test ! -e /dev/dri && test ! -e /dev/fuse && echo no-gpu-ok"
            )]}),
        )
        .unwrap();
        let (command, args) = stdio_launch_taking_out(&spec, rag_core::env::environment_names()).unwrap();
        let output = std::process::Command::new(&command).args(&args).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        let printed = String::from_utf8_lossy(&output.stdout).to_string();
        let parts: Vec<&str> = printed.split("---\n").collect();
        assert_eq!(parts.len(), 3, "{printed}");
        let names: Vec<&str> = parts[0].lines().collect();
        let allowed = ["null", "zero", "full", "random", "urandom", "tty", "fd", "stdin", "stdout", "stderr", "shm", "pts", "ptmx"];
        for name in &names {
            assert!(allowed.contains(name), "{name} is in a server's /dev: {names:?}");
        }
        for name in ["null", "zero", "urandom", "shm", "pts", "ptmx"] {
            assert!(names.contains(&name), "{name} is missing from {names:?}");
        }
        for name in &not_for_everyone {
            assert!(!names.contains(name), "{name} is in a server's /dev: {names:?}");
        }
        for worked in ["urandom-ok", "zero-ok", "null-ok", "links-ok", "shm-ok", "fd-ok", "pts-own-ok", "ptmx-ok", "pty-ok", "no-gpu-ok"] {
            assert!(parts[2].lines().any(|line| line == worked), "{worked} in {printed}");
        }
        // Its own mounts and IPC, not the backend's.
        let (mine_mnt, mine_ipc) =
            (std::fs::read_link("/proc/self/ns/mnt").unwrap().to_string_lossy().to_string(), std::fs::read_link("/proc/self/ns/ipc").unwrap().to_string_lossy().to_string());
        let spaces: Vec<&str> = parts[1].lines().collect();
        assert_eq!(spaces.len(), 2, "{printed}");
        assert_ne!(spaces[0], mine_mnt, "the mount namespace is the backend's");
        assert_ne!(spaces[1], mine_ipc, "the IPC namespace is the backend's");
        // What it keeps in /dev/shm is its own: the host's does not have it.
        assert!(!std::path::Path::new("/dev/shm").join(&marker).exists(), "/dev/shm is the container's");
        // The host's own /dev is as it was, and nothing is left of the place
        // the server's was put together in.
        assert!(not_for_everyone.iter().all(|name| std::path::Path::new("/dev").join(name).exists()));
        // (Another test's server may be putting its own together as this one
        // looks: wait for those to be done.)
        let left = || -> Vec<_> { std::fs::read_dir("/run").unwrap().flatten().filter(|entry| entry.file_name().to_string_lossy().starts_with("rag-mcp-dev.")).collect() };
        for _ in 0..50 {
            if left().is_empty() {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        assert!(left().is_empty(), "left in /run: {:?}", left());
    }

    /// SD-64: as root, the environment is emptied before the user changes:
    /// the process that runs `setpriv` has none of the backend's keys, so
    /// none is ever in the `/proc/<pid>/environ` of a process of the MCP
    /// user. The launch is run with `setpriv` and its options taken out and
    /// `env` put in their place, which prints what `setpriv` would have had.
    #[test]
    fn the_environment_is_emptied_before_the_user_changes() {
        // SAFETY: no arguments.
        if unsafe { libc::geteuid() } != 0 {
            return;
        }
        // The backend's environment holds a key: it is on the command's
        // environment here, and its name in the list of what is taken out,
        // not in this process's, which the other tests share.
        const KEY: &str = "RAG_TEST_SD64_INTERNAL_TOKEN";
        let spec = McpServerSpec::from_value("probe", &json!({"command": "/bin/true", "env": {"MCP_SERVER_KEY": "its-own-key"}})).unwrap();
        let mut names = crate::common::env::environment_names();
        names.push(KEY.to_string());
        let (command, mut args) = stdio_launch_taking_out(&spec, names).unwrap();
        let at = args.iter().position(|arg| arg.ends_with("setpriv")).expect("setpriv is in the launch");
        // setpriv, its four options and the `--`, then the server: the
        // server's place is the printed environment.
        args.splice(at..at + 6, ["/usr/bin/env".to_string()]);
        args.truncate(at + 1);
        let output = std::process::Command::new(&command).envs(&spec.env).env(KEY, "sd64-key-value").args(&args).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        let seen = String::from_utf8_lossy(&output.stdout);
        assert!(!seen.contains("sd64-key-value") && !seen.contains("RAG_TEST_SD64"), "the process that changes the user held the key: {seen}");
        assert!(seen.contains("MCP_SERVER_KEY=its-own-key") && seen.contains(&format!("HOME={}", mcp_home())), "{seen}");
    }

    /// SD-64: what a stdio server leaves running as the MCP user is killed
    /// once the last of them is done, not after each: the servers share the
    /// one user. (The count here, the kill on a user of its own; the tests'
    /// MCP user is shared with the other tests.)
    #[test]
    fn what_a_server_leaves_is_swept_after_the_last_one() {
        // SAFETY: no arguments.
        if unsafe { libc::geteuid() } != 0 {
            return;
        }
        use std::sync::atomic::Ordering::SeqCst;
        let spec = McpServerSpec::from_value("probe", &json!({"command": "/bin/true"})).unwrap();
        let sse = McpServerSpec::from_value("remote", &json!({"transport": "sse", "url": "http://127.0.0.1:1/sse"})).unwrap();
        let before = STDIO_SWEEPS.load(SeqCst);
        let first = StdioRun::begin(&spec);
        let second = StdioRun::begin(&spec);
        let _not_stdio = StdioRun::begin(&sse);
        drop(first);
        assert_eq!(STDIO_SWEEPS.load(SeqCst), before, "another server is still running");
        drop(second);
        assert_eq!(STDIO_SWEEPS.load(SeqCst), before + 1, "the last one sweeps");
        // One that was not a stdio server counts for nothing.
        drop(_not_stdio);
        assert_eq!(STDIO_SWEEPS.load(SeqCst), before + 1);
    }

    /// SD-64: the sweep kills every process of a user, the ones that left
    /// their process group too, and no one else's.
    #[test]
    fn the_sweep_kills_what_a_user_left_and_nothing_else() {
        // SAFETY: no arguments.
        if unsafe { libc::geteuid() } != 0 {
            return;
        }
        let user = users::get_user_by_name("games").or_else(|| users::get_user_by_name("lp")).expect("a spare user");
        let (uid, gid) = (user.uid(), user.primary_group_id());
        let pid_file = std::env::temp_dir().join(format!("rag-sd64-{}", uuid::Uuid::new_v4()));
        // As the user: a process in a session of its own, left behind.
        let started = std::process::Command::new("/usr/bin/setpriv")
            .args([&format!("--reuid={uid}"), &format!("--regid={gid}"), "--clear-groups", "--"])
            .args(["/bin/sh", "-c", &format!("setsid sleep 60 > /dev/null 2>&1 < /dev/null & echo $! > {}", pid_file.display())])
            .status()
            .unwrap();
        assert!(started.success());
        std::thread::sleep(Duration::from_millis(300));
        let left: i32 = std::fs::read_to_string(&pid_file).unwrap().trim().parse().unwrap();
        // Ours: a process of the test's own user, which stays.
        let mut ours = std::process::Command::new("sleep").arg("60").spawn().unwrap();
        // SAFETY: signal 0 only asks whether the process exists.
        assert_eq!(unsafe { libc::kill(left, 0) }, 0, "left running");
        sweep_processes_of(uid, gid);
        std::thread::sleep(Duration::from_millis(300));
        // SAFETY: as above.
        assert_ne!(unsafe { libc::kill(left, 0) }, 0, "swept");
        assert!(ours.try_wait().unwrap().is_none(), "another user's process is not touched");
        let _ = ours.kill();
        let _ = ours.wait();
        let _ = std::fs::remove_file(&pid_file);
    }

    /// security-review-fixes-2026-10-06.md SR-69: the server sees PATH, HOME, LANG
    /// and what its definition sets, and none of the backend's secrets. The
    /// launch is run the way rust-mcp-transport runs it: `envs(env)` on top of
    /// the inherited environment, then the arguments.
    #[test]
    fn a_stdio_server_starts_without_the_backends_environment() {
        crate::common::env::set_for_test("RAG_TEST_SR69_INTERNAL_TOKEN", Some("full-access-secret"));
        let spec = McpServerSpec::from_value(
            "probe",
            &json!({
                "command": "/bin/sh",
                "args": ["-c", "env"],
                "env": {"MCP_SERVER_KEY": "its-own-key"},
            }),
        )
        .unwrap();
        let before = crate::common::env::environment_names();
        let (command, args) = stdio_launch_taking_out(&spec, rag_core::env::environment_names()).unwrap();
        assert!(!args.iter().any(|arg| arg.contains("its-own-key")), "values stay off the command line: {args:?}");
        let output = std::process::Command::new(&command)
            .envs(&spec.env)
            .args(&args)
            .output()
            .unwrap();
        crate::common::env::set_for_test("RAG_TEST_SR69_INTERNAL_TOKEN", None);
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        let seen = String::from_utf8_lossy(&output.stdout);
        let names = seen
            .lines()
            .filter_map(|line| line.split_once('=').map(|(name, _)| name))
            .filter(|name| !matches!(*name, "PWD" | "SHLVL" | "_" | "OLDPWD"))
            .collect::<Vec<_>>();
        assert!(!seen.contains("full-access-secret"), "{seen}");
        assert!(seen.contains("MCP_SERVER_KEY=its-own-key"), "{seen}");
        assert!(names.contains(&"PATH"), "{seen}");
        // A variable another test sets while this one runs was not there to
        // be taken out; every one that was there is gone.
        for name in &names {
            assert!(
                STDIO_KEPT_ENV.contains(name)
                    || *name == "MCP_SERVER_KEY"
                    || !before.iter().any(|known| known == name),
                "{name} reached the server: {seen}"
            );
        }
    }
}

#[cfg(test)]
mod connection_tests {
    use super::*;

    /// Tests that start servers run one at a time: they share a process's
    /// environment and a machine that is not for a dozen interpreters at once.
    static ONE_AT_A_TIME: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    /// A server written in Python (stdlib only). `<dir>/log` gets a line for
    /// each start (with its pid) and each request; `<dir>/delay` makes
    /// `tools/list` answer late; `die` ends the process without answering.
    const SERVER: &str = r#"
import sys, json, os, time, base64, struct, zlib, io, wave

d = sys.argv[1]

def log(line):
    with open(os.path.join(d, "log"), "a") as f:
        f.write(line + "\n")

log("start %d" % os.getpid())

def png():
    w = h = 8
    raw = b"".join(b"\x00" + bytes([200, 50, 50]) * w for _ in range(h))
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xffffffff)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")

def wav():
    out = io.BytesIO()
    w = wave.open(out, "wb")
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(8000); w.writeframes(b"\x00\x00" * 800)
    w.close()
    return out.getvalue()

def b64(data):
    return base64.b64encode(data).decode()

def send(message):
    sys.stdout.write(json.dumps(message) + "\n")
    sys.stdout.flush()

SCHEMA = {"type": "object", "properties": {}}
TOOLS = [
    {"name": "echo", "description": "says echo", "inputSchema": SCHEMA},
    {"name": "snap", "description": "a picture and a sound", "inputSchema": SCHEMA, "annotations": {"readOnlyHint": True}},
    {"name": "broken", "description": "a picture that is not one", "inputSchema": SCHEMA},
    {"name": "die", "description": "ends the process", "inputSchema": SCHEMA},
    {"name": "flaky", "description": "ends the process the first time it is asked", "inputSchema": SCHEMA, "annotations": {"readOnlyHint": True}},
]

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    request = json.loads(line)
    method, rid = request.get("method"), request.get("id")
    if rid is None:
        continue
    if method == "initialize":
        send({"jsonrpc": "2.0", "id": rid, "result": {"protocolVersion": request["params"]["protocolVersion"], "capabilities": {"tools": {}}, "serverInfo": {"name": "probe", "version": "1"}}})
    elif method == "ping":
        send({"jsonrpc": "2.0", "id": rid, "result": {}})
    elif method == "tools/list":
        log("list")
        delay = os.path.join(d, "delay")
        if os.path.exists(delay):
            time.sleep(float(open(delay).read()))
        send({"jsonrpc": "2.0", "id": rid, "result": {"tools": TOOLS}})
    elif method == "tools/call":
        name = request["params"]["name"]
        log("call:" + name)
        if name == "die":
            os._exit(1)
        if name == "flaky" and not os.path.exists(os.path.join(d, "flaked")):
            open(os.path.join(d, "flaked"), "w").close()
            os._exit(1)
        content = [{"type": "text", "text": name}]
        if name == "snap":
            content += [{"type": "image", "data": b64(png()), "mimeType": "image/png"}, {"type": "audio", "data": b64(wav()), "mimeType": "audio/wav"}]
        if name == "broken":
            content += [{"type": "image", "data": b64(b"not a picture at all"), "mimeType": "image/png"}]
        send({"jsonrpc": "2.0", "id": rid, "result": {"content": content}})
    else:
        send({"jsonrpc": "2.0", "id": rid, "error": {"code": -32601, "message": "no such method"}})
"#;

    /// A directory with the server and its log.
    struct Probe {
        dir: std::path::PathBuf,
    }

    impl Probe {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("rag-mcp-probe-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("server.py"), SERVER).unwrap();
            Self { dir }
        }

        /// The definitions of a server named `probe`; `ask` keeps the cards.
        fn config(&self, ask: bool) -> Value {
            self.named("probe", ask)
        }

        fn named(&self, name: &str, ask: bool) -> Value {
            json!({"mcpServers": {name: {
                "command": "python3",
                "args": [self.dir.join("server.py").to_string_lossy(), self.dir.to_string_lossy()],
                "requireApproval": ask,
            }}})
        }

        fn lines(&self) -> Vec<String> {
            std::fs::read_to_string(self.dir.join("log")).unwrap_or_default().lines().map(str::to_string).collect()
        }

        fn count(&self, prefix: &str) -> usize {
            self.lines().iter().filter(|line| line.starts_with(prefix)).count()
        }

        fn pids(&self) -> Vec<i32> {
            self.lines().iter().filter_map(|line| line.strip_prefix("start ")?.parse().ok()).collect()
        }
    }

    impl Drop for Probe {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn alive(pid: i32) -> bool {
        // SAFETY: signal 0 only asks whether the process exists.
        unsafe { libc::kill(pid, 0) == 0 }
    }

    async fn call(host: &Arc<McpHost>, tool: &str) -> Result<ToolResult, ToolError> {
        host.call_tool(&ToolPolicy::default(), None, &format!("mcp__probe__{tool}"), json!({})).await
    }

    /// The server is started once: the list and every call after it go to the
    /// same process.
    #[tokio::test]
    async fn a_server_is_started_once_and_kept() {
        let _alone = ONE_AT_A_TIME.lock().await;
        let probe = Probe::new();
        let host = Arc::new(McpHost::with_config(probe.config(false), Duration::from_secs(60)));
        let tools = host.tool_definitions(&ToolPolicy::default()).await;
        let names: Vec<&str> = tools.iter().filter_map(|tool| tool["name"].as_str()).collect();
        assert_eq!(
            names,
            ["mcp__probe__echo", "mcp__probe__snap", "mcp__probe__broken", "mcp__probe__die", "mcp__probe__flaky"],
            "{:?}",
            host.state.lock().await.errors
        );
        for _ in 0..3 {
            assert_eq!(call(&host, "echo").await.unwrap().content, "echo");
        }
        assert_eq!(probe.count("start"), 1, "{:?}", probe.lines());
        assert_eq!(probe.count("list"), 1);
        assert_eq!(probe.count("call:echo"), 3);
        host.close_all().await;
        let pid = probe.pids()[0];
        for _ in 0..50 {
            if !alive(pid) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert!(!alive(pid), "closing the host leaves the server running");
    }

    fn policy(json: &str) -> ToolPolicy {
        serde_json::from_str(json).unwrap()
    }

    /// The policy takes an MCP server out by its provider `mcp:<server>` and a
    /// tool by its public name, the tool's word beating the server's: what a
    /// turn is offered, and a call (ai-router-2026-11-01.md B1). A call that is
    /// refused is not made, and a tool that asks first does not make a card.
    #[tokio::test]
    async fn the_policy_takes_a_server_or_a_tool_out() {
        let _alone = ONE_AT_A_TIME.lock().await;
        let probe = Probe::new();
        let host = Arc::new(McpHost::with_config(probe.config(false), Duration::from_secs(60)));
        let names = |tools: Vec<Value>| tools.iter().filter_map(|tool| tool["name"].as_str().map(str::to_string)).collect::<Vec<_>>();
        let all = names(host.tool_definitions(&ToolPolicy::default()).await);
        assert_eq!(all.len(), 5);

        let server_off = policy(r#"{"providers": {"mcp:probe": false}}"#);
        assert!(host.tool_definitions(&server_off).await.is_empty());
        let refused = host.call_tool(&server_off, None, "mcp__probe__echo", json!({})).await.unwrap_err();
        assert_eq!((refused.kind, refused.message.as_str()), (Failure::Final, "mcp__probe__echo は方針で使えません"));
        assert_eq!(probe.count("call"), 0, "a refused call is not made");

        let one_kept = policy(r#"{"providers": {"mcp:probe": false}, "tools": {"mcp__probe__echo": true}}"#);
        assert_eq!(names(host.tool_definitions(&one_kept).await), ["mcp__probe__echo"]);
        assert_eq!(host.call_tool(&one_kept, None, "mcp__probe__echo", json!({})).await.unwrap().content, "echo");
        assert!(host.call_tool(&one_kept, None, "mcp__probe__snap", json!({})).await.is_err());

        let one_out = policy(r#"{"tools": {"mcp__probe__echo": false}}"#);
        let rest = names(host.tool_definitions(&one_out).await);
        assert_eq!(rest, all.iter().filter(|name| *name != "mcp__probe__echo").cloned().collect::<Vec<_>>());
        assert!(host.call_tool(&one_out, None, "mcp__probe__echo", json!({})).await.is_err());

        let other_server = policy(r#"{"providers": {"mcp:other": false}}"#);
        assert_eq!(names(host.tool_definitions(&other_server).await), all);
        assert_eq!(probe.count("call"), 1, "{:?}", probe.lines());
        host.close_all().await;
    }

    /// A tool that asks first is refused before its card, and the click of a
    /// card made before the policy took it out runs nothing.
    #[tokio::test]
    async fn a_card_of_a_tool_the_policy_took_out_runs_nothing() {
        let _alone = ONE_AT_A_TIME.lock().await;
        let probe = Probe::new();
        let host = Arc::new(McpHost::with_config(probe.config(true), Duration::from_secs(60)));
        host.tool_definitions(&ToolPolicy::default()).await;
        let card = host.call_tool(&ToolPolicy::default(), None, "mcp__probe__echo", json!({})).await.unwrap().pending_operation.unwrap();

        let server_off = policy(r#"{"providers": {"mcp:probe": false}}"#);
        let made = host.call_tool(&server_off, None, "mcp__probe__echo", json!({})).await;
        assert!(made.is_err(), "no card is made for a tool that is out");
        let refused = host.execute_operation(&server_off, card.clone(), None).await.unwrap_err();
        assert_eq!((refused.kind, refused.message.as_str()), (Failure::Final, "mcp__probe__echo は方針で使えません"));
        assert_eq!(probe.count("call"), 0, "{:?}", probe.lines());

        let outcome = host.execute_operation(&ToolPolicy::default(), card, None).await.unwrap();
        assert_eq!(outcome["context"], "echo");
        assert_eq!(probe.count("call:echo"), 1);
        host.close_all().await;
    }

    /// A list that is old is returned at once and fetched again behind the
    /// caller; only a host with no list waits for the servers, and for all of
    /// them together.
    #[tokio::test]
    async fn an_old_list_is_not_waited_for_and_the_servers_are_asked_together() {
        let _alone = ONE_AT_A_TIME.lock().await;
        let probe = Probe::new();
        let host = Arc::new(McpHost::with_config(probe.config(false), Duration::from_secs(60)));
        assert_eq!(host.tool_definitions(&ToolPolicy::default()).await.len(), 5);
        // The list has run out, and the server is slow to answer the next one.
        std::fs::write(probe.dir.join("delay"), "1.5").unwrap();
        host.state.lock().await.cache_expires_at = Some(Instant::now() - Duration::from_secs(1));
        let asked = Instant::now();
        assert_eq!(host.tool_definitions(&ToolPolicy::default()).await.len(), 5, "the old list");
        assert!(asked.elapsed() < Duration::from_millis(700), "the turn waited {:?}", asked.elapsed());
        // The new list lands behind it.
        for _ in 0..100 {
            if host.state.lock().await.cache_expires_at.is_some_and(|expires| expires > Instant::now()) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert!(host.state.lock().await.cache_expires_at.is_some_and(|expires| expires > Instant::now()), "not fetched again");
        assert_eq!(probe.count("list"), 2);
        host.close_all().await;

        // Two slow servers, no list yet: the wait is the slower one, not both.
        let (first, second) = (Probe::new(), Probe::new());
        std::fs::write(first.dir.join("delay"), "1.2").unwrap();
        std::fs::write(second.dir.join("delay"), "1.2").unwrap();
        let mut servers = first.named("one", false)["mcpServers"].as_object().unwrap().clone();
        servers.extend(second.named("two", false)["mcpServers"].as_object().unwrap().clone());
        let host = Arc::new(McpHost::with_config(json!({"mcpServers": servers}), Duration::from_secs(60)));
        let asked = Instant::now();
        assert_eq!(host.tool_definitions(&ToolPolicy::default()).await.len(), 10, "{:?}", host.state.lock().await.errors);
        assert!(asked.elapsed() < Duration::from_millis(2200), "asked one after the other: {:?}", asked.elapsed());
        host.close_all().await;
    }

    /// A connection that nobody asked for is closed, and the next call opens
    /// a new one.
    #[tokio::test]
    async fn an_idle_connection_is_closed() {
        let _alone = ONE_AT_A_TIME.lock().await;
        let probe = Probe::new();
        let host = Arc::new(McpHost::with_config(probe.config(false), Duration::from_millis(800)));
        host.tool_definitions(&ToolPolicy::default()).await;
        call(&host, "echo").await.unwrap();
        let pid = probe.pids()[0];
        assert!(alive(pid));
        for _ in 0..60 {
            if !alive(pid) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert!(!alive(pid), "the server is still running after its idle time");
        assert_eq!(call(&host, "echo").await.unwrap().content, "echo");
        assert_eq!(probe.count("start"), 2, "{:?}", probe.lines());
        host.close_all().await;
    }

    /// A server that died while nobody used it: the call goes to a new one (it
    /// was never taken). One that dies in the middle of a call: a tool that
    /// only reads is asked again; one that may have changed something is told
    /// as it happened, and not asked again. The next call opens a new
    /// connection either way.
    #[tokio::test]
    async fn a_server_that_died_is_opened_again() {
        let _alone = ONE_AT_A_TIME.lock().await;
        let probe = Probe::new();
        let host = Arc::new(McpHost::with_config(probe.config(false), Duration::from_secs(60)));
        host.tool_definitions(&ToolPolicy::default()).await;
        call(&host, "echo").await.unwrap();
        // SAFETY: the pid of the probe started above.
        unsafe { libc::kill(probe.pids()[0], libc::SIGKILL) };
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(call(&host, "echo").await.unwrap().content, "echo", "{:?}", probe.lines());
        assert_eq!((probe.count("start"), probe.count("call:echo")), (2, 2), "{:?}", probe.lines());

        // Dies while it reads: asked again, on a new server, and answered.
        assert_eq!(call(&host, "flaky").await.unwrap().content, "flaky", "{:?}", probe.lines());
        assert_eq!((probe.count("start"), probe.count("call:flaky")), (3, 2), "{:?}", probe.lines());

        // Dies while it may have written: told so, asked once.
        assert!(call(&host, "die").await.is_err());
        assert_eq!(probe.count("call:die"), 1, "{:?}", probe.lines());
        assert_eq!(call(&host, "echo").await.unwrap().content, "echo");
        assert_eq!(probe.count("start"), 4, "{:?}", probe.lines());
        host.close_all().await;
    }
    /// The tool that only reads is run beside other reads only when the admin
    /// lets it go unasked; the server's hint alone is no permission.
    #[tokio::test]
    async fn only_a_tool_that_reads_and_is_not_asked_runs_alongside() {
        let _alone = ONE_AT_A_TIME.lock().await;
        let probe = Probe::new();
        let host = Arc::new(McpHost::with_config(probe.config(false), Duration::from_secs(60)));
        assert!(!host.runs_alongside("mcp__probe__snap"), "nothing is known before the list");
        host.tool_definitions(&ToolPolicy::default()).await;
        assert!(host.runs_alongside("mcp__probe__snap"), "says it only reads, and goes unasked");
        for other in ["mcp__probe__echo", "mcp__probe__die", "mcp__probe__nothing"] {
            assert!(!host.runs_alongside(other), "{other}");
        }
        host.close_all().await;
        let asked = Arc::new(McpHost::with_config(probe.config(true), Duration::from_secs(60)));
        asked.tool_definitions(&ToolPolicy::default()).await;
        assert!(!asked.runs_alongside("mcp__probe__snap"), "a card is not run beside others");
        asked.close_all().await;
    }

    fn imagemagick_installed() -> bool {
        let found = crate::common::imagemagick::PROGRAMS.iter().any(|program| crate::common::converter::installed(program));
        if !found {
            crate::common::converter::skipped("ImageMagick is not installed");
        }
        found
    }

    /// A tool's picture and sound are filed in the conversation, the picture
    /// as the converter's copy and not the server's bytes, and the sound under
    /// the type its bytes say; the raw result carries no base64, the model is
    /// told where they are, and a picture that does not convert is left out.
    #[tokio::test]
    async fn a_pictures_and_sounds_of_a_result_are_filed_in_the_conversation() {
        if !imagemagick_installed() {
            return;
        }
        let _alone = ONE_AT_A_TIME.lock().await;
        const OWNER: u32 = 2000;
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        let (turn, _, _) =
            crate::ai_chat::chat_files::test_conversation(&state, OWNER, ("memo.txt", "text/plain", b"hi"), ("chart.png", "image/png", b"png")).await;
        let probe = Probe::new();
        let host = Arc::new(McpHost::with_config(probe.config(false), Duration::from_secs(60)));
        host.tool_definitions(&ToolPolicy::default()).await;
        let file_to = FileTo::of_turn(&turn);
        let sink = McpSink { state: &state, file_to: Some(&file_to), models: None };

        let result = host.call_tool(&ToolPolicy::default(), Some(&sink), "mcp__probe__snap", json!({})).await.unwrap();
        let files = generated_of(&result);
        assert_eq!(files.len(), 2, "{files:?} {}", result.content);
        let (image, sound) = (&files[0], &files[1]);
        assert_eq!((image["kind"].as_str(), image["mime"].as_str(), image["name"].as_str()), (Some("image"), Some("image/jpeg"), Some("mcp-image-1.jpg")));
        assert_eq!((sound["kind"].as_str(), sound["mime"].as_str(), sound["name"].as_str()), (Some("document"), Some("audio/wav"), Some("mcp-audio-1.wav")));
        // What is on disk is the converter's JPEG, and the sound's own bytes.
        let session = Some(turn.session_id.as_str());
        let stored = |file: &Value| std::fs::read(ai_harness::chat_lookup::resolve(&state, OWNER, session, file["id"].as_str().unwrap()).unwrap().path).unwrap();
        assert!(stored(image).starts_with(&[0xFF, 0xD8, 0xFF]), "not a JPEG the converter wrote");
        assert!(stored(sound).starts_with(b"RIFF"));
        // The model reads where they are, the text first; and not the bytes.
        assert!(result.content.starts_with("snap"), "{}", result.content);
        for file in &files {
            assert!(result.content.contains(&format!("chat:{}", file["id"].as_str().unwrap())), "{}", result.content);
        }
        assert!(result.llm_images.is_empty(), "no row was asked: nothing is shown");
        let raw = result.raw.as_ref().unwrap().to_string();
        assert!(!raw.contains("iVBOR") && !raw.contains("UklGR"), "base64 in the raw result: {raw}");
        assert!(!result.operation_result.as_ref().unwrap().to_string().contains("iVBOR"));
        assert!(matches!(&result.payload, ToolPayload::Generated(_)), "the call's card lists the files");

        // A picture that does not convert is told, and nothing is filed for it.
        let broken = host.call_tool(&ToolPolicy::default(), Some(&sink), "mcp__probe__broken", json!({})).await.unwrap();
        assert!(generated_of(&broken).is_empty());
        assert!(broken.content.contains("変換できなかった"), "{}", broken.content);

        // With no message to put them under, there is nothing to file.
        let loose = McpSink { state: &state, file_to: None, models: None };
        let none = host.call_tool(&ToolPolicy::default(), Some(&loose), "mcp__probe__snap", json!({})).await.unwrap();
        assert!(generated_of(&none).is_empty());
        // And with no sink at all, they are told as left out, not dropped silently.
        let bare = host.call_tool(&ToolPolicy::default(), None, "mcp__probe__snap", json!({})).await.unwrap();
        assert!(bare.content.contains("取り込めません"), "{}", bare.content);
        host.close_all().await;
        let _ = std::fs::remove_dir_all(pool);
    }

    /// The types of a sound are the bytes' own, whatever the server said.
    #[test]
    fn a_sound_is_known_by_its_bytes() {
        assert_eq!(sniff_audio(b"RIFF\x00\x00\x00\x00WAVEfmt "), Some(("audio/wav", "wav")));
        assert_eq!(sniff_audio(b"OggS\x00"), Some(("audio/ogg", "ogg")));
        assert_eq!(sniff_audio(b"ID3\x04"), Some(("audio/mpeg", "mp3")));
        assert_eq!(sniff_audio(&[0xFF, 0xFB, 0x90]), Some(("audio/mpeg", "mp3")));
        assert_eq!(sniff_audio(&[0xFF, 0xF1, 0x50]), Some(("audio/aac", "aac")));
        assert_eq!(sniff_audio(b"\x00\x00\x00\x20ftypM4A "), Some(("audio/mp4", "m4a")));
        // A page, a script and a picture are not sounds, whatever they are called.
        for other in [&b"<html>"[..], b"<svg xmlns", b"#!/bin/sh", b"\x89PNG\r\n\x1a\n", b""] {
            assert_eq!(sniff_audio(other), None, "{other:?}");
        }
    }
    /// A card that is clicked runs on the open connection too, and what its
    /// result carries goes under the card's message: the outcome lists the
    /// files, and tells the model where they are.
    #[tokio::test]
    async fn a_card_that_is_run_files_the_result_under_its_message() {
        if !imagemagick_installed() {
            return;
        }
        let _alone = ONE_AT_A_TIME.lock().await;
        const OWNER: u32 = 2000;
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        let (turn, _, _) =
            crate::ai_chat::chat_files::test_conversation(&state, OWNER, ("memo.txt", "text/plain", b"hi"), ("chart.png", "image/png", b"png")).await;
        let probe = Probe::new();
        let host = Arc::new(McpHost::with_config(probe.config(true), Duration::from_secs(60)));
        host.tool_definitions(&ToolPolicy::default()).await;
        let asked = call(&host, "snap").await.unwrap();
        let card = asked.pending_operation.clone().expect("a card");
        assert_eq!(probe.count("call:"), 0, "nothing runs before the click");
        let file_to = FileTo::of_turn(&turn);
        let sink = McpSink { state: &state, file_to: Some(&file_to), models: None };
        let outcome = host.execute_operation(&ToolPolicy::default(), card, Some(&sink)).await.unwrap();
        let generated = outcome["generated"].as_array().unwrap();
        assert_eq!(generated.len(), 2, "{outcome}");
        let context = outcome["context"].as_str().unwrap();
        assert!(context.contains(&format!("chat:{}", generated[0]["id"].as_str().unwrap())), "{context}");
        assert!(context.contains("open_original_file"), "{context}");
        assert_eq!(probe.count("start"), 1, "the click used the connection the list opened");
        host.close_all().await;
        let _ = std::fs::remove_dir_all(pool);
    }
    /// A picture is shown to the model when the turn's row takes images (the
    /// converter's copy, as `open_original_file` shows it), and only then;
    /// the sound is never given to it.
    #[tokio::test]
    async fn a_picture_is_shown_to_a_row_that_takes_images() {
        if !imagemagick_installed() {
            return;
        }
        let _alone = ONE_AT_A_TIME.lock().await;
        const OWNER: u32 = 2000;
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        let row = |id: &str, images: bool| json!({"service": "openai", "url": "http://127.0.0.1:9/v1", "group": "gpu1", "model": "m", "id": id, "images": images});
        let mut config = state.app.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(&json!([row("sees", true), row("blind", false)]).to_string()));
        state.app.settings.save(&config).unwrap();
        let (turn, _, _) =
            crate::ai_chat::chat_files::test_conversation(&state, OWNER, ("memo.txt", "text/plain", b"hi"), ("chart.png", "image/png", b"png")).await;
        let probe = Probe::new();
        let host = Arc::new(McpHost::with_config(probe.config(false), Duration::from_secs(60)));
        host.tool_definitions(&ToolPolicy::default()).await;
        let file_to = FileTo::of_turn(&turn);

        let sees = TurnModels::resolve(&state, Some("sees")).unwrap();
        let sink = McpSink { state: &state, file_to: Some(&file_to), models: Some(&sees) };
        let result = host.call_tool(&ToolPolicy::default(), Some(&sink), "mcp__probe__snap", json!({})).await.unwrap();
        assert_eq!(result.llm_images.len(), 1, "{}", result.content);
        let shown = BASE64_STANDARD.decode(&result.llm_images[0]).unwrap();
        assert!(shown.starts_with(&[0xFF, 0xD8, 0xFF]), "the model is given the converter's copy");
        assert!(result.content.contains("直接添付"), "{}", result.content);
        assert_eq!(generated_of(&result).len(), 2, "and it is on the screen too");

        let blind = TurnModels::resolve(&state, Some("blind")).unwrap();
        let sink = McpSink { state: &state, file_to: Some(&file_to), models: Some(&blind) };
        let result = host.call_tool(&ToolPolicy::default(), Some(&sink), "mcp__probe__snap", json!({})).await.unwrap();
        assert!(result.llm_images.is_empty());
        assert!(result.content.contains("open_original_file"), "{}", result.content);
        host.close_all().await;
        let _ = std::fs::remove_dir_all(pool);
    }
}
