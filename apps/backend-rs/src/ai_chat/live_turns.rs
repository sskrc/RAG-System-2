//! Coming back to a turn that is still running.
//!
//! A turn outlives its reader on purpose: the loop runs to the end when the
//! tab closes, and the answer is in the conversation afterwards
//! (ai-chat-session-storage-2026-09-23.md). Until it ends, though, the rows
//! hold an empty assistant message, so a reader who came back saw nothing
//! until they reloaded later. This keeps each running turn's events, and
//! `GET /ai/chat/sessions/:id/stream` replays them and follows the rest.
//!
//! The events are the same ones the first reader got, in order, so the
//! client rebuilds the bubble with the code that drew it the first time.

use super::*;

pub(super) fn sse_event(value: Value) -> Event {
    Event::default().data(value.to_string())
}
use std::sync::Mutex;
use tokio::sync::broadcast;

/// A turn whose events outgrow this stops being replayable; a reader who
/// comes back to it waits for the stored answer instead. Tokens are small, so
/// this is a very long answer with many tool results.
const LIVE_TURN_MAX_BYTES: usize = 8 * 1024 * 1024;

/// Events a following reader may fall behind by before it is cut off.
const LIVE_TURN_FOLLOW_CAPACITY: usize = 1024;

/// How long the turn waits for the first reader to take an event. Its channel
/// and the connection's buffers are full before that, so a reader this late has
/// stopped reading (a suspended laptop, a line that died unnoticed); it is let
/// go rather than waited for, and joins again through [`follow_turn`]
/// (project-review-fixes-2026-12-26.md).
const FIRST_READER_STALL: Duration = Duration::from_secs(10);

struct LiveTurn {
    events: Vec<Value>,
    bytes: usize,
    overflowed: bool,
    /// The first reader's channel, kept to ask whether it is still open; none
    /// once it was let go (its stream ends when no sender is left).
    first_reader: Option<mpsc::Sender<Value>>,
    followers: broadcast::Sender<Value>,
}

/// The running turns' relays, by conversation. In the chat's state.
#[derive(Default)]
pub(super) struct LiveTurns(Arc<Mutex<HashMap<String, Arc<Mutex<LiveTurn>>>>>);

impl LiveTurns {
    fn get(&self, session_id: &str) -> Option<Arc<Mutex<LiveTurn>>> {
        self.0.lock().ok()?.get(session_id).cloned()
    }
}

/// Put a relay between the loop and the first reader.
///
/// Returns the sender the loop writes to. Everything it sends is kept for
/// replay and passed on to `first_reader` — which may go away at any time
/// without the loop noticing, exactly as before.
pub(super) fn relay_turn(live: &LiveTurns, session_id: &str, first_reader: mpsc::Sender<Value>) -> mpsc::Sender<Value> {
    let (loop_tx, mut loop_rx) = mpsc::channel::<Value>(128);
    let (followers, _) = broadcast::channel(LIVE_TURN_FOLLOW_CAPACITY);
    let turn = Arc::new(Mutex::new(LiveTurn {
        events: Vec::new(),
        bytes: 0,
        overflowed: false,
        first_reader: Some(first_reader.clone()),
        followers,
    }));
    if let Ok(mut turns) = live.0.lock() {
        turns.insert(session_id.to_string(), turn.clone());
    }
    let session_id = session_id.to_string();
    let turns = live.0.clone();
    tokio::spawn(async move {
        let mut first_reader = Some(first_reader);
        while let Some(event) = loop_rx.recv().await {
            record(&turn, &event);
            if let Some(reader) = first_reader.as_ref() {
                if reader.send_timeout(event, FIRST_READER_STALL).await.is_err() {
                    first_reader = None;
                    if let Ok(mut turn) = turn.lock() {
                        turn.first_reader = None;
                    }
                }
            }
        }
        // The loop is done. Followers get Closed once they have read what was
        // sent; a reader arriving after this reads the stored answer.
        if let Ok(mut turns) = turns.lock() {
            if turns.get(&session_id).is_some_and(|current| Arc::ptr_eq(current, &turn)) {
                turns.remove(&session_id);
            }
        }
    });
    loop_tx
}

