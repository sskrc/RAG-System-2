use super::*;

/// An error message with every URL in it replaced: a connection error names
/// the server's URL, credentials and query included.
pub(super) fn without_urls(text: &str) -> String {
    static URL: OnceLock<regex::Regex> = OnceLock::new();
    URL.get_or_init(|| regex::Regex::new(r#"[A-Za-z][A-Za-z0-9+.\-]*://[^\s'"<>()\[\]]+"#).expect("url pattern"))
        .replace_all(text, "<url>")
        .into_owned()
}

/// An error as the user's screen, the stored trace and the model get it:
/// without the URLs a failed request names (an MCP server's secret path, the
/// AI node's and SearXNG's addresses), which only admins are shown
/// elsewhere (security-review-2026-10-07.md SC-50). What was removed goes to
/// the log.
pub(super) fn shown_error(error: &str) -> String {
    let shown = without_urls(error);
    if shown != error {
        tracing::warn!(error, "AI chat: an error named a URL; shown without it");
    }
    shown
}

pub(super) fn normalize_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// These are opt-*out* switches: any set value other than 0/false/no/off
/// leaves the feature on, so a typo does not silently disable it.
pub(super) use crate::common::env::env_opt_out as env_flag_enabled;

/// 同じ引数で再試行しても成功しない(権限・仕様上の制約による)エラーかどうか。
/// retryable=false として LLM に伝え、無駄な再試行ループを防ぐ。
pub(super) fn error_is_permanent(error: &str) -> bool {
    const MARKERS: &[&str] = &[
        "write access denied",
        "forbidden",
        "permission denied",
        "cannot delete root",
        "cannot move root",
        "Media conversion is disabled",
        "Image upscaling is disabled",
        "Photo Explorer is disabled",
        "Unsupported image upscale model",
        "Unsupported image file for high resolution",
        "Unknown tool",
        "unsupported operation kind",
        "unsupported edit operation kind",
        "上限は",
        "テキスト編集できません",
        "UTF-8 テキストではありません",
        "これ以上同じ引数では実行しません",
    ];
    MARKERS.iter().any(|marker| error.contains(marker))
}

pub(super) fn trim_text(text: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    let text = text.trim();
    if text.chars().count() <= max_chars {
        text.to_string()
    } else {
        text.chars().take(max_chars).collect()
    }
}

/// The search prefixes yt-dlp may be given (security-review-2026-10-06.md
/// SR-23). A `search_source` with a `:` in it used to pass through as "a
/// complete search expression", and yt-dlp read `127.0.0.1:6333/x` as a URL
/// to try.
const YTDLP_SEARCH_PREFIXES: &[&str] = &[
    "ytsearch",
    "ytsearchdate",
    "nicosearch",
    "nicosearchdate",
    "gvsearch",
    "scsearch",
    "bilisearch",
];

/// `<prefix>[N]:<words>` with a prefix from the allowlist, written back with
/// N in 1..=20 (`ytsearch:x` is `ytsearch1:x`, as in yt-dlp). `None` for
/// anything else.
pub(super) fn parse_ytdlp_search_expression(value: &str) -> Option<String> {
    let (head, words) = value.trim().split_once(':')?;
    let words = normalize_whitespace(words);
    if words.is_empty() {
        return None;
    }
    let prefix = head.trim_end_matches(|ch: char| ch.is_ascii_digit());
    if !YTDLP_SEARCH_PREFIXES.contains(&prefix) {
        return None;
    }
    let count = match &head[prefix.len()..] {
        "" => 1,
        digits => digits.parse::<usize>().ok()?.clamp(1, 20),
    };
    Some(format!("{prefix}{count}:{words}"))
}

/// What `yt_dlp_search` and the downloads by search words hand yt-dlp: a
/// search expression from the allowlist, or a search page's URL.
pub(super) fn build_ytdlp_search_source(
    search_source: Option<&str>,
    query: &str,
    limit: usize,
) -> Result<String, String> {
    let query = normalize_whitespace(query);
    let limit = limit.clamp(1, 20);
    let search_source = search_source
        .map(normalize_whitespace)
        .filter(|value| !value.is_empty());

    let Some(source) = search_source else {
        return if query.is_empty() {
            Err("query is required".to_string())
        } else {
            Ok(format!("ytsearch{limit}:{query}"))
        };
    };
    if YTDLP_SEARCH_PREFIXES.contains(&source.as_str()) {
        return if query.is_empty() {
            Err("query is required".to_string())
        } else {
            Ok(format!("{source}{limit}:{query}"))
        };
    }
    if let Some(expression) = parse_ytdlp_search_expression(&source) {
        return if query.is_empty() {
            Ok(expression)
        } else {
            Err("search_source に完全な yt-dlp 検索式を指定する場合は query を空にしてください".to_string())
        };
    }
    if source.contains("://") || source.starts_with("//") {
        if !query.is_empty() {
            return Err("search_source に URL を指定する場合は query を空にしてください".to_string());
        }
        return Ok(check_public_http_url_shape(&source)?.to_string());
    }
    Err(format!(
        "search_source は {} のどれか、その検索式 (例: ytsearch5:語)、または検索ページの http/https の URL にしてください",
        YTDLP_SEARCH_PREFIXES.join(", ")
    ))
}

pub(super) fn normalize_virtual_path(path: &str) -> String {
    let mut value = path.trim().replace('\\', "/");
    if value.is_empty() {
        return String::new();
    }
    while value.contains("//") {
        value = value.replace("//", "/");
    }
    if !value.starts_with('/') {
        value = format!("/{value}");
    }
    if value.len() > 1 {
        while value.ends_with('/') {
            value.pop();
        }
    }
    value
}

pub(super) fn virtual_parent_and_name(path: &str) -> (String, String) {
    let normalized = normalize_virtual_path(path);
    if normalized == "/" {
        return ("/".to_string(), String::new());
    }
    let fs_path = FsPath::new(&normalized);
    let name = fs_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();
    let parent = fs_path
        .parent()
        .and_then(|p| p.to_str())
        .map(normalize_virtual_path)
        .filter(|p| !p.is_empty())
        .unwrap_or_else(|| "/".to_string());
    (parent, name)
}

pub(super) fn file_ext_lower(name: &str) -> String {
    FsPath::new(name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

pub(super) fn is_text_extension(ext: &str) -> bool {
    matches!(
        ext,
        "txt"
            | "md"
            | "markdown"
            | "json"
            | "jsonl"
            | "csv"
            | "tsv"
            | "yaml"
            | "yml"
            | "toml"
            | "ini"
            | "cfg"
            | "conf"
            | "log"
            | "xml"
            | "html"
            | "htm"
            | "css"
            | "js"
            | "jsx"
            | "ts"
            | "tsx"
            | "py"
            | "rs"
            | "go"
            | "java"
            | "c"
            | "cc"
            | "cpp"
            | "h"
            | "hpp"
            | "cs"
            | "rb"
            | "php"
            | "sh"
            | "bash"
            | "zsh"
            | "fish"
            | "ps1"
            | "bat"
            | "cmd"
            | "sql"
            | "diff"
            | "patch"
            | "tex"
            | "svg"
    )
}

pub(super) fn image_exts() -> HashSet<&'static str> {
    [
        "png", "jpg", "jpeg", "webp", "gif", "bmp", "tif", "tiff", "heic", "heif",
    ]
    .into_iter()
    .collect()
}

pub(super) fn document_exts() -> HashSet<&'static str> {
    [
        "pdf", "doc", "docx", "ppt", "pptx", "xls", "xlsx", "odt", "ods", "odp", "rtf",
    ]
    .into_iter()
    .collect()
}

#[derive(Debug, Clone, Copy)]
struct YtDlpCommandCandidate {
    program: &'static str,
    args: &'static [&'static str],
}

fn yt_dlp_spawn_retryable(error: &std::io::Error) -> bool {
    matches!(
        error.kind(),
        std::io::ErrorKind::NotFound | std::io::ErrorKind::PermissionDenied
    ) || matches!(error.raw_os_error(), Some(8) | Some(193))
}

fn yt_dlp_output_retryable(output: &std::process::Output) -> bool {
    let mut message = String::from_utf8_lossy(&output.stderr).to_string();
    if message.trim().is_empty() {
        message = String::from_utf8_lossy(&output.stdout).to_string();
    }
    let message = message.to_ascii_lowercase();
    message.contains("no module named yt_dlp")
        || message.contains("no module named yt_dlp.__main__")
        || message.contains("bad interpreter")
        || message.contains("command not found")
        || message.contains("not recognized as an internal or external command")
        || (message.contains("no such file or directory")
            && (message.contains("python") || message.contains("yt-dlp")))
}

fn yt_dlp_output_error(output: &std::process::Output) -> String {
    let stderr = trim_text(&String::from_utf8_lossy(&output.stderr), 1200);
    let stdout = trim_text(&String::from_utf8_lossy(&output.stdout), 1200);
    let message = if !stderr.trim().is_empty() {
        stderr
    } else {
        stdout
    };
    if message.contains("No module named yt_dlp") {
        return "yt-dlp が利用できません。Python 環境に yt-dlp をインストールしてください。"
            .to_string();
    }
    if message.trim().is_empty() {
        return "yt-dlp failed".to_string();
    }
    message
}

fn yt_dlp_command_candidates() -> Vec<YtDlpCommandCandidate> {
    let mut candidates = vec![
        YtDlpCommandCandidate {
            program: "yt-dlp",
            args: &[],
        },
        YtDlpCommandCandidate {
            program: "python3",
            args: &["-m", "yt_dlp"],
        },
        YtDlpCommandCandidate {
            program: "python",
            args: &["-m", "yt_dlp"],
        },
    ];
    if cfg!(windows) {
        candidates.push(YtDlpCommandCandidate {
            program: "py",
            args: &["-3", "-m", "yt_dlp"],
        });
        candidates.push(YtDlpCommandCandidate {
            program: "py",
            args: &["-m", "yt_dlp"],
        });
    }
    candidates
}

/// Runs yt-dlp with every connection it opens going through a proxy that
/// lets only the public web's addresses and ports through
/// (security-review-2026-10-06.md SR-23). yt-dlp follows redirects to any
/// host and port and resolves names itself, so checking the URL first did not
/// keep it off the loopback; the proxy checks each connection yt-dlp opens,
/// redirects included. It carries HTTP only: a download fetches with
/// yt-dlp's own downloaders (`--downloader native`) and only the formats on
/// HTTP(S) or native HLS (`YTDLP_VIDEO_FORMATS`, SC-48), so that no other
/// program connects past it. `AI_YTDLP_ALLOW_PRIVATE_URLS` turns the URL
/// checks off, and the proxy with them.
pub(super) async fn run_ytdlp_command<S>(args: &[S]) -> Result<std::process::Output, String>
where
    S: AsRef<str>,
{
    if allow_private_ytdlp_urls() {
        return run_ytdlp_through(None, args).await;
    }
    let proxy = crate::common::egress_proxy::EgressProxy::start(
        crate::common::egress_proxy::EgressPolicy::public_web(),
    )
    .await
    .map_err(|error| format!("yt-dlp の通信を中継できません: {error}"))?;
    run_ytdlp_through(Some(&proxy), args).await
}

pub(super) async fn run_ytdlp_through<S>(
    proxy: Option<&crate::common::egress_proxy::EgressProxy>,
    args: &[S],
) -> Result<std::process::Output, String>
where
    S: AsRef<str>,
{
    run_ytdlp_in(proxy, args, None).await
}

/// [`run_ytdlp_command`], with yt-dlp writing what it downloads into
/// `workspace` (relative `--output` names land there).
pub(super) async fn run_ytdlp_download<S>(
    args: &[S],
    workspace: &std::sync::Arc<crate::common::converter::Workspace>,
) -> Result<std::process::Output, String>
where
    S: AsRef<str>,
{
    if allow_private_ytdlp_urls() {
        return run_ytdlp_in(None, args, Some(workspace)).await;
    }
    let proxy = crate::common::egress_proxy::EgressProxy::start(
        crate::common::egress_proxy::EgressPolicy::public_web(),
    )
    .await
    .map_err(|error| format!("yt-dlp の通信を中継できません: {error}"))?;
    run_ytdlp_in(Some(&proxy), args, Some(workspace)).await
}

/// How long one yt-dlp run may take: a long download, not one that never ends.
const YTDLP_RUN_LIMIT: Duration = Duration::from_secs(6 * 60 * 60);

/// The most yt-dlp may print: the JSON of a search or a playlist.
const YTDLP_STDOUT_MAX: usize = 64 * 1024 * 1024;

/// yt-dlp through the converter launcher: it parses pages from anywhere and
/// runs ffmpeg on what it downloads, so it runs as the converter user, with
/// an emptied environment, in a workspace of its own (or `workspace`)
/// rather than as root (security-review-2026-10-06.md SR-44).
async fn run_ytdlp_in<S>(
    proxy: Option<&crate::common::egress_proxy::EgressProxy>,
    args: &[S],
    workspace: Option<&std::sync::Arc<crate::common::converter::Workspace>>,
) -> Result<std::process::Output, String>
where
    S: AsRef<str>,
{
    use crate::common::converter::Converter;
    let mut last_spawn_error: Option<String> = None;
    let mut last_output_error: Option<String> = None;
    for candidate in yt_dlp_command_candidates() {
        // The one converter that keeps the network: it fetches, through the
        // egress proxy (security-review-2026-10-07.md SC-13).
        let mut command = Converter::with_network(candidate.program, workspace);
        command.args(candidate.args);
        if let Some(proxy) = proxy {
            // Before the caller's arguments, which end with `--` and the target.
            command.args(["--proxy".to_string(), proxy.url()]);
        }
        command.args(args.iter().map(|arg| arg.as_ref()));
        let (command, _workspace) = command
            .into_command()
            .map_err(|error| format!("yt-dlp を起動できませんでした: {error}"))?;
        let command = tokio::process::Command::from(command);
        // Stops with whatever stops the operation (PA-252); its stdout is
        // capped and stderr kept by its end, as every converter's (SC-14).
        match crate::common::process::run_capped(command, YTDLP_RUN_LIMIT, YTDLP_STDOUT_MAX).await {
            Ok(output) => {
                if output.status.success() {
                    return Ok(output);
                }
                let error = yt_dlp_output_error(&output);
                if yt_dlp_output_retryable(&output) {
                    last_output_error = Some(format!(
                        "{candidate_program}: {error}",
                        candidate_program = candidate.program
                    ));
                    continue;
                }
                return Err(error);
            }
            Err(crate::common::process::RunError::Spawn(error)) if yt_dlp_spawn_retryable(&error) => {
                last_spawn_error = Some(format!(
                    "{candidate_program}: {error}",
                    candidate_program = candidate.program
                ));
            }
            Err(crate::common::process::RunError::Spawn(error)) => {
                return Err(format!("yt-dlp を起動できませんでした: {error}"));
            }
            Err(error) => return Err(format!("yt-dlp: {error}")),
        }
    }

    Err(match last_output_error.or(last_spawn_error) {
        Some(error) => format!(
            "yt-dlp を起動できませんでした。`yt-dlp` か `python -m yt_dlp` を利用できる環境を確認してください: {error}"
        ),
        None => "yt-dlp を起動できませんでした。`yt-dlp` か `python -m yt_dlp` を利用できる環境を確認してください.".to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// SC-50: a failed request's URL (path and query too) does not reach
    /// the user or the model; the rest of the message does.
    #[test]
    fn a_shown_error_names_no_url() {
        let raw = "SearXNG request failed: error sending request for url (http://127.0.0.1:8888/search?q=x&format=json)";
        assert_eq!(shown_error(raw), "SearXNG request failed: error sending request for url (<url>)");
        let mcp = "MCP start failed: https://mcp.example.com/sse/sk-live-SECRET?token=abc timed out";
        let shown = shown_error(mcp);
        assert!(!shown.contains("SECRET") && !shown.contains("token=abc") && shown.contains("timed out"), "{shown}");
        assert_eq!(shown_error("path not found: /a.txt"), "path not found: /a.txt");
        assert!(!ToolResult::err("web_search", "c", 1, raw.to_string()).content.contains("127.0.0.1"));
    }

    #[test]
    fn build_ytdlp_search_source_defaults_to_youtube() {
        let source = build_ytdlp_search_source(None, "初音ミク", 5).unwrap();
        assert_eq!(source, "ytsearch5:初音ミク");
    }

    #[test]
    fn build_ytdlp_search_source_supports_site_prefixes() {
        let source = build_ytdlp_search_source(Some("nicosearch"), "初音ミク", 10).unwrap();
        assert_eq!(source, "nicosearch10:初音ミク");
    }

    #[test]
    fn build_ytdlp_search_source_supports_search_urls() {
        let source =
            build_ytdlp_search_source(Some("https://www.nicovideo.jp/search/初音ミク"), "", 10)
                .unwrap();
        // The url crate's form: what yt-dlp gets is what was checked.
        assert_eq!(
            source,
            "https://www.nicovideo.jp/search/%E5%88%9D%E9%9F%B3%E3%83%9F%E3%82%AF"
        );
    }

    #[test]
    fn build_ytdlp_search_source_supports_raw_search_expressions() {
        let source = build_ytdlp_search_source(Some("ytsearch20:初音ミク"), "", 5).unwrap();
        assert_eq!(source, "ytsearch20:初音ミク");
    }

    #[test]
    fn build_ytdlp_search_source_rejects_url_with_query() {
        let error =
            build_ytdlp_search_source(Some("https://www.nicovideo.jp/search/"), "初音ミク", 10)
                .unwrap_err();
        assert!(error.contains("query"));
    }
}

#[cfg(test)]
mod ytdlp_target_tests {
    use super::*;
    use crate::common::egress_proxy::{EgressPolicy, EgressProxy};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::io::AsyncWriteExt;

    /// security-review-2026-10-06.md SR-23: the check applied only to values
    /// that began with a lower-case `http://`. Everything yt-dlp would read
    /// as a request somewhere is refused, whatever its spelling.
    #[test]
    fn only_allowlisted_searches_and_public_web_urls_reach_ytdlp() {
        for refused in [
            "HTTP://127.0.0.1:6333/",
            "HtTp://127.0.0.1/collections",
            "//127.0.0.1:6333/collections",
            "127.0.0.1:6333/collections",
            "localhost:6333/collections",
            "http://[::1]/",
            "http://[::ffff:127.0.0.1]/",
            "http://0x7f.1/",
            "http://2130706433/",
            "http://169.254.169.254/latest/meta-data/",
            "https://example.com:6333/",
            "https://user:secret@example.com/",
            "file:///etc/passwd",
            "ftp://example.com/x",
            "-o/tmp/x",
            "ytsearchall:cats",
            "evilsearch5:cats",
            "ytsearch5:",
        ] {
            assert!(ytdlp_target(refused).is_err(), "{refused}");
        }
        for (accepted, sent) in [
            ("HTTPS://Example.com/watch?v=1", "https://example.com/watch?v=1"),
            ("https://www.youtube.com/watch?v=x", "https://www.youtube.com/watch?v=x"),
            ("ytsearch:cats", "ytsearch1:cats"),
            ("nicosearchdate30:初音ミク", "nicosearchdate20:初音ミク"),
        ] {
            assert_eq!(ytdlp_target(accepted).unwrap(), sent, "{accepted}");
        }
    }

    #[test]
    fn a_search_source_is_a_prefix_an_expression_or_a_search_page() {
        for (source, query) in [
            ("127.0.0.1:6333/collections", ""),
            ("//127.0.0.1:6333", "x"),
            ("//127.0.0.1:6333", ""),
            ("HTTP://127.0.0.1:6333/", ""),
            ("localhost", "x"),
            ("evil:x", ""),
        ] {
            assert!(build_ytdlp_search_source(Some(source), query, 5).is_err(), "{source} / {query}");
        }
        assert_eq!(
            build_ytdlp_search_source(Some("gvsearch"), "cats", 3).unwrap(),
            "gvsearch3:cats"
        );
    }

    /// A server on the loopback that answers with `response` and counts the
    /// requests it got.
    async fn server(response: String) -> (u16, Arc<AtomicUsize>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let hits = Arc::new(AtomicUsize::new(0));
        let counted = hits.clone();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                counted.fetch_add(1, Ordering::SeqCst);
                let response = response.clone();
                tokio::spawn(async move {
                    let mut buffer = [0u8; 4096];
                    let _ = tokio::io::AsyncReadExt::read(&mut stream, &mut buffer).await;
                    let _ = stream.write_all(response.as_bytes()).await;
                    let _ = stream.shutdown().await;
                });
            }
        });
        (port, hits)
    }

    /// What the proxy is for, with the real yt-dlp: a page that answers 302
    /// to a service on another port. yt-dlp follows it on its own (the
    /// first run, which shows the gap); through the proxy that allows only
    /// the page, the service is never reached. Skipped where yt-dlp is not
    /// installed.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn ytdlp_reaches_a_redirect_target_only_without_the_proxy() {
        if std::process::Command::new("yt-dlp").arg("--version").output().is_err() {
            eprintln!("yt-dlp is not installed; skipped");
            return;
        }
        let (inner_port, inner_hits) =
            server("HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 6\r\nConnection: close\r\n\r\nsecret".to_string()).await;
        let (outer_port, outer_hits) = server(format!(
            "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:{inner_port}/collections\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        ))
        .await;
        let page = format!("http://127.0.0.1:{outer_port}/watch");
        let args = [
            "--dump-single-json",
            "--no-playlist",
            "--no-warnings",
            "--skip-download",
            "--ignore-config",
            "--",
            page.as_str(),
        ];

        let _ = run_ytdlp_through(None, &args).await;
        assert!(outer_hits.load(Ordering::SeqCst) >= 1);
        assert!(
            inner_hits.load(Ordering::SeqCst) >= 1,
            "yt-dlp followed the redirect by itself"
        );

        inner_hits.store(0, Ordering::SeqCst);
        outer_hits.store(0, Ordering::SeqCst);
        let proxy = EgressProxy::start(EgressPolicy::custom(vec![outer_port], |ip| ip.is_loopback()))
            .await
            .unwrap();
        let result = run_ytdlp_through(Some(&proxy), &args).await;
        assert!(result.is_err(), "{result:?}");
        assert!(outer_hits.load(Ordering::SeqCst) >= 1, "the page went through the proxy");
        assert_eq!(inner_hits.load(Ordering::SeqCst), 0, "the redirect did not");
    }
}
