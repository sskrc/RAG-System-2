use image::imageops::overlay;
use image::{DynamicImage, ImageFormat, Rgba, RgbaImage};
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::common::converter::{Converter, Workspace};
use crate::common::imagemagick;

pub const THUMBNAIL_WEBP_QUALITY: u8 = 60;
const HEIC_PRIMARY_CACHE_VERSION: &str = "heic-primary-v1";

pub fn heic_primary_cache_marker_path(path: &Path) -> PathBuf {
    let mut marker = path.as_os_str().to_os_string();
    marker.push(".");
    marker.push(HEIC_PRIMARY_CACHE_VERSION);
    PathBuf::from(marker)
}

/// How long a negative marker (see [`thumbnail_negative_marker_path`]) keeps
/// the reconcile pass from retrying. Long enough that a library of cover-less
/// audio is not re-probed every half hour; short enough that a transient
/// failure (ffmpeg taken down by a restart, a full disk) is retried
/// eventually.
pub const THUMBNAIL_NEGATIVE_MARKER_TTL: std::time::Duration =
    std::time::Duration::from_secs(7 * 24 * 60 * 60);

/// Marker written next to the thumbnail path when generation ran and produced
/// nothing (audio without cover art, a file no decoder accepts).
/// `needs_thumbnail` treats a marker younger than the TTL as "done", so the
/// reconcile pass stops running ffmpeg on the same files every pass and stops
/// reporting them as generated (photo-preview-cache-loss-2026-09-20.md). It is
/// removed together with the thumbnail whenever the file changes.
pub fn thumbnail_negative_marker_path(path: &Path) -> PathBuf {
    let mut marker = path.as_os_str().to_os_string();
    marker.push(".nothumb");
    PathBuf::from(marker)
}

/// Whether a negative marker exists and is still within its TTL.
pub fn thumbnail_negative_marker_is_current(marker: &Path) -> bool {
    std::fs::metadata(marker)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|modified| modified.elapsed().ok())
        .is_some_and(|age| age < THUMBNAIL_NEGATIVE_MARKER_TTL)
}

/// How long one external decoder may run on one file.
const DECODER_LIMIT: std::time::Duration = std::time::Duration::from_secs(120);

/// The largest original a thumbnail or a face crop reads whole into the
/// backend's memory to decode itself. A `.png` the size of the free memory
/// was read in full before the image crate's limits could look at it, and
/// the OOM killer took the backend with it (security-review-2026-10-06.md
/// SR-31). The files ImageMagick, ffmpeg or the HEIC tool decode are read by
/// them from disk, not held here.
pub const MAX_IN_MEMORY_DECODE_BYTES: u64 = 256 * 1024 * 1024;

/// The bytes of `path`, unless it is larger than
/// [`MAX_IN_MEMORY_DECODE_BYTES`] (or grows past it while being read).
pub fn read_for_decode(path: &Path) -> Option<Vec<u8>> {
    let file = std::fs::File::open(path).ok()?;
    match read_capped(file) {
        Ok(bytes) => Some(bytes),
        Err(error) => {
            tracing::debug!(path = %path.display(), %error, "not read to decode in memory; no thumbnail");
            None
        }
    }
}

/// The bytes of `file`, unless it is larger than
/// [`MAX_IN_MEMORY_DECODE_BYTES`] (or grows past it while being read).
pub fn read_capped(file: std::fs::File) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let size = file.metadata().map_err(|error| error.to_string())?.len();
    if size > MAX_IN_MEMORY_DECODE_BYTES {
        return Err(format!("{size} bytes, too large to decode in memory"));
    }
    let mut bytes = Vec::with_capacity(size as usize);
    file.take(MAX_IN_MEMORY_DECODE_BYTES + 1).read_to_end(&mut bytes).map_err(|error| error.to_string())?;
    if bytes.len() as u64 > MAX_IN_MEMORY_DECODE_BYTES {
        return Err("grew too large to decode in memory".to_string());
    }
    Ok(bytes)
}

/// The limits an in-memory decode runs under: the ImageMagick policy's 32K
/// pixels a side, and the image crate's 512 MiB for the pixels.
fn decode_limits() -> image::Limits {
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(32 * 1024);
    limits.max_image_height = Some(32 * 1024);
    limits.max_alloc = Some(512 * 1024 * 1024);
    limits
}

