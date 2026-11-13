//! What the backend and the setup both hold, from `setup/constants.json`:
//! the converter broker's user, the place of its workspaces, its socket and
//! the group that may connect to it; the tool that hides the storage from the
//! index worker and the converters; the Caddy ports the LXD proxy devices
//! connect to; the support services' ports and Authentik's application; the
//! shape of a chat server token the settings take. The
//! setup makes the users and writes the
//! units with the same file (the container's installer gets its values written
//! in, setup/bundle-container.sh). Each side had its own copy, which a test
//! compared (architecture-review-setup-render-2026-10-18.md).

use std::sync::LazyLock;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SetupConstants {
    /// The user converters run as when this process is root.
    #[serde(rename = "RAG_CONVERT_USER")]
    pub converter_user: String,
    /// Where the converters' workspaces go when this process is root.
    #[serde(rename = "RAG_CONVERT_WORKSPACES")]
    pub converter_workspaces: String,
    /// Where rag-convert.socket listens.
    #[serde(rename = "RAG_CONVERT_SOCKET")]
    pub converter_socket: String,
    /// The group the socket belongs to (`SocketGroup=`, mode 0660).
    #[serde(rename = "RAG_CONVERT_CLIENTS_GROUP")]
    pub converter_clients_group: String,
    /// The tool the backend runs to hide what lies outside the data directory
    /// from the index worker and the converters (`install_storage_hide_tool`).
    #[serde(rename = "RAG_STORAGE_HIDE_TOOL")]
    pub storage_hide_tool: String,
    /// Caddy's ports for the LXD proxy devices (app, Authentik).
    #[serde(rename = "CADDY_PROXY_PORT_APP")]
    pub caddy_proxy_port_app: u16,
    #[serde(rename = "CADDY_PROXY_PORT_AUTH")]
    pub caddy_proxy_port_auth: u16,
    /// The support services' ports on the container's loopback (compose
    /// publishes them there), and Authentik's application for this app.
    #[serde(rename = "QDRANT_PORT")]
    pub qdrant_port: u16,
    #[serde(rename = "COLLABORA_PORT")]
    pub collabora_port: u16,
    #[serde(rename = "AUTHENTIK_HTTP_PORT")]
    pub authentik_http_port: u16,
    #[serde(rename = "AUTHENTIK_HTTPS_PORT")]
    pub authentik_https_port: u16,
    #[serde(rename = "AUTHENTIK_APP_SLUG")]
    pub authentik_app_slug: String,
    /// What a chat server's app token (`AI_CHAT_TOKEN`) starts with: its
    /// `tokens::TOKEN_PREFIX`. AI-Router's tokens are `air_`, the chat server's
    /// short ones `aics_` (ai-chat-settings-s1-2026-11-12.md).
    #[serde(rename = "AI_CHAT_TOKEN_PREFIX")]
    pub ai_chat_token_prefix: String,
    /// The shortest chat server token the settings and the setup take: the
    /// prefix and 43 characters, the 32 random bytes in base64url the chat
    /// server makes a token of. A shorter one is cut short, or not one of its.
    #[serde(rename = "AI_CHAT_TOKEN_MIN_CHARS")]
    pub ai_chat_token_min_chars: usize,
    /// The longest chat server token the settings and the setup take: the
    /// longest the chat server reads from a header (its `tokens::MAX_TOKEN_CHARS`).
    #[serde(rename = "AI_CHAT_TOKEN_MAX_CHARS")]
    pub ai_chat_token_max_chars: usize,
}

static CONSTANTS: LazyLock<SetupConstants> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../../setup/constants.json")).expect("setup/constants.json")
});

/// The constants (read once).
pub fn get() -> &'static SetupConstants {
    &CONSTANTS
}

#[cfg(test)]
mod tests {
    /// Every value is in the container's installer as the setup's variable of
    /// the same name, from the same file: the installer is what makes the
    /// users and writes the units.
    #[test]
    fn the_installer_carries_the_constants() {
        let constants = super::get();
        assert_eq!(constants.converter_user, "rag-convert");
        let bundle = std::process::Command::new("bash")
            .arg(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../setup/bundle-container.sh"))
            .output()
            .expect("bash");
        assert!(bundle.status.success(), "{}", String::from_utf8_lossy(&bundle.stderr));
        let bundle = String::from_utf8(bundle.stdout).unwrap();
        let file: serde_json::Map<String, serde_json::Value> =
            serde_json::from_str(include_str!("../../../../setup/constants.json")).unwrap();
        for (name, value) in file {
            let value = value.as_str().map(str::to_string).unwrap_or_else(|| value.to_string());
            assert!(bundle.contains(&format!("\n{name}={value}\n")), "{name} is not {value} in the installer");
        }
        // And no file of the setup sets one of them again.
        let sources = crate::setup_script::setup_sources();
        for name in ["RAG_CONVERT_USER", "RAG_CONVERT_WORKSPACES", "RAG_CONVERT_CLIENTS_GROUP", "CADDY_PROXY_PORT_APP"] {
            assert!(!sources.contains(&format!("\n{name}=")), "{name} is set in the setup's shell too");
        }
    }
}
