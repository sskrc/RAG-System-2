//! The settings, as one table (architecture-review-settings-2026-10-17.md).
//!
//! Each row is a setting: its key, its type, its default, the environment
//! variable that sets it, what kind of setting it is, and the check of its
//! value. The macro makes everything else from the rows: the values as they
//! apply ([`Settings`]), a set of some of them ([`SettingsLayer`]: what the
//! environment sets, the saved rows, a PATCH, the setup form), the table of
//! names ([`SETTINGS`]), reading the environment, the rows of the settings
//! database and the checks.
//!
//! A setting was five structs and six hand-written copies (the environment,
//! the database's load and save, the overlay of the defaults, the PATCH, the
//! setup's defaults): one forgotten copy lost the value on a restart or kept
//! it from the screen, and nothing said so. Now a setting the settings screen
//! changes is a row here, a row of the setup table in async-setup.sh, a field
//! of the form and its words.

use crate::ai_backends::AiAssignments;
use crate::audit::AuditLevel;
use crate::config::{BackendConfig, BackendType};
use crate::external_services::ExternalServices;
use crate::language::Language;
use crate::tool_policy::ToolPolicy;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::collections::HashMap;

/// What is wrong with a value, as a code the screens translate.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(any(test, feature = "test-support"), derive(ts_rs::TS))]
#[serde(tag = "code", rename_all = "snake_case")]
pub enum Invalid {
    /// A number below `min`.
    AtLeast { min: u64 },
    /// A number outside `min..=max`.
    Between { min: u64, max: u64 },
    /// Empty where a value is needed.
    Required,
    /// A path that does not start with `/`.
    NotAbsolute,
    /// Not what the setting holds (a JSON value of another shape).
    Malformed,
    /// A second backend at `/`.
    OneRootMount,
    /// An ACL entry that is neither a uid nor `*`.
    NotAUid,
    /// Read when the server starts; the setup sets it.
    SetAtSetup,
    /// A GPU group a YuE2-Turbo row shares with another service: Turbo
    /// keeps its weights on the device and cannot let them go for the other.
    GroupOfItsOwn,
    /// An id a row or another bundle already has.
    IdTaken,
    /// A bundle's member that is not an LLM row of the endpoint table with
    /// a model.
    NotAnLlmRow,
    /// An `http://` address of another machine, which the token and the users' data
    /// would cross in the clear, without `ai_router_allow_plaintext` (or
    /// `ai_chat_allow_plaintext` for the chat server's).
    PlaintextOffMachine,
    /// An address with a key in it: a user name or password, a query, or the
    /// token of its own row. A key goes in the token's row, which only the
    /// admin's own settings show; the address is shown more widely (its origin
    /// on the setup page, the whole of it in the setup's checks and the admin's
    /// screen).
    SecretInUrl,
    /// Not one of the chat server's app tokens (`aic_`, as long as it makes
    /// them): AI-Router's (`air_`, or the same as `ai_router_token`), the chat
    /// server's short one (`aics_`), or one cut short.
    NotAChatToken,
}

/// One value that is wrong: the setting, and inside it the place of the
/// value (`backends.1.path`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(any(test, feature = "test-support"), derive(ts_rs::TS))]
pub struct SettingError {
    pub field: String,
    #[serde(flatten)]
    pub invalid: Invalid,
}

impl SettingError {
    pub fn new(field: impl Into<String>, invalid: Invalid) -> Self {
        Self { field: field.into(), invalid }
    }
}

/// What kind of setting a row is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// The public shell configuration carries it: the page needs it before
    /// anyone signs in, and a share's visitor too.
    Public,
    /// The setup page, which answers before anyone signs in, shows only what
    /// [`SettingValue::redacted`] leaves of it (nothing of a key, the origin of
    /// a [`ServiceUrl`]), and what the setup form sends back of that keeps the
    /// one configured ([`SettingValue::or_configured`]: a blank key).
    Secret,
    /// Read when the server starts: the setup sets it, the settings screen
    /// does not.
    Boot,
    /// A value of the environment that does not read stops the start, where
    /// for the others it is a warning: a typo in the authentication switch
    /// must not be read as "no authentication" (PA-15).
    Strict,
}

/// A row of the table, for code that goes over all of them.
#[derive(Debug, Clone, Copy)]
pub struct Setting {
    pub key: &'static str,
    pub env: &'static str,
    pub kinds: &'static [Kind],
}

impl Setting {
    pub fn is(&self, kind: Kind) -> bool {
        self.kinds.contains(&kind)
    }

    pub fn named(key: &str) -> Option<&'static Setting> {
        SETTINGS.iter().find(|setting| setting.key == key)
    }
}

/// A type a setting can have.
pub trait SettingValue: Clone + PartialEq + Serialize + DeserializeOwned {
    /// The value an environment variable's text spells, or what it should
    /// spell.
    fn from_env_text(text: &str) -> Result<Self, &'static str>;

    /// The value a row of the settings database holds (JSON).
    fn from_stored(json: &str) -> Result<Self, String> {
        serde_json::from_str(json).map_err(|error| error.to_string())
    }

    /// The value as the rest of the backend reads it (trimmed, filled in),
    /// whichever source gave it.
    fn normalized(self) -> Self {
        self
    }

    /// What the public shell configuration shows of a public row.
    fn public_view(&self) -> Self {
        self.clone()
    }

    /// What the setup page shows of a secret row.
    fn redacted(&self) -> Self {
        self.clone()
    }

    /// A secret row the setup form sent back blank: the configured value.
    fn or_configured(self, _configured: &Self) -> Self {
        self
    }
}

impl SettingValue for bool {
    fn from_env_text(text: &str) -> Result<Self, &'static str> {
        crate::env::parse_bool(text).ok_or("true or false")
    }
}

macro_rules! whole_numbers {
    ($($ty:ty),*) => {$(
        impl SettingValue for $ty {
            fn from_env_text(text: &str) -> Result<Self, &'static str> {
                text.trim().parse().map_err(|_| "a whole number")
            }
        }
    )*};
}
whole_numbers!(u8, u16, u32, u64);

impl SettingValue for String {
    fn from_env_text(text: &str) -> Result<Self, &'static str> {
        Ok(text.trim().to_string())
    }

    fn redacted(&self) -> Self {
        String::new()
    }

    fn or_configured(self, configured: &Self) -> Self {
        if self.trim().is_empty() {
            configured.clone()
        } else {
            self
        }
    }
}

/// The address of a server the app asks with a token of its own row: an
/// `http(s)` URL, or nothing (the chat server's, ai-chat-settings-s1-2026-11-12.md).
/// Its check ([`service_url`]) takes no key in it, but a path may still be one
/// (a proxy's in front of the server), so the setup page, which answers before
/// anyone signs in, shows its origin only.
///
/// It holds what the URL parser makes of the text, without its last `/`, and
/// not the text: the parser drops a tab or a line break and reads `\` as `/`,
/// so the text and where a request goes could differ, and a host or a port
/// spelt otherwise (`Chat.example.com`, `:443`) would look like a hidden path.
/// Text that has a space, a control character or `\` in it, or that is not an
/// `http(s)` URL with a host, is held as it was given, and its check refuses it.
/// Written as the text alone.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[cfg_attr(any(test, feature = "test-support"), derive(ts_rs::TS))]
pub struct ServiceUrl(String);

impl ServiceUrl {
    /// The address `text` names, as the settings hold it.
    pub fn new(text: &str) -> Self {
        let text = text.trim();
        let parsed = (!text.chars().any(|ch| ch.is_whitespace() || ch.is_control() || ch == '\\'))
            .then(|| url::Url::parse(text).ok())
            .flatten()
            .filter(|url| matches!(url.scheme(), "http" | "https") && url.host().is_some());
        match parsed {
            Some(url) => Self(url.as_str().trim_end_matches('/').to_string()),
            None => Self(text.to_string()),
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// `scheme://host[:port]`: what may be shown of it. Empty when it is not an
    /// `http(s)` URL with a host.
    pub fn origin(&self) -> String {
        match url::Url::parse(self.0.trim()) {
            Ok(url) if matches!(url.scheme(), "http" | "https") && url.host().is_some() => url.origin().ascii_serialization(),
            _ => String::new(),
        }
    }

    /// Whether `token` is in it: in the text, in what the URL parser makes of
    /// it, or in that with its `%XX` read, letters of either case alike.
    fn holds(&self, token: &str) -> bool {
        if self.0.contains(token) {
            return true;
        }
        let Ok(url) = url::Url::parse(self.0.trim()) else { return false };
        let token = token.to_ascii_lowercase();
        url.as_str().to_ascii_lowercase().contains(&token) || percent_decoded(url.as_str()).to_ascii_lowercase().contains(&token)
    }
}

/// `text` with each `%XX` read as its byte (not `+`: a path keeps it).
fn percent_decoded(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        let hex = |byte: u8| (byte as char).to_digit(16);
        match (bytes[at], bytes.get(at + 1).copied().and_then(hex), bytes.get(at + 2).copied().and_then(hex)) {
            (b'%', Some(high), Some(low)) => {
                out.push((high * 16 + low) as u8);
                at += 3;
            }
            (byte, _, _) => {
                out.push(byte);
                at += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// From the setup form, a PATCH and the saved rows alike: as [`ServiceUrl::new`].
impl<'de> Deserialize<'de> for ServiceUrl {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        String::deserialize(deserializer).map(|text| Self::new(&text))
    }
}

impl SettingValue for ServiceUrl {
    fn from_env_text(text: &str) -> Result<Self, &'static str> {
        Ok(Self::new(text))
    }

    fn normalized(self) -> Self {
        Self::new(&self.0)
    }

    fn redacted(&self) -> Self {
        Self(self.origin())
    }

    /// The origin the setup page showed, sent back as it was: the address
    /// configured, path and all. Anything else, empty included, is the form's.
    fn or_configured(self, configured: &Self) -> Self {
        if !self.0.is_empty() && self.0 == configured.origin() {
            configured.clone()
        } else {
            self
        }
    }
}

impl SettingValue for Language {
    fn from_env_text(text: &str) -> Result<Self, &'static str> {
        Language::from_tag(text).ok_or("ja or en")
    }
}

impl SettingValue for AuditLevel {
    fn from_env_text(text: &str) -> Result<Self, &'static str> {
        match text.trim().to_ascii_lowercase().as_str() {
            "off" => Ok(AuditLevel::Off),
            "write" => Ok(AuditLevel::Write),
            "all" => Ok(AuditLevel::All),
            _ => Err("off, write or all"),
        }
    }
}

/// A list of names: the AI services an admin left out of the endpoint table.
impl SettingValue for Vec<String> {
    fn from_env_text(text: &str) -> Result<Self, &'static str> {
        Ok(text.split(|ch: char| ch.is_whitespace() || ch == ',').map(str::to_string).collect::<Vec<_>>().normalized())
    }

