//! Which tools the chat may offer: a switch per provider and a switch per tool
//! (the setting `ai_tool_policy`).
//!
//! The policy is this app's own (ai-chat-turns-s3-2026-11-13.md, G10 of the
//! chat's split). It names two kinds of provider:
//!
//! - the classes of the app's own tools, which the app runs itself and offers a
//!   turn as its tools ([`AppToolClass`]: `app:files`, `app:photos`). A class or
//!   a tool that is off is not offered, not run, and its card is not run;
//! - the chat server's providers of its built-in tools ([`CHAT_PROVIDERS`]:
//!   `builtin:web`, ...) and of its MCP servers (`mcp:<server>`). The policy
//!   narrows what the app's token is allowed there, by a turn's `builtin`: it
//!   takes a provider out, never puts one in.
//!
//! The tool's own word beats its provider's, and what the policy does not name
//! is on: the default is the empty policy. For the chat server's tools a tool's
//! own word can only keep one tool of a provider that is off (a turn's `builtin`
//! names what stays); taking one tool out of a provider that stays on is the
//! chat server's token policy to do.

use crate::settings::{Invalid, SettingError};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// The classes of the app's own tools: what each is for, and so what an
/// operator who turns it off means to take away.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AppToolClass {
    /// The user's files: search, read, edit, move, delete, make folders, and the
    /// conversation's own files.
    Files,
    /// The photo library's search.
    Photos,
    /// The browser the user's own tab runs (`browser_*`).
    Browser,
}

impl AppToolClass {
    pub const ALL: [AppToolClass; 3] = [Self::Files, Self::Photos, Self::Browser];

    /// The name the policy writes.
    pub fn key(self) -> &'static str {
        match self {
            Self::Files => "app:files",
            Self::Photos => "app:photos",
            Self::Browser => "app:browser",
        }
    }
}

/// The chat server's providers of built-in tools, as its tokens and a turn's
/// `builtin` name them (`ai_host_contract::tool_policy::ToolProvider`; the
/// backend's test `the_chats_providers_are_the_contracts` holds the two equal).
pub const CHAT_PROVIDERS: [&str; 5] = ["builtin:media", "builtin:web", "builtin:generate", "builtin:code", "builtin:agent"];

/// What an MCP server's provider starts with.
pub const MCP_PREFIX: &str = "mcp:";

/// The provider of the tools of an MCP server of the chat server's.
pub fn mcp_provider(server: &str) -> String {
    format!("{MCP_PREFIX}{server}")
}

/// Whether a policy may write `name` as a provider: a class of the app's tools,
/// a provider of the chat server's, or `mcp:<server>`.
pub fn is_provider_name(name: &str) -> bool {
    AppToolClass::ALL.iter().any(|class| class.key() == name)
        || CHAT_PROVIDERS.contains(&name)
        || name.strip_prefix(MCP_PREFIX).is_some_and(|server| !server.trim().is_empty() && !server.chars().any(char::is_control))
}

/// Providers on or off, and tools on or off, by name. A tool is one of the
/// app's by its name (`read_file`), or one of the chat server's as the model
/// sees it (`web_search`, `mcp__<server>__<tool>`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(any(test, feature = "test-support"), derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct ToolPolicy {
    #[serde(default)]
    pub providers: BTreeMap<String, bool>,
    #[serde(default)]
    pub tools: BTreeMap<String, bool>,
}

impl ToolPolicy {
    /// Whether the policy lets `tool` of `provider` be offered: the tool's own
    /// switch if it has one, else its provider's, else on.
    pub fn allows(&self, provider: &str, tool: &str) -> bool {
        self.tools.get(tool).or_else(|| self.providers.get(provider)).copied().unwrap_or(true)
    }

    /// Whether the policy says nothing: nothing is taken out.
    pub fn is_empty(&self) -> bool {
        self.providers.is_empty() && self.tools.is_empty()
    }

