//! Turning a file into IndexUnits: chunking, text decoding, and the per-modality unit builders.
//!
//! Split out of the former single workers/rag_index_worker.rs (6,628 lines).

use super::*;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct IndexUnit {
    pub(super) unit_type: String,
    pub(super) modality: String,
    pub(super) source_text: String,
    pub(super) display_text: String,
    pub(super) summary: String,
    pub(super) search_text: String,
    pub(super) search_role: String,
    pub(super) metadata: Map<String, Value>,
}

pub(super) fn normalize_virtual_path(value: &str) -> Option<String> {
    let mut path = value.trim().replace('\\', "/");
    if path.is_empty() {
        return None;
    }
    while path.contains("//") {
        path = path.replace("//", "/");
    }
    if !path.starts_with('/') {
        path = format!("/{path}");
    }
    while path.len() > 1 && path.ends_with('/') {
        path.pop();
    }
    Some(path)
}

pub(super) fn file_ext_lower(name: &str) -> String {
    Path::new(name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

pub(super) use crate::common::text::decode_text_bytes;
pub(super) use crate::common::document_text::DocumentTextResult;

pub(super) fn normalize_whitespace(text: &str) -> String {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\s+").expect("valid whitespace regex"))
        .replace_all(text, " ")
        .trim()
        .to_string()
}

pub(super) fn trim_for_payload(text: &str, limit: usize) -> String {
    let value = text.to_string();
    if value.chars().count() <= limit {
        return value;
    }
    value.chars().take(limit).collect::<String>() + "\n...[truncated]"
}

pub(super) fn trim_text_for_prompt(text: &str, limit: usize) -> String {
    normalize_whitespace(text)
        .chars()
        .take(limit)
        .collect::<String>()
}

pub(super) fn prepare_indexable_image_bytes(bytes: &[u8], max_pixels: u64) -> Result<Vec<u8>, String> {
    let decoded = image::load_from_memory(bytes).map_err(|error| error.to_string())?;
    // `to_rgb8` always copies; most photos decode as RGB8 already.
    let image = match decoded {
        image::DynamicImage::ImageRgb8(_) => decoded,
        other => image::DynamicImage::ImageRgb8(other.to_rgb8()),
    };
    let pixel_count = u64::from(image.width()) * u64::from(image.height());
    let image = if max_pixels > 0 && pixel_count > max_pixels {
        let scale = (max_pixels as f64 / pixel_count as f64).sqrt();
        let target_width = ((image.width() as f64) * scale).max(1.0).round() as u32;
        let target_height = ((image.height() as f64) * scale).max(1.0).round() as u32;
        image.thumbnail(target_width, target_height)
    } else {
        image
    };

    let mut cursor = Cursor::new(Vec::new());
    image
        .write_to(&mut cursor, ImageFormat::Png)
        .map_err(|error| error.to_string())?;
    Ok(cursor.into_inner())
}

/// [`prepare_indexable_image_bytes`] on a blocking thread: a large photo
/// takes seconds to decode and write again. The original comes back with it.
pub(super) async fn indexable_image_of(bytes: Vec<u8>, max_pixels: u64) -> (Vec<u8>, Result<Vec<u8>, String>) {
    let prepared = tokio::task::spawn_blocking(move || {
        let prepared = prepare_indexable_image_bytes(&bytes, max_pixels);
        (bytes, prepared)
    })
    .await;
    match prepared {
        Ok(prepared) => prepared,
        Err(error) => std::panic::resume_unwind(error.into_panic()),
    }
}

/// The backend's address for keeping what was read out of the file's version
/// `analyzed_version`. The backend keeps it only while that is the file's
/// version, and answers 409 otherwise (project-review-fixes-2026-12-26.md).
pub(super) fn analysis_path(file_uuid: &str, what: &str, analyzed_version: u64) -> String {
    format!("files/{file_uuid}/metadata/{what}?analyzed_version={analyzed_version}")
}

/// The most of a document's original the index reads; a larger one is
/// indexed by its name (security-review-2026-10-06.md SR-30).
pub(super) const MAX_DOCUMENT_FETCH_BYTES: usize = 256 * 1024 * 1024;
/// The most of an image's original the index reads; past it the backend's
/// thumbnail stands in.
pub(super) const MAX_IMAGE_FETCH_BYTES: usize = 256 * 1024 * 1024;
/// A thumbnail is the backend's own small WebP; this only bounds a broken one.
const MAX_THUMBNAIL_FETCH_BYTES: usize = 16 * 1024 * 1024;

/// The original image, or `None` when it is past [`MAX_IMAGE_FETCH_BYTES`].
pub(super) async fn fetch_index_image_bytes(
    backend: &BackendClient,
    file_uuid: &str,
) -> Result<Option<(Vec<u8>, String)>, String> {
    match backend
        .get_bytes(&format!("files/{file_uuid}"), Duration::from_secs(180), MAX_IMAGE_FETCH_BYTES)
        .await
    {
        Ok(Some(Fetched::Body(bytes, content_type))) => Ok(Some((bytes, content_type))),
        Ok(Some(Fetched::TooLarge)) => Ok(None),
        Ok(None) => Err("failed to fetch image bytes".to_string()),
        Err(error) => Err(error),
    }
}

/// The backend's thumbnail of the file.
async fn fetch_index_thumbnail(
    backend: &BackendClient,
    file_uuid: &str,
) -> Result<Option<(Vec<u8>, String)>, String> {
    match backend
        .get_bytes(
            &format!("files/{file_uuid}/thumbnail"),
            Duration::from_secs(180),
            MAX_THUMBNAIL_FETCH_BYTES,
        )
        .await?
    {
        Some(Fetched::Body(bytes, content_type)) => Ok(Some((bytes, content_type))),
        Some(Fetched::TooLarge) => Err("the thumbnail is too large".to_string()),
        None => Ok(None),
    }
}

pub(super) fn chunk_text(
    text: &str,
    filename: Option<&str>,
    chunk_size: usize,
    overlap_lines: usize,
) -> Vec<String> {
    chunk_text_spans(text, filename, chunk_size, overlap_lines).into_iter().map(|chunk| chunk.text).collect()
}

/// A piece of a text as [`chunk_text_spans`] cuts it, and the lines of the
/// text it was cut from (0-based, both ends included, as `str::lines` counts
/// them): where in the file a hit is (chat-answer-sources-2026-11-24.md).
#[derive(Debug, Clone, PartialEq)]
pub(super) struct TextChunk {
    pub text: String,
    pub first_line: usize,
    pub last_line: usize,
}

/// [`chunk_text`], with the lines each piece was cut from.
pub(super) fn chunk_text_spans(
    text: &str,
    filename: Option<&str>,
    chunk_size: usize,
    overlap_lines: usize,
) -> Vec<TextChunk> {
    let mut is_code = false;
    let mut func_pattern: Option<Regex> = None;
    if let Some(filename) = filename {
        let ext = file_ext_lower(filename);
        if ext == "py" {
            is_code = true;
            func_pattern = Some(Regex::new(r"^\s*(def\s|class\s|@)").expect("valid python regex"));
        } else if matches!(
            ext.as_str(),
            "rs" | "ts" | "tsx" | "js" | "jsx" | "c" | "cpp" | "h" | "java" | "go" | "php"
        ) {
            is_code = true;
            func_pattern = Some(
                Regex::new(r"^\s*(fn\s|pub\s+fn\s|async\s+fn\s|function\s|class\s|const\s+.*=>|void\s|int\s|func\s)")
                    .expect("valid code regex"),
            );
        }
    }

    let mut chunks: Vec<TextChunk> = Vec::new();
    let mut current: Vec<String> = Vec::new();
    // The line `current[0]` is; the lines in `current` follow on from it.
    let mut current_first: usize = 0;
    let mut current_length: usize = 0;
    let func_pattern = func_pattern;
    // Overlap must leave room for new content, or every chunk is mostly the
    // previous one. One third bounds the worst-case re-emission to 1.5x.
    let overlap_char_cap = chunk_size / 3;
    let piece = |lines: &[String], first: usize| TextChunk { text: lines.join("\n"), first_line: first, last_line: first + lines.len() - 1 };

    for (index, line) in text.lines().enumerate() {
        // 改行を含まない巨大な1行 (minified JSON / 整形なし文字起こし等) は
        // 行単位の分割では1チャンクに丸ごと残り、埋め込みサーバーの
        // バッチ上限を超えるため、文字数ウィンドウで強制分割する。
        if line.chars().count() >= chunk_size {
            if !current.is_empty() {
                chunks.push(piece(&current, current_first));
                current = Vec::new();
                current_length = 0;
            }
            let chars: Vec<char> = line.chars().collect();
            let mut start = 0;
            while start < chars.len() {
                let end = (start + chunk_size).min(chars.len());
                chunks.push(TextChunk { text: chars[start..end].iter().collect(), first_line: index, last_line: index });
                start = end;
            }
            continue;
        }

        if is_code
            && func_pattern
                .as_ref()
                .map(|pattern| current_length >= chunk_size / 2 && pattern.is_match(line))
                .unwrap_or(false)
            && !current.is_empty()
        {
            chunks.push(piece(&current, current_first));
            current = retain_overlap(current, overlap_lines, overlap_char_cap);
            current_first = index - current.len();
            current_length = current.iter().map(|l| l.chars().count() + 1).sum();
        }

        if current.is_empty() {
            current_first = index;
        }
        current.push(line.to_string());
        current_length += line.chars().count() + 1;
        if current_length >= chunk_size {
            chunks.push(piece(&current, current_first));
            current = retain_overlap(current, overlap_lines, overlap_char_cap);
            current_first = index + 1 - current.len();
            current_length = current.iter().map(|l| l.chars().count() + 1).sum();
        }
    }

    if !current.is_empty() {
        chunks.push(piece(&current, current_first));
    }

    chunks
        .into_iter()
        .map(|chunk| TextChunk { text: chunk.text.trim().to_string(), ..chunk })
        .filter(|chunk| !chunk.text.is_empty())
        .collect()
}

/// Trailing lines carried into the next chunk, bounded by line count AND by
/// characters. With paragraph-per-line text (Japanese prose, PDF/Office
/// extraction, OCR, transcripts) three lines can already exceed `chunk_size`;
/// keeping them unconditionally made each chunk almost entirely overlap and
/// emitted up to ~3.9x the input (AI.md #4, audit doc since deleted).
pub(super) fn retain_overlap(lines: Vec<String>, overlap_lines: usize, max_chars: usize) -> Vec<String> {
    let mut kept: Vec<String> = Vec::new();
    let mut kept_chars = 0usize;
    for line in lines.into_iter().rev().take(overlap_lines) {
        let cost = line.chars().count() + 1;
        if kept_chars + cost > max_chars {
            break;
        }
        kept_chars += cost;
        kept.push(line);
    }
    kept.reverse();
    kept
}

pub(super) fn build_path_only_unit(filename: &str, _path: Option<&str>, modality: &str) -> IndexUnit {
    let label = match modality {
        "image" => "画像ファイル",
        "audio" => "音声ファイル",
        "video" => "動画ファイル",
        "song" => "曲データ",
        _ => "ファイル",
    };
    let metadata_text = format!("{label}: {filename}");
    let mut metadata = Map::new();
    metadata.insert(
        "index_mode".to_string(),
        Value::String("path_only".to_string()),
    );
    IndexUnit {
        unit_type: "metadata".to_string(),
        modality: modality.to_string(),
        source_text: metadata_text.clone(),
        display_text: metadata_text.clone(),
        summary: normalize_whitespace(&metadata_text)
            .chars()
            .take(300)
            .collect::<String>(),
        search_text: [Some(format!("filename: {filename}")), Some(metadata_text)]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join("\n"),
        search_role: "metadata".to_string(),
        metadata,
    }
}

/// A song's title, composer, arranger and memo, as one unit. The words are
/// bounded where they are read (`song_tags`), so the unit is a few kilobytes
/// at most.
pub(super) fn build_song_tags_unit(filename: &str, tags: &crate::common::song_tags::SongTags) -> IndexUnit {
    let words = tags.search_text();
    let mut metadata = Map::new();
    metadata.insert("input_kind".to_string(), Value::String("song".to_string()));
    metadata.insert("song_format".to_string(), Value::String(tags.format.to_string()));
    IndexUnit {
        unit_type: "song_tags".to_string(),
        modality: "song".to_string(),
        source_text: words.clone(),
        display_text: format!("## 曲の情報\n{words}"),
        summary: normalize_whitespace(&words).chars().take(300).collect::<String>(),
        search_text: format!("filename: {filename}\n{words}"),
        search_role: "song_tags".to_string(),
        metadata,
    }
}

/// Chunks one file contributes to the index (PA-91). Embedding runs about
/// 0.15 s a chunk on the one embedding slot that search also waits on, so
/// this bounds a single file to a few minutes of it; the rest of the text
/// is left out and the units say so.
pub(super) const MAX_TEXT_UNITS: usize = 2000;

/// How much of a plain-text file is read for indexing (PA-91). Past
/// [`MAX_TEXT_UNITS`] chunks for ASCII anyway; the cap is what keeps a
/// multi-gigabyte log from being read into memory whole.
pub(super) const MAX_TEXT_INDEX_BYTES: usize = 4 * 1024 * 1024;

/// Drop an incomplete UTF-8 sequence that cutting at a byte count left at
/// the end. Otherwise the whole prefix fails UTF-8 validation and
/// [`decode_text_bytes`] goes on to guess another encoding.
pub(super) fn trim_partial_utf8_tail(mut bytes: Vec<u8>) -> Vec<u8> {
    if let Err(error) = std::str::from_utf8(&bytes) {
        if error.error_len().is_none() {
            bytes.truncate(error.valid_up_to());
        }
    }
    bytes
}

/// Keep the first `limit` chunks; the warning the units carry when some
/// were dropped.
fn cap_text_chunks<T>(chunks: &mut Vec<T>, limit: usize) -> Option<String> {
    if chunks.len() <= limit {
        return None;
    }
    let warning = format!("truncated: indexed the first {limit} of {} chunks", chunks.len());
    chunks.truncate(limit);
    Some(warning)
}

/// Where in its file a unit of a text is, as the file is shown: its lines
/// (a text file, as its editor numbers them) or its pages (a PDF: the line each
/// page starts on, 0-based, `DocumentTextResult::page_lines`). No pages (an
/// Office document's extraction, which says none) say nothing.
#[derive(Debug, Clone, Copy)]
pub(super) enum TextPlace<'a> {
    Lines,
    Pages(&'a [usize]),
}

impl TextPlace<'_> {
    /// The fields that say where `chunk` is (1-based, both ends included).
    fn fields_of(self, chunk: &TextChunk, metadata: &mut Map<String, Value>) {
        match self {
            TextPlace::Lines => {
                metadata.insert("line_start".to_string(), Value::from(chunk.first_line + 1));
                metadata.insert("line_end".to_string(), Value::from(chunk.last_line + 1));
            }
            TextPlace::Pages(starts) if !starts.is_empty() => {
                let page = |line: usize| starts.partition_point(|start| *start <= line).max(1);
                metadata.insert("page_start".to_string(), Value::from(page(chunk.first_line)));
                metadata.insert("page_end".to_string(), Value::from(page(chunk.last_line)));
            }
            TextPlace::Pages(_) => {}
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn build_text_units_from_text(
    filename: &str,
    _path: Option<&str>,
    text: &str,
    modality: &str,
    input_kind: &str,
    extraction_method: &str,
    extraction_warnings: &[String],
    place: TextPlace<'_>,
) -> Vec<IndexUnit> {
    let mut chunks = chunk_text_spans(text, Some(filename), 1800, 3);
    let mut extraction_warnings = extraction_warnings.to_vec();
    if let Some(warning) = cap_text_chunks(&mut chunks, MAX_TEXT_UNITS) {
        tracing::warn!(filename, %warning, "text index truncated to the chunk limit");
        extraction_warnings.push(warning);
    }
    chunks
        .into_iter()
        .map(|chunk| {
            let mut metadata = Map::new();
            place.fields_of(&chunk, &mut metadata);
            let chunk = chunk.text;
            metadata.insert(
                "input_kind".to_string(),
                Value::String(input_kind.to_string()),
            );
            metadata.insert(
                "extraction_method".to_string(),
                Value::String(extraction_method.to_string()),
            );
            metadata.insert(
                "extraction_warnings".to_string(),
                Value::Array(
                    extraction_warnings
                        .iter()
                        .map(|warning| Value::String(warning.clone()))
                        .collect(),
                ),
            );
            IndexUnit {
                unit_type: "text_chunk".to_string(),
                modality: modality.to_string(),
                source_text: chunk.clone(),
                display_text: chunk.clone(),
                summary: normalize_whitespace(&chunk)
                    .chars()
                    .take(500)
                    .collect::<String>(),
                // No `filename:` prefix: only the `metadata` unit carries the
                // name, so a rename does not invalidate content vectors.
                search_text: chunk.clone(),
                search_role: "text".to_string(),
                metadata,
            }
        })
        .collect()
}

pub(super) struct ImagePayload {
    pub(super) bytes: Vec<u8>,
    pub(super) mime: String,
    pub(super) warning: Option<String>,
}

/// Fetch the original image and downscale it for AI analysis, falling back
/// to the backend thumbnail (and finally the original bytes) on failure.
pub(super) async fn fetch_image_payload(
    backend: &BackendClient,
    file_uuid: &str,
    max_pixels: u64,
) -> Result<ImagePayload, ()> {
    let (image_bytes, content_type) = match fetch_index_image_bytes(backend, file_uuid).await {
        Ok(Some(original)) => original,
        // Too large to read whole: the thumbnail is the picture to describe.
        Ok(None) => {
            let Ok(Some((bytes, content_type))) = fetch_index_thumbnail(backend, file_uuid).await else {
                return Err(());
            };
            let mime = if content_type.trim().is_empty() { "image/png".to_string() } else { content_type };
            return Ok(ImagePayload {
                bytes,
                mime,
                warning: Some(format!(
                    "the original is larger than {MAX_IMAGE_FETCH_BYTES} bytes; using backend thumbnail"
                )),
            });
        }
        Err(_) => return Err(()),
    };

    // Filled by whichever preparation succeeds; empty means "send the
    // original". It used to start as a full copy of the original that the
    // success path immediately threw away.
    let mut indexable_bytes = Vec::new();
    let mut indexable_mime = if content_type.trim().is_empty() {
        "application/octet-stream".to_string()
    } else {
        content_type.clone()
    };
    let mut prepared_bytes_warning = None;
    let (image_bytes, prepared) = indexable_image_of(image_bytes, max_pixels).await;
    match prepared {
        Ok(bytes) => {
            indexable_bytes = bytes;
            indexable_mime = "image/png".to_string();
        }
        Err(_) => {
            prepared_bytes_warning =
                Some("image preprocessing failed; trying backend thumbnail".to_string());
            match fetch_index_thumbnail(backend, file_uuid).await {
                Ok(Some((thumb_bytes, thumb_content_type))) => {
                    indexable_bytes = thumb_bytes;
                    prepared_bytes_warning =
                        Some("image preprocessing failed; using backend thumbnail".to_string());
                    if !thumb_content_type.trim().is_empty() {
                        indexable_mime = thumb_content_type;
                    } else {
                        indexable_mime = "image/png".to_string();
                    }
                }
                Ok(None) => {}
                Err(error) => {
                    prepared_bytes_warning = Some(format!(
                        "image preprocessing failed and thumbnail fetch failed: {error}; falling back to original bytes"
                    ));
                }
            }
        }
    }

    let bytes = if indexable_bytes.is_empty() {
        image_bytes
    } else {
        indexable_bytes
    };
    Ok(ImagePayload {
        bytes,
        mime: indexable_mime,
        warning: prepared_bytes_warning,
    })
}

/// What the caption and OCR children reported for an image (phase 2).
#[derive(Debug, Clone, Default)]
pub(super) struct PrecomputedImage {
    pub(super) caption: ImageCaption,
    pub(super) ocr: OcrOutcome,
}

/// Phase 2's inputs: what each stage child reported ([`stage_results`]).
#[derive(Default)]
pub(super) struct PrecomputedMedia {
    pub(super) image: Option<PrecomputedImage>,
    pub(super) video: Option<FrameCaptions>,
    pub(super) transcription: Option<TranscriptionOutput>,
    /// Stages that failed (a caption that errored, a child that gave up).
    /// The file is still indexed with what did work, but recorded as
    /// `partial` so the reconcile pass runs it again, instead of `ok` with
    /// the gap fixed in until the file changes (PA-95).
    pub(super) failures: Vec<String>,
    /// The content version the children read (PA-35).
    pub(super) analyzed_version: Option<u64>,
}

/// An image's units from what its children reported: its path, its
/// caption and its OCR text. Nothing here runs a model or reads the image
/// (AR-44).
pub(super) async fn build_image_units(
    backend: &BackendClient,
    file_uuid: &str,
    filename: &str,
    path: Option<&str>,
    remote_flags: &RemoteFlags,
    image: PrecomputedImage,
    analyzed_version: u64,
) -> Vec<IndexUnit> {
    let mut units = vec![build_path_only_unit(filename, path, "image")];
    let PrecomputedImage { caption, ocr } = image;
    if !caption.selection_warnings.is_empty() {
        tracing::warn!(
            filename,
            warnings = %caption.selection_warnings.join("; "),
            "image caption model selection warnings"
        );
    }
    let caption_selection = CaptionModelSelection { model: caption.model.clone(), warnings: caption.selection_warnings };
    let caption_text = caption.text;
    let caption_warnings = caption.warnings;
    // A reused caption must not be written back: it is already in the RDB
    // under this same fingerprint, and re-posting it would only churn the
    // lexical index.
    let reused = caption.reused;
    let ocr_text = ocr.text;
    let ocr_provider = ocr.provider;
    let ocr_device = ocr.device;
    let ocr_warnings = ocr.warnings;

    let (caption_heading, ocr_heading) = match remote_flags.settings.default_language {
        crate::common::language::Language::Ja => ("## 画像キャプション", "## OCR内容"),
        crate::common::language::Language::En => ("## Image Caption", "## OCR Text"),
    };

    if !caption_text.is_empty() {
        let mut metadata = Map::new();
        metadata.insert(
            "caption_text".to_string(),
            Value::String(caption_text.clone()),
        );
        metadata.insert(
            "caption_provider".to_string(),
            Value::String("ollama".to_string()),
        );
        metadata.insert(
            "caption_model".to_string(),
            Value::String(caption_selection.model.clone().unwrap_or_default()),
        );
        metadata.insert(
            "caption_device".to_string(),
            Value::String("remote".to_string()),
        );
        metadata.insert(
            "caption_warnings".to_string(),
            Value::Array(
                caption_warnings
                    .iter()
                    .map(|warning| Value::String(warning.clone()))
                    .collect(),
            ),
        );
        let search_text = [Some(caption_text.clone())]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join("\n");
        units.push(IndexUnit {
            unit_type: "image_caption".to_string(),
            modality: "image".to_string(),
            source_text: caption_text.clone(),
            display_text: format!("{caption_heading}\n{caption_text}"),
            summary: normalize_whitespace(&caption_text)
                .chars()
                .take(500)
                .collect::<String>(),
            search_text,
            search_role: "caption".to_string(),
            metadata,
        });

        if !reused {
            // Store the caption the same moment the unit is built, from the
            // same text: the RDB copy feeds the lexical index and lets a
            // re-embedding with a different model skip the vision pass, and
            // both only hold if the two copies say the same thing. The
            // provider is the unit's own literal rather than the LLM row's,
            // so the two records can never disagree.
            let caption_model = caption_selection.model.clone().unwrap_or_default();
            let keywords = extract_caption_keywords(&caption_text);
            if let Err(error) = persist_image_caption(
                backend,
                file_uuid,
                &caption_text,
                &caption_model,
                "ollama",
                &keywords,
                analyzed_version,
            )
            .await
            {
                // Losing the copy costs a re-caption later, never the index
                // being built now, so it is a warning and not a failure.
                tracing::warn!(file_uuid, %error, "could not store the image caption");
            }
        }
    }

    if !ocr_text.is_empty() {
        for (index, chunk) in chunk_text(&ocr_text, Some(filename), 1600, 3)
            .into_iter()
            .enumerate()
        {
            let mut metadata = Map::new();
            metadata.insert("ocr_text".to_string(), Value::String(chunk.clone()));
            metadata.insert(
                "ocr_provider".to_string(),
                Value::String(ocr_provider.clone()),
            );
            metadata.insert("ocr_device".to_string(), Value::String(ocr_device.clone()));
            metadata.insert("ocr_chunk".to_string(), Value::from(index as i64));
            metadata.insert(
                "ocr_warnings".to_string(),
                Value::Array(
                    ocr_warnings
                        .iter()
                        .map(|warning| Value::String(warning.clone()))
                        .collect(),
                ),
            );
            metadata.insert(
                "caption_provider".to_string(),
                Value::String("ollama".to_string()),
            );
            metadata.insert(
                "caption_model".to_string(),
                Value::String(caption_selection.model.clone().unwrap_or_default()),
            );
            metadata.insert(
                "caption_device".to_string(),
                Value::String("remote".to_string()),
            );
            let search_text = [
                Some(chunk.clone()),
                caption_selection
                    .model
                    .as_ref()
                    .map(|_| caption_text.clone()),
            ]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join("\n");
            units.push(IndexUnit {
                unit_type: "image_ocr".to_string(),
                modality: "image".to_string(),
                source_text: chunk.clone(),
                display_text: format!("{ocr_heading}\n{chunk}"),
                summary: normalize_whitespace(&chunk)
                    .chars()
                    .take(500)
                    .collect::<String>(),
                search_text,
                search_role: "ocr".to_string(),
                metadata,
            });
        }
    }

    units
}

/// The units of a document, or the reason to try it again later: an
/// extractor that did not run (the converter broker out of reach) says
/// nothing of the document, and indexing it by its name only would complete
/// the task with the text never read (security-review-2026-10-10.md SD-16).
pub(super) fn build_document_units(
    filename: &str,
    path: Option<&str>,
    file_bytes: &[u8],
    config: &RuntimeConfig,
) -> Result<Vec<IndexUnit>, String> {
    document_units_from(filename, path, crate::common::document_text::extract_document_text(filename, file_bytes, &config.document_text))
}

/// [`build_document_units`] on what the extractor gave.
pub(super) fn document_units_from(filename: &str, path: Option<&str>, extracted: DocumentTextResult) -> Result<Vec<IndexUnit>, String> {
    if extracted.text.trim().is_empty() {
        if extracted.retry {
            return Err(format!("{}: {}", extracted.method, extracted.warnings.join("; ")));
        }
        if !extracted.warnings.is_empty() {
            tracing::warn!(
                filename,
                warnings = %extracted.warnings.join("; "),
                "document extraction failed"
            );
        }
        return Ok(vec![build_path_only_unit(filename, path, "file")]);
    }

    Ok(build_text_units_from_text(
        filename,
        path,
        &extracted.text,
        "document",
        "document",
        &extracted.method,
        &extracted.warnings,
        TextPlace::Pages(&extracted.page_lines),
    ))
}

pub(super) fn build_media_transcription_payload(transcription: &TranscriptionResult) -> Value {
    crate::common::transcription::media_transcription_payload(transcription)
}

/// `times`: the `(start, end)` in seconds of each line of `text`, when the
/// transcript came in timed sections (one line each, [`transcript_lines`]):
/// each unit then says the stretch of the recording it is.
pub(super) fn build_media_transcript_units_from_text(
    filename: &str,
    _path: Option<&str>,
    text: &str,
    media_kind: &str,
    media_metadata: Option<&Value>,
    times: Option<&[(f64, f64)]>,
) -> Vec<IndexUnit> {
    let clean_text = text.trim().to_string();
    if clean_text.is_empty() {
        return Vec::new();
    }

    let transcript_label = if media_kind == "audio" {
        "音声文字起こし"
    } else {
        "動画文字起こし"
    };
    let mut base_metadata = Map::new();
    base_metadata.insert("input_kind".to_string(), Value::String("media".to_string()));
    base_metadata.insert(
        "media_kind".to_string(),
        Value::String(media_kind.to_string()),
    );
    if let Some(media_metadata) = media_metadata.and_then(Value::as_object) {
        for key in [
            "duration_ms",
            "captured_at",
            "modified_at",
            "size",
            "mime",
            "width",
            "height",
        ] {
            if let Some(value) = media_metadata.get(key) {
                base_metadata.insert(key.to_string(), value.clone());
            }
        }
    }
    // 長尺の文字起こしを1ユニットのまま埋め込むと bge-m3 のバッチ上限
    // (8192トークン) を超えて llama-server が 500 を返すので、テキスト
    // ファイルと同様にチャンク分割してユニット化する。
    // `text` is not trimmed for the cut: a trimmed head would move the lines
    // off the sections they stand for.
    let chunks = chunk_text_spans(text, Some(filename), 1800, 3);
    let chunk_count = chunks.len();
    chunks
        .into_iter()
        .enumerate()
        .map(|(index, chunk)| {
            let mut metadata = base_metadata.clone();
            metadata.insert("chunk_index".to_string(), Value::from(index));
            metadata.insert("chunk_count".to_string(), Value::from(chunk_count));
            if let Some((start, end)) = times.and_then(|times| Some((times.get(chunk.first_line)?.0, times.get(chunk.last_line)?.1))) {
                metadata.insert("start_seconds".to_string(), Value::from(start));
                metadata.insert("end_seconds".to_string(), Value::from(end));
            }
            let chunk = chunk.text;
            let display_label = if chunk_count > 1 {
                format!("## {transcript_label} ({}/{})", index + 1, chunk_count)
            } else {
                format!("## {transcript_label}")
            };
            IndexUnit {
                unit_type: "media_transcript".to_string(),
                modality: media_kind.to_string(),
                source_text: chunk.clone(),
                display_text: format!("{display_label}\n{chunk}"),
                summary: normalize_whitespace(&chunk)
                    .chars()
                    .take(500)
                    .collect::<String>(),
                search_text: [format!("media_kind: {media_kind}"), chunk]
                .join("\n"),
                search_role: "transcript".to_string(),
                metadata,
            }
        })
        .collect()
}

/// The transcription already in the RDB, when it still describes this file's
/// current content.
///
/// The whole point of item 5: re-indexing content that has not changed (an
/// event replayed, a task retried, a reconcile pass) used to re-run whisper
/// from scratch. The freshness decision is the backend's — it holds the
/// fingerprint recorded when the text was stored and compares it with the live
/// inode — so this is a plain read, and a `204` means "recompute".
///
/// A payload that does not parse is treated as absent rather than as an error:
/// the fallback is simply to transcribe again.
pub(super) async fn reusable_transcription(
    backend: &BackendClient,
    file_uuid: &str,
) -> Option<TranscriptionResult> {
    let payload = match backend
        .get_json(&format!("files/{file_uuid}/metadata/transcription/fresh"))
        .await
    {
        Ok(payload) => payload?,
        Err(error) => {
            tracing::debug!(file_uuid, %error, "could not read the stored transcription");
            return None;
        }
    };
    // An empty transcript is indistinguishable from "we never ran", and
    // reusing it would pin a file to no text forever — unless a person took
    // the last line out (word-corrections-2026-12-28.md).
    let corrected = is_corrected(&payload);
    crate::common::transcription::transcription_from_stored(&payload).or_else(|| if corrected { serde_json::from_value(payload).ok() } else { None })
}

fn is_corrected(payload: &Value) -> bool {
    payload.get("corrected").and_then(Value::as_bool) == Some(true)
}

/// The text of a picture as a person corrected it, while the picture is the
/// one they corrected; empty when they left none. `None` when nobody did: the
/// OCR's own text is read anew on every run, a person's is not read over.
pub(super) async fn corrected_text(backend: &BackendClient, file_uuid: &str) -> Result<Option<String>, String> {
    let payload = backend.get_json(&format!("files/{file_uuid}/metadata/transcription/fresh")).await?;
    Ok(payload.filter(is_corrected).map(|payload| payload.get("text").and_then(Value::as_str).unwrap_or_default().trim().to_string()))
}

/// The file's text subtitle track as a transcript, read by the backend from
/// the stored blob (PA-92). `None` when it has none, when the blob is not on
/// the backend's disk, or on any error: whisper (if on) does the work then.
///
/// Asked of the backend so that finding out costs a probe there instead of
/// downloading the whole video here. The timeout covers the media-job gate
/// the backend waits on before its ffmpeg runs, plus the remux itself.
pub(super) async fn stored_subtitles(
    backend: &BackendClient,
    file_uuid: &str,
) -> Option<TranscriptionResult> {
    let payload = match backend
        .get_json_with_timeout(&format!("files/{file_uuid}/subtitles"), Duration::from_secs(300))
        .await
    {
        Ok(payload) => payload?,
        Err(error) => {
            tracing::debug!(file_uuid, %error, "could not read the subtitle track");
            return None;
        }
    };
    serde_json::from_value(payload).ok()
}

/// The frame captions already in the RDB, when they still describe this
/// file's current content.
///
/// Symmetric with [`reusable_transcription`]: reusing these skips the vision
/// model, which is the expensive half of indexing a video. They are read from
/// the RDB rather than from the Qdrant points they became — the payload there
/// is trimmed to a length limit and carries no fingerprint, so replaying it
/// would silently shorten long captions and could not be checked for
/// freshness.
pub(super) async fn reusable_frame_captions(
    backend: &BackendClient,
    file_uuid: &str,
) -> Option<(FrameSource, Vec<IndexUnit>)> {
    let payload = match backend
        .get_json(&format!("files/{file_uuid}/metadata/frame-captions/fresh"))
        .await
    {
        Ok(payload) => payload?,
        Err(error) => {
            tracing::debug!(file_uuid, %error, "could not read the stored frame captions");
            return None;
        }
    };
    let stored: StoredFrameCaptions = serde_json::from_value(payload).ok()?;
    // An empty set is indistinguishable from "we never ran".
    if stored.units.is_empty() {
        return None;
    }
    Some((stored.frame_source, stored.units))
}

/// The frame captions `media_frame_captions` hands back and is given: the
/// units, and where their moments came from. The worker's own wire type, as
/// [`StoredImageCaption`] is.
#[derive(Debug, Serialize, Deserialize)]
struct StoredFrameCaptions {
    frame_source: FrameSource,
    units: Vec<IndexUnit>,
}

/// Store the frame captions so a later re-index of the same content can skip
/// the vision model.
pub(super) async fn persist_frame_captions(
    backend: &BackendClient,
    file_uuid: &str,
    frame_source: FrameSource,
    units: &[IndexUnit],
    analyzed_version: u64,
) -> Result<(), String> {
    if units.is_empty() {
        return Ok(());
    }
    let payload = serde_json::to_value(StoredFrameCaptions { frame_source, units: units.to_vec() })
        .map_err(|error| error.to_string())?;
    backend
        .post_json(
            &analysis_path(file_uuid, "frame-captions", analyzed_version),
            &payload,
            Duration::from_secs(10),
        )
        .await
        .map(|_| ())
}

/// The caption row `media_image_captions` hands back.
///
/// Declared here rather than imported from `stores::media_metadata`: this
/// worker reaches the database only over HTTP (it runs against a remote
/// backend just as well as an in-process one), so the wire shape is its own
/// type and the two are kept in step by the route, not by the compiler.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct StoredImageCaption {
    pub(super) caption_text: String,
    #[serde(default)]
    pub(super) caption_model: String,
    #[serde(default)]
    pub(super) caption_provider: String,
    #[serde(default)]
    pub(super) keywords: Vec<String>,
}

/// The caption already in the RDB, when it still describes this image's
/// current content.
///
/// The still-image twin of [`reusable_frame_captions`], and reusable for the
/// same reason: the vision model is the whole cost of indexing a photo, and
/// the RDB row — unlike the Qdrant payload it became — is neither trimmed to
/// a length limit nor unstamped.
pub(super) async fn reusable_image_caption(
    backend: &BackendClient,
    file_uuid: &str,
) -> Option<StoredImageCaption> {
    let payload = match backend
        .get_json(&format!("files/{file_uuid}/metadata/image-caption/fresh"))
        .await
    {
        Ok(payload) => payload?,
        Err(error) => {
            tracing::debug!(file_uuid, %error, "could not read the stored image caption");
            return None;
        }
    };
    let caption: StoredImageCaption = serde_json::from_value(payload).ok()?;
    // Empty text is indistinguishable from "we never ran", same as an empty
    // frame-caption set.
    if caption.caption_text.trim().is_empty() {
        return None;
    }
    Some(caption)
}

/// Store the caption so a later re-index of the same content can skip the
/// vision model — and so the lexical index has the text in SQL.
pub(super) async fn persist_image_caption(
    backend: &BackendClient,
    file_uuid: &str,
    caption_text: &str,
    caption_model: &str,
    caption_provider: &str,
    keywords: &[String],
    analyzed_version: u64,
) -> Result<(), String> {
    if caption_text.trim().is_empty() {
        return Ok(());
    }
    let payload = json!({
        "caption_text": caption_text,
        "caption_model": caption_model,
        "caption_provider": caption_provider,
        "keywords": keywords,
    });
    backend
        .post_json(
            &analysis_path(file_uuid, "image-caption", analyzed_version),
            &payload,
            Duration::from_secs(10),
        )
        .await
        .map(|_| ())
}

/// Lift the "検索キーワード" line out of a caption into separate terms.
///
/// Item 4 of [`build_image_caption_prompt`] asks the model for 5–10 search
/// keywords, which it writes as one line inside the caption. The lexical
/// index wants them as tokens of their own, so they are *copied* out here —
/// never removed: the caption unit that goes to Qdrant has to stay exactly
/// the text the model produced, or reused and freshly-captioned files would
/// index differently.
///
/// No such line means no keywords. Mining the prose for likely terms instead
/// would put words in the model's mouth that the ranker then treats as the
/// model's own answer.
pub(super) fn extract_caption_keywords(caption_text: &str) -> Vec<String> {
    // The prompt has a Japanese and an English branch; both label the line.
    const MARKERS: [&str; 2] = ["検索キーワード", "search keywords"];
    let Some(line) = caption_text.lines().find(|line| {
        // Only ASCII is folded, so the Japanese marker is unaffected.
        let lowered = line.to_ascii_lowercase();
        MARKERS.iter().any(|marker| lowered.contains(marker))
    }) else {
        return Vec::new();
    };

    // "4) 検索キーワード: 猫、ソファ" — everything after the colon is the
    // list. Without a colon the label itself is the boundary.
    let body = match line
        .char_indices()
        .find(|(_, ch)| matches!(ch, ':' | '：'))
    {
        Some((at, ch)) => &line[at + ch.len_utf8()..],
        None => {
            let lowered = line.to_ascii_lowercase();
            match MARKERS
                .iter()
                .filter_map(|marker| lowered.find(marker).map(|at| at + marker.len()))
                .min()
            {
                Some(at) => &line[at..],
                None => line,
            }
        }
    };

    let mut keywords: Vec<String> = Vec::new();
    for term in body.split(['、', ',', '/']) {
        let term = term
            .trim()
            .trim_matches(|ch| matches!(ch, '*' | '`' | '・' | '-' | '。' | '，'))
            .trim();
        if term.is_empty() || keywords.iter().any(|kept| kept == term) {
            continue;
        }
        keywords.push(term.to_string());
    }
    keywords
}

pub(super) async fn persist_media_transcription(
    backend: &BackendClient,
    file_uuid: &str,
    transcription: &TranscriptionResult,
    analyzed_version: u64,
) -> Result<(), String> {
    let payload = build_media_transcription_payload(transcription);
    backend
        .post_json(
            &analysis_path(file_uuid, "transcription", analyzed_version),
            &payload,
            Duration::from_secs(10),
        )
        .await
        .map(|_| ())
}

/// A transcript as the lines the index cuts: its timed sections one a line,
/// with the seconds each one is, or its whole text, untimed, when it came
/// without sections.
pub(super) fn transcript_lines(transcription: &TranscriptionResult) -> (String, Option<Vec<(f64, f64)>>) {
    let sections: Vec<(&str, f64, f64)> = transcription
        .chunks
        .iter()
        .map(|chunk| (chunk.text.trim(), chunk.start, chunk.end))
        .filter(|(text, start, end)| !text.is_empty() && start.is_finite() && end.is_finite())
        .map(|(text, start, end)| (text, start.max(0.0), end.max(start).max(0.0)))
        .collect();
    if sections.is_empty() {
        return (transcription.text.clone(), None);
    }
    // A section is one line: a line break inside one is a space.
    let text = sections.iter().map(|(text, _, _)| text.split_whitespace().collect::<Vec<_>>().join(" ")).collect::<Vec<_>>().join("\n");
    (text, Some(sections.iter().map(|(_, start, end)| (*start, *end)).collect()))
}

pub(super) fn build_media_units(
    filename: &str,
    path: Option<&str>,
    media_kind: &str,
    transcription: Option<TranscriptionResult>,
    media_metadata: Option<&Value>,
) -> Vec<IndexUnit> {
    if let Some(transcription) = transcription {
        let (text, times) = transcript_lines(&transcription);
        let units = build_media_transcript_units_from_text(
            filename,
            path,
            &text,
            media_kind,
            media_metadata,
            times.as_deref(),
        );
        if !units.is_empty() {
            return units;
        }
    }

    vec![build_path_only_unit(filename, path, media_kind)]
}

pub(super) fn media_kind_for(row: Option<&media_types::ExtInfo>, media_metadata: Option<&Value>) -> Option<String> {
    if let Some(kind) = media_metadata
        .and_then(|value| value.get("media_type"))
        .and_then(Value::as_str)
        .map(|value| value.trim().to_ascii_lowercase())
        .filter(|value| value == "audio" || value == "video")
    {
        return Some(kind);
    }

    row.and_then(media_types::ExtInfo::av_kind).map(|kind| kind.as_str().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A song's words are one unit that the lexical index and the embedding
    /// read: its title and the file's name, under a role of its own.
    #[test]
    fn a_song_s_words_are_a_unit_of_their_own() {
        let tags = crate::common::song_tags::read("m", include_bytes!("../../../../../scripts/fm-audio/pmd-test/fixtures/LOFI3.M2")).unwrap();
        let unit = build_song_tags_unit("beach.m", &tags);
        assert_eq!((unit.unit_type.as_str(), unit.modality.as_str(), unit.search_role.as_str()), ("song_tags", "song", "song_tags"));
        assert!(unit.search_text.contains("filename: beach.m") && unit.search_text.contains("title: A Day at the Beach"));
        assert!(unit.search_text.contains("composer: Ian Johnson"));
        assert_ne!(unit.unit_type, "metadata", "the one unit that carries the name stays the path-only one");
        let named = build_path_only_unit("beach.m", None, "song");
        assert_eq!(named.unit_type, "metadata");
        assert!(named.source_text.starts_with("曲データ: "));
    }

    /// The keyword line is a convention the model follows loosely: the label
    /// may be numbered or bolded, the separator may be Japanese or ASCII, and
    /// the English branch of the prompt labels it in English. What must never
    /// happen is inventing keywords when the line is absent.
    #[test]
    fn caption_keywords_come_only_from_the_keyword_line() {
        assert_eq!(
            extract_caption_keywords(
                "白い猫がソファに座っている。\n4) 検索キーワード: 猫、ねこ、ソファ / リビング"
            ),
            vec!["猫", "ねこ", "ソファ", "リビング"]
        );
        assert_eq!(
            extract_caption_keywords("A cat.\n**Search keywords**: cat, kitten, sofa"),
            vec!["cat", "kitten", "sofa"]
        );
        // No colon: the label itself ends the prose.
        assert_eq!(
            extract_caption_keywords("検索キーワード 猫、ソファ"),
            vec!["猫", "ソファ"]
        );
        // Duplicates and empty fragments are dropped, not indexed twice.
        assert_eq!(
            extract_caption_keywords("検索キーワード: 猫、、猫、ソファ。"),
            vec!["猫", "ソファ"]
        );
        // Prose that merely talks about a cat yields nothing.
        assert!(extract_caption_keywords("白い猫がソファに座っている。").is_empty());
    }

    /// PA-91: a file gives at most the chunk limit, and the dropped rest is
    /// written into the units' warnings.
    #[test]
    fn text_past_the_chunk_limit_is_cut_and_says_so() {
        let mut chunks: Vec<String> = (0..5).map(|index| index.to_string()).collect();
        let warning = cap_text_chunks(&mut chunks, 3).unwrap();
        assert_eq!(chunks, ["0", "1", "2"]);
        assert_eq!(warning, "truncated: indexed the first 3 of 5 chunks");
        assert!(cap_text_chunks(&mut chunks, 3).is_none());
    }

    /// PA-91: a byte cap that lands inside a multibyte character drops the
    /// partial character, so the prefix still decodes as UTF-8 rather than
    /// sending the decoder off to guess Shift_JIS.
    #[test]
    fn a_cut_multibyte_character_is_dropped() {
        let text = "日本語".as_bytes();
        assert_eq!(trim_partial_utf8_tail(text[..7].to_vec()), "日本".as_bytes());
        assert_eq!(trim_partial_utf8_tail(text.to_vec()), text);
        // Not a cut: invalid bytes mid-text are some other encoding's, and
        // are left for the decoder.
        let sjis = vec![0x93, 0xfa, 0x96, 0x7b];
        assert_eq!(trim_partial_utf8_tail(sjis.clone()), sjis);
    }

    /// SD-16: a document that an extractor never ran on (the broker out of
    /// reach) is tried again, not completed by its name; one it ran on and
    /// could not read is indexed by its name.
    #[test]
    fn a_document_an_extractor_did_not_run_on_is_tried_again() {
        let cannot_run = DocumentTextResult { method: "pdftotext".to_string(), warnings: vec!["no broker".to_string()], retry: true, ..Default::default() };
        let error = document_units_from("a.pdf", Some("/a.pdf"), cannot_run).unwrap_err();
        assert!(error.contains("pdftotext") && error.contains("no broker"), "{error}");
        let unreadable = DocumentTextResult { method: "pdftotext".to_string(), warnings: vec!["exited with 1".to_string()], ..Default::default() };
        let units = document_units_from("a.pdf", Some("/a.pdf"), unreadable).unwrap();
        assert_eq!(units.len(), 1, "indexed by its name");
    }
}
