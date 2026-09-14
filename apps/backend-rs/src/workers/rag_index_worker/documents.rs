//! Document text extraction (PDF / Office / XML / RTF) and the subprocess plumbing it needs.
//!
//! Split out of the former single workers/rag_index_worker.rs (6,628 lines).

use super::*;

pub(super) fn native_log_root() -> PathBuf {
    env_optional_string("RAG_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/var/lib/rag-system"))
        .join("logs")
        .join("native")
}

pub(super) async fn collect_logged_output<R>(
    reader: R,
    label: String,
    stream_name: &'static str,
) -> String
where
    R: tokio::io::AsyncRead + Unpin + Send + 'static,
{
    let mut text = String::new();
    let mut lines = BufReader::new(reader).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let line = line.trim_end().to_string();
        if line.is_empty() {
            continue;
        }
        if !text.is_empty() {
            text.push('\n');
        }
        text.push_str(&line);
        // Live mirror of a child process's output. Which of our own streams
        // it was echoed on used to be a parameter; the subscriber owns that
        // now, so the child's stream name survives as a field instead.
        tracing::info!(label, stream = stream_name, "{line}");
    }
    text
}

pub(super) async fn run_command_with_live_logging(
    command: &mut Command,
    label: &str,
) -> Result<std::process::Output, String> {
    command.stdout(Stdio::piped());
    command.stderr(Stdio::piped());

    let mut child = command
        .spawn()
        .map_err(|error| format!("{label} execution failed: {error}"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| format!("{label} stdout was not captured"))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| format!("{label} stderr was not captured"))?;

    let stdout_task = tokio::spawn(collect_logged_output(stdout, label.to_string(), "stdout"));
    let stderr_task = tokio::spawn(collect_logged_output(stderr, label.to_string(), "stderr"));

    let status = child
        .wait()
        .await
        .map_err(|error| format!("{label} execution failed: {error}"))?;
    let stdout = stdout_task.await.unwrap_or_default();
    let stderr = stderr_task.await.unwrap_or_default();

    Ok(std::process::Output {
        status,
        stdout: stdout.into_bytes(),
        stderr: stderr.into_bytes(),
    })
}

#[derive(Debug, Clone)]
pub(super) struct TempWorkspace {
    pub(super) dir: PathBuf,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct DocumentTextResult {
    pub(super) text: String,
    pub(super) method: String,
    pub(super) warnings: Vec<String>,
}

impl TempWorkspace {
    pub(super) fn new(prefix: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("{}-{}", prefix, Uuid::new_v4()));
        let _ = std::fs::create_dir_all(&dir);
        Self { dir }
    }
}

impl Drop for TempWorkspace {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

pub(super) fn extract_xml_text(data: &[u8]) -> String {
    let Ok(text) = std::str::from_utf8(data) else {
        return String::new();
    };
    let Ok(document) = roxmltree::Document::parse(text) else {
        return String::new();
    };
    let mut chunks = Vec::new();
    for node in document.descendants() {
        if node.is_text() {
            if let Some(text) = node.text() {
                let trimmed = text.trim();
                if !trimmed.is_empty() {
                    chunks.push(trimmed.to_string());
                }
            }
        }
    }
    normalize_whitespace(&chunks.join(" "))
}

// Entry-name patterns for the OOXML containers. These are matched once per
// archive entry, so they are compiled once per process rather than once per
// entry (clippy's `regex_in_a_loop`).
fn docx_part_pattern() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^word/(?:header|footer|footnotes|endnotes)\d*\.xml$")
            .expect("valid docx part regex")
    })
}

fn pptx_slide_pattern() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^ppt/slides/slide\d+\.xml$").expect("valid pptx slide regex"))
}

fn xlsx_sheet_pattern() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^xl/worksheets/sheet\d+\.xml$").expect("valid xlsx sheet regex")
    })
}

