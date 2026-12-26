//! A forward proxy that lets a child process reach the public web and
//! nothing else (security-review-2026-10-06.md SR-23).
//!
//! yt-dlp is handed a URL the model picked. Checking that URL before the
//! start is not enough: yt-dlp follows redirects (to any host and port) and
//! resolves the name again itself, so a public page that answers 302 to
//! `http://127.0.0.1:6333/`, or a name that resolves differently the second
//! time, reached the services on the loopback. Every connection yt-dlp makes
//! goes through here instead (`--proxy`), and each one is checked when it
//! is opened: the port must be one the policy names, the name is resolved
//! here, and the connection goes to the address that was checked.
//!
//! One proxy per child, on an ephemeral loopback port, and it is gone when
//! the handle is dropped. It speaks `CONNECT` (https, and ffmpeg's tunnel)
//! and absolute-form plain HTTP requests, which is what an HTTP client sends
//! to a proxy. A plain HTTP request is sent upstream with `Connection: close`,
//! so a client that reuses the connection for another host does not have its
//! second request delivered to the first one.
//!
//! The proxy has no credential. Another local user who finds the port while
//! a download runs can use it, but only to reach what the policy allows,
//! which is the public web they reach anyway.
//!
//! The chat's model reaches the web through it three times: yt-dlp
//! (`turns::ytdlp` of the server), the harness's own requests (`http_request`,
//! the thumbnails of a search, by [`EgressClient`]), and the stdio MCP
//! servers with `network = true` and the library's HTTP and SSE clients (one proxy on a port
//! the installer's firewall rule names: `confine`, RS5).
//!
//! This began as a copy of `core/src/egress_proxy.rs` of AI-Router's
//! `ai-router-core`, and its policy (`is_public_address`, `EgressPolicy::public_web`, the
//! CONNECT and absolute-form handling) and its tests are still that copy's:
//! `guards.rs` holds the tests to their fingerprints (repo-split-2026-11-02.md,
//! "ずれの恐れがある写し"), and a hole closed in one is a hole in the other. **It is no
//! longer the same file** (RS5): the chat's has `start_on` (a port that is named),
//! `EgressLimits` (connections in all and for each client, the head's time, a
//! tunnel's idle time and lifetime), the lookup of the uid of a client's end
//! (`client_key`, by `sock_diag`) and `relay` (which the tunnel runs through, in place of
//! `copy_bidirectional`, which has no time). AI-Router's copy has none of these; a hole of
//! those kinds closed here is open there until it is copied over.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_util::sync::CancellationToken;

/// The request head a client may send before it is refused.
const MAX_HEAD_BYTES: usize = 16 * 1024;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

/// Whether `ip` is an address on the public internet. Loopback, private,
/// link-local, CGNAT, multicast, documentation and the other special-purpose
/// ranges are not; neither is an IPv6 address that carries one of those
/// IPv4 addresses (`::ffff:127.0.0.1`).
pub fn is_public_address(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, c, _d] = ip.octets();
            !(ip.is_private()
                || ip.is_loopback()
                || ip.is_link_local()
                || ip.is_multicast()
                || ip.is_unspecified()
                || ip.is_broadcast()
                || a == 0
                || a >= 224
                || (a == 100 && (64..=127).contains(&b))
                || (a == 169 && b == 254)
                || (a == 192 && b == 0 && c == 0)
                || (a == 192 && b == 0 && c == 2)
                || (a == 198 && matches!(b, 18 | 19))
                || (a == 198 && b == 51 && c == 100)
                || (a == 203 && b == 0 && c == 113))
        }
        IpAddr::V6(ip) => {
            if let Some(v4) = ip.to_ipv4_mapped() {
                return is_public_address(IpAddr::V4(v4));
            }
            let segments = ip.segments();
            !(ip.is_loopback()
                || ip.is_multicast()
                || ip.is_unspecified()
                // IPv4-compatible (::a.b.c.d, deprecated) and the NAT64
                // prefix 64:ff9b::/96 both carry an IPv4 address.
                || segments[..6].iter().all(|segment| *segment == 0)
                || (segments[0] == 0x0064 && segments[1] == 0xff9b && segments[2..6].iter().all(|s| *s == 0))
                // The other prefixes that carry an IPv4 address through a translation: the
                // local-use NAT64 prefix 64:ff9b:1::/48, 6to4 (2002::/16) and Teredo
                // (2001::/32). A host with a route for one of them reaches a private IPv4
                // address through it (ai-router-security-review-2026-11-01.md RS-19).
                || (segments[0] == 0x0064 && segments[1] == 0xff9b && segments[2] == 0x0001)
                || segments[0] == 0x2002
                || (segments[0] == 0x2001 && segments[1] == 0x0000)
                || (segments[0] & 0xfe00) == 0xfc00
                || (segments[0] & 0xffc0) == 0xfe80
                || (segments[0] & 0xffc0) == 0xfec0
                || (segments[0] == 0x2001 && segments[1] == 0x0db8))
        }
    }
}

/// How much the proxy carries at once and for how long. Without these, a client of
/// the loopback that only opened connections (and held them) used the file
/// descriptors and the CPU of a process that is the chat server (RS5's review:
/// 18,071 descriptors in 27 seconds). The chat's own: AI-Router's copy has none.
#[derive(Clone, Copy, Debug)]
pub struct EgressLimits {
    /// Connections open at once, in all.
    pub connections: usize,
    /// Connections open at once for one client: the uid that owns the client's end
    /// (read from `/proc/net/tcp`), or its address where the uid is not found.
    pub per_client: usize,
    /// A tunnel (or a request in flight) that carries nothing in either direction for this long is ended.
    pub idle: Duration,
    /// And one that has lasted this long is ended, busy or not.
    pub lifetime: Duration,
    /// A client that has not sent the head of its request (its first line and headers) by then is turned away.
    pub head: Duration,
}

