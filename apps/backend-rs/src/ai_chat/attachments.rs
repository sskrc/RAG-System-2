use super::*;

/// The most bytes of a shared camera frame (the composer sends one at most
/// 1536 pixels on a side, a few hundred KB as a JPEG).
const LIVE_FRAME_MAX_BYTES: usize = 3 * 1024 * 1024;
/// How much of what the frame showed is kept in the words of the turn. The
/// same words are shown in the bubble (the marker row's preview, which holds
/// this many), so what the user can delete is exactly what was kept.
const LIVE_FRAME_CAPTION_CHARS: usize = crate::stores::ai_chat_store::MAX_ATTACHMENT_PREVIEW_CHARS;

const CAMERA_OPEN: &str = "カメラの映像 (いま共有されている 1 枚。画像は保存されません):\n";
const CAMERA_CLOSE: &str = "\n(カメラの映像ここまで)";

/// What the model reads of a camera frame: the words, between two lines that
/// `without_camera_block` finds again when the user deletes them
/// (chat-camera-text-2026-10-30.md).
pub(super) fn camera_block(words: &str) -> String {
    format!("{CAMERA_OPEN}{}{CAMERA_CLOSE}", words.replace(CAMERA_CLOSE, "\n"))
}

/// `prompt` without its camera block (and the blank line beside it); the
/// prompt as it was when it has none.
pub(crate) fn without_camera_block(prompt: &str) -> String {
    let Some(start) = prompt.find(CAMERA_OPEN) else {
        return prompt.to_string();
    };
    let Some(close) = prompt[start..].find(CAMERA_CLOSE) else {
        return prompt.to_string();
    };
    let end = start + close + CAMERA_CLOSE.len();
    let (before, after) = (&prompt[..start], &prompt[end..]);
    // Its blank line goes with it: the one after, or the one before when it
    // was the last part.
    match (after.strip_prefix("\n\n"), before.strip_suffix("\n\n")) {
        (Some(after), _) => format!("{before}{after}"),
        (None, Some(before)) => format!("{before}{after}"),
        (None, None) => format!("{before}{after}"),
    }
}

pub(super) fn is_image_attachment(att: &ChatAttachment) -> bool {
    let ext = file_ext_lower(&att.name);
    let mime = att.mime.to_ascii_lowercase();
    att.kind.eq_ignore_ascii_case("image")
        || mime.starts_with("image/")
        || super::image_copy::can_copy(&ext)
}

pub(super) fn is_text_attachment(att: &ChatAttachment) -> bool {
    let ext = file_ext_lower(&att.name);
    let mime = att.mime.to_ascii_lowercase();
    att.kind.eq_ignore_ascii_case("text")
        || mime.starts_with("text/")
        || is_text_extension(ext.as_str())
}

pub(super) fn is_document_attachment(att: &ChatAttachment) -> bool {
    let ext = file_ext_lower(&att.name);
    is_document_extension(&ext)
}

/// The id each file of the request will have as a file of the conversation,
/// by its place in `request.attachments` (empty for a shared camera frame,
/// which is kept nowhere). Made before the turn's prompt, so the prompt can
/// tell the model the id (`chat:<id>`) of what the user attached
/// (chat-files-2026-10-30.md); the rows are then filed under them
/// (`record_attachments`). A recording uploaded ahead keeps its upload's id.
pub(super) fn plan_attachment_ids(request: &ChatRequest) -> Vec<String> {
    request
        .attachments
        .iter()
        .map(|att| {
            if att.live {
                return String::new();
            }
            match att.upload_id.as_deref().map(str::trim).filter(|id| super::uploads::valid_upload_id(id)) {
                Some(upload_id) => upload_id.to_string(),
                None => Uuid::new_v4().to_string(),
            }
        })
        .collect()
}

/// How many files one chat request carries. The composer takes 4 images, a
/// few documents and the text files a message may hold (and the recordings
/// ride by id); a request past this is not the composer's.
const MAX_ATTACHMENTS_PER_REQUEST: usize = 32;

