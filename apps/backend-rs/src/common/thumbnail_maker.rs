//! The thumbnail of a file, made from its bytes: ffmpeg for video and audio
//! covers, ImageMagick and the decoders of `common::thumbnail` for pictures.
//! The thumbnail worker and the photo index call it; the cache paths and the
//! encoders are `common::thumbnail`.

/// Whether a file of `ext` may have a thumbnail; whether it does is the
/// file's row (`media_types::ext_info_at`), for `.ts` its first bytes.
pub fn is_thumbnail_supported_ext(ext: &str) -> bool {
    crate::common::media_types::may_have_thumbnail(ext)
}

/// The accelerator a thumbnail decodes with (`FS_THUMBNAIL_FFMPEG_HWACCEL`).
/// The values mean what `RAG_FFMPEG_HWACCEL`'s do (`auto` probes, through
/// `hwaccel::ffmpeg_hwaccel`); where `auto` meant software here and a probe
/// there, the two read the same word two ways (AR-37). The default is
/// software (`none`): a thumbnail decodes a single frame, and the GPU
/// context costs more than it saves (0.25 s in software against 0.87 s
/// through NVDEC for a 1080p frame).
fn configured_thumbnail_ffmpeg_hwaccel() -> Option<String> {
    let raw = crate::common::env::env_string("FS_THUMBNAIL_FFMPEG_HWACCEL", "none");
    match raw.trim().to_ascii_lowercase().as_str() {
        "" | "none" | "off" | "false" => None,
        "auto" => crate::common::hwaccel::ffmpeg_hwaccel().map(|accel| accel.name().to_string()),
        named => Some(named.to_string()),
    }
}

/// One tool run for a thumbnail. These run inside a media-job slot, so a
/// wedged one is killed rather than holding it (PA-159).
const THUMBNAIL_TOOL_LIMIT: std::time::Duration = std::time::Duration::from_secs(120);

/// The ffmpeg for one thumbnail run: with the GPU's nodes when a hardware
/// accelerator is asked for (FS_THUMBNAIL_FFMPEG_HWACCEL), which would
/// otherwise find none in a converter's private `/dev` and fall back to
/// software without saying so (security-review-2026-10-12.md SE-40).
fn thumbnail_ffmpeg(hwaccel: Option<&str>) -> crate::common::converter::Converter {
    let mut command = crate::common::ffmpeg::ffmpeg();
    if hwaccel.is_some() {
        command.with_gpu();
    }
    command
}

/// ffmpeg on `input`, with `before` as its input options (`-ss`) and
/// `after` as the output's.
fn run_thumbnail_ffmpeg(before: &[&str], input: &std::path::Path, after: &[&str]) -> Option<std::process::Output> {
    let run = |hwaccel: Option<&str>| -> Option<std::process::Output> {
        let mut command = thumbnail_ffmpeg(hwaccel);
        command.args(["-hide_banner", "-loglevel", "error", "-threads", "0"]);
        if let Some(hwaccel) = hwaccel {
            command.args(["-hwaccel", hwaccel]);
        }
        command.args(before).ffmpeg_input(input).args(after);
        command.run_blocking(THUMBNAIL_TOOL_LIMIT).ok()
    };

    if let Some(hwaccel) = configured_thumbnail_ffmpeg_hwaccel() {
        if let Some(output) = run(Some(hwaccel.as_str())) {
            if output.status.success() && !output.stdout.is_empty() {
                return Some(output);
            }
        }
    }

    run(None)
}

/// Where a video's poster frame is looked for, in seconds, in order.
///
/// One second in, as it always was. A fade from black or a title card on
/// black makes that frame black (a 224-byte thumbnail on dev), so a tenth
/// and then half of the way in come next.
fn video_poster_seek_points(duration_seconds: Option<f64>) -> Vec<f64> {
    let Some(duration) = duration_seconds.filter(|value| value.is_finite() && *value > 0.0) else {
        return vec![1.0];
    };
    if duration <= 1.0 {
        return vec![duration / 2.0];
    }
    let mut points = vec![1.0];
    for later in [duration * 0.1, duration * 0.5] {
        if later > points[points.len() - 1] + 0.5 {
            points.push(later);
        }
    }
    points
}

