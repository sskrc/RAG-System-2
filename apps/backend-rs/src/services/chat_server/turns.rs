//! The turns (ai-chat's `chat-protocol.md` 3 and 4): the app starts one with the
//! conversation so far, reads its events as they come, answers the calls the
//! server makes of the app's own tools (`host_tool_call`), sends the user's
//! decision on a card, and stops it.
//!
//! The server keeps no conversation: what a turn ends with (`turn_end`'s
//! `transcript_append`) is the app's to store and to send back next time.

use super::client::{without_url, ChatServer, CONTROL_TIMEOUT};
use super::error::{Error, Result};
use ai_contract::byte_lines::ByteLineBuffer;
use futures::StreamExt;
use reqwest::Method;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::VecDeque;

/// One event of a turn: `id:` (its number), `event:` (its type) and `data:`.
#[derive(Debug, Clone, PartialEq)]
pub struct TurnEvent {
    /// Its number in the turn, from 0: where to follow it from after a break.
    pub seq: u64,
    /// `turn_started`, `content`, `tool_start`, `host_tool_call`, `turn_end`, ...
    pub kind: String,
    /// The event as the server sent it, `type` and `seq` among its fields.
    pub data: Value,
}

/// The events of a turn, read as they arrive.
pub struct TurnStream {
    turn_id: Option<String>,
    body: futures::stream::BoxStream<'static, std::result::Result<bytes::Bytes, reqwest::Error>>,
    lines: ByteLineBuffer,
    block: SseBlock,
    ready: VecDeque<TurnEvent>,
    over: bool,
}

impl std::fmt::Debug for TurnStream {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TurnStream").field("turn_id", &self.turn_id).finish()
    }
}

impl TurnStream {
    fn new(response: reqwest::Response) -> Self {
        let turn_id = response.headers().get("x-turn-id").and_then(|value| value.to_str().ok()).map(str::trim).filter(|id| is_turn_id(id)).map(str::to_string);
        Self { turn_id, body: response.bytes_stream().boxed(), lines: ByteLineBuffer::default(), block: SseBlock::default(), ready: VecDeque::new(), over: false }
    }

    /// The turn's id (`X-Turn-Id`), to follow it again, answer its calls and stop it by.
    pub fn turn_id(&self) -> Option<&str> {
        self.turn_id.as_deref()
    }

    /// The next event; None when the stream ended (the turn is over, or the
    /// connection closed: a turn that is not over is followed again).
    pub async fn next(&mut self) -> Option<Result<TurnEvent>> {
        loop {
            if let Some(event) = self.ready.pop_front() {
                return Some(Ok(event));
            }
            if self.over {
                return None;
            }
            match self.body.next().await {
                Some(Ok(chunk)) => match self.lines.push(&chunk) {
                    Ok(lines) => {
                        self.take(lines);
                        if let Some(error) = self.refuse_if_too_large() {
                            return Some(Err(error));
                        }
                    }
                    Err(error) => {
                        self.over = true;
                        return Some(Err(Error::Unreadable(error.to_string())));
                    }
                },
                Some(Err(error)) => {
                    self.over = true;
                    return Some(Err(Error::Unreachable(without_url(error))));
                }
                None => {
                    self.over = true;
                    let last = self.lines.finish();
                    self.take(last.into_iter().collect());
                    // A last event the stream ended without a blank line after.
                    if let Some(event) = self.block.finish() {
                        self.ready.push_back(event);
                    }
                }
            }
        }
    }

    fn take(&mut self, lines: Vec<String>) {
        for line in lines {
            if let Some(event) = self.block.line(&line) {
                self.ready.push_back(event);
            }
        }
    }

    /// The stream is given up on when an event of it is larger than this client holds.
    fn refuse_if_too_large(&mut self) -> Option<Error> {
        if !self.block.too_large {
            return None;
        }
        self.over = true;
        self.ready.clear();
        Some(Error::Unreadable(format!("an event of the turn is larger than {MAX_EVENT_BYTES} bytes")))
    }
}

