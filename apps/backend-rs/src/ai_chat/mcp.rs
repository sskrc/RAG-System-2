use super::*;
use crate::common::env::{env_optional_f64, env_optional_string, env_string};
use sha1::{Digest, Sha1};


/// Whether the chat may start MCP servers at all (`AI_MCP_ENABLED`, on
/// unless turned off). The built-in web search has its own switch.
pub(super) fn mcp_enabled() -> bool {
    env_opt_out("AI_MCP_ENABLED")
}

/// The MCP host's state for `/ai/status` and the chat's metadata
/// (security-review-2026-10-06.md SR-24). Everyone gets the server names, the
/// counts and the errors, with the URLs in them taken out. The servers'
/// definitions (command, args, env, url, headers), where an admin may have
/// put a connection string or a key under any name, go to an admin only:
/// hiding values by their key's name left `args` and URLs in plain view.
pub(super) async fn mcp_host_status(host: &Arc<McpHost>, admin: bool) -> Value {
    host.status(admin).await
}

fn mcp_structured_content(raw: &Value, structured: Option<Map<String, Value>>) -> Option<Value> {
    structured.map(Value::Object).or_else(|| {
        raw.get("structuredContent")
            .or_else(|| raw.get("structured_content"))
            .and_then(Value::as_object)
            .cloned()
            .map(Value::Object)
    })
}

fn mcp_tool_content(content_parts: &[String], structured: Option<&Value>, raw: &Value) -> String {
    let content = content_parts.join("\n").trim().to_string();
    if !content.is_empty() {
        return content;
    }
    if let Some(summary) = structured
        .and_then(|value| value.get("summary"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
    {
        return summary.to_string();
    }
    if let Some(structured) = structured {
        if !structured.is_null() {
            return serde_json::to_string_pretty(structured)
                .unwrap_or_else(|_| "MCP tool completed.".to_string());
        }
    }
    serde_json::to_string_pretty(raw).unwrap_or_else(|_| "MCP tool completed.".to_string())
}

fn mcp_clean_text(value: Option<&Value>, limit: usize) -> String {
    let Some(value) = value else {
        return String::new();
    };
    let text = match value {
        Value::String(text) => text.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    };
    trim_text(&normalize_whitespace(&text), limit)
}

fn mcp_field_any(obj: &Map<String, Value>, keys: &[&str], limit: usize) -> String {
    keys.iter()
        .find_map(|key| {
            let text = mcp_clean_text(obj.get(*key), limit);
            if text.is_empty() {
                None
            } else {
                Some(text)
            }
        })
        .unwrap_or_default()
}

pub(super) fn mcp_visible_images(structured: Option<&Value>) -> Vec<Value> {
    let Some(images) = structured
        .and_then(|value| value.get("images"))
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };

    let mut visible = Vec::new();
    let mut seen = HashSet::new();
    for image in images {
        let Some(obj) = image.as_object() else {
            continue;
        };
        let image_url = mcp_field_any(
            obj,
            &["image_url", "img_src", "thumbnail_url", "thumbnail"],
            500,
        );
        let thumbnail_url = mcp_field_any(obj, &["thumbnail_url", "thumbnail"], 500);
        let page_url = mcp_field_any(obj, &["page_url", "url"], 500);
        if image_url.is_empty() && thumbnail_url.is_empty() {
            continue;
        }

        let key = if !image_url.is_empty() {
            image_url.clone()
        } else if !thumbnail_url.is_empty() {
            thumbnail_url.clone()
        } else {
            page_url.clone()
        };
        if !seen.insert(key) {
            continue;
        }

        let final_image_url = if image_url.is_empty() {
            thumbnail_url.clone()
        } else {
            image_url.clone()
        };
        let final_thumbnail_url = if thumbnail_url.is_empty() {
            final_image_url.clone()
        } else {
            thumbnail_url
        };
        let mut item = Map::new();
        item.insert(
            "title".to_string(),
            Value::String(mcp_field_any(obj, &["title", "label"], 160)),
        );
        item.insert("image_url".to_string(), Value::String(final_image_url));
        item.insert(
            "thumbnail_url".to_string(),
            Value::String(final_thumbnail_url),
        );
        if !page_url.is_empty() {
            item.insert("page_url".to_string(), Value::String(page_url));
        }
        let engine = mcp_field_any(obj, &["engine"], 40);
        if !engine.is_empty() {
            item.insert("engine".to_string(), Value::String(engine));
        }
        let category = mcp_field_any(obj, &["category"], 40);
        if !category.is_empty() {
            item.insert("category".to_string(), Value::String(category));
        }
        visible.push(Value::Object(item));
        if visible.len() >= 12 {
            break;
        }
    }
    visible
}

#[derive(Debug, Clone)]
struct McpServerSpec {
    name: String,
    transport: String,
    command: String,
    args: Vec<String>,
    env: HashMap<String, String>,
    url: String,
    headers: HashMap<String, String>,
    allow_tools: HashSet<String>,
    deny_tools: HashSet<String>,
    expose_resources: bool,
    expose_prompts: bool,
    require_approval: bool,
    /// Tools (by the server's name for them, meta-tools included) that run
    /// without a card although the server asks for one.
    auto_approve: HashSet<String>,
}

impl McpServerSpec {
    /// Whether a call of `tool` waits for the user's card. Every MCP tool
    /// does unless the admin's definition lets it go: with no
    /// `requireApproval` it ran at once, and a prompt injection could send
    /// what the chat had read through any tool the server has
    /// (security-review-2026-10-07.md SC-19).
    fn requires_approval(&self, tool: &str) -> bool {
        self.require_approval && !self.auto_approve.contains(tool)
    }

    fn from_value(server_name: &str, spec: &Value) -> Option<Self> {
        let obj = spec.as_object()?;
        if obj.get("enabled").and_then(Value::as_bool) == Some(false)
            || obj.get("disabled").and_then(Value::as_bool) == Some(true)
        {
            return None;
        }

        let url = field_str(spec, "url")
            .or_else(|| field_str(spec, "endpoint"))
            .unwrap_or("")
            .to_string();
        let mut transport = field_str(spec, "transport")
            .map(str::to_string)
            .unwrap_or_else(|| {
                if url.is_empty() {
                    "stdio".to_string()
                } else {
                    "streamable_http".to_string()
                }
            })
            .replace('-', "_")
            .to_lowercase();
        if transport == "http" {
            transport = "streamable_http".to_string();
        }
        if !matches!(transport.as_str(), "stdio" | "streamable_http" | "sse") {
            return None;
        }

        let command = field_str(spec, "command").unwrap_or("").to_string();
        if transport == "stdio" && command.is_empty() {
            return None;
        }
        if matches!(transport.as_str(), "streamable_http" | "sse") && url.is_empty() {
            return None;
        }

        let allow_tools = value_string_list(
            obj.get("allowTools")
                .or_else(|| obj.get("allow_tools"))
                .or_else(|| obj.get("tools")),
        )
        .into_iter()
        .collect::<HashSet<_>>();
        let deny_tools = value_string_list(obj.get("denyTools").or_else(|| obj.get("deny_tools")))
            .into_iter()
            .collect::<HashSet<_>>();

        Some(Self {
            name: server_name.to_string(),
            transport,
            command,
            args: value_string_list(obj.get("args")),
            env: value_string_map(obj.get("env")),
            url,
            headers: value_string_map(obj.get("headers")),
            allow_tools,
            deny_tools,
            expose_resources: obj
                .get("exposeResources")
                .or_else(|| obj.get("expose_resources"))
                .and_then(Value::as_bool)
                .unwrap_or(true),
            expose_prompts: obj
                .get("exposePrompts")
                .or_else(|| obj.get("expose_prompts"))
                .and_then(Value::as_bool)
                .unwrap_or(true),
            require_approval: obj
                .get("requireApproval")
                .or_else(|| obj.get("require_approval"))
                .and_then(Value::as_bool)
                .unwrap_or(true),
            auto_approve: value_string_list(obj.get("autoApprove").or_else(|| obj.get("auto_approve")))
                .into_iter()
                .collect::<HashSet<_>>(),
        })
    }

    fn to_value(&self) -> Value {
        // Sorted: this value goes into `config_signature`, and a set walks in
        // a different order each time it is built (SE-32).
        let mut allow_tools = self.allow_tools.iter().cloned().collect::<Vec<_>>();
        allow_tools.sort();
        let mut deny_tools = self.deny_tools.iter().cloned().collect::<Vec<_>>();
        deny_tools.sort();
        let mut auto_approve = self.auto_approve.iter().cloned().collect::<Vec<_>>();
        auto_approve.sort();
        json!({
            "name": self.name,
            "transport": self.transport,
            "command": self.command,
            "args": self.args,
            "env": self.env,
            "url": self.url,
            "headers": self.headers,
            "allow_tools": allow_tools,
            "deny_tools": deny_tools,
            "expose_resources": self.expose_resources,
            "expose_prompts": self.expose_prompts,
            "require_approval": self.require_approval,
            "auto_approve": auto_approve,
        })
    }
}

#[derive(Clone, Default)]
struct AiChatMcpClientHandler {
    roots: Vec<Value>,
}

impl AiChatMcpClientHandler {
    fn new(roots: Vec<Value>) -> Self {
        Self { roots }
    }
}

#[async_trait::async_trait]
impl rust_mcp_sdk::mcp_client::ClientHandler for AiChatMcpClientHandler {
    async fn handle_list_roots_request(
        &self,
        _params: Option<RequestParams>,
        _runtime: &dyn McpClient,
    ) -> std::result::Result<ListRootsResult, RpcError> {
        Ok(ListRootsResult {
            meta: None,
            roots: self
                .roots
                .iter()
                .filter_map(root_from_value)
                .collect::<Vec<_>>(),
        })
    }
}

fn mcp_client_details(roots: &[Value]) -> InitializeRequestParams {
    let mut capabilities = ClientCapabilities::default();
    if !roots.is_empty() {
        capabilities.roots = Some(ClientRoots {
            list_changed: Some(false),
        });
    }
    InitializeRequestParams {
        capabilities,
        client_info: Implementation {
            name: "fs-ai-chat".into(),
            version: "0.1.0".into(),
            title: Some("FS AIChat Rust Client".into()),
            description: Some("Rust AIChat MCP client".into()),
            icons: Vec::new(),
            website_url: None,
        },
        protocol_version: LATEST_PROTOCOL_VERSION.into(),
        meta: None,
    }
}

fn create_mcp_client(
    spec: &McpServerSpec,
) -> Result<Arc<rust_mcp_sdk::mcp_client::ClientRuntime>, String> {
    let roots = load_roots();
    let client_details = mcp_client_details(&roots);
    let handler = AiChatMcpClientHandler::new(roots);
    if spec.transport == "stdio" {
        let (command, args) = stdio_launch(spec)?;
        let transport = StdioTransport::create_with_server_launch(
            command,
            args,
            if spec.env.is_empty() {
                None
            } else {
                Some(spec.env.clone())
            },
            mcp_transport_options(),
        )
        .map_err(|e| e.to_string())?;
        return Ok(client_runtime::create_client(
            rust_mcp_sdk::mcp_client::McpClientOptions {
                client_details,
                transport,
                handler: handler.to_mcp_client_handler(),
                task_store: None,
                server_task_store: None,
                message_observer: None,
            },
        ));
    }
    if spec.transport == "sse" {
        let transport = ClientSseTransport::new(
            &spec.url,
            ClientSseTransportOptions {
                request_timeout: mcp_request_timeout(),
                custom_headers: optional_headers(&spec.headers),
                ..ClientSseTransportOptions::default()
            },
        )
        .map_err(|e| e.to_string())?;
        return Ok(client_runtime::create_client(
            rust_mcp_sdk::mcp_client::McpClientOptions {
                client_details,
                transport,
                handler: handler.to_mcp_client_handler(),
                task_store: None,
                server_task_store: None,
                message_observer: None,
            },
        ));
    }
    Ok(client_runtime::with_transport_options(
        client_details,
        StreamableTransportOptions {
            mcp_url: spec.url.clone(),
            request_options: mcp_request_options(&spec.headers),
        },
        handler,
        None,
        None,
        None,
    ))
}

/// What a stdio MCP server keeps of the backend's environment
/// (security-review-fixes-2026-10-06.md SR-69). The rest is taken out.
const STDIO_KEPT_ENV: &[&str] = &["PATH", "HOME", "LANG"];

/// The user a stdio MCP server runs as when the backend is root, and its
/// home (made by the setup, `ensure_mcp_user`). As root, a server (or a
/// package npx fetched for it) that was taken over had the backend's keys in
/// backend.env and /proc, the data directory and the whole host; emptying
/// its environment (SR-69) did not stop that (security-review-2026-10-07.md
/// SC-60).
/// (The user and its home are setup/constants.json's, common::setup_constants.)
#[cfg(not(test))]
fn mcp_user() -> &'static str {
    crate::common::setup_constants::get().mcp_user.as_str()
}