/// A frame too flat to stand for the video: black from a fade-in, white from
/// a flash or a blank title card. A night scene is dark, but its lights keep
/// the spread up. On dev the three flat one-second frames spread 6..12 and
/// the frames later in the same videos 31..56.
fn frame_is_blank(image: &image::DynamicImage) -> bool {
    let luma = image.thumbnail(64, 64).to_luma8();
    let count = luma.pixels().len().max(1) as f64;
    let mean = luma.pixels().map(|pixel| pixel.0[0] as f64).sum::<f64>() / count;
    let variance = luma
        .pixels()
        .map(|pixel| (pixel.0[0] as f64 - mean).powi(2))
        .sum::<f64>()
        / count;
    variance.sqrt() < 14.0
}

fn probe_duration_seconds(path: &std::path::Path) -> Option<f64> {
    let mut command = crate::common::ffmpeg::ffprobe(path);
    command.args([
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
    ]);
    let output = command.run_blocking(THUMBNAIL_TOOL_LIMIT).ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8_lossy(&output.stdout).trim().parse().ok()
}

/// The first frame at [`video_poster_seek_points`] that is not blank; if all
/// of them are, the first one found, which is what the thumbnail always was.
fn video_poster_frame(path: &std::path::Path) -> Option<Vec<u8>> {
    let mut blank = None;
    for seek in video_poster_seek_points(probe_duration_seconds(path)) {
        let seek = format!("{seek:.3}");
        let Some(output) = run_thumbnail_ffmpeg(
            &["-ss", seek.as_str()],
            path,
            &["-vframes", "1", "-f", "image2pipe", "-vcodec", "png", "-"],
        ) else {
            continue;
        };
        if !output.status.success() || output.stdout.is_empty() {
            continue;
        }
        match crate::common::thumbnail::decode_image(&output.stdout) {
            Ok(frame) if frame_is_blank(&frame) => {
                blank.get_or_insert(output.stdout);
            }
            // Undecodable here is no reason to drop it: the thumbnail step
            // after this decodes on its own terms, as it always did.
            _ => return Some(output.stdout),
        }
    }
    blank
}

/// ImageMagick reading `path` as its extension names (PA-154), then `args`,
/// to a PNG on stdout.
fn run_thumbnail_imagemagick(
    path: &std::path::Path,
    extension: &str,
    first_frame: bool,
    args: &[String],
) -> Option<std::process::Output> {
    let source = crate::common::imagemagick::Source::File { path, extension, first_frame };
    crate::common::imagemagick::run(
        &source,
        args,
        &crate::common::imagemagick::Sink::Stdout("png"),
        THUMBNAIL_TOOL_LIMIT,
        None,
    )
    .ok()
}

const HEIF_FAMILY_BRANDS: [&[u8; 4]; 10] = [
    b"heic", b"heix", b"heim", b"heis", b"hevc", b"hevx", b"mif1", b"msf1", b"avif", b"avis",
];

fn heif_family_brand_matches(brand: &[u8]) -> bool {
    HEIF_FAMILY_BRANDS
        .iter()
        .any(|supported| brand == supported.as_slice())
}

fn looks_like_heif_family_container(bytes: &[u8]) -> bool {
    if bytes.len() < 16 || &bytes[4..8] != b"ftyp" {
        return false;
    }

    heif_family_brand_matches(&bytes[8..12])
        || bytes[16..].as_chunks::<4>().0.iter().any(|brand| heif_family_brand_matches(brand))
}

fn decode_thumbnail_image(
    read_path: &std::path::Path,
    extension: &str,
    raw_data: &[u8],
    needs_imagemagick: bool,
) -> Option<(image::DynamicImage, bool)> {
    if let Ok(image) = crate::common::thumbnail::decode_image(raw_data) {
        return Some((image, false));
    }

    if looks_like_heif_family_container(raw_data) {
        let png = crate::common::thumbnail::decode_heic_primary_png(read_path, Some(512)).ok()?;
        let image = crate::common::thumbnail::decode_image(&png).ok()?;
        return Some((image, false));
    }

    if needs_imagemagick {
        return None;
    }

    // Read as what its name says, never as whatever its bytes look like: a
    // `.jpg` of PostScript went to Ghostscript (PA-154).
    crate::common::imagemagick::coder_for_extension(extension)?;
    let args = vec!["-auto-orient".to_string(), "-thumbnail".to_string(), "512x512>".to_string()];
    let output = run_thumbnail_imagemagick(read_path, extension, false, &args)?;
    let image = crate::common::thumbnail::decode_image(&output.stdout).ok()?;
    Some((image, true))
}

