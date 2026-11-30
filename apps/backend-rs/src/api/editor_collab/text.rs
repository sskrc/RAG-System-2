//! A file's bytes as the editor's text: UTF-8 text only, with its line
//! endings made one kind the way Monaco builds its buffer.

use super::*;

/// The collaborative text of a file's bytes, or why it cannot have one.
///
/// UTF-8 only (PA-34). A Shift_JIS file decoded lossily turns every non-ASCII
/// character into U+FFFD in the session, and the first save writes that back
/// for good. The editor already opens such a file read-only (previewText.ts
/// `notUtf8`); refusing here covers any other client of the socket.
pub(super) fn editor_text_from_bytes(bytes: &[u8]) -> Result<EditorText, String> {
    if !is_text_content(bytes) {
        return Err("Collaboration is only available for text files".to_string());
    }
    let text = std::str::from_utf8(bytes)
        .map_err(|_| "Collaboration is only available for UTF-8 text".to_string())?;
    Ok(EditorText::from_file(text))
}

/// Every line break as the majority kind, the way Monaco builds its buffer.
pub(super) fn normalize_line_endings(text: &str) -> String {
    let bytes = text.as_bytes();
    let (mut cr, mut lf, mut crlf) = (0usize, 0usize, 0usize);
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\r' if bytes.get(i + 1) == Some(&b'\n') => {
                crlf += 1;
                i += 1;
            }
            b'\r' => cr += 1,
            b'\n' => lf += 1,
            _ => {}
        }
        i += 1;
    }
    let total = cr + lf + crlf;
    let use_crlf = (cr + crlf) * 2 > total;
    let already_uniform = if use_crlf { cr == 0 && lf == 0 } else { cr == 0 && crlf == 0 };
    if total == 0 || already_uniform {
        return text.to_string();
    }
    let eol = if use_crlf { "\r\n" } else { "\n" };
    let mut out = String::with_capacity(text.len() + if use_crlf { lf + cr } else { 0 });
    let mut rest = text;
    while let Some(pos) = rest.find(['\r', '\n']) {
        out.push_str(&rest[..pos]);
        out.push_str(eol);
        let skip = if rest[pos..].starts_with("\r\n") { 2 } else { 1 };
        rest = &rest[pos + skip..];
    }
    out.push_str(rest);
    out
}