/// The most the files of one request come to, as it carries them: the
/// composer's 24 MiB of binary files and 1 MiB of text, with room over.
const MAX_REQUEST_ATTACHMENT_BYTES: u64 = 32 * 1024 * 1024;

/// Why a request's files were not taken (security-leftovers-fixes-2026-10-30.md
/// 46b). Both languages in the words: the page shows them as they are.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum AttachmentRefusal {
    /// More files than a request carries.
    TooMany,
    /// A file, or the files together, past the size a request carries.
    TooLarge,
    /// The user's chat files would pass what one user may hold.
    Quota,
}

impl std::fmt::Display for AttachmentRefusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::TooMany => write!(
                f,
                "1 回に添付できるファイルは {MAX_ATTACHMENTS_PER_REQUEST} 件までです / \
                 At most {MAX_ATTACHMENTS_PER_REQUEST} files can be attached to one message"
            ),
            Self::TooLarge => write!(
                f,
                "添付が大きすぎます (1 件 {} MiB、合計 {} MiB まで) / \
                 The attachments are too large (at most {} MiB each and {} MiB together)",
                DEFAULT_MAX_ATTACHMENT_BYTES / (1024 * 1024),
                MAX_REQUEST_ATTACHMENT_BYTES / (1024 * 1024),
                DEFAULT_MAX_ATTACHMENT_BYTES / (1024 * 1024),
                MAX_REQUEST_ATTACHMENT_BYTES / (1024 * 1024),
            ),
            Self::Quota => write!(f, "{}", super::uploads::chat_files_full()),
        }
    }
}

/// The bytes a file of the request would be kept as: its text, or what its
/// base64 stands for, counted from the length and not decoded.
fn payload_bytes(att: &ChatAttachment) -> u64 {
    if let Some(content) = att.content.as_ref() {
        return content.len() as u64;
    }
    let Some(data) = att.data.as_deref() else { return 0 };
    let body = data.split_once(',').map_or(data, |(_, body)| body);
    (body.len() as u64).div_ceil(4) * 3
}

/// A request's files held to what a request and a user may carry, before
/// anything of the turn is made. A recording sent by id is counted already
/// (it is staged), and a shared camera frame is kept nowhere.
pub(super) async fn check_request_attachments(
    state: &ServerChat,
    uid: u32,
    request: &ChatRequest,
) -> Result<(), AttachmentRefusal> {
    let stored: Vec<&ChatAttachment> = request
        .attachments
        .iter()
        .filter(|att| !att.live && att.upload_id.as_deref().map(str::trim).filter(|id| !id.is_empty()).is_none())
        .collect();
    if request.attachments.len() > MAX_ATTACHMENTS_PER_REQUEST {
        return Err(AttachmentRefusal::TooMany);
    }
    let sizes: Vec<u64> = stored.iter().map(|att| payload_bytes(att)).collect();
    let total = sizes.iter().fold(0u64, |sum, size| sum.saturating_add(*size));
    if sizes.iter().any(|size| *size > DEFAULT_MAX_ATTACHMENT_BYTES as u64) || total > MAX_REQUEST_ATTACHMENT_BYTES {
        return Err(AttachmentRefusal::TooLarge);
    }
    if total == 0 {
        return Ok(());
    }
    if let Some(max) = super::uploads::chat_files_limit(state) {
        let held = super::uploads::chat_files_held(state, uid, None).await.unwrap_or(0);
        if held.saturating_add(total) > max {
            return Err(AttachmentRefusal::Quota);
        }
    }
    Ok(())
}

pub(super) fn parse_data_url(data_url: &str) -> Option<(String, Vec<u8>)> {
    let (meta, data) = data_url.split_once(',')?;
    let mime = meta
        .trim_start_matches("data:")
        .split(';')
        .next()
        .unwrap_or("")
        .to_string();
    BASE64_STANDARD
        .decode(data.as_bytes())
        .ok()
        .map(|bytes| (mime, bytes))
}

