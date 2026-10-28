//! What a model is shown of an image: a copy a converter made, never the
//! bytes as they were stored (security-review-2026-10-07.md SC-25).
//!
//! The chat handed a stored image's own bytes (up to 20 MiB) to the model's
//! server, and Ollama decoded them in llama.cpp's image loader, as the ollama
//! user that also receives every user's conversations. A crafted image was a
//! parser attack on that process. The copy is decoded by ImageMagick (HEIC by
//! heif-thumbnailer) as a converter, a uid of its own with no network
//! (`common::converter`), turned upright, at most [`MAX_EDGE`] on its longer
//! edge, without its metadata, and encoded again: the model's server decodes
//! only what our encoder wrote.

use crate::common::imagemagick::{self, Sink, Source};
use crate::common::arbiter::media::MediaJobClass;
use std::path::Path;
use std::time::Duration;

/// The longer edge of the copy: what the photo analysis sends too
/// (`PHOTO_ANALYSIS_MAX_EDGE`), and more than a vision model looks at.
pub(super) const MAX_EDGE: u32 = 1536;

/// One image's conversion, past which it is given up.
const LIMIT: Duration = Duration::from_secs(90);

/// The copy, and its type.
pub(super) struct ImageCopy {
    pub bytes: Vec<u8>,
    pub mime: &'static str,
}

/// The extension a decoder is chosen by, for an image's MIME type.
fn extension_for_mime(mime: &str) -> Option<&'static str> {
    let essence = mime.split(';').next().unwrap_or_default().trim().to_ascii_lowercase();
    Some(match essence.as_str() {
        "image/png" | "image/apng" => "png",
        "image/jpeg" | "image/jpg" | "image/pjpeg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        "image/bmp" | "image/x-ms-bmp" => "bmp",
        "image/tiff" => "tiff",
        "image/heic" | "image/heic-sequence" => "heic",
        "image/heif" | "image/heif-sequence" => "heif",
        "image/avif" => "avif",
        _ => return None,
    })
}

/// Whether a copy can be made of an image of `extension`: HEIF by
/// heif-thumbnailer, the others by the ImageMagick coder its extension
/// names. The chat shows a model these images (it kept a list of ten).
pub(super) fn can_copy(extension: &str) -> bool {
    crate::common::media_types::ext_info(extension).is_some_and(|row| row.kind == crate::common::media_types::Kind::Image)
        && (crate::services::photo_derivatives::is_heic_extension(extension) || imagemagick::coder_for_extension(extension).is_some())
}

/// The longer edge of a web search result's thumbnail as the chat files it:
/// a tile of the result grid, sharp at twice its size.
pub(super) const THUMBNAIL_EDGE: u32 = 320;

/// ImageMagick's operators for the copy, after its input: the first frame
/// only (an animation's others are dropped), upright, no larger than `edge`,
/// without metadata.
fn copy_args_at(edge: u32, quality: u32) -> Vec<String> {
    ["-delete", "1--1", "-auto-orient", "-resize", &format!("{edge}x{edge}>"), "-strip", "-quality", &quality.to_string()]
        .iter()
        .map(|arg| arg.to_string())
        .collect()
}

/// [`copy_args_at`] for what a model is shown.
fn copy_args() -> Vec<String> {
    copy_args_at(MAX_EDGE, 90)
}

/// The coder of a picture fetched from the web, read off its first bytes:
/// JPEG, PNG, GIF and WebP only, whatever the server said it was.
pub(super) fn sniffed_coder(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0xFF, 0xD8, 0xFF, ..] => Some("jpeg"),
        [0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1A, b'\n', ..] => Some("png"),
        [b'G', b'I', b'F', b'8', ..] => Some("gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("webp"),
        _ => None,
    }
}

/// A small copy of a picture fetched from the web (a search result's
/// thumbnail) as WebP, at most [`THUMBNAIL_EDGE`]: decoded by the converter,
/// never by this process, and `coder` is what its bytes are, not what the
/// server called them (chat-ui-feedback-2026-10-29.md U7).
pub(super) async fn thumbnail_from_bytes(bytes: Vec<u8>, coder: &'static str) -> Result<ImageCopy, String> {
    tokio::task::spawn_blocking(move || {
        let source = Source::Bytes { bytes: &bytes, coder };
        let output = imagemagick::run(&source, &copy_args_at(THUMBNAIL_EDGE, 80), &Sink::Stdout("webp"), LIMIT, None)?;
        Ok(ImageCopy { bytes: output.stdout, mime: "image/webp" })
    })
    .await
    .map_err(|error| format!("the picture could not be converted: {error}"))?
}

