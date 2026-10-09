use crate::common::converter::Converter;
use image::DynamicImage;
use std::path::Path;

/// EXIF Orientation (1-8) read from the bytes already in memory, without a
/// process spawn. Understands JPEG (APP1 `Exif` segment) and TIFF-headed
/// files. `Some(1)` means "parsed, no orientation tag"; `None` means the
/// bytes are not a format this reader knows, so the caller may still ask
/// exiftool. The thumbnail path used to spawn exiftool (Perl, ~200 ms) per
/// image for this one tag (efficiency-fixes-2026-09-19.md 段 2).
pub fn read_orientation_from_bytes(data: &[u8]) -> Option<u16> {
    if data.starts_with(b"II*\0") || data.starts_with(b"MM\0*") {
        return Some(parse_tiff_orientation(data).unwrap_or(1));
    }
    if !data.starts_with(&[0xFF, 0xD8]) {
        return None;
    }
    let mut pos = 2usize;
    while pos + 4 <= data.len() {
        if data[pos] != 0xFF {
            return None;
        }
        let marker = data[pos + 1];
        // Standalone markers carry no length.
        if marker == 0xFF {
            pos += 1;
            continue;
        }
        if marker == 0x01 || (0xD0..=0xD8).contains(&marker) {
            pos += 2;
            continue;
        }
        // Start of scan / end of image: metadata segments are all behind us.
        if marker == 0xDA || marker == 0xD9 {
            return Some(1);
        }
        let len = u16::from_be_bytes([data[pos + 2], data[pos + 3]]) as usize;
        if len < 2 {
            return None;
        }
        let segment = data.get(pos + 4..pos + 2 + len)?;
        if marker == 0xE1 && segment.starts_with(b"Exif\0\0") {
            return Some(parse_tiff_orientation(&segment[6..]).unwrap_or(1));
        }
        pos += 2 + len;
    }
    None
}

/// Orientation tag (0x0112) from IFD0 of a TIFF structure.
fn parse_tiff_orientation(tiff: &[u8]) -> Option<u16> {
    let big_endian = match tiff.get(0..2)? {
        b"MM" => true,
        b"II" => false,
        _ => return None,
    };
    let rd16 = |offset: usize| -> Option<u16> {
        let b = tiff.get(offset..offset + 2)?;
        Some(if big_endian {
            u16::from_be_bytes([b[0], b[1]])
        } else {
            u16::from_le_bytes([b[0], b[1]])
        })
    };
    let rd32 = |offset: usize| -> Option<u32> {
        let b = tiff.get(offset..offset + 4)?;
        Some(if big_endian {
            u32::from_be_bytes([b[0], b[1], b[2], b[3]])
        } else {
            u32::from_le_bytes([b[0], b[1], b[2], b[3]])
        })
    };
    if rd16(2)? != 42 {
        return None;
    }
    let ifd = rd32(4)? as usize;
    let count = rd16(ifd)? as usize;
    for index in 0..count.min(512) {
        let entry = ifd + 2 + index * 12;
        if rd16(entry)? == 0x0112 {
            let value = match rd16(entry + 2)? {
                3 => rd16(entry + 8)?,
                4 => rd32(entry + 8)? as u16,
                _ => return None,
            };
            return (1..=8).contains(&value).then_some(value);
        }
    }
    None
}

/// One exiftool read or rewrite of a photo's tags; a wedged one is killed
/// (security-review-2026-10-06.md SR-71).
const EXIFTOOL_LIMIT: std::time::Duration = std::time::Duration::from_secs(60);

/// Reads the numeric EXIF Orientation tag (1-8) directly from the file via exiftool.
/// Returns 1 (normal) if the file has no orientation tag or exiftool fails.
/// The file goes in on stdin: exiftool runs as the converter user, who
/// cannot open it by its path (security-review-2026-10-06.md SR-44).
pub fn read_orientation_numeric(path: &Path) -> u16 {
    let mut command = Converter::new("exiftool");
    command.args(["-n", "-Orientation", "-s3", "-"]).stdin_file(path).limit_address_space(2 * 1024 * 1024 * 1024);
    match command.run_blocking(EXIFTOOL_LIMIT) {
        Ok(output) if output.status.success() => String::from_utf8_lossy(&output.stdout)
            .trim()
            .parse::<u16>()
            .unwrap_or(1),
        _ => 1,
    }
}

