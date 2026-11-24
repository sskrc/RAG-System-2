//! The WISP door of the in-browser browser (`GET /api/fs/ai/browser/wisp/`,
//! browser-b1a-2026-11-20.md, J10 of ai-chat-move-back-2026-11-20.md).
//!
//! The chat's browser is firefox-wasm running in a page of the user's own
//! browser (`/browser.html`). A page cannot open a TCP connection, so Firefox's
//! network goes through this door: a WebSocket that speaks WISP v1 (the
//! protocol of wisp-js, https://github.com/MercuryWorkshop/wisp-protocol), one
//! TCP stream per WISP stream. TLS ends in the page, so what passes here is
//! ciphertext; what the door decides is *where* a stream may go.
//!
//! A door to the network from a signed-in user's browser is an open proxy
//! into this machine's network unless it is closed on purpose, so:
//!
//! - only a signed-in user (a session): not a worker, not the no-auth
//!   operator (`FS_NO_AUTH_UID`: there the door is shut, whoever reaches the
//!   site would be the one using it), and not another site's page
//!   ([`util::require_same_origin`], the route's layer);
//! - TCP only. A UDP stream is closed (`0x41`);
//! - the destination is judged by the address the name resolves to, every
//!   address of it, and the connection goes to that address and not to the
//!   name again (a name that answers differently the second time does not
//!   get through): loopback, private, link-local, CGNAT, multicast,
//!   unspecified and the other special-purpose ranges are refused
//!   ([`ai_chat_base::egress_proxy::is_public_address`], the same check the
//!   chat's own egress proxy makes);
//! - only the ports of `browser_wisp_ports` (80 and 443);
//! - a user holds at most `browser_wisp_streams_per_user` streams and
//!   [`CONNECTIONS_PER_USER`] sockets open at once;
//! - while the page shows HTML of the conversation (`browser_preview_html`),
//!   the user's network is shut ([`BrowserNetwork`]): no stream opens, and the
//!   ones that were open are closed.

use crate::api::error::AppError;
use crate::api::ApiState;
use crate::common::no_auth::NoAuthBinding;
use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        FromRequestParts, State,
    },
    http::request::Parts,
    response::{IntoResponse, Response},
};
use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::mpsc;

/// What the packets are (WISP v1).
const PACKET_CONNECT: u8 = 0x01;
const PACKET_DATA: u8 = 0x02;
const PACKET_CONTINUE: u8 = 0x03;
const PACKET_CLOSE: u8 = 0x04;

const STREAM_TCP: u8 = 0x01;

/// Why a stream was closed (the codes of the WISP spec).
const CLOSE_VOLUNTARY: u8 = 0x02;
const CLOSE_NETWORK_ERROR: u8 = 0x03;
const CLOSE_INVALID: u8 = 0x41;
const CLOSE_UNREACHABLE: u8 = 0x42;
const CLOSE_TIMEOUT: u8 = 0x43;
const CLOSE_REFUSED: u8 = 0x44;
const CLOSE_BLOCKED: u8 = 0x48;
const CLOSE_THROTTLED: u8 = 0x49;

/// The packets the client may have sent to a stream that the stream has not
/// written yet: the buffer the first CONTINUE promises it.
const STREAM_BUFFER: usize = 128;
/// A WebSocket message the door takes (a DATA packet of 64 KiB and its head).
const MAX_MESSAGE_BYTES: usize = 128 * 1024;
/// What is read from a TCP stream at once.
const READ_CHUNK: usize = 16 * 1024;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// WebSockets one user holds open at once (a tab or two, and a reconnect).
const CONNECTIONS_PER_USER: usize = 4;
/// A hostname is at most this long (DNS).
const MAX_HOST_BYTES: usize = 253;

/// Whose browser has its network shut now.
///
/// `browser_preview_html` opens HTML a tool of the conversation wrote (or a
/// file in it) in the page, and that HTML is the model's: once the conversation
/// has read something, a page that fetches `https://elsewhere/?<what was read>`
/// would carry it out with no card. So the tool shuts the user's network before
/// the page opens it, and only `browser_navigate` (which asks once something was
/// read) opens it again (github-issues-2-13-2026-11-24.md A3). The door has no
/// conversation, so this is per user: a preview in one conversation shuts the
/// browser of another one of the same user's too, until it navigates.
pub struct BrowserNetwork {
    shut: tokio::sync::watch::Sender<HashSet<u32>>,
}

