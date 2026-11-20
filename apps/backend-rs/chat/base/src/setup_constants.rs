//! The places of the machine that the chat server uses for its stdio MCP servers:
//! where their homes go (each server runs as a uid of its own:
//! `mcp_confine`).
//!
//! The names are the chat's own (`ai-chat-*`), never AI-Router's: the two may be
//! installed on one machine, and a converter or an MCP server of one must not run
//! as the other's user, reach the other's workspaces, or take a uid the other
//! has leased (`converter`'s pool is the chat's too). The chat's installer (I1 of
//! chat-product-split-2026-11-07.md) makes these users and places with the same
//! names; when it comes, it reads them from here, or the two read one file and a
//! test compares them (the copy's source, `core/src/setup_constants.rs` of
//! AI-Router's `ai-router-core`, reads AI-Router's `setup/constants.json`).

/// Where the stdio MCP servers' homes go when this process is root: root's and
/// 0711, with a directory of its own for each server (`<name>`, the server's
/// uid's and 0700). There is no user of the servers': each runs as a uid of the
/// pool `mcp_confine::MCP_UID_BASE`, which no account has
/// (chat-product-split-rs5-2026-11-14.md).
pub const MCP_HOME: &str = "/var/lib/ai-chat-mcp";

/// Where a process claims a uid of the MCP pool against the other processes of
/// this machine (`mcp_confine`), as the converters' are
/// ([`CONVERTER_UID_CLAIMS`]).
pub const MCP_UID_CLAIMS: &str = "/run/ai-chat/mcp-uids";

/// The loopback port of the chat server's egress proxy for the MCP servers: the
/// one place a stdio server with `network = true` may connect to (the
/// installer's nft rule lets its uids send nothing else), and what the chat
/// server's own HTTP and SSE MCP clients are sent through (the unit's
/// `HTTP_PROXY`). Beside the chat's other ports (Caddy's 18410).
pub const MCP_EGRESS_PORT: u16 = 18411;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_places_are_absolute_and_not_where_a_launch_covers() {
        for place in [MCP_HOME, MCP_UID_CLAIMS] {
            assert!(place.starts_with('/'), "{place}");
        }
        // The servers' homes are not where the launch gives a server a place of its own to write in: it
        // starts in its home after those are put over `/tmp`, `/var/tmp` and `/run`.
        for covered in ["/tmp", "/var/tmp", "/run", "/dev"] {
            assert!(!MCP_HOME.starts_with(&format!("{covered}/")), "{MCP_HOME} is under {covered}, which a server's launch covers");
        }
    }
}