pub(super) fn extract_zip_xml_text(data: &[u8], ext: &str) -> DocumentTextResult {
    use std::io::Cursor;
    let mut warnings = Vec::new();
    let mut archive = match zip::ZipArchive::new(Cursor::new(data)) {
        Ok(archive) => archive,
        Err(error) => {
            return DocumentTextResult {
                text: String::new(),
                method: "zip_xml".to_string(),
                warnings: vec![format!("failed to open archive: {error}")],
            };
        }
    };

    let mut names = Vec::new();
    if ext == "docx" {
        for index in 0..archive.len() {
            if let Ok(file) = archive.by_index(index) {
                let name = file.name().to_string();
                if name == "word/document.xml" || docx_part_pattern().is_match(&name) {
                    names.push(name);
                }
            }
        }
    } else if ext == "pptx" {
        for index in 0..archive.len() {
            if let Ok(file) = archive.by_index(index) {
                let name = file.name().to_string();
                if pptx_slide_pattern().is_match(&name) {
                    names.push(name);
                }
            }
        }
        names.sort();
    } else if ext == "xlsx" {
        for index in 0..archive.len() {
            if let Ok(file) = archive.by_index(index) {
                let name = file.name().to_string();
                if name == "xl/sharedStrings.xml" || xlsx_sheet_pattern().is_match(&name) {
                    names.push(name);
                }
            }
        }
    } else if matches!(ext, "odt" | "ods" | "odp") {
        names.push("content.xml".to_string());
    }

    let mut chunks = Vec::new();
    for name in names.into_iter().take(160) {
        match archive.by_name(&name) {
            Ok(mut entry) => {
                let mut data = Vec::new();
                if std::io::copy(&mut entry, &mut data).is_ok() {
                    let text = extract_xml_text(&data);
                    if !text.trim().is_empty() {
                        chunks.push(text);
                    }
                }
            }
            Err(error) => warnings.push(format!("failed to read {name}: {error}")),
        }
    }

    DocumentTextResult {
        text: chunks.join("\n"),
        method: "zip_xml".to_string(),
        warnings,
    }
}

/// RTF control words, hex escapes and group braces, compiled once rather than
/// on every RTF file.
fn rtf_patterns() -> &'static [Regex; 3] {
    static RE: OnceLock<[Regex; 3]> = OnceLock::new();
    RE.get_or_init(|| {
        [
            Regex::new(r#"\\'[0-9a-fA-F]{2}"#).expect("valid rtf hex escape regex"),
            Regex::new(r#"\\[a-zA-Z]+\d* ?"#).expect("valid rtf control word regex"),
            Regex::new(r#"[{}]"#).expect("valid rtf group regex"),
        ]
    })
}

pub(super) fn extract_rtf_text(data: &[u8], mime: &str) -> DocumentTextResult {
    let decoded = decode_text_bytes(data, mime, None);
    let text = rtf_patterns()
        .iter()
        .fold(decoded, |text, pattern| {
            pattern.replace_all(&text, " ").into_owned()
        });
    DocumentTextResult {
        text: normalize_whitespace(&text),
        method: "rtf".to_string(),
        warnings: Vec::new(),
    }
}

/// Run a text-extraction command, killing it once it outlives the configured
/// timeout.
///
/// The timeouts from `RuntimeConfig` used to be accepted and then ignored, so
/// a wedged `pdftotext`/`soffice` hung this worker indefinitely.
pub(super) fn run_extraction_command(
    program: &str,
    args: &[String],
    timeout_seconds: u64,
) -> Result<std::process::Output, String> {
    use std::io::Read;
    use std::process::Stdio;

    let mut child = std::process::Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| error.to_string())?;

    // Drain both pipes on their own threads: a full pipe buffer would block
    // the child while we wait for it to exit.
    let mut child_stdout = child.stdout.take();
    let mut child_stderr = child.stderr.take();
    let stdout_reader = std::thread::spawn(move || {
        let mut buffer = Vec::new();
        if let Some(pipe) = child_stdout.as_mut() {
            let _ = pipe.read_to_end(&mut buffer);
        }
        buffer
    });
    let stderr_reader = std::thread::spawn(move || {
        let mut buffer = Vec::new();
        if let Some(pipe) = child_stderr.as_mut() {
            let _ = pipe.read_to_end(&mut buffer);
        }
        buffer
    });

    let deadline = Instant::now() + Duration::from_secs(timeout_seconds.max(1));
    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if Instant::now() >= deadline {
                    timed_out = true;
                    let _ = child.kill();
                    break child.wait().map_err(|error| error.to_string())?;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(error) => return Err(error.to_string()),
        }
    };

    let stdout = stdout_reader.join().unwrap_or_default();
    let stderr = stderr_reader.join().unwrap_or_default();
    if timed_out {
        return Err(format!(
            "timed out after {}s and was killed",
            timeout_seconds.max(1)
        ));
    }
    Ok(std::process::Output {
        status,
        stdout,
        stderr,
    })
}

