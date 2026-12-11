//! What a page the server's browser shows with its scripts running (a design as the design
//! area runs it, `browser_preview_html`) loads from the web: the scripts, styles, fonts and
//! pictures of `https:` addresses its policy lets it name (a CDN's library), as the design
//! area's frame in the user's own browser loads them (html-external-scripts-2026-12-11.md).
//!
//! The browser does not fetch them: the page's requests are paused (`Fetch`) and answered by
//! [`answerer`], which fetches each one here and hands it over (`Tab::preview_running`,
//! `Tab::draw_running`). So no cookie of the user's browser (where the user may be logged in)
//! goes with one and none is kept, and each goes through an egress proxy of its own that
//! reaches public addresses on the web's ports only (`EgressClient::public_web`, the guard
//! `http_request` goes through), redirects too, each hop checked again. A navigation, an
//! address that is not `https:` and anything but a `GET` are refused.

use super::tab::{Answered, Answerer, Asked};
use ai_chat_base::egress_proxy::EgressClient;
use bytes::Bytes;
use std::sync::Arc;
use std::time::Duration;

/// The most one load may be (a large library is a few MB).
const MAX_LOAD_BYTES: usize = 16 * 1024 * 1024;
/// How long one load may take, its redirects with it.
const LOAD_WAIT: Duration = Duration::from_secs(20);
/// The most redirects one load follows.
const MAX_REDIRECTS: usize = 5;

/// Whether the page may have `asked` from the web: a `GET` of an `https:` address that is not
/// a page to go to (its policy already holds what kind of thing it may load).
pub fn may_load(asked: &Asked) -> bool {
    asked.method == "GET" && asked.kind != "Document" && is_https(&asked.url)
}

fn is_https(url: &str) -> bool {
    reqwest::Url::parse(url).is_ok_and(|url| url.scheme() == "https" && url.host_str().is_some())
}

/// The answerer of one page shown: its loads go through one egress proxy, started at the first.
pub fn answerer() -> Answerer {
    let egress: Arc<tokio::sync::OnceCell<Option<EgressClient>>> = Arc::default();
    Arc::new(move |asked: Asked| {
        let egress = egress.clone();
        Box::pin(async move {
            if !may_load(&asked) {
                return Answered::Refused;
            }
            let client = egress
                .get_or_init(|| async {
                    EgressClient::public_web()
                        .await
                        .map_err(|error| tracing::warn!(%error, "a preview's loads from the web: the egress proxy did not start"))
                        .ok()
                })
                .await;
            let Some(client) = client else { return Answered::Refused };
            tokio::time::timeout(LOAD_WAIT, load(client.client(), &asked)).await.unwrap_or(Answered::Refused)
        })
    })
}

/// `asked` fetched, its redirects followed while they stay `https:`.
async fn load(client: &reqwest::Client, asked: &Asked) -> Answered {
    // What the answer may depend on: the kinds it is taken in, and the page's origin (`null`: an
    // opaque one), for which a CDN may say whether a font or a module may be used.
    let header = |wanted: &str| asked.headers.iter().find(|(name, _)| name.eq_ignore_ascii_case(wanted)).map(|(_, value)| value.clone());
    let (accept, origin) = (header("accept"), header("origin"));
    let mut url = asked.url.clone();
    for _ in 0..=MAX_REDIRECTS {
        let mut request = client.get(&url).header(reqwest::header::ACCEPT_ENCODING, "identity");
        if let Some(accept) = &accept {
            request = request.header(reqwest::header::ACCEPT, accept);
        }
        if let Some(origin) = &origin {
            request = request.header(reqwest::header::ORIGIN, origin);
        }
        let Ok(mut response) = request.send().await else { return Answered::Refused };
        if response.status().is_redirection() {
            let next = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|location| location.to_str().ok())
                .and_then(|location| response.url().join(location).ok());
            match next {
                Some(next) if is_https(next.as_str()) => {
                    url = next.to_string();
                    continue;
                }
                _ => return Answered::Refused,
            }
        }
        let status = response.status().as_u16();
        let headers = response
            .headers()
            .iter()
            .filter(|(name, _)| passed_on(name.as_str()))
            .filter_map(|(name, value)| value.to_str().ok().map(|value| (name.to_string(), value.to_string())))
            .collect();
        let mut body = Vec::new();
        loop {
            match response.chunk().await {
                Ok(Some(chunk)) if body.len() + chunk.len() <= MAX_LOAD_BYTES => body.extend_from_slice(&chunk),
                Ok(None) => return Answered::Response { status, headers, body: Bytes::from(body) },
                _ => return Answered::Refused,
            }
        }
    }
    Answered::Refused
}

/// Whether a header of the answer goes to the page: not a cookie (the page keeps none), and
/// not what describes the connection rather than the body handed over whole.
fn passed_on(name: &str) -> bool {
    !matches!(
        name.to_ascii_lowercase().as_str(),
        "set-cookie" | "set-cookie2" | "content-encoding" | "content-length" | "transfer-encoding" | "connection" | "keep-alive" | "alt-svc" | "location"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asked(method: &str, url: &str, kind: &str) -> Asked {
        Asked { url: url.to_string(), method: method.to_string(), headers: vec![], kind: kind.to_string() }
    }

    /// html-external-scripts-2026-12-11.md: what a CDN serves a page is loaded; a navigation, plain
    /// http, another scheme and a request that sends something are not.
    #[test]
    fn only_a_get_of_an_https_address_that_is_not_a_page_to_go_to_is_loaded() {
        for (kind, url) in [("Script", "https://cdn.jsdelivr.net/npm/chart.js"), ("Stylesheet", "https://fonts.googleapis.com/css2?family=Noto+Sans+JP"), ("Font", "https://fonts.gstatic.com/s/a.woff2"), ("Image", "HTTPS://example.com/a.png")] {
            assert!(may_load(&asked("GET", url, kind)), "{kind} {url}");
        }
        for (method, url, kind) in [
            ("GET", "https://example.com/next", "Document"),
            ("GET", "http://cdn.example.com/a.js", "Script"),
            ("GET", "//cdn.example.com/a.js", "Script"),
            ("GET", "data:text/javascript,1", "Script"),
            ("POST", "https://example.com/collect", "Fetch"),
        ] {
            assert!(!may_load(&asked(method, url, kind)), "{method} {url} {kind}");
        }
    }

    #[test]
    fn no_cookie_goes_to_the_page() {
        for name in ["Set-Cookie", "set-cookie2", "Content-Length", "Location"] {
            assert!(!passed_on(name), "{name}");
        }
        for name in ["Content-Type", "Access-Control-Allow-Origin", "Cache-Control"] {
            assert!(passed_on(name), "{name}");
        }
    }

    /// A load is refused before anything is asked of the web: the proxy is not even started.
    #[tokio::test]
    async fn a_refused_load_asks_nothing_of_the_web() {
        let answer = answerer();
        assert!(matches!(answer(asked("GET", "http://127.0.0.1:9/a.js", "Script")).await, Answered::Refused));
        assert!(matches!(answer(asked("GET", "https://example.com/", "Document")).await, Answered::Refused));
    }
}