/// Decode `bytes` (the format from its content) under [`decode_limits`].
pub fn decode_image(bytes: &[u8]) -> image::ImageResult<DynamicImage> {
    // The float and 16-bit DDS the image crate does not read (`dds_float`).
    if let Some(decoded) = super::dds_float::decode(bytes) {
        return decoded.map_err(|error| image::ImageError::IoError(std::io::Error::other(error)));
    }
    let mut reader = image::ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    reader.limits(decode_limits());
    reader.decode()
}

/// The most a decoder's output in its workspace may hold to be read back:
/// a full-size picture as PNG or TIFF.
pub(crate) const DECODED_MAX_BYTES: u64 = 1024 * 1024 * 1024;

/// JxrDecApp on `input` (a name in `workspace`) into `output` (another).
fn run_jxr_decoder(
    workspace: &Arc<Workspace>,
    input: &str,
    output: &str,
    alpha_decode: u8,
    format_code: Option<u8>,
) -> Result<(), String> {
    let alpha_decode = alpha_decode.to_string();
    let mut command = Converter::in_workspace("JxrDecApp", workspace);
    command.args(["-i", input, "-o", output, "-a", alpha_decode.as_str()]);
    if let Some(format_code) = format_code {
        command.args(["-c", format_code.to_string().as_str()]);
    }
    command.limit_address_space(4 * 1024 * 1024 * 1024);
    let output = command.run_blocking(DECODER_LIMIT).map_err(|error| format!("JxrDecApp {error}"))?;
    if output.status.success() {
        Ok(())
    } else {
        // It says why on stdout ("*** ERROR: Unsupported format in JPEG XR ***").
        let said = format!("{}\n{}", String::from_utf8_lossy(&output.stderr), String::from_utf8_lossy(&output.stdout));
        let why = said.lines().map(str::trim).filter(|line| !line.is_empty()).rfind(|line| line.contains("ERROR") || line.contains("rror")).or_else(|| said.lines().map(str::trim).rfind(|line| !line.is_empty())).unwrap_or("");
        Err(format!("JxrDecApp failed: {}", why.chars().take(300).collect::<String>()))
    }
}

pub(crate) fn heic_thumbnailer_args(
    source: &str,
    output: &str,
    max_edge: Option<u32>,
) -> Vec<String> {
    vec![
        "-p".to_string(),
        "-s".to_string(),
        max_edge
            .filter(|edge| *edge > 0)
            .unwrap_or(i32::MAX as u32)
            .min(i32::MAX as u32)
            .to_string(),
        source.to_string(),
        output.to_string(),
    ]
}

/// A HEIF primary image as PNG: left in the workspace by heif-thumbnailer
/// (as `output.png`), or on ImageMagick's stdout.
enum HeicPng {
    InWorkspace(Arc<Workspace>),
    Bytes(Vec<u8>),
}

/// The name heif-thumbnailer writes its PNG under in its workspace.
const HEIC_OUTPUT: &str = "output.png";

