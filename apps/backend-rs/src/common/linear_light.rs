//! Pictures in linear light (scRGB: an HDR JPEG XR, a float DDS) made a
//! picture a screen shows (sRGB, 8 bits) (browser-unreadable-images-hdr-2026-12-01.md).
//!
//! 1.0 is the SDR white. A picture whose light stays within it is encoded as
//! it is, each channel cut to 0..1 and given sRGB's curve. One brighter than
//! that (an HDR screenshot's lights, a texture of 1 to 10 times the white) is
//! tone mapped first, by its luminance, so that what is brighter than white
//! still shows as brighter: extended Reinhard, its white the luminance
//! 99.5 % of the pixels stay within (a few hot pixels do not darken the rest),
//! the colour's ratios kept. The alpha is a fraction, not light: it is only cut.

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

/// A half-precision float (IEEE 754 binary16) as an `f32`.
pub fn half(bits: u16) -> f32 {
    let sign = if bits & 0x8000 != 0 { -1.0 } else { 1.0 };
    let exponent = (bits >> 10) & 0x1f;
    let fraction = f32::from(bits & 0x3ff);
    match exponent {
        0 => sign * fraction * 2f32.powi(-24),
        31 => {
            if fraction == 0.0 {
                sign * f32::INFINITY
            } else {
                f32::NAN
            }
        }
        _ => sign * (1.0 + fraction / 1024.0) * 2f32.powi(i32::from(exponent) - 15),
    }
}

/// Rec. 709's luminance of linear RGB.
fn luminance([r, g, b]: [f32; 3]) -> f32 {
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

/// The white of the tone mapping: the luminance 99.5 % of the pixels stay
/// within; `None` when that is no brighter than the SDR white (no mapping).
fn white_of(pixels: impl Iterator<Item = [f32; 3]>) -> Option<f32> {
    let mut lights: Vec<f32> = pixels.map(luminance).filter(|light| light.is_finite()).collect();
    if lights.is_empty() {
        return None;
    }
    let at = ((lights.len() - 1) as f64 * 0.995) as usize;
    let (_, white, _) = lights.select_nth_unstable_by(at, f32::total_cmp);
    (*white > 1.0).then_some(*white)
}

/// `rgb` tone mapped to the white `white` (extended Reinhard on its luminance).
fn mapped(rgb: [f32; 3], white: Option<f32>) -> [f32; 3] {
    let Some(white) = white else { return rgb };
    let light = luminance(rgb);
    if light.is_nan() || light <= 0.0 {
        return [0.0; 3];
    }
    let shown = light * (1.0 + light / (white * white)) / (1.0 + light);
    rgb.map(|channel| channel * shown / light)
}

/// `image` as a screen shows it: a float picture (linear light) encoded as
/// sRGB in 8 bits, tone mapped when it is brighter than the SDR white; any
/// other is returned as it is.
pub fn to_display(image: DynamicImage) -> DynamicImage {
    match image {
        DynamicImage::ImageRgb32F(float) => {
            let white = white_of(float.pixels().map(|pixel| pixel.0));
            let (width, height) = float.dimensions();
            DynamicImage::ImageRgb8(RgbImage::from_fn(width, height, |x, y| Rgb(mapped(float.get_pixel(x, y).0, white).map(srgb_byte))))
        }
        DynamicImage::ImageRgba32F(float) => {
            let white = white_of(float.pixels().map(|pixel| [pixel.0[0], pixel.0[1], pixel.0[2]]));
            let (width, height) = float.dimensions();
            DynamicImage::ImageRgba8(RgbaImage::from_fn(width, height, |x, y| {
                let [r, g, b, a] = float.get_pixel(x, y).0;
                let [r, g, b] = mapped([r, g, b], white).map(srgb_byte);
                Rgba([r, g, b, alpha_byte(a)])
            }))
        }
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linear_light_is_encoded_with_the_srgb_curve_and_cut() {
        assert_eq!(srgb_byte(0.0), 0);
        assert_eq!(srgb_byte(1.0), 255);
        assert_eq!(srgb_byte(4.0), 255);
        assert_eq!(srgb_byte(-1.0), 0);
        assert_eq!(srgb_byte(f32::NAN), 0);
        // Mid grey in linear light (0.214) is about half in sRGB.
        assert!((srgb_byte(0.214) as i32 - 128).abs() <= 1, "{}", srgb_byte(0.214));
    }

    #[test]
    fn a_half_float_is_read() {
        assert_eq!(half(0x3c00), 1.0);
        assert_eq!(half(0xc000), -2.0);
        assert_eq!(half(0x3555), 0.333_251_95);
        assert_eq!(half(0x0001), 2f32.powi(-24));
        assert!(half(0x7c00).is_infinite() && half(0x7e00).is_nan());
    }

    /// Within the SDR white, a float picture is encoded as it is.
    #[test]
    fn an_sdr_float_picture_is_encoded_as_it_is() {
        let float = image::Rgba32FImage::from_pixel(2, 1, Rgba([1.0, 0.214, 0.0, 0.5]));
        let shown = to_display(DynamicImage::ImageRgba32F(float)).to_rgba8();
        let [r, g, b, a] = shown.get_pixel(0, 0).0;
        assert_eq!((r, b), (255, 0));
        assert!((g as i32 - 128).abs() <= 1 && (a as i32 - 128).abs() <= 1);
        let plain = DynamicImage::ImageRgb8(RgbImage::from_pixel(1, 1, Rgb([10, 20, 30])));
        assert_eq!(to_display(plain.clone()), plain);
    }

    /// A white of 1 to 10 times the SDR white (an HDR test texture) is a
    /// gradation still, not all white; its brightest is white, its order kept.
    #[test]
    fn an_hdr_picture_is_tone_mapped_and_keeps_its_gradation() {
        let float = image::Rgb32FImage::from_fn(10, 1, |x, _| {
            let light = 1.0 + x as f32;
            Rgb([light, light, light])
        });
        let shown = to_display(DynamicImage::ImageRgb32F(float)).to_rgb8();
        let row: Vec<u8> = (0..10).map(|x| shown.get_pixel(x, 0).0[0]).collect();
        assert!(row.windows(2).all(|pair| pair[0] <= pair[1]) && row[..8].windows(2).all(|pair| pair[0] < pair[1]), "{row:?}");
        assert!(row[0] < 200 && row[9] >= 250, "{row:?}");
        // A colour keeps its hue: red stays red.
        let red = to_display(DynamicImage::ImageRgb32F(image::Rgb32FImage::from_fn(2, 1, |x, _| if x == 0 { Rgb([8.0, 0.0, 0.0]) } else { Rgb([8.0, 8.0, 8.0]) }))).to_rgb8();
        let [r, g, b] = red.get_pixel(0, 0).0;
        assert!(r > 0 && g == 0 && b == 0, "{r} {g} {b}");
    }
}
