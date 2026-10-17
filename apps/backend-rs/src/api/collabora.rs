//! Collabora Online behind the app: `cool.html` fetched from coolwsd and
//! served from the app's own origin (its WebSocket origin and WOPI source
//! rewritten, its CSP kept but framed only by the app), and whether the
//! office server answers. WOPI itself is `api::wopi`.

use crate::api::error::AppError;
use crate::api::ApiState;
use crate::common::env::env_opt_in;
use axum::body::Bytes;
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode, Uri};
use axum::{extract::State, response::IntoResponse, Json};
use std::sync::Arc;

const DEFAULT_COLLABORA_UPSTREAM_BASE_URL: &str = "http://127.0.0.1:9980";

pub async fn get_office_status(State(_state): State<Arc<ApiState>>) -> impl IntoResponse {
    let office_url =
        crate::common::env::env_string("FS_COLLABORA_INTERNAL_URL", "http://127.0.0.1:28080");
    let discovery_url = format!("{}/hosting/discovery", office_url.trim_end_matches('/'));

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()
        .unwrap();

    let (status, error) = match client.get(&discovery_url).send().await {
        Ok(resp) if resp.status().is_success() => ("operational", None),
        Ok(resp)
            if matches!(
                resp.status(),
                StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN
            ) =>
        {
            ("unauthorized", Some(format!("HTTP {}", resp.status())))
        }
        Ok(resp) => ("down", Some(format!("HTTP {}", resp.status()))),
        Err(e) => ("down", Some(e.to_string())),
    };

    Json(serde_json::json!({
        "url": office_url,
        "status": status,
        "error": error
    }))
}

pub async fn proxy_collabora_cool_html(
    method: Method,
    headers: HeaderMap,
    uri: Uri,
    body: Bytes,
) -> impl IntoResponse {
    let wopi_callback_base = crate::common::env::env_optional_string("FS_WOPI_CALLBACK_URL")
        .map(|value| value.trim_end_matches('/').to_string())
        .filter(|value| !value.is_empty());
    let (upstream_query, ws_origin_override) =
        build_upstream_query(uri.query(), wopi_callback_base.as_deref());
    let public_socket_origin = public_socket_origin(ws_origin_override, &headers);

    // Certificate verification for the internal Collabora link stays on by
    // default. It can be relaxed only when the operator explicitly opts in
    // (e.g. a self-signed cert on a trusted localhost link) via
    // FS_COLLABORA_ACCEPT_INVALID_CERTS=1.
    let accept_invalid_certs = env_opt_in("FS_COLLABORA_ACCEPT_INVALID_CERTS");
    let client = match reqwest::Client::builder()
        .danger_accept_invalid_certs(accept_invalid_certs)
        .connect_timeout(std::time::Duration::from_secs(3))
        .timeout(std::time::Duration::from_secs(10))
        .build()
    {
        Ok(client) => client,
        Err(error) => {
            return AppError::internal(format!("Failed to create Collabora client: {}", error))
                .into_response();
        }
    };

    let forwarded_proto = forwarded_proto(&headers);
    let forwarded_host = forwarded_host(&headers);
    let mut response = None;
    let mut attempt_errors: Vec<String> = Vec::new();
    // Transient connect failures happen (nested-container networking, coolwsd
    // mid-restart), so retry each upstream candidate a few times before
    // falling back to the other scheme.
    'candidates: for upstream_base in collabora_upstream_candidates() {
        let upstream_url = if upstream_query.is_empty() {
            format!("{}{}", upstream_base, uri.path())
        } else {
            format!("{}{}?{}", upstream_base, uri.path(), upstream_query)
        };

        for attempt in 0..3u32 {
            if attempt > 0 {
                tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            }

            let mut request = client.request(method.clone(), upstream_url.clone());
            for (name, value) in headers.iter() {
                if should_skip_forwarded_header(name) {
                    continue;
                }
                request = request.header(name, value);
            }
            request = request
                .header(header::HOST, forwarded_host.clone())
                .header("X-Forwarded-Host", forwarded_host.clone())
                .header("X-Forwarded-Proto", forwarded_proto.clone())
                .header(header::ACCEPT_ENCODING, "identity");
            if !body.is_empty() {
                request = request.body(body.to_vec());
            }

            match request.send().await {
                Ok(resp) => {
                    response = Some(resp);
                    break 'candidates;
                }
                Err(error) => {
                    let mut chain = error.to_string();
                    let mut source = std::error::Error::source(&error);
                    while let Some(cause) = source {
                        chain.push_str(": ");
                        chain.push_str(&cause.to_string());
                        source = cause.source();
                    }
                    tracing::warn!(
                        attempt = attempt + 1,
                        upstream = %upstream_base,
                        error = %chain,
                        "Collabora proxy attempt failed"
                    );
                    attempt_errors.push(format!("{} ({})", upstream_base, chain));
                }
            }
        }
    }

    let Some(response) = response else {
        let header_names: Vec<&str> = headers.keys().map(|name| name.as_str()).collect();
        tracing::error!(
            headers = %header_names.join(", "),
            "Collabora proxy: all attempts failed"
        );
        return AppError::new(StatusCode::BAD_GATEWAY, format!(
                "Failed to fetch Collabora HTML: {}",
                attempt_errors.join("; ")
            ))
            .into_response();
    };

    let status = response.status();
    let mut out_headers = cool_html_response_headers(response.headers());

    let mut bytes = match response.bytes().await {
        Ok(bytes) => bytes,
        Err(error) => {
            return AppError::new(StatusCode::BAD_GATEWAY, format!("Failed to read Collabora HTML: {}", error))
                .into_response();
        }
    };

    if let Some(content_type) = out_headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
    {
        if content_type.to_ascii_lowercase().contains("text/html") {
            if let Ok(html) = String::from_utf8(bytes.to_vec()) {
                let rewritten = rewrite_collabora_data_host(&html, &public_socket_origin);
                if rewritten != html {
                    bytes = Bytes::from(rewritten.into_bytes());
                }
            }
        }
    }

    if !out_headers.contains_key(header::CONTENT_TYPE) {
        out_headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/html; charset=utf-8"),
        );
    }

    (status, out_headers, bytes).into_response()
}