/// Decodes the HEIF primary image instead of treating the container as a video
/// stream. FFmpeg can expose an individual HEVC tile as stream 0 for tiled HEIC
/// files, which produces a thumbnail containing only the image's top-left area.
///
/// heif-thumbnailer takes only paths, so it works on a copy of the file in a
/// converter workspace, and its PNG is read back out of it without following
/// links (security-review-2026-10-06.md SR-44).
fn heic_primary_png(path: &Path, max_edge: Option<u32>) -> Result<HeicPng, String> {
    let thumbnailer_error = match Workspace::new() {
        Ok(workspace) => {
            let mut thumbnailer = Converter::in_workspace("heif-thumbnailer", &workspace);
            thumbnailer
                .limit_address_space(4 * 1024 * 1024 * 1024)
                .copy_in(path, "input.heic")
                .args(heic_thumbnailer_args("input.heic", HEIC_OUTPUT, max_edge));
            match thumbnailer.run_blocking(DECODER_LIMIT) {
                Ok(command_output) if command_output.status.success() => {
                    match workspace.open(HEIC_OUTPUT).and_then(|file| file.metadata()) {
                        Ok(metadata) if metadata.len() > 0 => return Ok(HeicPng::InWorkspace(workspace)),
                        Ok(_) => "heif-thumbnailer produced an empty image".to_string(),
                        Err(error) => format!("heif-thumbnailer output could not be read: {error}"),
                    }
                }
                Ok(command_output) => format!(
                    "heif-thumbnailer failed: {}",
                    String::from_utf8_lossy(&command_output.stderr).trim()
                ),
                Err(error) => format!("heif-thumbnailer {error}"),
            }
        }
        Err(error) => format!("heif-thumbnailer could not start: {error}"),
    };

    // ImageMagick also asks libheif for the primary image. Keep it as a
    // compatibility fallback for installations upgraded before the thumbnailer
    // package is present. The coder is named: the file only claimed to be
    // HEIF (PA-154).
    let mut args = vec!["-auto-orient".to_string()];
    if let Some(edge) = max_edge.filter(|edge| *edge > 0) {
        args.push("-thumbnail".to_string());
        args.push(format!("{edge}x{edge}>"));
    }
    let source = imagemagick::Source::File { path, extension: "heic", first_frame: true, kept: None };
    imagemagick::run(&source, &args, &imagemagick::Sink::Stdout("png"), DECODER_LIMIT, None)
        .map(|output| HeicPng::Bytes(output.stdout))
        .map_err(|imagemagick_error| format!("{thumbnailer_error}; {imagemagick_error}"))
}

/// The HEIF primary image of `path` as PNG, written to `output_path`.
pub fn write_heic_primary_png(
    path: &Path,
    output_path: &Path,
    max_edge: Option<u32>,
) -> Result<(), String> {
    let written = match heic_primary_png(path, max_edge)? {
        HeicPng::InWorkspace(workspace) => crate::common::converter::create_output(output_path)
            .and_then(|mut file| workspace.copy_out(HEIC_OUTPUT, &mut file, DECODED_MAX_BYTES).map(drop)),
        HeicPng::Bytes(png) => std::fs::write(output_path, png),
    };
    written.map_err(|error| format!("HEIC PNG output could not be written: {error}"))
}

/// The HEIF primary image of `path` as PNG bytes.
pub fn decode_heic_primary_png(path: &Path, max_edge: Option<u32>) -> Result<Vec<u8>, String> {
    match heic_primary_png(path, max_edge)? {
        HeicPng::InWorkspace(workspace) => workspace
            .read(HEIC_OUTPUT, DECODED_MAX_BYTES)
            .map_err(|error| format!("HEIC PNG could not be read: {error}")),
        HeicPng::Bytes(png) => Ok(png),
    }
}

/// The largest SVG [`render_svg_png`] reads: a drawing, not a data dump.
const SVG_MAX_BYTES: u64 = 64 * 1024 * 1024;

