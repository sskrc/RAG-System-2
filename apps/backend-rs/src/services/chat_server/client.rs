//! The client: where the chat server is, a token, and the one way a call is made.

use super::error::{code_of, retry_after_of, Error, Result};
use ai_host_contract::capabilities::Capabilities;
use reqwest::{Method, RequestBuilder, Response};
use serde::de::DeserializeOwned;
use std::time::Duration;

/// What a call that the server answers at once waits (capabilities, a stop,
/// the answer to a call of a tool, a short token).
pub(super) const CONTROL_TIMEOUT: Duration = Duration::from_secs(10);

/// What a call that moves a file waits.
pub(super) const WORK_TIMEOUT: Duration = Duration::from_secs(600);

/// The most a JSON answer may be before it is refused.
const JSON_MAX_BYTES: usize = 64 * 1024 * 1024;

/// The body of a failed response, which is read for its code only.
const ERROR_BODY_MAX_BYTES: usize = 64 * 1024;

/// The header a call names its end user by (ai-chat's `chat-protocol.md` 2.3).
pub(super) const END_USER_HEADER: &str = "x-ai-end-user";

/// The chat server at an address, asked with a token: the app's own (`aic_`), or a
/// short one of a user's (`aics_`, [`ChatServer::under`]).
#[derive(Clone)]
pub struct ChatServer {
    http: reqwest::Client,
    /// The address as the settings hold it, its path (which may be a key) with it:
    /// requests go to it, and nothing else is made of it.
    base: String,
    /// `scheme://host[:port]`: all of the address that a log, an error or a screen is given.
    origin: String,
    token: String,
}

// The token is the key and the address may hold one: neither is printed.
impl std::fmt::Debug for ChatServer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ChatServer").field("origin", &self.origin).field("token", &"<hidden>").finish()
    }
}

impl ChatServer {
    /// The chat server at `base_url`, asked with `token` through `http` (a client
    /// that follows no redirect, so the token goes to this address and to no other).
    /// None when either is blank, or when the address is not one a token is sent
    /// to: not `http(s)`, or with a user name, a password, a query or a fragment
    /// in it (the settings' check refuses those; this is the same line, held where
    /// the token leaves).
    pub fn of(http: &reqwest::Client, base_url: &str, token: &str) -> Option<Self> {
        let (base, token) = (base_url.trim().trim_end_matches('/'), token.trim());
        if base.is_empty() || token.is_empty() {
            return None;
        }
        let url = url::Url::parse(base).ok()?;
        if !matches!(url.scheme(), "http" | "https") || url.host().is_none() || !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some() {
            return None;
        }
        Some(Self { http: http.clone(), base: base.to_string(), origin: url.origin().ascii_serialization(), token: token.to_string() })
    }

    /// `scheme://host[:port]` of the server.
    pub fn origin(&self) -> &str {
        &self.origin
    }

    /// The same server under another token (a short one made for a user).
    pub(super) fn under(&self, token: &str) -> Self {
        Self { token: token.to_string(), ..self.clone() }
    }

    /// Whether this is the server `other` is, asked with the same token.
    pub(super) fn same_line(&self, other: &ChatServer) -> bool {
        self.base == other.base && self.token == other.token
    }

    /// A request to `path` with the token.
    pub(super) fn request(&self, method: Method, path: &str) -> RequestBuilder {
        self.http.request(method, format!("{}/{}", self.base, path.trim_start_matches('/'))).bearer_auth(&self.token)
    }

    /// The request sent, and its answer when the server said yes.
    pub(super) async fn send(&self, request: RequestBuilder, timeout: Duration) -> Result<Response> {
        self.send_untimed(request.timeout(timeout)).await
    }

    /// The same without a limit on the whole call: a stream of events lasts as
    /// long as its turn. The caller bounds it (it drops the stream).
    pub(super) async fn send_untimed(&self, request: RequestBuilder) -> Result<Response> {
        let response = request.send().await.map_err(|error| Error::Unreachable(without_url(error)))?;
        if response.status().is_success() {
            return Ok(response);
        }
        let status = response.status().as_u16();
        let retry_after_seconds = retry_after_of(response.headers());
        let body = read_capped(response, ERROR_BODY_MAX_BYTES).await.map(|body| body.0).unwrap_or_default();
        Err(Error::Status { status, code: code_of(&body), retry_after_seconds })
    }

    /// A request sent and its JSON answer read.
    pub(super) async fn call<T: DeserializeOwned>(&self, request: RequestBuilder, timeout: Duration) -> Result<T> {
        let response = self.send(request, timeout).await?;
        if response.content_length().is_some_and(|length| length > JSON_MAX_BYTES as u64) {
            return Err(Error::Unreadable(too_large(JSON_MAX_BYTES)));
        }
        let (bytes, truncated) = read_capped(response, JSON_MAX_BYTES).await.map_err(Error::Unreachable)?;
        if truncated {
            return Err(Error::Unreadable(too_large(JSON_MAX_BYTES)));
        }
        // What a parser says of a body may quote the body: the words say where it
        // stopped reading, and nothing of what it read.
        serde_json::from_slice(&bytes).map_err(|error| Error::Unreadable(format!("the JSON is not what this client reads ({:?} at line {} column {})", error.classify(), error.line(), error.column())))
    }