pub(super) fn extract_pdf_text(source_path: &Path, timeout_seconds: u64) -> DocumentTextResult {
    let Some(binary) = which("pdftotext") else {
        return DocumentTextResult {
            text: String::new(),
            method: "pdftotext".to_string(),
            warnings: vec!["pdftotext is not available".to_string()],
        };
    };

    let args = vec![
        "-layout".to_string(),
        "-enc".to_string(),
        "UTF-8".to_string(),
        "-nopgbrk".to_string(),
        source_path.to_string_lossy().to_string(),
        "-".to_string(),
    ];
    let output = run_extraction_command(&binary, &args, timeout_seconds);
    match output {
        Ok(output) if output.status.success() => DocumentTextResult {
            text: String::from_utf8_lossy(&output.stdout).trim().to_string(),
            method: "pdftotext".to_string(),
            warnings: Vec::new(),
        },
        Ok(output) => {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
            let detail = if !stderr.is_empty() {
                stderr
            } else if !stdout.is_empty() {
                stdout
            } else {
                format!("pdftotext exited with {}", output.status)
            };
            DocumentTextResult {
                text: String::new(),
                method: "pdftotext".to_string(),
                warnings: vec![detail],
            }
        }
        Err(error) => DocumentTextResult {
            text: String::new(),
            method: "pdftotext".to_string(),
            warnings: vec![format!("pdftotext failed: {error}")],
        },
    }
}

pub(super) fn extract_with_soffice(source_path: &Path, timeout_seconds: u64) -> DocumentTextResult {
    let Some(binary) = which("soffice").or_else(|| which("libreoffice")) else {
        return DocumentTextResult {
            text: String::new(),
            method: "soffice".to_string(),
            warnings: vec!["soffice is not available".to_string()],
        };
    };

    let workspace = TempWorkspace::new("rag-soffice");
    let args = vec![
        "--headless".to_string(),
        "--convert-to".to_string(),
        "txt:Text".to_string(),
        "--outdir".to_string(),
        workspace.dir.to_string_lossy().to_string(),
        source_path.to_string_lossy().to_string(),
    ];
    let output = run_extraction_command(&binary, &args, timeout_seconds);
    let result = match output {
        Ok(output) if output.status.success() => {
            let expected_names = vec![
                source_path
                    .with_extension("txt")
                    .file_name()
                    .map(|s| s.to_os_string()),
                Some(std::ffi::OsString::from(format!(
                    "{}.txt",
                    source_path
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or("output")
                ))),
            ];
            let mut found = None;
            for candidate in expected_names.into_iter().flatten() {
                let candidate_path = workspace.dir.join(candidate);
                if candidate_path.exists() {
                    found = Some(candidate_path);
                    break;
                }
            }
            if found.is_none() {
                if let Ok(entries) = std::fs::read_dir(&workspace.dir) {
                    for entry in entries.flatten() {
                        if entry
                            .path()
                            .extension()
                            .and_then(|s| s.to_str())
                            .map(|ext| ext.eq_ignore_ascii_case("txt"))
                            .unwrap_or(false)
                        {
                            found = Some(entry.path());
                            break;
                        }
                    }
                }
            }
            if let Some(path) = found {
                match std::fs::read_to_string(&path) {
                    Ok(text) => DocumentTextResult {
                        text: normalize_whitespace(&text),
                        method: "soffice".to_string(),
                        warnings: Vec::new(),
                    },
                    Err(error) => DocumentTextResult {
                        text: String::new(),
                        method: "soffice".to_string(),
                        warnings: vec![format!("failed to read soffice output: {error}")],
                    },
                }
            } else {
                DocumentTextResult {
                    text: String::new(),
                    method: "soffice".to_string(),
                    warnings: vec!["soffice did not create a text file".to_string()],
                }
            }
        }
        Ok(output) => {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
            let detail = if !stderr.is_empty() {
                stderr
            } else if !stdout.is_empty() {
                stdout
            } else {
                format!("soffice exited with {}", output.status)
            };
            DocumentTextResult {
                text: String::new(),
                method: "soffice".to_string(),
                warnings: vec![detail],
            }
        }
        Err(error) => DocumentTextResult {
            text: String::new(),
            method: "soffice".to_string(),
            warnings: vec![format!("soffice failed: {error}")],
        },
    };
    drop(workspace);
    result
}