    /// Trimmed, lower-case, no blank, no repeat.
    fn normalized(self) -> Self {
        let mut names: Vec<String> = Vec::new();
        for name in self.into_iter().map(|name| name.trim().to_lowercase()).filter(|name| !name.is_empty()) {
            if !names.contains(&name) {
                names.push(name);
            }
        }
        names
    }
}

impl SettingValue for Vec<BackendConfig> {
    fn from_env_text(text: &str) -> Result<Self, &'static str> {
        serde_json::from_str(text).map_err(|_| "a JSON array of backends")
    }

    /// The Google Drive client secret and refresh token are taken out.
    fn redacted(&self) -> Self {
        self.iter()
            .cloned()
            .map(|mut backend| {
                backend.google_client_secret = None;
                backend.google_refresh_token = None;
                backend
            })
            .collect()
    }

    /// A backend of the same name keeps its Google Drive secrets.
    fn or_configured(self, configured: &Self) -> Self {
        let blank = |value: &Option<String>| value.as_deref().is_none_or(|value| value.trim().is_empty());
        self.into_iter()
            .map(|mut backend| {
                if let Some(previous) = configured.iter().find(|previous| previous.name == backend.name) {
                    if blank(&backend.google_client_secret) {
                        backend.google_client_secret = previous.google_client_secret.clone();
                    }
                    if blank(&backend.google_refresh_token) {
                        backend.google_refresh_token = previous.google_refresh_token.clone();
                    }
                }
                backend
            })
            .collect()
    }
}

impl SettingValue for ToolPolicy {
    fn from_env_text(text: &str) -> Result<Self, &'static str> {
        serde_json::from_str(text).map_err(|_| "a JSON object ({\"providers\": {name: bool}, \"tools\": {name: bool}})")
    }

    fn normalized(self) -> Self {
        ToolPolicy::normalized(self)
    }
}

impl SettingValue for AiAssignments {
    fn from_env_text(text: &str) -> Result<Self, &'static str> {
        serde_json::from_str(text).map_err(|_| "a JSON object of row ids by use (chat, caption, ...)")
    }

    fn normalized(self) -> Self {
        AiAssignments::normalized(self)
    }
}

impl SettingValue for ExternalServices {
    fn from_env_text(text: &str) -> Result<Self, &'static str> {
        serde_json::from_str(text).map_err(|_| "a JSON object of the external services")
    }

    fn normalized(self) -> Self {
        self.trimmed()
    }

    /// The geocoder's URL is the backend's alone (SR-85).
    fn public_view(&self) -> Self {
        self.for_the_browser()
    }
}

/// The check of a row that takes any value of its type.
fn any<T>(_: &T) -> Result<(), Invalid> {
    Ok(())
}

fn at_least(value: u64, min: u64) -> Result<(), Invalid> {
    if value >= min {
        Ok(())
    } else {
        Err(Invalid::AtLeast { min })
    }
}

fn between(value: u64, min: u64, max: u64) -> Result<(), Invalid> {
    if (min..=max).contains(&value) {
        Ok(())
    } else {
        Err(Invalid::Between { min, max })
    }
}

fn required(value: &str) -> Result<(), Invalid> {
    if value.trim().is_empty() {
        Err(Invalid::Required)
    } else {
        Ok(())
    }
}

/// Empty, or an `http://` or `https://` address.
fn http_url_or_empty(value: &str) -> Result<(), Invalid> {
    let value = value.trim();
    let scheme_is = |scheme: &str| value.len() > scheme.len() && value[..scheme.len()].eq_ignore_ascii_case(scheme);
    if value.is_empty() || scheme_is("http://") || scheme_is("https://") {
        Ok(())
    } else {
        Err(Invalid::Malformed)
    }
}

/// Empty, or an `http(s)` URL with a host and no key in it: no user name or
/// password and no query ([`Invalid::SecretInUrl`]: the key goes in the token's
/// row), and no fragment, space, control character or `\` (not an address a
/// request goes to as it is written: [`ServiceUrl`]).
fn service_url(value: &ServiceUrl) -> Result<(), Invalid> {
    let text = value.as_str();
    if text.is_empty() {
        return Ok(());
    }
    if text.chars().any(|ch| ch.is_whitespace() || ch.is_control() || ch == '\\') {
        return Err(Invalid::Malformed);
    }
    let Ok(url) = url::Url::parse(text) else { return Err(Invalid::Malformed) };
    if !matches!(url.scheme(), "http" | "https") || url.host().is_none() || url.fragment().is_some() {
        return Err(Invalid::Malformed);
    }
    if !url.username().is_empty() || url.password().is_some() || url.query().is_some() {
        return Err(Invalid::SecretInUrl);
    }
    Ok(())
}

/// Empty, or one of the chat server's app tokens: printable ASCII with no
/// space and no longer than the chat server reads ([`Invalid::Malformed`]: what
/// an `Authorization: Bearer` header carries), starting `aic_` and no shorter
/// than the ones it makes ([`Invalid::NotAChatToken`]: AI-Router's `air_`, the
/// chat server's short `aics_`, a token cut short). The shape is
/// `AI_CHAT_TOKEN_*` of setup/constants.json, which the setup checks with too.
fn chat_token(value: &str) -> Result<(), Invalid> {
    let shape = crate::setup_constants::get();
    if value.is_empty() {
        Ok(())
    } else if value.len() > shape.ai_chat_token_max_chars || !value.bytes().all(|byte| byte.is_ascii_graphic()) {
        Err(Invalid::Malformed)
    } else if !value.starts_with(shape.ai_chat_token_prefix.as_str()) || value.len() < shape.ai_chat_token_min_chars {
        Err(Invalid::NotAChatToken)
    } else {
        Ok(())
    }
}

/// Whether `value` is an `http://` address whose host is not this machine (the loopback or
/// `localhost`): what the token and the users' data would cross in the clear.
fn is_plaintext_off_machine(value: &str) -> bool {
    let value = value.trim();
    let Ok(url) = url::Url::parse(value) else { return false };
    if url.scheme() != "http" {
        return false;
    }
    match url.host() {
        Some(url::Host::Ipv4(ip)) => !ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => !ip.is_loopback(),
        Some(url::Host::Domain(name)) => !name.eq_ignore_ascii_case("localhost"),
        None => false,
    }
}

fn absolute(value: &str) -> Result<(), Invalid> {
    required(value)?;
    if value.starts_with('/') {
        Ok(())
    } else {
        Err(Invalid::NotAbsolute)
    }
}

/// `value` when its row's check takes it; otherwise a warning that names
/// where it came from, and nothing.
fn checked<T>(key: &str, from: &str, value: T, check: fn(&T) -> Result<(), Invalid>) -> Option<T> {
    match check(&value) {
        Ok(()) => Some(value),
        Err(invalid) => {
            tracing::warn!(setting = key, from, ?invalid, "a setting's value is not one it takes; read as unset");
            None
        }
    }
}

macro_rules! settings {
    ($(
        $(#[doc = $doc:literal])*
        $key:ident: $ty:ty = $default:expr, env($env:literal), [$($kind:ident),*] $(, check($check:expr))?;
    )*) => {
        /// The settings as they apply: a value for each.
        #[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
        #[cfg_attr(any(test, feature = "test-support"), derive(ts_rs::TS))]
        pub struct Settings {
            $( $(#[doc = $doc])* pub $key: $ty, )*
        }

        impl Default for Settings {
            fn default() -> Self {
                Self { $( $key: $default, )* }
            }
        }

        /// Some of the settings: what one source sets.
        #[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
        #[serde(deny_unknown_fields)]
        pub struct SettingsLayer {
            $(
                #[serde(default, skip_serializing_if = "Option::is_none")]
                pub $key: Option<$ty>,
            )*
        }

        /// Every row: its key, its variable and its kinds.
        pub const SETTINGS: &[Setting] = &[
            $( Setting { key: stringify!($key), env: $env, kinds: &[$(Kind::$kind),*] }, )*
        ];

        impl SettingsLayer {
            /// These, with `top`'s values where it has them.
            pub fn overlay(mut self, top: SettingsLayer) -> Self {
                $( if top.$key.is_some() { self.$key = top.$key; } )*
                self
            }

            /// The values: these, and the defaults for the rest.
            pub fn resolve(&self) -> Settings {
                let defaults = Settings::default();
                Settings { $( $key: self.$key.clone().unwrap_or(defaults.$key), )* }
            }

            /// The keys this sets.
            pub fn keys(&self) -> Vec<&'static str> {
                let mut keys = Vec::new();
                $( if self.$key.is_some() { keys.push(stringify!($key)); } )*
                keys
            }

            pub fn is_empty(&self) -> bool {
                self.keys().is_empty()
            }

            /// The keys `top` sets to something other than these hold
            /// (names only: values can be secrets).
            pub fn replaced_by(&self, top: &SettingsLayer) -> Vec<&'static str> {
                let mut keys = Vec::new();
                $(
                    if let (Some(mine), Some(theirs)) = (&self.$key, &top.$key) {
                        if mine != theirs { keys.push(stringify!($key)); }
                    }
                )*
                keys
            }

            /// Each value as the rest of the backend reads it (a PATCH, a
            /// setup form: the environment and the saved rows are read so).
            pub fn normalized(mut self) -> Self {
                $( self.$key = self.$key.map(SettingValue::normalized); )*
                self
            }

            /// The secret rows left blank take `configured`'s values.
            pub fn or_configured(mut self, configured: &Settings) -> Self {
                $(
                    if Setting::named(stringify!($key)).is_some_and(|setting| setting.is(Kind::Secret)) {
                        self.$key = self.$key.map(|value| SettingValue::or_configured(value, &configured.$key));
                    }
                )*
                self
            }

            /// What `read` (one variable's text) sets. A value that does
            /// not read as its type, or that its check refuses, is left
            /// unset with a warning; on a [`Kind::Strict`] row it is the
            /// error.
            fn read_env(read: &dyn Fn(&str) -> Option<String>) -> Result<Self, String> {
                let mut layer = Self::default();
                $(
                    if let Some(text) = read($env).filter(|text| !text.trim().is_empty()) {
                        match <$ty as SettingValue>::from_env_text(&text) {
                            Ok(value) => {
                                let check: fn(&$ty) -> Result<(), Invalid> = settings!(@check $($check)?);
                                layer.$key = checked(stringify!($key), $env, value.normalized(), check);
                            }
                            Err(expected) => {
                                if Setting::named(stringify!($key)).is_some_and(|setting| setting.is(Kind::Strict)) {
                                    return Err(format!("{}={text:?} is not {expected}", $env));
                                }
                                crate::env::warn_unreadable($env, &text, expected);
                            }
                        }
                    }
                )*
                Ok(layer)
            }

            /// The rows of the settings database: each key with its value
            /// as JSON, or `None` where this does not set it.
            pub fn to_rows(&self) -> Vec<(&'static str, Option<String>)> {
                vec![
                    $(
                        (
                            stringify!($key),
                            self.$key.as_ref().and_then(|value| serde_json::to_string(value).ok()),
                        ),
                    )*
                ]
            }

            /// The layer the rows of the settings database hold. A row that
            /// is not a value of its setting is left out with a warning.
            pub fn from_rows(rows: &HashMap<String, String>) -> Self {
                let mut layer = Self::default();
                $(
                    if let Some(json) = rows.get(stringify!($key)) {
                        match <$ty as SettingValue>::from_stored(json) {
                            Ok(value) => {
                                let check: fn(&$ty) -> Result<(), Invalid> = settings!(@check $($check)?);
                                layer.$key = checked(stringify!($key), "the settings database", value.normalized(), check);
                            }
                            Err(error) => tracing::warn!(setting = stringify!($key), %error, "a saved setting does not read; left out"),
                        }
                    }
                )*
                layer
            }
        }

        impl Settings {
            /// The keys whose values differ from `other`'s.
            pub fn changed_from(&self, other: &Settings) -> Vec<&'static str> {
                let mut keys = Vec::new();
                $( if self.$key != other.$key { keys.push(stringify!($key)); } )*
                keys
            }

            /// These, with the public rows as the public shell
            /// configuration shows them.
            fn public_values(&self) -> Settings {
                let mut shown = self.clone();
                $(
                    if Setting::named(stringify!($key)).is_some_and(|setting| setting.is(Kind::Public)) {
                        shown.$key = SettingValue::public_view(&self.$key);
                    }
                )*
                shown
            }

            /// These, with the secret rows as the setup page shows them.
            pub fn redacted(&self) -> Settings {
                let mut shown = self.clone();
                $(
                    if Setting::named(stringify!($key)).is_some_and(|setting| setting.is(Kind::Secret)) {
                        shown.$key = SettingValue::redacted(&self.$key);
                    }
                )*
                shown
            }

            /// The secret rows that hold something [`Self::redacted`] takes
            /// out, for the setup page to say "configured".
            pub fn configured_secrets(&self) -> Vec<&'static str> {
                let shown = self.redacted();
                let mut keys = Vec::new();
                $( if shown.$key != self.$key { keys.push(stringify!($key)); } )*
                keys
            }

            /// Each row's own check.
            fn check_rows(&self, errors: &mut Vec<SettingError>) {
                $(
                    let check: fn(&$ty) -> Result<(), Invalid> = settings!(@check $($check)?);
                    if let Err(invalid) = check(&self.$key) {
                        errors.push(SettingError::new(stringify!($key), invalid));
                    }
                )*
            }
        }
    };
    (@check $check:expr) => { $check };
    (@check) => { any };
}