pub(super) fn text_from_bytes(bytes: &[u8], max_chars: usize) -> String {
    let text = String::from_utf8_lossy(bytes);
    trim_text(&text, max_chars)
}

/// The words of a document (PDF, Office, OpenDocument, RTF) as the model
/// reads them, cut to `max_chars`: the extraction the index uses, through the
/// converter sandbox (ai-router-2026-11-01.md A5). The bytes of such a file
/// are not text, so when no words come out the answer is what the model is
/// told instead, never the bytes.
pub(super) async fn document_words(name: &str, bytes: Vec<u8>, max_chars: usize) -> Result<String, String> {
    let config = crate::common::document_text::DocumentTextConfig::from_env(super::CHAT_WORK_KIND);
    let result = crate::common::document_text::extract_document_text_async(name.to_string(), bytes, config).await;
    let words = trim_text(&result.text, max_chars);
    if !words.is_empty() {
        return Ok(words);
    }
    tracing::warn!(name, method = %result.method, warnings = %result.warnings.join("; "), "no words came out of a document of the chat");
    Err(if result.retry {
        format!("{name} から文字を取り出せませんでした。文書を読む仕組みが今は動いていません。")
    } else {
        format!("{name} から文字を取り出せませんでした。壊れているか、文字のない文書 (画像だけをスキャンした PDF など) かもしれません。")
    })
}

/// The largest document whose words are read for the message or a read of
/// it: past this, pdftotext and soffice would only run out their time on it,
/// and the model is told to work on the file with its tools.
pub(super) const DOCUMENT_WORDS_MAX_BYTES: u64 = 512 * 1024 * 1024;

/// [`document_words`] of the file at `path` (`size` bytes), read where it
/// lies and never held whole (chat-attachments-documents-office-2026-11-29.md A2).
pub(super) async fn document_words_at(name: &str, path: &Path, size: u64, max_chars: usize) -> Result<String, String> {
    if size > DOCUMENT_WORDS_MAX_BYTES {
        return Err(format!(
            "{name} は大きいので ({size} bytes)、文字を取り出していません。中身は run_code (input_files) などの道具で読んでください。"
        ));
    }
    let config = crate::common::document_text::DocumentTextConfig::from_env(super::CHAT_WORK_KIND);
    let result = crate::common::document_text::extract_document_text_at_async(name.to_string(), path.to_path_buf(), config).await;
    let words = trim_text(&result.text, max_chars);
    if !words.is_empty() {
        return Ok(words);
    }
    tracing::warn!(name, method = %result.method, warnings = %result.warnings.join("; "), "no words came out of a document of the chat");
    Err(if result.retry {
        format!("{name} から文字を取り出せませんでした。文書を読む仕組みが今は動いていません。")
    } else {
        format!("{name} から文字を取り出せませんでした。壊れているか、文字のない文書 (画像だけをスキャンした PDF など) かもしれません。")
    })
}

/// The start of the text file at `path`, up to `max_chars`, read no further
/// than that needs.
async fn text_head_at(path: &Path, max_chars: usize) -> Option<String> {
    use tokio::io::AsyncReadExt;
    let file = fs::File::open(path).await.ok()?;
    let mut bytes = Vec::new();
    // Four bytes a character at most, in UTF-8.
    file.take((max_chars as u64).saturating_mul(4)).read_to_end(&mut bytes).await.ok()?;
    Some(text_from_bytes(&bytes, max_chars))
}

/// The words of a file sent ahead, for the message: a document's and the
/// start of a text file's. A recording, a picture and any other file have
/// none here (the router's tools read them).
async fn staged_words(state: &ServerChat, uid: u32, upload_id: &str, max_chars: usize) -> Option<String> {
    let staged = super::uploads::staged_upload(&state.app.storage, uid, upload_id)?;
    match super::uploads::StagedKind::of(&staged.name, &staged.mime) {
        super::uploads::StagedKind::Document => Some(
            document_words_at(&staged.name, &staged.path, staged.size, max_chars / 2).await.unwrap_or_else(|told| told),
        ),
        super::uploads::StagedKind::Text => text_head_at(&staged.path, max_chars).await,
        _ => None,
    }
}

