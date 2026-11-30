use super::spa_content_security_policy;

/// The /share page and every other page of the app carry the same
/// policy: the setup sources the file the backend compiles in, and the
/// Caddyfile uses the value.
#[test]
fn the_share_page_and_caddy_send_the_same_policy() {
    let script = crate::common::setup_script::setup_sources();
    assert!(script.contains("\nCONTENT_SECURITY_POLICIES=\"${RAG_TREE:-/opt/rag-system}/deploy/content-security-policies.env\"\n"));
    assert!(script.contains("\n  source \"$CONTENT_SECURITY_POLICIES\" || return 1\n"));
    assert!(script.contains(r#"Content-Security-Policy "${SPA_CONTENT_SECURITY_POLICY}""#));
    assert!(spa_content_security_policy().starts_with("script-src "));
}

/// The point of the policy: no inline script, nothing from elsewhere.
#[test]
fn the_policy_allows_scripts_from_this_server_only() {
    let script_src = spa_content_security_policy()
        .split(';')
        .map(str::trim)
        .find(|directive| directive.starts_with("script-src "))
        .unwrap();
    for source in script_src.split_whitespace().skip(1) {
        assert!(
            ["'self'", "'wasm-unsafe-eval'"].contains(&source),
            "script-src allows {source}"
        );
    }
}
