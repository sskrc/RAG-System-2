use image::imageops::overlay;
use image::{DynamicImage, ImageFormat, Rgba, RgbaImage};
use std::io::{Cursor, Write};
use std::process::{Command, Stdio};

pub const THUMBNAIL_WEBP_QUALITY: u8 = 60;

fn run_imagemagick_with_input(args: &[String], input: &[u8]) -> Option<Vec<u8>> {
    for program in ["magick", "convert"] {
        let mut command = Command::new(program);
        command.args(args);
        command.stdin(Stdio::piped());
        command.stdout(Stdio::piped());

        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(_) => continue,
        };

        if let Some(mut stdin) = child.stdin.take() {
            if stdin.write_all(input).is_err() {
                let _ = child.kill();
                let _ = child.wait();
                continue;
            }
        } else {
            let _ = child.kill();
            let _ = child.wait();
            continue;
        }

        match child.wait_with_output() {
            Ok(output) if output.status.success() && !output.stdout.is_empty() => {
                return Some(output.stdout)
            }
            _ => continue,
        }
    }

    None
}

pub fn encode_thumbnail_webp_lossy(image: &DynamicImage) -> Option<Vec<u8>> {
    // Flatten transparent pixels first so the thumbnail is always opaque.
    let rgb = if image.has_alpha() {
        let rgba = image.to_rgba8();
        let mut flattened =
            RgbaImage::from_pixel(rgba.width(), rgba.height(), Rgba([255, 255, 255, 255]));
        overlay(&mut flattened, &rgba, 0, 0);
        DynamicImage::ImageRgba8(flattened).to_rgb8()
    } else {
        image.to_rgb8()
    };
    let rgb_fallback = rgb.clone();

    let mut png_buf = Cursor::new(Vec::new());
    DynamicImage::ImageRgb8(rgb)
        .write_to(&mut png_buf, ImageFormat::Png)
        .ok()?;

    let webp_args = vec![
        "png:-".to_string(),
        "-strip".to_string(),
        "-background".to_string(),
        "white".to_string(),
        "-alpha".to_string(),
        "remove".to_string(),
        "-alpha".to_string(),
        "off".to_string(),
        "-define".to_string(),
        "webp:lossless=false".to_string(),
        "-quality".to_string(),
        THUMBNAIL_WEBP_QUALITY.to_string(),
        "webp:-".to_string(),
    ];

    if let Some(webp_bytes) = run_imagemagick_with_input(&webp_args, png_buf.get_ref()) {
        return Some(webp_bytes);
    }

    let mut fallback = Cursor::new(Vec::new());
    DynamicImage::ImageRgb8(rgb_fallback)
        .write_to(&mut fallback, ImageFormat::WebP)
        .ok()?;
    Some(fallback.into_inner())
}
