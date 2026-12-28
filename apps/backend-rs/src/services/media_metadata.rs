//! A media file's metadata (EXIF, ffprobe) as the `media_metadata` table
//! keeps it: read from the file when the row is missing or older than the
//! file, and named by the file's path now. The table is
//! `stores::media_metadata`.

use crate::common::inode::Inode;
use crate::common::media_types::{extension_lower, media_kind_for_name};
use crate::storage::tree::TreeStore;
use crate::stores::media_metadata::{derive_media_mime, metadata_is_fresh, MediaMetadata, MediaMetadataStore};
use serde_json::Value;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

pub async fn ensure_media_metadata(
    store: &MediaMetadataStore,
    metadata_store: &TreeStore,
    files: &crate::fsops::FileOps,
    inode: &Arc<Inode>,
) -> Result<Option<MediaMetadata>, Box<dyn std::error::Error + Send + Sync>> {
    let file_uuid = inode.file_uuid.clone();
    let Some(extension) = extension_lower(&inode.name) else {
        return Ok(None);
    };
    let Some(media_type) = media_kind_for_name(&inode.name) else {
        return Ok(None);
    };
    // A name two types share is its bytes': a `.webm` of sound alone has no
    // row here, as an `.mp3` has none (webm-audio-only-remaining-2026-12-15.md R3).
    if crate::common::media_types::media_kind_by_head(&inode.name) {
        let Ok(readable) = files.read(inode) else {
            return Ok(None);
        };
        let (name, path) = (inode.name.clone(), readable.path().to_path_buf());
        let photo = tokio::task::spawn_blocking(move || crate::common::media_types::media_kind_at(&name, &path)).await.ok().flatten();
        if photo.is_none() {
            return Ok(None);
        }
    }
    let virtual_path =
        metadata_store.full_path(inode.id).unwrap_or_else(|_| inode.name.clone());
    let mime = derive_media_mime(&inode.name);

    let is_fresh = |existing: &MediaMetadata| metadata_is_fresh(existing, inode);
    if let Some(existing) = store.get_by_uuid(&file_uuid)? {
        if is_fresh(&existing) {
            return Ok(Some(project_media_metadata(metadata_store, existing)));
        }
    }

    // Two workers (media metadata, photo) debounce the same FsEvent for the
    // same 2 s and both land here; without this lock both saw "stale" and
    // both spawned exiftool / ffprobe. The second waits and re-reads
    // (efficiency-fixes-2026-09-19.md 段 2).
    let _probe_guard = store.lock_probe(&file_uuid).await;
    if let Some(existing) = store.get_by_uuid(&file_uuid)? {
        if is_fresh(&existing) {
            return Ok(Some(project_media_metadata(metadata_store, existing)));
        }
    }

    // media_metadata is the sole source of truth for image/video metadata.
    // Rebuild missing or stale rows from the file itself so this layer never
    // depends on Photo Explorer, RAG, or another metadata projection.
    // As its backend opened it (SR-91).
    let readable = files.read(inode).ok();
    let raw_metadata = match &readable {
        Some(readable) => {
            crate::common::metadata_extractor::extract_metadata(readable.path(), &inode.name).await
        }
        None => None,
    };

    let parsed = raw_metadata
        .as_deref()
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .map(|value| parse_media_metadata(&value, media_type))
        .unwrap_or_default();
    let now = unix_now();
    let record = MediaMetadata {
        file_uuid,
        ino: inode.id,
        virtual_path,
        filename: inode.name.clone(),
        media_type: media_type.to_string(),
        mime,
        extension,
        size: inode.size,
        width: parsed.width,
        height: parsed.height,
        duration_ms: parsed.duration_ms,
        captured_at: parsed.captured_at,
        modified_at: inode.mtime.duration_since(std::time::UNIX_EPOCH).ok().map(|since| since.as_secs() as i64),
        gps_lat: parsed.gps_lat,
        gps_lon: parsed.gps_lon,
        gps_alt: parsed.gps_alt,
        place_label: parsed.place_label,
        full_address: parsed.full_address,
        postal_code: parsed.postal_code,
        camera_make: parsed.camera_make,
        camera_model: parsed.camera_model,
        lens_model: parsed.lens_model,
        iso: parsed.iso,
        f_number: parsed.f_number,
        exposure_time: parsed.exposure_time,
        focal_length: parsed.focal_length,
        orientation: parsed.orientation,
        raw_metadata,
        extracted_at: Some(now),
        updated_at: now,
        source_version: inode.content_version as i64,
    };
    store.upsert(&record)?;
    // As every reader sees it: the place name the file has none of is the
    // geocoder's (`media_places`).
    match store.get_by_uuid(&record.file_uuid)? {
        Some(stored) => Ok(Some(project_media_metadata(metadata_store, stored))),
        None => Ok(Some(record)),
    }
}