/// An SVG drawn by `rsvg-convert` into a PNG that fits a `max_edge` square
/// (PA-154).
///
/// Not ImageMagick: it draws SVG through MVG, which the setup's policy turns
/// off with everything else that reads files by name. The SVG goes in on
/// stdin, so it has no location: librsvg loads a referenced file only from
/// beside the SVG's own, and without one, none — an `<image>` or XInclude
/// naming another file (another user's blob, a file of the host) draws
/// nothing, while a `data:` image still draws. rsvg-convert runs as the
/// converter user (security-review-2026-10-06.md SR-44).
pub fn render_svg_png(path: &Path, max_edge: u32) -> Result<Vec<u8>, String> {
    let size = std::fs::metadata(path)
        .map_err(|error| format!("SVG could not be read: {error}"))?
        .len();
    if size > SVG_MAX_BYTES {
        return Err(format!("SVG is too large to draw ({size} bytes)"));
    }
    let svg = std::fs::read(path).map_err(|error| format!("SVG could not be read: {error}"))?;
    let edge = max_edge.max(1).to_string();
    let mut command = Converter::new("rsvg-convert");
    command.args(["--width", &edge, "--height", &edge, "--keep-aspect-ratio", "--format", "png"]);
    // A PNG within `max_edge`: far below this, unless the converter is not
    // what it was (SC-14).
    command.limit_stdout(64 * 1024 * 1024).limit_address_space(4 * 1024 * 1024 * 1024);
    let output = command
        .run_blocking_with_input(svg, DECODER_LIMIT)
        .map_err(|error| format!("rsvg-convert {error}"))?;
    if output.status.success() && !output.stdout.is_empty() {
        Ok(output.stdout)
    } else {
        Err(format!(
            "rsvg-convert failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ))
    }
}

/// A JPEG XR picture as PNG. JxrDecApp takes only paths, and goes by the
/// extension: it works on a copy named `.jxr` in a converter workspace, and
/// its TIFFs are read back out of it without following links
/// (security-review-2026-10-06.md SR-44).
pub fn decode_jxr_primary_png(path: &Path, max_edge: Option<u32>) -> Result<Vec<u8>, String> {
    let workspace = Workspace::new().map_err(|error| format!("JxrDecApp could not start: {error}"))?;
    workspace
        .copy_in(path, "input.jxr")
        .map_err(|error| format!("JXR source could not be copied: {error}"))?;
    // The picture in its own pixel format first, its alpha with it: a float one
    // (an HDR screenshot) is light, which JxrDecApp's 8-bit output makes black or
    // refuses, and is made a picture a screen shows here (`linear_light`). Its
    // half floats are read by `float_tiff` (not the image crate); its conversion
    // to 128bppRGBAFloat (`-c 28`) writes every other pixel black. What neither
    // reads in its own format (fixed point, RGBE, CMYK, 565) is taken as 24bppRGB
    // below (browser-unreadable-images-hdr-2026-12-01.md).
    if run_jxr_decoder(&workspace, "input.jxr", "own.tif", 2, None).is_ok() {
        if let Ok(bytes) = workspace.read("own.tif", DECODED_MAX_BYTES) {
            if let Some(image) = decode_image(&bytes).ok().or_else(|| super::float_tiff::read(&bytes)) {
                return png_within(super::linear_light::to_display(image), max_edge).map_err(|error| format!("JXR PNG output could not be written: {error}"));
            }
        }
    }
    run_jxr_decoder(&workspace, "input.jxr", "rgb.tif", 2, Some(9))?;
    let rgb = workspace
        .read("rgb.tif", DECODED_MAX_BYTES)
        .map_err(|error| format!("JXR temporary TIFF could not be read: {error}"))?;
    let mut image =
        decode_image(&rgb).map_err(|error| format!("JXR temporary TIFF could not be read: {error}"))?;

    if run_jxr_decoder(&workspace, "input.jxr", "alpha.tif", 1, Some(2)).is_ok() {
        if let Ok(alpha_image) = workspace
            .read("alpha.tif", DECODED_MAX_BYTES)
            .map_err(|error| error.to_string())
            .and_then(|bytes| decode_image(&bytes).map_err(|error| error.to_string()))
        {
            let alpha = alpha_image.to_luma8();
            let color = image.to_rgba8();
            if color.width() == alpha.width() && color.height() == alpha.height() {
                let mut rgba = color;
                for (pixel, alpha_pixel) in rgba.pixels_mut().zip(alpha.pixels()) {
                    pixel[3] = alpha_pixel[0];
                }
                image = DynamicImage::ImageRgba8(rgba);
            }
        }
    }

    png_within(image, max_edge).map_err(|error| format!("JXR PNG output could not be written: {error}"))
}

/// `image` as PNG, within `max_edge` a side when given.
fn png_within(image: DynamicImage, max_edge: Option<u32>) -> image::ImageResult<Vec<u8>> {
    let image = max_edge.filter(|edge| *edge > 0).map(|edge| image.thumbnail(edge, edge)).unwrap_or(image);
    let mut png_buf = Cursor::new(Vec::new());
    image.write_to(&mut png_buf, ImageFormat::Png)?;
    Ok(png_buf.into_inner())
}

/// A DDS as PNG: decoded by the parser helper (a uid of its own), else by
/// ImageMagick as a converter.
fn decode_dds_png(path: &Path, max_edge: Option<u32>) -> Result<Vec<u8>, String> {
    let helper = crate::common::parse_helper::image(path, max_edge.unwrap_or(0)).map(|decoded| decoded.image);
    let image = match helper {
        Ok(image) => image,
        Err(helper_error) => {
            let source = imagemagick::Source::File { path, extension: "dds", first_frame: true, kept: None };
            let output = imagemagick::run(&source, &["-colorspace".to_string(), "sRGB".to_string()], &imagemagick::Sink::Stdout("png"), DECODER_LIMIT, None)
                .map_err(|magick_error| format!("DDS could not be read ({helper_error}; {magick_error})"))?;
            decode_image(&output.stdout).map_err(|error| format!("DDS PNG is invalid: {error}"))?
        }
    };
    png_within(image, max_edge).map_err(|error| format!("DDS PNG output could not be written: {error}"))
}

/// The pictures read by a decoder of their own, not by the image crate or
/// ImageMagick's plain path: the thumbnail, the photo preview, the face crop
/// and the full-resolution PNG all ask this one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OwnDecoder {
    /// HEIF's primary image (heif-thumbnailer): `.heic`, `.heif`, `.hif`.
    Heif,
    /// JPEG XR (JxrDecApp): `.jxr`, `.wdp`.
    JpegXr,
    /// JPEG XL (ffmpeg's libjxl): `.jxl`.
    JpegXl,
    /// DDS: the parser helper (the image crate, and the float and 16-bit formats
    /// of `dds_float`), else ImageMagick (the block-compressed ones the crate does not read).
    Dds,
}

impl OwnDecoder {
    /// The decoder of a file of `extension`, if it has one of its own.
    pub fn of(extension: &str) -> Option<Self> {
        use crate::common::media_types::{is_heif_extension, is_jpeg_xr_extension};
        if is_heif_extension(extension) {
            Some(Self::Heif)
        } else if is_jpeg_xr_extension(extension) {
            Some(Self::JpegXr)
        } else if extension.trim_start_matches('.').eq_ignore_ascii_case("jxl") {
            Some(Self::JpegXl)
        } else if extension.trim_start_matches('.').eq_ignore_ascii_case("dds") {
            Some(Self::Dds)
        } else {
            None
        }
    }

    /// The format's name, for a message.
    pub fn name(self) -> &'static str {
        match self {
            Self::Heif => "HEIC",
            Self::JpegXr => "JXR",
            Self::JpegXl => "JXL",
            Self::Dds => "DDS",
        }
    }

    /// The picture at `path` as PNG, within `max_edge` a side when given.
    pub fn decode_png(self, path: &Path, max_edge: Option<u32>) -> Result<Vec<u8>, String> {
        match self {
            Self::Heif => decode_heic_primary_png(path, max_edge),
            Self::JpegXr => decode_jxr_primary_png(path, max_edge),
            Self::JpegXl => crate::common::jpeg_xl::decode_png(path, max_edge),
            Self::Dds => decode_dds_png(path, max_edge),
        }
    }
}