/// The headers cool.html goes out with: Collabora's, less the ones the relay
/// re-makes, and its CSP with the framing rule rewritten ([`cool_html_csp`]).
fn cool_html_response_headers(upstream: &HeaderMap) -> HeaderMap {
    let mut out = HeaderMap::new();
    for (name, value) in upstream {
        if should_skip_response_header(name) {
            continue;
        }
        out.append(name.clone(), value.clone());
    }
    let policies: Vec<&str> = upstream
        .get_all(header::CONTENT_SECURITY_POLICY)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .collect();
    for policy in cool_html_csp(&policies) {
        let value = HeaderValue::from_str(&policy)
            .unwrap_or_else(|_| HeaderValue::from_static("frame-ancestors 'self'"));
        out.append(header::CONTENT_SECURITY_POLICY, value);
    }
    out
}

/// cool.html's CSP: each of Collabora's policies with `frame-ancestors` set
/// to `'self'`. Collabora names the hosts that may frame it as it sees them,
/// while the page is always framed by the app on its own origin (everything
/// goes through the single entry point). The rest stays: dropping the whole
/// policy left the client, which runs on the app's origin with its cookies,
/// free to load and send anywhere (security-review-2026-10-06.md SR-14).
/// Without an upstream policy, the framing rule alone.
fn cool_html_csp(upstream: &[&str]) -> Vec<String> {
    const FRAMING: &str = "frame-ancestors 'self'";
    if upstream.is_empty() {
        return vec![FRAMING.to_string()];
    }
    upstream
        .iter()
        .map(|policy| {
            let mut directives: Vec<String> = policy
                .split(';')
                .map(|directive| directive.split_ascii_whitespace().collect::<Vec<_>>().join(" "))
                .filter(|directive| {
                    let name = directive.split(' ').next().unwrap_or("");
                    !name.is_empty() && !name.eq_ignore_ascii_case("frame-ancestors")
                })
                .collect();
            directives.push(FRAMING.to_string());
            directives.join("; ")
        })
        .collect()
}

fn collabora_upstream_candidates() -> Vec<String> {
    let configured = crate::common::env::env_url(
        "FS_COLLABORA_UPSTREAM_URL",
        DEFAULT_COLLABORA_UPSTREAM_BASE_URL,
    );
    upstream_candidates_from(&configured)
}

/// Collabora can terminate TLS itself or run plain HTTP behind the proxy.
/// Try the configured scheme first, then the opposite one so a mismatch in
/// deployment configuration never takes the office feature down.
fn upstream_candidates_from(configured: &str) -> Vec<String> {
    if let Some(rest) = configured.strip_prefix("https://") {
        vec![configured.to_string(), format!("http://{}", rest)]
    } else if let Some(rest) = configured.strip_prefix("http://") {
        vec![configured.to_string(), format!("https://{}", rest)]
    } else {
        vec![configured.to_string()]
    }
}