/// Whether a "place name" is coordinates written out (`GPSPosition`, ISO
/// 6709, "35 deg 39' N, ..."): not a name a person reads. The file's name is
/// kept only when it is one; otherwise the place is the geocoder's
/// (`media_places`, architecture-review-photo-places-2026-10-18.md).
pub fn coordinate_like_place_label(value: &str) -> bool {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return false;
    }

    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("gpsposition") || lower.contains("iso6709") || lower.contains("deg") {
        return true;
    }
    let sign_count = trimmed.chars().filter(|ch| matches!(ch, '+' | '-')).count();
    if sign_count >= 2 && !trimmed.chars().any(|ch| ch.is_ascii_alphabetic()) {
        return true;
    }
    if trimmed.contains('°')
        || trimmed.contains('º')
        || trimmed.contains('′')
        || trimmed.contains('″')
    {
        return true;
    }

    let has_digit = trimmed.chars().any(|ch| ch.is_ascii_digit());
    let has_cardinal = trimmed
        .split(|ch: char| !ch.is_ascii_alphabetic())
        .any(|token| {
            matches!(
                token.to_ascii_uppercase().as_str(),
                "N" | "S" | "E" | "W" | "NORTH" | "SOUTH" | "EAST" | "WEST"
            )
        });
    let numeric_chunks = trimmed
        .split(|ch: char| !(ch.is_ascii_digit() || matches!(ch, '.' | '+' | '-' | ',')))
        .filter(|chunk| chunk.chars().any(|ch| ch.is_ascii_digit()))
        .count();

    has_digit
        && (has_cardinal
            || (numeric_chunks >= 2
                && (trimmed.contains(',') || trimmed.contains('+') || trimmed.contains('-'))))
}


#[derive(Default)]
struct ParsedMediaMetadata {
    width: Option<i64>,
    height: Option<i64>,
    duration_ms: Option<i64>,
    captured_at: Option<String>,
    gps_lat: Option<f64>,
    gps_lon: Option<f64>,
    gps_alt: Option<f64>,
    place_label: Option<String>,
    full_address: Option<String>,
    postal_code: Option<String>,
    camera_make: Option<String>,
    camera_model: Option<String>,
    lens_model: Option<String>,
    iso: Option<String>,
    f_number: Option<String>,
    exposure_time: Option<String>,
    focal_length: Option<String>,
    orientation: Option<String>,
}

fn parse_media_metadata(value: &Value, media_type: &str) -> ParsedMediaMetadata {
    if media_type == "video" {
        parse_ffprobe_metadata(value)
    } else {
        parse_exif_metadata(value)
    }
}