/// Writes the numeric EXIF Orientation tag back to the original file,
/// keeping the file's modification time.
///
/// Rotating is a change of orientation, not of content, so the photo must not
/// move to "today" in a listing or a timeline for having been turned upright
/// (rotate-touches-mtime-2026-09-21.md).
///
/// exiftool reads the original on stdin and writes the result to stdout: it
/// runs as the converter user, who can neither open the file nor write where
/// it is (security-review-2026-10-06.md SR-44). The result replaces the
/// original the way `-overwrite_original -P` did: written beside it, given
/// its owner, mode and times, and renamed over it.
pub fn write_orientation(path: &Path, orientation: u16) -> Result<(), String> {
    let original = std::fs::metadata(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut command = Converter::new("exiftool");
    command
        .args(["-n", &format!("-Orientation={orientation}"), "-o", "-", "-"])
        .stdin_file(path)
        .limit_address_space(2 * 1024 * 1024 * 1024);
    let output = command
        .run_blocking(EXIFTOOL_LIMIT)
        .map_err(|e| format!("exiftool {e}"))?;
    if !output.status.success() || output.stdout.is_empty() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("exiftool failed: {}", stderr.trim()));
    }
    replace_keeping_times(path, &output.stdout, &original)
        .map_err(|e| format!("the rotated file could not replace {}: {e}", path.display()))
}

/// Put `bytes` in place of `path`, with the owner, mode and times of the
/// file it replaces (`original`): a new file beside it, renamed over it.
fn replace_keeping_times(path: &Path, bytes: &[u8], original: &std::fs::Metadata) -> std::io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    let parent = path.parent().ok_or_else(|| std::io::Error::other("no parent directory"))?;
    let name = path.file_name().ok_or_else(|| std::io::Error::other("no file name"))?;
    let temp = parent.join(format!(".{}.rotate-{}", name.to_string_lossy(), uuid::Uuid::new_v4().simple()));
    let written = (|| {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .custom_flags(libc::O_NOFOLLOW)
            .mode(0o600)
            .open(&temp)?;
        file.write_all(bytes)?;
        std::os::unix::fs::fchown(&file, Some(original.uid()), Some(original.gid()))?;
        file.set_permissions(original.permissions())?;
        file.set_times(
            std::fs::FileTimes::new()
                .set_accessed(original.accessed()?)
                .set_modified(original.modified()?),
        )?;
        file.sync_all()?;
        std::fs::rename(&temp, path)
    })();
    if written.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    written
}

/// Bakes an EXIF orientation value into the pixel data of a decoded image.
pub fn apply_orientation(image: DynamicImage, orientation: u16) -> DynamicImage {
    match orientation {
        2 => image.fliph(),
        3 => image.rotate180(),
        4 => image.flipv(),
        5 => image.fliph().rotate270(),
        6 => image.rotate90(),
        7 => image.fliph().rotate90(),
        8 => image.rotate270(),
        _ => image,
    }
}

/// Converts exiftool's human-readable Orientation string (as stored in
/// media_metadata/photo_assets `orientation` columns) into the numeric 1-8 value.
pub fn orientation_string_to_numeric(s: &str) -> u16 {
    match s.trim() {
        "Rotate 90 CW" => 6,
        "Rotate 180" => 3,
        "Rotate 270 CW" => 8,
        "Mirror horizontal" => 2,
        "Mirror vertical" => 4,
        "Mirror horizontal and rotate 270 CW" => 5,
        "Mirror horizontal and rotate 90 CW" => 7,
        _ => 1,
    }
}

/// Converts a numeric 1-8 Orientation value back into exiftool's descriptive string,
/// so DB storage stays in the same format `exiftool -j` reads would produce.
pub fn numeric_to_orientation_string(n: u16) -> &'static str {
    match n {
        6 => "Rotate 90 CW",
        3 => "Rotate 180",
        8 => "Rotate 270 CW",
        2 => "Mirror horizontal",
        4 => "Mirror vertical",
        5 => "Mirror horizontal and rotate 270 CW",
        7 => "Mirror horizontal and rotate 90 CW",
        _ => "Horizontal (normal)",
    }
}