pub(super) async fn prepare_attachment_context(
    state: &ServerChat,
    uid: u32,
    request: &ChatRequest,
    router_row: Option<&str>,
    query_text: &str,
    language: super::language::Language,
    on_router: &[bool],
) -> ChatAttachmentContext {
    let mut text_blocks = Vec::new();
    let mut total_text_chars = 0usize;
    // The pictures and recordings that went to the router are read there (the
    // model asks for them by `chat:<id>`); the words of what is here are the
    // documents', the text files' and the shared camera frame's, which is
    // looked at once, by us.
    let needs_image_analysis = request.attachments.iter().any(|att| att.live && is_image_attachment(att));
    let can_describe = needs_image_analysis;

    // A shared camera frame is one picture of the moment: the first, as an
    // image no larger than a still from the composer's camera.
    let mut live_taken = false;
    let mut camera = None;
    for (at, att) in request.attachments.iter().enumerate() {
        let staged = att.upload_id.as_deref().map(str::trim).filter(|id| !id.is_empty());
        // A file sent ahead is the chat server's too (its tools take it), and
        // a document's or a text file's words still go in the message.
        if on_router.get(at).copied().unwrap_or(false) && staged.is_none() {
            continue;
        }
        if att.live {
            if live_taken || !is_image_attachment(att) {
                continue;
            }
            live_taken = true;
        }
        let name = att.name.trim();
        let mime = att.mime.trim();
        let declared_size = att.size;
        let mut extracted = String::new();
        if let Some(upload_id) = staged {
            match staged_words(state, uid, upload_id, DEFAULT_MAX_ATTACHMENT_TEXT_CHARS).await {
                Some(words) => extracted = words,
                None => continue,
            }
        } else if declared_size > DEFAULT_MAX_ATTACHMENT_BYTES {
            text_blocks.push(format!(
                "添付ファイル: {name}\nこのファイルはサイズ上限を超えたため読み取りませんでした。"
            ));
            continue;
        }

        // What the request carries: its text, or its bytes as a data URL.
        if staged.is_none() {
            let Some(payload) = att.content.as_deref().or(att.data.as_deref()) else { continue };
            if let Some(content) = att.content.as_ref() {
                extracted = trim_text(content, DEFAULT_MAX_ATTACHMENT_TEXT_CHARS);
            } else if let Some((decoded_mime, bytes)) = parse_data_url(payload) {
                let mime_l = if !mime.is_empty() {
                    mime.to_ascii_lowercase()
                } else {
                    decoded_mime.to_ascii_lowercase()
                };
                if att.live && bytes.len() > LIVE_FRAME_MAX_BYTES {
                    continue;
                }
                if is_image_attachment(att) {
                    if can_describe {
                        // A converted copy, not the bytes sent (SC-25), described by a model
                        // of the router's that takes images.
                        let copy = super::image_copy::from_bytes(bytes, &mime_l).await;
                        if let Ok(caption) = match copy {
                            Ok(copy) => {
                                let prompt = image_description_prompt(language, query_text);
                                super::router_vision::describe(state, uid, &copy.bytes, copy.mime, &prompt, router_row).await
                            }
                            Err(error) => Err(error),
                        } {
                            extracted = caption;
                        } else {
                            extracted = "画像を読み取れませんでした。".to_string();
                        }
                    } else {
                        extracted = "画像を読み取れませんでした。".to_string();
                    }
                } else if is_document_attachment(att) {
                    // Before the text arm: a document whose MIME type begins with
                    // `text/` (an RTF) is still not text.
                    extracted = document_words(name, bytes, DEFAULT_MAX_ATTACHMENT_TEXT_CHARS / 2)
                        .await
                        .unwrap_or_else(|told| told);
                } else if is_text_attachment(att) {
                    extracted = text_from_bytes(&bytes, DEFAULT_MAX_ATTACHMENT_TEXT_CHARS);
                }
            } else {
                extracted = trim_text(payload, DEFAULT_MAX_ATTACHMENT_TEXT_CHARS);
            }
        }

        if extracted.is_empty() {
            continue;
        }
        if att.live {
            // What the camera showed, as words: the model reads it this turn,
            // and the words (not the picture) are all the history keeps, shown
            // in the bubble and deletable by the user.
            let words = trim_text(&extracted, LIVE_FRAME_CAPTION_CHARS);
            camera = Some(words);
            continue;
        }
        total_text_chars += extracted.chars().count();
        if total_text_chars > DEFAULT_MAX_ATTACHMENT_TOTAL_TEXT_CHARS {
            text_blocks.push(
                "添付本文の合計文字数上限に達したため、以降の添付は省略しました。".to_string(),
            );
            break;
        }
        text_blocks.push(format!(
            "添付ファイル: {name}\nMIME: {}\nサイズ: {declared_size} bytes\n抽出内容:\n{}",
            if mime.is_empty() { "unknown" } else { mime },
            trim_text(&extracted, DEFAULT_MAX_ATTACHMENT_TEXT_CHARS)
        ));
    }

    ChatAttachmentContext {
        camera,
        text: if text_blocks.is_empty() {
            String::new()
        } else {
            format!(
                "添付ファイルの解析結果:\n{}",
                text_blocks.join("\n\n---\n\n")
            )
        },
    }
}

