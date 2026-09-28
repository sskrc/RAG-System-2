use super::*;

pub(super) fn sse_event(value: Value) -> Event {
    Event::default().data(value.to_string())
}

pub(super) fn json_event(
    event_type: &str,
    fields: impl IntoIterator<Item = (impl Into<String>, Value)>,
) -> Value {
    let mut map = Map::new();
    map.insert("type".to_string(), Value::String(event_type.to_string()));
    for (key, value) in fields {
        map.insert(key.into(), value);
    }
    Value::Object(map)
}

/// One piece of a model step as it streams: `thinking`, or `draft_token` —
/// answer text the step's `assistant_text` can still take back
/// (ai-chat-answer-streaming-2026-09-28.md).
pub(super) fn step_chunk_event(event_type: &str, content: &str, step: Option<usize>) -> Value {
    let mut fields = vec![("content".to_string(), Value::String(content.to_string()))];
    if let Some(step) = step {
        fields.push(("step".to_string(), Value::Number(step.into())));
    }
    json_event(event_type, fields)
}
