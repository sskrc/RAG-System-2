//! Pictures in linear light (scRGB: HDR JPEG XR, a float DDS) made a picture a
//! screen shows (sRGB, 8 bits): each channel clipped to 0..1 (1.0 is the SDR
//! white; a highlight past it is white) and encoded with sRGB's curve. The
//! alpha is a fraction, not light: it is only clipped, and one that is 0
//! everywhere is taken for no alpha (browser-unreadable-images-hdr-2026-12-01.md).

use image::{DynamicImage, Rgb, RgbImage, Rgba, RgbaImage};

/// One channel of linear light as an sRGB byte.
pub fn srgb_byte(linear: f32) -> u8 {
    let c = if linear.is_finite() { linear.clamp(0.0, 1.0) } else { 0.0 };
    let encoded = if c <= 0.003_130_8 { 12.92 * c } else { 1.055 * c.powf(1.0 / 2.4) - 0.055 };
    (encoded * 255.0 + 0.5).clamp(0.0, 255.0) as u8
}

fn alpha_byte(alpha: f32) -> u8 {
    let a = if alpha.is_finite() { alpha.clamp(0.0, 1.0) } else { 1.0 };
    (a * 255.0 + 0.5) as u8
}

/// `image` as a screen shows it: a float picture (linear light) encoded as
/// sRGB in 8 bits; any other is returned as it is.
pub fn to_display(image: DynamicImage) -> DynamicImage {
    match image {
        DynamicImage::ImageRgb32F(float) => {
            let (width, height) = float.dimensions();
            DynamicImage::ImageRgb8(RgbImage::from_fn(width, height, |x, y| {
                let [r, g, b] = float.get_pixel(x, y).0;
                Rgb([srgb_byte(r), srgb_byte(g), srgb_byte(b)])
            }))
        }
        // An alpha that is 0 everywhere is no alpha: HDR screenshots (JPEG XR's
        // 64bppRGBAHalf) carry the channel and leave it empty.
        DynamicImage::ImageRgba32F(float) if float.pixels().all(|pixel| pixel.0[3] <= 0.0 || pixel.0[3].is_nan()) => {
            let (width, height) = float.dimensions();
            DynamicImage::ImageRgb8(RgbImage::from_fn(width, height, |x, y| {
                let [r, g, b, _] = float.get_pixel(x, y).0;
                Rgb([srgb_byte(r), srgb_byte(g), srgb_byte(b)])
            }))
        }
        DynamicImage::ImageRgba32F(float) => {
            let (width, height) = float.dimensions();
            DynamicImage::ImageRgba8(RgbaImage::from_fn(width, height, |x, y| {
                let [r, g, b, a] = float.get_pixel(x, y).0;
                Rgba([srgb_byte(r), srgb_byte(g), srgb_byte(b), alpha_byte(a)])
            }))
        }
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linear_light_is_encoded_with_the_srgb_curve_and_clipped() {
        assert_eq!(srgb_byte(0.0), 0);
        assert_eq!(srgb_byte(1.0), 255);
        assert_eq!(srgb_byte(4.0), 255, "a highlight past the SDR white");
        assert_eq!(srgb_byte(-1.0), 0);
        assert_eq!(srgb_byte(f32::NAN), 0);
        // Mid grey in linear light (0.214) is about half in sRGB.
        assert!((srgb_byte(0.214) as i32 - 128).abs() <= 1, "{}", srgb_byte(0.214));
    }

    #[test]
    fn a_float_picture_is_made_8_bits_and_others_are_left() {
        let float = image::Rgba32FImage::from_pixel(2, 1, Rgba([1.0, 0.214, 0.0, 0.5]));
        let shown = to_display(DynamicImage::ImageRgba32F(float)).to_rgba8();
        let [r, g, b, a] = shown.get_pixel(0, 0).0;
        assert_eq!((r, b), (255, 0));
        assert!((g as i32 - 128).abs() <= 1 && (a as i32 - 128).abs() <= 1);
        let unused = image::Rgba32FImage::from_pixel(1, 1, Rgba([1.0, 1.0, 1.0, 0.0]));
        assert_eq!(to_display(DynamicImage::ImageRgba32F(unused)), DynamicImage::ImageRgb8(RgbImage::from_pixel(1, 1, Rgb([255, 255, 255]))), "an empty alpha is none");
        let plain = DynamicImage::ImageRgb8(RgbImage::from_pixel(1, 1, Rgb([10, 20, 30])));
        assert_eq!(to_display(plain.clone()), plain);
    }
}