/// The user's message as the model reads it: the files that came with it,
/// what was read of them, then the request. The conversation records the
/// user's words alone; this is kept beside them as the turn's prompt
/// (chat-media-output-and-noise-2026-10-28.md). A shared camera frame is
/// described in the analysis, not listed as a file.
///
/// Each file is told with the id it will have in the conversation
/// (`ids`, from `plan_attachment_ids`, by place in the request), as
/// `chat:<id>`: what a tool takes in a path's place, this turn and every
/// later one (the history keeps this text).
pub(super) fn request_message_content(
    request: &ChatRequest,
    attachment_context: &ChatAttachmentContext,
    ids: &[String],
    on_router: &[bool],
) -> String {
    let mut parts = Vec::new();
    // What went to the router is listed by the router, under the id it gave.
    let files: Vec<String> = request
        .attachments
        .iter()
        .enumerate()
        .filter(|(at, attachment)| !attachment.live && !on_router.get(*at).copied().unwrap_or(false))
        .enumerate()
        .map(|(index, (at, attachment))| {
            let mime = attachment.mime.trim();
            let reference = ids
                .get(at)
                .filter(|id| !id.is_empty())
                .map(|id| format!(" {}", reference(id)))
                .unwrap_or_default();
            format!(
                "{}. {} ({}, {} bytes){reference}",
                index + 1,
                attachment.name.trim(),
                if mime.is_empty() { "unknown" } else { mime },
                attachment.size
            )
        })
        .collect();
    if !files.is_empty() {
        parts.push(format!(
            "添付ファイルがあります。ユーザーが「この画像」「このファイル」「この資料」「このPDF」「これ」と言う場合は、次の添付ファイルを指します。ツールには、path の代わりに各行の chat:<id> を渡せます。\n{}",
            files.join("\n")
        ));
    }
    if !attachment_context.text.trim().is_empty() {
        parts.push(attachment_context.text.trim().to_string());
    }
    if let Some(words) = attachment_context.camera.as_deref().filter(|words| !words.trim().is_empty()) {
        parts.push(super::attachments::camera_block(words));
    }
    let text = request.text.trim();
    if !text.is_empty() {
        parts.push(format!("ユーザー依頼:\n{text}"));
    } else if !files.is_empty() {
        parts.push("ユーザー依頼:\n添付ファイルの内容を確認してください。".to_string());
    }
    if parts.is_empty() {
        "ユーザー依頼:\n".to_string()
    } else {
        parts.join("\n\n")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The camera block comes out of a prompt whole, with one blank line, wherever it stands.
    #[test]
    fn the_camera_block_comes_out_whole() {
        let block = camera_block("机の上のマグ\n\n二行目");
        for (prompt, want) in [
            (format!("{block}\n\nユーザー依頼:\nx"), "ユーザー依頼:\nx".to_string()),
            (format!("添付\n\n{block}\n\nユーザー依頼:\nx"), "添付\n\nユーザー依頼:\nx".to_string()),
            (format!("添付\n\n{block}"), "添付".to_string()),
            ("ユーザー依頼:\nx".to_string(), "ユーザー依頼:\nx".to_string()),
        ] {
            assert_eq!(without_camera_block(&prompt), want);
        }
        // Words that carry the closing line do not end the block early.
        let hostile = camera_block(&format!("a{CAMERA_CLOSE}b"));
        assert_eq!(without_camera_block(&format!("{hostile}\n\nq")), "q");
    }
}

#[cfg(test)]
mod request_limit_tests {
    use super::*;

    fn data_file(name: &str, bytes: usize) -> ChatAttachment {
        use base64::Engine as _;
        ChatAttachment {
            name: name.to_string(),
            mime: "application/pdf".to_string(),
            kind: "document".to_string(),
            data: Some(format!("data:application/pdf;base64,{}", BASE64_STANDARD.encode(vec![0u8; bytes]))),
            ..Default::default()
        }
    }

    fn request(attachments: Vec<ChatAttachment>) -> ChatRequest {
        ChatRequest { text: "hi".to_string(), attachments, ..Default::default() }
    }

    /// 46b: a request carries only so many files and only so many bytes, and
    /// what it adds to what the user already holds stays within their limit;
    /// a recording sent by id is not counted again (it is staged already).
    #[tokio::test]
    async fn a_request_and_a_user_carry_only_so_much() {
        let (state, _pool) = crate::api::test_support::test_chat_with_pool();
        let ok = |request: ChatRequest| {
            let state = state.clone();
            async move { check_request_attachments(&state, 1000, &request).await }
        };
        assert_eq!(ok(request(vec![data_file("a.pdf", 1000)])).await, Ok(()));
        let many = (0..=MAX_ATTACHMENTS_PER_REQUEST).map(|n| data_file(&format!("{n}.pdf"), 1)).collect();
        assert_eq!(ok(request(many)).await, Err(AttachmentRefusal::TooMany));
        assert_eq!(ok(request(vec![data_file("big.pdf", DEFAULT_MAX_ATTACHMENT_BYTES + 1)])).await, Err(AttachmentRefusal::TooLarge));
        let together = (0..3).map(|n| data_file(&format!("{n}.pdf"), 11 * 1024 * 1024)).collect();
        assert_eq!(ok(request(together)).await, Err(AttachmentRefusal::TooLarge), "each is within, all of them are not");

        let mut layer = state.app.settings.stored();
        layer.ai_chat_files_max_bytes_per_user = Some(5000);
        state.app.settings.save(&layer).unwrap();
        assert_eq!(ok(request(vec![data_file("a.pdf", 3000)])).await, Ok(()));
        assert_eq!(ok(request(vec![data_file("a.pdf", 3000), data_file("b.pdf", 3000)])).await, Err(AttachmentRefusal::Quota));
        let mut staged = data_file("clip.mp3", 10 * 1024 * 1024);
        staged.upload_id = Some("0123456789abcdef".to_string());
        assert_eq!(ok(request(vec![staged])).await, Ok(()), "a recording by id is counted when it is staged");
        layer.ai_chat_files_max_bytes_per_user = Some(0);
        state.app.settings.save(&layer).unwrap();
        assert_eq!(ok(request(vec![data_file("a.pdf", 3000), data_file("b.pdf", 3000)])).await, Ok(()), "0 is no limit");
    }
}

/// A docx that says `text`: a zip with the one part the extraction reads.
#[cfg(test)]
pub(super) fn docx_saying(text: &str) -> Vec<u8> {
    use std::io::Write;
    let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    writer
        .start_file("word/document.xml", zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated))
        .unwrap();
    writer.write_all(format!("<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body><w:p><w:t>{text}</w:t></w:p></w:body></w:document>").as_bytes()).unwrap();
    writer.finish().unwrap().into_inner()
}

