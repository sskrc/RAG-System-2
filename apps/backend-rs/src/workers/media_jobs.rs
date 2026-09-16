//! Process-wide admission control for CPU-heavy media work (everything that
//! shells out to ffmpeg / ImageMagick).
//!
//! Every such job takes a slot here first, so the number of transcodes running
//! at once is bounded no matter how many triggers fire. When slots are scarce
//! the queue is drained by class, not first-come-first-served:
//!
//! 1. [`MediaJobClass::ConvertImage`] — the conversion tool, image input. The
//!    user is waiting and these finish in seconds.
//! 2. [`MediaJobClass::ConvertMedia`] — the conversion tool, video/audio.
//! 3. [`MediaJobClass::Thumbnail`] — upload pipeline, grid thumbnails.
//! 4. [`MediaJobClass::Preview`] — upload pipeline, previews / HEIC PNGs.
//! 5. [`MediaJobClass::Index`] — RAG and photo index frame/audio extraction.
//!
//! Waiters of the same class are served in arrival order, so a long queue of
//! previews cannot reorder itself around a newer preview.

use parking_lot::Mutex;
use std::collections::BinaryHeap;
use std::sync::OnceLock;
use tokio::sync::oneshot;

/// Upper bound on the slot count; more parallel transcodes than this only
/// trade throughput for latency on every one of them.
const MAX_MEDIA_JOB_SLOTS: usize = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum MediaJobClass {
    /// Conversion tool, image input: fastest and explicitly user-initiated.
    ConvertImage,
    /// Conversion tool, video/audio input.
    ConvertMedia,
    /// Upload pipeline: file-grid thumbnails.
    Thumbnail,
    /// Upload pipeline: photo/video previews, HEIC high-quality PNGs, face crops.
    Preview,
    /// RAG / photo index frame and audio extraction.
    Index,
}

impl MediaJobClass {
    pub fn as_str(self) -> &'static str {
        match self {
            MediaJobClass::ConvertImage => "convert_image",
            MediaJobClass::ConvertMedia => "convert_media",
            MediaJobClass::Thumbnail => "thumbnail",
            MediaJobClass::Preview => "preview",
            MediaJobClass::Index => "index",
        }
    }

    const ALL: [MediaJobClass; 5] = [
        MediaJobClass::ConvertImage,
        MediaJobClass::ConvertMedia,
        MediaJobClass::Thumbnail,
        MediaJobClass::Preview,
        MediaJobClass::Index,
    ];
}

/// A held slot. Dropping it hands the slot to the highest-priority waiter.
pub struct MediaJobPermit {
    gate: &'static MediaJobGate,
    class: MediaJobClass,
    /// Set while the permit is being handed to a waiter that turned out to be
    /// gone; see [`MediaJobGate::release`].
    handed_over: bool,
}

impl MediaJobPermit {
    pub fn class(&self) -> MediaJobClass {
        self.class
    }
}

impl Drop for MediaJobPermit {
    fn drop(&mut self) {
        if !self.handed_over {
            self.gate.release(self.class);
        }
    }
}

struct Waiter {
    class: MediaJobClass,
    seq: u64,
    tx: oneshot::Sender<MediaJobPermit>,
}

impl PartialEq for Waiter {
    fn eq(&self, other: &Self) -> bool {
        self.class == other.class && self.seq == other.seq
    }
}

impl Eq for Waiter {}

impl Ord for Waiter {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        // BinaryHeap pops the greatest element, so invert: the most urgent
        // class wins, and within a class the oldest waiter does.
        other
            .class
            .cmp(&self.class)
            .then_with(|| other.seq.cmp(&self.seq))
    }
}

impl PartialOrd for Waiter {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

#[derive(Default)]
struct GateState {
    available: usize,
    next_seq: u64,
    waiters: BinaryHeap<Waiter>,
    running: [usize; MediaJobClass::ALL.len()],
    queued: [usize; MediaJobClass::ALL.len()],
}

pub struct MediaJobGate {
    slots: usize,
    state: Mutex<GateState>,
}

/// What the gate is doing right now, for status endpoints and logs.
#[derive(Debug, Clone, serde::Serialize)]
pub struct MediaJobSnapshot {
    pub slots: usize,
    pub running: usize,
    pub queued: usize,
    pub by_class: Vec<(String, usize, usize)>,
}

fn configured_slot_count() -> usize {
    if let Some(value) = crate::common::env::env_optional_usize("FS_MEDIA_JOB_SLOTS") {
        if value > 0 {
            return value.min(MAX_MEDIA_JOB_SLOTS);
        }
    }

    // ffmpeg threads internally, so half the cores keeps a transcode from
    // starving the rest of the backend while still overlapping two of them.
    std::thread::available_parallelism()
        .map(|n| (n.get() / 2).clamp(2, MAX_MEDIA_JOB_SLOTS))
        .unwrap_or(2)
}

impl MediaJobGate {
    fn new(slots: usize) -> Self {
        Self {
            slots,
            state: Mutex::new(GateState {
                available: slots,
                ..GateState::default()
            }),
        }
    }

    /// Wait for a slot. The returned permit holds it until dropped.
    pub async fn acquire(&'static self, class: MediaJobClass) -> MediaJobPermit {
        let rx = {
            let mut state = self.state.lock();
            if state.available > 0 {
                state.available -= 1;
                state.running[class as usize] += 1;
                return MediaJobPermit {
                    gate: self,
                    class,
                    handed_over: false,
                };
            }
            let (tx, rx) = oneshot::channel();
            let seq = state.next_seq;
            state.next_seq += 1;
            state.queued[class as usize] += 1;
            state.waiters.push(Waiter { class, seq, tx });
            rx
        };

        match rx.await {
            Ok(permit) => permit,
            // The gate never drops a sender without sending; this is
            // unreachable in practice, but a lost wake-up must not become a
            // silent hang.
            Err(_) => {
                let mut state = self.state.lock();
                state.running[class as usize] += 1;
                drop(state);
                MediaJobPermit {
                    gate: self,
                    class,
                    handed_over: false,
                }
            }
        }
    }

