//! The gate in front of work that holds a lot in memory, on the CPU or on a
//! blocking thread for one request: an archive entry decompressed for a
//! preview, an archive listing, a user's SQLite file read for one, a whole
//! share's photos counted per person, a ZIP built and streamed out
//! (security-review-2026-10-07.md SC-2, SC-7, SC-10; security-review-2026-10-10.md
//! SD-1, SD-3, SD-6, SD-8).
//!
//! Each of those already has a limit of its own (an archive entry is at most
//! `FS_ARCHIVE_EXTRACT_MAX_BYTES`). What they lacked was a limit on how many
//! run together: some are reachable from a share link without an account, and
//! parallel requests multiplied the per-request limit until the backend -
//! the web API, WebDAV and FUSE in one process - ran out of memory.
//!
//! A request waits for a slot at most [`WAIT`] and is then turned away with
//! 503 ([`busy`]), so a flood queues briefly instead of piling up.
//!
//! Two more limits close what a slot count alone leaves open:
//!
//! - **Who holds the slots.** A slot counts against the requester's address
//!   and, on a public share, the share too, so one visitor (or one link) cannot
//!   take the whole gate. A requester over its own limit waits for its own
//!   earlier requests to finish (a page that asks for three things at once is
//!   served, one after another), holding none of the gate meanwhile, and is
//!   turned away with the rest after [`WAIT`]. The requester comes from the request through a
//!   task-local ([`with_requester`]), set by the layers that know the address
//!   and the share, so the handlers that call [`enter`] do not each pass it on.
//! - **How long a slot is held for a reader that does not read.** A thread
//!   that streams bytes out used to wait on a full channel for as long as the
//!   client kept the connection open. [`Outlet`] gives up when nothing is
//!   taken for [`stall_limit`], ends the stream with an error (a short body
//!   must not look finished) and the thread returns its slot.
//!
//! A slot is moved into the blocking thread that holds the memory, so it is
//! held until that thread ends, however the request ends.

use std::collections::HashMap;
use std::future::Future;
use std::io;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::task::{Context, Poll};
use std::time::Duration;

use tokio::sync::{OwnedSemaphorePermit, Semaphore};

const DEFAULT_SLOTS: usize = 4;
const DEFAULT_PER_SOURCE: usize = 2;
const DEFAULT_STREAM_SLOTS: usize = 16;
const DEFAULT_STALL_SECS: u64 = 120;
const WAIT: Duration = Duration::from_secs(10);

/// Which gate: the heavy reads (a few at a time, each holding memory), or the
/// long streams (a ZIP built as it is sent, which may run for hours for a
/// big folder and so cannot share a few slots with the short reads).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lane {
    Read,
    Stream,
}

/// Who is asking, for the limits that keep one requester from taking the
/// whole gate.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Requester {
    /// The client address (an IPv6 one cut to its /64: a visitor owns the
    /// whole range, so a fresh address in it is not a fresh requester).
    source: String,
    /// The public share the request came in through.
    share: Option<ShareKey>,
}

/// The key a share is counted under. The layer sets it from the path as it
/// was written, before any handler has looked the share up; the lookup then
/// sets it to the token the share is stored under ([`settle_share`]). A path
/// can spell one token in many ways (`%30` for `0`), and the stored token is
/// the one thing they have in common. The cell is shared by every clone of
/// the requester, so the rest of the request counts under the stored token.
#[derive(Clone, Default)]
struct ShareKey(Arc<Mutex<String>>);

impl ShareKey {
    fn new(token: &str) -> Self {
        Self(Arc::new(Mutex::new(token.to_string())))
    }

    fn get(&self) -> String {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
    }

    fn set(&self, token: &str) {
        *self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = token.to_string();
    }
}

impl std::fmt::Debug for ShareKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.get().fmt(f)
    }
}

impl PartialEq for ShareKey {
    fn eq(&self, other: &Self) -> bool {
        self.get() == other.get()
    }
}

impl Eq for ShareKey {}

impl Requester {
    pub fn from_address(address: &str) -> Self {
        Self { source: source_key(address), share: None }
    }

