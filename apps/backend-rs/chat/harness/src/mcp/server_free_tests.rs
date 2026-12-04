use super::*;
use ai_host_contract::tool_policy::ToolPolicy;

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

    /// A turn's `builtin` that names an MCP tool alone reads it as the machine
    /// does (C2b): by the table of names the servers' lists made, else by
    /// the one configured server whose name reads as the name's server part.
    /// `server` and `メール` both read as `server`: a name the table does not
    /// hold is of neither, and `メール`'s suffixed name is `メール`'s; `My Docs`
    /// is found by its safe form; a name nobody has is unknown.
    #[tokio::test]
    async fn a_tools_public_name_is_read_as_the_machine_has_it() {
        let spec = json!({"command": "/bin/true"});
        let host = Arc::new(McpHost::with_config(json!({"mcpServers": {"server": spec, "メール": spec, "My Docs": spec}}), Duration::from_secs(60)));
        {
            let mut state = host.state.lock().await;
            state.cache_signature = host.config_signature(&host.load_config());
            state.cache_expires_at = Some(Instant::now() + Duration::from_secs(3600));
            for (name, server) in [("mcp__server__send", "server"), ("mcp__server__send__a1b2c3d4", "メール")] {
                state.tool_map.insert(name.to_string(), McpToolMapping { exposed_name: name.to_string(), server: server.to_string(), tool: "send".to_string(), kind: "tool".to_string(), require_approval: true, read_only: false });
            }
        }
        assert_eq!(host.tool_of("mcp__server__send").await, McpToolOf::Server("server".to_string()));
        assert_eq!(host.tool_of("mcp__server__send__a1b2c3d4").await, McpToolOf::Server("メール".to_string()));
        assert_eq!(host.tool_of("mcp__server__other").await, McpToolOf::Undecided, "server and メール both read as server");
        assert_eq!(host.tool_of("mcp__My_Docs__find").await, McpToolOf::Server("My Docs".to_string()));
        for unknown in ["mcp__nobody__x", "mcp__My_Docs__", "mcp____x", "mcp__docs", "find"] {
            assert_eq!(host.tool_of(unknown).await, McpToolOf::Unknown, "{unknown}");
        }
    }

    /// What a turn would be offered of the MCP servers, as their last list says
    /// it (C6's capabilities): what the policy takes out is not named, and an
    /// old list is answered at once, a new one fetched behind it (as `status`).
    #[tokio::test]
    async fn the_offered_names_are_the_last_lists_and_never_wait() {
        let spec = json!({"command": "/nonexistent/mcp-server"});
        let host = Arc::new(McpHost::with_config(json!({"mcpServers": {"docs": spec, "mail": spec}}), Duration::from_secs(60)));
        {
            let mut state = host.state.lock().await;
            state.cache_signature = host.config_signature(&host.load_config());
            state.cache_expires_at = Some(Instant::now() - Duration::from_secs(1));
            for (name, server) in [("mcp__docs__find", "docs"), ("mcp__mail__send", "mail")] {
                state.tools.push(json!({"name": name, "description": "x"}));
                state.tool_map.insert(name.to_string(), McpToolMapping { exposed_name: name.to_string(), server: server.to_string(), tool: "x".to_string(), kind: "tool".to_string(), require_approval: false, read_only: true });
            }
        }
        let policy = ToolPolicy { providers: [("mcp:docs".to_string(), true), ("mcp:mail".to_string(), false)].into(), tools: Default::default() };
        let started = Instant::now();
        assert_eq!(host.offered_names(&policy).await, ["mcp__docs__find"]);
        assert!(started.elapsed() < Duration::from_secs(1), "an old list is answered without waiting for the servers");
        let off = ToolPolicy { providers: policy.providers.clone(), tools: [("mcp__docs__find".to_string(), false)].into() };
        assert!(host.offered_names(&off).await.is_empty());
        let none = Arc::new(McpHost::with_config(json!({"mcpServers": {}}), Duration::from_secs(60)));
        assert!(none.offered_names(&ToolPolicy::default()).await.is_empty(), "no server, no list");
    }

    /// A sweep started behind an answer is one at a time: callers that find the
    /// list old while it runs start no other (the capabilities have no count of
    /// their own), and one may start again once it ended.
    #[tokio::test]
    async fn one_sweep_runs_behind_the_answers_at_a_time() {
        let host = Arc::new(McpHost::with_config(json!({"mcpServers": {"docs": {"command": "/nonexistent/mcp-server"}}}), Duration::from_secs(60)));
        assert!(host.spawn_refresh(), "the first starts one");
        for _ in 0..10 {
            assert!(!host.spawn_refresh(), "not while it runs");
            assert!(host.offered_names(&ToolPolicy::default()).await.is_empty());
        }
        let started = Instant::now();
        while host.refreshing.load(std::sync::atomic::Ordering::Acquire) {
            assert!(started.elapsed() < Duration::from_secs(30), "the sweep ended");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(host.spawn_refresh(), "and again once it ended");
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
            unattended: None,
            places: None,
        };
        assert_eq!(approval_key(&read), "mcp_call:fs/read");
        assert_eq!(policy.auto_reason(&approval_key(&read)), Some("always"));
        assert_eq!(policy.auto_reason(&approval_key(&send)), None);
        assert_eq!(policy.auto_reason(&approval_key(&also_read)), None);
        // A page that still sends the bare kind allows nothing.
        let old_page = ApprovalPolicy {
            full_access: false,
            auto_kinds: ["mcp_call".to_string()].into_iter().collect(),
            unattended: None,
            places: None,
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

    /// The lease of `spec` as root (none otherwise).
    fn lease_of(spec: &McpServerSpec) -> Option<Lease> {
        Lease::take(&ai_chat_base::confine::MCP, &spec.name).unwrap()
    }

    /// A server of a name of its own, which the tests that run side by side
    /// do not share.
    fn named(command: &str, args: Value) -> McpServerSpec {
        McpServerSpec::from_value(&format!("probe-{}", uuid::Uuid::new_v4().simple()), &json!({"command": command, "args": args})).unwrap()
    }

    /// SC-60, RS5: as root, a stdio server runs as the uid of its own, in a
    /// group of its own alone, with no new privileges and the converters'
    /// filter and limits, in its own home, and with no descriptor of the
    /// backend's; root's environment and files are out of its reach.
    #[test]
    fn a_stdio_server_does_not_run_as_root() {
        let spec = named(
            "/bin/sh",
            json!(["-c", "id -u; id -G; echo $HOME; grep NoNewPrivs /proc/self/status; pwd; ls /proc/$$/fd | tr '\\n' ' '; echo; grep '^Seccomp:' /proc/self/status; grep 'Max processes' /proc/self/limits | tr -s ' '; grep 'Max core' /proc/self/limits | tr -s ' '"]),
        );
        let lease = lease_of(&spec);
        let (command, args) = stdio_launch_taking_out(&spec, rag_core::env::environment_names(), lease.as_ref()).unwrap();
        // A shell first, which closes the standard error (N1) and starts `env`, whoever this is (SD-64);
        // `setpriv` after it as root.
        assert!(command.ends_with("sh"), "{command}");
        assert_eq!(args[1], STDIO_FIRST, "{args:?}");
        assert!(args[3].ends_with("env"), "{args:?}");
        let Some(lease) = lease else {
            assert!(!args.iter().any(|arg| arg.ends_with("setpriv")), "nobody to become: {args:?}");
            return;
        };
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
        assert_eq!(lines[0], lease.uid().to_string(), "{printed}");
        assert_eq!(lines[1], lease.gid().to_string(), "no other group: {printed}");
        assert!(ai_chat_base::confine::MCP.is_pool_uid(lease.uid()));
        assert_eq!(lines[2], lease.home().to_string_lossy());
        assert!(lines[3].ends_with("\t1"), "no new privileges: {printed}");
        assert_eq!(lines[4], lease.home().to_string_lossy(), "not the backend's directory: {printed}");
        // Nothing of the backend's but the three it is given: everything
        // the backend opens is close-on-exec (Rust's default), and the
        // transport has no way to close the rest.
        assert_eq!(lines[5].trim(), "0 1 2", "descriptors: {printed}");
        assert!(lines[6].ends_with("\t2"), "the converters' filter is in force (mode 2): {printed}");
        assert!(lines[7].contains("1024 1024"), "the process limit: {printed}");
        assert!(lines[8].contains("0 0"), "no core dump: {printed}");
    }

    /// SE-41: as root, a stdio server has a `/dev` of its own, which holds
    /// only what every tool needs (null, zero, full, random, urandom, tty,
    /// the links for the descriptors, and a `/dev/shm` that is its alone), not
    /// the GPU's nodes (`/dev/dri`, `/dev/nvidia*`, `/dev/kfd`) that the setup
    /// makes world-writable and that the server's lack of groups does not
    /// close, nor the rest of the container's; and it is in mount and IPC
    /// namespaces of its own, which go with it. (As `PrivateDevices=yes`
    /// gives a unit.)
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
        let marker = format!("ai-chat-se41-{}", uuid::Uuid::new_v4());
        let spec = named(
            "/bin/sh",
            json!(["-c", format!(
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
            )]),
        );
        let lease = lease_of(&spec);
        let (command, args) = stdio_launch_taking_out(&spec, rag_core::env::environment_names(), lease.as_ref()).unwrap();
        let output = std::process::Command::new(&command).args(&args).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        let printed = String::from_utf8_lossy(&output.stdout).to_string();
        let parts: Vec<&str> = printed.split("---\n").collect();
        assert_eq!(parts.len(), 3, "{printed}");
        let names: Vec<&str> = parts[0].lines().collect();
        // `.seccomp` is the filter the launch put there for `setpriv` to load.
        let allowed = ["null", "zero", "full", "random", "urandom", "tty", "fd", "stdin", "stdout", "stderr", "shm", "pts", "ptmx", ".seccomp"];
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
        assert!(!std::path::Path::new("/dev/.seccomp").exists(), "the filter is in the server's /dev, not the container's");
        // (Another test's server may be putting its own together as this one
        // looks: wait for those to be done.)
        let left = || -> Vec<_> { std::fs::read_dir("/var/tmp/rag-system-confine-test").into_iter().flatten().flatten().filter(|entry| entry.file_name().to_string_lossy().starts_with("confine-dev.")).collect() };
        for _ in 0..50 {
            if left().is_empty() {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        assert!(left().is_empty(), "left in the place of the claims: {:?}", left());
    }

    /// SD-64: as root, the environment is emptied before the uid changes:
    /// the process that runs `setpriv` has none of the backend's keys, so
    /// none is ever in the `/proc/<pid>/environ` of a process of the server's
    /// uid. The launch is run with `setpriv` and its options taken out and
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
        const KEY: &str = "AI_CHAT_TEST_SD64_INTERNAL_TOKEN";
        let spec = McpServerSpec::from_value(&format!("probe-{}", uuid::Uuid::new_v4().simple()), &json!({"command": "/bin/true", "env": {"MCP_SERVER_KEY": "its-own-key"}})).unwrap();
        let lease = lease_of(&spec).unwrap();
        let mut names = rag_core::env::environment_names();
        names.push(KEY.to_string());
        let (command, mut args) = stdio_launch_taking_out(&spec, names, Some(&lease)).unwrap();
        let at = args.iter().position(|arg| arg.ends_with("setpriv")).expect("setpriv is in the launch");
        // setpriv, its five options and the `--`, then the server: the
        // server's place is the printed environment.
        args.splice(at..at + 7, ["/usr/bin/env".to_string()]);
        args.truncate(at + 1);
        let output = std::process::Command::new(&command).envs(launch_environment(&spec, true)).env(KEY, "sd64-key-value").args(&args).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        let seen = String::from_utf8_lossy(&output.stdout);
        assert!(!seen.contains("sd64-key-value") && !seen.contains("AI_CHAT_TEST_SD64"), "the process that changes the user held the key: {seen}");
        // The definition's variable is there, under the name it travels by, and not under its own.
        assert!(seen.contains("AI_CHAT_MCP_ENV_MCP_SERVER_KEY=its-own-key"), "{seen}");
        assert!(!seen.lines().any(|line| line.starts_with("MCP_SERVER_KEY=")), "a definition's variable reached the root stage by its own name: {seen}");
        assert!(seen.lines().any(|line| line == format!("PATH={STDIO_ROOT_PATH}")), "{seen}");
        for told in ["CONFINE_SECCOMP", "CONFINE_RUN_DIR", "CONFINE_CGROUP", "CONFINE_HIDE"] {
            assert!(!seen.contains(told), "the server is told {told}: {seen}");
        }
    }

    /// RS5: each stdio server has a uid of its own, and the servers of one
    /// name share it (what runs it twice at once is one server's); a server
    /// that is not stdio has none. What each leaves running is killed when the
    /// last that holds it is dropped (the kill itself is `confine`'s test).
    #[test]
    fn each_server_has_a_uid_of_its_own() {
        // SAFETY: no arguments.
        if unsafe { libc::geteuid() } != 0 {
            return;
        }
        let (one, two) = (named("/bin/true", json!([])), named("/bin/true", json!([])));
        let sse = McpServerSpec::from_value("remote", &json!({"transport": "sse", "url": "http://127.0.0.1:1/sse"})).unwrap();
        let (first, again, other, not_stdio) =
            (StdioRun::begin(&one).unwrap(), StdioRun::begin(&one).unwrap(), StdioRun::begin(&two).unwrap(), StdioRun::begin(&sse).unwrap());
        assert!(first.uid().is_some());
        assert_eq!(first.uid(), again.uid(), "one server, one uid");
        assert_ne!(first.uid(), other.uid(), "two servers, two uids");
        assert_eq!(not_stdio.uid(), None, "an HTTP server is no child of ours");
    }

    /// SD-64, RS5: the kill of a uid takes every process of it, the ones that left
    /// their process group too, and no one else's.
    #[test]
    fn the_sweep_kills_what_a_user_left_and_nothing_else() {
        // SAFETY: no arguments.
        if unsafe { libc::geteuid() } != 0 {
            return;
        }
        let user = users::get_user_by_name("games").or_else(|| users::get_user_by_name("lp")).expect("a spare user");
        let (uid, gid) = (user.uid(), user.primary_group_id());
        let pid_file = std::env::temp_dir().join(format!("ai-chat-sd64-{}", uuid::Uuid::new_v4()));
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
        ai_chat_base::confine::sweep_uid(uid, gid);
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
        rag_core::env::set_for_test("AI_CHAT_TEST_SR69_INTERNAL_TOKEN", Some("full-access-secret"));
        let spec = McpServerSpec::from_value(
            &format!("probe-{}", uuid::Uuid::new_v4().simple()),
            &json!({
                "command": "/bin/sh",
                "args": ["-c", "env"],
                "env": {"MCP_SERVER_KEY": "its-own-key"},
            }),
        )
        .unwrap();
        let lease = lease_of(&spec);
        let before = rag_core::env::environment_names();
        let (command, args) = stdio_launch_taking_out(&spec, rag_core::env::environment_names(), lease.as_ref()).unwrap();
        assert!(!args.iter().any(|arg| arg.contains("its-own-key")), "values stay off the command line: {args:?}");
        let output = std::process::Command::new(&command)
            .envs(launch_environment(&spec, lease.is_some()))
            .args(&args)
            .output()
            .unwrap();
        rag_core::env::set_for_test("AI_CHAT_TEST_SR69_INTERNAL_TOKEN", None);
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

    use crate::testing::probe::{alive, call, Probe};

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
        let pid = probe.pids()[0];
        host.close_all().await;
        for _ in 0..50 {
            if !alive(pid) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert!(!alive(pid), "closing the host leaves the server running");
    }

    /// RS5's review: the MCP library's own HTTP clients (`rust_mcp_transport` takes no client from
    /// the caller) go through the proxy the process's environment names, and an HTTP or SSE server
    /// is connected only where it does (`library_proxy_problem`). A proxy that is not the egress
    /// proxy is set up here, and the library's client is run once for each of the transports and
    /// for `http` and `https`: the proxy is what it reaches, with the request or the `CONNECT`. A
    /// version of the library or of what it reads the environment with that stopped doing so would
    /// fail this, and not go out silently.
    #[tokio::test]
    async fn the_librarys_http_clients_go_through_the_environments_proxy() {
        let _alone = ONE_AT_A_TIME.lock().await;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let recorded = seen.clone();
        let accepting = tokio::spawn(async move {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            while let Ok((mut stream, _)) = listener.accept().await {
                let recorded = recorded.clone();
                tokio::spawn(async move {
                    let mut head = Vec::new();
                    let mut byte = [0u8; 1];
                    while head.len() < 4096 && !head.ends_with(b"\n") {
                        if stream.read(&mut byte).await.unwrap_or(0) == 0 {
                            break;
                        }
                        head.push(byte[0]);
                    }
                    recorded.lock().unwrap().push(String::from_utf8_lossy(&head).trim().to_string());
                    let _ = stream.write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
                });
            }
        });
        let proxy = format!("http://127.0.0.1:{port}");
        for name in ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"] {
            rag_core::env::set_for_test(name, Some(&proxy));
        }
        for name in ["NO_PROXY", "no_proxy", "REQUEST_METHOD"] {
            rag_core::env::set_for_test(name, None);
        }
        let deployment = crate::deployment::FixedDeployment::default();
        for (transport, url) in [
            ("streamable_http", "http://mcp.rs5-test.invalid/mcp"),
            ("streamable_http", "https://mcp.rs5-test.invalid/mcp"),
            ("sse", "http://mcp.rs5-test.invalid/sse"),
            ("sse", "https://mcp.rs5-test.invalid/sse"),
        ] {
            let spec = McpServerSpec::from_value("remote", &json!({"transport": transport, "url": url})).unwrap();
            let tried = tokio::time::timeout(Duration::from_secs(30), connect(&spec, spec.to_value().to_string(), &deployment)).await;
            assert!(matches!(tried, Ok(Err(_))), "{transport} {url}: a proxy that refuses everything cannot have been answered by a server");
        }
        for name in ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"] {
            rag_core::env::set_for_test(name, None);
        }
        accepting.abort();
        let lines = seen.lock().unwrap().clone();
        let reached = |prefix: &str| lines.iter().any(|line| line.starts_with(prefix));
        assert!(reached("POST http://mcp.rs5-test.invalid/mcp"), "{lines:?}");
        assert!(reached("CONNECT mcp.rs5-test.invalid:443"), "{lines:?}");
        assert!(reached("GET http://mcp.rs5-test.invalid/sse"), "the SSE client: {lines:?}");
        assert!(lines.iter().all(|line| line.contains("mcp.rs5-test.invalid")), "something else went to the proxy, or something went round it: {lines:?}");
    }


    /// The code is decided from the type of the error, not from its words.
    #[test]
    fn a_failure_has_the_code_of_the_kind_of_error() {
        use reqwest::StatusCode;
        let transport = |error: TransportError| McpSdkError::Transport(error);
        assert_eq!(classify_sdk_error(&transport(TransportError::Http(StatusCode::UNAUTHORIZED)), false), McpFailureCode::Unauthorized);
        assert_eq!(classify_sdk_error(&transport(TransportError::Http(StatusCode::FORBIDDEN)), false), McpFailureCode::Unauthorized);
        assert_eq!(classify_sdk_error(&transport(TransportError::Http(StatusCode::BAD_GATEWAY)), false), McpFailureCode::Unreachable);
        assert_eq!(classify_sdk_error(&transport(TransportError::FailedToOpenSSEStream("x".to_string())), false), McpFailureCode::Unreachable);
        assert_eq!(classify_sdk_error(&transport(TransportError::ShutdownTimeout), true), McpFailureCode::Timeout);
        assert_eq!(classify_sdk_error(&transport(TransportError::Io(std::io::Error::from(std::io::ErrorKind::NotFound))), true), McpFailureCode::NotStarted);
        assert_eq!(classify_sdk_error(&transport(TransportError::Io(std::io::Error::from(std::io::ErrorKind::ConnectionRefused))), false), McpFailureCode::Unreachable);
        assert_eq!(classify_sdk_error(&transport(TransportError::ProcessError("exit 1".to_string())), true), McpFailureCode::NotStarted);
        assert_eq!(classify_sdk_error(&transport(TransportError::UnexpectedContentType("text/html".to_string())), false), McpFailureCode::Protocol);
        assert_eq!(classify_sdk_error(&McpSdkError::Io(std::io::Error::from(std::io::ErrorKind::NotFound)), true), McpFailureCode::NotStarted);
        // The wire names are what the screen words.
        let names: Vec<String> = McpFailureCode::ALL.iter().map(|code| serde_json::to_value(code).unwrap().as_str().unwrap().to_string()).collect();
        assert_eq!(names, ["invalid", "blocked", "not_started", "unreachable", "timeout", "unauthorized", "protocol"]);
    }

    /// RS5's second review (N6): `connect` asks the check of the process's environment before it starts an HTTP or
    /// SSE server, and an answer of a problem is the server not being started; a stdio server is not asked.
    #[tokio::test]
    async fn an_http_server_is_not_connected_where_the_environment_has_a_problem() {
        let deployment = crate::deployment::FixedDeployment::default();
        let http = McpServerSpec::from_value("remote", &json!({"transport": "streamable_http", "url": "http://mcp.rs5-test.invalid/mcp"})).unwrap();
        let refused = connect_with(&http, "s".to_string(), &deployment, &|| Some("HTTPS_PROXY is wrong".to_string())).await;
        let error = refused.err().expect("a server that the environment would send past the proxy was connected");
        assert!(error.message.contains("is not connected: HTTPS_PROXY is wrong"), "{error}");
        assert_eq!(error.code, McpFailureCode::Blocked);
        // No problem: it goes on, and fails only for there being no such server (and no proxy that reaches it).
        let tried = tokio::time::timeout(Duration::from_secs(30), connect_with(&http, "s".to_string(), &deployment, &|| None)).await.expect("it ended");
        assert!(tried.err().is_some_and(|error| !error.message.contains("is not connected")), "the check was asked though it said there was no problem");
        // A stdio server is never asked (its environment is its own).
        let stdio = McpServerSpec::from_value("local", &json!({"command": "/bin/true"})).unwrap();
        let asked = std::sync::atomic::AtomicBool::new(false);
        let _ = connect_with(&stdio, "s".to_string(), &deployment, &|| {
            asked.store(true, std::sync::atomic::Ordering::SeqCst);
            Some("x".to_string())
        })
        .await;
        assert!(!asked.load(std::sync::atomic::Ordering::SeqCst), "a stdio server was asked about the library's proxy");
    }

    /// CPU time (user + system, in clock ticks) of the calling thread.
    fn thread_cpu_ticks() -> u64 {
        let stat = std::fs::read_to_string("/proc/thread-self/stat").unwrap();
        // After the command's name (which may hold spaces) in parentheses: state is field 3; utime and stime are 14 and 15.
        let rest = &stat[stat.rfind(')').unwrap() + 2..];
        let fields: Vec<&str> = rest.split_whitespace().collect();
        fields[11].parse::<u64>().unwrap() + fields[12].parse::<u64>().unwrap()
    }

    /// RS5's second review (N1): an open stdio connection costs the chat server no CPU while it is idle.
    /// `rust-mcp-sdk` 0.10.0 reads the server's standard error in a loop whose other branch is
    /// `transport.is_shut_down()`, which is false at once: while the pipe is open and silent, the loop
    /// is taken round for ever and the task takes a whole core (about 1 core for each connection, 3 for
    /// five). Only an end of file ends the loop, so the launch's very first process closes the pipe's
    /// write end for good (it redirects its standard error before it starts anything, and
    /// nothing after it has the pipe). A current-thread runtime runs the library's tasks on this test's thread:
    /// its CPU time is the library's.
    #[tokio::test]
    async fn an_idle_connection_takes_no_cpu_of_the_chat_server() {
        let _alone = ONE_AT_A_TIME.lock().await;
        let probe = Probe::new();
        let host = Arc::new(McpHost::with_config(probe.config(false), Duration::from_secs(60)));
        host.tool_definitions(&ToolPolicy::default()).await;
        assert_eq!(probe.count("start"), 1, "{:?}", probe.lines());
        // Let what follows the start settle, then look at three idle seconds.
        tokio::time::sleep(Duration::from_millis(500)).await;
        let before = thread_cpu_ticks();
        tokio::time::sleep(Duration::from_secs(3)).await;
        let used = thread_cpu_ticks() - before;
        host.close_all().await;
        // 100 ticks a second: three idle seconds of a connection with nothing the matter are a few ticks;
        // the loop took about 300.
        assert!(used < 30, "an idle stdio connection used {used} ticks of CPU in 3 seconds");
    }

    /// The ids of the processes that run as `uid`.
    fn processes_of(uid: u32) -> Vec<i32> {
        let mut found = Vec::new();
        for entry in std::fs::read_dir("/proc").unwrap().flatten() {
            let Ok(pid) = entry.file_name().to_string_lossy().parse::<i32>() else { continue };
            let Ok(status) = std::fs::read_to_string(entry.path().join("status")) else { continue };
            let owner = status.lines().find_map(|line| line.strip_prefix("Uid:")).and_then(|ids| ids.split_whitespace().next()?.parse::<u32>().ok());
            if owner == Some(uid) {
                found.push(pid);
            }
        }
        found
    }

    /// RS5: a server with `network = true` is sent through the egress proxy by
    /// its environment, and one without is told of none; an HTTP-less probe
    /// never has the backend's own proxy variables.
    #[tokio::test]
    async fn a_server_is_sent_through_the_proxy_only_when_it_may_reach_the_web() {
        let _alone = ONE_AT_A_TIME.lock().await;
        // The chat server's own environment has the variable (the unit sets it, for the
        // MCP library's clients): a server is not given that one, but its own.
        rag_core::env::set_for_test("HTTPS_PROXY", Some("http://127.0.0.1:9"));
        // A deployment that names the process's variables, as the chat server's does
        // (`env -u`): the one that was set is taken out of every server's, and a server
        // with `network = true` is given its own.
        let host_for = |servers: Value| {
            let deployment = crate::deployment::FixedDeployment {
                mcp_enabled: true,
                mcp_servers: servers,
                environment_names: rag_core::env::environment_names(),
                ..crate::deployment::FixedDeployment::default()
            };
            Arc::new(McpHost::new(Arc::new(deployment)))
        };
        let open = Probe::new();
        let host = host_for(open.networked("probe"));
        host.tool_definitions(&ToolPolicy::default()).await;
        let told = open.proxy().expect("the server started");
        assert!(told.starts_with("http://127.0.0.1:") && told != "http://127.0.0.1:9", "the server was given the chat server's own proxy variable, or none: {told}");
        host.close_all().await;
        // A definition that names its own proxy does not get past the one the firewall allows.
        let mut wide = open.networked("probe");
        wide["mcpServers"]["probe"]["env"] = json!({"HTTPS_PROXY": "http://127.0.0.1:1"});
        std::fs::remove_file(open.dir.join("log")).unwrap();
        let host = host_for(wide);
        host.tool_definitions(&ToolPolicy::default()).await;
        let told = open.proxy().expect("the server started");
        assert!(told.starts_with("http://127.0.0.1:") && told != "http://127.0.0.1:1", "the definition's proxy variable won over ours: {told}");
        host.close_all().await;
        let shut = Probe::new();
        let host = host_for(shut.config(false));
        host.tool_definitions(&ToolPolicy::default()).await;
        assert_eq!(shut.proxy().as_deref(), Some(""), "a server with no network is sent nowhere: {:?}", shut.lines());
        host.close_all().await;
        rag_core::env::set_for_test("HTTPS_PROXY", None);
    }

    /// RS5: a server's life is the connection's: while it is open, its uid has
    /// processes, one that is its own (a pool uid as root); when the connection
    /// is closed and dropped, no process of the uid is left, the ones it started
    /// and let loose included, and a new one has the same uid.
    #[tokio::test]
    async fn stopping_a_server_takes_its_processes_with_it() {
        // SAFETY: no arguments.
        if unsafe { libc::geteuid() } != 0 {
            return;
        }
        let _alone = ONE_AT_A_TIME.lock().await;
        let probe = Probe::new();
        let spec = McpServerSpec::from_value("probe", &probe.config(false)["mcpServers"]["probe"]).unwrap();
        let deployment = crate::deployment::FixedDeployment::default();
        let connection = connect(&spec, spec.to_value().to_string(), &deployment).await.unwrap();
        let uid = connection._run.uid().expect("a stdio server as root has a uid of its own");
        assert!(ai_chat_base::confine::MCP.is_pool_uid(uid));
        assert_eq!(probe.uid(), Some(uid), "the server ran as it: {:?}", probe.lines());
        assert!(!processes_of(uid).is_empty());
        // A process the server leaves running on its own (here: started by the test as the uid).
        let released = std::process::Command::new("/usr/bin/setpriv")
            .args([&format!("--reuid={uid}"), &format!("--regid={uid}"), "--clear-groups", "--", "/bin/sh", "-c", "setsid sleep 60 > /dev/null 2>&1 < /dev/null &"])
            .status()
            .unwrap();
        assert!(released.success());
        connection.close().await;
        drop(connection);
        for _ in 0..50 {
            if processes_of(uid).is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert_eq!(processes_of(uid), Vec::<i32>::new(), "what the server left is killed with it");
        let again = connect(&spec, spec.to_value().to_string(), &deployment).await.unwrap();
        assert_eq!(again._run.uid(), Some(uid), "the uid stays with the server's home");
        again.close().await;
    }

    /// RS5: servers do not read each other's homes, and one that is told it has
    /// no network cannot reach a listener of the host's loopback.
    #[test]
    fn servers_do_not_read_each_other_and_one_without_network_reaches_nothing() {
        // SAFETY: no arguments.
        if unsafe { libc::geteuid() } != 0 {
            return;
        }
        let unique = || format!("probe-{}", uuid::Uuid::new_v4().simple());
        let (one, two) = (
            McpServerSpec::from_value(&unique(), &json!({"command": "/bin/sh"})).unwrap(),
            McpServerSpec::from_value(&unique(), &json!({"command": "/bin/sh"})).unwrap(),
        );
        let (a, b) = (lease_of_server(&one), lease_of_server(&two));
        let marker = a.home().join("secret");
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let script = |body: String| McpServerSpec::from_value(&one.name, &json!({"command": "/bin/sh", "args": ["-c", body]})).unwrap();
        let run = |spec: &McpServerSpec, lease: &Lease| {
            let (command, args) = stdio_launch(spec, rag_core::env::environment_names(), &[], Some(lease)).unwrap();
            let output = std::process::Command::new(command).args(args).output().unwrap();
            (output.status.success(), String::from_utf8_lossy(&output.stdout).to_string(), String::from_utf8_lossy(&output.stderr).to_string())
        };
        // The first writes in its home (mode 600), as it would.
        let (ok, _, error) = run(&script(format!("echo hidden > {}; chmod 600 {}", marker.display(), marker.display())), &a);
        assert!(ok, "{error}");
        let mut as_two = McpServerSpec::from_value(&two.name, &json!({"command": "/bin/sh"})).unwrap();
        as_two.args = vec![
            "-c".to_string(),
            format!(
                "cat {marker} 2>/dev/null && echo READ-IT; ls {home} 2>/dev/null && echo LISTED-IT; ls {homes} 2>/dev/null | head -1; echo ---; \
                 python3 -c 'import socket,sys; s=socket.socket(); s.settimeout(2); s.connect((\"127.0.0.1\", {port})); print(\"CONNECTED\")' 2>&1 | tail -1",
                marker = marker.display(),
                home = a.home().display(),
                homes = a.home().parent().unwrap().display(),
            ),
        ];
        let (ok, out, error) = run(&as_two, &b);
        assert!(ok, "{error}");
        assert!(!out.contains("READ-IT") && !out.contains("hidden"), "another server's file was read: {out}");
        assert!(!out.contains("LISTED-IT"), "another server's home was listed: {out}");
        let (before, after) = out.split_once("---").unwrap();
        assert_eq!(before.trim(), "", "the homes' directory is not listed: {out}");
        assert!(!after.contains("CONNECTED"), "a server with no network reached the host's loopback: {out}");
        drop(listener);
        for lease in [&a, &b] {
            let _ = std::fs::remove_dir_all(lease.home());
        }
    }

    fn lease_of_server(spec: &McpServerSpec) -> Lease {
        Lease::take(&ai_chat_base::confine::MCP, &spec.name).unwrap().expect("root has leases")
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
}

/// What of an MCP server's result is filed in the conversation: the
/// pictures go through the converter and the files' store of the app that
/// runs the loop (here, made up: `FakeImages`, `MemoryFiles`).
mod filing_tests {
    use super::*;
    use crate::testing::probe::{call, Probe};
    use crate::testing::test_chat_with_images;

    static ONE_AT_A_TIME: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    /// A tool's picture and sound are filed in the conversation, the picture
    /// as the converter's copy and not the server's bytes, and the sound under
    /// the type its bytes say; the raw result carries no base64, the model is
    /// told where they are, and a picture that does not convert is left out.
    #[tokio::test]
    async fn a_pictures_and_sounds_of_a_result_are_filed_in_the_conversation() {
        let _alone = ONE_AT_A_TIME.lock().await;
        let chat = test_chat_with_images();
        let state = chat.context.clone();
        let turn = TurnRecord { session_id: "s1".to_string(), assistant_message_id: "m1".to_string() };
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
        let stored = |file: &Value| chat.files.bytes_of(&turn.session_id, file["id"].as_str().unwrap()).expect("filed");
        // A tool's file id, which the screen takes in once (chat-http-request-files-2026-11-30.md).
        assert!(files.iter().all(|file| file["id"].as_str().is_some_and(|id| id.starts_with("file_"))), "{files:?}");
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
        let _alone = ONE_AT_A_TIME.lock().await;
        let chat = test_chat_with_images();
        let state = chat.context.clone();
        let turn = TurnRecord { session_id: "s1".to_string(), assistant_message_id: "m1".to_string() };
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
    }
    /// A picture is shown to the model when the turn's row takes images (the
    /// converter's copy, as `open_original_file` shows it), and only then;
    /// the sound is never given to it.
    #[tokio::test]
    async fn a_picture_is_shown_to_a_row_that_takes_images() {
        let _alone = ONE_AT_A_TIME.lock().await;
        let chat = test_chat_with_images();
        let state = chat.context.clone();
        let row = |id: &str, images: bool| json!({"service": "openai", "url": "http://127.0.0.1:9/v1", "group": "gpu1", "model": "m", "id": id, "images": images});
        chat.settings.edit(|layer| layer.llm_rows = Some(crate::testing::rows_of(json!([row("sees", true), row("blind", false)]))));
        let turn = TurnRecord { session_id: "s1".to_string(), assistant_message_id: "m1".to_string() };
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
    }
}
