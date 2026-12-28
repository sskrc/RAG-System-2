//! Who a turn runs for, and what it may do: the user of the backend, and the
//! policy the settings give every user alike.
//!
//! The turn engine used to be a server of its own with tokens an operator made
//! and a policy for each. It is a part of this process now (J1 of
//! ai-chat-move-back-2026-11-20.md): the caller is the logged-in user (`uid`),
//! the AI-Router token is the one the settings name, and the policy is the
//! settings' (`Policy::app`). Nothing here is read off a request.

use super::error::{Error, Result};
use crate::common::settings::Settings;
use ai_harness::tool_policy::{ToolAccess, ToolGrant, ToolProvider};

/// The longest name of an end user (the user's uid, as a string).
pub const MAX_END_USER_CHARS: usize = 256;

/// The id of the one "app" every turn of this backend runs under: what the
/// per-app counts (the media runs, the turns at once) are by.
pub const APP_ID: &str = "chat";

/// A name of a user as a turn is told it: not empty, not long, no control
/// character.
pub fn end_user_name(text: &str) -> Option<String> {
    let name = text.trim();
    (!name.is_empty() && name.chars().count() <= MAX_END_USER_CHARS && !name.chars().any(char::is_control)).then(|| name.to_string())
}

/// The key of whose a turn is, among the ones running: the app and the user. (The
/// rows of its cards and files name the user by `uid`.)
pub fn holder_of(token_id: &str, end_user: Option<&str>) -> String {
    match end_user {
        Some(end_user) => format!("{token_id}/{end_user}"),
        None => token_id.to_string(),
    }
}

/// The holder a caller is: who may follow, stop and answer its turns.
pub fn owner_of(caller: &Caller) -> String {
    holder_of(&caller.id, Some(&caller.end_user))
}

/// A request that names another user than the caller (`end_user_mismatch`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NotItsUser;

/// The AI-Router token the turns call AI-Router with: sent as it is, and never
/// shown. Its `Debug` says nothing, so it does not reach a log by being printed.
#[derive(Clone, PartialEq, Eq)]
pub struct RouterToken(String);

impl RouterToken {
    /// A token as the settings give it, with its line's end trimmed: what may go
    /// in a header (printable ASCII, no space).
    pub fn parse(text: &str) -> Result<Self> {
        let token = text.trim();
        let fits = !token.is_empty() && token.len() <= 1024 && token.bytes().all(|byte| byte.is_ascii_graphic());
        if !fits {
            return Err(Error::Invalid("an AI-Router token is 1 to 1024 printable ASCII characters, without spaces".to_string()));
        }
        Ok(Self(token.to_string()))
    }

    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for RouterToken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("RouterToken(..)")
    }
}

/// Who a turn runs for: the user, under the app's one id, with the policy.
#[derive(Debug, Clone, PartialEq)]
pub struct Caller {
    pub id: String,
    /// The user: whose rows its cards and files are.
    pub uid: u32,
    /// The user (`uid`), as AI-Router is told them (`metadata.user_id`).
    pub end_user: String,
    pub policy: Policy,
    /// The AI-Router token the turns call AI-Router with; none: no AI-Router.
    pub router_token: Option<RouterToken>,
    /// Where AI-Router is (`ai_router_url`).
    pub router_url: Option<String>,
}

impl Caller {
    /// The user `uid`, under the policy and the AI-Router token of the settings.
    pub fn of_user(uid: u32, settings: &Settings) -> Self {
        Self { id: APP_ID.to_string(), uid, end_user: uid.to_string(), policy: Policy::app(settings), router_token: RouterToken::parse(&settings.ai_router_token).ok(), router_url: Some(settings.ai_router_url.trim().trim_end_matches('/').to_string()).filter(|url| !url.is_empty()) }
    }