/// Maps a numeric Orientation value to the clockwise rotation (degrees) needed to
/// display the image correctly. Mirrored orientations (2/4/5/7) are treated as
/// their nearest pure-rotation base since the rotate-gesture feature only deals
/// in pure 0/90/180/270 rotations.
pub fn orientation_to_degrees(n: u16) -> u16 {
    match n {
        6 | 7 => 90,
        3 => 180,
        8 | 5 => 270,
        _ => 0,
    }
}

/// Maps a display rotation in degrees (0/90/180/270) to the numeric Orientation
/// value that produces it (pure rotation, no mirroring).
pub fn degrees_to_orientation(deg: u16) -> u16 {
    match deg {
        90 => 6,
        180 => 3,
        270 => 8,
        _ => 1,
    }
}

/// Normalizes an arbitrary signed degree delta applied to a current orientation
/// into one of 0/90/180/270.
pub fn normalize_degrees(deg: i32) -> u16 {
    let normalized = deg.rem_euclid(360);
    let snapped = ((normalized as f64 / 90.0).round() as i32 * 90).rem_euclid(360);
    snapped as u16
}

#[cfg(test)]
mod orientation_bytes_tests {
    use super::read_orientation_from_bytes;

    /// A JPEG with one APP1 Exif segment whose IFD0 holds Orientation = `value`.
    fn jpeg_with_orientation(value: u16, big_endian: bool) -> Vec<u8> {
        let mut tiff = Vec::new();
        if big_endian {
            tiff.extend_from_slice(b"MM\x00\x2a\x00\x00\x00\x08");
            tiff.extend_from_slice(&1u16.to_be_bytes()); // one entry
            tiff.extend_from_slice(&0x0112u16.to_be_bytes());
            tiff.extend_from_slice(&3u16.to_be_bytes());
            tiff.extend_from_slice(&1u32.to_be_bytes());
            tiff.extend_from_slice(&value.to_be_bytes());
            tiff.extend_from_slice(&[0, 0]);
            tiff.extend_from_slice(&0u32.to_be_bytes());
        } else {
            tiff.extend_from_slice(b"II\x2a\x00\x08\x00\x00\x00");
            tiff.extend_from_slice(&1u16.to_le_bytes());
            tiff.extend_from_slice(&0x0112u16.to_le_bytes());
            tiff.extend_from_slice(&3u16.to_le_bytes());
            tiff.extend_from_slice(&1u32.to_le_bytes());
            tiff.extend_from_slice(&value.to_le_bytes());
            tiff.extend_from_slice(&[0, 0]);
            tiff.extend_from_slice(&0u32.to_le_bytes());
        }
        let mut app1 = b"Exif\0\0".to_vec();
        app1.extend_from_slice(&tiff);
        let mut jpeg = vec![0xFF, 0xD8];
        // An APP0 segment first, to prove the walk skips unrelated segments.
        jpeg.extend_from_slice(&[0xFF, 0xE0, 0x00, 0x04, 0x4A, 0x46]);
        jpeg.extend_from_slice(&[0xFF, 0xE1]);
        jpeg.extend_from_slice(&((app1.len() + 2) as u16).to_be_bytes());
        jpeg.extend_from_slice(&app1);
        jpeg.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x02, 0xFF, 0xD9]);
        jpeg
    }

    #[test]
    fn reads_orientation_from_both_byte_orders() {
        assert_eq!(read_orientation_from_bytes(&jpeg_with_orientation(6, true)), Some(6));
        assert_eq!(read_orientation_from_bytes(&jpeg_with_orientation(8, false)), Some(8));
    }

    #[test]
    fn jpeg_without_exif_is_upright_and_unknown_bytes_are_none() {
        let plain = [0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x4A, 0x46, 0xFF, 0xDA, 0x00, 0x02];
        assert_eq!(read_orientation_from_bytes(&plain), Some(1));
        assert_eq!(read_orientation_from_bytes(b"\x89PNG\r\n\x1a\n...."), None);
        assert_eq!(read_orientation_from_bytes(&[]), None);
    }

    #[test]
    fn out_of_range_or_truncated_values_do_not_panic() {
        assert_eq!(read_orientation_from_bytes(&jpeg_with_orientation(0, true)), Some(1));
        let mut truncated = jpeg_with_orientation(3, true);
        truncated.truncate(20);
        let _ = read_orientation_from_bytes(&truncated);
    }
}