    pub fn in_share(mut self, token: &str) -> Self {
        self.share = Some(ShareKey::new(token));
        self
    }
}

/// Count the request being served under `token`, the token a share is stored
/// under, in place of the spelling its path used. Called by what looks a
/// public share up; outside a share route it does nothing.
pub fn settle_share(token: &str) {
    let _ = REQUESTER.try_with(|requester| {
        if let Some(key) = &requester.share {
            key.set(token);
        }
    });
}

pub(crate) fn source_key(address: &str) -> String {
    match address.trim().parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V6(v6)) => {
            let mut octets = v6.octets();
            octets[8..].fill(0);
            format!("{}/64", std::net::Ipv6Addr::from(octets))
        }
        Ok(ip) => ip.to_string(),
        Err(_) => address.trim().chars().take(64).collect(),
    }
}

tokio::task_local! {
    static REQUESTER: Requester;
}

/// Run `work` as `requester`: every [`enter`] inside it counts against that
/// requester.
pub async fn with_requester<F: Future>(requester: Requester, work: F) -> F::Output {
    REQUESTER.scope(requester, work).await
}

/// The requester of the request being served; one nobody can tell from any
/// other ("unknown") outside a request.
pub fn current_requester() -> Requester {
    REQUESTER.try_with(Clone::clone).unwrap_or_else(|_| Requester::from_address("unknown"))
}

#[derive(Default)]
struct Held {
    sources: HashMap<String, usize>,
    shares: HashMap<String, usize>,
}

struct Gate {
    slots: Arc<Semaphore>,
    per_source: usize,
    per_share: usize,
    held: Arc<Mutex<Held>>,
    /// Woken when a claim is given back, for the requests waiting on their own
    /// limit.
    released: Arc<tokio::sync::Notify>,
}

impl Gate {
    fn new(slots: usize, per_source: usize, per_share: usize) -> Self {
        Self {
            slots: Arc::new(Semaphore::new(slots)),
            per_source,
            per_share,
            held: Arc::default(),
            released: Arc::default(),
        }
    }

    /// Count a slot against `requester`, or `None` when it is over a limit.
    fn claim(&self, requester: &Requester) -> Option<Claim> {
        let mut held = self.held.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if held.sources.get(&requester.source).copied().unwrap_or(0) >= self.per_source {
            return None;
        }
        // The key as it stands now, kept with the claim: the share is given
        // back under the key it was counted under.
        let share = requester.share.as_ref().map(ShareKey::get);
        if let Some(share) = &share {
            if held.shares.get(share).copied().unwrap_or(0) >= self.per_share {
                return None;
            }
        }
        *held.sources.entry(requester.source.clone()).or_default() += 1;
        if let Some(share) = &share {
            *held.shares.entry(share.clone()).or_default() += 1;
        }
        Some(Claim {
            held: self.held.clone(),
            released: self.released.clone(),
            source: requester.source.clone(),
            share,
        })
    }
}

/// A slot counted against its requester, uncounted when dropped.
struct Claim {
    held: Arc<Mutex<Held>>,
    released: Arc<tokio::sync::Notify>,
    source: String,
    share: Option<String>,
}

impl Drop for Claim {
    fn drop(&mut self) {
        let mut held = self.held.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        fn release(map: &mut HashMap<String, usize>, key: &str) {
            if let Some(count) = map.get_mut(key) {
                *count -= 1;
                if *count == 0 {
                    map.remove(key);
                }
            }
        }
        release(&mut held.sources, &self.source);
        if let Some(share) = &self.share {
            release(&mut held.shares, share);
        }
        drop(held);
        self.released.notify_waiters();
    }
}

fn gate(lane: Lane) -> &'static Gate {
    static READ: OnceLock<Gate> = OnceLock::new();
    static STREAM: OnceLock<Gate> = OnceLock::new();
    match lane {
        Lane::Read => READ.get_or_init(|| {
            let slots = crate::common::env::env_positive_usize("FS_HEAVY_READ_SLOTS", DEFAULT_SLOTS);
            let per_source = crate::common::env::env_positive_usize(
                "FS_HEAVY_READ_PER_SOURCE",
                DEFAULT_PER_SOURCE,
            );
            read_gate(slots, per_source)
        }),
        Lane::Stream => STREAM.get_or_init(|| {
            stream_gate(crate::common::env::env_positive_usize("FS_ZIP_STREAM_SLOTS", DEFAULT_STREAM_SLOTS))
        }),
    }
}