/// Rebuilds the query string forwarded to Collabora:
/// - strips the app-private `app_ws_origin` parameter and returns its
///   validated value so data-host can be rewritten to the origin the browser
///   actually uses,
/// - rewrites the WOPISrc origin to `wopi_callback_base` (when configured) so
///   Collabora always calls back on a fixed internal URL, independent of the
///   public host name the app is published under.
fn build_upstream_query(
    query: Option<&str>,
    wopi_callback_base: Option<&str>,
) -> (String, Option<String>) {
    let Some(query) = query else {
        return (String::new(), None);
    };

    let mut ws_origin = None;
    let mut serializer = url::form_urlencoded::Serializer::new(String::new());
    for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
        match key.as_ref() {
            "app_ws_origin" => {
                if is_valid_ws_origin(&value) {
                    ws_origin = Some(value.into_owned());
                }
            }
            "WOPISrc" => {
                let rewritten = wopi_callback_base
                    .and_then(|base| rewrite_wopi_src(&value, base))
                    .unwrap_or_else(|| value.into_owned());
                serializer.append_pair("WOPISrc", &rewritten);
            }
            _ => {
                serializer.append_pair(&key, &value);
            }
        }
    }
    (serializer.finish(), ws_origin)
}

fn rewrite_wopi_src(original: &str, callback_base: &str) -> Option<String> {
    let parsed = url::Url::parse(original).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    let mut rewritten = format!("{}{}", callback_base, parsed.path());
    if let Some(query) = parsed.query() {
        rewritten.push('?');
        rewritten.push_str(query);
    }
    Some(rewritten)
}

fn is_valid_ws_origin(value: &str) -> bool {
    let Some(host) = value
        .strip_prefix("wss://")
        .or_else(|| value.strip_prefix("ws://"))
    else {
        return false;
    };
    !host.is_empty()
        && host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '[' | ']' | '_'))
}

/// The WebSocket origin written into cool.html's data-host. The page's own
/// `app_ws_origin` wins (it knows the scheme the browser really uses), but
/// only when it names the host this request came to: the link is
/// unauthenticated, and any other host pointed the Collabora client — which
/// runs in the app's origin — at someone else's server (SR-11). Otherwise
/// the forwarded headers decide.
fn public_socket_origin(app_ws_origin: Option<String>, headers: &HeaderMap) -> String {
    let request_host = forwarded_host(headers);
    app_ws_origin
        .filter(|origin| ws_origin_names_host(origin, &request_host))
        .unwrap_or_else(|| {
            let scheme = if forwarded_proto(headers).eq_ignore_ascii_case("https") {
                "wss"
            } else {
                "ws"
            };
            format!("{scheme}://{request_host}")
        })
}

/// Whether a `ws://` / `wss://` origin's host is `host`, ignoring case and
/// the scheme's default port (a browser leaves it out, a Host header may not).
fn ws_origin_names_host(origin: &str, host: &str) -> bool {
    let (origin_host, default_port) = match origin.strip_prefix("wss://") {
        Some(rest) => (rest, ":443"),
        None => match origin.strip_prefix("ws://") {
            Some(rest) => (rest, ":80"),
            None => return false,
        },
    };
    let normalize = |value: &str| {
        let value = value.to_ascii_lowercase();
        value.strip_suffix(default_port).map(str::to_string).unwrap_or(value)
    };
    !host.is_empty() && normalize(origin_host) == normalize(host)
}

fn forwarded_proto(headers: &HeaderMap) -> String {
    headers
        .get("x-forwarded-proto")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(',').next())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "http".to_string())
}

fn forwarded_host(headers: &HeaderMap) -> String {
    headers
        .get("x-forwarded-host")
        .or_else(|| headers.get(header::HOST))
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(',').next())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "127.0.0.1:28080".to_string())
}

fn rewrite_collabora_data_host(html: &str, public_socket_origin: &str) -> String {
    let Some(attribute_start) = html.find("data-host") else {
        return html.to_string();
    };
    let Some(open_quote_offset) = html[attribute_start..].find('"') else {
        return html.to_string();
    };
    let value_start = attribute_start + open_quote_offset + 1;
    let Some(close_quote_offset) = html[value_start..].find('"') else {
        return html.to_string();
    };
    let value_end = value_start + close_quote_offset;

    let mut rewritten = String::with_capacity(html.len() + public_socket_origin.len());
    rewritten.push_str(&html[..value_start]);
    rewritten.push_str(public_socket_origin);
    rewritten.push_str(&html[value_end..]);
    rewritten
}