fn mcp_home() -> &'static str {
    crate::common::setup_constants::get().mcp_home.as_str()
}

/// The user the tests become when they run as root, and where they start:
/// rag-mcp and its home are not there before the setup makes them.
#[cfg(test)]
const MCP_TEST_USER: &str = "nobody";
#[cfg(test)]
fn mcp_workdir() -> &'static str {
    "/"
}
/// Where a server starts: its home, not the backend's working directory, so
/// that what it writes beside itself stays in a place of its own.
#[cfg(not(test))]
fn mcp_workdir() -> &'static str {
    mcp_home()
}

/// The uid and gid a stdio MCP server runs as: `None` when this process is
/// not root (nobody to become). Root without the user starts nothing,
/// rather than the server as root.
fn mcp_identity() -> Result<Option<(u32, u32)>, String> {
    // SAFETY: no arguments.
    if unsafe { libc::geteuid() } != 0 {
        return Ok(None);
    }
    #[cfg(test)]
    let name = MCP_TEST_USER;
    #[cfg(not(test))]
    let name = mcp_user();
    let user = users::get_user_by_name(name).ok_or_else(|| {
        format!("the MCP user {name} does not exist (the setup makes it); stdio MCP servers are not run as root")
    })?;
    let (uid, gid) = (user.uid(), user.primary_group_id());
    if uid == 0 || gid == 0 {
        return Err(format!("the MCP user {name} is root's uid or group"));
    }
    Ok(Some((uid, gid)))
}

/// What runs in the server's own mount and IPC namespaces, as root, before
/// [`MCP_USER`] is taken on (SE-41): a `/dev` that holds only the nodes every
/// tool opens (null, zero, full, random, urandom, tty), the links for the
/// descriptors, and a `/dev/shm` of its own, put together in a tmpfs and moved
/// over the container's. The setup attaches the GPU with its nodes open to
/// every uid (`/dev/dri`, `/dev/nvidia*`, `/dev/kfd`), which the lack of groups
/// (`--clear-groups`) does not close, and the GPU is the AI services' too. This
/// is `PrivateDevices=yes` of rag-convert@ and the converters' own `/dev`
/// (converter_sandbox.rs, SE-40); `exec "$@"` is the `setpriv` that follows.
/// A failure of any step ends the shell (`set -e`): the server does not start
/// in the container's `/dev`.
const STDIO_PRIVATE_DEV: &str = r#"set -eu
holder=$(mktemp -d /run/rag-mcp-dev.XXXXXX)
mount -t tmpfs -o mode=0755,nosuid,noexec,size=64k,nr_inodes=64 tmpfs "$holder"
for node in null zero full random urandom tty; do
    [ -e "/dev/$node" ] || continue
    : > "$holder/$node"
    mount --bind "/dev/$node" "$holder/$node"
