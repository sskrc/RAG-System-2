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

fn score_decoded_text(text: &str) -> f64 {
    if text.is_empty() {
        return f64::NEG_INFINITY;
    }
    let length = text.chars().count().max(1) as f64;
    let printable_ratio = text
        .chars()
        .filter(|ch| !ch.is_control() || matches!(ch, '\n' | '\r' | '\t'))
        .count() as f64
        / length;
    let japanese = text
        .chars()
        .filter(|ch| {
            let code = *ch as u32;
            (0x3040..=0x30ff).contains(&code)
                || (0x3400..=0x4dbf).contains(&code)
                || (0x4e00..=0x9fff).contains(&code)
                || (0xf900..=0xfaff).contains(&code)
        })
        .count() as f64;
    let mojibake_markers = [
        "Ã", "Â", "ã", "ç", "é", "è", "ê", "ë", "í", "î", "ï", "ñ", "ò", "ó", "ô", "ö", "ù", "ú",
        "ü",
    ]
    .iter()
    .map(|marker| text.matches(marker).count() as f64)
    .sum::<f64>();
    let replacement_chars = text.matches('�').count() as f64;
    let control_chars = text
        .chars()
        .filter(|ch| ch.is_control() && !matches!(ch, '\n' | '\r' | '\t'))
        .count() as f64;
    (japanese * 4.0) + printable_ratio
        - (mojibake_markers * 2.0)
        - (replacement_chars * 10.0)
        - (control_chars * 3.0)
}

/// The text of `data`, decoded as UTF-8 when it is, otherwise as the encoding
/// that reads best among the one `content_type` names, `fallback_encoding`,
/// and the ones Japanese files come in.
pub fn decode_text_bytes(data: &[u8], content_type: &str, fallback_encoding: Option<&str>) -> String {
    use encoding_rs::Encoding;

    if data.is_empty() {
        return String::new();
    }

    if data.starts_with(&[0xef, 0xbb, 0xbf]) {
        if let Ok(text) = std::str::from_utf8(&data[3..]) {
            return text.to_string();
        }
    }

    if let Ok(text) = std::str::from_utf8(data) {
        return text.to_string();
    }

    let mut candidates: Vec<String> = Vec::new();
    if let Some(charset) = extract_charset(content_type) {
        candidates.push(charset);
    }
    if let Some(fallback) = fallback_encoding {
        candidates.push(fallback.to_string());
    }
    candidates.extend(
        [
            "utf-8-sig",
            "utf-8",
            "cp932",
            "shift_jis",
            "euc-jp",
            "iso-2022-jp",
            "utf-16",
            "utf-16le",
            "utf-16be",
            "latin-1",
            "windows-1252",
        ]
        .into_iter()
        .map(str::to_string),
    );

    let mut best_text: Option<String> = None;
    let mut best_score = f64::NEG_INFINITY;
    let mut seen = std::collections::HashSet::new();
    for candidate in candidates {
        let normalized = candidate.trim().to_ascii_lowercase();
        if normalized.is_empty() || !seen.insert(normalized.clone()) {
            continue;
        }
        let encoding = if normalized == "utf-8-sig" {
            Some(encoding_rs::UTF_8)
        } else {
            Encoding::for_label(normalized.as_bytes())
        };
        let Some(encoding) = encoding else {
            continue;
        };
        let (decoded, _, _) = encoding.decode(data);
        let candidate_text = decoded.to_string();
        let score = score_decoded_text(&candidate_text);
        if score > best_score {
            best_text = Some(candidate_text);
            best_score = score;
        }
    }

    best_text.unwrap_or_else(|| String::from_utf8_lossy(data).to_string())
}

fn extract_charset(content_type: &str) -> Option<String> {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = RE.get_or_init(|| regex::Regex::new(r"charset=([^;]+)").expect("valid charset regex"));
    re.captures(content_type)
        .and_then(|caps| caps.get(1))
        .map(|m| {
            m.as_str()
                .trim()
                .trim_matches('"')
                .trim_matches('\'')
                .to_string()
        })
        .filter(|value| !value.is_empty())
}