fn should_skip_forwarded_header(name: &header::HeaderName) -> bool {
    name == header::HOST
        || name == header::CONTENT_LENGTH
        || name == header::ACCEPT_ENCODING
        || name == header::CONNECTION
        || name == header::UPGRADE
        // Collabora never uses the app's cookies (WOPI auth travels in
        // access_token), and oversized cookie headers (e.g. Authentik
        // sessions, shared per-host across ports) push the request over
        // coolwsd's header size limit, which makes it hang without replying.
        || name == header::COOKIE
        || name.as_str().starts_with("proxy-")
        || name.as_str().starts_with("x-forwarded-")
}

fn should_skip_response_header(name: &header::HeaderName) -> bool {
    name == header::CONTENT_LENGTH
        || name == header::CONTENT_ENCODING
        || name == header::TRANSFER_ENCODING
        || name == header::ETAG
        // Re-made by cool_html_csp, framing rule rewritten.
        || name == header::CONTENT_SECURITY_POLICY
        || name == header::X_FRAME_OPTIONS
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewrites_collabora_data_host_to_public_socket_origin() {
        let html = r#"<!doctype html><html><body>
      data-host = "wss://127.0.0.1:9980"
    </body></html>"#;

        let rewritten = rewrite_collabora_data_host(html, "ws://100.89.33.65:28080");
        assert!(rewritten.contains(r#"data-host = "ws://100.89.33.65:28080""#));
        assert!(!rewritten.contains(r#"wss://127.0.0.1:9980"#));
    }

    #[test]
    fn leaves_html_without_data_host_unchanged() {
        let html = "<html><body>No host here</body></html>";
        assert_eq!(rewrite_collabora_data_host(html, "ws://example.com"), html);
    }

    #[test]
    fn upstream_candidates_fall_back_to_the_other_scheme() {
        assert_eq!(
            upstream_candidates_from("http://127.0.0.1:9980"),
            vec!["http://127.0.0.1:9980", "https://127.0.0.1:9980"]
        );
        assert_eq!(
            upstream_candidates_from("https://127.0.0.1:9980"),
            vec!["https://127.0.0.1:9980", "http://127.0.0.1:9980"]
        );
    }

    #[test]
    fn rewrites_wopi_src_to_callback_base() {
        assert_eq!(
            rewrite_wopi_src(
                "http://100.89.33.65:28080/api/wopi/files/abc-123",
                "http://host.docker.internal:28080"
            )
            .as_deref(),
            Some("http://host.docker.internal:28080/api/wopi/files/abc-123")
        );
        assert_eq!(
            rewrite_wopi_src("not a url", "http://host.docker.internal:28080"),
            None
        );
    }

    #[test]
    fn extracts_ws_origin_and_rewrites_wopi_src_in_query() {
        let query = "WOPISrc=http%3A%2F%2F100.89.33.65%3A28080%2Fapi%2Fwopi%2Ffiles%2Fabc&access_token=tok&lang=ja&app_ws_origin=wss%3A%2F%2Fexample.com%3A8443";
        let (rebuilt, ws_origin) =
            build_upstream_query(Some(query), Some("http://host.docker.internal:28080"));

        assert_eq!(ws_origin.as_deref(), Some("wss://example.com:8443"));
        assert!(!rebuilt.contains("app_ws_origin"));
        assert!(rebuilt.contains(
            "WOPISrc=http%3A%2F%2Fhost.docker.internal%3A28080%2Fapi%2Fwopi%2Ffiles%2Fabc"
        ));
        assert!(rebuilt.contains("access_token=tok"));
        assert!(rebuilt.contains("lang=ja"));
    }

    #[test]
    fn keeps_wopi_src_untouched_without_callback_base() {
        let query = "WOPISrc=http%3A%2F%2Fexample.com%2Fapi%2Fwopi%2Ffiles%2Fabc";
        let (rebuilt, _) = build_upstream_query(Some(query), None);
        assert!(rebuilt.contains("WOPISrc=http%3A%2F%2Fexample.com%2Fapi%2Fwopi%2Ffiles%2Fabc"));
    }

    /// SR-14: Collabora's CSP is kept, with only its framing rule turned to
    /// 'self'; a response without one gets the framing rule alone.
    #[test]
    fn cool_html_keeps_collaboras_csp_but_frames_only_in_the_app() {
        // As coolwsd sends it (dev, 2026-10-06), spacing and trailing `;` too.
        let upstream = "media-src  'self' blob: https://dev.example:8080; object-src  'self'; style-src  'self'; \
            script-src  'self' 'unsafe-eval'; frame-ancestors  dev.example:*; img-src  'self' data: dev.example:*; \
            connect-src  'self' wss://dev.example:8080 https://dev.example:8080; font-src  'self'; default-src  'none'; ";
        let mut headers = HeaderMap::new();
        headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_str(upstream).unwrap());
        headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
        headers.insert(header::CONTENT_LENGTH, HeaderValue::from_static("10992"));
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        let out = cool_html_response_headers(&headers);
        let policies: Vec<&str> =
            out.get_all(header::CONTENT_SECURITY_POLICY).iter().map(|value| value.to_str().unwrap()).collect();
        assert_eq!(policies.len(), 1);
        let policy = policies[0];
        for kept in ["default-src 'none'", "script-src 'self' 'unsafe-eval'", "object-src 'self'", "connect-src 'self' wss://dev.example:8080"] {
            assert!(policy.contains(kept), "{kept} in {policy}");
        }
        assert_eq!(policy.matches("frame-ancestors").count(), 1, "{policy}");
        assert!(policy.ends_with("frame-ancestors 'self'"), "{policy}");
        assert!(out.get(header::X_FRAME_OPTIONS).is_none());
        assert!(out.get(header::CONTENT_LENGTH).is_none());
        assert_eq!(out[header::CACHE_CONTROL], "no-store");

        assert_eq!(cool_html_csp(&[]), vec!["frame-ancestors 'self'".to_string()]);
        assert_eq!(
            cool_html_csp(&["default-src 'none'; Frame-Ancestors https://x"]),
            vec!["default-src 'none'; frame-ancestors 'self'".to_string()]
        );
    }

    /// SR-11: the page's origin is used only when it names the host the
    /// request came to; a link carrying another host gets the request's own.
    #[test]
    fn app_ws_origin_is_used_only_for_the_requests_own_host() {
        let headers = |pairs: &[(&'static str, &str)]| {
            let mut map = HeaderMap::new();
            for (name, value) in pairs {
                map.insert(*name, value.parse().unwrap());
            }
            map
        };
        let behind_caddy = headers(&[
            ("host", "127.0.0.1:3000"),
            ("x-forwarded-host", "files.example.com"),
            ("x-forwarded-proto", "http"),
        ]);
        // An outer TLS proxy: the browser is on https, the forwarded proto says http.
        assert_eq!(
            public_socket_origin(Some("wss://files.example.com".to_string()), &behind_caddy),
            "wss://files.example.com"
        );
        assert_eq!(
            public_socket_origin(Some("wss://FILES.example.com:443".to_string()), &behind_caddy),
            "wss://FILES.example.com:443"
        );
        // Another host is not taken; the request's own is.
        for foreign in ["wss://attacker.example", "wss://files.example.com.attacker.example", "ws://files.example.com:8080"] {
            assert_eq!(
                public_socket_origin(Some(foreign.to_string()), &behind_caddy),
                "ws://files.example.com",
                "{foreign}"
            );
        }
        // Without X-Forwarded-Host, Host is the request's host.
        let direct = headers(&[("host", "100.89.33.65:28080")]);
        assert_eq!(
            public_socket_origin(Some("ws://100.89.33.65:28080".to_string()), &direct),
            "ws://100.89.33.65:28080"
        );
        assert_eq!(
            public_socket_origin(Some("ws://evil.example:28080".to_string()), &direct),
            "ws://100.89.33.65:28080"
        );
        assert_eq!(public_socket_origin(None, &direct), "ws://100.89.33.65:28080");
    }

    #[test]
    fn rejects_malformed_ws_origins() {
        assert!(is_valid_ws_origin("ws://localhost:5173"));
        assert!(is_valid_ws_origin("wss://app.example.com"));
        assert!(!is_valid_ws_origin("https://example.com"));
        assert!(!is_valid_ws_origin("ws://"));
        assert!(!is_valid_ws_origin("wss://evil.com/\"><script>"));
    }
}