done
ln -s /proc/self/fd "$holder/fd"
ln -s /proc/self/fd/0 "$holder/stdin"
ln -s /proc/self/fd/1 "$holder/stdout"
ln -s /proc/self/fd/2 "$holder/stderr"
mkdir -m 1777 "$holder/shm"
mount -t tmpfs -o mode=1777,nosuid,nodev,noexec,size=128m tmpfs "$holder/shm"
# The terminals of servers that open a pty: an instance of devpts that is this
# namespace's own (a mount of it is always a new instance), so a server
# allocates its own and sees none of the container's. /dev/ptmx is the
# instance's multiplexer; the group is not set, since the user has no tty
# group (46e).
mkdir -m 755 "$holder/pts"
mount -t devpts -o mode=0600,ptmxmode=0666,max=256,nosuid,noexec devpts "$holder/pts"
ln -s pts/ptmx "$holder/ptmx"
mount --move "$holder" /dev
rmdir "$holder"
# Nothing of the backend's but the three it is given: the descriptors from 3
# up are closed here, as root, before the server is anyone's (a library that
# makes one without close-on-exec would hand it on to a server taken over,
# open-research-priority-fixes-2026-10-26.md). Python closes the range at
# once and starts what follows; a host with no Python goes on without it.
closer='import os, sys, resource
top = min(resource.getrlimit(resource.RLIMIT_NOFILE)[0], 1 << 20)
os.closerange(3, top)
os.execvp(sys.argv[1], sys.argv[1:])'
if [ -x /usr/bin/python3 ]; then
    exec /usr/bin/python3 -I -c "$closer" "$@"
fi
exec "$@""#;

/// The command line that starts a stdio MCP server with only
/// `STDIO_KEPT_ENV` and the definition's own `env`
/// (security-review-fixes-2026-10-06.md SR-69). rust-mcp-transport adds the `env`
/// to the backend's whole environment, which holds FS_INTERNAL_API_TOKEN and
/// the other secrets of backend.env, and has no way to clear it. So the
/// server is started through `env -u NAME ...` for every other variable. Only
/// names go on the command line: the definition's values still travel in the
/// environment, out of `ps`.
///
/// As root, it is `env` that runs first, still root, and `setpriv` after it:
/// `env` empties the environment while the process is root's, so what
/// `setpriv` starts, and the server it starts in turn, never had the
/// backend's keys. The other way round (`setpriv`, then `env`), the process
/// that emptied the environment already ran as [`MCP_USER`], with the keys
/// still in its `/proc/<pid>/environ`, which any process of that user could
/// read in the moment before the server was started (security-review-2026-10-10.md
/// SD-64). `setpriv` drops to [`MCP_USER`]: no other groups, no new
/// privileges, its own home (SC-60). Between them, `unshare` gives the server
/// a mount namespace and an IPC namespace of its own, and a `/dev` without the
/// GPU's nodes ([`STDIO_PRIVATE_DEV`], SE-41).
fn stdio_launch(spec: &McpServerSpec) -> Result<(String, Vec<String>), String> {
    stdio_launch_taking_out(spec, crate::common::env::environment_names())
}

/// [`stdio_launch`], for a backend whose environment holds `names`.
fn stdio_launch_taking_out(spec: &McpServerSpec, mut names: Vec<String>) -> Result<(String, Vec<String>), String> {
    let identity = mcp_identity()?;
    let found = |path: &'static str, name: &'static str| {
        if std::path::Path::new(path).exists() { path } else { name }
    };
    let mut args = Vec::new();
    names.sort();
    for name in names {
        if STDIO_KEPT_ENV.contains(&name.as_str()) || spec.env.contains_key(&name) || name.contains('=') {
            continue;
        }
        args.push("-u".to_string());
        args.push(name);
    }
    if let Some((uid, gid)) = identity {
        args.push(format!("--chdir={}", mcp_workdir()));
        args.push("--".to_string());
        args.push(format!("HOME={}", mcp_home()));
        args.extend([
            found("/usr/bin/unshare", "unshare").to_string(),
            "--mount".to_string(),
            "--ipc".to_string(),
            "--propagation=private".to_string(),
            "--".to_string(),
            found("/bin/sh", "sh").to_string(),
            "-c".to_string(),
            STDIO_PRIVATE_DEV.to_string(),
            "rag-mcp-dev".to_string(),
            found("/usr/bin/setpriv", "setpriv").to_string(),
            format!("--reuid={uid}"),
            format!("--regid={gid}"),
            "--clear-groups".to_string(),
            "--no-new-privs".to_string(),
            "--".to_string(),
        ]);
    } else {
        args.push("--".to_string());
    }
    args.push(spec.command.clone());
    args.extend(spec.args.iter().cloned());
    Ok((found("/usr/bin/env", "env").to_string(), args))
}

/// The stdio servers being run, and the sweep of what they leave. A server
/// (or a package npx fetched for it) that was taken over could leave a
/// process behind, as [`MCP_USER`], to wait for the next server's start and
/// read what that one had (security-review-2026-10-10.md SD-64). All the
/// servers share the one user, so the sweep waits for the last of them to be
/// done: the count and the sweep are under one lock, so a server starting
/// cannot be swept before it has begun.
static STDIO_RUNS: std::sync::Mutex<usize> = std::sync::Mutex::new(0);

#[cfg(test)]
static STDIO_SWEEPS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// One stdio server's call, from before its client is made until after it is
/// dropped. Declare it before the client: locals drop in reverse order.
struct StdioRun(bool);

impl StdioRun {
    fn begin(spec: &McpServerSpec) -> StdioRun {
        // Only a server that runs as the MCP user (the backend is root) is
        // swept for: there is no one to sweep otherwise.
        let swept = spec.transport == "stdio" && matches!(mcp_identity(), Ok(Some(_)));
        if swept {
            *STDIO_RUNS.lock().unwrap_or_else(std::sync::PoisonError::into_inner) += 1;
        }
        StdioRun(swept)
    }
}

impl Drop for StdioRun {
    fn drop(&mut self) {
        if !self.0 {
            return;
        }
        let mut runs = STDIO_RUNS.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        *runs = runs.saturating_sub(1);
        if *runs == 0 {
            sweep_stdio_processes();
        }
    }
}

/// Kill what the MCP user left running (the tests only count it: it is a
/// shared user there, `nobody`, and the other tests run as it too).
fn sweep_stdio_processes() {
    #[cfg(test)]
    {
        STDIO_SWEEPS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }
    #[cfg(not(test))]
    if let Ok(Some((uid, gid))) = mcp_identity() {
        sweep_processes_of(uid, gid);
    }
}

/// Kill every process of `uid`: `kill -9 -1` as that user reaches them all,
/// the ones that left their process group too.
fn sweep_processes_of(uid: u32, gid: u32) {
    let mut command = std::process::Command::new("/usr/bin/setpriv");
    command
        .args([&format!("--reuid={uid}"), &format!("--regid={gid}"), "--clear-groups", "--no-new-privs", "--"])
        // The shell's own `kill`: procps' reads `-1` as an option.
        .args(["/bin/sh", "-c", "kill -9 -1"])
        .env_clear()
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    let _ = crate::common::process::run_blocking(command, Duration::from_secs(10));
}

fn mcp_request_timeout() -> Duration {
    env_optional_f64("AI_MCP_TIMEOUT_SECONDS")
        .filter(|value| value.is_finite() && *value > 0.0)
        .map(Duration::from_secs_f64)
        .unwrap_or_else(|| Duration::from_secs(20))
}