    /// The names trimmed, a blank one dropped: how the rest of the backend
    /// reads it, whichever source gave it.
    pub fn normalized(self) -> Self {
        let clean = |map: BTreeMap<String, bool>| {
            map.into_iter().map(|(name, on)| (name.trim().to_string(), on)).filter(|(name, _)| !name.is_empty()).collect()
        };
        Self { providers: clean(self.providers), tools: clean(self.tools) }
    }

    /// The providers the policy names that name nothing: the policy would have
    /// no effect on them (a typo must not read as "on").
    pub fn unknown_providers(&self) -> impl Iterator<Item = &str> {
        self.providers.keys().map(String::as_str).filter(|provider| !is_provider_name(provider))
    }

    /// Whether the policy takes a provider of the chat server's out: a turn
    /// that cannot say so (what the chat server has is not known) is then not
    /// asked at all, rather than asked with all the token allows.
    pub fn cuts_a_chat_provider(&self) -> bool {
        self.providers.iter().any(|(provider, on)| !on && !AppToolClass::ALL.iter().any(|class| class.key() == provider))
    }

    /// The tools of the chat server's (`names`: those a turn is offered now) the
    /// policy turns off by name. That has no effect: a turn's `builtin` names
    /// what stays, by provider, and cannot take one tool out of a provider that
    /// stays on. It is the chat server's token policy that does (its `tools`).
    pub fn offs_without_effect<'a>(&'a self, names: &'a [String]) -> impl Iterator<Item = &'a str> {
        self.tools.iter().filter(|(tool, on)| !**on && names.contains(tool)).map(|(tool, _)| tool.as_str())
    }

    /// What a turn's `builtin` is for this policy: the chat server's providers
    /// (`offered`: those the app's token has on, its MCP servers' among them)
    /// that the policy leaves on, and the tools it keeps by name among those the
    /// server offers a turn now (`names`). None when the policy says nothing of
    /// the chat server's tools: the token's own is then all there is, and no
    /// `builtin` is sent. The app's own classes and tools are never in it (the
    /// server would refuse the turn for a name it does not know).
    pub fn builtin<'a>(&self, offered: impl Iterator<Item = &'a str>, names: &[String]) -> Option<Vec<String>> {
        let own = |name: &str| AppToolClass::ALL.iter().any(|class| class.key() == name);
        let says_something = self.providers.keys().any(|provider| !own(provider)) || self.tools.iter().any(|(tool, _)| names.contains(tool));
        if !says_something {
            return None;
        }
        let mut keep: Vec<String> = offered.filter(|provider| !own(provider) && self.providers.get(*provider).copied().unwrap_or(true)).map(str::to_string).collect();
        keep.extend(self.tools.iter().filter(|(tool, on)| **on && names.contains(tool)).map(|(tool, _)| tool.clone()));
        keep.sort();
        keep.dedup();
        Some(keep)
    }
}