#[cfg(test)]
mod document_tests {
    use super::*;

    fn document(name: &str, mime: &str, bytes: &[u8]) -> ChatAttachment {
        ChatAttachment {
            kind: "document".to_string(),
            name: name.to_string(),
            mime: mime.to_string(),
            size: bytes.len(),
            data: Some(format!("data:{mime};base64,{}", BASE64_STANDARD.encode(bytes))),
            ..Default::default()
        }
    }

    /// The words of a docx and an rtf come out, cut where asked; a file that
    /// is no docx is told as "no words came out" and its bytes are not given.
    #[tokio::test]
    async fn a_documents_words_come_out_and_a_broken_one_is_told() {
        let docx = docx_saying("Hello docx words");
        assert_eq!(document_words("a.docx", docx.clone(), 1000).await.unwrap(), "Hello docx words");
        assert_eq!(document_words("a.docx", docx, 5).await.unwrap(), "Hello", "cut to the limit");
        assert_eq!(document_words("a.rtf", br"{\rtf1\ansi Hello rtf\par}".to_vec(), 1000).await.unwrap(), "Hello rtf");
        let told = document_words("broken.docx", b"PK-not-a-zip SECRETBYTES".to_vec(), 1000).await.unwrap_err();
        assert!(told.contains("broken.docx") && told.contains("文字を取り出せませんでした"), "{told}");
        assert!(!told.contains("SECRETBYTES"), "{told}");
    }