impl Default for BrowserNetwork {
    fn default() -> Self {
        BrowserNetwork { shut: tokio::sync::watch::channel(HashSet::new()).0 }
    }
}

impl BrowserNetwork {
    /// Shuts the user's network: no new stream, and the open ones close.
    pub fn shut(&self, uid: u32) {
        self.shut.send_modify(|shut| {
            shut.insert(uid);
        });
    }

    /// Opens it again.
    pub fn open(&self, uid: u32) {
        self.shut.send_if_modified(|shut| shut.remove(&uid));
    }

    pub fn is_shut(&self, uid: u32) -> bool {
        self.shut.borrow().contains(&uid)
    }

    fn watch(&self) -> tokio::sync::watch::Receiver<HashSet<u32>> {
        self.shut.subscribe()
    }
}

/// What the door counts per user. One per route, handed to the handler as an
/// extension (no static: ApiState is not the place for a door of its own).
#[derive(Default)]
pub struct Holdings {
    users: Mutex<HashMap<u32, Held>>,
}

#[derive(Default, Clone, Copy)]
struct Held {
    connections: usize,
    streams: usize,
}

/// What a user holds, given back when it is dropped.
struct Lease {
    holdings: Arc<Holdings>,
    uid: u32,
}

impl Holdings {
    fn connect(self: &Arc<Self>, uid: u32) -> Option<Lease> {
        let mut users = self.users.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let held = users.entry(uid).or_default();
        if held.connections >= CONNECTIONS_PER_USER {
            return None;
        }
        held.connections += 1;
        Some(Lease { holdings: self.clone(), uid })
    }

    fn open_stream(self: &Arc<Self>, uid: u32, limit: usize) -> Option<StreamLease> {
        let mut users = self.users.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let held = users.entry(uid).or_default();
        if held.streams >= limit {
            return None;
        }
        held.streams += 1;
        Some(StreamLease { holdings: self.clone(), uid })
    }

    fn release(&self, uid: u32, connections: usize, streams: usize) {
        let mut users = self.users.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(held) = users.get_mut(&uid) {
            held.connections = held.connections.saturating_sub(connections);
            held.streams = held.streams.saturating_sub(streams);
            if held.connections == 0 && held.streams == 0 {
                users.remove(&uid);
            }
        }
    }

    #[cfg(test)]
    fn held(&self, uid: u32) -> (usize, usize) {
        let users = self.users.lock().unwrap();
        users.get(&uid).map(|held| (held.connections, held.streams)).unwrap_or((0, 0))
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        self.holdings.release(self.uid, 1, 0);
    }
}

struct StreamLease {
    holdings: Arc<Holdings>,
    uid: u32,
}

impl Drop for StreamLease {
    fn drop(&mut self) {
        self.holdings.release(self.uid, 0, 1);
    }
}

// ----------------------------------------------------------------- packets