fn record(turn: &Arc<Mutex<LiveTurn>>, event: &Value) {
    let Ok(mut turn) = turn.lock() else {
        return;
    };
    if !turn.overflowed {
        let size = event.to_string().len();
        if turn.bytes + size > LIVE_TURN_MAX_BYTES {
            turn.overflowed = true;
            turn.events = Vec::new();
        } else {
            turn.bytes += size;
            turn.events.push(event.clone());
        }
    }
    // Under the same lock as the push, so a follower that subscribes between
    // two events sees each of them exactly once: in its replay or live.
    let _ = turn.followers.send(event.clone());
}

/// Whether anyone is still reading this conversation's running turn: the
/// first reader, or someone who came back. `None` when no turn is running.
pub(super) fn turn_has_reader(live: &LiveTurns, session_id: &str) -> Option<bool> {
    let turn = live.get(session_id)?;
    let turn = turn.lock().ok()?;
    Some(turn.first_reader.as_ref().is_some_and(|reader| !reader.is_closed()) || turn.followers.receiver_count() > 0)
}

/// What a returning reader gets: everything so far, and the rest as it
/// comes. `None` when no turn is running, or it grew too large to replay.
fn follow(live: &LiveTurns, session_id: &str) -> Option<(Vec<Value>, broadcast::Receiver<Value>)> {
    let turn = live.get(session_id)?;
    let turn = turn.lock().ok()?;
    if turn.overflowed {
        return None;
    }
    Some((turn.events.clone(), turn.followers.subscribe()))
}

/// Why a reader could not join a turn.
#[derive(Debug)]
pub(crate) enum FollowRefusal {
    /// The conversation is not the caller's (or does not exist).
    SessionNotFound,
    Store(String),
}

/// Join a turn of `uid`'s conversation that is still running, as SSE: what
/// was said so far, then the rest. `None` when there is none to join (it
/// finished, or never ran here): the stored conversation is then the whole
/// answer.
pub(crate) fn follow_turn(
    state: &ServerChat,
    uid: u32,
    session_id: &str,
) -> Result<Option<Sse<impl Stream<Item = Result<Event, Infallible>>>>, FollowRefusal> {
    match state.app.ai_chat_store.get_session(session_id, uid) {
        Ok(Some(_)) => {}
        Ok(None) => return Err(FollowRefusal::SessionNotFound),
        Err(error) => return Err(FollowRefusal::Store(error.to_string())),
    }
    let Some((replay, mut live)) = follow(&state.chat.live_turns, session_id) else {
        return Ok(None);
    };
    let (tx, rx) = mpsc::channel::<Value>(128);
    tokio::spawn(async move {
        for event in replay {
            let done = is_done(&event);
            if tx.send(event).await.is_err() || done {
                return;
            }
        }
        loop {
            match live.recv().await {
                Ok(event) => {
                    let done = is_done(&event);
                    if tx.send(event).await.is_err() || done {
                        return;
                    }
                }
                // Too far behind to replay faithfully: say so, and let the
                // client read the stored answer when the turn ends.
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    let _ = tx.send(json!({"type": "follow_lagged"})).await;
                    return;
                }
                Err(broadcast::error::RecvError::Closed) => return,
            }
        }
    });
    let stream = ReceiverStream::new(rx).map(|value| Ok::<Event, Infallible>(sse_event(value)));
    Ok(Some(Sse::new(stream)))
}

