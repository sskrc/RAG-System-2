//! The text of a document (PDF / Office / OpenDocument / XML / RTF) and the
//! subprocess plumbing it needs, for everything that reads a document: the
//! RAG index worker and the chat (an attachment, a file of the conversation).
//!
//! The index kept this to itself (the old workers/rag_index_worker/documents.rs)
//! while the chat read a PDF as its bytes (ai-router-2026-11-01.md A5). One
//! extraction, through the converter sandbox, serves both
//! (chat-document-text-2026-11-01.md).

use crate::common::media_types::is_document_extension;
use crate::common::text::{decode_text_bytes, normalize_whitespace};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::OnceLock;
use std::time::Duration;
use uuid::Uuid;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DocumentTextResult {
    pub text: String,
    pub method: String,
    pub warnings: Vec<String>,
    /// Nothing was learned about the document: the extractor did not run (the
    /// converter broker was out of reach, or dropped the run), which says
    /// nothing of the document, and a later try may read it. A document that
    /// an extractor ran on and could not read is not this: it is indexed by
    /// its name (security-review-2026-10-10.md SD-16).
    #[serde(default)]
    pub retry: bool,
    /// The line of `text` each page starts on (0-based, as `str::lines`
    /// counts them), for a document whose pages the extractor said (a PDF):
    /// where in it a piece of its text is (chat-answer-sources-2026-11-24.md).
    /// Empty when it said none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub page_lines: Vec<usize>,
}

/// A scratch directory `<prefix>-<uuid>` that goes when dropped.
fn temp_workspace(work_kind: &str, prefix: &str) -> crate::common::scratch::ScratchPath {
    let dir = crate::common::scratch::work_dir(work_kind).join(format!("{}-{}", prefix, Uuid::new_v4()));
    let _ = std::fs::create_dir_all(&dir);
    crate::common::scratch::ScratchPath::new(dir)
}