pub(super) fn extract_document_text(
    filename: &str,
    file_bytes: &[u8],
    config: &RuntimeConfig,
) -> DocumentTextResult {
    let ext = file_ext_lower(filename);
    match ext.as_str() {
        "pdf" => {
            let workspace = TempWorkspace::new("rag-pdf");
            let input_path = workspace.dir.join(format!("input.{}", ext));
            let _ = std::fs::write(&input_path, file_bytes);
            let result = extract_pdf_text(&input_path, config.pdf_to_text_timeout_seconds);
            drop(workspace);
            result
        }
        "docx" | "pptx" | "xlsx" | "odt" | "ods" | "odp" => extract_zip_xml_text(file_bytes, &ext),
        "rtf" => extract_rtf_text(file_bytes, "text/rtf"),
        "doc" | "ppt" | "xls" => {
            let workspace = TempWorkspace::new("rag-soffice-src");
            let input_path = workspace.dir.join(format!("input.{}", ext));
            let _ = std::fs::write(&input_path, file_bytes);
            let result = extract_with_soffice(&input_path, config.soffice_timeout_seconds);
            drop(workspace);
            result
        }
        _ => {
            if is_document_extension(&ext) {
                let workspace = TempWorkspace::new("rag-doc");
                let input_path = workspace.dir.join(format!("input.{}", ext));
                let _ = std::fs::write(&input_path, file_bytes);
                let result = extract_with_soffice(&input_path, config.soffice_timeout_seconds);
                drop(workspace);
                result
            } else {
                DocumentTextResult {
                    text: String::new(),
                    method: "none".to_string(),
                    warnings: vec![format!("unsupported document extension: {ext}")],
                }
            }
        }
    }
}

pub(super) fn which(program: &str) -> Option<String> {
    let path = std::env::var_os("PATH")?;
    for candidate in std::env::split_paths(&path) {
        let full = candidate.join(program);
        if full.exists() {
            return Some(full.to_string_lossy().to_string());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The three OOXML entry-name patterns used to be compiled inside the
    /// per-entry loop. Hoisting them must not change which entries match.
    #[test]
    fn ooxml_entry_patterns_select_the_same_parts() {
        assert!(docx_part_pattern().is_match("word/header2.xml"));
        assert!(docx_part_pattern().is_match("word/footnotes.xml"));
        assert!(!docx_part_pattern().is_match("word/document.xml"));
        assert!(!docx_part_pattern().is_match("word/theme/theme1.xml"));

        assert!(pptx_slide_pattern().is_match("ppt/slides/slide12.xml"));
        assert!(!pptx_slide_pattern().is_match("ppt/slides/_rels/slide1.xml.rels"));
        assert!(!pptx_slide_pattern().is_match("ppt/slideLayouts/slideLayout1.xml"));

        assert!(xlsx_sheet_pattern().is_match("xl/worksheets/sheet3.xml"));
        assert!(!xlsx_sheet_pattern().is_match("xl/worksheets/_rels/sheet1.xml.rels"));
        assert!(!xlsx_sheet_pattern().is_match("xl/sharedStrings.xml"));
    }

    #[test]
    fn rtf_extraction_strips_control_words_hex_escapes_and_braces() {
        let rtf = br"{\rtf1\ansi\deff0 {\b Hello} \'41 world\par }";
        let result = extract_rtf_text(rtf, "application/rtf");
        assert_eq!(result.method, "rtf");
        assert_eq!(result.text, "Hello world");
    }
}