impl Default for EgressLimits {
    fn default() -> Self {
        Self { connections: 256, per_client: 64, idle: Duration::from_secs(120), lifetime: Duration::from_secs(3600), head: Duration::from_secs(10) }
    }
}

/// Where the proxy may connect.
#[derive(Clone)]
pub struct EgressPolicy {
    ports: Arc<Vec<u16>>,
    address_allowed: fn(IpAddr) -> bool,
    limits: EgressLimits,
}

/// A client that reaches the web through its own [`EgressProxy`]: every
/// connection it makes (redirects and name lookups included) is checked by
/// `policy` when it is opened, so a request the model composed cannot be
/// pointed at this machine or its network. One per request: the proxy is
/// gone when this is dropped. No token, no cookies, no redirects of its own
/// (the caller follows them, checking each hop).
pub struct EgressClient {
    client: reqwest::Client,
    _proxy: EgressProxy,
}

impl EgressClient {
    /// The client for a request to a URL a model chose: the public web
    /// only ([`EgressPolicy::public_web`]), through a proxy of its own.
    pub async fn public_web() -> Result<Self, String> {
        Self::start(EgressPolicy::public_web()).await
    }

    /// [`Self::public_web`] under another policy (a test that needs the loopback).
    pub async fn start(policy: EgressPolicy) -> Result<Self, String> {
        let proxy = EgressProxy::start(policy)
            .await
            .map_err(|error| format!("failed to start the egress proxy: {error}"))?;
        let client = rag_core::http::proxied_client(&proxy.url())?;
        Ok(Self { client, _proxy: proxy })
    }

    pub fn client(&self) -> &reqwest::Client {
        &self.client
    }
}

impl EgressPolicy {
    /// Public addresses on the web's ports (80, 443).
    pub fn public_web() -> Self {
        Self {
            ports: Arc::new(vec![80, 443]),
            address_allowed: is_public_address,
            limits: EgressLimits::default(),
        }
    }

    /// The same policy under other limits (the tests'; the defaults are the machine's).
    pub fn with_limits(mut self, limits: EgressLimits) -> Self {
        self.limits = limits;
        self
    }

    /// For tests that need the loopback (the public policy refuses it).
    #[cfg(any(test, feature = "test-support"))]
    pub fn custom(ports: Vec<u16>, address_allowed: fn(IpAddr) -> bool) -> Self {
        Self {
            ports: Arc::new(ports),
            address_allowed,
            limits: EgressLimits::default(),
        }
    }

    /// The checked address to connect to for `host:port`, or why not.
    async fn resolve(&self, host: &str, port: u16) -> Result<Vec<SocketAddr>, String> {
        if !self.ports.contains(&port) {
            return Err(format!("port {port} is not allowed"));
        }
        let host = host.trim_start_matches('[').trim_end_matches(']');
        if host.is_empty() {
            return Err("no host".to_string());
        }
        let addresses: Vec<SocketAddr> = match host.parse::<IpAddr>() {
            Ok(ip) => vec![SocketAddr::new(ip, port)],
            Err(_) => tokio::time::timeout(CONNECT_TIMEOUT, tokio::net::lookup_host((host, port)))
                .await
                .map_err(|_| format!("resolving {host} timed out"))?
                .map_err(|_| format!("cannot resolve {host}"))?
                .collect(),
        };
        if addresses.is_empty() {
            return Err(format!("cannot resolve {host}"));
        }
        // Every address, not only the first: a name that resolves to a
        // public and a private address is refused as a whole.
        if let Some(blocked) = addresses
            .iter()
            .find(|address| !(self.address_allowed)(address.ip()))
        {
            return Err(format!("{host} resolves to {} which is not allowed", blocked.ip()));
        }
        Ok(addresses)
    }

    async fn open(&self, host: &str, port: u16) -> Result<TcpStream, String> {
        let addresses = self.resolve(host, port).await?;
        let mut last_error = String::new();
        for address in addresses {
            match tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect(address)).await {
                Ok(Ok(stream)) => return Ok(stream),
                Ok(Err(error)) => last_error = error.to_string(),
                Err(_) => last_error = "connect timed out".to_string(),
            }
        }
        Err(format!("cannot connect to {host}:{port}: {last_error}"))
    }
}

/// How long the proxy waits after a connection it could not take.
const ACCEPT_RETRY: Duration = Duration::from_millis(100);

/// A running proxy. Dropping it stops the listener and every connection
/// it carries.
pub struct EgressProxy {
    address: SocketAddr,
    stop: CancellationToken,
}

impl EgressProxy {
    pub async fn start(policy: EgressPolicy) -> std::io::Result<Self> {
        Self::start_on(policy, 0).await
    }

