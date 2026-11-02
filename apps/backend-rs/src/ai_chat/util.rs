//! The tools of yt-dlp and of the media: the program it runs, the search words it may be
//! given, and the names of virtual paths. The server's side of the chat.

use super::*;

pub fn virtual_parent_and_name(path: &str) -> (String, String) {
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

pub use ai_host_contract::text::file_ext_lower;

/// What a vision model is asked about an image, in the reply language.
pub(super) fn image_description_prompt(language: Language, context: &str) -> String {
    ai_host_contract::text::image_description_prompt(language == Language::En, context)
}

pub use crate::common::media_types::{is_document_extension, is_text_extension};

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

}