/// A provider that names nothing is an error of the setting.
pub fn check_tool_policy(policy: &ToolPolicy, field: &str, errors: &mut Vec<SettingError>) {
    for provider in policy.unknown_providers() {
        errors.push(SettingError::new(format!("{field}.providers.{provider}"), Invalid::Malformed));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn policy(providers: &[(&str, bool)], tools: &[(&str, bool)]) -> ToolPolicy {
        let map = |pairs: &[(&str, bool)]| pairs.iter().map(|(name, on)| (name.to_string(), *on)).collect();
        ToolPolicy { providers: map(providers), tools: map(tools) }
    }

    #[test]
    fn a_provider_that_names_nothing_is_an_error() {
        let mut errors = Vec::new();
        let wrong = policy(&[("builtin:web", false), ("builtin:webb", false), ("mcp:", true), ("mcp:mail", false), ("web", false), ("app:files", false), ("builtin:files", false), ("app:file", true)], &[]);
        check_tool_policy(&wrong, "ai_tool_policy", &mut errors);
        let fields: Vec<&str> = errors.iter().map(|error| error.field.as_str()).collect();
        assert_eq!(
            fields,
            ["ai_tool_policy.providers.app:file", "ai_tool_policy.providers.builtin:files", "ai_tool_policy.providers.builtin:webb", "ai_tool_policy.providers.mcp:", "ai_tool_policy.providers.web"],
            "the app's classes are `app:`: the chat server has no `builtin:files`"
        );
    }

    /// Nothing named is on; a provider off takes its tools; a tool's own word
    /// beats the provider's in both directions.
    #[test]
    fn the_tools_word_beats_its_providers() {
        let files = AppToolClass::Files.key();
        assert!(ToolPolicy::default().allows(files, "read_file"));
        let off = policy(&[(files, false)], &[]);
        assert!(!off.allows(files, "read_file") && !off.allows(files, "write_file"));
        assert!(off.allows(AppToolClass::Photos.key(), "photo_search"), "another class is untouched");
        let one_kept = policy(&[(files, false)], &[("read_file", true)]);
        assert!(one_kept.allows(files, "read_file") && !one_kept.allows(files, "write_file"));
        let one_out = policy(&[(files, true)], &[("write_file", false)]);
        assert!(one_out.allows(files, "read_file") && !one_out.allows(files, "write_file"));
    }

    #[test]
    fn a_policy_reads_from_json() {
        let read: ToolPolicy = serde_json::from_str(r#"{"providers":{"builtin:web":false},"tools":{"read_file":false}}"#).unwrap();
        assert_eq!(read, policy(&[("builtin:web", false)], &[("read_file", false)]));
        assert_eq!(serde_json::to_string(&ToolPolicy::default()).unwrap(), r#"{"providers":{},"tools":{}}"#);
        assert_eq!(serde_json::from_str::<ToolPolicy>("{}").unwrap(), ToolPolicy::default(), "either map may be left out");
        assert!(serde_json::from_str::<ToolPolicy>(r#"{"provider":{}}"#).is_err(), "a misspelled field is not read as an empty policy");
        let trimmed = policy(&[(" builtin:web ", false), ("  ", false)], &[(" read_file", false)]).normalized();
        assert_eq!(trimmed, policy(&[("builtin:web", false)], &[("read_file", false)]));
    }

    /// A turn's `builtin` holds the chat server's providers the policy leaves on
    /// and the tools it keeps by name, and never a name of the app's own.
    #[test]
    fn a_turns_builtin_names_the_chat_servers_alone() {
        let offered = ["builtin:media", "builtin:web", "mcp:mail"];
        let names = vec!["web_search".to_string(), "http_request".to_string(), "mcp__mail__send".to_string()];
        let of = |policy: &ToolPolicy| policy.builtin(offered.iter().copied(), &names);
        assert_eq!(of(&ToolPolicy::default()), None, "nothing said: the token's own");
        assert_eq!(of(&policy(&[("app:files", false)], &[("read_file", true), ("write_file", false)])), None, "the app's own tools are not the chat server's");
        assert_eq!(of(&policy(&[("builtin:web", false)], &[])), Some(vec!["builtin:media".to_string(), "mcp:mail".to_string()]));
        assert_eq!(of(&policy(&[("builtin:web", false), ("mcp:mail", false)], &[("web_search", true), ("read_file", true)])), Some(vec!["builtin:media".to_string(), "web_search".to_string()]));
        assert_eq!(of(&policy(&[("builtin:media", false), ("builtin:web", false), ("mcp:mail", false)], &[])), Some(Vec::new()), "everything off is none, not the token's all");
        // A tool of the chat server's turned off by name is said to have no effect; one of the app's is not in it.
        let offs = policy(&[], &[("web_search", false), ("read_file", false), ("http_request", true)]);
        assert_eq!(offs.offs_without_effect(&names).collect::<Vec<_>>(), ["web_search"]);
        assert!(policy(&[("builtin:web", false)], &[]).cuts_a_chat_provider() && !policy(&[("app:files", false), ("builtin:web", true)], &[]).cuts_a_chat_provider());
        // A provider the token does not have is not put in by the policy.
        assert_eq!(of(&policy(&[("builtin:code", true), ("builtin:web", false)], &[])), Some(vec!["builtin:media".to_string(), "mcp:mail".to_string()]));
    }
}