    /// [`Self::start`] on a loopback port the caller names (`0`: any). For the one
    /// proxy that lives as long as the process and that a firewall rule names
    /// (the MCP servers' and the browsers', `confine`); a port that is taken is an error, not
    /// another port. AI-Router's copy has no such door: the chat's own.
    pub async fn start_on(policy: EgressPolicy, port: u16) -> std::io::Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await?;
        let address = listener.local_addr()?;
        let stop = CancellationToken::new();
        let accepting = stop.clone();
        let open = Arc::new(Open::default());
        tokio::spawn(async move {
            loop {
                let accepted = tokio::select! {
                    _ = accepting.cancelled() => return,
                    accepted = listener.accept() => accepted,
                };
                let (mut client, peer) = match accepted {
                    Ok(accepted) => accepted,
                    // Out of descriptors, `accept` fails again at once: it is waited for, not spun on.
                    Err(error) => {
                        tracing::warn!(%error, "the egress proxy could not take a connection");
                        tokio::select! {
                            _ = accepting.cancelled() => return,
                            _ = tokio::time::sleep(ACCEPT_RETRY) => continue,
                        }
                    }
                };
                // A connection over the limits is turned away at once, before it holds
                // anything: a task, buffers, a descriptor for the upstream.
                let key = client_key(peer, client.local_addr().unwrap_or(peer));
                let Some(held) = open.admit(key, &policy.limits) else {
                    tokio::spawn(async move { refuse(&mut client, "503 Service Unavailable", "too many connections").await });
                    continue;
                };
                let policy = policy.clone();
                let stop = accepting.clone();
                tokio::spawn(async move {
                    let _held = held;
                    tokio::select! {
                        _ = stop.cancelled() => {}
                        _ = serve(client, policy) => {}
                    }
                });
            }
        });
        Ok(Self { address, stop })
    }

    /// What to hand the child (`--proxy`, `http_proxy`).
    pub fn url(&self) -> String {
        format!("http://{}", self.address)
    }
}

impl Drop for EgressProxy {
    fn drop(&mut self) {
        self.stop.cancel();
    }
}

/// The connections open now, in all and for each client.
#[derive(Default)]
struct Open {
    state: std::sync::Mutex<OpenState>,
}

#[derive(Default)]
struct OpenState {
    total: usize,
    by_client: std::collections::HashMap<u64, usize>,
}

/// A place among the open connections, given back when dropped.
struct Held {
    open: Arc<Open>,
    client: u64,
}

impl Open {
    fn admit(self: &Arc<Self>, client: u64, limits: &EgressLimits) -> Option<Held> {
        let mut state = self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let mine = state.by_client.get(&client).copied().unwrap_or(0);
        if state.total >= limits.connections || mine >= limits.per_client {
            return None;
        }
        state.total += 1;
        *state.by_client.entry(client).or_default() += 1;
        Some(Held { open: self.clone(), client })
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        let mut state = self.open.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        state.total = state.total.saturating_sub(1);
        if let Some(count) = state.by_client.get_mut(&self.client) {
            *count = count.saturating_sub(1);
            if *count == 0 {
                state.by_client.remove(&self.client);
            }
        }
    }
}

/// Who a connection is from, for the limit for one client: the uid that owns the client's end of the
/// socket, which the kernel says for one connection by its four-tuple (`NETLINK_SOCK_DIAG`: the
/// `inet_diag` request for the one socket, a lookup in the kernel's hash that costs the same however many
/// sockets there are); where it is not found (a kernel or a container that refuses the request), the
/// client's address. The first version read all of `/proc/net/tcp` at each accept, before it had looked at the limits:
/// one server that made 50,000 connections to somewhere it was refused made that file 7.5 MB and a read of it
/// 119 ms, and the others' requests 599 a second fell to 4 (RS5's second review).
fn client_key(peer: SocketAddr, local: SocketAddr) -> u64 {
    if let Some(uid) = socket_uid(peer, local) {
        return 1 << 40 | u64::from(uid);
    }
    match peer.ip() {
        IpAddr::V4(ip) => u64::from(u32::from(ip)),
        IpAddr::V6(ip) => (((ip.to_bits() >> 64) as u64) ^ (ip.to_bits() as u64)) | (1 << 41),
    }
}

/// `struct inet_diag_sockid`: the four-tuple that names a socket (ports in network order).
#[repr(C)]
struct DiagSocketId {
    source_port: [u8; 2],
    destination_port: [u8; 2],
    source: [u8; 16],
    destination: [u8; 16],
    interface: u32,
    cookie: [u32; 2],
}

/// `struct nlmsghdr` and `struct inet_diag_req_v2`.
#[repr(C)]
struct DiagRequest {
    length: u32,
    kind: u16,
    flags: u16,
    sequence: u32,
    port: u32,
    family: u8,
    protocol: u8,
    extensions: u8,
    pad: u8,
    states: u32,
    id: DiagSocketId,
}