/// One WISP packet, as the client sent it.
#[derive(Debug, PartialEq, Eq)]
enum Packet<'a> {
    Connect { stream: u32, kind: u8, port: u16, host: &'a [u8] },
    Data { stream: u32, payload: &'a [u8] },
    Continue { stream: u32 },
    Close { stream: u32 },
}

fn parse(bytes: &[u8]) -> Result<Packet<'_>, &'static str> {
    if bytes.len() < 5 {
        return Err("a packet shorter than its head");
    }
    let stream = u32::from_le_bytes([bytes[1], bytes[2], bytes[3], bytes[4]]);
    let payload = &bytes[5..];
    match bytes[0] {
        PACKET_CONNECT => {
            if payload.len() < 3 {
                return Err("a CONNECT without a destination");
            }
            Ok(Packet::Connect {
                stream,
                kind: payload[0],
                port: u16::from_le_bytes([payload[1], payload[2]]),
                host: &payload[3..],
            })
        }
        PACKET_DATA => Ok(Packet::Data { stream, payload }),
        PACKET_CONTINUE => Ok(Packet::Continue { stream }),
        PACKET_CLOSE => Ok(Packet::Close { stream }),
        _ => Err("an unknown packet type"),
    }
}

fn head(kind: u8, stream: u32, payload_len: usize) -> Vec<u8> {
    let mut packet = Vec::with_capacity(5 + payload_len);
    packet.push(kind);
    packet.extend_from_slice(&stream.to_le_bytes());
    packet
}

fn continue_packet(stream: u32, remaining: usize) -> Vec<u8> {
    let mut packet = head(PACKET_CONTINUE, stream, 4);
    packet.extend_from_slice(&(remaining as u32).to_le_bytes());
    packet
}

fn close_packet(stream: u32, reason: u8) -> Vec<u8> {
    let mut packet = head(PACKET_CLOSE, stream, 1);
    packet.push(reason);
    packet
}

fn data_packet(stream: u32, payload: &[u8]) -> Vec<u8> {
    let mut packet = head(PACKET_DATA, stream, payload.len());
    packet.extend_from_slice(payload);
    packet
}

// ------------------------------------------------------------- destinations

/// The ports of the setting: the ones that read as a port, the rest ignored.
pub fn allowed_ports(names: &str) -> Vec<u16> {
    names
        .split(|ch: char| ch.is_whitespace() || ch == ',')
        .filter_map(|name| name.parse::<u16>().ok())
        .filter(|port| *port != 0)
        .collect()
}

/// What the door decides about where a stream goes.
#[derive(Clone)]
struct Policy {
    ports: Vec<u16>,
    address_allowed: fn(IpAddr) -> bool,
}

impl Policy {
    fn public_web(ports: Vec<u16>) -> Self {
        Policy { ports, address_allowed: ai_chat_base::egress_proxy::is_public_address }
    }

    /// The addresses to connect to for `host:port` (every one of them passed
    /// the check), or the code to close the stream with.
    async fn resolve(&self, host: &[u8], port: u16) -> Result<Vec<SocketAddr>, u8> {
        if !self.ports.contains(&port) {
            return Err(CLOSE_BLOCKED);
        }
        let host = std::str::from_utf8(host).map_err(|_| CLOSE_INVALID)?;
        let host = host.trim_start_matches('[').trim_end_matches(']');
        if host.is_empty() || host.len() > MAX_HOST_BYTES || host.chars().any(|ch| ch.is_control() || ch.is_whitespace() || ch == '/') {
            return Err(CLOSE_INVALID);
        }
        let addresses: Vec<SocketAddr> = match host.parse::<IpAddr>() {
            Ok(ip) => vec![SocketAddr::new(ip, port)],
            Err(_) => tokio::time::timeout(CONNECT_TIMEOUT, tokio::net::lookup_host((host, port)))
                .await
                .map_err(|_| CLOSE_TIMEOUT)?
                .map_err(|_| CLOSE_UNREACHABLE)?
                .collect(),
        };
        if addresses.is_empty() {
            return Err(CLOSE_UNREACHABLE);
        }
        // Every address, not the first: a name that answers with a public
        // and a private address is refused as a whole.
        if addresses.iter().any(|address| !(self.address_allowed)(address.ip())) {
            return Err(CLOSE_BLOCKED);
        }
        Ok(addresses)
    }

    /// An open TCP stream to the destination, connected to the address that
    /// was checked.
    async fn open(&self, host: &[u8], port: u16) -> Result<TcpStream, u8> {
        let addresses = self.resolve(host, port).await?;
        let mut last = CLOSE_UNREACHABLE;
        for address in addresses {
            match tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect(address)).await {
                Ok(Ok(stream)) => return Ok(stream),
                Ok(Err(error)) => {
                    last = if error.kind() == std::io::ErrorKind::ConnectionRefused { CLOSE_REFUSED } else { CLOSE_UNREACHABLE }
                }
                Err(_) => last = CLOSE_TIMEOUT,
            }
        }
        Err(last)
    }
}

// ------------------------------------------------------------------ session