settings! {
    /// Where the files are mounted.
    mount_point: String = "/mnt/rag".to_string(), env("FS_MOUNT_POINT"), [Boot], check(|value| absolute(value));
    /// The port of the API (inside the container).
    api_port: u16 = 3000, env("FS_API_PORT"), [Boot], check(|value| at_least(u64::from(*value), 1));
    /// Sign-in with OIDC. Off is the development mode: every request is the
    /// operator (`FS_NO_AUTH_UID`).
    auth_enabled: bool = false, env("FS_AUTH_ENABLED"), [Strict];
    allow_sharing: bool = true, env("FS_ALLOW_SHARING"), [Public];
    allow_publishing: bool = true, env("FS_ALLOW_PUBLISHING"), [Public];
    photo_explorer_enabled: bool = true, env("FS_PHOTO_EXPLORER_ENABLED"), [Public];
    photo_face_detection_enabled: bool = true, env("PHOTO_FACE_DETECTION_ENABLED"), [];
    photo_derivative_generation_enabled: bool = true, env("PHOTO_DERIVATIVE_GENERATION_ENABLED"), [Public];
    photo_heic_high_quality_enabled: bool = true, env("PHOTO_HEIC_HIGH_QUALITY_ENABLED"), [Public];
    photo_similarity_detection_enabled: bool = true, env("PHOTO_SIMILARITY_DETECTION_ENABLED"), [];
    photo_semantic_search_enabled: bool = true, env("PHOTO_SEMANTIC_SEARCH_ENABLED"), [];
    photo_video_analysis_enabled: bool = true, env("PHOTO_VIDEO_ANALYSIS_ENABLED"), [];
    media_conversion_enabled: bool = true, env("FS_MEDIA_CONVERSION_ENABLED"), [Public];
    image_upscale_enabled: bool = true, env("FS_IMAGE_UPSCALE_ENABLED"), [Public];
    /// The separation into stems (UVR's models), and so the dub, which
    /// takes its instrumental from it. Off, neither is offered while a
    /// separation row answers (`user_jobs::separation_offered`).
    audio_separation_enabled: bool = true, env("FS_AUDIO_SEPARATION_ENABLED"), [];
    /// Whether users may switch the chat composer to "full access"
    /// (chat-agent-upgrade-2026-09-20.md).
    ai_chat_full_access_enabled: bool = true, env("FS_AI_CHAT_FULL_ACCESS_ENABLED"), [Public];
    /// Each user's own instructions to the chat, put into every turn's
    /// system prompt below the rules (chat-features-2026-10-22.md D).
    ai_chat_custom_instructions_enabled: bool = true, env("FS_AI_CHAT_CUSTOM_INSTRUCTIONS_ENABLED"), [];
    /// The chat's own tools that the turn engine in this process runs
    /// (ai-chat-move-back-2026-11-20.md C2). `run_code`: the model's Python in
    /// a container, when the sandbox broker on this machine says it can start
    /// a run. Off until the operator turns it on.
    ai_chat_code_sandbox: bool = false, env("AI_CHAT_CODE_SANDBOX"), [];
    /// `http_request`: the model's own requests to public sites. Off until
    /// the operator turns it on.
    ai_chat_http_request: bool = false, env("AI_CHAT_HTTP_REQUEST"), [];
    /// The hosts a read of `http_request` may reach unasked after something
    /// was read (names, and `*.name` of two labels or more), separated by a
    /// comma or a space.
    ai_chat_http_allow_hosts: String = String::new(), env("AI_CHAT_HTTP_ALLOW_HOSTS"), [];
    /// A Chrome DevTools endpoint (`http://127.0.0.1:9222` or `ws://...`) for
    /// the `browser_*` tools that run on this machine; empty is none.
    ai_chat_browser_cdp_url: String = String::new(), env("AI_CHAT_BROWSER_CDP_URL"), [];
    /// How long a turn waits for the app's own tool (the files') to answer.
    ai_chat_host_call_seconds: u64 = 600, env("AI_CHAT_HOST_CALL_SECONDS"), [], check(|value| at_least(*value, 1));
    /// How many read tools one reply of the model runs at once (1 to 16), and
    /// how many sub-agents one `task` call runs at once (1 to 8).
    ai_chat_parallel_reads: u64 = 4, env("AI_CHAT_PARALLEL_READS"), [], check(|value| at_least(*value, 1));
    ai_chat_parallel_subagents: u64 = 4, env("AI_CHAT_PARALLEL_SUBAGENTS"), [], check(|value| at_least(*value, 1));
    /// yt-dlp for the model (`yt_dlp_info`, `yt_dlp_search`, `yt_dlp_download`):
    /// a call sends a request to a site the model picked. Off until the
    /// operator turns it on. `ai_chat_yt_dlp_program`: the program (absolute);
    /// empty is `yt-dlp`, then `python3 -m yt_dlp`.
    ai_chat_yt_dlp: bool = false, env("AI_CHAT_YT_DLP"), [];
    ai_chat_yt_dlp_program: String = String::new(), env("AI_CHAT_YT_DLP_PROGRAM"), [];
    /// How many runs of the media programs (ffmpeg, yt-dlp) the chat's tools
    /// make at once on this machine, and for one user.
    ai_chat_media_runs: u64 = 2, env("AI_CHAT_MEDIA_RUNS"), [], check(|value| at_least(*value, 1));
    ai_chat_media_runs_per_user: u64 = 1, env("AI_CHAT_MEDIA_RUNS_PER_USER"), [], check(|value| at_least(*value, 1));
    /// The machine's own SearXNG for `web_search`; empty goes through
    /// AI-Router's search. `ai_chat_web_search` false: no `web_search` at all.
    ai_chat_searxng_url: String = String::new(), env("AI_CHAT_SEARXNG_URL"), [], check(|value| http_url_or_empty(value));
    ai_chat_web_search: bool = true, env("AI_CHAT_WEB_SEARCH"), [];
    ai_chat_searxng_user_agent: String = "rag-system-search/1".to_string(), env("AI_CHAT_SEARXNG_USER_AGENT"), [], check(|value| required(value));
    ai_chat_searxng_timeout_seconds: u64 = 20, env("AI_CHAT_SEARXNG_TIMEOUT_SECONDS"), [], check(|value| at_least(*value, 1));
    /// The external MCP servers as the JSON of an MCP client's `mcpServers`
    /// (`{"docs": {"command": "...", "args": ["--stdio"]}}`). A definition may
    /// carry a key in its `env`, so the row is a secret. The screen for it is
    /// the admin's (C4); here it is read.
    ai_chat_mcp_servers: String = String::new(), env("AI_CHAT_MCP_SERVERS"), [Secret];
    /// Which of those servers the chat may use; empty is all of them.
    ai_chat_mcp_enabled: Vec<String> = Vec::new(), env("AI_CHAT_MCP_ENABLED"), [];
    ai_chat_mcp_idle_seconds: u64 = 300, env("AI_CHAT_MCP_IDLE_SECONDS"), [], check(|value| at_least(*value, 1));
    ai_chat_mcp_timeout_seconds: u64 = 20, env("AI_CHAT_MCP_TIMEOUT_SECONDS"), [], check(|value| at_least(*value, 1));
    ai_chat_mcp_cache_seconds: u64 = 60, env("AI_CHAT_MCP_CACHE_SECONDS"), [];
    /// The directories (absolute) the MCP servers are told of as their roots.
    ai_chat_mcp_roots: Vec<String> = Vec::new(), env("AI_CHAT_MCP_ROOTS"), [];
    /// The most steps of a turn (0 is no limit) and of a sub-agent.
    ai_chat_agent_max_steps: u64 = 40, env("AI_CHAT_AGENT_MAX_STEPS"), [];
    ai_chat_subagent_max_steps: u64 = 12, env("AI_CHAT_SUBAGENT_MAX_STEPS"), [], check(|value| at_least(*value, 1));
    /// `run_code`'s sandbox: the broker's socket (absolute) and what a run asks
    /// of it (within the broker's own maximum).
    ai_chat_sandbox_broker: String = "/run/ai-chat-sandbox-broker.sock".to_string(), env("AI_CHAT_SANDBOX_BROKER"), [], check(|value| required(value));
    ai_chat_sandbox_timeout_seconds: u64 = 30, env("AI_CHAT_SANDBOX_TIMEOUT_SECONDS"), [], check(|value| at_least(*value, 1));
    ai_chat_sandbox_memory_mb: u64 = 1024, env("AI_CHAT_SANDBOX_MEMORY_MB"), [], check(|value| at_least(*value, 1));
    ai_chat_sandbox_concurrent: u64 = 2, env("AI_CHAT_SANDBOX_CONCURRENT"), [], check(|value| at_least(*value, 1));
    ai_chat_sandbox_concurrent_per_user: u64 = 1, env("AI_CHAT_SANDBOX_CONCURRENT_PER_USER"), [], check(|value| at_least(*value, 1));
    /// The files the turn engine keeps for a conversation's tools: the whole
    /// store (MiB), one file (MiB) and how long a file is kept (seconds).
    ai_chat_engine_files_total_mb: u64 = 10 * 1024, env("AI_CHAT_ENGINE_FILES_TOTAL_MB"), [], check(|value| at_least(*value, 1));
    ai_chat_engine_file_max_mb: u64 = 512, env("AI_CHAT_ENGINE_FILE_MAX_MB"), [], check(|value| at_least(*value, 1));
    ai_chat_engine_files_ttl_seconds: u64 = 24 * 60 * 60, env("AI_CHAT_ENGINE_FILES_TTL_SECONDS"), [], check(|value| at_least(*value, 60));
    ai_processing_enabled: bool = true, env("FS_AI_PROCESSING_ENABLED"), [Public];
    image_ai_processing_enabled: bool = true, env("FS_IMAGE_AI_PROCESSING_ENABLED"), [];
    yomitoku_ocr_enabled: bool = true, env("FS_YOMITOKU_OCR_ENABLED"), [];
    whisper_transcription_enabled: bool = true, env("FS_WHISPER_TRANSCRIPTION_ENABLED"), [];
    /// Which operations of the mount are written to the audit log.
    audit_level: AuditLevel = AuditLevel::default(), env("FS_AUDIT_LEVEL"), [];
    /// Where YomiToku runs: `auto`, `cpu` or `cuda:<n>`.
    ai_ocr_device: String = "auto".to_string(), env("AI_OCR_DEVICE"), [], check(|value| required(value));
    ai_index_max_image_pixels: u64 = 1_572_864, env("AI_INDEX_MAX_IMAGE_PIXELS"), [], check(|value| at_least(*value, 1));
    ai_index_video_frame_interval_seconds: u64 = 60, env("AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS"), [], check(|value| at_least(*value, 1));
    ai_index_batch_size: u64 = 128, env("AI_INDEX_BATCH_SIZE"), [], check(|value| at_least(*value, 1));
    /// The longest recording (minutes) that is split into stems: a longer one
    /// is refused when the job is asked for (chat-features-2026-10-22.md U).
    separation_max_minutes: u64 = 30, env("SEPARATION_MAX_MINUTES"), [], check(|value| at_least(*value, 1));
    /// What one user's files of the chat may come to in all: what they
    /// attached or a tool made for a conversation, and the recordings waiting
    /// to be sent (security-leftovers-fixes-2026-10-30.md 46b). 0 turns the
    /// limit off.
    ai_chat_files_max_bytes_per_user: u64 = 20 * 1024 * 1024 * 1024, env("AI_CHAT_FILES_MAX_BYTES_PER_USER"), [];
    /// How many chat turns run at once, in all (ai-router-2026-11-01.md A3):
    /// a turn started past it is refused with `chat_busy`. A turn is the
    /// whole of an answer, including a conversation's own turns and a
    /// request that names no conversation. 0 turns the limit off.
    ai_chat_max_turns: u64 = 16, env("AI_CHAT_MAX_TURNS"), [];
    /// How many chat turns one user runs at once (refused with `chat_busy`
    /// past it). 0 turns the limit off.
    ai_chat_max_turns_per_user: u64 = 3, env("AI_CHAT_MAX_TURNS_PER_USER"), [];
    /// The ports a page of the in-browser browser may reach through the WISP
    /// door (`GET /api/fs/ai/browser/wisp/`, browser-b1a-2026-11-20.md): the
    /// door only carries TCP to a public address, and only to these ports.
    /// Names are separated by a space or a comma.
    browser_wisp_ports: Vec<String> = vec!["80".to_string(), "443".to_string()], env("FS_BROWSER_WISP_PORTS"), [];
    /// How many streams one user holds open through the WISP door at once.
    browser_wisp_streams_per_user: u64 = 32, env("FS_BROWSER_WISP_STREAMS_PER_USER"), [], check(|value| at_least(*value, 1));
    /// What one user's jobs may hold for download at once: the outputs of the
    /// ones that finished and the room the running ones were admitted for.
    /// They go when downloaded or after a day. 0 turns the limit off.
    user_job_downloads_max_bytes_per_user: u64 = 10 * 1024 * 1024 * 1024, env("USER_JOB_DOWNLOADS_MAX_BYTES_PER_USER"), [];
    /// Where AI-Router is, the server the AI features are asked of
    /// (ai-router-2026-11-01.md C1): empty is none. What the app offers of the
    /// AI follows the router's answer to what its token may use
    /// (`GET /v1/capabilities`): with none set, or none that answers, the
    /// files go on and the AI features are not offered.
    ai_router_url: String = String::new(), env("AI_ROUTER_URL"), [], check(|value| http_url_or_empty(value));
    /// The token the app asks AI-Router with (`air_...`). What the token may
    /// use is the router's to say, and to change.
    ai_router_token: String = String::new(), env("AI_ROUTER_TOKEN"), [Secret];
    /// The token the index workers ask AI-Router with (`air_...`): one of its own, that may use only what the
    /// indexing calls (the models, the embeddings, the captions, the OCR, the faces, the CLIP and Whisper) and none
    /// of the router's tools. A worker is a process of the least-trusted uid that reads the files; the token of
    /// the chat is more than it needs (ai-router-security-review-2026-11-01.md RS-12). Empty: the workers ask
    /// no router, and the index waits; they never fall back to `ai_router_token`, which may use the chat's
    /// tools and the MCP servers (ai-router-finishing-2026-11-01.md).
    ai_router_worker_token: String = String::new(), env("AI_ROUTER_WORKER_TOKEN"), [Secret];
    /// Whether `ai_router_url` may be an `http://` address of another machine. Not by
    /// default: the token (`air_...`) and what the users send the AI would cross the
    /// network unencrypted. For a closed network the operator trusts; a loopback
    /// address needs no such word (ai-router-security-review-2026-11-01.md RS-10).
    ai_router_allow_plaintext: bool = false, env("AI_ROUTER_ALLOW_PLAINTEXT"), [];
    /// Where the chat server (ai-chat) is, which runs the chat's turns apart from
    /// AI-Router: empty is none. The pair of `ai_router_url` (ai-chat-settings-s1-2026-11-12.md).
    /// An address with no key in it; the setup page shows its origin only
    /// ([`ServiceUrl`]). Without it and `ai_chat_token` there is no chat
    /// (`services::chat_server`, ai-chat-turns-s3-2026-11-13.md).
    ai_chat_url: ServiceUrl = ServiceUrl::default(), env("AI_CHAT_URL"), [Secret], check(|value| service_url(value));
    /// The token the app asks the chat server with (`aic_...`), made on the chat
    /// server's side: what it may use is the chat server's to say. Never in
    /// `ai_chat_url`, and not the index workers' (`for_index_worker`).
    ai_chat_token: String = String::new(), env("AI_CHAT_TOKEN"), [Secret], check(|value| chat_token(value));
    /// Whether `ai_chat_url` may be an `http://` address of another machine: as
    /// `ai_router_allow_plaintext`, for the chat server's token and what the
    /// users send the chat.
    ai_chat_allow_plaintext: bool = false, env("AI_CHAT_ALLOW_PLAINTEXT"), [];
    /// Which LLM rows of `ai_endpoints` each use may run on, by row id: the
    /// chat's default, the captions, the subtitles' translation. Unset uses
    /// take their default row (`ai_backends::AiAssignments`).
    ai_assignments: AiAssignments = AiAssignments::default(), env("AI_ASSIGNMENTS"), [];
    /// Which tools the chat may offer, by provider (the app's own classes
    /// `app:files` and `app:photos`, the chat server's `builtin:web` and
    /// `mcp:<server>`) and by tool; the tool's own switch beats its
    /// provider's (`tool_policy`). Not named = on. It only takes tools out:
    /// the switches of the tools and the chat server's token still decide
    /// first. The settings screen does not show it.
    ai_tool_policy: ToolPolicy = ToolPolicy::default(), env("AI_TOOL_POLICY"), [];
    /// The third-party hosts the web UI may contact, and the backend's
    /// reverse geocoder.
    external_services: ExternalServices = ExternalServices::default(), env("FS_EXTERNAL_SERVICES"), [Public];
    photo_preview_max_edge: u32 = 1280, env("PHOTO_PREVIEW_MAX_EDGE"), [];
    photo_preview_webp_quality: u8 = 80, env("PHOTO_PREVIEW_WEBP_QUALITY"), [], check(|value| between(u64::from(*value), 1, 100));
    /// The video preview's CRF, on libvpx-vp9's scale: larger is smaller and
    /// blurrier.
    photo_preview_video_crf: u8 = 63, env("PHOTO_PREVIEW_VIDEO_CRF"), [], check(|value| between(u64::from(*value), 0, 63));
    default_language: Language = Language::Ja, env("FS_DEFAULT_LANGUAGE"), [Public];
    instance_name: String = "RAG-System".to_string(), env("FS_INSTANCE_NAME"), [Public], check(|value| required(value));
    /// Empty = not configured (the OIDC rows).
    oidc_issuer_url: String = String::new(), env("FS_OIDC_ISSUER_URL"), [];
    oidc_client_id: String = String::new(), env("FS_OIDC_CLIENT_ID"), [];
    oidc_client_secret: String = String::new(), env("FS_OIDC_CLIENT_SECRET"), [Secret];
    oidc_redirect_url: String = String::new(), env("FS_OIDC_REDIRECT_URL"), [];
    /// The native store with its pools, and the mounts of host folders and
    /// Google Drive folders.
    backends: Vec<BackendConfig> = default_backends(), env("FS_BACKENDS"), [Secret];
}