/// The thumbnail's WebP of an upright picture.
fn thumbnail_webp(img: &image::DynamicImage) -> Option<Vec<u8>> {
    let thumb = img.thumbnail(256, 256);
    crate::common::thumbnail::encode_thumbnail_webp_lossy(&thumb)
}

/// The most of a file's head that says it is a HEIF family container.
const HEIF_HEAD_BYTES: usize = 64 * 1024;

fn file_head(path: &std::path::Path) -> Vec<u8> {
    use std::io::Read;
    let mut head = Vec::new();
    if let Ok(file) = std::fs::File::open(path) {
        let _ = file.take(HEIF_HEAD_BYTES as u64).read_to_end(&mut head);
    }
    head
}

/// The orientation of a file whose bytes this does not parse, from exiftool
/// for the formats that carry one.
fn exiftool_orientation(path: &std::path::Path, extension: &str) -> u16 {
    if crate::common::media_types::is_exif_rotatable_extension(extension) {
        crate::common::exif_orientation::read_orientation_numeric(path)
    } else {
        1
    }
}

/// The upright picture of the user's file at `path` (named `extension`),
/// decoded by the parser helper (the `image` crate reads a stranger's bytes
/// there, not in the backend) and reduced to 512 a side. A file the crate
/// does not read is tried as a HEIF container, then as what its name says
/// through ImageMagick.
fn decode_user_picture(path: &std::path::Path, extension: &str) -> Option<image::DynamicImage> {
    match crate::common::parse_helper::image(path, 512) {
        Ok(decoded) => {
            // Direct decodes keep the source orientation metadata, so normalize it here.
            // The tag was read from the bytes in the helper; only formats
            // that reader does not parse fall back to exiftool.
            let orientation = decoded.orientation.unwrap_or_else(|| exiftool_orientation(path, extension));
            return Some(crate::common::exif_orientation::apply_orientation(decoded.image, orientation));
        }
        Err(error) => tracing::debug!(path = %path.display(), %error, "thumbnail: the picture was not decoded directly"),
    }
    if looks_like_heif_family_container(&file_head(path)) {
        let png = crate::common::thumbnail::decode_heic_primary_png(path, Some(512)).ok()?;
        let image = crate::common::thumbnail::decode_image(&png).ok()?;
        return Some(crate::common::exif_orientation::apply_orientation(image, exiftool_orientation(path, extension)));
    }
    // Read as what its name says, never as whatever its bytes look like: a
    // `.jpg` of PostScript went to Ghostscript (PA-154).
    crate::common::imagemagick::coder_for_extension(extension)?;
    let args = vec!["-auto-orient".to_string(), "-thumbnail".to_string(), "512x512>".to_string()];
    let output = run_thumbnail_imagemagick(path, extension, false, &args)?;
    crate::common::thumbnail::decode_image(&output.stdout).ok()
}