/// The uid that owns the TCP socket whose local end is `source` and remote end `destination`, from the
/// kernel's `sock_diag`, or `None`.
fn socket_uid(source: SocketAddr, destination: SocketAddr) -> Option<u32> {
    const NETLINK_SOCK_DIAG: libc::c_int = 4;
    const SOCK_DIAG_BY_FAMILY: u16 = 20;
    const INET_DIAG_NOCOOKIE: u32 = u32::MAX;
    /// Where `idiag_uid` is in the answer: the `nlmsghdr` (16), `idiag_family` to `idiag_retrans` (4), the
    /// sockid (48), `idiag_expires`, `rqueue`, `wqueue` (12).
    const UID_AT: usize = 16 + 4 + 48 + 12;
    let bytes = |ip: IpAddr| -> [u8; 16] {
        let mut out = [0u8; 16];
        match ip {
            IpAddr::V4(ip) => out[..4].copy_from_slice(&ip.octets()),
            IpAddr::V6(ip) => out = ip.octets(),
        }
        out
    };
    let family = if source.is_ipv4() { libc::AF_INET } else { libc::AF_INET6 };
    if source.is_ipv4() != destination.is_ipv4() {
        return None;
    }
    let request = DiagRequest {
        length: std::mem::size_of::<DiagRequest>() as u32,
        kind: SOCK_DIAG_BY_FAMILY,
        flags: libc::NLM_F_REQUEST as u16,
        sequence: 1,
        port: 0,
        family: family as u8,
        protocol: libc::IPPROTO_TCP as u8,
        extensions: 0,
        pad: 0,
        states: u32::MAX,
        id: DiagSocketId {
            source_port: source.port().to_be_bytes(),
            destination_port: destination.port().to_be_bytes(),
            source: bytes(source.ip()),
            destination: bytes(destination.ip()),
            interface: 0,
            cookie: [INET_DIAG_NOCOOKIE; 2],
        },
    };
    // SAFETY: a socket made, written with a plain struct of the size given, read into a buffer of the size
    // given, and closed here.
    unsafe {
        let socket = libc::socket(libc::AF_NETLINK, libc::SOCK_RAW | libc::SOCK_CLOEXEC, NETLINK_SOCK_DIAG);
        if socket < 0 {
            return None;
        }
        let wait = libc::timeval { tv_sec: 1, tv_usec: 0 };
        libc::setsockopt(socket, libc::SOL_SOCKET, libc::SO_RCVTIMEO, (&wait as *const libc::timeval).cast(), std::mem::size_of::<libc::timeval>() as u32);
        let sent = libc::send(socket, (&request as *const DiagRequest).cast(), std::mem::size_of::<DiagRequest>(), 0);
        let mut answer = [0u8; 512];
        let read = if sent as usize == std::mem::size_of::<DiagRequest>() { libc::recv(socket, answer.as_mut_ptr().cast(), answer.len(), 0) } else { -1 };
        libc::close(socket);
        if read < (UID_AT + 4) as isize {
            return None;
        }
        // An error is an `NLMSG_ERROR` (2), not the answer.
        if u16::from_ne_bytes([answer[4], answer[5]]) != SOCK_DIAG_BY_FAMILY {
            return None;
        }
        Some(u32::from_ne_bytes([answer[UID_AT], answer[UID_AT + 1], answer[UID_AT + 2], answer[UID_AT + 3]]))
    }
}

/// Bytes both ways between the two ends, until either is closed, nothing has moved
/// in either direction for `idle`, or `lifetime` has passed. (`copy_bidirectional`
/// has no time at all: a tunnel nobody uses was held for good.)
async fn relay(client: TcpStream, upstream: TcpStream, limits: EgressLimits) {
    let started = tokio::time::Instant::now();
    let last = Arc::new(std::sync::atomic::AtomicU64::new(0));
    let (mut client_read, mut client_write) = client.into_split();
    let (mut upstream_read, mut upstream_write) = upstream.into_split();
    let up = pump(&mut client_read, &mut upstream_write, &last, started);
    let down = pump(&mut upstream_read, &mut client_write, &last, started);
    let both = async {
        let _ = tokio::join!(up, down);
    };
    let quiet = async {
        let idle = limits.idle.as_millis() as u64;
        loop {
            let since = started.elapsed().as_millis() as u64 - last.load(std::sync::atomic::Ordering::Relaxed).min(started.elapsed().as_millis() as u64);
            if since >= idle {
                return;
            }
            tokio::time::sleep(Duration::from_millis((idle - since).max(1))).await;
        }
    };
    tokio::select! {
        _ = both => {}
        _ = quiet => {}
        _ = tokio::time::sleep(limits.lifetime) => {}
    }
}

async fn pump(
    from: &mut tokio::net::tcp::OwnedReadHalf,
    to: &mut tokio::net::tcp::OwnedWriteHalf,
    last: &std::sync::atomic::AtomicU64,
    started: tokio::time::Instant,
) {
    let mut buffer = vec![0u8; 16 * 1024];
    while let Ok(read) = from.read(&mut buffer).await {
        if read == 0 || to.write_all(&buffer[..read]).await.is_err() {
            break;
        }
        last.store(started.elapsed().as_millis() as u64, std::sync::atomic::Ordering::Relaxed);
    }
    let _ = to.shutdown().await;
}

/// Reads up to the blank line that ends the request head. Returns the head
/// (without the blank line) and any bytes read past it.
async fn read_head(client: &mut TcpStream) -> Option<(String, Vec<u8>)> {
    let mut buffer = Vec::with_capacity(1024);
    let mut chunk = [0u8; 2048];
    loop {
        if let Some(end) = buffer.windows(4).position(|window| window == b"\r\n\r\n") {
            let rest = buffer.split_off(end + 4);
            buffer.truncate(end);
            return String::from_utf8(buffer).ok().map(|head| (head, rest));
        }
        if buffer.len() > MAX_HEAD_BYTES {
            return None;
        }
        let read = client.read(&mut chunk).await.ok()?;
        if read == 0 {
            return None;
        }
        buffer.extend_from_slice(&chunk[..read]);
    }
}

async fn refuse(client: &mut TcpStream, status: &str, reason: &str) {
    let body = format!("{reason}\n");
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = client.write_all(response.as_bytes()).await;
    let _ = client.shutdown().await;
}

/// `host:port` of a CONNECT target (`[v6]:port` too). The port is required.
fn split_authority(authority: &str) -> Option<(&str, u16)> {
    let (host, port) = authority.rsplit_once(':')?;
    let port = port.parse::<u16>().ok()?;
    if host.starts_with('[') != host.ends_with(']') {
        return None;
    }
    Some((host, port))
}