fn is_done(event: &Value) -> bool {
    event.get("type").and_then(Value::as_str) == Some("done")
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn drain(rx: &mut mpsc::Receiver<Value>, count: usize) -> Vec<Value> {
        let mut events = Vec::new();
        for _ in 0..count {
            events.push(rx.recv().await.expect("event"));
        }
        events
    }

    #[tokio::test]
    async fn a_returning_reader_gets_the_whole_turn_in_order() {
        let turns = LiveTurns::default();
        let (first_tx, mut first_rx) = mpsc::channel(16);
        let loop_tx = relay_turn(&turns, "live-a", first_tx);
        loop_tx.send(json!({"type": "draft_token", "n": 1})).await.unwrap();
        loop_tx.send(json!({"type": "draft_token", "n": 2})).await.unwrap();
        drain(&mut first_rx, 2).await;

        let (replay, mut live) = follow(&turns, "live-a").expect("running");
        assert_eq!(replay.len(), 2);
        loop_tx.send(json!({"type": "done"})).await.unwrap();
        assert_eq!(live.recv().await.unwrap()["type"], "done");
        // The first reader still got everything.
        assert_eq!(drain(&mut first_rx, 1).await[0]["type"], "done");
        drop(loop_tx);
    }

    #[tokio::test]
    async fn the_turn_has_a_reader_while_anyone_follows_it() {
        let turns = LiveTurns::default();
        let (first_tx, first_rx) = mpsc::channel(16);
        let loop_tx = relay_turn(&turns, "live-b", first_tx);
        assert_eq!(turn_has_reader(&turns, "live-b"), Some(true));
        drop(first_rx);
        assert_eq!(turn_has_reader(&turns, "live-b"), Some(false));
        let (_, follower) = follow(&turns, "live-b").expect("running");
        assert_eq!(turn_has_reader(&turns, "live-b"), Some(true));
        drop(follower);
        assert_eq!(turn_has_reader(&turns, "live-b"), Some(false));
        drop(loop_tx);
    }

    /// A first reader that stopped reading does not hold the turn: its stream
    /// ends with no `done`, on which the screen joins the turn again.
    #[tokio::test(start_paused = true)]
    async fn a_reader_that_stopped_reading_does_not_hold_the_turn() {
        let turns = LiveTurns::default();
        let (first_tx, mut first_rx) = mpsc::channel(1);
        let loop_tx = relay_turn(&turns, "live-d", first_tx);
        for n in 0..300 {
            tokio::time::timeout(FIRST_READER_STALL * 2, loop_tx.send(json!({"type": "draft_token", "n": n}))).await.expect("the turn goes on").unwrap();
        }
        assert_eq!(first_rx.recv().await.unwrap()["n"], 0, "what it had been given");
        assert!(first_rx.recv().await.is_none(), "then its stream ends");
        assert_eq!(turn_has_reader(&turns, "live-d"), Some(false));
        loop_tx.send(json!({"type": "done"})).await.unwrap();
        // The clock moves once the relay has nothing left to do.
        tokio::time::sleep(Duration::from_millis(1)).await;
        let (replay, _live) = follow(&turns, "live-d").expect("running");
        assert_eq!(replay.len(), 301, "it joins from the start");
        assert!(replay[1]["n"] == 1 && is_done(&replay[300]));
        drop(loop_tx);
    }

    #[tokio::test]
    async fn a_finished_turn_is_no_longer_followable() {
        let turns = LiveTurns::default();
        let (first_tx, mut first_rx) = mpsc::channel(16);
        let loop_tx = relay_turn(&turns, "live-c", first_tx);
        loop_tx.send(json!({"type": "done"})).await.unwrap();
        drain(&mut first_rx, 1).await;
        drop(loop_tx);
        // The relay removes the turn once the loop's sender is gone.
        for _ in 0..50 {
            if follow(&turns, "live-c").is_none() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(follow(&turns, "live-c").is_none());
        assert_eq!(turn_has_reader(&turns, "live-c"), None);
    }

    #[test]
    fn a_turn_too_large_to_replay_is_not_offered() {
        let (first_tx, _first_rx) = mpsc::channel(16);
        let (followers, _) = broadcast::channel(4);
        let turn = Arc::new(Mutex::new(LiveTurn {
            events: Vec::new(),
            bytes: LIVE_TURN_MAX_BYTES - 10,
            overflowed: false,
            first_reader: Some(first_tx),
            followers,
        }));
        record(&turn, &json!({"type": "draft_token", "text": "x".repeat(64)}));
        let turn = turn.lock().unwrap();
        assert!(turn.overflowed);
        assert!(turn.events.is_empty());
    }
}