/// `image` as a lossy WebP, its transparent pixels on white: a thumbnail is
/// always opaque. `None` for a picture WebP does not hold (16,383 a side).
pub fn encode_webp_lossy(image: &DynamicImage, quality: u8) -> Option<Vec<u8>> {
    let rgb = if image.has_alpha() {
        let rgba = image.to_rgba8();
        let mut flattened =
            RgbaImage::from_pixel(rgba.width(), rgba.height(), Rgba([255, 255, 255, 255]));
        overlay(&mut flattened, &rgba, 0, 0);
        DynamicImage::ImageRgba8(flattened).to_rgb8()
    } else {
        image.to_rgb8()
    };
    // In this process: the pixels are ours already, and a PNG written for an
    // ImageMagick started per picture took longer than the encoding
    // (performance-2026-12-26.md).
    let encoded = webp_from_rgb(&rgb, f32::from(quality.clamp(1, 100)));
    if encoded.is_none() {
        tracing::warn!(width = rgb.width(), height = rgb.height(), "a picture could not be written as WebP");
    }
    encoded
}

/// libwebp's own one-call encoder (its default method, 4).
fn webp_from_rgb(rgb: &image::RgbImage, quality: f32) -> Option<Vec<u8>> {
    let (width, height) = (i32::try_from(rgb.width()).ok()?, i32::try_from(rgb.height()).ok()?);
    let stride = width.checked_mul(3)?;
    let mut written = std::ptr::null_mut();
    // SAFETY: an `RgbImage` holds `height` rows of `width` × 3 bytes, one after
    // another. On success `written` is an allocation of the returned size,
    // copied here and given back to libwebp; on failure it is null.
    unsafe {
        let size = libwebp_sys::WebPEncodeRGB(rgb.as_raw().as_ptr(), width, height, stride, quality, &mut written);
        if written.is_null() {
            return None;
        }
        let encoded = std::slice::from_raw_parts(written, size).to_vec();
        libwebp_sys::WebPFree(written.cast());
        (size > 0).then_some(encoded)
    }
}