/// The native store in the data directory, when no backend is set.
fn default_backends() -> Vec<BackendConfig> {
    vec![BackendConfig::native(&format!("{}/files", crate::data_dir::root().display()))]
}

impl Settings {
    /// What is wrong with these: each row's check, then what the rows say
    /// together (the backends, the sign-in).
    pub fn validate(&self) -> Vec<SettingError> {
        let mut errors = Vec::new();
        self.check_rows(&mut errors);
        check_backends(&self.backends, &mut errors);
        crate::tool_policy::check_tool_policy(&self.ai_tool_policy, "ai_tool_policy", &mut errors);
        self.external_services.check("external_services", &mut errors);
        if is_plaintext_off_machine(&self.ai_router_url) && !self.ai_router_allow_plaintext {
            errors.push(SettingError::new("ai_router_url", Invalid::PlaintextOffMachine));
        }
        // The chat server's address: as AI-Router's, and its token not in it
        // (ai-chat-settings-s1-2026-11-12.md).
        if is_plaintext_off_machine(self.ai_chat_url.as_str()) && !self.ai_chat_allow_plaintext {
            errors.push(SettingError::new("ai_chat_url", Invalid::PlaintextOffMachine));
        }
        // A token of the chat server's shape only: a short one (`h`) would be
        // found in any address.
        let token = self.ai_chat_token.as_str();
        let token_in_url = SettingError::new("ai_chat_url", Invalid::SecretInUrl);
        if !token.is_empty() && chat_token(token).is_ok() && self.ai_chat_url.holds(token) && !errors.contains(&token_in_url) {
            errors.push(token_in_url);
        }
        // AI-Router's token where the chat server's goes would be sent to the chat server.
        let routers = [self.ai_router_token.trim(), self.ai_router_worker_token.trim()];
        let not_a_chat_token = SettingError::new("ai_chat_token", Invalid::NotAChatToken);
        if !token.trim().is_empty() && routers.contains(&token.trim()) && !errors.contains(&not_a_chat_token) {
            errors.push(not_a_chat_token);
        }
        if self.auth_enabled {
            for (key, value) in [
                ("oidc_issuer_url", &self.oidc_issuer_url),
                ("oidc_client_id", &self.oidc_client_id),
                ("oidc_client_secret", &self.oidc_client_secret),
            ] {
                if value.trim().is_empty() {
                    errors.push(SettingError::new(key, Invalid::Required));
                }
            }
        }
        errors
    }

