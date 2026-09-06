//! Conversions between the typed storage form of media metadata and the text
//! form the API and the extractor use.
//!
//! Storage (stage 4 of the DB redesign): capture time is an INTEGER of UTC
//! seconds; ISO, aperture, exposure time and focal length are REAL so they can
//! be range-filtered and sorted. The API keeps the text form the frontend and
//! the extractor already speak ("2026-07-13T12:34:56", "1/250", "50 mm").
//!
//! EXIF capture times carry no zone; they are treated as UTC both ways so the
//! round trip is exact.

use chrono::{DateTime, NaiveDate, NaiveDateTime, TimeZone, Utc};

/// Parse a capture time in any of the shapes that reach us: normalised
/// "YYYY-MM-DDTHH:MM:SS[.fff][Z|±hh:mm]", EXIF "YYYY:MM:DD HH:MM:SS", or a
/// bare "YYYY-MM-DD" (midnight).
pub fn capture_epoch(text: &str) -> Option<i64> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        return Some(dt.timestamp());
    }
    let normalized = trimmed.replace(' ', "T");
    for format in [
        "%Y-%m-%dT%H:%M:%S%.f",
        "%Y-%m-%dT%H:%M:%S",
        "%Y:%m:%dT%H:%M:%S%.f",
        "%Y:%m:%dT%H:%M:%S",
        "%Y-%m-%dT%H:%M",
    ] {
        if let Ok(dt) = NaiveDateTime::parse_from_str(&normalized, format) {
            return Some(dt.and_utc().timestamp());
        }
    }
    if let Ok(dt) = NaiveDateTime::parse_from_str(trimmed.trim_end_matches('Z'), "%Y-%m-%dT%H:%M:%S%.f") {
        return Some(dt.and_utc().timestamp());
    }
    if let Ok(date) = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
        return date.and_hms_opt(0, 0, 0).map(|dt| dt.and_utc().timestamp());
    }
    None
}

/// Upper bound for an inclusive "until" filter: a bare date means the end of
/// that day; anything more precise is used as-is.
pub fn capture_epoch_upper_bound(text: &str) -> Option<i64> {
    let trimmed = text.trim();
    if let Ok(date) = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
        return date
            .and_hms_opt(23, 59, 59)
            .map(|dt| dt.and_utc().timestamp());
    }
    capture_epoch(trimmed)
}

/// Text form of a stored capture time ("2026-07-13T12:34:56", no zone).
pub fn capture_text(epoch: i64) -> String {
    Utc.timestamp_opt(epoch, 0)
        .single()
        .map(|dt| dt.format("%Y-%m-%dT%H:%M:%S").to_string())
        .unwrap_or_default()
}

/// RFC 3339 text of a UTC epoch, for logs and event feeds.
pub fn rfc3339_text(epoch: i64) -> String {
    Utc.timestamp_opt(epoch, 0)
        .single()
        .map(|dt| dt.to_rfc3339())
        .unwrap_or_default()
}

/// First number in an EXIF text value. Fractions ("1/250") are evaluated,
/// units ("50 mm", "f/2.8", "ISO 100") are ignored.
pub fn exif_number(text: &str) -> Option<f64> {
    enum Tok {
        Num(f64),
        Slash,
    }
    let mut toks: Vec<Tok> = Vec::new();
    let mut cur = String::new();
    for ch in text.chars() {
        if ch.is_ascii_digit() || ch == '.' || ((ch == '-' || ch == '+') && cur.is_empty()) {
            cur.push(ch);
            continue;
        }
        if !cur.is_empty() {
            if let Ok(v) = cur.parse::<f64>() {
                toks.push(Tok::Num(v));
            }
            cur.clear();
        }
        if ch == '/' {
            toks.push(Tok::Slash);
        }
    }
    if !cur.is_empty() {
        if let Ok(v) = cur.parse::<f64>() {
            toks.push(Tok::Num(v));
        }
    }
    for (i, tok) in toks.iter().enumerate() {
        if let Tok::Num(n) = tok {
            if let (Some(Tok::Slash), Some(Tok::Num(d))) = (toks.get(i + 1), toks.get(i + 2)) {
                if *d != 0.0 {
                    return Some(n / d).filter(|v| v.is_finite());
                }
            }
            return Some(*n).filter(|v| v.is_finite());
        }
    }
    None
}

fn trim_float(value: f64) -> String {
    let text = format!("{value:.3}");
    let text = text.trim_end_matches('0').trim_end_matches('.');
    if text.is_empty() || text == "-" {
        "0".to_string()
    } else {
        text.to_string()
    }
}

pub fn format_iso(value: f64) -> String {
    if (value - value.round()).abs() < 1e-6 {
        format!("{}", value.round() as i64)
    } else {
        trim_float(value)
    }
}

pub fn format_f_number(value: f64) -> String {
    trim_float(value)
}

/// Seconds → shutter speed text: 0.004 → "1/250", 2.5 → "2.5".
pub fn format_exposure_time(value: f64) -> String {
    if value > 0.0 && value < 1.0 {
        let denominator = (1.0 / value).round();
        if denominator >= 1.0 && ((1.0 / denominator) - value).abs() / value < 0.02 {
            return format!("1/{}", denominator as i64);
        }
    }
    trim_float(value)
}

pub fn format_focal_length(value: f64) -> String {
    format!("{} mm", trim_float(value))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capture_times_round_trip_as_utc() {
        let epoch = capture_epoch("2026-07-13T12:34:56").unwrap();
        assert_eq!(capture_text(epoch), "2026-07-13T12:34:56");
        assert_eq!(capture_epoch("2026-07-13T12:34:56Z"), Some(epoch));
        assert_eq!(capture_epoch("2026:07:13 12:34:56"), Some(epoch));
        assert_eq!(capture_epoch("2026-07-13T12:34:56.123"), Some(epoch));
        assert_eq!(
            capture_epoch("2026-07-13T21:34:56+09:00"),
            Some(epoch),
            "offsets are honoured"
        );
        assert_eq!(capture_epoch("2026-07-13"), Some(epoch - 12 * 3600 - 34 * 60 - 56));
        assert_eq!(
            capture_epoch_upper_bound("2026-07-13"),
            Some(capture_epoch("2026-07-13T23:59:59").unwrap())
        );
        assert_eq!(capture_epoch("garbage"), None);
    }

    #[test]
    fn exif_numbers_parse_and_format() {
        assert_eq!(exif_number("100"), Some(100.0));
        assert_eq!(exif_number("ISO 6400"), Some(6400.0));
        assert_eq!(exif_number("1/250"), Some(1.0 / 250.0));
        assert_eq!(exif_number("f/2.8"), Some(2.8));
        assert_eq!(exif_number("2.8"), Some(2.8));
        assert_eq!(exif_number("50 mm"), Some(50.0));
        assert_eq!(exif_number("50.0 mm (35 mm equivalent: 75.0 mm)"), Some(50.0));
        assert_eq!(exif_number(""), None);
        assert_eq!(format_iso(100.0), "100");
        assert_eq!(format_f_number(2.8), "2.8");
        assert_eq!(format_f_number(4.0), "4");
        assert_eq!(format_exposure_time(1.0 / 250.0), "1/250");
        assert_eq!(format_exposure_time(2.5), "2.5");
        assert_eq!(format_exposure_time(1.0), "1");
        assert_eq!(format_focal_length(50.0), "50 mm");
    }
}