/// Lossless WebP that keeps the alpha channel. Used for icon-like sources
/// (application icons) where flattening onto white would paint a box around
/// the artwork on dark backgrounds.
pub fn encode_webp_lossless_rgba(image: &DynamicImage) -> Option<Vec<u8>> {
    let rgba = image.to_rgba8();
    let mut buf = Cursor::new(Vec::new());
    let encoder = image::codecs::webp::WebPEncoder::new_lossless(&mut buf);
    DynamicImage::ImageRgba8(rgba)
        .write_with_encoder(encoder)
        .ok()?;
    Some(buf.into_inner())
}

pub fn encode_thumbnail_webp_lossy(image: &DynamicImage) -> Option<Vec<u8>> {
    encode_webp_lossy(image, THUMBNAIL_WEBP_QUALITY)
}

#[cfg(test)]
mod tests {
    use super::{heic_primary_cache_marker_path, heic_thumbnailer_args};

    /// A lossy WebP is the picture it was made of, opaque, and lower quality
    /// is smaller; what WebP cannot hold is refused.
    #[test]
    fn a_lossy_webp_is_the_picture_on_white() {
        let picture = image::RgbaImage::from_fn(200, 120, |x, y| {
            if x < 100 { image::Rgba([(x * 2) as u8, (y * 2) as u8, 90, 255]) } else { image::Rgba([200, 0, 0, 0]) }
        });
        let picture = image::DynamicImage::ImageRgba8(picture);
        let webp = super::encode_webp_lossy(&picture, 90).unwrap();
        let read = image::load_from_memory_with_format(&webp, image::ImageFormat::WebP).unwrap();
        assert!(!read.has_alpha());
        let read = read.to_rgb8();
        assert_eq!(read.dimensions(), (200, 120));
        let near = |x, y, colour: [u8; 3]| {
            let got = read.get_pixel(x, y).0;
            assert!(got.iter().zip(colour).all(|(a, b)| a.abs_diff(b) <= 12), "{x},{y}: {got:?} for {colour:?}");
        };
        near(50, 60, [100, 120, 90]);
        near(170, 60, [255, 255, 255]);
        assert!(super::encode_webp_lossy(&picture, 10).unwrap().len() < webp.len());
        assert!(super::encode_webp_lossy(&image::DynamicImage::new_rgb8(16_384, 1), 60).is_none());
    }

    /// security-review-fixes-2026-10-06.md SR-31: an original past the limit is not
    /// read, and the thumbnail and the face crop give up on it without
    /// touching its bytes (the file here is sparse: its size is all claim).
    #[tokio::test]
    async fn an_original_past_the_limit_is_not_read() {
        use super::{read_for_decode, MAX_IN_MEMORY_DECODE_BYTES};
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-decode-limit").unwrap();
        let huge = dir.path().join("huge.png");
        std::fs::File::create(&huge).unwrap().set_len(MAX_IN_MEMORY_DECODE_BYTES + 1).unwrap();
        assert!(read_for_decode(&huge).is_none());
        assert!(crate::common::thumbnail_maker::generate_whole_thumbnail_data(&huge, "png").await.is_none());

        let small = dir.path().join("small.png");
        image::RgbImage::new(4, 3).save(&small).unwrap();
        assert!(read_for_decode(&small).is_some());
        assert!(crate::common::thumbnail_maker::generate_whole_thumbnail_data(&small, "png").await.is_some());
    }