    /// The token a worker of the index asks AI-Router with: its own (`ai_router_worker_token`) and no other.
    /// Empty when there is none: the app's token is wider than the indexing needs and is not a fallback
    /// (ai-router-finishing-2026-11-01.md).
    pub fn worker_router_token(&self) -> &str {
        self.ai_router_worker_token.trim()
    }

    /// The settings as the index worker is given them (`/api/v1/worker/config`): the app's own AI-Router
    /// token is left out, since the worker is the least-trusted process that reads the files and asks with
    /// the token of its own. The chat server's address and token too: the worker never chats
    /// (ai-chat-settings-s1-2026-11-12.md).
    pub fn for_index_worker(&self) -> Self {
        Self { ai_router_token: String::new(), ai_chat_url: ServiceUrl::default(), ai_chat_token: String::new(), ..self.clone() }
    }

    /// These, with each AI switch off where AI-Router's answer does not offer
    /// the kind of work it asks for: a service the token may not use takes no
    /// work, whatever its switch says (ai-router-2026-11-01.md C1). For the
    /// code that hands out work; the settings screen shows the switches as saved.
    pub fn in_effect(&self, offered: &ai_contract::ai_services::Offered) -> Settings {
        use ai_contract::ai_services::ServiceKind;
        let mut effective = self.clone();
        effective.yomitoku_ocr_enabled &= offered.has(ServiceKind::Ocr);
        effective.whisper_transcription_enabled &= offered.has(ServiceKind::Whisper);
        effective.photo_face_detection_enabled &= offered.has(ServiceKind::Faces);
        effective.photo_semantic_search_enabled &= offered.has(ServiceKind::Clip);
        effective.photo_similarity_detection_enabled &= offered.has(ServiceKind::Clip);
        effective
    }

    /// The public shell configuration: the [`Kind::Public`] rows.
    pub fn public(&self) -> serde_json::Map<String, serde_json::Value> {
        let serde_json::Value::Object(all) = serde_json::to_value(self.public_values()).unwrap_or_default() else {
            return serde_json::Map::new();
        };
        all.into_iter()
            .filter(|(key, _)| Setting::named(key).is_some_and(|setting| setting.is(Kind::Public)))
            .collect()
    }
}

fn check_backends(backends: &[BackendConfig], errors: &mut Vec<SettingError>) {
    let mut push = |field: String, invalid: Invalid| errors.push(SettingError::new(field, invalid));
    if backends.is_empty() {
        push("backends".into(), Invalid::Required);
        return;
    }
    if BackendConfig::root_mounts(backends) > 1 {
        push("backends".into(), Invalid::OneRootMount);
    }
    for (index, backend) in backends.iter().enumerate() {
        let at = |what: &str| format!("backends.{index}.{what}");
        let given = |value: &Option<String>| value.as_deref().is_some_and(|value| !value.trim().is_empty());
        match backend.backend_type {
            BackendType::Object => {
                let pools = backend.storage_pools.as_deref().unwrap_or_default();
                if pools.is_empty() {
                    push(at("storage_pools"), Invalid::Required);
                }
                for (pool_index, pool) in pools.iter().enumerate() {
                    if let Err(invalid) = absolute(&pool.path) {
                        push(at(&format!("storage_pools.{pool_index}.path")), invalid);
                    }
                    if let Err(invalid) = required(&pool.group) {
                        push(at(&format!("storage_pools.{pool_index}.group")), invalid);
                    }
                }
            }
            BackendType::Fs => {
                if let Err(invalid) = absolute(backend.path.as_deref().unwrap_or_default()) {
                    push(at("path"), invalid);
                }
            }
            BackendType::Gdrive => {
                for (what, value) in [
                    ("google_client_id", &backend.google_client_id),
                    ("google_client_secret", &backend.google_client_secret),
                    ("google_refresh_token", &backend.google_refresh_token),
                ] {
                    if !given(value) {
                        push(at(what), Invalid::Required);
                    }
                }
                if given(&backend.google_cache_dir) {
                    if let Err(invalid) = absolute(backend.google_cache_dir.as_deref().unwrap_or_default()) {
                        push(at("google_cache_dir"), invalid);
                    }
                }
                if let Some(Err(invalid)) = backend.google_cache_max_gb.map(|gb| at_least(gb, 1)) {
                    push(at("google_cache_max_gb"), invalid);
                }
            }
        }
        for principal in backend.acl.iter().flat_map(|acl| acl.keys()) {
            if principal != "*" && principal.parse::<u32>().is_err() {
                push(at("acl"), Invalid::NotAUid);
            }
        }
    }
}

/// The environment's settings in two parts: what the operator set, and
/// what async-setup.sh filled in with its own defaults (named in
/// `FS_ENV_DEFAULTED`). backend.env carries every setting with its default
/// written out, so laying all of it over the saved settings put the
/// defaults back over what the admin had saved on every restart (PA-16).
/// The defaults still fill what the saved settings do not have.
#[derive(Debug, Clone, Default)]
pub struct Environment {
    pub explicit: SettingsLayer,
    pub defaulted: SettingsLayer,
}

impl Environment {
    /// Read the variables once. An error is a [`Kind::Strict`] value that
    /// does not read: a reason not to start.
    pub fn read() -> Result<Self, String> {
        let defaulted = defaulted_names(crate::env::env_optional_string("FS_ENV_DEFAULTED").as_deref());
        Self::from(&|name| crate::env::env_raw(name), &defaulted)
    }

    fn from(read: &dyn Fn(&str) -> Option<String>, defaulted: &std::collections::HashSet<String>) -> Result<Self, String> {
        let explicit = SettingsLayer::read_env(&|name| read(name).filter(|_| !defaulted.contains(name)))?;
        let mut defaulted_layer = SettingsLayer::read_env(&|name| read(name).filter(|_| defaulted.contains(name)))?;
        // The data directory names the native store when nothing else does.
        if explicit.backends.is_none() && defaulted_layer.backends.is_none() {
            if let Some(dir) = read("RAG_DATA_DIR").map(|dir| dir.trim().trim_end_matches('/').to_string()).filter(|dir| !dir.is_empty()) {
                defaulted_layer.backends = Some(vec![BackendConfig::native(&format!("{dir}/files"))]);
            }
        }
        Ok(Self { explicit, defaulted: defaulted_layer })
    }

    /// Both parts, the operator's over the setup's.
    pub fn all(&self) -> SettingsLayer {
        self.defaulted.clone().overlay(self.explicit.clone())
    }

    /// The settings: the environment's, the `saved` rows over them, the
    /// defaults for the rest.
    pub fn resolve(&self, saved: &SettingsLayer) -> Settings {
        self.all().overlay(saved.clone()).resolve()
    }

    /// Whether the environment says where to mount, on which port and onto
    /// which storage: then it is the setup's, and laid over what was saved.
    pub fn is_complete(&self) -> bool {
        let all = self.all();
        all.mount_point.is_some() && all.api_port.is_some() && all.backends.as_ref().is_some_and(|backends| !backends.is_empty())
    }
}