/// One requester takes at most `per_source` of the slots but never all of
/// them (while there is more than one), and one share a little more than
/// that, since many visitors come through it.
fn read_gate(slots: usize, per_source: usize) -> Gate {
    let most = slots.saturating_sub(1).max(1);
    let per_source = per_source.min(most);
    Gate::new(slots, per_source, (per_source + 1).min(most))
}

fn stream_gate(slots: usize) -> Gate {
    Gate::new(slots, (slots / 4).max(1), (slots / 2).max(1))
}

/// One slot, held until dropped. Move it into whatever holds the memory - the
/// blocking task, the stream that sends the bytes - so the slot is held for as
/// long as the memory is.
#[must_use = "the slot is given back as soon as this is dropped"]
pub struct HeavyRead {
    _permit: OwnedSemaphorePermit,
    _claim: Claim,
}

/// A heavy-read slot for the request being served, or `None` when none came
/// free in time or the requester holds its share already.
pub async fn enter() -> Option<HeavyRead> {
    enter_within(gate(Lane::Read), &current_requester(), WAIT).await
}

/// A slot of the stream lane, for a thread that sends a long body out.
pub async fn enter_stream() -> Option<HeavyRead> {
    enter_within(gate(Lane::Stream), &current_requester(), WAIT).await
}

async fn enter_within(gate: &Gate, requester: &Requester, wait: Duration) -> Option<HeavyRead> {
    let deadline = tokio::time::Instant::now() + wait;
    // The requester's own limit first, so what it has waiting for the gate
    // never exceeds what it may hold; and while it is over that limit it holds
    // nothing of the gate.
    let claim = loop {
        let released = gate.released.notified();
        tokio::pin!(released);
        // Registered before the check, so a claim given back in between is not
        // missed.
        released.as_mut().enable();
        if let Some(claim) = gate.claim(requester) {
            break claim;
        }
        tokio::time::timeout_at(deadline, released).await.ok()?;
    };
    match tokio::time::timeout_at(deadline, gate.slots.clone().acquire_owned()).await {
        Ok(Ok(permit)) => Some(HeavyRead { _permit: permit, _claim: claim }),
        _ => None,
    }
}

/// The answer when [`enter`] gave no slot.
pub fn busy() -> axum::response::Response {
    use axum::response::IntoResponse;
    (
        axum::http::StatusCode::SERVICE_UNAVAILABLE,
        [(axum::http::header::RETRY_AFTER, "5")],
        "Too many large reads at once; try again shortly",
    )
        .into_response()
}

/// The share a request came in through, from the path of a public share route
/// (`/api/v1/public/shares/<token>/...`).
fn share_token_of(path: &str) -> Option<&str> {
    path.strip_prefix("/api/v1/public/shares/")?.split('/').next().filter(|token| !token.is_empty())
}

/// Layer for the public share routes: the requests inside count against
/// their share as well as their address.
pub async fn share_requester_scope(
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    match share_token_of(request.uri().path()).map(str::to_string) {
        Some(token) => with_requester(current_requester().in_share(&token), next.run(request)).await,
        None => next.run(request).await,
    }
}

// ---------------------------------------------------------------------------
// A body sent out of a blocking thread to a client that may not read it.

/// How long a send may wait for the client to take something before the
/// client counts as not reading (`FS_STREAM_STALL_SECS`).
pub fn stall_limit() -> Duration {
    Duration::from_secs(crate::common::env::env_positive_u64("FS_STREAM_STALL_SECS", DEFAULT_STALL_SECS))
}

/// How a send ended.
#[derive(Debug, PartialEq, Eq)]
pub enum Sent {
    Taken,
    /// The client went away.
    Gone,
    /// The client stayed but took nothing for the whole stall limit.
    Stalled,
}