    /// What the token's turns can do now (`GET /v1/capabilities`). The app's token
    /// may name an end user; a short token is its user's.
    pub async fn capabilities(&self, end_user: Option<&str>) -> Result<Capabilities> {
        self.call(for_user(self.request(Method::GET, "/v1/capabilities"), end_user), CONTROL_TIMEOUT).await
    }
}

/// `request`, naming `end_user` in the header the routes that are not a turn's read.
pub(super) fn for_user(request: RequestBuilder, end_user: Option<&str>) -> RequestBuilder {
    match end_user {
        Some(end_user) => request.header(END_USER_HEADER, encode_name(end_user)),
        None => request,
    }
}

/// A name as a header or a query carries it: UTF-8, percent-encoded as
/// JavaScript's `encodeURIComponent` does (the server reads `+` as `+`).
pub(super) fn encode_name(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for byte in name.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

pub(super) fn too_large(max_bytes: usize) -> String {
    format!("the response is larger than {max_bytes} bytes")
}

/// Up to `max_bytes` of the body, and whether it went on past them.
pub(super) async fn read_capped(mut response: Response, max_bytes: usize) -> std::result::Result<(Vec<u8>, bool), String> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|error| error.without_url().to_string())? {
        let room = max_bytes - bytes.len();
        if chunk.len() > room {
            bytes.extend_from_slice(&chunk[..room]);
            return Ok((bytes, true));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok((bytes, false))
}

/// What went wrong with the connection, without the address in it: the words go
/// to a screen or a log, and the address may hold a key. The causes follow
/// (`connection refused`, `timed out`).
pub(super) fn without_url(error: reqwest::Error) -> String {
    let error = error.without_url();
    let mut text = error.to_string();
    let mut cause = std::error::Error::source(&error);
    while let Some(next) = cause {
        text.push_str(": ");
        text.push_str(&next.to_string());
        cause = next.source();
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "aic_CLIENTTESTaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    #[test]
    fn a_blank_address_or_token_is_no_client() {
        let http = reqwest::Client::new();
        assert!(ChatServer::of(&http, "", TOKEN).is_none());
        assert!(ChatServer::of(&http, "https://chat.example.com", "  ").is_none());
    }

    /// The token is sent to an address that is an address and nothing more: one
    /// with a name, a password, a query or a fragment in it is no client, whatever
    /// let it into the settings.
    #[test]
    fn an_address_that_holds_more_than_an_address_is_no_client() {
        let http = reqwest::Client::new();
        for refused in ["ftp://chat.example.com", "chat.example.com", "https://u:p@chat.example.com", "https://u@chat.example.com", "https://chat.example.com/?q=KEY", "https://chat.example.com/#x"] {
            assert!(ChatServer::of(&http, refused, TOKEN).is_none(), "{refused}");
        }
    }

    /// What is printed of the client is the server's origin: not the token, and
    /// not the path of the address, which may be a key.
    #[test]
    fn the_client_prints_its_origin_and_nothing_else() {
        let client = ChatServer::of(&reqwest::Client::new(), " https://chat.example.com:8443/k-PATHKEY/ ", TOKEN).unwrap();
        assert_eq!(client.origin(), "https://chat.example.com:8443");
        let printed = format!("{client:?}");
        assert!(printed.contains("https://chat.example.com:8443") && !printed.contains("PATHKEY") && !printed.contains(TOKEN), "{printed}");
        let request = client.request(Method::GET, "/v1/capabilities").build().unwrap();
        assert_eq!(request.url().as_str(), "https://chat.example.com:8443/k-PATHKEY/v1/capabilities", "requests keep the path");
        assert_eq!(request.headers()["authorization"], format!("Bearer {TOKEN}"));
    }

    /// The end user's name goes in the header as `encodeURIComponent` writes it.
    #[test]
    fn a_name_is_percent_encoded_as_the_server_reads_it() {
        assert_eq!(encode_name("12000"), "12000");
        assert_eq!(encode_name("a b+c/さ"), "a%20b%2Bc%2F%E3%81%95");
        let client = ChatServer::of(&reqwest::Client::new(), "http://127.0.0.1:1", TOKEN).unwrap();
        let named = for_user(client.request(Method::GET, "/v1/files"), Some("a b")).build().unwrap();
        assert_eq!(named.headers()[END_USER_HEADER], "a%20b");
        let unnamed = for_user(client.request(Method::GET, "/v1/files"), None).build().unwrap();
        assert!(unnamed.headers().get(END_USER_HEADER).is_none());
    }
}