/// What one WISP connection does, apart from the WebSocket it rides on: the
/// packets that come in, the packets that go out. Tested with channels.
async fn run_session(
    uid: u32,
    mut incoming: mpsc::Receiver<Vec<u8>>,
    outgoing: mpsc::Sender<Vec<u8>>,
    policy: Policy,
    holdings: Arc<Holdings>,
    stream_limit: usize,
    network: Arc<BrowserNetwork>,
) {
    let mut shut = network.watch();
    // WISP v1: the server speaks first, with the buffer each stream gets.
    if outgoing.send(continue_packet(0, STREAM_BUFFER)).await.is_err() {
        return;
    }
    let mut streams: HashMap<u32, mpsc::Sender<Vec<u8>>> = HashMap::new();
    let (ended_tx, mut ended_rx) = mpsc::unbounded_channel::<u32>();
    loop {
        tokio::select! {
            packet = incoming.recv() => {
                let Some(packet) = packet else { break };
                match parse(&packet) {
                    Err(_) => break,
                    Ok(Packet::Connect { stream, kind, port, host }) => {
                        if stream == 0 || streams.contains_key(&stream) {
                            let _ = outgoing.send(close_packet(stream, CLOSE_INVALID)).await;
                            continue;
                        }
                        if kind != STREAM_TCP {
                            // UDP is not carried.
                            let _ = outgoing.send(close_packet(stream, CLOSE_INVALID)).await;
                            continue;
                        }
                        if network.is_shut(uid) {
                            let _ = outgoing.send(close_packet(stream, CLOSE_BLOCKED)).await;
                            continue;
                        }
                        let Some(lease) = holdings.open_stream(uid, stream_limit) else {
                            let _ = outgoing.send(close_packet(stream, CLOSE_THROTTLED)).await;
                            continue;
                        };
                        let (to_stream, from_client) = mpsc::channel::<Vec<u8>>(STREAM_BUFFER);
                        let credit = to_stream.downgrade();
                        streams.insert(stream, to_stream);
                        let host = host.to_vec();
                        let policy = policy.clone();
                        let outgoing = outgoing.clone();
                        let ended = ended_tx.clone();
                        tokio::spawn(async move {
                            carry(stream, host, port, policy, from_client, credit, outgoing).await;
                            drop(lease);
                            let _ = ended.send(stream);
                        });
                    }
                    Ok(Packet::Data { stream, payload }) => {
                        let Some(sender) = streams.get(&stream) else { continue };
                        if sender.try_send(payload.to_vec()).is_err() {
                            // More than the buffer that was promised.
                            streams.remove(&stream);
                            let _ = outgoing.send(close_packet(stream, CLOSE_THROTTLED)).await;
                        }
                    }
                    Ok(Packet::Continue { .. }) => {}
                    Ok(Packet::Close { stream }) => {
                        // Dropping the sender ends the writer, which ends the stream.
                        streams.remove(&stream);
                    }
                }
            }
            Some(stream) = ended_rx.recv() => {
                streams.remove(&stream);
            }
            Ok(()) = shut.changed() => {
                // A connection that was open to a site carries no more: its
                // sender is dropped, so its writer ends and the stream closes.
                if shut.borrow_and_update().contains(&uid) {
                    streams.clear();
                }
            }
        }
    }
    // Every stream ends with the connection: the senders are dropped, so
    // each writer ends and its reader is cancelled with it.
    drop(streams);
}

/// One stream: connects, then carries bytes both ways until either end closes.
async fn carry(
    stream: u32,
    host: Vec<u8>,
    port: u16,
    policy: Policy,
    mut from_client: mpsc::Receiver<Vec<u8>>,
    credit: mpsc::WeakSender<Vec<u8>>,
    outgoing: mpsc::Sender<Vec<u8>>,
) {
    let tcp = match policy.open(&host, port).await {
        Ok(tcp) => tcp,
        Err(reason) => {
            let _ = outgoing.send(close_packet(stream, reason)).await;
            return;
        }
    };
    let (mut read, mut write) = tcp.into_split();
    let reader_out = outgoing.clone();
    let mut reader = tokio::spawn(async move {
        let mut buffer = vec![0u8; READ_CHUNK];
        loop {
            match read.read(&mut buffer).await {
                Ok(0) => return CLOSE_VOLUNTARY,
                Ok(n) => {
                    if reader_out.send(data_packet(stream, &buffer[..n])).await.is_err() {
                        return CLOSE_VOLUNTARY;
                    }
                }
                Err(_) => return CLOSE_NETWORK_ERROR,
            }
        }
    });
    let mut reason = CLOSE_VOLUNTARY;
    loop {
        tokio::select! {
            chunk = from_client.recv() => {
                let Some(chunk) = chunk else { break };
                if write.write_all(&chunk).await.is_err() {
                    reason = CLOSE_NETWORK_ERROR;
                    break;
                }
                // The room the client has left for this stream (v1 flow control).
                // The session holds the only strong sender: when it lets go, the
                // stream is over.
                let Some(sender) = credit.upgrade() else { break };
                if outgoing.send(continue_packet(stream, sender.capacity())).await.is_err() {
                    break;
                }
            }
            result = &mut reader => {
                reason = result.unwrap_or(CLOSE_NETWORK_ERROR);
                break;
            }
        }
    }
    reader.abort();
    let _ = write.shutdown().await;
    let _ = outgoing.send(close_packet(stream, reason)).await;
}

