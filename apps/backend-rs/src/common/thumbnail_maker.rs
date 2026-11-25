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

/// The side of a thumbnail.
pub const THUMBNAIL_SIDE: u32 = 256;

/// A face's place in a picture, as fractions of the upright picture's width
/// and height (the photo store's `bbox_*`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FaceBox {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// The square of a `width` × `height` picture its thumbnail shows, as
/// `(x, y, side)`: the short side whole, and of the long side the middle,
/// moved only as far as it takes to hold the faces (thumbnail-square-faces-2026-11-24.md).
/// The faces are not put
/// in the middle and nothing is enlarged: a portrait with a face at its top
/// edge shows its top square, one with a face in the middle its middle one.
/// Faces that do not fit in one square together get the square on the middle
/// of the span they take.
///
/// A face is held with the head around it: a detector's box runs from the brows
/// to the chin, and a square that only just held it cut the hair off at its
/// edge, a shift too small to see ([`FACE_MARGIN_ABOVE`] and the others).
pub fn square_window(width: u32, height: u32, faces: &[FaceBox]) -> (u32, u32, u32) {
    let side = width.min(height);
    let along_x = width >= height;
    let long = if along_x { width } else { height };
    let spare = long - side;
    let centered = spare / 2;
    let span = faces
        .iter()
        .filter_map(|face| {
            let (start, length, before, after) = if along_x {
                (face.x, face.w, FACE_MARGIN_SIDE, FACE_MARGIN_SIDE)
            } else {
                (face.y, face.h, FACE_MARGIN_ABOVE, FACE_MARGIN_BELOW)
            };
            (start.is_finite() && length.is_finite() && length > 0.0).then(|| {
                let low = ((start - length * before) * long as f64).clamp(0.0, long as f64);
                let high = ((start + length * (1.0 + after)) * long as f64).clamp(0.0, long as f64);
                (low, high)
            })
        })
        .reduce(|(low, high), (other_low, other_high)| (low.min(other_low), high.max(other_high)));
    let start = match span {
        None => centered,
        Some((low, high)) => {
            let side = side as f64;
            let start = if high - low <= side {
                let mut start = centered as f64;
                if low < start {
                    start = low.floor();
                }
                if high > start + side {
                    start = high.ceil() - side;
                }
                start
            } else {
                ((low + high) / 2.0 - side / 2.0).round()
            };
            start.clamp(0.0, spare as f64) as u32
        }
    };
    if along_x {
        (start, 0, side)
    } else {
        (0, start, side)
    }
}

/// How much of a face's height above its box is the head (the forehead and the
/// hair), below it the chin and neck, and of its width at each side the ears:
/// what [`square_window`] holds with the face.
pub const FACE_MARGIN_ABOVE: f64 = 0.6;
pub const FACE_MARGIN_BELOW: f64 = 0.3;
pub const FACE_MARGIN_SIDE: f64 = 0.3;

/// The square thumbnail of an upright picture: [`square_window`], brought down
/// to [`THUMBNAIL_SIDE`] when it is larger, kept as it is when it is not.
pub fn square_thumbnail(img: &image::DynamicImage, faces: &[FaceBox]) -> image::DynamicImage {
    let (x, y, side) = square_window(img.width(), img.height(), faces);
    let square = img.crop_imm(x, y, side, side);
    if side > THUMBNAIL_SIDE {
        square.resize_exact(THUMBNAIL_SIDE, THUMBNAIL_SIDE, image::imageops::FilterType::Lanczos3)
    } else {
        square
    }
}

/// An upright picture of a file, and whether its thumbnails keep every pixel
/// (an icon's transparency and hard edges).
struct Raster {
    image: image::DynamicImage,
    lossless: bool,
}

impl Raster {
    fn encode(&self, image: &image::DynamicImage) -> Option<Vec<u8>> {
        if self.lossless {
            crate::common::thumbnail::encode_webp_lossless_rgba(image)
        } else {
            crate::common::thumbnail::encode_thumbnail_webp_lossy(image)
        }
    }

