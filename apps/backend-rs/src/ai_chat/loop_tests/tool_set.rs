//! The tests of `ai_harness::tool_set`, which need the server around them (the stores, the pools,
//! the tree).

#![allow(unused_imports)]
use crate::ai_chat::*;

#[cfg(test)]
mod tests {
    use super::*;

    fn def(name: &str, description: &str) -> ToolDef {
        ToolDef { name: name.to_string(), description: description.to_string(), parameters: json!({"type": "object", "properties": {}}), defer: None }
    }

    fn call(name: &str, arguments: Value) -> ToolCall {
        ToolCall { id: "c1".to_string(), name: name.to_string(), arguments }
    }

    /// read_file is the core, yt_dlp_download is deferred, `mcp__s__t` is an
    /// MCP tool (deferred), and tool_search comes with them.
    fn set() -> ToolSet {
        ToolSet::from_offered(vec![
            def("read_file", "ファイルを読みます。"),
            def("yt_dlp_download", "yt-dlp で動画をダウンロードする確認待ち操作を作成します。"),
            def(TOOL_SEARCH_TOOL, "ツールの定義を読み込みます。"),
            def("mcp__s__issue", "GitHub の issue を作ります。"),
        ], own_index())
    }

    #[test]
    fn the_core_is_loaded_and_the_rest_is_named() {
        let tools = set();
        assert_eq!(tools.names(), ["read_file", TOOL_SEARCH_TOOL]);
        let index = tools.index_lines();
        assert!(index.contains("  - yt_dlp_download: yt-dlp で動画をダウンロードする確認待ち操作を作成します。"), "{index}");
        assert!(index.contains("  - mcp__s__issue: GitHub の issue を作ります。"), "{index}");
        // Nothing deferred: no search either.
        let core = ToolSet::from_offered(vec![def("read_file", "x"), def(TOOL_SEARCH_TOOL, "y")], own_index());
        assert_eq!(core.names(), ["read_file"]);
        assert_eq!(core.index_lines(), "");
    }

    /// A deferred tool called by name is loaded and the model is told to
    /// call again; one not offered at all is a final error that names what
    /// can be loaded.
    #[test]
    fn calling_a_deferred_tool_loads_it_and_asks_again() {
        let mut tools = set();
        let error = tools.check("yt_dlp_download").unwrap_err();
        assert_eq!(error.kind, Failure::Retryable, "{error}");
        assert!(error.contains("読み込みました"), "{error}");
        assert!(tools.check("yt_dlp_download").is_ok());
        let missing = tools.check("delete_everything").unwrap_err();
        assert_eq!(missing.kind, Failure::Final);
        assert!(missing.contains("delete_everything") && missing.contains("read_file") && missing.contains("mcp__s__issue"), "{missing}");
    }

    /// Loading puts the definition at the end: what was sent before keeps
    /// its place, so a cache matching from the front still holds.
    #[test]
    fn loading_appends_without_moving_the_rest() {
        let mut tools = set();
        let before = tools.schema().to_vec();
        let result = tools.search(&call(TOOL_SEARCH_TOOL, json!({"query": "動画をダウンロードしたい"})), 1);
        assert!(result.content.contains("yt_dlp_download"), "{}", result.content);
        assert_eq!(&tools.schema()[..before.len()], &before[..]);
        assert_eq!(tools.names().last().map(String::as_str), Some("yt_dlp_download"));
        assert!(!tools.index_lines().contains("yt_dlp_download"));
    }

    #[test]
    fn a_search_finds_by_name_and_by_words() {
        let mut tools = set();
        let by_name = tools.search(&call(TOOL_SEARCH_TOOL, json!({"query": "mcp__s__issue"})), 1);
        assert_eq!(by_name.raw.as_ref().unwrap()["loaded"], json!(["mcp__s__issue"]));
        let none = tools.search(&call(TOOL_SEARCH_TOOL, json!({"query": "天気"})), 2);
        assert!(none.content.contains("ありません") && none.content.contains("yt_dlp_download"), "{}", none.content);
        let again = tools.search(&call(TOOL_SEARCH_TOOL, json!({"query": "read_file"})), 3);
        assert!(again.content.contains("read_file は既に使えます"), "{}", again.content);
    }

    /// The card answered before the turn calls its tool: the turn loads it.
    #[test]
    fn a_call_in_the_request_loads_its_tool() {
        let mut tools = set();
        tools.load_called(&json!({"role": "assistant", "tool_calls": [{"id": "x", "function": {"name": "yt_dlp_download", "arguments": {}}}]}));
        assert!(tools.check("yt_dlp_download").is_ok());
    }

    /// A child keeps its share; the search stays only while there is
    /// something left to load.
    #[test]
    fn a_child_keeps_its_share() {
        let reads = set().retain(|def| def.name == "read_file");
        assert_eq!(reads.names(), ["read_file"]);
        assert_eq!(reads.index_lines(), "");
        let with_mcp = set().retain(|def| def.name != "yt_dlp_download");
        assert_eq!(with_mcp.names(), ["read_file", TOOL_SEARCH_TOOL]);
        assert!(with_mcp.index_lines().contains("mcp__s__issue"));
    }
}