fn mcp_cache_ttl() -> Duration {
    env_optional_f64("AI_MCP_TOOL_CACHE_SECONDS")
        .filter(|value| value.is_finite() && *value >= 0.0)
        .map(Duration::from_secs_f64)
        .unwrap_or_else(|| Duration::from_secs(60))
}

fn mcp_transport_options() -> TransportOptions {
    TransportOptions {
        timeout: mcp_request_timeout(),
        ..TransportOptions::default()
    }
}

fn mcp_request_options(headers: &HashMap<String, String>) -> RequestOptions {
    RequestOptions {
        request_timeout: mcp_request_timeout(),
        custom_headers: optional_headers(headers),
        ..RequestOptions::default()
    }
}

fn optional_headers(headers: &HashMap<String, String>) -> Option<HashMap<String, String>> {
    if headers.is_empty() {
        None
    } else {
        Some(headers.clone())
    }
}

fn load_roots() -> Vec<Value> {
    let text = env_string("AI_MCP_ROOTS_JSON", "");
    let Ok(value) = serde_json::from_str::<Value>(text.trim()) else {
        return Vec::new();
    };
    let items = value
        .as_array()
        .cloned()
        .or_else(|| value.get("roots").and_then(Value::as_array).cloned())
        .unwrap_or_default();
    items
        .into_iter()
        .filter_map(|item| {
            let obj = item.as_object()?;
            let mut uri = obj
                .get("uri")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("")
                .to_string();
            let path = obj
                .get("path")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if uri.is_empty() && !path.is_empty() {
                uri = path_to_file_uri(path)?;
            }
            if uri.is_empty() {
                return None;
            }
            let name = obj
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .unwrap_or(&uri)
                .to_string();
            Some(json!({"uri": uri, "name": name}))
        })
        .collect()
}

fn root_from_value(value: &Value) -> Option<Root> {
    Some(Root {
        meta: None,
        name: value
            .get("name")
            .and_then(Value::as_str)
            .map(str::to_string),
        uri: value.get("uri")?.as_str()?.to_string(),
    })
}

fn path_to_file_uri(path: &str) -> Option<String> {
    let expanded = expand_user_path(path);
    let absolute = if expanded.is_absolute() {
        expanded
    } else {
        std::env::current_dir().ok()?.join(expanded)
    };
    let resolved =
        std::fs::canonicalize(&absolute).unwrap_or_else(|_| lexical_normalize_path(absolute));
    url::Url::from_file_path(resolved)
        .ok()
        .map(|url| url.to_string())
}

fn expand_user_path(path: &str) -> std::path::PathBuf {
    if path == "~" {
        if let Some(home) = crate::common::data_dir::home() {
            return home;
        }
    }
    if let Some(rest) = path.strip_prefix("~/") {
        if let Some(home) = crate::common::data_dir::home() {
            return home.join(rest);
        }
    }
    std::path::PathBuf::from(path)
}

fn lexical_normalize_path(path: std::path::PathBuf) -> std::path::PathBuf {
    let mut normalized = std::path::PathBuf::new();
    for component in path.components() {
        match component {
            std::path::Component::Prefix(prefix) => normalized.push(prefix.as_os_str()),
            std::path::Component::RootDir => normalized.push(std::path::MAIN_SEPARATOR.to_string()),
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                normalized.pop();
            }
            std::path::Component::Normal(part) => normalized.push(part),
        }
    }
    normalized
}

fn root_count() -> usize {
    load_roots().len()
}

fn value_string_list(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(config_value_to_string)
                .filter(|value| !value.trim().is_empty())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default()
}

fn value_string_map(value: Option<&Value>) -> HashMap<String, String> {
    value
        .and_then(Value::as_object)
        .map(|map| {
            map.iter()
                .map(|(key, value)| (key.clone(), config_value_to_string(value)))
                .collect::<HashMap<_, _>>()
        })
        .unwrap_or_default()
}