    /// The whole picture in a [`THUMBNAIL_SIDE`] box, as thumbnails were before
    /// they were square: what a viewer shows in place of the file. A picture
    /// that fits is kept as it is (`thumbnail` alone enlarged it to the box).
    fn whole(&self) -> Option<Vec<u8>> {
        if self.image.width() <= THUMBNAIL_SIDE && self.image.height() <= THUMBNAIL_SIDE {
            return self.encode(&self.image);
        }
        self.encode(&self.image.thumbnail(THUMBNAIL_SIDE, THUMBNAIL_SIDE))
    }

    fn square(&self, faces: &[FaceBox]) -> Option<Vec<u8>> {
        self.encode(&square_thumbnail(&self.image, faces))
    }
}

/// A file's two thumbnails: the square one of the lists and grids, and the
/// whole picture a viewer shows in place of a file the browser cannot draw.
pub struct Thumbnails {
    pub square: Vec<u8>,
    pub whole: Vec<u8>,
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

/// Both thumbnails of a file; the square one around `faces` (a photo's, once
/// they are known). `None` when the file draws nothing.
pub async fn generate_thumbnails(read_path: &std::path::Path, ext: &str, faces: Vec<FaceBox>) -> Option<Thumbnails> {
    let read_path_buf = read_path.to_path_buf();
    let ext_string = ext.to_string();
    tokio::task::spawn_blocking(move || {
        let raster = render_upright(read_path_buf, ext_string)?;
        Some(Thumbnails { square: raster.square(&faces)?, whole: raster.whole()? })
    })
    .await
    .unwrap_or(None)
}

/// The square thumbnail alone, around `faces`: a photo's again once its faces
/// are known (the whole one does not change with them).
pub async fn generate_square_thumbnail(read_path: &std::path::Path, ext: &str, faces: Vec<FaceBox>) -> Option<Vec<u8>> {
    let read_path_buf = read_path.to_path_buf();
    let ext_string = ext.to_string();
    tokio::task::spawn_blocking(move || render_upright(read_path_buf, ext_string)?.square(&faces))
        .await
        .unwrap_or(None)
}

/// The whole picture in a [`THUMBNAIL_SIDE`] box: what the photo analysis
/// reads of a format it cannot decode itself. Not cut square: the faces it
/// finds are placed as fractions of the whole picture.
pub async fn generate_whole_thumbnail_data(read_path: &std::path::Path, ext: &str) -> Option<Vec<u8>> {
    let read_path_buf = read_path.to_path_buf();
    let ext_string = ext.to_string();
    tokio::task::spawn_blocking(move || render_upright(read_path_buf, ext_string)?.whole())
        .await
        .unwrap_or(None)
}

/// The upright picture a file's thumbnails are made of.
fn render_upright(read_path_buf: std::path::PathBuf, ext_string: String) -> Option<Raster> {
        use image::ImageFormat;
        use image::{Rgba, RgbaImage};

        let make_3d_placeholder = || -> Option<Raster> {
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

            Some(Raster { image: image::DynamicImage::ImageRgba8(img), lossless: true })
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
            return Some(Raster { image: icon, lossless: true });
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
            let png = crate::common::parse_helper::icns_png(&read_path_buf).ok()?;
            return Some(Raster { image: crate::common::thumbnail::decode_image(&png).ok()?, lossless: true });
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
            return Some(Raster { image: img, lossless: false });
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
        Some(Raster { image: img, lossless: false })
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

#[cfg(test)]
mod square_tests {
    use super::{square_thumbnail, square_window, FaceBox, THUMBNAIL_SIDE};

    fn face(x: f64, y: f64, w: f64, h: f64) -> FaceBox {
        FaceBox { x, y, w, h }
    }

    /// The short side whole; of the long side the middle, with no face.
    #[test]
    fn without_faces_the_middle_square_is_shown() {
        assert_eq!(square_window(512, 1024, &[]), (0, 256, 512));
        assert_eq!(square_window(1024, 512, &[]), (256, 0, 512));
        assert_eq!(square_window(300, 300, &[]), (0, 0, 300));
    }

    /// The square moves only as far as it takes to hold the faces: a face at
    /// the top edge of a portrait shows its top square, one in the middle the
    /// middle one, one near the bottom the square that just reaches it.
    #[test]
    fn the_square_moves_only_as_far_as_the_faces_need() {
        // 512 wide, 1024 high: a face in the first rows.
        assert_eq!(square_window(512, 1024, &[face(0.4, 0.0, 0.2, 0.1)]), (0, 0, 512));
        // A face in the middle stays in the middle square.
        assert_eq!(square_window(512, 1024, &[face(0.4, 0.45, 0.2, 0.1)]), (0, 256, 512));
        // A face lower down (rows 900..950): the square ends just under its chin
        // and neck (0.3 of its height below, rows to 965).
        let (x, y, side) = square_window(512, 1024, &[face(0.4, 900.0 / 1024.0, 0.2, 50.0 / 1024.0)]);
        assert_eq!((x, side), (0, 512));
        assert_eq!(y, 965 - 512);
        // Landscape: a face at the right edge.
        assert_eq!(square_window(1024, 512, &[face(0.9, 0.3, 0.1, 0.2)]), (512, 0, 512));
    }

    /// Several people: the square holds them all when it can, and is on the
    /// middle of the span they take when it cannot.
    #[test]
    fn several_faces_are_held_together_or_centred_as_a_group() {
        // Two faces 100..200 and 500..560 of 1024 rows fit in 512 rows.
        let both = [face(0.1, 100.0 / 1024.0, 0.2, 100.0 / 1024.0), face(0.5, 500.0 / 1024.0, 0.2, 60.0 / 1024.0)];
        let (_, y, side) = square_window(512, 1024, &both);
        assert!(y <= 100 && y + side >= 560, "{y}");
        // Faces at both ends of 1024 rows cannot share 512: the middle of their span.
        let apart = [face(0.1, 0.0, 0.2, 0.05), face(0.1, 0.95, 0.2, 0.05)];
        assert_eq!(square_window(512, 1024, &apart), (0, 256, 512));
    }

    /// The head above a face is held too: a face whose box starts 150 rows above
    /// the middle square is shown with 0.6 of its height above it (the hair),
    /// not with the square's edge on its brows (3f18e2f93c968b8ef094dc0e5bbd42d6.png).
    #[test]
    fn the_head_above_a_face_is_held() {
        // 2976 × 4175, a face at rows 449..839: the middle square starts at 599.
        let box_ = face(0.537, 449.0 / 4175.0, 0.11, 390.0 / 4175.0);
        let (_, y, side) = square_window(2976, 4175, &[box_]);
        assert_eq!(side, 2976);
        // 0.6 of the face's 390 rows above it, floored to the row that holds them.
        assert!((449 - 235..=449 - 234).contains(&y), "{y}");
    }

    /// A box the analysis gave that is not a number moves nothing.
    #[test]
    fn a_broken_box_is_ignored() {
        // On a portrait only the vertical place counts.
        assert_eq!(square_window(512, 1024, &[face(0.1, f64::NAN, 0.1, 0.1)]), (0, 256, 512));
        assert_eq!(square_window(512, 1024, &[face(0.1, 0.0, 0.1, f64::INFINITY)]), (0, 256, 512));
        assert_eq!(square_window(512, 1024, &[face(0.0, 0.0, 0.1, 0.0)]), (0, 256, 512));
    }

    /// Nothing is enlarged: a picture smaller than the thumbnail is its own short
    /// side square, a larger one is brought down to the thumbnail's side.
    #[test]
    fn a_small_picture_is_not_enlarged() {
        let small = image::DynamicImage::new_rgb8(200, 100);
        let thumb = square_thumbnail(&small, &[]);
        assert_eq!((thumb.width(), thumb.height()), (100, 100));
        let large = image::DynamicImage::new_rgb8(1024, 512);
        let thumb = square_thumbnail(&large, &[]);
        assert_eq!((thumb.width(), thumb.height()), (THUMBNAIL_SIDE, THUMBNAIL_SIDE));
    }
}