    /// The in-memory decoder has its own limits: a BMP whose header claims a
    /// row wider than 32K pixels is refused before any pixel is read (the
    /// image crate's defaults alone would have allowed it).
    #[test]
    fn the_decoder_refuses_a_picture_past_its_limits() {
        let bmp = |width: i32| -> Vec<u8> {
            let mut out = b"BM".to_vec();
            out.extend(0u32.to_le_bytes()); // file size (unused)
            out.extend(0u32.to_le_bytes());
            out.extend(54u32.to_le_bytes()); // pixel data offset
            out.extend(40u32.to_le_bytes()); // BITMAPINFOHEADER
            out.extend(width.to_le_bytes());
            out.extend(1i32.to_le_bytes());
            out.extend(1u16.to_le_bytes());
            out.extend(24u16.to_le_bytes());
            out.extend([0u8; 24]);
            out.extend(vec![0u8; (width as usize * 3).div_ceil(4) * 4]);
            out
        };
        let wide = bmp(33_000);
        assert!(image::load_from_memory(&wide).is_ok(), "the defaults alone decode it");
        assert!(matches!(super::decode_image(&wide), Err(image::ImageError::Limits(_))));
        assert!(super::decode_image(&bmp(16)).is_ok());
    }

    /// An HDR JPEG XR (half floats in linear light, as Windows writes its HDR
    /// screenshots): JxrDecApp makes no 8-bit picture of it, so it is taken as
    /// 128bppRGBAFloat and made sRGB (browser-unreadable-images-hdr-2026-12-01.md).
    #[test]
    fn an_hdr_jpeg_xr_is_made_a_picture_a_screen_shows() {
        use crate::common::converter::{installed, skipped};
        if !(installed("JxrDecApp") && installed("JxrEncApp")) {
            skipped("no JxrDecApp / JxrEncApp");
            return;
        }
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-hdr-jxr").unwrap();
        // A float TIFF: the left half SDR white, the right half linear 0.214 (sRGB mid grey).
        let float = image::Rgb32FImage::from_fn(16, 8, |x, _| if x < 8 { image::Rgb([1.0, 1.0, 1.0]) } else { image::Rgb([0.214, 0.214, 0.214]) });
        let tif = dir.path().join("hdr.tif");
        image::DynamicImage::ImageRgb32F(float).save_with_format(&tif, image::ImageFormat::Tiff).unwrap();
        let jxr = dir.path().join("hdr.jxr");
        let made = std::process::Command::new("JxrEncApp").arg("-i").arg(&tif).arg("-o").arg(&jxr).args(["-q", "1"]).output().unwrap();
        assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stdout));
        let blob = dir.path().join("blob-hdr");
        std::fs::rename(&jxr, &blob).unwrap();
        let png = super::decode_jxr_primary_png(&blob, None).unwrap();
        let picture = super::decode_image(&png).unwrap().to_rgb8();
        assert_eq!(picture.dimensions(), (16, 8));
        let white = picture.get_pixel(2, 4).0;
        let grey = picture.get_pixel(13, 4).0;
        assert!(white.iter().all(|c| *c >= 250), "{white:?}");
        assert!(grey.iter().all(|c| (*c as i32 - 128).abs() <= 6), "sRGB of linear 0.214: {grey:?}");
    }

    /// heif-thumbnailer and JxrDecApp take only paths: each works on a copy
    /// in its workspace, and what it writes there comes back, from a file
    /// in a directory only root may enter (security-review-2026-10-06.md
    /// SR-44). Where the tools (or an encoder for the sample) are missing,
    /// the part is skipped and says so.
    #[test]
    fn path_only_decoders_work_on_a_copy_in_their_workspace() {
        use crate::common::converter::{installed, skipped};
        use std::os::unix::fs::PermissionsExt;
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-path-decoders").unwrap();
        let ppm = dir.path().join("source.ppm");
        let mut bytes = b"P6\n8 6\n255\n".to_vec();
        bytes.extend(std::iter::repeat_n([30u8, 160, 60], 48).flatten());
        std::fs::write(&ppm, &bytes).unwrap();
        let close = |path: &std::path::Path| std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).unwrap();

        // A HEIF-family sample (AVIF: libheif reads it the same way, and
        // ffmpeg can write it where libaom is built in).
        let heic = dir.path().join("blob-heic");
        let encoded = installed("heif-thumbnailer")
            && std::process::Command::new("ffmpeg")
                .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=8x6"])
                .args(["-frames:v", "1", "-c:v", "libaom-av1", "-still-picture", "1", "-f", "avif"])
                .arg(&heic)
                .status()
                .is_ok_and(|status| status.success());
        if encoded {
            close(&heic);
            std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
            let decoded = super::decode_image(&super::decode_heic_primary_png(&heic, Some(4)).unwrap()).unwrap();
            assert!(decoded.width() <= 4 && decoded.height() <= 4, "{}x{}", decoded.width(), decoded.height());
            let out = dir.path().join("primary.png");
            super::write_heic_primary_png(&heic, &out, None).unwrap();
            assert_eq!(image::open(&out).unwrap().width(), 8);
        } else {
            skipped("heif-thumbnailer, or ffmpeg with libaom for the sample, is not installed");
        }

        if installed("JxrDecApp") && installed("JxrEncApp") {
            let tif = dir.path().join("source.tif");
            image::open(&ppm).unwrap().to_rgb8().save(&tif).unwrap();
            let jxr = dir.path().join("source.jxr");
            let made = std::process::Command::new("JxrEncApp").arg("-i").arg(&tif).arg("-o").arg(&jxr).output().unwrap();
            assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stdout));
            let blob = dir.path().join("blob-jxr");
            std::fs::rename(&jxr, &blob).unwrap();
            close(&blob);
            std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
            let decoded = super::decode_image(&super::decode_jxr_primary_png(&blob, None).unwrap()).unwrap();
            assert_eq!((decoded.width(), decoded.height()), (8, 6));
        } else {
            skipped("JxrDecApp or JxrEncApp is not installed");
        }
    }

    /// Each family's names go to its own decoder; the others to none.
    #[test]
    fn own_decoders_by_extension() {
        use super::OwnDecoder;
        for (extension, decoder) in [
            ("heic", Some(OwnDecoder::Heif)),
            ("HEIF", Some(OwnDecoder::Heif)),
            ("hif", Some(OwnDecoder::Heif)),
            ("jxr", Some(OwnDecoder::JpegXr)),
            (".wdp", Some(OwnDecoder::JpegXr)),
            ("JXL", Some(OwnDecoder::JpegXl)),
            ("exr", None),
            ("dds", Some(OwnDecoder::Dds)),
            ("DDS", Some(OwnDecoder::Dds)),
            ("avif", None),
            ("jpg", None),
        ] {
            assert_eq!(OwnDecoder::of(extension), decoder, "{extension}");
        }
    }

    #[test]
    fn heic_thumbnailer_uses_primary_image_and_requested_bound() {
        assert_eq!(
            heic_thumbnailer_args("/input.heic", "/output.png", Some(512)),
            ["-p", "-s", "512", "/input.heic", "/output.png"]
        );
    }

    #[test]
    fn heic_thumbnailer_can_decode_without_resizing() {
        let args = heic_thumbnailer_args("/input.heif", "/output.png", None);
        assert_eq!(args[0], "-p");
        assert_eq!(args[1], "-s");
        assert_eq!(args[2], i32::MAX.to_string());
    }

    #[test]
    fn heic_cache_marker_versions_existing_derivatives() {
        assert_eq!(
            heic_primary_cache_marker_path(std::path::Path::new("/cache/image.webp")),
            std::path::PathBuf::from("/cache/image.webp.heic-primary-v1")
        );
    }

    #[test]
    fn negative_marker_sits_next_to_the_thumbnail_and_expires() {
        use super::{thumbnail_negative_marker_is_current, thumbnail_negative_marker_path};

        let thumb = std::path::Path::new("/pool/thumbnails/abc.webp");
        let marker = thumbnail_negative_marker_path(thumb);
        assert_eq!(marker, std::path::Path::new("/pool/thumbnails/abc.webp.nothumb"));

        let dir = std::env::temp_dir().join(format!(
            "rag-nothumb-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let marker = thumbnail_negative_marker_path(&dir.join("x.webp"));
        assert!(!thumbnail_negative_marker_is_current(&marker));
        std::fs::write(&marker, b"").unwrap();
        assert!(thumbnail_negative_marker_is_current(&marker));
        // Older than the TTL: retried again.
        let old = std::time::SystemTime::now() - super::THUMBNAIL_NEGATIVE_MARKER_TTL
            - std::time::Duration::from_secs(60);
        std::fs::File::options()
            .write(true)
            .open(&marker)
            .unwrap()
            .set_modified(old)
            .unwrap();
        assert!(!thumbnail_negative_marker_is_current(&marker));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