/// The sending end of a body's channel, for the blocking thread that builds
/// the body. `blocking_send` waited for as long as the connection stayed
/// open; [`Outlet::send`] waits at most the stall limit.
#[derive(Clone)]
pub struct Outlet {
    tx: tokio::sync::mpsc::Sender<io::Result<bytes::Bytes>>,
    stalled: Arc<AtomicBool>,
    stall: Duration,
}

/// A channel for a streamed body: the [`Outlet`] for the thread, the stream
/// for the response. A stalled outlet ends the stream with an error, so the
/// connection is cut rather than closed as if the body were whole.
pub fn outlet(capacity: usize, stall: Duration) -> (Outlet, OutletStream) {
    let (tx, rx) = tokio::sync::mpsc::channel(capacity);
    let stalled = Arc::new(AtomicBool::new(false));
    (
        Outlet { tx, stalled: stalled.clone(), stall },
        OutletStream { rx, stalled, reported: false },
    )
}

impl Outlet {
    pub fn send(&self, chunk: bytes::Bytes) -> Sent {
        self.send_item(Ok(chunk))
    }

    /// End the body with `error`, if the client is still taking things.
    pub fn send_error(&self, error: io::Error) -> Sent {
        self.send_item(Err(error))
    }

    /// Whether the client has gone away (nothing more will be taken).
    pub fn is_gone(&self) -> bool {
        self.tx.is_closed()
    }

    /// Whether a send gave up on a client that took nothing: the body already
    /// ends in an error, and the channel is full, so nothing more is sent.
    pub fn is_stalled(&self) -> bool {
        self.stalled.load(Ordering::SeqCst)
    }

    fn send_item(&self, item: io::Result<bytes::Bytes>) -> Sent {
        let sent = send_within(&self.tx, item, self.stall);
        if sent == Sent::Stalled {
            self.stalled.store(true, Ordering::SeqCst);
        }
        sent
    }
}

/// `tx.send(value)` from a blocking thread, giving up after `stall`.
pub fn send_within<T>(tx: &tokio::sync::mpsc::Sender<T>, value: T, stall: Duration) -> Sent {
    use tokio::sync::mpsc::error::{SendTimeoutError, TrySendError};
    let value = match tx.try_send(value) {
        Ok(()) => return Sent::Taken,
        Err(TrySendError::Closed(_)) => return Sent::Gone,
        Err(TrySendError::Full(value)) => value,
    };
    // On a runtime's blocking thread: wait for room with a timer, woken as
    // soon as the client takes a chunk. Off one (a plain thread), poll.
    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        return match handle.block_on(tx.send_timeout(value, stall)) {
            Ok(()) => Sent::Taken,
            Err(SendTimeoutError::Closed(_)) => Sent::Gone,
            Err(SendTimeoutError::Timeout(_)) => Sent::Stalled,
        };
    }
    let deadline = std::time::Instant::now() + stall;
    let mut value = value;
    loop {
        match tx.try_send(value) {
            Ok(()) => return Sent::Taken,
            Err(TrySendError::Closed(_)) => return Sent::Gone,
            Err(TrySendError::Full(back)) => value = back,
        }
        if std::time::Instant::now() >= deadline {
            return Sent::Stalled;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// The receiving end of an [`outlet`], as a body.
pub struct OutletStream {
    rx: tokio::sync::mpsc::Receiver<io::Result<bytes::Bytes>>,
    stalled: Arc<AtomicBool>,
    reported: bool,
}

impl futures::Stream for OutletStream {
    type Item = io::Result<bytes::Bytes>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        match self.rx.poll_recv(cx) {
            Poll::Ready(None) if self.stalled.load(Ordering::SeqCst) && !self.reported => {
                self.reported = true;
                Poll::Ready(Some(Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "the client did not read the response in time",
                ))))
            }
            other => other,
        }
    }
}

// ---------------------------------------------------------------------------
// Stopping work for a request that is gone.

/// Set when the handler that started a blocking job is dropped (the client
/// went away), for the job to notice between steps and stop.
#[derive(Clone, Debug, Default)]
pub struct Cancel(Arc<AtomicBool>);