/// Whether `id` is what goes in a path as a turn's id: the server's are `turn_`
/// and letters and digits; nothing with a `/`, a `?` or a dot is put in a path.
fn is_turn_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

/// `id`, when it may be put in a path; else the error a call of it is.
fn turn_path(id: &str, rest: &str) -> Result<String> {
    if !is_turn_id(id) {
        return Err(Error::Unreadable("the turn's id is not one".to_string()));
    }
    Ok(format!("/v1/turns/{id}/{rest}"))
}

/// The most the `data:` lines of one event may hold together. The largest
/// event is a turn's end (the answer and what the turn added to the
/// conversation, which a request of 32 MiB sends back whole); a line is bounded
/// by `ByteLineBuffer`, and this bounds an event of many lines.
const MAX_EVENT_BYTES: usize = 64 * 1024 * 1024;

/// The lines of one event of a server-sent stream, put together.
#[derive(Default)]
struct SseBlock {
    id: Option<u64>,
    kind: Option<String>,
    data: Vec<String>,
    /// The bytes `data` holds.
    held: usize,
    /// The event went past [`MAX_EVENT_BYTES`]: the stream is not read further.
    too_large: bool,
}

impl SseBlock {
    /// A line of the stream; the event it finished (a blank line ends one).
    fn line(&mut self, line: &str) -> Option<TurnEvent> {
        if line.is_empty() {
            return self.finish();
        }
        // A comment (`: keepalive`) is for the connection.
        if line.starts_with(':') {
            return None;
        }
        let (field, value) = line.split_once(':').unwrap_or((line, ""));
        let value = value.strip_prefix(' ').unwrap_or(value);
        match field {
            "id" => self.id = value.trim().parse().ok(),
            "event" => self.kind = Some(value.trim().to_string()),
            "data" => {
                self.held += value.len() + 1;
                if self.held > MAX_EVENT_BYTES {
                    self.too_large = true;
                    self.data.clear();
                } else {
                    self.data.push(value.to_string());
                }
            }
            _ => {}
        }
        None
    }

    fn finish(&mut self) -> Option<TurnEvent> {
        let block = std::mem::take(self);
        if block.data.is_empty() {
            return None;
        }
        let data: Value = serde_json::from_str(&block.data.join("\n")).ok()?;
        let kind = block.kind.or_else(|| data.get("type").and_then(Value::as_str).map(str::to_string))?;
        let seq = block.id.or_else(|| data.get("seq").and_then(Value::as_u64)).unwrap_or(0);
        Some(TurnEvent { seq, kind, data })
    }
}

impl ChatServer {
    /// Start a turn and read its events. Dropping the stream does not stop the
    /// turn: it runs to its end and can be followed again ([`ChatServer::follow_turn`]);
    /// [`ChatServer::stop_turn`] stops it.
    pub async fn start_turn(&self, body: &impl Serialize) -> Result<TurnStream> {
        let response = self.send_untimed(self.request(Method::POST, "/v1/turns").json(body)).await?;
        Ok(TurnStream::new(response))
    }

    /// The events of the turn `id` after the number `after`, and those still to
    /// come. None is from the first: the numbers start at 0, so a reader who has
    /// read nothing says nothing (`after=0` would pass over `turn_started`).
    pub async fn follow_turn(&self, id: &str, after: Option<u64>) -> Result<TurnStream> {
        let mut request = self.request(Method::GET, &turn_path(id, "stream")?);
        if let Some(after) = after {
            request = request.query(&[("after", after)]);
        }
        Ok(TurnStream::new(self.send_untimed(request).await?))
    }

