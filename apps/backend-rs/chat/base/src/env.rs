//! The one place the process reads its environment.
//!
//! The chat's settings are its configuration file and its database; nothing the
//! chat does is set by an environment variable but its log (`logging`:
//! `AI_CHAT_LOG`, `AI_CHAT_LOG_FORMAT`), which is set before the configuration
//! is read. `guards.rs` holds this crate to it: only this module reads the
//! environment, and only `logging` asks it for a variable by its name, besides
//! `mcp_confine`, which looks at the proxy variables ([`proxy_variable`]: the MCP
//! library's HTTP clients read them, and the chat does not start the HTTP and SSE
//! servers where they do not name the egress proxy).
//!
//! The rest is the environment as a whole, for a child: the names a stdio MCP
//! server is started without ([`environment_names`]), and what a converter keeps
//! of it ([`environment_matching`]: the locale, the runtimes' variables).
//!
//! (The copy's source is `core/src/env.rs` of AI-Router's `ai-router-core`, whose
//! readers of a setting by name, typed and cached, the chat has no use for.)

/// The value of `name`, when it is set and is UTF-8. The crate's own: no other
/// crate of the chat reads a variable by its name (`guards.rs`).
pub(crate) fn env_raw(name: &str) -> Option<String> {
    std::env::var(name).ok()
}

/// The proxy variables a library's HTTP client reads on its own
/// (`HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` and the lowercase names), and no other
/// variable: what the MCP library's clients will do is decided by them, so
/// `mcp_confine::library_proxy_problem` looks (RS5). The chat's own clients read
/// none of them (`http::base_builder`).
pub(crate) fn proxy_variable(name: &str) -> Option<String> {
    // `REQUEST_METHOD`: a library that reads the proxy variables drops them all when it is set.
    const PROXY_VARIABLES: &[&str] = &["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy", "REQUEST_METHOD"];
    PROXY_VARIABLES.contains(&name).then(|| env_raw(name)).flatten()
}

/// Set (`Some`) or clear (`None`) a variable, for a test of what reads it.
#[cfg(any(test, feature = "test-support"))]
pub fn set_for_test(name: &str, value: Option<&str>) {
    match value {
        Some(value) => std::env::set_var(name, value),
        None => std::env::remove_var(name),
    }
}

/// The names of the variables the process has now, for a child that must
/// start with them taken out (the stdio MCP servers, security-review-2026-10-06.md
/// SR-69). Read at the child's start. Names that are not UTF-8 are left out.
pub fn environment_names() -> Vec<String> {
    std::env::vars_os()
        .filter_map(|(name, _)| name.into_string().ok())
        .collect()
}

/// The variables (name and value) of the process now whose names `keep`
/// accepts, for a child that starts with an emptied environment and gets
/// these back (a converter, security-review-2026-10-06.md SR-38). Names that
/// are not UTF-8 are left out.
pub(crate) fn environment_matching(keep: impl Fn(&str) -> bool) -> Vec<(String, std::ffi::OsString)> {
    std::env::vars_os()
        .filter_map(|(name, value)| Some((name.into_string().ok()?, value)))
        .filter(|(name, _)| keep(name))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_variable_is_read_as_it_is_now_and_the_children_see_what_they_keep() {
        set_for_test("AI_CHAT_TEST_ENV_READ", Some("first"));
        assert_eq!(env_raw("AI_CHAT_TEST_ENV_READ").as_deref(), Some("first"));
        assert!(environment_names().iter().any(|name| name == "AI_CHAT_TEST_ENV_READ"));
        let kept = environment_matching(|name| name == "AI_CHAT_TEST_ENV_READ");
        assert_eq!(kept, vec![("AI_CHAT_TEST_ENV_READ".to_string(), std::ffi::OsString::from("first"))]);
        set_for_test("AI_CHAT_TEST_ENV_READ", None);
        assert_eq!(env_raw("AI_CHAT_TEST_ENV_READ"), None);
        assert!(environment_matching(|name| name == "AI_CHAT_TEST_ENV_READ").is_empty());
    }
}
