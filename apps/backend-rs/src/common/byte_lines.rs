//! Line-oriented streams (SSE, NDJSON) cut into lines while still bytes.
//!
//! A network chunk can end in the middle of a UTF-8 character. Decoding each
//! chunk on its own turned such a character into two replacement characters
//! — Japanese from a streaming model came out garbled at random points
//! (PA-50). Cutting at the newline first and decoding whole lines cannot
//! split a character, since `\n` never occurs inside one.

#[derive(Debug, Default)]
pub struct ByteLineBuffer {
    pending: Vec<u8>,
}

impl ByteLineBuffer {
    /// Add a chunk; the complete lines it finished, without `\n` / `\r\n`.
    pub fn push(&mut self, bytes: &[u8]) -> Vec<String> {
        self.pending.extend_from_slice(bytes);
        let mut lines = Vec::new();
        let mut start = 0;
        while let Some(offset) = self.pending[start..].iter().position(|byte| *byte == b'\n') {
            let end = start + offset;
            let line = &self.pending[start..end];
            let line = line.strip_suffix(b"\r").unwrap_or(line);
            lines.push(String::from_utf8_lossy(line).into_owned());
            start = end + 1;
        }
        self.pending.drain(..start);
        lines
    }

    /// The last line, when the stream ended without a newline after it.
    pub fn finish(&mut self) -> Option<String> {
        if self.pending.is_empty() {
            return None;
        }
        let rest = std::mem::take(&mut self.pending);
        let rest = rest.strip_suffix(b"\r").unwrap_or(&rest);
        Some(String::from_utf8_lossy(rest).into_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_character_split_between_chunks_survives() {
        let text = "data: 日本語\r\ndata: 二行目\n";
        let bytes = text.as_bytes();
        // Cut inside the second byte of 本.
        let cut = text.find('本').unwrap() + 1;
        let mut buffer = ByteLineBuffer::default();
        let mut lines = buffer.push(&bytes[..cut]);
        assert!(lines.is_empty());
        lines.extend(buffer.push(&bytes[cut..]));
        assert_eq!(lines, ["data: 日本語", "data: 二行目"]);
        assert_eq!(buffer.finish(), None);
        assert!(buffer.push(b"tail").is_empty());
        assert_eq!(buffer.finish().as_deref(), Some("tail"));
    }
}