fn extract_xml_text(data: &[u8]) -> String {
    let Ok(text) = std::str::from_utf8(data) else {
        return String::new();
    };
    // A part nested deeper than the parser can recurse would abort the worker
    // on every retry (security-review-2026-10-06.md SR-19).
    if !crate::common::xml_depth::nesting_within(text, crate::common::xml_depth::MAX_XML_NESTING) {
        return String::new();
    }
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

/// The most of one part (`word/document.xml`, a slide, a sheet) and of all
/// parts together that the extraction decompresses. zip's decoders do not
/// stop at the size an entry declares, so a small document could unpack to
/// tens of GB into memory (security-review-2026-10-06.md SR-30). A part past
/// its limit is skipped with a warning; the index keeps 4 MiB of text anyway.
const ZIP_XML_PART_MAX_BYTES: u64 = 32 * 1024 * 1024;
const ZIP_XML_TOTAL_MAX_BYTES: u64 = 64 * 1024 * 1024;

fn extract_zip_xml_text(data: &[u8], ext: &str) -> DocumentTextResult {
    zip_xml_text(std::io::Cursor::new(data), ext)
}

/// [`extract_zip_xml_text`] of a file read where it lies: only the parts read
/// are decompressed, so a slide deck of gigabytes of pictures is not held.
fn zip_xml_text<R: std::io::Read + std::io::Seek>(reader: R, ext: &str) -> DocumentTextResult {
    let mut warnings = Vec::new();
    let mut archive = match crate::common::zip_open::open(reader) {
        Ok(archive) => archive,
        Err(error) => {
            return DocumentTextResult {
                text: String::new(),
                method: "zip_xml".to_string(),
                warnings: vec![format!("failed to open archive: {error}")],
                ..Default::default()
            };
        }
    };

    // Names come from the central directory; reading an encrypted part below
    // fails per part with a warning.
    let entry_names = || archive.file_names().filter_map(Result::ok).map(|name| name.into_owned());
    let mut names: Vec<String> = Vec::new();
    if ext == "docx" {
        names.extend(
            entry_names()
                .filter(|name| name == "word/document.xml" || docx_part_pattern().is_match(name)),
        );
    } else if ext == "pptx" {
        names.extend(entry_names().filter(|name| pptx_slide_pattern().is_match(name)));
        names.sort();
    } else if ext == "xlsx" {
        names.extend(entry_names().filter(|name| {
            name == "xl/sharedStrings.xml" || xlsx_sheet_pattern().is_match(name)
        }));
    } else if matches!(ext, "odt" | "ods" | "odp") {
        names.push("content.xml".to_string());
    }

    let mut chunks = Vec::new();
    let mut budget = ZIP_XML_TOTAL_MAX_BYTES;
    for name in names.into_iter().take(160) {
        if budget == 0 {
            warnings.push(format!("stopped at {name}: the parts read reached {ZIP_XML_TOTAL_MAX_BYTES} bytes"));
            break;
        }
        // A part a C library would decompress is not read (`zip_open::check_part_method`).
        if let Err(error) = crate::common::zip_open::check_part_method(&mut archive, &name) {
            warnings.push(format!("skipped {name}: {error}"));
            continue;
        }
        match archive.by_name(&name) {
            Ok(entry) => {
                // Counted as decompressed, one byte past the limit to tell
                // "exactly at" from "over".
                let limit = ZIP_XML_PART_MAX_BYTES.min(budget);
                let mut data = Vec::new();
                if std::io::Read::read_to_end(&mut std::io::Read::take(entry, limit + 1), &mut data).is_ok() {
                    budget = budget.saturating_sub(data.len() as u64);
                    if data.len() as u64 > limit {
                        warnings.push(format!("skipped {name}: larger than {limit} bytes"));
                        continue;
                    }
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
        ..Default::default()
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

fn extract_rtf_text(data: &[u8], mime: &str) -> DocumentTextResult {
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
        ..Default::default()
    }
}

/// What pdftotext or soffice printed, as a result: the text on success,
/// what it said (or how it ended) otherwise.
fn extraction_result(
    method: &str,
    output: Result<std::process::Output, crate::common::process::RunError>,
    text: impl FnOnce(&str) -> String,
) -> DocumentTextResult {
    let failed = |warning: String| DocumentTextResult {
        text: String::new(),
        method: method.to_string(),
        warnings: vec![warning],
        ..Default::default()
    };
    match output {
        Ok(output) if output.status.success() => DocumentTextResult {
            text: text(&String::from_utf8_lossy(&output.stdout)),
            method: method.to_string(),
            warnings: Vec::new(),
            ..Default::default()
        },
        Ok(output) => {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
            failed(if !stderr.is_empty() {
                stderr
            } else if !stdout.is_empty() {
                stdout
            } else {
                format!("{method} exited with {}", output.status)
            })
        }
        // The run did not happen, or the broker dropped it: not the
        // document's doing, so it is tried again later (SD-16).
        Err(error) => DocumentTextResult {
            retry: matches!(error, crate::common::process::RunError::Spawn(_) | crate::common::process::RunError::Wait(_)),
            ..failed(format!("{method} failed: {error}"))
        },
    }
}

/// pdftotext and soffice start through the converter launcher, like ffmpeg:
/// as a user of their own, in a workspace of their own, and from a worker
/// that is not root, through the converter broker. They ran as this worker
/// (rag-index), so one that a crafted document took over kept its HOME and
/// scratch directory, and with them the documents of whoever was indexed
/// after (security-review-2026-10-07.md SC-18).
fn extract_pdf_text(source_path: &Path, timeout_seconds: u64) -> DocumentTextResult {
    if which("pdftotext").is_none() {
        return DocumentTextResult {
            text: String::new(),
            method: "pdftotext".to_string(),
            warnings: vec!["pdftotext is not available".to_string()],
            ..Default::default()
        };
    }
    pdf_text(crate::common::converter::Converter::new("pdftotext"), source_path, timeout_seconds)
}

fn pdf_text(mut command: crate::common::converter::Converter, source_path: &Path, timeout_seconds: u64) -> DocumentTextResult {
    // The PDF on stdin: a descriptor this worker opened. The stdin of a
    // regular file seeks, which a PDF needs.
    // With its page breaks (a form feed after each page): they say the
    // pages, and are taken out of the text (`pdf_pages`).
    command
        .args(["-layout", "-enc", "UTF-8", "-", "-"])
        .stdin_file(source_path);
    let output = command.run_blocking(Duration::from_secs(timeout_seconds.max(1)));
    let mut result = extraction_result("pdftotext", output, str::to_string);
    let (text, page_lines) = pdf_pages(&result.text);
    result.text = text;
    result.page_lines = page_lines;
    result
}

/// pdftotext's text without its page breaks, trimmed, and the line each page
/// starts on in it. A page ends with a break, so the text after the last one
/// is no page.
fn pdf_pages(raw: &str) -> (String, Vec<usize>) {
    let pages: Vec<&str> = raw.split('\u{c}').collect();
    let mut text = String::with_capacity(raw.len());
    let mut starts = Vec::with_capacity(pages.len());
    let mut line = 0usize;
    for (index, page) in pages.iter().enumerate() {
        if index > 0 && index + 1 == pages.len() && page.trim().is_empty() {
            break;
        }
        if index > 0 && !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
            line += 1;
        }
        starts.push(line);
        text.push_str(page);
        line += page.matches('\n').count();
    }
    // The text is trimmed as it always was: the lines that go from its head
    // move every page up by as many.
    let head = text.len() - text.trim_start().len();
    let lines_gone = text[..head].matches('\n').count();
    let starts = if text.trim().is_empty() { Vec::new() } else { starts.into_iter().map(|start| start.saturating_sub(lines_gone)).collect() };
    (text.trim().to_string(), starts)
}

fn extract_with_soffice(source_path: &Path, timeout_seconds: u64) -> DocumentTextResult {
    let Some(program) = ["soffice", "libreoffice"].into_iter().find(|name| which(name).is_some()) else {
        return DocumentTextResult {
            text: String::new(),
            method: "soffice".to_string(),
            warnings: vec!["soffice is not available".to_string()],
            ..Default::default()
        };
    };
    soffice_text(crate::common::converter::Converter::new(program), source_path, timeout_seconds)
}

fn soffice_text(mut command: crate::common::converter::Converter, source_path: &Path, timeout_seconds: u64) -> DocumentTextResult {
    // soffice takes only a path: a copy in its workspace. `--cat` prints the
    // text with the filter `--convert-to txt:Text` used, so nothing comes
    // back as a file. The profile goes in the workspace, new each run
    // (SC-15): `$HOME` is soffice's own expansion of the workspace it is
    // given as HOME. Left to find its home, a converter uid with no account
    // stops with "User installation could not be completed", or hangs.
    let extension = source_path
        .extension()
        .and_then(|ext| ext.to_str())
        .filter(|ext| ext.bytes().all(|byte| byte.is_ascii_alphanumeric()))
        .unwrap_or("bin");
    let name = format!("input.{extension}");
    command
        .copy_in(source_path, &name)
        .args(["-env:UserInstallation=file://$HOME/profile", "--headless", "--cat", &name]);
    let output = command.run_blocking(Duration::from_secs(timeout_seconds.max(1)));
    extraction_result("soffice", output, normalize_whitespace)
}

/// Where and how long the extractors run. The index worker and the chat each
/// have a work directory of their own (`scratch::work_dir`), and read the
/// timeouts from the same settings.
#[derive(Debug, Clone)]
pub struct DocumentTextConfig {
    /// The kind of the work directory the input is written in.
    pub work_kind: &'static str,
    pub pdf_to_text_timeout_seconds: u64,
    pub soffice_timeout_seconds: u64,
}

impl DocumentTextConfig {
    const DEFAULT_PDFTOTEXT_TIMEOUT_SECONDS: u64 = 60;
    const DEFAULT_SOFFICE_TIMEOUT_SECONDS: u64 = 60;

    pub fn from_env(work_kind: &'static str) -> Self {
        Self {
            work_kind,
            pdf_to_text_timeout_seconds: crate::common::env::env_u64(
                "AI_DOCUMENT_PDFTOTEXT_TIMEOUT_SECONDS",
                Self::DEFAULT_PDFTOTEXT_TIMEOUT_SECONDS,
            ),
            soffice_timeout_seconds: crate::common::env::env_u64(
                "AI_DOCUMENT_SOFFICE_TIMEOUT_SECONDS",
                Self::DEFAULT_SOFFICE_TIMEOUT_SECONDS,
            ),
        }
    }
}

/// `file_bytes` in a file of the work directory (named `input.<ext>`, which
/// is all the extractor sees of the name), and `run` on it. The file goes
/// when this returns. A file that could not be written says nothing of the
/// document, so it is tried again later.
fn with_input_file(
    config: &DocumentTextConfig,
    prefix: &str,
    ext: &str,
    file_bytes: &[u8],
    run: impl FnOnce(&Path) -> DocumentTextResult,
) -> DocumentTextResult {
    let workspace = temp_workspace(config.work_kind, prefix);
    let input_path = workspace.path().join(format!("input.{ext}"));
    if let Err(error) = std::fs::write(&input_path, file_bytes) {
        return DocumentTextResult {
            method: "workspace".to_string(),
            warnings: vec![format!("failed to write the input: {error}")],
            retry: true,
            ..Default::default()
        };
    }
    run(&input_path)
}

/// The text of a document (PDF / Office / OpenDocument / RTF) by its name's
/// extension, through the converter sandbox. Blocking: pdftotext and soffice
/// run up to their timeouts ([`extract_document_text_async`] for a caller on
/// the runtime).
pub fn extract_document_text(filename: &str, file_bytes: &[u8], config: &DocumentTextConfig) -> DocumentTextResult {
    let ext = crate::common::media_types::extension_lower(filename).unwrap_or_default();
    match ext.as_str() {
        "pdf" => with_input_file(config, "rag-pdf", &ext, file_bytes, |path| {
            extract_pdf_text(path, config.pdf_to_text_timeout_seconds)
        }),
        "docx" | "pptx" | "xlsx" | "odt" | "ods" | "odp" => extract_zip_xml_text(file_bytes, &ext),
        "rtf" => extract_rtf_text(file_bytes, "text/rtf"),
        // The old binary formats, and any other kind the app calls a document.
        _ if is_document_extension(&ext) => with_input_file(config, "rag-soffice-src", &ext, file_bytes, |path| {
            extract_with_soffice(path, config.soffice_timeout_seconds)
        }),
        _ => DocumentTextResult {
            text: String::new(),
            method: "none".to_string(),
            warnings: vec![format!("unsupported document extension: {ext}")],
            ..Default::default()
        },
    }
}

/// The most of an RTF file read for its words: RTF is read whole, and is text.
const RTF_AT_MAX_BYTES: u64 = 64 * 1024 * 1024;

/// [`extract_document_text`] of the file at `path`, named `filename`, read
/// where it lies and never held whole: pdftotext reads it as its stdin, the
/// Office XML is read part by part, soffice gets a copy in its workspace.
/// For a file of gigabytes (a chat attachment: chat-attachments-documents-office-2026-11-29.md).
pub fn extract_document_text_at(filename: &str, path: &Path, config: &DocumentTextConfig) -> DocumentTextResult {
    let ext = crate::common::media_types::extension_lower(filename).unwrap_or_default();
    let failed = |method: &str, error: std::io::Error| DocumentTextResult {
        method: method.to_string(),
        warnings: vec![format!("failed to open the input: {error}")],
        retry: true,
        ..Default::default()
    };
    match ext.as_str() {
        "pdf" => extract_pdf_text(path, config.pdf_to_text_timeout_seconds),
        "docx" | "pptx" | "xlsx" | "odt" | "ods" | "odp" => match std::fs::File::open(path) {
            Ok(file) => zip_xml_text(std::io::BufReader::new(file), &ext),
            Err(error) => failed("zip_xml", error),
        },
        "rtf" => match std::fs::File::open(path) {
            Ok(file) => {
                let mut data = Vec::new();
                match std::io::Read::read_to_end(&mut std::io::Read::take(file, RTF_AT_MAX_BYTES), &mut data) {
                    Ok(_) => extract_rtf_text(&data, "text/rtf"),
                    Err(error) => failed("rtf", error),
                }
            }
            Err(error) => failed("rtf", error),
        },
        // soffice is told the type by the name of its copy: a file kept under
        // an id, with no extension, is named first.
        _ if is_document_extension(&ext) => {
            if path.extension().and_then(|found| found.to_str()).is_some_and(|found| found.eq_ignore_ascii_case(&ext)) {
                extract_with_soffice(path, config.soffice_timeout_seconds)
            } else {
                with_named_copy(config, &ext, path, |named| extract_with_soffice(named, config.soffice_timeout_seconds))
            }
        }
        _ => DocumentTextResult {
            text: String::new(),
            method: "none".to_string(),
            warnings: vec![format!("unsupported document extension: {ext}")],
            ..Default::default()
        },
    }
}

/// A link (or a copy, across disks) of `path` named `input.<ext>` in a work
/// directory, and `run` on it.
fn with_named_copy(config: &DocumentTextConfig, ext: &str, path: &Path, run: impl FnOnce(&Path) -> DocumentTextResult) -> DocumentTextResult {
    let workspace = temp_workspace(config.work_kind, "rag-soffice-src");
    let named = workspace.path().join(format!("input.{ext}"));
    let made = std::fs::hard_link(path, &named).or_else(|_| std::fs::copy(path, &named).map(|_| ()));
    if let Err(error) = made {
        return DocumentTextResult {
            method: "workspace".to_string(),
            warnings: vec![format!("failed to name the input: {error}")],
            retry: true,
            ..Default::default()
        };
    }
    run(&named)
}

/// [`extract_document_text_at`] on a blocking thread.
pub async fn extract_document_text_at_async(filename: String, path: std::path::PathBuf, config: DocumentTextConfig) -> DocumentTextResult {
    tokio::task::spawn_blocking(move || extract_document_text_at(&filename, &path, &config))
        .await
        .unwrap_or_else(|error| DocumentTextResult {
            method: "extraction".to_string(),
            warnings: vec![format!("the extraction did not finish: {error}")],
            retry: true,
            ..Default::default()
        })
}

/// [`extract_document_text`] on a blocking thread. A thread that did not
/// finish says nothing of the document either, so it is tried again.
pub async fn extract_document_text_async(
    filename: String,
    file_bytes: Vec<u8>,
    config: DocumentTextConfig,
) -> DocumentTextResult {
    tokio::task::spawn_blocking(move || extract_document_text(&filename, &file_bytes, &config))
        .await
        .unwrap_or_else(|error| DocumentTextResult {
            method: "extraction".to_string(),
            warnings: vec![format!("the extraction did not finish: {error}")],
            retry: true,
            ..Default::default()
        })
}

fn which(program: &str) -> Option<String> {
    let path = crate::common::env::env_raw("PATH")?;
    for candidate in std::env::split_paths(&path) {
        let full = candidate.join(program);
        if full.exists() {
            return Some(full.to_string_lossy().to_string());
        }
    }
    None
}

#[cfg(test)]
/// A one-page PDF that says `text`, with its cross-reference table.
pub(crate) fn pdf_saying(text: &str) -> Vec<u8> {
    let stream = format!("BT /F1 24 Tf 20 60 Td ({text}) Tj ET");
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>".to_string(),
        format!("<< /Length {} >>\nstream\n{stream}\nendstream", stream.len()),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_string(),
    ];
    let mut pdf = b"%PDF-1.4\n".to_vec();
    let mut offsets = Vec::new();
    for (index, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend(format!("{} 0 obj\n{object}\nendobj\n", index + 1).bytes());
    }
    let xref = pdf.len();
    pdf.extend(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).bytes());
    for offset in offsets {
        pdf.extend(format!("{offset:010} 00000 n \n").bytes());
    }
    pdf.extend(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", objects.len() + 1).bytes());
    pdf
}

#[cfg(test)]
mod tests {
    use super::*;

    /// pdftotext's page breaks say the pages and are taken out: the text is the
    /// one the chat and the index always read, and each page's first line is
    /// known (chat-answer-sources-2026-11-24.md).
    #[test]
    fn the_pages_of_a_pdf_are_counted_and_their_breaks_taken_out() {
        let (text, starts) = pdf_pages("\n\n  一\n二\n\u{c}三\n\u{c}\u{c}四\n五\n\u{c}");
        assert_eq!(text, "一\n二\n三\n四\n五");
        assert!(!text.contains('\u{c}'));
        // Page 3 is blank: it starts where page 4 does.
        assert_eq!(starts, [0, 2, 3, 3]);
        let page_of = |line: usize| starts.partition_point(|start| *start <= line);
        assert_eq!((0..5).map(page_of).collect::<Vec<_>>(), [1, 1, 2, 4, 4]);
        assert_eq!(pdf_pages(""), (String::new(), Vec::new()));
        assert_eq!(pdf_pages("一ページだけ\n"), ("一ページだけ".to_string(), vec![0]));
    }

    /// SD-16: a document that an extractor never ran on (the broker out of
    /// reach, a run it dropped) is tried again, not completed by its name;
    /// one it ran on and could not read (it timed out, exited with an error,
    /// said nothing) is indexed by its name as before.
    #[test]
    fn an_extractor_that_did_not_run_is_tried_again() {
        use crate::common::process::RunError;
        let run = |output: Result<std::process::Output, RunError>| extraction_result("pdftotext", output, |text| text.trim().to_string());
        let ran = |code: i32, stdout: &str| std::process::Output {
            status: std::os::unix::process::ExitStatusExt::from_raw(code << 8),
            stdout: stdout.as_bytes().to_vec(),
            stderr: Vec::new(),
        };
        assert!(run(Err(RunError::Spawn(std::io::Error::other("no broker")))).retry);
        assert!(run(Err(RunError::Wait(std::io::Error::other("the broker dropped the run")))).retry);
        assert!(!run(Err(RunError::TimedOut(Duration::from_secs(60)))).retry);
        assert!(!run(Err(RunError::OutputTooLarge(1))).retry);
        assert!(!run(Ok(ran(1, ""))).retry, "a document it could not read");
        let text = run(Ok(ran(0, " the words \n")));
        assert!(!text.retry && text.text == "the words");
    }

    /// pdftotext and soffice start through the converter launcher (SC-18)
    /// and still give the text: pdftotext reads the PDF on its stdin,
    /// soffice a copy in its workspace and prints it with `--cat`.
    #[test]
    fn pdftotext_and_soffice_give_the_text_through_the_converter() {
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-sc18-documents").unwrap();
        if crate::common::converter::installed("pdftotext") {
            let pdf = dir.path().join("input.pdf");
            std::fs::write(&pdf, pdf_saying("Hello SC18 pdf")).unwrap();
            let result = extract_pdf_text(&pdf, 60);
            assert!(result.text.contains("Hello SC18 pdf"), "{result:?}");
            assert!(result.warnings.is_empty(), "{result:?}");
        } else {
            crate::common::converter::skipped("pdftotext is not installed");
        }
        if crate::common::converter::installed("soffice") {
            let rtf = dir.path().join("input.rtf");
            std::fs::write(&rtf, "{\\rtf1\\ansi Hello SC18 soffice\\par}").unwrap();
            let result = extract_with_soffice(&rtf, 120);
            if result.text.is_empty() && result.warnings.is_empty() {
                // soffice is installed and gives nothing for a plain RTF: it cannot run here (no profile directory, no display libraries).
                crate::common::converter::skipped("soffice is installed but converts nothing here");
                return;
            }
            assert!(result.text.contains("Hello SC18 soffice"), "{result:?}");
            // A file soffice could not read: an error, not an empty text.
            let broken = dir.path().join("input.xls");
            std::fs::write(&broken, [0u8; 64]).unwrap();
            let result = extract_with_soffice(&broken, 120);
            if result.text.is_empty() && result.warnings.is_empty() {
                // Whether soffice says so (its exit status and its stderr) is its version's: this one converts the file to nothing without a word.
                crate::common::converter::skipped("this soffice does not report a file it cannot read");
            } else {
                assert!(result.text.is_empty() && !result.warnings.is_empty(), "{result:?}");
            }
        } else {
            crate::common::converter::skipped("soffice is not installed");
        }
    }

    /// The same through the converter broker, as the index worker runs them
    /// when it is not root (SC-18): the PDF as stdin and the copy for soffice
    /// cross the socket as descriptors.
    #[test]
    fn pdftotext_and_soffice_give_the_text_through_the_broker() {
        use crate::common::converter::Converter;
        let (socket, dir) = rag_core::convert_broker::test_broker::broker();
        if crate::common::converter::installed("pdftotext") {
            let pdf = dir.path().join("input.pdf");
            std::fs::write(&pdf, pdf_saying("Hello SC18 broker")).unwrap();
            let result = pdf_text(Converter::through_broker("pdftotext", &socket), &pdf, 60);
            assert!(result.text.contains("Hello SC18 broker"), "{result:?}");
        } else {
            crate::common::converter::skipped("pdftotext is not installed");
        }
        if crate::common::converter::installed("soffice") {
            let rtf = dir.path().join("input.rtf");
            std::fs::write(&rtf, "{\\rtf1\\ansi Hello SC18 broker soffice\\par}").unwrap();
            let result = soffice_text(Converter::through_broker("soffice", &socket), &rtf, 120);
            assert!(result.text.contains("Hello SC18 broker soffice"), "{result:?}");
        } else {
            crate::common::converter::skipped("soffice is not installed");
        }
    }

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

    /// security-review-2026-10-06.md SR-19: a part nested deeper than the
    /// parser can recurse gives no text instead of aborting the worker.
    #[test]
    fn a_part_nested_too_deep_is_skipped() {
        let deep = "<a>".repeat(100_000);
        assert_eq!(extract_xml_text(deep.as_bytes()), "");
        assert_eq!(extract_xml_text(b"<w><t>kept</t></w>"), "kept");
    }

    /// A ZIP whose parts are `(name, xml)`, deflated.
    fn ooxml(parts: &[(&str, &[u8])]) -> Vec<u8> {
        use std::io::Write;
        let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for (name, xml) in parts {
            writer.start_file(*name, options).unwrap();
            writer.write_all(xml).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    /// `<a>`, `size` bytes of spaces (a few KB deflated), and the text.
    fn padded_xml(size: usize, text: &str) -> Vec<u8> {
        let mut xml = b"<a>".to_vec();
        xml.resize(size, b' ');
        xml.extend(format!("{text}</a>").as_bytes());
        xml
    }

    /// security-review-2026-10-06.md SR-30: a part past its limit is
    /// skipped, not unpacked into memory; the other parts are still read.
    #[test]
    fn a_part_past_its_limit_is_skipped() {
        let big = padded_xml(ZIP_XML_PART_MAX_BYTES as usize + 1, "never");
        let docx = ooxml(&[("word/document.xml", &big), ("word/header1.xml", b"<h>kept</h>")]);
        let result = extract_zip_xml_text(&docx, "docx");
        assert_eq!(result.text, "kept");
        assert!(result.warnings.iter().any(|warning| warning.contains("skipped word/document.xml")), "{:?}", result.warnings);
    }

    /// A part compressed with what a C library decompresses is skipped; the others are read.
    #[test]
    fn a_part_that_is_neither_stored_nor_deflated_is_skipped() {
        use std::io::Write;
        let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for (name, method, text) in [("word/document.xml", zip::CompressionMethod::Zstd, "<a>never</a>"), ("word/header1.xml", zip::CompressionMethod::Stored, "<h>kept</h>")] {
            writer.start_file(name, zip::write::SimpleFileOptions::default().compression_method(method)).unwrap();
            writer.write_all(text.as_bytes()).unwrap();
        }
        let docx = writer.finish().unwrap().into_inner();
        let result = extract_zip_xml_text(&docx, "docx");
        assert_eq!(result.text, "kept");
        assert!(result.warnings.iter().any(|warning| warning.contains("skipped word/document.xml")), "{:?}", result.warnings);
    }

    /// The parts together stop at their own limit: two parts just under the
    /// per-part limit leave too little for a third.
    #[test]
    fn the_parts_stop_at_their_total() {
        let part = padded_xml(ZIP_XML_PART_MAX_BYTES as usize - 1024, "slide");
        let pptx = ooxml(&[
            ("ppt/slides/slide1.xml", &part),
            ("ppt/slides/slide2.xml", &part),
            ("ppt/slides/slide3.xml", &part),
        ]);
        let result = extract_zip_xml_text(&pptx, "pptx");
        assert_eq!(result.text, "slide\nslide");
        let left = ZIP_XML_TOTAL_MAX_BYTES - 2 * part.len() as u64;
        assert!(
            result.warnings.iter().any(|warning| warning == &format!("skipped ppt/slides/slide3.xml: larger than {left} bytes")),
            "{:?}",
            result.warnings
        );
    }

    #[test]
    fn rtf_extraction_strips_control_words_hex_escapes_and_braces() {
        let rtf = br"{\rtf1\ansi\deff0 {\b Hello} \'41 world\par }";
        let result = extract_rtf_text(rtf, "application/rtf");
        assert_eq!(result.method, "rtf");
        assert_eq!(result.text, "Hello world");
    }

    fn config() -> DocumentTextConfig {
        DocumentTextConfig { work_kind: "document-text-tests", pdf_to_text_timeout_seconds: 60, soffice_timeout_seconds: 120 }
    }

    /// By the name's extension, with no tool to run: a docx and an odt are
    /// read from their XML, an rtf from its text, and the same bytes under a
    /// name this does not know are not read at all.
    #[test]
    fn a_document_is_read_by_its_extension() {
        let docx = ooxml(&[("word/document.xml", b"<w:document xmlns:w=\"urn:w\"><w:p><w:t>Hello docx</w:t></w:p></w:document>")]);
        let result = extract_document_text("memo.DOCX", &docx, &config());
        assert_eq!((result.text.as_str(), result.method.as_str()), ("Hello docx", "zip_xml"), "{result:?}");
        let odt = ooxml(&[("content.xml", b"<office:document-content xmlns:office=\"urn:o\" xmlns:text=\"urn:t\"><text:p>Hello odt</text:p></office:document-content>")]);
        assert_eq!(extract_document_text("memo.odt", &odt, &config()).text, "Hello odt");
        let rtf = extract_document_text("memo.rtf", br"{\rtf1\ansi Hello rtf\par}", &config());
        assert_eq!((rtf.text.as_str(), rtf.method.as_str()), ("Hello rtf", "rtf"), "{rtf:?}");
        let unknown = extract_document_text("memo.xyzzy", &docx, &config());
        assert!(unknown.text.is_empty() && unknown.method == "none" && !unknown.retry, "{unknown:?}");
    }

    /// A file that is not what its name says gives no text and a reason, and
    /// is no reason to try it again (the extractor ran, the document is
    /// what is wrong).
    #[test]
    fn a_broken_document_gives_no_text_and_a_reason() {
        let result = extract_document_text("memo.docx", b"this is not a zip", &config());
        assert!(result.text.is_empty() && !result.retry, "{result:?}");
        assert!(result.warnings.iter().any(|warning| warning.contains("failed to open archive")), "{result:?}");
        // An archive with none of a docx's parts has nothing to read either.
        let empty = ooxml(&[("other.xml", b"<a>x</a>")]);
        assert!(extract_document_text("memo.docx", &empty, &config()).text.is_empty());
    }

    /// The async door gives what the blocking one does.
    #[tokio::test]
    async fn the_async_door_gives_the_same_text() {
        let docx = ooxml(&[("word/document.xml", b"<d><t>Hello async</t></d>")]);
        let result = extract_document_text_async("a.docx".to_string(), docx, config()).await;
        assert_eq!(result.text, "Hello async");
    }
}