fn parse_exif_metadata(value: &Value) -> ParsedMediaMetadata {
    ParsedMediaMetadata {
        width: get_i64(value, &["ImageWidth"]).or_else(|| get_i64(value, &["ExifImageWidth"])),
        height: get_i64(value, &["ImageHeight"]).or_else(|| get_i64(value, &["ExifImageHeight"])),
        captured_at: get_string(value, &["DateTimeOriginal"])
            .or_else(|| get_string(value, &["CreateDate"]))
            .or_else(|| get_string(value, &["ModifyDate"]))
            .map(|value| normalize_capture_date(&value)),
        gps_lat: parse_exif_coordinate(value, &["GPSLatitude"], &["GPSLatitudeRef"]),
        gps_lon: parse_exif_coordinate(value, &["GPSLongitude"], &["GPSLongitudeRef"]),
        gps_alt: get_f64(value, &["GPSAltitude"]),
        place_label: first_string(value, &[&["Location"], &["City"], &["State"], &["Country"]])
            .filter(|label| !coordinate_like_place_label(label)),
        full_address: first_string(
            value,
            &[
                &["Address"],
                &["LocationShownLocationName"],
                &["LocationCreatedLocationName"],
            ],
        ),
        postal_code: first_string(
            value,
            &[
                &["PostalCode"],
                &["LocationShownPostalCode"],
                &["LocationCreatedPostalCode"],
            ],
        ),
        camera_make: get_string(value, &["Make"]),
        camera_model: get_string(value, &["Model"]),
        lens_model: get_string(value, &["LensModel"]).or_else(|| get_string(value, &["LensID"])),
        iso: get_string(value, &["ISO"]),
        f_number: get_string(value, &["FNumber"]),
        exposure_time: get_string(value, &["ExposureTime"]),
        focal_length: get_string(value, &["FocalLength"]),
        orientation: get_string(value, &["Orientation"]),
        ..ParsedMediaMetadata::default()
    }
}

fn parse_exif_coordinate(
    value: &Value,
    coordinate_path: &[&str],
    ref_path: &[&str],
) -> Option<f64> {
    let raw = get_value(value, coordinate_path)?;
    let ref_text = get_value(value, ref_path).and_then(value_text);
    value_text(raw).and_then(|text| parse_coordinate_text(&text, ref_text.as_deref()))
}

fn parse_ffprobe_metadata(value: &Value) -> ParsedMediaMetadata {
    let video_stream = value
        .get("streams")
        .and_then(Value::as_array)
        .and_then(|streams| {
            streams
                .iter()
                .find(|stream| stream.get("codec_type").and_then(Value::as_str) == Some("video"))
        });
    let format = value.get("format");
    let tags = format.and_then(|value| value.get("tags"));

    ParsedMediaMetadata {
        width: video_stream.and_then(|value| get_i64(value, &["width"])),
        height: video_stream.and_then(|value| get_i64(value, &["height"])),
        duration_ms: format
            .and_then(|value| get_f64(value, &["duration"]))
            .map(|seconds| (seconds * 1000.0).round() as i64),
        captured_at: tags
            .and_then(|value| get_string(value, &["creation_time"]))
            .map(|value| normalize_capture_date(&value)),
        place_label: tags
            .and_then(|value| first_string(value, &[&["location"]]))
            .filter(|label| !coordinate_like_place_label(label)),
        camera_make: tags.and_then(|value| {
            get_string(value, &["com.apple.quicktime.make"])
                .or_else(|| get_string(value, &["make"]))
        }),
        camera_model: tags.and_then(|value| {
            get_string(value, &["com.apple.quicktime.model"])
                .or_else(|| get_string(value, &["model"]))
        }),
        orientation: video_stream
            .and_then(|value| get_string(value, &["side_data_list", "0", "rotation"])),
        ..ParsedMediaMetadata::default()
    }
}

fn first_string(value: &Value, paths: &[&[&str]]) -> Option<String> {
    paths.iter().find_map(|path| get_string(value, path))
}

fn get_string(value: &Value, path: &[&str]) -> Option<String> {
    value_text(get_value(value, path)?)
}

fn get_i64(value: &Value, path: &[&str]) -> Option<i64> {
    let value = get_value(value, path)?;
    value
        .as_i64()
        .or_else(|| value.as_u64().map(|value| value as i64))
        .or_else(|| value.as_f64().map(|value| value.round() as i64))
        .or_else(|| value.as_str().and_then(|value| value.trim().parse().ok()))
}

fn get_f64(value: &Value, path: &[&str]) -> Option<f64> {
    let value = get_value(value, path)?;
    value
        .as_f64()
        .or_else(|| value.as_i64().map(|value| value as f64))
        .or_else(|| value.as_u64().map(|value| value as f64))
        .or_else(|| value.as_str().and_then(parse_f64_prefix))
}