// -------------------------------------------------------------------- route

/// Who may use the door: a signed-in user, and nobody when the site runs
/// without sign-in (`NoAuthBinding` is what the no-auth middleware leaves).
pub struct WispCaller(pub u32);

#[axum::async_trait]
impl<S: Send + Sync> FromRequestParts<S> for WispCaller {
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        if parts.extensions.get::<NoAuthBinding>().is_some() {
            return Err(AppError::forbidden("The browser's network is not offered without sign-in").into_response());
        }
        match crate::api::principal::Principal::of(parts) {
            Some(crate::api::principal::Principal::User(uid)) => Ok(WispCaller(uid)),
            Some(crate::api::principal::Principal::Worker) => {
                Err(AppError::forbidden("A worker cannot use the browser's network").into_response())
            }
            None => Err(AppError::new(axum::http::StatusCode::UNAUTHORIZED, "Not signed in").into_response()),
        }
    }
}

/// `GET /api/fs/ai/browser/wisp/`.
pub async fn connect(
    WispCaller(uid): WispCaller,
    State(state): State<Arc<ApiState>>,
    axum::Extension(holdings): axum::Extension<Arc<Holdings>>,
    binding: Option<axum::Extension<crate::services::sessions::SessionBinding>>,
    ws: WebSocketUpgrade,
) -> Response {
    let Some(lease) = holdings.connect(uid) else {
        return AppError::new(axum::http::StatusCode::TOO_MANY_REQUESTS, "Too many browser connections").into_response();
    };
    let settings = state.settings.current();
    let policy = Policy::public_web(allowed_ports(&settings.browser_wisp_ports));
    let stream_limit = settings.browser_wisp_streams_per_user as usize;
    let network = state.app.browser_network.clone();
    ws.max_message_size(MAX_MESSAGE_BYTES)
        .max_frame_size(MAX_MESSAGE_BYTES)
        .on_upgrade(move |socket| {
            // It closes when the login it was opened with ends, as an editing socket does (SC-26):
            // a logout used to leave the browser's network open.
            let ended: std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>> = match binding {
                Some(axum::Extension(binding)) => Box::pin(crate::services::sessions::session_ended(state.app.clone(), binding)),
                None => Box::pin(std::future::pending()),
            };
            serve(socket, uid, policy, holdings, stream_limit, network, lease, ended)
        })
}

async fn serve(
    socket: WebSocket,
    uid: u32,
    policy: Policy,
    holdings: Arc<Holdings>,
    stream_limit: usize,
    network: Arc<BrowserNetwork>,
    lease: Lease,
    ended: impl std::future::Future<Output = ()>,
) {
    use futures::{SinkExt, StreamExt};
    let (mut sink, mut source) = socket.split();
    let (in_tx, in_rx) = mpsc::channel::<Vec<u8>>(STREAM_BUFFER);
    let (out_tx, mut out_rx) = mpsc::channel::<Vec<u8>>(STREAM_BUFFER);
    let session = tokio::spawn(run_session(uid, in_rx, out_tx, policy, holdings, stream_limit, network));
    let reader = async {
        while let Some(Ok(message)) = source.next().await {
            match message {
                Message::Binary(bytes) => {
                    if in_tx.send(bytes).await.is_err() {
                        break;
                    }
                }
                Message::Close(_) => break,
                // Text is not WISP; ping and pong are the socket's own.
                Message::Text(_) => break,
                Message::Ping(_) | Message::Pong(_) => {}
            }
        }
    };
    let writer = async {
        while let Some(packet) = out_rx.recv().await {
            if sink.send(Message::Binary(packet)).await.is_err() {
                break;
            }
        }
    };
    tokio::select! {
        () = reader => {}
        () = writer => {}
        () = ended => {}
    }
    session.abort();
    drop(lease);
}