impl Cancel {
    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }

    /// A guard that cancels when dropped. Hold it across the `await` on the
    /// blocking job: a dropped handler future drops it.
    pub fn on_drop(&self) -> CancelOnDrop {
        CancelOnDrop(self.clone())
    }
}

#[must_use = "cancels as soon as this is dropped"]
pub struct CancelOnDrop(Cancel);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        (self.0).0.store(true, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures::StreamExt;

    fn requester(address: &str) -> Requester {
        Requester::from_address(address)
    }

    #[tokio::test]
    async fn a_full_gate_turns_the_next_request_away_until_a_slot_is_given_back() {
        let gate = Gate::new(2, 2, 2);
        let wait = Duration::from_millis(50);
        let (a, b, c) = (requester("10.0.0.1"), requester("10.0.0.2"), requester("10.0.0.3"));
        let first = enter_within(&gate, &a, wait).await.expect("a free slot");
        let second = enter_within(&gate, &b, wait).await.expect("a free slot");
        assert!(enter_within(&gate, &c, wait).await.is_none());
        drop(first);
        let third = enter_within(&gate, &c, wait).await;
        assert!(third.is_some());
        drop(second);
        drop(third);
        assert_eq!(gate.slots.available_permits(), 2);
    }

    /// One address cannot take more than its share, and waits for its own
    /// earlier requests while another address still gets in at once.
    #[tokio::test]
    async fn one_source_cannot_take_the_whole_gate() {
        let gate = Arc::new(read_gate(4, 2));
        let wait = Duration::from_secs(5);
        let abuser = requester("203.0.113.9");
        let one = enter_within(&gate, &abuser, wait).await.expect("a free slot");
        let two = enter_within(&gate, &abuser, wait).await.expect("a free slot");
        // A third from the same address waits ...
        let queued = {
            let (gate, abuser) = (gate.clone(), abuser.clone());
            tokio::spawn(async move { enter_within(&gate, &abuser, Duration::from_secs(5)).await.is_some() })
        };
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!queued.is_finished(), "it waits for its own earlier requests");
        // ... and holds nothing of the gate meanwhile: another visitor gets in.
        let started = std::time::Instant::now();
        let other = enter_within(&gate, &requester("198.51.100.1"), wait).await;
        assert!(other.is_some(), "another visitor still gets a slot");
        assert!(started.elapsed() < Duration::from_secs(1));
        assert_eq!(gate.slots.available_permits(), 1);
        // A slot given back is counted back, and the queued request goes on.
        drop(one);
        assert!(queued.await.unwrap());
        drop((two, other));
    }

    /// Waiting for its own limit ends with the wait, like waiting for a slot.
    #[tokio::test]
    async fn a_source_over_its_limit_is_turned_away_after_the_wait() {
        let gate = read_gate(4, 1);
        let source = requester("203.0.113.10");
        let _held = enter_within(&gate, &source, Duration::from_secs(5)).await.unwrap();
        let started = std::time::Instant::now();
        assert!(enter_within(&gate, &source, Duration::from_millis(100)).await.is_none());
        assert!(started.elapsed() >= Duration::from_millis(90));
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    /// Many addresses through one share still leave the gate room.
    #[tokio::test]
    async fn one_share_cannot_take_the_whole_gate() {
        let gate = read_gate(4, 2);
        let wait = Duration::from_millis(50);
        let through = |n: u8| requester(&format!("192.0.2.{n}")).in_share("tok");
        let mut held = Vec::new();
        for n in 1..=3 {
            held.push(enter_within(&gate, &through(n), wait).await);
        }
        assert!(held.iter().all(Option::is_some));
        assert!(enter_within(&gate, &through(4), wait).await.is_none(), "the share holds its limit");
        assert!(
            enter_within(&gate, &requester("192.0.2.200").in_share("another"), wait).await.is_some(),
            "a request outside the share gets the last slot"
        );
    }

    #[test]
    fn an_ipv6_visitor_is_one_requester_for_its_whole_64() {
        assert_eq!(source_key("2001:db8:1:2:aaaa:bbbb:cccc:dddd"), source_key("2001:db8:1:2::1"));
        assert_ne!(source_key("2001:db8:1:2::1"), source_key("2001:db8:1:3::1"));
        assert_eq!(source_key("203.0.113.9"), "203.0.113.9");
        assert_eq!(source_key("unknown"), "unknown");
    }

    #[test]
    fn the_share_is_read_from_the_route_path() {
        assert_eq!(share_token_of("/api/v1/public/shares/abc123/archive/extract"), Some("abc123"));
        assert_eq!(share_token_of("/api/v1/public/shares/abc123"), Some("abc123"));
        assert_eq!(share_token_of("/api/v1/public/shares/"), None);
        assert_eq!(share_token_of("/api/v1/files/abc/archive"), None);
    }

    #[tokio::test]
    async fn the_request_scope_is_what_enter_counts_against() {
        let scoped = with_requester(requester("10.1.1.1").in_share("t"), async { current_requester() }).await;
        assert_eq!(scoped, requester("10.1.1.1").in_share("t"));
        assert_eq!(current_requester(), requester("unknown"));
    }

    /// The layer puts the share of the route on the requester, over the
    /// address the outer layer set.
    #[tokio::test]
    async fn the_share_layer_scopes_the_requests_of_a_share_route() {
        use tower::ServiceExt;
        let router = axum::Router::new()
            .route(
                "/api/v1/public/shares/:token/x",
                axum::routing::get(|| async { format!("{:?}", current_requester()) }),
            )
            .route("/api/v1/other", axum::routing::get(|| async { format!("{:?}", current_requester()) }))
            .layer(axum::middleware::from_fn(share_requester_scope));
        let ask = |path: &'static str| {
            let router = router.clone();
            with_requester(requester("10.2.2.2"), async move {
                let request = axum::http::Request::get(path).body(axum::body::Body::empty()).unwrap();
                let response = router.oneshot(request).await.unwrap();
                let body = axum::body::to_bytes(response.into_body(), 1024).await.unwrap();
                String::from_utf8(body.to_vec()).unwrap()
            })
        };
        assert_eq!(ask("/api/v1/public/shares/abc/x").await, format!("{:?}", requester("10.2.2.2").in_share("abc")));
        assert_eq!(ask("/api/v1/other").await, format!("{:?}", requester("10.2.2.2")));
    }

    /// SE-68: the layer keys the share by the path as written; the lookup of
    /// the share settles the key to the stored token, so the spellings of one
    /// token are one share to the gate.
    #[tokio::test]
    async fn a_share_spelled_with_percent_signs_is_counted_as_the_stored_token() {
        use tower::ServiceExt;
        let router = axum::Router::new()
            .route(
                "/api/v1/public/shares/:token/x",
                axum::routing::get(|axum::extract::Path(token): axum::extract::Path<String>| async move {
                    // What a handler does once it has the share the path names.
                    settle_share(&token);
                    format!("{:?}", current_requester())
                }),
            )
            .layer(axum::middleware::from_fn(share_requester_scope));
        let ask = |path: &'static str| {
            let router = router.clone();
            with_requester(requester("10.2.2.2"), async move {
                let request = axum::http::Request::get(path).body(axum::body::Body::empty()).unwrap();
                let response = router.oneshot(request).await.unwrap();
                let body = axum::body::to_bytes(response.into_body(), 1024).await.unwrap();
                String::from_utf8(body.to_vec()).unwrap()
            })
        };
        let plain = format!("{:?}", requester("10.2.2.2").in_share("abc0"));
        assert_eq!(ask("/api/v1/public/shares/abc0/x").await, plain);
        assert_eq!(ask("/api/v1/public/shares/abc%30/x").await, plain);
    }

    /// Two addresses writing one share two ways still hold one share's limit.
    #[tokio::test]
    async fn spellings_of_one_share_hold_one_limit() {
        let gate = read_gate(4, 2);
        let wait = Duration::from_millis(50);
        let settled = |address: &str, spelled: &str| {
            let requester = requester(address).in_share(spelled);
            // The share found for either spelling is stored as "tok0".
            let key = requester.share.clone().unwrap();
            key.set("tok0");
            requester
        };
        let mut held = Vec::new();
        for (address, spelled) in [("192.0.2.1", "tok0"), ("192.0.2.2", "tok%30"), ("192.0.2.3", "tok0")] {
            held.push(enter_within(&gate, &settled(address, spelled), wait).await);
        }
        assert!(held.iter().all(Option::is_some));
        assert!(
            enter_within(&gate, &settled("192.0.2.4", "tok%30"), wait).await.is_none(),
            "the share holds its limit whatever the spelling"
        );
        // Given back under the key it was counted under, whatever the key
        // became since.
        drop(held);
        assert!(gate.held.lock().unwrap().shares.is_empty());
        assert!(gate.held.lock().unwrap().sources.is_empty());
    }

    /// A claim taken under one key is given back under that one even when the
    /// request is settled to another afterwards.
    #[tokio::test]
    async fn a_claim_is_given_back_under_the_key_it_was_counted_under() {
        let gate = read_gate(4, 2);
        let who = requester("192.0.2.9").in_share("tok%30");
        let claim = gate.claim(&who).unwrap();
        who.share.as_ref().unwrap().set("tok0");
        drop(claim);
        assert!(gate.held.lock().unwrap().shares.is_empty());
        assert!(gate.held.lock().unwrap().sources.is_empty());
    }

    #[test]
    fn busy_says_when_to_try_again() {
        let response = busy();
        assert_eq!(response.status(), axum::http::StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.headers()[axum::http::header::RETRY_AFTER], "5");
    }

    /// A client that reads nothing frees the thread after the stall limit,
    /// and the body ends in an error, not as a short but whole file.
    #[tokio::test]
    async fn a_client_that_does_not_read_frees_the_thread_and_breaks_the_body() {
        let (outlet, mut stream) = outlet(1, Duration::from_millis(100));
        let producer = tokio::task::spawn_blocking(move || {
            let first = outlet.send(bytes::Bytes::from_static(b"one"));
            let second = outlet.send(bytes::Bytes::from_static(b"two"));
            (first, second)
        });
        // Nothing is read for longer than the limit.
        let (first, second) = tokio::time::timeout(Duration::from_secs(5), producer)
            .await
            .expect("the thread is not held for ever")
            .unwrap();
        assert_eq!((first, second), (Sent::Taken, Sent::Stalled));
        assert_eq!(stream.next().await.unwrap().unwrap(), bytes::Bytes::from_static(b"one"));
        let end = stream.next().await.expect("an error item, not a clean end");
        assert!(end.is_err());
        assert!(stream.next().await.is_none());
    }

    /// A client that reads steadily, however slowly per chunk, is not cut.
    #[tokio::test]
    async fn a_slow_but_reading_client_is_not_cut() {
        let (outlet, mut stream) = outlet(1, Duration::from_millis(500));
        let producer = tokio::task::spawn_blocking(move || {
            (0..5).map(|n| outlet.send(bytes::Bytes::from(vec![n as u8]))).collect::<Vec<_>>()
        });
        let mut got = Vec::new();
        while let Some(item) = stream.next().await {
            got.push(item.unwrap()[0]);
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert_eq!(got, vec![0, 1, 2, 3, 4]);
        assert!(producer.await.unwrap().iter().all(|sent| *sent == Sent::Taken));
    }

    #[tokio::test]
    async fn a_client_that_went_away_is_reported_gone() {
        let (outlet, stream) = outlet(1, Duration::from_secs(5));
        drop(stream);
        assert!(outlet.is_gone());
        assert_eq!(outlet.send(bytes::Bytes::from_static(b"x")), Sent::Gone);
    }

    #[test]
    fn a_send_off_the_runtime_also_gives_up() {
        let (tx, _rx) = tokio::sync::mpsc::channel(1);
        assert_eq!(send_within(&tx, 1, Duration::from_millis(50)), Sent::Taken);
        assert_eq!(send_within(&tx, 2, Duration::from_millis(50)), Sent::Stalled);
    }

    #[test]
    fn dropping_the_guard_cancels() {
        let cancel = Cancel::default();
        let guard = cancel.on_drop();
        assert!(!cancel.is_cancelled());
        drop(guard);
        assert!(cancel.is_cancelled());
    }
}