/// The names `FS_ENV_DEFAULTED` lists, less the one switch that is never a
/// default: the setup's `FS_AUTH_ENABLED` is always the operator's. A value
/// saved from the settings screen must not stand in for it, or a screen that
/// turned authentication off would stay off through every setup, with none of
/// the setup's checks of the address it is served on (security-review-2026-10-10.md
/// SD-49).
fn defaulted_names(listed: Option<&str>) -> std::collections::HashSet<String> {
    listed
        .unwrap_or_default()
        .split_whitespace()
        .filter(|name| *name != "FS_AUTH_ENABLED")
        .map(str::to_string)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    /// The environment `values` with `defaulted` listed in `FS_ENV_DEFAULTED`.
    fn environment(values: &[(&str, &str)], defaulted: &[&str]) -> Result<Environment, String> {
        let values: HashMap<String, String> = values.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        Environment::from(&|name| values.get(name).cloned(), &defaulted_names(Some(&defaulted.join(" "))))
    }

    /// PA-15: the usual spellings of a boolean are read as one; a typo in
    /// FS_AUTH_ENABLED is an error, not no-auth mode; a typo elsewhere is
    /// ignored rather than read as false.
    #[test]
    fn booleans_are_read_strictly() {
        for (value, expected) in [("1", true), ("yes", true), ("True", true), (" on ", true), ("0", false), ("No", false), ("OFF", false)] {
            assert_eq!(bool::from_env_text(value), Ok(expected), "{value}");
        }
        assert_eq!(environment(&[("FS_AUTH_ENABLED", "1")], &[]).unwrap().all().auth_enabled, Some(true));
        assert_eq!(environment(&[("FS_AUTH_ENABLED", "")], &[]).unwrap().all().auth_enabled, None);
        assert!(environment(&[("FS_AUTH_ENABLED", "ture")], &[]).is_err());
        let all = environment(&[("FS_ALLOW_SHARING", "nope"), ("FS_ALLOW_PUBLISHING", "FALSE")], &[]).unwrap().all();
        assert_eq!((all.allow_sharing, all.allow_publishing), (None, Some(false)));
    }

    /// A value its row refuses is read as unset, from the environment and
    /// from the database alike.
    #[test]
    fn a_value_out_of_its_range_is_read_as_unset() {
        let all = environment(&[("PHOTO_PREVIEW_VIDEO_CRF", "80"), ("AI_INDEX_BATCH_SIZE", "0"), ("FS_DEFAULT_LANGUAGE", "en")], &[])
            .unwrap()
            .all();
        assert_eq!((all.photo_preview_video_crf, all.ai_index_batch_size), (None, None));
        assert_eq!(all.default_language, Some(Language::En));
        let rows = HashMap::from([
            ("photo_preview_webp_quality".to_string(), "0".to_string()),
            ("photo_preview_max_edge".to_string(), "1600".to_string()),
            ("instance_name".to_string(), "not json".to_string()),
        ]);
        let stored = SettingsLayer::from_rows(&rows);
        assert_eq!((stored.photo_preview_webp_quality, stored.photo_preview_max_edge), (None, Some(1600)));
        assert_eq!(stored.instance_name, None);
    }

    /// SD-49: whatever setup listed as a default, the authentication switch is
    /// read as the operator's, so it wins over the value saved from the screen.
    #[test]
    fn the_authentication_switch_is_never_a_default() {
        let defaulted = defaulted_names(Some("FS_ALLOW_SHARING FS_AUTH_ENABLED  FS_ALLOW_PUBLISHING"));
        assert!(!defaulted.contains("FS_AUTH_ENABLED"));
        assert!(defaulted.contains("FS_ALLOW_SHARING") && defaulted.contains("FS_ALLOW_PUBLISHING"));
        assert!(defaulted_names(None).is_empty());
        let stored = SettingsLayer { auth_enabled: Some(false), ..Default::default() };
        let env = environment(&[("FS_AUTH_ENABLED", "true")], &["FS_AUTH_ENABLED"]).unwrap();
        let merged = env.defaulted.clone().overlay(stored.clone()).overlay(env.explicit.clone());
        assert_eq!(merged.auth_enabled, Some(true));
        assert_eq!(stored.replaced_by(&env.explicit), ["auth_enabled"]);
    }

    /// PA-16: setup's defaults fill what the saved settings lack, but do not
    /// replace what the admin saved; a value the operator set still wins.
    #[test]
    fn defaults_fill_and_explicit_values_win() {
        let stored = SettingsLayer {
            external_services: Some(ExternalServices { enabled: false, ..Default::default() }),
            allow_sharing: Some(false),
            ..Default::default()
        };
        let env = environment(
            &[("FS_ALLOW_SHARING", "true"), ("FS_ALLOW_PUBLISHING", "true")],
            &["FS_ALLOW_PUBLISHING", "FS_ALLOW_SHARING"],
        )
        .unwrap();
        let explicit = environment(&[("FS_ALLOW_SHARING", "true")], &[]).unwrap().explicit;
        let merged = env.defaulted.clone().overlay(stored.clone()).overlay(explicit.clone()).resolve();
        assert!(!merged.external_services.enabled);
        assert!(merged.allow_publishing, "a default fills a gap");
        assert!(merged.allow_sharing, "the operator's value wins");
        assert_eq!(stored.replaced_by(&explicit), ["allow_sharing"]);
    }

    #[test]
    fn the_data_directory_names_the_native_store_when_no_backend_is_set() {
        let env = environment(&[("RAG_DATA_DIR", "/srv/rag-data/"), ("FS_MOUNT_POINT", "/mnt/rag"), ("FS_API_PORT", "3000")], &[]).unwrap();
        let backends = env.all().backends.unwrap();
        assert_eq!(backends.len(), 1);
        assert_eq!(backends[0].storage_pools.as_ref().unwrap()[0].path, "/srv/rag-data/files");
        assert!(env.is_complete());
        assert!(!environment(&[("FS_MOUNT_POINT", "/mnt/rag")], &[]).unwrap().is_complete());
    }

    /// The rows go into the database as JSON and come back the same.
    #[test]
    fn a_layer_survives_the_database() {
        let layer = SettingsLayer {
            allow_sharing: Some(false),
            audit_level: Some(AuditLevel::All),
            default_language: Some(Language::En),
            photo_preview_video_crf: Some(40),
            oidc_client_secret: Some("s3cret".to_string()),
            backends: Some(vec![BackendConfig::native("/srv/a")]),
            ..Default::default()
        };
        let rows: HashMap<String, String> =
            layer.to_rows().into_iter().filter_map(|(key, value)| Some((key.to_string(), value?))).collect();
        assert_eq!(rows.len(), 6);
        assert_eq!(rows["audit_level"], "\"all\"");
        assert_eq!(SettingsLayer::from_rows(&rows), layer);
    }

    /// What the setup page shows before anyone signs in, and what a blank
    /// secret in its form keeps.
    #[test]
    fn secrets_are_not_shown_and_a_blank_one_keeps_the_configured() {
        let mut drive = BackendConfig::native("/srv/a");
        drive.name = "drive".into();
        drive.backend_type = BackendType::Gdrive;
        drive.google_client_secret = Some("client-secret".into());
        drive.google_refresh_token = Some("refresh".into());
        let configured = Settings {
            oidc_client_secret: "oidc".into(),
            ai_router_token: "air_configured".into(),
            ai_chat_url: ServiceUrl::new("https://chat.example.com/k-path-key"),
            ai_chat_token: a_chat_token("configured"),
            backends: vec![drive.clone()],
            ..Settings::default()
        };
        let shown = configured.redacted();
        assert_eq!(shown.oidc_client_secret, "");
        assert_eq!(shown.ai_router_token, "");
        assert_eq!(shown.ai_chat_url.as_str(), "https://chat.example.com", "the chat server's origin, not its path");
        assert_eq!(shown.ai_chat_token, "");
        assert_eq!(shown.backends[0].google_client_secret, None);
        assert_eq!(shown.backends[0].google_refresh_token, None);
        assert_eq!(configured.configured_secrets(), ["ai_router_token", "ai_chat_url", "ai_chat_token", "oidc_client_secret", "backends"]);
        let mut blank = drive.clone();
        blank.google_client_secret = Some(" ".into());
        blank.google_refresh_token = None;
        let form = SettingsLayer {
            oidc_client_secret: Some(String::new()),
            ai_router_token: Some(String::new()),
            ai_chat_url: Some(shown.ai_chat_url.clone()),
            ai_chat_token: Some(String::new()),
            backends: Some(vec![blank]),
            ..Default::default()
        };
        let kept = form.or_configured(&configured);
        assert_eq!(kept.oidc_client_secret.as_deref(), Some("oidc"));
        assert_eq!(kept.ai_router_token.as_deref(), Some("air_configured"));
        assert_eq!(kept.ai_chat_url, Some(ServiceUrl::new("https://chat.example.com/k-path-key")), "the origin shown, sent back: the address configured");
        assert_eq!(kept.ai_chat_token, Some(a_chat_token("configured")));
        assert_eq!(kept.backends.unwrap()[0].google_refresh_token.as_deref(), Some("refresh"));
    }

    /// One of the chat server's app tokens, `aic_` and 43 characters as it makes them, with `tag` in it.
    fn a_chat_token(tag: &str) -> String {
        format!("aic_{tag}{}", "0".repeat(43 - tag.len()))
    }

    /// The chat server's rows (ai-chat-settings-s1-2026-11-12.md): an address with no key in it, of
    /// `http(s)` and not in the clear to another machine unless the operator says so, and a token that is a
    /// secret the setup page leaves out, which the address must not hold and the index workers are not given.
    #[test]
    fn the_chat_server_rows_are_an_address_without_a_key_and_a_secret() {
        let defaults = Settings::default();
        assert!(defaults.ai_chat_url.as_str().is_empty() && defaults.ai_chat_token.is_empty() && !defaults.ai_chat_allow_plaintext, "no chat server unless one is named");
        let errors_of = |settings: Settings| settings.validate().into_iter().map(|error| (error.field, error.invalid)).collect::<Vec<_>>();
        let with = |url: &str| errors_of(Settings { ai_chat_url: ServiceUrl::new(url), ..Settings::default() });
        let chat = |invalid: Invalid| vec![("ai_chat_url".to_string(), invalid)];

        for fine in ["", "https://chat.example.com", " https://chat.example.com/base/ ", "http://127.0.0.1:8710", "http://localhost:8710", "http://[::1]:8710", "https://192.168.5.4:8710"] {
            assert_eq!(with(fine), [], "{fine}");
        }
        for wrong in ["chat.example.com", "ftp://chat.example.com", "http://", "https://chat.example.com/#part", "javascript:alert(1)", "https://chat example.com"] {
            assert_eq!(with(wrong), chat(Invalid::Malformed), "{wrong}");
        }
        // Held as the parser reads it: the host and the port as it spells them, no last `/`. Text the parser
        // would quietly change (a tab or a line break dropped, `\` read as `/`) is held as given, and refused.
        assert_eq!(ServiceUrl::new(" https://Chat.Example.COM:443/base/ ").as_str(), "https://chat.example.com/base");
        assert_eq!(ServiceUrl::new("HTTP://10.0.0.1:80/").as_str(), "http://10.0.0.1");
        for changed in ["https://chat.example.com/a\tb", "https://chat.example.com/a\nb", "https://chat.example.com\\@evil.example", "https://chat.exa\u{7f}mple.com"] {
            assert_eq!(ServiceUrl::new(changed).as_str(), changed, "{changed:?}");
            assert_eq!(with(changed), chat(Invalid::Malformed), "{changed:?}");
        }
        // A key goes in the token's row, never in the address the setup page and the logs show.
        for keyed in ["https://user:pass@chat.example.com", "https://aic_x@chat.example.com", "https://chat.example.com/?token=aic_x", "https://chat.example.com/?"] {
            assert_eq!(with(keyed), chat(Invalid::SecretInUrl), "{keyed}");
        }
        // In the clear to another machine: refused unless the operator says so, for this server; AI-Router's word is its own.
        for plain in ["http://10.172.186.1:28190", "http://chat.example.com", "HTTP://10.0.0.1/", "http://[fd00::1]:8710"] {
            assert_eq!(with(plain), chat(Invalid::PlaintextOffMachine), "{plain}");
            assert_eq!(errors_of(Settings { ai_chat_url: ServiceUrl::new(plain), ai_chat_allow_plaintext: true, ..Settings::default() }), [], "{plain}");
            assert_eq!(errors_of(Settings { ai_chat_url: ServiceUrl::new(plain), ai_router_allow_plaintext: true, ..Settings::default() }), chat(Invalid::PlaintextOffMachine), "{plain}");
        }

        // The token: what a Bearer header carries, of the chat server's own shape, and not AI-Router's.
        let shape = crate::setup_constants::get();
        assert_eq!((shape.ai_chat_token_prefix.as_str(), shape.ai_chat_token_min_chars, shape.ai_chat_token_max_chars), ("aic_", 47, 256), "the chat server's TOKEN_PREFIX, 32 bytes in base64url, MAX_TOKEN_CHARS");
        let token = |value: &str| errors_of(Settings { ai_chat_token: value.to_string(), ..Settings::default() });
        let token_is = |invalid: Invalid| vec![("ai_chat_token".to_string(), invalid)];
        assert_eq!(token(&a_chat_token("AbC-123_xyz")), []);
        assert_eq!(token(&format!("aic_{}", "a".repeat(shape.ai_chat_token_max_chars - 4))), []);
        for wrong in ["aic_a b", "aic_x\n", "aic_x\r\nX-Other: 1", "トークン"] {
            assert_eq!(token(wrong), token_is(Invalid::Malformed), "{wrong:?}");
        }
        assert_eq!(token(&format!("aic_{}", "a".repeat(shape.ai_chat_token_max_chars - 3))), token_is(Invalid::Malformed), "too long");
        let cut_short = a_chat_token("x");
        for other in [format!("air_{}", "0".repeat(43)), format!("aics_1.{}.tag", "0".repeat(40)), "aic_short".to_string(), cut_short[..cut_short.len() - 1].to_string(), "h".to_string()] {
            assert_eq!(token(&other), token_is(Invalid::NotAChatToken), "{other}");
        }
        // The same as one of AI-Router's tokens: refused, once.
        let same = a_chat_token("Same");
        assert_eq!(errors_of(Settings { ai_chat_token: same.clone(), ai_router_token: same.clone(), ..Settings::default() }), token_is(Invalid::NotAChatToken));
        assert_eq!(errors_of(Settings { ai_chat_token: same.clone(), ai_router_worker_token: format!(" {same} "), ..Settings::default() }), token_is(Invalid::NotAChatToken));
        let routers = format!("air_{}", "0".repeat(43));
        assert_eq!(errors_of(Settings { ai_chat_token: routers.clone(), ai_router_token: routers, ..Settings::default() }), token_is(Invalid::NotAChatToken), "named once");

        // Never inside the address: as written, as the parser reads it, or with its `%XX` read.
        let secret = a_chat_token("S3cret_Tok");
        let keyed = |url: &str| errors_of(Settings { ai_chat_url: ServiceUrl::new(url), ai_chat_token: secret.clone(), ..Settings::default() });
        assert_eq!(keyed("https://chat.example.com"), []);
        assert_eq!(keyed(&format!("https://chat.example.com/{secret}/")), chat(Invalid::SecretInUrl));
        assert_eq!(keyed(&format!("https://chat.example.com/{}", secret.replace('_', "%5F"))), chat(Invalid::SecretInUrl));
        assert_eq!(keyed(&format!("https://chat.example.com/{}", secret.replacen("S3", "S\t3", 1))), [("ai_chat_url".to_string(), Invalid::Malformed), ("ai_chat_url".to_string(), Invalid::SecretInUrl)]);
        assert_eq!(keyed(&format!("https://{}.example.com", secret.replace('_', "-"))), [], "not the token");
        assert_eq!(keyed(&format!("https://{secret}@chat.example.com")), chat(Invalid::SecretInUrl), "named once");
        assert_eq!(
            keyed(&format!("http://10.0.0.1/{secret}")),
            [("ai_chat_url".to_string(), Invalid::PlaintextOffMachine), ("ai_chat_url".to_string(), Invalid::SecretInUrl)],
            "each thing wrong with it"
        );
        // A token that is not one of the chat server's is not looked for: `h` is in most addresses.
        assert_eq!(errors_of(Settings { ai_chat_url: ServiceUrl::new("https://chat.example.com"), ai_chat_token: "h".into(), ..Settings::default() }), token_is(Invalid::NotAChatToken));

        // From the environment: trimmed, as the parser reads it; a value its check refuses is read as unset.
        let all = environment(&[("AI_CHAT_URL", " https://Chat.example.com/ "), ("AI_CHAT_TOKEN", &format!(" {secret} ")), ("AI_CHAT_ALLOW_PLAINTEXT", "true")], &[]).unwrap().all();
        assert_eq!((all.ai_chat_url, all.ai_chat_token, all.ai_chat_allow_plaintext), (Some(ServiceUrl::new("https://chat.example.com")), Some(secret.clone()), Some(true)));
        let refused = environment(&[("AI_CHAT_URL", "https://u:aic_t@chat.example.com"), ("AI_CHAT_TOKEN", "air_t")], &[]).unwrap().all();
        assert_eq!((refused.ai_chat_url, refused.ai_chat_token), (None, None));

        // The setup page: the origin and no token; a form that sends the origin back keeps the address,
        // one that changes it or empties it is taken.
        let configured = Settings { ai_chat_url: ServiceUrl::new("https://chat.example.com:8443/k-123"), ai_chat_token: secret.clone(), ..Settings::default() };
        assert_eq!((configured.redacted().ai_chat_url.as_str(), configured.redacted().ai_chat_token.as_str()), ("https://chat.example.com:8443", ""));
        let sent = |url: &str| SettingsLayer { ai_chat_url: Some(ServiceUrl::new(url)), ..Default::default() }.or_configured(&configured).ai_chat_url.unwrap();
        assert_eq!(sent("https://chat.example.com:8443"), configured.ai_chat_url);
        assert_eq!(sent("https://Chat.example.com:8443/"), configured.ai_chat_url);
        assert_eq!(sent("https://chat.example.com").as_str(), "https://chat.example.com", "another port: another address");
        assert_eq!(sent("https://chat.example.com:8443/k").as_str(), "https://chat.example.com:8443/k", "a path given: the form's");
        assert_eq!(sent("https://other.example.com").as_str(), "https://other.example.com");
        assert_eq!(sent("").as_str(), "", "emptied: no chat server");
        for origin_only in ["https://chat.example.com", "https://Chat.example.com", "https://chat.example.com:443/"] {
            let settings = Settings { ai_chat_url: ServiceUrl::new(origin_only), ..Settings::default() };
            assert!(!settings.configured_secrets().contains(&"ai_chat_url"), "{origin_only}: an origin hides nothing");
        }
        assert_eq!(ServiceUrl::new("ftp://x").origin(), "");

        // Not public, and not the index workers'.
        assert!(!Settings::default().public().keys().any(|key| key.starts_with("ai_chat_url") || key.starts_with("ai_chat_token")));
        let given = Settings { ai_router_worker_token: "air_worker".into(), ..configured.clone() }.for_index_worker();
        assert!(given.ai_chat_url.as_str().is_empty() && given.ai_chat_token.is_empty() && given.worker_router_token() == "air_worker");
    }

    #[test]
    fn validate_names_each_wrong_value() {
        assert_eq!(Settings::default().validate(), []);
        let mut settings = Settings {
            auth_enabled: true,
            oidc_issuer_url: "https://id".into(),
            ai_index_batch_size: 0,
            photo_preview_video_crf: 64,
            mount_point: "mnt".into(),
            ..Settings::default()
        };
        let mut second_root = BackendConfig::native("relative");
        second_root.storage_pools.as_mut().unwrap()[0].group = String::new();
        settings.backends.push(second_root);
        let errors: BTreeMap<String, Invalid> =
            settings.validate().into_iter().map(|error| (error.field, error.invalid)).collect();
        assert_eq!(errors["mount_point"], Invalid::NotAbsolute);
        assert_eq!(errors["ai_index_batch_size"], Invalid::AtLeast { min: 1 });
        assert_eq!(errors["photo_preview_video_crf"], Invalid::Between { min: 0, max: 63 });
        assert_eq!(errors["oidc_client_id"], Invalid::Required);
        assert_eq!(errors["oidc_client_secret"], Invalid::Required);
        assert!(!errors.contains_key("oidc_issuer_url"));
        assert_eq!(errors["backends"], Invalid::OneRootMount);
        assert_eq!(errors["backends.1.storage_pools.0.path"], Invalid::NotAbsolute);
        assert_eq!(errors["backends.1.storage_pools.0.group"], Invalid::Required);
        let json = serde_json::to_value(SettingError::new("ai_index_batch_size", Invalid::AtLeast { min: 1 })).unwrap();
        assert_eq!(json, serde_json::json!({"field": "ai_index_batch_size", "code": "at_least", "min": 1}));
    }

    /// The tool policy is a setting of its own (`AI_TOOL_POLICY`): empty by
    /// default (everything on), read from JSON, and a provider that names
    /// nothing is refused where it is saved.
    #[test]
    fn the_tool_policy_is_a_setting_that_starts_empty() {
        assert_eq!(Settings::default().ai_tool_policy, ToolPolicy::default());
        let from_env = ToolPolicy::from_env_text(r#"{"providers": {" builtin:web ": false}, "tools": {"read_file": false}}"#).map(SettingValue::normalized).unwrap();
        assert!(!from_env.allows("builtin:web", "web_search") && !from_env.allows("app:files", "read_file"));
        assert!(from_env.allows("app:files", "list_files"));
        assert!(ToolPolicy::from_env_text("web").is_err());
        assert!(ToolPolicy::from_env_text(r#"{"provider": {}}"#).is_err(), "a misspelled field is refused, not read as on");
        let kept = Settings { ai_tool_policy: from_env, ..Settings::default() };
        assert_eq!(kept.validate(), []);
        let wrong = Settings { ai_tool_policy: ToolPolicy::from_env_text(r#"{"providers": {"builtin:network": false}}"#).unwrap(), ..Settings::default() };
        let errors: BTreeMap<String, Invalid> = wrong.validate().into_iter().map(|error| (error.field, error.invalid)).collect();
        assert_eq!(errors["ai_tool_policy.providers.builtin:network"], Invalid::Malformed);
    }

    /// A kind of work AI-Router's answer does not offer takes no work, whatever
    /// its switch says; the switches as saved are what the screen shows.
    #[test]
    fn a_kind_the_router_does_not_offer_takes_no_work() {
        use ai_contract::ai_services::{Offered, ServiceKind};
        let settings = Settings::default();
        let only_ocr = settings.in_effect(&Offered::of([ServiceKind::Ocr]));
        assert!(only_ocr.yomitoku_ocr_enabled);
        assert!(!only_ocr.whisper_transcription_enabled && !only_ocr.photo_face_detection_enabled);
        assert!(!only_ocr.photo_semantic_search_enabled && !only_ocr.photo_similarity_detection_enabled);
        assert!(settings.photo_face_detection_enabled, "the saved switch is left as it is");
        assert_eq!(settings.in_effect(&Offered::all()), settings, "a router that offers every kind takes none away");
        let clip = settings.in_effect(&Offered::of([ServiceKind::Clip]));
        assert!(clip.photo_semantic_search_enabled && clip.photo_similarity_detection_enabled && !clip.yomitoku_ocr_enabled);
        assert!(!settings.in_effect(&Offered::default()).whisper_transcription_enabled, "a router that offers nothing is no AI");
        assert_eq!(settings.validate(), [], "a deployment without AI services is one the settings take");
    }

    /// The router's address is an `http(s)` URL or nothing, and its token is a
    /// secret the setup page leaves out and a blank one keeps.
    #[test]
    fn the_router_rows_are_a_url_and_a_secret() {
        let with = |url: &str| Settings { ai_router_url: url.to_string(), ..Settings::default() }.validate();
        assert_eq!(with(""), []);
        assert_eq!(with("http://127.0.0.1:8700"), []);
        assert_eq!(with(" HTTPS://ai.example.com/"), []);
        for wrong in ["127.0.0.1:8700", "ftp://x", "http://", "ai"] {
            assert_eq!(with(wrong).iter().map(|error| error.field.as_str()).collect::<Vec<_>>(), ["ai_router_url"], "{wrong}");
        }
        // An `http://` address of another machine sends the token in the clear: refused unless the operator says so (RS-10).
        for plain in ["http://192.168.5.4:8700", "http://ai.example.com", "HTTP://10.0.0.1/", "http://[fd00::1]:8700"] {
            let errors = with(plain);
            assert_eq!(errors.iter().map(|error| (error.field.as_str(), &error.invalid)).collect::<Vec<_>>(), [("ai_router_url", &Invalid::PlaintextOffMachine)], "{plain}");
            let allowed = Settings { ai_router_url: plain.to_string(), ai_router_allow_plaintext: true, ..Settings::default() };
            assert_eq!(allowed.validate(), [], "{plain} with the word");
        }
        for fine in ["http://127.0.0.1:8700", "http://localhost:8700", "http://[::1]:8700", "https://ai.example.com", "https://192.168.5.4:8700"] {
            assert_eq!(with(fine), [], "{fine}");
        }
        assert!(!Settings::default().ai_router_allow_plaintext, "refused unless said");
        // The index workers have a token of their own, and no other: not the app's (RS-12, ai-router-finishing-2026-11-01.md).
        let both = Settings { ai_router_token: "air_app".into(), ai_router_worker_token: "air_worker".into(), ..Settings::default() };
        assert_eq!(both.worker_router_token(), "air_worker");
        assert_eq!(Settings { ai_router_token: "air_app".into(), ..Settings::default() }.worker_router_token(), "", "none of their own: none, never the app's");
        assert_eq!(Settings { ai_router_token: "air_app".into(), ai_router_worker_token: "  ".into(), ..Settings::default() }.worker_router_token(), "");
        let given = both.for_index_worker();
        assert!(given.ai_router_token.is_empty() && given.worker_router_token() == "air_worker", "the worker is not given the app's token");
        assert!(both.configured_secrets().contains(&"ai_router_worker_token") && both.redacted().ai_router_worker_token.is_empty(), "a secret the settings page leaves out");
        let configured = Settings { ai_router_token: "air_secret".to_string(), ..Settings::default() };
        assert_eq!(configured.redacted().ai_router_token, "");
        assert!(configured.configured_secrets().contains(&"ai_router_token"));
        assert_eq!(Settings::default().ai_router_token, "");
        assert_eq!(Settings::default().ai_router_url, "", "no router unless one is named");
    }

    /// The public shell configuration is the public rows, and no secret is
    /// one.
    #[test]
    fn the_public_rows_carry_no_secret() {
        let public = Settings::default().public();
        assert!(public.contains_key("allow_sharing") && public.contains_key("external_services"));
        assert!(!public.contains_key("oidc_client_secret") && !public.contains_key("backends") && !public.contains_key("auth_enabled"));
        for setting in SETTINGS {
            assert!(!(setting.is(Kind::Public) && setting.is(Kind::Secret)), "{}", setting.key);
        }
    }

    /// A PATCH or a setup form with a key that is not a setting is refused,
    /// not ignored: a misspelt field was a setting that silently did not
    /// change.
    #[test]
    fn a_layer_refuses_a_key_that_is_not_a_setting() {
        assert!(serde_json::from_str::<SettingsLayer>(r#"{"allow_sharing":false}"#).is_ok());
        assert!(serde_json::from_str::<SettingsLayer>(r#"{"allow_sharng":false}"#).is_err());
    }

    /// The variable of a setting is read here and nowhere else: a second
    /// reader with its own default is how the defaults drifted apart
    /// (architecture-review-2026-10-10.md AR-37, AR-39). Tests that hand a
    /// child process its environment may name them.
    #[test]
    fn the_variables_of_the_settings_are_read_here_only() {
        use crate::source_scan::{production_lines, rust_sources};
        let mut found = Vec::new();
        for (rel, file) in rust_sources() {
            if rel == "core/src/settings.rs" {
                continue;
            }
            let text = std::fs::read_to_string(&file).unwrap();
            for (n, line) in production_lines(&text) {
                for setting in SETTINGS {
                    if line.contains(&format!("\"{}\"", setting.env)) && !line.contains(".env(") {
                        found.push(format!("{rel}:{}: {}", n + 1, line.trim()));
                    }
                }
            }
        }
        assert!(found.is_empty(), "a setting's variable read outside the settings:\n{}", found.join("\n"));
    }

    /// AR-36: the web app's types of the settings are these, written by this
    /// test into `apps/frontend-web/src/types/settings.generated.ts`, with the
    /// two things the admin chooses of the AI here (the assignments and the
    /// tool policy). A row added here changes the file, and the test fails
    /// until it is written again (`RAG_WRITE_GENERATED=1 cargo test --lib --
    /// the_frontend_types`) and committed.
    #[test]
    fn the_frontend_types_are_generated_from_the_settings() {
        use crate::audit::AuditLevel;
        use crate::config::StoragePool;
        use crate::inode::Permission;
        use crate::source_scan::{settle_generated, GeneratedHome};
        use ts_rs::TS;
        let cfg = ts_rs::Config::new().with_large_int("number");
        let exported = |declaration: String| match declaration.strip_prefix("type ") {
            Some(rest) => format!("export type {rest}\n\n"),
            None => format!("{}\n\n", declaration.replacen("\ntype ", "\nexport type ", 1)),
        };

        // RAG-System's own settings, with what the admin chooses of the AI
        // here (the assignments and the tool policy).
        let mut out = String::from(
            "// Made from apps/backend-rs/core/src/settings.rs by its test\n\
             // `the_frontend_types_are_generated_from_the_settings`. Not to be edited:\n\
             // run `RAG_WRITE_GENERATED=1 cargo test --lib -- the_frontend_types` and commit it.\n\n",
        );
        for declaration in [
            crate::ai_backends::Purpose::decl(&cfg),
            AiAssignments::decl(&cfg),
            ToolPolicy::decl(&cfg),
            Language::decl(&cfg),
            AuditLevel::decl(&cfg),
            Permission::decl(&cfg),
            BackendType::decl(&cfg),
            StoragePool::decl(&cfg),
            BackendConfig::decl(&cfg),
            crate::external_services::ExternalServiceSwitches::decl(&cfg),
            ExternalServices::decl(&cfg),
            ServiceUrl::decl(&cfg),
            Settings::decl(&cfg),
            Invalid::decl(&cfg),
            SettingError::decl(&cfg),
        ] {
            out.push_str(&exported(declaration));
        }
        let keys = |kind: Kind| {
            SETTINGS.iter().filter(|setting| setting.is(kind)).map(|setting| format!("'{}'", setting.key)).collect::<Vec<_>>().join(" | ")
        };
        out.push_str(&format!(
            "/** The rows the public shell configuration carries. */\nexport type PublicSettingKey = {};\n\nexport type PublicSettings = Pick<Settings, PublicSettingKey>;\n\n",
            keys(Kind::Public)
        ));
        out.push_str(&format!(
            "/** The rows the setup page leaves out, or shows part of (it names them in `configured_secrets` when it holds more). */\nexport type SecretSettingKey = {};\n\n",
            keys(Kind::Secret)
        ));
        out.push_str(&format!(
            "/** The rows the setup sets: the settings screen sends them back unchanged. */\nexport type BootSettingKey = {};\n\n",
            keys(Kind::Boot)
        ));
        out.push_str(&format!(
            "/** The public rows' defaults, for the page before the server has answered. */\nexport const DEFAULT_PUBLIC_SETTINGS: PublicSettings = {};\n",
            serde_json::to_string_pretty(&Settings::default().public()).unwrap()
        ));
        out.push_str(&format!(
            "\n/** The external services' defaults, the geocoder's URL included (the admin's form shows them). */\nexport const DEFAULT_EXTERNAL_SERVICES: ExternalServices = {};\n",
            serde_json::to_string_pretty(&ExternalServices::default()).unwrap()
        ));
        let example = Settings { backends: vec![BackendConfig::native("/srv/rag-data/files")], ..Settings::default() };
        out.push_str(&format!(
            "\n/** Every setting at its default, the native store in the setup's data directory: where tests start. */\nexport const EXAMPLE_SETTINGS: Settings = {};\n",
            serde_json::to_string_pretty(&example).unwrap()
        ));
        settle_generated(GeneratedHome::Web, "settings.generated.ts", &out);
    }

    /// The setup table in async-setup.sh writes each setting's default into
    /// the environment; it must be the default here (rag-score-threshold-2026-10-13.md).
    #[test]
    fn the_setup_table_writes_the_defaults_of_the_settings() {
        let script = crate::setup_script::setup_sources();
        let table: BTreeMap<&str, &str> = script
            .lines()
            .filter_map(|line| {
                let mut columns = line.splitn(4, '|');
                let (name, flags, default) = (columns.next()?, columns.next()?, columns.next()?);
                columns.next()?;
                let is_name = !name.is_empty() && name.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_');
                (is_name && flags.chars().all(|c| c.is_ascii_lowercase())).then_some((name, default))
            })
            .collect();
        // The setup's own choice: a deployment it makes always has Authentik.
        const DIFFERS_ON_PURPOSE: &[&str] = &["FS_AUTH_ENABLED", "FS_INSTANCE_NAME"];
        let defaults = serde_json::to_value(Settings::default()).unwrap();
        let mut compared = 0;
        let mut missing = Vec::new();
        let mut mismatches = Vec::new();
        for setting in SETTINGS {
            let Some(default) = table.get(setting.env) else {
                missing.push(setting.env);
                continue;
            };
            // `!code` rows are made by the script; an empty default leaves the
            // variable unset, which is the default here.
            if default.is_empty() || default.starts_with('!') || DIFFERS_ON_PURPOSE.contains(&setting.env) {
                continue;
            }
            compared += 1;
            let ours = match &defaults[setting.key] {
                serde_json::Value::String(text) => text.clone(),
                other => other.to_string(),
            };
            if *default != ours {
                mismatches.push(format!("{}: {default:?} != {ours:?}", setting.env));
            }
        }
        assert!(missing.is_empty(), "settings without a row in the setup table: {missing:?}");
        assert!(mismatches.is_empty(), "the setup table's defaults differ:\n{}", mismatches.join("\n"));
        assert!(compared >= 25, "only {compared} rows compared");
    }
}