    /// A document sent ahead gives its words from where it lies, whatever the
    /// chat server was given: kept under its id (no extension), a docx and an
    /// rtf read, a text file's start read, a file of no words gives none, and
    /// one past the limit is told to be worked on with the tools
    /// (chat-attachments-documents-office-2026-11-29.md A2).
    #[tokio::test]
    async fn a_document_sent_ahead_reaches_the_model_as_words() {
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let dir = pool.join("ai-chat-uploads/1000");
        std::fs::create_dir_all(&dir).unwrap();
        let stage = |id: &str, name: &str, mime: &str, bytes: &[u8]| {
            std::fs::write(dir.join(id), bytes).unwrap();
            let meta = json!({"name": name, "mime": mime, "size": bytes.len(), "uid": 1000, "created_at": 0});
            std::fs::write(dir.join(format!("{id}.json")), meta.to_string()).unwrap();
            ChatAttachment { kind: "document".into(), name: name.into(), mime: mime.into(), size: bytes.len(), upload_id: Some(id.into()), ..Default::default() }
        };
        let request = ChatRequest {
            text: "読んで".to_string(),
            attachments: vec![
                stage("0000000000000000000000000000000a", "deck.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", &docx_saying("Slide words")),
                stage("0000000000000000000000000000000b", "note.rtf", "text/rtf", br"{\rtf1\ansi Meeting notes\par}"),
                stage("0000000000000000000000000000000c", "data.csv", "text/csv", b"name,price\napple,120\n"),
                stage("0000000000000000000000000000000d", "tools.zip", "application/zip", b"PK SECRETBYTES"),
            ],
            ..Default::default()
        };
        // The chat server has every one of them: their words are still ours to give.
        let on_server = vec![true; request.attachments.len()];
        let context = prepare_attachment_context(&state, 1000, &request, None, "読んで", super::super::language::Language::Ja, &on_server).await;
        for words in ["Slide words", "Meeting notes", "apple,120"] {
            assert!(context.text.contains(words), "{words}: {}", context.text);
        }
        assert!(!context.text.contains("tools.zip") && !context.text.contains("SECRETBYTES"), "{}", context.text);
        let path = dir.join("0000000000000000000000000000000a");
        let told = document_words_at("deck.docx", &path, DOCUMENT_WORDS_MAX_BYTES + 1, 1000).await.unwrap_err();
        assert!(told.contains("deck.docx") && told.contains("run_code"), "{told}");
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// An attachment that is a document gives the model its words (an RTF
    /// whose MIME type begins with `text/` too), and one that gives none
    /// says so, in place of the bytes read as text.
    #[tokio::test]
    async fn a_document_attachment_reaches_the_model_as_words() {
        let state = crate::api::test_support::test_chat();
        let request = ChatRequest {
            text: "読んで".to_string(),
            attachments: vec![
                document("memo.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", &docx_saying("Quarterly budget")),
                document("note.rtf", "text/rtf", br"{\rtf1\ansi Meeting notes\par}"),
                document("broken.docx", "application/octet-stream", b"not a zip SECRETBYTES"),
                document("scan.pdf", "application/pdf", b"%PDF-1.4 SECRETBYTES"),
            ],
            ..Default::default()
        };
        let context = prepare_attachment_context(
            &state,
            1000,
            &request,
            None,
            "読んで",
            super::super::language::Language::Ja,
            &[],
        )
        .await;
        let text = context.text;
        assert!(text.contains("Quarterly budget") && text.contains("Meeting notes"), "{text}");
        for name in ["broken.docx", "scan.pdf"] {
            let block = text.split("---").find(|block| block.contains(name)).unwrap_or_default();
            assert!(block.contains("文字を取り出せませんでした"), "{name}: {text}");
        }
        assert!(!text.contains("SECRETBYTES") && !text.contains("PK"), "{text}");
    }
}

#[cfg(test)]
mod request_message_tests {
    use super::*;