/// The route, with the door's own counters.
pub fn route() -> axum::routing::MethodRouter<Arc<ApiState>> {
    axum::routing::get(connect)
        .layer(axum::Extension(Arc::new(Holdings::default())))
        .layer(axum::middleware::from_fn(crate::api::util::require_same_origin))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use tower::ServiceExt;

    fn connect_packet(stream: u32, kind: u8, port: u16, host: &str) -> Vec<u8> {
        let mut packet = head(PACKET_CONNECT, stream, 3 + host.len());
        packet.push(kind);
        packet.extend_from_slice(&port.to_le_bytes());
        packet.extend_from_slice(host.as_bytes());
        packet
    }

    fn only_loopback(ip: IpAddr) -> bool {
        ip.is_loopback()
    }

    /// A session with channels in place of the WebSocket.
    fn session(policy: Policy, limit: usize) -> (mpsc::Sender<Vec<u8>>, mpsc::Receiver<Vec<u8>>, Arc<Holdings>) {
        let (to_session, from_session, holdings, _) = session_with_network(policy, limit);
        (to_session, from_session, holdings)
    }

    /// The client's end of a session: what it sends, what it gets, and the door's counters and switch.
    type Session = (mpsc::Sender<Vec<u8>>, mpsc::Receiver<Vec<u8>>, Arc<Holdings>, Arc<BrowserNetwork>);

    fn session_with_network(policy: Policy, limit: usize) -> Session {
        let (in_tx, in_rx) = mpsc::channel(64);
        let (out_tx, out_rx) = mpsc::channel(64);
        let holdings = Arc::new(Holdings::default());
        let network = Arc::new(BrowserNetwork::default());
        tokio::spawn(run_session(7, in_rx, out_tx, policy, holdings.clone(), limit, network.clone()));
        (in_tx, out_rx, holdings, network)
    }

    async fn next(out: &mut mpsc::Receiver<Vec<u8>>) -> Vec<u8> {
        tokio::time::timeout(Duration::from_secs(5), out.recv()).await.expect("a packet in time").expect("the session is open")
    }

    #[test]
    fn packets_round_trip_the_wisp_v1_wire() {
        let connect = connect_packet(5, STREAM_TCP, 443, "example.com");
        assert_eq!(connect[0], 0x01);
        assert_eq!(parse(&connect), Ok(Packet::Connect { stream: 5, kind: 1, port: 443, host: b"example.com" }));
        assert_eq!(parse(&data_packet(9, b"abc")), Ok(Packet::Data { stream: 9, payload: b"abc" }));
        // The first CONTINUE of a v1 server: stream 0, the buffer as u32 little-endian.
        assert_eq!(continue_packet(0, 128), vec![0x03, 0, 0, 0, 0, 128, 0, 0, 0]);
        assert_eq!(close_packet(3, CLOSE_BLOCKED), vec![0x04, 3, 0, 0, 0, 0x48]);
        assert!(parse(&[1, 0, 0]).is_err());
        assert!(parse(&[0x99, 0, 0, 0, 0]).is_err());
        assert!(parse(&[PACKET_CONNECT, 1, 0, 0, 0, 1]).is_err());
    }

    #[test]
    fn the_ports_read_from_the_setting() {
        assert_eq!(allowed_ports("80, 443 x 0 70000"), vec![80, 443]);
    }

    #[tokio::test]
    async fn destinations_that_are_not_the_public_web_are_refused_by_the_address_they_resolve_to() {
        let policy = Policy::public_web(vec![80, 443]);
        for host in [
            "127.0.0.1", "127.1.2.3", "10.0.0.5", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1",
            "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fc00::1", "ff02::1",
            "::ffff:127.0.0.1", "::ffff:10.0.0.1", "[::1]", "64:ff9b::7f00:1", "2002:7f00:1::1",
        ] {
            assert_eq!(policy.resolve(host.as_bytes(), 443).await, Err(CLOSE_BLOCKED), "{host}");
        }
        // The legacy spellings of 127.0.0.1 that a resolver may take: judged by what they resolve to.
        for host in ["0x7f.1", "2130706433", "017700000001"] {
            let got = policy.resolve(host.as_bytes(), 443).await;
            assert!(got.is_err(), "{host} was let through: {got:?}");
        }
    }

    #[tokio::test]
    async fn a_public_address_literal_is_let_through_and_the_ports_are_checked_first() {
        let policy = Policy::public_web(vec![80, 443]);
        assert_eq!(
            policy.resolve(b"93.184.216.34", 443).await.unwrap(),
            vec!["93.184.216.34:443".parse::<SocketAddr>().unwrap()]
        );
        assert_eq!(policy.resolve(b"93.184.216.34", 22).await, Err(CLOSE_BLOCKED));
        assert_eq!(policy.resolve(b"93.184.216.34", 8080).await, Err(CLOSE_BLOCKED));
        // Not a destination at all.
        assert_eq!(policy.resolve(b"", 443).await, Err(CLOSE_INVALID));
        assert_eq!(policy.resolve(b"a b", 443).await, Err(CLOSE_INVALID));
        assert_eq!(policy.resolve(&[0xff, 0xfe], 443).await, Err(CLOSE_INVALID));
        assert_eq!(policy.resolve("a".repeat(300).as_bytes(), 443).await, Err(CLOSE_INVALID));
    }

    #[tokio::test]
    async fn a_session_greets_refuses_udp_and_closed_ports_and_private_addresses() {
        let (to_session, mut from_session, _) = session(Policy::public_web(vec![80, 443]), 8);
        assert_eq!(next(&mut from_session).await, continue_packet(0, STREAM_BUFFER));
        // UDP.
        to_session.send(connect_packet(1, 2, 443, "93.184.216.34")).await.unwrap();
        assert_eq!(next(&mut from_session).await, close_packet(1, CLOSE_INVALID));
        // A port that is not in the list.
        to_session.send(connect_packet(2, STREAM_TCP, 22, "93.184.216.34")).await.unwrap();
        assert_eq!(next(&mut from_session).await, close_packet(2, CLOSE_BLOCKED));
        // The loopback, where this very server and its neighbours are.
        to_session.send(connect_packet(3, STREAM_TCP, 443, "127.0.0.1")).await.unwrap();
        assert_eq!(next(&mut from_session).await, close_packet(3, CLOSE_BLOCKED));
        // Stream 0 is the connection's own.
        to_session.send(connect_packet(0, STREAM_TCP, 443, "93.184.216.34")).await.unwrap();
        assert_eq!(next(&mut from_session).await, close_packet(0, CLOSE_INVALID));
    }

    #[tokio::test]
    async fn a_stream_carries_bytes_both_ways_and_one_user_holds_only_so_many() {
        // A server on the loopback, with a policy that lets the loopback through
        // (the test's own; the door's is `public_web`).
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else { return };
                tokio::spawn(async move {
                    let mut buffer = [0u8; 64];
                    while let Ok(n) = socket.read(&mut buffer).await {
                        if n == 0 || socket.write_all(&buffer[..n]).await.is_err() {
                            return;
                        }
                    }
                });
            }
        });
        let policy = Policy { ports: vec![port], address_allowed: only_loopback };
        let (to_session, mut from_session, holdings) = session(policy, 1);
        assert_eq!(next(&mut from_session).await, continue_packet(0, STREAM_BUFFER));
        to_session.send(connect_packet(1, STREAM_TCP, port, "127.0.0.1")).await.unwrap();
        to_session.send(data_packet(1, b"hello")).await.unwrap();
        let mut echoed = Vec::new();
        let mut continued = false;
        while echoed.len() < 5 {
            let packet = next(&mut from_session).await;
            match parse(&packet).unwrap() {
                Packet::Data { stream: 1, payload } => echoed.extend_from_slice(payload),
                Packet::Continue { stream: 1 } => continued = true,
                other => panic!("unexpected {other:?}"),
            }
        }
        assert_eq!(echoed, b"hello");
        // The second stream is past the user's limit of one.
        to_session.send(connect_packet(2, STREAM_TCP, port, "127.0.0.1")).await.unwrap();
        loop {
            let packet = next(&mut from_session).await;
            match parse(&packet).unwrap() {
                Packet::Continue { .. } => continued = true,
                Packet::Close { stream: 2 } => {
                    assert_eq!(packet, close_packet(2, CLOSE_THROTTLED));
                    break;
                }
                _ => {}
            }
        }
        assert!(continued, "the client was told how much room it has left");
        assert_eq!(holdings.held(7), (0, 1));
        // Closing the stream gives its place back.
        to_session.send(head(PACKET_CLOSE, 1, 1).into_iter().chain([CLOSE_VOLUNTARY]).collect()).await.unwrap();
        for _ in 0..50 {
            if holdings.held(7).1 == 0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert_eq!(holdings.held(7).1, 0);
    }

    /// While a preview is shown the user's network is shut: an open stream is
    /// closed, a new one is refused, and once it is opened again a stream goes
    /// through. Another user's is not touched (github-issues-2-13-2026-11-24.md A3).
    #[tokio::test]
    async fn a_shut_network_closes_open_streams_and_refuses_new_ones() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else { return };
                tokio::spawn(async move {
                    let mut buffer = [0u8; 64];
                    while let Ok(n) = socket.read(&mut buffer).await {
                        if n == 0 || socket.write_all(&buffer[..n]).await.is_err() {
                            return;
                        }
                    }
                });
            }
        });
        let policy = Policy { ports: vec![port], address_allowed: only_loopback };
        let (to_session, mut from_session, _, network) = session_with_network(policy, 8);
        assert_eq!(next(&mut from_session).await, continue_packet(0, STREAM_BUFFER));
        // A stream to a site, carrying.
        to_session.send(connect_packet(1, STREAM_TCP, port, "127.0.0.1")).await.unwrap();
        to_session.send(data_packet(1, b"hi")).await.unwrap();
        loop {
            if let Packet::Data { stream: 1, .. } = parse(&next(&mut from_session).await).unwrap() {
                break;
            }
        }
        // Another user's preview changes nothing here.
        network.shut(8);
        assert!(!network.is_shut(7));
        // This user's preview closes the stream.
        network.shut(7);
        loop {
            if let Packet::Close { stream: 1 } = parse(&next(&mut from_session).await).unwrap() {
                break;
            }
        }
        // And a new one is refused while it is shut.
        to_session.send(connect_packet(2, STREAM_TCP, port, "127.0.0.1")).await.unwrap();
        loop {
            let packet = next(&mut from_session).await;
            if let Packet::Close { stream: 2 } = parse(&packet).unwrap() {
                assert_eq!(packet, close_packet(2, CLOSE_BLOCKED));
                break;
            }
        }
        // `browser_navigate` opens it again.
        network.open(7);
        to_session.send(connect_packet(3, STREAM_TCP, port, "127.0.0.1")).await.unwrap();
        to_session.send(data_packet(3, b"ok")).await.unwrap();
        loop {
            match parse(&next(&mut from_session).await).unwrap() {
                Packet::Data { stream: 3, payload } => {
                    assert_eq!(payload, b"ok");
                    break;
                }
                Packet::Close { stream: 3 } => panic!("the reopened network refused a stream"),
                _ => {}
            }
        }
    }

    #[test]
    fn a_user_holds_only_so_many_sockets() {
        let holdings = Arc::new(Holdings::default());
        let leases: Vec<_> = (0..CONNECTIONS_PER_USER).map(|_| holdings.connect(1).expect("within the limit")).collect();
        assert!(holdings.connect(1).is_none());
        assert!(holdings.connect(2).is_some(), "another user's own count");
        drop(leases);
        assert!(holdings.connect(1).is_some());
    }

    async fn status_of(extensions: impl FnOnce(&mut axum::http::Extensions)) -> StatusCode {
        let mut request = Request::get("/wisp/").body(Body::empty()).unwrap();
        extensions(request.extensions_mut());
        let app = axum::Router::new()
            .route("/wisp/", axum::routing::get(|WispCaller(uid): WispCaller| async move { uid.to_string() }));
        app.oneshot(request).await.unwrap().status()
    }

    #[tokio::test]
    async fn only_a_signed_in_user_may_use_the_door() {
        use crate::api::principal::Principal;
        assert_eq!(status_of(|e| { e.insert(Principal::User(1000)); }).await, StatusCode::OK);
        assert_eq!(status_of(|_| {}).await, StatusCode::UNAUTHORIZED);
        assert_eq!(status_of(|e| { e.insert(Principal::Worker); }).await, StatusCode::FORBIDDEN);
        // The no-auth operator is a user to the middleware, and the door is shut to it.
        let binding = crate::common::no_auth::AuthSwitch::default().binding();
        assert_eq!(
            status_of(|e| {
                e.insert(Principal::User(1000));
                e.insert(binding);
            })
            .await,
            StatusCode::FORBIDDEN
        );
    }
}