/// The copy of the stored file `path`, accepted under `extension`.
pub(super) async fn from_file(path: &Path, extension: &str) -> Result<ImageCopy, String> {
    let path = path.to_path_buf();
    let extension = extension.trim_start_matches('.').to_ascii_lowercase();
    tokio::task::spawn_blocking(move || {
        if crate::services::photo_derivatives::is_heic_extension(&extension) {
            // heif-thumbnailer as a converter; the PNG is its own output.
            let png = crate::common::thumbnail::decode_heic_primary_png(&path, Some(MAX_EDGE))?;
            return Ok(ImageCopy { bytes: png, mime: "image/png" });
        }
        let source = Source::File { path: &path, extension: &extension, first_frame: true };
        let output = imagemagick::run(&source, &copy_args(), &Sink::Stdout("jpeg"), LIMIT, Some(MediaJobClass::ConvertImage))?;
        Ok(ImageCopy { bytes: output.stdout, mime: "image/jpeg" })
    })
    .await
    .map_err(|error| format!("the image could not be converted: {error}"))?
}

/// The copy of an image sent as bytes (a chat attachment) of type `mime`.
pub(super) async fn from_bytes(bytes: Vec<u8>, mime: &str) -> Result<ImageCopy, String> {
    let extension = extension_for_mime(mime).ok_or_else(|| format!("{mime} is not an image type the chat converts"))?;
    if crate::services::photo_derivatives::is_heic_extension(extension) {
        // heif-thumbnailer takes a path: the bytes go to a file of our own
        // first.
        let directory = crate::common::scratch::ScratchPath::directory_in(&crate::common::scratch::work_dir("ai-chat-images"), "image")
            .map_err(|error| format!("no place to convert the image: {error}"))?;
        let path = directory.path().join(format!("input.{extension}"));
        tokio::fs::write(&path, &bytes).await.map_err(|error| format!("the image could not be written: {error}"))?;
        let copy = from_file(&path, extension).await;
        drop(directory);
        return copy;
    }
    let coder = imagemagick::coder_for_extension(extension).ok_or_else(|| format!("no decoder for {mime}"))?;
    tokio::task::spawn_blocking(move || {
        let source = Source::Bytes { bytes: &bytes, coder };
        let output = imagemagick::run(&source, &copy_args(), &Sink::Stdout("jpeg"), LIMIT, Some(MediaJobClass::ConvertImage))?;
        Ok(ImageCopy { bytes: output.stdout, mime: "image/jpeg" })
    })
    .await
    .map_err(|error| format!("the image could not be converted: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn installed() -> bool {
        let found = imagemagick::PROGRAMS.iter().any(|program| crate::common::converter::installed(program));
        if !found {
            crate::common::converter::skipped("ImageMagick is not installed");
        }
        found
    }

    /// A PNG of `width` x `height`, made here.
    fn png(width: u32, height: u32) -> Vec<u8> {
        let image = image::RgbImage::from_fn(width, height, |x, y| image::Rgb([(x % 256) as u8, (y % 256) as u8, 128]));
        let mut out = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgb8(image).write_to(&mut out, image::ImageFormat::Png).unwrap();
        out.into_inner()
    }

    fn dimensions(bytes: &[u8]) -> (u32, u32) {
        image::ImageReader::new(std::io::Cursor::new(bytes))
            .with_guessed_format()
            .unwrap()
            .into_dimensions()
            .unwrap()
    }

    /// The copy is a JPEG of at most MAX_EDGE, not the stored bytes, from a
    /// file and from an attachment's bytes; a type with no decoder here is
    /// refused rather than sent on.
    #[tokio::test]
    async fn the_model_gets_a_converted_copy() {
        assert!(from_bytes(b"<svg/>".to_vec(), "image/svg+xml").await.is_err());
        if !installed() {
            return;
        }
        let original = png(3000, 1000);
        let directory = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-sc25-copy").unwrap();
        let path = directory.path().join("photo.png");
        std::fs::write(&path, &original).unwrap();

        let copy = from_file(&path, "png").await.unwrap();
        assert_eq!(copy.mime, "image/jpeg");
        assert!(copy.bytes.starts_with(&[0xff, 0xd8]), "a JPEG");
        assert_eq!(dimensions(&copy.bytes), (MAX_EDGE, 512));

        let copy = from_bytes(original, "image/png").await.unwrap();
        assert!(copy.bytes.starts_with(&[0xff, 0xd8]));
        assert_eq!(dimensions(&copy.bytes), (MAX_EDGE, 512));

        // A small one is not enlarged.
        let copy = from_bytes(png(40, 30), "image/png").await.unwrap();
        assert_eq!(dimensions(&copy.bytes), (40, 30));

        // Bytes that are not what the type says do not decode.
        assert!(from_bytes(b"GIF89a not really".to_vec(), "image/gif").await.is_err());

        // An animation gives its first frame, as one JPEG.
        let gif = {
            let mut out = Vec::new();
            {
                let mut encoder = image::codecs::gif::GifEncoder::new(&mut out);
                for shade in [10u8, 200] {
                    let frame = image::RgbaImage::from_pixel(64, 48, image::Rgba([shade, shade, shade, 255]));
                    encoder.encode_frame(image::Frame::new(frame)).unwrap();
                }
            }
            out
        };
        let copy = from_bytes(gif, "image/gif").await.unwrap();
        assert_eq!(dimensions(&copy.bytes), (64, 48));
        assert_eq!(copy.bytes.windows(2).filter(|pair| pair == &[0xff, 0xd8]).count(), 1, "one image");
    }
}