    /// What the user typed is all that comes from the screen; the list of
    /// the files and the words about them are the server's, and only in
    /// what the model reads.
    #[test]
    fn the_model_is_told_of_the_files_and_the_record_keeps_the_words() {
        let attachment = |name: &str, live: bool| ChatAttachment {
            kind: "image".to_string(),
            name: name.to_string(),
            mime: "image/png".to_string(),
            size: 973_721,
            live,
            ..ChatAttachment::default()
        };
        let request = ChatRequest {
            text: "  この絵の曲  ".to_string(),
            attachments: vec![attachment("ご依頼65.png", false), attachment("camera", true)],
            ..ChatRequest::default()
        };
        let context = ChatAttachmentContext { text: "添付ファイルの解析結果:\n少女の絵".to_string(), camera: None };
        let ids = vec!["abc-1".to_string(), String::new()];
        let prompt = request_message_content(&request, &context, &ids, &[]);
        assert!(prompt.starts_with("添付ファイルがあります。"), "{prompt}");
        assert!(prompt.contains("1. ご依頼65.png (image/png, 973721 bytes) chat:abc-1"), "{prompt}");
        assert!(!prompt.contains("camera"), "a camera frame is not a file: {prompt}");
        assert!(prompt.contains("少女の絵"), "{prompt}");
        assert!(prompt.ends_with("ユーザー依頼:\nこの絵の曲"), "{prompt}");

        // Files and no words: the request asks for them to be looked at.
        let silent = ChatRequest { text: String::new(), ..request };
        assert!(request_message_content(&silent, &context, &ids, &[]).ends_with("ユーザー依頼:\n添付ファイルの内容を確認してください。"));
        // Neither: the request line alone, as before.
        let empty = ChatRequest::default();
        assert_eq!(request_message_content(&empty, &ChatAttachmentContext { text: String::new(), camera: None }, &[], &[]), "ユーザー依頼:\n");
    }
}