    fn release(&'static self, class: MediaJobClass) {
        let mut state = self.state.lock();
        state.running[class as usize] = state.running[class as usize].saturating_sub(1);
        loop {
            let Some(waiter) = state.waiters.pop() else {
                state.available += 1;
                return;
            };
            state.queued[waiter.class as usize] =
                state.queued[waiter.class as usize].saturating_sub(1);
            state.running[waiter.class as usize] += 1;
            let permit = MediaJobPermit {
                gate: self,
                class: waiter.class,
                handed_over: false,
            };
            match waiter.tx.send(permit) {
                Ok(()) => return,
                Err(mut permit) => {
                    // The waiter gave up between queueing and now. Undo the
                    // hand-over and keep the slot for the next one; the permit
                    // must not run its own Drop or it would re-enter here.
                    state.running[permit.class as usize] =
                        state.running[permit.class as usize].saturating_sub(1);
                    permit.handed_over = true;
                }
            }
        }
    }

    pub fn snapshot(&self) -> MediaJobSnapshot {
        let state = self.state.lock();
        MediaJobSnapshot {
            slots: self.slots,
            running: state.running.iter().sum(),
            queued: state.queued.iter().sum(),
            by_class: MediaJobClass::ALL
                .iter()
                .map(|class| {
                    (
                        class.as_str().to_string(),
                        state.running[*class as usize],
                        state.queued[*class as usize],
                    )
                })
                .collect(),
        }
    }
}

static GATE: OnceLock<MediaJobGate> = OnceLock::new();

pub fn gate() -> &'static MediaJobGate {
    GATE.get_or_init(|| {
        let slots = configured_slot_count();
        tracing::info!(
            slots,
            "media job gate: convert(image) > convert(media) > thumbnail > preview > index"
        );
        MediaJobGate::new(slots)
    })
}

/// Shorthand for `gate().acquire(class)`.
pub async fn acquire(class: MediaJobClass) -> MediaJobPermit {
    gate().acquire(class).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_gate(slots: usize) -> &'static MediaJobGate {
        Box::leak(Box::new(MediaJobGate::new(slots)))
    }

    #[tokio::test]
    async fn the_most_urgent_class_is_served_first() {
        let gate = test_gate(1);
        let held = gate.acquire(MediaJobClass::Preview).await;

        let order = std::sync::Arc::new(Mutex::new(Vec::new()));
        let mut handles = Vec::new();
        for class in [
            MediaJobClass::Index,
            MediaJobClass::Preview,
            MediaJobClass::ConvertMedia,
            MediaJobClass::ConvertImage,
        ] {
            let order = order.clone();
            handles.push(tokio::spawn(async move {
                let permit = gate.acquire(class).await;
                order.lock().push(class);
                drop(permit);
            }));
            // Queue them one at a time so the heap order is the class order,
            // not a race between spawns.
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }

        drop(held);
        for handle in handles {
            handle.await.unwrap();
        }

        assert_eq!(
            *order.lock(),
            vec![
                MediaJobClass::ConvertImage,
                MediaJobClass::ConvertMedia,
                MediaJobClass::Preview,
                MediaJobClass::Index,
            ]
        );
    }

    #[tokio::test]
    async fn same_class_waiters_keep_arrival_order() {
        let gate = test_gate(1);
        let held = gate.acquire(MediaJobClass::Preview).await;

        let order = std::sync::Arc::new(Mutex::new(Vec::new()));
        let mut handles = Vec::new();
        for id in 0..4u32 {
            let order = order.clone();
            handles.push(tokio::spawn(async move {
                let permit = gate.acquire(MediaJobClass::Preview).await;
                order.lock().push(id);
                drop(permit);
            }));
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }

        drop(held);
        for handle in handles {
            handle.await.unwrap();
        }

        assert_eq!(*order.lock(), vec![0, 1, 2, 3]);
    }

    #[tokio::test]
    async fn slots_are_bounded_and_returned() {
        let gate = test_gate(2);
        let first = gate.acquire(MediaJobClass::Thumbnail).await;
        let second = gate.acquire(MediaJobClass::Thumbnail).await;
        assert_eq!(gate.snapshot().running, 2);

        let third = tokio::spawn(async move { gate.acquire(MediaJobClass::Thumbnail).await });
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        assert_eq!(gate.snapshot().queued, 1);

        drop(first);
        let third = third.await.unwrap();
        assert_eq!(gate.snapshot().running, 2);
        drop(second);
        drop(third);
        assert_eq!(gate.snapshot().running, 0);
        assert_eq!(gate.snapshot().queued, 0);
    }

    #[tokio::test]
    async fn a_waiter_that_gives_up_does_not_leak_its_slot() {
        let gate = test_gate(1);
        let held = gate.acquire(MediaJobClass::Preview).await;

        let abandoned = tokio::spawn(async move { gate.acquire(MediaJobClass::Preview).await });
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        abandoned.abort();
        let _ = abandoned.await;

        drop(held);
        // The slot must come back even though the queued waiter vanished.
        let next = tokio::time::timeout(
            std::time::Duration::from_secs(2),
            gate.acquire(MediaJobClass::Preview),
        )
        .await
        .expect("the abandoned waiter swallowed the slot");
        drop(next);
        assert_eq!(gate.snapshot().running, 0);
    }
}