fn config_value_to_string(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn extract_servers(raw: &Value) -> HashMap<String, Value> {
    let servers = raw
        .get("mcpServers")
        .or_else(|| raw.get("servers"))
        .and_then(Value::as_object)
        .cloned()
        .or_else(|| raw.as_object().cloned())
        .unwrap_or_default();
    servers
        .into_iter()
        .filter_map(|(server_name, spec)| {
            McpServerSpec::from_value(&server_name, &spec)
                .map(|normalized| (server_name, normalized.to_value()))
        })
        .collect()
}

fn duplicate_tool_suffix(server_name: &str, tool_name: &str) -> String {
    let mut hasher = Sha1::new();
    hasher.update(format!("{server_name}:{tool_name}").as_bytes());
    let digest = hasher.finalize();
    hex::encode(digest).chars().take(8).collect()
}

fn redacted_config(value: Value) -> Value {
    match value {
        Value::Object(map) => Value::Object(
            map.into_iter()
                .map(|(key, value)| {
                    if is_secret_key(&key) {
                        (key, Value::String("[REDACTED]".to_string()))
                    } else {
                        (key, redacted_config(value))
                    }
                })
                .collect(),
        ),
        Value::Array(items) => Value::Array(items.into_iter().map(redacted_config).collect()),
        other => other,
    }
}

fn is_secret_key(key: &str) -> bool {
    let lower = key.to_lowercase();
    [
        "secret",
        "token",
        "password",
        "passwd",
        "api_key",
        "apikey",
        "api-key",
        "authorization",
        "cookie",
        "session",
        "credential",
        "client_secret",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

/// The approval card of an MCP call that waits for the user's click.
fn mcp_pending_operation(
    operation_id: &str,
    exposed_name: &str,
    mapping: &McpToolMapping,
    arguments: Value,
) -> Value {
    let shown_arguments = mcp_arguments_for_card(&arguments);
    json!({
        "operation_id": operation_id,
        "kind": "mcp_call",
        // "Always allow" on this card covers this server's tool only, not
        // every MCP tool (security-review-2026-10-06.md SR-66).
        "approval_key": mcp_approval_key(mapping),
        "arguments": {
            "exposed_name": exposed_name,
            "tool_arguments": arguments,
        },
        "target": {
            "path": format!("{}/{}", mapping.server, mapping.tool),
            "name": mapping.tool,
            "server": mapping.server,
            "tool": mapping.tool,
            "kind": mapping.kind,
        },
        "preview": {
            "summary": format!("MCP {} の {} を実行します。", mapping.server, mapping.tool),
            "warning": "外部 MCP server の機能を実行します。送る引数を確かめてください。",
            // What the call sends, for the user to read before the click
            // (security-review-2026-10-06.md SR-26).
            "arguments": shown_arguments,
        }
    })
}

/// What "always allow" remembers for an MCP card: the server and the tool
/// (security-review-2026-10-06.md SR-66). The kind alone (`mcp_call`) is the
/// same for every tool of every server, so one click on a read-only tool let
/// every other one run without a card.
fn mcp_approval_key(mapping: &McpToolMapping) -> String {
    format!("mcp_call:{}/{}", mapping.server, mapping.tool)
}

/// What the click runs is what the card named (security-review-2026-10-12.md
/// SE-32). The card carries the public name, but the name table is built
/// again (restart, config change, a server that did not answer), and a name
/// can come to mean another server's tool. The card's server, tool, call kind
/// and "always allow" key are compared with what the name means now;
/// anything that differs, or that the card does not say, runs nothing.
fn card_matches_mapping(card: &Value, mapping: &McpToolMapping) -> Result<(), String> {
    let target = card.get("target");
    let named = |key: &str| target.and_then(|target| target.get(key)).and_then(Value::as_str);
    // The kind decides which call `execute_named_tool` makes: a server's real
    // `read_resource` tool and its resource-read meta-tool share (server, tool).
    let same = named("server") == Some(mapping.server.as_str())
        && named("tool") == Some(mapping.tool.as_str())
        && named("kind") == Some(mapping.kind.as_str())
        && card.get("approval_key").and_then(Value::as_str) == Some(mcp_approval_key(mapping).as_str());
    if same {
        return Ok(());
    }
    Err(format!(
        "承認したカードの MCP の呼び出し先 ({}/{} [{}]) と、今この公開名が指す先 ({}/{} [{}]) が違うので、実行しません。もう一度呼び出しからやり直してください。",
        named("server").unwrap_or("?"),
        named("tool").unwrap_or("?"),
        named("kind").unwrap_or("?"),
        mapping.server,
        mapping.tool,
        mapping.kind,
    ))
}

/// How much of an MCP call's arguments the card shows.
const MCP_CARD_ARGUMENT_CHARS: usize = 20_000;

/// An MCP call's arguments as the approval card shows them
/// (security-review-2026-10-06.md SR-26): indented JSON, with the values of
/// secret-looking keys hidden but their length shown, so a large value
/// under such a key still stands out. Past `MCP_CARD_ARGUMENT_CHARS` the
/// rest is cut, and the card says how much.
fn mcp_arguments_for_card(arguments: &Value) -> String {
    fn mask(value: &Value) -> Value {
        match value {
            Value::Object(map) => Value::Object(
                map.iter()
                    .map(|(key, value)| {
                        if is_secret_key(key) {
                            let length = match value {
                                Value::String(text) => text.chars().count(),
                                other => other.to_string().chars().count(),
                            };
                            (key.clone(), Value::String(format!("[伏せ字: {length} 文字]")))
                        } else {
                            (key.clone(), mask(value))
                        }
                    })
                    .collect(),
            ),
            Value::Array(items) => Value::Array(items.iter().map(mask).collect()),
            other => other.clone(),
        }
    }
    let text = serde_json::to_string_pretty(&mask(arguments)).unwrap_or_else(|_| "{}".to_string());
    let total = text.chars().count();
    if total <= MCP_CARD_ARGUMENT_CHARS {
        return text;
    }
    let shown: String = text.chars().take(MCP_CARD_ARGUMENT_CHARS).collect();
    format!("{shown}\n… (残り {} 文字は表示していません)", total - MCP_CARD_ARGUMENT_CHARS)
}

/// `McpHost::status` over a snapshot: the public part, and for an admin the
/// definitions and capabilities as well (security-review-2026-10-06.md SR-24).
fn status_value(config: &HashMap<String, Value>, guard: &McpHostState, admin: bool) -> Value {
    let mut servers = config.keys().cloned().collect::<Vec<_>>();
    servers.sort();
    let errors = guard
        .errors
        .iter()
        .map(|error| {
            if admin {
                return error.clone();
            }
            json!({
                "server": error.get("server").cloned().unwrap_or(Value::Null),
                "error": without_urls(error.get("error").and_then(Value::as_str).unwrap_or("")),
            })
        })
        .collect::<Vec<_>>();
    let mut status = json!({
        "enabled": mcp_enabled(),
        "configured": !config.is_empty(),
        "servers": servers,
        "tool_count": guard.tools.len(),
        "resource_count": guard.resources.values().map(|v| v.len()).sum::<usize>(),
        "resource_template_count": guard.resource_templates.values().map(|v| v.len()).sum::<usize>(),
        "prompt_count": guard.prompts.values().map(|v| v.len()).sum::<usize>(),
        "root_count": root_count(),
        "errors": errors,
    });
    if admin {
        if let Some(obj) = status.as_object_mut() {
            obj.insert(
                "capabilities".to_string(),
                redacted_config(json!(guard.capabilities.clone())),
            );
            obj.insert("config".to_string(), redacted_config(json!(config.clone())));
        }
    }
    status
}

#[derive(Clone, Default)]
struct McpHostState {
    cache_signature: String,
    cache_expires_at: Option<Instant>,
    tools: Vec<Value>,
    tool_map: HashMap<String, McpToolMapping>,
    resources: HashMap<String, Vec<Value>>,
    resource_templates: HashMap<String, Vec<Value>>,
    prompts: HashMap<String, Vec<Value>>,
    capabilities: HashMap<String, Value>,
    errors: Vec<Value>,
    last_config: HashMap<String, Value>,
}

/// The MCP servers' tools, resources and prompts as discovered, and the
/// sweep that discovers them. In the chat's state.
pub(super) struct McpHost {
    state: tokio::sync::Mutex<McpHostState>,
    /// Held for the duration of a discovery sweep. Discovery starts a child
    /// process per configured server, so concurrent callers must queue here
    /// instead of each starting their own sweep.
    refresh_lock: tokio::sync::Mutex<()>,
}

impl Default for McpHost {
    fn default() -> Self {
        Self::new()
    }
}

impl McpHost {
    fn new() -> Self {
        Self {
            state: tokio::sync::Mutex::new(McpHostState::default()),
            refresh_lock: tokio::sync::Mutex::new(()),
        }
    }

    fn load_config(&self) -> HashMap<String, Value> {
        if !mcp_enabled() {
            return HashMap::new();
        }
        let mut raw = Value::Object(Map::new());
        if let Some(path) = env_optional_string("AI_MCP_CONFIG_PATH") {
            if let Ok(text) = std::fs::read_to_string(&path) {
                if let Ok(value) = serde_json::from_str::<Value>(&text) {
                    merge_json_values(&mut raw, value);
                }
            }
        }
        if let Some(text) = env_optional_string("AI_MCP_CONFIG_JSON") {
            if let Ok(value) = serde_json::from_str::<Value>(&text) {
                merge_json_values(&mut raw, value);
            }
        }
        extract_servers(&raw)
    }

    pub(super) async fn status(self: &Arc<Self>, admin: bool) -> Value {
        // Never discover inline: a sweep starts every configured server and
        // lists its tools sequentially, each with a 20s timeout, so a status
        // poll would take `20s x servers` whenever one is unreachable. Report
        // the cached snapshot and let a background sweep refresh it.
        // The configured set comes from the live config, so it is right even
        // before the first sweep lands; the counts come from the snapshot.
        let config = self.load_config();
        if !self.cache_is_fresh(&Self::config_signature(&config)).await {
            self.spawn_refresh();
        }
        let guard = self.state.lock().await;
        status_value(&config, &guard, admin)
    }

    pub(super) async fn tool_definitions(&self) -> Vec<Value> {
        self.refresh().await;
        let guard = self.state.lock().await;
        guard.tools.clone()
    }

    fn config_signature(config: &HashMap<String, Value>) -> String {
        serde_json::to_string(&json!({
            "servers": config,
            "roots": load_roots(),
        }))
        .unwrap_or_default()
    }

    /// True when the cached snapshot still matches the configuration and has
    /// not expired — i.e. a discovery sweep would be redundant.
    async fn cache_is_fresh(&self, signature: &str) -> bool {
        let guard = self.state.lock().await;
        guard.cache_signature == signature
            && guard
                .cache_expires_at
                .is_some_and(|expires| expires > Instant::now())
    }

    /// Refresh off the request path, so a slow or unreachable MCP server
    /// delays only the next snapshot, never the caller.
    fn spawn_refresh(self: &Arc<Self>) {
        let host = self.clone();
        tokio::spawn(async move {
            host.refresh().await;
        });
    }

    async fn refresh(&self) {
        let ttl = mcp_cache_ttl();
        let config = self.load_config();
        let signature = Self::config_signature(&config);
        if self.cache_is_fresh(&signature).await {
            return;
        }
        let _sweep = self.refresh_lock.lock().await;
        // Another caller may have finished a sweep while we queued for it.
        if self.cache_is_fresh(&signature).await {
            return;
        }
        let mut tools = Vec::new();
        let mut tool_map = HashMap::new();
        let mut resources = HashMap::new();
        let mut resource_templates = HashMap::new();
        let mut prompts = HashMap::new();
        let mut capabilities = HashMap::new();
        let mut errors = Vec::new();
        let owners = plain_name_owners(&config);
        // By name, not in the order the map happens to walk this time.
        let mut ordered = config.iter().collect::<Vec<_>>();
        ordered.sort_by(|a, b| a.0.cmp(b.0));
        for (server_name, spec) in ordered {
            match self.discover_server(server_name, spec.clone()).await {
                Ok(discovered) => {
                    resources.insert(server_name.clone(), discovered.resources);
                    resource_templates.insert(server_name.clone(), discovered.resource_templates);
                    prompts.insert(server_name.clone(), discovered.prompts);
                    capabilities.insert(server_name.clone(), discovered.capabilities);
                    for tool in discovered.tools {
                        register_discovered_tool(&mut tool_map, &mut tools, server_name, tool, &owners);
                    }
                }
                Err(error) => {
                    errors.push(json!({"server": server_name, "error": error}));
                }
            }
        }
        let mut guard = self.state.lock().await;
        guard.cache_signature = signature;
        guard.cache_expires_at = Some(Instant::now() + ttl);
        guard.tools = tools;
        guard.tool_map = tool_map;
        guard.resources = resources;
        guard.resource_templates = resource_templates;
        guard.prompts = prompts;
        guard.capabilities = capabilities;
        guard.errors = errors;
        guard.last_config = config;
    }

    async fn discover_server(
        &self,
        server_name: &str,
        spec: Value,
    ) -> Result<DiscoveredServer, String> {
        let spec = McpServerSpec::from_value(server_name, &spec)
            .ok_or_else(|| format!("MCP server {server_name} is disabled or invalid"))?;
        // Before the client (dropped after it): what the server leaves behind
        // is swept once the last of them is done (SD-64).
        let _run = StdioRun::begin(&spec);
        let client = create_mcp_client(&spec)?;
        client.clone().start().await.map_err(|e| e.to_string())?;
        let mut tools = Vec::new();
        let mut resources = Vec::new();
        let mut resource_templates = Vec::new();
        let mut prompts = Vec::new();
        let capabilities = json!({
            "tools": client.server_has_tools(),
            "resources": client.server_has_resources(),
            "prompts": client.server_has_prompts(),
            "roots": !load_roots().is_empty(),
            "transport": spec.transport,
        });
        if client.server_has_tools().unwrap_or(false) {
            let list = client
                .request_tool_list(None)
                .await
                .map_err(|e| e.to_string())?;
            tools.extend(list.tools.into_iter().filter_map(|tool| {
                let name = tool.name.trim().to_string();
                if name.is_empty() {
                    return None;
                }
                if !spec.allow_tools.is_empty() && !spec.allow_tools.contains(&name) {
                    return None;
                }
                if spec.deny_tools.contains(&name) {
                    return None;
                }
                let desc = tool.description.unwrap_or_default();
                let params = serde_json::to_value(tool.input_schema)
                    .unwrap_or_else(|_| json!({"type":"object","properties":{}}));
                Some(json!({
                    "name": format!(
                        "mcp__{}__{}",
                        safe_name_with_fallback(server_name, "server"),
                        safe_name_with_fallback(&name, "tool")
                    ),
                    "description": format!("[MCP:{}] {}", server_name, desc),
                    "parameters": params,
                    "mcp": {
                        "server": server_name,
                        "requires_approval": spec.requires_approval(&name),
                        "tool": name,
                        "kind": "tool",
                    }
                }))
            }));
        }
        if spec.expose_resources && client.server_has_resources().unwrap_or(false) {
            if let Ok(list) = client.request_resource_list(None).await {
                resources.extend(list.resources.into_iter().map(|res| {
                    json!({
                        "name": res.name,
                        "description": res.description,
                        "uri": res.uri,
                        "mime_type": res.mime_type,
                    })
                }));
            }
            if let Ok(list) = client.request_resource_template_list(None).await {
                resource_templates.extend(list.resource_templates.into_iter().map(|res| {
                    json!({
                        "name": res.name,
                        "description": res.description,
                        "uri_template": res.uri_template,
                    })
                }));
            }
            tools.extend(resource_tools(server_name, |tool| spec.requires_approval(tool)));
        }
        if spec.expose_prompts && client.server_has_prompts().unwrap_or(false) {
            if let Ok(list) = client.request_prompt_list(None).await {
                prompts.extend(list.prompts.into_iter().map(|prompt| {
                    json!({
                        "name": prompt.name,
                        "description": prompt.description,
                    })
                }));
            }
            tools.extend(prompt_tools(server_name, |tool| spec.requires_approval(tool)));
        }
        client.shut_down().await.ok();
        Ok(DiscoveredServer {
            tools,
            resources,
            resource_templates,
            prompts,
            capabilities,
        })
    }

    pub(super) async fn call_tool(
        &self,
        exposed_name: &str,
        arguments: Value,
    ) -> Result<ToolResult, String> {
        let mapping = self.mapping_for_exposed_name(exposed_name).await?;
        if mapping.require_approval {
            let operation_id = Uuid::new_v4().simple().to_string();
            let pending = mcp_pending_operation(&operation_id, exposed_name, &mapping, arguments);
            return Ok(ToolResult::pending(
                exposed_name,
                &operation_id,
                0,
                "MCP tool の実行にはユーザー確認が必要です。".to_string(),
                pending,
            ));
        }
        self.execute_named_tool(&mapping, arguments).await
    }

    async fn mapping_for_exposed_name(&self, exposed_name: &str) -> Result<McpToolMapping, String> {
        self.refresh().await;
        let guard = self.state.lock().await;
        guard
            .tool_map
            .get(exposed_name)
            .cloned()
            .ok_or_else(|| format!("Unknown MCP tool: {exposed_name}"))
    }

    pub(super) async fn execute_operation(&self, operation: Value) -> Result<Value, String> {
        self.refresh().await;
        let kind = field_str(&operation, "kind").ok_or_else(|| "kind is required".to_string())?;
        let args = operation
            .get("arguments")
            .cloned()
            .unwrap_or_else(|| json!({}));
        let mapping = {
            let guard = self.state.lock().await;
            guard
                .tool_map
                .values()
                .find(|m| m.tool == kind || m.kind == kind)
                .cloned()
        };
        if kind == "mcp_call" {
            let exposed_name = field_str(&args, "exposed_name")
                .ok_or_else(|| "exposed_name is required".to_string())?;
            let tool_arguments = args
                .get("tool_arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            return self
                .execute_mcp_call(
                    exposed_name,
                    tool_arguments,
                    operation.get("preview").cloned(),
                    &operation,
                )
                .await;
        }
        if let Some(mapping) = mapping {
            if mapping.kind == "tool" {
                return self.execute_named_tool(&mapping, args).await.map(|res| {
                    json!({
                        "context": res.content,
                        "sources": res.sources,
                        "meta": {
                            "operation": "mcp_call",
                            "pending_operation": null,
                            "operation_result": {
                                "server": mapping.server,
                                "tool": mapping.tool,
                            }
                        }
                    })
                });
            }
        }
        Err(format!("Unsupported operation kind: {kind}"))
    }

    async fn execute_named_tool(
        &self,
        mapping: &McpToolMapping,
        arguments: Value,
    ) -> Result<ToolResult, String> {
        let guard = self.state.lock().await;
        let config = guard
            .last_config
            .get(&mapping.server)
            .cloned()
            .unwrap_or_else(|| json!({}));
        drop(guard);
        let spec = McpServerSpec::from_value(&mapping.server, &config)
            .ok_or_else(|| format!("MCP server {} is disabled or invalid", mapping.server))?;
        let _run = StdioRun::begin(&spec);
        let client = create_mcp_client(&spec)?;
        client.clone().start().await.map_err(|e| e.to_string())?;
        let result = if mapping.kind == "tool" {
            let params = arguments.as_object().cloned().unwrap_or_default();
            let tool_result = client
                .request_tool_call(CallToolRequestParams {
                    name: mapping.tool.clone(),
                    arguments: Some(params),
                    meta: None,
                    task: None,
                })
                .await
                .map_err(|e| e.to_string())?;
            let raw = serde_json::to_value(&tool_result).unwrap_or_else(|_| json!({}));
            let structured = mcp_structured_content(&raw, tool_result.structured_content.clone());
            let mut content_parts = Vec::new();
            for item in tool_result.content.iter() {
                if let Ok(text) = item.as_text_content() {
                    content_parts.push(text.text.clone());
                }
            }
            let content = mcp_tool_content(&content_parts, structured.as_ref(), &raw);
            let is_error = tool_result.is_error.unwrap_or(false);
            let mut result = if is_error {
                let mut error = ToolResult::err(
                    &mapping.tool,
                    &Uuid::new_v4().simple().to_string(),
                    0,
                    content.clone(),
                );
                error.detail = Some(format!(
                    "MCP server={} tool={}",
                    mapping.server, mapping.tool
                ));
                error
            } else {
                ToolResult::ok(
                    &mapping.tool,
                    &Uuid::new_v4().simple().to_string(),
                    0,
                    content.clone(),
                )
            };
            result.images = mcp_visible_images(structured.as_ref());
            result.raw = Some(raw.clone());
            result.operation_result = Some(json!({
                "operation": "mcp_call",
                "mcp": {
                    "server": mapping.server,
                    "tool": mapping.tool,
                    "kind": mapping.kind,
                    "structured_content": structured,
                },
                "content": content,
                "raw": raw,
            }));
            result
        } else if mapping.kind == "resource_read" {
            let uri = field_str(&arguments, "uri").ok_or_else(|| "uri is required".to_string())?;
            let resource = client
                .request_resource_read(ReadResourceRequestParams {
                    uri: uri.to_string(),
                    meta: None,
                })
                .await
                .map_err(|e| e.to_string())?;
            let text = serde_json::to_string_pretty(&resource)
                .unwrap_or_else(|_| "resource read".to_string());
            let mut result = ToolResult::ok(
                &mapping.tool,
                &Uuid::new_v4().simple().to_string(),
                0,
                text.clone(),
            );
            result.raw = Some(serde_json::to_value(&resource).unwrap_or_else(|_| json!({})));
            result.operation_result = Some(json!({
                "operation": "mcp_call",
                "mcp": {
                    "server": mapping.server,
                    "tool": mapping.tool,
                    "kind": mapping.kind,
                },
                "content": text,
            }));
            result
        } else if mapping.kind == "prompt_get" {
            let name =
                field_str(&arguments, "name").ok_or_else(|| "name is required".to_string())?;
            let prompt_args = arguments
                .get("arguments")
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default();
            let prompt = client
                .request_prompt(GetPromptRequestParams {
                    name: name.to_string(),
                    arguments: if prompt_args.is_empty() {
                        None
                    } else {
                        Some(
                            prompt_args
                                .into_iter()
                                .map(|(key, value)| {
                                    let string_value = value
                                        .as_str()
                                        .map(str::to_string)
                                        .unwrap_or_else(|| value.to_string());
                                    (key, string_value)
                                })
                                .collect::<BTreeMap<_, _>>(),
                        )
                    },
                    meta: None,
                })
                .await
                .map_err(|e| e.to_string())?;
            let text =
                serde_json::to_string_pretty(&prompt).unwrap_or_else(|_| "prompt get".to_string());
            let mut result = ToolResult::ok(
                &mapping.tool,
                &Uuid::new_v4().simple().to_string(),
                0,
                text.clone(),
            );
            result.raw = Some(serde_json::to_value(&prompt).unwrap_or_else(|_| json!({})));
            result.operation_result = Some(json!({
                "operation": "mcp_call",
                "mcp": {
                    "server": mapping.server,
                    "tool": mapping.tool,
                    "kind": mapping.kind,
                },
                "content": text,
            }));
            result
        } else {
            let text = if mapping.kind == "resource_list" {
                let resources = client
                    .request_resource_list(None)
                    .await
                    .map_err(|e| e.to_string())?;
                serde_json::to_string_pretty(&resources)
                    .unwrap_or_else(|_| "resource list".to_string())
            } else if mapping.kind == "prompt_list" {
                let prompts = client
                    .request_prompt_list(None)
                    .await
                    .map_err(|e| e.to_string())?;
                serde_json::to_string_pretty(&prompts).unwrap_or_else(|_| "prompt list".to_string())
            } else {
                "MCP operation executed.".to_string()
            };
            ToolResult::ok(&mapping.tool, &Uuid::new_v4().simple().to_string(), 0, text)
        };
        client.shut_down().await.ok();
        Ok(result)
    }

    async fn execute_mcp_call(
        &self,
        exposed_name: &str,
        arguments: Value,
        preview: Option<Value>,
        card: &Value,
    ) -> Result<Value, String> {
        let mapping = self.mapping_for_exposed_name(exposed_name).await?;
        card_matches_mapping(card, &mapping)?;
        let result = self.execute_named_tool(&mapping, arguments).await?;
        let content = result.content.clone();
        let sources = result.sources.clone();
        let operation_result = result.operation_result.clone().unwrap_or_else(|| {
            json!({
                "operation": "mcp_call",
                "mcp": {
                    "server": mapping.server,
                    "tool": mapping.tool,
                    "kind": mapping.kind,
                },
                "content": content.clone(),
            })
        });
        Ok(json!({
            "context": content,
            "sources": sources,
            "meta": {
                "operation": "mcp_call",
                "pending_operation": null,
                "operation_result": operation_result,
                "preview": preview.unwrap_or_else(|| json!({})),
            }
        }))
    }
}

/// Which server's tools keep a plain public name (SE-32). Public names are
/// `mcp__<safe server>__<safe tool>`, and two configured servers can have the
/// same `<safe server>` ("メール" and "カレンダー" are both "server"). Of
/// those the one with the smallest configured name owns the plain names; the
/// others always get a suffix, whether or not the owner answered this time.
fn plain_name_owners(config: &HashMap<String, Value>) -> HashMap<String, String> {
    let mut owners: HashMap<String, String> = HashMap::new();
    for server_name in config.keys() {
        let safe = safe_name_with_fallback(server_name, "server");
        match owners.get(&safe) {
            Some(owner) if owner <= server_name => {}
            _ => {
                owners.insert(safe, server_name.clone());
            }
        }
    }
    owners
}

/// One discovered tool into the name table. A tool whose public name is
/// taken, or whose server does not own its plain names, gets the suffix.
fn register_discovered_tool(
    tool_map: &mut HashMap<String, McpToolMapping>,
    tools: &mut Vec<Value>,
    server_name: &str,
    mut tool: Value,
    owners: &HashMap<String, String>,
) {
    let Some(mut name) = tool.get("name").and_then(Value::as_str).map(|s| s.to_string()) else {
        return;
    };
    let metadata = tool.get("mcp").and_then(Value::as_object).cloned().unwrap_or_default();
    let mcp_tool = metadata.get("tool").and_then(Value::as_str).unwrap_or("").to_string();
    let owns_plain = owners
        .get(&safe_name_with_fallback(server_name, "server"))
        .is_none_or(|owner| owner == server_name);
    if !owns_plain || tool_map.contains_key(&name) {
        let suffix = duplicate_tool_suffix(server_name, &mcp_tool);
        name = format!("{name}__{suffix}");
        if let Some(obj) = tool.as_object_mut() {
            obj.insert("name".to_string(), Value::String(name.clone()));
        }
    }
    let mapping = McpToolMapping {
        server: metadata.get("server").and_then(Value::as_str).unwrap_or(server_name).to_string(),
        tool: mcp_tool,
        kind: metadata.get("kind").and_then(Value::as_str).unwrap_or("tool").to_string(),
        // Unsaid is asked (SC-19).
        require_approval: metadata
            .get("requires_approval")
            .and_then(Value::as_bool)
            .unwrap_or(true),
    };
    tool_map.insert(name, mapping);
    tools.push(tool);
}

#[derive(Debug, Clone)]
struct DiscoveredServer {
    tools: Vec<Value>,
    resources: Vec<Value>,
    resource_templates: Vec<Value>,
    prompts: Vec<Value>,
    capabilities: Value,
}

fn safe_name_with_fallback(value: &str, fallback: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut last_was_underscore = false;
    for ch in value.chars() {
        let safe = if ch.is_ascii_alphanumeric() || ch == '_' {
            ch
        } else {
            '_'
        };
        if safe == '_' {
            if last_was_underscore {
                continue;
            }
            last_was_underscore = true;
            out.push(safe);
        } else {
            last_was_underscore = false;
            out.push(safe);
        }
    }
    let out = out.trim_matches('_').to_string();
    if out.is_empty() {
        fallback.to_string()
    } else if out
        .chars()
        .next()
        .map(|ch| ch.is_ascii_alphabetic() || ch == '_')
        .unwrap_or(false)
    {
        out.chars().take(48).collect()
    } else {
        format!("_{out}").chars().take(48).collect()
    }
}

pub(super) fn merge_json_values(base: &mut Value, override_value: Value) {
    match (base, override_value) {
        (Value::Object(base_map), Value::Object(override_map)) => {
            for (key, value) in override_map {
                match base_map.get_mut(&key) {
                    Some(existing) => merge_json_values(existing, value),
                    None => {
                        base_map.insert(key, value);
                    }
                }
            }
        }
        (base_slot, override_value) => {
            *base_slot = override_value;
        }
    }
}

pub(super) fn resource_tools(server_name: &str, require_approval: impl Fn(&str) -> bool) -> Vec<Value> {
    vec![
        json!({
            "name": format!("mcp__{}__list_resources", safe_name_with_fallback(server_name, "server")),
            "description": format!("[MCP:{}] List available MCP resources and resource templates.", server_name),
            "parameters": {"type": "object", "properties": {}, "additionalProperties": false},
            "mcp": {
                "server": server_name,
                "tool": "list_resources",
                "kind": "resource_list",
                "requires_approval": require_approval("list_resources"),
            }
        }),
        json!({
            "name": format!("mcp__{}__read_resource", safe_name_with_fallback(server_name, "server")),
            "description": format!("[MCP:{}] Read an MCP resource by URI.", server_name),
            "parameters": object_schema(json!({"uri": {"type": "string"}}), &["uri"]),
            "mcp": {
                "server": server_name,
                "tool": "read_resource",
                "kind": "resource_read",
                "requires_approval": require_approval("read_resource"),
            }
        }),
    ]
}

pub(super) fn prompt_tools(server_name: &str, require_approval: impl Fn(&str) -> bool) -> Vec<Value> {
    vec![
        json!({
            "name": format!("mcp__{}__list_prompts", safe_name_with_fallback(server_name, "server")),
            "description": format!("[MCP:{}] List available MCP prompts.", server_name),
            "parameters": {"type": "object", "properties": {}, "additionalProperties": false},
            "mcp": {
                "server": server_name,
                "tool": "list_prompts",
                "kind": "prompt_list",
                "requires_approval": require_approval("list_prompts"),
            }
        }),
        json!({
            "name": format!("mcp__{}__get_prompt", safe_name_with_fallback(server_name, "server")),
            "description": format!("[MCP:{}] Get an MCP prompt by name.", server_name),
            "parameters": object_schema(json!({"name": {"type": "string"}, "arguments": {"type": "object", "additionalProperties": true}}), &["name"]),
            "mcp": {
                "server": server_name,
                "tool": "get_prompt",
                "kind": "prompt_get",
                "requires_approval": require_approval("get_prompt"),
            }
        }),
    ]
}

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
        let public = status_value(&config, &state, false);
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
        let admin = status_value(&config, &state, true);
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
            server: server.to_string(),
            tool: tool.to_string(),
            kind: "tool".to_string(),
            require_approval: true,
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
    async fn host_with(tool_map: Vec<(&str, McpToolMapping)>) -> McpHost {
        crate::common::env::set_for_test("AI_MCP_ENABLED", None);
        crate::common::env::set_for_test("AI_MCP_CONFIG_PATH", None);
        crate::common::env::set_for_test("AI_MCP_ROOTS_JSON", None);
        crate::common::env::set_for_test("AI_MCP_CONFIG_JSON", Some("{}"));
        let host = McpHost::new();
        {
            let mut state = host.state.lock().await;
            state.cache_signature = McpHost::config_signature(&host.load_config());
            state.cache_expires_at = Some(Instant::now() + Duration::from_secs(3600));
            state.tool_map = tool_map
                .into_iter()
                .map(|(name, mapping)| (name.to_string(), mapping))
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
        let error = host.execute_operation(card.clone()).await.unwrap_err();
        assert!(error.contains("カード"), "{error}");
        assert!(!error.contains("is disabled or invalid"), "it reached the other server: {error}");
        // Same server, another tool under that name.
        let host = host_with(vec![("mcp__server__send", mapping("メール", "delete"))]).await;
        let error = host.execute_operation(card.clone()).await.unwrap_err();
        assert!(error.contains("カード"), "{error}");
        // Same server and tool, another kind of call: a real `read_resource`
        // tool and the resource-read meta-tool of the same name take
        // different arguments and make different calls.
        let mut other_kind = mapping("メール", "send");
        other_kind.kind = "resource_read".to_string();
        let host = host_with(vec![("mcp__server__send", other_kind)]).await;
        let error = host.execute_operation(card.clone()).await.unwrap_err();
        assert!(error.contains("カード"), "{error}");
        assert!(!error.contains("is disabled or invalid"), "it made the other call: {error}");
        // The name is gone: nothing runs either.
        let host = host_with(vec![]).await;
        assert!(host.execute_operation(card.clone()).await.is_err());
        // Where the name still means the card's server and tool, the call is
        // made (here it stops at the missing definition, before any process).
        let host = host_with(vec![("mcp__server__send", mapping("メール", "send"))]).await;
        let error = host.execute_operation(card.clone()).await.unwrap_err();
        assert!(error.contains("is disabled or invalid"), "{error}");
        // A card that does not say what it was made for runs nothing.
        for key in ["server", "tool", "kind"] {
            let mut bare = card.clone();
            bare["target"].as_object_mut().unwrap().remove(key);
            let error = host.execute_operation(bare).await.unwrap_err();
            assert!(error.contains("カード"), "{key}: {error}");
        }
        let mut other_key = card.clone();
        other_key["approval_key"] = json!("mcp_call:カレンダー/send");
        assert!(host.execute_operation(other_key).await.unwrap_err().contains("カード"));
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
            .map(|_| McpHost::config_signature(&extract_servers(&raw)))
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
        let (command, args) = stdio_launch(&spec).unwrap();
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
        let (command, args) = stdio_launch(&spec).unwrap();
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
        let (command, args) = stdio_launch(&spec).unwrap();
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
