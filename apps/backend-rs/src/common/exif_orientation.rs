use image::DynamicImage;
use std::path::Path;
use std::process::Command;

/// Reads the numeric EXIF Orientation tag (1-8) directly from the file via exiftool.
/// Returns 1 (normal) if the file has no orientation tag or exiftool fails.
pub fn read_orientation_numeric(path: &Path) -> u16 {
    let Some(path_str) = path.to_str() else {
        return 1;
    };
    let output = Command::new("exiftool")
        .args(["-n", "-Orientation", "-s3", path_str])
        .output();
    match output {
        Ok(output) if output.status.success() => String::from_utf8_lossy(&output.stdout)
            .trim()
            .parse::<u16>()
            .unwrap_or(1),
        _ => 1,
    }
}

/// Writes the numeric EXIF Orientation tag back to the original file in place.
pub fn write_orientation(path: &Path, orientation: u16) -> Result<(), String> {
    let path_str = path
        .to_str()
        .ok_or_else(|| "Invalid file path".to_string())?;
    let output = Command::new("exiftool")
        .args([
            "-n",
            &format!("-Orientation={orientation}"),
            "-overwrite_original",
            path_str,
        ])
        .output()
        .map_err(|e| format!("exiftool failed to start: {e}"))?;
    if output.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr);
        Err(format!("exiftool failed: {}", stderr.trim()))
    }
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