fn value_text(value: &Value) -> Option<String> {
    match value {
        Value::String(value) => clean_optional(Some(value.clone())),
        Value::Number(value) => Some(value.to_string()),
        Value::Bool(value) => Some(value.to_string()),
        _ => None,
    }
}

fn get_value<'a>(value: &'a Value, path: &[&str]) -> Option<&'a Value> {
    let mut current = value;
    for part in path {
        current = match current {
            Value::Object(map) => map.get(*part)?,
            Value::Array(values) => values.get(part.parse::<usize>().ok()?)?,
            _ => return None,
        };
    }
    Some(current)
}

fn parse_coordinate_text(value: &str, ref_text: Option<&str>) -> Option<f64> {
    let hemisphere = parse_hemisphere(ref_text).or_else(|| parse_hemisphere(Some(value)));
    let numbers = extract_numeric_values(value);
    if numbers.is_empty() {
        return None;
    }

    let lower = value.to_ascii_lowercase();
    let has_dms_markers = value.contains('°')
        || value.contains('º')
        || value.contains('′')
        || value.contains('"')
        || value.contains('″')
        || lower.contains("deg")
        || lower.contains("degree");

    let mut coordinate = if numbers.len() >= 3 || (has_dms_markers && numbers.len() >= 2) {
        let degrees = numbers[0];
        let minutes = numbers.get(1).copied().unwrap_or(0.0);
        let seconds = numbers.get(2).copied().unwrap_or(0.0);
        let sign = if degrees < 0.0 { -1.0 } else { 1.0 };
        sign * (degrees.abs() + (minutes / 60.0) + (seconds / 3600.0))
    } else {
        numbers[0]
    };

    if let Some(sign) = hemisphere {
        coordinate = if sign < 0 {
            -coordinate.abs()
        } else {
            coordinate.abs()
        };
    }

    Some(coordinate)
}

fn parse_hemisphere(value: Option<&str>) -> Option<i8> {
    let text = value?.trim().to_uppercase();
    for token in text.split(|ch: char| !ch.is_ascii_alphabetic()) {
        match token {
            "N" | "NORTH" | "E" | "EAST" => return Some(1),
            "S" | "SOUTH" | "W" | "WEST" => return Some(-1),
            _ => {}
        }
    }
    None
}

fn extract_numeric_values(value: &str) -> Vec<f64> {
    let mut numbers = Vec::new();
    let mut current = String::new();

    for ch in value.chars() {
        if ch.is_ascii_digit() || matches!(ch, '.' | '-' | '+') {
            current.push(ch);
        } else if !current.is_empty() {
            if let Ok(parsed) = current.parse::<f64>() {
                numbers.push(parsed);
            }
            current.clear();
        }
    }

    if !current.is_empty() {
        if let Ok(parsed) = current.parse::<f64>() {
            numbers.push(parsed);
        }
    }

    numbers
}

fn parse_f64_prefix(value: &str) -> Option<f64> {
    let trimmed = value.trim();
    if let Ok(parsed) = trimmed.parse::<f64>() {
        return Some(parsed);
    }
    let prefix: String = trimmed
        .chars()
        .take_while(|ch| ch.is_ascii_digit() || matches!(ch, '.' | '-' | '+'))
        .collect();
    prefix.parse::<f64>().ok()
}

/// EXIF's `2024:01:02 03:04:05` as `2024-01-02T03:04:05`. The value is the
/// file's (exiftool, ffprobe), so it is cut by bytes only when its first 19 are
/// ASCII: a multi-byte character there used to panic the slicing, and with it
/// the worker that read the file (github-issues-2-13-2026-11-24.md A11).
fn normalize_capture_date(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.len() >= 19 && trimmed.as_bytes()[..19].is_ascii() {
        let bytes = trimmed.as_bytes();
        if bytes[4] == b':' && bytes[7] == b':' {
            return format!(
                "{}-{}-{}T{}",
                &trimmed[0..4],
                &trimmed[5..7],
                &trimmed[8..10],
                &trimmed[11..19]
            );
        }
    }
    trimmed.replace(' ', "T")
}