    /// The user a request is for: the caller's own. One that names another is
    /// refused, never read as the caller's.
    pub fn end_user_for<'a>(&'a self, named: Option<&'a str>) -> std::result::Result<Option<&'a str>, NotItsUser> {
        match named {
            Some(named) if named != self.end_user => Err(NotItsUser),
            _ => Ok(Some(self.end_user.as_str())),
        }
    }
}

/// What every turn may do: the settings', alike for every user.
#[derive(Debug, Clone, PartialEq)]
pub struct Policy {
    /// The connections a turn's model is looked for in: AI-Router's first, then the
    /// external APIs of the settings; every user has them all.
    pub connections: Vec<String>,
    /// How many turns run at once in all, and for one user.
    pub concurrency: u32,
    pub concurrency_per_user: u32,
    /// The built-in tools and the MCP servers the turns may have.
    pub tools: ToolGrant,
    pub mcp_servers: Vec<String>,
    /// Whether a request may have the turn run what asks first without a click
    /// (`approval_mode: full`, `always_allow`): the settings' (the composer's
    /// full access).
    pub skip_confirmation: bool,
    /// Whether the reads on AI-Router's own rows (not an external API's) run
    /// without a click: the settings' `ai_chat_confirm_router_reads` off
    /// (Issue #24, github-issues-19-30-2026-12-04.md).
    pub router_reads_unconfirmed: bool,
    /// How much a user may keep in the engine's files, in bytes; 0 is none.
    pub files_bytes: u64,
    /// How long a file is kept, in seconds.
    pub files_ttl_seconds: u64,
}

/// The name of AI-Router's connection.
pub const ROUTER_CONNECTION: &str = "router";

impl Policy {
    /// The policy of the settings.
    pub fn app(settings: &Settings) -> Self {
        let mut tools = ToolGrant::default();
        for provider in ToolProvider::ALL {
            tools.providers.insert(provider.key().to_string(), true);
        }
        let mcp_servers = serde_json::from_str::<std::collections::BTreeMap<String, serde_json::Value>>(&settings.ai_chat_mcp_servers)
            .map(|servers| servers.into_keys().filter(|name| settings.ai_chat_mcp_enabled.is_empty() || settings.ai_chat_mcp_enabled.contains(name)).collect())
            .unwrap_or_default();
        let (all, per_user) = (settings.ai_chat_max_turns, settings.ai_chat_max_turns_per_user);
        let unlimited = u32::MAX;
        Self {
            connections: std::iter::once(ROUTER_CONNECTION.to_string()).chain(crate::common::chat_connections::parse(&settings.ai_chat_connections).unwrap_or_default().into_iter().map(|connection| connection.name)).collect(),
            concurrency: if all == 0 { unlimited } else { all.min(unlimited as u64) as u32 },
            concurrency_per_user: if per_user == 0 { unlimited } else { per_user.min(unlimited as u64) as u32 },
            tools,
            mcp_servers,
            skip_confirmation: settings.ai_chat_full_access_enabled,
            router_reads_unconfirmed: !settings.ai_chat_confirm_router_reads,
            files_bytes: if settings.ai_chat_files_max_bytes_per_user == 0 { u64::MAX / 2 } else { settings.ai_chat_files_max_bytes_per_user },
            files_ttl_seconds: settings.ai_chat_engine_files_ttl_seconds,
        }
    }

    /// How many of the app's turns one user may run at once.
    pub fn user_concurrency(&self) -> u32 {
        self.concurrency_per_user.min(self.concurrency)
    }

    /// How much of the engine's files one user may keep.
    pub fn user_files_bytes(&self) -> u64 {
        self.files_bytes
    }

    /// What the policy leaves of the built-in tools and the MCP servers.
    pub fn access(&self) -> ToolAccess {
        ToolAccess { tools: self.tools.clone(), mcp_servers: self.mcp_servers.clone() }
    }
}

impl Default for Policy {
    fn default() -> Self {
        Self::app(&Settings::default())
    }
}
