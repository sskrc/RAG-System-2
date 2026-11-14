//! The chat's files (ai-chat's `chat-protocol.md` 5): what a turn is given by an id
//! instead of by its bytes, and what a tool of the server's makes. The server
//! keeps them for a period and no longer; what is to stay, the app copies.
//! Whose a file is, is the token's: a short token's files are its user's.

use super::client::{read_capped, too_large, ChatServer, WORK_TIMEOUT};
use super::error::{Error, Result};
use bytes::Bytes;
use reqwest::multipart::{Form, Part};
use reqwest::Method;
use serde::{Deserialize, Serialize};

/// A file of the store (`FileObject`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredFile {
    pub id: String,
    pub bytes: u64,
    /// Seconds since the epoch.
    pub created_at: i64,
    pub expires_at: i64,
    pub filename: String,
    /// `input` (put there) or `output` (a tool made it).
    pub purpose: String,
    /// What the server found it to be from its bytes.
    pub mime_type: String,
    /// `image`, `audio`, `video`, `text` or `document`.
    pub kind: String,
    pub sha256: String,
}

/// Whether `id` is what goes in a path as a file's id (`file_` and letters and
/// digits, or the id a tool gave): nothing that could name another path.
fn is_file_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 200 && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

fn file_path(id: &str, rest: &str) -> Result<String> {
    // The model is told a file as `chat:<id>`, and so may an app's own record be.
    let id = id.strip_prefix(ai_host_contract::chat_files::PREFIX).unwrap_or(id);
    if !is_file_id(id) {
        return Err(Error::Status { status: 404, code: "file_not_found".to_string(), retry_after_seconds: None });
    }
    Ok(format!("/v1/files/{id}{rest}"))
}

impl ChatServer {
    /// Put a file in the store. The same bytes of the same holder are one file.
    pub async fn upload_file(&self, name: &str, bytes: impl Into<Bytes>) -> Result<StoredFile> {
        let part = Part::stream(bytes.into()).file_name(name.to_string());
        self.call(self.request(Method::POST, "/v1/files").multipart(Form::new().part("file", part)), WORK_TIMEOUT).await
    }

    /// Put a file in the store from a body the caller streams (a recording too
    /// large to hold in memory). `length` is the body's size in bytes.
    pub async fn upload_file_body(&self, name: &str, length: u64, body: reqwest::Body) -> Result<StoredFile> {
        let part = Part::stream_with_length(body, length).file_name(name.to_string());
        self.call(self.request(Method::POST, "/v1/files").multipart(Form::new().part("file", part)), WORK_TIMEOUT).await
    }

    /// The bytes of a file, up to `max_bytes` (a longer one is an error: the
    /// caller names what it will keep in memory).
    pub async fn file_content(&self, id: &str, max_bytes: usize) -> Result<Vec<u8>> {
        let response = self.send(self.request(Method::GET, &file_path(id, "/content")?), WORK_TIMEOUT).await?;
        if response.content_length().is_some_and(|length| length > max_bytes as u64) {
            return Err(Error::Unreadable(too_large(max_bytes)));
        }
        let (bytes, truncated) = read_capped(response, max_bytes).await.map_err(Error::Unreachable)?;
        if truncated {
            return Err(Error::Unreadable(too_large(max_bytes)));
        }
        Ok(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A file's id goes into a path as it is or with the head the model is told
    /// it by; one that could name another path is a file that is not there.
    #[test]
    fn a_file_id_that_is_not_one_is_no_file() {
        assert_eq!(file_path("file_00ab", "/content").unwrap(), "/v1/files/file_00ab/content");
        assert_eq!(file_path("chat:file_00ab", "").unwrap(), "/v1/files/file_00ab");
        for bad in ["", "../turns", "a/b", "a?x=1", "a%2F", "chat:", "."] {
            assert_eq!(file_path(bad, "").unwrap_err().code(), Some("file_not_found"), "{bad}");
        }
    }
}
