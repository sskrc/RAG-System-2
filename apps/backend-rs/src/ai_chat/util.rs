use super::*;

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

    // A source/search expression must never look like a yt-dlp option flag.
    if search_source.as_deref().is_some_and(|s| s.starts_with('-')) {
        return Err("invalid search_source".to_string());
    }

    match search_source {
        Some(source) if is_http_url_like(&source) => {
            if query.is_empty() {
                Ok(source)
            } else {
                Err("search_source に URL を指定する場合は query を空にしてください".to_string())
            }
        }
        Some(source) => {
            if source.contains(':') {
                if query.is_empty() {
                    Ok(source)
                } else {
                    Err("search_source に完全な yt-dlp 検索式を指定する場合は query を空にしてください".to_string())
                }
            } else if query.is_empty() {
                Err("query is required".to_string())
            } else {
                Ok(format!("{source}{limit}:{query}"))
            }
        }
        None => {
            if query.is_empty() {
                Err("query is required".to_string())
            } else {
                Ok(format!("ytsearch{limit}:{query}"))
            }
        }
    }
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

pub(super) async fn run_ytdlp_command<S>(args: &[S]) -> Result<std::process::Output, String>
where
    S: AsRef<str>,
{
    let mut last_spawn_error: Option<String> = None;
    let mut last_output_error: Option<String> = None;
    for candidate in yt_dlp_command_candidates() {
        let mut command = tokio::process::Command::new(candidate.program);
        command.args(candidate.args);
        command.args(args.iter().map(|arg| arg.as_ref()));
        // Stops with whatever stops the operation (PA-252).
        command.kill_on_drop(true);
        match command.output().await {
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
            Err(error) if yt_dlp_spawn_retryable(&error) => {
                last_spawn_error = Some(format!(
                    "{candidate_program}: {error}",
                    candidate_program = candidate.program
                ));
            }
            Err(error) => {
                return Err(format!("yt-dlp を起動できませんでした: {error}"));
            }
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
        assert_eq!(source, "https://www.nicovideo.jp/search/初音ミク");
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
