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
