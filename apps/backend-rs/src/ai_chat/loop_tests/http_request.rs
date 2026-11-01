//! The tests of `ai_harness::http_request`, which need the server around them (the stores, the pools,
//! the tree).

#![allow(unused_imports)]
use crate::ai_chat::*;
use rag_core::http::{read_capped, EgressClient};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::{Method, StatusCode};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::egress_proxy::EgressPolicy;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn args(value: Value) -> Value {
        value
    }

    fn parse(value: Value) -> Result<HttpRequest, String> {
        HttpRequest::parse(&args(value), public_url)
    }

    /// The URL rule of the tool: the public web's ports and no private
    /// address written out, whatever the spelling.
    #[test]
    fn the_url_must_name_the_public_web() {
        for refused in [
            "http://127.0.0.1/",
            "http://127.0.0.1:6333/collections",
            "http://localhost:3000/",
            "http://[::1]/",
            "http://[::ffff:127.0.0.1]/",
            "http://10.0.0.5/",
            "http://192.168.1.1/",
            "http://169.254.169.254/latest/meta-data/",
            "http://100.64.0.1/",
            "http://0.0.0.0/",
            // The url crate reads these as 127.0.0.1.
            "http://2130706433/",
            "http://0x7f.1/",
            "http://017700000001/",
            "http://93.184.216.34:8080/",
            "https://example.com:6379/",
            "http://user:pass@example.com/",
            "ftp://example.com/",
            "file:///etc/passwd",
            "gopher://example.com/",
            "example.com/page",
            "//example.com/",
            "-o /tmp/x http://example.com/",
        ] {
            assert!(parse(json!({"url": refused})).is_err(), "{refused}");
        }
        for allowed in ["https://example.com/a?b=c", "http://example.com:80/", "https://example.com:443/", "http://93.184.216.34/", "https://[2606:4700:4700::1111]/"] {
            assert!(parse(json!({"url": allowed})).is_ok(), "{allowed}");
        }
        assert!(parse(json!({})).is_err());
        assert!(parse(json!({"url": format!("https://example.com/{}", "a".repeat(URL_MAX_CHARS))})).is_err());
    }

    #[test]
    fn methods_headers_and_body_are_held() {
        let get = parse(json!({"url": "https://example.com/"})).unwrap();
        assert_eq!(get.method, Method::GET);
        assert!(get.is_read());
        assert_eq!(parse(json!({"url": "https://example.com/", "method": "post", "body": "x"})).unwrap().method, Method::POST);
        assert!(parse(json!({"url": "https://example.com/", "method": "TRACE"})).is_err());
        assert!(parse(json!({"url": "https://example.com/", "method": "CONNECT"})).is_err());
        // A body on a read is an error, not dropped.
        assert!(parse(json!({"url": "https://example.com/", "body": "x"})).is_err());
        assert!(parse(json!({"url": "https://example.com/", "method": "POST", "body": "x".repeat(BODY_MAX_BYTES + 1)})).is_err());
        for name in ["Host", "host", "Cookie", "Proxy-Authorization", "Proxy-Connection", "Content-Length", "Transfer-Encoding", "Connection", "X-Forwarded-For", "X-Internal-Token"] {
            let error = parse(json!({"url": "https://example.com/", "headers": {name: "x"}})).unwrap_err();
            assert!(error.contains(name), "{name}: {error}");
        }
        // Injection through a value or a name.
        assert!(parse(json!({"url": "https://example.com/", "headers": {"X-A": "a\r\nHost: evil"}})).is_err());
        assert!(parse(json!({"url": "https://example.com/", "headers": {"X A": "a"}})).is_err());
        assert!(parse(json!({"url": "https://example.com/", "headers": {"A": "1", "a": "2"}})).is_err());
        assert!(parse(json!({"url": "https://example.com/", "headers": ["A: b"]})).is_err());
        assert!(parse(json!({"url": "https://example.com/", "headers": {"Authorization": "Bearer t", "Accept": "application/json"}})).is_ok());
        assert_eq!(parse(json!({"url": "https://example.com/", "max_bytes": 10_000_000})).unwrap().max_bytes, RESPONSE_MAX_BYTES);
    }

    #[test]
    fn the_admins_list_names_hosts_and_their_subdomains() {
        let list = "example.com, *.docs.example.org  api.test";
        assert!(host_is_allowed("example.com", list));
        assert!(host_is_allowed("EXAMPLE.com.", list));
        assert!(host_is_allowed("a.docs.example.org", list));
        assert!(!host_is_allowed("docs.example.org", list), "a wildcard is the names below");
        assert!(!host_is_allowed("evil-example.com", list));
        assert!(!host_is_allowed("example.com.evil.net", list));
        assert!(!host_is_allowed("sub.example.com", list));
        assert!(!host_is_allowed("", list));
        assert!(!host_is_allowed("example.com", ""));
        assert!(!host_is_allowed("x.example.org", "*."), "an empty suffix names nothing");
    }

    /// Anything but a plain read is a card; a read is one after the
    /// conversation has read something, unless the host is listed.
    #[test]
    fn the_card_rule() {
        let get = parse(json!({"url": "https://example.com/x"})).unwrap();
        let post = parse(json!({"url": "https://example.com/x", "method": "POST"})).unwrap();
        assert!(!needs_card(&get, false, ""));
        assert!(needs_card(&get, true, ""));
        assert!(!needs_card(&get, true, "example.com"));
        assert!(needs_card(&post, false, ""));
        assert!(needs_card(&post, true, "example.com"), "the list is for reads");
        assert!(needs_card(&parse(json!({"url": "https://example.com/", "method": "DELETE"})).unwrap(), false, "example.com"));
    }

    fn call(arguments: Value) -> ToolCall {
        ToolCall { id: "c1".to_string(), name: HTTP_REQUEST_TOOL.to_string(), arguments }
    }

    #[test]
    fn the_card_hides_secret_headers_from_the_screen_and_keeps_them_for_the_run() {
        let policy = ApprovalPolicy::default();
        let arguments = json!({"url": "https://api.example.com/x", "method": "POST", "body": "{}", "headers": {"Authorization": "Bearer SECRET", "X-Api-Key": "K", "Accept": "text/plain"}});
        let card = http_request_confirmation_card(&call(arguments.clone()), 1, false, &["row"], &policy, "").expect("a POST is a card");
        let pending = card.pending_operation.clone().unwrap();
        assert_eq!(pending["kind"], HTTP_REQUEST_KIND);
        // The server runs what it kept: the header whole.
        assert_eq!(pending["arguments"]["arguments"]["headers"]["Authorization"], "Bearer SECRET");
        let shown = pending_for_screen(&pending);
        assert_eq!(shown["arguments"]["arguments"]["headers"]["Authorization"], "***");
        assert_eq!(shown["arguments"]["arguments"]["headers"]["X-Api-Key"], "***");
        assert_eq!(shown["arguments"]["arguments"]["headers"]["Accept"], "text/plain");
        let preview = pending["preview"]["arguments"].as_str().unwrap();
        assert!(!preview.contains("SECRET") && preview.contains("Accept"), "{preview}");
        assert!(!shown.to_string().contains("SECRET"), "{shown}");
        // "Always allow" is for this method and this site.
        let key = pending["approval_key"].as_str().unwrap();
        assert!(key.contains("POST:api.example.com"), "{key}");
        let auto = ApprovalPolicy { full_access: false, auto_kinds: [key.to_string()].into_iter().collect() };
        assert!(http_request_confirmation_card(&call(arguments), 1, false, &["row"], &auto, "").is_none());
        // A call that does not parse is no card; the tool says why.
        assert!(http_request_confirmation_card(&call(json!({"url": "http://127.0.0.1/", "method": "POST"})), 1, false, &["row"], &policy, "").is_none());
        // A read before any read runs; after one it is a card.
        let read = json!({"url": "https://example.com/"});
        assert!(http_request_confirmation_card(&call(read.clone()), 1, false, &["row"], &policy, "").is_none());
        assert!(http_request_confirmation_card(&call(read.clone()), 1, true, &["row"], &policy, "").is_some());
        assert!(http_request_confirmation_card(&call(read), 1, true, &["row"], &policy, "example.com").is_none());
    }

    // --- the wire, against servers on the loopback -------------------------

    /// A server answering by path with (status line, headers, body); it
    /// counts the requests and keeps their heads.
    struct Server {
        port: u16,
        hits: Arc<AtomicUsize>,
        heads: Arc<std::sync::Mutex<Vec<String>>>,
    }

    async fn server(routes: &'static [(&'static str, &'static str)]) -> Server {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let hits = Arc::new(AtomicUsize::new(0));
        let heads = Arc::new(std::sync::Mutex::new(Vec::new()));
        let (counted, seen) = (hits.clone(), heads.clone());
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                counted.fetch_add(1, Ordering::SeqCst);
                let seen = seen.clone();
                tokio::spawn(async move {
                    let mut buffer = vec![0u8; 16 * 1024];
                    let mut read = 0;
                    loop {
                        let Ok(n) = stream.read(&mut buffer[read..]).await else { return };
                        if n == 0 {
                            return;
                        }
                        read += n;
                        if buffer[..read].windows(4).any(|w| w == b"\r\n\r\n") {
                            break;
                        }
                    }
                    let head = String::from_utf8_lossy(&buffer[..read]).to_string();
                    let path = head.split(' ').nth(1).unwrap_or("/").to_string();
                    seen.lock().unwrap().push(head);
                    let response = routes
                        .iter()
                        .find(|(route, _)| *route == path)
                        .map(|(_, response)| *response)
                        .unwrap_or("HTTP/1.1 404 Not Found\r\nContent-Type: text/plain\r\nContent-Length: 2\r\nConnection: close\r\n\r\nno");
                    let _ = stream.write_all(response.as_bytes()).await;
                    let _ = stream.shutdown().await;
                });
            }
        });
        Server { port, hits, heads }
    }

    fn loopback(ip: std::net::IpAddr) -> bool {
        ip.is_loopback()
    }

    /// Any http(s) URL, as the tests' servers are on the loopback; the
    /// proxy's policy is what holds the destination.
    fn any_url(raw: &str) -> Result<url::Url, String> {
        parse_http_url(raw, "url")
    }

    async fn egress(ports: Vec<u16>) -> EgressClient {
        EgressClient::start(EgressPolicy::custom(ports, loopback)).await.unwrap()
    }

    async fn get(egress: &EgressClient, url: &str, extra: Value) -> Result<String, String> {
        let mut arguments = json!({"url": url});
        if let (Some(target), Some(extra)) = (arguments.as_object_mut(), extra.as_object()) {
            target.extend(extra.clone());
        }
        let request = HttpRequest::parse(&arguments, any_url)?;
        fetch(egress, &request, any_url).await
    }

    const TEXT: &str = "HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello";

    #[tokio::test]
    async fn text_is_read_and_a_binary_is_only_named() {
        let server = server(&[
            ("/text", TEXT),
            ("/bin", "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: 4096\r\nConnection: close\r\n\r\nPNGDATA"),
        ])
        .await;
        let egress = egress(vec![server.port]).await;
        let text = get(&egress, &format!("http://127.0.0.1:{}/text", server.port), json!({})).await.unwrap();
        assert!(text.contains("HTTP 200") && text.contains("hello") && text.contains("信頼できないデータ"), "{text}");
        let bin = get(&egress, &format!("http://127.0.0.1:{}/bin", server.port), json!({})).await.unwrap();
        assert!(bin.contains("image/png") && bin.contains("4096") && !bin.contains("PNGDATA"), "{bin}");
        // A name is resolved by the proxy and the connection goes to the address it checked.
        let by_name = get(&egress, &format!("http://localhost:{}/text", server.port), json!({})).await.unwrap();
        assert!(by_name.contains("hello"), "{by_name}");
        let head = server.heads.lock().unwrap()[0].clone();
        assert!(head.to_lowercase().contains("user-agent: rag-system-chat/1") && !head.to_lowercase().contains("cookie"), "{head}");
    }

    #[tokio::test]
    async fn the_response_is_read_to_a_limit() {
        static BIG: std::sync::OnceLock<String> = std::sync::OnceLock::new();
        let big = BIG.get_or_init(|| format!("HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n{}", "z".repeat(3 * 1024)));
        let server = server(Box::leak(Box::new([("/big", big.as_str())]))).await;
        let egress = egress(vec![server.port]).await;
        let text = get(&egress, &format!("http://127.0.0.1:{}/big", server.port), json!({"max_bytes": 1000})).await.unwrap();
        assert!(text.contains("1000 バイトを超えた"), "{text}");
        assert!(text.matches('z').count() <= 1000, "{}", text.matches('z').count());
    }

    /// Headers reach the site; the credential goes only to the origin it was
    /// written for when a redirect leaves it.
    #[tokio::test]
    async fn a_redirect_is_followed_and_keeps_the_credential_at_home() {
        let routes: &'static [(&str, &str)] = Box::leak(Box::new([
            ("/start", "HTTP/1.1 302 Found\r\nLocation: /end\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"),
            ("/end", TEXT),
        ]));
        let server = server(routes).await;
        let egress = egress(vec![server.port]).await;
        let headers = json!({"headers": {"Authorization": "Bearer T", "Accept": "text/plain"}});
        let done = get(&egress, &format!("http://127.0.0.1:{}/start", server.port), headers.clone()).await.unwrap();
        assert!(done.contains("hello") && done.contains("リダイレクト: 1 回"), "{done}");
        let heads = server.heads.lock().unwrap().clone();
        assert_eq!(heads.len(), 2);
        assert!(heads.iter().all(|head| head.to_lowercase().contains("authorization: bearer t")), "same origin keeps it: {heads:?}");

        // To another origin (the same machine under another name) it does not.
        let second = self::server(&[("/end", TEXT)]).await;
        let second_port = second.port;
        let routes: &'static [(&str, &str)] = Box::leak(Box::new([
            ("/hop", &*Box::leak(format!("HTTP/1.1 302 Found\r\nLocation: http://localhost:{second_port}/end\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").into_boxed_str())),
            ("/end", TEXT),
        ]));
        let first = self::server(routes).await;
        let egress = self::egress(vec![first.port, second.port]).await;
        let done = get(&egress, &format!("http://127.0.0.1:{}/hop", first.port), headers).await.unwrap();
        assert!(done.contains("hello"), "{done}");
        let first_head = first.heads.lock().unwrap()[0].to_lowercase();
        let second_head = second.heads.lock().unwrap().iter().find(|head| head.contains("/end")).cloned().unwrap().to_lowercase();
        assert!(first_head.contains("authorization: bearer t"), "{first_head}");
        assert!(!second_head.contains("authorization"), "{second_head}");
        assert!(second_head.contains("accept: text/plain"), "an ordinary header goes on: {second_head}");
    }

    /// A redirect to where the policy does not reach is refused by the proxy,
    /// and a loop of redirects ends.
    #[tokio::test]
    async fn a_redirect_to_a_refused_place_does_not_get_through() {
        let inner = server(&[("/", TEXT)]).await;
        let location = format!("HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:{}/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", inner.port);
        let routes: &'static [(&str, &str)] = Box::leak(Box::new([("/go", &*Box::leak(location.into_boxed_str()))]));
        let outer = server(routes).await;
        // Only the outer port is open to the proxy.
        let egress = egress(vec![outer.port]).await;
        let result = get(&egress, &format!("http://127.0.0.1:{}/go", outer.port), json!({})).await;
        let text = result.unwrap_or_else(|error| error);
        assert_eq!(inner.hits.load(Ordering::SeqCst), 0, "the redirect did not reach it: {text}");
        assert!(text.contains("403") || text.contains("接続できません") || text.contains("not allowed"), "{text}");

        let looping: &'static [(&str, &str)] = Box::leak(Box::new([(
            "/loop",
            "HTTP/1.1 302 Found\r\nLocation: /loop\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        )]));
        let looped = server(looping).await;
        let egress = self::egress(vec![looped.port]).await;
        let error = get(&egress, &format!("http://127.0.0.1:{}/loop", looped.port), json!({})).await.unwrap_err();
        assert!(error.contains("リダイレクト"), "{error}");
        assert_eq!(looped.hits.load(Ordering::SeqCst), MAX_REDIRECTS + 1);
    }

    /// A request with a body is not sent on to where a redirect points.
    #[tokio::test]
    async fn a_post_is_not_redirected() {
        let target = server(&[("/end", TEXT)]).await;
        let location = format!("HTTP/1.1 307 Temporary Redirect\r\nLocation: http://127.0.0.1:{}/end\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", target.port);
        let routes: &'static [(&str, &str)] = Box::leak(Box::new([("/form", &*Box::leak(location.into_boxed_str()))]));
        let origin = server(routes).await;
        let egress = egress(vec![origin.port, target.port]).await;
        let request = HttpRequest::parse(&json!({"url": format!("http://127.0.0.1:{}/form", origin.port), "method": "POST", "body": "secret=1"}), any_url).unwrap();
        let text = fetch(&egress, &request, any_url).await.unwrap();
        assert!(text.contains("HTTP 307") && text.contains("Location:"), "{text}");
        assert_eq!(target.hits.load(Ordering::SeqCst), 0);
        let head = origin.heads.lock().unwrap()[0].clone();
        assert!(head.starts_with("POST /form"), "{head}");
    }

    /// The production policy: this machine and its neighbours are not on the
    /// web, whatever name or port is used, and nothing is connected to.
    #[tokio::test]
    async fn the_public_policy_keeps_the_request_off_this_machine() {
        let local = server(&[("/", TEXT), ("/x", TEXT)]).await;
        let egress = EgressClient::start(EgressPolicy::public_web()).await.unwrap();
        // The URL rule stops what is written out; the proxy stops a name.
        for name in ["localhost", "localhost.localdomain"] {
            let request = HttpRequest::parse(&json!({"url": format!("http://{name}/")}), public_url).unwrap();
            let text = fetch(&egress, &request, public_url).await.unwrap_or_else(|error| error);
            assert!(!text.contains("hello"), "{name}: {text}");
        }
        let request = HttpRequest::parse(&json!({"url": "https://localhost/"}), public_url).unwrap();
        assert!(fetch(&egress, &request, public_url).await.is_err());
        // A redirect to a private address is stopped before the request is made.
        assert!(public_url(&format!("http://127.0.0.1:{}/x", local.port)).is_err());
        assert!(public_url("http://169.254.169.254/latest/meta-data/").is_err());
        assert_eq!(local.hits.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn the_tool_is_off_until_the_admin_turns_it_on() {
        let state = crate::api::test_support::test_chat();
        let error = run_http_request(&state, &json!({"url": "https://example.com/"}), "c", 1).await.unwrap_err();
        assert!(error.contains("無効"), "{error}");
        let mut config = state.app.settings.stored();
        config.ai_chat_http_request_enabled = Some(true);
        state.app.settings.save(&config).unwrap();
        // On: a private address is still refused, before any connection.
        let error = run_http_request(&state, &json!({"url": "http://127.0.0.1:8080/"}), "c", 1).await.unwrap_err();
        assert!(error.contains("http_request"), "{error}");
    }
}
