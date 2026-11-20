//! The places of the machine that the chat uses for its stdio MCP servers:
//! where their homes go (each server runs as a uid of its own:
//! `mcp_confine`), where the uids are claimed, and the port of the egress proxy.
//!
//! The values are `setup/constants.json`'s (read by `rag_core::setup_constants`,
//! which the installer is written from too); the copies here are constants because
//! the callers want them as such, and a test holds each to the file. The names are
//! the pool's apart from the converters' (3,000,000) and from every other program's
//! on the machine: an MCP server must not run as another's user, reach its homes, or
//! take a uid it has leased.

/// Where the stdio MCP servers' homes go when this process is root: root's and
/// 0711, with a directory of its own for each server (`<name>`, the server's
/// uid's and 0700). There is no user of the servers': each runs as a uid of the
/// pool `mcp_confine::MCP_UID_BASE`, which no account has.
pub const MCP_HOME: &str = "/var/lib/rag-system-mcp";

/// Where a process claims a uid of the MCP pool against the other processes of
/// this machine (`mcp_confine`), as the converters' are.
pub const MCP_UID_CLAIMS: &str = "/run/rag-system/mcp-uids";

/// The loopback port of the backend's egress proxy for the MCP servers: the
/// one place a stdio server with `network = true` may connect to (the
/// installer's nft rule lets its uids send nothing else), and what the backend's
/// own HTTP and SSE MCP clients are sent through (the unit's `HTTP_PROXY`).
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

    /// The constants are the file's, which the installer takes its from: the places the
    /// installer makes and the firewall rule it writes are the ones the backend uses.
    #[test]
    fn the_constants_are_the_installers() {
        let file = rag_core::setup_constants::get();
        assert_eq!(MCP_HOME, file.mcp_home);
        assert_eq!(MCP_UID_CLAIMS, file.mcp_uid_claims);
        assert_eq!(MCP_EGRESS_PORT, file.mcp_egress_port);
        assert_eq!(crate::mcp_confine::MCP_UID_BASE, file.mcp_uid_first);
        assert_eq!(crate::mcp_confine::MCP_UID_BASE + crate::mcp_confine::MCP_UID_COUNT - 1, file.mcp_uid_last);
    }
}