pub async fn generate_thumbnail_data(read_path: &std::path::Path, ext: &str) -> Option<Vec<u8>> {
    let read_path_buf = read_path.to_path_buf();
    let ext_string = ext.to_string();

    tokio::task::spawn_blocking(move || -> Option<Vec<u8>> {
        use image::ImageFormat;
        use image::{Rgba, RgbaImage};

        let make_3d_placeholder = || -> Option<Vec<u8>> {
            let size = 256u32;
            let mut img = RgbaImage::new(size, size);

            // Background gradient
            for y in 0..size {
                for x in 0..size {
                    let t = y as f32 / (size - 1) as f32;
                    let r = (16.0 + 24.0 * t) as u8;
                    let g = (20.0 + 36.0 * t) as u8;
                    let b = (34.0 + 72.0 * t) as u8;
                    img.put_pixel(x, y, Rgba([r, g, b, 255]));
                }
            }

            // Draw a simple "cube-like" wireframe icon
            let line =
                |img: &mut RgbaImage, mut x0: i32, mut y0: i32, x1: i32, y1: i32, c: Rgba<u8>| {
                    let dx = (x1 - x0).abs();
                    let sx = if x0 < x1 { 1 } else { -1 };
                    let dy = -(y1 - y0).abs();
                    let sy = if y0 < y1 { 1 } else { -1 };
                    let mut err = dx + dy;
                    loop {
                        if x0 >= 0 && y0 >= 0 && (x0 as u32) < size && (y0 as u32) < size {
                            img.put_pixel(x0 as u32, y0 as u32, c);
                        }
                        if x0 == x1 && y0 == y1 {
                            break;
                        }
                        let e2 = 2 * err;
                        if e2 >= dy {
                            err += dy;
                            x0 += sx;
                        }
                        if e2 <= dx {
                            err += dx;
                            y0 += sy;
                        }
                    }
                };

            let c1 = Rgba([156, 163, 175, 255]);
            let c2 = Rgba([99, 102, 241, 255]);
            let (x, y, w, h) = (72i32, 84i32, 88i32, 72i32);
            let ox = 24i32;
            let oy = -20i32;

            // front
            line(&mut img, x, y, x + w, y, c1);
            line(&mut img, x + w, y, x + w, y + h, c1);
            line(&mut img, x + w, y + h, x, y + h, c1);
            line(&mut img, x, y + h, x, y, c1);
            // back
            line(&mut img, x + ox, y + oy, x + w + ox, y + oy, c2);
            line(&mut img, x + w + ox, y + oy, x + w + ox, y + h + oy, c2);
            line(&mut img, x + w + ox, y + h + oy, x + ox, y + h + oy, c2);
            line(&mut img, x + ox, y + h + oy, x + ox, y + oy, c2);
            // connectors
            line(&mut img, x, y, x + ox, y + oy, c2);
            line(&mut img, x + w, y, x + w + ox, y + oy, c2);
            line(&mut img, x + w, y + h, x + w + ox, y + h + oy, c2);
            line(&mut img, x, y + h, x + ox, y + h + oy, c2);

            let mut buf = std::io::Cursor::new(Vec::new());
            image::DynamicImage::ImageRgba8(img)
                .write_to(&mut buf, ImageFormat::Png)
                .ok()?;
            Some(buf.into_inner())
        };

        use crate::common::media_types::Thumb;
        let thumb = crate::common::media_types::ext_info_at(&ext_string, &read_path_buf)?.thumb()?;
        if thumb == Thumb::Icon {
            // Windows executables: render the embedded application icon
            // (icon index 0) with its transparency preserved. No icon group
            // means no thumbnail, and the client falls back to the generic icon.
            // Read in the parser helper, which reduces it to 256 a side.
            let icon = match crate::common::parse_helper::pe_icon(&read_path_buf, 256) {
                Ok(icon) => icon.image,
                Err(error) => {
                    tracing::debug!(%error, "thumbnail: no icon of this program");
                    return None;
                }
            };
            return crate::common::thumbnail::encode_webp_lossless_rgba(&icon);
        }

        let is_video = thumb == Thumb::Frame;
        let is_audio = thumb == Thumb::CoverArt;
        let is_3d = thumb == Thumb::Placeholder;
        let needs_imagemagick = thumb == Thumb::ImageMagick;
        let needs_ffmpeg_image_fallback = matches!(ext_string.as_str(), "apng" | "avif");
        let is_heic = matches!(ext_string.as_str(), "heic" | "heif");
        let is_jxr = ext_string == "jxr";
        let needs_first_frame = matches!(
            ext_string.as_str(),
            "apng"
                | "arw"
                | "avif"
                | "cr2"
                | "cr3"
                | "dng"
                | "j2c"
                | "j2k"
                | "jp2"
                | "jpc"
                | "jxl"
                | "nef"
                | "orf"
                | "psb"
                | "psd"
                | "raf"
                | "rw2"
        );
        let is_xbm = ext_string == "xbm";
        let is_xpm = ext_string == "xpm";
        let is_xcf = ext_string == "xcf";
        let is_svg = ext_string == "svg";
        let is_icns = ext_string == "icns";
        let is_ani = ext_string == "ani";

        let raw_data = if is_video {
            if let Some(frame) = video_poster_frame(&read_path_buf) {
                frame
            } else {
                // FALLBACK: Try to extract cover art (for audio-only containers)
                run_thumbnail_ffmpeg(
                    &[],
                    &read_path_buf,
                    &["-an", "-vframes", "1", "-f", "image2pipe", "-vcodec", "png", "-"],
                )
                .filter(|o| o.status.success() && !o.stdout.is_empty())
                .map(|o| o.stdout)?
            }
        } else if is_audio {
            // Extract cover art using ffmpeg
            let output = run_thumbnail_ffmpeg(
                &[],
                &read_path_buf,
                &["-an", "-vframes", "1", "-f", "image2pipe", "-vcodec", "png", "-"],
            )?;

            if !output.status.success() || output.stdout.is_empty() {
                return None; // No cover art
            }
            output.stdout
        } else if is_ani {
            // ImageMagick has no ANI reader (ani-thumbnail-imagemagick-2026-10-23.md).
            let frame = match crate::common::parse_helper::ani_frame(&read_path_buf) {
                Ok(frame) => frame.image,
                Err(error) => {
                    tracing::debug!(path = %read_path_buf.display(), %error, "thumbnail: not an ANI this reads");
                    return None;
                }
            };
            let mut buf = std::io::Cursor::new(Vec::new());
            frame.write_to(&mut buf, ImageFormat::Png).ok()?;
            buf.into_inner()
        } else if is_icns {
            // The icns crate reads it in the parser helper, which sends the
            // largest icon as the PNG the crate wrote.
            return crate::common::parse_helper::icns_png(&read_path_buf).ok();
        } else if is_heic {
            match crate::common::thumbnail::decode_heic_primary_png(&read_path_buf, Some(512)) {
                Ok(bytes) => bytes,
                Err(error) => {
                    tracing::warn!(
                        path = %read_path_buf.display(),
                        %error,
                        "thumbnail: failed to decode the HEIC primary image"
                    );
                    return None;
                }
            }
        } else if is_jxr {
            match crate::common::thumbnail::decode_jxr_primary_png(&read_path_buf, Some(512)) {
                Ok(bytes) => bytes,
                Err(error) => {
                    tracing::warn!(
                        path = %read_path_buf.display(),
                        %error,
                        "thumbnail: failed to decode the JXR primary image"
                    );
                    return None;
                }
            }
        } else if is_svg {
            // Not ImageMagick, which draws SVG through MVG (PA-154).
            match crate::common::thumbnail::render_svg_png(&read_path_buf, 512) {
                Ok(png) => png,
                Err(error) => {
                    tracing::debug!(%error, "thumbnail: SVG could not be drawn");
                    return None;
                }
            }
        } else if needs_imagemagick {
            // Convert layered, RAW, vector, and browser-unfriendly image formats to PNG.
            // The input names its coder: the file is read as what its name
            // says, or not at all (PA-154).
            if crate::common::imagemagick::coder_for_extension(&ext_string).is_none() {
                tracing::debug!(ext = ext_string, "thumbnail: no ImageMagick coder reads this extension");
                return None;
            }
            let mut args = Vec::new();
            if is_xbm {
                // XBM is 1-bit; flatten to white background for predictable thumbnails.
                args.push("-background".to_string());
                args.push("white".to_string());
                args.push("-alpha".to_string());
                args.push("remove".to_string());
            } else if is_xcf || is_xpm {
                // For XCF/XPM, flatten to ensure alpha/layers are merged deterministically.
                args.push("-flatten".to_string());
            }
            args.push("-auto-orient".to_string());
            args.push("-thumbnail".to_string());
            args.push("512x512>".to_string());

            let output = run_thumbnail_imagemagick(&read_path_buf, &ext_string, needs_first_frame, &args);
            if let Some(output) =
                output.filter(|output| output.status.success() && !output.stdout.is_empty())
            {
                output.stdout
            } else if needs_ffmpeg_image_fallback {
                let fallback = run_thumbnail_ffmpeg(
                    &[],
                    &read_path_buf,
                    &["-map", "0:v:0", "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"],
                )?;

                if !fallback.status.success() || fallback.stdout.is_empty() {
                    tracing::debug!(ext = ext_string, "ImageMagick conversion failed");
                    return None;
                }
                fallback.stdout
            } else {
                tracing::debug!(ext = ext_string, "ImageMagick conversion failed");
                return None;
            }
        } else if is_3d {
            // 3D formats do not have a generic decoder here; provide a deterministic placeholder.
            return make_3d_placeholder();
        } else {
            // The user's own picture: decoded in the parser helper, which
            // holds it only if it is small enough to hold (SR-31).
            let img = decode_user_picture(&read_path_buf, &ext_string)?;
            return thumbnail_webp(&img);
        };

        let (mut img, baked_orientation) =
            decode_thumbnail_image(&read_path_buf, &ext_string, &raw_data, needs_imagemagick)?;
        if !baked_orientation {
            // Direct decodes keep the source orientation metadata, so normalize it here.
            // The bytes are already in memory: read the tag from them and only
            // fall back to exiftool for formats this reader does not parse.
            let orientation = crate::common::exif_orientation::read_orientation_from_bytes(&raw_data)
                .unwrap_or_else(|| {
                    if crate::common::media_types::is_exif_rotatable_extension(&ext_string) {
                        crate::common::exif_orientation::read_orientation_numeric(&read_path_buf)
                    } else {
                        1
                    }
                });
            img = crate::common::exif_orientation::apply_orientation(img, orientation);
        }
        thumbnail_webp(&img)
    })
    .await
    .unwrap_or(None)
}