async fn serve(mut client: TcpStream, policy: EgressPolicy) {
    let Ok(Some((head, rest))) = tokio::time::timeout(policy.limits.head, read_head(&mut client)).await
    else {
        refuse(&mut client, "400 Bad Request", "unreadable request").await;
        return;
    };
    let mut lines = head.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split(' ');
    let (Some(method), Some(target), Some(version), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        refuse(&mut client, "400 Bad Request", "malformed request line").await;
        return;
    };

    if method.eq_ignore_ascii_case("CONNECT") {
        let Some((host, port)) = split_authority(target) else {
            refuse(&mut client, "400 Bad Request", "CONNECT needs host:port").await;
            return;
        };
        let mut upstream = match policy.open(host, port).await {
            Ok(upstream) => upstream,
            Err(reason) => {
                tracing::warn!(request = target, %reason, "egress proxy refused a connection");
                refuse(&mut client, "403 Forbidden", &reason).await;
                return;
            }
        };
        if client
            .write_all(b"HTTP/1.1 200 Connection established\r\n\r\n")
            .await
            .is_err()
        {
            return;
        }
        if !rest.is_empty() && upstream.write_all(&rest).await.is_err() {
            return;
        }
        relay(client, upstream, policy.limits).await;
        return;
    }

    // Plain HTTP: the absolute form a client sends to a proxy. https here
    // (instead of CONNECT) is not something a client sends; refuse it.
    let Ok(url) = url::Url::parse(target) else {
        refuse(&mut client, "400 Bad Request", "absolute-form http:// target expected").await;
        return;
    };
    if url.scheme() != "http" || !url.username().is_empty() || url.password().is_some() {
        refuse(&mut client, "400 Bad Request", "absolute-form http:// target expected").await;
        return;
    }
    let (Some(host), Some(port)) = (url.host_str(), url.port_or_known_default()) else {
        refuse(&mut client, "400 Bad Request", "no host").await;
        return;
    };
    let mut upstream = match policy.open(host, port).await {
        Ok(upstream) => upstream,
        Err(reason) => {
            tracing::warn!(request = target, %reason, "egress proxy refused a request");
            refuse(&mut client, "403 Forbidden", &reason).await;
            return;
        }
    };
    let mut origin_form = url.path().to_string();
    if let Some(query) = url.query() {
        origin_form.push('?');
        origin_form.push_str(query);
    }
    let mut forwarded = format!("{method} {origin_form} {version}\r\n");
    for line in lines {
        let name = line.split(':').next().unwrap_or("").trim();
        if ["proxy-connection", "proxy-authorization", "connection", "keep-alive"]
            .iter()
            .any(|hop| name.eq_ignore_ascii_case(hop))
        {
            continue;
        }
        forwarded.push_str(line);
        forwarded.push_str("\r\n");
    }
    forwarded.push_str("Connection: close\r\n\r\n");
    if upstream.write_all(forwarded.as_bytes()).await.is_err() {
        return;
    }
    if !rest.is_empty() && upstream.write_all(&rest).await.is_err() {
        return;
    }
    relay(client, upstream, policy.limits).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn loopback_only(ip: IpAddr) -> bool {
        ip.is_loopback()
    }

    /// A server that answers every request with `response` and counts the
    /// connections it got.
    async fn server(response: &'static str) -> (u16, Arc<std::sync::atomic::AtomicUsize>, Arc<std::sync::Mutex<Vec<String>>>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let heads = Arc::new(std::sync::Mutex::new(Vec::new()));
        let (counted, seen) = (hits.clone(), heads.clone());
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let seen = seen.clone();
                tokio::spawn(async move {
                    if let Some((head, _)) = read_head(&mut stream).await {
                        seen.lock().unwrap().push(head);
                    }
                    let _ = stream.write_all(response.as_bytes()).await;
                    let _ = stream.shutdown().await;
                });
            }
        });
        (port, hits, heads)
    }

    async fn send(proxy: &EgressProxy, request: &str) -> String {
        let mut stream = TcpStream::connect(proxy.address).await.unwrap();
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut response = String::new();
        let _ = tokio::time::timeout(Duration::from_secs(5), stream.read_to_string(&mut response)).await;
        response
    }

    #[test]
    fn only_public_addresses_are_public() {
        for blocked in [
            "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1",
            "0.0.0.0", "224.0.0.1", "::1", "::", "fd00::1", "fe80::1", "::ffff:127.0.0.1",
            "::ffff:10.0.0.1", "::127.0.0.1", "64:ff9b::7f00:1", "2001:db8::1",
            // Translation prefixes that carry a private IPv4 address (RS-19).
            "2002:7f00:1::1", "2002:a00:1::1", "2002:c0a8:101::", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "64:ff9b:1::a00:1", "64:ff9b:1:ffff::1",
        ] {
            assert!(!is_public_address(blocked.parse().unwrap()), "{blocked}");
        }
        for public in ["93.184.216.34", "1.1.1.1", "2606:4700:4700::1111", "::ffff:93.184.216.34", "2001:4860:4860::8888", "2a00:1450:4001::1"] {
            assert!(is_public_address(public.parse().unwrap()), "{public}");
        }
    }

    /// The production policy refuses the loopback, other ports and names
    /// that resolve to the loopback, before connecting anywhere.
    #[tokio::test]
    async fn the_public_policy_refuses_what_is_not_the_public_web() {
        let (port, hits, _) = server("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok").await;
        let proxy = EgressProxy::start(EgressPolicy::public_web()).await.unwrap();
        for request in [
            format!("CONNECT 127.0.0.1:{port} HTTP/1.1\r\nHost: x\r\n\r\n"),
            "CONNECT 127.0.0.1:443 HTTP/1.1\r\n\r\n".to_string(),
            "CONNECT localhost:443 HTTP/1.1\r\n\r\n".to_string(),
            "CONNECT [::1]:443 HTTP/1.1\r\n\r\n".to_string(),
            "CONNECT 10.0.0.1:443 HTTP/1.1\r\n\r\n".to_string(),
            // A public address, but not on the web's ports: refused before
            // any connection is tried.
            "CONNECT 93.184.216.34:6333 HTTP/1.1\r\n\r\n".to_string(),
            format!("GET http://127.0.0.1:{port}/collections HTTP/1.1\r\nHost: x\r\n\r\n"),
            "GET http://localhost/ HTTP/1.1\r\n\r\n".to_string(),
            "GET https://example.com/ HTTP/1.1\r\n\r\n".to_string(),
            "GET /relative HTTP/1.1\r\n\r\n".to_string(),
        ] {
            let response = send(&proxy, &request).await;
            assert!(
                response.starts_with("HTTP/1.1 403") || response.starts_with("HTTP/1.1 400"),
                "{request:?} -> {response:?}"
            );
        }
        assert_eq!(hits.load(std::sync::atomic::Ordering::SeqCst), 0);
    }

    /// What the policy allows goes through: a tunnel, and a plain request
    /// rewritten to the origin form with `Connection: close`.
    #[tokio::test]
    async fn an_allowed_destination_is_carried() {
        let (port, hits, heads) =
            server("HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello").await;
        let proxy = EgressProxy::start(EgressPolicy::custom(vec![port], loopback_only))
            .await
            .unwrap();
        let response = send(
            &proxy,
            &format!("GET http://127.0.0.1:{port}/a/b?c=1 HTTP/1.1\r\nHost: 127.0.0.1\r\nProxy-Connection: keep-alive\r\n\r\n"),
        )
        .await;
        assert!(response.ends_with("hello"), "{response:?}");
        let head = heads.lock().unwrap()[0].clone();
        assert!(head.starts_with("GET /a/b?c=1 HTTP/1.1\r\n"), "{head:?}");
        assert!(head.contains("Connection: close"), "{head:?}");
        assert!(!head.to_ascii_lowercase().contains("proxy-connection"), "{head:?}");

        let mut tunnel = TcpStream::connect(proxy.address).await.unwrap();
        tunnel
            .write_all(format!("CONNECT 127.0.0.1:{port} HTTP/1.1\r\n\r\n").as_bytes())
            .await
            .unwrap();
        let mut established = [0u8; 39];
        tunnel.read_exact(&mut established).await.unwrap();
        assert!(established.starts_with(b"HTTP/1.1 200"));
        tunnel.write_all(b"GET /t HTTP/1.1\r\n\r\n").await.unwrap();
        let mut response = String::new();
        tunnel.read_to_string(&mut response).await.unwrap();
        assert!(response.ends_with("hello"), "{response:?}");
        assert_eq!(hits.load(std::sync::atomic::Ordering::SeqCst), 2);
    }

    /// The case the proxy is for: an allowed page redirects to a service the
    /// policy does not allow. The client follows the redirect; the proxy
    /// refuses it, and the service never sees a request.
    #[tokio::test]
    async fn a_redirect_to_a_refused_destination_does_not_get_through() {
        let (inner_port, inner_hits, _) = server("HTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\nsecret").await;
        let redirect: &'static str = Box::leak(
            format!("HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:{inner_port}/collections\r\nContent-Length: 0\r\n\r\n")
                .into_boxed_str(),
        );
        let (outer_port, outer_hits, _) = server(redirect).await;
        let proxy = EgressProxy::start(EgressPolicy::custom(vec![outer_port], loopback_only))
            .await
            .unwrap();
        let client = reqwest::Client::builder()
            .proxy(reqwest::Proxy::all(proxy.url()).unwrap())
            .build()
            .unwrap();
        let response = client
            .get(format!("http://127.0.0.1:{outer_port}/watch"))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), reqwest::StatusCode::FORBIDDEN);
        assert_eq!(outer_hits.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert_eq!(inner_hits.load(std::sync::atomic::Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn dropping_the_proxy_stops_it() {
        let proxy = EgressProxy::start(EgressPolicy::public_web()).await.unwrap();
        let address = proxy.address;
        drop(proxy);
        // The listener goes with the task; give it a moment.
        for _ in 0..50 {
            if TcpStream::connect(address).await.is_err() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("the proxy still accepts connections");
    }

    /// A client that only opens connections is turned away past the limits, in all and
    /// for one client, and what it held is given back when it lets go; the others are served.
    #[tokio::test]
    async fn connections_past_the_limits_are_turned_away() {
        let limits = EgressLimits { connections: 3, per_client: 2, ..EgressLimits::default() };
        let proxy = EgressProxy::start(EgressPolicy::custom(vec![80], loopback_only).with_limits(limits)).await.unwrap();
        // Two open and silent (each is one client's, as this process's uid): the third is refused.
        let (first, second) = (TcpStream::connect(proxy.address).await.unwrap(), TcpStream::connect(proxy.address).await.unwrap());
        tokio::time::sleep(Duration::from_millis(100)).await;
        let mut third = TcpStream::connect(proxy.address).await.unwrap();
        let mut said = String::new();
        let _ = tokio::time::timeout(Duration::from_secs(3), third.read_to_string(&mut said)).await;
        assert!(said.starts_with("HTTP/1.1 503"), "{said:?}");
        // One that lets go gives its place back.
        drop(first);
        tokio::time::sleep(Duration::from_millis(200)).await;
        let mut again = TcpStream::connect(proxy.address).await.unwrap();
        again.write_all(b"GET /x HTTP/1.1\r\n\r\n").await.unwrap();
        let mut answer = String::new();
        let _ = tokio::time::timeout(Duration::from_secs(3), again.read_to_string(&mut answer)).await;
        assert!(answer.starts_with("HTTP/1.1 400"), "a place that was given back is served: {answer:?}");
        drop(second);
        // The total is its own limit: three clients of three uids would meet it too.
        let state = Open::default();
        let open = Arc::new(state);
        let wide = EgressLimits { connections: 2, per_client: 10, ..EgressLimits::default() };
        let (a, b, c) = (1u64, 2u64, 3u64);
        let (held_a, _held_b) = (open.admit(a, &wide), open.admit(b, &wide));
        assert!(held_a.is_some() && open.admit(c, &wide).is_none(), "the total is bounded");
        drop(held_a);
        assert!(open.admit(c, &wide).is_some(), "and gives its places back");
    }

    /// A tunnel that carries nothing is ended after its idle time, one that is busy is not,
    /// and none lives past its lifetime.
    #[tokio::test]
    async fn a_tunnel_that_is_idle_or_too_old_is_ended() {
        let (port, _, _) = server("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n").await;
        let limits = EgressLimits { idle: Duration::from_millis(400), lifetime: Duration::from_millis(1500), ..EgressLimits::default() };
        let proxy = EgressProxy::start(EgressPolicy::custom(vec![port], loopback_only).with_limits(limits)).await.unwrap();
        let open_tunnel = || async {
            let mut stream = TcpStream::connect(proxy.address).await.unwrap();
            stream.write_all(format!("CONNECT 127.0.0.1:{port} HTTP/1.1\r\n\r\n").as_bytes()).await.unwrap();
            let mut established = [0u8; 39];
            stream.read_exact(&mut established).await.unwrap();
            stream
        };
        // Idle: nothing sent; the proxy closes it (the read ends) well before the lifetime.
        let mut quiet = open_tunnel().await;
        let began = std::time::Instant::now();
        let mut buffer = [0u8; 64];
        let ended = tokio::time::timeout(Duration::from_millis(1200), async {
            // The server above answers once to a head that never comes (its read ends when the tunnel does).
            while quiet.read(&mut buffer).await.unwrap_or(0) > 0 {}
        })
        .await;
        assert!(ended.is_ok() && began.elapsed() < Duration::from_millis(1200), "an idle tunnel is held");
        // Busy: a byte now and then keeps it past the idle time, but not past the lifetime.
        let mut busy = open_tunnel().await;
        let began = std::time::Instant::now();
        let mut closed_at = None;
        for _ in 0..40 {
            tokio::time::sleep(Duration::from_millis(150)).await;
            if busy.write_all(b"x").await.is_err() {
                closed_at = Some(began.elapsed());
                break;
            }
            let mut probe = [0u8; 1];
            if let Ok(Ok(0)) = tokio::time::timeout(Duration::from_millis(5), busy.read(&mut probe)).await {
                closed_at = Some(began.elapsed());
                break;
            }
        }
        let closed_at = closed_at.expect("a tunnel that lasts for ever");
        assert!(closed_at >= Duration::from_millis(1000), "a busy tunnel is ended for being idle: {closed_at:?}");
        assert!(closed_at < Duration::from_millis(3500), "a busy tunnel outlives its lifetime: {closed_at:?}");
    }

    /// RS5's second review (N2): the uid of a client's end is looked up by its four-tuple, and costs the
    /// same however many sockets the machine has. Reading `/proc/net/tcp` at each accept (the first version)
    /// took 119 ms a time at 50,000 lines, and the lookup of one server that made that many
    /// connections slowed everyone's.
    #[test]
    fn a_clients_uid_is_looked_up_by_its_connection_and_costs_the_same_with_a_big_table() {
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let client = std::net::TcpStream::connect(address).unwrap();
        let (accepted, peer) = listener.accept().unwrap();
        // SAFETY: no arguments.
        let me = unsafe { libc::geteuid() };
        assert_eq!(client_key(peer, accepted.local_addr().unwrap()), 1 << 40 | u64::from(me), "the uid of the client's end");
        assert_eq!(socket_uid(peer, accepted.local_addr().unwrap()), Some(me));
        // Not the other end's four-tuple turned round: nothing is found for a connection that is not there.
        assert_eq!(socket_uid("127.0.0.1:1".parse().unwrap(), accepted.local_addr().unwrap()), None);
        drop((client, accepted));
        // A table of many sockets (connections closed at once stay in the table as TIME_WAIT, without
        // taking a descriptor of ours).
        let acceptor = std::thread::spawn({
            let listener = listener.try_clone().unwrap();
            move || while let Ok((stream, _)) = listener.accept() {
                drop(stream);
            }
        });
        for _ in 0..15_000 {
            let _ = std::net::TcpStream::connect(address);
        }
        let lines = std::fs::read_to_string("/proc/net/tcp").map(|table| table.lines().count()).unwrap_or(0);
        assert!(lines > 10_000, "the load is not there to measure against: {lines} lines");
        let client = std::net::TcpStream::connect(address).unwrap();
        let peer = client.local_addr().unwrap();
        let started = std::time::Instant::now();
        for _ in 0..20 {
            assert_eq!(client_key(peer, address), 1 << 40 | u64::from(me));
        }
        let each = started.elapsed() / 20;
        eprintln!("a lookup of one client: {each:?}, with {lines} lines in /proc/net/tcp");
        // The read of the whole table took tens of milliseconds a time here; the lookup microseconds.
        assert!(each < Duration::from_millis(5), "a lookup of one client took {each:?} with {lines} sockets in the table");
        drop(client);
        // The listener goes with the thread's connection attempt that ends it.
        let _ = std::net::TcpStream::connect(address);
        drop(acceptor);
    }

    /// Two uids are counted apart (X: a key that is the same for all, or the uid of the proxy's own end, which
    /// is root's for all of them, would give the limit of one client to everyone together): one uid at its limit is
    /// turned away, another is served. Root only (it takes two uids to be).
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn clients_of_different_uids_are_counted_apart() {
        // SAFETY: no arguments.
        if unsafe { libc::geteuid() } != 0 || !std::path::Path::new("/usr/bin/setpriv").exists() || !std::path::Path::new("/usr/bin/python3").exists() {
            eprintln!("skipped: needs root, setpriv and python3");
            return;
        }
        let limits = EgressLimits { per_client: 2, ..EgressLimits::default() };
        let proxy = EgressProxy::start(EgressPolicy::custom(vec![80], loopback_only).with_limits(limits)).await.unwrap();
        let port = proxy.address.port();
        let as_uid = |uid: u32, script: String| {
            std::process::Command::new("/usr/bin/setpriv")
                .args([&format!("--reuid={uid}"), &format!("--regid={uid}"), "--clear-groups", "--", "/usr/bin/python3", "-c", &script])
                .stdout(std::process::Stdio::piped())
                .spawn()
                .unwrap()
        };
        // Uids of no pool: the installer's rule holds the MCP servers' and the browsers' to their proxies.
        let (a, b) = (3_160_001u32, 3_160_002u32);
        let hold = format!("import socket,time; s=socket.create_connection(('127.0.0.1',{port})); print('connected', flush=True); time.sleep(30)");
        // A client turned away is told 503, or finds the connection reset (the proxy closes without reading the request).
        let probe = format!(
            "import socket\ntry:\n s=socket.create_connection(('127.0.0.1',{port})); s.settimeout(5); s.sendall(b'GET /x HTTP/1.1\\r\\n\\r\\n'); print(s.recv(100).split(b'\\r\\n')[0].decode() or 'HTTP/1.1 503 closed')\nexcept OSError:\n print('HTTP/1.1 503 reset')"
        );
        // Two connections held by a: its limit.
        let mut holders = vec![as_uid(a, hold.clone()), as_uid(a, hold)];
        for holder in &mut holders {
            // Until it says it is connected (a busy machine starts an interpreter slowly).
            let mut line = String::new();
            std::io::BufRead::read_line(&mut std::io::BufReader::new(holder.stdout.as_mut().unwrap()), &mut line).unwrap();
            assert_eq!(line.trim(), "connected");
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
        let answer = |child: std::process::Child| String::from_utf8_lossy(&child.wait_with_output().unwrap().stdout).trim().to_string();
        let third = answer(as_uid(a, probe.clone()));
        assert!(third.starts_with("HTTP/1.1 503"), "a third connection of a uid at its limit was served: {third:?}");
        let other = answer(as_uid(b, probe.clone()));
        assert!(other.starts_with("HTTP/1.1 400"), "another uid was turned away for the first's connections: {other:?}");
        // And root, the proxy's own uid: not counted with either.
        let root = answer(as_uid(0, probe));
        assert!(root.starts_with("HTTP/1.1 400"), "{root:?}");
        for holder in &mut holders {
            let _ = holder.kill();
            let _ = holder.wait();
        }
    }

    /// A client that sends no head is turned away after the head time (10 s in the machine's limits,
    /// not an hour), and the limit is short.
    #[tokio::test]
    async fn a_client_that_sends_no_head_is_turned_away() {
        assert!(EgressLimits::default().head <= Duration::from_secs(15), "the head time is {:?}", EgressLimits::default().head);
        let limits = EgressLimits { head: Duration::from_millis(300), ..EgressLimits::default() };
        let proxy = EgressProxy::start(EgressPolicy::custom(vec![80], loopback_only).with_limits(limits)).await.unwrap();
        let mut stream = TcpStream::connect(proxy.address).await.unwrap();
        let began = std::time::Instant::now();
        let mut said = String::new();
        let _ = tokio::time::timeout(Duration::from_secs(5), stream.read_to_string(&mut said)).await;
        assert!(said.starts_with("HTTP/1.1 400"), "{said:?}");
        assert!(began.elapsed() < Duration::from_secs(2), "{:?}", began.elapsed());
    }

    /// A tunnel that carries data in one direction only (a long download: the client sends nothing) is
    /// not idle: either direction's bytes move the clock.
    #[tokio::test]
    async fn a_tunnel_that_only_carries_a_download_is_not_ended_as_idle() {
        let upstream = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = upstream.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = upstream.accept().await {
                tokio::spawn(async move {
                    // After the proxy's tunnel is up: a byte every 100 ms for 1.5 s, and the client sends nothing.
                    for _ in 0..15 {
                        if stream.write_all(b"d").await.is_err() {
                            return;
                        }
                        tokio::time::sleep(Duration::from_millis(100)).await;
                    }
                });
            }
        });
        let limits = EgressLimits { idle: Duration::from_millis(400), ..EgressLimits::default() };
        let proxy = EgressProxy::start(EgressPolicy::custom(vec![port], loopback_only).with_limits(limits)).await.unwrap();
        let mut stream = TcpStream::connect(proxy.address).await.unwrap();
        stream.write_all(format!("CONNECT 127.0.0.1:{port} HTTP/1.1\r\n\r\n").as_bytes()).await.unwrap();
        let mut established = [0u8; 39];
        stream.read_exact(&mut established).await.unwrap();
        let mut got = 0;
        let mut buffer = [0u8; 16];
        let began = std::time::Instant::now();
        while let Ok(Ok(read)) = tokio::time::timeout(Duration::from_secs(3), stream.read(&mut buffer)).await {
            if read == 0 {
                break;
            }
            got += read;
        }
        assert!(got >= 14, "the download was cut after {got} bytes ({:?}): the clock did not move for what came down", began.elapsed());
    }
}
