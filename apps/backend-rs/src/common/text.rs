//! Small text shapes several layers agree on: whitespace collapsed, a text
//! cut to a number of characters, a virtual path in its one spelling.

pub fn normalize_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn trim_text(text: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    let text = text.trim();
    if text.chars().count() <= max_chars {
        text.to_string()
    } else {
        text.chars().take(max_chars).collect()
    }
}

pub fn normalize_virtual_path(path: &str) -> String {
    let mut value = path.trim().replace('\\', "/");
    if value.is_empty() {
        return String::new();
    }
    while value.contains("//") {
        value = value.replace("//", "/");
    }
    if !value.starts_with('/') {
        value = format!("/{value}");
    }
    if value.len() > 1 {
        while value.ends_with('/') {
            value.pop();
        }
    }
    value
}