#[cfg(test)]
mod video_poster_tests {
    use super::{frame_is_blank, thumbnail_ffmpeg, video_poster_seek_points};

    /// SE-40: a thumbnail run with a hardware accelerator named has the
    /// GPU's nodes, and the software run does not.
    #[test]
    fn a_named_hardware_accelerator_gets_the_gpu() {
        assert!(thumbnail_ffmpeg(Some("cuda")).uses_gpu());
        assert!(!thumbnail_ffmpeg(None).uses_gpu());
    }

    #[test]
    fn a_long_video_is_tried_later_in_when_the_first_frame_is_black() {
        assert_eq!(video_poster_seek_points(Some(60.0)), vec![1.0, 6.0, 30.0]);
        assert_eq!(video_poster_seek_points(Some(5.0)), vec![1.0, 2.5]);
        assert_eq!(video_poster_seek_points(Some(0.8)), vec![0.4]);
        assert_eq!(video_poster_seek_points(None), vec![1.0]);
    }

    #[test]
    fn flat_frames_are_blank_and_a_dark_scene_with_lights_is_not() {
        let flat = |value| image::DynamicImage::ImageLuma8(image::GrayImage::from_pixel(64, 36, image::Luma([value])));
        assert!(frame_is_blank(&flat(4)), "black from a fade-in");
        assert!(frame_is_blank(&flat(250)), "white from a flash");
        let mut night = image::GrayImage::from_pixel(64, 36, image::Luma([10]));
        for x in (0..64).step_by(6) {
            for y in 10..20 {
                night.put_pixel(x, y, image::Luma([230]));
            }
        }
        assert!(!frame_is_blank(&image::DynamicImage::ImageLuma8(night)));
        let day = image::GrayImage::from_fn(64, 36, |x, y| image::Luma([(x * 3 + y * 2) as u8]));
        assert!(!frame_is_blank(&image::DynamicImage::ImageLuma8(day)));
    }
}

#[cfg(test)]
mod thumbnail_decode_tests {
    use super::looks_like_heif_family_container;

    #[test]
    fn detects_heif_family_ftyp_boxes() {
        let heif_bytes = b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00";
        assert!(looks_like_heif_family_container(heif_bytes));
    }

    #[test]
    fn ignores_png_magic_bytes() {
        let png_bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x00IHDR";
        assert!(!looks_like_heif_family_container(png_bytes));
    }
}