fn clean_optional(value: Option<String>) -> Option<String> {
    value
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

fn project_media_metadata(
    metadata_store: &TreeStore,
    mut metadata: MediaMetadata,
) -> MediaMetadata {
    if let Some(inode) = metadata_store.get_inode(metadata.ino).ok().flatten() {
        metadata.filename = inode.name.clone();
        metadata.virtual_path = metadata_store.full_path(metadata.ino)
            .unwrap_or_else(|_| inode.name.clone());
    } else {
        metadata.filename.clear();
        metadata.virtual_path.clear();
    }

    metadata
}

#[cfg(test)]
mod tests {

    /// A date a file wrote: the EXIF form is turned into ISO, and one with a
    /// multi-byte character where the cut falls is kept as it is, not a panic.
    #[test]
    fn a_capture_date_with_odd_characters_is_kept_not_cut() {
        assert_eq!(normalize_capture_date("2024:01:02 03:04:05"), "2024-01-02T03:04:05");
        assert_eq!(normalize_capture_date(" 2024:01:02 03:04:05+09:00 "), "2024-01-02T03:04:05");
        for odd in ["2024:01:0é 12:34:56", "2024:01:02 12:34:5é", "2024:01:02é12:34:56"] {
            assert_eq!(normalize_capture_date(odd), odd.replace(' ', "T"), "{odd}");
        }
    }

    use super::*;

    /// A coordinate string is not a place name; a name is.
    #[test]
    fn coordinate_like_place_label_detects_coordinate_strings() {
        assert!(coordinate_like_place_label(
            "35 deg 39' 43.0\" N, 139 deg 41' 30.0\" E"
        ));
        assert!(coordinate_like_place_label("+35.6895+139.6917/"));
        assert!(!coordinate_like_place_label("Tokyo"));
    }


    #[test]
    fn parses_exif_fields_into_normalized_metadata() {
        let value = serde_json::json!({
            "ImageWidth": 4032,
            "ImageHeight": 3024,
            "DateTimeOriginal": "2026:07:13 12:34:56",
            "GPSLatitude": "35 deg 39' 43.00\" N",
            "GPSLatitudeRef": "N",
            "GPSLongitude": "139 deg 41' 30.00\" E",
            "GPSLongitudeRef": "E",
            "Address": "東京都千代田区千代田1-1",
            "PostalCode": "100-8111",
            "Make": "Canon",
            "Model": "EOS R5",
            "LensModel": "RF24-70mm F2.8 L IS USM",
            "ISO": 400,
            "FNumber": 2.8,
            "ExposureTime": "1/250",
            "FocalLength": "50.0 mm"
        });

        let parsed = parse_media_metadata(&value, "image");
        assert_eq!(parsed.width, Some(4032));
        assert_eq!(parsed.captured_at.as_deref(), Some("2026-07-13T12:34:56"));
        assert!((parsed.gps_lat.expect("latitude") - 35.661_944_444_4).abs() < 1e-6);
        assert!((parsed.gps_lon.expect("longitude") - 139.691_666_666_7).abs() < 1e-6);
        assert_eq!(
            parsed.full_address.as_deref(),
            Some("東京都千代田区千代田1-1")
        );
        assert_eq!(parsed.postal_code.as_deref(), Some("100-8111"));
        assert_eq!(parsed.camera_model.as_deref(), Some("EOS R5"));
        assert_eq!(parsed.iso.as_deref(), Some("400"));
    }

    #[test]
    fn parses_southern_and_western_gps_coordinates_with_refs() {
        let value = serde_json::json!({
            "GPSLatitude": "37 deg 46' 30.0\"",
            "GPSLatitudeRef": "S",
            "GPSLongitude": "122 deg 25' 10.0\"",
            "GPSLongitudeRef": "W",
        });

        let parsed = parse_media_metadata(&value, "image");
        assert!((parsed.gps_lat.expect("latitude") + 37.775).abs() < 1e-6);
        assert!((parsed.gps_lon.expect("longitude") + 122.419_444_444_4).abs() < 1e-6);
    }
}
