//! Reading and shaping JSON values and strings.

use super::*;

pub(super) fn field_string(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

pub(super) fn value_f64(value: Option<&Value>, default: f64) -> f64 {
    value
        .and_then(|value| match value {
            Value::Number(number) => number.as_f64(),
            Value::String(text) => text.parse::<f64>().ok(),
            _ => None,
        })
        .unwrap_or(default)
}

pub(super) fn value_usize(value: Option<&Value>, default: usize) -> usize {
    value
        .and_then(|value| match value {
            Value::Number(number) => number
                .as_u64()
                .and_then(|value| usize::try_from(value).ok()),
            Value::String(text) => text.parse::<usize>().ok(),
            _ => None,
        })
        .unwrap_or(default)
}

pub(super) fn round4(value: f64) -> f64 {
    (value * 10_000.0).round() / 10_000.0
}

pub fn dedupe_strings(values: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for value in values {
        let value = normalize_whitespace(&value);
        if !value.is_empty() && seen.insert(value.clone()) {
            out.push(value);
        }
    }
    out
}