    /// The app's answer to a call of its tool. `call_not_waiting` is an error: the
    /// server stopped waiting, or was answered already.
    pub async fn answer_host_call(&self, turn_id: &str, call_id: &str, outcome: &impl Serialize) -> Result<()> {
        let body = json!({"call_id": call_id, "outcome": outcome});
        self.send(self.request(Method::POST, &turn_path(turn_id, "host-results")?).json(&body), CONTROL_TIMEOUT).await.map(|_| ())
    }

    /// The user's decision on the card that stopped the turn `turn_id`: a turn's
    /// body with `decision` in it, and the events of the turn that goes on from it.
    pub async fn decide(&self, turn_id: &str, body: &impl Serialize) -> Result<TurnStream> {
        let response = self.send_untimed(self.request(Method::POST, &turn_path(turn_id, "decisions")?).json(body)).await?;
        Ok(TurnStream::new(response))
    }

    /// Stop the turn `id`. Whether it was still running.
    pub async fn stop_turn(&self, id: &str) -> Result<bool> {
        let answer: Value = self.call(self.request(Method::POST, &turn_path(id, "stop")?).json(&json!({})), CONTROL_TIMEOUT).await?;
        Ok(answer.get("stopped").and_then(Value::as_bool).unwrap_or(false))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn events(text: &str) -> Vec<TurnEvent> {
        let mut block = SseBlock::default();
        let mut buffer = ByteLineBuffer::default();
        let mut found = Vec::new();
        let mut lines = buffer.push(text.as_bytes()).unwrap();
        lines.extend(buffer.finish());
        for line in lines {
            found.extend(block.line(&line));
        }
        found.extend(block.finish());
        found
    }

    /// An event is its three fields; a keep-alive comment is nothing, the numbers
    /// start at 0, and the type is the data's own when there is no `event:` line.
    #[test]
    fn events_are_read_from_their_lines() {
        let found = events(": keepalive\n\nid: 0\nevent: turn_started\ndata: {\"type\":\"turn_started\",\"seq\":0}\n\nid: 3\nevent: content\ndata: {\"type\":\"content\",\"seq\":3,\"content\":\"hi\"}\n\ndata: {\"type\":\"turn_end\",\"seq\":4}\n\n");
        assert_eq!(found.len(), 3);
        assert_eq!((found[0].seq, found[0].kind.as_str()), (0, "turn_started"));
        assert_eq!((found[1].seq, found[1].kind.as_str(), found[1].data["content"].as_str()), (3, "content", Some("hi")));
        assert_eq!((found[2].seq, found[2].kind.as_str()), (4, "turn_end"), "number and type from the data");
    }

    /// A data of several lines is one JSON, and a last event without its blank line still comes.
    #[test]
    fn a_last_event_without_a_blank_line_is_taken() {
        let found = events("event: a\ndata: {\"x\":\ndata: 1}\n\nevent: b\ndata: {}");
        assert_eq!(found.iter().map(|event| event.kind.as_str()).collect::<Vec<_>>(), ["a", "b"]);
        assert_eq!(found[0].data["x"], 1);
    }

    /// The `data:` lines of one event are held up to a bound, and no further.
    #[test]
    fn an_event_past_the_bound_is_not_held() {
        let mut block = SseBlock::default();
        let line = format!("data: {}", "x".repeat(1024 * 1024));
        for _ in 0..(MAX_EVENT_BYTES / (1024 * 1024) + 2) {
            assert!(block.line(&line).is_none());
        }
        assert!(block.too_large && block.data.is_empty(), "nothing of it is kept");
    }

    /// A turn's id goes into a path: one that could name another path is not put in one.
    #[test]
    fn a_turn_id_that_is_not_one_is_not_put_in_a_path() {
        assert_eq!(turn_path("turn_0aB9", "stop").unwrap(), "/v1/turns/turn_0aB9/stop");
        for bad in ["", "../files", "t/stop", "t?after=1", "t#x", "t%2F", "a b", "."] {
            assert!(turn_path(bad, "stop").is_err(), "{bad}");
        }
    }
}
