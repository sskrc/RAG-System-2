//! The proxy variables, which the MCP library's HTTP clients read on their own.
//!
//! Every other variable the chat reads is the backend's (`rag_core::env`). The
//! chat does not start the HTTP and SSE MCP servers where the proxy variables do
//! not name the egress proxy (`mcp_confine::library_proxy_problem`), so it looks
//! at these, and only these.

/// The proxy variables a library's HTTP client reads on its own
/// (`HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` and the lowercase names), and no other
/// variable: what the MCP library's clients will do is decided by them, so
/// `mcp_confine::library_proxy_problem` looks (RS5). The chat's own clients read
/// none of them (`rag_core::http`'s `base_builder`).
pub(crate) fn proxy_variable(name: &str) -> Option<String> {
    // `REQUEST_METHOD`: a library that reads the proxy variables drops them all when it is set.
    const PROXY_VARIABLES: &[&str] = &["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy", "REQUEST_METHOD"];
    PROXY_VARIABLES.contains(&name).then(|| rag_core::env::env_raw(name)).flatten()
}
